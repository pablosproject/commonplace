import {
  generateEncryptionKey,
  PayloadTooLargeError,
  syncSecretSchema,
} from "@commonplace/video-util";
import { z } from "zod";
import {
  savedRecapSchema,
  type LibraryStorage,
  type WebRecap,
} from "./storage";
import { readDataset, writeDataset } from "./syncApi";
import { syncLog } from "./syncLog";

const STATE_KEY = "commonplace.library-sync.v1";
const LOCK_NAME = STATE_KEY;
const ATTEMPTS = 4;

const pairingKeysSchema = z.tuple([syncSecretSchema, syncSecretSchema]);
const pairingSchema = z
  .string()
  .refine((value) => pairingKeysSchema.safeParse(value.split(".")).success);
const stateSchema = z.strictObject({
  pairing: pairingSchema,
  libraryVersion: z.int().positive(),
  progressVersion: z.int().nonnegative(),
  libraryError: z.enum(["pending", "too-large"]).optional(),
  libraryRevision: z.int().nonnegative().optional(),
  positionRevision: z.int().nonnegative().optional(),
  positionRevisions: z.record(z.string(), z.int().nonnegative()).optional(),
  positionPending: z.boolean().optional(),
  lastSyncedAt: z.number().nonnegative().optional(),
});
const syncLibrarySchema = z.strictObject({
  v: z.literal(1),
  entries: z.array(savedRecapSchema.omit({ positionSeconds: true })),
});
const syncProgressSchema = z.strictObject({
  v: z.literal(1),
  positions: z.record(z.string(), z.number().nonnegative()),
});

type SyncState = z.infer<typeof stateSchema>;
// Where a change ended up: only on this device, in the online copy, or kept local because the upload failed.
export type SyncOutcome = "local" | "synced" | "failed" | "too-large";
export type SyncSnapshot = {
  pairing?: string;
  refreshing: boolean;
  status: "unlinked" | "syncing" | "synced" | "error";
  libraryError?: "pending" | "too-large";
  positionError: boolean;
  refreshError: boolean;
  lastSyncedAt?: number;
};

export const librarySyncEnabled = import.meta.env.VITE_LIBRARY_SYNC === "1";

export function isValidPairing(value: string) {
  return pairingSchema.safeParse(value).success;
}

export class LibrarySync {
  private snapshot: SyncSnapshot;
  private listeners = new Set<() => void>();
  private pendingRefresh?: Promise<void>;
  private active = 0;
  private refreshError = false;

  constructor(private library: LibraryStorage) {
    this.snapshot = this.makeSnapshot(false);
    window.addEventListener("storage", ({ key }) => {
      if (key === STATE_KEY || key === null) {
        this.publish();
      }
    });
  }

  getSnapshot = () => this.snapshot;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  connect(invitation?: string) {
    return this.working(() =>
      navigator.locks.request(LOCK_NAME, async () => {
        try {
          return await this.pair(invitation);
        } catch (error) {
          logFailure("pairing failed", error);
          return error instanceof PayloadTooLargeError ? "too-large" : "failed";
        }
      }),
    );
  }

  disconnect() {
    window.localStorage.removeItem(STATE_KEY);
    this.refreshError = false;
    this.publish();
    syncLog("unlinked");
  }

  refresh() {
    if (!this.readState()) {
      return Promise.resolve();
    }

    this.pendingRefresh ??= this.runRefresh();
    return this.pendingRefresh;
  }

  save(input: WebRecap) {
    return this.working(() => this.change(() => this.library.save(input)));
  }

  remove(videoId: string) {
    return this.working(() => this.change(() => this.library.remove(videoId)));
  }

