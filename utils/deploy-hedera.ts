import {
  AccountId,
  AccountBalanceQuery,
  Client,
  ContractCreateTransaction,
  ContractCreateFlow,
  ContractFunctionParameters,
  FileCreateTransaction,
  FileAppendTransaction,
  Hbar
} from "@hiero-ledger/sdk";
import { NETWORKS, setupClient } from "./get-client";
import { getPrivateKey } from "./get-private-key";
import * as fs from "fs";
import * as path from "path";
import "dotenv/config";

export type DeployMode = "flow" | "direct" | "manual";

export interface DeploymentConfig {
  contractName: string;
  bytecode: string; // hex string; for Flow must be 0x-prefixed, for direct/manual it will be converted to bytes
  constructorParams?: Buffer | ContractFunctionParameters;
  gasLimit?: number;
  maxTransactionFee?: number; // used for direct/manual; for Flow it's logged only
  fileMaxTransactionFee?: number; // used for manual (file create/append)
}

export interface DeploymentResult {
  contractId: string | undefined;
  contractAddress: string | undefined;
  bytecodeFileId: string | undefined;
  contractName: string;
  deploymentCost: number; // in tinybars
  fileCreationCost: number; // 0 for flow/direct; includes file create+append for manual
  contractCreationCost: number; // equals total in flow/direct; only the final create in manual
  deploymentTimeMs: number;
  fileCreateHash: string | undefined; // populated in manual
  contractCreateHash: string | undefined;
  logFilePath: string;
}

/**
 * Deploy using ContractCreateFlow (file create + append + contract create under the hood).
 */
async function deployFlow(
  client: Client,
  cfg: Required<
    Pick<DeploymentConfig, "contractName" | "bytecode" | "gasLimit">
  > & {
    constructorParams?: Buffer | ContractFunctionParameters;
  },
  log: (msg: string) => void
): Promise<{
  contractId: string;
  contractAddress: string;
  deploymentCost: number;
  contractCreateHash?: string;
}> {
  const { bytecode, gasLimit, constructorParams } = cfg;

  const { hexWithPrefix } = normalizeHexBytecode(bytecode);
  const flow = new ContractCreateFlow()
    .setGas(gasLimit)
    .setBytecode(hexWithPrefix);

  if (constructorParams) {
    if (constructorParams instanceof ContractFunctionParameters) {
      flow.setConstructorParameters(constructorParams);
      log(
        `🔧 Constructor parameters: ContractFunctionParameters (Hedera native)`
      );
    } else if (
      Buffer.isBuffer(constructorParams) &&
      constructorParams.length > 0
    ) {
      flow.setConstructorParameters(new Uint8Array(constructorParams));
      log(
        `🔧 Constructor parameters: ${constructorParams.length} bytes (ABI encoded)`
      );
    } else {
      log(`🔧 No constructor parameters`);
    }
  } else {
    log(`🔧 No constructor parameters`);
  }

  const response = await flow.execute(client);
  const receipt = await response.getReceipt(client);

  const contractId = receipt.contractId;
  if (!contractId)
    throw new Error("Contract creation failed - no contract ID returned");

  const record = await response.getRecord(client);
  const totalCostTinybars = record.transactionFee.toTinybars().toNumber();

  return {
    contractId: contractId.toString(),
    contractAddress: contractId.toEvmAddress(),
    deploymentCost: totalCostTinybars,
    contractCreateHash: bytesToHex(response.transactionHash)
  };
}

/**
 * Deploy using ContractCreateTransaction with inline bytecode (direct path).
 */
