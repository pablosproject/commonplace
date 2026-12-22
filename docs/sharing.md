# Sharing recaps

Commonplace shares recaps through anonymous, read-only links. No account is needed. There are two kinds:

- **Short links** (the default): `https://commonplace.video/r/<id>#k=<key>`. The recap is encrypted on the author's machine and stored by Commonplace until the link expires. See the [short-link format](short-link.md).
- **Preview links** (`commonplace link --public`): `https://commonplace.video/preview#v=1&d=<payload>`. The recap travels inside the link and is stored nowhere. See the [preview-link format](preview-link.md).

## Why this approach

People can generate and share recaps without authentication or a publishing workflow. Preview links came first and need no server at all, but at 3 to 6 KB they get cut off by chat apps. Short links fix that while keeping the server unable to read what it stores.

A link is a copy of a recap, not a reference to an editable record. Changing the local recap and generating another link does not update links already shared.

## Short links

What is stored: the encrypted recap, its expiry date and a hash of the owner secret. Never the key, the plain recap or the video it is about. Request bodies are never logged.

For how long: 15 days by default. The author can choose from 1 hour up to 2 years with `--ttl`. The record is deleted when the link expires.

Who can read it: anyone with the full link. The key is in the fragment (after `#`), which browsers do not send to the server, so Commonplace and its host see only the encrypted data. Links have 128 random bits in their id, so they cannot be guessed.

Invalidation: creating a link also returns an owner secret, once. The CLI prints a private **manage link** and opens it in the author's browser, where the recap page offers to invalidate the link. Opening it does not save anything automatically. The author can explicitly save the recap and management credentials in that browser: whoever holds the manage link or its saved credentials controls the link. Invalidating deletes the stored recap; it can take about a minute to stop working everywhere. Expired, invalidated and unknown links all show the same message.

Short-link pages and API responses ask search engines not to index them and browsers not to cache them. Creating and reading links are rate-limited per client.

If the service is unavailable, the CLI fails and suggests `--public`. It never falls back to a long link on its own; the skill re-runs with `--public` and tells the author why.

## Preview links

The URL fragment is not included in the HTTP request for the preview page. The Commonplace app decodes the recap in the browser; nothing is uploaded.

The payload is compressed, not encrypted. Anyone with the complete link can read the recap. Preview links never expire and cannot be revoked.

## For both

Treat sharing a link as sharing its contents: browser history, extensions, and the messaging services used to share it may retain the full link, key included. A recipient can keep a copy of the recap.

Local generation does not mean every operation is offline:

- The CLI contacts YouTube to retrieve metadata and subtitles.
- The agent may send transcript content to its configured model provider.
- The CLI uploads the encrypted recap when it creates a short link.
- The recap page loads an embedded YouTube player, which contacts YouTube.

Links are not an anonymity mechanism.

## Saved copies in this browser

Every valid recap page offers a minimal **+** in its header. Its menu offers **Save in this browser**, with an explicit management-access notice when applicable. The + becomes a check after saving; neither opening the page nor opening the menu persists anything. This saves the complete recap, not just its URL. A saved copy remains readable after the original link expires or is invalidated. Invalidation cannot withdraw copies already saved by recipients.

When a valid preview or short link opens a video already in the library, the app initially shows the saved recap and resumes its saved playback position. If the link contains a different recap for that video, the viewer can switch to the link's recap and explicitly replace the local copy. Playback progress is shared by video, regardless of which recap is shown. Progress is saved only while a local copy exists, and may lag behind playback by up to approximately five seconds.

The library is stored in `localStorage` for the app's origin, browser and profile. It stays on the device unless you turn on [device sync](#device-sync). It is not synchronized by Chrome Sync or backed up. Clearing site data removes the library, and private browsing storage is temporary. The app and YouTube player still require their usual network access; saving is not an offline installation or a video download. Collection-page thumbnails contact YouTube's image service. The homepage does not load the saved videos or their thumbnails. Collection metadata comes only from the saved recap; missing authors are not inferred or fetched.

Saving a manage link also saves its reading key and owner secret, after an explicit notice. These are readable local browser data, not encrypted at rest: anyone using the same profile, and scripts running on the app's origin, can access them. Each saved recap can hold one set of administrator credentials. Saving a recap with administrator access replaces previous credentials; saving one without access preserves them. A [connected browser](#device-sync) behaves differently when the same recap is already saved. Without administrator access, the app does not offer a share link or retain the original link. With access, it reconstructs a reader link without the owner secret. When retained credentials refer to different recap content, the library does not offer that link as the current recap's share link. Opening a reader link never grants management access. The library does not track invalidation or check whether a shared link still works. Invalidation leaves saved content and credentials unchanged; an expired or invalidated reader link reports the normal server error when opened.

Removing a saved video deletes the local recap and all its saved credentials, with confirmation when management access exists; it does not invalidate any links. On a connected browser, the removal also applies to the other connected devices. A `/saved/:videoId` URL only opens a local copy and is not shareable content.

## Device sync

[Device sync](device-sync.md) is off until you enable it on the Devices page (`/devices`) or confirm a pairing link, and exists only in builds that enable it. Connected browsers share saved recaps, removals and playback positions.

**What leaves the device:** the library and the playback positions, compressed and then encrypted in the browser. The library includes **short-link management access** (owner secrets and reading keys), so every connected browser can manage your short links. The encryption key never leaves the paired devices.

**When management access is not synced:** if a connected browser already shows the same recap as saved, the app does not offer to save credentials from the manage link. Remove the copy and save it again from that link to store them. A save that has already started can still replace a copy discovered during [conflict handling](device-sync.md#save-and-remove). When a browser joins a group and both sides have a recap of one video, the online copy wins: management access saved only in that browser for it is **lost**.

**What the server sees:** the pairing key on each request (only its hash is stored), the version, size and date of each encrypted dataset, and the client IP, used for rate limiting. It cannot see which videos are saved or anything in them.

**The pairing link and QR code are a secret.** Anyone who has either can read and change your library and manage your short links. Browser history, extensions and whatever you use to send the link may retain it. The pairing is kept unencrypted in the browser's storage.

**Retention:** the online copy is deleted 30 days after the last accepted write of the library or the playback positions. Reading it does not extend it. If storage is unavailable, deletion is retried and can happen later. After a prolonged failure, the copy can remain until a later accepted write restarts the 30 days.

**Unlinking** stops syncing on that browser and keeps its library. It does not revoke the pairing link, disconnect other browsers, delete the online copy or recall anything already copied.

**Sync is not a backup.** A connected browser can upload an expired copy again; if every local copy is lost after expiry, nothing can be recovered. Changes that could not be sent can be [replaced by another device's](device-sync.md#when-sync-fails).

## Current limitations

- Preview links are long and can be truncated by messaging apps.
- The library has no accounts, search, or export/import, and synchronizes only through opt-in device sync, up to a [size limit](device-sync.md#size-limit). Server-side short-link records are still deleted after their lifetime.
- Links depend on a compatible web app remaining available at their embedded address.
- A shared recap cannot be edited. Generate a new link instead.

Account-backed storage would be a separate product change requiring explicit privacy, authentication, retention, and abuse-control decisions.

See the [architecture overview](architecture.md) for component responsibilities.
