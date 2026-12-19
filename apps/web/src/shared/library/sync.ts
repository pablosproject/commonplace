import {
  decryptJson,
  encryptJson,
  generateEncryptionKey,
  PayloadTooLargeError,
  SYNC_MAX_BODY_BYTES,
  SYNC_PATH,
  syncRecordSchema,
  syncSecretSchema,
  type SyncDataset,
} from "@commonplace/video-util";
import { z } from "zod";
import {
  sameRecap,
  savedRecapSchema,
  type LibraryStorage,
  type WebRecap,
} from "./storage";
import { syncLog } from "./syncLog";

const STATE_KEY = "commonplace.library-sync.v1";
const LOCK_NAME = STATE_KEY;
const ATTEMPTS = 4;
const REQUEST_TIMEOUT_MS = 5000;
const MAX_PLAINTEXT_BYTES = 8 * 1024 * 1024;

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

export const librarySyncEnabled = import.meta.env.VITE_LIBRARY_SYNC === "1";

export class LibrarySync {
  private snapshot: { pairing?: string; refreshing: boolean };
  private listeners = new Set<() => void>();
  private pendingRefresh?: Promise<void>;

  constructor(private library: LibraryStorage) {
    this.snapshot = { pairing: this.readState()?.pairing, refreshing: false };
    window.addEventListener("storage", this.onStorage);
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
          if (await this.sendProgress(pairing, progressVersion + 1)) {
            return;
          }

          // Another device wrote first: take its newer online copy, then store and send the position again.
          await this.update(pairing);
        }
      } catch (error) {
        logFailure("position not sent", error);
      }
    });
  }

  private onStorage = ({ key }: StorageEvent) => {
    if (key === STATE_KEY || key === null) {
      this.publish({ pairing: this.readState()?.pairing });
    }
  };

  private async runRefresh() {
    this.publish({ refreshing: true });
    try {
      await navigator.locks.request(LOCK_NAME, async () => {
        const pairing = this.readState()?.pairing;
        if (pairing) {
          await this.update(pairing);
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
        const remote = await readPart("library", syncLibrarySchema, pairing, 0);
        if (remote.status !== "found") {
          return "group-absent";
        }

        online = remote.value.entries;
        libraryVersion = remote.version;
      }

      // Merge by video: the online entry wins over the local one.
      const local = this.localEntries();
      const merged = [
        ...new Map(
          [...local, ...online].map((entry) => [entry.recap.video.id, entry]),
        ).values(),
      ];
      // A rejected write means another device wrote first: read again and retry.
      libraryVersion++;
      const accepted = await writePart("library", pairing, libraryVersion, {
        v: 1,
        entries: merged,
      });
      if (!accepted) {
        online = undefined;
        continue;
      }

      // The local library may have changed during the upload: merge again.
      if (JSON.stringify(this.localEntries()) !== JSON.stringify(local)) {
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

      // Positions can be synced later: a failure here does not fail the pairing.
      try {
        await this.refreshProgress(pairing);
      } catch (error) {
        logFailure("progress not synced", error);
      }

      return "connected";
    }

    return "failed";
  }

  private change<T>(apply: (refreshed: boolean) => T) {
    return navigator.locks.request(
      LOCK_NAME,
      async (): Promise<{ result: T; unsent?: Unsent }> => {
        const pairing = this.readState()?.pairing;
        if (!pairing) {
          return { result: apply(false) };
        }

        for (let attempt = 1; ; attempt++) {
          // Get the latest online copy; if that fails, the change stays local and is returned as unsent.
          let unsent: Unsent | undefined;
          try {
            await this.update(pairing);
          } catch (error) {
            unsent = this.unsentReason(pairing, error);
          }

          // Apply the change locally; a replacement waits for the user's confirmation.
          const result = apply(!unsent);
          if (result === "replacement-required" || unsent) {
            return { result, unsent };
          }

          // Send it as the next version; a rejection means another device wrote first.
          try {
            const { libraryVersion } = this.storedState(pairing);
            if (await this.sendLibrary(pairing, libraryVersion + 1)) {
              return { result };
            }
          } catch (error) {
            return { result, unsent: this.unsentReason(pairing, error) };
          }

          if (attempt === ATTEMPTS) {
            return { result, unsent: "failed" };
          }
        }
      },
    );
  }

  private unsentReason(pairing: string, error: unknown): Unsent | undefined {
    logFailure("change not sent", error);
    if (this.readState()?.pairing !== pairing) {
      return;
    }

    return error instanceof PayloadTooLargeError ? "too-large" : "failed";
  }

  private async update(pairing: string) {
    await this.refreshLibrary(pairing);
    try {
      await this.refreshProgress(pairing);
    } catch (error) {
      logFailure("progress not synced", error);
    }
  }

  private async refreshLibrary(pairing: string) {
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const { libraryVersion } = this.storedState(pairing);
      const remote = await readPart(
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
      if (await this.sendLibrary(pairing, libraryVersion)) {
        return;
      }
    }

    throw new Error("The synced library kept changing");
  }

  private async refreshProgress(pairing: string) {
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const { progressVersion } = this.storedState(pairing);
      const remote = await readPart(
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
      if (await this.sendProgress(pairing, version)) {
        return;
      }
    }

    throw new Error("The synced progress kept changing");
  }

  private async sendLibrary(pairing: string, version: number) {
    const accepted = await writePart("library", pairing, version, {
      v: 1,
      entries: this.localEntries(),
    });
    if (accepted) {
      this.advance(pairing, { libraryVersion: version });
    }

    return accepted;
  }

  private async sendProgress(pairing: string, version: number) {
    const accepted = await writePart("progress", pairing, version, {
      v: 1,
      positions: this.localPositions(),
    });
    if (accepted) {
      this.advance(pairing, { progressVersion: version });
    }

    return accepted;
  }

  private localEntries() {
    return this.library.read().map(({ positionSeconds: _, ...entry }) => entry);
  }

  private localPositions() {
    return Object.fromEntries(
      this.library
        .read()
        .flatMap(({ recap, positionSeconds }) =>
          positionSeconds === undefined
            ? []
            : [[recap.video.id, positionSeconds]],
        ),
    );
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

function pairingKeys(pairing: string) {
  const [pairingKey, encryptionKey] = pairing.split(".");
  return { pairingKey, encryptionKey };
}

async function readPart<T>(
  part: SyncDataset,
  schema: z.ZodType<T>,
  pairing: string,
  version: number,
) {
  const { encryptionKey } = pairingKeys(pairing);
  const response = await requestPart(part, pairing, {
    headers: version ? { "If-None-Match": `"${version}"` } : {},
  });
  syncLog("read", { part, version, status: response.status });

  if (response.status === 304) {
    return { status: "unchanged" as const };
  }

  if (response.status === 204) {
    return { status: "absent" as const };
  }

  if (response.status !== 200) {
    throw new Error("Could not read the synced data");
  }

  const record = syncRecordSchema.parse(await response.json());
  const value = schema.parse(
    await decryptJson(record.data, encryptionKey, MAX_PLAINTEXT_BYTES),
  );
  return { status: "found" as const, version: record.version, value };
}

async function writePart(
  part: SyncDataset,
  pairing: string,
  version: number,
  value: unknown,
) {
  const { encryptionKey } = pairingKeys(pairing);
  const data = await encryptJson(value, encryptionKey, MAX_PLAINTEXT_BYTES);
  const body = JSON.stringify({ version, data });
  if (body.length > SYNC_MAX_BODY_BYTES) {
    throw new PayloadTooLargeError();
  }

  const response = await requestPart(part, pairing, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body,
  });
  syncLog("upload", {
    part,
    version,
    bytes: body.length,
    status: response.status,
  });

  if (response.status === 413) {
    throw new PayloadTooLargeError();
  }

  if (response.status !== 204 && response.status !== 409) {
    throw new Error("Could not send the synced data");
  }

  return response.status === 204;
}

function requestPart(
  part: SyncDataset,
  pairing: string,
  init: RequestInit & { headers: Record<string, string> },
) {
  const { pairingKey } = pairingKeys(pairing);
  return fetch(`${SYNC_PATH}/${part}`, {
    ...init,
    headers: { ...init.headers, Authorization: `Bearer ${pairingKey}` },
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

function logFailure(event: string, error: unknown) {
  syncLog(event, { error: error instanceof Error ? error.name : "unknown" });
}
