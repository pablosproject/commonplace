import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { LogoLink } from "../../shared/brand/Logo";
import {
  Actions,
  Button,
  ErrorNotice,
  Hint,
} from "../../shared/library/Library.styles";
import { SyncGlyph } from "../../shared/library/SyncStatus";
import { isValidPairing } from "../../shared/library/sync";
import {
  librarySync,
  useLibrary,
  useLibrarySync,
} from "../../shared/library/useLibrary";
import { ThemeSelect } from "../../shared/ui/ThemeSelect";
import { TopBar, TopBarSpacer } from "../../shared/ui/TopBar";
import { PairingMain, Points } from "./PairingPage.styles";

export function PairingPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const invitation = location.hash.slice("#sync=".length);
  const valid = isValidPairing(invitation);
  const { pairing } = useLibrarySync();
  const { entries } = useLibrary();
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<"group-absent" | "too-large" | "failed">();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  function finish() {
    navigate(`/saved${location.search}`, { replace: true });
  }

  async function connect() {
    setError(undefined);
    setConnecting(true);
    const result = await librarySync.connect(invitation);
    if (!mounted.current) {
      return;
    }

    if (result === "connected") {
      finish();
      return;
    }

    setConnecting(false);
    setError(result);
  }

  return (
    <>
      <TopBar>
        <LogoLink />
        <TopBarSpacer />
        <ThemeSelect compactOnMobile />
      </TopBar>
      <PairingMain>
        <SyncGlyph status={connecting ? "syncing" : "unlinked"} />
        <h1>Connect this browser?</h1>
        {!valid ? (
          <ErrorNotice role="alert">This pairing link is invalid.</ErrorNotice>
        ) : pairing && !connecting ? (
          <p>
            {pairing === invitation
              ? "This browser is already connected to this group."
              : "This browser is connected to another group. Unlink this browser in Devices before joining this group."}
          </p>
        ) : (
          <>
            <p>
              You opened a pairing link. Nothing is shared until you connect.
            </p>
            <Points>
              <li>
                <strong>Recaps are merged</strong>
                <p>
                  {entries.length
                    ? `${entries.length === 1 ? "The recap" : `The ${entries.length} recaps`} in this browser will join the online library.`
                    : "Recaps from the online library will be added to this browser."}{" "}
                  If a recap is in both, the online copy is kept, and management
                  access saved only in this browser for it is lost.
                </p>
              </li>
              <li>
                <strong>Playback follows you</strong>
                <p>
                  Each video resumes where you left it, on any connected device.
                </p>
              </li>
            </Points>
            <Hint>
              Sync is not a backup. The online copy expires after 30 days
              without changes.
            </Hint>
          </>
        )}
        {error ? (
          <ErrorNotice role="alert">
            {error === "group-absent"
              ? "This group is unavailable or expired. Open Commonplace on a device that is already connected, then try again."
              : error === "too-large"
                ? "Your library is too large to sync."
                : "Could not connect. Try again."}
          </ErrorNotice>
        ) : null}
        <Actions>
          {valid && (!pairing || connecting) && error !== "too-large" ? (
            <Button
              type="button"
              data-primary="true"
              disabled={connecting}
              onClick={() => void connect()}
            >
              {connecting
                ? "Connecting…"
                : error
                  ? "Try again"
                  : "Connect this browser"}
            </Button>
          ) : null}
          <Button type="button" disabled={connecting} onClick={finish}>
            Cancel
          </Button>
        </Actions>
      </PairingMain>
    </>
  );
}
