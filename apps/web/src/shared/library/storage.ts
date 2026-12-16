import {
  ownerSecretSchema,
  PLAYBACK_SESSION_HISTORY,
  playbackPositionSchema,
  shortLinkIdSchema,
  syncEntrySchema,
  tombstonesSchema,
  validRecapSchema,
  type Recap,
  type SyncLibrary,
  type SyncProgress,
} from "@commonplace/video-util";
import { z } from "zod";
import type { PlaybackReport } from "../recap/types";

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

const changeSchema = syncEntrySchema.omit({ recap: true });
const savedRecapSchema = webRecapSchema.extend({
  positionSeconds: z.number().nonnegative().optional(),
  managementMatchesRecap: z.boolean(),
  change: changeSchema,
  playback: playbackPositionSchema.optional(),
});
const librarySchema = z.strictObject({
  version: z.literal(1),
  entries: z.array(savedRecapSchema.partial({ change: true })),
  tombstones: tombstonesSchema.optional(),
  pendingRemovals: z.record(z.uuid(), z.array(z.uuid())).optional(),
});

export type WebRecap = z.infer<typeof webRecapSchema>;
export type SavedRecap = z.infer<typeof savedRecapSchema>;
export type SaveRecapResult =
  { status: "saved" } | { status: "replacement-required" };
export type Playback = z.infer<typeof playbackPositionSchema>;
export type PlaybackRecord =
  | { status: "recorded"; position: Playback & { entryId: string } }
  | { status: "superseded"; positionSeconds: number }
  | { status: "ignored" };

const STORAGE_KEY = "commonplace.library.v1";
const READ_ERROR =
  "Your saved library could not be read. Browser storage may be blocked, or its data may be damaged or from an unsupported version. Existing data has not been changed.";

export const LOCAL_STORAGE_NOTICE =
  "Clearing site data removes this browser’s recaps and management access. Administrator access stays in this browser. Private browsing saves are temporary. This is not a backup.";

export function sameRecap(first: Recap, second: Recap) {
  return (
    JSON.stringify(validRecapSchema.parse(first)) ===
    JSON.stringify(validRecapSchema.parse(second))
  );
}

