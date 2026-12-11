// The Photos page: where the signed-in account stands with the photographer role, and asking for
// it. For a photographer and for an admin it also holds the albums (views/albums.js). Uploading
// comes to this page with the next step.
// All wording here is new copy.
import { albumsPanel } from "./albums.js";
import { html, mount } from "../js/dom.js";
import { createNotice } from "../js/notice.js";
import { PHOTOGRAPHER_LIMITS, photographerDayText, photographerNote } from "../js/photographers.js";

function photosProblem(code) {
  switch (code) {
    case "stale_request": return "";
    case "access_denied": return "Sign in again to open this page.";
    case "invalid": return "The line for the admins can be up to 300 characters.";
    case "conflict": return "Your request could not be sent. This page now shows where you stand.";
    case "busy": return "Your request is already being sent. Wait for its result.";
    case "unconfirmed": return "We could not confirm that your request was sent. This page now shows where you stand; check it before asking again.";
    default: return "This page could not be loaded. Check your connection and reload.";
  }
}
const WHAT = "Photographers add photos to the club's galleries: they create albums and upload the photos of a game.";

export function photosView(mainEl, { service, gallery = null, mediaBase = "", context = {} } = {}) {
  mount(mainEl, html`
    <section class="app-sessions app-photos" aria-labelledby="photos-title">
      <header class="app-sessions-head"><h1 id="photos-title">Photos</h1></header>
      <p data-sessions-status role="status" aria-live="polite" tabindex="-1"></p>
      <div data-sessions-error class="app-error" role="alert" tabindex="-1" hidden></div>
      <div class="app-state" data-photos-standing aria-busy="true"></div>
      <div data-photos-albums></div>
    </section>
  `);
  const section = mainEl.querySelector(".app-photos");
  const standing = section.querySelector("[data-photos-standing]");
  const albumsHost = section.querySelector("[data-photos-albums]");
  let stopAlbums = null;
  const notice = createNotice(section.querySelector("[data-sessions-status]"), section.querySelector("[data-sessions-error]"));
  const say = notice.say;
  const available = ["status", "request"].every((name) => typeof service?.[name] === "function");
  const controllers = new Set();
  let disposed = false;
  let status = null;
  let busy = false;
  let generation = 0;
  const current = () => !disposed && !context.signal?.aborted && mainEl.contains(section)
    && (typeof context.isCurrent !== "function" || context.isCurrent());
  const signal = () => { const controller = new AbortController(); controllers.add(controller); return controller.signal; };

  function controls() {
    // The albums look after their own buttons.
    for (const control of standing.querySelectorAll("button, input")) control.disabled = busy || !available;
    standing.setAttribute("aria-busy", busy ? "true" : "false");
  }
  function render() {
    if (!status) mount(standing, null);
    else if (status.allowed) {
      // What photographers may do, an admin may do too, with or without the role.
      mount(standing, html`
        <p data-photos-state="${status.photographer ? "photographer" : "admin"}"><strong>${status.photographer
          ? "You are a photographer." : "As an admin you can do what photographers do."}</strong></p>
        <p>${WHAT}</p>
        <p class="app-muted" data-photos-soon>${gallery ? "Uploading photos is not on this page yet. It is being built."
          : "Creating albums and uploading are not on this page yet. They are being built."}</p>
        ${status.admin ? html`<p><a href="#/admin/photographers" data-photos-admin>Photographers: who asked, and who is one</a></p>` : null}`);
    } else if (status.request === "pending") {
      mount(standing, html`
        <p data-photos-state="pending"><strong>Your request is waiting for an admin.</strong></p>
        <p class="app-muted" data-photos-asked>Asked on ${photographerDayText(status.requestedAt)}</p>
        <p>You become a photographer as soon as an admin approves it. Open this page again to see the answer.</p>`);
    } else if (status.request === "declined") {
      mount(standing, html`
        <p data-photos-state="declined"><strong>Your request was not approved.</strong></p>
        <p>An admin can still make you a photographer. Talk to one if you think it should be different.</p>`);
    } else {
      mount(standing, html`
        <p data-photos-state="none">${WHAT}</p>
        <p>To become one, ask here. An admin answers your request.</p>
        <form data-photos-ask class="app-sessions-fields">
          <div class="app-sessions-field"><label for="photos-note">A line for the admins (optional)</label>
            <p id="photos-note-help" class="app-muted">For example who you are, or which games you photograph.</p>
            <input id="photos-note" name="note" type="text" autocomplete="off" maxlength="${PHOTOGRAPHER_LIMITS.note}" aria-describedby="photos-note-help"></div>
          <button type="submit" class="app-button app-pickup-primary">Ask to be a photographer</button>
        </form>`);
    }
    controls();
    // The albums are for whoever may do what photographers do. They are drawn once, and taken away with the right.
    const wanted = Boolean(status?.allowed && gallery);
    if (wanted && !stopAlbums) stopAlbums = albumsPanel(albumsHost, { service: gallery, say, context: { ...context, isCurrent: current }, mediaBase });
    else if (!wanted && stopAlbums) { stopAlbums(); stopAlbums = null; mount(albumsHost, null); }
  }
  async function load(message = "", failed = false) {
    if (!current() || !available) return;
    const ticket = ++generation;
    busy = true; controls();
    if (!message) say("Loading…");
    try {
      const loaded = await service.status({ signal: signal() });
      if (ticket !== generation || !current()) return;
      status = loaded; busy = false; render();
      say(message, failed, Boolean(message));
    } catch (error) {
      if (ticket !== generation || !current()) return;
      status = null; busy = false; render();
      say(photosProblem(error?.code), true);
    }
  }
  section.addEventListener("submit", (event) => {
    event.preventDefault();
    if (busy || !current() || !available || !event.target.matches("[data-photos-ask]")) return;
    const field = event.target.elements.namedItem("note");
    if (photographerNote(field.value) === null) {
      field.setAttribute("aria-invalid", "true");
      say(photosProblem("invalid"), true, true);
      return;
    }
    field.removeAttribute("aria-invalid");
    const ticket = ++generation;
    busy = true; controls();
    say("Sending your request…");
    service.request(field.value, { signal: signal() }).then((answer) => {
      if (ticket !== generation || !current()) return;
      status = answer; busy = false; render();
      say("Your request was sent.", false, true);
    }, (error) => {
      if (ticket !== generation || !current()) return;
      busy = false;
      // Refused because something changed, or not confirmed: what the page shows may be out of date.
      if (error?.code === "conflict" || error?.code === "unconfirmed") void load(photosProblem(error.code), true);
      else { controls(); say(photosProblem(error?.code), true, true); }
    });
  });
  if (!available) say(photosProblem("load_failed"), true);
  else void load();
  return () => {
    disposed = true; notice.dispose(); generation += 1;
    if (stopAlbums) stopAlbums();
    for (const controller of controllers) controller.abort();
  };
}
