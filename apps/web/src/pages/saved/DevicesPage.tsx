import { useEffect, useMemo, useState } from "react";
import qrcode from "qrcode-generator";
import { Link } from "react-router-dom";
import { LogoLink } from "../../shared/brand/Logo";
import {
  Actions,
  Button,
  ErrorNotice,
  Hint,
} from "../../shared/library/Library.styles";
import {
  SyncBanner,
  SyncGlyph,
  SyncIcon,
  useSyncPresentation,
} from "../../shared/library/SyncStatus";
import { librarySync, useLibrarySync } from "../../shared/library/useLibrary";
import { ThemeSelect } from "../../shared/ui/ThemeSelect";
import { TopBar, TopBarSpacer } from "../../shared/ui/TopBar";
import { LibraryMain } from "./CollectionPage.styles";
import {
  AddDevice,
  PageTitle,
  PairingDetails,
  PairingField,
  StatusCard,
} from "./DevicesPage.styles";

const STATUS_TITLES = {
  unlinked: "This browser is not connected",
  syncing: "Syncing…",
  synced: "This browser is synced",
  error: "This browser is not synced",
};

export function DevicesPage() {
  const { pairing } = useLibrarySync();
  const { status, label, lastSynced } = useSyncPresentation();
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
        <TopBarSpacer />
        <SyncIcon />
        <ThemeSelect compactOnMobile />
      </TopBar>
      <SyncBanner />
      <LibraryMain>
        <Link to="/saved">← Your recaps</Link>
        <PageTitle>Devices</PageTitle>
        <StatusCard>
          <SyncGlyph status={status} />
          <div>
            <h2 role="status">{STATUS_TITLES[status]}</h2>
            <p>
              {!pairing
                ? label
                : lastSynced
                  ? `Last synced ${lastSynced}`
                  : "Not synced yet"}
            </p>
          </div>
          <Actions>
            {pairing ? (
              <>
                <Button
                  type="button"
                  onClick={() => void librarySync.refresh()}
                >
                  Sync now
                </Button>
                <Button type="button" onClick={unlink}>
                  Unlink this browser
                </Button>
              </>
            ) : (
              <Button
                type="button"
                data-primary="true"
                disabled={connecting}
                onClick={() => void enable()}
              >
                {connecting ? "Connecting…" : "Enable recap sync"}
              </Button>
            )}
          </Actions>
        </StatusCard>
        {error ? <ErrorNotice role="alert">{error}</ErrorNotice> : null}
        {pairing ? (
          <>
            <Hint>
              Unlinking keeps this library. It does not revoke the private link
              or disconnect other browsers.
            </Hint>
            <AddDevice>
              <h2>Add a device</h2>
              {pairingLink ? (
                <>
                  <PairingDetails>
                    <img src={qr} alt="Private pairing QR code" />
                    <div>
                      <p>
                        Scan the code with the other device, or open this link
                        on it.
                      </p>
                      <PairingField>
                        Private pairing link
                        <input
                          readOnly
                          value={pairingLink}
                          onFocus={(event) => event.target.select()}
                        />
                      </PairingField>
                      <Actions>
                        <Button
                          type="button"
                          data-primary="true"
                          onClick={() => void copy()}
                        >
                          Copy pairing link
                        </Button>
                        <Button
                          type="button"
                          onClick={() => setRevealedPairing(undefined)}
                        >
                          Hide
                        </Button>
                      </Actions>
                      {message ? <p role="status">{message}</p> : null}
                    </div>
                  </PairingDetails>
                  <Hint>
                    Anyone with this link can read and change your library and
                    manage your short links. Share it only with your own
                    devices.
                  </Hint>
                </>
              ) : (
                <>
                  <Hint>
                    Show a private link and QR code to connect another browser.
                  </Hint>
                  <Button
                    type="button"
                    onClick={() => {
                      setMessage("");
                      setRevealedPairing(pairing);
                    }}
                  >
                    Add a device
                  </Button>
                </>
              )}
            </AddDevice>
          </>
        ) : (
          <>
            <Hint>
              Enable sync to share saved recaps and playback positions with your
              other devices. Recaps stay in this browser until you do.
            </Hint>
            <Hint>
              Sync is not a backup. The online copy expires after 30 days
              without changes.
            </Hint>
          </>
        )}
      </LibraryMain>
    </>
  );
}
