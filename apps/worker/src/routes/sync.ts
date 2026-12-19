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
import { validator } from "hono/validator";
import { z } from "zod";
import { rateLimit } from "../middleware/rateLimit";
import { sha256 } from "../lib/sha256";
import type { SyncGroup } from "../syncGroup";

const DATASET_ROUTE = `/:dataset{${SYNC_DATASETS.join("|")}}`;
const versionTagSchema = z.string().regex(/^"(0|[1-9]\d*)"$/);
const invalidRequest = { error: "Invalid request" };

type SyncEnv = {
  Bindings: Env;
  Variables: { group: DurableObjectStub<SyncGroup>; dataset: SyncDataset };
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
  c.set("dataset", c.req.param("dataset") as SyncDataset);

  return next();
});

export const syncRoutes = new Hono<SyncEnv>();

syncRoutes.get(
  DATASET_ROUTE,
  rateLimit("READ_LIMITER"),
  authorizeGroup,
  async (c) => {
    const known = c.req.header("If-None-Match");
    if (known !== undefined && !versionTagSchema.safeParse(known).success) {
      return c.json(invalidRequest, 400);
    }

    const record = await c.var.group.read(c.var.dataset);
    if (!record) {
      return c.body(null, 204);
    }

    if (known === `"${record.version}"`) {
      return c.body(null, 304);
    }

    return c.json({ version: record.version, data: record.data });
  },
);

syncRoutes.put(
  DATASET_ROUTE,
  authorizeGroup,
  rateLimit("SYNC_WRITE_LIMITER"),
  bodyLimit({
    maxSize: SYNC_MAX_BODY_BYTES,
    onError: (c) => c.json({ error: "Request body too large" }, 413),
  }),
  validator("json", (value, c) => {
    const record = syncRecordSchema.safeParse(value);
    if (!record.success) {
      return c.json(invalidRequest, 400);
    }

    return record.data;
  }),
  async (c) => {
    const written = await c.var.group.write(c.var.dataset, c.req.valid("json"));
    if (!written) {
      return c.json({ error: "A newer version is already stored" }, 409);
    }

    return c.body(null, 204);
  },
);
