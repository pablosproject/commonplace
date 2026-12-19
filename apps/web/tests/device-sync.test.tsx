// @vitest-environment jsdom
import type { ReactNode } from "react";
import { randomBytes } from "node:crypto";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { decryptJson, type Recap } from "@commonplace/video-util";
import { LibraryStorage, type WebRecap } from "../src/shared/library/storage";
import { LibrarySync } from "../src/shared/library/sync";
import { librarySync } from "../src/shared/library/useLibrary";
import { loadSharedRecap } from "../src/shared/sharing/api";
import { expiresAt, linkId, recap, shareKey, source } from "./library-fixtures";
import {
  clickWhenEnabled,
  openLibraryPage as open,
} from "./render-library-page";
import { syncService } from "./sync-service";

vi.hoisted(() => vi.stubEnv("VITE_LIBRARY_SYNC", "1"));

vi.mock("../src/shared/recap/RecapView", () => ({
  RecapView: ({ recap, actions }: { recap: Recap; actions?: ReactNode }) => (
    <>
      <header>{actions}</header>
      <h1>{recap.video.title}</h1>
      <p>{recap.abstract}</p>
    </>
  ),
}));
vi.mock("../src/shared/sharing/api", () => ({
  loadSharedRecap: vi.fn(),
  invalidateLink: vi.fn(),
}));

const STATE_KEY = "commonplace.library-sync.v1";
const LIBRARY_KEY = "commonplace.library.v1";

const first = recap;
const second = withVideo("bbbbbbbbbbb", "Second video");
const third = withVideo("ccccccccccc", "Third video");
const management = {
  linkId,
  key: shareKey,
  ownerSecret: "s".repeat(43),
  expiresAt,
};
const adminPath = `${source.url}&m=${management.ownerSecret}`;

const devices = new Map<string, [string, string][]>();
const libraries: LibraryStorage[] = [];
let currentDevice: string;
let service: ReturnType<typeof syncService>;

beforeEach(() => {
  localStorage.clear();
  devices.clear();
  currentDevice = "A";
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  service = syncService();
  window.dispatchEvent(new StorageEvent("storage"));
  vi.mocked(loadSharedRecap).mockResolvedValue({
    status: "ready",
    data: { recap, expiresAt },
  });
});

