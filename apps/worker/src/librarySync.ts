import {
  LIBRARY_SYNC_MAX_BODY_BYTES,
  syncEnvelopeSchema,
  syncRevisionSchema,
  syncSecretSchema,
  toBase64Url,
} from "@commonplace/video-util";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { rateLimit } from "./rateLimit";

const storedPayloadSchema = syncEnvelopeSchema.extend({ nonce: z.uuid() });

export function syncPayload(part: "library" | "progress") {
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
      const key = `v1/${part}/${toBase64Url(new Uint8Array(digest))}`;

      if (c.req.method === "GET") {
        const revision = c.req.header("If-None-Match");
        if (
          revision !== undefined &&
          !syncRevisionSchema.safeParse(revision).success
        ) {
          return c.json({ error: "Invalid revision" }, 400);
        }

        const object = await bucket.get(key, {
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

      const object = await bucket.put(
        key,
        JSON.stringify({ ...envelope.data, nonce: crypto.randomUUID() }),
        {
          onlyIf,
        },
      );

      if (!object) {
        return c.json({ error: "Sync revision changed" }, 412);
      }

      return c.body(null, 204, { ETag: object.httpEtag });
    },
  );
}
