import { useState } from "react";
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

  const pairingLink =
    state.status !== "off"
      ? `${window.location.origin}/saved${PAIRING_FRAGMENT}${state.pairing}`
      : null;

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
        Recaps stay local until you connect. New saves can then be read on
        linked devices. Previously saved recaps, playback progress, removals and
        administrator access do not sync. Copies removed locally may reappear.
        Sync is not a backup.
      </p>
      {state.status === "off" ? (
        <Button type="button" onClick={connect}>
          {invitation === undefined
            ? "Enable recap sync"
            : "Connect this browser"}
        </Button>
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
          <Button type="button" onClick={copyLink}>
            Copy pairing link
          </Button>
          {message ? <p role="status">{message}</p> : null}
        </>
      )}
      {error ? <ErrorNotice role="alert">{error}</ErrorNotice> : null}
    </LocalNotice>
  );
}
