import { LOCAL_STORAGE_NOTICE } from "../../shared/library/storage";
import { librarySyncEnabled } from "../../shared/library/sync";
import { LocalNotice } from "./CollectionPage.styles";

export function SyncControls() {
  if (librarySyncEnabled) {
    return null;
  }

  return (
    <LocalNotice>
      <summary>Only in this browser · not synced</summary>
      <p>{LOCAL_STORAGE_NOTICE}</p>
    </LocalNotice>
  );
}
