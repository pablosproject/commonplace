import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useMediaQuery } from "../lib/useMediaQuery";
import type { SavedRecap } from "../library/storage";
import { SyncBanner, SyncIcon } from "../library/SyncStatus";
import { ThemeSelect } from "../ui/ThemeSelect";
import { TopBar } from "../ui/TopBar";
import { ChapterNav } from "./ChapterNav";
import { ChapterSection } from "./ChapterSection";
import { LayoutSwitch, useLayout, type Layout } from "./LayoutSwitch";
import { PlaybackPanel } from "./PlaybackPanel";
import { RecapIntro } from "./RecapIntro";
import { RecapPlayer } from "./RecapPlayer";
import { TimepointList } from "./TimepointList";
import {
  Breadcrumb,
  CallToAction,
  Footer,
  HeadingAside,
  Label,
  NotesColumn,
  NotesScroll,
  NotesSection,
  PullQuote,
  RecapPage,
  RecapShell,
  SectionHeading,
  SideResizer,
  VideoColumn,
  WatchLink,
} from "./RecapView.styles";
import {
  buildChapters,
  collectTimepoints,
  describePlayback,
  findActiveTime,
} from "./timepoints";
import type { PlaybackSync, Recap, SeekRequest } from "./types";
import { useFollowActivePoint } from "./useFollowActivePoint";
import { useNotesResize } from "./useNotesResize";

const NARROW_QUERY = "(max-width: 980px)";

type RecapViewProps = {
  actions?: ReactNode;
  callToAction?: ReactNode;
  nav?: ReactNode;
  recap: Recap;
  savedRecap?: SavedRecap;
  onPlaybackTime?: (seconds: number) => void;
  playbackSync?: PlaybackSync;
};

