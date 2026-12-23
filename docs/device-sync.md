# Device sync

Device sync lets one person move between phone, desktop and tablet: the same saved recaps, and each video resumes where it was left. There are no accounts. It is opt-in, and it is **best effort**, not a multiplayer system and not a backup: each online copy has a version, the first write wins, and a browser whose save or removal is rejected takes the newer library and applies its action again. The devices don't need to be online at the same time.

This document is the contract between the **web app** (`apps/web`) and the **Worker** (`apps/worker`). See [sharing and privacy](sharing.md#device-sync) for what leaves the device. It exists only in builds with `VITE_LIBRARY_SYNC=1` and needs the Worker's `LIBRARY_SYNC` Durable Object binding; `npm run dev:worker` has both.

## Pairing

The browsers that share a library form a **sync group**, defined by two random 32-byte secrets in base64url:

| Secret          | Use                                               | Sent to the server |
| --------------- | ------------------------------------------------- | ------------------ |
| `pairingKey`    | identifies the group, authorizes reads and writes | yes, as a bearer   |
| `encryptionKey` | encrypts and decrypts the data on the devices     | never              |

The **pairing link** is `/saved#sync=<pairingKey>.<encryptionKey>`. In `/devices`, a connected browser reveals the link and locally generated QR code only after choosing Add a device; there is no primary device. Anyone with the link can access and change the library, including management access. Opening it shows a full-page confirmation and connects nothing until the user confirms. Confirming successfully or cancelling replaces the invitation in the current history entry with the library address. An already connected browser is told whether the invitation is for its current group or another one.

- **Creating a group** uploads the local library.
- **Joining** merges the local library with the online one. For a video on both sides, the whole online copy wins, management access included.
- **Joining fails if the group has no online library** (never created, or expired). Open Commonplace on a connected device first, then use the same link again.
- **If another device writes first**, pairing fails and the user can try the same invitation again.
- **A failed pairing leaves the browser unconnected.** If the merged recaps were stored but saving the pairing failed, the merged recaps stay on the device.

**Unlinking** forgets the pairing and keeps the local library. It does not revoke the link or affect other browsers. To leave an exposed link behind, unlink every browser and create a new group. A connected browser must be unlinked before it can join another group.

## Data

In the browser, the library stays in `commonplace.library.v1`, in the same format as without sync. A connected browser also has `commonplace.library-sync.v1`:

```ts
type SyncState = {
  pairing: string; // "<pairingKey>.<encryptionKey>"
  libraryVersion: number; // last online version received or sent
  progressVersion: number; // 0 = never synced
  libraryError?: "pending" | "too-large";
  positionRevision?: number;
  positionPending?: boolean;
  lastSyncedAt?: number;
};
```

Online, a group is one SQLite-backed [Durable Object](https://developers.cloudflare.com/durable-objects/), named by the base64url SHA-256 of `pairingKey`; the key itself is neither stored nor passed to it. It holds two records, so that updating a position does not upload the recaps again:

```
library  { version: 12, data: "<JSON → deflate-raw → AES-256-GCM → base64url>" }
progress { version: 40, data: "<same encoding>" }
```

```ts
type SyncLibrary = { v: 1; entries: Omit<SavedRecap, "positionSeconds">[] };
type SyncProgress = { v: 1; positions: Record<VideoId, number> };
```

The library includes short-link management access. Encryption is the same as for [short links](short-link.md#encryption), with a new 12-byte initialization vector for every write.

## API

`GET` and `PUT` on `/api/sync/v1/{library|progress}`, with `Authorization: Bearer <pairingKey>`. A record is `{ "version": <integer, 1 or more>, "data": "<base64url>" }`.

| Request                                       | Responses                                                                    |
| --------------------------------------------- | ---------------------------------------------------------------------------- |
| `GET`, optional `If-None-Match: "<version>"`  | `304` same version; `200` with the record otherwise; `204` absent or expired |
| `PUT` with a record, at most 1 MiB as a whole | `204` accepted; `409` the stored version is equal or higher; `413` too large |

Other responses: `400` invalid request (including a body that is not sent as `application/json`), `401` missing or malformed key, `404` when the deployment has no sync storage, `429` rate limited, `500` when storage fails, including an exhausted quota.

Both limits are per client IP. Reads share the limit of short-link reads, and opening a page costs two. Writes have their own limit of 20 per minute.

The group's object checks the version and writes in one step: of two simultaneous writes of one version, one is accepted.

On the Workers Free plan, when a [free quota](https://developers.cloudflare.com/durable-objects/platform/pricing/) runs out, sync can stop for everyone until it frees up; local libraries are unaffected.

## Sync rules

### Refresh

A connected browser refreshes when the app opens, when the page changes, and when the user returns to the tab. It reads `library` first, then `progress`, and compares the online version with its own:

| Online          | Action                          |
| --------------- | ------------------------------- |
| higher          | download it and replace my copy |
| equal           | upload pending changes, if any  |
| lower or absent | upload mine                     |

Local versions move only with an accepted upload or a download. Pending local changes retry on refresh when the online version is unchanged; a newer online copy replaces them. Oversized libraries are not retried until a new local change or a newer online copy resolves the condition. If a refresh upload is rejected, the next refresh reconciles the copies. On the first sync of positions, online and local ones are merged (the online one wins) and uploaded. Sync now and Try again use the same refresh operation.

`/saved/:videoId` waits for the refresh only when the recap is not on the device yet. Other pages don't wait. There is no push from the server.

### Save and Remove

The browser applies the action locally, then uploads with version + 1. Only if the upload gets a `409` does it refresh the library, reapply the action, and retry the upload, up to 3 retries. Recaps are compared by video id:

| Action | Video already in the library | Video not in the library |
| ------ | ---------------------------- | ------------------------ |
| save   | replaces the recap           | adds it                  |
| remove | deletes it                   | no effect                |

- **If this browser already shows a different saved recap** for the same video, the app asks for confirmation before saving. If a conflict reveals a copy the app did not show, it reapplies the save without asking again.
- **If a connected browser already shows the same recap as saved**, it does not offer to save management access from the link. To store that access, remove the copy and save again from the manage link. Once a save starts, it stores any credentials supplied with the recap. If none are supplied, it keeps the credentials in the copy being replaced, which can be the newer online copy after a conflict.

All network work of one browser runs inside one [Web Lock](https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API), and local storage is read again before every change, so two tabs cannot overwrite each other. A save or remove made while the browser is pairing waits for the pairing to end, then syncs like any other. Each request times out after 5 seconds.

### Playback

- The position is sent on pause, at the end of the video, about every 30 seconds during playback, and right after a jump: a timestamp click, or a move of more than about 2 seconds in the player, also while paused. A jump is sent once the position settles, within about a second, so a run of quick jumps sends only the last position. In every case it is sent only if the second changed. A failed send marks the position as not synced; the next refresh or position send retries it unless a newer online copy replaces it.
- After the page was suspended, for example on a locked phone, its old minute is not sent until the video has played on.
- Sync never stops or moves a playing video. A player that is not playing moves to the synced position after a refresh, without starting.
- A recap removed on another device stays on screen until the user leaves it. Its player does not bring it back.

## When sync fails

Home, the library and the player show the sync status and link to Devices. A change on its way to the server is not a failure: until the upload ends, they keep showing the previous result, and "Syncing…" if it takes more than 0.4 seconds. Other tabs do the same, waiting for the lock of the tab that is uploading. An unsent save or removal shows a warning with Try again; an oversized library shows a warning without retry. A failed refresh or position send shows an error status without the library warning, and the player labels an unsent position. The status clears after a successful retry or replacement by a newer online copy.

If the service cannot be reached, the action still applies on this device and the app says it was not synced, unless the user has already left the page. Pending changes are persisted and retried on the next refresh if the online version has not advanced. There is **no queue** of individual actions: the device uploads its current copy. If another device writes first, the online library replaces the local one, so a recap saved offline can disappear and one removed offline can come back.

Also accepted:

- A video playing on two devices keeps the last accepted position.
- A tab left in front while you watch elsewhere resumes from its old position when you press Play.
- After expiry, an out-of-date device can upload first, and some newer changes can be lost.

## Size limit

The limit is 1 MiB per encrypted dataset (and 8 MiB of JSON before compression). A typical recap takes 3 to 6 KiB of it, so the library holds about 200.

Over the limit, the save stays on this device and is not sent, and the app says so. The online copy is left as it was. The general rule still applies: a later change from another device can replace the local library. A library too large to upload cannot be paired.

## Expiry

The online copy is deleted, both datasets together, 30 days after the last accepted write of either, by the group object's alarm. Reads don't extend it. If storage is unavailable, deletion is retried and can happen later. After a prolonged failure, the copy can remain until a later accepted write restarts the 30 days. The first connected browser to return uploads its copy again. If every local copy is gone by then, nothing can be recovered.

## Debugging

`npm run dev:worker` starts Vite at `http://localhost:8787` with hot reload and proxies `/api/*` to the local Worker on port 8788. Frontend edits update the browser automatically, without rebuilding `apps/web/dist`. The command enables sync and logging (`VITE_LIBRARY_SYNC=1`, `VITE_SYNC_LOG=1`); Ctrl+C stops both servers. The browser origin stays the same, preserving its saved library and pairing.

Logging is development-only and requires `VITE_SYNC_LOG=1`, already set by `npm run dev:worker`. It is always disabled in production builds; there is no localStorage toggle. Events are logged with `console.debug` and the `[sync]` prefix, so show the **Verbose** level in DevTools. They cover reads, uploads (dataset, version, size, status), failures and unlinking, never secrets or recap content.

## Where the code lives

| Side         | Location                                                               |
| ------------ | ---------------------------------------------------------------------- |
| API contract | `packages/video-util/src/library-sync.ts`, `encrypted-json.ts`         |
| Web client   | `apps/web/src/shared/library/` (`sync.ts`, `syncApi.ts`, `storage.ts`) |
| Pairing UI   | `apps/web/src/pages/saved/DevicesPage.tsx`, `PairingPage.tsx`          |
| Playback     | `apps/web/src/shared/recap/playbackTracker.ts`                         |
| Worker       | `apps/worker/src/routes/sync.ts`, `syncGroup.ts`                       |
| Tests        | `apps/web/tests/`, `apps/worker/tests/librarySync.test.ts`             |
