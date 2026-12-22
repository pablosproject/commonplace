// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { PlaybackPanel } from "../src/shared/recap/PlaybackPanel";
import type { Chapter } from "../src/shared/recap/timepoints";

const chapters: Chapter[] = [
  { number: 1, title: "Why a new browser", start: 0, end: 368, points: [] },
  {
    number: 2,
    title: "Addiction and recovery",
    start: 368,
    end: 741,
    points: [],
  },
  {
    number: 3,
    title: "How Ladybird is funded",
    start: 741,
    end: 1330,
    points: [],
  },
];

afterEach(cleanup);

function renderPanel(onSeek = vi.fn()) {
  render(
    <PlaybackPanel
      activeTime={400}
      chapters={chapters}
      durationSeconds={1330}
      layout="watch"
      onSeek={onSeek}
      playbackSeconds={400}
      saved={false}
      timepoints={[]}
    />,
  );
  return onSeek;
}

test("lists every chapter with its start time and marks the current one", () => {
  renderPanel();

  fireEvent.click(screen.getByRole("button", { name: "Chapters" }));

  const items = screen.getAllByRole("listitem").map((item) => item.textContent);
  expect(items).toEqual([
    "0:00 Why a new browser",
    "6:08 Addiction and recovery",
    "12:21 How Ladybird is funded",
  ]);
  const current = screen.getByRole("button", { current: true });
  expect(current.textContent).toBe("6:08 Addiction and recovery");
  expect(document.activeElement).toBe(current);
});

test("selecting a chapter seeks to its start and closes the menu", () => {
  const onSeek = renderPanel();
  const trigger = screen.getByRole("button", { name: "Chapters" });

  fireEvent.click(trigger);
  fireEvent.click(
    screen.getByRole("button", { name: "12:21 How Ladybird is funded" }),
  );

  expect(onSeek).toHaveBeenCalledWith(741);
  expect(screen.queryByRole("list", { name: "Chapters" })).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

test("Escape closes the menu without seeking", () => {
  const onSeek = renderPanel();

  fireEvent.click(screen.getByRole("button", { name: "Chapters" }));
  fireEvent.keyDown(document, { key: "Escape" });

  expect(screen.queryByRole("list", { name: "Chapters" })).toBeNull();
  expect(onSeek).not.toHaveBeenCalled();
});

test("shows each chapter title on its bar segment", () => {
  renderPanel();

  const segment = screen.getByRole("button", {
    name: "Jump to chapter 3: How Ladybird is funded",
  });

  expect(segment.textContent).toBe("How Ladybird is funded");
  expect(segment.getAttribute("title")).toBeNull();
});
