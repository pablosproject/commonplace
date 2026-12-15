import { useCallback } from "react";
import type { ReportPlayback } from "../recap/types";
import { librarySync, useLibrary } from "./useLibrary";

export function useSavedRecap(videoId: string | undefined) {
  const { entries, error, actions } = useLibrary();
  const savedRecap = entries.find((entry) => entry.recap.video.id === videoId);

  const onSyncProgress = useCallback<ReportPlayback>(
    (report) => {
      if (videoId) {
        librarySync.reportProgress(videoId, report);
      }
    },
    [videoId],
  );

  return {
    savedRecap,
    error,
    actions,
    onSyncProgress:
      savedRecap && librarySync.connected ? onSyncProgress : undefined,
  };
}
