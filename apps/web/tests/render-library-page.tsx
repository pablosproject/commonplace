import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { App } from "../src/App";

export function openLibraryPage(url: string) {
  window.dispatchEvent(
    new StorageEvent("storage", { key: "commonplace.library.v1" }),
  );
  return render(
    <MemoryRouter initialEntries={[url]}>
      <App />
    </MemoryRouter>,
  );
}
