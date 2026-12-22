import { styled } from "@linaria/react";

export const Progress = styled.div`
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 6px;
`;

export const ChapterBar = styled.div`
  display: flex;
  gap: 3px;
`;

export const ChapterSegment = styled.button`
  position: relative;
  flex-basis: 0;
  min-width: 6px;
  padding: 8px 0;
  border: 0;
  background: none;
  cursor: pointer;

  &::before {
    content: "";
    display: block;
    height: 6px;
    border-radius: 3px;
    background: var(--progress-future);
    transition: background 0.15s ease;
  }

  &[data-state="past"]::before {
    background: var(--progress-past);
  }

  &[data-state="current"]::before,
  &:hover::before {
    background: var(--accent);
  }

  &:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
    border-radius: 4px;
  }

  &:focus-visible > span {
    display: block;
  }

  @media (hover: hover) {
    &:hover > span {
      display: block;
    }
  }
`;

export const ChapterTooltip = styled.span`
  position: absolute;
  bottom: calc(100% + 4px);
  z-index: 10;
  display: none;
  max-width: min(320px, 80vw);
  overflow: hidden;
  padding: 6px 10px;
  border: 1px solid var(--border-control);
  border-radius: 6px;
  background: var(--surface);
  box-shadow: 0 6px 16px rgba(0, 0, 0, 0.18);
  color: var(--text);
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
  pointer-events: none;

  &[data-align="start"] {
    left: 0;
  }

  &[data-align="end"] {
    right: 0;
  }
`;

export const PlaybackRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 16px;
`;

export const PlaybackTime = styled.span`
  color: var(--muted);
  font-family: var(--font-mono);
  font-size: 13px;
  white-space: nowrap;

  span {
    color: var(--accent);
    font-weight: 600;
  }
`;

export const CurrentChapter = styled.span`
  flex: 1 1 200px;
  min-width: 0;
  overflow: hidden;
  color: var(--muted);
  font-size: 14px;
  text-overflow: ellipsis;
  white-space: nowrap;
`;

export const ChaptersWrapper = styled.div`
  position: relative;
  flex-shrink: 0;
  margin-left: auto;
`;

export const ChaptersButton = styled.button`
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  padding: 0 12px;
  border: 1px solid var(--border-control);
  border-radius: 8px;
  background: var(--surface);
  color: var(--text);
  cursor: pointer;
  font-size: 14px;
  font-weight: 600;

  &::after {
    content: "";
    width: 6px;
    height: 6px;
    border-right: 1.5px solid var(--muted);
    border-bottom: 1.5px solid var(--muted);
    transform: translateY(-2px) rotate(45deg);
  }

  &:hover,
  &[aria-expanded="true"] {
    background: var(--surface-muted);
  }

  &:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
`;

export const ChapterMenu = styled.ul`
  position: absolute;
  right: 0;
  bottom: calc(100% + 8px);
  z-index: 20;
  width: min(360px, calc(100vw - 32px));
  max-height: min(420px, 60dvh);
  margin: 0;
  overflow-y: auto;
  padding: 6px;
  border: 1px solid var(--border-control);
  border-radius: 10px;
  background: var(--surface);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.18);
  list-style: none;

  @media (max-width: 980px) {
    top: calc(100% + 8px);
    bottom: auto;
  }
`;

export const ChapterMenuItem = styled.button`
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 12px;
  width: 100%;
  padding: 8px 10px;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--text);
  cursor: pointer;
  font-size: 14px;
  text-align: left;

  span {
    color: var(--accent);
    font-family: var(--font-mono);
    font-size: 13px;
    line-height: 20px;
  }

  &:hover,
  &[aria-current="true"] {
    background: var(--surface-muted);
  }

  &[aria-current="true"] {
    font-weight: 600;
  }

  &:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
`;

export const NowCard = styled.div`
  display: grid;
  gap: 4px;
  padding: 16px;
  border-radius: 10px;
  background: var(--surface-muted);
`;

export const NowChapter = styled.span`
  color: var(--muted);
  font-size: 13px;
`;

export const NowTitle = styled.span`
  color: var(--text-strong);
  font-size: 17px;
  font-weight: 700;
`;

export const NowDescription = styled.span`
  color: var(--text-secondary);
  font-size: 14px;
`;

export const NextButton = styled.button`
  display: flex;
  flex: 0 1 360px;
  align-items: center;
  gap: 10px;
  min-width: 0;
  min-height: 40px;
  padding: 0 12px;
  border: 1px solid var(--border-control);
  border-radius: 8px;
  background: var(--surface);
  color: var(--text);
  cursor: pointer;
  text-align: left;

  &:hover {
    background: var(--surface-muted);
  }

  svg {
    flex-shrink: 0;
    width: 16px;
    height: 16px;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
`;

export const NextLabel = styled.span`
  color: var(--muted);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  white-space: nowrap;
`;

export const NextTime = styled.span`
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 13px;
`;

export const NextTitle = styled.span`
  flex-grow: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 14px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
`;
