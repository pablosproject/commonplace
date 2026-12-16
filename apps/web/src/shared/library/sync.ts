import {
  decryptSyncLibrary,
  decryptSyncProgress,
  encryptSyncLibrary,
  encryptSyncProgress,
  LIBRARY_SYNC_MAX_BODY_BYTES,
  LIBRARY_SYNC_PATH,
  PayloadTooLargeError,
  PLAYBACK_SESSION_HISTORY,
  playbackPositionSchema,
  PROGRESS_SYNC_PATH,
  SYNC_GROUP_ABSENT,
  SYNC_GROUP_HEADER,
  syncEnvelopeSchema,
  syncRevisionSchema,
  syncSecretSchema,
  toBase64Url,
} from "@commonplace/video-util";
import { z } from "zod";
import type { PlaybackReport, SupersededPlayback } from "../recap/types";
import { reconcileLibrary } from "./reconcile";
import type { LibraryStorage, Playback } from "./storage";

const PAIRING_KEY = "commonplace.library-sync.v1";
const pairingSchema = z.tuple([syncSecretSchema, syncSecretSchema]);
const MAX_STALE_RETRIES = 5;
const storedPlayback = playbackPositionSchema.strip();
const RETRY_DELAYS_MS = [2_000, 10_000, 30_000, 120_000, 300_000];

type SyncState = { status: "off" } | { status: SyncStatus; pairing: string };

type Connection = {
  pairing: string;
  capability: string;
  key: string;
  controller: AbortController;
  tail: Promise<unknown>;
};

export type SyncStatus = keyof typeof syncMessages;

export const librarySyncEnabled = import.meta.env.VITE_LIBRARY_SYNC === "1";
export const syncMessages = {
  ready: "This browser is connected.",
  syncing: "Syncing recaps… Keep this tab open.",
  synced: "Save synced.",
  pending: "Saved on this device, to be synced.",
  "too-large": "Saved on this device; library too large to sync.",
};

export class LibrarySync {
  private state: SyncState = { status: "off" };
  private listeners = new Set<() => void>();
  private connection?: Connection;
  private retryTimer?: number;
  private failures = 0;

  constructor(private library: LibraryStorage) {
    window.addEventListener("storage", this.onStorage);
  }

  getSnapshot = () => this.state;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  connect(invitation?: string) {
    const pairing = invitation ?? [newSecret(), newSecret()].join(".");
    pairingSchema.parse(pairing.split("."));

    if (this.currentPairing()) {
      throw new Error("This browser is already connected");
    }

    window.localStorage.setItem(PAIRING_KEY, pairing);
    this.sync();
  }

  disconnect() {
    this.library.clearTombstones();
    window.localStorage.removeItem(PAIRING_KEY);
    this.cancelConnection();
  }

  sync(changed = false) {
    const connection = this.getConnection();
    if (!connection) {
      return;
    }

    this.clearRetry();
    this.publish({ status: "syncing", pairing: connection.pairing });
    return this.settle(connection, changed);
  }

  get connected() {
    return this.currentPairing() !== null;
  }

  async reportProgress(
    videoId: string,
    entryId: string,
    report: PlaybackReport,
  ): Promise<SupersededPlayback | undefined> {
    let recorded;
    try {
      recorded = this.library.recordPlayback(videoId, entryId, report);
    } catch {
      return;
    }

    if (recorded.status === "superseded") {
      return { positionSeconds: recorded.positionSeconds };
    }

    const connection = this.getConnection();
    if (recorded.status === "ignored" || !connection) {
      return;
    }

    return this.enqueue(connection, () =>
      retryWhenStale(() =>
        this.publishPlayback(
          connection,
          videoId,
          entryId,
          report.intent,
          recorded.position,
        ),
      ),
    );
  }

  private onStorage = ({ key }: StorageEvent) => {
    if (
      (key === PAIRING_KEY || key === null) &&
      this.currentPairing() !== this.connection?.pairing
    ) {
      this.cancelConnection();
    }
  };

  private getConnection() {
    const pairing = this.currentPairing();
    if (!pairing) {
      this.cancelConnection();
      return;
    }

    if (this.connection?.pairing !== pairing) {
      this.connection?.controller.abort();
      const [capability, key] = pairingSchema.parse(pairing.split("."));
      this.connection = {
        pairing,
        capability,
        key,
        controller: new AbortController(),
        tail: Promise.resolve(),
      };
    }

    return this.connection;
  }

