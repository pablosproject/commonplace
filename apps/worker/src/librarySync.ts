import {
  SYNC_MAX_BODY_BYTES,
  SYNC_PARTS,
  syncRecordSchema,
  syncSecretSchema,
  toBase64Url,
} from "@commonplace/video-util";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import { rateLimit } from "./rateLimit";
import { sha256 } from "./sha256";

const PART_ROUTE = `/:part{${SYNC_PARTS.join("|")}}`;
const versionTagSchema = z.string().regex(/^"(0|[1-9]\d*)"$/);
const invalidRequest = { error: "Invalid request" };

type SyncEnv = {
  Bindings: Env;
  Variables: { bucket: R2Bucket; key: string };
};

const authorizeGroup = createMiddleware<SyncEnv>(async (c, next) => {
  const bucket = c.env.LIBRARY_SYNC;
  if (!bucket) {
    return c.json({ error: "Not found" }, 404);
  }

  const authorization = c.req.header("Authorization") ?? "";
  const pairingKey = syncSecretSchema.safeParse(
    authorization.startsWith("Bearer ") ? authorization.slice(7) : null,
  );
  if (!pairingKey.success) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const group = toBase64Url(await sha256(pairingKey.data));
  c.set("bucket", bucket);
  c.set("key", `v1/${group}/${c.req.param("part")}`);

  return next();
});

export const librarySync = new Hono<SyncEnv>();

librarySync.use(
  PART_ROUTE,
  rateLimit("READ_LIMITER"),
  bodyLimit({
    maxSize: SYNC_MAX_BODY_BYTES,
    onError: (c) => c.json({ error: "Request body too large" }, 413),
  }),
  authorizeGroup,
);

librarySync.get(PART_ROUTE, async (c) => {
  const known = c.req.header("If-None-Match");
  if (known !== undefined && !versionTagSchema.safeParse(known).success) {
    return c.json(invalidRequest, 400);
  }

  const object = await c.var.bucket.get(c.var.key);
  if (!object) {
    return c.body(null, 204);
  }

  const version = Number(object.customMetadata?.version);
  if (known === `"${version}"`) {
    return c.body(null, 304);
  }

  return c.json({ version, data: await object.text() });
});

librarySync.put(PART_ROUTE, async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json(invalidRequest, 400);
  }

  const record = syncRecordSchema.safeParse(body);
  if (!record.success) {
    return c.json(invalidRequest, 400);
  }

  const written = await writeNewer(c.var.bucket, c.var.key, record.data);
  if (!written) {
    return c.json({ error: "A newer version is already stored" }, 409);
  }

  return c.body(null, 204);
});

async function writeNewer(
  bucket: R2Bucket,
  key: string,
  { version, data }: z.infer<typeof syncRecordSchema>,
) {
  // A lost conditional write may have been beaten by a lower version.
  for (;;) {
    const current = await bucket.head(key);
    if (current && Number(current.customMetadata?.version) >= version) {
      return false;
    }

    // The ETag condition covers the gap between the version check and the write.
    const written = await bucket.put(key, data, {
      customMetadata: { version: String(version) },
      onlyIf: current
        ? { etagMatches: current.etag }
        : new Headers({ "If-None-Match": "*" }),
    });
    if (written) {
      return true;
    }
  }
}
