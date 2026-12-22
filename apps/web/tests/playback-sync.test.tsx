// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { decryptJson } from "@commonplace/video-util";
import { LibraryStorage } from "../src/shared/library/storage";
import { LibrarySync } from "../src/shared/library/sync";
import { librarySync } from "../src/shared/library/useLibrary";
import { recap } from "./library-fixtures";
import { openLibraryPage as open } from "./render-library-page";
import { syncService } from "./sync-service";

vi.hoisted(() => vi.stubEnv("VITE_LIBRARY_SYNC", "1"));

const videoId = recap.video.id;
const UNSTARTED = -1;
const ENDED = 0;
const PLAYING = 1;
const PAUSED = 2;
const CUED = 5;

let player: SimulatedPlayer;
let service: ReturnType<typeof syncService>;
let pairing: string;
let otherStorage: [string, string][] | undefined;
let suspendedFor: number;

class SimulatedPlayer {
  time = 0;
  start: number;
  playVideo = vi.fn();
  seekTo = vi.fn();
  destroy = vi.fn();
  cueVideoById = vi.fn(({ startSeconds }: { startSeconds: number }) => {
    this.start = startSeconds;
    this.time = 0;
    this.emit(UNSTARTED);
    this.emit(CUED);
  });

  constructor(
    _elementId: string,
    private options: {
      playerVars: Record<string, string | number>;
      events: {
        onReady: () => void;
        onStateChange: (event: { data: number }) => void;
      };
    },
  ) {
    this.start = Number(options.playerVars.start ?? 0);
    player = this;
  }

  ready() {
    act(() => this.options.events.onReady());
  }

  play(time: number) {
    this.time = time;
    this.emit(PLAYING);
  }

  pause(time: number) {
    this.time = time;
    this.emit(PAUSED);
  }

  emit(data: number) {
    act(() => this.options.events.onStateChange({ data }));
  }

  getCurrentTime() {
    return this.time;
  }
}

beforeEach(async () => {
  localStorage.clear();
  otherStorage = undefined;
  suspendedFor = 0;
  const startedAt = Date.now();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
  const clockStart = performance.now();
  vi.spyOn(Date, "now").mockImplementation(
    () => startedAt + performance.now() - clockStart + suspendedFor,
  );
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  window.YT = { Player: SimulatedPlayer };
  service = syncService();
  window.dispatchEvent(new StorageEvent("storage"));
  new LibraryStorage(localStorage).save({ recap });
  expect(await librarySync.connect()).toBe("connected");
  pairing = JSON.parse(
    localStorage.getItem("commonplace.library-sync.v1")!,
  ).pairing;
});

afterEach(async () => {
  cleanup();
  service.goOffline();
  await librarySync.refresh();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete window.YT;
});

test("a minute reached on one device is where an unstarted player on another starts", async () => {
  await openPlayer();
  player.play(10);
  player.pause(40);
  await expectOnlinePosition(40);
  cleanup();

  await openPlayer();
  expect(player.start).toBe(40);
  const sent = progressUploads();
  await advance(31_000);
  player.emit(CUED);
  expect(progressUploads()).toBe(sent);
  expect(localPosition()).toBe(40);
});

test.each([
  ["never played", () => {}],
  [
    "paused",
    () => {
      player.play(10);
      player.pause(40);
    },
  ],
  [
    "ended",
    () => {
      player.play(10);
      player.time = 600;
      player.emit(ENDED);
    },
  ],
])(
  "returning to a %s player cues the other device's minute without playing",
  async (_state, use) => {
    await openPlayer();
    use();
    await settle();
    await onOtherDevice((sync) => sync.reportPosition(videoId, 90));
    const sent = progressUploads();

    await returnToTab();

    expect(player.cueVideoById).toHaveBeenCalledExactlyOnceWith({
      videoId,
      startSeconds: 90,
    });
    expect(player.playVideo).not.toHaveBeenCalled();
    expect(player.seekTo).not.toHaveBeenCalled();
    await advance(31_000);
    expect(progressUploads()).toBe(sent);
    expect(localPosition()).toBe(90);
    await expectOnlinePosition(90);
  },
);

test("a paused player keeps its position when no other device moved it", async () => {
  await openPlayer();
  player.play(10);
  player.pause(40.7);

  await returnToTab();

  expect(player.cueVideoById).not.toHaveBeenCalled();
});

test("pausing during a refresh does not send the player back a few seconds", async () => {
  await openPlayer();
  player.play(40);
  const release = service.hold();
  fireEvent(document, new Event("visibilitychange"));

  player.pause(43);
  release();
  await settle();

  expect(player.cueVideoById).not.toHaveBeenCalled();
  await expectOnlinePosition(43);
});

test("a minute downloaded before the player is ready is cued once it is", async () => {
  open(`/saved/${videoId}`);
  await settle();
  await onOtherDevice((sync) => sync.reportPosition(videoId, 90));
  await returnToTab();

  player.ready();

  expect(player.start).toBe(90);
  expect(player.playVideo).not.toHaveBeenCalled();
});