  private async settle(connection: Connection, changed: boolean) {
    await this.enqueue(connection, async () => {
      await retryWhenStale(() => this.reconcileRemote(connection));
      if (!this.isCurrent(connection)) {
        return;
      }

      this.failures = 0;
      this.publish({
        status: changed ? "synced" : "ready",
        pairing: connection.pairing,
      });
    });

    return this.state.status === "off" ? undefined : this.state.status;
  }

  private async reconcileRemote(connection: Connection) {
    const { key } = connection;
    const [library, progress] = await Promise.all([
      readRemote(LIBRARY_SYNC_PATH, connection, decryptSyncLibrary),
      readRemote(PROGRESS_SYNC_PATH, connection, decryptSyncProgress),
    ]);
    if (!this.isCurrent(connection)) {
      return;
    }

    const remote = {
      library: library?.payload ?? { entries: [], tombstones: {} },
      progress: progress?.payload ?? {},
    };
    const local = this.library.syncSnapshot();
    const merged = reconcileLibrary(local, remote);
    this.library.applySync(merged.library, merged.progress);
    if (Object.keys(merged.progressUpdates).length > 0) {
      const updated = { ...remote.progress, ...merged.progressUpdates };
      await this.upload(
        connection,
        PROGRESS_SYNC_PATH,
        progress?.revision,
        () => encryptSyncProgress(updated, key),
      );
    }

    if (merged.libraryChanged) {
      await this.upload(connection, LIBRARY_SYNC_PATH, library?.revision, () =>
        encryptSyncLibrary(merged.library, key),
      );
    }

    if (this.isCurrent(connection)) {
      this.library.confirmRemovals(Object.keys(local.pendingRemovals));
    }
  }

  private async publishPlayback(
    connection: Connection,
    videoId: string,
    entryId: string,
    intent: PlaybackReport["intent"],
    reported: Playback,
  ): Promise<SupersededPlayback | undefined> {
    const stillSaved = () => this.library.getEntryId(videoId) === entryId;
    if (!stillSaved()) {
      return;
    }

    const readProgress = () =>
      readRemote(PROGRESS_SYNC_PATH, connection, decryptSyncProgress);
    let remote = await readProgress();
    if (remote === null) {
      await this.reconcileRemote(connection);
      if (!stillSaved()) {
        return;
      }

      remote = await readProgress();
    }

    const observed = remote?.payload[videoId];
    const local = this.library.getPlayback(videoId, entryId);
    const mine =
      local?.sessionId === reported.sessionId
        ? local
        : intent === "play"
          ? reported
          : undefined;
    if (!mine) {
      return local?.supersedes.includes(reported.sessionId)
        ? { positionSeconds: local.positionSeconds }
        : undefined;
    }

    const ownsControl =
      !observed ||
      observed.sessionId === mine.sessionId ||
      mine.supersedes.includes(observed.sessionId);
    if (!ownsControl && intent === "progress") {
      if (observed.entryId !== entryId) {
        return;
      }

      this.library.adoptPlayback(
        videoId,
        entryId,
        storedPlayback.parse(observed),
      );
      return { positionSeconds: observed.positionSeconds };
    }

    const record = {
      ...mine,
      entryId,
      supersedes: sessionHistory(mine, observed),
    };
    const progress = { ...remote?.payload, [videoId]: record };
    await this.upload(
      connection,
      PROGRESS_SYNC_PATH,
      remote?.revision,
      () => encryptSyncProgress(progress, connection.key),
      stillSaved,
    );
    if (intent === "play") {
      this.library.adoptPlayback(
        videoId,
        entryId,
        storedPlayback.parse(record),
      );
    }
  }

  private async upload(
    connection: Connection,
    path: string,
    revision: string | undefined,
    encrypt: () => Promise<{ data: string }>,
    stillWanted = () => true,
  ) {
    const envelope = await encrypt();
    if (this.isCurrent(connection) && stillWanted()) {
      await publishRemote(path, connection, revision, envelope);
    }
  }

  private cancelConnection() {
    this.connection?.controller.abort();
    this.connection = undefined;
    this.clearRetry();
    this.failures = 0;
    this.publish({ status: "off" });
  }

