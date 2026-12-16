import { useMemo, useState } from "react";
import qrcode from "qrcode-generator";
import { useLocation, useNavigate } from "react-router-dom";
import { Button, ErrorNotice } from "../../shared/library/Library.styles";
import { LOCAL_STORAGE_NOTICE } from "../../shared/library/storage";
import { librarySyncEnabled, syncMessages } from "../../shared/library/sync";
import { librarySync, useLibrarySync } from "../../shared/library/useLibrary";
import { LocalNotice, PairingField } from "./CollectionPage.styles";

const PAIRING_FRAGMENT = "#sync=";

export function SyncControls() {
  const state = useLibrarySync();
  const location = useLocation();
  const navigate = useNavigate();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const invitation = location.hash.startsWith(PAIRING_FRAGMENT)
    ? location.hash.slice(PAIRING_FRAGMENT.length)
    : undefined;

  const pairingLink =
    state.status !== "off"
      ? `${window.location.origin}/saved${PAIRING_FRAGMENT}${state.pairing}`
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

  function connect() {
    try {
      librarySync.connect(invitation);
    } catch {
      setError(
        "Could not connect. Check the pairing link and browser storage.",
      );
      return;
    }

    setError("");
    if (invitation !== undefined) {
      navigate(`${location.pathname}${location.search}`, { replace: true });
    }
  }

  if (!librarySyncEnabled) {
    return (
      <LocalNotice>
        <summary>Only in this browser · not synced</summary>
        <p>{LOCAL_STORAGE_NOTICE}</p>
      </LocalNotice>
    );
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
    <LocalNotice open>
      <summary>Connect devices</summary>
      <p>
        Recaps stay local until you connect. Connecting merges saved recaps and
        playback positions; saves and removals then sync across linked browsers.
        Administrator access stays in this browser.
      </p>
      {state.status === "off" ? (
        <>
          <p>
            Your saved recaps live on your devices. The sync copy expires after
            30 days without changes. Sync is not a backup.
          </p>
          <Button
            type="button"
            autoFocus={location.hash === "#connect"}
            onClick={connect}
          >
            {invitation === undefined
              ? "Enable recap sync"
              : "Connect this browser"}
          </Button>
        </>
      ) : (
        <>
          <p role="status">{syncMessages[state.status]}</p>
          <p>
            Anyone with this private link can read and change the synced
            library.
          </p>
          <PairingField>
            Private pairing link
            <input
              readOnly
              value={pairingLink ?? ""}
              onFocus={(event) => event.target.select()}
            />
          </PairingField>
          {qr ? <img src={qr} alt="Private pairing QR code" /> : null}
          <Button type="button" onClick={copyLink}>
            Copy pairing link
          </Button>
          <Button
            type="button"
            onClick={() => {
              try {
                librarySync.disconnect();
                setError("");
              } catch {
                setError(
                  "Could not disconnect. Browser storage is unavailable.",
                );
              }
            }}
          >
            Unlink this browser
          </Button>
          <p>
            Unlinking keeps this library and cancels pending uploads. It does
            not revoke the private link or disconnect other browsers. Unlink
            first to create or join a fresh group.
          </p>
          {message ? <p role="status">{message}</p> : null}
        </>
      )}
      {error ? <ErrorNotice role="alert">{error}</ErrorNotice> : null}
    </LocalNotice>
  );
}
