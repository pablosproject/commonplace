import { useEffect, useRef } from "react";
import { PlaybackTracker, type TrackedPlayer } from "./playbackTracker";
import type { SavedPlayback, SeekRequest } from "./types";

type YouTubePlayer = TrackedPlayer & {
  destroy?: () => void;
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
  onTime: (seconds: number) => void;
  playback: SavedPlayback;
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
  onTime,
  playback,
  seekRequest,
  startAtSeconds,
  videoId,
}: UseYouTubePlayerOptions) {
  const trackerRef = useRef<PlaybackTracker>();
  const onTimeRef = useRef(onTime);
  const playbackRef = useRef(playback);

  useEffect(() => {
    onTimeRef.current = onTime;
    playbackRef.current = playback;
  });

  useEffect(() => {
    let cancelled = false;
    let player: YouTubePlayer | undefined;
    const tracker = new PlaybackTracker({
      videoId,
      startAtSeconds,
      onTime: (seconds) => onTimeRef.current(seconds),
      playback: () => playbackRef.current,
    });
    trackerRef.current = tracker;

    loadYouTubeApi().then(() => {
      if (cancelled || !window.YT) {
        return;
      }

      const created = new window.YT.Player(elementId, {
        videoId,
        playerVars: {
          ...(startAtSeconds > 0 ? { start: Math.floor(startAtSeconds) } : {}),
          rel: 0,
          modestbranding: 1,
          playsinline: 1,
        },
        events: {
          onReady: () => tracker.attach(created),
          onStateChange: ({ data }) => tracker.stateChanged(data),
        },
      });
      player = created;
    });

    return () => {
      cancelled = true;
      tracker.dispose();
      player?.destroy?.();
    };
  }, [elementId, startAtSeconds, videoId]);

  useEffect(() => {
    if (seekRequest.nonce === 0) {
      return;
    }

    trackerRef.current?.seek(seekRequest.seconds);
  }, [seekRequest]);

  const refreshing = playback.sync?.refreshing;
  useEffect(() => {
    if (!refreshing) {
      trackerRef.current?.followSyncedPosition();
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