afterEach(async () => {
  cleanup();
  service.goOffline();
  await librarySync.refresh();
  for (const library of libraries.splice(0)) {
    library.dispose();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("a third browser pairs from any connected browser and every library becomes the union", async () => {
  local().save({ recap: first });
  const pairing = await createGroup();
  open("/saved");
  expect(screen.getByAltText("Private pairing QR code")).toBeTruthy();
  expect(screen.getByText(/manage your short links/)).toBeTruthy();

  await useDevice("B");
  local().save({ recap: second });
  open(`/saved#sync=${pairing}`);
  expect(screen.getByText(/The online copy expires after 30/)).toBeTruthy();
  expect(screen.getByText(/the online copy is kept/)).toBeTruthy();
  await clickWhenEnabled("Connect this browser");
  await screen.findByText("This browser is connected.");
  expect(titles()).toEqual([second.video.title, first.video.title].sort());

  const fromB = state().pairing;
  await useDevice("C");
  local().save({ recap: third });
  await join(fromB);

  await useDevice("A");
  await refresh();
  expect(localTitles()).toEqual(
    [first, second, third].map((item) => item.video.title).sort(),
  );
});

test("at pairing the whole online copy of a duplicate wins, management access included", async () => {
  local().save({ recap: { ...first, abstract: "Online" } });
  local().save({ recap: second, management });
  const pairing = await createGroup();

  await useDevice("B");
  local().save({ recap: { ...first, abstract: "Only on B" }, management });
  local().save({ recap: second });
  await join(pairing);

  const [duplicate, managedOnline] = entries();
  expect(duplicate.recap.abstract).toBe("Online");
  expect(duplicate.management).toBeUndefined();
  expect(managedOnline.management).toEqual(management);
});

test("joining an absent or expired group fails without writing anything, and works once it is reopened", async () => {
  local().save({ recap: first });
  const pairing = await createGroup();
  service.expire("library");
  service.expire("progress");

  await useDevice("B");
  local().save({ recap: second });
  const before = localStorage.getItem(LIBRARY_KEY);
  service.requests.length = 0;
  open(`/saved#sync=${pairing}`);
  await clickWhenEnabled("Connect this browser");
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Open Commonplace on a device that is already connected",
  );
  expect(service.requests).toEqual(["GET library"]);
  expect(localStorage.getItem(STATE_KEY)).toBeNull();
  expect(localStorage.getItem(LIBRARY_KEY)).toBe(before);

  await useDevice("A");
  await refresh();
  await useDevice("B");
  await join(pairing);
  expect(entries()).toHaveLength(2);
});

test("a group that disappears while joining is not recreated", async () => {
  const pairing = await createGroup();

  await useDevice("B");
  service.beforeNext("PUT library", () => {
    service.bump("library");
    service.beforeNext("GET library", () => service.expire("library"));
  });

  expect(await librarySync.connect(pairing)).toBe("group-absent");
  expect(localStorage.getItem(STATE_KEY)).toBeNull();
});

test("an unreachable service leaves the browser unconnected, and the same link can be retried", async () => {
  local().save({ recap: first });
  const pairing = await createGroup();

  await useDevice("B");
  local().save({ recap: second });
  const before = localStorage.getItem(LIBRARY_KEY);
  service.goOffline();
  open(`/saved#sync=${pairing}`);
  await clickWhenEnabled("Connect this browser");
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Could not connect. Your recaps have not changed. Try again.",
  );
  expect(localStorage.getItem(STATE_KEY)).toBeNull();
  expect(localStorage.getItem(LIBRARY_KEY)).toBe(before);

  service.goOnline();
  await clickWhenEnabled("Connect this browser");
  await screen.findByText("This browser is connected.");
  expect(entries()).toHaveLength(2);
});

test("if the merged library cannot be stored, the browser stays unconnected", async () => {
  local().save({ recap: first });
  const pairing = await createGroup();

  await useDevice("B");
  const setItem = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key,
    value,
  ) {
    if (key === LIBRARY_KEY) {
      throw new DOMException("Full", "QuotaExceededError");
    }

    setItem.call(this, key, value);
  });

  expect(await librarySync.connect(pairing)).toBe("failed");
  expect(localStorage.getItem(STATE_KEY)).toBeNull();
});

test.each(["creating", "joining"])(
  "a recap saved while %s a group is kept and reaches the online copy",
  async (how) => {
    local().save({ recap: first });
    const pairing = how === "joining" ? await createGroup() : undefined;
    await useDevice("B");
    local().save({ recap: second });
    let saving: ReturnType<typeof librarySync.save> | undefined;
    service.beforeNext("PUT library", () => {
      saving = librarySync.save({ recap: third });
    });

    expect(await librarySync.connect(pairing)).toBe("connected");
    expect((await saving)?.result).toBe("saved");

    expect(localTitles()).toContain(third.video.title);
    expect(await onlineTitles()).toContain(third.video.title);
  },
);

test.each(["creating", "joining"])(
  "a recap removed while %s a group stays removed",
  async (how) => {
    local().save({ recap: first });
    const pairing = how === "joining" ? await createGroup() : undefined;
    await useDevice("B");
    local().save({ recap: second });
    local().save({ recap: third });
    let removing: ReturnType<typeof librarySync.remove> | undefined;
    service.beforeNext("PUT library", () => {
      removing = librarySync.remove(second.video.id);
    });

    expect(await librarySync.connect(pairing)).toBe("connected");
    expect((await removing)?.outcome).toBe("synced");

    const expected = (pairing ? [first, third] : [third])
      .map((item) => item.video.title)
      .sort();
    expect(localTitles()).toEqual(expected);
    expect(await onlineTitles()).toEqual(expected);
  },
);

