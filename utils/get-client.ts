import { Client } from "@hiero-ledger/sdk";

export enum NETWORKS {
  TESTNET = "testnet",
  PREVIEWNET = "previewnet",
  MAINNET = "mainnet"
}

export async function setupClient(network: string): Promise<Client> {
  const net = (network || NETWORKS.TESTNET).toLowerCase();
  switch (net) {
    case NETWORKS.TESTNET:
      return Client.forTestnet();
    case NETWORKS.PREVIEWNET:
      return Client.forPreviewnet();
    case NETWORKS.MAINNET:
      return Client.forMainnet();
    default:
      throw new Error(`Unsupported HEDERA_NETWORK: ${network}`);
  }
}
