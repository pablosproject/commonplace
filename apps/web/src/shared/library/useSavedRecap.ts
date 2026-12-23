import type { SavedPlayback } from "../recap/types";
import { library, useLibrary, useLibrarySync } from "./useLibrary";

export function useSavedRecap(videoId: string) {
  const { entries, error } = useLibrary();
  const { pairing, refreshing } = useLibrarySync();
  const savedRecap = entries.find((entry) => entry.recap.video.id === videoId);
  const playback: SavedPlayback = {
    positionSeconds: savedRecap?.positionSeconds,
    save: (seconds) => library.savePosition(videoId, seconds),
    sync:
      pairing && savedRecap
        ? {
            refreshing,
            report: (seconds) => void library.reportPosition(videoId, seconds),
          }
        : undefined,
  };

  return { savedRecap, error, playback };
}
