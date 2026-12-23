import type { SavedPlayback } from "./types";

const CHECK_INTERVAL_MS = 500;
const PROGRESS_INTERVAL_MS = 30_000;
const JUMP_TOLERANCE_MS = 2_000;
const MAX_PLAYBACK_RATE = 2;
const SUSPENSION_GAP_MS = 10_000;
const RESUMED_AFTER_SECONDS = 5;

export const PlayerState = {
  UNSTARTED: -1,
  ENDED: 0,
  PLAYING: 1,
  PAUSED: 2,
  CUED: 5,
} as const;

const IDLE_STATES: number[] = [
  PlayerState.UNSTARTED,
  PlayerState.ENDED,
  PlayerState.PAUSED,
  PlayerState.CUED,
];

export type TrackedPlayer = {
  cueVideoById?: (video: { videoId: string; startSeconds: number }) => void;
  getCurrentTime?: () => number;
  playVideo?: () => void;
  seekTo?: (seconds: number, allowSeekAhead: boolean) => void;
};

type PlaybackTrackerOptions = {
  videoId: string;
  startAtSeconds: number;
  onTime: (seconds: number) => void;
  playback: () => SavedPlayback;
};

// Applies the playback rules of device sync to a player: when its time is kept, when its position is sent, and when it moves to a synced position.
export class PlaybackTracker {
  private player: TrackedPlayer | null = null;
  private timer?: number;
  private playerState: number = PlayerState.UNSTARTED;
  private hasPlayed = false;
  private publishedSeconds?: number;
  private reportedSecond: number;
  private reportedAt?: number;
  private jumpedAt?: number;
  private checkedAt = Date.now();
  private checkedSeconds = 0;
  private wokeAtSeconds?: number;
  private pendingSeek: number | null = null;
  private requestedSeek: number | null = null;

  constructor(private options: PlaybackTrackerOptions) {
    this.reportedSecond = Math.floor(options.startAtSeconds);
  }

  attach(player: TrackedPlayer) {
    this.player = player;
    this.timer = window.setInterval(() => {
      this.checkPlayback();
      this.publishTime();

      if (this.isReportDue()) {
        this.reportPosition();
      }
    }, CHECK_INTERVAL_MS);

    if (this.pendingSeek !== null && this.seekPlayer(this.pendingSeek)) {
      this.pendingSeek = null;
    }

    this.followSyncedPosition();
  }

  dispose() {
    window.clearInterval(this.timer);
    this.player = null;
  }

  seek(seconds: number) {
    this.requestedSeek = seconds;
    if (!this.seekPlayer(seconds)) {
      this.pendingSeek = seconds;
    }
  }

  stateChanged(state: number) {
    // Checked before the new state is stored, or a pause on waking would hide the suspension.
    this.checkPlayback();
    this.playerState = state;
    if (state === PlayerState.PLAYING) {
      this.startReporting();
      if (this.requestedSeek !== null) {
        this.jumpedAt = this.checkedAt;
      }
    }

    if (
      state === PlayerState.PLAYING ||
      state === PlayerState.PAUSED ||
      state === PlayerState.ENDED
    ) {
      this.requestedSeek = null;
    }

    // A timepoint can be clicked while a synced position is still being cued: repeat that seek once the cue is ready.
    if (
      state === PlayerState.CUED &&
      this.sync() &&
      this.requestedSeek !== null
    ) {
      this.seekPlayer(this.requestedSeek);
    }

    this.publishTime();

    if (state === PlayerState.PAUSED || state === PlayerState.ENDED) {
      this.reportPosition();
      if (this.wokeAtSeconds !== undefined && !this.sync()?.refreshing) {
        this.followSyncedPosition();
      }
    }
  }

  followSyncedPosition() {
    const position = this.options.playback().positionSeconds;
    if (
      !this.sync() ||
      position === undefined ||
      !this.player?.cueVideoById ||
      this.requestedSeek !== null ||
      !IDLE_STATES.includes(this.playerState)
    ) {
      return;
    }

    const second = Math.floor(position);
    const ownSeconds = this.hasPlayed
      ? this.currentTime()
      : this.reportedSecond;
    if (ownSeconds !== undefined && Math.floor(ownSeconds) === second) {
      return;
    }

    this.player.cueVideoById({
      videoId: this.options.videoId,
      startSeconds: second,
    });
    this.playerState = PlayerState.CUED;
    this.hasPlayed = false;
    this.jumpedAt = undefined;
    this.wokeAtSeconds = undefined;
    this.reportedSecond = second;
    this.reportedAt = undefined;
    this.publish(second);
  }

  private sync() {
    return this.options.playback().sync;
  }

  private currentTime() {
    const seconds = this.player?.getCurrentTime?.();

    return typeof seconds === "number" && !Number.isNaN(seconds)
      ? seconds
      : undefined;
  }

  // A page woken from a suspension still holds its old minute, which another device may have passed.
  private checkPlayback() {
    const now = Date.now();
    const seconds = this.currentTime() ?? this.checkedSeconds;
    const elapsed = now - this.checkedAt;
    const played = (seconds - this.checkedSeconds) * 1000;
    this.checkedAt = now;
    this.checkedSeconds = seconds;

    if (elapsed > SUSPENSION_GAP_MS && played < elapsed / 2) {
      if (IDLE_STATES.includes(this.playerState)) {
        return;
      }

      this.hasPlayed = false;
      this.jumpedAt = undefined;
      this.reportedAt = undefined;
      this.wokeAtSeconds = seconds;
      return;
    }

    if (
      this.wokeAtSeconds !== undefined &&
      this.playerState === PlayerState.PLAYING &&
      seconds - this.wokeAtSeconds > RESUMED_AFTER_SECONDS
    ) {
      this.startReporting();
    }

    if (
      this.hasPlayed &&
      (played < -JUMP_TOLERANCE_MS ||
        played > elapsed * MAX_PLAYBACK_RATE + JUMP_TOLERANCE_MS)
    ) {
      this.jumpedAt = now;
    }
  }

  private startReporting() {
    this.hasPlayed = true;
    this.wokeAtSeconds = undefined;
    this.reportedAt ??= performance.now();
  }

  // With sync, an unplayed or motionless player must not overwrite a minute received from another device.
  private publishTime() {
    const seconds = this.currentTime();
    if (seconds === undefined) {
      return;
    }

    if (this.sync() && (!this.hasPlayed || seconds === this.publishedSeconds)) {
      return;
    }

    this.publishedSeconds = seconds;
    this.publish(seconds);
  }

  private publish(seconds: number) {
    this.options.onTime(seconds);
    this.options.playback().save(seconds);
  }

  private isReportDue() {
    // Wait for a check without another jump, so a run of jumps sends only the last position.
    if (this.jumpedAt !== undefined) {
      return this.jumpedAt !== this.checkedAt;
    }

    return (
      this.reportedAt !== undefined &&
      performance.now() - this.reportedAt >= PROGRESS_INTERVAL_MS
    );
  }

  private reportPosition() {
    this.jumpedAt = undefined;
    const sync = this.sync();
    const seconds = this.currentTime();
    if (
      !sync ||
      !this.hasPlayed ||
      seconds === undefined ||
      Math.floor(seconds) === this.reportedSecond
    ) {
      return;
    }

    this.reportedSecond = Math.floor(seconds);
    this.reportedAt = performance.now();
    sync.report(seconds);
  }

  private seekPlayer(seconds: number) {
    if (!this.player?.seekTo) {
      return false;
    }

    this.player.seekTo(seconds, true);
    this.player.playVideo?.();

    return true;
  }
}
