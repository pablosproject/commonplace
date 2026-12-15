import {
  LIBRARY_SYNC_MAX_BODY_BYTES,
  SYNC_GROUP_ABSENT,
  SYNC_GROUP_HEADER,
  syncEnvelopeSchema,
  syncRevisionSchema,
  syncSecretSchema,
  toBase64Url,
} from "@commonplace/video-util";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { rateLimit } from "./rateLimit";
import {
  openGroup,
  partKey,
  readLiveGroup,
  renewGroup,
  type SyncPart,
} from "./syncGroups";

const storedPayloadSchema = syncEnvelopeSchema.extend({ nonce: z.uuid() });

export function syncPayload(part: SyncPart) {
  const app = new Hono<{ Bindings: Env }>();
  return app.on(
    ["GET", "PUT"],
    "/",
    rateLimit("READ_LIMITER"),
    bodyLimit({
      maxSize: LIBRARY_SYNC_MAX_BODY_BYTES,
      onError: (c) => c.json({ error: "Request body too large" }, 413),
    }),
    async (c) => {
      const bucket = c.env.LIBRARY_SYNC;
      if (!bucket) {
        return c.json({ error: "Not found" }, 404);
      }

      const authorization = c.req.header("Authorization") ?? "";
      const capability = syncSecretSchema.safeParse(
        authorization.startsWith("Bearer ") ? authorization.slice(7) : null,
      );
      if (!capability.success) {
        return c.json({ error: "Unauthorized" }, 401);
      }

      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(capability.data),
      );
      const group = toBase64Url(new Uint8Array(digest));

      if (c.req.method === "GET") {
        const revision = c.req.header("If-None-Match");
        if (
          revision !== undefined &&
          !syncRevisionSchema.safeParse(revision).success
        ) {
          return c.json({ error: "Invalid revision" }, 400);
        }

        const live = await readLiveGroup(bucket, group);
        if (!live) {
          return c.body(null, 204, { [SYNC_GROUP_HEADER]: SYNC_GROUP_ABSENT });
        }

        const object = await bucket.get(partKey(group, live.generation, part), {
          onlyIf: revision
            ? new Headers({ "If-None-Match": revision })
            : undefined,
        });
        if (!object) {
          return c.body(null, 204);
        }

        const headers = { ETag: object.httpEtag };
        if (!("body" in object)) {
          return c.body(null, 304, headers);
        }

        const { data } = storedPayloadSchema.parse(await object.json());
        return c.json({ data }, 200, headers);
      }

      const match = c.req.header("If-Match");
      const missing = c.req.header("If-None-Match");
      const onlyIf = new Headers();
      if (match === undefined && missing === "*") {
        onlyIf.set("If-None-Match", "*");
      } else if (
        missing === undefined &&
        match &&
        syncRevisionSchema.safeParse(match).success
      ) {
        onlyIf.set("If-Match", match);
      } else {
        return c.json({ error: "Expected revision required" }, 428);
      }

      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return c.json({ error: "Invalid request" }, 400);
      }

      const envelope = syncEnvelopeSchema.safeParse(body);
      if (!envelope.success) {
        return c.json({ error: "Invalid request" }, 400);
      }

      const opened = onlyIf.has("If-None-Match")
        ? await openGroup(bucket, group)
        : await readLiveGroup(bucket, group);
      const object =
        opened &&
        (await bucket.put(
          partKey(group, opened.generation, part),
          JSON.stringify({ ...envelope.data, nonce: crypto.randomUUID() }),
          { onlyIf },
        ));

      if (!object || !(await renewGroup(bucket, group, opened))) {
        return c.json({ error: "Sync revision changed" }, 412);
      }

      return c.body(null, 204, { ETag: object.httpEtag });
    },
  );
}
