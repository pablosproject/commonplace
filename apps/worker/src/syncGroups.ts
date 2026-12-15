import { SYNC_RETENTION_MS } from "@commonplace/video-util";
import { z } from "zod";

const SYNC_CLEANUP_GRACE_MS = 60 * 60 * 1000;
const RENEWAL_RESOLUTION_MS = 60 * 1000;
const PARTS_PREFIX = "v1/parts/";

const groupSchema = z.strictObject({
  generation: z.uuid(),
  expiresAt: z.number().int(),
});

export type SyncPart = "library" | "progress";

export function partKey(group: string, generation: string, part: SyncPart) {
  return `${PARTS_PREFIX}${group}/${generation}/${part}`;
}

export async function readLiveGroup(bucket: R2Bucket, group: string) {
  const record = await readGroup(bucket, group);
  return record && isLive(record) ? record : undefined;
}

export async function openGroup(bucket: R2Bucket, group: string) {
  const record = await readGroup(bucket, group);
  if (record && isLive(record)) {
    return record;
  }

  const created = {
    generation: crypto.randomUUID(),
    expiresAt: Date.now() + SYNC_RETENTION_MS,
  };
  const onlyIf = record
    ? { etagMatches: record.etag }
    : new Headers({ "If-None-Match": "*" });
  if (await writeGroup(bucket, group, created, onlyIf)) {
    return created;
  }

  return readLiveGroup(bucket, group);
}

export async function renewGroup(
  bucket: R2Bucket,
  group: string,
  opened: z.infer<typeof groupSchema>,
) {
  if (isFreshlyRenewed(opened)) {
    return true;
  }

  const { generation } = opened;
  for (;;) {
    const record = await readGroup(bucket, group);
    if (record?.generation !== generation) {
      return false;
    }

    if (isFreshlyRenewed(record)) {
      return true;
    }

    const renewed = { generation, expiresAt: Date.now() + SYNC_RETENTION_MS };
    if (
      await writeGroup(bucket, group, renewed, { etagMatches: record.etag })
    ) {
      return true;
    }
  }
}

export async function deleteExpiredSyncParts(bucket: R2Bucket, now: number) {
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: PARTS_PREFIX, cursor });
    const groups = new Map<string, Awaited<ReturnType<typeof readGroup>>>();
    const expired: string[] = [];
    for (const { key } of page.objects) {
      const [group, generation] = key.slice(PARTS_PREFIX.length).split("/");
      if (!groups.has(group)) {
        groups.set(group, await readGroup(bucket, group));
      }

      const record = groups.get(group);
      if (
        record?.generation !== generation ||
        record.expiresAt + SYNC_CLEANUP_GRACE_MS <= now
      ) {
        expired.push(key);
      }
    }

    if (expired.length) {
      await bucket.delete(expired);
    }

    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

function isLive({ expiresAt }: z.infer<typeof groupSchema>) {
  return expiresAt > Date.now();
}

function isFreshlyRenewed({ expiresAt }: z.infer<typeof groupSchema>) {
  return Date.now() + SYNC_RETENTION_MS - expiresAt < RENEWAL_RESOLUTION_MS;
}

function groupKey(group: string) {
  return `v1/group/${group}`;
}

async function readGroup(bucket: R2Bucket, group: string) {
  const object = await bucket.get(groupKey(group));
  if (!object) {
    return undefined;
  }

  return { ...groupSchema.parse(await object.json()), etag: object.etag };
}

function writeGroup(
  bucket: R2Bucket,
  group: string,
  record: z.infer<typeof groupSchema>,
  onlyIf: R2Conditional | Headers,
) {
  return bucket.put(groupKey(group), JSON.stringify(record), { onlyIf });
}
