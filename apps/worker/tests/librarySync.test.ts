import {
  SYNC_MAX_BODY_BYTES,
  SYNC_PARTS,
  SYNC_PATH,
  toBase64Url,
  type SyncPart,
} from "@commonplace/video-util";
import { createTestHarness } from "wrangler";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  expectApiHeaders,
  randomIp,
  server as serverWithoutBucket,
  sha256Hex,
} from "./harness";

const server = createTestHarness({
  workers: [{ configPath: "../../wrangler.toml", env: "dev" }],
});

beforeAll(async () => {
  await server.listen();
});

afterAll(async () => {
  await server.close();
});

describe.each(SYNC_PARTS)("GET and PUT %s", (part) => {
  it("answers 204 when nothing is stored", async () => {
    const response = await get(newKey(), part, 1);

    expect(response.status).toBe(204);
    expectApiHeaders(response);
  });

  it("returns the stored record unless the reader has its version", async () => {
    const key = newKey();

    const created = await put(key, part, { version: 3, data: sealed("first") });
    expect(created.status).toBe(204);
    expectApiHeaders(created);

    for (const known of [undefined, 0, 2, 4]) {
      const response = await get(key, part, known);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        version: 3,
        data: sealed("first"),
      });
      expectApiHeaders(response);
    }

    const unchanged = await get(key, part, 3);
    expect(unchanged.status).toBe(304);
    expectApiHeaders(unchanged);
  });

  it("refuses equal and older versions without changing the record", async () => {
    const key = newKey();
    await put(key, part, { version: 5, data: sealed("current") });

    for (const version of [5, 4, 1]) {
      const response = await put(key, part, { version, data: sealed("stale") });
      expect(response.status).toBe(409);
      expectApiHeaders(response);
    }
    expect(await stored(key, part)).toEqual({
      version: 5,
      data: sealed("current"),
    });

    expect(
      (await put(key, part, { version: 9, data: sealed("next") })).status,
    ).toBe(204);
    expect(await stored(key, part)).toEqual({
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
        bodies.map((data) => put(key, part, { version, data })),
      );

      const statuses = responses.map((response) => response.status);
      expect([...statuses].sort()).toEqual([204, 409, 409, 409]);
      expect(await stored(key, part)).toEqual({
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
        await put(key, part, { version: 1, data: sealed("base") });
      }

      const responses = await Promise.all(
        versions.map((version) =>
          put(key, part, { version, data: sealed(`v${version}`) }),
        ),
      );

      expect(responses.at(-1)?.status).toBe(204);
      expect(await stored(key, part)).toEqual({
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
      const response = await put(key, part, body);
      expect(response.status).toBe(400);
      expectApiHeaders(response);
    }
    for (const tag of ["1", '"01"', '"a"', "*", 'W/"1"']) {
      const response = await server.fetch(`${SYNC_PATH}/${part}`, {
        headers: { Authorization: `Bearer ${key}`, "If-None-Match": tag },
      });
      expect(response.status).toBe(400);
    }
    expect((await get(key, part)).status).toBe(204);
  });

  it("requires a well-formed pairing key", async () => {
    for (const authorization of [
      undefined,
      newKey(),
      `Basic ${newKey()}`,
      "Bearer short",
      `Bearer ${"!".repeat(43)}`,
    ]) {
      const response = await server.fetch(`${SYNC_PATH}/${part}`, {
        headers: authorization ? { Authorization: authorization } : {},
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
    expect((await put(key, part, body(1, SYNC_MAX_BODY_BYTES))).status).toBe(
      204,
    );

    const response = await put(key, part, body(2, SYNC_MAX_BODY_BYTES + 1));

    expect(response.status).toBe(413);
    expectApiHeaders(response);
    expect(await stored(key, part)).toEqual({ version: 1, data });
  });
});

describe("sync storage", () => {
  it("keeps groups and parts apart, under the hashed pairing key", async () => {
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

    const { LIBRARY_SYNC } = await server
      .getWorker<Cloudflare.DevEnv>()
      .getEnv();
    const hash = Buffer.from(sha256Hex(first), "hex").toString("base64url");
    const { objects } = await LIBRARY_SYNC.list({ prefix: `v1/${hash}/` });
    expect(objects.map((object) => object.key)).toEqual([
      `v1/${hash}/library`,
      `v1/${hash}/progress`,
    ]);
    const object = await LIBRARY_SYNC.get(`v1/${hash}/library`);
    expect(await object?.text()).toBe(sealed("library"));
    expect(object?.customMetadata).toEqual({ version: "2" });
  });

  it("has no other parts", async () => {
    const response = await server.fetch(`${SYNC_PATH}/settings`, {
      headers: { Authorization: `Bearer ${newKey()}` },
    });

    expect(response.status).toBe(404);
  });
});

describe("without the R2 binding", () => {
  it("answers 404, then 429 once the read limit is reached", async () => {
    const headers = {
      Authorization: `Bearer ${newKey()}`,
      "CF-Connecting-IP": randomIp(),
    };
    const statuses: number[] = [];

    for (let request = 0; request < 31; request++) {
      const response = await serverWithoutBucket.fetch(`${SYNC_PATH}/library`, {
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

function get(key: string, part: SyncPart, known?: number) {
  return server.fetch(`${SYNC_PATH}/${part}`, {
    headers: {
      Authorization: `Bearer ${key}`,
      ...(known === undefined ? {} : { "If-None-Match": `"${known}"` }),
    },
  });
}

function put(key: string, part: SyncPart, body: unknown) {
  return server.fetch(`${SYNC_PATH}/${part}`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function stored(key: string, part: SyncPart) {
  return (await get(key, part)).json();
}
