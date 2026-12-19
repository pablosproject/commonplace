import { Blob } from "node:buffer";
import { webcrypto } from "node:crypto";
import { SYNC_MAX_BODY_BYTES, type SyncDataset } from "@commonplace/video-util";
import { vi } from "vitest";

export function syncService() {
  const objects = new Map<string, { version: number; data: string }>();
  const requests: string[] = [];
  const competing = new Map<string, () => unknown>();
  let offline = false;
  let held = Promise.resolve();

  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("Blob", Blob);
  stubLocks();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit) => {
      const method = init.method ?? "GET";
      const dataset = path.slice(path.lastIndexOf("/") + 1) as SyncDataset;
      const request = `${method} ${dataset}`;
      requests.push(request);
      await held;
      if (offline) {
        throw new TypeError("Failed to fetch");
      }

      const write = competing.get(request);
      competing.delete(request);
      await write?.();

      const headers = new Headers(init.headers);
      const key = `${headers.get("Authorization")}/${dataset}`;
      if (method === "GET") {
        const object = objects.get(key);
        if (!object) {
          return new Response(null, { status: 204 });
        }

        return headers.get("If-None-Match") === `"${object.version}"`
          ? new Response(null, { status: 304 })
          : Response.json(object);
      }

      const body = String(init.body);
      if (body.length > SYNC_MAX_BODY_BYTES) {
        return new Response(null, { status: 413 });
      }

      const record = JSON.parse(body);
      if ((objects.get(key)?.version ?? 0) >= record.version) {
        return new Response(null, { status: 409 });
      }

      objects.set(key, record);
      return new Response(null, { status: 204 });
    }),
  );

  return {
    requests,
    goOffline() {
      offline = true;
    },
    goOnline() {
      offline = false;
    },
    hold() {
      let release = () => {};
      held = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
    beforeNext(request: string, write: () => unknown) {
      competing.set(request, write);
    },
    expire(dataset: SyncDataset) {
      for (const key of objects.keys()) {
        if (key.endsWith(`/${dataset}`)) {
          objects.delete(key);
        }
      }
    },
    object(dataset: SyncDataset) {
      return [...objects].find(([key]) => key.endsWith(`/${dataset}`))?.[1];
    },
    bump(dataset: SyncDataset) {
      for (const [key, object] of objects) {
        if (key.endsWith(`/${dataset}`)) {
          objects.set(key, { ...object, version: object.version + 1 });
        }
      }
    },
  };
}

function stubLocks() {
  let tail: Promise<unknown> = Promise.resolve();
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request(_name: string, operation: () => Promise<unknown>) {
        const result = tail.then(operation);
        // Like real Web Locks, grant the next request in a later task.
        tail = result
          .catch(() => {})
          .then(() => new Promise((resolve) => setTimeout(resolve)));
        return result;
      },
    },
  });
}
