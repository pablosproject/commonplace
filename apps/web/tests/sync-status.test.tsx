// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, test, vi } from "vitest";
import type { SyncSnapshot } from "../src/shared/library/sync";
import {
  PositionStatus,
  SyncBanner,
  SyncIcon,
  SyncText,
} from "../src/shared/library/SyncStatus";

vi.hoisted(() => vi.stubEnv("VITE_LIBRARY_SYNC", "1"));
const state = vi.hoisted(() => ({
  snapshot: {
    status: "unlinked",
    refreshing: false,
    positionError: false,
    refreshError: false,
  } as SyncSnapshot,
  refresh: vi.fn(),
}));
vi.mock("../src/shared/library/useLibrary", () => ({
  useLibrarySync: () => state.snapshot,
  librarySync: { refresh: state.refresh },
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  state.refresh.mockReset();
});

function show(snapshot: SyncSnapshot) {
  state.snapshot = snapshot;
  return render(
    <MemoryRouter>
      <SyncIcon />
      <SyncText />
      <SyncBanner />
      <PositionStatus saved />
    </MemoryRouter>,
  );
}

const base: SyncSnapshot = {
  status: "unlinked",
  refreshing: false,
  positionError: false,
  refreshError: false,
};

test("unlinked status links to Devices and hides position", () => {
  show(base);
  expect(
    screen
      .getByRole("link", { name: "Devices: Saved in this browser only" })
      .getAttribute("href"),
  ).toBe("/devices");
  expect(
    screen.getByRole("link", { name: "Connect devices" }).getAttribute("href"),
  ).toBe("/devices");
  expect(screen.queryByText(/Position synced/)).toBeNull();
});

test("synced and error states describe status and position independently", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2025-01-01T12:02:00Z"));
  const view = show({
    ...base,
    pairing: "connected",
    status: "synced",
    lastSyncedAt: Date.now() - 120_000,
  });
  expect(
    screen.getByRole("link", { name: "Devices: Synced 2 minutes ago" }),
  ).toBeTruthy();
  expect(screen.getByText("Position synced")).toBeTruthy();
  state.snapshot = {
    ...base,
    pairing: "connected",
    status: "error",
    positionError: true,
  };
  view.rerender(
    <MemoryRouter>
      <SyncIcon />
      <SyncText />
      <SyncBanner />
      <PositionStatus saved />
    </MemoryRouter>,
  );
  expect(
    screen.getByRole("link", { name: "Devices: Not synced" }),
  ).toBeTruthy();
  expect(screen.getByText("Position not synced")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("pending library changes offer retry, but an oversized library does not", () => {
  const view = show({
    ...base,
    pairing: "connected",
    status: "error",
    libraryError: "pending",
  });
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(state.refresh).toHaveBeenCalledOnce();
  state.snapshot = {
    ...base,
    pairing: "connected",
    status: "error",
    libraryError: "too-large",
  };
  view.rerender(
    <MemoryRouter>
      <SyncIcon />
      <SyncText />
      <SyncBanner />
      <PositionStatus saved />
    </MemoryRouter>,
  );
  expect(screen.getByRole("alert").textContent).toMatch(/too large/);
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("syncing is shown only after a short delay", () => {
  vi.useFakeTimers();
  const view = show({ ...base, pairing: "connected", status: "synced" });
  state.snapshot = { ...base, pairing: "connected", status: "syncing" };
  view.rerender(
    <MemoryRouter>
      <SyncIcon />
      <SyncText />
      <SyncBanner />
      <PositionStatus saved />
    </MemoryRouter>,
  );
  expect(screen.getByRole("link", { name: "Devices: Synced" })).toBeTruthy();
  act(() => vi.advanceTimersByTime(400));
  expect(screen.getByRole("link", { name: "Devices: Syncing…" })).toBeTruthy();
});

test("position is hidden for unsaved recaps and refresh errors have no banner", () => {
  state.snapshot = {
    ...base,
    pairing: "connected",
    status: "error",
    refreshError: true,
  };
  render(
    <MemoryRouter>
      <SyncBanner />
      <PositionStatus saved={false} />
    </MemoryRouter>,
  );
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByText(/Position/)).toBeNull();
});
