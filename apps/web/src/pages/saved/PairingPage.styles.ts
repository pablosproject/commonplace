import { styled } from "@linaria/react";

export const PairingMain = styled.main`
  display: grid;
  align-content: center;
  width: min(528px, 100%);
  min-height: calc(100dvh - 56px);
  margin: 0 auto;
  padding: 32px 24px;
  && > svg {
    width: 48px;
    height: 48px;
  }
  h1 {
    margin: 24px 0 8px;
    font-size: clamp(28px, 6vw, 36px);
    font-weight: 700;
    letter-spacing: -0.03em;
    line-height: 1.15;
  }
  > p {
    margin: 0 0 16px;
  }
`;

export const Points = styled.ul`
  display: grid;
  gap: 16px;
  margin: 8px 0 20px;
  padding: 0;
  list-style: none;
  li {
    position: relative;
    padding-left: 28px;
  }
  li::before {
    content: "";
    position: absolute;
    top: 5px;
    left: 5px;
    width: 5px;
    height: 10px;
    border-right: 1.8px solid var(--accent);
    border-bottom: 1.8px solid var(--accent);
    transform: rotate(45deg);
  }
  p {
    margin: 2px 0 0;
    color: var(--muted);
    font-size: 14px;
  }
`;
