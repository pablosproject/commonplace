// @vitest-environment jsdom
import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { LibraryStorage } from "../src/shared/library/storage";
import { recap } from "./library-fixtures";
import { openLibraryPage as open } from "./render-library-page";

vi.hoisted(() => vi.stubEnv("VITE_LIBRARY_SYNC", ""));

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

test("without device sync, home has no sync hint", () => {
  const view = open("/");
  expect(screen.queryByRole("complementary")).toBeNull();
  view.unmount();

  const library = new LibraryStorage(localStorage);
  library.save({ recap });
  library.dispose();
  open("/");
  expect(screen.getByText("In this browser")).toBeTruthy();
  expect(screen.queryByText(/sync/i)).toBeNull();
  expect(screen.queryByRole("link", { name: "Connect devices" })).toBeNull();
});
