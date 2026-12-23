import { styled } from "@linaria/react";

export const ChapterList = styled.ol`
  margin: 0;
  padding: 0;
  list-style: none;

  li + li {
    border-top: 1px solid var(--border);
  }
`;

export const ChapterRow = styled.button`
  display: grid;
  grid-template-columns: 64px minmax(0, 1fr);
  gap: 8px;
  width: 100%;
  padding: 9px 8px;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--text);
  cursor: pointer;
  font-size: 14px;
  line-height: 20px;
  text-align: left;

  span {
    color: var(--muted);
    font-family: var(--font-mono);
    font-size: 12px;
  }

  &:hover {
    background: var(--surface-muted);
  }

  &[aria-current="true"] {
    background: var(--accent-soft);
    color: var(--accent-soft-text);
    font-weight: 600;
  }

  &[aria-current="true"] span {
    color: var(--accent);
  }

  &:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
`;

export const Nav = styled.nav`
  position: relative;
  z-index: 3;
  padding: 10px 20px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);

  ol {
    position: absolute;
    top: 100%;
    right: 12px;
    left: 12px;
    max-height: 60vh;
    overflow-y: auto;
    padding: 6px;
    border: 1px solid var(--border-control);
    border-radius: 10px;
    background: var(--surface);
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.18);
  }

  @media (max-width: 980px) {
    z-index: 1;
  }

  @media (max-width: 980px) and (orientation: landscape) {
    position: sticky;
    top: 0;
  }
`;

export const Toggle = styled.button`
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 40px;
  padding: 0 12px;
  border: 1px solid var(--border-control);
  border-radius: 8px;
  background: var(--surface);
  color: var(--text-strong);
  cursor: pointer;
  font-size: 14px;
  text-align: left;

  strong {
    overflow: hidden;
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  span {
    color: var(--muted);
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }

  &::after {
    content: "";
    width: 6px;
    height: 6px;
    border-right: 1.5px solid var(--muted);
    border-bottom: 1.5px solid var(--muted);
    transform: translateY(-2px) rotate(45deg);
  }

  &[aria-expanded="true"]::after {
    transform: translateY(2px) rotate(-135deg);
  }

  &:hover {
    background: var(--surface-muted);
  }
`;
