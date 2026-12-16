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
 * The text for a chat: the session's title, when and where, then an empty line, and "Sign up:"
 * with the address on a line of its own. The empty line sets the way to sign up apart from what
 * the session is: in a chat the three lines ran together. (The owner's feedback of 2026-12-15.)
 * It is there only between the two: a text without an address, or with nothing but one, has none.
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
  const about = [shareLine(title), where].filter(Boolean).join("\n");
  return [about, link ? `${say("Sign up:")} ${link}` : ""].filter(Boolean).join("\n\n");
}

// The tags a phone's share menu reads for a link's card, and which part of a session each carries.
const SHARE_CARD_TAGS = [['meta[property="og:title"]', "title"], ['meta[property="og:description"]', "description"],
  ['meta[name="description"]', "description"]];
const shareServed = new WeakMap();   // a document -> what its tags said when the page was served

/**
 * Puts a session's { title, description } into the card tags of the page that is open; with no
 * card, puts back what the page was served with. A phone's share menu reads these tags from the
 * open page, so a link shared from a session's page can carry that session's name. A reader that
 * fetches the address itself still sees the page as it is served.
 */
export function shareSetCard(doc, card) {
  if (!doc || typeof doc.querySelector !== "function") return;
  let served = shareServed.get(doc);
  if (!served) { served = new Map(); shareServed.set(doc, served); }
  for (const [selector, part] of SHARE_CARD_TAGS) {
    let tag = null;
    try { tag = doc.querySelector(selector); } catch { tag = null; }
    if (!tag) continue;
    if (!served.has(selector)) served.set(selector, tag.getAttribute("content") || "");
    tag.setAttribute("content", (card && shareLine(card[part])) || served.get(selector));
  }
}

/** "calbluefc.com": the site an address belongs to, for a line on the picture. "" when it is not a web address. */
export function shareHost(address) {
  const found = /^https?:\/\/([^/?#\s]+)/i.exec(typeof address === "string" ? address : "");
  return found ? found[1].toLowerCase() : "";
}

// A PNG's data address as a file, for a phone's share menu.
function sharePictureFile(page, dataUrl, name) {
  const binary = page.atob(dataUrl.slice(dataUrl.indexOf(",") + 1));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new page.File([bytes], name, { type: "image/png" });
}

/**
 * What the Share button needs from the browser, read from the page that is open. Each part may be
 * missing: a browser with no clipboard for scripts, no share menu of its own, or a page where the
 * language script did not load. `page` is the window. `poster(document, details)` makes the
 * session's picture (views/session-poster.js); without it there is no picture.
 */
export function shareToolsFromPage(page = globalThis, { poster = null } = {}) {
  const lang = page?.CalBlueLang;   // i18n/lang.js
  const browser = page?.navigator;
  // Whether the phone's share menu takes a picture is asked with a small file of the same kind.
  let takesPictures = false;
  try {
    takesPictures = typeof browser?.share === "function" && typeof browser.canShare === "function"
      && typeof page.File === "function" && typeof page.atob === "function"
      && browser.canShare({ files: [new page.File([new Uint8Array(1)], "calblue-session.png", { type: "image/png" })] }) === true;
  } catch { takesPictures = false; }
  return {
    picture: typeof poster === "function" && page?.document ? (details) => poster(page.document, details) : null,
    sendPicture: takesPictures
      ? (dataUrl) => browser.share({ files: [sharePictureFile(page, dataUrl, "calblue-session.png")] }) : null,
    // The browser inside WeChat saves no file from a link; there the picture is pressed and held.
    download: !/MicroMessenger/i.test(typeof browser?.userAgent === "string" ? browser.userAgent : ""),
    address: (hash) => shareAddress(page?.location?.href, hash, typeof lang?.current === "function" ? lang.current() : "en"),
    translate: (text) => (typeof lang?.t === "function" ? lang.t(text) : text),
    clipboard: browser?.clipboard && typeof browser.clipboard.writeText === "function" ? browser.clipboard : null,
    legacyCopy: () => {
      try { return page.document.execCommand("copy") === true; } catch { return false; }
    },
    send: typeof browser?.share === "function" ? (data) => browser.share(data) : null,
    setCard: (card) => shareSetCard(page?.document, card),
    // The same form as every page's title (js/router.js), so that the language script reads it the same way.
    setTitle: (text) => { if (page?.document && text) page.document.title = `${text} — CalBlue members`; },
  };
}
