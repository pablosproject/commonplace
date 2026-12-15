import type { Recap } from "@commonplace/video-util";

export type { Recap };
export type RecapPoint = Recap["highlights"][number];
export type RecapSection = Recap["sections"][number];

export type PlaybackReport = {
  progress: { sessionId: string; positionSeconds: number };
  intent: "play" | "progress";
};

export type ReportPlayback = (report: PlaybackReport) => void;

export type SeekRequest = {
  seconds: number;
  nonce: number;
};
