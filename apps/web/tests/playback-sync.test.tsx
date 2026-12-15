// @vitest-environment jsdom
import { Blob } from "node:buffer";
import { webcrypto } from "node:crypto";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  decryptSyncProgress,
  encodePreview,
  encryptSyncProgress,
  PROGRESS_SYNC_PATH,
  syncEnvelopeSchema,
} from "@commonplace/video-util";
import { LibraryStorage } from "../src/shared/library/storage";
import { recap } from "./library-fixtures";
import { openLibraryPage as open } from "./render-library-page";
import { syncService } from "./sync-service";

vi.hoisted(() => vi.stubEnv("VITE_LIBRARY_SYNC", "1"));

const iframeStates = {
  playing: 1,
  paused: 2,
  buffering: 3,
  cued: 5,
};
let player: ControlledPlayer;

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("Blob", Blob);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  window.YT = { Player: ControlledPlayer };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete window.YT;
});

test("native Play and Pause sync only progress; a reopened device cues the last position", async () => {
  const fetchSync = syncedService();
  const collection = open("/saved");
  fireEvent.click(screen.getByRole("button", { name: "Enable recap sync" }));
  await screen.findByText("This browser is connected.");
  const invitation = screen.getByRole<HTMLInputElement>("textbox", {
    name: "Private pairing link",
  }).value;
  const pairing = new URL(invitation).hash.slice("#sync=".length);
  const key = pairing.split(".")[1];
  collection.unmount();

  const preview = await encodePreview(recap);
  const playing = open(`/preview${preview.hash}`);
  fireEvent.click(await screen.findByRole("button", { name: "Save recap" }));
  fireEvent.click(screen.getByRole("button", { name: "Save in this browser" }));
  await screen.findByText(/Save synced/);
  const savedRequests = fetchSync.mock.calls.length;
  expect(screen.queryByRole("button", { name: /and sync/ })).toBeNull();
  act(() => player.changeState("cued"));

  const timepoint = screen.getByRole("link", {
    name: "0:01ExampleA useful point",
  });
  fireEvent.click(timepoint);
  expect(player.playVideo).toHaveBeenCalledOnce();
  await act(async () => {
    player.changeState("paused");
    player.changeState("buffering");
    await vi.advanceTimersByTimeAsync(6_000);
    player.changeState("playing");
    player.changeState("playing");
    await vi.advanceTimersByTimeAsync(31_000);
    player.changeState("paused");
  });
  expect(fetchSync.mock.calls).toHaveLength(savedRequests);

  fireEvent.click(timepoint);
  act(() => {
    player.blockAutoplay();
    player.changeState("buffering");
    player.changeState("playing");
    player.changeState("playing");
  });
  const play = await uploadedProgress(fetchSync, key, 1);
  expect(play.positionSeconds).toBe(1);
  await act(async () => {
    player.changeState("buffering");
    await vi.advanceTimersByTimeAsync(31_000);
    player.changeState("playing");
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(progressUploads(fetchSync)).toHaveLength(1);

  player.time = 35;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(await uploadedProgress(fetchSync, key, 2)).toEqual({
    ...play,
    positionSeconds: 35,
    sequence: 1,
  });
  player.playVideo.mockClear();
  fireEvent.click(timepoint);
  expect(player.playVideo).not.toHaveBeenCalled();
  expect(progressUploads(fetchSync)).toHaveLength(2);

  act(() => {
    player.time = 39;
    player.changeState("paused");
    player.changeState("paused");
  });
  expect(await uploadedProgress(fetchSync, key, 3)).toEqual({
    ...play,
    positionSeconds: 39,
    sequence: 2,
  });
  expect(
    fetchSync.mock.calls
      .slice(savedRequests)
      .every(([path]) => path === PROGRESS_SYNC_PATH),
  ).toBe(true);
  playing.unmount();

  localStorage.clear();
  localStorage.setItem("commonplace.library-sync.v1", pairing);
  open(`/saved/${recap.video.id}`);
  await screen.findByRole("heading", { name: recap.video.title });
  expect(player.start).toBe(39);
  expect(player.playVideo).not.toHaveBeenCalled();
  await act(async () => {
    player.changeState("cued");
    player.changeState("paused");
    await vi.advanceTimersByTimeAsync(31_000);
  });
  expect(progressUploads(fetchSync)).toHaveLength(3);

  act(() => {
    player.time = 20;
    player.changeState("playing");
  });
  const resumed = await uploadedProgress(fetchSync, key, 4);
  expect(resumed.positionSeconds).toBe(20);
  expect(resumed.sessionId).not.toBe(play.sessionId);
  act(() => player.changeState("paused"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(31_000);
  });
  expect(progressUploads(fetchSync)).toHaveLength(4);
});

test("a player that discovers it was superseded jumps to the winner, pauses and stays silent until a new Play", async () => {
  const service = syncService();
  const collection = open("/saved");
  fireEvent.click(screen.getByRole("button", { name: "Enable recap sync" }));
  await screen.findByText("This browser is connected.");
  const [capability, key] = (
    localStorage.getItem("commonplace.library-sync.v1") ?? ""
  ).split(".");
  collection.unmount();

  const preview = await encodePreview(recap);
  open(`/preview${preview.hash}`);
  fireEvent.click(await screen.findByRole("button", { name: "Save recap" }));
  fireEvent.click(screen.getByRole("button", { name: "Save in this browser" }));
  await screen.findByText(/Save synced/);
  act(() => player.changeState("cued"));
  act(() => {
    player.time = 12;
    player.changeState("playing");
  });
  const puts = () =>
    vi
      .mocked(fetch)
      .mock.calls.filter(
        ([path, init]) => path === PROGRESS_SYNC_PATH && init?.method === "PUT",
      );
  await vi.waitFor(() => expect(puts()).toHaveLength(1));
  const mine = await remoteProgress();

  const winner = crypto.randomUUID();
  service.write(
    capability,
    PROGRESS_SYNC_PATH,
    JSON.stringify(
      await encryptSyncProgress(
        {
          [recap.video.id]: {
            ...mine,
            sessionId: winner,
            positionSeconds: 70,
            supersedes: [mine.sessionId],
          },
        },
        key,
      ),
    ),
  );

  await act(async () => {
    player.time = 20;
    await vi.advanceTimersByTimeAsync(31_000);
  });
  expect(player.time).toBe(70);
  expect(player.pauseVideo).toHaveBeenCalledOnce();

  await act(async () => {
    player.changeState("buffering");
    player.changeState("playing");
    player.changeState("paused");
    await vi.advanceTimersByTimeAsync(31_000);
  });
  expect(puts()).toHaveLength(1);
  expect((await remoteProgress()).sessionId).toBe(winner);

  act(() => {
    player.time = 71;
    player.changeState("playing");
  });
  await vi.waitFor(() => expect(puts()).toHaveLength(2));
  const retaken = await remoteProgress();
  expect(retaken.sessionId).not.toBe(winner);
  expect(retaken.supersedes).toContain(winner);
  expect(retaken.positionSeconds).toBe(71);

  async function remoteProgress() {
    const body = service.groups()[capability][PROGRESS_SYNC_PATH];
    const { data } = syncEnvelopeSchema.parse(JSON.parse(body));
    return (await decryptSyncProgress(data, key))[recap.video.id];
  }
});

test("an unlinked player saves locally and never calls sync", async () => {
  const fetchSync = vi.fn();
  vi.stubGlobal("fetch", fetchSync);
  const library = new LibraryStorage(localStorage);
  library.save({ recap });
  library.dispose();

  open(`/saved/${recap.video.id}`);
  await screen.findByRole("heading", { name: recap.video.title });
  await act(async () => {
    player.time = 105;
    player.changeState("playing");
    player.changeState("paused");
  });
  const reopened = new LibraryStorage(localStorage);
  expect(reopened.getSnapshot().entries[0].positionSeconds).toBe(105);
  reopened.dispose();
  expect(fetchSync).not.toHaveBeenCalled();
});

function syncedService() {
  const parts = new Map<string, { body: string; revision: string }>();
  const fetchSync = vi.fn(async (path: string, init?: RequestInit) => {
    const part = parts.get(path);
    if (init?.method !== "PUT") {
      return part
        ? new Response(part.body, { headers: { ETag: part.revision } })
        : new Response(null, { status: 204 });
    }

    const headers = new Headers(init.headers);
    if (
      part
        ? headers.get("If-Match") !== part.revision
        : headers.get("If-None-Match") !== "*"
    ) {
      return new Response(null, { status: 412 });
    }

    const revision = `"${crypto.randomUUID()}"`;
    parts.set(path, { body: String(init.body), revision });
    return new Response(null, { status: 204, headers: { ETag: revision } });
  });
  vi.stubGlobal("fetch", fetchSync);
  return fetchSync;
}

function progressUploads(fetchSync: ReturnType<typeof syncedService>) {
  return fetchSync.mock.calls.filter(
    ([path, init]) => path === PROGRESS_SYNC_PATH && init?.method === "PUT",
  );
}

async function uploadedProgress(
  fetchSync: ReturnType<typeof syncedService>,
  key: string,
  upload: number,
) {
  await vi.waitFor(() =>
    expect(progressUploads(fetchSync)).toHaveLength(upload),
  );
  const { data } = syncEnvelopeSchema.parse(
    JSON.parse(String(progressUploads(fetchSync)[upload - 1][1]?.body)),
  );
  const progress = await decryptSyncProgress(data, key);
  return progress[recap.video.id];
}

class ControlledPlayer {
  start: number;
  time = 0;

  constructor(
    _id: string,
    private options: ConstructorParameters<
      NonNullable<Window["YT"]>["Player"]
    >[1],
  ) {
    this.start = Number(options.playerVars.start ?? 0);
    player = this;
    queueMicrotask(options.events.onReady);
  }

  changeState(state: keyof typeof iframeStates) {
    this.options.events.onStateChange({ data: iframeStates[state] });
  }

  blockAutoplay() {
    this.options.events.onAutoplayBlocked();
  }

  getCurrentTime = () => this.time;
  seekTo = (seconds: number) => {
    this.time = seconds;
  };
  playVideo = vi.fn();
  pauseVideo = vi.fn();
}
