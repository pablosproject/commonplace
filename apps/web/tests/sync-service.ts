import {
  LIBRARY_SYNC_MAX_BODY_BYTES,
  SYNC_GROUP_ABSENT,
  SYNC_GROUP_HEADER,
  SYNC_RETENTION_MS,
} from "@commonplace/video-util";
import { vi } from "vitest";

export function syncService() {
  const groups: Record<string, Record<string, string>> = {};
  const revisions = new Map<string, string>();
  const expiries = new Map<string, number>();
  let held: (() => void) | undefined;
  let reads = Promise.resolve();
  let release = Promise.resolve();
  let holding = false;
  let offline = false;
  let requests = 0;
  let pending = 0;
  let beforeNextPut: (() => void) | undefined;

  function write(capability: string, path: string, body: string) {
    const revision = `"${crypto.randomUUID()}"`;
    groups[capability] = { ...groups[capability], [path]: body };
    revisions.set(`${capability}${path}`, revision);
    expiries.set(capability, Date.now() + SYNC_RETENTION_MS);
    return revision;
  }

  function expire(capability: string) {
    if ((expiries.get(capability) ?? Infinity) > Date.now()) {
      return;
    }

    for (const path of Object.keys(groups[capability] ?? {})) {
      revisions.delete(`${capability}${path}`);
    }
    delete groups[capability];
    expiries.delete(capability);
  }

  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      if (offline) {
        throw new TypeError("Failed to fetch");
      }

      requests++;
      if (init?.method !== "PUT") {
        await reads;
      }

      const headers = new Headers(init?.headers);
      const capability =
        headers.get("Authorization")?.slice("Bearer ".length) ?? "";
      expire(capability);
      const body = groups[capability]?.[path];
      if (init?.method !== "PUT") {
        if (!groups[capability]) {
          return new Response(null, {
            status: 204,
            headers: { [SYNC_GROUP_HEADER]: SYNC_GROUP_ABSENT },
          });
        }

        return body === undefined
          ? new Response(null, { status: 204 })
          : new Response(body, {
              headers: { ETag: revisions.get(`${capability}${path}`) ?? "" },
            });
      }

      if (String(init.body).length > LIBRARY_SYNC_MAX_BODY_BYTES) {
        return new Response(null, { status: 413 });
      }

      if (holding) {
        pending++;
        await new Promise<void>((resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
          void release.then(resolve);
        });
        pending--;
      }

      const competing = beforeNextPut;
      beforeNextPut = undefined;
      competing?.();
      expire(capability);

      const revision = revisions.get(`${capability}${path}`);
      if (
        revision
          ? headers.get("If-Match") !== revision
          : headers.get("If-None-Match") !== "*"
      ) {
        return new Response(null, { status: 412 });
      }

      return new Response(null, {
        status: 204,
        headers: { ETag: write(capability, path, String(init.body)) },
      });
    }),
  );

  return {
    groups: () => groups,
    requests: () => requests,
    heldUploads: () => pending,
    write,
    goOffline() {
      offline = true;
    },
    goOnline() {
      offline = false;
    },
    interleave(competing: () => void) {
      beforeNextPut = competing;
    },
    holdReads() {
      let answer = () => {};
      reads = new Promise<void>((resolve) => {
        answer = resolve;
      });
      return answer;
    },
    holdUploads() {
      holding = true;
      release = new Promise<void>((resolve) => {
        held = resolve;
      });
    },
    releaseUploads() {
      holding = false;
      held?.();
    },
  };
}

export function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => void values.set(name, value),
  };
}
