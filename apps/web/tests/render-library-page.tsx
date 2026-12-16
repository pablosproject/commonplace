import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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

export async function clickWhenEnabled(name: string) {
  const button = screen.getByRole<HTMLButtonElement>("button", { name });
  await waitFor(() => {
    if (button.disabled) {
      throw new Error(`${name} is still disabled`);
    }
  });
  fireEvent.click(button);
}