async function deployDirect(
  client: Client,
  cfg: Required<
    Pick<
      DeploymentConfig,
      "contractName" | "bytecode" | "gasLimit" | "maxTransactionFee"
    >
  > & {
    constructorParams?: Buffer | ContractFunctionParameters;
  },
  log: (msg: string) => void
): Promise<{
  contractId: string;
  contractAddress: string;
  deploymentCost: number;
  contractCreateHash?: string;
}> {
  const { bytecode, gasLimit, maxTransactionFee, constructorParams } = cfg;

  const clean = bytecode.startsWith("0x") ? bytecode.slice(2) : bytecode;
  const bytecodeBytes = new Uint8Array(Buffer.from(clean, "hex"));
  const createTx = new ContractCreateTransaction()
    .setGas(gasLimit)
    .setBytecode(bytecodeBytes)
    .setMaxTransactionFee(new Hbar(maxTransactionFee));

  if (constructorParams) {
    if (constructorParams instanceof ContractFunctionParameters) {
      createTx.setConstructorParameters(constructorParams);
      log(
        `🔧 Constructor parameters: ContractFunctionParameters (Hedera native)`
      );
    } else if (
      Buffer.isBuffer(constructorParams) &&
      constructorParams.length > 0
    ) {
      createTx.setConstructorParameters(constructorParams);
      log(
        `🔧 Constructor parameters: ${constructorParams.length} bytes (ABI encoded)`
      );
    } else {
      log(`🔧 No constructor parameters`);
    }
  } else {
    log(`🔧 No constructor parameters`);
  }

  const response = await createTx.execute(client);
  const receipt = await response.getReceipt(client);

  const contractId = receipt.contractId;
  if (!contractId)
    throw new Error("Contract creation failed - no contract ID returned");

  const record = await response.getRecord(client);
  const totalCostTinybars = record.transactionFee.toTinybars().toNumber();

  return {
    contractId: contractId.toString(),
    contractAddress: contractId.toEvmAddress(),
    deploymentCost: totalCostTinybars,
    contractCreateHash: bytesToHex(response.transactionHash)
  };
}

/**
 * Deploy manually: FileCreate + FileAppend (chunked) + ContractCreateTransaction(bytecodeFileId).
 */
