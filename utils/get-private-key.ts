import { PrivateKey } from "@hiero-ledger/sdk";

/**
 * Attempts to parse a Hedera private key from various common formats.
 * Prefer pasting the exact private key string from your Hedera portal/wallet.
 */
export function getPrivateKey(key: string): PrivateKey {
  // Most common: DER-encoded or standard string (starts with 302e... or 3030...)
  try {
    return PrivateKey.fromString(key);
  } catch {}

  // Try DER helper if available in this SDK version
  try {
    const maybeDer = (
      PrivateKey as unknown as { fromStringDer?: (s: string) => PrivateKey }
    ).fromStringDer;
    if (typeof maybeDer === "function") {
      return maybeDer(key);
    }
  } catch {}

  // Try ECDSA helper if available in this SDK version
  try {
    const maybeEcdsa = (
      PrivateKey as unknown as { fromStringECDSA?: (s: string) => PrivateKey }
    ).fromStringECDSA;
    if (typeof maybeEcdsa === "function") {
      return maybeEcdsa(key);
    }
  } catch {}

  throw new Error("Unsupported or invalid HEDERA_PRIVATE_KEY format");
}
