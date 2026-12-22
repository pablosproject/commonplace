import {
  SYNC_MAX_BODY_BYTES,
  SYNC_DATASETS,
  SYNC_PATH,
  toBase64Url,
  type SyncDataset,
} from "@commonplace/video-util";
import { createTestHarness } from "wrangler";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { SyncGroup } from "./expiryWorker";
import {
  expectApiHeaders,
  newId,
  randomIp,
  server,
  sha256Hex,
} from "./harness";

const serverWithoutSync = createTestHarness({
  workers: [
    {
      config: {
        name: "commonplace-without-sync-test",
        main: "src/index.ts",
        compatibility_date: "2026-11-01",
        ratelimits: [
          {
            name: "READ_LIMITER",
            namespace_id: "1002",
            simple: { limit: 30, period: 60 },
          },
        ],
      },
    },
  ],
});
const expiryServer = createTestHarness({
  workers: [{ configPath: "tests/wrangler.expiry.toml" }],
});

beforeAll(async () => {
  await Promise.all([serverWithoutSync.listen(), expiryServer.listen()]);
});

afterAll(async () => {
  await Promise.all([serverWithoutSync.close(), expiryServer.close()]);
});

describe.each(SYNC_DATASETS)("GET and PUT %s", (dataset) => {
  it("answers 204 when nothing is stored", async () => {
    const response = await get(newKey(), dataset, 1);

    expect(response.status).toBe(204);
    expectApiHeaders(response);
  });

  it("returns the stored record unless the reader has its version", async () => {
    const key = newKey();

    const created = await put(key, dataset, {
      version: 3,
      data: sealed("first"),
    });
    expect(created.status).toBe(204);
    expectApiHeaders(created);

    for (const known of [undefined, 0, 2, 4]) {
      const response = await get(key, dataset, known);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        version: 3,
        data: sealed("first"),
      });
      expectApiHeaders(response);
    }

    const unchanged = await get(key, dataset, 3);
    expect(unchanged.status).toBe(304);
    expectApiHeaders(unchanged);
  });

  it("refuses equal and older versions without changing the record", async () => {
    const key = newKey();
    await put(key, dataset, { version: 5, data: sealed("current") });

    for (const version of [5, 4, 1]) {
      const response = await put(key, dataset, {
        version,
        data: sealed("stale"),
      });
      expect(response.status).toBe(409);
      expectApiHeaders(response);
    }
    expect(await stored(key, dataset)).toEqual({
      version: 5,
      data: sealed("current"),
    });

    expect(
      (await put(key, dataset, { version: 9, data: sealed("next") })).status,
    ).toBe(204);
    expect(await stored(key, dataset)).toEqual({
      version: 9,
      data: sealed("next"),
    });
  });

  it("accepts exactly one of the simultaneous writes of one version", async () => {
    const key = newKey();

    for (const version of [1, 2]) {
      const bodies = ["a", "b", "c", "d"].map((name) =>
        sealed(`${name}${version}`),
      );
      const responses = await Promise.all(
        bodies.map((data) => put(key, dataset, { version, data })),
      );

      const statuses = responses.map((response) => response.status);
      expect([...statuses].sort()).toEqual([204, 409, 409, 409]);
      expect(await stored(key, dataset)).toEqual({
        version,
        data: bodies[statuses.indexOf(204)],
      });
    }
  });

  it("never refuses the highest of simultaneous versions", async () => {
    const versions = [2, 3, 4, 5, 6, 7];

    for (const existing of [false, true]) {
      const key = newKey();
      if (existing) {
        await put(key, dataset, { version: 1, data: sealed("base") });
      }

      const responses = await Promise.all(
        versions.map((version) =>
          put(key, dataset, { version, data: sealed(`v${version}`) }),
        ),
      );

      expect(responses.at(-1)?.status).toBe(204);
      expect(await stored(key, dataset)).toEqual({
        version: 7,
        data: sealed("v7"),
      });
    }
  });

  it("rejects invalid requests without storing anything", async () => {
    const key = newKey();
    const bodies = [
      "not json",
      { data: sealed("abc") },
      { version: 0, data: sealed("abc") },
      { version: 1.5, data: sealed("abc") },
      { version: "1", data: sealed("abc") },
      { version: 1 },
      { version: 1, data: `${sealed("abc")}!` },
      { version: 1, data: sealed("abc"), extra: true },
    ];

    for (const body of bodies) {
      const response = await put(key, dataset, body);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "Invalid request" });
      expectApiHeaders(response);
    }
    for (const tag of ["1", '"01"', '"a"', "*", 'W/"1"']) {
      const response = await server.fetch(`${SYNC_PATH}/${dataset}`, {
        headers: {
          Authorization: `Bearer ${key}`,
          "If-None-Match": tag,
          "CF-Connecting-IP": randomIp(),
        },
      });
      expect(response.status).toBe(400);
    }
    expect((await get(key, dataset)).status).toBe(204);
  });

  it("requires a well-formed pairing key", async () => {
    for (const authorization of [
      undefined,
      newKey(),
      `Basic ${newKey()}`,
      "Bearer short",
      `Bearer ${"!".repeat(43)}`,
    ]) {
      const response = await server.fetch(`${SYNC_PATH}/${dataset}`, {
        headers: {
          ...(authorization ? { Authorization: authorization } : {}),
          "CF-Connecting-IP": randomIp(),
        },
      });
      expect(response.status).toBe(401);
      expectApiHeaders(response);
    }
  });

  it("accepts a body of 1 MiB and refuses a larger one", async () => {
    const key = newKey();
    const data = "A".repeat(SYNC_MAX_BODY_BYTES - 100);
    const body = (version: number, bytes: number) =>
      JSON.stringify({ version, data }).padEnd(bytes);
    expect((await put(key, dataset, body(1, SYNC_MAX_BODY_BYTES))).status).toBe(
      204,
    );

    const response = await put(key, dataset, body(2, SYNC_MAX_BODY_BYTES + 1));

    expect(response.status).toBe(413);
    expectApiHeaders(response);
    expect(await stored(key, dataset)).toEqual({ version: 1, data });
  });

  it("refuses a larger body that arrives as a stream without a length", async () => {
    const key = newKey();
    const chunk = new TextEncoder().encode("A".repeat(SYNC_MAX_BODY_BYTES / 2));
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(chunk);
        controller.enqueue(chunk);
        controller.enqueue(new Uint8Array(1));
        controller.close();
      },
    });

    const response = await server.fetch(`${SYNC_PATH}/${dataset}`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        "CF-Connecting-IP": randomIp(),
      },
      body,
      duplex: "half",
    } as Parameters<typeof server.fetch>[1]);

    expect(response.status).toBe(413);
    expectApiHeaders(response);
  });
});

