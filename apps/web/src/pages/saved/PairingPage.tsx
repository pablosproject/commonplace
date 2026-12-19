import { syncSecretSchema } from "@commonplace/video-util";
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { LogoLink } from "../../shared/brand/Logo";
import {
  Actions,
  Button,
  ErrorNotice,
} from "../../shared/library/Library.styles";
import {
  librarySync,
  useLibrary,
  useLibrarySync,
} from "../../shared/library/useLibrary";
import { ThemeSelect } from "../../shared/ui/ThemeSelect";
import { TopBar } from "../../shared/ui/TopBar";
import { LibraryMain } from "./CollectionPage.styles";

export function PairingPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const invitation = location.hash.slice("#sync=".length);
  const keys = invitation.split(".");
  const valid =
    keys.length === 2 &&
    keys.every((key) => syncSecretSchema.safeParse(key).success);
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

    setConnecting(false);
    if (result === "connected") {
      finish();
      return;
    }
    setError(result);
  }

  return (
    <>
      <TopBar>
        <LogoLink />
        <span style={{ flexGrow: 1 }} />
        <ThemeSelect />
      </TopBar>
      <LibraryMain>
        <h1>Connect this browser</h1>
        {!valid ? (
          <ErrorNotice role="alert">This pairing link is invalid.</ErrorNotice>
        ) : pairing ? (
          <p>
            {pairing === invitation
              ? "This browser is already connected to this group."
              : "This browser is connected to another group. Unlink this browser in Devices before joining this group."}
          </p>
        ) : (
          <>
            <p>
              {entries.length
                ? "Your saved recaps will be combined with the online library."
                : "Recaps from the online library will be added to this browser."}{" "}
              Playback positions will also be combined.
            </p>
            <p>
              If a recap is in both libraries, the online copy is kept.
              Management access saved only in this browser for that recap is
              lost.
            </p>
            <p>
              Sync is not a backup. The online copy expires after 30 days
              without changes.
            </p>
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
          {valid && !pairing && error !== "too-large" ? (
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
      </LibraryMain>
    </>
  );
}
