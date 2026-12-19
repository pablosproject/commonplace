// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { App } from "../src/App";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, test, vi } from "vitest";
import {
  PositionStatus,
  SyncBanner,
  SyncIcon,
  SyncText,
} from "../src/shared/library/SyncStatus";

vi.hoisted(() => vi.stubEnv("VITE_LIBRARY_SYNC", ""));
const sync = vi.hoisted(() => ({
  useLibrarySync: vi.fn(() => ({
    status: "unlinked",
    refreshing: false,
    positionError: false,
    refreshError: false,
  })),
}));
vi.mock("../src/shared/library/useLibrary", () => ({
  useLibrarySync: sync.useLibrarySync,
  librarySync: { refresh: vi.fn() },
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sync.useLibrarySync.mockClear();
});

test("the devices route does not exist when sync is disabled", () => {
  render(
    <MemoryRouter initialEntries={["/devices"]}>
      <App />
    </MemoryRouter>,
  );
  expect(screen.getByRole("heading", { name: "Page not found" })).toBeTruthy();
});

test("disabled sync surfaces neither subscribe nor start status timers", () => {
  const interval = vi.spyOn(window, "setInterval");
  const view = render(
    <MemoryRouter>
      <SyncIcon />
      <SyncText />
      <SyncBanner />
      <PositionStatus saved />
    </MemoryRouter>,
  );
  expect(view.container.textContent).toBe("");
  expect(sync.useLibrarySync).not.toHaveBeenCalled();
  expect(interval).not.toHaveBeenCalled();
});
