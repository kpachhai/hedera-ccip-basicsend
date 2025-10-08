import {
  PrivateKey,
  AccountId,
  ContractFunctionParameters,
  Hbar,
  AccountBalanceQuery,
  ContractCreateFlow,
  ContractCreateTransaction // added
} from "@hiero-ledger/sdk";
import { NETWORKS, setupClient } from "./get-client";
import { getPrivateKey } from "./get-private-key";
import * as fs from "fs";
import * as path from "path";
import "dotenv/config";

export interface DeploymentConfig {
  contractName: string;
  bytecode: string;
  constructorParams?: Buffer | ContractFunctionParameters;
  gasLimit?: number;
  maxTransactionFee?: number;
  fileMaxTransactionFee?: number;
}

export interface DeploymentResult {
  contractId: string | undefined;
  contractAddress: string | undefined;
  bytecodeFileId: string | undefined;
  contractName: string;
  deploymentCost: number;
  fileCreationCost: number;
  contractCreationCost: number;
  deploymentTimeMs: number;
  fileCreateHash: string | undefined;
  contractCreateHash: string | undefined;
  logFilePath: string;
}

/**
 * Deploy contract to Hedera using ContractCreateTransaction with inline bytecode.
 * This avoids edge-cases seen with CreateContractFlow on some environments.
 */
