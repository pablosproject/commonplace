import { useId } from "react";
import { usePopover } from "../ui/usePopover";
import { ChapterList, ChapterRow, Nav, Toggle } from "./ChapterNav.styles";
import { formatTime, type Chapter } from "./timepoints";

type ChapterNavProps = {
  chapters: Chapter[];
  current: Chapter | undefined;
  onSeek: (seconds: number) => void;
};

export function ChapterNav({ chapters, current, onSeek }: ChapterNavProps) {
  const { open, setOpen, wrapperRef, triggerRef } = usePopover();
  const listId = useId();

  return (
    <Nav ref={wrapperRef} aria-label="Chapters">
      <Toggle
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen(!open)}
      >
        <span>
          Chapter {current?.number ?? 1} of {chapters.length}
        </span>{" "}
        <strong>{current?.title}</strong>
      </Toggle>
      {open ? (
        <ChapterList id={listId}>
          {chapters.map((chapter) => (
            <li key={chapter.number}>
              <ChapterRow
                type="button"
                aria-current={chapter === current ? "true" : undefined}
                data-popover={chapter === current ? true : undefined}
                onClick={() => {
                  onSeek(chapter.start);
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
              >
                <span>{formatTime(chapter.start)}</span> {chapter.title}
              </ChapterRow>
            </li>
          ))}
        </ChapterList>
      ) : null}
    </Nav>
  );
}
