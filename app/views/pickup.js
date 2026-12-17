// The "Manage pickup" screen: where an admin or a team's organiser creates a pickup game, changes
// its details, publishes it, closes its registration and cancels it.
//
// With `sessions: true` (migration 0006 in place) the same screen is "Manage sessions": it also
// manages training sessions and games, shows the type and the teams of each row, lets a session be
// split into teams, and copies a session to a new date. Without it nothing here changes.
//
// The screen has three parts, from the top:
//   - a status line and an error box, where every action says what came of it;
//   - in sessions mode, quick drafts, then status filters on each 20-row page (newest created first);
//   - the editor, which is empty, or holds one game's details, or the confirmation step of one
//     change (publish, close registration, cancel).
//
// Rules this code keeps:
//   - One thing at a time. While the editor is open, the list and its buttons are locked.
//   - Nothing is sent twice. A change on its way locks the editor until its answer is here.
//   - No blind retry. When an answer is lost, the change may or may not have been made. The editor
//     stays locked, and the only way on is "Reload games to check", which reads the list from its
//     first page (a new draft would be at its top).
//   - Times are shown and typed in the game's time zone, never the browser's.
//   - What people typed (titles, notes, reasons) reaches the page as text only.
//   - When the screen is left, what was typed is cleared and late answers are dropped.

import { html, mount } from "../js/dom.js";
import { presetsBlock } from "./presets.js";
import { PICKUP_LIMITS, PICKUP_SESSION_TYPES, PICKUP_TEAM_LIMITS, validatePickupDetails, pickupLocalInput, pickupShiftLocal,
  pickupTeams, pickupDetailsOf, pickupPresetDetails } from "../js/pickup.js";
import { PRESET_LIMITS, presetName } from "../js/presets.js";
import { sessionClockText, sessionDayText } from "../js/sessions.js";

// ---------------------------------------------------------------------------------------------
// Words

const PICKUP_STATUS_WORDS = { draft: "Draft", published: "Published", reg_closed: "Registration closed",
  cancelled: "Cancelled", completed: "Completed", locked: "Attendance locked" };
const PICKUP_KNOWN_STATUSES = ["draft", "published", "reg_closed", "completed", "locked", "cancelled"];
const PICKUP_TIME_INPUTS = ["gather_time", "start_time", "end_time", "registration_opens_at", "registration_closes_at"];
// The fields of the form after the team, the venue and the time zone: name, label, kind of input,
// and the longest text for the two kinds that have one.
const PICKUP_INPUTS = [
  ["title", "Game title", "text", 200], ["field_label", "Field / location label", "text", 200],
  ["gather_time", "Gather time (optional)", "datetime-local"], ["start_time", "Kick-off time", "datetime-local"],
  ["end_time", "End time (optional)", "datetime-local"], ["capacity", "Player capacity (blank means unlimited)", "number"],
  ["registration_opens_at", "Registration opens (optional)", "datetime-local"],
  ["registration_closes_at", "Registration closes (optional)", "datetime-local"],
  ["kit_color", "Kit color (optional)", "text", 100],
];
// With the session screens on, two more fields under "More options" (migration 0012): who the game is
// against, and an address for this one session, shown in the place of a saved venue's.
const PICKUP_SESSION_INPUTS = [["opponent", "Opponent (optional)", "text", 100], ["address", "Address (optional)", "text", 200]];
// With the session screens on, the fields the form starts with; the others are under "More options".
// When to be there stands with the kick-off (the owner's request of 2026-12-10: a session needs no
// end; what players need is when to be there and when it starts). The end stays under More options.
const PICKUP_FIRST_INPUTS = ["title", "field_label", "gather_time", "start_time", "capacity"];
// The three changes of a game's state, and deleting a cancelled one, with the words of each one's
// confirmation step. A deleted game is archived (migration 0017): kept, and shown to nobody.
const PICKUP_STEPS = {
  publish: { heading: "Publish game", confirm: "publication", done: "Game published.",
    effect: "This makes the game visible to members and public game readers. Check the venue and local times before confirming." },
  close: { heading: "Close registration", confirm: "registration closure", done: "Registration closed.",
    effect: "This stops new registrations. Existing registrations are kept." },
  cancel: { heading: "Cancel game", confirm: "cancellation", done: "Game cancelled. Existing registrations were kept.",
    effect: "Cancellation keeps existing registrations for the record. A cancelled game cannot be finalized or generate attendance charges. This screen cannot reopen it." },
  delete: { heading: "Delete game", confirm: "deletion", done: "Game deleted.", busy: "Deleting the game…",
    effect: "After this nobody sees the game: it is on no list and its page does not open. The game and its sign-up list are kept as archived. No screen brings it back." },
};

const pickupText = (value) => typeof value === "string" ? value : "";
const pickupStatus = (value) => PICKUP_STATUS_WORDS[value] || "Unavailable";
/** A game can be changed until it is completed, locked or cancelled. */
const pickupEditable = (row) => ["draft", "published", "reg_closed"].includes(row?.status);
const pickupTitle = (row) => row.title.trim() || "Untitled pickup";
const pickupOptionLabel = (option, kind) => option.name.trim() || `Unnamed ${kind} (${option.id.slice(0, 8)})`;
const pickupTypeLabel = (type) => ({ training: "Training", friendly: "Game" })[type] || "Pickup";

/** What to tell the person about a failure. `changing`: it happened while a change was being sent. */
function pickupViewError(error, changing = false) {
  switch (error?.code) {
    case "access_denied": return "Pickup management requires administrator access or an organizer grant on the game's team. Your access could not be confirmed.";
    case "invalid_pickup": return "Check the highlighted game details before continuing.";
    case "pickup_conflict":
    case "decision_conflict":
    case "save_conflict": return "This game changed after you opened it. Reload and review its current details before trying again.";
    case "stale_request": return "This screen is no longer current. Reload games before continuing.";
    case "save_unconfirmed": return "We could not confirm whether the change was saved. Reload and check the game before retrying. For a new draft, look for it in the list to avoid creating a duplicate.";
    default: return changing
      ? "We could not confirm whether the change was saved. Reload and check the game before retrying. Leaving this page does not undo a change already sent."
      : "Pickup games could not be loaded. Check your connection and reload games.";
  }
}

/** Whether a game's kick-off is now or earlier. A time this browser cannot read counts as not yet. */
function pickupHasStarted(row) {
  // Without its fraction of a second, a stored instant is a date every browser reads.
  const kickoff = Date.parse(pickupText(row.start_time).replace(/\.\d+/, ""));
  return Number.isFinite(kickoff) && kickoff <= Date.now();
}

/** A stored instant as the screen shows it: "2030-06-15 13:00 (America/Los_Angeles)". */
function pickupClockText(value, zone) {
  if (!value) return "Not set";
  try { return `${pickupLocalInput(value, zone).replace("T", " ")} (${zone})`; }
  catch { return "Time unavailable"; }
}

// ---------------------------------------------------------------------------------------------
// What is drawn

/** The place under a field where its problem is written. */
function pickupFieldError(name) {
  return html`<p id="pickup-${name}-error" class="app-pickup-field-error" data-pickup-field-error="${name}" hidden></p>`;
}

// The schedule is available with or without presets, including while their separate read is pending.
const pickupSchedule = html`<a href="#/manage/drafts" data-pickup-drafts>Drafts from the schedule</a>`;

