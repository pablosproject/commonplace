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

export function shortId(id: string) {
  return id.replaceAll('"', "").slice(0, 8);
}

function enabled() {
  try {
    return window.localStorage.getItem(DEBUG_KEY) === "1";
  } catch {
    return false;
  }
}
