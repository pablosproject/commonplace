import { useCallback } from "react";
import type { ReportPlayback } from "../recap/types";
import { librarySync, useLibrary } from "./useLibrary";

export function useSavedRecap(videoId: string | undefined) {
  const { entries, error, actions } = useLibrary();
  const savedRecap = entries.find((entry) => entry.recap.video.id === videoId);

  const entryId = savedRecap?.change.id;
  const onSyncProgress = useCallback<ReportPlayback>(
    async (report) => {
      if (videoId && entryId) {
        return librarySync.reportProgress(videoId, entryId, report);
      }
    },
    [videoId, entryId],
  );

  return {
    savedRecap,
    error,
    actions,
    onSyncProgress: savedRecap ? onSyncProgress : undefined,
  };
}