async function deployManual(
  client: Client,
  cfg: Required<
    Pick<
      DeploymentConfig,
      | "contractName"
      | "bytecode"
      | "gasLimit"
      | "maxTransactionFee"
      | "fileMaxTransactionFee"
    >
  > & {
    constructorParams?: Buffer | ContractFunctionParameters;
  },
  log: (msg: string) => void
): Promise<{
  contractId: string;
  contractAddress: string;
  bytecodeFileId: string;
  fileCreateHash?: string;
  contractCreateHash?: string;
  totalCostTinybars: number;
  fileCostTinybars: number;
  contractCostTinybars: number;
}> {
  const {
    bytecode,
    gasLimit,
    maxTransactionFee,
    fileMaxTransactionFee,
    constructorParams
  } = cfg;

  // 1) Prepare ASCII hex (0x-prefixed) for file contents
  let hex = (bytecode.startsWith("0x") ? bytecode.slice(2) : bytecode).trim();
  if (!/^[0-9a-fA-F]+$/.test(hex)) {
    throw new Error("Bytecode contains invalid hexadecimal characters");
  }
  if (hex.length % 2 !== 0) {
    hex = "0" + hex;
  }
  const hexWithPrefix = "0x" + hex;

  const encoder = new TextEncoder();
  const asciiBytecode = encoder.encode(hexWithPrefix);

  const CHUNK_SIZE = 4096;
  const chunks: Uint8Array[] = [];
  for (let i = 0; i < asciiBytecode.length; i += CHUNK_SIZE) {
    chunks.push(asciiBytecode.slice(i, i + CHUNK_SIZE));
  }
  log(
    `🧩 Bytecode (ASCII hex) chunking: ${chunks.length} chunk(s) of up to ${CHUNK_SIZE} bytes`
  );

  let totalCostTinybars = 0;
  let fileCostTinybars = 0;
  let contractCostTinybars = 0;

  const privateKey = getPrivateKey(process.env.HEDERA_PRIVATE_KEY as string);

  // Create file with first chunk
  const fileCreateTx = new FileCreateTransaction()
    .setKeys([privateKey.publicKey])
    .setMaxTransactionFee(new Hbar(fileMaxTransactionFee ?? 2))
    .setContents(chunks[0] ?? new Uint8Array());

  const fileCreateFrozen = await fileCreateTx.freezeWith(client);
  const fileCreateSigned = await fileCreateFrozen.sign(privateKey);
  const fileCreateSubmit = await fileCreateSigned.execute(client);
  const fileCreateReceipt = await fileCreateSubmit.getReceipt(client);
  const fileId = fileCreateReceipt.fileId;
  if (!fileId) throw new Error("File creation failed - no file ID returned");

  const fileCreateRecord = await fileCreateSubmit.getRecord(client);
  const fileCreateFee = fileCreateRecord.transactionFee.toTinybars().toNumber();
  totalCostTinybars += fileCreateFee;
  fileCostTinybars += fileCreateFee;

  const fileCreateHash = bytesToHex(fileCreateSubmit.transactionHash);
  log(
    `📄 File created: ${fileId} (fee: ${(fileCreateFee / 1e8).toFixed(8)} ℏ)`
  );

  // Append remaining chunks
  for (let i = 1; i < chunks.length; i++) {
    const appendTx = new FileAppendTransaction()
      .setFileId(fileId)
      .setContents(chunks[i])
      .setMaxTransactionFee(new Hbar(fileMaxTransactionFee ?? 2));
    const appendFrozen = await appendTx.freezeWith(client);
    const appendSigned = await appendFrozen.sign(privateKey);
    const appendSubmit = await appendSigned.execute(client);
    await appendSubmit.getReceipt(client);
    const appendRecord = await appendSubmit.getRecord(client);
    const appendFee = appendRecord.transactionFee.toTinybars().toNumber();
    totalCostTinybars += appendFee;
    fileCostTinybars += appendFee;
  }

  // Create contract from file
  const createTx = new ContractCreateTransaction()
    .setGas(gasLimit)
    .setBytecodeFileId(fileId)
    .setMaxTransactionFee(new Hbar(maxTransactionFee ?? 20));

  if (constructorParams) {
    if (constructorParams instanceof ContractFunctionParameters) {
      createTx.setConstructorParameters(constructorParams);
      log(
        `🔧 Constructor parameters: ContractFunctionParameters (Hedera native)`
      );
    } else if (
      Buffer.isBuffer(constructorParams) &&
      constructorParams.length > 0
    ) {
      createTx.setConstructorParameters(new Uint8Array(constructorParams));
      log(
        `🔧 Constructor parameters: ${constructorParams.length} bytes (ABI encoded)`
      );
    } else {
      log(`🔧 No constructor parameters`);
    }
  } else {
    log(`🔧 No constructor parameters`);
  }

  const createFrozen = await createTx.freezeWith(client);
  const createSigned = await createFrozen.sign(privateKey);
  const createSubmit = await createSigned.execute(client);
  const createReceipt = await createSubmit.getReceipt(client);
  const contractId = createReceipt.contractId;
  if (!contractId)
    throw new Error("Contract creation failed - no contract ID returned");

  const createRecord = await createSubmit.getRecord(client);
  const createFee = createRecord.transactionFee.toTinybars().toNumber();
  totalCostTinybars += createFee;
  contractCostTinybars += createFee;

  const contractCreateHash = bytesToHex(createSubmit.transactionHash);
  log(
    `✅ Contract created: ${contractId} (fee: ${(createFee / 1e8).toFixed(
      8
    )} ℏ) using bytecode file ${fileId}`
  );

  return {
    contractId: contractId.toString(),
    contractAddress: contractId.toEvmAddress(),
    bytecodeFileId: fileId.toString(),
    fileCreateHash,
    contractCreateHash,
    totalCostTinybars,
    fileCostTinybars,
    contractCostTinybars
  };
}

/**
 * Unified deployer that supports:
 *  - "flow" (ContractCreateFlow)
 *  - "direct" (ContractCreateTransaction with inline bytecode)
 *  - "manual" (FileCreate + FileAppend + ContractCreateTransaction with bytecodeFileId)
 */
