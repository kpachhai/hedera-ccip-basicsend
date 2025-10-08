# Hedera CCIP Token Sender - Deployment

This project compiles and deploys the BasicTokenSender Solidity contract to Hedera (Hiero) Testnet using the latest @hiero-ledger/sdk. It includes a minimal CCIP `Client.sol` to avoid import issues on Hedera.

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

## Deploy to Hedera Testnet

```bash
pnpm deploy:ccip
# or
npm run deploy:ccip
```

What the deploy script does:

- Validates bytecode and network connectivity
- Uses `ContractCreateFlow` (automatic chunking) to deploy
- Writes detailed logs to `utils/logs/deploy-basictokensender-*.log`
- Prints explorer links and transaction hashes

Sample output includes:

- Contract ID: `0.0.xxxxxxx`
- Contract Address: `0x...` (EVM address derived from Contract ID)
- HashScan links for contract and transactions

## Funding for CCIP fees

After deployment:

- Fund the deployed contract address with HBAR (for native fee payments) or LINK (if paying fees in LINK).
- You can use the printed EVM address to transfer HBAR or LINK on Testnet.

## Troubleshooting

- “Please set HEDERA_PRIVATE_KEY / HEDERA_ACCOUNT_ID”: Populate `.env`.
- “Bytecode empty or invalid”: Run `pnpm compile` and ensure `build/...BasicTokenSender.bin` exists.
- “Network connectivity issue”: Check internet, or try again shortly. Ensure `HEDERA_NETWORK=testnet`.
- “Insufficient balance”: Top up your Testnet account in the portal or wallet.
- solc include errors: Ensure `@openzeppelin/contracts` is installed (it is in package.json). The compile script includes `--include-path node_modules`.

## Notes

- `Client.sol` here is a minimal inline version with only types and `_argsToBytes()` required by our contract. It’s sufficient for deployment and compatible encoding with Chainlink’s GenericExtraArgs V2.
- The actual Router and LINK addresses for Hedera Testnet are hardcoded in the contract (from Chainlink CCIP Directory).
