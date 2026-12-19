import { styled } from "@linaria/react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { librarySyncEnabled, type SyncSnapshot } from "./sync";
import { librarySync, useLibrarySync } from "./useLibrary";

export function useSyncPresentation() {
  const sync = useLibrarySync();
  const [delayed, setDelayed] = useState(false);
  const previous = useRef<SyncSnapshot["status"]>(
    !sync.pairing
      ? "unlinked"
      : sync.libraryError || sync.positionError || sync.refreshError
        ? "error"
        : "synced",
  );
  const [, setClock] = useState(0);

  useEffect(() => {
    if (sync.status !== "syncing") {
      previous.current = sync.status;
      setDelayed(false);
      return;
    }

    const timer = window.setTimeout(() => setDelayed(true), 400);
    return () => window.clearTimeout(timer);
  }, [sync.status]);

  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const status =
    sync.status === "syncing" && !delayed ? previous.current : sync.status;
  const label =
    status === "unlinked"
      ? "Saved in this browser only"
      : status === "syncing"
        ? "Syncing…"
        : status === "error"
          ? "Not synced"
          : sync.lastSyncedAt === undefined
            ? "Synced"
            : relativeSyncTime(sync.lastSyncedAt);

  return { ...sync, status, label };
}

export function SyncIcon() {
  return librarySyncEnabled ? <EnabledSyncIcon /> : null;
}

export function SyncText() {
  return librarySyncEnabled ? <EnabledSyncText /> : null;
}

export function SyncBanner() {
  return librarySyncEnabled ? <EnabledSyncBanner /> : null;
}

export function PositionStatus({ saved }: { saved: boolean }) {
  return librarySyncEnabled ? <EnabledPositionStatus saved={saved} /> : null;
}

function EnabledSyncIcon() {
  const { status, label } = useSyncPresentation();
  return (
    <IconLink
      to="/devices"
      aria-label={`Devices: ${label}`}
      title={label}
      data-state={status}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M20 7a9 9 0 0 0-15-2L3 7m0 0V3m0 4h4M4 17a9 9 0 0 0 15 2l2-2m0 0v4m0-4h-4" />
        {status === "synced" ? <path d="m9 12 2 2 4-4" /> : null}
        {status === "unlinked" ? <path d="M9 12h6" /> : null}
        {status === "error" ? <path d="M12 9v4m0 2v.1" /> : null}
      </svg>
    </IconLink>
  );
}

function EnabledSyncText() {
  const { status, label } = useSyncPresentation();
  return (
    <span>
      {label}
      {status === "unlinked" ? (
        <>
          {" "}
          · <Link to="/devices">Connect devices</Link>
        </>
      ) : (
        <>
          {" "}
          · <Link to="/devices">Manage devices</Link>
        </>
      )}
    </span>
  );
}

function EnabledSyncBanner() {
  const { libraryError, status } = useLibrarySync();
  if (!libraryError || status === "syncing") {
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

function relativeSyncTime(timestamp: number) {
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60_000));
  if (minutes < 1) {
    return "Synced just now";
  }
  if (minutes < 60) {
    return `Synced ${minutes} ${minutes === 1 ? "minute" : "minutes"} ago`;
  }

  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `Synced ${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  }

  const days = Math.floor(hours / 24);
  return `Synced ${days} ${days === 1 ? "day" : "days"} ago`;
}

const IconLink = styled(Link)`
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  color: var(--muted);
  &[data-state="synced"],
  &[data-state="syncing"] {
    color: var(--accent);
  }
  &[data-state="error"] {
    color: var(--danger);
  }
  svg {
    width: 22px;
    height: 22px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.8;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  &[data-state="syncing"] svg {
    animation: sync-spin 1.2s linear infinite;
  }
  @keyframes sync-spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    svg {
      animation: none !important;
    }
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
