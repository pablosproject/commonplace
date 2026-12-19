import type { Recap } from "@commonplace/video-util";

export type { Recap };
export type RecapPoint = Recap["highlights"][number];
export type RecapSection = Recap["sections"][number];

export type PlaybackSync = {
  positionSeconds?: number;
  refreshing: boolean;
  report: (seconds: number) => void;
};

export type SeekRequest = {
  seconds: number;
  nonce: number;
};
