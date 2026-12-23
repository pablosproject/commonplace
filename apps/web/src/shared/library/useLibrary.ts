import { useSyncExternalStore } from "react";
import { LibraryStorage } from "./storage";
import { SyncedLibrary } from "./sync";

const storage = new LibraryStorage({
  getItem: (key) => window.localStorage.getItem(key),
  setItem: (key, value) => window.localStorage.setItem(key, value),
});
export const library = new SyncedLibrary(storage);

export function useLibrary() {
  return useSyncExternalStore(storage.subscribe, storage.getSnapshot);
}

export function useLibrarySync() {
  return useSyncExternalStore(library.subscribe, library.getSnapshot);
}
