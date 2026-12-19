import { z } from "zod";
import {
  deflateJson,
  fromBase64Url,
  inflateJson,
  toBase64Url,
} from "./link-encoding.js";

const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

export const encryptedJsonSchema = z
  .base64url()
  .min(Math.ceil(((IV_BYTES + TAG_BYTES) * 4) / 3));

export function generateEncryptionKey() {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(KEY_BYTES)));
}

// value → JSON → deflate-raw → AES-256-GCM → [12-byte IV | ciphertext + 16-byte tag] → base64url
// The IV is random for every encryption.
export async function encryptJson(
  value: unknown,
  key: string,
  maxBytes?: number,
) {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const [cryptoKey, compressed] = await Promise.all([
    importKey(key, "encrypt"),
    deflateJson(value, maxBytes),
  ]);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    cryptoKey,
    compressed,
  );

  const data = new Uint8Array(IV_BYTES + ciphertext.byteLength);
  data.set(iv);
  data.set(new Uint8Array(ciphertext), IV_BYTES);
  return toBase64Url(data);
}

// base64url → [IV | ciphertext + tag] → AES-256-GCM → inflate-raw → JSON → value
// A wrong key or altered data is rejected: the authentication tag does not match.
export async function decryptJson(
  data: string,
  key: string,
  maxBytes?: number,
) {
  const bytes = fromBase64Url(data);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: bytes.subarray(0, IV_BYTES) },
    await importKey(key, "decrypt"),
    bytes.subarray(IV_BYTES),
  );
  return inflateJson(new Uint8Array(plaintext), maxBytes);
}

async function importKey(key: string, usage: "encrypt" | "decrypt") {
  const bytes = fromBase64Url(key);
  if (bytes.byteLength !== KEY_BYTES) {
    throw new Error("Invalid encryption key");
  }

  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, [usage]);
}
