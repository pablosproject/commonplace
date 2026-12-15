import { z } from "zod";
import {
  decryptJson,
  encryptedJsonSchema,
  encryptJson,
} from "./encrypted-json.js";
import { recapSchema, validRecapSchema } from "./recap.js";

export const LIBRARY_SYNC_RESOURCE = "/sync/v1/library";
export const LIBRARY_SYNC_PATH = `/api${LIBRARY_SYNC_RESOURCE}`;
export const PROGRESS_SYNC_RESOURCE = "/sync/v1/progress";
export const PROGRESS_SYNC_PATH = `/api${PROGRESS_SYNC_RESOURCE}`;
export const SYNC_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const SYNC_GROUP_HEADER = "Sync-Group";
export const SYNC_GROUP_ABSENT = "absent";
export const LIBRARY_SYNC_MAX_BODY_BYTES = 1024 * 1024;
export const SYNC_MAX_PLAINTEXT_BYTES = 8 * 1024 * 1024;
export const PLAYBACK_SESSION_HISTORY = 16;
export const syncSecretSchema = z.base64url().length(43);
export const syncRevisionSchema = z
  .string()
  .regex(/^"[-A-Za-z0-9._~]{1,128}"$/);
export const syncEnvelopeSchema = z.strictObject({
  data: encryptedJsonSchema,
});

const videoIdSchema = recapSchema.shape.video.shape.id;
const timestampSchema = z.number().int().nonnegative();
const changeIdsSchema = z.array(z.uuid());

export const syncEntrySchema = z.strictObject({
  recap: validRecapSchema,
  id: z.uuid(),
  supersedes: changeIdsSchema,
  savedAt: timestampSchema,
  explicitlySaved: z.boolean(),
});
export const tombstonesSchema = z.record(videoIdSchema, changeIdsSchema);
export const playbackPositionSchema = z.strictObject({
  sessionId: z.uuid(),
  positionSeconds: z.number().int().nonnegative(),
  sequence: z.number().int().nonnegative().default(0),
  playedAt: timestampSchema.optional(),
  supersedes: z.array(z.uuid()).max(PLAYBACK_SESSION_HISTORY).default([]),
});

const progressPayloadSchema = z.strictObject({
  v: z.literal(2),
  progress: z.record(
    videoIdSchema,
    playbackPositionSchema.extend({ entryId: z.uuid() }),
  ),
});
const libraryPayloadSchema = z.strictObject({
  v: z.literal(2),
  entries: z.array(syncEntrySchema),
  tombstones: tombstonesSchema,
});
export type SyncProgress = z.infer<typeof progressPayloadSchema>["progress"];
export type SyncLibrary = Omit<z.infer<typeof libraryPayloadSchema>, "v">;

const PROGRESS_CONTEXT = "commonplace.sync.v1.progress";
const LIBRARY_CONTEXT = "commonplace.sync.v1.library";

export async function encryptSyncLibrary(library: SyncLibrary, key: string) {
  const payload = libraryPayloadSchema.parse({ v: 2, ...library });
  const data = await encryptJson(
    payload,
    key,
    LIBRARY_CONTEXT,
    SYNC_MAX_PLAINTEXT_BYTES,
  );
  return { data };
}

export async function decryptSyncLibrary(
  data: string,
  key: string,
): Promise<SyncLibrary> {
  const payload = await decryptJson(
    data,
    key,
    LIBRARY_CONTEXT,
    SYNC_MAX_PLAINTEXT_BYTES,
  );
  const { entries, tombstones } = libraryPayloadSchema.parse(payload);
  return { entries, tombstones };
}

export async function encryptSyncProgress(progress: SyncProgress, key: string) {
  const payload = progressPayloadSchema.parse({ v: 2, progress });
  const data = await encryptJson(
    payload,
    key,
    PROGRESS_CONTEXT,
    SYNC_MAX_PLAINTEXT_BYTES,
  );
  return { data };
}

export async function decryptSyncProgress(data: string, key: string) {
  const payload = await decryptJson(
    data,
    key,
    PROGRESS_CONTEXT,
    SYNC_MAX_PLAINTEXT_BYTES,
  );
  return progressPayloadSchema.parse(payload).progress;
}
