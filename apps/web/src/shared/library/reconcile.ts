import type { SyncLibrary, SyncProgress } from "@commonplace/video-util";

type Entry = SyncLibrary["entries"][number];
type Position = SyncProgress[string] | undefined;
export type Snapshot = { library: SyncLibrary; progress: SyncProgress };
type LocalSnapshot = Snapshot & { pendingRemovals: Record<string, string[]> };

export function reconcileLibrary(local: LocalSnapshot, remote: Snapshot) {
  const remoteEntries = byVideo(remote.library.entries);
  const localEntries = byVideo(local.library.entries);
  const tombstones = { ...remote.library.tombstones };
  let libraryChanged = false;
  for (const [videoId, ids] of Object.entries(local.library.tombstones)) {
    const known = tombstones[videoId] ?? [];
    const accepted = remoteEntries.get(videoId)?.id;
    const current = ids.filter((id) => {
      const seen = local.pendingRemovals[id];
      return !accepted || !seen || seen.includes(accepted);
    });
    const union = [...new Set([...known, ...current])];
    if (union.length !== known.length) {
      tombstones[videoId] = union;
      libraryChanged = true;
    }
  }

  const entries: Entry[] = [];
  const progress: SyncProgress = {};
  const progressUpdates: SyncProgress = {};
  for (const videoId of new Set([
    ...remoteEntries.keys(),
    ...localEntries.keys(),
  ])) {
    const removals = tombstones[videoId] ?? [];
    const fromRemote = eligible(remoteEntries.get(videoId), removals);
    const fromLocal = eligible(localEntries.get(videoId), removals);
    const remotePosition = positionFor(fromRemote, remote.progress[videoId]);
    const localPosition = positionFor(fromLocal, local.progress[videoId]);
    const keepLocal =
      fromLocal &&
      (!fromRemote ||
        prefersLocal(fromLocal, fromRemote, localPosition, remotePosition));
    const winner = keepLocal ? fromLocal : fromRemote;
    if (!winner) {
      libraryChanged ||= remoteEntries.has(videoId);
      continue;
    }

    entries.push(winner);
    libraryChanged ||= winner.id !== remoteEntries.get(videoId)?.id;
    const position = keepLocal
      ? localPosition
      : latestPosition(positionFor(winner, localPosition), remotePosition);
    if (position) {
      progress[videoId] = position;
      if (position !== remotePosition) {
        progressUpdates[videoId] = position;
      }
    }
  }

  return {
    library: { entries, tombstones },
    progress,
    libraryChanged,
    progressUpdates,
  };
}

export function byVideo(entries: Entry[]) {
  return new Map(entries.map((entry) => [entry.recap.video.id, entry]));
}

function eligible(entry: Entry | undefined, removals: string[]) {
  return entry && removals.every((id) => entry.supersedes.includes(id))
    ? entry
    : undefined;
}

function latestPosition(local: Position, remote: Position) {
  if (!local || !remote) {
    return local ?? remote;
  }

  const localWins =
    local.sessionId === remote.sessionId
      ? local.sequence > remote.sequence
      : local.supersedes.includes(remote.sessionId);
  return localWins ? local : remote;
}

function positionFor(entry: Entry | undefined, position: Position) {
  return position?.entryId === entry?.id ? position : undefined;
}

function prefersLocal(
  local: Entry,
  remote: Entry,
  localPosition: Position,
  remotePosition: Position,
) {
  if (local.id === remote.id || remote.supersedes.includes(local.id)) {
    return false;
  }

  if (local.supersedes.includes(remote.id)) {
    return true;
  }

  const time = (entry: Entry, position: Position) => [
    position?.playedAt ?? -1,
    entry.explicitlySaved ? entry.savedAt : -1,
    entry.recap.generation?.createdAt
      ? Date.parse(entry.recap.generation.createdAt)
      : -1,
  ];
  const localTimes = time(local, localPosition);
  const remoteTimes = time(remote, remotePosition);
  for (let i = 0; i < localTimes.length; i++) {
    if (localTimes[i] !== remoteTimes[i]) {
      return localTimes[i] > remoteTimes[i];
    }
  }

  return local.id > remote.id;
}
