// @vitest-environment jsdom
import type { ReactNode } from "react";
import { randomBytes } from "node:crypto";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Link, MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { App } from "../src/App";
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

test("pairing confirmation and cancellation replace the secret without connecting", async () => {
  const pairing = await createGroup();
  await useDevice("B");
  service.requests.length = 0;
  function Location() {
    const location = useLocation();
    return (
      <output data-testid="location">
        {location.pathname}
        {location.search}
        {location.hash}
      </output>
    );
  }
  render(
    <MemoryRouter initialEntries={[`/saved?view=grid#sync=${pairing}`]}>
      <App />
      <Location />
    </MemoryRouter>,
  );
  expect(
    screen.getByRole("heading", { name: "Connect this browser?" }),
  ).toBeTruthy();
  expect(screen.getByText(/Recaps from the online library/)).toBeTruthy();
  expect(service.requests).toEqual([]);
  await clickWhenEnabled("Cancel");
  expect(screen.getByTestId("location").textContent).toBe("/saved?view=grid");
  expect(localStorage.getItem(STATE_KEY)).toBeNull();
  expect(service.requests).toEqual([]);
});

test("successful confirmation replaces the invitation in the current history entry", async () => {
  const pairing = await createGroup();
  await useDevice("B");
  function Location() {
    const location = useLocation();
    return (
      <output data-testid="location">
        {location.pathname}
        {location.search}
        {location.hash}
      </output>
    );
  }
  render(
    <MemoryRouter initialEntries={[`/saved#sync=${pairing}`]}>
      <App />
      <Location />
    </MemoryRouter>,
  );
  expect(
    service.requests.filter((request) => request === "GET library"),
  ).toHaveLength(0);
  await clickWhenEnabled("Connect this browser");
  await screen.findByRole("heading", { name: /^Your recaps/ });
  expect(screen.getByTestId("location").textContent).toBe("/saved");
  expect(state().pairing).toBe(pairing);
});

test("a pairing finishing after navigation does not redirect the user", async () => {
  local().save({ recap: first });
  const pairing = await createGroup();
  await useDevice("B");
  const release = service.hold();
  render(
    <MemoryRouter initialEntries={[`/saved#sync=${pairing}`]}>
      <App />
      <Link to={`/saved/${first.video.id}`}>Open recap</Link>
    </MemoryRouter>,
  );
  await clickWhenEnabled("Connect this browser");
  fireEvent.click(screen.getByRole("link", { name: "Open recap" }));
  release();
  await screen.findByText(first.abstract);
  await waitFor(() => expect(state().pairing).toBe(pairing));
  expect(screen.getByText(first.abstract)).toBeTruthy();
});

test("switching invitations clears the previous pairing error", async () => {
  const firstInvitation = `${"a".repeat(43)}.${"b".repeat(43)}`;
  const secondInvitation = `${"c".repeat(43)}.${"d".repeat(43)}`;
  vi.spyOn(librarySync, "connect").mockResolvedValue("too-large");
  function SwitchInvitation() {
    const navigate = useNavigate();
    return (
      <button onClick={() => navigate(`/saved#sync=${secondInvitation}`)}>
        Open another invitation
      </button>
    );
  }
  render(
    <MemoryRouter initialEntries={[`/saved#sync=${firstInvitation}`]}>
      <App />
      <SwitchInvitation />
    </MemoryRouter>,
  );
  await clickWhenEnabled("Connect this browser");
  expect((await screen.findByRole("alert")).textContent).toContain("too large");
  fireEvent.click(
    screen.getByRole("button", { name: "Open another invitation" }),
  );
  expect(screen.queryByRole("alert")).toBeNull();
  expect(
    screen
      .getByRole("button", { name: "Connect this browser" })
      .hasAttribute("disabled"),
  ).toBe(false);
});

