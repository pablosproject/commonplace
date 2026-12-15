import {
  decryptSyncLibrary,
  decryptSyncProgress,
  encryptSyncLibrary,
  encryptSyncProgress,
  LIBRARY_SYNC_MAX_BODY_BYTES,
  LIBRARY_SYNC_PATH,
  PROGRESS_SYNC_PATH,
  syncEnvelopeSchema,
  toBase64Url,
  validRecapSchema,
} from "@commonplace/video-util";
import { createTestHarness } from "wrangler";
import { afterAll, beforeAll, expect, test } from "vitest";
import sample from "../../../data/samples/_lfpEy_9vf0/video-recap-data.json";

const server = createTestHarness({
  workers: [{ configPath: "../../wrangler.toml", env: "dev" }],
});
const recap = validRecapSchema.parse(sample);
const entryId = crypto.randomUUID();

function syncLibrary() {
  return {
    entries: [
      { recap, id: entryId, supersedes: [], savedAt: 1, explicitlySaved: true },
    ],
    tombstones: {},
  };
}

beforeAll(async () => {
  await server.listen();
});

afterAll(async () => {
  await server.close();
});

test("an authorized reader can retrieve a full encrypted recap from private R2", async () => {
  const capability = newSecret();
  const key = newSecret();
  const envelope = await encryptSyncLibrary(syncLibrary(), key);
  const body = JSON.stringify(envelope);
  const created = await request(capability, { "If-None-Match": "*" }, body);
  expect(created.status).toBe(204);
  const revision = created.headers.get("ETag") ?? "";

  const { LIBRARY_SYNC } = await server.getWorker<Cloudflare.DevEnv>().getEnv();
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(capability),
  );
  const object = await LIBRARY_SYNC.get(
    `v1/library/${toBase64Url(new Uint8Array(digest))}`,
  );
  expect(object?.httpEtag).toBe(revision);
  const stored = await object?.text();
  expect(stored).toContain(envelope.data);
  expect(stored).not.toContain(recap.video.title);
  expect(stored).not.toContain(key);
  expect(stored).not.toContain(capability);

  const read = await request(capability);
  expect(read.status).toBe(200);
  expect(read.headers.get("Cache-Control")).toBe("no-store");
  expect(read.headers.get("ETag")).toBe(revision);
  const { data } = syncEnvelopeSchema.parse(await read.json());
  expect(data).toBe(envelope.data);
  expect(await decryptSyncLibrary(data, key)).toEqual(syncLibrary());
  await expect(decryptSyncLibrary(data, newSecret())).rejects.toThrow();
  expect(
    (await request(capability, { "If-None-Match": revision })).status,
  ).toBe(304);
  expect((await request(newSecret())).status).toBe(204);
  expect((await server.fetch(LIBRARY_SYNC_PATH)).status).toBe(401);
});

test("requires an expected revision and preserves the winning write", async () => {
  const capability = newSecret();
  const key = newSecret();
  const body = JSON.stringify(await encryptSyncLibrary(syncLibrary(), key));
  expect((await request(capability, {}, body)).status).toBe(428);

  const create = { "If-None-Match": "*" };
  const responses = await Promise.all([
    request(capability, create, body),
    request(capability, create, body),
  ]);
  expect(responses.map((response) => response.status).sort()).toEqual([
    204, 412,
  ]);
  const initial = await request(capability);
  const revision = initial.headers.get("ETag") ?? "";
  const match = { "If-Match": revision };

  expect((await request(capability, match, '{"data":"oops"}')).status).toBe(
    400,
  );
  const oversized = JSON.stringify({
    data: "A".repeat(LIBRARY_SYNC_MAX_BODY_BYTES),
  });
  expect((await request(capability, match, oversized)).status).toBe(413);
  expect((await request(capability)).headers.get("ETag")).toBe(revision);

  const updated = await request(capability, match, body);
  expect(updated.status).toBe(204);
  const latest = updated.headers.get("ETag");
  expect(latest).not.toBe(revision);
  expect((await request(capability, match, body)).status).toBe(412);
  expect((await request(capability)).headers.get("ETag")).toBe(latest);
});

test("progress updates keep their own revision and do not rewrite the library in R2", async () => {
  const capability = newSecret();
  const key = newSecret();
  const create = { "If-None-Match": "*" };
  const library = await encryptSyncLibrary(syncLibrary(), key);
  const saved = await request(capability, create, JSON.stringify(library));
  expect(saved.status).toBe(204);
  expect(
    (await request(capability, {}, undefined, PROGRESS_SYNC_PATH)).status,
  ).toBe(204);

  const sessionId = crypto.randomUUID();
  const play = await encryptSyncProgress(
    { [recap.video.id]: { sessionId, entryId, positionSeconds: 30 } },
    key,
  );
  const started = await request(
    capability,
    create,
    JSON.stringify(play),
    PROGRESS_SYNC_PATH,
  );
  expect(started.status).toBe(204);
  const revision = started.headers.get("ETag") ?? "";
  const position = {
    [recap.video.id]: { sessionId, entryId, positionSeconds: 66 },
  };
  const latest = await encryptSyncProgress(position, key);
  expect(
    (
      await request(
        capability,
        { "If-Match": revision },
        JSON.stringify(latest),
        PROGRESS_SYNC_PATH,
      )
    ).status,
  ).toBe(204);
  expect(
    (
      await request(
        capability,
        { "If-Match": revision },
        JSON.stringify(play),
        PROGRESS_SYNC_PATH,
      )
    ).status,
  ).toBe(412);

  const read = await request(capability, {}, undefined, PROGRESS_SYNC_PATH);
  const { data } = syncEnvelopeSchema.parse(await read.json());
  expect(await decryptSyncProgress(data, key)).toEqual(position);
  await expect(decryptSyncLibrary(data, key)).rejects.toThrow();
  await expect(decryptSyncProgress(library.data, key)).rejects.toThrow();
  expect(
    (await request(newSecret(), {}, undefined, PROGRESS_SYNC_PATH)).status,
  ).toBe(204);

  const { LIBRARY_SYNC } = await server.getWorker<Cloudflare.DevEnv>().getEnv();
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(capability),
  );
  const group = toBase64Url(new Uint8Array(digest));
  const [storedLibrary, storedProgress] = await Promise.all([
    LIBRARY_SYNC.get(`v1/library/${group}`),
    LIBRARY_SYNC.get(`v1/progress/${group}`),
  ]);
  expect(storedLibrary?.httpEtag).toBe(saved.headers.get("ETag"));
  expect(await storedLibrary?.text()).toContain(library.data);
  expect(storedProgress?.httpEtag).toBe(read.headers.get("ETag"));
  expect(await storedProgress?.text()).toContain(latest.data);
});

function newSecret() {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

function request(
  capability: string,
  conditions: Record<string, string> = {},
  body?: string,
  path = LIBRARY_SYNC_PATH,
) {
  return server.fetch(path, {
    method: body === undefined ? "GET" : "PUT",
    headers: {
      Authorization: `Bearer ${capability}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...conditions,
    },
    body,
  });
}
