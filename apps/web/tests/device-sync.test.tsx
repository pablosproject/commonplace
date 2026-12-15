// @vitest-environment jsdom
import { Blob } from "node:buffer";
import { webcrypto } from "node:crypto";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  decryptSyncLibrary,
  encodePreview,
  LIBRARY_SYNC_PATH,
  syncEnvelopeSchema,
  type Recap,
} from "@commonplace/video-util";
import { LibraryStorage } from "../src/shared/library/storage";
import { librarySync } from "../src/shared/library/useLibrary";
import { adminSource, linkId, recap, shareKey } from "./library-fixtures";
import { openLibraryPage as open } from "./render-library-page";

vi.hoisted(() => vi.stubEnv("VITE_LIBRARY_SYNC", "1"));

const first = recap;
const second = withVideo("bbbbbbbbbbb", "Second video");
const PAIRING_KEY = "commonplace.library-sync.v1";

const devices = new Map<string, [string, string][]>();
const libraries: LibraryStorage[] = [];
let currentDevice: string | undefined;
let service: ReturnType<typeof syncService>;

beforeEach(() => {
  localStorage.clear();
  devices.clear();
  currentDevice = undefined;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(1_000);
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("Blob", Blob);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  service = syncService();
});

afterEach(() => {
  cleanup();
  for (const library of libraries.splice(0)) {
    library.dispose();
  }
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("a third browser pairs from any linked browser and every library becomes the union", async () => {
  useDevice("A");
  local().save({ recap: first });
  const pairing = await enableSync();
  expect(screen.getByAltText("Private pairing QR code")).toBeTruthy();

  useDevice("B");
  local().save({ recap: second });
  await joinSync(pairing);
  expect(await visibleLink()).toBe(pairing);

  const fromB = await visibleLinkOnDevice("B");
  useDevice("C");
  await joinSync(fromB);
  await screen.findByRole("heading", { name: first.video.title });
  expect(
    screen.getByRole("heading", { name: second.video.title }),
  ).toBeTruthy();

  useDevice("A");
  open("/saved");
  await screen.findByRole("heading", { name: second.video.title });
  expect(titles()).toEqual([first.video.title, second.video.title]);
});

test("a duplicate keeps one whole copy: last play, then last explicit save", async () => {
  const copy = (video: Recap, abstract: string) => ({ ...video, abstract });

  useDevice("B");
  vi.setSystemTime(2_000);
  local().save({ recap: copy(first, "Saved on B") });
  vi.setSystemTime(2_200);
  local().save({ recap: copy(second, "Saved last on B") });

  useDevice("A");
  vi.setSystemTime(1_500);
  const library = local();
  library.save({ recap: copy(second, "Watched on A") });
  vi.setSystemTime(2_500);
  library.recordPlayback(
    second.video.id,
    library.syncSnapshot().library.entries[0].id,
    {
      intent: "play",
      progress: { sessionId: crypto.randomUUID(), positionSeconds: 90 },
    },
  );
  vi.setSystemTime(3_000);
  library.save({ recap: copy(first, "Saved last on A") });

  const pairing = await enableSync();
  useDevice("B");
  await joinSync(pairing);

  for (const device of ["B", "A"]) {
    useDevice(device);
    open("/saved");
    await screen.findByText("This browser is connected.");
    const [x, y] = [...localEntries()].sort((a, b) =>
      a.recap.video.id.localeCompare(b.recap.video.id),
    );
    expect(x.recap.abstract).toBe("Saved last on A");
    expect(y.recap.abstract).toBe("Watched on A");
    expect(y.positionSeconds).toBe(90);
  }
});

test("a removal reaches other browsers, progress cannot resurrect it, and a new save can", async () => {
  useDevice("A");
  local().save({ recap: first });
  const pairing = await enableSync();
  useDevice("B");
  await joinSync(pairing);
  expect(localEntries()).toHaveLength(1);
  const staleEntryId = localEntries()[0].change.id;

  useDevice("A");
  open(`/saved/${first.video.id}`);
  await screen.findByRole("heading", { name: first.video.title });
  fireEvent.click(
    await screen.findByRole("button", { name: "Saved recap options" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Remove from saved" }),
  );
  await waitFor(() => expect(localEntries()).toEqual([]));
  await vi.waitFor(async () =>
    expect((await syncedLibrary()).entries).toEqual([]),
  );
  cleanup();

  useDevice("B");
  librarySync.reportProgress(first.video.id, staleEntryId, {
    intent: "play",
    progress: { sessionId: crypto.randomUUID(), positionSeconds: 40 },
  });
  open("/saved");
  await waitFor(() => expect(localEntries()).toEqual([]));
  cleanup();

  useDevice("A");
  open("/saved");
  await screen.findByText("This browser is connected.");
  expect(localEntries()).toEqual([]);
  cleanup();

  open(`/preview${(await encodePreview(first)).hash}`);
  fireEvent.click(await screen.findByRole("button", { name: "Save recap" }));
  fireEvent.click(screen.getByRole("button", { name: "Save in this browser" }));
  await vi.waitFor(async () =>
    expect((await syncedLibrary()).entries).toHaveLength(1),
  );
  cleanup();

  useDevice("B");
  open("/saved");
  await screen.findByRole("heading", { name: first.video.title });
});

test("management credentials stay in the browser that holds them", async () => {
  useDevice("A");
  const secret = adminSource.management.ownerSecret;
  local().save({
    recap: first,
    management: {
      ...adminSource.management,
      linkId,
      key: shareKey,
    },
  });
  const pairing = await enableSync();
  useDevice("B");
  await joinSync(pairing);

  expect(localEntries()[0].management).toBeUndefined();
  expect(JSON.stringify(service.groups())).not.toContain(secret);
  expect(JSON.stringify(await syncedLibrary())).not.toContain(secret);
  useDevice("A");
  expect(localEntries()[0].management?.ownerSecret).toBe(secret);
});

test("unlinking keeps the library, cancels pending uploads and allows a fresh group", async () => {
  useDevice("A");
  local().save({ recap: first });
  const pairing = await enableSync();
  cleanup();
  const [oldCapability] = pairing.split("=")[1].split(".");
  const uploaded = service.groups()[oldCapability];

  service.holdUploads();
  local().save({ recap: second });
  open("/saved");
  fireEvent.click(
    await screen.findByRole("button", { name: "Unlink this browser" }),
  );
  expect(localStorage.getItem(PAIRING_KEY)).toBeNull();
  expect(titles()).toEqual([first.video.title, second.video.title]);
  service.releaseUploads();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10);
  });
  expect(service.groups()[oldCapability]).toEqual(uploaded);

  const requests = service.requests();
  fireEvent.click(
    await screen.findByRole("button", { name: "Enable recap sync" }),
  );
  await screen.findByText("This browser is connected.");
  const fresh = await visibleLink();
  expect(fresh).not.toBe(pairing);
  expect(service.requests()).toBeGreaterThan(requests);
  expect(Object.keys(service.groups())).toHaveLength(2);
  expect(service.groups()[oldCapability]).toEqual(uploaded);
  expect(localEntries()).toHaveLength(2);
});

function useDevice(name: string) {
  cleanup();
  if (currentDevice) {
    devices.set(currentDevice, Object.entries(localStorage));
  }

  localStorage.clear();
  for (const [key, value] of devices.get(name) ?? []) {
    localStorage.setItem(key, value);
  }

  currentDevice = name;
  window.dispatchEvent(new StorageEvent("storage", { key: null }));
}

function local() {
  const library = new LibraryStorage(localStorage);
  libraries.push(library);
  return library;
}

function localEntries() {
  return local().getSnapshot().entries;
}

function titles() {
  return screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
}

async function enableSync() {
  open("/saved");
  fireEvent.click(screen.getByRole("button", { name: "Enable recap sync" }));
  await screen.findByText("This browser is connected.");
  return visibleLink();
}

async function joinSync(link: string) {
  open(`/saved${new URL(link).hash}`);
  fireEvent.click(screen.getByRole("button", { name: "Connect this browser" }));
  await screen.findByText("This browser is connected.");
}

async function visibleLink() {
  const field = await screen.findByRole<HTMLInputElement>("textbox", {
    name: "Private pairing link",
  });
  return field.value;
}

async function visibleLinkOnDevice(name: string) {
  useDevice(name);
  open("/saved");
  const link = await visibleLink();
  cleanup();
  return link;
}

function syncedLibrary() {
  const pairing = localStorage.getItem(PAIRING_KEY) ?? "";
  const [capability, key] = pairing.split(".");
  const body = service.groups()[capability]?.[LIBRARY_SYNC_PATH];
  return decryptStored(body, key);
}

async function decryptStored(body: string | undefined, key: string) {
  if (!body) {
    throw new Error("Nothing was synced");
  }

  const { data } = syncEnvelopeSchema.parse(JSON.parse(body));
  return decryptSyncLibrary(data, key);
}

function withVideo(id: string, title: string): Recap {
  return {
    ...recap,
    video: {
      ...recap.video,
      id,
      url: `https://www.youtube.com/watch?v=${id}`,
      title,
    },
  };
}

function syncService() {
  const groups: Record<string, Record<string, string>> = {};
  const revisions = new Map<string, string>();
  let held: (() => void) | undefined;
  let release = new Promise<void>((resolve) => {
    held = resolve;
  });
  let holding = false;
  let requests = 0;

  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      requests++;
      const headers = new Headers(init?.headers);
      const capability =
        headers.get("Authorization")?.slice("Bearer ".length) ?? "";
      const stored = `${capability}${path}`;
      const body = groups[capability]?.[path];
      if (init?.method !== "PUT") {
        return body === undefined
          ? new Response(null, { status: 204 })
          : new Response(body, {
              headers: { ETag: revisions.get(stored) ?? "" },
            });
      }

      if (holding) {
        await new Promise<void>((resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
          void release.then(resolve);
        });
      }

      const revision = revisions.get(stored);
      if (
        revision
          ? headers.get("If-Match") !== revision
          : headers.get("If-None-Match") !== "*"
      ) {
        return new Response(null, { status: 412 });
      }

      const next = `"${crypto.randomUUID()}"`;
      groups[capability] = { ...groups[capability], [path]: String(init.body) };
      revisions.set(stored, next);
      return new Response(null, { status: 204, headers: { ETag: next } });
    }),
  );

  return {
    groups: () => groups,
    requests: () => requests,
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
