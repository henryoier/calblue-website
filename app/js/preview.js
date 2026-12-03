// Trying the session screens before they are switched on for everyone.
//
// Opening the app once with ?preview=sessions turns the screens on in this browser, and
// ?preview=off (or the button on the banner) turns them off again. SESSIONS_ENABLED in
// app/config.js is the switch for everyone.
//
// Neither is access control. They only show or hide screens: the database decides what an
// account may read or do, whether or not a screen for it is shown.
// No imports: the command-line test runner loads this file on its own.
export const PREVIEW_KEY = "calblue.preview.sessions";

/** What the page address asks for: "on", "off" or null when it asks for nothing. */
export function previewRequest(search) {
  if (typeof search !== "string") return null;
  // Read by hand: the two words are plain text, and this also runs where no URL helper exists.
  const pair = search.replace(/^\?/, "").split("&").find((entry) => entry.startsWith("preview="));
  const value = pair ? pair.slice("preview=".length) : null;
  return value === "sessions" ? "on" : value === "off" ? "off" : null;
}

/** Applies what the address asks for to the browser's storage, and says whether the preview is on. */
export function sessionsPreview({ search = "", storage = null } = {}) {
  const request = previewRequest(search);
  if (request === "on") {
    // Without storage (private browsing) the preview still holds for this page load.
    try { storage?.setItem(PREVIEW_KEY, "on"); } catch { /* this page load only */ }
    return true;
  }
  if (request === "off") {
    try { storage?.removeItem(PREVIEW_KEY); } catch { /* nothing stored */ }
    return false;
  }
  try { return storage?.getItem(PREVIEW_KEY) === "on"; } catch { return false; }
}

/**
 * The preview for the real page: { on, end }. `end` forgets the preview and loads the app again
 * without it. Reading the page never throws; a browser that refuses storage simply has no preview.
 */
export function sessionsPreviewFromPage(page = globalThis) {
  let storage = null;
  try { storage = page.localStorage || null; } catch { storage = null; }
  let search = "";
  try { search = page.location?.search || ""; } catch { search = ""; }
  return {
    on: sessionsPreview({ search, storage }),
    end() {
      try { storage?.removeItem(PREVIEW_KEY); } catch { /* nothing stored */ }
      const { location } = page;
      // A changed address loads the page again by itself; an unchanged one needs the reload.
      if (location.search) location.replace(`${location.pathname}#/`);
      else { location.hash = "#/"; location.reload(); }
    },
  };
}
