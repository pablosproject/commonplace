import { z } from "zod";
import {
  decryptJson,
  encryptedJsonSchema,
  encryptJson,
  generateEncryptionKey,
} from "./encrypted-json.js";

export const SHORT_LINK_VERSION = 1;
export const SHORT_LINK_MAX_BODY_BYTES = 64 * 1024; // 64 KB
const SHORT_LINK_MIN_TTL_SECONDS = 60; // 1 minute
export const SHORT_LINK_MAX_TTL_SECONDS = 2 * 365 * 24 * 60 * 60; // 2 years
export const SHORT_LINK_DEFAULT_TTL_SECONDS = 15 * 24 * 60 * 60; // 15 days

export async function encryptRecap(recap: unknown) {
  const key = generateEncryptionKey();
  return { data: await encryptJson(recap, key), key };
}

export const decryptRecap: (data: string, key: string) => Promise<unknown> =
  decryptJson;

export function parseShortLinkFragment(hash: string) {
  const params = new URLSearchParams(hash.replace(/^#/, ""));

  return {
    key: params.get("k") || null,
    ownerSecret: params.get("m") || null,
  };
}

export function buildShortLinkUrl(
  baseUrl: string,
  id: string,
  key: string,
  ownerSecret?: string,
) {
  const url = `${baseUrl.replace(/\/+$/, "")}/r/${id}#k=${key}`;

  if (!ownerSecret) {
    return url;
  }

  return `${url}&m=${ownerSecret}`;
}

export const ownerSecretSchema = z.base64url().length(43); // 32 bytes

export const shortLinkIdSchema = z.base64url().length(22); // 16 bytes

export const createShortLinkRequestSchema = z.strictObject({
  data: encryptedJsonSchema,
  ttlSeconds: z
    .number()
    .int()
    .min(SHORT_LINK_MIN_TTL_SECONDS)
    .max(SHORT_LINK_MAX_TTL_SECONDS)
    .optional(),
});

export const createShortLinkResponseSchema = z.object({
  id: shortLinkIdSchema,
  ownerSecret: ownerSecretSchema,
  expiresAt: z.iso.datetime({ offset: true }),
});

export const shortLinkRecordSchema = z.object({
  v: z.literal(SHORT_LINK_VERSION),
  data: encryptedJsonSchema,
  expiresAt: z.iso.datetime({ offset: true }),
});

export const invalidateShortLinkRequestSchema = z.strictObject({
  ownerSecret: ownerSecretSchema,
});

export type ShortLinkRecord = z.infer<typeof shortLinkRecordSchema>;