export async function deployContractToHedera(
  config: DeploymentConfig,
  mode: DeployMode = "flow"
): Promise<DeploymentResult> {
  const {
    contractName,
    bytecode,
    constructorParams,
    gasLimit = 600000,
    maxTransactionFee = 20,
    fileMaxTransactionFee = 2
  } = config;

  const { log, logError, finalize, logFilePath } = createLogger(contractName);

  // Load env and set up client
  const privateKeyString = process.env.HEDERA_PRIVATE_KEY;
  if (!privateKeyString)
    throw new Error("Please set HEDERA_PRIVATE_KEY environment variable");
  const accountId = process.env.HEDERA_ACCOUNT_ID;
  if (!accountId)
    throw new Error("Please set HEDERA_ACCOUNT_ID environment variable");

  const privateKey = getPrivateKey(privateKeyString);
  const client = await setupClient(
    process.env.HEDERA_NETWORK || NETWORKS.TESTNET
  );
  client.setOperator(AccountId.fromString(accountId), privateKey);

  const startTime = Date.now();
  const startTimestamp = new Date().toISOString();

  log("=".repeat(60));
  log(
    `= Starting ${contractName} Contract Deployment to Hedera (${mode.toUpperCase()})`
  );
  log("=".repeat(60));
  log(`Start Time: ${startTimestamp}`);
  log(`Account ID: ${accountId}`);
  log(`Network: ${process.env.HEDERA_NETWORK || NETWORKS.TESTNET}`);
  log(`Contract Name: ${contractName}`);
  log(`Bytecode Length: ${bytecode.length} characters`);
  log(`Gas Limit: ${gasLimit.toLocaleString()}`);
  if (mode === "direct") {
    log(`Max Transaction Fee: ${maxTransactionFee} ℏ`);
    log(`Using ContractCreateTransaction with inline bytecode`);
  } else if (mode === "flow") {
    log(`Max Transaction Fee (not set on Flow): ${maxTransactionFee} ℏ`);
    log(`Using ContractCreateFlow (file create + append + contract create)`);
  } else {
    log(`Max Transaction Fee (contract create): ${maxTransactionFee} ℏ`);
    log(`File Max Transaction Fee (create/append): ${fileMaxTransactionFee} ℏ`);
    log(`Using Manual: FileCreate + FileAppend + ContractCreateTransaction`);
  }
  log("");

  try {
    // Validate bytecode and size
    if (!bytecode || bytecode.length === 0) {
      throw new Error("Bytecode is empty or invalid");
    }
    if (mode === "direct" || mode === "manual") {
      const cleaned = (
        bytecode.startsWith("0x") ? bytecode.slice(2) : bytecode
      ).trim();
      if (!/^[0-9a-fA-F]+$/.test(cleaned)) {
        throw new Error("Bytecode contains invalid hexadecimal characters");
      }
      const byteLen = cleaned.length / 2;
      log(`🔍 Bytecode validation: ${cleaned.length} characters`);
      log(`📏 Bytecode size: ${byteLen} bytes (${cleaned.length} hex chars)`);
      if (byteLen > 1024 * 1024) {
        throw new Error(`Bytecode too large: ${byteLen} bytes (max: 1MB)`);
      }
    } else {
      const { hexWithPrefix, byteLen } = normalizeHexBytecode(bytecode);
      log(`🔍 Bytecode validation: ${hexWithPrefix.length - 2} hex characters`);
      log(
        `📏 Bytecode size: ${byteLen} bytes (${
          hexWithPrefix.length - 2
        } hex chars)`
      );
      if (byteLen > 1024 * 1024) {
        throw new Error(`Bytecode too large: ${byteLen} bytes (max: 1MB)`);
      }
    }

    // Connectivity check
    log("🌐 Testing network connectivity...");
    const balanceQuery = new AccountBalanceQuery().setAccountId(
      AccountId.fromString(accountId)
    );
    const networkCheck = await balanceQuery.execute(client);
    log(
      `✅ Network connection successful. Account balance: ${networkCheck.hbars.toString()}`
    );

    // Deploy
    log(
      `🚀 Deploying contract using ${
        mode === "flow"
          ? "ContractCreateFlow"
          : mode === "direct"
          ? "ContractCreateTransaction"
          : "Manual FileCreate + FileAppend + ContractCreateTransaction"
      }...`
    );
    const deployStart = Date.now();

    let result: {
      contractId: string;
      contractAddress: string;
      deploymentCost: number;
      contractCreateHash?: string;
      bytecodeFileId?: string;
      fileCreateHash?: string;
      fileCostTinybars?: number;
      contractCostTinybars?: number;
    } | null = null;

    if (mode === "direct") {
      result = await deployDirect(
        client,
        {
          contractName,
          bytecode,
          gasLimit,
          maxTransactionFee,
          constructorParams
        },
        log
      );
    } else if (mode === "flow") {
      result = await deployFlow(
        client,
        {
          contractName,
          bytecode,
          gasLimit,
          constructorParams
        },
        log
      );
    } else {
      const manual = await deployManual(
        client,
        {
          contractName,
          bytecode,
          gasLimit,
          maxTransactionFee,
          fileMaxTransactionFee,
          constructorParams
        },
        log
      );
      result = {
        contractId: manual.contractId,
        contractAddress: manual.contractAddress,
        deploymentCost: manual.totalCostTinybars,
        contractCreateHash: manual.contractCreateHash,
        bytecodeFileId: manual.bytecodeFileId,
        fileCreateHash: manual.fileCreateHash,
        fileCostTinybars: manual.fileCostTinybars,
        contractCostTinybars: manual.contractCostTinybars
      };
    }

    const deployEnd = Date.now();
    log(`⏱️ Contract deployment time: ${deployEnd - deployStart}ms`);
    log("");

    const deploymentCost = result.deploymentCost;

    log("💰 DEPLOYMENT COST BREAKDOWN:");
    if (mode === "direct") {
      log(
        `💸 Total Cost: ${(deploymentCost / 1e8).toFixed(
          8
        )} ℏ (${deploymentCost.toLocaleString()} tinybars)`
      );
      log("   Note: Direct create embeds bytecode (no separate file costs)");
    } else if (mode === "flow") {
      log(
        `💸 Total Cost (Flow combined): ${(deploymentCost / 1e8).toFixed(
          8
        )} ℏ (${deploymentCost.toLocaleString()} tinybars)`
      );
      log(
        "   Note: Flow includes file create/append + contract create in one fee"
      );
    } else {
      const fileCost = result.fileCostTinybars ?? 0;
      const contractCost = result.contractCostTinybars ?? 0;
      log(
        `💸 File Cost (create + append): ${(fileCost / 1e8).toFixed(
          8
        )} ℏ (${fileCost.toLocaleString()} tinybars)`
      );
      log(
        `💸 Contract Create Cost: ${(contractCost / 1e8).toFixed(
          8
        )} ℏ (${contractCost.toLocaleString()} tinybars)`
      );
      log(
        `💸 Total Cost: ${(deploymentCost / 1e8).toFixed(
          8
        )} ℏ (${deploymentCost.toLocaleString()} tinybars)`
      );
    }
    log("");

    log("📊 DEPLOYMENT SUMMARY:");
    log(`🆔 Contract ID: ${result.contractId}`);
    log(`📝 Contract Name: ${contractName}`);
    log(`🔗 Contract Address: 0x${result.contractAddress}`);
    if (mode === "manual" && result.bytecodeFileId) {
      log(`📄 Bytecode File ID: ${result.bytecodeFileId}`);
    }
    log(`⛽ Gas Limit: ${gasLimit.toLocaleString()}`);

    const endTime = Date.now();
    const totalTime = endTime - startTime;
    log(
      `⏱️ Total Deployment Time: ${totalTime}ms (${(totalTime / 1000).toFixed(
        2
      )}s)`
    );
    log("");
    log("🔗 Explorer Links:");
    log(
      `   HashScan: https://hashscan.io/testnet/contract/${result.contractAddress}`
    );
    log(
      `   Contract: https://hashscan.io/testnet/contract/${result.contractId}`
    );
    log("");
    log("📄 Transaction Hashes:");
    if (mode === "manual") {
      log(`   File Create: ${result.fileCreateHash}`);
    } else {
      log(`   File Create: undefined`);
    }
    log(`   Contract Create: ${result.contractCreateHash}`);
    log("");
    log("=".repeat(60));
    log("✅ DEPLOYMENT COMPLETED SUCCESSFULLY");
    log("=".repeat(60));
    log(`📄 Log saved to: ${logFilePath}`);

    await finalize();
    client.close();

    return {
      contractId: result.contractId,
      contractAddress: result.contractAddress,
      bytecodeFileId: result.bytecodeFileId,
      contractName,
      deploymentCost,
      fileCreationCost: mode === "manual" ? result.fileCostTinybars ?? 0 : 0,
      contractCreationCost:
        mode === "manual"
          ? result.contractCostTinybars ?? deploymentCost
          : deploymentCost,
      deploymentTimeMs: totalTime,
      fileCreateHash: result.fileCreateHash,
      contractCreateHash: result.contractCreateHash,
      logFilePath
    };
  } catch (error) {
    const endTime = Date.now();
    logError("");
    logError(`❌ ${contractName.toUpperCase()} CONTRACT DEPLOYMENT FAILED`);
    logError("=".repeat(60));
    logError(`Duration: ${((endTime - startTime) / 1000).toFixed(2)} seconds`);
    logError(
      `Error: ${error instanceof Error ? error.message : String(error)}`
    );
    logError(`Log saved to: ${logFilePath}`);
    await finalize();
    client.close();
    throw error;
  }
}

