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

export async function encryptJson(
  value: unknown,
  key: string,
  context?: string,
  maxBytes?: number,
) {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const [cryptoKey, compressed] = await Promise.all([
    importKey(key, "encrypt"),
    deflateJson(value, maxBytes),
  ]);
  const ciphertext = await crypto.subtle.encrypt(
    algorithm(iv, context),
    cryptoKey,
    compressed,
  );

  const data = new Uint8Array(IV_BYTES + ciphertext.byteLength);
  data.set(iv);
  data.set(new Uint8Array(ciphertext), IV_BYTES);
  return toBase64Url(data);
}

export async function decryptJson(
  data: string,
  key: string,
  context?: string,
  maxBytes?: number,
) {
  const bytes = fromBase64Url(data);
  const plaintext = await crypto.subtle.decrypt(
    algorithm(bytes.subarray(0, IV_BYTES), context),
    await importKey(key, "decrypt"),
    bytes.subarray(IV_BYTES),
  );
  return inflateJson(new Uint8Array(plaintext), maxBytes);
}

function algorithm(iv: Uint8Array<ArrayBuffer>, context?: string) {
  return {
    name: "AES-GCM",
    iv,
    ...(context ? { additionalData: new TextEncoder().encode(context) } : {}),
  };
}

async function importKey(key: string, usage: "encrypt" | "decrypt") {
  const bytes = fromBase64Url(key);
  if (bytes.byteLength !== KEY_BYTES) {
    throw new Error("Invalid encryption key");
  }

  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, [usage]);
}