test("switching invitations while pairing ignores the previous completion", async () => {
  const firstInvitation = await createGroup();
  await useDevice("B");
  const secondInvitation = `${"c".repeat(43)}.${"d".repeat(43)}`;
  const release = service.hold();
  const connect = vi.spyOn(librarySync, "connect");
  service.requests.length = 0;
  function SwitchInvitation() {
    const navigate = useNavigate();
    const location = useLocation();
    return (
      <>
        <button onClick={() => navigate(`/saved#sync=${secondInvitation}`)}>
          Open another invitation
        </button>
        <output data-testid="current-invitation">
          {location.hash === `#sync=${secondInvitation}` ? "second" : "other"}
        </output>
      </>
    );
  }
  render(
    <MemoryRouter initialEntries={[`/saved#sync=${firstInvitation}`]}>
      <App />
      <SwitchInvitation />
    </MemoryRouter>,
  );
  await clickWhenEnabled("Connect this browser");
  await waitFor(() => expect(service.requests).toContain("GET library"));
  fireEvent.click(
    screen.getByRole("button", { name: "Open another invitation" }),
  );
  const newButton = screen.queryByRole<HTMLButtonElement>("button", {
    name: "Connect this browser",
  });
  const isReady = Boolean(newButton && !newButton.disabled);
  await act(async () => {
    release();
    await connect.mock.results[0].value;
  });
  expect(Boolean(localStorage.getItem(STATE_KEY))).toBe(true);
  expect(screen.getByTestId("current-invitation").textContent).toBe("second");
  expect(isReady).toBe(true);
  expect(screen.getByText(/connected to another group/)).toBeTruthy();
});