describe("sync storage", () => {
  it("keeps groups and datasets apart, under the hashed pairing key", async () => {
    const first = newKey();
    const second = newKey();
    await put(first, "library", { version: 2, data: sealed("library") });

    expect((await get(second, "library")).status).toBe(204);
    expect((await get(first, "progress")).status).toBe(204);
    expect(
      (await put(first, "progress", { version: 1, data: sealed("progress") }))
        .status,
    ).toBe(204);
    expect(
      (await put(second, "library", { version: 1, data: sealed("other") }))
        .status,
    ).toBe(204);
    expect(await stored(first, "library")).toEqual({
      version: 2,
      data: sealed("library"),
    });
  });

  it("stores nothing when an unknown group is read", async () => {
    const key = newKey();

    expect((await get(key, "library")).status).toBe(204);

    expect(await tables(server, key)).toEqual(["__miniflare_do_name"]);
  });

  it("has no other datasets", async () => {
    const response = await server.fetch(`${SYNC_PATH}/settings`, {
      headers: {
        Authorization: `Bearer ${newKey()}`,
        "CF-Connecting-IP": randomIp(),
      },
    });

    expect(response.status).toBe(404);
  });
});

describe("expiry", () => {
  const retention = 30 * 24 * 60 * 60 * 1000;

  it("moves 30 days past the last accepted write of either dataset", async () => {
    const key = newKey();
    const group = await expiringGroup(key);

    const before = Date.now();
    await put(key, "library", { version: 1, data: sealed("a") }, expiryServer);
    const first = (await group.alarmTime()) ?? 0;
    expect(first).toBeGreaterThanOrEqual(before + retention);
    expect(first).toBeLessThanOrEqual(Date.now() + retention);

    await get(key, "library", undefined, expiryServer);
    const refused = await put(
      key,
      "library",
      { version: 1, data: sealed("b") },
      expiryServer,
    );
    expect(refused.status).toBe(409);
    expect(await group.alarmTime()).toBe(first);

    let previous = first;
    for (const [dataset, version] of [
      ["progress", 1],
      ["library", 2],
    ] as const) {
      await vi.waitFor(() =>
        expect(Date.now()).toBeGreaterThan(previous - retention),
      );
      await put(key, dataset, { version, data: sealed("c") }, expiryServer);
      const next = (await group.alarmTime()) ?? 0;
      expect(next).toBeGreaterThan(previous);
      previous = next;
    }
  });

  it("deletes everything when the alarm fires", async () => {
    const key = newKey();
    const group = await expiringGroup(key);
    for (const dataset of SYNC_DATASETS) {
      await put(
        key,
        dataset,
        { version: 4, data: sealed(dataset) },
        expiryServer,
      );
    }

    await group.expireNow();

    await vi.waitFor(async () => {
      for (const dataset of SYNC_DATASETS) {
        const response = await get(key, dataset, 4, expiryServer);
        expect(response.status).toBe(204);
      }
    });
    expect(await tables(expiryServer, key)).toEqual([]);
    expect(await group.alarmTime()).toBeNull();

    const again = await put(
      key,
      "library",
      { version: 1, data: sealed("new") },
      expiryServer,
    );
    expect(again.status).toBe(204);
  });
});

