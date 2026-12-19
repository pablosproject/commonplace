import { useEffect, useMemo, useState } from "react";
import qrcode from "qrcode-generator";
import { Link } from "react-router-dom";
import { LogoLink } from "../../shared/brand/Logo";
import {
  Actions,
  Button,
  ErrorNotice,
} from "../../shared/library/Library.styles";
import {
  SyncBanner,
  useSyncPresentation,
} from "../../shared/library/SyncStatus";
import { librarySync } from "../../shared/library/useLibrary";
import { ThemeSelect } from "../../shared/ui/ThemeSelect";
import { TopBar } from "../../shared/ui/TopBar";
import { LibraryMain, PairingField } from "./CollectionPage.styles";

export function DevicesPage() {
  const { pairing, label } = useSyncPresentation();
  const [revealedPairing, setRevealedPairing] = useState<string>();
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  useEffect(() => {
    setRevealedPairing(undefined);
    setMessage("");
  }, [pairing]);

  const showLink = Boolean(pairing && pairing === revealedPairing);
  const pairingLink =
    pairing && showLink
      ? `${window.location.origin}/saved#sync=${pairing}`
      : undefined;
  const qr = useMemo(() => {
    if (!pairingLink) {
      return undefined;
    }

    const code = qrcode(0, "M");
    code.addData(pairingLink, "Byte");
    code.make();
    return code.createDataURL(3, 12);
  }, [pairingLink]);

  async function enable() {
    setError("");
    setConnecting(true);
    const result = await librarySync.connect();
    setConnecting(false);
    if (result !== "connected") {
      setError(
        result === "too-large"
          ? "Your library is too large to sync."
          : "Could not enable sync. Try again.",
      );
    }
  }

  function unlink() {
    setError("");
    setRevealedPairing(undefined);
    setMessage("");
    try {
      librarySync.disconnect();
    } catch {
      setError("Could not unlink. Browser storage is unavailable.");
    }
  }

  async function copy() {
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
    <>
      <TopBar>
        <LogoLink />
        <span style={{ flexGrow: 1 }} />
        <ThemeSelect />
      </TopBar>
      <SyncBanner />
      <LibraryMain>
        <Link to="/saved">← Your recaps</Link>
        <h1>Devices</h1>
        <p role="status">{label}</p>
        {pairing ? (
          <>
            <p>
              Your saved recaps and playback positions sync across connected
              browsers.
            </p>
            <Actions>
              <Button type="button" onClick={() => void librarySync.refresh()}>
                Sync now
              </Button>
              <Button type="button" onClick={unlink}>
                Unlink this browser
              </Button>
              <Button
                type="button"
                onClick={() =>
                  setRevealedPairing(showLink ? undefined : pairing)
                }
              >
                {showLink ? "Hide pairing link" : "Add a device"}
              </Button>
            </Actions>
            <p>
              Unlinking keeps this library. It does not revoke the private link
              or disconnect other browsers.
            </p>
            {pairingLink ? (
              <>
                <p>
                  Anyone with this link can read and change your library and
                  manage your short links.
                </p>
                <PairingField>
                  Private pairing link
                  <input
                    readOnly
                    value={pairingLink}
                    onFocus={(event) => event.target.select()}
                  />
                </PairingField>
                <p>
                  <img src={qr} alt="Private pairing QR code" />
                </p>
                <Button type="button" onClick={() => void copy()}>
                  Copy pairing link
                </Button>
                {message ? <p role="status">{message}</p> : null}
              </>
            ) : null}
          </>
        ) : (
          <>
            <p>
              Connect devices to sync saved recaps and playback positions.
              Recaps stay in this browser until you enable sync.
            </p>
            <p>
              Sync is not a backup. The online copy expires after 30 days
              without changes.
            </p>
            <Button
              type="button"
              disabled={connecting}
              onClick={() => void enable()}
            >
              {connecting ? "Connecting…" : "Enable recap sync"}
            </Button>
          </>
        )}
        {error ? <ErrorNotice role="alert">{error}</ErrorNotice> : null}
      </LibraryMain>
    </>
  );
}