test.each(["creating", "joining"])(
  "a position stored while %s a group is kept and reaches the online copy",
  async (how) => {
    local().save({ recap: first });
    const pairing = how === "joining" ? await createGroup() : undefined;
    await useDevice("B");
    local().save({ recap: second });
    service.beforeNext("PUT library", () =>
      local().saveTime(second.video.id, 90),
    );

    expect(await librarySync.connect(pairing)).toBe("connected");

    expect(positions()).toContain(90);
    expect((await online("progress")).positions[second.video.id]).toBe(90);
  },
);

test("a removal made from the page while pairing says what happened after the wait", async () => {
  local().save({ recap: first });
  open(source.url);
  await options();
  const release = service.hold();
  const connecting = librarySync.connect();
  await waitFor(() => expect(service.requests).toContain("PUT library"));

  await clickWhenEnabled("Remove from saved");
  release();

  expect(await connecting).toBe("connected");
  await screen.findByText(/Removed from your synced library/);
  expect(localTitles()).toEqual([]);
  expect(await onlineTitles()).toEqual([]);
});

test("removing an opened recap from an unconnected browser returns to the library", async () => {
  local().save({ recap: first });
  open(`/saved/${first.video.id}`);
  await options();

  await clickWhenEnabled("Remove from saved");

  await screen.findByRole("heading", { name: /^Your recaps/ });
  expect(localTitles()).toEqual([]);
});

test("a removal waiting for a pairing that fails still returns to the library", async () => {
  local().save({ recap: first });
  open(`/saved/${first.video.id}`);
  await options();
  const release = service.hold();
  const connecting = librarySync.connect();
  await waitFor(() => expect(service.requests).toContain("PUT library"));

  await clickWhenEnabled("Remove from saved");
  service.goOffline();
  release();

  expect(await connecting).toBe("failed");
  await screen.findByRole("heading", { name: /^Your recaps/ });
  expect(localTitles()).toEqual([]);
});

test("an opened recap removed in another tab stays on screen in an unconnected browser", async () => {
  local().save({ recap: first });
  open(`/saved/${first.video.id}`);
  await screen.findByText(first.abstract);

  local().remove(first.video.id);
  window.dispatchEvent(new StorageEvent("storage", { key: LIBRARY_KEY }));

  await waitFor(() => expect(localTitles()).toEqual([]));
  expect(screen.getByText(first.abstract)).toBeTruthy();
});

test("saving again a kept recap whose management access is from an earlier version does not store that access", async () => {
  local().save({ recap: first, management });
  local().save(
    { recap: { ...first, abstract: "Newer" }, management: undefined },
    true,
  );
  expect(entries()[0].managementMatchesRecap).toBe(false);
  open(`/saved/${first.video.id}`);
  await screen.findByText("Newer");

  local().remove(first.video.id);
  window.dispatchEvent(new StorageEvent("storage", { key: LIBRARY_KEY }));
  await waitFor(() => expect(localTitles()).toEqual([]));
  await options();
  await clickWhenEnabled("Save in this browser");

  await screen.findByText("Recap saved in this browser.");
  expect(entries()[0].management).toBeUndefined();
  expect(screen.queryByRole("button", { name: "Copy reader link" })).toBeNull();
});

test("pairing that is always rejected leaves the browser unconnected", async () => {
  const pairing = await createGroup();
  await useDevice("B");
  local().save({ recap: second });
  const before = localStorage.getItem(LIBRARY_KEY);
  const reject = () => {
    service.bump("library");
    service.beforeNext("PUT library", reject);
  };
  service.beforeNext("PUT library", reject);

  expect(await librarySync.connect(pairing)).toBe("failed");

  expect(localStorage.getItem(STATE_KEY)).toBeNull();
  expect(localStorage.getItem(LIBRARY_KEY)).toBe(before);
});

