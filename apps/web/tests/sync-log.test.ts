// @vitest-environment jsdom
import { Blob } from "node:buffer";
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { LibraryStorage } from "../src/shared/library/storage";
import { LibrarySync } from "../src/shared/library/sync";
import { recap } from "./library-fixtures";
import { memoryStorage, syncService } from "./sync-service";

vi.hoisted(() => vi.stubEnv("VITE_LIBRARY_SYNC", "1"));

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("Blob", Blob);
  syncService();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function syncASave() {
  const library = new LibraryStorage(memoryStorage());
  library.save({ recap });
  const sync = new LibrarySync(library);
  sync.connect();
  await sync.sync(true);
  library.dispose();
}

test("logging is silent by default", async () => {
  const debug = vi.spyOn(console, "debug").mockImplementation(() => {});

  await syncASave();

  expect(debug).not.toHaveBeenCalled();
});

test("when enabled, an upload logs its part, reason and outcome without secrets", async () => {
  localStorage.setItem("commonplace.debug.sync", "1");
  const debug = vi.spyOn(console, "debug").mockImplementation(() => {});

  await syncASave();

  const accepted = debug.mock.calls.find(
    ([event]) => event === "[sync] upload accepted",
  );
  expect(JSON.parse(accepted?.[1])).toMatchObject({
    part: "library",
    reason: "pairing",
    expectedRevision: "none",
  });

  const logged = JSON.stringify(debug.mock.calls);
  const secrets = localStorage
    .getItem("commonplace.library-sync.v1")!
    .split(".");
  for (const secret of [...secrets, recap.abstract]) {
    expect(logged).not.toContain(secret);
  }
});
