import {
  decryptSyncLibrary,
  decryptSyncProgress,
  encryptSyncLibrary,
  encryptSyncProgress,
  LIBRARY_SYNC_MAX_BODY_BYTES,
  LIBRARY_SYNC_PATH,
  PROGRESS_SYNC_PATH,
  SYNC_GROUP_ABSENT,
  SYNC_GROUP_HEADER,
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

  const object = await storedPart(capability, "library");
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
    {
      [recap.video.id]: {
        sessionId,
        entryId,
        positionSeconds: 30,
        sequence: 0,
        supersedes: [],
      },
    },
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
    [recap.video.id]: {
      sessionId,
      entryId,
      positionSeconds: 66,
      sequence: 1,
      supersedes: [],
    },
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

  const [storedLibrary, storedProgress] = await Promise.all([
    storedPart(capability, "library"),
    storedPart(capability, "progress"),
  ]);
  expect(storedLibrary?.httpEtag).toBe(saved.headers.get("ETag"));
  expect(await storedLibrary?.text()).toContain(library.data);
  expect(storedProgress?.httpEtag).toBe(read.headers.get("ETag"));
  expect(await storedProgress?.text()).toContain(latest.data);
});

test("racing updates on one revision accept exactly one and keep its content", async () => {
  const capability = newSecret();
  const key = newSecret();
  const create = { "If-None-Match": "*" };
  for (const path of [LIBRARY_SYNC_PATH, PROGRESS_SYNC_PATH]) {
    const bodies = await Promise.all(
      ["first", "second", "third"].map(async (title) =>
        JSON.stringify(
          path === LIBRARY_SYNC_PATH
            ? await encryptSyncLibrary(
                {
                  entries: [
                    {
                      recap: { ...recap, abstract: title },
                      id: crypto.randomUUID(),
                      supersedes: [],
                      savedAt: 1,
                      explicitlySaved: true,
                    },
                  ],
                  tombstones: {},
                },
                key,
              )
            : await encryptSyncProgress({}, key),
        ),
      ),
    );
    const base = await request(capability, create, bodies[0], path);
    const match = { "If-Match": base.headers.get("ETag") ?? "" };

    const raced = await Promise.all(
      bodies.map((body) => request(capability, match, body, path)),
    );
    expect(raced.map((response) => response.status).sort()).toEqual([
      204, 412, 412,
    ]);
    const winner = bodies[raced.findIndex(({ status }) => status === 204)];
    const read = await request(capability, {}, undefined, path);
    expect(read.headers.get("ETag")).toBe(
      raced.find(({ status }) => status === 204)?.headers.get("ETag"),
    );
    expect(syncEnvelopeSchema.parse(await read.json())).toEqual(
      JSON.parse(winner),
    );
  }
});

test("the size limit is enforced for both parts and leaves the last valid copy intact", async () => {
  const capability = newSecret();
  const sealed = (size: number) => `{"data":"${"A".repeat(size)}"}`;
  const largestData = LIBRARY_SYNC_MAX_BODY_BYTES - '{"data":""}'.length - 1;

  for (const path of [LIBRARY_SYNC_PATH, PROGRESS_SYNC_PATH]) {
    const atLimit = await request(
      capability,
      { "If-None-Match": "*" },
      sealed(largestData),
      path,
    );
    expect(atLimit.status).toBe(204);
    const revision = atLimit.headers.get("ETag") ?? "";

    const over = sealed(largestData + 4);
    expect(
      (await request(capability, { "If-Match": revision }, over, path)).status,
    ).toBe(413);
    const streamed = await server.fetch(path, {
      method: "PUT",
      headers: { Authorization: `Bearer ${capability}`, "If-Match": revision },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(over));
          controller.close();
        },
      }),
      duplex: "half",
    } as Parameters<typeof server.fetch>[1]);
    expect(streamed.status).toBe(413);

    const read = await request(capability, {}, undefined, path);
    expect(read.headers.get("ETag")).toBe(revision);
    expect(syncEnvelopeSchema.parse(await read.json()).data).toHaveLength(
      largestData,
    );
  }
});

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const CREATE = { "If-None-Match": "*" };
const PAYLOAD = `{"data":"${"A".repeat(40)}"}`;

test("a progress update renews the whole group for 30 days without rewriting the library", async () => {
  const capability = newSecret();
  await request(capability, CREATE, PAYLOAD);
  const library = await storedPart(capability, "library");
  await expiresIn(capability, DAY_MS);

  const before = Date.now();
  await request(capability, CREATE, PAYLOAD, PROGRESS_SYNC_PATH);

  const { expiresAt } = await groupRecord(capability);
  expect(expiresAt).toBeGreaterThanOrEqual(before + 30 * DAY_MS);
  expect(expiresAt).toBeLessThanOrEqual(Date.now() + 30 * DAY_MS);
  const untouched = await storedPart(capability, "library");
  expect(untouched?.version).toBe(library?.version);
  expect(untouched?.uploaded).toEqual(library?.uploaded);
});

