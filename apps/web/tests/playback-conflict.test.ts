// @vitest-environment jsdom
import { Blob } from "node:buffer";
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  decryptSyncProgress,
  PROGRESS_SYNC_PATH,
  syncEnvelopeSchema,
  toBase64Url,
  type Recap,
} from "@commonplace/video-util";
import { LibraryStorage } from "../src/shared/library/storage";
import { LibrarySync } from "../src/shared/library/sync";
import { recap } from "./library-fixtures";
import { memoryStorage, syncService } from "./sync-service";

vi.hoisted(() => vi.stubEnv("VITE_LIBRARY_SYNC", "1"));

const other = withVideo("bbbbbbbbbbb");
let service: ReturnType<typeof syncService>;
let capability: string;
let key: string;

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(1_000);
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("Blob", Blob);
  service = syncService();
  capability = secret();
  key = secret();
  localStorage.setItem("commonplace.library-sync.v1", `${capability}.${key}`);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("the Play accepted last by the service takes control, whatever the device clocks say", async () => {
  const [a, b] = await pairedDevices(recap);

  vi.setSystemTime(9_000);
  await a.play(recap, 10);
  vi.setSystemTime(2_000);
  await b.play(recap, 50);

  const superseded = await a.progress(recap, 20);
  expect(superseded).toEqual({ positionSeconds: 50 });
  expect((await remoteProgress())[recap.video.id].sessionId).toBe(b.session);
  expect((await remoteProgress())[recap.video.id].positionSeconds).toBe(50);
  expect(a.position(recap)).toBe(50);

  expect(await a.progress(recap, 60)).toEqual({ positionSeconds: 50 });
  expect((await remoteProgress())[recap.video.id].positionSeconds).toBe(50);
});

test("two Plays accepted at the same moment both succeed in order and only the last keeps control", async () => {
  const [a, b] = await pairedDevices(recap);

  service.holdUploads();
  const plays = [a.play(recap, 10), b.play(recap, 50)];
  await vi.waitFor(() => expect(service.heldUploads()).toBe(2));
  service.releaseUploads();
  await Promise.all(plays);

  const winner = (await remoteProgress())[recap.video.id];
  const [first, second] = winner.sessionId === a.session ? [b, a] : [a, b];
  expect(winner.supersedes).toContain(first.session);
  expect(await first.progress(recap, 70)).toEqual({
    positionSeconds: winner.positionSeconds,
  });
  expect(await second.progress(recap, 80)).toBeUndefined();
  expect((await remoteProgress())[recap.video.id]).toMatchObject({
    sessionId: second.session,
    positionSeconds: 80,
  });
});

test("a late retry of an old session never takes control back, a new Play does", async () => {
  const [a, b] = await pairedDevices(recap);
  await a.play(recap, 10);
  await b.play(recap, 50);

  service.goOffline();
  expect(await a.progress(recap, 30)).toBeUndefined();
  service.goOnline();
  await a.sync.sync();

  expect((await remoteProgress())[recap.video.id]).toMatchObject({
    sessionId: b.session,
    positionSeconds: 50,
  });
  expect(a.position(recap)).toBe(50);

  await a.play(recap, 51);
  const taken = (await remoteProgress())[recap.video.id];
  expect(taken.sessionId).toBe(a.session);
  expect(taken.supersedes).toContain(b.session);
  expect(await b.progress(recap, 55)).toEqual({ positionSeconds: 51 });
});

test("players of different videos never conflict", async () => {
  const [a, b] = await pairedDevices(recap, other);

  service.holdUploads();
  const plays = [a.play(recap, 10), b.play(other, 50)];
  await vi.waitFor(() => expect(service.heldUploads()).toBe(2));
  service.releaseUploads();
  await Promise.all(plays);

  expect(await a.progress(recap, 20)).toBeUndefined();
  expect(await b.progress(other, 60)).toBeUndefined();
  const progress = await remoteProgress();
  expect(progress[recap.video.id]).toMatchObject({
    sessionId: a.session,
    positionSeconds: 20,
  });
  expect(progress[other.video.id]).toMatchObject({
    sessionId: b.session,
    positionSeconds: 60,
  });
});

test("an unsent newer position of the same session is not overwritten by the older remote one", async () => {
  const [a, b] = await pairedDevices(recap);
  await a.play(recap, 30);

  service.goOffline();
  await a.progress(recap, 95);
  service.goOnline();
  await a.sync.sync();

  expect((await remoteProgress())[recap.video.id].positionSeconds).toBe(95);
  expect(a.position(recap)).toBe(95);
  await b.sync.sync();
  expect(b.position(recap)).toBe(95);
});

test.each(["the player", "the other device"])(
  "a device holding an older position of a session it does not play never rewinds it, when %s syncs first",
  async (syncsFirst) => {
    const [a, b] = await pairedDevices(recap);
    await a.play(recap, 150);
    await b.sync.sync();

    service.goOffline();
    await a.progress(recap, 200);
    service.goOnline();
    const order = syncsFirst === "the player" ? [a, b] : [b, a];
    for (const { sync } of [...order, ...order]) {
      await sync.sync();
    }

    expect((await remoteProgress())[recap.video.id].positionSeconds).toBe(200);
    expect(a.position(recap)).toBe(200);
    expect(b.position(recap)).toBe(200);
  },
);

test("tabs of one browser see each other's Play without a request", async () => {
  const storage = memoryStorage();
  const [first, second] = [device(storage), device(storage)];
  first.library.save({ recap });
  await first.sync.sync(true);
  await second.sync.sync();

  await first.play(recap, 10);
  await second.play(recap, 40);
  const requests = service.requests();

  expect(await first.progress(recap, 20)).toEqual({ positionSeconds: 40 });
  expect(service.requests()).toBe(requests);
});

function secret() {
  return toBase64Url(webcrypto.getRandomValues(new Uint8Array(32)));
}

function withVideo(id: string): Recap {
  return {
    ...recap,
    video: { ...recap.video, id, url: `https://youtu.be/${id}`, title: id },
  };
}

function device(storage = memoryStorage()) {
  const library = new LibraryStorage(storage);
  const sync = new LibrarySync(library);
  const sessions = new Map<string, string>();
  const entryId = (video: Recap) => library.getEntryId(video.video.id) ?? "";

  return {
    library,
    sync,
    get session() {
      return [...sessions.values()].at(-1);
    },
    play(video: Recap, positionSeconds: number) {
      const sessionId = crypto.randomUUID();
      sessions.set(video.video.id, sessionId);
      return sync.reportProgress(video.video.id, entryId(video), {
        intent: "play",
        progress: { sessionId, positionSeconds },
      });
    },
    progress(video: Recap, positionSeconds: number) {
      return sync.reportProgress(video.video.id, entryId(video), {
        intent: "progress",
        progress: {
          sessionId: sessions.get(video.video.id) ?? "",
          positionSeconds,
        },
      });
    },
    position(video: Recap) {
      return library
        .getSnapshot()
        .entries.find((entry) => entry.recap.video.id === video.video.id)
        ?.playback?.positionSeconds;
    },
  };
}

async function pairedDevices(...recaps: Recap[]) {
  const [first, second] = [device(), device()];
  for (const saved of recaps) {
    first.library.save({ recap: saved });
  }

  await first.sync.sync(true);
  await second.sync.sync();
  return [first, second];
}

async function remoteProgress() {
  const body = service.groups()[capability][PROGRESS_SYNC_PATH];
  const { data } = syncEnvelopeSchema.parse(JSON.parse(body));
  return decryptSyncProgress(data, key);
}