export function RecapView({
  actions,
  callToAction,
  nav,
  recap,
  savedRecap,
  onPlaybackTime,
  playbackSync,
}: RecapViewProps) {
  const initialStartAt = useRef(savedRecap?.positionSeconds ?? 0);
  const [playbackSeconds, setPlaybackSeconds] = useState(
    initialStartAt.current,
  );
  const handlePlaybackTime = useCallback(
    (seconds: number) => {
      setPlaybackSeconds(seconds);
      onPlaybackTime?.(seconds);
    },
    [onPlaybackTime],
  );
  const [savedLayout, setLayout] = useLayout();
  const isNarrow = useMediaQuery(NARROW_QUERY);
  const layout: Layout = isNarrow ? "watch" : savedLayout;
  const { currentNotesWidth, resetNotesWidth, startNotesResize } =
    useNotesResize(layout);
  const [isPlayerFloating, setIsPlayerFloating] = useState(false);
  const [seekRequest, setSeekRequest] = useState<SeekRequest>({
    seconds: 0,
    nonce: 0,
  });

  useEffect(() => {
    if (layout === "watch") {
      setIsPlayerFloating(false);
    }
  }, [layout]);

  const timepoints = useMemo(
    () => collectTimepoints(recap.highlights, recap.sections),
    [recap],
  );
  const durationSeconds = recap.video.duration?.seconds ?? null;
  const chapters = useMemo(
    () => buildChapters(recap.sections, durationSeconds),
    [recap, durationSeconds],
  );
  const keySeconds = useMemo(
    () => new Set(recap.highlights.map((point) => point.seconds)),
    [recap],
  );

  const title = recap.video.title;

  useEffect(() => {
    const previousTitle = document.title;
    document.title = `${title} | Commonplace`;

    return () => {
      document.title = previousTitle;
    };
  }, [title]);

  const activeTime = findActiveTime(timepoints, playbackSeconds);
  const currentChapter = describePlayback(
    chapters,
    timepoints,
    activeTime,
  ).chapter;
  const notesScrollRef = useRef<HTMLDivElement>(null);
  const skipFollowTo = useFollowActivePoint(notesScrollRef, activeTime);
  const videoUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(recap.video.id)}`;

  const seekTo = (seconds: number) => {
    setPlaybackSeconds(seconds);
    setSeekRequest((request) => ({
      seconds,
      nonce: request.nonce + 1,
    }));
  };

  const seekFromNotes = (seconds: number) => {
    skipFollowTo(seconds);
    seekTo(seconds);
  };

  const changeLayout = (nextLayout: Layout) => {
    setLayout(nextLayout);
    resetNotesWidth();
  };

  const intro = (
    <RecapIntro
      abstract={recap.abstract}
      mainTakeaway={recap.mainTakeaway}
      title={title}
    />
  );

  const callToActionBlock = callToAction ? (
    <CallToAction>{callToAction}</CallToAction>
  ) : null;

  return (
    <RecapPage>
      <TopBar>
        {nav}
        <Breadcrumb>{title}</Breadcrumb>
        <WatchLink href={videoUrl} target="_blank" rel="noopener">
          <span>Watch on YouTube</span>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M7 17L17 7M8 7h9v9" />
          </svg>
        </WatchLink>
        <LayoutSwitch layout={savedLayout} onChange={changeLayout} />
        {actions}
        <SyncIcon />
        <ThemeSelect compactOnMobile />
      </TopBar>
      <SyncBanner />

      <RecapShell
        data-layout={layout}
        data-floating={isPlayerFloating}
        data-resized={currentNotesWidth !== null}
        style={
          {
            "--notes-width": currentNotesWidth
              ? `${currentNotesWidth}px`
              : undefined,
          } as CSSProperties
        }
      >
        <VideoColumn aria-label="Video">
          <RecapPlayer
            allowFloating={layout === "reader"}
            isFloating={isPlayerFloating}
            playbackSync={playbackSync}
            seekRequest={seekRequest}
            startAtSeconds={initialStartAt.current}
            title={title}
            youtubeVideoId={recap.video.id}
            onFloatingChange={setIsPlayerFloating}
            onPlaybackTime={handlePlaybackTime}
          >
            <PlaybackPanel
              activeTime={activeTime}
              chapters={chapters}
              durationSeconds={durationSeconds}
              layout={layout}
              onSeek={seekTo}
              playbackSeconds={playbackSeconds}
              saved={Boolean(playbackSync)}
              timepoints={timepoints}
            />
          </RecapPlayer>
          {isNarrow ? null : callToActionBlock}
        </VideoColumn>

        <NotesColumn>
          <ChapterNav
            chapters={chapters}
            current={currentChapter}
            onSeek={seekTo}
          />
          <NotesScroll ref={notesScrollRef}>
            {layout === "watch" ? intro : null}
            {layout === "reader" ? intro : null}

            <NotesSection aria-labelledby="key-moments">
              <SectionHeading>
                <h2 id="key-moments">Key moments</h2>
                <HeadingAside>{recap.highlights.length}</HeadingAside>
              </SectionHeading>
              <TimepointList
                points={recap.highlights}
                activeTime={activeTime}
                onSeek={seekFromNotes}
                videoUrl={videoUrl}
              />
            </NotesSection>

            {chapters.map((chapter) => (
              <ChapterSection
                key={chapter.number}
                activeTime={activeTime}
                chapter={chapter}
                keySeconds={keySeconds}
                layout={layout}
                onSeek={seekFromNotes}
                videoUrl={videoUrl}
              />
            ))}

            <PullQuote>
              <Label>Conclusion</Label>
              <p>{recap.conclusion}</p>
            </PullQuote>

            {isNarrow ? callToActionBlock : null}
            {recap.footerText ? <Footer>{recap.footerText}</Footer> : null}
          </NotesScroll>
        </NotesColumn>

        {layout === "reader" && isPlayerFloating ? null : (
          <SideResizer
            title="Drag to resize"
            onPointerDown={startNotesResize}
          />
        )}
      </RecapShell>
    </RecapPage>
  );
}
