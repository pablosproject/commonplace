import { useEffect, useRef } from "react";
import { shortId, syncLog } from "../library/syncLog";
import type { PlaybackReport, ReportPlayback, SeekRequest } from "./types";

const PLAYBACK_POLL_MS = 500;
const PROGRESS_INTERVAL_MS = 30_000;
const SEEK_EVENT_WINDOW_MS = 5_000;
const UNSTARTED = -1;
const ENDED = 0;
const PLAYING = 1;
const PAUSED = 2;
const BUFFERING = 3;
const CUED = 5;

type YouTubePlayer = {
  destroy?: () => void;
  getCurrentTime?: () => number;
  pauseVideo?: () => void;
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
  onSyncProgress?: ReportPlayback;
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
  onSyncProgress,
  seekRequest,
  startAtSeconds,
  videoId,
}: UseYouTubePlayerOptions) {
  const seekWhenReady = useRef<((seconds: number) => void) | null>(null);
  const pendingSeek = useRef<number | null>(null);
  const progressReporter = useRef(onSyncProgress);
  const session = useRef<{
    sessionId: string;
    positionSeconds: number;
    sentAt: number;
  } | null>(null);

  useEffect(() => {
    progressReporter.current = onSyncProgress;
    if (!onSyncProgress) {
      session.current = null;
    }
  }, [onSyncProgress]);

  useEffect(() => {
    let cancelled = false;
    let player: YouTubePlayer | undefined;
    let pollTimer: number | undefined;
    let playerState = UNSTARTED;
    let hasPlayed = false;
    let inPlayback = false;
    let latestSessionId: string | undefined;
    let appSeek:
      | { status: "starting"; expiresAt: number }
      | { status: "buffering" }
      | undefined;

    function publishLocalTime() {
      if (!hasPlayed) {
        return;
      }

      const seconds = player?.getCurrentTime?.();
      if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
        return;
      }

      onPlaybackTime(seconds);
      return seconds;
    }

    function reportChangedPosition(
      seconds: number,
      now: number,
      intent: "progress" | "pause" = "progress",
    ) {
      const active = session.current;
      if (!active) {
        return;
      }

      const positionSeconds = Math.floor(seconds);
      if (active.positionSeconds === positionSeconds) {
        syncLog("position unchanged: report skipped", {
          videoId,
          session: shortId(active.sessionId),
          positionSeconds,
        });
        return;
      }

      const progress = { sessionId: active.sessionId, positionSeconds };
      void report({ progress, intent });
      session.current = { ...progress, sentAt: now };
    }

    async function report(playback: PlaybackReport) {
      const superseded = await progressReporter.current?.(playback);
      if (
        !superseded ||
        cancelled ||
        playback.progress.sessionId !== latestSessionId
      ) {
        return;
      }

      syncLog("superseded: jumping to the winning position and pausing", {
        videoId,
        session: shortId(playback.progress.sessionId),
        positionSeconds: superseded.positionSeconds,
      });
      session.current = null;
      appSeek = {
        status: "starting",
        expiresAt: performance.now() + SEEK_EVENT_WINDOW_MS,
      };
      player?.seekTo?.(superseded.positionSeconds, true);
      player?.pauseVideo?.();
    }

    function trackState(data: number) {
      if (cancelled) {
        return;
      }

      playerState = data;
      const now = performance.now();
      const fromAppSeek =
        appSeek?.status === "buffering" ||
        (appSeek?.status === "starting" && now < appSeek.expiresAt);
      if (data === PLAYING) {
        hasPlayed = true;
        appSeek = undefined;
      } else if (data === BUFFERING && fromAppSeek) {
        appSeek = { status: "buffering" };
      }

      const seconds = publishLocalTime();
      if (data === PLAYING) {
        if (!fromAppSeek && !inPlayback && progressReporter.current) {
          const progress = {
            sessionId: crypto.randomUUID(),
            positionSeconds: Math.floor(seconds ?? startAtSeconds),
          };
          latestSessionId = progress.sessionId;
          session.current = { ...progress, sentAt: now };
          syncLog("play starts a session", {
            videoId,
            session: shortId(progress.sessionId),
            positionSeconds: progress.positionSeconds,
          });
          void report({ progress, intent: "play" });
        }

        inPlayback = true;
      } else if (
        data === PAUSED ||
        data === ENDED ||
        data === CUED ||
        data === UNSTARTED
      ) {
        if (!fromAppSeek && data === PAUSED && seconds !== undefined) {
          reportChangedPosition(seconds, now, "pause");
        }

        inPlayback = false;
        session.current = null;
        if (fromAppSeek) {
          appSeek = {
            status: "starting",
            expiresAt: now + SEEK_EVENT_WINDOW_MS,
          };
        }
      }

      if (data === PAUSED) {
        appSeek = undefined;
      }
    }

    loadYouTubeApi().then(() => {
      if (cancelled || !window.YT) {
        return;
      }

      player = new window.YT.Player(elementId, {
        videoId,
        playerVars: {
          ...(startAtSeconds > 0 ? { start: Math.floor(startAtSeconds) } : {}),
          rel: 0,
          modestbranding: 1,
          playsinline: 1,
          autoplay: 0,
        },
        events: {
          onReady: () => {
            if (cancelled) {
              return;
            }

            seekWhenReady.current = (seconds) => {
              if (!player?.seekTo) {
                return;
              }

              appSeek = undefined;
              player.seekTo(seconds, true);
              if (!inPlayback) {
                player.playVideo?.();
              }
            };

            if (pendingSeek.current !== null) {
              seekWhenReady.current(pendingSeek.current);
              pendingSeek.current = null;
            }

            pollTimer = window.setInterval(() => {
              const seconds = publishLocalTime();
              if (
                seconds === undefined ||
                playerState !== PLAYING ||
                !session.current
              ) {
                return;
              }

              const now = performance.now();
              if (now - session.current.sentAt >= PROGRESS_INTERVAL_MS) {
                reportChangedPosition(seconds, now);
              }
            }, PLAYBACK_POLL_MS);
          },
          onStateChange: ({ data }) => trackState(data),
        },
      });
    });

    return () => {
      cancelled = true;
      if (pollTimer !== undefined) {
        window.clearInterval(pollTimer);
      }

      player?.destroy?.();
      seekWhenReady.current = null;
      session.current = null;
    };
  }, [elementId, onPlaybackTime, startAtSeconds, videoId]);

  useEffect(() => {
    if (seekRequest.nonce === 0) {
      return;
    }

    if (seekWhenReady.current) {
      seekWhenReady.current(seekRequest.seconds);
    } else {
      pendingSeek.current = seekRequest.seconds;
    }
  }, [seekRequest]);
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
