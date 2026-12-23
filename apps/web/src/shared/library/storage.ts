import {
  ownerSecretSchema,
  shortLinkIdSchema,
  validRecapSchema,
  type Recap,
} from "@commonplace/video-util";
import { z } from "zod";

const managementSchema = z.strictObject({
  linkId: shortLinkIdSchema,
  key: ownerSecretSchema,
  ownerSecret: ownerSecretSchema,
  expiresAt: z.iso.datetime({ offset: true }),
});

const webRecapSchema = z.strictObject({
  recap: validRecapSchema,
  management: managementSchema.optional(),
});

export const savedRecapSchema = webRecapSchema.extend({
  positionSeconds: z.number().nonnegative().optional(),
  managementMatchesRecap: z.boolean(),
});

const librarySchema = z.strictObject({
  version: z.literal(1),
  entries: z.array(savedRecapSchema),
});

export type WebRecap = z.infer<typeof webRecapSchema>;
export type SavedRecap = z.infer<typeof savedRecapSchema>;

const STORAGE_KEY = "commonplace.library.v1";
const READ_ERROR =
  "Your saved library could not be read. Browser storage may be blocked, or its data may be damaged or from an unsupported version. Existing data has not been changed.";

export const LOCAL_STORAGE_NOTICE =
  "Saved only in this browser and profile, not synced between devices. Clearing site data removes your recaps and management access. Private browsing saves are temporary. This is not a backup.";
export const SYNCED_STORAGE_NOTICE =
  "Saved in this browser and synced across your connected devices. Clearing site data removes the copy on this device. The online copy expires after 30 days without changes. Sync is not a backup.";

export function sameRecap(first: Recap, second: Recap) {
  return (
    JSON.stringify(validRecapSchema.parse(first)) ===
    JSON.stringify(validRecapSchema.parse(second))
  );
}

// Access saved with an earlier version of a recap opens that version, not the saved one.
export function currentManagement(entry: SavedRecap) {
  return entry.managementMatchesRecap ? entry.management : undefined;
}

export class LibraryStorage {
  private entries = new Map<string, SavedRecap>();
  private raw?: string | null;
  private listeners = new Set<() => void>();
  private snapshot: {
    entries: readonly Readonly<SavedRecap>[];
    error: string | null;
  } = {
    entries: [],
    error: null,
  };

  constructor(
    private storage: Pick<Storage, "getItem" | "setItem">,
    private events: Window = window,
  ) {
    this.events.addEventListener("storage", this.onStorage);
    this.reload();
  }

  dispose() {
    this.events.removeEventListener("storage", this.onStorage);
  }

  getSnapshot = () => this.snapshot;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === null) {
      this.reload();
    }
  };

  private reload() {
    try {
      const raw = this.storage.getItem(STORAGE_KEY);
      if (raw === this.raw && !this.snapshot.error) {
        return;
      }

      const entries =
        raw === null ? [] : librarySchema.parse(JSON.parse(raw)).entries;
      const next = new Map(
        entries.map((entry) => [entry.recap.video.id, entry]),
      );
      if (next.size !== entries.length) {
        this.commit(next);
      } else {
        this.raw = raw;
        this.publish(next, null);
      }
    } catch {
      this.publish(this.entries, READ_ERROR);
    }
  }

  private assertReadable() {
    if (this.snapshot.error) {
      throw new Error(this.snapshot.error);
    }
  }

  private commit(next: Map<string, SavedRecap>) {
    const entries = Array.from(next.values());
    const data = librarySchema.parse({ version: 1, entries });
    const raw = JSON.stringify(data);
    this.storage.setItem(STORAGE_KEY, raw);
    this.raw = raw;
    this.publish(next, null);
  }

  private publish(entries: Map<string, SavedRecap>, error: string | null) {
    const list = Array.from(entries.values()).sort(
      (a, b) =>
        a.recap.video.title.localeCompare(b.recap.video.title) ||
        a.recap.video.id.localeCompare(b.recap.video.id),
    );
    this.entries = entries;
    this.snapshot = { entries: list, error };
    for (const listener of this.listeners) {
      listener();
    }
  }

  read() {
    this.reload();
    this.assertReadable();
    return this.snapshot.entries;
  }

  exists(videoId: string) {
    this.read();
    return this.entries.has(videoId);
  }

  save(input: WebRecap) {
    const { recap, management } = webRecapSchema.parse(input);

    this.read();
    const existing = this.entries.get(recap.video.id);

    let managementMatchesRecap = Boolean(management);
    if (!management && existing?.management) {
      managementMatchesRecap =
        existing.managementMatchesRecap && sameRecap(existing.recap, recap);
    }

    const entry = {
      recap,
      positionSeconds: existing?.positionSeconds,
      management: management ?? existing?.management,
      managementMatchesRecap,
    };
    const next = new Map(this.entries);
    next.set(recap.video.id, entry);
    this.commit(next);
  }

  saveTime(videoId: string, positionSeconds: number) {
    if (!Number.isFinite(positionSeconds) || positionSeconds < 0) {
      return;
    }

    this.assertReadable();
    if (!this.hasMoved(videoId, positionSeconds)) {
      return;
    }

    this.read();
    if (this.hasMoved(videoId, positionSeconds)) {
      this.setPositions({ [videoId]: positionSeconds });
    }
  }

  private hasMoved(videoId: string, positionSeconds: number) {
    const entry = this.entries.get(videoId);
    return (
      entry !== undefined &&
      Math.abs((entry.positionSeconds ?? 0) - positionSeconds) >= 5
    );
  }

  // The library and the playback positions sync separately: each recap that stays keeps its local position.
  replaceEntries(entries: Omit<SavedRecap, "positionSeconds">[]) {
    this.read();
    const next = new Map(
      entries.map((entry) => [
        entry.recap.video.id,
        {
          ...entry,
          positionSeconds: this.entries.get(entry.recap.video.id)
            ?.positionSeconds,
        },
      ]),
    );
    this.commit(next);
  }

  setPositions(positions: Record<string, number>) {
    this.read();
    const next = new Map(this.entries);
    let changed = false;
    for (const [videoId, positionSeconds] of Object.entries(positions)) {
      const entry = next.get(videoId);
      if (entry && entry.positionSeconds !== positionSeconds) {
        next.set(videoId, { ...entry, positionSeconds });
        changed = true;
      }
    }

    if (changed) {
      this.commit(next);
    }
  }

  remove(videoId: string) {
    this.read();
    if (!this.entries.has(videoId)) {
      return;
    }

    const next = new Map(this.entries);
    next.delete(videoId);
    this.commit(next);
  }
}
