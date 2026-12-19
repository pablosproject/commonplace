const DEBUG_KEY = "commonplace.debug.sync";

export function syncLog(event: string, facts: Record<string, unknown> = {}) {
  if (!enabled()) {
    return;
  }

  console.debug(
    `[sync] ${event}`,
    JSON.stringify({ at: new Date().toISOString(), ...facts }),
  );
}

function enabled() {
  if (import.meta.env.VITE_SYNC_LOG === "1") {
    return true;
  }

  try {
    return window.localStorage.getItem(DEBUG_KEY) === "1";
  } catch {
    return false;
  }
}