  private isCurrent(connection: Connection) {
    return (
      !connection.controller.signal.aborted &&
      this.currentPairing() === connection.pairing
    );
  }

  private enqueue<T>(connection: Connection, operation: () => Promise<T>) {
    const pending = this.runAfter(connection.tail, connection, operation);
    connection.tail = pending;
    return pending;
  }

  private async runAfter<T>(
    previous: Promise<unknown>,
    connection: Connection,
    operation: () => Promise<T>,
  ) {
    await previous;
    if (!this.isCurrent(connection)) {
      return;
    }

    try {
      return await operation();
    } catch (error) {
      this.fail(connection, error);
    }
  }

  private fail(connection: Connection, error: unknown) {
    if (!this.isCurrent(connection)) {
      return;
    }

    if (error instanceof PayloadTooLargeError) {
      this.publish({ status: "too-large", pairing: connection.pairing });
      return;
    }

    this.publish({ status: "pending", pairing: connection.pairing });
    this.clearRetry();
    const delay =
      RETRY_DELAYS_MS[Math.min(this.failures++, RETRY_DELAYS_MS.length - 1)];
    this.retryTimer = window.setTimeout(() => {
      if (this.isCurrent(connection)) {
        void this.sync();
      }
    }, delay);
  }

  private clearRetry() {
    window.clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
  }

  private currentPairing() {
    if (!librarySyncEnabled) {
      return null;
    }

    try {
      const pairing = window.localStorage.getItem(PAIRING_KEY);
      return pairingSchema.safeParse(pairing?.split(".")).success
        ? pairing
        : null;
    } catch {
      return null;
    }
  }

  private publish(state: SyncState) {
    this.state = state;
    for (const listener of this.listeners) {
      listener();
    }
  }
}

class StaleRevisionError extends Error {}

async function retryWhenStale<T>(attempt: () => Promise<T>) {
  for (let retries = 0; ; retries++) {
    try {
      return await attempt();
    } catch (error) {
      if (
        !(error instanceof StaleRevisionError) ||
        retries >= MAX_STALE_RETRIES
      ) {
        throw error;
      }
    }
  }
}

function sessionHistory(mine: Playback, observed: Playback | undefined) {
  const ids =
    observed && observed.sessionId !== mine.sessionId
      ? [observed.sessionId, ...observed.supersedes, ...mine.supersedes]
      : mine.supersedes;
  return [...new Set(ids)]
    .filter((id) => id !== mine.sessionId)
    .slice(0, PLAYBACK_SESSION_HISTORY);
}

function newSecret() {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

async function readRemote<T>(
  path: string,
  connection: Connection,
  decrypt: (data: string, key: string) => Promise<T>,
) {
  const response = await fetch(path, {
    headers: { Authorization: `Bearer ${connection.capability}` },
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.any([
      connection.controller.signal,
      AbortSignal.timeout(5000),
    ]),
  });

  if (response.status === 204) {
    return response.headers.get(SYNC_GROUP_HEADER) === SYNC_GROUP_ABSENT
      ? null
      : undefined;
  }

  if (response.status !== 200) {
    throw new Error("Could not read the synced payload");
  }

  const revision = syncRevisionSchema.parse(response.headers.get("ETag"));
  const { data } = syncEnvelopeSchema.parse(await response.json());
  return { revision, payload: await decrypt(data, connection.key) };
}

async function publishRemote(
  path: string,
  connection: Connection,
  revision: string | undefined,
  envelope: { data: string },
) {
  const body = JSON.stringify(envelope);
  if (body.length > LIBRARY_SYNC_MAX_BODY_BYTES) {
    throw new PayloadTooLargeError();
  }

  const response = await fetch(path, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${connection.capability}`,
      "Content-Type": "application/json",
      ...(revision ? { "If-Match": revision } : { "If-None-Match": "*" }),
    },
    body,
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.any([
      connection.controller.signal,
      AbortSignal.timeout(5000),
    ]),
  });

  if (response.status === 412) {
    throw new StaleRevisionError();
  }

  if (response.status === 413) {
    throw new PayloadTooLargeError();
  }

  if (response.status !== 204) {
    throw new Error("Could not publish the synced payload");
  }

  syncRevisionSchema.parse(response.headers.get("ETag"));
}