test("saving and removing from a stale browser keep the other browser's changes", async () => {
  local().save({ recap: first });
  const pairing = await createGroup();
  await useDevice("B");
  await join(pairing);
  await librarySync.save({ recap: second });

  await useDevice("A");
  await librarySync.save({ recap: third });
  expect(entries()).toHaveLength(3);

  await useDevice("B");
  await librarySync.remove(first.video.id);
  await useDevice("A");
  await refresh();
  expect(localTitles()).toEqual([second.video.title, third.video.title]);
});

test("a simultaneous write is downloaded and the action applied again", async () => {
  const pairing = await createGroup();
  await useDevice("B");
  await join(pairing);

  await useDevice("A");
  service.beforeNext("PUT library", async () => {
    await useDevice("B");
    await new LibrarySync(local()).save({ recap: second });
    await useDevice("A");
  });
  stubUnlocked();

  expect(await librarySync.save({ recap: first })).toEqual({
    result: "saved",
    outcome: "synced",
  });
  expect(entries()).toHaveLength(2);
  expect(await onlineTitles()).toEqual(
    [first.video.title, second.video.title].sort(),
  );
});

test("after three repeats the action stays on this device and is reported as not sent", async () => {
  await createGroup();
  const interfere = () => {
    service.bump("library");
    service.beforeNext("PUT library", interfere);
  };
  service.beforeNext("PUT library", interfere);
  service.requests.length = 0;

  expect(await librarySync.save({ recap: first })).toEqual({
    result: "saved",
    outcome: "failed",
  });
  expect(
    service.requests.filter((request) => request === "PUT library"),
  ).toHaveLength(4);
});

test("a recap added before a conflict is reported as saved, not kept, if the next refresh fails", async () => {
  await createGroup();
  service.beforeNext("PUT library", () => {
    service.bump("library");
    service.goOffline();
  });
  const outcome = await librarySync.save({ recap: first });
  expect(outcome).toEqual({
    result: "saved",
    outcome: "failed",
  });
});

test("two tabs of one browser saving at once both reach the online library", async () => {
  await createGroup();
  const tabs = [new LibrarySync(local()), new LibrarySync(local())];

  await Promise.all([
    tabs[0].save({ recap: first }),
    tabs[1].save({ recap: second }),
  ]);

  expect(await onlineTitles()).toEqual(
    [first.video.title, second.video.title].sort(),
  );
});

test("an offline save says it may be replaced, and another device's change replaces it", async () => {
  const pairing = await createGroup();
  await useDevice("B");
  await join(pairing);
  service.goOffline();
  open(source.url);
  await saveFromPage();
  await screen.findByText(
    "Saved on this device, not synced. A change from another device may replace it.",
  );
  expect(entries()).toHaveLength(1);

  await useDevice("A");
  service.goOnline();
  await librarySync.save({ recap: second });
  await useDevice("B");
  await refresh();
  expect(localTitles()).toEqual([second.video.title]);
});

test("an unsent change survives while the online version is unchanged and goes out with the next one", async () => {
  await createGroup();
  service.goOffline();
  await librarySync.save({ recap: first });
  service.goOnline();

  await refresh();
  expect(localTitles()).toEqual([first.video.title]);
  await librarySync.save({ recap: second });
  expect(await onlineTitles()).toEqual(
    [first.video.title, second.video.title].sort(),
  );
});

test("an offline removal says the recap may come back", async () => {
  local().save({ recap: first });
  await createGroup();
  service.goOffline();
  open(`/saved/${first.video.id}`);
  await options();
  await clickWhenEnabled("Remove from saved");

  await screen.findByText(
    "Removed from this device, not synced. The recap may come back.",
  );
  expect(entries()).toEqual([]);
});

