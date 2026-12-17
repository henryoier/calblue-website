// Manage sessions: the presets. What an admin types again every week is kept under a name; a new
// draft starts from it with only the date left to check. A preset is changed in the form of
// Manage sessions (views/pickup.js): this block opens it. All wording here is new copy.
import { html, mount, raw } from "../js/dom.js";
import { PRESET_LIMITS, presetClockText, presetDraft, presetName, presetWeekday } from "../js/presets.js";

const TYPE_LABELS = { pickup: "Pickup", training: "Training", friendly: "Game" };
const PROBLEMS = {
  access_denied: "Only admins can use presets.",
  invalid: "Give the preset a name of 1 to 60 characters.",
  full: "The list holds 40 presets and is full. Delete one first.",
  missing: "That preset was deleted already. The list is reloaded.",
  unconfirmed: "We could not confirm that change. The list is reloaded; check it before trying again.",
  busy: "A change is already in progress. Wait for its result.",
};

/**
 * Draws into `root`. `presets` is the preset service (js/presets.js). `onStart(draft, preset)`
 * opens a new draft with the details `draft` holds. `onEdit(draft, preset)` opens the form that
 * changes `preset`, filled with the same details; each preset has "Edit preset" where the
 * service can change one and `onEdit` is given. Returns
 * { saveFrom(session), lock(on), refresh(note, failed), dispose() }: `saveFrom` asks for a name to
 * keep a session of the list under; `lock` switches the buttons that open the form off while
 * something else is open; `refresh` reads the list again and says `note` under it.
 */
