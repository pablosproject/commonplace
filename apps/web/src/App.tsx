import { useEffect, useLayoutEffect } from "react";
import { Route, Routes, useLocation, useParams } from "react-router-dom";
import { LandingPage } from "./pages/landing/LandingPage";
import { NotFoundPage } from "./pages/not-found/NotFoundPage";
import { PreviewPage } from "./pages/preview/PreviewPage";
import { SharePage } from "./pages/share/SharePage";
import { SavedRecapPage } from "./pages/saved/SavedRecapPage";
import { CollectionPage } from "./pages/saved/CollectionPage";
import { librarySync, useLibrarySync } from "./shared/library/useLibrary";
import { useSavedRecap } from "./shared/library/useSavedRecap";
import { MessagePage } from "./shared/ui/MessagePage";
import "./App.css";

export function App() {
  const { pathname } = useLocation();
  useLayoutEffect(() => {
    void librarySync.refresh();
  }, [pathname]);
  useEffect(() => {
    function refreshWhenVisible() {
      if (document.visibilityState === "visible") {
        void librarySync.refresh();
      }
    }

    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () =>
      document.removeEventListener("visibilitychange", refreshWhenVisible);
  }, []);

  return (
    <Routes>
      <Route path="/" element={<LandingPage />} />
      <Route path="/preview" element={<PreviewPage />} />
      <Route path="/r/:id" element={<SharePage />} />
      <Route path="/saved" element={<CollectionPage />} />
      <Route path="/saved/:videoId" element={<SavedRecapRoute />} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}

function SavedRecapRoute() {
  const { videoId } = useParams();
  const { savedRecap } = useSavedRecap(videoId);
  const { refreshing } = useLibrarySync();
  if (!savedRecap && refreshing) {
    return <MessagePage icon="loading" title="Loading synced recaps…" />;
  }

  return <SavedRecapPage />;
}
