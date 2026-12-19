import {
  decryptJson,
  encryptJson,
  PayloadTooLargeError,
  SYNC_MAX_BODY_BYTES,
  SYNC_PATH,
  syncRecordSchema,
  type SyncDataset,
} from "@commonplace/video-util";
import { z } from "zod";
import { syncLog } from "./syncLog";

const REQUEST_TIMEOUT_MS = 5000;
const MAX_PLAINTEXT_BYTES = 8 * 1024 * 1024;

export async function readDataset<T>(
  dataset: SyncDataset,
  schema: z.ZodType<T>,
  pairing: string,
  version: number,
) {
  const [pairingKey, encryptionKey] = pairing.split(".");
  const response = await request(dataset, pairingKey, {
    headers: version ? { "If-None-Match": `"${version}"` } : {},
  });
  syncLog("read", { dataset, version, status: response.status });

  if (response.status === 304) {
    return { status: "unchanged" as const };
  }

  if (response.status === 204) {
    return { status: "absent" as const };
  }

  if (response.status !== 200) {
    throw new Error("Could not read the synced data");
  }

  const record = syncRecordSchema.parse(await response.json());
  const value = schema.parse(
    await decryptJson(record.data, encryptionKey, MAX_PLAINTEXT_BYTES),
  );
  return { status: "found" as const, version: record.version, value };
}

// Resolves to false when another device wrote first.
export async function writeDataset(
  dataset: SyncDataset,
  pairing: string,
  version: number,
  value: unknown,
) {
  const [pairingKey, encryptionKey] = pairing.split(".");
  const data = await encryptJson(value, encryptionKey, MAX_PLAINTEXT_BYTES);
  const body = JSON.stringify({ version, data });
  if (body.length > SYNC_MAX_BODY_BYTES) {
    throw new PayloadTooLargeError();
  }

  const response = await request(dataset, pairingKey, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body,
  });
  syncLog("upload", {
    dataset,
    version,
    bytes: body.length,
    status: response.status,
  });

  if (response.status === 413) {
    throw new PayloadTooLargeError();
  }

  if (response.status !== 204 && response.status !== 409) {
    throw new Error("Could not send the synced data");
  }

  return response.status === 204;
}

function request(
  dataset: SyncDataset,
  pairingKey: string,
  init: RequestInit & { headers: Record<string, string> },
) {
  return fetch(`${SYNC_PATH}/${dataset}`, {
    ...init,
    headers: { ...init.headers, Authorization: `Bearer ${pairingKey}` },
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}
