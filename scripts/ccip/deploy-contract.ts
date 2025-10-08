import * as fs from "fs";
import * as path from "path";
import "dotenv/config";
import { deployContractToHedera } from "../../utils/deploy-hedera";
import { ContractFunctionParameters } from "@hiero-ledger/sdk";

/**
 * Step 2: Deploy CCIP Token Sender Contract
 *
 * This script deploys the BasicTokenSender contract to Hedera testnet.
 * The contract will be used to send tokens cross-chain via Chainlink CCIP.
 */
async function deployCCIPSender() {
  console.log("=".repeat(60));
  console.log("= CCIP Integration Testing - Step 2: Deploy Token Sender");
  console.log("=".repeat(60));
  console.log("");

  try {
    console.log("📋 CCIP Configuration (hardcoded in contract):");
    console.log(
      `   Router Address: 0x802C5F84eAD128Ff36fD6a3f8a418e339f467Ce4`
    );
    console.log(`   LINK Token: 0x90a386d59b9A6a4795a011e8f032Fc21ED6FEFb6`);
    console.log(`   Network: Hedera Testnet`);
    console.log(
      `   Source: https://docs.chain.link/ccip/directory/testnet/chain/hedera-testnet`
    );
    console.log("");

    // Read compiled contract bytecode
    const bytecode = fs.readFileSync(
      path.join(
        __dirname,
        "../../build/contracts_ccip_BasicTokenSender_sol_BasicTokenSender.bin"
      ),
      "utf8"
    );

    console.log(
      `📦 Loaded BasicTokenSender bytecode (${bytecode.length} characters)`
    );
    console.log("");

    console.log("🚀 Deploying BasicTokenSender contract to Hedera testnet...");
    console.log(
      "   Note: Addresses are hardcoded in the contract (no constructor params)"
    );
    console.log("");

    const result = await deployContractToHedera({
      contractName: "BasicTokenSender",
      bytecode: bytecode,
      gasLimit: 1000000,
      maxTransactionFee: 25,
      fileMaxTransactionFee: 3
    });

    console.log("");
    console.log("=".repeat(60));
    console.log("✅ CCIP SENDER DEPLOYMENT SUCCESSFUL");
    console.log("=".repeat(60));
    console.log("");
    console.log("📋 Deployment Details:");
    console.log(`   Contract ID: ${result.contractId}`);
    console.log(`   Contract Address: 0x${result.contractAddress}`);
    console.log(`   Bytecode File ID: ${result.bytecodeFileId}`);
    console.log("");
    console.log("💰 Cost Summary:");
    console.log(
      `   Total Cost: ${(result.deploymentCost / 100000000).toFixed(8)} ℏ`
    );
    console.log(
      `   Deployment Time: ${(result.deploymentTimeMs / 1000).toFixed(2)}s`
    );
    console.log("");
    console.log("🔗 Explorer Links:");
    console.log(
      `   HashScan: https://hashscan.io/testnet/contract/${result.contractAddress}`
    );
    console.log(
      `   Contract: https://hashscan.io/testnet/contract/${result.contractId}`
    );
    console.log("");
    console.log("📄 Transaction Hashes:");
    console.log(`   File Create: ${result.fileCreateHash}`);
    console.log(`   Contract Create: ${result.contractCreateHash}`);
    console.log("");
    console.log("📝 Next Steps:");
    console.log("   1. Fund this contract with HBAR or LINK for CCIP fees:");
    console.log(`      Contract Address: 0x${result.contractAddress}`);
    console.log(
      "   2. Run step3_send-tokens.ts to execute cross-chain token transfer"
    );
    console.log("");
    console.log(`📄 Full log saved to: ${result.logFilePath}`);
    console.log("=".repeat(60));

    return result;
  } catch (error) {
    console.error("");
    console.error("=".repeat(60));
    console.error("❌ CCIP SENDER DEPLOYMENT FAILED");
    console.error("=".repeat(60));
    console.error(
      `Error: ${error instanceof Error ? error.message : String(error)}`
    );
    console.error("");
    console.error("💡 Troubleshooting:");
    console.error("   - Ensure HEDERA_PRIVATE_KEY is set in .env");
    console.error("   - Ensure HEDERA_ACCOUNT_ID is set in .env");
    console.error("   - Verify account has sufficient HBAR balance");
    console.error("   - Check that contracts are compiled: pnpm compile");
    console.error("   - Verify network connectivity to Hedera testnet");
    console.error("");
    throw error;
  }
}

// Run deployment if script is executed directly
if (require.main === module) {
  deployCCIPSender()
    .then(() => {
      console.log("✅ Script completed successfully");
      process.exit(0);
    })
    .catch((error) => {
      console.error("❌ Script failed:", error);
      process.exit(1);
    });
}

export { deployCCIPSender };
