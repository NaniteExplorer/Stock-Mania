/**
 * Small AES-256-GCM box for short secrets kept in the database (statement PDF
 * passwords). Pure: no config or DB import, so tests can load it directly.
 *
 * Format: "v1." + base64(nonce[12] | tag[16] | ciphertext). The `context`
 * string is bound as additional data, so a value copied onto another row (a
 * different user or account) fails to open instead of decrypting.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

const PREFIX = "v1.";

/** Derives the 32-byte box key from an app secret; `purpose` separates uses. */
export function deriveBoxKey(secret: string, purpose: string): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, "kosh-secret-box", purpose, 32));
}

export function sealSecret(key: Buffer, plaintext: string, context: string): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(context, "utf8"));
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return PREFIX + Buffer.concat([nonce, cipher.getAuthTag(), body]).toString("base64");
}

/** Returns null when the value cannot be opened (wrong key, row, or tampered). */
export function openSecret(key: Buffer, sealed: string, context: string): string | null {
  if (!sealed.startsWith(PREFIX)) return null;
  try {
    const raw = Buffer.from(sealed.slice(PREFIX.length), "base64");
    if (raw.length < 28) return null;
    const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
    decipher.setAAD(Buffer.from(context, "utf8"));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
