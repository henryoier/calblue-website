// One album's page: its photos, and adding photos to it.
//
// A photographer opens an album from the Photos page, chooses photos, and the page uploads them:
// each is made ready in the browser (js/photo-files.js), given a number and two links by the
// database, and put straight into the club's media bucket (js/photo-upload.js). The page must
// stay open until the photos are added. The database decides who may add to which album.
// All wording here is new copy.
import { html, mount, toFragment } from "../js/dom.js";
import { createNotice } from "../js/notice.js";
import { GALLERY_LIMITS, galleryDayText, galleryPhotoPath } from "../js/gallery.js";
import { photoPrepare, photoSizeText } from "../js/photo-files.js";
import { createPhotoUploader, uploadPut } from "../js/photo-upload.js";
import { albumCountText } from "./albums.js";

function albumProblem(code) {
  switch (code) {
    case "stale_request": case "stopped": return "";
    case "access_denied": return "Only photographers and admins can open an album here.";
    case "conflict": return "This album is not there, or is somebody else's draft.";
    case "invalid": return "This is not the address of an album.";
    default: return "The album could not be loaded. Check your connection and reload.";
  }
}
// Why one file was not added.
function fileProblem(code) {
  switch (code) {
    case "not_a_photo": return "This is not a photo this browser can read. Use a JPEG or a PNG.";
    case "too_large": return "This photo is over 40 MB.";
    case "too_many_pixels": return "This picture is too large to convert here. Save it as a JPEG first.";
    case "cannot_convert": return "This picture could not be converted. Save it as a JPEG first.";
    case "link_refused": return "The storage refused this photo. Try again.";
    case "unconfirmed": return "We could not confirm that this photo was added. Check the album before trying again.";
    case "not_set_up": return "Uploading is not switched on.";
    case "full": return "This album has its 9,999 photos.";
    case "too_many": return "Too many photos are on their way. Wait, or clear the ones that never arrived.";
    case "access_denied": return "You may not add photos to this album.";
    case "conflict": return "This album changed, or is gone. Reload the page.";
    case "stopped": case "stale_request": return "Stopped.";
    default: return "The upload did not get through. Check your connection and try again.";
  }
}
// Why the whole queue stopped.
function haltProblem(code) {
  switch (code) {
    case "not_set_up": return "Uploading is not switched on. No photo was sent.";
    case "full": return "This album has its 9,999 photos. No more can be added.";
    case "too_many": return "Too many photos are on their way. Wait a moment and try again, or clear the ones that never arrived.";
    case "access_denied": return "You may not add photos to this album.";
    case "conflict": return "This album changed, or is gone. Reload the page.";
    case "stale_request": return "";
    default: return "We could not confirm what was added. The album is reloaded; check it before trying again.";
  }
}

/** What the page says when a round of uploads ends: [message, whether it is a problem]. */
export function albumUploadSummary(added, failed) {
  if (failed === 0) return added === 0 ? ["", false] : [`Photos added: ${added}.`, false];
  return added === 0 ? ["No photo was added: see the list.", true] : [`Photos added: ${added}. Not added: ${failed}, see the list.`, true];
}

/**
 * The page of the album with the id `album`. `service` is the album service; `mediaBase` is where
 * the photos are served from. `prepare` and `put` make a file ready and put a copy: the page's
 * tests hand in their own. Returns a function that stops the page.
 */