  async reportPosition(videoId: string, positionSeconds: number) {
    if (!this.readState()) {
      return;
    }

    // Stored before waiting for the lock, so when a refresh in progress ends the player does not go back to this device's previous minute.
    let revision: number;
    try {
      if (!this.library.exists(videoId)) {
        return;
      }
      this.library.setPositions({ [videoId]: positionSeconds });
      const state = this.readState();
      if (!state) {
        return;
      }
      revision = (state.positionRevision ?? 0) + 1;
      this.advance(state.pairing, {
        positionRevision: revision,
        positionRevisions: { ...state.positionRevisions, [videoId]: revision },
        positionPending: true,
      });
    } catch (error) {
      logFailure("position not stored", error);
      return;
    }

    await this.working(() =>
      navigator.locks.request(LOCK_NAME, async () => {
        const pairing = this.readState()?.pairing;
        if (!pairing) {
          return;
        }

        try {
          for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
            // The recap may have been removed meanwhile, for example by a newer online copy: there is nothing to report.
            if (!this.library.exists(videoId)) {
              return;
            }
            if (this.storedState(pairing).positionRevision !== revision) {
              return;
            }

            this.library.setPositions({ [videoId]: positionSeconds });
            this.advance(pairing, { positionPending: true });
            const { progressVersion } = this.storedState(pairing);
            if (await this.pushProgress(pairing, progressVersion + 1)) {
              return;
            }

            // Another device wrote first: take its newer online copy, then store and send the position again.
            await this.pull(pairing);
          }
        } catch (error) {
          logFailure("position not sent", error);
        }
      }),
    );
  }

  private async runRefresh() {
    this.active++;
    this.publish(true);
    try {
      await navigator.locks.request(LOCK_NAME, async () => {
        const pairing = this.readState()?.pairing;
        if (pairing) {
          await this.pull(pairing);
          const state = this.storedState(pairing);
          if (!state.libraryError && !state.positionPending) {
            this.advance(pairing, { lastSyncedAt: Date.now() });
          }
          this.refreshError = false;
        }
      });
    } catch (error) {
      this.refreshError = true;
      logFailure("refresh failed", error);
    } finally {
      this.pendingRefresh = undefined;
      this.active--;
      this.publish(false);
    }
  }

  private async pair(invitation: string | undefined) {
    if (this.readState()) {
      return "failed";
    }

    const pairing =
      invitation ?? `${generateEncryptionKey()}.${generateEncryptionKey()}`;
    pairingSchema.parse(pairing);

    // A new group starts empty; an invitation must find an online library (absent if never created or expired).
    let online: z.infer<typeof syncLibrarySchema>["entries"] = [];
    let onlineVersion = 0;
    if (invitation !== undefined) {
      const remote = await readDataset(
        "library",
        syncLibrarySchema,
        pairing,
        0,
      );
      if (remote.status !== "found") {
        return "group-absent";
      }

      online = remote.value.entries;
      onlineVersion = remote.version;
    }

    // Merge by video: the online entry wins over the local one.
    const merged = [
      ...new Map(
        [...this.localEntries(), ...online].map((entry) => [
          entry.recap.video.id,
          entry,
        ]),
      ).values(),
    ];

    // Upload the union; if another device wrote first, the user can try the same link again.
    const libraryVersion = onlineVersion + 1;
    const accepted = await writeDataset("library", pairing, libraryVersion, {
      v: 1,
      entries: merged,
    });
    if (!accepted) {
      return "failed";
    }

    // Store the union, then connect this browser and merge the positions.
    this.library.replaceEntries(merged);
    this.refreshError = false;
    this.writeState({
      pairing,
      libraryVersion,
      progressVersion: 0,
      positionPending: this.library
        .read()
        .some((entry) => entry.positionSeconds !== undefined),
      lastSyncedAt: Date.now(),
    });
    try {
      await this.pullProgress(pairing);
    } catch (error) {
      this.refreshError = true;
      logFailure("progress not synced", error);
    }
    return "connected";
  }

  private change(apply: () => void) {
    return navigator.locks.request(
      LOCK_NAME,
      async (): Promise<SyncOutcome> => {
        // Apply the change locally; without a pairing that is all.
        apply();
        const pairing = this.readState()?.pairing;
        if (!pairing) {
          return "local";
        }

        this.advance(pairing, {
          libraryError: "pending",
          libraryRevision: (this.storedState(pairing).libraryRevision ?? 0) + 1,
        });
        for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
          try {
            // Send the library as the next version.
            const { libraryVersion } = this.storedState(pairing);
            if (await this.pushLibrary(pairing, libraryVersion + 1)) {
              return "synced";
            }

            // Another device wrote first: take its newer online copy.
            await this.pullLibrary(pairing);
          } catch (error) {
            logFailure("change not sent", error);
            return error instanceof PayloadTooLargeError
              ? "too-large"
              : "failed";
          }

          // Apply the change to that copy, even if there are no uploads left.
          apply();
          this.advance(pairing, {
            libraryError: "pending",
            libraryRevision:
              (this.storedState(pairing).libraryRevision ?? 0) + 1,
          });
        }

        return "failed";
      },
    );
  }

  // Reads the library, then the positions, and keeps the newer side of each.
  private async pull(pairing: string) {
    await this.pullLibrary(pairing);
    await this.pullProgress(pairing);
  }

  private async pullLibrary(pairing: string) {
    const { libraryVersion, libraryError } = this.storedState(pairing);
    const remote = await readDataset(
      "library",
      syncLibrarySchema,
      pairing,
      libraryVersion,
    );
    this.storedState(pairing);
    if (remote.status === "unchanged") {
      if (
        libraryError === "pending" &&
        !(await this.pushLibrary(pairing, libraryVersion + 1))
      ) {
        throw new Error("Library changed during refresh");
      }
      return;
    }

    // A newer online copy wins: it replaces the local library.
    if (remote.status === "found" && remote.version > libraryVersion) {
      this.library.replaceEntries(remote.value.entries);
      this.advance(pairing, {
        libraryVersion: remote.version,
        libraryError: undefined,
      });
      return;
    }

    // The online copy is absent (for example expired) or not newer: upload the local one again when it can fit.
    if (libraryError === "too-large") {
      return;
    }

    const version = libraryVersion + (libraryError === "pending" ? 1 : 0);
    if (!(await this.pushLibrary(pairing, version))) {
      throw new Error("Library changed during refresh");
    }
  }

  private async pullProgress(pairing: string) {
    const {
      progressVersion,
      positionRevision,
      positionRevisions,
      positionPending,
    } = this.storedState(pairing);
    const remote = await readDataset(
      "progress",
      syncProgressSchema,
      pairing,
      progressVersion,
    );
    this.storedState(pairing);
    if (remote.status === "unchanged") {
      if (
        positionPending &&
        !(await this.pushProgress(pairing, progressVersion + 1))
      ) {
        throw new Error("Positions changed during refresh");
      }
      return;
    }

    let version = progressVersion
      ? progressVersion + (this.storedState(pairing).positionPending ? 1 : 0)
      : 1;
    if (remote.status === "found" && remote.version > progressVersion) {
      const current = this.storedState(pairing);
      const unchanged = current.positionRevision === positionRevision;
      const positions = Object.fromEntries(
        Object.entries(remote.value.positions).filter(
          ([videoId]) =>
            current.positionRevisions?.[videoId] ===
            positionRevisions?.[videoId],
        ),
      );
      this.library.setPositions(positions);
      // A newer online copy wins, once this browser has synced before.
      if (progressVersion > 0) {
        this.advance(pairing, {
          progressVersion: remote.version,
          positionPending: unchanged ? false : current.positionPending,
          positionRevisions: unchanged ? undefined : current.positionRevisions,
        });
        return;
      }

      // Version 0 is the first sync after pairing: take the online positions, then upload the union with the local ones.
      version = remote.version + 1;
    }

    // Upload the union at the first sync, or the local positions again when the online copy is absent (for example expired) or not newer.
    if (!(await this.pushProgress(pairing, version))) {
      throw new Error("Positions changed during refresh");
    }
  }

  private async pushLibrary(pairing: string, version: number) {
    const revision = this.storedState(pairing).libraryRevision;
    let accepted: boolean;
    try {
      accepted = await writeDataset("library", pairing, version, {
        v: 1,
        entries: this.localEntries(),
      });
    } catch (error) {
      const state = this.readState();
      if (
        error instanceof PayloadTooLargeError &&
        state?.pairing === pairing &&
        state.libraryError &&
        state.libraryRevision === revision
      ) {
        this.advance(pairing, { libraryError: "too-large" });
      }
      throw error;
    }
    if (accepted) {
      const state = this.storedState(pairing);
      this.refreshError = false;
      this.advance(pairing, {
        libraryVersion: version,
        libraryError:
          state.libraryRevision === revision ? undefined : state.libraryError,
        lastSyncedAt: Date.now(),
      });
    }

    return accepted;
  }

  private async pushProgress(pairing: string, version: number) {
    const positions = Object.fromEntries(
      this.library
        .read()
        .flatMap(({ recap, positionSeconds }) =>
          positionSeconds === undefined
            ? []
            : [[recap.video.id, positionSeconds]],
        ),
    );
    const revision = this.storedState(pairing).positionRevision;
    const accepted = await writeDataset("progress", pairing, version, {
      v: 1,
      positions,
    });
    if (accepted) {
      const state = this.storedState(pairing);
      this.refreshError = false;
      this.advance(pairing, {
        progressVersion: version,
        positionPending:
          state.positionRevision === revision ? false : state.positionPending,
        positionRevisions:
          state.positionRevision === revision
            ? undefined
            : state.positionRevisions,
        lastSyncedAt: Date.now(),
      });
    }

    return accepted;
  }

  private localEntries() {
    return this.library.read().map(({ positionSeconds: _, ...entry }) => entry);
  }

  private readState() {
    if (!librarySyncEnabled) {
      return;
    }

    try {
      const raw = window.localStorage.getItem(STATE_KEY);
      return raw === null
        ? undefined
        : stateSchema.safeParse(JSON.parse(raw)).data;
    } catch {
      return;
    }
  }

  private storedState(pairing: string) {
    const state = this.readState();
    if (state?.pairing !== pairing) {
      throw new Error("This browser was unlinked");
    }

    return state;
  }

  private advance(pairing: string, versions: Partial<SyncState>) {
    this.writeState({ ...this.storedState(pairing), ...versions });
  }

  private writeState(state: SyncState) {
    window.localStorage.setItem(STATE_KEY, JSON.stringify(state));
    this.publish();
  }

  private async working<T>(operation: () => Promise<T>): Promise<T> {
    this.active++;
    this.publish();
    try {
      return await operation();
    } finally {
      this.active--;
      this.publish();
    }
  }

  private makeSnapshot(refreshing: boolean): SyncSnapshot {
    const state = this.readState();
    const positionError = Boolean(state?.positionPending);
    const status = !state
      ? "unlinked"
      : this.active > 0
        ? "syncing"
        : state.libraryError || positionError || this.refreshError
          ? "error"
          : "synced";
    return {
      pairing: state?.pairing,
      refreshing,
      status,
      libraryError: state?.libraryError,
      positionError,
      refreshError: Boolean(state && this.refreshError),
      lastSyncedAt: state?.lastSyncedAt,
    };
  }

  private publish(refreshing = this.snapshot.refreshing) {
    const next = this.makeSnapshot(refreshing);
    if (JSON.stringify(next) === JSON.stringify(this.snapshot)) {
      return;
    }

    this.snapshot = next;
    for (const listener of this.listeners) {
      listener();
    }
  }
}

function logFailure(event: string, error: unknown) {
  syncLog(event, { error: error instanceof Error ? error.name : "unknown" });
}
