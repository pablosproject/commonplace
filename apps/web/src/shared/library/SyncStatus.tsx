import { styled } from "@linaria/react";
import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { librarySyncEnabled, type SyncSnapshot } from "./sync";
import { librarySync, useLibrarySync } from "./useLibrary";

const SYNCING_DELAY_MS = 400;

type SyncStatus = SyncSnapshot["status"] | "syncing";

export function useSyncPresentation() {
  const { syncing, status: settledStatus, lastSyncedAt } = useLibrarySync();
  const [delayed, setDelayed] = useState(false);
  const [, setClock] = useState(0);

  useEffect(() => {
    if (!syncing) {
      return;
    }

    const timer = window.setTimeout(() => setDelayed(true), SYNCING_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      setDelayed(false);
    };
  }, [syncing]);

  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const status: SyncStatus = syncing && delayed ? "syncing" : settledStatus;
  const lastSynced =
    lastSyncedAt === undefined ? undefined : relativeTime(lastSyncedAt);
  const label = {
    unlinked: "Saved in this browser only",
    syncing: "Syncing…",
    synced: lastSynced ? `Synced ${lastSynced}` : "Synced",
    error: "Not synced",
  }[status];

  return { status, label, lastSynced };
}

export function SyncIcon() {
  return librarySyncEnabled ? <EnabledSyncIcon /> : null;
}

export function SyncText({
  manageDevices = false,
}: {
  manageDevices?: boolean;
}) {
  return librarySyncEnabled ? (
    <EnabledSyncText manageDevices={manageDevices} />
  ) : null;
}

export function SyncBanner() {
  return librarySyncEnabled ? <EnabledSyncBanner /> : null;
}

export function PositionStatus({ saved }: { saved: boolean }) {
  return librarySyncEnabled ? <EnabledPositionStatus saved={saved} /> : null;
}

export function SyncGlyph({ status }: { status: SyncStatus }) {
  return (
    <Glyph viewBox="0 0 24 24" aria-hidden="true" data-state={status}>
      <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8M21 3v5h-5M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16M8 16H3v5" />
      {status === "synced" ? <path d="m9 12 2 2 4-4" /> : null}
      {status === "unlinked" ? <path d="M9 12h6" /> : null}
      {status === "error" ? <path d="M12 8.5v4m0 3v.1" /> : null}
    </Glyph>
  );
}

function EnabledSyncIcon() {
  const { status, label } = useSyncPresentation();
  const { pathname } = useLocation();
  return (
    <IconLink
      to="/devices"
      aria-current={pathname === "/devices" ? "page" : undefined}
      aria-label={`Devices: ${label}`}
      title={label}
    >
      <SyncGlyph status={status} />
    </IconLink>
  );
}

function EnabledSyncText({ manageDevices }: { manageDevices: boolean }) {
  const { status, label } = useSyncPresentation();
  return (
    <StatusLine>
      <SyncGlyph status={status} />
      {label}
      {status === "unlinked" ? (
        <Link to="/devices">Connect devices</Link>
      ) : manageDevices ? (
        <Link to="/devices">Manage devices</Link>
      ) : null}
    </StatusLine>
  );
}

function EnabledSyncBanner() {
  const { libraryError } = useLibrarySync();
  if (!libraryError) {
    return null;
  }

  return (
    <Banner role="alert">
      {libraryError === "too-large" ? (
        <span>
          Your library is too large to sync. Changes are saved only in this
          browser.
        </span>
      ) : (
        <>
          <span>
            Changes to your saved recaps haven't synced. They may be replaced by
            another device.
          </span>
          <button type="button" onClick={() => void librarySync.refresh()}>
            Try again
          </button>
        </>
      )}
    </Banner>
  );
}

function EnabledPositionStatus({ saved }: { saved: boolean }) {
  const { pairing, positionError } = useLibrarySync();
  if (!pairing || !saved) {
    return null;
  }

  return (
    <Position data-error={positionError}>
      {positionError ? "Position not synced" : "Position synced"}
    </Position>
  );
}

function relativeTime(timestamp: number) {
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60_000));
  if (minutes < 1) {
    return "just now";
  }

  if (minutes < 60) {
    return `${minutes} ${minutes === 1 ? "minute" : "minutes"} ago`;
  }

  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  }

  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

const Glyph = styled.svg`
  && {
    flex-shrink: 0;
    width: 22px;
    height: 22px;
    fill: none;
    stroke: var(--muted);
    stroke-width: 1.8;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  &&[data-state="synced"],
  &&[data-state="syncing"] {
    stroke: var(--accent);
  }
  &&[data-state="error"] {
    stroke: var(--danger);
  }
  &[data-state="syncing"] {
    animation: sync-spin 1.2s linear infinite;
  }
  @keyframes sync-spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    &[data-state="syncing"] {
      animation: none;
    }
  }
`;

const IconLink = styled(Link)`
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border-radius: 8px;
  &:hover,
  &[aria-current="page"] {
    background: var(--surface-muted);
  }
  &:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
`;

const StatusLine = styled.span`
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 8px;
  margin-top: 6px;
  color: var(--muted);
  font-size: 13px;
  ${Glyph} {
    width: 15px;
    height: 15px;
  }
  a {
    font-weight: 600;
  }
`;

const Banner = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 8px 16px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--danger);
  background: var(--surface);
  color: var(--danger);
  font-size: 13px;
  button {
    border: 0;
    background: none;
    color: inherit;
    cursor: pointer;
    font-weight: 700;
    text-decoration: underline;
  }
`;

const Position = styled.span`
  color: var(--muted);
  font-size: 12px;
  &[data-error="true"] {
    color: var(--danger);
  }
`;