test("invalid and already connected invitations do not offer to connect", async () => {
  const pairing = await createGroup();
  open(`/saved#sync=${pairing}`);
  expect(screen.getByText(/already connected to this group/)).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Connect this browser" }),
  ).toBeNull();
  cleanup();
  open(`/saved#sync=${"x".repeat(43)}.${"y".repeat(43)}`);
  expect(screen.getByText(/connected to another group/)).toBeTruthy();
  cleanup();
  open("/saved#sync=invalid");
  expect(screen.getByRole("alert").textContent).toContain("invalid");
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("a group changed in another tab requires a new request to reveal its link", async () => {
  const originalPairing = await createGroup();
  open("/devices");
  await clickWhenEnabled("Add a device");
  expect(screen.getByAltText("Private pairing QR code")).toBeTruthy();

  const otherPairing = `${"x".repeat(43)}.${"y".repeat(43)}`;
  act(() => {
    localStorage.setItem(
      STATE_KEY,
      JSON.stringify({ ...state(), pairing: otherPairing }),
    );
    window.dispatchEvent(new StorageEvent("storage", { key: STATE_KEY }));
  });

  expect(screen.queryByLabelText("Private pairing link")).toBeNull();
  expect(screen.queryByAltText("Private pairing QR code")).toBeNull();
  await clickWhenEnabled("Add a device");
  expect(screen.getByAltText("Private pairing QR code")).toBeTruthy();

  act(() => {
    localStorage.setItem(
      STATE_KEY,
      JSON.stringify({ ...state(), pairing: originalPairing }),
    );
    window.dispatchEvent(new StorageEvent("storage", { key: STATE_KEY }));
  });
  expect(screen.queryByLabelText("Private pairing link")).toBeNull();
  expect(screen.queryByAltText("Private pairing QR code")).toBeNull();
});

test("a third browser pairs from any connected browser and every library becomes the union", async () => {
  local().save({ recap: first });
  const pairing = await createGroup();
  open("/devices");
  expect(screen.queryByAltText("Private pairing QR code")).toBeNull();
  await clickWhenEnabled("Add a device");
  expect(screen.getByAltText("Private pairing QR code")).toBeTruthy();
  expect(screen.getByText(/manage your short links/)).toBeTruthy();

  await useDevice("B");
  local().save({ recap: second });
  open(`/saved#sync=${pairing}`);
  expect(screen.getByText(/The online copy expires after 30/)).toBeTruthy();
  expect(screen.getByText(/the online copy is kept/)).toBeTruthy();
  await clickWhenEnabled("Connect this browser");
  await screen.findByRole("heading", { name: /^Your recaps/ });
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
    "Could not connect. Try again.",
  );
  expect(localStorage.getItem(STATE_KEY)).toBeNull();
  expect(localStorage.getItem(LIBRARY_KEY)).toBe(before);

  service.goOnline();
  await clickWhenEnabled("Try again");
  await screen.findByRole("heading", { name: /^Your recaps/ });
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
    expect(await saving).toBe("synced");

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
    expect(await removing).toBe("synced");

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
  local().save({ recap: { ...first, abstract: "Newer" } });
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

test("a pairing conflict leaves the browser unconnected until the user retries", async () => {
  const pairing = await createGroup();
  await useDevice("B");
  local().save({ recap: second });
  const before = localStorage.getItem(LIBRARY_KEY);
  service.requests.length = 0;
  service.beforeNext("PUT library", () => service.bump("library"));

  expect(await librarySync.connect(pairing)).toBe("failed");
  expect(service.requests).toEqual(["GET library", "PUT library"]);
  expect(localStorage.getItem(STATE_KEY)).toBeNull();
  expect(localStorage.getItem(LIBRARY_KEY)).toBe(before);

  await join(pairing);
});

test("saving and removing from a stale browser keep the other browser's changes", async () => {
  local().save({ recap: first });
  const pairing = await createGroup();
  await useDevice("B");
  await join(pairing);
  await librarySync.save({ recap: second });

  await useDevice("A");
  service.requests.length = 0;
  await librarySync.save({ recap: third });
  expect(service.requests).toEqual([
    "PUT library",
    "GET library",
    "PUT library",
  ]);
  expect(entries()).toHaveLength(3);

  await useDevice("B");
  service.requests.length = 0;
  await librarySync.remove(first.video.id);
  expect(service.requests).toEqual([
    "PUT library",
    "GET library",
    "PUT library",
  ]);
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

  expect(await librarySync.save({ recap: first })).toBe("synced");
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

  expect(await librarySync.save({ recap: first })).toBe("failed");
  expect(
    service.requests.filter((request) => request === "PUT library"),
  ).toHaveLength(4);
});

test("a recap stays saved locally if the conflict read fails", async () => {
  await createGroup();
  service.beforeNext("PUT library", () => {
    service.bump("library");
    service.goOffline();
  });
  const outcome = await librarySync.save({ recap: first });
  expect(outcome).toBe("failed");
  expect(localTitles()).toEqual([first.video.title]);
});

test("a storage error while reapplying a save is not reported as saved", async () => {
  await createGroup();
  const storage = local();
  const sync = new LibrarySync(storage);
  const save = vi.spyOn(storage, "save");
  service.beforeNext("PUT library", () => {
    service.bump("library");
    save.mockImplementationOnce(() => {
      throw new DOMException("Full", "QuotaExceededError");
    });
  });

  await expect(sync.save({ recap: first })).rejects.toThrow("Full");
  expect(localTitles()).toEqual([]);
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

test.each(["save", "remove"])(
  "an unsent %s survives reload and retries when the online version is unchanged",
  async (action) => {
    if (action === "remove") {
      local().save({ recap: first });
    }
    await createGroup();
    service.goOffline();
    expect(
      await (action === "save"
        ? librarySync.save({ recap: first })
        : librarySync.remove(first.video.id)),
    ).toBe("failed");
    const reloaded = new LibrarySync(local());
    expect(reloaded.getSnapshot().libraryError).toBe("pending");

    service.goOnline();
    await reloaded.refresh();
    expect(await onlineTitles()).toEqual(
      action === "save" ? [first.video.title] : [],
    );
    expect(new LibrarySync(local()).getSnapshot().libraryError).toBeUndefined();
  },
);

test("the library banner retries an offline save and clears after success", async () => {
  await createGroup();
  service.goOffline();
  expect(await librarySync.save({ recap: first })).toBe("failed");
  open("/saved");
  expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "Devices: Not synced" }),
  ).toBeTruthy();

  service.goOnline();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull(),
  );
  await waitFor(() => expect(librarySync.getSnapshot().status).toBe("synced"));
  expect(await onlineTitles()).toEqual([first.video.title]);
});

