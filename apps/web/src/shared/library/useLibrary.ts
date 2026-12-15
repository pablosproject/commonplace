import { useSyncExternalStore } from "react";
import { LibraryStorage, type WebRecap } from "./storage";
import { LibrarySync } from "./sync";

const library = new LibraryStorage({
  getItem: (key) => window.localStorage.getItem(key),
  setItem: (key, value) => window.localStorage.setItem(key, value),
});
export const librarySync = new LibrarySync(library);

const actions = {
  save(input: WebRecap, replace = false) {
    const result = library.save(input, replace);

    if (result.status === "replacement-required") {
      return result;
    }

    return { status: result.status, sync: librarySync.sync(result.recap) };
  },
  saveTime: library.saveTime.bind(library),
  remove: library.remove.bind(library),
};

export function useLibrary() {
  const state = useSyncExternalStore(library.subscribe, library.getSnapshot);
  return { ...state, actions };
}

export function useLibrarySync() {
  return useSyncExternalStore(librarySync.subscribe, librarySync.getSnapshot);
}
