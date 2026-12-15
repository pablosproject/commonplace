import {
  decryptSyncLibrary,
  decryptSyncProgress,
  encryptSyncLibrary,
  encryptSyncProgress,
  LIBRARY_SYNC_MAX_BODY_BYTES,
  LIBRARY_SYNC_PATH,
  PROGRESS_SYNC_PATH,
  type Recap,
  type SyncProgress,
  syncEnvelopeSchema,
  syncRevisionSchema,
  syncSecretSchema,
  toBase64Url,
} from "@commonplace/video-util";
import { z } from "zod";
import type { PlaybackReport } from "../recap/types";
import type { LibraryStorage } from "./storage";

const PAIRING_KEY = "commonplace.library-sync.v1";
const pairingSchema = z.tuple([syncSecretSchema, syncSecretSchema]);

type SyncState =
  | { status: "off" }
  | { status: "ready" | "syncing" | "synced" | "error"; pairing: string };

export const librarySyncEnabled = import.meta.env.VITE_LIBRARY_SYNC === "1";
export const syncMessages = {
  ready: "This browser is connected.",
  syncing: "Syncing recaps… Keep this tab open.",
  synced: "Save synced.",
  error: "Could not sync this browser. Your local copies are still available.",
};

export class LibrarySync {
  private state: SyncState = { status: "off" };
  private listeners = new Set<() => void>();
  private tail = Promise.resolve(false);
  private progressTail = Promise.resolve();

  constructor(private library: LibraryStorage) {}

  getSnapshot = () => this.state;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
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

  sync(recap?: Recap) {
    const pairing = this.currentPairing();
    if (!pairing) {
      return;
    }

    this.publish({ status: "syncing", pairing });
    this.tail = this.syncAfter(this.tail, pairing, recap);
    return this.tail;
  }

  get connected() {
    return this.currentPairing() !== null;
  }

  reportProgress(videoId: string, report: PlaybackReport) {
    const pairing = this.currentPairing();
    if (!pairing || !this.library.hasRecap(videoId)) {
      return;
    }

    this.progressTail = this.publishProgress(
      this.progressTail,
      pairing,
      videoId,
      report,
    );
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

  private async syncAfter(
    previous: Promise<boolean>,
    pairing: string,
    recap?: Recap,
  ) {
    await previous;

    if (this.currentPairing() !== pairing) {
      return false;
    }

    if (this.state.status !== "syncing") {
      this.publish({ status: "syncing", pairing });
    }

    try {
      const [capability, key] = pairingSchema.parse(pairing.split("."));
      const [library, progress] = await Promise.allSettled([
        readRemote(LIBRARY_SYNC_PATH, capability, key, decryptSyncLibrary),
        recap
          ? undefined
          : readRemote(
              PROGRESS_SYNC_PATH,
              capability,
              key,
              decryptSyncProgress,
            ),
      ]);

      if (this.currentPairing() !== pairing) {
        return false;
      }

      const remote = library.status === "fulfilled" ? library.value : undefined;
      const recaps = remote?.payload ?? [];
      this.library.importSyncedRecaps(
        recaps,
        progress.status === "fulfilled" ? progress.value?.payload : undefined,
      );

      if (library.status === "rejected" || progress.status === "rejected") {
        this.publish({ status: "error", pairing });
        return false;
      }

      if (recap) {
        const updated = recaps.filter(
          (item) => item.video.id !== recap.video.id,
        );
        updated.push(recap);
        const envelope = await encryptSyncLibrary(updated, key);
        await publishRemote(
          LIBRARY_SYNC_PATH,
          capability,
          remote?.revision,
          envelope,
        );
      }

      this.publish({ status: recap ? "synced" : "ready", pairing });
      return true;
    } catch {
      this.publish({ status: "error", pairing });
      return false;
    }
  }

  private async publishProgress(
    previous: Promise<void>,
    pairing: string,
    videoId: string,
    { progress, intent }: PlaybackReport,
  ) {
    await previous;

    if (this.currentPairing() !== pairing || !this.library.hasRecap(videoId)) {
      return;
    }

    try {
      const [capability, key] = pairingSchema.parse(pairing.split("."));
      const remote = await readRemote(
        PROGRESS_SYNC_PATH,
        capability,
        key,
        decryptSyncProgress,
      );
      const positions: SyncProgress = remote?.payload ?? {};
      if (
        intent === "progress" &&
        positions[videoId]?.sessionId !== progress.sessionId
      ) {
        return;
      }

      const envelope = await encryptSyncProgress(
        { ...positions, [videoId]: progress },
        key,
      );
      if (this.currentPairing() === pairing && this.library.hasRecap(videoId)) {
        await publishRemote(
          PROGRESS_SYNC_PATH,
          capability,
          remote?.revision,
          envelope,
        );
      }
    } catch {
      return;
    }
  }
}

function newSecret() {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

async function readRemote<T>(
  path: string,
  capability: string,
  key: string,
  decrypt: (data: string, key: string) => Promise<T>,
) {
  const response = await fetch(path, {
    headers: { Authorization: `Bearer ${capability}` },
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });

  if (response.status === 204) {
    return undefined;
  }

  if (response.status !== 200) {
    throw new Error("Could not read the synced payload");
  }

  const revision = syncRevisionSchema.parse(response.headers.get("ETag"));
  const { data } = syncEnvelopeSchema.parse(await response.json());
  return { revision, payload: await decrypt(data, key) };
}

async function publishRemote(
  path: string,
  capability: string,
  revision: string | undefined,
  envelope: { data: string },
) {
  const body = JSON.stringify(envelope);
  if (body.length > LIBRARY_SYNC_MAX_BODY_BYTES) {
    throw new Error("Synced payload is too large");
  }

  const response = await fetch(path, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${capability}`,
      "Content-Type": "application/json",
      ...(revision ? { "If-Match": revision } : { "If-None-Match": "*" }),
    },
    body,
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });

  if (response.status !== 204) {
    throw new Error("Could not publish the synced payload");
  }

  syncRevisionSchema.parse(response.headers.get("ETag"));
}
