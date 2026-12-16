import type { SyncLibrary } from "@commonplace/video-util";

import { byVideo, type Snapshot } from "./reconcile";

const DEBUG_KEY = "commonplace.debug.sync";

export type SyncTrigger =
  | "open"
  | "pairing"
  | "save"
  | "remove"
  | "retry"
  | "play"
  | "progress tick"
  | "pause";

export function syncLog(event: string, facts: Record<string, unknown> = {}) {
  if (!enabled()) {
    return;
  }

  console.debug(
    `[sync] ${event}`,
    JSON.stringify({ at: new Date().toISOString(), ...facts }),
  );
}

export function logReconcile(local: Snapshot, merged: Snapshot) {
  if (!enabled()) {
    return;
  }

  const before = byVideo(local.library.entries);
  const after = byVideo(merged.library.entries);
  const videos = (entries: SyncLibrary["entries"]) =>
    entries.map(({ recap }) => ({
      videoId: recap.video.id,
      title: recap.video.title,
    }));
  const removalsMissing = (from: Snapshot, known: Snapshot) =>
    Object.entries(from.library.tombstones).flatMap(([videoId, ids]) =>
      ids
        .filter((id) => !known.library.tombstones[videoId]?.includes(id))
        .map((id) => ({ videoId, removalId: shortId(id) })),
    );

  syncLog("reconciled", {
    added: videos(
      merged.library.entries.filter(
        (entry) => !before.has(entry.recap.video.id),
      ),
    ),
    removed: videos(
      local.library.entries.filter((entry) => !after.has(entry.recap.video.id)),
    ),
    replaced: videos(
      merged.library.entries.filter((entry) => {
        const previous = before.get(entry.recap.video.id);
        return previous !== undefined && previous.id !== entry.id;
      }),
    ),
    tombstonesApplied: removalsMissing(merged, local),
    tombstonesDropped: removalsMissing(local, merged),
    progressAdopted: Object.entries(merged.progress)
      .filter(([videoId, position]) => {
        const previous = local.progress[videoId];
        return (
          previous?.sessionId !== position.sessionId ||
          previous.positionSeconds !== position.positionSeconds
        );
      })
      .map(([videoId, position]) => ({
        videoId,
        session: shortId(position.sessionId),
        positionSeconds: position.positionSeconds,
      })),
  });
}

export function shortId(id: string) {
  return id.replaceAll('"', "").slice(0, 8);
}

function enabled() {
  try {
    return window.localStorage.getItem(DEBUG_KEY) === "1";
  } catch {
    return false;
  }
}