test.each(["removal", "pairing"])(
  "a slow %s does not leave the recap opened in the meantime",
  async (operation) => {
    local().save({ recap: first });
    local().save({ recap: second });
    const pairing = await createGroup();
    if (operation === "pairing") {
      await useDevice("B");
      local().save({ recap: first });
    }

    const release = service.hold();
    if (operation === "removal") {
      open(`/saved/${second.video.id}`);
      await options();
      await clickWhenEnabled("Remove from saved");
      fireEvent.click(screen.getByRole("link", { name: "View your recaps" }));
    } else {
      open(`/saved#sync=${pairing}`);
      await clickWhenEnabled("Connect this browser");
    }

    fireEvent.click(
      screen.getAllByRole("link", { name: new RegExp(first.video.title) })[0],
    );
    release();
    await waitFor(() =>
      expect(localTitles()).toHaveLength(operation === "removal" ? 1 : 2),
    );
    await refresh();

    expect(screen.getByText(first.abstract)).toBeTruthy();
  },
);

test("a save that finds the browser unlinked stores management access as without sync", async () => {
  local().save({ recap: first });
  await createGroup();

  const saving = librarySync.save({ recap: first, management });
  librarySync.disconnect();

  expect((await saving).result).toBe("saved");
  expect(entries()[0].management).toEqual(management);
});

test("an oversized library stays on this device and leaves the online copy intact", async () => {
  local().save({ recap: first });
  const pairing = await createGroup();
  await useDevice("B");
  await join(pairing);
  const online = service.object("library");

  vi.mocked(loadSharedRecap).mockResolvedValue({
    status: "ready",
    data: {
      recap: {
        ...second,
        abstract: randomBytes(1_200_000).toString("base64"),
      },
      expiresAt,
    },
  });
  open(source.url);
  await saveFromPage();
  await screen.findByText(
    "Saved on this device. The library is too large to sync, and a change from another device may replace it.",
  );
  expect(entries()).toHaveLength(2);
  expect(service.object("library")).toEqual(online);

  await useDevice("A");
  await librarySync.save({ recap: third });
  await useDevice("B");
  await refresh();
  expect(localTitles()).toEqual([first.video.title, third.video.title]);
});

test.each(["creating", "joining"])(
  "%s a group with a library over the limit says so and changes nothing",
  async (how) => {
    local().save({ recap: first });
    const pairing = how === "joining" ? await createGroup() : undefined;
    const online = service.object("library");
    await useDevice("B");
    local().save({
      recap: {
        ...second,
        abstract: randomBytes(1_200_000).toString("base64"),
      },
    });
    const before = localStorage.getItem(LIBRARY_KEY);

    open(pairing ? `/saved#sync=${pairing}` : "/saved");
    await clickWhenEnabled(
      pairing ? "Connect this browser" : "Enable recap sync",
    );

    expect((await screen.findByRole("alert")).textContent).toBe(
      "This browser is not connected. Your recaps have not changed. The library is too large to sync.",
    );
    expect(localStorage.getItem(STATE_KEY)).toBeNull();
    expect(localStorage.getItem(LIBRARY_KEY)).toBe(before);
    expect(service.object("library")).toEqual(online);
  },
);

test.each(["already local", "found by the refresh"])(
  "saving management access for a recap %s online does not add it",
  async (where) => {
    const pairing = await createGroup();
    await useDevice("B");
    await join(pairing);
    await useDevice("A");
    await librarySync.save({ recap: first });
    await useDevice("B");
    if (where === "already local") {
      await refresh();
      open(adminPath);
    } else {
      const release = service.hold();
      open(adminPath);
      await saveFromPage();
      release();
      await screen.findByText(/The online copy was kept/);
      expect(screen.queryByText(/administrator access saved/)).toBeNull();
    }

    await options();
    expect(
      screen.getByText(/Management access from this link is not saved/),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Save administrator access" }),
    ).toBeNull();
    expect(entries()[0].management).toBeUndefined();

    await clickWhenEnabled("Remove from saved");
    await screen.findByText(/Removed from your synced library/);
    await options();
    await clickWhenEnabled("Save in this browser");
    await screen.findByText(
      "Recap and administrator access saved in this browser.",
    );
    expect(entries()[0].management).toEqual(management);

    await useDevice("A");
    await refresh();
    expect(entries()[0].management).toEqual(management);
  },
);

