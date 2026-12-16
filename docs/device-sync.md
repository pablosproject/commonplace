# Device sync

Device sync keeps saved recaps and playback positions the same across paired browsers, without accounts. It is opt-in: each browser keeps its own library as the source of truth, and the Worker holds an encrypted copy that browsers reconcile with. The devices don't need to be online at the same time. This document is the contract between the **web app** (`apps/web`) and the **Worker** (`apps/worker`), and records the decisions behind it. See [sharing and privacy](sharing.md#device-sync) for what leaves the device.

Status: payload version `v: 2`, API `v1`. Disabled unless enabled at [build and deploy time](#enabling-sync).

## Pairing

The browsers that share a library form a **sync group**, defined by two random 32-byte secrets in base64url:

| Secret     | Use                                   | Sent to the server |
| ---------- | ------------------------------------- | ------------------ |
| capability | authorizes reading and writing        | yes, as a bearer   |
| key        | encrypts and decrypts both sync parts | never              |

The **pairing link** carries both in its fragment: `/saved#sync=<capability>.<key>`. It is offered as a link and as a locally generated QR code by every paired browser, so there is no primary device. Opening it connects nothing until the user confirms. Anyone who has it can read and change the synced library.

Unlinking a browser forgets the pairing and its removal records and cancels pending uploads. The local library stays. Other browsers stay linked and the link is not revoked. To leave an exposed link behind, unlink each browser and create a new group.

## Payload parts

A group has two parts, each encrypted and revised independently, so playback updates don't re-upload recap text.

| Part       | Plaintext                                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `library`  | one entry per video (complete recap, change id, superseded change ids, save date, whether explicitly saved) and removal records |
| `progress` | per video: entry id, position, playback session id, sequence, Play date and superseded session ids                              |

Management credentials are in neither part. The schemas are in `packages/video-util/src/library-sync.ts`.

Each part is `JSON → deflate-raw → AES-256-GCM → base64url`, with a new 12-byte initialization vector stored in front, as for [short links](short-link.md#encryption). The part's name and version are bound as additional authenticated data, so one part cannot be passed off as the other.

## API

`GET` and `PUT` on `/api/sync/v1/library` and `/api/sync/v1/progress`, with `Authorization: Bearer <capability>`. The body in both directions is `{ "data": "<base64url>" }`. The `ETag` of a part is its revision.

| Request | Conditions                               | Responses                                                                                                  |
| ------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `GET`   | optional `If-None-Match: <ETag>`         | `200` data and `ETag`; `304` unchanged; `204` no data, with `Sync-Group: absent` if there is no live group |
| `PUT`   | `If-Match: <ETag>` or `If-None-Match: *` | `204` and new `ETag`; `412` stale revision; `428` no condition                                             |

Other responses: `400` invalid request, `401` missing capability, `413` too large, `429` rate limited, `404` when the deployment has no sync storage. Sync requests count against the same per-IP rate limit as short-link reads.

## Revisions and conditional writes

Every write names the revision it replaces and is applied by R2 as a compare-and-swap on one whole object. A rejected write changes nothing. The client then rereads, reconciles and retries what is still valid, up to five times. Precedence comes from the order in which the service accepts writes and from what each change supersedes, never from upload time or from comparing when two devices wrote.

Saves and removals apply locally first and sync immediately. If the service fails, they stay pending and are retried with backoff (2 seconds up to every 5 minutes) and at the next open. Updates from other browsers arrive when the app opens and whenever the browser syncs its own changes; there is no live push. Tabs of one browser reread local storage before each change, so a stale tab cannot overwrite another.

While the opening sync runs, `/saved/:videoId` waits for it, and saving or removing is disabled, so a change cannot be made against an outdated library. Share and preview pages render without waiting.

## Reconciliation

- **First pairing** takes the union of both libraries. A removal already recorded in the group also applies to the joining browser's copy of that video.
- **Replacements.** A save records the versions it replaces, and supersedes them.
- **Duplicates.** Between two independent copies of a video, one whole copy wins, recap and position together: the last intentional Play, then the last explicit save, then the latest generation date.
- **Removals** leave a removal record (video and ids, no text), kept after delivery. A progress update or an old copy cannot bring the video back; only a new explicit save that has seen the removal can.
- **Concurrent save and removal** of a video: the change the service accepts first wins.
- **Entries saved before change metadata existed** are dated once, when first migrated, and count as explicit saves at that time.

## Playback sessions

An intentional Play starts a playback session for that video. The player's native Play, including a resume from an earlier position, is one; so is a timestamp click that starts a paused player. A timestamp click during playback continues the current session. Buffering, cueing and seeks made by sync start no session.

- The position is published on Play, on pause and about every 30 seconds while playing, if it changed. Timestamp clicks are published like any other playback.
- Between competing sessions for one video, the order in which the service accepts their Plays wins. A new Play can take control back; a late retry of an older session cannot.
- A superseded player learns of it at its next write. It seeks to the winner's position, pauses and discards its pending progress.
- Within a session, a per-write sequence number orders positions, so a browser that only adopted a position cannot rewind the player that owns it.
- Sessions on different videos are independent.

The YouTube IFrame API reports player states, not who caused them, so telling a sync seek from a user's action is best effort.

## Size limits

| Limit               | Value               |
| ------------------- | ------------------- |
| Encrypted, per part | 1 MiB request body  |
| Plaintext, per part | 8 MiB, uncompressed |

Measured on synthetic libraries built from `data/samples`: a typical recap (about 12 KiB of JSON) adds 3.7–4.4 KiB to the encrypted library, a long one (about 41 KiB) 6.3–12.7 KiB. The limit therefore holds about 230 typical or 80 long recaps. Progress adds about 0.2 KiB per video.

Over the limit, the app reports that the library is too large to sync. Saves stay local, nothing is truncated or removed, and the last accepted remote copy stays intact. Browser storage holds more than sync does (about 500 typical recaps in Chrome).

## Expiry and rebuild

A group has one expiry: 30 days after the last accepted write to either part. Reads and rejected writes don't renew it. A progress write keeps the library available without rewriting it. Renewals less than a minute apart are skipped.

The Worker keeps a small record per group, `{ generation, expiresAt }`, and stores the parts under that generation. After expiry both parts are unavailable. A daily scheduled job deletes expired or replaced parts, an hour or more after expiry; the group record itself remains.

The next write from a paired browser with data opens a new generation. It republishes the same change ids, so rebuilding does not count as saving again, and other browsers reconcile with it when they return. A browser that never had data writes nothing; an intentionally emptied library is valid state and is republished. The rebuilt copy can be out of date until the other browsers return.

Sync is not a backup: if every local copy is lost and the remote one has expired, the pairing link recovers nothing.

## Enabling sync

Two switches, both needed:

- **Web build:** `VITE_LIBRARY_SYNC=1`. Without it the app shows no sync controls and sends no sync requests. `npm run dev:worker` sets it.
- **Worker:** an R2 bucket bound as `LIBRARY_SYNC`, and a daily cron trigger for cleanup. In `wrangler.toml` both exist only in `env.dev`; production needs both before sync is enabled there.

## Debugging

To see what sync is doing, run `localStorage.setItem("commonplace.debug.sync", "1")` in the browser console; it applies immediately, to any build, and `localStorage.removeItem("commonplace.debug.sync")` turns it off. Events are logged with `console.debug` and the `[sync]` prefix, so show the **Verbose** level in DevTools and filter by `[sync]`. They cover reads, reconciliation, uploads with their reason and outcome, retries, playback sessions and pairing. They include video ids and titles, shortened ids and sizes, never the pairing secrets or recap text.

## Where the code lives

| Side            | Location                                                                      |
| --------------- | ----------------------------------------------------------------------------- |
| Shared contract | `packages/video-util/src/library-sync.ts`, `encrypted-json.ts`                |
| Web client      | `apps/web/src/shared/library/` (`sync.ts`, `reconcile.ts`, `storage.ts`)      |
| Pairing UI      | `apps/web/src/pages/saved/SyncControls.tsx`                                   |
| Playback        | `apps/web/src/shared/recap/useYouTubePlayer.ts`                               |
| Worker          | `apps/worker/src/` (`librarySync.ts` routes, `syncGroups.ts` groups, cleanup) |
| Tests           | `apps/web/tests/`, `apps/worker/tests/librarySync.test.ts`                    |
