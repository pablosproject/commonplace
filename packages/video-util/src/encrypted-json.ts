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
export async function encryptJson(
  value: unknown,
  key: string,
  maxBytes?: number,
) {
  // A fresh random IV for every encryption: reusing one with the same key breaks AES-GCM.
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  // Compress before encrypting, since encrypted data no longer compresses (the key is imported meanwhile).
  const [cryptoKey, compressed] = await Promise.all([
    importKey(key, "encrypt"),
    deflateJson(value, maxBytes),
  ]);
  // Encrypt with AES-256-GCM, which also appends a tag that detects altered data or a wrong key.
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    cryptoKey,
    compressed,
  );

  // Prepend the IV, which the reader needs and which is not secret.
  const data = new Uint8Array(IV_BYTES + ciphertext.byteLength);
  data.set(iv);
  data.set(new Uint8Array(ciphertext), IV_BYTES);
  // Encode as URL-safe text so it fits in JSON and links.
  return toBase64Url(data);
}

// base64url → [IV | ciphertext + tag] → AES-256-GCM → inflate-raw → JSON → value
export async function decryptJson(
  data: string,
  key: string,
  maxBytes?: number,
) {
  // Decode the text back into bytes.
  const bytes = fromBase64Url(data);
  // Split off the IV and decrypt; a wrong key or altered data fails the tag check and throws.
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: bytes.subarray(0, IV_BYTES) },
    await importKey(key, "decrypt"),
    bytes.subarray(IV_BYTES),
  );
  // Decompress and parse the JSON.
  return inflateJson(new Uint8Array(plaintext), maxBytes);
}

async function importKey(key: string, usage: "encrypt" | "decrypt") {
  const bytes = fromBase64Url(key);
  if (bytes.byteLength !== KEY_BYTES) {
    throw new Error("Invalid encryption key");
  }

  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, [usage]);
}
