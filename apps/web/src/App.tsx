import { useEffect, useState } from "react";
import { Route, Routes } from "react-router-dom";
import { LandingPage } from "./pages/landing/LandingPage";
import { NotFoundPage } from "./pages/not-found/NotFoundPage";
import { PreviewPage } from "./pages/preview/PreviewPage";
import { SharePage } from "./pages/share/SharePage";
import { SavedRecapPage } from "./pages/saved/SavedRecapPage";
import { CollectionPage } from "./pages/saved/CollectionPage";
import {
  librarySync,
  RestoringLibraryContext,
} from "./shared/library/useLibrary";
import { MessagePage } from "./shared/ui/MessagePage";
import "./App.css";

export function App() {
  const [restoringLibrary, setRestoringLibrary] = useState(
    () => librarySync.connected,
  );

  useEffect(() => {
    async function openLibrary() {
      await librarySync.sync();
      setRestoringLibrary(false);
    }

    void openLibrary();
  }, []);

  return (
    <RestoringLibraryContext.Provider value={restoringLibrary}>
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/saved" element={<CollectionPage />} />
        <Route path="/preview" element={<PreviewPage />} />
        <Route path="/r/:id" element={<SharePage />} />
        <Route
          path="/saved/:videoId"
          element={
            restoringLibrary ? (
              <MessagePage icon="loading" title="Loading synced recaps…" />
            ) : (
              <SavedRecapPage />
            )
          }
        />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </RestoringLibraryContext.Provider>
  );
}
