import { librarySync, useLibrary, useLibrarySync } from "./useLibrary";

export function useSavedRecap(videoId: string | undefined) {
  const { entries, error, actions } = useLibrary();
  const { pairing, refreshing } = useLibrarySync();
  const savedRecap = entries.find((entry) => entry.recap.video.id === videoId);
  const playbackSync =
    pairing && savedRecap
      ? {
          positionSeconds: savedRecap.positionSeconds,
          refreshing,
          report: (seconds: number) =>
            void librarySync.reportPosition(savedRecap.recap.video.id, seconds),
        }
      : undefined;

  return { savedRecap, error, actions, playbackSync };
}