function pickupSessionsPageTemplate(admin = false, photographers = false) {
  return html`
    <section class="app-pickup app-pickup-sessions" aria-labelledby="pickup-heading">
      <header class="app-sessions-head app-pickup-head">
        <h1 id="pickup-heading">Manage sessions</h1>
        <button type="button" class="app-button app-pickup-primary" data-pickup-action="new">Create a session</button>
      </header>
      <div data-pickup-presets>${pickupSchedule}</div>
      <p data-pickup-status role="status" aria-live="polite" tabindex="-1"></p>
      <div data-pickup-error class="app-error" role="alert" tabindex="-1" hidden></div>
      <section class="app-state" data-pickup-editor tabindex="-1" aria-label="Session details" hidden></section>
      <section class="app-pickup-listing" aria-labelledby="pickup-list-title">
        <h2 id="pickup-list-title" class="app-visually-hidden">Sessions</h2>
        <p class="app-muted" data-pickup-page role="status"></p>
        <div data-pickup-list aria-busy="true"></div>
        <nav class="app-pickup-actions" aria-label="Session pages">
          <button type="button" class="app-button" data-pickup-action="previous">Previous page</button>
          <button type="button" class="app-button" data-pickup-action="next">Next page</button>
          <button type="button" class="app-button" data-pickup-action="reload">Reload games</button>
        </nav>
      </section>
      ${admin ? html`<nav aria-labelledby="pickup-tools" data-manage-links>
        <h2 id="pickup-tools">Admin tools</h2>
        <ul class="app-manage-links">
          <li><a href="#/admin/attendance">Attendance</a></li>
          <li><a href="#/admin/fees">Fees</a></li>
          <li><a href="#/admin/admins">Admins</a></li>
          ${photographers ? html`<li><a href="#/admin/photographers">Photographers</a></li>` : null}
        </ul>
      </nav>` : null}
    </section>
  `;
}

function pickupPageTemplate(sessions, admin = false, photographers = false) {
  if (sessions) return pickupSessionsPageTemplate(admin, photographers);
  return html`
    <section class="app-pickup" aria-labelledby="pickup-heading">
      <header class="app-state">
        <p class="app-eyebrow">Organize a game</p><h1 id="pickup-heading">Manage pickup games</h1>
        <p>Create a draft, review its local times, then publish it. Organizers manage only their assigned teams; fee overrides require an administrator.</p>
        <p class="app-muted">Member game browsing and registration are separate upcoming features. This screen manages pickup games only.</p>
      </header>
      <div class="app-pickup-actions">
        <button type="button" class="app-button app-pickup-primary" data-pickup-action="new">Create pickup</button>
        <button type="button" class="app-button" data-pickup-action="reload">Reload games</button>
      </div>
      <p data-pickup-status role="status" aria-live="polite" tabindex="-1"></p>
      <div data-pickup-error class="app-error" role="alert" tabindex="-1" hidden></div>
      <section class="app-state" aria-labelledby="pickup-list-title">
        <h2 id="pickup-list-title">Pickup games — newest created first</h2>
        <div data-pickup-list aria-busy="true"></div>
        <nav class="app-pickup-actions" aria-label="Pickup game pages">
          <button type="button" class="app-button" data-pickup-action="previous">Previous page</button>
          <p data-pickup-page></p>
          <button type="button" class="app-button" data-pickup-action="next">Next page</button>
        </nav>
      </section>
      <section class="app-state" data-pickup-editor tabindex="-1" aria-label="Pickup game details"></section>
    </section>
  `;
}

// A team organiser need not be a captain. Only admins are known here to have roster access;
// everyone else reaches it via the session page and its per-session canCheckIn decision.
function pickupSessionRowTemplate(row, venues, presets, admin) {
  const venue = row.venue_id ? venues.find((item) => item.id === row.venue_id) : null;
  const place = [venue ? pickupOptionLabel(venue, "venue") : null, row.field_label || null].filter(Boolean).join(" · ");
  const act = (action, label, filled = false) => html`<button type="button" class="app-button${filled ? " app-pickup-primary" : ""}"
    data-pickup-action="${action}" data-pickup-id="${row.id}">${label}</button>`;
  const live = ["published", "reg_closed"].includes(row.status);
  const publish = row.status === "draft" && !pickupHasStarted(row);
  const teams = row.teams || [];
  // Managed sessions return occupancy per team, not a headcount for an ungrouped list.
  const capacity = teams.length ? `${teams.reduce((sum, team) => sum + team.taken, 0)} / ${row.capacity ?? teams.reduce((sum, team) => sum + team.capacity, 0)}`
    : row.capacity == null ? "No player limit" : `Player limit: ${row.capacity}`;
  return html`
      <li class="app-pickup-row" data-pickup-row="${row.id}">
        <p class="app-pickup-row-top"><span data-pickup-when>${sessionDayText(row)} · ${sessionClockText(row.start_time, row.timezone, true)}</span>
          <strong data-pickup-state="${row.status}">${pickupStatus(row.status)}</strong></p>
        <h3 translate="${row.title.trim() ? "no" : "yes"}">${pickupTitle(row)}</h3>
        <p class="app-muted"><span data-pickup-type>${pickupTypeLabel(row.game_type)}</span> · <span translate="${place ? "no" : "yes"}">${place || "Place to be confirmed"}</span></p>
        ${row.status === "cancelled" ? html`<p class="app-pickup-reason">Cancellation reason: ${row.cancellation_reason || "Not recorded"}</p>` : null}
        <div class="app-pickup-actions">
          <strong data-pickup-capacity>${capacity}${teams.length ? html` · <span>${teams.length === 1 ? "1 team" : `${teams.length} teams`}</span>` : null}</strong>
          ${publish ? act("publish", "Review publication", true)
            : live && admin ? html`<a class="app-button app-sessions-primary" href="#/sessions/${row.id}/check-in" data-pickup-roster>Open the roster</a>`
            : live ? html`<a class="app-button app-sessions-primary" href="#/sessions/${row.id}" data-pickup-session-page>Open the list</a>`
            : act("open", pickupEditable(row) ? "Edit details" : "View details", true)}
          <details class="app-pickup-more" data-pickup-more><summary>More</summary>
            ${teams.length ? html`<p data-pickup-teams-line>Teams: ${teams.map((team) => `${team.name} ${team.taken}/${team.capacity}`).join(" · ")}</p>` : null}
            <div class="app-pickup-actions">
              ${live && admin ? html`<a class="app-button" href="#/sessions/${row.id}" data-pickup-session-page>Session page</a>` : null}
              ${publish || live ? act("open", "Edit details") : null}
              ${row.status === "published" ? act("close", "Close registration") : null}
              ${pickupEditable(row) ? act("cancel", "Cancel game") : null}
              ${act("copy", "Copy to a new date")}
              ${presets ? act("preset", "Save as a preset") : null}
              ${row.status === "cancelled" ? act("delete", "Delete game") : null}
            </div>
          </details>
        </div>
      </li>`;
}

/** One game of the list, with the buttons its state allows. With the session screens on, a row is drawn by pickupSessionRowTemplate. */
function pickupRowTemplate(row, venues, sessions, presets, admin) {
  if (sessions) return pickupSessionRowTemplate(row, venues, presets, admin);
  const venue = row.venue_id ? venues.find((item) => item.id === row.venue_id) : null;
  return html`
      <li class="app-pickup-row">
        <h3>${pickupTitle(row)}</h3><p><strong>${pickupStatus(row.status)}</strong></p>
        <p>Gather: ${pickupClockText(row.gather_time, row.timezone)}<br>Kick-off: ${pickupClockText(row.start_time, row.timezone)}</p>
        <p>${venue ? pickupOptionLabel(venue, "venue") : "No saved venue"}${row.field_label ? ` · ${row.field_label}` : ""}</p>
        ${row.status === "cancelled" ? html`<p class="app-pickup-reason">Cancellation reason: ${row.cancellation_reason || "Not recorded"}</p>` : null}
        <div class="app-pickup-actions">
          <button type="button" class="app-button" data-pickup-action="open" data-pickup-id="${row.id}">${pickupEditable(row) ? "Edit details" : "View details"}</button>
          ${row.status === "draft" ? html`<button type="button" class="app-button" data-pickup-action="publish" data-pickup-id="${row.id}">Review publication</button>` : null}
          ${row.status === "published" ? html`<button type="button" class="app-button" data-pickup-action="close" data-pickup-id="${row.id}">Close registration</button>` : null}
          ${pickupEditable(row) ? html`<button type="button" class="app-button" data-pickup-action="cancel" data-pickup-id="${row.id}">Cancel game</button>` : null}
        </div>
      </li>`;
}

