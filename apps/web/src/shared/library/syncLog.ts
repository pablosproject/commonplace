export function syncLog(event: string, facts: Record<string, unknown> = {}) {
  if (!import.meta.env.DEV || import.meta.env.VITE_SYNC_LOG !== "1") {
    return;
  }

  console.debug(
    `[sync] ${event}`,
    JSON.stringify({ at: new Date().toISOString(), ...facts }),
  );
}