export function albumView(mainEl, { service, album: albumId, mediaBase = "", context = {}, prepare = photoPrepare, put = uploadPut } = {}) {
  mount(mainEl, html`
    <section class="app-sessions app-album" aria-labelledby="album-title">
      <p class="app-album-back"><a href="#/photos" data-album-back>Back to Photos</a></p>
      <header class="app-sessions-head"><h1 id="album-title" translate="no" data-album-title></h1></header>
      <p data-sessions-status role="status" aria-live="polite" tabindex="-1"></p>
      <div data-sessions-error class="app-error" role="alert" tabindex="-1" hidden></div>
      <div data-album-body aria-busy="true"></div>
    </section>
  `);
  const section = mainEl.querySelector(".app-album");
  const title = section.querySelector("[data-album-title]");
  const body = section.querySelector("[data-album-body]");
  const notice = createNotice(section.querySelector("[data-sessions-status]"), section.querySelector("[data-sessions-error]"));
  const say = notice.say;
  const available = ["photos", "reserve", "confirm"].every((name) => typeof service?.[name] === "function");
  const base = typeof mediaBase === "string" && /^https?:\/\/[^\s"'<>]+$/.test(mediaBase) ? mediaBase.replace(/\/+$/, "") : "";
  const controllers = new Set();
  let disposed = false;
  let generation = 0;
  let held = null;        // { album, uploading, photos, unfinished }
  let uploader = null;
  let queue = null;       // the uploader's last state
  let drawn = "";         // what the queue's list was last drawn from
  let clearing = false;
  let wasRunning = false;
  let reported = 0;       // how many added photos the page has already spoken of
  const current = () => !disposed && !context.signal?.aborted && mainEl.contains(section)
    && (typeof context.isCurrent !== "function" || context.isCurrent());
  const signal = () => { const controller = new AbortController(); controllers.add(controller); return controller.signal; };
  const busy = () => Boolean(queue?.running) || clearing;

  // ---- What is drawn ---------------------------------------------------------------------------
  const photoTile = (photo) => {
    const path = galleryPhotoPath(held.album.slug, photo.number, "thumb");
    return html`
      <li data-photo="${photo.number}" data-photo-mine="${photo.mine ? "yes" : "no"}">
        ${base && path ? html`<img src="${base}/${path}" alt="Photo ${photo.number}" loading="lazy" decoding="async">`
          : html`<span class="app-album-tile-none" aria-hidden="true"></span>`}
        <span class="app-album-number" translate="no">${photo.number}</span>
      </li>`;
  };
  function statusText(item) {
    if (item.status === "waiting") return "Waiting";
    if (item.status === "preparing") return "Getting ready…";
    if (item.status === "uploading") return `Uploading… ${Math.round(item.progress * 100)}%`;
    if (item.status === "done") return `Added as photo ${item.number}`;
    return fileProblem(item.problem);
  }
  const queueRow = (item) => html`
    <li data-upload="${item.key}" data-upload-state="${item.status}">
      <div class="app-album-file"><span class="app-album-file-name" translate="no">${item.name || "(no name)"}</span>
        <span class="app-muted" translate="no" data-upload-size>${photoSizeText(item.bytes)}</span></div>
      ${item.status === "uploading" ? html`<progress max="100" value="${Math.round(item.progress * 100)}" aria-hidden="true" data-upload-progress></progress>` : null}
      <p class="${item.status === "failed" ? "app-album-file-problem" : "app-muted"}" data-upload-status>${statusText(item)}</p>
      ${item.status === "failed" && !["stopped", "stale_request"].includes(item.problem) ? html`
        <div class="app-pickup-actions">
          ${["not_a_photo", "too_large", "too_many_pixels", "cannot_convert"].includes(item.problem) ? null
            : html`<button type="button" class="app-button" data-album-action="retry">Try again</button>`}
          <button type="button" class="app-button" data-album-action="remove">Remove</button>
        </div>` : item.status === "waiting" ? html`
        <div class="app-pickup-actions"><button type="button" class="app-button" data-album-action="remove">Remove</button></div>` : null}
    </li>`;

  function renderQueue() {
    const host = body.querySelector("[data-album-queue-host]");
    if (!host) return;
    const items = queue?.items || [];
    const signature = items.map((item) => `${item.key}:${item.status}:${item.problem}:${item.number}`).join("|") + `/${busy()}`;
    if (signature === drawn) {
      // Only the progress of files on their way changed: their bars and their words are updated in place.
      for (const item of items) {
        if (item.status !== "uploading") continue;
        const row = host.querySelector(`[data-upload="${item.key}"]`);
        const bar = row?.querySelector("[data-upload-progress]");
        if (bar) bar.value = Math.round(item.progress * 100);
        const words = row?.querySelector("[data-upload-status]");
        if (words) words.textContent = statusText(item);
      }
      return;
    }
    drawn = signature;
    const done = items.filter((item) => item.status === "done").length;
    const failed = items.filter((item) => item.status === "failed").length;
    mount(host, !items.length ? null : html`
      <h2 id="album-queue-title">Uploads</h2>
      <p data-album-queue-summary>${queue.running ? html`<strong>Uploading. Keep this page open until the photos are added.</strong>`
        : `${done} added${failed ? `, ${failed} not added` : ""}.`}</p>
      <ul class="app-album-queue" data-album-queue aria-labelledby="album-queue-title">${items.map(queueRow)}</ul>
      ${queue.running ? null : html`
        <div class="app-pickup-actions">
          ${items.some((item) => item.status === "failed" && !["not_a_photo", "too_large", "too_many_pixels", "cannot_convert", "stopped", "stale_request"]
            .includes(item.problem)) ? html`<button type="button" class="app-button" data-album-action="retry-all">Try again</button>` : null}
          ${done ? html`<button type="button" class="app-button" data-album-action="clear">Clear the list</button>` : null}
        </div>`}`);
    controls();
  }

  function controls() {
    const choose = body.querySelector('[data-album-action="choose"]');
    if (choose) choose.disabled = clearing || !available;
    const clear = body.querySelector('[data-album-action="give-up"]');
    if (clear) clear.disabled = busy() || !available;
    body.setAttribute("aria-busy", clearing ? "true" : "false");
  }

  function render() {
    if (!held) { mount(body, null); title.textContent = ""; return; }
    const about = held.album;
    title.textContent = about.title;
    mount(body, html`
      <p class="app-muted" data-album-facts><span data-album-day>${galleryDayText(about.playedOn)}</span>${about.competition
        ? html` <span class="app-albums-competition" translate="no" data-album-competition>${about.competition}</span>` : null}</p>
      <p data-album-standing data-album-state="${about.published ? "published" : "draft"}"><span class="app-albums-state" data-album-status>${about.published
        ? "Published" : "Draft"}</span> <span data-album-count>${albumCountText(about.photos)}</span></p>
      ${about.published ? null : html`<p class="app-muted" data-album-draft-note>Only its photographer and the admins see this album until it is published, on the Photos page.</p>`}
      <div class="app-album-add" data-album-add>
        ${held.uploading ? html`
          <button type="button" class="app-button app-pickup-primary" data-album-action="choose">Add photos</button>
          <input type="file" data-album-files multiple accept="image/jpeg,image/png" hidden aria-label="Choose photos">
          <p class="app-muted" data-album-add-note>JPEG or PNG, up to 40 MB each. A photo keeps its size. Where and when it was taken, and the camera's details, are left out.</p>`
          : html`<p class="app-muted" data-album-not-set-up>Uploading is not switched on yet.</p>`}
      </div>
      ${held.unfinished.length ? html`
        <div class="app-album-unfinished" data-album-unfinished>
          <p data-album-unfinished-count>${`Photos that were started here and never arrived: ${held.unfinished.length}.`}</p>
          <p>If you are not uploading in another window, clear them.</p>
          <button type="button" class="app-button" data-album-action="give-up">Clear them</button>
        </div>` : null}
      <div data-album-queue-host></div>
      <h2 id="album-photos-title">Photos</h2>
      ${held.photos.length ? html`<ul class="app-album-grid" data-album-photos aria-labelledby="album-photos-title">${held.photos.map(photoTile)}</ul>`
        : html`<p class="app-muted" data-album-none>No photos yet.</p>`}`);
    drawn = "";
    renderQueue();
    controls();
  }

  // ---- Reading the album -----------------------------------------------------------------------
  async function load(message = "", failed = false) {
    if (!current() || !available) return;
    const ticket = ++generation;
    if (!message) say("Loading…");
    try {
      const loaded = await service.photos(albumId, { signal: signal() });
      if (ticket !== generation || !current()) return;
      held = loaded;
      if (!uploader && held.uploading) {
        uploader = createPhotoUploader({ service, album: held.album, prepare, put, onChange: changed });
      }
      render();
      say(message, failed, Boolean(message));
    } catch (error) {
      if (ticket !== generation || !current()) return;
      // What was on the page stays when a reload fails: the photos are still the album's.
      if (!held) render();
      say(albumProblem(error?.code), true, Boolean(message));
    }
  }

  // ---- Uploading -------------------------------------------------------------------------------
  function changed(state, event) {
    if (!current()) return;
    queue = state;
    if (event.added?.length && held) {
      // The photos that arrived join the page at once, as the caller's own.
      const known = new Set(held.photos.map((photo) => photo.number));
      const last = held.photos.length ? held.photos[held.photos.length - 1].number : 0;
      const fresh = event.added.filter((number) => !known.has(number)).map((number) => ({ number, mine: true }));
      held = { ...held, album: state.album, photos: [...held.photos, ...fresh].sort((left, right) => left.number - right.number) };
      const grid = body.querySelector("[data-album-photos]");
      if (grid && fresh.every((photo) => photo.number > last)) {
        // They follow the photos that are there: only their tiles are drawn, so the others are not loaded again.
        grid.append(toFragment(html`${fresh.map(photoTile)}`));
        body.querySelector("[data-album-count]").textContent = albumCountText(held.album.photos);
        renderQueue();
      } else render();
    } else renderQueue();
    if (wasRunning && !state.running) {
      const failedNow = state.items.filter((item) => item.status === "failed" && !["stopped", "stale_request"].includes(item.problem)).length;
      if (state.halted) {
        // The database stopped the queue. Where the page may be out of date, the album is read again.
        const halt = haltProblem(state.halted);
        if (!halt) { /* the page was left */ } else if (["not_set_up", "full", "too_many", "access_denied"].includes(state.halted)) say(halt, true, true);
        else void load(halt, true);
      } else {
        const [message, problem] = albumUploadSummary(state.added - reported, failedNow);
        if (message) say(message, problem, true);
      }
      reported = state.added;
    }
    wasRunning = state.running;
  }

  function choose(files) {
    if (!uploader || !current() || clearing) return;
    const list = Array.from(files || []);
    if (!list.length) return;
    say("");
    uploader.add(list);
  }

  async function giveUp() {
    if (busy() || !held?.unfinished.length || !current()) return;
    clearing = true; controls();
    say("Clearing…");
    try {
      // Twenty numbers at a time, as the database takes them.
      const numbers = [...held.unfinished];
      for (let start = 0; start < numbers.length; start += GALLERY_LIMITS.batch) {
        await service.confirm(held.album, [], numbers.slice(start, start + GALLERY_LIMITS.batch), { signal: signal() });
        if (!current()) return;
      }
      clearing = false;
      await load("Cleared.");
    } catch (error) {
      if (!current()) return;
      clearing = false;
      // Somebody else may have cleared them, or they arrived after all: the album is read again.
      await load(error?.code === "stale_request" ? "" : "They could not be cleared. The album is reloaded; check it and try again.", true);
    }
  }

  section.addEventListener("click", (event) => {
    const button = event.target.closest("[data-album-action]");
    if (!button || !current() || !available) return;
    const action = button.dataset.albumAction;
    const key = Number(button.closest("[data-upload]")?.dataset.upload);
    if (action === "choose") body.querySelector("[data-album-files]")?.click();
    else if (action === "retry" && uploader) uploader.retry(key);
    else if (action === "retry-all" && uploader) uploader.retry();
    else if (action === "remove" && uploader) uploader.remove(key);
    else if (action === "clear" && uploader) uploader.clear();
    else if (action === "give-up") void giveUp();
  });
  section.addEventListener("change", (event) => {
    if (!event.target.matches("[data-album-files]")) return;
    choose(event.target.files);
    event.target.value = "";   // the same files can be chosen again
  });
  // Photos can be dropped onto the page from a desktop.
  section.addEventListener("dragover", (event) => { if (uploader && event.dataTransfer?.types?.includes("Files")) event.preventDefault(); });
  section.addEventListener("drop", (event) => {
    if (!uploader || !event.dataTransfer?.files?.length) return;
    event.preventDefault();
    choose(event.dataTransfer.files);
  });
  // Closing the window in the middle of an upload asks first.
  const leaving = (event) => { if (queue?.running) { event.preventDefault(); event.returnValue = ""; } };
  window.addEventListener("beforeunload", leaving);

  render();
  if (!available) say(albumProblem("load_failed"), true);
  else void load();
  return () => {
    disposed = true; notice.dispose(); generation += 1;
    window.removeEventListener("beforeunload", leaving);
    if (uploader) uploader.stop();
    for (const controller of controllers) controller.abort();
  };
}
