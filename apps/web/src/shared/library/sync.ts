import {
  decryptSyncLibrary,
  encryptSyncLibrary,
  LIBRARY_SYNC_MAX_BODY_BYTES,
  LIBRARY_SYNC_PATH,
  type Recap,
  syncEnvelopeSchema,
  syncRevisionSchema,
  syncSecretSchema,
  toBase64Url,
} from "@commonplace/video-util";
import { z } from "zod";
import type { LibraryStorage } from "./storage";

const PAIRING_KEY = "commonplace.library-sync.v1";
const pairingSchema = z.tuple([syncSecretSchema, syncSecretSchema]);

type RemoteLibrary = { revision: string | null; recaps: readonly Recap[] };
type SyncState =
  | { status: "off" }
  | { status: "ready" | "syncing" | "synced" | "error"; pairing: string };

export const librarySyncEnabled = import.meta.env.VITE_LIBRARY_SYNC === "1";
export const syncMessages = {
  ready: "This browser is connected.",
  syncing: "Syncing recaps… Keep this tab open.",
  synced: "Save synced.",
  error: "Could not sync recaps. Your local copies are still available.",
};

export class LibrarySync {
  private state: SyncState = { status: "off" };
  private listeners = new Set<() => void>();
  private tail = Promise.resolve(false);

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
      const headers = { Authorization: `Bearer ${capability}` };
      const remote = await readRemote(headers, key);

      if (this.currentPairing() !== pairing) {
        return false;
      }

      this.library.importMissingRecaps(remote.recaps);

      if (recap) {
        const recaps = remote.recaps.filter(
          (item) => item.video.id !== recap.video.id,
        );
        recaps.push(recap);
        await publishRemote(headers, key, remote.revision, recaps);
      }

      this.publish({ status: recap ? "synced" : "ready", pairing });
      return true;
    } catch {
      this.publish({ status: "error", pairing });
      return false;
    }
  }
}

function newSecret() {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

async function readRemote(
  headers: Record<string, string>,
  key: string,
): Promise<RemoteLibrary> {
  const response = await fetch(LIBRARY_SYNC_PATH, {
    headers,
    credentials: "omit",
    redirect: "error",
  });

  if (response.status === 204) {
    return { revision: null, recaps: [] };
  }

  if (!response.ok) {
    throw new Error("Could not read the synced library");
  }

  const revision = syncRevisionSchema.parse(response.headers.get("ETag"));
  const { data } = syncEnvelopeSchema.parse(await response.json());
  const recaps = await decryptSyncLibrary(data, key);
  return { revision, recaps };
}

async function publishRemote(
  headers: Record<string, string>,
  key: string,
  revision: string | null,
  recaps: readonly Recap[],
) {
  const body = JSON.stringify(await encryptSyncLibrary(recaps, key));
  if (body.length > LIBRARY_SYNC_MAX_BODY_BYTES) {
    throw new Error("Synced library is too large");
  }

  const response = await fetch(LIBRARY_SYNC_PATH, {
    method: "PUT",
    headers: {
      ...headers,
      "Content-Type": "application/json",
      ...(revision ? { "If-Match": revision } : { "If-None-Match": "*" }),
    },
    body,
    credentials: "omit",
    redirect: "error",
  });

  if (response.status !== 204) {
    throw new Error("Could not publish the synced library");
  }

  syncRevisionSchema.parse(response.headers.get("ETag"));
}
