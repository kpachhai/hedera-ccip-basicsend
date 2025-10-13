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
# In your project folder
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

This uses `solcjs` (via your scripts) to compile and write outputs to `build/`.

```bash
pnpm compile
# or
npm run compile
```

You should see files like:

- `build/contracts_ccip_BasicTokenSender_sol_BasicTokenSender.bin`
- `build/contracts_ccip_BasicTokenSender_sol_BasicTokenSender.abi`

## Deploy to Hedera Testnet

You can deploy with one of three modes. We’ve provided first-class commands for each:

```bash
# Default (ContractCreateFlow)
pnpm deploy:ccip

# ContractCreateFlow explicitly
pnpm deploy:ccip:flow
# or
npm run deploy:ccip:flow

# ContractCreateTransaction (direct inline bytecode)
pnpm deploy:ccip:direct
# or
npm run deploy:ccip:direct

# Manual (FileCreate + FileAppend + ContractCreateTransaction)
pnpm deploy:ccip:manual
# or
npm run deploy:ccip:manual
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

## How each mode works under the hood

All three modes ultimately create a contract but differ in how bytecode is delivered to the network.

1. ContractCreateFlow (default)

- What it does:
  - Internally performs FileCreate + one or more FileAppend + ContractCreate.
  - The SDK handles chunking and formatting.
- How we pass bytecode:
  - We normalize the bin to an even-length, 0x-prefixed hex string and call `setBytecode(hexString)`.
- Why use it:
  - Best ergonomics. Handles chunking and formatting.
- Explorer view:
  - You may still see several internal operations recorded (and CryptoTransfer entries for fees), even though you invoked one API method.

2. ContractCreateTransaction (direct)

- What it does:
  - Sends the contract bytecode inline in a single `ContractCreateTransaction`.
- How we pass bytecode:
  - We convert the hex to a `Uint8Array` and call `setBytecode(bytes)`.
- Why use it:
  - Single network transaction, predictable results without file service.
- Explorer view:
  - Fewer entries than Flow (just the contract create and its fee transfers), plus potential staking reward payouts.

3. Manual (FileCreate + FileAppend + ContractCreate)

- What it does:
  - You explicitly create a file, append the bytecode, then create the contract referencing `bytecodeFileId`.
- How we pass bytecode:
  - We write the bytecode as ASCII hex with a 0x prefix into the file in 4 KiB chunks, then set `setBytecodeFileId(fileId)` on `ContractCreateTransaction`.
- Why we chose ASCII hex in the file:
  - In practice, using raw bytes in manual mode can trigger `ERROR_DECODING_BYTESTRING` on some environments because of how the services expect data to be interpreted. Storing a 0x-prefixed hex string in the file matches how Flow consumes hex and avoids decoding errors reliably.
- Explorer view:
  - You will see FileCreate, multiple FileAppend transactions, and a ContractCreate transaction, each with associated fee CryptoTransfers.

## Gotchas and things to watch out for

- Bytecode size limits:
  - Hedera imposes size constraints; the contract bytecode must be within network limits. We enforce a 1 MB guardrail for the raw bytecode.
  - Manual mode stores ASCII hex in the file (roughly 2× the raw bytes size). This is fine for modest contracts, but extremely large contracts could hit practical limits. If you hit size issues with manual mode, prefer Flow or Direct.
- File permissions and signing (manual mode):
  - The file’s WACL is set to your operator key. We explicitly freeze and sign each FileCreate/FileAppend with your private key so appends are authorized.
  - If you customize the WACL to different keys, you must sign with those keys too.
- CryptoTransfer entries on explorers:
  - You’ll see CryptoTransfer rows alongside your operations. These represent fee splits to node/treasury and sometimes staking reward payouts, not separate “sends” you initiated.
- Staking rewards:
  - If your account accrues staking rewards, the first transaction after a reward cycle may include a reward payout recorded as a CryptoTransfer.
- Gas and fees:
  - Gas is for EVM execution. Transaction fees (HBAR) are charged for every network transaction submitted (file ops, contract create), visible as CryptoTransfer entries.
- Reliability:
  - Flow and Direct are least error-prone. Manual is for when you want or need full control or to inspect each step.
- Clean-up:
  - Manual mode leaves the bytecode file on-chain. If you don’t need it later, you can optionally delete it via `FileDeleteTransaction`.

## Funding for CCIP fees

After deployment:

- Fund the deployed contract address with HBAR (for native fee payments) or LINK (if paying fees in LINK).
- Use the printed EVM address to transfer HBAR or LINK on Testnet.

## Troubleshooting

- “Please set HEDERA_PRIVATE_KEY / HEDERA_ACCOUNT_ID”: Populate `.env`.
- “Bytecode empty or invalid”: Run `pnpm compile` and ensure `build/...BasicTokenSender.bin` exists.
- “Network connectivity issue”: Check internet, or try again shortly. Ensure `HEDERA_NETWORK=testnet`.
- “Insufficient balance”: Top up your Testnet account in the portal or wallet.
- Flow mode errors with bytecode: Ensure you pass a valid 0x-prefixed hex string (the deployer normalizes this).
- Direct mode errors with bytecode: Ensure the hex converts cleanly to bytes, and total size <= 1 MB.
- Manual mode errors: Ensure the file steps are properly signed; the deployer signs each step using the operator key; also verify the ASCII hex approach (0x-prefixed) and chunking.

## Notes

- `Client.sol` here is a minimal inline version with only types and `_argsToBytes()` required by our contract. It’s sufficient for deployment and compatible encoding with Chainlink’s GenericExtraArgs V2.
- The actual Router and LINK addresses for Hedera Testnet are hardcoded in the contract (from Chainlink CCIP Directory).
