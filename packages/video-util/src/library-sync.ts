import { z } from "zod";
import { encryptedJsonSchema } from "./encrypted-json.js";

export const SYNC_RESOURCE = "/sync/v1";
export const SYNC_PATH = `/api${SYNC_RESOURCE}`;
export const SYNC_DATASETS = ["library", "progress"] as const;
export const SYNC_MAX_BODY_BYTES = 1024 * 1024;

export const syncSecretSchema = z.base64url().length(43);
export const syncRecordSchema = z.strictObject({
  version: z.int().positive(),
  data: encryptedJsonSchema,
});
export type SyncDataset = (typeof SYNC_DATASETS)[number];
