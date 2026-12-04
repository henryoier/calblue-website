// "Share" on a session's page: the text for a chat, with the address that opens the session.
// The text is shown so that it can be read before it is sent, and copied by hand where a browser
// lets no script copy (some browsers inside chat apps).
import { html, mount } from "../js/dom.js";

const COPIED = "Copied. Paste it into the chat.";
const NOT_COPIED = "This browser did not copy it. Press and hold the text, then choose Copy.";
const NOT_SENT = "The share menu did not open. Copy the text instead.";

/**
 * Draws into `root`.
 *   text()       the text to share now, in the language the page is shown in; "" when there is none
 *   link()       { title, url } for the phone's own share menu
 *   clipboard    navigator.clipboard, or nothing
 *   legacyCopy() the old way to copy what is selected; true when it worked
 *   send(data)   the phone's own share menu (navigator.share), or nothing where the browser has none
 * Returns { refresh(), dispose() }: refresh() after the session was loaded again.
 */
export function sessionShare(root, { text = () => "", link = () => null, clipboard = null, legacyCopy = null, send = null,
  isCurrent = () => true } = {}) {
  let open = false;
  let busy = false;
  let message = "";
  let problem = false;
  let ticket = 0;

  function draw() {
    const words = open ? text() : "";
    mount(root, html`<div class="app-share" data-share="${open ? "open" : "closed"}">
      <button type="button" class="app-button" data-share-action="toggle" aria-expanded="${open ? "true" : "false"}">${open ? "Close" : "Share"}</button>
      ${!open ? null : html`<div class="app-share-panel">
        <label for="session-share-text">Text for a chat</label>
        <textarea id="session-share-text" data-share-text readonly rows="3" spellcheck="false"></textarea>
        <div class="app-sessions-actions">
          <button type="button" class="app-button app-share-primary" data-share-action="copy">Copy the text</button>
          ${typeof send === "function" ? html`<button type="button" class="app-button" data-share-action="send">Share the link…</button>` : null}
        </div>
        <p data-share-status role="${problem ? "alert" : "status"}" class="${problem ? "app-error" : ""}" tabindex="-1">${message}</p>
      </div>`}
    </div>`);
    const area = root.querySelector("[data-share-text]");
    if (area) show(area, words);
    for (const button of root.querySelectorAll("button")) button.disabled = busy;
  }

  // The text is set as a value, never as markup, and the field is made as tall as the text: the
  // whole of it is read before it is sent, with nothing to scroll inside the field.
  function show(area, words) {
    area.value = words;
    area.style.height = "auto";
    if (area.scrollHeight > 0) area.style.height = `${area.scrollHeight + 2}px`;
  }

  function say(words, failed = false) {
    message = words; problem = failed;
    draw();
    root.querySelector("[data-share-status]")?.focus();
  }

  async function copy() {
    const area = root.querySelector("[data-share-text]");
    const words = area ? area.value : "";
    if (!words || busy) return;
    const mine = ++ticket;
    busy = true; draw();
    let copied = false;
    try {
      if (clipboard && typeof clipboard.writeText === "function") { await clipboard.writeText(words); copied = true; }
    } catch { copied = false; }
    if (mine !== ticket || !isCurrent()) return;
    busy = false; draw();
    const shown = root.querySelector("[data-share-text]");
    if (!copied && shown) {
      // Select the text: the old way copies a selection, and a person can copy it by hand.
      try {
        shown.focus(); shown.select(); shown.setSelectionRange(0, shown.value.length);
        copied = typeof legacyCopy === "function" && legacyCopy() === true;
      } catch { copied = false; }
    }
    if (copied) say(COPIED);
    else {
      message = NOT_COPIED; problem = true;
      const status = root.querySelector("[data-share-status]");
      // The text stays selected for the person's own Copy, so the page is not drawn again here.
      if (status) { status.textContent = message; status.setAttribute("role", "alert"); status.className = "app-error"; }
    }
  }

  async function hand() {
    const data = link();
    if (typeof send !== "function" || !data || busy) return;
    const mine = ++ticket;
    busy = true; draw();
    let failed = false;
    try { await send(data); } catch (error) { failed = error?.name !== "AbortError"; }   // closing the menu is not a failure
    if (mine !== ticket || !isCurrent()) return;
    busy = false;
    if (failed) say(NOT_SENT, true);
    else { message = ""; problem = false; draw(); }
  }

  function click(event) {
    const button = event.target.closest("button[data-share-action]");
    if (!button || button.disabled || !root.contains(button) || !isCurrent()) return;
    const action = button.dataset.shareAction;
    if (action === "toggle") {
      open = !open; message = ""; problem = false; ticket += 1; busy = false;
      draw();
      (open ? root.querySelector("[data-share-text]") : root.querySelector('[data-share-action="toggle"]'))?.focus();
    } else if (action === "copy") void copy();
    else if (action === "send") void hand();
  }

  root.addEventListener("click", click);
  draw();
  return {
    // The session was loaded again: an open panel shows the text as it now is.
    refresh() { if (open && !busy) { const area = root.querySelector("[data-share-text]"); if (area) show(area, text()); } },
    dispose() { ticket += 1; root.removeEventListener("click", click); root.replaceChildren(); },
  };
}
