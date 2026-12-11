// The albums on the Photos page: the albums a photographer may change, and the published albums
// of the site. A photographer creates an album, changes its details, publishes it, takes it down
// again, and deletes one that has no photos. Photos are added on an album's own page
// (views/album.js). The database decides who may do what.
// The form of a new album offers the club's games: choosing one fills in the title, the day and
// the competition, written as the albums of before are, and folds those three fields into one
// line, so that a photographer chooses the game and creates the album.
// Where photos can come from a shared Google Drive folder, the form also takes the folder's
// link: the album is created, the folder's photos are asked for, and the album's own page opens.
// All wording here is new copy.
import { html, mount } from "../js/dom.js";
import { GALLERY_LIMITS, galleryDayText, galleryDetails, galleryFolder, galleryPhotoPath, galleryToday } from "../js/gallery.js";

function albumsProblem(code) {
  switch (code) {
    case "stale_request": return "";
    case "access_denied": return "You may not change this album. The list is reloaded.";
    case "not_allowed": return "Only photographers and admins see the albums here. Reload the page.";
    case "invalid": return "Check the title, the day and the competition.";
    case "conflict": return "This album changed since the list was loaded, or is gone. The list is reloaded; check it and try again.";
    case "empty": return "An album can be published once it has a photo.";
    case "not_empty": return "An album with photos cannot be deleted. Take it down instead.";
    case "limit": return "You have twenty drafts. Publish or delete one before starting another.";
    case "busy": return "A change is already in progress. Wait for its result.";
    case "unconfirmed": return "We could not confirm that change. The list is reloaded; check it before trying again.";
    default: return "The albums could not be loaded. Check your connection and reload.";
  }
}
const FIELD_PROBLEMS = {
  title: "Give the album a title of up to 120 characters.",
  day: "Choose the day: from 1990, and not after tomorrow.",
  competition: "The competition can be up to 120 characters.",
  credit: "The photo credit can be up to 120 characters.",
};
const FIELD_NAMES = { title: "title", day: "played_on", competition: "competition", credit: "credit" };

/** What is wrong with a pasted link that should name a Google Drive folder (js/gallery.js, galleryFolder). */
export function albumLinkProblem(code) {
  switch (code) {
    case "empty": return "Paste the link of a Google Drive folder.";
    case "a_file": return "That is a link to one file. Paste the link of the folder that holds the photos.";
    default: return "That is not a link to a Google Drive folder. In Google Drive, open the folder, choose Share, then Copy link.";
  }
}
// What is asked before a change that others see, or that cannot be undone.
const QUESTIONS = {
  publish: { ask: "Publish this album? Everyone can then see it in the club's gallery.", verb: "Publish", working: "Publishing…",
    done: "The album is published." },
  takedown: { ask: "Take this album down? It becomes a draft again, which only its photographer and the admins see. Its photos are kept.",
    verb: "Take down", working: "Taking the album down…", done: "The album was taken down. It is a draft again." },
  delete: { ask: "Delete this album? It has no photos. This cannot be undone.", verb: "Delete album", working: "Deleting…",
    done: "The album was deleted." },
};

/** "No photos yet", "1 photo", "12 photos". */
export function albumCountText(photos) {
  return photos === 0 ? "No photos yet" : photos === 1 ? "1 photo" : `${photos} photos`;
}

