import {
  AccountId,
  AccountBalanceQuery,
  ContractCreateTransaction,
  ContractCreateFlow,
  ContractFunctionParameters,
  Hbar
} from "@hiero-ledger/sdk";
import { NETWORKS, setupClient } from "./get-client";
import { getPrivateKey } from "./get-private-key";
import * as fs from "fs";
import * as path from "path";
import "dotenv/config";

export type DeployMode = "flow" | "direct";

export interface DeploymentConfig {
  contractName: string;
  bytecode: string; // hex string; for Flow must be 0x-prefixed, for direct it will be converted to bytes
  constructorParams?: Buffer | ContractFunctionParameters;
  gasLimit?: number;
  maxTransactionFee?: number; // used for direct; for Flow it's logged only
  fileMaxTransactionFee?: number; // unused with Flow (kept for compatibility)
}

export interface DeploymentResult {
  contractId: string | undefined;
  contractAddress: string | undefined;
  bytecodeFileId: string | undefined;
  contractName: string;
  deploymentCost: number; // in tinybars
  fileCreationCost: number; // 0 for both modes (not separable with Flow)
  contractCreationCost: number; // equals total in both modes
  deploymentTimeMs: number;
  fileCreateHash: string | undefined; // undefined for both modes here
  contractCreateHash: string | undefined;
  logFilePath: string;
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

/**
 * Deploy using ContractCreateTransaction with inline bytecode (direct path).
 */
async function deployDirect(
  client: any,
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
  const {
    contractName,
    bytecode,
    gasLimit,
    maxTransactionFee,
    constructorParams
  } = cfg;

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

  log(`✅ Contract deployed (direct): ${contractId}`);
  return {
    contractId: contractId.toString(),
    contractAddress: contractId.toSolidityAddress(),
    deploymentCost: totalCostTinybars,
    contractCreateHash: response.transactionHash?.toString()
  };
}

/**
 * Deploy using ContractCreateFlow (file create + append + contract create under the hood).
 */
async function deployFlow(
  client: any,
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
  const { contractName, bytecode, gasLimit, constructorParams } = cfg;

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

  log(`✅ Contract deployed (flow): ${contractId}`);
  return {
    contractId: contractId.toString(),
    contractAddress: contractId.toSolidityAddress(),
    deploymentCost: totalCostTinybars,
    contractCreateHash: response.transactionHash?.toString()
  };
}

/**
 * Unified deployer that supports "direct" (ContractCreateTransaction) and "flow" (ContractCreateFlow).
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
    `= Starting ${contractName} Contract Deployment to Hedera (${
      mode === "flow" ? "Flow" : "Direct"
    })`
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
  } else {
    log(`Max Transaction Fee (not set on Flow): ${maxTransactionFee} ℏ`);
    log(`Using ContractCreateFlow (file create + append + contract create)`);
  }
  log("");

  try {
    // Validate bytecode and size
    if (!bytecode || bytecode.length === 0) {
      throw new Error("Bytecode is empty or invalid");
    }
    if (mode === "direct") {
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
      // we will pass original string; deployFlow re-normalizes and uses hex string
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
        mode === "flow" ? "ContractCreateFlow" : "ContractCreateTransaction"
      }...`
    );
    const deployStart = Date.now();

    let result: {
      contractId: string;
      contractAddress: string;
      deploymentCost: number;
      contractCreateHash?: string;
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
    } else {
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
    }

    const deployEnd = Date.now();
    log(`⏱️ Contract deployment time: ${deployEnd - deployStart}ms`);
    log("");

    const deploymentCost = result.deploymentCost;

    log("💰 DEPLOYMENT COST BREAKDOWN:");
    if (mode === "direct") {
      log(
        `💸 Total Cost: ${(deploymentCost / 100000000).toFixed(
          8
        )} ℏ (${deploymentCost.toLocaleString()} tinybars)`
      );
      log("   Note: Direct create embeds bytecode (no separate file costs)");
    } else {
      log(
        `💸 Total Cost (Flow combined): ${(deploymentCost / 100000000).toFixed(
          8
        )} ℏ (${deploymentCost.toLocaleString()} tinybars)`
      );
      log(
        "   Note: Flow includes file create/append + contract create in one fee"
      );
    }
    log("");

    log("📊 DEPLOYMENT SUMMARY:");
    log(`🆔 Contract ID: ${result.contractId}`);
    log(`📝 Contract Name: ${contractName}`);
    log(`🔗 Contract Address: 0x${result.contractAddress}`);
    log(`⛽ Gas Limit: ${gasLimit.toLocaleString()}`);

    const endTime = Date.now();
    const totalTime = endTime - startTime;
    log(
      `⏱️ Total Deployment Time: ${totalTime}ms (${(totalTime / 1000).toFixed(
        2
      )}s)`
    );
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
      bytecodeFileId: undefined,
      contractName,
      deploymentCost,
      fileCreationCost: 0,
      contractCreationCost: deploymentCost,
      deploymentTimeMs: totalTime,
      fileCreateHash: undefined,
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
 * Helper function to encode string constructor parameters
 */
export function encodeStringConstructorParams(...strings: string[]): Buffer {
  const stringBuffers = strings.map((str) => Buffer.from(str, "utf8"));

  let currentOffset = strings.length * 32;
  const offsets: number[] = [];

  for (let i = 0; i < strings.length; i++) {
    offsets.push(currentOffset);
    currentOffset += 32 + Math.ceil(stringBuffers[i].length / 32) * 32;
  }

  const paramBuffers: Buffer[] = [];

  for (const offset of offsets) {
    paramBuffers.push(
      Buffer.from(offset.toString(16).padStart(64, "0"), "hex")
    );
  }

  for (const stringBuffer of stringBuffers) {
    paramBuffers.push(
      Buffer.from(stringBuffer.length.toString(16).padStart(64, "0"), "hex")
    );
    paramBuffers.push(
      Buffer.from(
        stringBuffer
          .toString("hex")
          .padEnd(Math.ceil(stringBuffer.length / 32) * 64, "0"),
        "hex"
      )
    );
  }

  return Buffer.concat(paramBuffers);
}

/**
 * Helper function to encode mixed constructor parameters
 */
export function encodeConstructorParams(
  params: Array<{ type: string; value: any }>
): Buffer {
  const paramBuffers: Buffer[] = [];
  const dynamicData: Buffer[] = [];
  let dynamicOffset = params.length * 32;

  for (const param of params) {
    switch (param.type) {
      case "uint256":
      case "uint":
        paramBuffers.push(
          Buffer.from(BigInt(param.value).toString(16).padStart(64, "0"), "hex")
        );
        break;
      case "uint8":
        paramBuffers.push(
          Buffer.from(param.value.toString(16).padStart(64, "0"), "hex")
        );
        break;
      case "address": {
        const addr = (param.value as string).startsWith("0x")
          ? (param.value as string).slice(2)
          : (param.value as string);
        paramBuffers.push(Buffer.from(addr.padStart(64, "0"), "hex"));
        break;
      }
      case "string": {
        const stringBuffer = Buffer.from(param.value, "utf8");
        paramBuffers.push(
          Buffer.from(dynamicOffset.toString(16).padStart(64, "0"), "hex")
        );

        const lengthBuffer = Buffer.from(
          stringBuffer.length.toString(16).padStart(64, "0"),
          "hex"
        );
        const dataBuffer = Buffer.from(
          stringBuffer
            .toString("hex")
            .padEnd(Math.ceil(stringBuffer.length / 32) * 64, "0"),
          "hex"
        );

        dynamicData.push(lengthBuffer);
        dynamicData.push(dataBuffer);
        dynamicOffset += lengthBuffer.length + dataBuffer.length;
        break;
      }
      default:
        throw new Error(`Unsupported parameter type: ${param.type}`);
    }
  }

  return Buffer.concat([...paramBuffers, ...dynamicData]);
}
