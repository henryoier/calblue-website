// One album's page: its photos, adding photos to it, removing photos, and choosing its cover.
//
// A photographer opens an album from the Photos page, chooses photos, and the page uploads them:
// each is made ready in the browser (js/photo-files.js), given a number and two links by the
// database, and put straight into the club's media bucket (js/photo-upload.js). The page must
// stay open until the photos are added. The database decides who may add to which album.
//
// Or the photographer pastes the link of a shared Google Drive folder. Then the page only asks:
// an importer outside the browser puts the folder's photos into the album, and the page may be
// closed. While it is open it reads every fifteen seconds how the import stands.
// All wording here is new copy.
import { html, mount, toFragment } from "../js/dom.js";
import { createNotice } from "../js/notice.js";
import { GALLERY_LIMITS, galleryDayText, galleryFolder, galleryPhotoPath } from "../js/gallery.js";
import { photoPrepare, photoSizeText } from "../js/photo-files.js";
import { createPhotoUploader, removeAlbumPhotos, uploadDelete, uploadPut } from "../js/photo-upload.js";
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
// Why photos were not removed, or not all of them.
function removalProblem(code) {
  switch (code) {
    case "stale_request": case "stopped": return "";
    case "last_photo": return "A published album keeps at least one photo. Take the album down first, on the Photos page.";
    case "access_denied": return "You may not remove these photos. The album is reloaded.";
    case "conflict": return "These photos changed, or are gone. The album is reloaded.";
    case "not_set_up": return "Removing photos is not switched on.";
    case "busy": return "A change is already in progress. Wait for its result.";
    default: return "We could not confirm the removal. The album is reloaded; check it before trying again.";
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

// What is wrong with the link in the field.
function linkProblem(code) {
  switch (code) {
    case "empty": return "Paste the link of a Google Drive folder.";
    case "a_file": return "That is a link to one file. Paste the link of the folder that holds the photos.";
    default: return "That is not a link to a Google Drive folder. In Google Drive, open the folder, choose Share, then Copy link.";
  }
}
// Why an import was not asked for, or not stopped.
function importProblem(code) {
  switch (code) {
    case "stale_request": return "";
    case "import_busy": return "This album already has an import under way.";
    case "too_many_imports": return "You have three imports under way. Wait for one to end.";
    case "not_set_up": return "Importing is not switched on.";
    case "access_denied": return "You may not add photos to this album.";
    case "conflict": return "This album changed, or is gone. Reload the page.";
    case "invalid": return linkProblem("not_a_folder_link");
    case "busy": return "A change is already in progress. Wait for its result.";
    default: return "We could not confirm that. Check below how the import stands before trying again.";
  }
}
// Why an import failed.
function importFailure(code) {
  switch (code) {
    case "folder_not_shared":
      return "Import from Google Drive: the folder could not be opened. In Google Drive, share it with “Anyone with the link”, then import again.";
    case "not_a_folder": return "Import from Google Drive: that link is not a folder. Paste the link of the folder that holds the photos.";
    case "drive_refused": case "drive_unreachable": return "Import from Google Drive: Google Drive did not answer. Import again in a few minutes.";
    case "not_allowed": return "Import from Google Drive: stopped, because you may no longer add photos to this album.";
    case "album_full": return "Import from Google Drive: stopped, because the album has its 9,999 photos.";
    case "too_many_uploads": return "Import from Google Drive: stopped, because too many photos were on their way. Import again when your uploads are done.";
    case "storage_missing": return "Import from Google Drive: stopped, because uploading is switched off.";
    default: return "Import from Google Drive: it failed. Import again.";
  }
}
// Why one file of the folder was not added.
function importSkip(code) {
  switch (code) {
    case "a_folder": return "a folder: what is inside a folder is not imported";
    case "not_a_photo": return "not a photo";
    case "too_large": return "over 40 MB";
    case "too_many_pixels": case "cannot_convert": return "could not be converted";
    case "cannot_read": return "could not be read";
    case "cannot_store": return "could not be stored";
    default: return "not added";
  }
}

/**
 * How an import from a shared folder stands, in sentences: the first says where it is, the others
 * add what was counted. `one` is an import as the album service reads it.
 */
export function albumImportLines(one) {
  if (one.status === "queued") return ["Import from Google Drive: waiting to start. It usually starts within 10 minutes."];
  if (one.status === "running") {
    return [one.found === null ? "Import from Google Drive: reading the folder."
      : `Import from Google Drive: ${one.added} of ${Math.max(one.found - one.already, one.added)} added so far.`];
  }
  const lines = [];
  if (one.status === "done") {
    if (one.added > 0) lines.push(`Import from Google Drive: done. Photos added: ${one.added}.`);
    else if (one.found === 0) lines.push("Import from Google Drive: the folder is empty.");
    else if (one.already > 0 && one.skipped === 0) lines.push("Import from Google Drive: nothing new. The album already has the folder's photos.");
    else lines.push("Import from Google Drive: no photo was added.");
    if (one.added > 0 && one.already > 0) lines.push(`Already in the album: ${one.already}.`);
  } else {
    lines.push(one.status === "stopped" ? "Import from Google Drive: stopped." : importFailure(one.problem));
    if (one.added > 0) lines.push(`Photos added before that: ${one.added}.`);
  }
  if (one.skipped > 0) lines.push(`Not added: ${one.skipped}.`);
  return lines;
}

/** What the page says when a round of uploads ends: [message, whether it is a problem]. */
export function albumUploadSummary(added, failed) {
  if (failed === 0) return added === 0 ? ["", false] : [`Photos added: ${added}.`, false];
  return added === 0 ? ["No photo was added: see the list.", true] : [`Photos added: ${added}. Not added: ${failed}, see the list.`, true];
}

/**
 * The page of the album with the id `album`. `service` is the album service; `mediaBase` is where
 * the photos are served from. `prepare`, `put` and `remove` make a file ready, put a copy and
 * delete a file; `wait(run, milliseconds)` runs something later and answers a function that
 * calls it off; `now()` is the moment: the page's tests hand in their own. Returns a function
 * that stops the page.
 */
export function albumView(mainEl, { service, album: albumId, mediaBase = "", context = {}, prepare = photoPrepare, put = uploadPut,
  remove = uploadDelete, wait = (run, milliseconds) => { const timer = setTimeout(run, milliseconds); return () => clearTimeout(timer); },
  now = () => Date.now() } = {}) {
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
  const removes = ["removePhotos", "forgetPhotos"].every((name) => typeof service?.[name] === "function");
  const covers = typeof service?.save === "function";
  const importing = ["imports", "requestImport", "stopImport"].every((name) => typeof service?.[name] === "function");
  const base = typeof mediaBase === "string" && /^https?:\/\/[^\s"'<>]+$/.test(mediaBase) ? mediaBase.replace(/\/+$/, "") : "";
  const controllers = new Set();
  let disposed = false;
  let generation = 0;
  let held = null;        // { album, uploading, photos, unfinished, removing }
  const picked = new Set();   // the numbers of the photos that are selected
  let asking = false;     // the question before a removal is on the page
  let working = false;    // a removal, or a change of cover, is under way
  let uploader = null;
  let queue = null;       // the uploader's last state
  let drawn = "";         // what the queue's list was last drawn from
  let clearing = false;
  let wasRunning = false;
  let reported = 0;       // how many added photos the page has already spoken of
  let imports = null;     // the album's imports from shared folders as last read: { importing, imports }
  let importRound = 0;
  let linkText = "";      // what is typed into the field for a folder's link
  let linkError = "";     // what is wrong with it
  let seenImport = null;  // the import, and how many photos it had added, that the photos on the page reflect
  let activeImport = "";  // the import the page last saw waiting or at work
  let callOff = null;     // calls off the next look at the import
  const current = () => !disposed && !context.signal?.aborted && mainEl.contains(section)
    && (typeof context.isCurrent !== "function" || context.isCurrent());
  const signal = () => { const controller = new AbortController(); controllers.add(controller); return controller.signal; };
  const busy = () => Boolean(queue?.running) || clearing || working;
  // A photo can be selected when something can be done with it: removed, or made the cover.
  const pickable = (photo) => (removes && photo.removable) || (covers && held.album.canEdit);

  // ---- What is drawn ---------------------------------------------------------------------------
  const photoTile = (photo) => {
    const path = galleryPhotoPath(held.album.slug, photo.number, "thumb");
    const picture = base && path ? html`<img src="${base}/${path}" alt="Photo ${photo.number}" loading="lazy" decoding="async">`
      : html`<span class="app-album-tile-none" aria-hidden="true"></span>`;
    return html`
      <li data-photo="${photo.number}" data-photo-mine="${photo.mine ? "yes" : "no"}" data-photo-picked="${picked.has(photo.number) ? "yes" : "no"}">
        ${pickable(photo) ? html`<button type="button" class="app-album-tile" data-album-action="pick" aria-label="Photo ${photo.number}"
          aria-pressed="${picked.has(photo.number) ? "true" : "false"}">${picture}</button>` : picture}
        <span class="app-album-number" translate="no">${photo.number}</span>
        ${held.album.cover === photo.number ? html`<span class="app-album-cover-mark" data-photo-cover>Cover</span>` : null}
      </li>`;
  };
  // What can be done with the photos that are selected: shown between the heading and the photos.
  function renderSelection() {
    const host = body.querySelector("[data-album-selection-host]");
    if (!host) return;
    const chosen = held.photos.filter((photo) => picked.has(photo.number));
    for (const tile of body.querySelectorAll("[data-album-photos] [data-photo]")) {
      const on = picked.has(Number(tile.dataset.photo));
      tile.dataset.photoPicked = on ? "yes" : "no";
      tile.querySelector('[data-album-action="pick"]')?.setAttribute("aria-pressed", on ? "true" : "false");
    }
    if (!chosen.length) { asking = false; mount(host, null); return; }
    const one = chosen.length === 1 ? chosen[0] : null;
    const removable = removes && chosen.every((photo) => photo.removable);
    mount(host, html`
      <div class="app-album-selection" data-album-selection role="group" aria-label="Selected photos">
        <p data-album-selected>${`Selected: ${chosen.length}`}</p>
        ${asking ? html`
          <div class="app-albums-confirm" data-album-confirm="remove">
            <p>Remove the selected photos? They are deleted from the gallery and cannot be brought back.</p>
            <div class="app-pickup-actions">
              <button type="button" class="app-button app-pickup-primary" data-album-action="take-out-yes">Remove</button>
              <button type="button" class="app-button" data-album-action="take-out-no">Cancel</button>
            </div>
          </div>` : html`
          ${removable ? null : html`<p class="app-muted" data-album-not-removable>A photo is removed by whoever uploaded it, or by an admin.</p>`}
          <div class="app-pickup-actions">
            ${one && covers && held.album.canEdit && held.album.cover !== one.number
              ? html`<button type="button" class="app-button" data-album-action="cover">Use as cover</button>` : null}
            ${removable ? html`<button type="button" class="app-button" data-album-action="take-out">Remove</button>` : null}
            <button type="button" class="app-button" data-album-action="unpick">Clear selection</button>
          </div>`}
      </div>`);
    controls();
  }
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

  // ---- Importing from a shared Google Drive folder ----------------------------------------------
  const IMPORT_LOOK = 15000;             // how often the page reads how an import stands
  const IMPORT_SHOWN = 7 * 86400000;     // how long an import that is over stays on the page
  const importActive = (one) => Boolean(one) && (one.status === "queued" || one.status === "running");

  function renderImport() {
    const host = body.querySelector("[data-album-drive-host]");
    if (!host) return;
    const one = imports?.imports[0] || null;
    const active = importActive(one);
    const shown = active || (one && now() - Date.parse(one.finishedAt) < IMPORT_SHOWN);
    const offered = Boolean(held?.uploading && imports?.importing) && !active;
    const typing = document.activeElement === host.querySelector("[data-album-drive-link]");
    mount(host, !offered && !shown ? null : html`
      ${offered ? html`
        <form class="app-album-drive" data-album-drive-form novalidate>
          <label for="album-drive-link">Or add photos from a Google Drive folder</label>
          <p class="app-muted" id="album-drive-help">Share the folder with “Anyone with the link” and paste its link. The photos are added in the background, usually within 10 minutes: you can close this page. Photos in folders inside it are not imported.</p>
          <input id="album-drive-link" name="link" type="url" inputmode="url" autocomplete="off" autocapitalize="none" spellcheck="false" translate="no"
            maxlength="2000" aria-describedby="album-drive-help" data-album-drive-link>
          ${linkError ? html`<p class="app-album-file-problem" id="album-drive-error" data-album-drive-error>${linkError}</p>` : null}
          <div class="app-pickup-actions"><button type="submit" class="app-button" data-album-action="drive">Import</button></div>
        </form>` : null}
      ${shown ? html`
        <div class="app-album-drive-card" data-album-drive-state="${one.status}">
          ${albumImportLines(one).map((line) => html`<p data-album-drive-line>${line}</p>`)}
          ${one.notes.length ? html`
            <ul data-album-drive-notes>${one.notes.map((note) => html`<li><span translate="no">${note.name}</span><span class="app-muted">${importSkip(note.reason)}</span></li>`)}</ul>` : null}
          ${one.skipped > one.notes.length && one.notes.length ? html`<p class="app-muted" data-album-drive-more>${`And ${one.skipped - one.notes.length} more.`}</p>` : null}
          ${active ? html`
            <div class="app-pickup-actions">
              <button type="button" class="app-button" data-album-action="drive-refresh">Refresh</button>
              ${one.canStop ? html`<button type="button" class="app-button" data-album-action="drive-stop">Stop the import</button>` : null}
            </div>` : null}
        </div>` : null}`);
    const field = host.querySelector("[data-album-drive-link]");
    if (field) {
      field.value = linkText;
      if (linkError) { field.setAttribute("aria-invalid", "true"); field.setAttribute("aria-describedby", "album-drive-help album-drive-error"); }
      if (typing) field.focus();
    }
  }

  function lookLater() {
    if (callOff) callOff();
    callOff = wait(() => { callOff = null; void readImports(); }, IMPORT_LOOK);
  }

  // After the imports were read: the page shows them; photos that an import added join the page;
  // and while an import waits or is at work, the page looks again later.
  function afterImports() {
    if (callOff) { callOff(); callOff = null; }
    renderImport();
    controls();
    const one = imports?.imports[0];
    // An import that ended while the page watched it: the page says how.
    // The keyboard stays where it is: this is news from the background, not the answer to a press.
    if (one && one.id === activeImport && !importActive(one)) say(albumImportLines(one)[0], one.status === "failed");
    activeImport = importActive(one) ? one.id : "";
    if (!one) return;
    const key = `${one.id}:${one.added}`;
    if (seenImport === null) seenImport = key;      // the photos were read a moment before
    else if (key !== seenImport) {
      // The album is read again when nothing else is under way on the page.
      if (busy()) { lookLater(); return; }
      seenImport = key;
      void load("", false, true);
    }
    if (importActive(one)) lookLater();
  }

  async function readImports() {
    if (!importing || !current()) return;
    if (callOff) { callOff(); callOff = null; }
    const round = ++importRound;
    try {
      const read = await service.imports(albumId, { signal: signal() });
      if (round !== importRound || !current()) return;
      imports = read;
    } catch {
      // What was read before stays on the page. A database from before importing offers none.
      if (round !== importRound || !current()) return;
    }
    afterImports();
  }

  async function askImport() {
    if (busy() || !importing || !imports?.importing || importActive(imports.imports[0]) || !current()) return;
    const folder = galleryFolder(linkText);
    if (folder.problem) {
      linkError = linkProblem(folder.problem);
      renderImport();
      body.querySelector("[data-album-drive-link]")?.focus();
      return;
    }
    working = true; linkError = ""; importRound += 1; renderImport(); controls();
    say("Asking for the import…");
    try {
      const read = await service.requestImport(albumId, folder, { signal: signal() });
      if (!current()) return;
      working = false; imports = read; linkText = "";
      seenImport = `${read.imports[0].id}:${read.imports[0].added}`;
      afterImports();
      say("The import was asked for. The photos arrive in the background.", false, true);
      body.querySelector('[data-album-action="drive-refresh"]')?.focus();
    } catch (error) {
      if (!current()) return;
      working = false; controls();
      const told = importProblem(error?.code);
      if (!told) return;
      // Where the page may be out of date, how the imports stand is read again.
      if (["import_busy", "conflict", "unconfirmed", "load_failed"].includes(error?.code)) await readImports();
      if (current()) say(told, true, true);
    }
  }

  async function stopImport() {
    const one = imports?.imports[0];
    if (busy() || !importing || !importActive(one) || !one.canStop || !current()) return;
    working = true; importRound += 1; controls();
    say("Stopping…");
    try {
      const read = await service.stopImport(one.id, { signal: signal() });
      if (!current()) return;
      working = false; imports = read;
      afterImports();
      say(read.imports.find((item) => item.id === one.id)?.status === "stopped" ? "The import was stopped." : "The import had already ended.", false, true);
    } catch (error) {
      if (!current()) return;
      working = false; controls();
      const told = importProblem(error?.code);
      if (!told) return;
      await readImports();
      if (current()) say(told, true, true);
    }
  }

  function controls() {
    const choose = body.querySelector('[data-album-action="choose"]');
    if (choose) choose.disabled = clearing || working || !available;
    for (const action of ["drive", "drive-stop", "drive-refresh"]) {
      for (const button of body.querySelectorAll(`[data-album-action="${action}"]`)) button.disabled = busy() || !available;
    }
    for (const action of ["give-up", "finish", "cover", "take-out", "take-out-yes", "take-out-no", "unpick"]) {
      for (const button of body.querySelectorAll(`[data-album-action="${action}"]`)) button.disabled = busy() || !available;
    }
    body.setAttribute("aria-busy", clearing || working ? "true" : "false");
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
      ${about.credit ? html`<p class="app-muted" data-album-credit><span>Photos by</span> <span translate="no">${about.credit}</span></p>` : null}
      ${about.published ? null : html`<p class="app-muted" data-album-draft-note>Only its photographer and the admins see this album until it is published, on the Photos page.</p>`}
      <div class="app-album-add" data-album-add>
        ${held.uploading ? html`
          <button type="button" class="app-button app-pickup-primary" data-album-action="choose">Add photos</button>
          <input type="file" data-album-files multiple accept="image/jpeg,image/png" hidden aria-label="Choose photos">
          <p class="app-muted" data-album-add-note>JPEG or PNG, up to 40 MB each. A photo keeps its size. Where and when it was taken, and the camera's details, are left out.</p>`
          : html`<p class="app-muted" data-album-not-set-up>Uploading is not switched on yet.</p>`}
        <div data-album-drive-host></div>
      </div>
      ${held.unfinished.length ? html`
        <div class="app-album-unfinished" data-album-unfinished>
          <p data-album-unfinished-count>${`Photos that were started here and never arrived: ${held.unfinished.length}.`}</p>
          <p>If you are not uploading in another window, clear them.</p>
          <button type="button" class="app-button" data-album-action="give-up">Clear them</button>
        </div>` : null}
      ${held.removing.length && removes ? html`
        <div class="app-album-unfinished" data-album-removing>
          <p data-album-removing-count>${`Photos that are hidden and whose files are still to delete: ${held.removing.length}.`}</p>
          <button type="button" class="app-button" data-album-action="finish">Finish removing</button>
        </div>` : null}
      <div data-album-queue-host></div>
      <h2 id="album-photos-title">Photos</h2>
      ${held.photos.some(pickable) ? html`<p class="app-muted" data-album-pick-note>Tap a photo to select it.</p>` : null}
      <div data-album-selection-host></div>
      ${held.photos.length ? html`<ul class="app-album-grid" data-album-photos aria-labelledby="album-photos-title">${held.photos.map(photoTile)}</ul>`
        : html`<p class="app-muted" data-album-none>No photos yet.</p>`}`);
    drawn = "";
    renderSelection();
    renderQueue();
    renderImport();
    controls();
  }

  // ---- Reading the album -----------------------------------------------------------------------
  // `quiet`: the photos are read again because an import added some; the page says nothing.
  async function load(message = "", failed = false, quiet = false) {
    if (!current() || !available) return;
    const ticket = ++generation;
    if (!message && !quiet) say("Loading…");
    try {
      const loaded = await service.photos(albumId, { signal: signal() });
      if (ticket !== generation || !current()) return;
      held = loaded;
      for (const number of [...picked]) if (!held.photos.some((photo) => photo.number === number)) picked.delete(number);
      if (!uploader && held.uploading) {
        uploader = createPhotoUploader({ service, album: held.album, prepare, put, onChange: changed });
      }
      // A link that is being typed keeps the keyboard when the page is drawn again.
      const typing = document.activeElement === body.querySelector("[data-album-drive-link]");
      render();
      if (typing) body.querySelector("[data-album-drive-link]")?.focus();
      if (!quiet) say(message, failed, Boolean(message));
      if (importing && imports === null) void readImports();
    } catch (error) {
      if (ticket !== generation || !current()) return;
      if (quiet) return;      // the photos on the page stay; the next look at the import tries again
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
      const fresh = event.added.filter((number) => !known.has(number)).map((number) => ({ number, mine: true, removable: true }));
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

  // ---- Removing photos, and the cover ----------------------------------------------------------
  // Remove photos, or finish a removal that was started. What is gone or hidden leaves the page;
  // what is hidden with files still to delete is named, so that it can be finished.
  async function takeOut(numbers, finishing) {
    if (busy() || !removes || !numbers.length || !current()) return;
    working = true; asking = false; renderSelection(); controls();
    say(finishing ? "Finishing the removal…" : "Removing…");
    const result = await removeAlbumPhotos({ service, album: held.album, numbers, remove, signal: signal() });
    if (!current()) return;
    working = false;
    const hidden = new Set([...result.removed, ...result.left]);
    held = { ...held, album: result.album, photos: held.photos.filter((photo) => !hidden.has(photo.number)),
      removing: [...new Set([...held.removing.filter((number) => !result.removed.includes(number)), ...result.left])]
        .sort((first, second) => first - second) };
    for (const number of hidden) picked.delete(number);
    render();
    const told = removalProblem(result.problem);
    if (result.problem && !told) return;
    if (["conflict", "access_denied", "unconfirmed", "load_failed"].includes(result.problem)) { await load(told, true); return; }
    if (result.problem) say(told, true, true);
    else if (result.left.length) say(`Photos removed: ${result.removed.length}. Still to finish: ${result.left.length}.`, true, true);
    else say(finishing ? "The removal is finished." : `Photos removed: ${result.removed.length}.`, false, true);
  }

  async function useAsCover(number) {
    if (busy() || !covers || !held?.album.canEdit || !current()) return;
    working = true; controls();
    say("Saving…");
    const about = held.album;
    try {
      const saved = await service.save(about, { title: about.title, played_on: about.playedOn, competition: about.competition, cover: number },
        { signal: signal() });
      if (!current()) return;
      working = false; held = { ...held, album: saved }; picked.clear(); render();
      say("The cover was changed.", false, true);
    } catch (error) {
      if (!current()) return;
      working = false;
      if (error?.code === "stale_request") { controls(); return; }
      await load(["conflict", "access_denied"].includes(error?.code) ? "This album changed, or is gone. The album is reloaded."
        : "The cover could not be changed. The album is reloaded; check it and try again.", true);
    }
  }

  section.addEventListener("click", (event) => {
    const button = event.target.closest("[data-album-action]");
    if (!button || !current() || !available) return;
    const action = button.dataset.albumAction;
    const key = Number(button.closest("[data-upload]")?.dataset.upload);
    const number = Number(button.closest("[data-photo]")?.dataset.photo);
    if (action === "choose") body.querySelector("[data-album-files]")?.click();
    else if (action === "retry" && uploader) uploader.retry(key);
    else if (action === "retry-all" && uploader) uploader.retry();
    else if (action === "remove" && uploader) uploader.remove(key);
    else if (action === "clear" && uploader) uploader.clear();
    else if (action === "give-up") void giveUp();
    else if (action === "drive-stop") void stopImport();
    else if (action === "drive-refresh") { if (!busy()) void readImports(); }
    else if (action === "finish") void takeOut([...held.removing], true);
    else if (working) return;
    else if (action === "pick" && held.photos.some((photo) => photo.number === number)) {
      if (picked.has(number)) picked.delete(number); else picked.add(number);
      asking = false; renderSelection();
    } else if (action === "unpick") { picked.clear(); asking = false; renderSelection(); }
    else if (action === "take-out" && !busy()) {
      asking = true; renderSelection();
      body.querySelector('[data-album-action="take-out-no"]')?.focus();
    } else if (action === "take-out-no") { asking = false; renderSelection(); }
    else if (action === "take-out-yes") void takeOut(held.photos.filter((photo) => picked.has(photo.number) && photo.removable).map((photo) => photo.number), false);
    else if (action === "cover" && picked.size === 1) void useAsCover([...picked][0]);
  });
  section.addEventListener("submit", (event) => {
    if (!event.target.matches("[data-album-drive-form]")) return;
    event.preventDefault();
    if (current() && available) void askImport();
  });
  section.addEventListener("input", (event) => {
    if (!event.target.matches("[data-album-drive-link]")) return;
    linkText = event.target.value;
    if (linkError) {
      // What was wrong is taken back as soon as the link changes.
      linkError = "";
      event.target.removeAttribute("aria-invalid");
      event.target.setAttribute("aria-describedby", "album-drive-help");
      body.querySelector("[data-album-drive-error]")?.remove();
    }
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
    disposed = true; notice.dispose(); generation += 1; importRound += 1;
    if (callOff) { callOff(); callOff = null; }
    window.removeEventListener("beforeunload", leaving);
    if (uploader) uploader.stop();
    for (const controller of controllers) controller.abort();
  };
}