export function presetsBlock(root, { presets, onStart, onEdit = null, schedule = null, isCurrent = () => true, now = () => Date.now() } = {}) {
  const available = ["list", "saveFrom", "remove"].every((name) => typeof presets?.[name] === "function");
  if (!available) { mount(root, schedule); return { saveFrom() {}, lock() {}, refresh() {}, dispose() {} }; }
  const canEdit = typeof presets.update === "function" && typeof onEdit === "function";
  let state = "loading";   // loading | failed | denied | ready
  let list = [];
  let asking = null;       // the preset the admin is about to delete
  let saving = null;       // { session, title, name, replace }: the session being kept under a name
  let busy = false;
  let locked = false;
  let disposed = false;
  let generation = 0;
  let controller = null;
  let message = "";
  let problem = false;
  let unfolded = false;    // the admin opened the block
  const current = () => !disposed && isCurrent();

  function teamsLine(preset) {
    if (!preset.teams.length) {
      return html`<span>${preset.capacity === null ? "One list, no limit" : `One list, limit ${preset.capacity}`}</span>`;
    }
    return html`<span>Teams: ${preset.teams.map((team, index) => html`${index ? ", " : ""}<span translate="no">${team.name}</span> ${team.capacity}`)}</span>`;
  }

  function row(preset) {
    return html`<li data-preset="${preset.id}">
      <div class="app-presets-about"><strong translate="no">${preset.name}</strong>
        <span class="app-muted">${TYPE_LABELS[preset.game_type]}</span>
        <span class="app-muted">Every ${presetWeekday(preset.weekday)}</span>
        <span class="app-muted">${presetClockText(preset.start_clock)}</span>
        ${preset.field_label ? html`<span class="app-muted" translate="no">${preset.field_label}</span>` : null}
        <span class="app-muted">${teamsLine(preset)}</span></div>
      <div class="app-pickup-actions">
        <button type="button" class="app-button" data-presets="start" data-preset-id="${preset.id}">New draft from this preset</button>
        ${canEdit ? html`<button type="button" class="app-button" data-presets="edit" data-preset-id="${preset.id}">Edit preset</button>` : null}
        ${asking === preset.id
          ? html`<span data-presets-ask>Delete this preset?</span>
            <button type="button" class="app-button" data-presets="confirm" data-preset-id="${preset.id}">Yes, delete</button>
            <button type="button" class="app-button" data-presets="keep">Keep</button>`
          : html`<button type="button" class="app-button" data-presets="ask" data-preset-id="${preset.id}">Delete preset</button>`}
      </div></li>`;
  }

  function draw() {
    // Only a successful, nonempty read offers quick drafts. The schedule stays reachable
    // even with no presets; the full management list still opens for questions and errors.
    const quick = state === "ready" && list.length > 0;
    const shown = unfolded || Boolean(saving) || Boolean(asking) || Boolean(message) || state === "failed";
    mount(root, html`<section class="app-presets" aria-labelledby="presets-title" aria-busy="${String(busy || state === "loading")}">
      ${quick ? html`<h2 id="quick-title">Quick draft</h2>
        <div class="app-presets-quick" data-presets-quick role="group" aria-labelledby="quick-title">
          ${list.map((preset) => html`<button type="button" data-presets="quick" data-preset-id="${preset.id}" translate="no">${preset.name}</button>`)}
          ${schedule}
        </div>` : schedule}
      <details class="app-presets-fold" data-presets-fold${shown ? raw(" open") : null}>
      <summary><span id="presets-title">Manage presets</span>${state === "ready" ? html` <span class="app-muted" data-presets-count>${list.length}</span>` : null}</summary>
      <p class="app-muted">A preset keeps what you type again every week: the type, the place, the clock times, the limit, the kit, the notes and the teams. Start a draft from one, and only the date is left to check.</p>
      ${state === "loading" ? html`<p role="status">Loading the presets…</p>`
        : state === "denied" ? html`<p data-presets-none>Only admins can use presets.</p>`
        : state === "failed" ? html`<p>The presets could not be loaded.</p>
          <button type="button" class="app-button" data-presets="reload">Try again</button>`
        : list.length === 0 ? html`<p data-presets-none>No preset yet. Use "Save as a preset" on a session below.</p>`
        : html`<ul class="app-sessions-found app-presets-list">${list.map(row)}</ul>`}
      ${saving && state === "ready" ? html`<form data-presets-save class="app-sessions-fields" autocomplete="off" novalidate>
        <h3>Save as a preset: <span translate="no">${saving.title}</span></h3>
        <div class="app-sessions-field"><label for="preset-name">Preset name</label>
          <input id="preset-name" name="name" type="text" maxlength="${PRESET_LIMITS.name}" value="${saving.name}"></div>
        <button type="submit" class="app-button app-pickup-primary">${saving.replace ? "Replace the preset" : "Save preset"}</button>
        <button type="button" class="app-button" data-presets="cancel-save">Go back</button>
        <p class="app-muted">The preset keeps this session's type, place, clock times, limit, kit, notes and teams, each team with the limit it has now. It keeps no date and no fee.</p>
      </form>` : null}
      <p data-presets-status role="${problem ? "alert" : "status"}" class="${problem ? "app-error" : ""}" tabindex="-1">${message}</p>
      </details>
    </section>`);
    controls();
  }

  function controls() {
    for (const button of root.querySelectorAll("button")) {
      button.disabled = busy || (locked && ["quick", "start", "edit"].includes(button.dataset.presets));
    }
    const input = root.querySelector("#preset-name");
    if (input) input.readOnly = busy;
  }

  function say(text, failed = false, focus = true) {
    message = text; problem = failed;
    draw();
    if (focus && text) root.querySelector("[data-presets-status]")?.focus();
  }

  async function load(note = "", failed = false) {
    const ticket = ++generation;
    controller?.abort();
    controller = new AbortController();
    state = "loading"; asking = null; message = note; problem = failed; draw();
    try {
      const answer = await presets.list({ signal: controller.signal });
      if (ticket !== generation || !current()) return;
      list = answer;
      state = "ready";
    } catch (error) {
      if (ticket !== generation || !current()) return;
      list = [];
      state = error?.code === "access_denied" ? "denied" : "failed";
      if (state === "denied") saving = null;
    }
    draw();
    if (note) root.querySelector("[data-presets-status]")?.focus();
  }

  async function save() {
    if (busy || !saving || !current()) return;
    const typed = root.querySelector("#preset-name")?.value ?? "";
    const name = presetName(typed);
    // A different name is a different preset: it is not a replacement until the database says so.
    if (typed !== saving.name) saving = { ...saving, name: typed, replace: false };
    if (!name) { say(PROBLEMS.invalid, true); root.querySelector("#preset-name")?.focus(); return; }
    // Drawn again, so that the last message goes and the block says it is busy.
    busy = true; message = ""; problem = false; draw();
    const wanted = saving;
    let note = ""; let failed = false; let reload = true;
    try {
      const saved = await presets.saveFrom(wanted.session, name, { replace: wanted.replace });
      note = `Preset "${saved.name}" saved.`;
      saving = null;
    } catch (error) {
      failed = true;
      if (error?.code === "exists") {
        saving = { ...wanted, name: typed, replace: true };
        note = `A preset named "${name}" exists. Press "Replace the preset" to put this session's details in its place, or change the name.`;
        reload = false;
      } else if (error?.code === "stale_request") { busy = false; return; }
      else {
        note = PROBLEMS[error?.code] || "The preset could not be saved. Check your connection and try again.";
        reload = ["access_denied", "full", "unconfirmed"].includes(error?.code);
      }
    }
    busy = false;
    if (!current()) return;
    if (reload) await load(note, failed); else say(note, failed);
  }

  async function remove(id) {
    const preset = list.find((item) => item.id === id);
    if (busy || !preset || !current()) return;
    busy = true; message = ""; problem = false; draw();
    let note = `Preset "${preset.name}" deleted.`;
    let failed = false;
    try { await presets.remove(id); }
    catch (error) {
      if (error?.code === "stale_request") { busy = false; return; }
      note = PROBLEMS[error?.code] || "The preset could not be deleted. Check your connection and try again.";
      failed = true;
    }
    busy = false;
    if (current()) await load(note, failed);
  }

  function start(id) {
    const preset = list.find((item) => item.id === id);
    if (!preset || busy || locked || !current() || typeof onStart !== "function") return;
    const draft = presetDraft(preset, now());
    if (!draft) { say("No date could be worked out for this preset. Create the session by hand.", true); return; }
    asking = null; message = ""; problem = false; draw();
    onStart(draft, preset);
  }

  /** Opens the form that changes a preset. The form works with dates: it shows the preset's times on its next day, as a draft's are. */
  function edit(id) {
    const preset = list.find((item) => item.id === id);
    if (!preset || busy || locked || !canEdit || !current()) return;
    const draft = presetDraft(preset, now());
    if (!draft) { say("No date could be worked out for this preset, so it cannot be opened here. Delete it, and save it again from a session.", true); return; }
    asking = null; saving = null; message = ""; problem = false; draw();
    onEdit(draft, preset);
  }

  function click(event) {
    // Opening or closing the block is remembered while the page is on show: drawing it again
    // (after a save, say) leaves it as the admin left it.
    const summary = event.target.closest("summary");
    if (summary && root.contains(summary) && summary.parentElement.matches("[data-presets-fold]")) {
      unfolded = !summary.parentElement.open;
      return;
    }
    const button = event.target.closest("button[data-presets]");
    if (!button || button.disabled || !root.contains(button) || !current()) return;
    const action = button.dataset.presets;
    if (action === "reload") void load();
    else if (action === "start" || action === "quick") start(button.dataset.presetId);
    else if (action === "edit") edit(button.dataset.presetId);
    else if (action === "ask") { asking = button.dataset.presetId; message = ""; problem = false; draw(); root.querySelector('[data-presets="keep"]')?.focus(); }
    else if (action === "keep") { asking = null; draw(); }
    else if (action === "confirm" && button.dataset.presetId === asking) void remove(asking);
    else if (action === "cancel-save") { saving = null; message = ""; problem = false; draw(); }
  }

  function submit(event) {
    if (!event.target.matches("[data-presets-save]")) return;
    event.preventDefault();
    void save();
  }

  root.addEventListener("click", click);
  root.addEventListener("submit", submit);
  void load();
  return {
    /** Asks for a name to keep `session` (a session of the Manage sessions list) under. */
    saveFrom(session) {
      if (!current() || busy || state !== "ready" || !session?.id) return false;
      const title = typeof session.title === "string" ? session.title.trim() : "";
      saving = { session: session.id, title, name: title.slice(0, PRESET_LIMITS.name), replace: false };
      asking = null; message = ""; problem = false;
      draw();
      const input = root.querySelector("#preset-name");
      input?.scrollIntoView({ block: "center" });
      input?.focus();
      return true;
    },
    lock(on) { locked = on === true; controls(); },
    /** Reads the list again and says `note` under it: after the form changed a preset, or could not. */
    refresh(note = "", failed = false) {
      if (!current()) return;
      saving = null;
      void load(note, failed === true);
    },
    dispose() {
      disposed = true;
      generation += 1;
      controller?.abort();
      root.removeEventListener("click", click);
      root.removeEventListener("submit", submit);
      const input = root.querySelector("#preset-name");
      if (input) input.value = "";
    },
  };
}
