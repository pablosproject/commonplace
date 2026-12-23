// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  PlaybackTracker,
  PlayerState,
} from "../src/shared/recap/playbackTracker";

let player: { time: number; getCurrentTime: () => number };
let tracker: PlaybackTracker;
let reports: number[];

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setInterval", "clearInterval", "Date", "performance"],
  });
  reports = [];
  player = {
    time: 0,
    getCurrentTime: () => player.time,
  };
  tracker = new PlaybackTracker({
    videoId: "abcdefghijk",
    startAtSeconds: 0,
    onTime: () => {},
    playback: () => ({
      save: () => {},
      sync: { refreshing: false, report: (seconds) => reports.push(seconds) },
    }),
  });
  tracker.attach(player);
});

afterEach(() => {
  tracker.dispose();
  vi.useRealTimers();
});

test.each([
  ["forward while playing", 300, () => {}, []],
  ["back while playing", 12, () => {}, []],
  ["while paused", 300, () => tracker.stateChanged(PlayerState.PAUSED), [20]],
])(
  "a jump %s is sent once the position settles",
  (_case, target, prepare, before) => {
    play(10);
    watch(10);
    prepare();

    player.time = target;
    vi.advanceTimersByTime(500);
    expect(reports).toEqual(before);
    vi.advanceTimersByTime(500);

    expect(reports).toEqual([...before, target]);
  },
);

test("a run of jumps is sent once, where it stops", () => {
  play(10);

  for (const seconds of [60, 120, 180, 240]) {
    player.time = seconds;
    vi.advanceTimersByTime(500);
  }
  expect(reports).toEqual([]);
  vi.advanceTimersByTime(500);

  expect(reports).toEqual([240]);
});

test("playing at double speed is not a jump", () => {
  play(10);

  watch(20, 2);

  expect(reports).toEqual([]);
});

function play(seconds: number) {
  player.time = seconds;
  tracker.stateChanged(PlayerState.PLAYING);
}

function watch(seconds: number, rate = 1) {
  for (let tick = 0; tick < seconds * 2; tick++) {
    player.time += rate / 2;
    vi.advanceTimersByTime(500);
  }
}