test("an offline attempt does not add management access that would be sent later", async () => {
  await createGroup();
  await librarySync.save({ recap: first });
  service.goOffline();

  const outcome = await librarySync.save({ recap: first, management });
  expect(outcome.result).toBe("kept");
  expect(entries()[0].management).toBeUndefined();

  service.goOnline();
  await librarySync.save({ recap: second });
  expect((await onlineEntries()).every((entry) => !entry.management)).toBe(
    true,
  );
});

test("a different online copy stays until the replacement is confirmed", async () => {
  const pairing = await createGroup();
  await useDevice("B");
  await join(pairing);
  await useDevice("A");
  await librarySync.save({ recap: { ...first, abstract: "From A" } });

  await useDevice("B");
  const release = service.hold();
  open(source.url);
  await saveFromPage();
  release();
  await screen.findByRole("button", { name: "Replace saved recap" });
  expect((await onlineEntries())[0].recap.abstract).toBe("From A");

  await clickWhenEnabled("Replace saved recap");
  await screen.findByText("Recap saved in this browser.");
  expect((await onlineEntries())[0].recap.abstract).toBe(first.abstract);
});

test("the first browser to return after expiry uploads its copy", async () => {
  local().save({ recap: first });
  local().setPositions({ [first.video.id]: 42 });
  await createGroup();
  service.expire("library");
  service.expire("progress");

  await refresh();

  expect(await onlineTitles()).toEqual([first.video.title]);
  expect((await online("progress")).positions).toEqual({
    [first.video.id]: 42,
  });
});

test("the first pairing merges positions, online first", async () => {
  local().save({ recap: first });
  local().setPositions({ [first.video.id]: 100 });
  const pairing = await createGroup();

  await useDevice("B");
  local().save({ recap: first });
  local().save({ recap: second });
  local().setPositions({ [first.video.id]: 7, [second.video.id]: 8 });
  await join(pairing);
  expect(positions()).toEqual([100, 8]);

  await useDevice("A");
  await refresh();
  expect(positions()).toEqual([100, 8]);
});

test("a reported minute reaches another browser and never recreates a removed video", async () => {
  local().save({ recap: first });
  local().save({ recap: second });
  const pairing = await createGroup();
  await useDevice("B");
  await join(pairing);
  await librarySync.reportPosition(first.video.id, 30);

  await useDevice("A");
  await librarySync.reportPosition(second.video.id, 60);
  expect(positions()).toEqual([30, 60]);

  await useDevice("B");
  await librarySync.remove(second.video.id);
  await useDevice("A");
  service.bump("progress");
  await librarySync.reportPosition(second.video.id, 90);
  expect(localTitles()).toEqual([first.video.title]);
  expect((await online("progress")).positions).not.toHaveProperty(
    second.video.id,
    90,
  );
});

test("unlinking keeps the recaps, stops requests and leaves the others connected", async () => {
  local().save({ recap: first });
  const pairing = await createGroup();
  await useDevice("B");
  await join(pairing);
  open("/saved");
  await clickWhenEnabled("Unlink this browser");
  expect(localStorage.getItem(STATE_KEY)).toBeNull();
  expect(entries()).toHaveLength(1);
  service.requests.length = 0;
  await refresh();
  await librarySync.reportPosition(first.video.id, 5);
  expect(service.requests).toEqual([]);

  await clickWhenEnabled("Enable recap sync");
  await screen.findByText("This browser is connected.");
  expect(state().pairing).not.toBe(pairing);

  await useDevice("A");
  await refresh();
  expect(state().pairing).toBe(pairing);
});

