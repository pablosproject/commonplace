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
  encryptSyncLibrary,
  LIBRARY_SYNC_PATH,
  SYNC_RETENTION_MS,
  syncEnvelopeSchema,
  toBase64Url,
  type Recap,
} from "@commonplace/video-util";
import { LibraryStorage } from "../src/shared/library/storage";
import { LibrarySync } from "../src/shared/library/sync";
import { librarySync } from "../src/shared/library/useLibrary";
import { adminSource, linkId, recap, shareKey } from "./library-fixtures";
import {
  clickWhenEnabled,
  openLibraryPage as open,
} from "./render-library-page";
import { memoryStorage, syncService } from "./sync-service";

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
  await clickWhenEnabled("Save in this browser");
  await vi.waitFor(async () =>
    expect((await syncedLibrary()).entries).toHaveLength(1),
  );
  cleanup();

  useDevice("B");
  open("/saved");
  await screen.findByRole("heading", { name: first.video.title });
});

test("a preview opens while sync is pending and saving waits for the synced library", async () => {
  useDevice("A");
  local().save({ recap: first });
  const pairing = await enableSync();

  useDevice("B");
  localStorage.setItem(
    PAIRING_KEY,
    new URL(pairing).hash.slice("#sync=".length),
  );
  const respond = service.holdReads();
  const preview = await encodePreview({ ...first, abstract: "Another take" });
  open(`/preview${preview.hash}`);
  fireEvent.click(await screen.findByRole("button", { name: "Save recap" }));
  const save = screen.getByRole<HTMLButtonElement>("button", {
    name: "Save in this browser",
  });
  expect(save.disabled).toBe(true);

  await act(async () => respond());
  await screen.findByRole("button", { name: "View link recap" });
  fireEvent.click(screen.getByRole("button", { name: "View link recap" }));
  fireEvent.click(screen.getByRole("button", { name: "Save recap" }));
  fireEvent.click(screen.getByRole("button", { name: "Save in this browser" }));
  fireEvent.click(screen.getByRole("button", { name: "Replace saved recap" }));
  await screen.findByText(/Save synced/);
  expect(localEntries()[0].recap.abstract).toBe("Another take");
});