test("the pending library change is persisted before its upload finishes", async () => {
  await createGroup();
  const release = service.hold();
  service.requests.length = 0;
  const saving = librarySync.save({ recap: first });
  await waitFor(() => expect(service.requests).toContain("PUT library"));
  expect(new LibrarySync(local()).getSnapshot().libraryError).toBe("pending");
  expect(librarySync.getSnapshot()).toMatchObject({
    status: "synced",
    syncing: true,
    libraryError: undefined,
  });
  release();
  expect(await saving).toBe("synced");
  expect(librarySync.getSnapshot().libraryError).toBeUndefined();
});

test("a storage event publishes another tab's pending state", async () => {
  await createGroup();
  const otherTab = new LibrarySync(local());
  const listener = vi.fn();
  otherTab.subscribe(listener);
  service.goOffline();
  await librarySync.save({ recap: first });
  window.dispatchEvent(new StorageEvent("storage", { key: STATE_KEY }));
  await waitFor(() =>
    expect(otherTab.getSnapshot()).toMatchObject({
      status: "error",
      libraryError: "pending",
    }),
  );
  expect(listener).toHaveBeenCalled();
});

test("another tab does not report an upload in progress as failed", async () => {
  await createGroup();
  const otherTab = new LibrarySync(local());
  const seen: string[] = [];
  otherTab.subscribe(() => seen.push(otherTab.getSnapshot().status));
  const release = service.hold();
  service.requests.length = 0;
  const saving = librarySync.save({ recap: first });
  await waitFor(() => expect(service.requests).toContain("PUT library"));
  window.dispatchEvent(new StorageEvent("storage", { key: STATE_KEY }));
  expect(otherTab.getSnapshot()).toMatchObject({
    status: "synced",
    syncing: true,
  });
  release();
  await saving;
  await waitFor(() => expect(otherTab.getSnapshot().syncing).toBe(false));
  expect(new Set(seen)).toEqual(new Set(["synced"]));
});

test("a retry keeps the banner and its focus until it succeeds", async () => {
  await createGroup();
  service.goOffline();
  await librarySync.save({ recap: first });
  open("/saved");
  await refresh();
  const retry = screen.getByRole("button", { name: "Try again" });
  retry.focus();

  const release = service.hold();
  fireEvent.click(retry);
  await screen.findByRole("link", { name: "Devices: Syncing…" });
  expect(document.activeElement).toBe(retry);
  release();
  await refresh();
  expect(document.activeElement).toBe(retry);
});

test("positions reported by two tabs both survive another device's write", async () => {
  local().save({ recap: first });
  local().save({ recap: second });
  local().setPositions({ [first.video.id]: 1 });
  await createGroup();
  service.bump("progress");
  const otherTab = new LibrarySync(local());
  let sending: Promise<void> | undefined;
  service.beforeNext("PUT progress", () => {
    sending = otherTab.reportPosition(second.video.id, 40);
  });

  await librarySync.reportPosition(first.video.id, 90);
  await sending;

  expect(positions()).toEqual([90, 40]);
  expect((await online("progress")).positions).toEqual({
    [first.video.id]: 90,
    [second.video.id]: 40,
  });
});

