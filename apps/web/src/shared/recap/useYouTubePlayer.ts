import { useEffect, useRef } from "react";
import type { PlaybackSync, SeekRequest } from "./types";

const ACTIVE_SYNC_INTERVAL_MS = 500;
const PROGRESS_INTERVAL_MS = 30_000;
const JUMP_TOLERANCE_MS = 2_000;
const MAX_PLAYBACK_RATE = 2;
const SUSPENSION_GAP_MS = 10_000;
const RESUMED_AFTER_SECONDS = 5;
const UNSTARTED = -1;
const ENDED = 0;
const PLAYING = 1;
const PAUSED = 2;
const CUED = 5;
const IDLE_STATES = [UNSTARTED, ENDED, PAUSED, CUED];

type YouTubePlayer = {
  cueVideoById?: (video: { videoId: string; startSeconds: number }) => void;
  destroy?: () => void;
  getCurrentTime?: () => number;
  playVideo?: () => void;
  seekTo?: (seconds: number, allowSeekAhead: boolean) => void;
};

type YouTubePlayerOptions = {
  videoId: string;
  playerVars: Record<string, string | number>;
  events: {
    onReady: () => void;
    onStateChange: (event: { data: number }) => void;
  };
};

type UseYouTubePlayerOptions = {
  elementId: string;
  onPlaybackTime: (seconds: number) => void;
  playbackSync?: PlaybackSync;
  seekRequest: SeekRequest;
  startAtSeconds: number;
  videoId: string;
};

