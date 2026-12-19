// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { LibraryStorage } from "../src/shared/library/storage";
import { LibrarySync } from "../src/shared/library/sync";
import { recap } from "./library-fixtures";
import { syncService } from "./sync-service";

vi.hoisted(() => vi.stubEnv("VITE_LIBRARY_SYNC", "1"));

beforeEach(() => {
  vi.stubEnv("DEV", true);
  vi.stubEnv("VITE_SYNC_LOG", "");
  localStorage.clear();
  syncService();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function connectWithOneRecap() {
  const library = new LibraryStorage(localStorage);
  library.save({ recap });
  await new LibrarySync(library).connect();
  library.dispose();
}

test("logging is silent by default", async () => {
  const debug = vi.spyOn(console, "debug").mockImplementation(() => {});

  await connectWithOneRecap();

  expect(debug).not.toHaveBeenCalled();
});

test("development with VITE_SYNC_LOG=1 logs without any browser setting", async () => {
  vi.stubEnv("VITE_SYNC_LOG", "1");
  const debug = vi.spyOn(console, "debug").mockImplementation(() => {});

  await connectWithOneRecap();

  expect(debug).toHaveBeenCalledWith("[sync] upload", expect.any(String));
});

test("a legacy localStorage setting does not enable logging", async () => {
  localStorage.setItem("commonplace.debug.sync", "1");
  const debug = vi.spyOn(console, "debug").mockImplementation(() => {});

  await connectWithOneRecap();

  expect(debug).not.toHaveBeenCalled();
});

test("production never logs, even with VITE_SYNC_LOG=1", async () => {
  vi.stubEnv("DEV", false);
  vi.stubEnv("VITE_SYNC_LOG", "1");
  const debug = vi.spyOn(console, "debug").mockImplementation(() => {});

  await connectWithOneRecap();

  expect(debug).not.toHaveBeenCalled();
});

test("when enabled, an upload logs its dataset and outcome without secrets", async () => {
  vi.stubEnv("VITE_SYNC_LOG", "1");
  const debug = vi.spyOn(console, "debug").mockImplementation(() => {});

  await connectWithOneRecap();

  const upload = debug.mock.calls.find(([event]) => event === "[sync] upload");
  expect(JSON.parse(upload?.[1])).toMatchObject({
    dataset: "library",
    version: 1,
    status: 204,
  });

  const logged = JSON.stringify(debug.mock.calls);
  const { pairing } = JSON.parse(
    localStorage.getItem("commonplace.library-sync.v1")!,
  );
  for (const secret of [...pairing.split("."), recap.abstract]) {
    expect(logged).not.toContain(secret);
  }
});