/**
 * Normalize hex bytecode to 0x-prefixed even-length hex string.
 */
function normalizeHexBytecode(bytecode: string): {
  hexWithPrefix: string;
  byteLen: number;
} {
  let hex = (bytecode || "").trim();
  if (hex.startsWith("0x")) hex = hex.slice(2);
  if (!/^[0-9a-fA-F]*$/.test(hex)) {
    throw new Error("Bytecode contains invalid hexadecimal characters");
  }
  if (hex.length % 2 !== 0) {
    hex = "0" + hex;
  }
  const hexWithPrefix = "0x" + hex;
  return { hexWithPrefix, byteLen: hex.length / 2 };
}

/**
 * Shared logging utility.
 */
function createLogger(contractName: string) {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const logFileName = `deploy-${contractName.toLowerCase()}-${timestamp}.log`;
  const logFilePath = path.join(__dirname, "logs", logFileName);

  const logsDir = path.dirname(logFilePath);
  if (!fs.existsSync(logsDir)) {
    fs.mkdirSync(logsDir, { recursive: true });
  }

  const logStream = fs.createWriteStream(logFilePath, {
    flags: "a",
    highWaterMark: 64 * 1024
  });

  const logQueue: string[] = [];
  let isWriting = false;

  const flushLogs = async () => {
    if (isWriting || logQueue.length === 0) return;
    isWriting = true;
    while (logQueue.length > 0) {
      const message = logQueue.shift()!;
      await new Promise<void>((resolve) => {
        logStream.write(message + "\n", () => resolve());
      });
    }
    isWriting = false;
  };

  const log = (message: string) => {
    console.log(message);
    logQueue.push(message);
    setImmediate(flushLogs);
  };

  const logError = (message: string) => {
    console.error(message);
    logQueue.push(message);
    setImmediate(flushLogs);
  };

  const finalize = async () => {
    while (logQueue.length > 0 || isWriting) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    logStream.end();
  };

  return { log, logError, finalize, logFilePath };
}

/* Helper change: ensure we return readable hex strings for transaction hashes (0x-prefixed) */
function bytesToHex(b?: Uint8Array | null): string | undefined {
  if (!b || b.length === 0) return undefined;
  return (
    "0x" +
    Array.from(b)
      .map((x) => x.toString(16).padStart(2, "0"))
      .join("")
  );
}
