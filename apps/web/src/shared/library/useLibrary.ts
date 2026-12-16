import { createContext, useSyncExternalStore } from "react";
import { LibraryStorage, type WebRecap } from "./storage";
import { LibrarySync } from "./sync";

const library = new LibraryStorage({
  getItem: (key) => window.localStorage.getItem(key),
  setItem: (key, value) => window.localStorage.setItem(key, value),
});
export const librarySync = new LibrarySync(library);
export const RestoringLibraryContext = createContext(false);

const actions = {
  save(input: WebRecap, replace = false) {
    const result = library.save(input, replace);

    if (result.status === "replacement-required") {
      return result;
    }

    return { status: result.status, sync: librarySync.sync(true) };
  },
  saveTime: library.saveTime.bind(library),
  remove(videoId: string) {
    library.remove(videoId, librarySync.connected);
    return librarySync.sync(true, "remove");
  },
};

export function useLibrary() {
  const state = useSyncExternalStore(library.subscribe, library.getSnapshot);
  return { ...state, actions };
}

export function useLibrarySync() {
  return useSyncExternalStore(librarySync.subscribe, librarySync.getSnapshot);
}
