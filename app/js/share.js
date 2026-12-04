// What a session's page gives to a chat: a few lines of text, and the address that opens the
// session. Pure text; the screen (views/session-share.js) decides how it leaves the browser.

const SHARE_LANGUAGES = ["en", "zh"];

/**
 * The address that opens `hash` of the app, in a language. Only the app's own page, the language
 * and the place in the app travel: whatever else the sharer's address carried (a sign-in
 * callback, an old preview) stays behind. "" when `page` is not a web address.
 */
export function shareAddress(page, hash, language) {
  const found = /^(https?:\/\/[^/?#\s]+)(\/[^?#\s]*)?/i.exec(typeof page === "string" ? page : "");
  if (!found) return "";
  const place = typeof hash === "string" && /^#\/[^\s]*$/.test(hash) ? hash : "#/";
  return `${found[1]}${found[2] || "/"}?lang=${SHARE_LANGUAGES.includes(language) ? language : "en"}${place}`;
}

// One line: what an organiser typed cannot add lines to the message or reshape it.
const shareLine = (value) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");

/** "Thursday pickup · Thu, Dec 10, 7:00 PM PST": what the session is called and when it is. */
export function shareTitle({ title, when } = {}) {
  return [shareLine(title), shareLine(when)].filter(Boolean).join(" · ");
}

/**
 * The text for a chat: the session's title, when and where, and the address on a line of its own.
 * `translate` puts a piece of the app's own wording into the language the page is shown in
 * (window.CalBlueLang.t). What an organiser typed stays as written.
 */
export function shareText({ title, when, place, address } = {}, translate = (text) => text) {
  const say = (text) => {
    try {
      const said = translate(text);
      return typeof said === "string" && said.trim() ? shareLine(said) : text;
    } catch { return text; }
  };
  const where = [shareLine(when), shareLine(place)].filter(Boolean).map(say).join(" · ");
  const link = shareLine(address);
  return [shareLine(title), where, link ? `${say("Sign up:")} ${link}` : ""].filter(Boolean).join("\n");
}

/**
 * What the Share button needs from the browser, read from the page that is open. Each part may be
 * missing: a browser with no clipboard for scripts, no share menu of its own, or a page where the
 * language script did not load. `page` is the window.
 */
export function shareToolsFromPage(page = globalThis) {
  const lang = page?.CalBlueLang;   // i18n/lang.js
  const browser = page?.navigator;
  return {
    address: (hash) => shareAddress(page?.location?.href, hash, typeof lang?.current === "function" ? lang.current() : "en"),
    translate: (text) => (typeof lang?.t === "function" ? lang.t(text) : text),
    clipboard: browser?.clipboard && typeof browser.clipboard.writeText === "function" ? browser.clipboard : null,
    legacyCopy: () => {
      try { return page.document.execCommand("copy") === true; } catch { return false; }
    },
    send: typeof browser?.share === "function" ? (data) => browser.share(data) : null,
    // The same form as every page's title (js/router.js), so that the language script reads it the same way.
    setTitle: (text) => { if (page?.document && text) page.document.title = `${text} — CalBlue members`; },
  };
}