test("neither a read nor a rejected write renews the group", async () => {
  const capability = newSecret();
  const created = await request(capability, CREATE, PAYLOAD);
  await expiresIn(capability, DAY_MS);
  const record = await groupRecord(capability);

  await request(capability);
  await request(capability, {
    "If-None-Match": created.headers.get("ETag") ?? "",
  });
  await request(capability, {}, undefined, PROGRESS_SYNC_PATH);
  expect((await request(capability, CREATE, PAYLOAD)).status).toBe(412);

  expect(await groupRecord(capability)).toEqual(record);
});

test("an empty part of a live group is not reported as an absent group", async () => {
  const capability = newSecret();
  await request(capability, CREATE, PAYLOAD);

  const read = await request(capability, {}, undefined, PROGRESS_SYNC_PATH);

  expect(read.status).toBe(204);
  expect(read.headers.get(SYNC_GROUP_HEADER)).toBeNull();
});

test("an expired group is unavailable and cleanup removes both parts", async () => {
  const expired = newSecret();
  const live = newSecret();
  const revisions: string[] = [];
  for (const path of [LIBRARY_SYNC_PATH, PROGRESS_SYNC_PATH]) {
    const created = await request(expired, CREATE, PAYLOAD, path);
    revisions.push(created.headers.get("ETag") ?? "");
    await request(live, CREATE, PAYLOAD, path);
  }
  const keys = await partKeys(expired);
  expect(keys).toHaveLength(2);
  await expiresIn(expired, -2 * HOUR_MS);

  for (const [index, path] of [
    LIBRARY_SYNC_PATH,
    PROGRESS_SYNC_PATH,
  ].entries()) {
    const read = await request(expired, {}, undefined, path);
    expect(read.status).toBe(204);
    expect(read.headers.get(SYNC_GROUP_HEADER)).toBe(SYNC_GROUP_ABSENT);
    const match = { "If-Match": revisions[index] };
    expect((await request(expired, match, PAYLOAD, path)).status).toBe(412);
  }

  await cleanup(Date.now());

  expect(await partKeys(expired)).toEqual([]);
  expect(await partKeys(live)).toHaveLength(2);
});

test("scheduled cleanup removes a group 30 days after its last change, after a grace period", async () => {
  const capability = newSecret();
  await request(capability, CREATE, PAYLOAD);
  const { expiresAt } = await groupRecord(capability);

  await cleanup(expiresAt);
  expect(await partKeys(capability)).toHaveLength(1);

  await cleanup(expiresAt + HOUR_MS);
  expect(await partKeys(capability)).toEqual([]);
});

test("concurrent recreation of an expired group converges on one new generation", async () => {
  const capability = newSecret();
  await request(capability, CREATE, PAYLOAD);
  const old = await groupRecord(capability);
  await expiresIn(capability, -HOUR_MS / 2);

  const library = await Promise.all([
    request(capability, CREATE, PAYLOAD),
    request(capability, CREATE, PAYLOAD),
  ]);
  expect(library.map((response) => response.status).sort()).toEqual([204, 412]);
  await request(capability, CREATE, PAYLOAD, PROGRESS_SYNC_PATH);

  const { generation } = await groupRecord(capability);
  expect(generation).not.toBe(old.generation);
  await cleanup(Date.now());
  const keys = await partKeys(capability);
  expect(keys).toHaveLength(2);
  expect(keys.every((key) => key.includes(generation))).toBe(true);
});

async function bucket() {
  const { LIBRARY_SYNC } = await server.getWorker<Cloudflare.DevEnv>().getEnv();
  return LIBRARY_SYNC;
}

async function groupId(capability: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(capability),
  );
  return toBase64Url(new Uint8Array(digest));
}

async function groupKey(capability: string) {
  return `v1/group/${await groupId(capability)}`;
}

async function groupRecord(capability: string) {
  const object = await (await bucket()).get(await groupKey(capability));
  return JSON.parse((await object?.text()) ?? "") as {
    generation: string;
    expiresAt: number;
  };
}

async function expiresIn(capability: string, milliseconds: number) {
  const record = await groupRecord(capability);
  await (
    await bucket()
  ).put(
    await groupKey(capability),
    JSON.stringify({ ...record, expiresAt: Date.now() + milliseconds }),
  );
}

async function storedPart(capability: string, part: "library" | "progress") {
  const { generation } = await groupRecord(capability);
  return (await bucket()).get(
    `v1/parts/${await groupId(capability)}/${generation}/${part}`,
  );
}

async function partKeys(capability: string) {
  const { objects } = await (
    await bucket()
  ).list({ prefix: `v1/parts/${await groupId(capability)}/` });
  return objects.map((object) => object.key);
}

async function cleanup(now: number) {
  await server
    .getWorker()
    .scheduled({ cron: "0 3 * * *", scheduledTime: new Date(now) });
}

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
