import {
  generateEncryptionKey,
  PayloadTooLargeError,
  syncSecretSchema,
} from "@commonplace/video-util";
import { z } from "zod";
import {
  sameRecap,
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
type Unsent = "failed" | "too-large";
// Where a change ended up: only on this device, in the online copy, or kept local because the upload failed.
export type SyncOutcome = "local" | "synced" | Unsent;

export const librarySyncEnabled = import.meta.env.VITE_LIBRARY_SYNC === "1";

export class LibrarySync {
  private snapshot: { pairing?: string; refreshing: boolean };
  private listeners = new Set<() => void>();
  private pendingRefresh?: Promise<void>;

  constructor(private library: LibraryStorage) {
    this.snapshot = { pairing: this.readState()?.pairing, refreshing: false };
    window.addEventListener("storage", ({ key }) => {
      if (key === STATE_KEY || key === null) {
        this.publish({ pairing: this.readState()?.pairing });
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
    return navigator.locks.request(LOCK_NAME, async () => {
      try {
        return await this.pair(invitation);
      } catch (error) {
        logFailure("pairing failed", error);
        return error instanceof PayloadTooLargeError ? "too-large" : "failed";
      }
    });
  }

  disconnect() {
    window.localStorage.removeItem(STATE_KEY);
    this.publish({ pairing: undefined });
    syncLog("unlinked");
  }

  refresh() {
    if (!this.readState()) {
      return Promise.resolve();
    }

    this.pendingRefresh ??= this.runRefresh();
    return this.pendingRefresh;
  }

  save(input: WebRecap, replace = false) {
    let added = false;
    return this.change((refreshed) => {
      const existing = this.library
        .read()
        .find((entry) => entry.recap.video.id === input.recap.video.id);
      if (
        this.readState() &&
        !replace &&
        existing &&
        sameRecap(existing.recap, input.recap)
      ) {
        return added && !refreshed ? "saved" : "kept";
      }

      const result = this.library.save(input, replace);
      added ||= !existing;
      return result;
    });
  }

  remove(videoId: string) {
    return this.change(() => this.library.remove(videoId));
  }

  async reportPosition(videoId: string, positionSeconds: number) {
    if (!this.readState()) {
      return;
    }

    // Stored before waiting for the lock, so when a refresh in progress ends the player does not go back to this device's previous minute.
    try {
      this.library.setPositions({ [videoId]: positionSeconds });
    } catch (error) {
      logFailure("position not stored", error);
    }

    await navigator.locks.request(LOCK_NAME, async () => {
      const pairing = this.readState()?.pairing;
      if (!pairing) {
        return;
      }

      try {
        for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
          // The recap may have been removed meanwhile, for example by a newer online copy: there is nothing to report.
          if (
            !this.library
              .read()
              .some((entry) => entry.recap.video.id === videoId)
          ) {
            return;
          }

          this.library.setPositions({ [videoId]: positionSeconds });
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
    });
  }

  private async runRefresh() {
    this.publish({ refreshing: true });
    try {
      await navigator.locks.request(LOCK_NAME, async () => {
        const pairing = this.readState()?.pairing;
        if (pairing) {
          await this.pull(pairing);
        }
      });
    } catch (error) {
      logFailure("refresh failed", error);
    } finally {
      this.pendingRefresh = undefined;
      this.publish({ refreshing: false });
    }
  }

  private async pair(invitation: string | undefined) {
    if (this.readState()) {
      return "failed";
    }

    const pairing =
      invitation ?? `${generateEncryptionKey()}.${generateEncryptionKey()}`;
    pairingSchema.parse(pairing);

    // A new group starts from an empty online library; an invitation must find an existing one.
    let online: z.infer<typeof syncLibrarySchema>["entries"] | undefined =
      invitation === undefined ? [] : undefined;
    let libraryVersion = 0;
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      // Read the online library; none means the invitation has no group (never created or expired).
      if (!online) {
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
        libraryVersion = remote.version;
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

      // Upload the union; a rejection means another device wrote first, so read again and retry.
      libraryVersion++;
      const accepted = await writeDataset("library", pairing, libraryVersion, {
        v: 1,
        entries: merged,
      });
      if (!accepted) {
        online = undefined;
        continue;
      }

      // Store the state first, then replace the entries; undo the state if that fails.
      this.writeState({ pairing, libraryVersion, progressVersion: 0 });
      try {
        this.library.replaceEntries(merged);
      } catch (error) {
        this.disconnect();
        throw error;
      }

      await this.pullProgress(pairing);
      return "connected";
    }

    return "failed";
  }

  // Applies a change of the library under the lock: refresh, apply locally, upload, and refresh again if another device wrote first.
  private change<T>(apply: (refreshed: boolean) => T) {
    return navigator.locks.request(
      LOCK_NAME,
      async (): Promise<{ result: T; outcome: SyncOutcome }> => {
        // Without a pairing the change only applies locally.
        const pairing = this.readState()?.pairing;
        if (!pairing) {
          return { result: apply(false), outcome: "local" };
        }

        for (let attempt = 1; ; attempt++) {
          // Get the latest online copy; if that fails, the change stays local and is returned as unsent.
          let unsent: Unsent | undefined;
          try {
            await this.pull(pairing);
          } catch (error) {
            unsent = this.unsentReason(pairing, error);
          }

          // Apply the change locally; a replacement waits for the user's confirmation.
          const result = apply(!unsent);
          if (result === "replacement-required" || unsent) {
            return { result, outcome: unsent ?? "local" };
          }

          // Send it as the next version; a rejection means another device wrote first.
          try {
            const { libraryVersion } = this.storedState(pairing);
            if (await this.pushLibrary(pairing, libraryVersion + 1)) {
              return { result, outcome: "synced" };
            }
          } catch (error) {
            const unsent = this.unsentReason(pairing, error);
            return { result, outcome: unsent ?? "local" };
          }

          if (attempt === ATTEMPTS) {
            return { result, outcome: "failed" };
          }
        }
      },
    );
  }

  // Reads the library, then the positions, and keeps the newer side of each.
  private async pull(pairing: string) {
    await this.pullLibrary(pairing);
    await this.pullProgress(pairing);
  }

  private async pullLibrary(pairing: string) {
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const { libraryVersion } = this.storedState(pairing);
      const remote = await readDataset(
        "library",
        syncLibrarySchema,
        pairing,
        libraryVersion,
      );
      // The browser may have been unlinked during the network read.
      this.storedState(pairing);

      if (remote.status === "unchanged") {
        return;
      }

      // A newer online copy wins: it replaces the local library.
      if (remote.status === "found" && remote.version > libraryVersion) {
        this.library.replaceEntries(remote.value.entries);
        this.advance(pairing, { libraryVersion: remote.version });
        return;
      }

      // The online copy is absent (for example expired) or not newer: upload the local one again.
      if (await this.pushLibrary(pairing, libraryVersion)) {
        return;
      }
    }

    throw new Error("The synced library kept changing");
  }

  // Positions are best effort: a failure is logged and does not fail the caller.
  private async pullProgress(pairing: string) {
    try {
      for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
        const { progressVersion } = this.storedState(pairing);
        const remote = await readDataset(
          "progress",
          syncProgressSchema,
          pairing,
          progressVersion,
        );
        // The browser may have been unlinked during the network read.
        this.storedState(pairing);

        if (remote.status === "unchanged") {
          return;
        }

        let version = progressVersion || 1;
        if (remote.status === "found" && remote.version > progressVersion) {
          this.library.setPositions(remote.value.positions);
          // A newer online copy wins, once this browser has synced before.
          if (progressVersion > 0) {
            this.advance(pairing, { progressVersion: remote.version });
            return;
          }

          // Version 0 is the first sync after pairing: take the online positions, then upload the union with the local ones.
          version = remote.version + 1;
        }

        // Upload the union at the first sync, or the local positions again when the online copy is absent (for example expired) or not newer.
        if (await this.pushProgress(pairing, version)) {
          return;
        }
      }

      throw new Error("The synced progress kept changing");
    } catch (error) {
      logFailure("progress not synced", error);
    }
  }

  private async pushLibrary(pairing: string, version: number) {
    const accepted = await writeDataset("library", pairing, version, {
      v: 1,
      entries: this.localEntries(),
    });
    if (accepted) {
      this.advance(pairing, { libraryVersion: version });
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
    const accepted = await writeDataset("progress", pairing, version, {
      v: 1,
      positions,
    });
    if (accepted) {
      this.advance(pairing, { progressVersion: version });
    }

    return accepted;
  }

  private unsentReason(pairing: string, error: unknown): Unsent | undefined {
    logFailure("change not sent", error);
    if (this.readState()?.pairing !== pairing) {
      return;
    }

    return error instanceof PayloadTooLargeError ? "too-large" : "failed";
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
    this.publish({ pairing: state.pairing });
  }

  private publish(change: Partial<LibrarySync["snapshot"]>) {
    const next = { ...this.snapshot, ...change };
    if (
      next.pairing === this.snapshot.pairing &&
      next.refreshing === this.snapshot.refreshing
    ) {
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