test("the confirmation keeps saying it is connecting until the positions are synced", async () => {
  const pairing = await createGroup();
  await useDevice("B");
  let release = () => {};
  service.beforeNext(
    "GET progress",
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  open(`/saved#sync=${pairing}`);
  await clickWhenEnabled("Connect this browser");
  await waitFor(() => expect(localStorage.getItem(STATE_KEY)).not.toBeNull());

  expect(screen.getByRole("button", { name: "Connecting…" })).toBeTruthy();
  expect(screen.queryByText(/already connected/)).toBeNull();
  await waitFor(() => expect(service.requests).toContain("GET progress"));
  release();
  await screen.findByRole("heading", { name: /^Your recaps/ });
});

test("sync status distinguishes refresh failure, activity, and a successful refresh", async () => {
  const sync = new LibrarySync(local());
  expect(sync.getSnapshot().status).toBe("unlinked");
  expect(await sync.connect()).toBe("connected");
  expect(sync.getSnapshot().status).toBe("synced");
  expect(sync.getSnapshot().lastSyncedAt).toEqual(expect.any(Number));

  service.goOffline();
  await sync.refresh();
  expect(sync.getSnapshot()).toMatchObject({
    status: "error",
    libraryError: undefined,
    positionError: false,
  });

  service.goOnline();
  const release = service.hold();
  const refreshing = sync.refresh();
  expect(sync.getSnapshot()).toMatchObject({
    status: "error",
    syncing: true,
    refreshing: true,
  });
  release();
  await refreshing;
  expect(sync.getSnapshot()).toMatchObject({
    status: "synced",
    refreshing: false,
    syncing: false,
  });
  sync.disconnect();
  expect(sync.getSnapshot()).toMatchObject({
    status: "unlinked",
    positionError: false,
  });
});

test("position failures persist alongside a library error and retry on refresh", async () => {
  local().save({ recap: first });
  await createGroup();
  service.goOffline();
  expect(await librarySync.save({ recap: second })).toBe("failed");
  await librarySync.reportPosition(first.video.id, 42);
  const reloaded = new LibrarySync(local());
  expect(reloaded.getSnapshot()).toMatchObject({
    status: "error",
    libraryError: "pending",
    positionError: true,
  });

  service.goOnline();
  await reloaded.refresh();
  expect((await online("progress")).positions[first.video.id]).toBe(42);
  expect(await onlineTitles()).toEqual(
    [first.video.title, second.video.title].sort(),
  );
  expect(reloaded.getSnapshot()).toMatchObject({
    status: "synced",
    positionError: false,
  });
  expect(reloaded.getSnapshot().libraryError).toBeUndefined();
});

test("a successful position send clears its error after an offline refresh", async () => {
  local().save({ recap: first });
  await createGroup();
  service.goOffline();
  await librarySync.reportPosition(first.video.id, 10);
  await refresh();
  expect(librarySync.getSnapshot()).toMatchObject({
    status: "error",
    positionError: true,
  });
  service.goOnline();
  await librarySync.reportPosition(first.video.id, 20);
  expect(librarySync.getSnapshot()).toMatchObject({
    status: "synced",
    positionError: false,
  });
});

test("an older position response does not clear a newer pending position", async () => {
  local().save({ recap: first });
  await createGroup();
  service.requests.length = 0;
  const release = service.hold();
  const firstSend = librarySync.reportPosition(first.video.id, 10);
  await waitFor(() => expect(service.requests).toContain("PUT progress"));
  const secondSend = librarySync.reportPosition(first.video.id, 20);
  release();
  await firstSend;
  expect(new LibrarySync(local()).getSnapshot().positionError).toBe(true);
  await secondSend;
  expect((await online("progress")).positions[first.video.id]).toBe(20);
  expect(librarySync.getSnapshot().positionError).toBe(false);
});

test("a concurrent position report preserves another video's newer online position", async () => {
  local().save({ recap: first });
  local().save({ recap: second });
  local().setPositions({ [first.video.id]: 10, [second.video.id]: 20 });
  const pairing = await createGroup();
  await useDevice("B");
  await join(pairing);
  await librarySync.reportPosition(first.video.id, 90);
  await useDevice("A");
  const otherTab = new LibrarySync(local());
  let sending: Promise<void> | undefined;
  service.beforeNext("GET progress", () => {
    sending = otherTab.reportPosition(second.video.id, 40);
  });
  await refresh();
  await sending;
  expect((await online("progress")).positions).toMatchObject({
    [first.video.id]: 90,
    [second.video.id]: 40,
  });
  await useDevice("B");
  await refresh();
  expect(positions()).toEqual([90, 40]);
});

test("a position reported during a refresh is not replaced by the response", async () => {
  local().save({ recap: first });
  const pairing = await createGroup();
  await useDevice("B");
  await join(pairing);
  await librarySync.reportPosition(first.video.id, 90);
  await useDevice("A");
  let sending: Promise<void> | undefined;
  service.beforeNext("GET progress", () => {
    sending = librarySync.reportPosition(first.video.id, 25);
  });
  await refresh();
  await sending;
  expect(positions()).toEqual([25]);
  expect((await online("progress")).positions[first.video.id]).toBe(25);
});

test("a repeated position reported during refresh is not replaced by a newer online copy", async () => {
  local().save({ recap: first });
  local().setPositions({ [first.video.id]: 25 });
  const pairing = await createGroup();
  await useDevice("B");
  await join(pairing);
  await librarySync.reportPosition(first.video.id, 90);
  await useDevice("A");
  let sending: Promise<void> | undefined;
  service.beforeNext("GET progress", () => {
    sending = librarySync.reportPosition(first.video.id, 25);
  });
  await refresh();
  await sending;
  expect(positions()).toEqual([25]);
  expect((await online("progress")).positions[first.video.id]).toBe(25);
});

test("disconnecting during a refresh prevents a stale remote copy from being applied", async () => {
  local().save({ recap: first });
  const pairing = await createGroup();
  await useDevice("B");
  await join(pairing);
  await librarySync.save({ recap: second });
  await useDevice("A");
  service.requests.length = 0;
  const release = service.hold();
  const refreshing = librarySync.refresh();
  await waitFor(() => expect(service.requests).toContain("GET library"));
  librarySync.disconnect();
  release();
  await refreshing;
  expect(localTitles()).toEqual([first.video.title]);
  expect(librarySync.getSnapshot().status).toBe("unlinked");
});

test("a newer online position replaces an unsent local position and clears its error", async () => {
  local().save({ recap: first });
  const pairing = await createGroup();
  await useDevice("B");
  await join(pairing);
  service.goOffline();
  await librarySync.reportPosition(first.video.id, 20);
  expect(librarySync.getSnapshot().positionError).toBe(true);

  await useDevice("A");
  service.goOnline();
  await librarySync.reportPosition(first.video.id, 90);
  await useDevice("B");
  await refresh();
  expect(positions()).toEqual([90]);
  expect(librarySync.getSnapshot().positionError).toBe(false);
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

test("a slow removal does not leave the recap opened in the meantime", async () => {
  local().save({ recap: first });
  local().save({ recap: second });
  await createGroup();
  const release = service.hold();
  open(`/saved/${second.video.id}`);
  await options();
  await clickWhenEnabled("Remove from saved");
  fireEvent.click(screen.getByRole("link", { name: "View your recaps" }));
  fireEvent.click(
    screen.getAllByRole("link", { name: new RegExp(first.video.title) })[0],
  );
  release();
  await waitFor(() => expect(localTitles()).toHaveLength(1));
  await refresh();
  expect(screen.getByText(first.abstract)).toBeTruthy();
});

test("a save that finds the browser unlinked stores management access as without sync", async () => {
  local().save({ recap: first });
  await createGroup();

  const saving = librarySync.save({ recap: first, management });
  librarySync.disconnect();

  expect(await saving).toBe("local");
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
  expect(librarySync.getSnapshot().libraryError).toBe("too-large");
  service.requests.length = 0;
  await refresh();
  expect(service.requests).not.toContain("PUT library");
  expect(librarySync.getSnapshot().libraryError).toBe("too-large");

  await useDevice("A");
  await librarySync.save({ recap: third });
  await useDevice("B");
  await refresh();
  expect(localTitles()).toEqual([first.video.title, third.video.title]);
  expect(librarySync.getSnapshot().libraryError).toBeUndefined();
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

    open(pairing ? `/saved#sync=${pairing}` : "/devices");
    await clickWhenEnabled(
      pairing ? "Connect this browser" : "Enable recap sync",
    );

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Your library is too large to sync.",
    );
    expect(localStorage.getItem(STATE_KEY)).toBeNull();
    expect(localStorage.getItem(LIBRARY_KEY)).toBe(before);
    expect(service.object("library")).toEqual(online);
  },
);

test("an identical recap visible in a connected library does not offer to save management access", async () => {
  await createGroup();
  await librarySync.save({ recap: first });
  open(adminPath);
  await options();
  expect(
    screen.getByText(/Management access from this link is not saved/),
  ).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Save administrator access" }),
  ).toBeNull();
  expect(entries()[0].management).toBeUndefined();
});

test("an offline save keeps management access for the next upload", async () => {
  await createGroup();
  await librarySync.save({ recap: first });
  service.goOffline();

  expect(await librarySync.save({ recap: first, management })).toBe("failed");
  expect(entries()[0].management).toEqual(management);

  service.goOnline();
  await librarySync.save({ recap: second });
  expect(
    (await onlineEntries()).find(
      (entry) => entry.recap.video.id === first.video.id,
    )?.management,
  ).toEqual(management);
});

test.each([false, true])(
  "a save replaces an unseen concurrent recap after a conflict (incoming management: %s)",
  async (withManagement) => {
    const pairing = await createGroup();
    await useDevice("B");
    await join(pairing);
    await useDevice("A");
    await librarySync.save({
      recap: { ...first, abstract: "From A" },
      management,
    });

    await useDevice("B");
    const newManagement = { ...management, ownerSecret: "x".repeat(43) };
    service.requests.length = 0;
    expect(
      await librarySync.save({
        recap: first,
        ...(withManagement ? { management: newManagement } : {}),
      }),
    ).toBe("synced");
    expect(service.requests).toEqual([
      "PUT library",
      "GET library",
      "PUT library",
    ]);
    const [entry] = await onlineEntries();
    expect(entry.recap).toEqual(first);
    expect(entry.management).toEqual(
      withManagement ? newManagement : management,
    );
    expect(entries()[0].managementMatchesRecap).toBe(withManagement);
  },
);

test("a recap not visible at the click is replaced without another confirmation", async () => {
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
  await screen.findByText("Recap saved in this browser.");
  expect(
    screen.queryByRole("button", { name: "Replace saved recap" }),
  ).toBeNull();
  expect((await onlineEntries())[0].recap).toEqual(first);
});

test("a conflict replaces locally retained credentials with the online copy's credentials", async () => {
  local().save({ recap: first, management });
  const pairing = await createGroup();
  await useDevice("B");
  await join(pairing);
  const onlineManagement = { ...management, ownerSecret: "x".repeat(43) };
  await librarySync.save({ recap: first, management: onlineManagement });

  await useDevice("A");
  expect(
    await librarySync.save({ recap: { ...first, abstract: "Replacement" } }),
  ).toBe("synced");
  expect(entries()[0].management).toEqual(onlineManagement);
  expect((await onlineEntries())[0].management).toEqual(onlineManagement);
});

test.each(["save", "remove", "progress"] as const)(
  "a pending %s after expiry reaches a second browser at the previous version",
  async (change) => {
    local().save({ recap: first });
    local().setPositions({ [first.video.id]: 10 });
    const pairing = await createGroup();
    await useDevice("B");
    await join(pairing);
    await useDevice("A");
    await refresh();
    await useDevice("B");
    await refresh();
    await useDevice("A");
    service.expire(change === "progress" ? "progress" : "library");
    service.goOffline();
    if (change === "save") {
      expect(await librarySync.save({ recap: second })).toBe("failed");
    } else if (change === "remove") {
      expect(await librarySync.remove(first.video.id)).toBe("failed");
    } else {
      await librarySync.reportPosition(first.video.id, 90);
    }
    service.goOnline();
    await refresh();
    await useDevice("B");
    await refresh();
    if (change === "save") {
      expect(localTitles()).toEqual(
        [first.video.title, second.video.title].sort(),
      );
    } else if (change === "remove") {
      expect(localTitles()).toEqual([]);
    } else {
      expect(positions()).toEqual([90]);
    }
  },
);

test("a position reported while checking an expired dataset uses a new version", async () => {
  local().save({ recap: first });
  local().setPositions({ [first.video.id]: 10 });
  const pairing = await createGroup();
  await useDevice("B");
  await join(pairing);
  await useDevice("A");
  await refresh();
  await useDevice("B");
  await refresh();
  await useDevice("A");
  const previousVersion = service.object("progress")!.version;
  service.expire("progress");
  let sending: Promise<void> | undefined;
  service.beforeNext("GET progress", () => {
    sending = librarySync.reportPosition(first.video.id, 90);
  });
  await refresh();
  expect(service.object("progress")!.version).toBeGreaterThan(previousVersion);
  await sending;
  await useDevice("B");
  await refresh();
  expect(positions()).toEqual([90]);
});

test("a failed first position upload is reported and retried", async () => {
  local().save({ recap: first });
  local().setPositions({ [first.video.id]: 42 });
  service.beforeNext("PUT progress", () => {
    throw new TypeError("Offline");
  });
  await createGroup();
  expect(librarySync.getSnapshot()).toMatchObject({
    status: "error",
    positionError: true,
  });
  service.beforeNext("PUT progress", () => {
    throw new TypeError("Offline");
  });
  await refresh();
  expect(librarySync.getSnapshot().positionError).toBe(true);
  await refresh();
  expect((await online("progress")).positions[first.video.id]).toBe(42);
  expect(librarySync.getSnapshot()).toMatchObject({
    status: "synced",
    positionError: false,
  });
});

test("a failed first empty progress upload is a refresh failure, not a position failure", async () => {
  local().save({ recap: first });
  service.beforeNext("PUT progress", () => {
    throw new TypeError("Offline");
  });
  await createGroup();
  expect(librarySync.getSnapshot()).toMatchObject({
    status: "error",
    libraryError: undefined,
    positionError: false,
  });
  await refresh();
  expect(librarySync.getSnapshot()).toMatchObject({
    status: "synced",
    positionError: false,
  });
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
  open("/devices");
  await clickWhenEnabled("Add a device");
  expect(screen.getByAltText("Private pairing QR code")).toBeTruthy();
  await clickWhenEnabled("Unlink this browser");
  expect(screen.queryByAltText("Private pairing QR code")).toBeNull();
  expect(screen.queryByLabelText("Private pairing link")).toBeNull();
  expect(localStorage.getItem(STATE_KEY)).toBeNull();
  expect(entries()).toHaveLength(1);
  service.requests.length = 0;
  await refresh();
  await librarySync.reportPosition(first.video.id, 5);
  expect(service.requests).toEqual([]);

  await clickWhenEnabled("Enable recap sync");
  await screen.findByRole("button", { name: "Unlink this browser" });
  expect(state().pairing).not.toBe(pairing);

  await useDevice("A");
  await refresh();
  expect(state().pairing).toBe(pairing);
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