describe("when expiry storage fails", () => {
  it("stores neither a record nor a new expiry if the alarm is rejected", async () => {
    const key = newKey();
    const group = await expiringGroup(key);
    await put(key, "library", { version: 1, data: sealed("a") }, expiryServer);
    const alarm = await group.alarmTime();

    await group.breakStorage("setAlarm");
    for (const [dataset, version] of [
      ["library", 2],
      ["progress", 1],
    ] as const) {
      const body = { version, data: sealed("b") };
      expect((await put(key, dataset, body, expiryServer)).status).toBe(500);
    }

    const library = await get(key, "library", undefined, expiryServer);
    expect(await library.json()).toEqual({ version: 1, data: sealed("a") });
    const progress = await get(key, "progress", undefined, expiryServer);
    expect(progress.status).toBe(204);
    expect(await group.alarmTime()).toBe(alarm);
  });

  it("tries to delete again a day later", async () => {
    const day = 24 * 60 * 60 * 1000;
    const key = newKey();
    const group = await expiringGroup(key);
    await put(key, "library", { version: 1, data: sealed("a") }, expiryServer);

    await group.breakStorage("deleteAll");
    const before = Date.now();
    await group.expireNow();

    await vi.waitFor(async () => {
      const next = (await group.alarmTime()) ?? 0;
      expect(next).toBeGreaterThanOrEqual(before + day);
      expect(next).toBeLessThanOrEqual(Date.now() + day);
    });
  });
});

describe("write limit", () => {
  it("refuses the 21st write from one IP and still answers reads", async () => {
    const key = newKey();
    const ip = randomIp();
    const statuses: number[] = [];

    for (let version = 1; version <= 21; version++) {
      const response = await put(
        key,
        "progress",
        { version, data: sealed("position") },
        server,
        ip,
      );
      statuses.push(response.status);
    }

    expect(statuses).toEqual([...Array<number>(20).fill(204), 429]);
    const read = await server.fetch(`${SYNC_PATH}/progress`, {
      headers: { Authorization: `Bearer ${key}`, "CF-Connecting-IP": ip },
    });
    expect(read.status).toBe(200);
  });
});

describe("read limit", () => {
  it("shares the 30 reads per IP with short links, even without authorization", async () => {
    const headers = { "CF-Connecting-IP": randomIp() };

    for (let request = 0; request < 30; request++) {
      const response = await server.fetch(`${SYNC_PATH}/library`, { headers });
      expect(response.status).toBe(401);
      expectApiHeaders(response);
    }

    for (const path of [`${SYNC_PATH}/library`, `/api/r/${newId()}`]) {
      const response = await server.fetch(path, { headers });
      expect(response.status).toBe(429);
      expect(response.headers.get("Retry-After")).toBe("60");
      expectApiHeaders(response);
    }
  });
});

describe("without the sync binding", () => {
  it("answers 404 to writes", async () => {
    const response = await put(
      newKey(),
      "library",
      { version: 1, data: sealed("a") },
      serverWithoutSync,
    );

    expect(response.status).toBe(404);
  });

  it("answers 404, then 429 once the read limit is reached", async () => {
    const headers = {
      Authorization: `Bearer ${newKey()}`,
      "CF-Connecting-IP": randomIp(),
    };
    const statuses: number[] = [];

    for (let request = 0; request < 31; request++) {
      const response = await serverWithoutSync.fetch(`${SYNC_PATH}/library`, {
        headers,
      });
      statuses.push(response.status);
    }

    expect(statuses).toEqual([...Array<number>(30).fill(404), 429]);
  });
});

function newKey() {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

function sealed(label: string) {
  return Buffer.from(label.padEnd(48)).toString("base64url");
}

function get(
  key: string,
  dataset: SyncDataset,
  known?: number,
  target = server,
) {
  return target.fetch(`${SYNC_PATH}/${dataset}`, {
    headers: {
      Authorization: `Bearer ${key}`,
      "CF-Connecting-IP": randomIp(),
      ...(known === undefined ? {} : { "If-None-Match": `"${known}"` }),
    },
  });
}

function put(
  key: string,
  dataset: SyncDataset,
  body: unknown,
  target = server,
  ip = randomIp(),
) {
  return target.fetch(`${SYNC_PATH}/${dataset}`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      "CF-Connecting-IP": ip,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function stored(key: string, dataset: SyncDataset) {
  return (await get(key, dataset)).json();
}

function groupName(key: string) {
  return Buffer.from(sha256Hex(key), "hex").toString("base64url");
}

async function expiringGroup(key: string) {
  const { LIBRARY_SYNC } = await expiryServer
    .getWorker<{ LIBRARY_SYNC: DurableObjectNamespace<SyncGroup> }>()
    .getEnv();

  return LIBRARY_SYNC.getByName(groupName(key));
}

async function tables(target: typeof server, key: string) {
  const storage = await target
    .getWorker<Cloudflare.DevEnv>()
    .getDurableObjectStorage("LIBRARY_SYNC", { name: groupName(key) });
  const rows = await storage.exec(
    "SELECT name FROM sqlite_master WHERE type = 'table'",
  );

  return rows.map((row) => row.name);
}