/** A game that can no longer be changed: completed, locked or cancelled. */
function pickupReadOnlyTemplate(row) {
  return html`<h2>${pickupTitle(row)}</h2><p><strong>${pickupStatus(row.status)}</strong> — read only</p>
        <p>Gather: ${pickupClockText(row.gather_time, row.timezone)}<br>Kick-off: ${pickupClockText(row.start_time, row.timezone)}<br>End: ${pickupClockText(row.end_time, row.timezone)}</p>
        <p>Cancellation reason: ${row.cancellation_reason || "Not recorded"}</p><p class="app-pickup-notes">${row.notes || "No notes"}</p>
        <button type="button" class="app-button" data-pickup-action="discard">Close details</button>`;
}

/** What the form is called: by what is being done and, with sessions, by the type of what is edited. */
function pickupFormHeading(row, copy, sessions, preset = null, editing = false) {
  if (editing) return "Edit preset";
  if (!sessions) return row ? "Edit pickup game" : "Create a pickup draft";
  if (row) return row.game_type === "friendly" ? "Edit game" : `Edit ${pickupTypeLabel(row.game_type).toLowerCase()} session`;
  return preset ? "New draft from a preset" : copy ? "Copy to a new date" : "Create a session draft";
}

/**
 * The details form: for a new draft (`row` null) or for the game `row`. Its values are filled in
 * afterwards. With sessions it also has the type (chosen once, for a new draft) and the teams.
 * `copy` is the session a new draft is copied from. `preset` is the preset whose details `copy`
 * holds, with its times already set for the day the draft is for. With `editing` the form
 * changes that preset (migration 0026) and makes no draft: the preset's name stands first, and
 * what a preset does not keep, a fee and an opponent, is not asked for.
 */
function pickupFormTemplate(row, options, { sessions = false, copy = null, preset = null, editing = false } = {}) {
  // The name is the preset's, not the session's: the details read from the form leave it out.
  const nameField = !editing ? null : html`<div class="app-pickup-preset-name" data-pickup-preset-name><label for="pickup-preset_name">Preset name</label>
              <input id="pickup-preset_name" name="preset_name" type="text" maxlength="${PRESET_LIMITS.name}" value="${preset.name}" aria-describedby="pickup-preset_name-error">${pickupFieldError("preset_name")}</div>`;
  const input = ([name, label, type, max]) => html`<div><label for="pickup-${name}">${label}</label>
                <input id="pickup-${name}" name="${name}" type="${type}" maxlength="${max ? max * 2 : 100}" aria-describedby="pickup-${name}-error">${pickupFieldError(name)}</div>`;
  const typeField = !sessions ? null : row ? html`<p data-pickup-type-fixed>Type: ${pickupTypeLabel(row.game_type)}. The type is fixed once a session is created.</p>`
                : html`<div><label for="pickup-game_type">Session type</label><select id="pickup-game_type" name="game_type">
                  ${PICKUP_SESSION_TYPES.map((type) => html`<option value="${type}">${pickupTypeLabel(type)}</option>`)}</select></div>`;
  const teamField = html`<div><label for="pickup-team_id">Organizing team</label><select id="pickup-team_id" name="team_id" aria-describedby="pickup-team_id-error">
                ${options.can_override_fee ? html`<option value="">No team (administrator only)</option>` : null}
                ${options.teams.map((team) => html`<option value="${team.id}">${pickupOptionLabel(team, "team")}</option>`)}</select>${pickupFieldError("team_id")}</div>`;
  const venueField = html`<div><label for="pickup-venue_id">Saved venue (optional)</label><select id="pickup-venue_id" name="venue_id" aria-describedby="pickup-venue_id-error">
                <option value="">No saved venue — use the location label</option>${options.venues.map((venue) => html`<option value="${venue.id}">${pickupOptionLabel(venue, "venue")}</option>`)}</select>${pickupFieldError("venue_id")}</div>`;
  const zoneField = html`<div><label for="pickup-timezone">IANA timezone</label><input id="pickup-timezone" name="timezone" type="text" maxlength="100" aria-describedby="pickup-timezone-help pickup-timezone-error">
                <p id="pickup-timezone-help" class="app-muted">All times below use this timezone, not your browser's. A saved venue sets it automatically. Review the times if you change venue or timezone.</p>${pickupFieldError("timezone")}</div>`;
  const feeField = options.can_override_fee ? html`<div><label for="pickup-fee_override">Game fee override (optional, administrator only)</label>
                <input id="pickup-fee_override" name="fee_override" type="number" aria-describedby="pickup-fee-help pickup-fee_override-error">
                <p id="pickup-fee-help" class="app-muted">Blank inherits the applicable fee schedule; 0 makes the game free.</p>${pickupFieldError("fee_override")}</div>`
                : html`<p>Fee override: ${row?.fee_override == null ? "Inherited from the fee schedule" : row.fee_override}. Only an administrator can change fees.</p>`;
  const teamsField = !sessions ? null : html`<fieldset class="app-pickup-teams" data-pickup-teams><legend>Teams (optional)</legend>
              <p class="app-muted">Leave empty for one plain sign-up list. With teams, each player joins a team, and the session's limit is the sum of the team limits.</p>
              <p class="app-muted" data-pickup-teams-outside-help>Tick “Another club's team” for a team that another club brings and collects the fees for.</p>
              <div data-pickup-team-rows></div>
              <button type="button" class="app-button" data-pickup-action="team-add">Add a team</button>
              ${pickupFieldError("teams")}</fieldset>`;
  const notesField = html`<label for="pickup-notes">Operational notes (optional)</label><textarea id="pickup-notes" name="notes" rows="4" maxlength="8000" aria-describedby="pickup-notes-help pickup-notes-error"></textarea>
            <p id="pickup-notes-help" class="app-muted">Published game notes may be visible to signed-in members. Do not include medical or personal contact details.</p>${pickupFieldError("notes")}`;
  // With the session screens on, the form starts with what every session needs: its type, name,
  // place, when to be there, kick-off and limit, then its teams. What is set once in a while (the
  // organising team, a saved venue and its time zone, the end, when sign-up opens and closes,
  // the kit, a fee of its own, the notes) is under "More options". (The owner's request of
  // 2026-12-08: the form was sixteen fields in a row.)
  const first = PICKUP_INPUTS.filter(([name]) => PICKUP_FIRST_INPUTS.includes(name));
  const rest = PICKUP_INPUTS.filter(([name]) => !PICKUP_FIRST_INPUTS.includes(name));
  return html`<h2>${pickupFormHeading(row, copy, sessions, preset, editing)}</h2>
        <p>${editing ? "Saving changes the preset. Sessions and drafts made from it earlier stay as they are."
          : row ? "Saving details does not change this game's publication status." : "A new game is private until you separately confirm publication."}</p>
        ${editing ? html`<p data-pickup-preset-edit-note>A preset keeps the weekday and the clock times, not the date. The times below are those of its next day: to move it to another weekday, pick a date on that weekday.</p>`
          : preset ? html`<p data-pickup-preset-note>The details come from the preset "${preset.name}". Kick-off is set for ${
          pickupClockText(copy.start_time, copy.timezone)}: check the date before saving.</p>` : copy ? html`<p data-pickup-copy-note>The details are copied from "${pickupTitle(copy)}" and every time is moved one week later. Check the dates before saving.${
          (copy.teams || []).length ? " Each team keeps the limit it has now, including any place an organiser added: check the limits too." : ""}</p>` : null}
        <form data-pickup-form autocomplete="off" novalidate>
          <fieldset><legend>Game details</legend>
            ${nameField}
            ${sessions ? html`<div class="app-pickup-grid">
              ${typeField}
              ${first.map(input)}
            </div>
            ${teamsField}
            <details class="app-pickup-options" data-pickup-options>
              <summary>More options</summary>
              <div class="app-pickup-grid">
                ${PICKUP_SESSION_INPUTS.filter(([name]) => !(editing && name === "opponent")).map(input)}
                ${teamField}
                ${venueField}
                ${zoneField}
                ${rest.map(input)}
                ${editing ? null : feeField}
              </div>
              ${notesField}
            </details>` : html`<div class="app-pickup-grid">
              ${teamField}
              ${venueField}
              ${zoneField}
              ${PICKUP_INPUTS.map(input)}
              ${feeField}
            </div>
            ${notesField}`}
            <div class="app-pickup-actions"><button type="submit" class="app-button app-pickup-primary">${editing ? "Save preset" : row ? "Save details" : "Save draft"}</button>
              <button type="button" class="app-button" data-pickup-action="discard">Discard unsaved changes</button></div>
          </fieldset>
          <div data-pickup-recovery class="app-error" hidden><p>Reloading discards this draft. Check the current game before retrying a change; a lost response does not undo it.</p>
            <button type="button" class="app-button" data-pickup-action="recover">Reload games to check</button></div>
        </form>`;
}

