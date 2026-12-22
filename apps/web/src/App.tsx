import { useEffect, useLayoutEffect } from "react";
import { Route, Routes, useLocation } from "react-router-dom";
import { LandingPage } from "./pages/landing/LandingPage";
import { NotFoundPage } from "./pages/not-found/NotFoundPage";
import { PreviewPage } from "./pages/preview/PreviewPage";
import { SharePage } from "./pages/share/SharePage";
import { SavedRecapPage } from "./pages/saved/SavedRecapPage";
import { CollectionPage } from "./pages/saved/CollectionPage";
import { DevicesPage } from "./pages/saved/DevicesPage";
import { PairingPage } from "./pages/saved/PairingPage";
import { librarySyncEnabled } from "./shared/library/sync";
import { librarySync } from "./shared/library/useLibrary";
import "./App.css";

export function App() {
  const { pathname, hash } = useLocation();
  // Starts before the first paint, so a recap not yet on this device shows as loading instead of missing.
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
      <Route
        path="/saved"
        element={
          librarySyncEnabled && hash.startsWith("#sync=") ? (
            <PairingPage key={hash} />
          ) : (
            <CollectionPage />
          )
        }
      />
      {librarySyncEnabled ? (
        <Route path="/devices" element={<DevicesPage />} />
      ) : null}
      <Route path="/saved/:videoId" element={<SavedRecapPage />} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