test("a playing video is never moved, and reports every 30 seconds when the minute changed", async () => {
  await openPlayer();
  player.play(10);
  await onOtherDevice((sync) => sync.reportPosition(videoId, 90));
  await returnToTab();
  expect(player.cueVideoById).not.toHaveBeenCalled();
  expect(player.seekTo).not.toHaveBeenCalled();

  const sent = progressUploads();
  await watch(29);
  expect(progressUploads()).toBe(sent);
  await watch(1.5);
  expect(progressUploads()).toBe(sent + 1);
  await expectOnlinePosition(40);

  await advance(31_000);
  expect(progressUploads()).toBe(sent + 1);
  await watch(1);
  expect(progressUploads()).toBe(sent + 2);
});

test.each([
  ["forward while playing", 300, () => {}],
  ["back while playing", 12, () => {}],
  ["while paused", 300, () => player.pause(player.time)],
])("a jump %s is sent at once", async (_case, target, prepare) => {
  await openPlayer();
  player.play(10);
  await watch(10);
  prepare();
  await settle();
  const sent = progressUploads();

  player.time = target;
  await advance(1_000);

  expect(progressUploads()).toBe(sent + 1);
  await expectOnlinePosition(target);
});

test("the first timepoint click is sent at once", async () => {
  await openPlayer();
  fireEvent.click(
    screen.getAllByRole("link", { name: "0:01ExampleA useful point" })[0],
  );
  player.play(1);

  await advance(1_000);

  await expectOnlinePosition(1);
});

test("a run of jumps is sent once, where it stops", async () => {
  await openPlayer();
  player.play(10);
  await settle();
  const sent = progressUploads();

  for (const seconds of [60, 120, 180, 240]) {
    player.time = seconds;
    await advance(500);
  }
  expect(progressUploads()).toBe(sent);
  await advance(500);

  expect(progressUploads()).toBe(sent + 1);
  await expectOnlinePosition(240);
});

test("playing at double speed is not a jump", async () => {
  await openPlayer();
  player.play(10);
  const sent = progressUploads();

  await watch(20, 2);

  expect(progressUploads()).toBe(sent);
});

test("a timepoint click keeps a refresh from cancelling the playback it starts", async () => {
  await openPlayer();
  await onOtherDevice((sync) => sync.reportPosition(videoId, 90));
  fireEvent.click(
    screen.getAllByRole("link", { name: "0:01ExampleA useful point" })[0],
  );

  await returnToTab();

  expect(player.seekTo).toHaveBeenCalledWith(1, true);
  expect(player.cueVideoById).not.toHaveBeenCalled();
});

test("a timepoint click while the synced minute is still loading plays once it has loaded", async () => {
  await openPlayer();
  await onOtherDevice((sync) => sync.reportPosition(videoId, 90));
  player.cueVideoById.mockImplementation(() => {});
  await returnToTab();
  expect(player.cueVideoById).toHaveBeenCalledOnce();

  fireEvent.click(
    screen.getAllByRole("link", { name: "0:01ExampleA useful point" })[0],
  );
  player.seekTo.mockClear();
  player.playVideo.mockClear();
  player.emit(CUED);

  expect(player.seekTo).toHaveBeenCalledExactlyOnceWith(1, true);
  expect(player.playVideo).toHaveBeenCalledOnce();

  player.play(1);
  player.emit(CUED);
  expect(player.seekTo).toHaveBeenCalledOnce();
});

test.each([
  ["the overdue report comes first", () => advance(500)],
  [
    "the pause arrives before the refresh",
    async () => {
      player.pause(127);
      await returnToTab();
    },
  ],
  [
    "the pause arrives after the refresh",
    async () => {
      await returnToTab();
      player.pause(127);
    },
  ],
])(
  "a player woken from a suspension does not bring back its old minute when %s",
  async (_order, wake) => {
    await playUntilReportIsDue();
    await onOtherDevice((sync) => sync.reportPosition(videoId, 421));

    suspend(45_000);
    player.time = 127;
    await wake();

    await expectOnlinePosition(421);
    expect(localPosition()).toBe(421);
  },
);

test("a player paused by a suspension moves to the other device's minute", async () => {
  await playUntilReportIsDue();
  await onOtherDevice((sync) => sync.reportPosition(videoId, 421));

  suspend(45_000);
  await returnToTab();
  player.pause(127);

  expect(player.cueVideoById).toHaveBeenCalledExactlyOnceWith({
    videoId,
    startSeconds: 421,
  });
});

test("a video that goes on after a suspension is reported again", async () => {
  await playUntilReportIsDue();
  suspend(45_000);
  player.time = 127;
  await advance(500);
  await expectOnlinePosition(125);

  player.time = 133;
  await advance(500);
  player.time = 163;
  await advance(31_000);

  await expectOnlinePosition(163);
});

test("a paused player moved by hand after a suspension is still reported", async () => {
  await playUntilReportIsDue();
  player.pause(127);
  await expectOnlinePosition(127);

  suspend(45_000);
  await returnToTab();
  await advance(500);
  player.time = 300;
  await advance(31_000);

  await expectOnlinePosition(300);
});