/**
 * Whether a session has anything of what the form keeps under "More options". The part starts
 * open for such a session, so that what is set is seen.
 */
function pickupHasOptions(source) {
  return Boolean(source && (source.venue_id || source.end_time || source.registration_opens_at
    || source.registration_closes_at || (source.kit_color && source.game_type !== "friendly")
    || source.fee_override != null || source.notes
    || source.opponent || source.address
    || (source.timezone && source.timezone !== "America/Los_Angeles")));
}

/**
 * Where the form asks for the kit colour. Players of a game ask what to wear, so for a game the
 * field stands with the first fields; for a pickup or a training it stays under "More options".
 * (2026-12-12: a game drafted from the schedule was published without its kit, and the field was
 * folded away where nobody looked.)
 */
function pickupPlaceKit(form, type) {
  const field = form?.querySelector('[name="kit_color"]')?.closest("div");
  const first = form?.querySelector("fieldset > .app-pickup-grid");
  const folded = form?.querySelector("[data-pickup-options] > .app-pickup-grid");
  if (!field || !first || !folded) return;   // the pickup screen without sessions has one list of fields
  if (type === "friendly") first.append(field);
  else if (!folded.contains(field)) folded.querySelector('[name="registration_closes_at"]').closest("div").after(field);
}

/**
 * One team of the form: its name, its limit, and whether it is another club's. `team.id` is set
 * for a team the session already has. The tick is set by addTeamRow, after the row is drawn.
 */
function pickupTeamTemplate(team, number) {
  return html`<div class="app-pickup-team" data-pickup-team data-team-id="${team?.id || ""}">
      <label>Team name <input type="text" data-team-name maxlength="${PICKUP_TEAM_LIMITS.name}" value="${team?.name ?? `Team ${number}`}"></label>
      <label>Limit <input type="number" data-team-capacity min="1" max="${PICKUP_TEAM_LIMITS.capacity}" value="${team?.capacity ?? 11}"></label>
      <label class="app-pickup-team-outside"><input type="checkbox" data-team-outside>Another club's team</label>
      <button type="button" class="app-button" data-pickup-action="team-remove">Remove</button></div>`;
}

/**
 * The confirmation step of publish, close or cancel: what it does, and for a cancellation its reason.
 * With the session screens on, publishing shows the kit colour. A game that has none is asked for
 * it here: every game passes this step, whichever way its draft was made (the form, a copy, a
 * preset, the schedule), and players of a game ask what to wear.
 */