export async function deployContractToHedera(
  config: DeploymentConfig
): Promise<DeploymentResult> {
  const {
    contractName,
    bytecode,
    constructorParams,
    gasLimit = 600000,
    maxTransactionFee = 20,
    fileMaxTransactionFee = 2 // unused in direct path, kept for compatibility
  } = config;

  // Create log file with timestamp
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const logFileName = `deploy-${contractName.toLowerCase()}-${timestamp}.log`;
  const logFilePath = path.join(__dirname, "logs", logFileName);

  // Ensure logs directory exists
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

  // Load environment variables
  const privateKeyString = process.env.HEDERA_PRIVATE_KEY;
  if (!privateKeyString) {
    throw new Error("Please set HEDERA_PRIVATE_KEY environment variable");
  }
  const accountId = process.env.HEDERA_ACCOUNT_ID;
  if (!accountId) {
    throw new Error("Please set HEDERA_ACCOUNT_ID environment variable");
  }

  const privateKey = getPrivateKey(privateKeyString);

  // Setup client
  const client = await setupClient(
    process.env.HEDERA_NETWORK || NETWORKS.TESTNET
  );
  client.setOperator(AccountId.fromString(accountId), privateKey);

  const startTime = Date.now();
  const startTimestamp = new Date().toISOString();

  log("=".repeat(60));
  log(`= Starting ${contractName} Contract Deployment to Hedera (Direct)`);
  log("=".repeat(60));
  log(`Start Time: ${startTimestamp}`);
  log(`Account ID: ${accountId}`);
  log(`Network: ${process.env.HEDERA_NETWORK || NETWORKS.TESTNET}`);
  log(`Contract Name: ${contractName}`);
  log(`Bytecode Length: ${bytecode.length} characters`);
  log(`Gas Limit: ${gasLimit.toLocaleString()}`);
  log(`Max Transaction Fee: ${maxTransactionFee} ℏ`);
  log(`Using ContractCreateTransaction with inline bytecode`);
  log("");

  try {
    // Validate bytecode
    if (!bytecode || bytecode.length === 0) {
      throw new Error("Bytecode is empty or invalid");
    }

    // Remove 0x prefix and whitespace if present
    const cleanBytecode = (
      bytecode.startsWith("0x") ? bytecode.slice(2) : bytecode
    ).trim();
    log(`🔍 Bytecode validation: ${cleanBytecode.length} characters`);

    // Validate hexadecimal
    if (!/^[0-9a-fA-F]+$/.test(cleanBytecode)) {
      throw new Error("Bytecode contains invalid hexadecimal characters");
    }

    // Convert hex string to bytes
    const bytecodeBytes = new Uint8Array(Buffer.from(cleanBytecode, "hex"));
    const bytecodeSize = bytecodeBytes.length;
    log(
      `📏 Bytecode size: ${bytecodeSize} bytes (${cleanBytecode.length} hex chars)`
    );

    if (bytecodeSize > 1024 * 1024) {
      throw new Error(`Bytecode too large: ${bytecodeSize} bytes (max: 1MB)`);
    }

    // Test network connectivity first
    log("🌐 Testing network connectivity...");
    try {
      const balanceQuery = new AccountBalanceQuery().setAccountId(
        AccountId.fromString(accountId)
      );
      const networkCheck = await balanceQuery.execute(client);
      log(
        `✅ Network connection successful. Account balance: ${networkCheck.hbars.toString()}`
      );
    } catch (networkError) {
      log(`❌ Network connectivity test failed: ${networkError}`);
      throw new Error(
        `Network connectivity issue: ${
          networkError instanceof Error
            ? networkError.message
            : String(networkError)
        }`
      );
    }

    // Build the contract create transaction with inline bytecode
    log("🚀 Deploying contract using ContractCreateTransaction...");
    const deployStartTime = Date.now();

    const createTx = new ContractCreateTransaction()
      .setGas(gasLimit)
      .setBytecode(bytecodeBytes)
      .setMaxTransactionFee(new Hbar(maxTransactionFee));

    // Constructor parameters (none for BasicTokenSender, but kept for completeness)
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

    // Execute and get receipt
    const response = await createTx.execute(client);
    log("⏳ Getting transaction receipt...");
    const receipt = await response.getReceipt(client);

    const contractId = receipt.contractId;
    if (!contractId) {
      throw new Error("Contract creation failed - no contract ID returned");
    }

    const record = await response.getRecord(client);
    const totalCostTinybars = record.transactionFee.toTinybars().toNumber();

    const deployEndTime = Date.now();
    log(`✅ Contract deployed: ${contractId}`);
    log(`⏱️ Contract deployment time: ${deployEndTime - deployStartTime}ms`);
    log("");

    log("💰 DEPLOYMENT COST BREAKDOWN:");
    log(
      `💸 Total Cost: ${(totalCostTinybars / 100000000).toFixed(
        8
      )} ℏ (${totalCostTinybars.toLocaleString()} tinybars)`
    );
    log("   Note: Direct create embeds bytecode (no separate file costs)");
    log("");

    log("📊 DEPLOYMENT SUMMARY:");
    log(`🆔 Contract ID: ${contractId}`);
    log(`📝 Contract Name: ${contractName}`);
    log(`🔗 Contract Address: 0x${contractId.toSolidityAddress()}`);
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

    while (logQueue.length > 0 || isWriting) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    logStream.end();

    const result: DeploymentResult = {
      contractId: contractId.toString(),
      contractAddress: contractId.toSolidityAddress(),
      bytecodeFileId: undefined, // direct path
      contractName,
      deploymentCost: totalCostTinybars,
      fileCreationCost: 0,
      contractCreationCost: totalCostTinybars,
      deploymentTimeMs: totalTime,
      fileCreateHash: undefined,
      contractCreateHash: response.transactionHash?.toString(),
      logFilePath
    };

    return result;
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

    while (logQueue.length > 0 || isWriting) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    logStream.end();
    throw error;
  } finally {
    client.close();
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
      case "address":
        const addr = (param.value as string).startsWith("0x")
          ? (param.value as string).slice(2)
          : (param.value as string);
        paramBuffers.push(Buffer.from(addr.padStart(64, "0"), "hex"));
        break;
      case "string":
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
      default:
        throw new Error(`Unsupported parameter type: ${param.type}`);
    }
  }

  return Buffer.concat([...paramBuffers, ...dynamicData]);
}