test("a second suspension right after waking still withholds the old minute", async () => {
  await playUntilReportIsDue();
  suspend(45_000);
  player.time = 127;
  await advance(500);
  await onOtherDevice((sync) => sync.reportPosition(videoId, 421));

  suspend(45_000);
  player.pause(133);
  await returnToTab();

  await expectOnlinePosition(421);
});

test("a hidden video that kept playing between slow timers is still reported", async () => {
  await playUntilReportIsDue();
  suspend(60_000);

  player.pause(185);

  await expectOnlinePosition(185);
});

test("a video removed elsewhere keeps playing and is not recreated", async () => {
  await openPlayer();
  player.play(10);
  await onOtherDevice((sync) => sync.remove(videoId));

  await returnToTab();
  expect(screen.getByRole("button", { name: "Save recap" })).toBeTruthy();
  expect(player.destroy).not.toHaveBeenCalled();
  expect(player.cueVideoById).not.toHaveBeenCalled();

  player.pause(50);
  await advance(31_000);
  expect(new LibraryStorage(localStorage).read()).toEqual([]);
  expect((await online("library")).entries).toEqual([]);
});

test("a player opened before the video was removed cannot write it back", async () => {
  await openPlayer();
  player.play(10);
  await onOtherDevice((sync) => sync.remove(videoId));
  await onOtherDevice((sync) => sync.reportPosition(videoId, 20));

  player.pause(50);
  await settle();

  expect(new LibraryStorage(localStorage).read()).toEqual([]);
  expect((await online("library")).entries).toEqual([]);
  expect(player.destroy).not.toHaveBeenCalled();
});

test("the player reports a position as unsent only when its send fails", async () => {
  await openPlayer();
  player.play(10);
  const release = service.hold();
  player.pause(40);
  await act(async () => {});
  expect(librarySync.getSnapshot().syncing).toBe(true);
  expect(screen.getByText("Position synced")).toBeTruthy();
  expect(screen.queryByText("Position not synced")).toBeNull();
  release();
  await settle();
  expect(screen.getByText("Position synced")).toBeTruthy();

  service.goOffline();
  player.play(41);
  player.pause(60);
  await settle();
  expect(screen.getByText("Position not synced")).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "Devices: Not synced" }),
  ).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();

  service.goOnline();
  await settle();
  expect(screen.getByText("Position synced")).toBeTruthy();
  await expectOnlinePosition(60);
});

test("a recap removed elsewhere stays open without a position status", async () => {
  await openPlayer();
  expect(screen.getByText("Position synced")).toBeTruthy();
  await onOtherDevice((sync) => sync.remove(videoId));
  await returnToTab();
  expect(player.destroy).not.toHaveBeenCalled();
  expect(screen.queryByText(/^Position/)).toBeNull();
});

async function openPlayer() {
  open(`/saved/${videoId}`);
  await settle();
  player.ready();
}

async function playUntilReportIsDue() {
  await openPlayer();
  player.play(10);
  player.time = 125;
  await advance(31_000);
  await expectOnlinePosition(125);
  await advance(29_500);
}

async function watch(seconds: number, rate = 1) {
  await act(async () => {
    for (let tick = 0; tick < seconds * 2; tick++) {
      player.time += rate / 2;
      await vi.advanceTimersByTimeAsync(500);
    }
  });
  await settle();
}

function suspend(milliseconds: number) {
  suspendedFor += milliseconds;
}

async function settle() {
  await act(() => librarySync.refresh());
  await act(() => navigator.locks.request("settle", async () => {}));
}

async function returnToTab() {
  fireEvent(document, new Event("visibilitychange"));
  await settle();
}

async function advance(milliseconds: number) {
  await act(() => vi.advanceTimersByTimeAsync(milliseconds));
  await settle();
}

async function onOtherDevice(action: (sync: LibrarySync) => Promise<unknown>) {
  const here = Object.entries({ ...localStorage });
  restore(otherStorage ?? []);
  const library = new LibraryStorage(localStorage);
  const sync = new LibrarySync(library);
  if (otherStorage) {
    await sync.refresh();
  } else {
    expect(await sync.connect(pairing)).toBe("connected");
  }

  await action(sync);
  library.dispose();
  otherStorage = Object.entries({ ...localStorage });
  restore(here);
}

function restore(items: [string, string][]) {
  localStorage.clear();
  for (const [key, value] of items) {
    localStorage.setItem(key, value);
  }
}

function localPosition() {
  return new LibraryStorage(localStorage).read()[0].positionSeconds;
}

function progressUploads() {
  return service.requests.filter((request) => request === "PUT progress")
    .length;
}

async function online(dataset: "library" | "progress") {
  const [, key] = pairing.split(".");
  return (await decryptJson(
    service.object(dataset)!.data,
    key,
    8 * 1024 * 1024,
  )) as { entries: unknown[]; positions: Record<string, number> };
}

async function expectOnlinePosition(seconds: number) {
  await settle();
  expect((await online("progress")).positions[videoId]).toBe(seconds);
}