export class LibraryStorage {
  private entries = new Map<string, SavedRecap>();
  private tombstones: SyncLibrary["tombstones"] = {};
  private pendingRemovals: Record<string, string[]> = {};
  private listeners = new Set<() => void>();
  private raw: string | null = null;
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
    this.sync();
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
      this.sync();
    }
  };

  private sync() {
    try {
      const raw = this.storage.getItem(STORAGE_KEY);
      this.raw = raw;
      const data =
        raw === null ? undefined : librarySchema.parse(JSON.parse(raw));
      const entries = data?.entries ?? [];
      const tombstones = data?.tombstones ?? {};
      const pendingRemovals = data?.pendingRemovals ?? {};
      const next = new Map<string, SavedRecap>();
      const migratedAt = Date.now();
      for (const entry of entries) {
        const change = entry.change ?? {
          id: crypto.randomUUID(),
          supersedes: [],
          savedAt: migratedAt,
          explicitlySaved: true,
        };
        next.set(entry.recap.video.id, { ...entry, change });
      }

      if (
        next.size !== entries.length ||
        entries.some((entry) => !entry.change)
      ) {
        this.commit(next, tombstones, pendingRemovals);
      } else {
        this.tombstones = tombstones;
        this.pendingRemovals = pendingRemovals;
        this.publish(next, null);
      }
    } catch {
      this.publish(this.entries, READ_ERROR);
    }
  }

  private begin() {
    if (this.storage.getItem(STORAGE_KEY) !== this.raw) {
      this.sync();
    }

    if (this.snapshot.error) {
      throw new Error(this.snapshot.error);
    }
  }

  private commit(
    next: Map<string, SavedRecap>,
    tombstones = this.tombstones,
    pendingRemovals = this.pendingRemovals,
  ) {
    const entries = Array.from(next.values());
    const data = librarySchema.parse({
      version: 1,
      entries,
      tombstones,
      pendingRemovals,
    });
    const raw = JSON.stringify(data);
    this.storage.setItem(STORAGE_KEY, raw);
    this.raw = raw;
    this.tombstones = tombstones;
    this.pendingRemovals = pendingRemovals;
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

  save(input: WebRecap, replace = false): SaveRecapResult {
    const { recap, management } = webRecapSchema.parse(input);

    this.begin();
    const existing = this.entries.get(recap.video.id);
    if (existing && !sameRecap(existing.recap, recap) && !replace) {
      return { status: "replacement-required" };
    }

    let managementMatchesRecap = Boolean(management);
    if (!management && existing?.management) {
      managementMatchesRecap =
        existing.managementMatchesRecap && sameRecap(existing.recap, recap);
    }

    const sameContent = existing && sameRecap(existing.recap, recap);
    const supersedes = new Set(this.tombstones[recap.video.id]);
    if (existing) {
      supersedes.add(existing.change.id);
      for (const ancestor of existing.change.supersedes) {
        supersedes.add(ancestor);
      }
    }

    const entry = {
      recap,
      positionSeconds: existing?.positionSeconds,
      playback: sameContent ? existing.playback : undefined,
      management: management ?? existing?.management,
      managementMatchesRecap,
      change: {
        id: crypto.randomUUID(),
        supersedes: [...supersedes],
        savedAt: Date.now(),
        explicitlySaved: true,
      },
    };
    const next = new Map(this.entries);
    next.set(recap.video.id, entry);
    this.commit(next);
    return { status: "saved" };
  }

  syncSnapshot() {
    this.begin();
    const entries: SyncLibrary["entries"] = [];
    const progress: SyncProgress = {};
    for (const {
      recap,
      change,
      playback,
      positionSeconds,
    } of this.entries.values()) {
      entries.push({ recap, ...change });
      if (playback) {
        progress[recap.video.id] = { ...playback, entryId: change.id };
      } else if (positionSeconds !== undefined) {
        progress[recap.video.id] = {
          entryId: change.id,
          sessionId: change.id,
          positionSeconds: Math.floor(positionSeconds),
          sequence: 0,
          supersedes: [],
        };
      }
    }

    return {
      library: { entries, tombstones: this.tombstones },
      progress,
      pendingRemovals: this.pendingRemovals,
    };
  }

  applySync({ entries, tombstones }: SyncLibrary, progress: SyncProgress) {
    this.begin();
    const next = new Map<string, SavedRecap>();
    let changed =
      entries.length !== this.entries.size ||
      JSON.stringify(tombstones) !== JSON.stringify(this.tombstones);
    for (const { recap, ...change } of entries) {
      const existing = this.entries.get(recap.video.id);
      const position = progress[recap.video.id];
      const sameVersion = existing?.change.id === change.id;
      const playback =
        position && playbackPositionSchema.strip().parse(position);
      if (
        sameVersion &&
        JSON.stringify(playback) === JSON.stringify(existing.playback)
      ) {
        next.set(recap.video.id, existing);
        continue;
      }

      next.set(recap.video.id, {
        recap,
        change,
        positionSeconds: playback?.positionSeconds,
        playback,
        management: existing?.management,
        managementMatchesRecap: Boolean(
          existing?.managementMatchesRecap &&
          (sameVersion || sameRecap(existing.recap, recap)),
        ),
      });
      changed = true;
    }

    if (changed) {
      this.commit(next, tombstones);
    }
  }

  getEntryId(videoId: string) {
    this.begin();
    return this.entries.get(videoId)?.change.id;
  }

  getPlayback(videoId: string, entryId: string) {
    this.begin();
    const entry = this.entries.get(videoId);
    return entry?.change.id === entryId ? entry.playback : undefined;
  }

  recordPlayback(
    videoId: string,
    entryId: string,
    { intent, progress }: PlaybackReport,
  ): PlaybackRecord {
    this.begin();
    const entry = this.entries.get(videoId);
    if (entry?.change.id !== entryId) {
      return { status: "ignored" };
    }

    const current = entry.playback;
    let playback: Playback;
    if (intent === "play") {
      const history = current ? [current.sessionId, ...current.supersedes] : [];
      playback = {
        ...progress,
        sequence: 0,
        playedAt: Date.now(),
        supersedes: history.slice(0, PLAYBACK_SESSION_HISTORY),
      };
    } else if (current?.sessionId === progress.sessionId) {
      playback = { ...current, ...progress, sequence: current.sequence + 1 };
    } else {
      return current?.supersedes.includes(progress.sessionId)
        ? { status: "superseded", positionSeconds: current.positionSeconds }
        : { status: "ignored" };
    }

    const next = new Map(this.entries);
    next.set(videoId, {
      ...entry,
      playback,
      positionSeconds: playback.positionSeconds,
    });
    this.commit(next);
    return { status: "recorded", position: { ...playback, entryId } };
  }

  adoptPlayback(videoId: string, entryId: string, playback: Playback) {
    this.begin();
    const entry = this.entries.get(videoId);
    if (entry?.change.id !== entryId) {
      return;
    }

    const adopted =
      entry.playback?.sessionId === playback.sessionId
        ? { ...entry.playback, supersedes: playback.supersedes }
        : playback;
    const next = new Map(this.entries);
    next.set(videoId, {
      ...entry,
      playback: adopted,
      positionSeconds: adopted.positionSeconds,
    });
    this.commit(next);
  }

  clearTombstones() {
    this.begin();
    if (Object.keys(this.tombstones).length > 0) {
      this.commit(this.entries, {}, {});
    }
  }

  confirmRemovals(settled: string[]) {
    this.begin();
    const pending = Object.entries(this.pendingRemovals);
    const waiting = pending.filter(([id]) => !settled.includes(id));
    if (waiting.length < pending.length) {
      this.commit(this.entries, this.tombstones, Object.fromEntries(waiting));
    }
  }

  saveTime(videoId: string, positionSeconds: number) {
    if (!Number.isFinite(positionSeconds) || positionSeconds < 0) {
      return;
    }

    this.begin();
    const entry = this.entries.get(videoId);
    if (
      !entry ||
      Math.abs((entry.positionSeconds ?? 0) - positionSeconds) < 5
    ) {
      return;
    }

    const next = new Map(this.entries);
    next.set(videoId, { ...entry, positionSeconds });
    this.commit(next);
  }

  remove(videoId: string, connected = false) {
    this.begin();
    const entry = this.entries.get(videoId);
    if (!entry) {
      return;
    }

    const next = new Map(this.entries);
    next.delete(videoId);
    if (!connected) {
      this.commit(next);
      return;
    }

    const removalId = crypto.randomUUID();
    this.commit(
      next,
      {
        ...this.tombstones,
        [videoId]: [...(this.tombstones[videoId] ?? []), removalId],
      },
      {
        ...this.pendingRemovals,
        [removalId]: [entry.change.id, ...entry.change.supersedes],
      },
    );
  }
}
