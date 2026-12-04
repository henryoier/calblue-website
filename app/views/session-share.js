// "Share" on a session's page: the text for a chat with the address that opens the session, and a
// picture with a code to scan. The text is shown so that it can be read before it is sent, and
// copied by hand where a browser lets no script copy (some browsers inside chat apps). The picture
// is made in this browser and shown, so that it can be pressed and held to send or save it.
import { html, mount } from "../js/dom.js";

const COPIED = "Copied. Paste it into the chat.";
const NOT_COPIED = "This browser did not copy it. Press and hold the text, then choose Copy.";
const NOT_SENT = "The share menu did not open. Copy the text instead.";
const MAKING = "Making the picture…";
const NO_PICTURE = "This browser could not make the picture. Copy the text instead.";
const PICTURE_NOT_SENT = "The share menu did not open. Press and hold the picture instead.";
const PNG = "data:image/png;base64,";

/**
 * Draws into `root`.
 *   text()            the text to share now, in the language the page is shown in; "" when there is none
 *   link()            { title, url } for the phone's own share menu
 *   clipboard         navigator.clipboard, or nothing
 *   legacyCopy()      the old way to copy what is selected; true when it worked
 *   send(data)        the phone's own share menu (navigator.share), or nothing where the browser has none
 *   picture()         makes the picture: { dataUrl, width, height } with a PNG data address, or null
 *   sendPicture(url)  hands the picture to the phone's share menu, where it takes files
 *   download          false where the browser saves no file from a link (inside WeChat)
 * Returns { refresh(), dispose() }: refresh() after the session was loaded again.
 */
export function sessionShare(root, { text = () => "", link = () => null, clipboard = null, legacyCopy = null, send = null,
  picture = null, sendPicture = null, download = true, isCurrent = () => true } = {}) {
  let open = false;
  let busy = false;
  let message = "";
  let problem = false;
  let ticket = 0;
  let shot = null;   // the picture, once it is made: { dataUrl, width, height }

  function draw() {
    const words = open ? text() : "";
    mount(root, html`<div class="app-share" data-share="${open ? "open" : "closed"}">
      <button type="button" class="app-button" data-share-action="toggle" aria-expanded="${open ? "true" : "false"}">${open ? "Close" : "Share"}</button>
      ${!open ? null : html`<div class="app-share-panel">
        <label for="session-share-text">Text for a chat</label>
        <textarea id="session-share-text" data-share-text readonly rows="3" spellcheck="false"></textarea>
        <div class="app-sessions-actions">
          <button type="button" class="app-button app-share-primary" data-share-action="copy">Copy the text</button>
          ${typeof picture === "function" && !shot ? html`<button type="button" class="app-button" data-share-action="picture">Make a picture</button>` : null}
          ${typeof send === "function" ? html`<button type="button" class="app-button" data-share-action="send">Share the link…</button>` : null}
        </div>
        <p data-share-status role="${problem ? "alert" : "status"}" class="${problem ? "app-error" : ""}" tabindex="-1">${message}</p>
        ${!shot ? null : html`<div class="app-share-picture" data-share-picture-box>
          <img data-share-picture alt="A picture of this session, with a code to scan" width="${shot.width}" height="${shot.height}">
          <p data-share-picture-hint tabindex="-1">Press and hold the picture to send it or save it.</p>
          ${!download && typeof sendPicture !== "function" ? null : html`<div class="app-sessions-actions">
            ${download ? html`<a class="app-button" data-share-download download="calblue-session.png">Save the picture</a>` : null}
            ${typeof sendPicture === "function" ? html`<button type="button" class="app-button" data-share-action="send-picture">Share the picture…</button>` : null}
          </div>`}
        </div>`}
      </div>`}
    </div>`);
    const area = root.querySelector("[data-share-text]");
    if (area) show(area, words);
    const image = root.querySelector("[data-share-picture]");
    if (image && shot) {
      // Addresses are set here, never through the markup: only a PNG made by this page gets this far.
      image.src = shot.dataUrl;
      const save = root.querySelector("[data-share-download]");
      if (save) save.href = shot.dataUrl;
    }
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

  // Runs one thing that waits for the browser; `after(failed)` is called if this page is still the one shown.
  async function wait(work, after) {
    const mine = ++ticket;
    busy = true; draw();
    let result = null;
    let failed = false;
    let closed = false;
    try { result = await work(); } catch (error) { failed = true; closed = error?.name === "AbortError"; }
    if (mine !== ticket || !isCurrent()) return;
    busy = false;
    after(result, failed, closed);
  }

  function hand() {
    const data = link();
    if (typeof send !== "function" || !data || busy) return;
    // Closing the phone's menu is not a failure.
    void wait(() => send(data), (_result, failed, closed) => {
      if (failed && !closed) say(NOT_SENT, true);
      else { message = ""; problem = false; draw(); }
    });
  }

  function make() {
    if (typeof picture !== "function" || busy) return;
    message = MAKING; problem = false;
    void wait(() => picture(), (made, failed) => {
      if (!failed && made && typeof made.dataUrl === "string" && made.dataUrl.startsWith(PNG) && made.width > 0 && made.height > 0) {
        shot = { dataUrl: made.dataUrl, width: made.width, height: made.height };
        message = ""; problem = false;
        draw();
        root.querySelector("[data-share-picture-hint]")?.focus();
      } else say(NO_PICTURE, true);
    });
  }

  function handPicture() {
    if (typeof sendPicture !== "function" || !shot || busy) return;
    void wait(() => sendPicture(shot.dataUrl), (_result, failed, closed) => {
      if (failed && !closed) say(PICTURE_NOT_SENT, true);
      else { message = ""; problem = false; draw(); }
    });
  }

  function click(event) {
    const button = event.target.closest("button[data-share-action]");
    if (!button || button.disabled || !root.contains(button) || !isCurrent()) return;
    const action = button.dataset.shareAction;
    if (action === "toggle") {
      open = !open; message = ""; problem = false; ticket += 1; busy = false; shot = null;
      draw();
      (open ? root.querySelector("[data-share-text]") : root.querySelector('[data-share-action="toggle"]'))?.focus();
    } else if (action === "copy") void copy();
    else if (action === "send") hand();
    else if (action === "picture") make();
    else if (action === "send-picture") handPicture();
  }

  root.addEventListener("click", click);
  draw();
  return {
    // The session was loaded again: an open panel shows the text as it now is. A picture of the
    // session as it was is taken away.
    refresh() {
      if (!open || busy) return;
      const area = root.querySelector("[data-share-text]");
      if (!area) return;
      const words = text();
      if (shot && area.value !== words) { shot = null; draw(); }
      else show(area, words);
    },
    dispose() { ticket += 1; shot = null; root.removeEventListener("click", click); root.replaceChildren(); },
  };
}