/** The day after "2026-12-10": the last day an album may have, for the date field. "" when it is not a day. */
function dayAfter(day) {
  const found = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day || "");
  if (!found) return "";
  const next = new Date(Date.UTC(Number(found[1]), Number(found[2]) - 1, Number(found[3]) + 1));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-${String(next.getUTCDate()).padStart(2, "0")}`;
}

/**
 * Draw the albums into `host`. `say(message, failed, focus)` is the page's message bar. `mediaBase`
 * is where the photos are served from; without it an album's cover is not drawn. Each album
 * leads to its own page (views/album.js), where photos are added. `open(id)` goes to an album's
 * page. Returns a function that stops it.
 */
export function albumsPanel(host, { service, say = () => {}, context = {}, mediaBase = "", today = galleryToday, loadGames = null,
  open = (id) => { window.location.hash = `#/photos/${id}`; } } = {}) {
  mount(host, html`
    <section class="app-albums" data-albums aria-labelledby="albums-title">
      <div class="app-albums-head">
        <h2 id="albums-title">Albums</h2>
        <button type="button" class="app-button app-pickup-primary" data-album-action="new">New album</button>
      </div>
      <div data-album-editor></div>
      <div data-albums-body aria-busy="true"></div>
    </section>
  `);
  const panel = host.querySelector("[data-albums]");
  const editor = panel.querySelector("[data-album-editor]");
  const body = panel.querySelector("[data-albums-body]");
  const available = ["list", "create", "save", "publish", "remove"].every((name) => typeof service?.[name] === "function");
  const base = typeof mediaBase === "string" && /^https?:\/\/[^\s"'<>]+$/.test(mediaBase) ? mediaBase.replace(/\/+$/, "") : "";
  const controllers = new Set();
  let disposed = false;
  let albums = null;
  let busy = false;
  let generation = 0;
  let form = null;      // null, { mode: "new" } or { mode: "edit", id }
  let asking = null;    // null or { action, id }
  const current = () => !disposed && !context.signal?.aborted && host.contains(panel)
    && (typeof context.isCurrent !== "function" || context.isCurrent());
  const signal = () => { const controller = new AbortController(); controllers.add(controller); return controller.signal; };
  const find = (id) => (albums || []).find((album) => album.id === id) || null;
  // Whether photos can come from a shared Drive folder. The database says so with any album's
  // imports; it is asked once, with the first album of the list.
  const fromDrive = ["imports", "requestImport"].every((name) => typeof service?.[name] === "function");
  let driveAsked = false;
  let driveOn = false;
  // The field for a folder's link, in the form of a new album. It is drawn into its own place,
  // once, so that what was typed into the form stays when the answer arrives after the form was opened.
  function showDrive() {
    const place = editor.querySelector("[data-album-drive]");
    if (!place || !driveOn || place.firstElementChild) return;
    mount(place, html`
      <div class="app-sessions-field"><label for="album-drive">Google Drive folder (optional)</label>
        <p id="album-drive-help" class="app-muted">Paste the link of a folder that is shared with “Anyone with the link”: its photos are added to the new album in the background.</p>
        <input id="album-drive" name="drive" type="url" inputmode="url" autocomplete="off" autocapitalize="none" spellcheck="false" translate="no"
          maxlength="2000" aria-describedby="album-drive-help"></div>`);
    place.querySelector("input").disabled = busy || !available;
  }
  async function readDrive() {
    if (!fromDrive || driveAsked || !albums?.length || !current()) return;
    driveAsked = true;
    try {
      const read = await service.imports(albums[0].id, { signal: signal() });
      if (!current()) return;
      driveOn = read?.importing === true;
    } catch { return; /* without an answer the form is as it is without the field */ }
    showDrive();
  }
  // The club's games ([{ id, day, opponent, title, competition, label }]). They are read once,
  // when the panel starts. Without them, or until they are there, the form is as it is without them.
  let games = [];
  const text = (value) => typeof value === "string";

  // The field that offers the games, in the form of a new album. It is drawn into its own place,
  // so that what was typed into the form stays when the games arrive after the form was opened.
  function renderGames() {
    const place = editor.querySelector("[data-album-games]");
    if (!place) return;
    mount(place, games.length ? html`
      <div class="app-sessions-field"><label for="album-game">Game (optional)</label>
        <p id="album-game-help" class="app-muted">Choose a game: its title, day and competition are filled in for you.</p>
        <select id="album-game" name="game" aria-describedby="album-game-help">
          <option value="">Type the details yourself</option>
          ${games.map((game) => html`<option value="${game.id}" translate="no">${game.label}</option>`)}
        </select></div>
      <div class="app-albums-game" data-album-game-summary>
        <p><strong translate="no" data-album-game-title></strong></p>
        <p class="app-muted"><span data-album-game-day></span> <span class="app-albums-competition" translate="no" data-album-game-competition></span></p>
        <p data-album-game-existing><span>This game already has an album.</span> <a href="#/photos">Open that album</a></p>
        <button type="button" class="app-button" data-album-action="details">Change the details</button>
      </div>` : null);
    const select = place.querySelector("select");
    if (select) {
      select.disabled = busy || !available;
      if (form?.game && games.some((game) => game.id === form.game)) select.value = form.game;
    }
    showDetails();
  }

  // What the form of a new album shows of the title, the day and the competition: the three
  // fields, or, once a game is chosen, one line that says what was filled in.
  function showDetails() {
    const details = editor.querySelector("[data-album-details]");
    if (!details) return;
    const summary = editor.querySelector("[data-album-game-summary]");
    const game = form?.mode === "new" ? games.find((one) => one.id === form.game) || null : null;
    const folded = Boolean(game && summary && !form.details);
    details.hidden = folded;
    if (!summary) return;
    summary.hidden = !folded;
    if (!folded) return;
    summary.querySelector("[data-album-game-title]").textContent = game.title;
    summary.querySelector("[data-album-game-day]").textContent = galleryDayText(game.day);
    const competition = summary.querySelector("[data-album-game-competition]");
    competition.textContent = game.competition;
    competition.hidden = !game.competition;
    // An album of that day that names the other team: photos of the same game belong into it.
    const there = (albums || []).find((album) => album.playedOn === game.day && album.title.toLowerCase().includes(game.opponent.toLowerCase())) || null;
    const note = summary.querySelector("[data-album-game-existing]");
    note.hidden = !there;
    if (there) note.querySelector("a").setAttribute("href", `#/photos/${there.id}`);
  }

  function controls() {
    for (const control of panel.querySelectorAll("button, input, select")) control.disabled = busy || !available;
    body.setAttribute("aria-busy", busy ? "true" : "false");
  }

  function cover(album) {
    const path = album.cover === null ? "" : galleryPhotoPath(album.slug, album.cover, "thumb");
    return base && path ? html`<img class="app-albums-cover" src="${base}/${path}" alt="" loading="lazy" decoding="async" width="96" height="64">`
      : html`<span class="app-albums-cover app-albums-cover-none" aria-hidden="true"></span>`;
  }
  function actions(album) {
    if (!album.canEdit) return null;
    if (asking && asking.id === album.id) {
      const question = QUESTIONS[asking.action];
      return html`
        <div class="app-albums-confirm" data-album-confirm="${asking.action}" role="group" aria-label="Confirm">
          <p>${question.ask}</p>
          <div class="app-pickup-actions">
            <button type="button" class="app-button app-pickup-primary" data-album-action="confirm">${question.verb}</button>
            <button type="button" class="app-button" data-album-action="back">Cancel</button>
          </div>
        </div>`;
    }
    return html`
      ${!album.published && album.photos === 0 ? html`<p class="app-muted" data-album-empty>It can be published once it has a photo.</p>` : null}
      <div class="app-pickup-actions">
        <button type="button" class="app-button" data-album-action="edit">Edit</button>
        ${album.published ? html`<button type="button" class="app-button" data-album-action="takedown">Take down</button>`
          : album.photos > 0 ? html`<button type="button" class="app-button" data-album-action="publish">Publish</button>` : null}
        ${album.photos === 0 ? html`<button type="button" class="app-button" data-album-action="delete">Delete</button>` : null}
      </div>`;
  }
  const row = (album) => html`
    <li class="app-albums-row" data-album="${album.id}" data-album-state="${album.published ? "published" : "draft"}">
      ${cover(album)}
      <div class="app-albums-text">
        <h4 translate="no">${album.title}</h4>
        <p class="app-muted"><span data-album-day>${galleryDayText(album.playedOn)}</span>${album.competition
          ? html` <span class="app-albums-competition" translate="no" data-album-competition>${album.competition}</span>` : null}</p>
        <p><span class="app-albums-state" data-album-status>${album.published ? "Published" : "Draft"}</span>
          <span data-album-count>${albumCountText(album.photos)}</span></p>
        ${album.credit ? html`<p class="app-muted" data-album-credit><span>Photos by</span> <span translate="no">${album.credit}</span></p>` : null}
        <p><a href="#/photos/${album.id}" data-album-open>Open album</a></p>
        ${actions(album)}
      </div>
    </li>`;

  function renderEditor() {
    if (!form) { mount(editor, null); return; }
    const album = form.mode === "edit" ? find(form.id) : null;
    const last = dayAfter(today());
    mount(editor, html`
      <form data-album-form="${form.mode}" class="app-albums-form" novalidate>
        <h3>${album ? "Change the album" : "New album"}</h3>
        ${album ? null : html`<div data-album-games></div>`}
        <div data-album-details>
          <div class="app-sessions-field"><label for="album-title">Title</label>
            <p id="album-title-help" class="app-muted">For a game, name both teams.</p>
            <input id="album-title" name="title" type="text" autocomplete="off" maxlength="${GALLERY_LIMITS.title}"
              aria-describedby="album-title-help" value="${album ? album.title : ""}"></div>
          <div class="app-sessions-field"><label for="album-day">Day</label>
            <input id="album-day" name="played_on" type="date" min="${GALLERY_LIMITS.firstYear}-01-01" max="${last}"
              value="${album ? album.playedOn : ""}"></div>
          <div class="app-sessions-field"><label for="album-competition">Competition (optional)</label>
            <input id="album-competition" name="competition" type="text" autocomplete="off" maxlength="${GALLERY_LIMITS.competition}"
              value="${album ? album.competition : ""}"></div>
        </div>
        <div class="app-sessions-field"><label for="album-credit">Photo credit (optional)</label>
          <p id="album-credit-help" class="app-muted">Who took the photos. Leave it empty to name whoever uploads them.</p>
          <input id="album-credit" name="credit" type="text" autocomplete="off" maxlength="${GALLERY_LIMITS.credit}"
            aria-describedby="album-credit-help" value="${album ? album.creditWritten : ""}"></div>
        ${album ? null : html`<div data-album-drive></div>`}
        <p class="app-muted" data-album-form-note>${album ? "The album's address stays as it is."
          : "The album starts as a draft: only you and the admins see it until you publish it."}</p>
        <div class="app-pickup-actions">
          <button type="submit" class="app-button app-pickup-primary">${album ? "Save" : "Create album"}</button>
          <button type="button" class="app-button" data-album-action="cancel">Cancel</button>
        </div>
      </form>`);
    showDrive();
    renderGames();
  }

  function render() {
    renderEditor();
    if (!albums) mount(body, null);
    else {
      // What the caller may change comes first, its drafts before what is published. Within each, the database's order: the latest day first.
      const own = albums.filter((album) => album.canEdit);
      const drafts = own.filter((album) => !album.published);
      const others = albums.filter((album) => !album.canEdit);
      mount(body, html`
        <h3 id="albums-own-title">Yours to change</h3>
        ${own.length ? html`<ul class="app-albums-list" data-albums-own aria-labelledby="albums-own-title">${[...drafts,
          ...own.filter((album) => album.published)].map(row)}</ul>`
          : html`<p class="app-muted" data-albums-none>You have no album yet. "New album" starts one.</p>`}
        ${others.length ? html`
          <h3 id="albums-others-title">On the site</h3>
          <ul class="app-albums-list" data-albums-others aria-labelledby="albums-others-title">${others.map(row)}</ul>` : null}`);
    }
    panel.querySelector('[data-album-action="new"]').hidden = Boolean(form);
    controls();
  }

  async function load(message = "", failed = false) {
    if (!current() || !available) return;
    const ticket = ++generation;
    busy = true; controls();
    try {
      const loaded = await service.list({ signal: signal() });
      if (ticket !== generation || !current()) return;
      albums = loaded; busy = false;
      void readDrive();
      // A form or a question about an album that is gone, or may no longer be changed, is closed.
      if (form?.mode === "edit" && !find(form.id)?.canEdit) form = null;
      if (asking && !find(asking.id)?.canEdit) asking = null;
      render();
      if (message) say(message, failed, true);
    } catch (error) {
      if (ticket !== generation || !current()) return;
      albums = null; busy = false; form = null; asking = null; render();
      say(albumsProblem(error?.code === "access_denied" ? "not_allowed" : error?.code), true, Boolean(message));
    }
  }

  // Run one change. On success `settle(answer)` updates the list in place. A refusal that means
  // the list is out of date reads it again and says why. `done` is what the page then says, or
  // gives it from the answer as [message, whether it is a problem].
  function change(working, run, settle, done) {
    const ticket = ++generation;
    busy = true; controls();
    say(working);
    run(signal()).then((answer) => {
      if (ticket !== generation || !current()) return;
      busy = false; settle(answer); render();
      const [message, failed] = typeof done === "function" ? done(answer) : [done, false];
      say(message, failed, true);
    }, (error) => {
      if (ticket !== generation || !current()) return;
      busy = false;
      const code = error?.code;
      if (code === "stale_request") { controls(); return; }
      if (["conflict", "unconfirmed", "access_denied"].includes(code)) { form = null; asking = null; void load(albumsProblem(code), true); return; }
      // A question that was refused is closed. A form that was refused stays, with what was typed.
      if (asking) { asking = null; render(); } else controls();
      say(albumsProblem(code === "load_failed" ? "unconfirmed" : code), true, true);
    });
  }
  const replace = (saved) => { albums = albums.map((album) => (album.id === saved.id ? saved : album)); };

  panel.addEventListener("click", (event) => {
    const button = event.target.closest("[data-album-action]");
    if (!button || busy || !current() || !available) return;
    const action = button.dataset.albumAction;
    const id = button.closest("[data-album]")?.dataset.album || null;
    const album = id ? find(id) : null;
    if (action === "new") {
      form = { mode: "new", game: "", details: true }; asking = null; render();
      // With games to choose from, the list of games is the first thing to do; without, the title.
      (editor.querySelector('select[name="game"]') || editor.querySelector('[name="title"]')).focus();
    } else if (action === "details" && form?.mode === "new") {
      form.details = true; showDetails();
      editor.querySelector('[name="title"]').focus();
    } else if (action === "cancel") {
      form = null; render();
      panel.querySelector('[data-album-action="new"]').focus();
    } else if (action === "edit" && album?.canEdit) {
      form = { mode: "edit", id }; asking = null; render();
      editor.querySelector('[name="title"]').focus();
    } else if (["publish", "takedown", "delete"].includes(action) && album?.canEdit) {
      asking = { action, id }; form = null; render();
      panel.querySelector(`[data-album="${id}"] [data-album-action="confirm"]`)?.focus();
    } else if (action === "back") {
      asking = null; render();
    } else if (action === "confirm" && asking && album?.canEdit && asking.id === id) {
      const wanted = asking.action;
      const question = QUESTIONS[wanted];
      // The question stays on the page, switched off, until the answer is there.
      if (wanted === "delete") {
        change(question.working, (abort) => service.remove(album, { signal: abort }),
          () => { albums = albums.filter((one) => one.id !== id); asking = null; }, question.done);
      } else {
        change(question.working, (abort) => service.publish(album, wanted === "publish", { signal: abort }),
          (saved) => { replace(saved); asking = null; }, question.done);
      }
    }
  });

  // A field that was marked as wrong is no longer marked once it is typed into.
  panel.addEventListener("input", (event) => {
    if (event.target.matches?.("[data-album-form] input")) event.target.removeAttribute("aria-invalid");
  });

  // A game is chosen: its title, day and competition are written into the form, and the three
  // fields are folded into one line. "Type the details yourself" shows them again, as they are.
  panel.addEventListener("change", (event) => {
    if (form?.mode !== "new" || !event.target.matches?.('[data-album-form="new"] select[name="game"]')) return;
    const game = games.find((one) => one.id === event.target.value) || null;
    form.game = game ? game.id : "";
    form.details = !game;
    if (game) {
      const fields = event.target.form.elements;
      for (const [name, value] of [["title", game.title], ["played_on", game.day], ["competition", game.competition]]) {
        const field = fields.namedItem(name);
        field.value = value;
        field.removeAttribute("aria-invalid");
      }
    }
    showDetails();
  });

  panel.addEventListener("submit", (event) => {
    event.preventDefault();
    if (busy || !current() || !available || !form || !event.target.matches("[data-album-form]")) return;
    const fields = event.target.elements;
    const typed = { title: fields.namedItem("title").value, played_on: fields.namedItem("played_on").value,
      competition: fields.namedItem("competition").value, credit: fields.namedItem("credit").value };
    for (const name of Object.values(FIELD_NAMES)) fields.namedItem(name).removeAttribute("aria-invalid");
    const ready = galleryDetails(typed, today());
    if (!ready.details) {
      const field = fields.namedItem(FIELD_NAMES[ready.problem]);
      // A field that is folded away is shown before it is named as wrong.
      if (form.mode === "new" && !form.details) { form.details = true; showDetails(); }
      field.setAttribute("aria-invalid", "true");
      say(FIELD_PROBLEMS[ready.problem], true);
      field.focus();
      return;
    }
    if (form.mode === "new") {
      // A folder's link, where the form has the field: it is read before anything is created.
      const drive = driveOn ? fields.namedItem("drive") : null;
      const folder = drive && drive.value.trim() ? galleryFolder(drive.value) : null;
      if (folder?.problem) {
        drive.setAttribute("aria-invalid", "true");
        say(albumLinkProblem(folder.problem), true);
        drive.focus();
        return;
      }
      if (!folder) {
        change("Creating the album…", (abort) => service.create(typed, { signal: abort }),
          (created) => { albums = [created, ...(albums || [])]; form = null; }, "The album was created. It is a draft.");
        return;
      }
      // The album is created, then its folder's photos are asked for. An album whose folder could
      // not be asked for is there all the same: its own page takes the link again.
      change("Creating the album…", async (abort) => {
        const created = await service.create(typed, { signal: abort });
        try {
          await service.requestImport(created.id, folder, { signal: abort });
          return { created, asked: true };
        } catch (error) {
          if (error?.code === "stale_request") throw error;
          return { created, asked: false };
        }
      }, ({ created }) => { albums = [created, ...(albums || [])]; form = null; },
      ({ created, asked }) => {
        if (!asked) return ["The album was created, but its folder's photos could not be asked for. Open the album and paste the link there.", true];
        // The album's own page says how the photos are coming. This page is left: what it says is seen for a moment at most.
        open(created.id);
        return ["The album was created. It is a draft.", false];
      });
    } else {
      const album = find(form.id);
      if (!album?.canEdit) { form = null; render(); return; }
      change("Saving…", (abort) => service.save(album, typed, { signal: abort }), (saved) => { replace(saved); form = null; }, "The album was saved.");
    }
  });

  render();
  if (!available) say(albumsProblem("load_failed"), true);
  else void load();
  if (available && typeof loadGames === "function") {
    Promise.resolve().then(() => loadGames({ signal: signal() })).then((found) => {
      if (disposed || !Array.isArray(found)) return;
      games = found.filter((game) => game && [game.id, game.label, game.title, game.day, game.competition, game.opponent].every(text) && game.opponent);
      renderGames();
    }, () => { /* without the games the form is as it is without them */ });
  }
  return () => {
    disposed = true; generation += 1;
    for (const controller of controllers) controller.abort();
  };
}
