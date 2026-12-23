// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ChapterNav } from "../src/shared/recap/ChapterNav";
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

function renderNav() {
  const onSeek = vi.fn();
  render(
    <ChapterNav chapters={chapters} current={chapters[1]} onSeek={onSeek} />,
  );
  return {
    onSeek,
    toggle: screen.getByRole("button", {
      name: "Chapter 2 of 3 Addiction and recovery",
    }),
  };
}

test("lists every chapter with its start time and focuses the current one", () => {
  const { toggle } = renderNav();

  fireEvent.click(toggle);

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

test("selecting a chapter seeks to its start and closes the list", () => {
  const { onSeek, toggle } = renderNav();

  fireEvent.click(toggle);
  fireEvent.click(
    screen.getByRole("button", { name: "12:21 How Ladybird is funded" }),
  );

  expect(onSeek).toHaveBeenCalledWith(741);
  expect(screen.queryByRole("list")).toBeNull();
  expect(document.activeElement).toBe(toggle);
});

test("Escape and a click outside close the list without seeking", () => {
  const { onSeek, toggle } = renderNav();

  fireEvent.click(toggle);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("list")).toBeNull();
  expect(document.activeElement).toBe(toggle);

  fireEvent.click(toggle);
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole("list")).toBeNull();

  expect(onSeek).not.toHaveBeenCalled();
});

test("shows each chapter title on its bar segment", () => {
  render(
    <PlaybackPanel
      activeTime={400}
      chapters={chapters}
      durationSeconds={1330}
      layout="watch"
      onSeek={vi.fn()}
      playbackSeconds={400}
      saved={false}
      timepoints={[]}
    />,
  );

  const segment = screen.getByRole("button", {
    name: "Jump to chapter 3: How Ladybird is funded",
  });

  expect(segment.textContent).toBe("How Ladybird is funded");
  expect(segment.getAttribute("title")).toBeNull();
});
