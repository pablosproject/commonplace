import { styled } from "@linaria/react";

export const PageTitle = styled.h1`
  margin: 16px 0 32px;
  font-size: 28px;
  font-weight: 600;
  letter-spacing: -0.02em;
`;

export const StatusCard = styled.section`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 16px;
  margin-bottom: 14px;
  padding: 20px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface);
  > div:first-of-type {
    flex: 1 1 220px;
  }
  h2,
  p {
    margin: 0;
  }
  h2 {
    font-size: 16px;
    font-weight: 600;
  }
  p {
    color: var(--muted);
    font-size: 13px;
  }
`;

export const AddDevice = styled.section`
  margin-top: 32px;
  h2 {
    margin: 0 0 12px;
    font-size: 17px;
    font-weight: 600;
  }
`;

export const PairingDetails = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 24px;
  margin-bottom: 14px;
  img {
    align-self: flex-start;
    width: 176px;
    height: 176px;
    border: 1px solid var(--border);
    border-radius: 10px;
    image-rendering: pixelated;
  }
  > div {
    display: grid;
    flex: 1 1 280px;
    align-content: start;
    gap: 14px;
    min-width: 0;
  }
  p {
    margin: 0;
  }
`;

export const PairingField = styled.label`
  display: grid;
  gap: 6px;
  color: var(--muted);
  font-size: 13px;
  input {
    width: 100%;
    padding: 9px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--surface);
    color: var(--text);
    font-family: var(--font-mono);
  }
`;
