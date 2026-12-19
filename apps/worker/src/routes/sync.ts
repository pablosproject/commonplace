import {
  SYNC_MAX_BODY_BYTES,
  SYNC_DATASETS,
  syncRecordSchema,
  syncSecretSchema,
  toBase64Url,
  type SyncDataset,
} from "@commonplace/video-util";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import { rateLimit } from "./rateLimit";
import { sha256 } from "./sha256";
import type { SyncGroup } from "./syncGroup";

const PART_ROUTE = `/:part{${SYNC_DATASETS.join("|")}}`;
const versionTagSchema = z.string().regex(/^"(0|[1-9]\d*)"$/);
const invalidRequest = { error: "Invalid request" };

type SyncEnv = {
  Bindings: Env;
  Variables: { group: DurableObjectStub<SyncGroup>; part: SyncDataset };
};

const authorizeGroup = createMiddleware<SyncEnv>(async (c, next) => {
  const groups = c.env.LIBRARY_SYNC;
  if (!groups) {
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
  c.set("group", groups.getByName(group));
  c.set("part", c.req.param("part") as SyncDataset);

  return next();
});

export const librarySync = new Hono<SyncEnv>();

librarySync.get(
  PART_ROUTE,
  rateLimit("READ_LIMITER"),
  authorizeGroup,
  async (c) => {
    const known = c.req.header("If-None-Match");
    if (known !== undefined && !versionTagSchema.safeParse(known).success) {
      return c.json(invalidRequest, 400);
    }

    const record = await c.var.group.read(c.var.part);
    if (!record) {
      return c.body(null, 204);
    }

    if (known === `"${record.version}"`) {
      return c.body(null, 304);
    }

    return c.json({ version: record.version, data: record.data });
  },
);

librarySync.put(
  PART_ROUTE,
  authorizeGroup,
  rateLimit("SYNC_WRITE_LIMITER"),
  bodyLimit({
    maxSize: SYNC_MAX_BODY_BYTES,
    onError: (c) => c.json({ error: "Request body too large" }, 413),
  }),
  async (c) => {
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

    const written = await c.var.group.write(c.var.part, record.data);
    if (!written) {
      return c.json({ error: "A newer version is already stored" }, 409);
    }

    return c.body(null, 204);
  },
);
