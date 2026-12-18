import { useMemo, useRef, useState } from "react";
import qrcode from "qrcode-generator";
import { useLocation, useNavigate } from "react-router-dom";
import { Button, ErrorNotice } from "../../shared/library/Library.styles";
import { LOCAL_STORAGE_NOTICE } from "../../shared/library/storage";
import { librarySyncEnabled } from "../../shared/library/sync";
import { librarySync, useLibrarySync } from "../../shared/library/useLibrary";
import { LocalNotice, PairingField } from "./CollectionPage.styles";

const PAIRING_FRAGMENT = "#sync=";
const CONNECT_ERRORS = {
  "group-absent":
    "This browser is not connected. Open Commonplace on a device that is already connected, then try again.",
  "too-large":
    "This browser is not connected. Your recaps have not changed. The library is too large to sync.",
  failed: "Could not connect. Your recaps have not changed. Try again.",
};

export function SyncControls() {
  const { pairing } = useLibrarySync();
  const location = useLocation();
  const navigate = useNavigate();
  const controlsRef = useRef<HTMLDetailsElement>(null);
  const [connecting, setConnecting] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const invitation = location.hash.startsWith(PAIRING_FRAGMENT)
    ? location.hash.slice(PAIRING_FRAGMENT.length)
    : undefined;

  const pairingLink = pairing
    ? `${window.location.origin}/saved${PAIRING_FRAGMENT}${pairing}`
    : null;

  const qr = useMemo(() => {
    if (!pairingLink) {
      return "";
    }

    const code = qrcode(0, "M");
    code.addData(pairingLink, "Byte");
    code.make();
    return code.createDataURL(3, 12);
  }, [pairingLink]);

  if (!librarySyncEnabled) {
    return (
      <LocalNotice>
        <summary>Only in this browser · not synced</summary>
        <p>{LOCAL_STORAGE_NOTICE}</p>
      </LocalNotice>
    );
  }

  async function connect() {
    setError("");
    setMessage("");
    setConnecting(true);
    const result = await librarySync.connect(invitation);
    if (!controlsRef.current) {
      return;
    }

    setConnecting(false);
    if (result !== "connected") {
      setError(CONNECT_ERRORS[result]);
      return;
    }

    if (invitation !== undefined) {
      navigate(`${location.pathname}${location.search}`, { replace: true });
    }
  }

  function disconnect() {
    setError("");
    setMessage("");
    try {
      librarySync.disconnect();
    } catch {
      setError("Could not disconnect. Browser storage is unavailable.");
    }
  }

  async function copyLink() {
    if (!pairingLink) {
      return;
    }

    try {
      await navigator.clipboard.writeText(pairingLink);
      setMessage("Private pairing link copied.");
    } catch {
      setMessage("Clipboard unavailable. Select and copy the link above.");
    }
  }

  return (
    <LocalNotice open ref={controlsRef}>
      <summary>Connect devices</summary>
      <p>
        Recaps stay local until you connect. Connecting merges saved recaps and
        playback positions; saves and removals then sync across connected
        browsers, including management access for your short links, encrypted.
      </p>
      {!pairingLink ? (
        <>
          <p>
            Sync is not a backup. The online copy expires after 30 days without
            changes.
          </p>
          {invitation !== undefined ? (
            <p>
              If a recap is already in the synced library, the online copy is
              kept. Management access saved only in this browser for that recap
              is lost.
            </p>
          ) : null}
          <Button
            type="button"
            autoFocus={location.hash === "#connect"}
            disabled={connecting}
            onClick={connect}
          >
            {invitation === undefined
              ? "Enable recap sync"
              : "Connect this browser"}
          </Button>
          {connecting ? <p role="status">Connecting…</p> : null}
        </>
      ) : (
        <>
          <p role="status">This browser is connected.</p>
          {invitation !== undefined && invitation !== pairing ? (
            <p>Unlink this browser first to join the group of this link.</p>
          ) : null}
          <p>
            Anyone with this link can read and change your library and manage
            your short links.
          </p>
          <PairingField>
            Private pairing link
            <input
              readOnly
              value={pairingLink}
              onFocus={(event) => event.target.select()}
            />
          </PairingField>
          <img src={qr} alt="Private pairing QR code" />
          <Button type="button" onClick={copyLink}>
            Copy pairing link
          </Button>
          <Button type="button" onClick={disconnect}>
            Unlink this browser
          </Button>
          <p>
            Unlinking keeps this library. It does not revoke the private link or
            disconnect other browsers. Unlink first to create or join a fresh
            group.
          </p>
          {message ? <p role="status">{message}</p> : null}
        </>
      )}
      {error ? <ErrorNotice role="alert">{error}</ErrorNotice> : null}
    </LocalNotice>
  );
}
