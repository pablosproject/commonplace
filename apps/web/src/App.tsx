import { useEffect, useState } from "react";
import { Outlet, Route, Routes } from "react-router-dom";
import { LandingPage } from "./pages/landing/LandingPage";
import { NotFoundPage } from "./pages/not-found/NotFoundPage";
import { PreviewPage } from "./pages/preview/PreviewPage";
import { SharePage } from "./pages/share/SharePage";
import { SavedRecapPage } from "./pages/saved/SavedRecapPage";
import { CollectionPage } from "./pages/saved/CollectionPage";
import { librarySync } from "./shared/library/useLibrary";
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
    <Routes>
      <Route path="/" element={<LandingPage />} />
      <Route path="/saved" element={<CollectionPage />} />
      <Route
        element={
          restoringLibrary ? (
            <MessagePage icon="loading" title="Loading synced recaps…" />
          ) : (
            <Outlet />
          )
        }
      >
        <Route path="/preview" element={<PreviewPage />} />
        <Route path="/r/:id" element={<SharePage />} />
        <Route path="/saved/:videoId" element={<SavedRecapPage />} />
      </Route>
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
