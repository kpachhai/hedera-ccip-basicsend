# Hedera CCIP Token Sender - Deployment

This project compiles and deploys the BasicTokenSender Solidity contract to Hedera (Hiero) Testnet using the latest `@hiero-ledger/sdk`. It includes a minimal CCIP `Client.sol` to avoid import issues on Hedera.

## Prerequisites

- Node.js 18+ (LTS recommended)
- pnpm (recommended) or npm
- A Hedera Testnet account (Account ID and Private Key)
  - Create via the [Hiero (Hedera) Portal](https://portal.hedera.com/) or a wallet like [HashPack](https://www.hashpack.app/)
  - Fund it using the Testnet faucet in the portal or wallet

## Install

```bash
# Clone or create a new folder, then:
pnpm install
# or
npm install
```

## Configure environment

Copy `.env.example` to `.env` and fill in your values:

```
HEDERA_NETWORK=testnet
HEDERA_ACCOUNT_ID=0.0.xxxxx
HEDERA_PRIVATE_KEY=302e020100300506032b657004220420...
```

Notes:

- `HEDERA_NETWORK` supports: `testnet`, `previewnet`, or `mainnet`.
- The private key can be a standard Hedera private key string (starts with 302e...) or other supported formats. If you’re unsure, paste the string from your Hedera portal/wallet.

## Compile contracts

This uses `solcjs` to compile and writes output to `build/`.

```bash
pnpm compile
# or
npm run compile
```

You should see files like:

- `build/contracts_ccip_BasicTokenSender_sol_BasicTokenSender.bin`
- `build/contracts_ccip_BasicTokenSender_sol_BasicTokenSender.abi`

## Choose deployment method

You can deploy using one of two methods:

1. ContractCreateFlow (default)

- What it does: Under the hood, this performs FileCreate + FileAppend + ContractCreate in one combined operation.
- Why use it: Robust for large bytecode, handles chunking automatically, mirrors the behavior in Hedera Portal.
- How we pass bytecode: As a normalized 0x-prefixed hex string to `setBytecode()`.

2. ContractCreateTransaction (direct)

- What it does: Sends the contract bytecode directly in the transaction.
- Why use it: Simple path that embeds bytecode inline and avoids file service; useful when you want a single transaction create.
- How we pass bytecode: Convert the hex into bytes and pass a `Uint8Array` to `setBytecode()`.

In both methods:

- Optional constructor params can be supplied either as `ContractFunctionParameters` (recommended) or ABI-encoded bytes (`Buffer`).

## Deploy to Hedera Testnet

The deploy script accepts a `--mode` argument:

- `--mode=flow` uses `ContractCreateFlow` (default)
- `--mode=direct` uses `ContractCreateTransaction`

Examples:

```bash
# Default (ContractCreateFlow)
pnpm deploy:ccip

# Explicitly choose Flow
pnpm deploy:ccip -- --mode=flow

# Use direct ContractCreateTransaction
pnpm deploy:ccip -- --mode=direct

# With npm
npm run deploy:ccip -- --mode=flow
npm run deploy:ccip -- --mode=direct
```

What the deploy script does:

- Validates bytecode and network connectivity
- Uses your chosen mode to deploy
- Writes detailed logs to `utils/logs/deploy-<contract>-<timestamp>.log`
- Prints explorer links and transaction hashes

Sample output includes:

- Contract ID: `0.0.xxxxxxx`
- Contract Address: `0x...` (EVM address derived from Contract ID)
- HashScan links for contract and transactions

## Under the hood

- ContractCreateFlow

  - Internally: FileCreateTransaction + FileAppendTransaction (for bytecode chunks) + ContractCreateTransaction
  - We normalize the bytecode to an even-length, 0x-prefixed hex string because some SDK flows expect a hex string for file-append steps and will error with `ERROR_DECODING_BYTESTRING` if bytes are not formatted properly.

- ContractCreateTransaction (direct)
  - Sends the bytecode inline as bytes.
  - We convert the hex into a `Uint8Array` and pass that to `setBytecode()`.
  - This path avoids the file service and sometimes is more predictable in constrained environments. The total fee still includes all costs for the single transaction.

## Funding for CCIP fees

After deployment:

- Fund the deployed contract address with HBAR (for native fee payments) or LINK (if paying fees in LINK).
- You can use the printed EVM address to transfer HBAR or LINK on Testnet.

## Troubleshooting

- “Please set HEDERA_PRIVATE_KEY / HEDERA_ACCOUNT_ID”: Populate `.env`.
- “Bytecode empty or invalid”: Run `pnpm compile` and ensure `build/...BasicTokenSender.bin` exists.
- “Network connectivity issue”: Check internet, or try again shortly. Ensure `HEDERA_NETWORK=testnet`.
- “Insufficient balance”: Top up your Testnet account in the portal or wallet.
- If using Flow, ensure bytecode is passed as a hex string (the script normalizes this). If you manually integrate, always prefer a 0x hex string for `setBytecode()` on Flow.
- If using direct, ensure the bytecode hex converts cleanly to bytes and is under 1MB.

## Notes

- `Client.sol` here is a minimal inline version with only types and `_argsToBytes()` required by our contract. It’s sufficient for deployment and compatible encoding with Chainlink’s GenericExtraArgs V2.
- The actual Router and LINK addresses for Hedera Testnet are hardcoded in the contract (from Chainlink CCIP Directory).