test("unlinking during a refresh leaves the library as it was", async () => {
  const pairing = await createGroup();
  await useDevice("B");
  await join(pairing);
  await useDevice("A");
  await librarySync.save({ recap: first });

  await useDevice("B");
  const release = service.hold();
  const refreshing = librarySync.refresh();
  await waitFor(() => expect(service.requests.at(-1)).toBe("GET library"));
  librarySync.disconnect();
  release();
  await refreshing;

  expect(entries()).toEqual([]);
  expect(localStorage.getItem(STATE_KEY)).toBeNull();
});

test("opening a video that is only online shows that it is loading, then the recap", async () => {
  const pairing = await createGroup();
  await useDevice("B");
  await join(pairing);
  await useDevice("A");
  await librarySync.save({ recap: first });

  await useDevice("B");
  const release = service.hold();
  open(`/saved/${first.video.id}`);
  expect(screen.getByText("Loading synced recaps…")).toBeTruthy();
  release();

  await screen.findByRole("heading", { name: first.video.title });
});

test("returning to an open tab refreshes it", async () => {
  await createGroup();
  open("/saved");
  await refresh();
  service.requests.length = 0;

  fireEvent(document, new Event("visibilitychange"));

  await waitFor(() => expect(service.requests).toContain("GET library"));
});

test("in a sync build an unconnected browser makes no request and stores the same data", async () => {
  open(source.url);
  await saveFromPage();
  await screen.findByText("Recap saved in this browser.");

  expect(service.requests).toEqual([]);
  expect(Object.keys(localStorage)).toEqual([LIBRARY_KEY]);
  expect(localStorage.getItem(LIBRARY_KEY)).toBe(
    JSON.stringify({
      version: 1,
      entries: [{ recap, managementMatchesRecap: false }],
    }),
  );
});

function withVideo(id: string, title: string): Recap {
  return { ...recap, video: { ...recap.video, id, title } };
}

function local() {
  const library = new LibraryStorage(localStorage);
  libraries.push(library);
  return library;
}

function entries() {
  return [...local().read()];
}

function localTitles() {
  return entries().map((entry) => entry.recap.video.title);
}

function positions() {
  return entries().map((entry) => entry.positionSeconds);
}

function titles() {
  return screen
    .getAllByRole("heading", { level: 2 })
    .map((heading) => heading.textContent);
}

function state() {
  return JSON.parse(localStorage.getItem(STATE_KEY)!);
}

async function createGroup() {
  expect(await librarySync.connect()).toBe("connected");
  return state().pairing as string;
}

async function join(pairing: string) {
  expect(await librarySync.connect(pairing)).toBe("connected");
}

async function refresh() {
  await act(() => librarySync.refresh());
}

async function useDevice(name: string) {
  cleanup();
  devices.set(currentDevice, Object.entries({ ...localStorage }));
  localStorage.clear();
  for (const [key, value] of devices.get(name) ?? []) {
    localStorage.setItem(key, value);
  }
  currentDevice = name;
  window.dispatchEvent(new StorageEvent("storage"));
}

function stubUnlocked() {
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: (_name: string, operation: () => unknown) => operation(),
    },
  });
}

async function online(dataset: "library" | "progress") {
  const [, key] = state().pairing.split(".");
  return (await decryptJson(
    service.object(dataset)!.data,
    key,
    8 * 1024 * 1024,
  )) as { entries: WebRecap[]; positions: Record<string, number> };
}

async function onlineEntries() {
  return (await online("library")).entries;
}

async function onlineTitles() {
  return (await onlineEntries()).map((entry) => entry.recap.video.title).sort();
}

async function options() {
  if (!screen.queryByRole("dialog", { name: "Your recaps" })) {
    fireEvent.click(
      await screen.findByRole("button", {
        name: /^(Save recap|Saved recap options)$/,
      }),
    );
  }
  await screen.findByRole("dialog", { name: "Your recaps" });
}

async function saveFromPage() {
  await options();
  await clickWhenEnabled("Save in this browser");
}