function pickupConfirmTemplate(row, action, sessions = false) {
  const step = PICKUP_STEPS[action];
  const publishing = sessions && action === "publish";
  return html`<h2>${step.heading}: ${pickupTitle(row)}</h2>
      <p>Gather: ${pickupClockText(row.gather_time, row.timezone)}<br>Kick-off: ${pickupClockText(row.start_time, row.timezone)}${
        publishing && row.kit_color ? html`<br>Kit: ${row.kit_color}` : null}</p>
      <p>${step.effect}</p>
      <form data-pickup-transition autocomplete="off" novalidate><fieldset><legend>Confirm the change</legend>
        ${publishing && row.game_type === "friendly" && !row.kit_color ? html`<label for="pickup-publish-kit">Kit color</label>
          <input id="pickup-publish-kit" name="kit_color" type="text" maxlength="${PICKUP_LIMITS.kit_color * 2}" data-pickup-publish-kit
            aria-describedby="pickup-publish-kit-help pickup-kit_color-error">
          <p id="pickup-publish-kit-help" class="app-muted">This game has no kit color yet, and players ask what to wear. Type it here to publish the game with it. Left empty, the game's page says that the kit is to be confirmed.</p>${pickupFieldError("kit_color")}` : null}
        ${action === "cancel" ? html`<label for="pickup-reason">Cancellation reason (required)</label><textarea id="pickup-reason" name="reason" rows="3" maxlength="4000" required aria-describedby="pickup-reason-error"></textarea>
          <p class="app-muted">This reason appears on the game. Do not include private personal information.</p>${pickupFieldError("reason")}` : null}
        <div class="app-pickup-actions"><button type="submit" class="app-button app-pickup-primary">Confirm ${step.confirm}</button>
          <button type="button" class="app-button" data-pickup-action="discard">Go back without changing the game</button></div>
      </fieldset><div data-pickup-recovery class="app-error" hidden><p>Reload and check the current game before trying again.</p>
        <button type="button" class="app-button" data-pickup-action="recover">Reload games to check</button></div></form>`;
}

// ---------------------------------------------------------------------------------------------
// The screen

/**
 * Draws the screen into `mainEl` and returns the function that removes it.
 *
 * `service` is the pickup service of app/js/pickup.js (or a stand-in with the same four calls).
 * `context` comes from the router: `signal` is aborted and `isCurrent()` turns false when the
 * person leaves the screen. The returned function has `refreshAccess()`, which the app calls after
 * the account's access may have changed.
 *
 * `sessions: true` makes it the "Manage sessions" screen (see the top of this file); the service
 * must then be one made with `sessions: true` as well.
 */
// `presets` is the preset service (js/presets.js), given to an admin when sessions are on. With it
// the screen lists the presets, starts a draft from one, and keeps a session under a name
// (views/presets.js).
export function pickupView(mainEl, { service, context = {}, sessions = false, presets = null, admin = false,
  photographers = false } = {}) {
  let disposed = false;

  // The list.
  let options = null;            // the teams and venues this account may use, as last read
  let rows = [];                 // the games of the page on show
  let offset = 0;                // where that page starts
  let hasMore = false;           // whether there is a next page
  let loading = false;           // a read of the list is on its way
  let ready = false;             // the list on show can be acted on
  let generation = 0;            // goes up with every read: an answer to an older read is dropped
  let readController = null;

  // The editor: null, or what is open in it.
  //   { kind: "details", row, busy, uncertain, formOriginalRow, initialTimezone, initialTimes }
  //   { kind: "transition", row, action, busy, uncertain }
  // `busy`: its change is on its way. `uncertain`: the answer was lost.
  let editor = null;
  let writeController = null;
  // After a lost answer or a failed read, the list must be read from its first page before
  // anything else can be done.
  let recoveryRequired = false;

  // A check, asked for by the app, of whether this account's access is still what the list shows.
  let checkingAccess = false;
  let accessGeneration = 0;
  let accessController = null;

  const routeCurrent = () => !disposed && !context.signal?.aborted
    && (typeof context.isCurrent !== "function" || context.isCurrent());
  if (!routeCurrent()) return () => {};

  mount(mainEl, pickupPageTemplate(sessions, admin === true, photographers === true));
  const section = mainEl.querySelector(".app-pickup");
  const list = section.querySelector("[data-pickup-list]");
  const panel = section.querySelector("[data-pickup-editor]");
  const status = section.querySelector("[data-pickup-status]");
  const failure = section.querySelector("[data-pickup-error]");
  const page = section.querySelector("[data-pickup-page]");
  const available = ["options", "list", "save", "transition"].every((key) => typeof service?.[key] === "function");
  const current = () => routeCurrent() && mainEl.contains(section) && section.isConnected;
  const button = (action) => section.querySelector(`[data-pickup-action="${action}"]`);
  let presetsPart = null;        // the presets block, when this account is given the preset service

  /**
   * Says what happened. A plain message goes to the status line. A problem goes to the error box,
   * and `confirmed` then keeps on the status line what did succeed before it.
   */
  function announce(message = "", error = false, focus = false, confirmed = "") {
    status.textContent = error ? confirmed : message;
    failure.textContent = error ? message : "";
    failure.hidden = !error;
    if (focus) (error ? failure : status).focus();
  }

  /** Empties every field under `root`, so that nothing typed outlives the form it was typed in. */
  function clearInputs(root) {
    for (const input of root.querySelectorAll("input, textarea, select")) {
      input.value = "";
      if ("defaultValue" in input) input.defaultValue = "";
    }
  }

  function emptyEditor() {
    clearInputs(panel); editor = null;
    mount(panel, html`<h2>Game details</h2><p>Create a draft or open a game above. Unsaved details stay only on this page; leaving it or signing out discards them.</p>`);
    panel.setAttribute("aria-busy", "false");
    // With the session screens on the form stands above the list, and is not there until it is opened.
    panel.hidden = sessions === true;
  }

  /** Switches every button on or off for the state the screen is in. Called after each change of state. */
  function controls() {
    const blocked = !available || loading || checkingAccess || Boolean(editor);
    button("new").disabled = blocked || !ready || recoveryRequired;
    button("reload").disabled = blocked;
    button("previous").disabled = blocked || !ready || recoveryRequired || offset === 0;
    button("next").disabled = blocked || !ready || recoveryRequired || !hasMore;
    for (const action of list.querySelectorAll("button")) action.disabled = blocked || recoveryRequired || action.dataset.empty === "true";
    if (sessions) {
      const onePage = !offset && !hasMore;
      button("previous").hidden = onePage;
      button("next").hidden = onePage;
    }
    const fieldset = panel.querySelector("fieldset");
    if (fieldset) fieldset.disabled = Boolean(editor?.busy || editor?.uncertain || checkingAccess);
    const recover = panel.querySelector('[data-pickup-action="recover"]');
    if (recover) recover.disabled = Boolean(editor?.busy || checkingAccess);
    presetsPart?.lock(blocked || !ready || recoveryRequired);
  }

  // ---- The list

  let group = "upcoming";
  function renderRows(selectId = null) {
    const number = Math.floor(offset / PICKUP_LIMITS.page) + 1;
    const items = (records) => html`<ul class="app-pickup-rows">${records.map((row) =>
      pickupRowTemplate(row, options.venues, sessions, Boolean(presetsPart), admin === true))}</ul>`;
    if (!sessions) {
      page.textContent = `Page ${number} · ${rows.length} shown`;
      mount(list, rows.length ? items(rows) : html`<p>No pickup games on this page. Create a draft to start.</p>`);
      return;
    }
    // The API pages by creation, not status. Label the scope, keep paging outside the
    // filter, and never strand someone on an empty group when a page changes.
    page.textContent = offset || hasMore ? `Page ${number} · Filter this page` : "";
    if (!rows.length) {
      mount(list, html`<p>No sessions on this page. Create a draft to start.</p>`);
      return;
    }
    const groups = { upcoming: [], drafts: [], past: [] };
    for (const row of rows) {
      const key = row.status === "draft" ? "drafts" : pickupEditable(row) && !pickupHasStarted(row) ? "upcoming" : "past";
      groups[key].push(row);
      if (row.id === selectId) group = key;
    }
    const labels = { upcoming: "Coming up", drafts: "Drafts", past: "Past & cancelled" };
    const keys = Object.keys(groups);
    if (!groups[group].length) group = keys.find((key) => groups[key].length);
    const kickoff = (row) => Date.parse(row.start_time);
    if (group !== "drafts") groups[group].sort((a, b) => (kickoff(a) - kickoff(b)) * (group === "past" ? -1 : 1));
    mount(list, html`<div class="app-pickup-groups" role="group" aria-label="Session status">
      ${keys.map((key) => html`<button type="button" data-pickup-action="group" data-pickup-group="${key}"
        aria-pressed="${String(group === key)}" data-empty="${String(!groups[key].length)}"><span>${labels[key]}</span> <span>${groups[key].length}</span></button>`)}
    </div>${items(groups[group])}`);
  }

  function checkedOptions(value) {
    if (!value || typeof value.can_override_fee !== "boolean" || !Array.isArray(value.teams)
        || !Array.isArray(value.venues)) throw new Error("invalid options");
    return value;
  }

  /** The service is a stand-in in tests and could be anything: the page is checked before it is shown. */
  function checkedPage(result) {
    if (!result || !Array.isArray(result.rows) || result.rows.length > PICKUP_LIMITS.page || typeof result.hasMore !== "boolean"
        || result.rows.some((row) => !row || typeof row.id !== "string" || typeof row.title !== "string"
          || typeof row.updated_at !== "string" || !PICKUP_KNOWN_STATUSES.includes(row.status))
        || new Set(result.rows.map((row) => row.id)).size !== result.rows.length) throw new Error("invalid games");
    return result;
  }

  /** This account may not manage pickup (any more): nothing is shown, and only a reload leads on. */
  function denyAccess() {
    options = null; rows = []; ready = false; hasMore = false; recoveryRequired = true;
    emptyEditor(); mount(list, html`<p>Pickup management access could not be confirmed. Reload games after your access has been restored.</p>`);
    page.textContent = "";
  }

  /** Reads the options and one page of games. `confirmed` is the result of a change to keep on show. */
  async function loadPage(nextOffset = offset, confirmed = "", selectId = null) {
    if (!current() || !available || editor || checkingAccess) return;
    const paging = sessions && !confirmed && nextOffset !== offset;
    // After a lost answer, a new draft may be at the top of the first page: look there.
    if (recoveryRequired) nextOffset = 0;
    if (sessions) page.textContent = "";
    const ticket = ++generation;
    readController?.abort();
    const controller = new AbortController(); readController = controller;
    loading = true; ready = false; rows = []; offset = nextOffset; hasMore = false;
    recoveryRequired = true;   // until this read has succeeded
    announce(confirmed); mount(list, html`<p role="status">Loading pickup games…</p>`);
    list.setAttribute("aria-busy", "true"); controls();
    const active = () => current() && ticket === generation && !controller.signal.aborted;
    try {
      const nextOptions = checkedOptions(await service.options({ signal: controller.signal }));
      if (!active()) return;
      const result = checkedPage(await service.list({ offset, signal: controller.signal }));
      if (!active()) return;
      options = nextOptions; rows = result.rows; hasMore = result.hasMore; ready = true; recoveryRequired = false;
      renderRows(selectId); announce(confirmed, false, Boolean(confirmed));
    } catch (error) {
      if (!active()) return;
      if (error?.code === "access_denied") denyAccess();
      else mount(list, html`<p>No games are available. Use Reload games to try again.</p>`);
      announce(pickupViewError(error), true, Boolean(confirmed), confirmed);
    } finally {
      if (active()) {
        loading = false; list.setAttribute("aria-busy", "false"); controls();
        if (paging) (list.querySelector('[data-pickup-group][aria-pressed="true"]') || button("reload")).focus();
      }
    }
  }

  // ---- The editor: one game's details

  /** Puts a game's values (or the starting values of a new draft) into the form and sets its limits. */
  function fillForm(form, row) {
    for (const name of ["title", "team_id", "venue_id", "field_label", "timezone", "capacity", "kit_color", "notes", "fee_override",
      "opponent", "address"]) {
      const input = form.elements.namedItem(name);
      if (input) input.value = row?.[name] == null ? "" : String(row[name]);
    }
    const team = form.elements.namedItem("team_id");
    if (!row && !options.can_override_fee && options.teams.length) team.value = options.teams[0].id;

    // A saved venue decides the time zone. If its zone changed since the game was saved, the times
    // are shown in the new zone: the same instants, at other hours on the clock.
    const venue = options.venues.find((item) => item.id === row?.venue_id);
    const timezone = venue?.timezone || row?.timezone || "America/Los_Angeles";
    form.elements.namedItem("timezone").value = timezone;
    editor.formOriginalRow = row ? { ...row, timezone } : null;
    editor.initialTimezone = timezone;

    // A date-and-time field keeps milliseconds; the database keeps microseconds. What each field
    // shows is remembered beside the full value, so that a time left alone is sent back whole.
    editor.initialTimes = {};
    for (const name of PICKUP_TIME_INPUTS) {
      const full = row?.[name] ? pickupLocalInput(row[name], timezone) : "";
      const input = form.elements.namedItem(name);
      input.value = full.replace(/(\.\d{3})\d+$/, "$1");
      editor.initialTimes[name] = { full, displayed: input.value };
    }

    form.elements.namedItem("timezone").readOnly = Boolean(form.elements.namedItem("venue_id").value);
    form.elements.namedItem("title").required = true;
    form.elements.namedItem("start_time").required = true;
    form.elements.namedItem("timezone").required = true;
    form.elements.namedItem("capacity").min = "1"; form.elements.namedItem("capacity").max = "10000";
    for (const name of PICKUP_TIME_INPUTS) form.elements.namedItem(name).step = "any";
    const fee = form.elements.namedItem("fee_override");
    if (fee) { fee.min = "0"; fee.max = "99999999.99"; fee.step = "0.01"; }
    if (row && timezone !== row.timezone) {
      announce("The saved venue's timezone changed. Times below show the existing instants in its current timezone. Review every time before saving.", true);
    }
  }

  // ---- The editor: the teams of a session

  /** Adds one team to the form: a team the session has, or a new one named "Team N" with a limit of 11. */
  function addTeamRow(team = null) {
    const rowsEl = panel.querySelector("[data-pickup-team-rows]");
    if (!rowsEl || rowsEl.children.length >= PICKUP_TEAM_LIMITS.teams) return;
    const holder = document.createElement("div");
    mount(holder, pickupTeamTemplate(team, rowsEl.children.length + 1));
    // A new team is the club's own; a team the session has keeps what the database says of it.
    holder.firstElementChild.querySelector("[data-team-outside]").checked = team?.outside === true;
    rowsEl.append(holder.firstElementChild);
  }

  /** The teams as the form holds them, unchecked. */
  function formTeams() {
    return [...panel.querySelectorAll("[data-pickup-team]")].map((rowEl) => ({ id: rowEl.dataset.teamId || null,
      name: rowEl.querySelector("[data-team-name]").value, capacity: rowEl.querySelector("[data-team-capacity]").value,
      outside: rowEl.querySelector("[data-team-outside]").checked }));
  }

  /** With teams the session's limit is their sum, so the single limit is shown and not typed. */
  function syncCapacity() {
    const input = panel.querySelector('[name="capacity"]');
    const teams = formTeams();
    if (!input) return;
    input.readOnly = teams.length > 0;
    if (teams.length) input.value = String(teams.reduce((sum, team) => sum + (Number(team.capacity) || 0), 0));
  }

  /**
   * Opens the details of `row`, or the form of a new draft. `copy` is a session whose details
   * start a new draft one week later; `row` stays null for it. With `preset`, `copy` holds that
   * preset's details with the times already set, and nothing is moved. With `editing` the form
   * changes that preset and makes no draft.
   */
  function openEditor(row = null, copy = null, preset = null, editing = false) {
    if (!current() || editor || !ready || loading || checkingAccess || recoveryRequired) return;
    const source = row || copy;
    if (source && (copy || pickupEditable(source)) && ((source.team_id && !options.teams.some((team) => team.id === source.team_id))
        || (source.venue_id && !options.venues.some((venue) => venue.id === source.venue_id)))) {
      announce(editing ? "This preset's team or venue is not available in the current options, so it cannot be changed here. Delete it, and save it again from a current session."
        : preset ? "This preset's team or venue is not available in the current options, so no draft can start from it. Save the preset again from a current session."
        : copy ? "This session's team or venue is not available in the current options, so it cannot be copied. Reload games and check."
        : "This game's team or venue is not available in the current options. Reload games before editing; no details have been changed.", true, true);
      return;
    }
    editor = { kind: "details", row: row ? { ...row } : null, busy: false, uncertain: false, preset: editing ? preset : null };
    announce("");
    if (row && !pickupEditable(row)) mount(panel, pickupReadOnlyTemplate(row));
    else {
      mount(panel, pickupFormTemplate(row, options, { sessions, copy, preset, editing }));
      try {
        const form = panel.querySelector("form");
        fillForm(form, source);
        const more = panel.querySelector("[data-pickup-options]");
        if (more) more.open = pickupHasOptions(source);
        if (sessions) {
          // A copy takes the teams' names and limits, as new teams of the new draft.
          for (const team of source?.teams || []) addTeamRow(copy ? { ...team, id: null } : team);
          syncCapacity();
        }
        if (copy) {
          // A copy is a new draft: no stored instants to preserve, and every local time moves a week.
          // A preset's times are already those of the day the draft is for.
          editor.formOriginalRow = null;
          for (const name of PICKUP_TIME_INPUTS) {
            const input = form.elements.namedItem(name);
            if (!preset) input.value = pickupShiftLocal(input.value, 7);
            editor.initialTimes[name] = { full: input.value, displayed: input.value };
          }
          form.elements.namedItem("game_type").value = PICKUP_SESSION_TYPES.includes(copy.game_type) ? copy.game_type : "pickup";
        }
        if (sessions) pickupPlaceKit(form, row ? row.game_type : form.elements.namedItem("game_type")?.value);
      }
      catch { emptyEditor(); announce("The game details could not be opened safely. Reload games and try again.", true, true); }
    }
    if (editor) panel.hidden = false;
    controls(); panel.focus();
  }

  // ---- The editor: confirming a change of state

  function openTransition(row, action) {
    if (!current() || editor || !ready || loading || checkingAccess || recoveryRequired) return;
    // A cancelled game can only be deleted, and only a cancelled game can be: that is the session screens' button.
    if (action === "delete" ? !sessions || row.status !== "cancelled" : !pickupEditable(row)) return;
    if ((action === "publish" && row.status !== "draft") || (action === "close" && row.status !== "published")) return;
    // The database publishes a game only before its kick-off, and answers a late attempt the way it
    // answers a game that someone else changed. Said here, the reason is the true one.
    if (action === "publish" && pickupHasStarted(row)) {
      announce("This game's kick-off time has passed, so it cannot be published. Edit its details and choose a kick-off time that is still to come.", true, true);
      return;
    }
    editor = { kind: "transition", row: { ...row }, action, busy: false, uncertain: false };
    mount(panel, pickupConfirmTemplate(row, action, sessions));
    panel.hidden = false;
    announce(""); controls(); panel.focus();
  }

  // ---- Sending what the editor holds

  /** Writes each field's problem under it (none clears them) and moves to the first field with one. */
  function fieldErrors(errors = {}) {
    for (const output of panel.querySelectorAll("[data-pickup-field-error]")) {
      const name = output.dataset.pickupFieldError;
      const message = pickupText(errors[name]); output.textContent = message; output.hidden = !message;
      const input = panel.querySelector(`[name="${name}"]`);
      input?.setAttribute("aria-invalid", String(Boolean(message)));
    }
    if (pickupText(errors._form)) announce(errors._form, true);
    const wrong = panel.querySelector('[aria-invalid="true"]');
    // A field under "More options" is shown before the keyboard is put in it.
    const folded = wrong?.closest("details");
    if (folded) folded.open = true;
    wrong?.focus();
  }

  /** The details the form holds, checked, and with sessions its teams: { data, teams }; null after showing what is wrong. */
  function readDetails(form, state) {
    const values = Object.fromEntries(new FormData(form));
    let teams = null;
    if (sessions) {
      teams = pickupTeams(formTeams());
      if (!teams) {
        announce("Check the teams before continuing.", true);
        fieldErrors({ teams: "Give each team a name and a limit from 1 to 200. Names must differ." }); return null;
      }
      // The limit of a session with teams is their sum; the service sets it.
      if (teams.length) values.capacity = "";
    }
    if (values.timezone === state.initialTimezone) {
      for (const name of PICKUP_TIME_INPUTS) {
        if (values[name] === state.initialTimes[name].displayed) values[name] = state.initialTimes[name].full;
      }
    }
    const checked = validatePickupDetails(values, { ...options, originalRow: state.formOriginalRow });
    if (Object.keys(checked.errors).length) {
      announce("Check the highlighted game details before continuing.", true); fieldErrors(checked.errors); return null;
    }
    return { data: checked.data, teams };
  }

  /** The reason typed for a cancellation; null after asking for one. */
  function readReason(form) {
    const reason = form.elements.namedItem("reason").value.trim();
    if (!reason || [...reason].length > 2000) {
      announce("Enter a cancellation reason before confirming.", true);
      fieldErrors({ reason: "Enter a reason of 1–2000 characters." }); return null;
    }
    return reason;
  }

  /**
   * Sends the form of a preset that is being changed (migration 0026). Nothing is made or changed
   * on the list of sessions. A name in use, or details the database refuses, leave the form open
   * for a correction. When the preset was changed or deleted by someone else meanwhile, or the
   * answer was lost, the form is closed and the presets are read again, with what happened under
   * them: the preset on show is then the one there is.
   */
  async function submitPreset(form, state, data, teams) {
    const name = presetName(form.elements.namedItem("preset_name")?.value ?? "");
    if (!name) {
      announce("Check the preset's name before continuing.", true);
      fieldErrors({ preset_name: "Give the preset a name of 1 to 60 characters." }); return;
    }
    let details;
    try { details = pickupPresetDetails(data, { type: form.elements.namedItem("game_type")?.value, teams, options }); }
    catch (error) {
      announce("Check the highlighted game details before continuing.", true); fieldErrors(error?.fields || {}); return;
    }
    const controller = new AbortController(); writeController = controller;
    const ticket = generation;
    state.busy = true; panel.setAttribute("aria-busy", "true"); controls();
    announce("Saving the preset…");
    const active = () => current() && editor === state && ticket === generation && !controller.signal.aborted;
    try {
      const saved = await presets.update(state.preset, name, details, { signal: controller.signal });
      if (!active()) return;
      emptyEditor(); controls(); announce("");
      presetsPart?.refresh(`Preset "${saved.name}" saved.`);
    } catch (error) {
      if (!active()) return;
      state.busy = false; panel.setAttribute("aria-busy", "false");
      const told = { conflict: "That preset was changed by someone else meanwhile. The list is reloaded: open it again to change it.",
        missing: "That preset was deleted already. The list is reloaded.",
        unconfirmed: "We could not confirm that change. The list is reloaded; check it before trying again.",
        access_denied: "Only admins can use presets." }[error?.code];
      if (told) { emptyEditor(); announce(""); presetsPart?.refresh(told, true); }
      else if (error?.code === "exists") {
        announce("Check the preset's name before continuing.", true);
        fieldErrors({ preset_name: `A preset named "${name}" exists. Choose another name.` });
      }
      else if (error?.code === "invalid") announce("The preset could not be saved with these details. Check them and try again.", true, true);
      else if (error?.code === "busy") announce("A change is already in progress. Wait for its result.", true, true);
      else announce("The preset could not be saved. Check your connection and try again.", true, true);
      controls();
    }
  }

  async function submit(event) {
    const form = event.target;
    if (!form.matches("[data-pickup-form], [data-pickup-transition]") || !panel.contains(form)) return;
    event.preventDefault();
    if (!current() || !editor || editor.busy || editor.uncertain || checkingAccess) return;
    const state = editor;
    let data = null; let reason = null; let teams = null; let kit = ""; let kitSaved = false;
    fieldErrors();
    if (state.kind === "details") {
      const read = readDetails(form, state);
      if (!read) return;
      ({ data, teams } = read);
      if (state.preset) { await submitPreset(form, state, data, teams); return; }
    } else if (state.action === "cancel") {
      reason = readReason(form);
      if (!reason) return;
    } else if (state.action === "publish") {
      // The kit colour typed in this step: the field is there only for a game that has none.
      kit = pickupText(form.elements.namedItem("kit_color")?.value).trim();
    }

    const controller = new AbortController(); writeController = controller;
    const ticket = generation;
    state.busy = true; panel.setAttribute("aria-busy", "true"); controls();
    announce((state.kind === "transition" && PICKUP_STEPS[state.action].busy) || "Saving the game…");
    // The answer counts only while this editor is still the one on show.
    const active = () => current() && editor === state && ticket === generation && !controller.signal.aborted;
    try {
      if (kit) {
        // Saved first, as a change of the game's details, with every other detail as it is (a saved
        // venue decides the time zone, as in the form). The game is then published as it was saved.
        const venue = options.venues.find((item) => item.id === state.row.venue_id);
        const kept = await service.save(pickupDetailsOf(state.row, { kit_color: kit, timezone: venue?.timezone || state.row.timezone }),
          { row: state.row, signal: controller.signal });
        if (!active()) return;
        if (!kept || kept.id !== state.row.id) throw { code: "save_unconfirmed" };
        // From here on the game has its kit: what follows, and a second try, start from the game as it is now.
        state.row = { ...state.row, ...kept }; kitSaved = true;
      }
      const saved = state.kind === "details"
        ? await service.save(data, { row: state.row, signal: controller.signal,
          // With sessions: the teams, and for a new draft the type chosen on the form.
          ...(sessions ? { teams, ...(state.row ? {} : { type: form.elements.namedItem("game_type")?.value }) } : {}) })
        : state.action === "delete" ? await service.remove(state.row, { signal: controller.signal })
          : await service.transition(state.row, state.action, reason, { signal: controller.signal });
      if (!active()) return;
      if (!saved || typeof saved.id !== "string" || (state.row && saved.id !== state.row.id)) throw { code: "save_unconfirmed" };
      let confirmation = state.kind === "details"
        ? (state.row ? "Game details saved." : "Draft saved. Open Review publication when you are ready to publish it.")
        : kit ? "Game published. Its kit color was saved." : PICKUP_STEPS[state.action].done;
      if (state.kind === "transition" && state.action !== "delete" && saved.timezone !== state.row.timezone) {
        confirmation += " The saved venue's current timezone was applied; existing game times kept their instants.";
      }
      emptyEditor(); loading = false;
      void loadPage(sessions && state.row ? offset : 0, confirmation, saved.id);
    } catch (error) {
      if (!active()) return;
      state.busy = false; panel.setAttribute("aria-busy", "false");
      if (error?.code === "access_denied") { denyAccess(); announce(pickupViewError(error), true, true); }
      else if (error?.code === "invalid_pickup") {
        // The database refused the details: nothing changed, and the form stays open for a correction.
        // A kit typed at publication has one field to show a problem under: when its save is
        // refused for another detail, that is said there, with where the detail can be looked at.
        const fields = error.fields || {};
        announce(pickupViewError(error), true, true);
        fieldErrors(kit && !kitSaved && !Object.prototype.hasOwnProperty.call(fields, "kit_color")
          ? { kit_color: "The kit color was not saved, and the game was not published: check this game under Edit details, and add its kit there." } : fields);
      } else {
        // Anything else may hide a change that was made. Lock the editor and offer the reload.
        state.uncertain = true; recoveryRequired = true;
        panel.querySelector("[data-pickup-recovery]").hidden = false;
        announce(pickupViewError(error, true), true, true);
      }
      controls();
    }
  }

  // ---- Buttons and fields

  function click(event) {
    const control = event.target.closest("button[data-pickup-action]");
    if (!control || !section.contains(control) || control.disabled || !current()) return;
    const action = control.dataset.pickupAction;
    // The two buttons inside the editor.
    if (action === "discard" && editor && !editor.busy && !editor.uncertain && !checkingAccess) {
      const changing = Boolean(editor.preset);
      emptyEditor(); controls(); announce(changing ? "Closed without changing the preset." : "Closed without changing the game.", false, true); return;
    }
    if (action === "recover" && editor?.uncertain && !editor.busy && !checkingAccess) {
      if (sessions && editor.kind === "details" && !editor.row) group = "drafts";
      emptyEditor(); void loadPage(0); return;
    }
    // The teams of the form, while it can be edited.
    if (["team-add", "team-remove"].includes(action)) {
      if (editor?.kind !== "details" || editor.busy || editor.uncertain || checkingAccess) return;
      if (action === "team-add") addTeamRow(); else control.closest("[data-pickup-team]")?.remove();
      syncCapacity();
      return;
    }
    // Everything else belongs to the list, which is locked while the editor is open.
    if (editor || loading || checkingAccess || !available) return;
    if (action === "reload") void loadPage(offset);
    else if (action === "group" && sessions && ready) {
      group = control.dataset.pickupGroup;
      renderRows(); controls();
      list.querySelector('[data-pickup-group][aria-pressed="true"]').focus({ preventScroll: true });
    }
    else if (action === "new") openEditor();
    else if (action === "previous" && offset > 0) void loadPage(Math.max(0, offset - PICKUP_LIMITS.page));
    else if (action === "next" && hasMore) void loadPage(offset + PICKUP_LIMITS.page);
    else if (["open", "publish", "close", "cancel", "copy", "preset", "delete"].includes(action)) {
      const row = rows.find((item) => item.id === control.dataset.pickupId);
      if (row) {
        if (action === "open") openEditor(row);
        else if (action === "copy") { if (sessions) openEditor(null, row); }
        else if (action === "preset") presetsPart?.saveFrom(row);
        else openTransition(row, action);
      }
    }
  }

  /** Choosing a saved venue sets the time zone to the venue's and locks the field. A team's limit changes the session's. */
  function change(event) {
    if (!current() || editor?.kind !== "details" || editor.busy || editor.uncertain || checkingAccess) return;
    if (event.target.matches("[data-team-capacity]")) { syncCapacity(); return; }
    if (event.target.name === "game_type") { pickupPlaceKit(event.target.form, event.target.value); return; }
    if (event.target.name === "venue_id") {
      const timezone = panel.querySelector('[name="timezone"]');
      const venue = options.venues.find((item) => item.id === event.target.value);
      timezone.readOnly = Boolean(venue);
      if (venue) timezone.value = venue.timezone;
      announce("Review all local times after changing the venue or timezone.");
    }
  }

  /**
   * Reads the options again. When they are what the list was read with, nothing changes, and an
   * open draft stays. When they differ, or access is gone, the editor is cleared first.
   */
  async function refreshAccess() {
    if (!current() || !available || loading || editor?.busy) return;
    const ticket = ++accessGeneration;
    accessController?.abort(); const controller = new AbortController(); accessController = controller;
    checkingAccess = true; controls();
    const active = () => current() && ticket === accessGeneration && !controller.signal.aborted;
    try {
      const next = checkedOptions(await service.options({ signal: controller.signal }));
      if (!active()) return;
      if (JSON.stringify(next) !== JSON.stringify(options)) {
        emptyEditor(); rows = []; ready = false; mount(list, html`<p>Access or venue settings changed. Reload games to review the current details.</p>`);
        announce("Access or venue settings changed; the unsaved editor was cleared. Reload games before continuing.", true);
      }
      options = next;
    } catch (error) {
      if (!active()) return;
      denyAccess(); announce(pickupViewError(error), true);
    } finally { if (active()) { checkingAccess = false; controls(); } }
  }

  /** Leaves the screen: requests are aborted, late answers dropped, and what was typed is cleared. */
  function cleanup() {
    if (disposed) return;
    disposed = true; generation += 1; accessGeneration += 1;
    readController?.abort(); writeController?.abort(); accessController?.abort();
    presetsPart?.dispose();
    section.removeEventListener("click", click); section.removeEventListener("submit", submit); section.removeEventListener("change", change);
    context.signal?.removeEventListener("abort", cleanup);
    clearInputs(section); rows = []; options = null; editor = null; section.replaceChildren();
  }

  cleanup.refreshAccess = refreshAccess;
  section.addEventListener("click", click); section.addEventListener("submit", submit); section.addEventListener("change", change);
  context.signal?.addEventListener("abort", cleanup, { once: true });
  if (sessions && presets) {
    presetsPart = presetsBlock(section.querySelector("[data-pickup-presets]"), { presets, isCurrent: current, schedule: pickupSchedule,
      onStart: (draft, preset) => openEditor(null, draft, preset),
      onEdit: (draft, preset) => openEditor(null, draft, preset, true) });
  }
  emptyEditor(); controls();
  if (available) void loadPage(0);
  else { list.setAttribute("aria-busy", "false"); announce("Pickup services are unavailable. Reload the page to try again.", true); }
  return cleanup;
}
