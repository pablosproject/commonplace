import type { Recap } from "@commonplace/video-util";

export type { Recap };
export type RecapPoint = Recap["highlights"][number];
export type RecapSection = Recap["sections"][number];

// Where a saved video resumes and how its position is kept: on this device, and with sync also on the connected ones.
export type SavedPlayback = {
  positionSeconds?: number;
  save: (seconds: number) => void;
  sync?: {
    refreshing: boolean;
    report: (seconds: number) => void;
  };
};

export type SeekRequest = {
  seconds: number;
  nonce: number;
};