declare global {
  interface Window {
    YT?: {
      Player: new (
        elementId: string,
        options: YouTubePlayerOptions,
      ) => YouTubePlayer;
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

let youtubeApiPromise: Promise<void> | null = null;

export function useYouTubePlayer({
  elementId,
  onPlaybackTime,
  playbackSync,
  seekRequest,
  startAtSeconds,
  videoId,
}: UseYouTubePlayerOptions) {
  const playerRef = useRef<YouTubePlayer | null>(null);
  const pendingSeekRef = useRef<number | null>(null);
  const requestedSeekRef = useRef<number | null>(null);
  const playbackSyncRef = useRef(playbackSync);
  const followSyncedPositionRef = useRef<() => void>();

  useEffect(() => {
    playbackSyncRef.current = playbackSync;
  });

  useEffect(() => {
    let cancelled = false;
    let syncTimer: number | null = null;
    let playerState = UNSTARTED;
    let hasPlayed = false;
    let publishedSeconds: number | undefined;
    let reportedSecond = Math.floor(startAtSeconds);
    let reportedAt: number | undefined;
    let jumpedAt: number | undefined;
    let checkedAt = Date.now();
    let checkedSeconds = 0;
    let wokeAtSeconds: number | undefined;

    function currentTime() {
      const seconds = playerRef.current?.getCurrentTime?.();

      return typeof seconds === "number" && !Number.isNaN(seconds)
        ? seconds
        : undefined;
    }

    // A page woken from a suspension still holds its old minute, which another device may have passed.
    function checkPlayback() {
      const now = Date.now();
      const seconds = currentTime() ?? checkedSeconds;
      const elapsed = now - checkedAt;
      const played = (seconds - checkedSeconds) * 1000;
      checkedAt = now;
      checkedSeconds = seconds;

      if (elapsed > SUSPENSION_GAP_MS && played < elapsed / 2) {
        if (IDLE_STATES.includes(playerState)) {
          return;
        }

        hasPlayed = false;
        jumpedAt = undefined;
        reportedAt = undefined;
        wokeAtSeconds = seconds;
        return;
      }

      if (
        wokeAtSeconds !== undefined &&
        playerState === PLAYING &&
        seconds - wokeAtSeconds > RESUMED_AFTER_SECONDS
      ) {
        startReporting();
      }

      if (
        hasPlayed &&
        (played < -JUMP_TOLERANCE_MS ||
          played > elapsed * MAX_PLAYBACK_RATE + JUMP_TOLERANCE_MS)
      ) {
        jumpedAt = now;
      }
    }

    function startReporting() {
      hasPlayed = true;
      wokeAtSeconds = undefined;
      reportedAt ??= performance.now();
    }

    // With sync, an unplayed or motionless player must not overwrite a minute received from another device.
    function publishTime() {
      const seconds = currentTime();
      if (seconds === undefined) {
        return;
      }

      if (
        playbackSyncRef.current &&
        (!hasPlayed || seconds === publishedSeconds)
      ) {
        return;
      }

      publishedSeconds = seconds;
      onPlaybackTime(seconds);
    }

    function isReportDue() {
      // Wait for a check without another jump, so a run of jumps sends only the last position.
      if (jumpedAt !== undefined) {
        return jumpedAt !== checkedAt;
      }

      return (
        reportedAt !== undefined &&
        performance.now() - reportedAt >= PROGRESS_INTERVAL_MS
      );
    }

    function reportPosition() {
      jumpedAt = undefined;
      const sync = playbackSyncRef.current;
      const seconds = currentTime();
      if (
        !sync ||
        !hasPlayed ||
        seconds === undefined ||
        Math.floor(seconds) === reportedSecond
      ) {
        return;
      }

      reportedSecond = Math.floor(seconds);
      reportedAt = performance.now();
      sync.report(seconds);
    }

    function followSyncedPosition() {
      const player = playerRef.current;
      const position = playbackSyncRef.current?.positionSeconds;
      if (
        position === undefined ||
        !player?.cueVideoById ||
        requestedSeekRef.current !== null ||
        !IDLE_STATES.includes(playerState)
      ) {
        return;
      }

      const second = Math.floor(position);
      const ownSeconds = hasPlayed ? currentTime() : reportedSecond;
      if (ownSeconds !== undefined && Math.floor(ownSeconds) === second) {
        return;
      }

      player.cueVideoById({ videoId, startSeconds: second });
      playerState = CUED;
      hasPlayed = false;
      jumpedAt = undefined;
      wokeAtSeconds = undefined;
      reportedSecond = second;
      reportedAt = undefined;
      onPlaybackTime(second);
    }

    loadYouTubeApi().then(() => {
      if (cancelled || !window.YT) {
        return;
      }

      playerRef.current = new window.YT.Player(elementId, {
        videoId,
        playerVars: {
          ...(startAtSeconds > 0 ? { start: Math.floor(startAtSeconds) } : {}),
          rel: 0,
          modestbranding: 1,
          playsinline: 1,
        },
        events: {
          onReady: () => {
            syncTimer = window.setInterval(() => {
              checkPlayback();
              publishTime();

              if (isReportDue()) {
                reportPosition();
              }
            }, ACTIVE_SYNC_INTERVAL_MS);

            const pendingSeek = pendingSeekRef.current;

            if (
              pendingSeek !== null &&
              seekPlayer(playerRef.current, pendingSeek)
            ) {
              pendingSeekRef.current = null;
            }

            followSyncedPositionRef.current = followSyncedPosition;
            followSyncedPosition();
          },
          onStateChange: ({ data }) => {
            // Checked before the new state is stored, or a pause on waking would hide the suspension.
            checkPlayback();
            playerState = data;
            if (data === PLAYING) {
              startReporting();
              if (requestedSeekRef.current !== null) {
                jumpedAt = checkedAt;
              }
            }

            if (data === PLAYING || data === PAUSED || data === ENDED) {
              requestedSeekRef.current = null;
            }

            // A timepoint can be clicked while a synced position is still being cued: repeat that seek once the cue is ready.
            if (
              data === CUED &&
              playbackSyncRef.current &&
              requestedSeekRef.current !== null
            ) {
              seekPlayer(playerRef.current, requestedSeekRef.current);
            }

            publishTime();

            if (data === PAUSED || data === ENDED) {
              reportPosition();
              if (
                wokeAtSeconds !== undefined &&
                !playbackSyncRef.current?.refreshing
              ) {
                followSyncedPosition();
              }
            }
          },
        },
      });
    });

    return () => {
      cancelled = true;

      if (syncTimer !== null) {
        window.clearInterval(syncTimer);
      }

      playerRef.current?.destroy?.();
      playerRef.current = null;
      followSyncedPositionRef.current = undefined;
    };
  }, [elementId, onPlaybackTime, startAtSeconds, videoId]);

  useEffect(() => {
    if (seekRequest.nonce === 0) {
      return;
    }

    requestedSeekRef.current = seekRequest.seconds;
    if (!seekPlayer(playerRef.current, seekRequest.seconds)) {
      pendingSeekRef.current = seekRequest.seconds;
    }
  }, [seekRequest]);

  const refreshing = playbackSync?.refreshing;
  useEffect(() => {
    if (!refreshing) {
      followSyncedPositionRef.current?.();
    }
  }, [refreshing]);
}

function loadYouTubeApi() {
  if (window.YT?.Player) {
    return Promise.resolve();
  }

  if (!youtubeApiPromise) {
    youtubeApiPromise = new Promise((resolve) => {
      const previousReadyHandler = window.onYouTubeIframeAPIReady;

      window.onYouTubeIframeAPIReady = () => {
        previousReadyHandler?.();
        resolve();
      };

      if (!document.querySelector("script[data-youtube-iframe-api]")) {
        const script = document.createElement("script");

        script.src = "https://www.youtube.com/iframe_api";
        script.dataset.youtubeIframeApi = "true";
        document.head.appendChild(script);
      }
    });
  }

  return youtubeApiPromise;
}

function seekPlayer(player: YouTubePlayer | null, seconds: number) {
  if (!player?.seekTo) {
    return false;
  }

  player.seekTo(seconds, true);
  player.playVideo?.();

  return true;
}
