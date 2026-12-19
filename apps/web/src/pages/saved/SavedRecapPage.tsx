import { useCallback, useRef } from "react";
import { Link, useParams } from "react-router-dom";
import { LogoLink } from "../../shared/brand/Logo";
import { RecapActions } from "../../shared/library/RecapActions";
import type { SavedRecap } from "../../shared/library/storage";
import { librarySyncEnabled } from "../../shared/library/sync";
import { useLibrarySync } from "../../shared/library/useLibrary";
import { useSavedRecap } from "../../shared/library/useSavedRecap";
import { RecapView } from "../../shared/recap/RecapView";
import { MakeRecapLink } from "../../shared/ui/MakeRecapLink";
import { MessagePage } from "../../shared/ui/MessagePage";

export function SavedRecapPage() {
  const { videoId } = useParams();
  const { savedRecap, error, actions, playbackSync } = useSavedRecap(videoId);
  const { refreshing } = useLibrarySync();
  const openedRecap = useRef<SavedRecap>();
  const savePosition = useCallback(
    (seconds: number) => {
      if (videoId) {
        actions.saveTime(videoId, seconds);
      }
    },
    [actions, videoId],
  );
  if (savedRecap) {
    openedRecap.current = savedRecap;
  }

  // A removal, even this page's own, may land while its video is playing or its action is still running: keep showing what was opened.
  const keptRecap =
    librarySyncEnabled && openedRecap.current?.recap.video.id === videoId
      ? openedRecap.current
      : undefined;
  const entry = savedRecap ?? keptRecap;
  if (!entry) {
    if (refreshing) {
      return <MessagePage icon="loading" title="Loading synced recaps…" />;
    }

    return (
      <MessagePage
        icon="broken"
        title={
          error
            ? "Could not read saved recaps"
            : "No saved recap in this browser"
        }
        message={
          error ??
          "This address opens a local copy, not a share link. Open the original link and save it in this browser first."
        }
      >
        <Link to="/">Back to Commonplace</Link>
      </MessagePage>
    );
  }

  // A kept recap is no longer stored, so management access from an earlier version must not be saved with it.
  const webRecap =
    !savedRecap && !entry.managementMatchesRecap
      ? { recap: entry.recap }
      : entry;

  return (
    <RecapView
      key={videoId}
      nav={<LogoLink compactOnMobile />}
      recap={entry.recap}
      savedRecap={entry}
      onPlaybackTime={savePosition}
      playbackSync={playbackSync}
      actions={<RecapActions webRecap={webRecap} local />}
      callToAction={<MakeRecapLink />}
    />
  );
}