test("a saved recap cannot be removed before the open-time sync finishes", async () => {
  useDevice("A");
  local().save({ recap: first });
  await enableSync();
  cleanup();

  const respond = service.holdReads();
  open(`/preview${(await encodePreview(first)).hash}`);
  fireEvent.click(
    await screen.findByRole("button", { name: "Saved recap options" }),
  );
  const remove = screen.getByRole<HTMLButtonElement>("button", {
    name: "Remove from saved",
  });
  expect(remove.disabled).toBe(true);

  await act(async () => respond());
  await waitFor(() => expect(remove.disabled).toBe(false));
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

test("a save rejected as stale rereads the library and keeps what another device saved meanwhile", async () => {
  const third = withVideo("ccccccccccc", "Third video");
  useDevice("A");
  local().save({ recap: first });
  await enableSync();
  cleanup();

  const competing = await libraryWith(third);
  service.interleave(() => service.write(...competing));
  open(`/preview${(await encodePreview(second)).hash}`);
  fireEvent.click(await screen.findByRole("button", { name: "Save recap" }));
  await clickWhenEnabled("Save in this browser");
  await screen.findByText(/Save synced/);

  const expected = [first, second, third].map((recap) => recap.video.title);
  expect(localEntries().map((entry) => entry.recap.video.title)).toEqual(
    [...expected].sort(),
  );
  expect(
    (await syncedLibrary()).entries.map((entry) => entry.recap.video.title),
  ).toEqual(expect.arrayContaining(expected));
});

test("a removal rejected as stale does not undo another device's save, and the removed recap stays removed", async () => {
  const third = withVideo("ccccccccccc", "Third video");
  useDevice("A");
  local().save({ recap: first });
  await enableSync();
  cleanup();

  const competing = await libraryWith(third);
  service.interleave(() => service.write(...competing));
  open(`/saved/${first.video.id}`);
  fireEvent.click(
    await screen.findByRole("button", { name: "Saved recap options" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Remove from saved" }),
  );
  await vi.waitFor(async () =>
    expect(
      (await syncedLibrary()).entries.map((entry) => entry.recap.video.id),
    ).toEqual([third.video.id]),
  );
  expect(localEntries().map((entry) => entry.recap.video.id)).toEqual([
    third.video.id,
  ]);
});

test("two tabs of one browser saving at the same time lose nothing", async () => {
  useDevice("A");
  local().save({ recap: first });
  await enableSync();
  cleanup();

  const tabs = [tab(), tab()];
  tabs[0].library.save({ recap: second });
  tabs[1].library.save({ recap: withVideo("ccccccccccc", "Third video") });
  service.holdUploads();
  const settled = tabs.map((current) => current.sync.sync(true));
  await vi.waitFor(() => expect(service.heldUploads()).toBe(2));
  service.releaseUploads();
  expect(await Promise.all(settled)).toEqual(["synced", "synced"]);

  expect(localEntries()).toHaveLength(3);
  expect((await syncedLibrary()).entries).toHaveLength(3);
});

test("a save made while the service is down stays on this device, is shown as pending and syncs by itself", async () => {
  useDevice("A");
  local().save({ recap: first });
  await enableSync();
  cleanup();

  const timers = vi.spyOn(window, "setTimeout");
  service.goOffline();
  open(`/preview${(await encodePreview(second)).hash}`);
  fireEvent.click(await screen.findByRole("button", { name: "Save recap" }));
  await clickWhenEnabled("Save in this browser");
  await screen.findByText(/Saved on this device, to be synced/);
  expect(localEntries()).toHaveLength(2);
  expect((await syncedLibrary()).entries).toHaveLength(1);

  service.goOnline();
  const retry = timers.mock.calls.find(([, delay]) => delay === 2_000);
  await act(async () => {
    (retry?.[0] as () => void)();
  });
  await vi.waitFor(async () =>
    expect((await syncedLibrary()).entries).toHaveLength(2),
  );
  expect(localEntries()).toHaveLength(2);
});

test("saves and removals made offline are sent when the app is opened again", async () => {
  useDevice("A");
  local().save({ recap: first });
  await enableSync();
  cleanup();

  service.goOffline();
  local().save({ recap: second });
  local().remove(first.video.id, true);
  open("/saved");
  await screen.findByText(/Saved on this device, to be synced/);
  expect(titles()).toEqual([second.video.title]);
  cleanup();

  service.goOnline();
  open("/saved");
  await screen.findByText("This browser is connected.");
  const remote = await syncedLibrary();
  expect(remote.entries.map((entry) => entry.recap.video.id)).toEqual([
    second.video.id,
  ]);
  expect(Object.keys(remote.tombstones)).toEqual([first.video.id]);
});

test("home shows the sync status of a connected browser instead of the hint", async () => {
  useDevice("A");
  local().save({ recap: first });
  await enableSync();
  cleanup();

  const home = open("/");
  await screen.findByText("This browser is connected.");
  expect(screen.getByRole("link", { name: "View your recaps" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Connect devices" })).toBeNull();
  home.unmount();

  service.goOffline();
  open("/");
  await screen.findByText("Saved on this device, to be synced.");
});

test("a library too large to sync stays whole on this device and leaves the last remote copy untouched", async () => {
  useDevice("A");
  local().save({ recap: first });
  await enableSync();
  cleanup();
  const pairing = localStorage.getItem(PAIRING_KEY) ?? "";
  const stored = () =>
    service.groups()[pairing.split(".")[0]][LIBRARY_SYNC_PATH];
  const lastValid = stored();

  const huge = { ...second, abstract: randomText(1_100_000) };
  local().save({ recap: huge });
  open("/saved");
  await screen.findByText("Saved on this device; library too large to sync.");
  expect(stored()).toBe(lastValid);
  expect(localEntries().map((entry) => entry.recap.abstract)).toContain(
    huge.abstract,
  );
  cleanup();

  local().remove(second.video.id, true);
  open("/saved");
  await screen.findByText("This browser is connected.");
  expect(Object.keys((await syncedLibrary()).tombstones)).toEqual([
    second.video.id,
  ]);
});

test.each([
  ["tablet", "phone"],
  ["phone", "tablet"],
])(
  "after expiry, with the %s reopening first, a removal the %s never shared with it still wins",
  async (opensFirst, opensSecond) => {
    useDevice("tablet");
    local().save({ recap: first });
    const pairing = await enableSync();
    const original = localEntries()[0].change.id;
    useDevice("phone");
    await joinSync(pairing);
    local().remove(first.video.id, true);
    await reopen("phone");

    expireRemoteCopy();
    for (const device of [opensFirst, opensSecond]) {
      await reopen(device);
      if (device === "tablet") {
        expect(
          (await syncedLibrary()).entries.map((entry) => entry.id),
        ).toEqual(opensFirst === "tablet" ? [original] : []);
        local().save({ recap: second });
        await reopen(device);
      }
    }

    for (const device of ["phone", "tablet", "phone"]) {
      await reopen(device);
      expect(localEntries().map((entry) => entry.recap.video.id)).toEqual([
        second.video.id,
      ]);
    }
    const remote = await syncedLibrary();
    expect(remote.entries.map((entry) => entry.recap.video.id)).toEqual([
      second.video.id,
    ]);
    expect(Object.keys(remote.tombstones)).toEqual([first.video.id]);
  },
);

test("an empty browser never recreates an expired group and receives it once a device with data does", async () => {
  useDevice("A");
  local().save({ recap: first });
  const pairing = await enableSync();
  const original = await syncedLibrary();

  expireRemoteCopy();
  useDevice("C");
  await joinSync(pairing);
  await reopen("C");
  expect(localEntries()).toEqual([]);
  expect(Object.keys(service.groups())).toEqual([]);

  await reopen("A");
  expect(await syncedLibrary()).toEqual(original);
  await reopen("C");
  expect(localEntries().map((entry) => entry.change.id)).toEqual([
    original.entries[0].id,
  ]);
});

test("an intentionally emptied library is republished after expiry", async () => {
  useDevice("A");
  local().save({ recap: first });
  await enableSync();
  local().remove(first.video.id, true);
  await reopen("A");
  const emptied = await syncedLibrary();

  expireRemoteCopy();
  await reopen("A");

  expect(await syncedLibrary()).toEqual(emptied);
});

test("playing on an open recap after expiry republishes the library with the position", async () => {
  useDevice("A");
  local().save({ recap: first });
  await enableSync();
  cleanup();
  const entryId = localEntries()[0].change.id;

  expireRemoteCopy();
  await librarySync.reportProgress(first.video.id, entryId, {
    intent: "play",
    progress: { sessionId: crypto.randomUUID(), positionSeconds: 40 },
  });

  expect((await syncedLibrary()).entries.map((entry) => entry.id)).toEqual([
    entryId,
  ]);
  expect(Object.keys(service.groups())).toHaveLength(1);
});

test("two devices recreating an expired group at the same time converge", async () => {
  useDevice("A");
  local().save({ recap: first });
  await enableSync();
  cleanup();

  const devices = [second, withVideo("ccccccccccc", "Third video")].map(
    (recap) => {
      const library = new LibraryStorage(memoryStorage());
      libraries.push(library);
      library.save({ recap });
      return { library, sync: new LibrarySync(library) };
    },
  );
  expireRemoteCopy();
  service.holdUploads();
  const settled = devices.map((device) => device.sync.sync(true));
  await vi.waitFor(() => expect(service.heldUploads()).toBe(2));
  service.releaseUploads();
  expect(await Promise.all(settled)).toEqual(["synced", "synced"]);
  for (const device of devices) {
    await device.sync.sync();
  }

  expect((await syncedLibrary()).entries).toHaveLength(2);
  for (const { library } of devices) {
    expect(library.getSnapshot().entries).toHaveLength(2);
  }
});

test("the retention terms are shown when sync is activated, not afterwards", async () => {
  const terms = /The sync copy expires after 30 days without changes/;
  useDevice("A");
  open("/saved");
  expect(screen.getByText(terms)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Enable recap sync" }));
  await screen.findByText("This browser is connected.");

  expect(screen.queryByText(terms)).toBeNull();
});

test.each([
  { first: "removal", survivors: [] },
  { first: "save", survivors: ["Newer take"] },
])(
  "of a concurrent save and removal, the $first accepted first wins everywhere",
  async ({ first: acceptedFirst, survivors }) => {
    const [tablet, phone] = await pairedDevices();
    tablet.library.save({ recap: { ...first, abstract: "Newer take" } }, true);
    phone.library.remove(first.video.id, true);
    const order = acceptedFirst === "save" ? [tablet, phone] : [phone, tablet];

    service.holdUploads();
    const settled = [];
    for (const [index, device] of order.entries()) {
      settled.push(device.sync.sync(true));
      await vi.waitFor(() => expect(service.heldUploads()).toBe(index + 1));
    }
    service.releaseUploads();
    expect(await Promise.all(settled)).toEqual(["synced", "synced"]);

    for (const device of [phone, tablet, phone]) {
      await device.sync.sync();
      expect(abstracts(device.library)).toEqual(survivors);
    }
    expect(
      (await syncedLibrary()).entries.map((entry) => entry.recap.abstract),
    ).toEqual(survivors);
  },
);

test("a removal made after seeing a newer save removes it, and a save made after seeing the removal restores it", async () => {
  const [tablet, phone] = await pairedDevices();
  tablet.library.save({ recap: { ...first, abstract: "Newer take" } }, true);
  await tablet.sync.sync();
  await phone.sync.sync();

  phone.library.remove(first.video.id, true);
  await phone.sync.sync();
  await tablet.sync.sync();
  expect(abstracts(tablet.library)).toEqual([]);

  tablet.library.save({ recap: first });
  await tablet.sync.sync();
  await phone.sync.sync();
  expect(abstracts(phone.library)).toEqual([first.abstract]);
});

test("removing a replacement that was never synced removes the synced version too", async () => {
  const [tablet, phone] = await pairedDevices();
  phone.library.save({ recap: { ...first, abstract: "Newer take" } }, true);
  phone.library.remove(first.video.id, true);

  await phone.sync.sync();
  await tablet.sync.sync();

  expect(abstracts(phone.library)).toEqual([]);
  expect(abstracts(tablet.library)).toEqual([]);
});

async function pairedDevices() {
  useDevice("A");
  local().save({ recap: first });
  await enableSync();
  cleanup();

  const devices = [tab(), tab(new LibraryStorage(memoryStorage()))];
  libraries.push(devices[1].library);
  await devices[1].sync.sync();
  return devices;
}

function abstracts(library: LibraryStorage) {
  return library.getSnapshot().entries.map((entry) => entry.recap.abstract);
}

async function reopen(name: string) {
  useDevice(name);
  await librarySync.sync();
}

function expireRemoteCopy() {
  vi.setSystemTime(Date.now() + SYNC_RETENTION_MS + 1);
}

function tab(library = local()) {
  return { library, sync: new LibrarySync(library) };
}

async function libraryWith(video: Recap) {
  const other = new LibraryStorage(memoryStorage());
  other.save({ recap: video });
  const [capability, key] = (localStorage.getItem(PAIRING_KEY) ?? "").split(
    ".",
  );
  const remote = await syncedLibrary();
  const body = await encryptSyncLibrary(
    {
      entries: [...remote.entries, ...other.syncSnapshot().library.entries],
      tombstones: remote.tombstones,
    },
    key,
  );
  other.dispose();
  return [capability, LIBRARY_SYNC_PATH, JSON.stringify(body)] as const;
}

function randomText(length: number) {
  const chunks: string[] = [];
  for (let size = 0; size < length; size += 49_152) {
    chunks.push(toBase64Url(crypto.getRandomValues(new Uint8Array(49_152))));
  }

  return chunks.join("");
}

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
