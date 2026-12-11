import { html, mount } from "../js/dom.js";
import { validateIdentity, identityToday, identityPicture, IDENTITY_LIMITS } from "../js/identity.js";
import { avatarTemplate, avatarFallback } from "./avatar.js";
import { identityLeague } from "./identity-league.js";
import { passwordBlock } from "./password.js";
import { pictureFromFile } from "./picture.js";

const LABELS = {
  display_name: "Display name", chinese_name: "Chinese name", avatar: "Picture",
  legal_name: "Legal name", date_of_birth: "Date of birth",
  default_positions: "Preferred positions", preferred_number: "Preferred shirt number",
  jersey_size: "Jersey size", wechat_id: "WeChat ID", phone: "Phone number",
  emergency_contact_name: "Emergency contact name",
  emergency_contact_phone: "Emergency contact phone", medical_notes: "Medical notes",
  is_public: "Public roster preference",
};
const TEXT_FIELDS = ["display_name", "chinese_name", "legal_name", "default_positions", "preferred_number", "jersey_size",
  "wechat_id", "phone", "emergency_contact_name", "emergency_contact_phone", "medical_notes"];
// Labels that keep their capitals inside a sentence.
const PROPER_LABELS = ["chinese_name", "wechat_id"];
// Who sees a WeChat ID and a phone number (migration 0010): no list shows them.
const CONTACT_HINT = "Seen only by whoever manages this identity and the club's administrators.";
const text = (value) => typeof value === "string" ? value : "";
function statusLabel(value) {
  switch (value) {
    case "pending": return "Pending verification";
    case "verified": return "Verified";
    case "rejected": return "Not approved";
    default: return "Verification status unavailable";
  }
}

function summary(row) {
  if (!row || typeof row.id !== "string" || !row.id || typeof row.display_name !== "string") return null;
  // Keep only list-safe fields, even when a service double returns a detail row.
  return {
    id: row.id, display_name: row.display_name, verification_status: row.verification_status,
    is_public: row.is_public === true,
    // The player's own picture and Chinese name, when the row has them (migration 0010).
    avatar: identityPicture(row.avatar),
    chinese_name: typeof row.chinese_name === "string" && row.chinese_name.trim() ? row.chinese_name.trim() : null,
    default_positions: Array.isArray(row.default_positions) ? row.default_positions.filter((value) => typeof value === "string") : [],
    preferred_number: Number.isInteger(row.preferred_number) && row.preferred_number >= 0 && row.preferred_number <= 99 ? row.preferred_number : null,
  };
}

function rosterStatus(row) {
  if (!row?.is_public) return "Not opted in to the public roster.";
  return row.verification_status === "verified"
    ? "Public roster data: available. Changes to public fields become available when saved."
    : "Opted in, but data is not publicly available until this identity is verified.";
}

function errorText(error, saving = false) {
  switch (error?.code) {
    case "invalid_identity": return "Review the highlighted fields and try again.";
    case "identity_exists": return "Your account already has a player identity. Reload your identities to open the existing record.";
    case "identity_unavailable": return "This identity is unavailable or you no longer have access. Reload your identities to check.";
    case "stale_request": return "Your account or this request has changed. Reload your identities before continuing.";
    case "save_unconfirmed": return "We could not confirm whether your changes were saved. Reload your identities and check the record before trying again. Leaving this page does not undo a save already sent.";
    default: return saving
      ? "We could not confirm whether your changes were saved. Reload your identities and check the record before trying again. Leaving this page does not undo a save already sent."
      : "Your identities could not be loaded. Check your connection and try again.";
  }
}

// What a record still lacks, as the page lists it.
const MISSING = { display_name: "Your name", avatar: "A picture", date_of_birth: "Your date of birth",
  phone: "A phone number", preferred_number: "Your shirt number" };
// Under the picture of a form whose picture is the league's photo of the player.
const LEAGUE_PICTURE = "This is your photo from the league. Choose a picture to use your own instead.";
// What the form says under a field that every registered player is asked for and that is empty.
const NEEDED = { avatar: "Add a picture: the club asks every player for one.", date_of_birth: "Enter your date of birth.",
  phone: "Enter a phone number.", preferred_number: "Enter your shirt number, from 0 to 99." };

function field(name, type = "text", hint = "", needed = false) {
  return html`
    <div class="app-identity-field">
      <label for="identity-${name}">${LABELS[name]}${name === "display_name" || needed ? " (required)" : " (optional)"}</label>
      <input id="identity-${name}" name="${name}" type="${type}" aria-describedby="identity-${name}-help identity-${name}-error">
      <p id="identity-${name}-help" class="app-muted app-identity-help">${hint}</p>
      <p id="identity-${name}-error" class="app-identity-field-error" data-field-error="${name}" hidden></p>
    </div>
  `;
}

// `sessions`: the session screens are on, so signing up is no longer described as a future feature.
// `league` is the league service (js/league.js). With it, a member with no identity can find
// themselves in the NCCSF league's lists and have their identity created from the league's record,
// and a member with an identity can link it to that record (views/identity-league.js). Both stand
// inside "Your player identity".
// `setPassword(password)` saves a password for the account that is signed in, and `email` is that
// account's address. With it, the page has a block to set one (views/password.js).
// `makePicture(file)` turns a chosen photo into the small picture an identity keeps (views/picture.js).
export function identityView(mainEl, { service, context = {}, sessions = false, league = null, setPassword = null,
  email = "", makePicture = pictureFromFile, simple = false, required = false, finish = false, returnTo = "",
  photos = false } = {}) {
  // `simple` is the page of the first version (the owner's request of 2026-12-08): the heading, the
  // person's own identity with its picture and names, and a short form: the name, the Chinese
  // name, the picture, the WeChat ID and the phone number. Everything else the form has is under
  // "More details". Children are shown only where the account has any.
  const short = simple === true;
  // `required`: every registered player is asked for a name, a picture, a date of birth, a phone
  // number and a shirt number (the admins' decision of 2026-12-09). The short page then puts those
  // five first in a person's own form, does not save it without them, and lists what a saved
  // identity still lacks. A child's identity is not asked for them.
  const asked = short && required === true;
  let disposed = false;
  let listGeneration = 0;
  let detailGeneration = 0;
  let listController = null;
  let detailController = null;
  let saveController = null;
  let rows = null;
  let editor = null;
  let failedSelection = null;
  let listBusy = false;
  const routeCurrent = () => !disposed && !context?.signal?.aborted &&
    (typeof context?.isCurrent !== "function" || context.isCurrent());
  if (!routeCurrent()) return () => {};

  // The long page starts with a card of explanations and a button to read the list again; the
  // short one with its heading, and that button stands after everything else, on show only
  // when the list could not be read.
  const head = short ? html`<header class="app-sessions-head"><h1 id="identity-title">My identity</h1></header>` : html`
      <header class="app-state">
        <p class="app-eyebrow">Member profile</p><h1 id="identity-title">My identity</h1>
        <p>Your account can have one player identity of its own. Children have separate identities managed by their guardian.</p>
        <p>Creating or editing a player identity does not change your account name or grant account roles.</p>
        <p class="app-muted">Official-league participation requires a verified identity and competition approval. Players with their own account also need the player role. Pickup and training do not require identity verification. ${sessions === true
          ? html`<span data-identity-sessions>Sign up on the <a href="#/sessions">Sessions page</a>.</span>`
          : "Registration and scheduling are separate, upcoming features."}</p>
      </header>`;
  const toolbar = html`
      <div class="app-identity-toolbar">
        <button type="button" class="app-button" data-identity-action="reload">Reload identities</button>
        <p class="app-muted" data-identity-switch-help hidden>Finish or cancel this editor before opening another identity.</p>
      </div>`;
  mount(mainEl, html`
    <section class="app-identity${short ? " app-identity-short" : ""}" aria-labelledby="identity-title">
      ${head}
      ${short ? null : toolbar}
      <p data-identity-status role="status" aria-live="polite" aria-atomic="true" tabindex="-1"></p>
      <div class="app-error" data-identity-error role="alert" tabindex="-1" hidden></div>
      <div class="app-identity-missing" data-identity-missing role="status" hidden></div>
      <div class="app-identity-missing app-identity-done" data-identity-done role="status" hidden></div>
      <div data-identity-list aria-busy="true"><p role="status">Loading your identities...</p></div>
      ${short ? null : html`<div data-identity-password></div>`}
      <section class="app-state app-identity-detail" data-identity-detail aria-label="Private identity details" tabindex="-1"></section>
      ${short ? html`<div data-identity-password></div>${toolbar}` : null}
      ${photos === true ? html`<p class="app-muted" data-identity-photos><a href="#/photos">Photos</a>: for the club's photographers, and to ask to become one.</p>` : null}
    </section>
  `);
  const section = mainEl.querySelector(".app-identity");
  // A picture that cannot be shown is taken away, and the characters under it show.
  const stopFallback = avatarFallback(section);
  const list = section.querySelector("[data-identity-list]");
  const detail = section.querySelector("[data-identity-detail]");
  const notice = section.querySelector("[data-identity-status]");
  const failure = section.querySelector("[data-identity-error]");
  const missingBox = section.querySelector("[data-identity-missing]");
  // `finish`: the person came here from a sign-up that asked for a finished profile. The form of
  // their own identity then opens by itself while something is missing, and once nothing is, the
  // page says so and leads back to `returnTo`, the page they came from.
  const doneBox = section.querySelector("[data-identity-done]");
  const backTo = finish === true && typeof returnTo === "string" && returnTo.startsWith("#/") ? returnTo : "";
  let finishOpened = false;
  // What this account's record still lacks. Null while it is not known, and when the five are not
  // asked for: then nothing is listed, and the form asks for no picture.
  let profile = null;
  let profileTicket = 0;
  // The league's small photo of the person's own identity, as an address, when the record holds
  // one: it stands in for a picture, here as on the lists. Null when there is none or it is not known.
  let ownPhoto = null;
  const reload = section.querySelector('[data-identity-action="reload"]');
  const switchHelp = section.querySelector("[data-identity-switch-help]");
  const toolbarEl = section.querySelector(".app-identity-toolbar");
  // The league block is drawn once and kept. It waits after the list, empty, and each time the
  // list is drawn it is moved inside "Your player identity".
  const leagueRoot = document.createElement("div");
  leagueRoot.setAttribute("data-identity-league", "");
  list.after(leagueRoot);
  // The league's record of a player is a template for a new identity, and nothing more (the
  // owner's rule of 2026-12-09): picking oneself opens the form filled in with the league's name
  // and photo. Once the identity is saved it is the person's own, and the league is not shown.
  const leagueBlock = league ? identityLeague(leagueRoot, { league, isCurrent: () => isCurrent(),
    onPick: (player) => fromLeague(player) }) : null;
  const passwordPart = typeof setPassword === "function"
    ? passwordBlock(section.querySelector("[data-identity-password]"), { setPassword, email, isCurrent: () => isCurrent() }) : null;
  const isCurrent = () => routeCurrent() && mainEl.contains(section) && section.isConnected;
  const available = ["list", "load", "create", "update"].every((method) => typeof service?.[method] === "function");

  function announce(message, error = false, focus = false) {
    notice.textContent = error ? "" : message;
    failure.textContent = error ? message : "";
    failure.hidden = !error;
    if (focus) (error ? failure : notice).focus();
  }

  // What the person's own identity still lacks, with the button that opens its form. It steps aside
  // while a form is open (the form marks those fields itself) and while the list is being read.
  let missingDrawn = "";
  function drawMissing() {
    const own = rows?.own || null;
    const lacking = profile && own && !editor && !listBusy ? profile.missing : [];
    const key = lacking.length ? `${own.id}:${lacking.join(",")}` : "";
    if (key === missingDrawn) return;
    missingDrawn = key;
    missingBox.hidden = lacking.length === 0;
    mount(missingBox, lacking.length ? html`<p>The club asks every registered player for five things. Your profile still needs:</p>
      <ul>${lacking.map((name) => html`<li data-identity-missing-item="${name}">${MISSING[name]}</li>`)}</ul>
      <button type="button" class="app-button app-identity-primary" data-identity-action="open" data-identity-id="${own.id}">Complete my profile</button>` : html``);
  }

  function drawDone() {
    const done = Boolean(backTo && profile && rows?.own && !editor && !listBusy && profile.missing.length === 0);
    if (done === !doneBox.hidden) return;
    doneBox.hidden = !done;
    mount(doneBox, done ? html`<p>Your profile is complete.</p>
      <p><a class="app-button app-identity-primary" href="${backTo}" data-identity-back>Back to sign up</a></p>` : html``);
  }

  // Reads what the account's own record lacks, and the league's photo it holds. A failure leaves
  // both unknown: nothing is asked for, and the card shows the name's characters.
  async function refreshProfile() {
    if (typeof service?.profileState !== "function") return;
    const ticket = ++profileTicket;
    let state = null;
    try { state = await service.profileState(); } catch (_) { state = null; }
    if (ticket !== profileTicket || !isCurrent()) return;
    profile = asked && state && Array.isArray(state.missing)
      ? { missing: state.missing.filter((name) => Object.prototype.hasOwnProperty.call(MISSING, name)) } : null;
    ownPhoto = state && typeof state.photo === "string" ? state.photo : null;
    drawOwnFace();
    // Sent here to finish the profile: the form opens by itself, once.
    if (finish === true && !finishOpened && rows?.own && profile && profile.missing.length && !editor && !listBusy) {
      finishOpened = true;
      void openDetail(rows.own.id);
    }
    // A form of the person's own that is open shows the same photo.
    if (editor && editor.kind === "self" && !editor.creating) {
      const said = detail.querySelector("[data-identity-picture-status]")?.textContent || "";
      showPicture(said === LEAGUE_PICTURE ? "" : said);
    }
    syncControls();
  }

  // The league's photo that stands in for a picture in a form: the template's in a form filled in
  // from the league, the record's in the person's own form. A child's form has none.
  const leaguePhotoOf = (state) => state.kind !== "self" ? null : state.creating ? (state.template?.photo || null) : ownPhoto;

  // The person's own card shows their picture, else the league's photo, else the name's characters.
  function drawOwnFace() {
    const own = rows?.own;
    const face = own ? list.querySelector(`[data-identity-face="${own.id}"]`) : null;
    if (face) mount(face, avatarTemplate(own.display_name, own.avatar || ownPhoto));
  }

  function clearValues(root) {
    for (const input of root.querySelectorAll("input, textarea")) {
      input.value = "";
      input.defaultValue = "";
      if (input.type === "checkbox") input.checked = false;
    }
  }

  function syncControls() {
    reload.disabled = !available || listBusy || Boolean(editor);
    switchHelp.hidden = !editor;
    // The short page offers to read the list again only when it could not be read.
    if (short) toolbarEl.hidden = listBusy || Boolean(rows);
    // The league block keeps its own buttons (views/identity-league.js).
    for (const button of list.querySelectorAll("button")) {
      if (!leagueRoot.contains(button)) button.disabled = listBusy || Boolean(editor);
    }
    drawMissing();
    drawDone();
    syncLeague();
  }

  // The league's lists are offered to an account with no identity yet, while no form is open.
  function syncLeague() {
    if (!leagueBlock) return;
    if (rows && !rows.own && !editor && !listBusy) leagueBlock.offer();
    else leagueBlock.hide();
  }

  // A league player picked as oneself: the form for a new identity opens, filled in from the
  // league's record. Nothing is saved until the person saves the form.
  function fromLeague(player) {
    if (!isCurrent() || !rows || rows.own || editor || listBusy) return;
    const name = text(player?.name).trim().slice(0, IDENTITY_LIMITS.display_name);
    const ref = text(player?.ref);
    if (!name || !ref) return;
    detailGeneration += 1;
    detailController?.abort();
    announce("");
    showEditor("self", null, { ref, extension: text(player.extension), photo: text(player.photo) || null, name });
  }

  function emptyDetail() {
    mount(detail, html`<h2>Private details</h2><p>Choose <strong>Open / edit</strong> to load one identity's private details. No private detail form is loaded until you choose an identity.</p>`);
    detail.setAttribute("aria-busy", "false");
    detail.hidden = short;
  }

  function closeEditor() {
    detailGeneration += 1;
    detailController?.abort();
    detailController = null;
    clearValues(detail);
    editor = null;
    failedSelection = null;
    emptyDetail();
    syncControls();   // an account with no identity is offered the league's lists again
  }

  function card(row) {
    return html`
      <li class="app-identity-card">
        <div class="app-identity-who"><span class="app-identity-face" data-identity-face="${row.id}">${
          avatarTemplate(row.display_name, row.avatar || (rows?.own?.id === row.id ? ownPhoto : null))}</span><div>
          <h3>${row.display_name}</h3>
          ${row.chinese_name ? html`<p class="app-identity-alias" lang="zh-Hans" translate="no" data-identity-alias>${row.chinese_name}</p>` : null}
        </div></div>
        ${short ? null : html`<p class="app-identity-badge">${statusLabel(row.verification_status)}</p>
        <p>Positions: ${row.default_positions.join(", ") || "Not set"} · Number: ${row.preferred_number ?? "Not set"}</p>
        <p class="app-muted">${rosterStatus(row)}</p>`}
        <button type="button" class="app-button" data-identity-action="open" data-identity-id="${row.id}" aria-label="Open or edit ${row.display_name}">Open / edit</button>
      </li>
    `;
  }

  function renderList() {
    mount(list, html`
      <section class="app-state" aria-labelledby="identity-own-title" data-identity-own>
        <h2 id="identity-own-title">Your player identity</h2>
        ${rows.own ? html`<ul class="app-identity-cards">${card(rows.own)}</ul><div data-identity-league-slot></div>` : html`
          <p>You have not created your own player identity yet.</p>
          <div data-identity-league-slot></div>
          <button type="button" class="app-button" data-identity-action="create-self">Create my identity</button>`}
      </section>
      ${short && !rows.children.length ? null : html`<section class="app-state" aria-labelledby="identity-children-title">
        <h2 id="identity-children-title">Children you manage</h2>
        ${rows.children.length ? html`<ul class="app-identity-cards">${rows.children.map(card)}</ul>` : html`<p>No child identities are linked to your account.</p>`}
        <button type="button" class="app-button" data-identity-action="create-child">Add child</button>
      </section>`}
    `);
    list.querySelector("[data-identity-league-slot]").replaceWith(leagueRoot);
    syncControls();
  }

  async function loadList() {
    if (!isCurrent() || !available || editor) return;
    const generation = ++listGeneration;
    listController?.abort();
    const controller = new AbortController();
    listController = controller;
    closeEditor();
    listBusy = true;
    rows = null;
    profile = null; ownPhoto = null; profileTicket += 1;
    leagueBlock?.hide();
    list.after(leagueRoot);   // out of the list, which is about to be drawn again
    announce("");
    mount(list, html`<p role="status">Loading your identities...</p>`);
    list.setAttribute("aria-busy", "true");
    syncControls();
    const active = () => isCurrent() && generation === listGeneration && !controller.signal.aborted;
    try {
      const result = await service.list({ signal: controller.signal });
      if (!active()) return;
      if (!result || !Array.isArray(result.children)) throw new Error("invalid list");
      const own = result.own == null ? null : summary(result.own);
      const children = result.children.map(summary);
      if ((result.own && !own) || children.some((row) => !row)) throw new Error("invalid list");
      rows = { own, children };
      renderList();
      void refreshProfile();
    } catch (error) {
      if (!active()) return;
      mount(list, html`<p>Your identity list is not available yet. Use <strong>Reload identities</strong> to try again.</p>`);
      announce(errorText(error), true);
    } finally {
      if (active()) {
        listBusy = false;
        list.setAttribute("aria-busy", "false");
        syncControls();
      }
    }
  }

  // `template` is a league player the person picked as themselves: { ref, extension, photo, name }.
  // The form for a new identity of their own then starts with the league's name and photo.
  function showEditor(kind, row = null, template = null) {
    clearValues(detail);
    const from = !row && kind === "self" ? template : null;
    // `birth` is the date of birth as it was loaded: the form sends the date only when it was changed.
    // `avatar` is the picture as it was loaded and `picture` the one the form now shows: it is sent
    // only when it was changed. `choosing` counts the photos chosen, so that a slow one cannot win.
    editor = { kind, id: row?.id || null, creating: !row, verification: row?.verification_status || "pending", busy: false, uncertain: false,
      birth: text(row?.date_of_birth), avatar: identityPicture(row?.avatar), picture: identityPicture(row?.avatar),
      name: text(row?.display_name) || text(from?.name), choosing: 0, template: from };
    failedSelection = null;
    const heading = row ? `Edit ${kind === "self" ? "your identity" : "child identity"}` : kind === "self" ? "Create my identity" : "Add child";
    // The form's parts. The long form has them in the order they were built in; the short one starts
    // with the names, the picture and the contact, and keeps the rest under "More details".
    const about = html`
      <p class="app-muted">Private details are available to the person, their guardian where applicable, and administrators. Authorized match staff can access emergency contacts and medical information for their match duties.</p>
      <p><strong>Verification:</strong> <span data-identity-verification>${statusLabel(row?.verification_status || "pending")}</span>. Verification is managed by administrators, not by this form.</p>`;
    // Every registered player is asked for five things in their own form: see `asked`, above.
    const needs = asked && kind === "self";
    const nameField = field("display_name", "text", "The name used on schedules and, if you opt in and are verified, the public roster.");
    const chineseField = field("chinese_name", "text", "Shown under the name on sign-up lists.");
    const pictureField = html`
            <div class="app-identity-field app-identity-field-wide app-identity-picture" data-identity-picture>
              <label for="identity-avatar">${needs ? "Picture (required)" : "Picture (optional)"}</label>
              <div class="app-identity-picture-row">
                <span data-identity-picture-preview></span>
                <div class="app-identity-actions">
                  <button type="button" class="app-button" data-identity-action="choose-picture">Choose a picture</button>
                  <button type="button" class="app-button" data-identity-action="remove-picture">Remove the picture</button>
                </div>
              </div>
              <input id="identity-avatar" type="file" accept="image/*" hidden aria-describedby="identity-avatar-help identity-avatar-error">
              <p id="identity-avatar-help" class="app-muted app-identity-help">Shown beside the name on sign-up lists, in place of the league's photo. It is cut to a square and made small in this browser; the photo you choose is not uploaded.</p>
              <p data-identity-picture-status role="status" class="app-muted"></p>
              <p id="identity-avatar-error" class="app-identity-field-error" data-field-error="avatar" hidden></p>
            </div>`;
    const legalField = field("legal_name", "text", "Kept out of the public roster.");
    const birthField = field("date_of_birth", "date", row ? "Correct it here if it is wrong or missing. A known minor needs a guardian-managed identity."
      : "You can correct it later. A known minor needs a guardian-managed identity.", needs);
    const positionsField = field("default_positions", "text", "Separate positions with commas, for example CM, CF.");
    const numberField = field("preferred_number", "number", "A whole number from 0 to 99.", needs);
    const jerseyField = field("jersey_size");
    const wechatField = field("wechat_id", "text", CONTACT_HINT);
    const phoneField = field("phone", "tel", CONTACT_HINT, needs);
    // The long form, in the order it always had. The short form starts with the names, the picture
    // and the contact; where the five are asked for, with those five, then the Chinese name and the
    // WeChat ID. What is left is under "More details".
    const whole = [nameField, chineseField, pictureField, legalField, birthField, positionsField, numberField, jerseyField, wechatField, phoneField];
    const front = needs ? [nameField, pictureField, birthField, phoneField, numberField, chineseField, wechatField]
      : [nameField, chineseField, pictureField, wechatField, phoneField];
    const folded = needs ? [legalField, positionsField, jerseyField]
      : [legalField, birthField, positionsField, numberField, jerseyField];
    const safety = html`
            ${field("emergency_contact_name")}
            ${field("emergency_contact_phone", "tel")}
            <div class="app-identity-field app-identity-field-wide">
              <label for="identity-medical_notes">Medical notes (optional)</label>
              <textarea id="identity-medical_notes" name="medical_notes" rows="4" aria-describedby="identity-medical_notes-help identity-medical_notes-error"></textarea>
              <p id="identity-medical_notes-help" class="app-muted app-identity-help">Only include information relevant to safe participation. These notes do not appear on the public roster.</p>
              <p id="identity-medical_notes-error" class="app-identity-field-error" data-field-error="medical_notes" hidden></p>
            </div>`;
    const privacy = html`
          <div class="app-identity-privacy">
            <label class="app-identity-checkbox" for="identity-is_public"><input id="identity-is_public" name="is_public" type="checkbox" aria-describedby="identity-is_public-help identity-is_public-error">Opt in to the public roster</label>
            <p id="identity-is_public-help">Once verified, the public roster data view makes this player's ID, display name, preferred number, positions, and photo if present publicly available. Legal name, date of birth, emergency contacts, and medical notes are not part of that public view.</p>
            <p>Display on the public website is a separate integration. This form does not update the website's current player directory.</p>
            <p data-identity-public-state>Saved preference: ${rosterStatus(row)}</p>
            <p id="identity-is_public-error" class="app-identity-field-error" data-field-error="is_public" hidden></p>
          </div>`;
    detail.hidden = false;
    mount(detail, html`
      <h2>${heading}</h2>
      ${from ? html`<p class="app-muted" data-identity-template>Filled in from your record in the NCCSF league: your name and your league photo. Change anything you like, add the rest, and save.</p>` : null}
      ${short ? null : about}
      ${row?.verification_note ? html`<div data-identity-verification-note>
        <p><strong>${row.verification_status === "rejected" ? "Reason not approved" : "Verification note"}:</strong></p>
        <p>${text(row.verification_note)}</p>
        <p class="app-muted">Contact a club administrator if you have questions about this decision. Editing your details does not automatically request another review.</p>
      </div>` : ""}
      <form data-identity-form novalidate autocomplete="off" aria-label="${heading}" aria-busy="false">
        <fieldset>
          <legend>Player details</legend>
          ${short ? html`<div class="app-identity-fields">${front}</div>
          <details class="app-identity-more" data-identity-more>
            <summary>More details</summary>
            ${about}
            <div class="app-identity-fields">${folded}${safety}</div>
            ${privacy}
          </details>` : html`<div class="app-identity-fields">${whole}${safety}</div>
          ${privacy}`}
          <div class="app-identity-actions">
            <button type="submit" class="app-button app-identity-primary" data-identity-action="save">${row ? "Save changes" : "Create identity"}</button>
            <button type="button" class="app-button" data-identity-action="cancel">Cancel and discard changes</button>
          </div>
        </fieldset>
        <div class="app-error" data-identity-recovery hidden>
          <p>The save may already have completed. Reload and check before submitting again; reloading discards this local draft and does not undo a saved change.</p>
          <button type="button" class="app-button" data-identity-action="recover">Reload identities to check</button>
        </div>
      </form>
    `);
    const form = detail.querySelector("form");
    for (const name of TEXT_FIELDS) {
      const input = form.elements.namedItem(name);
      input.value = name === "default_positions" ? (Array.isArray(row?.[name]) ? row[name].join(", ") : "")
        : name === "preferred_number" ? (row?.[name] ?? "") : text(row?.[name]);
      if (IDENTITY_LIMITS[name]) input.maxLength = IDENTITY_LIMITS[name];
    }
    if (from) form.elements.namedItem("display_name").value = from.name;
    form.elements.namedItem("display_name").required = true;
    // What is asked for is checked by the page, which says what is missing under each field: the
    // browser's own check would stop at the first one, in its own words.
    if (needs) for (const name of ["date_of_birth", "phone", "preferred_number"]) form.querySelector(`#identity-${name}`).setAttribute("aria-required", "true");
    const number = form.elements.namedItem("preferred_number");
    number.min = "0"; number.max = "99"; number.step = "1";
    const birth = form.querySelector("#identity-date_of_birth");
    birth.max = identityToday();
    birth.value = editor.birth;
    form.elements.namedItem("is_public").checked = row?.is_public === true;
    showPicture();
    detail.setAttribute("aria-busy", "false");
    syncControls();   // the league's lists step aside while a form is open
    detail.focus();
  }

  // The picture the form now holds, over the characters a list shows without one.
  function showPicture(status = "") {
    const block = detail.querySelector("[data-identity-picture]");
    if (!block || !editor) return;
    // The characters under the picture are those of the name as the form now has it.
    const typed = detail.querySelector("#identity-display_name")?.value.trim();
    // Without a picture of their own, the league's photo is the picture, as on the lists.
    const standIn = editor.picture ? null : leaguePhotoOf(editor);
    mount(block.querySelector("[data-identity-picture-preview]"), avatarTemplate(typed || editor.name, editor.picture || standIn));
    block.querySelector('[data-identity-action="remove-picture"]').hidden = !editor.picture;
    block.querySelector("[data-identity-picture-status]").textContent = status || (standIn ? LEAGUE_PICTURE : "");
  }

  function pictureProblem(message) {
    const output = detail.querySelector('[data-field-error="avatar"]');
    if (!output) return;
    output.textContent = message;
    output.hidden = !message;
  }

  async function choosePicture(input) {
    const file = input.files && input.files[0];
    if (!file || !editor || editor.busy || editor.uncertain) return;
    const state = editor;
    const turn = ++state.choosing;
    pictureProblem("");
    showPicture("Preparing the picture…");
    let made = null;
    try { made = identityPicture(await makePicture(file)); } catch { made = null; }
    try { input.value = ""; } catch { /* the same photo can then be chosen again */ }
    if (!isCurrent() || editor !== state || turn !== state.choosing) return;
    if (!made) {
      showPicture();
      pictureProblem("This picture could not be used. Choose another one.");
      detail.querySelector('[data-identity-action="choose-picture"]')?.focus();
      return;
    }
    state.picture = made;
    showPicture("The picture is ready. Save to keep it.");
  }

  async function openDetail(id) {
    if (!isCurrent() || editor || !rows || listBusy) return;
    const kind = rows.own?.id === id ? "self" : rows.children.some((row) => row.id === id) ? "child" : null;
    if (!kind) return;
    const generation = ++detailGeneration;
    detailController?.abort();
    const controller = new AbortController();
    detailController = controller;
    clearValues(detail);
    announce("");
    detail.hidden = false;
    mount(detail, html`<h2>Private details</h2><p role="status">Loading this identity's private details...</p>`);
    detail.setAttribute("aria-busy", "true");
    const active = () => isCurrent() && generation === detailGeneration && !controller.signal.aborted;
    try {
      const row = await service.load(id, { signal: controller.signal });
      if (!active()) return;
      if (!summary(row) || row.id !== id) throw new Error("invalid detail");
      showEditor(kind, row);
    } catch (error) {
      if (!active()) return;
      failedSelection = id;
      detail.hidden = false;
      mount(detail, html`<h2>Private details</h2><p>This private detail form could not be opened.</p><button type="button" class="app-button" data-identity-action="retry-detail">Try opening again</button>`);
      announce(errorText(error), true, true);
    } finally { if (active()) detail.setAttribute("aria-busy", "false"); }
  }

  function valuesFrom(form) {
    const values = {};
    for (const name of TEXT_FIELDS) values[name] = form.elements.namedItem(name).value;
    values.is_public = form.elements.namedItem("is_public").checked === true;
    // Read from the form's own field, by id: a field added under the same name is not the form's.
    const birth = form.querySelector("#identity-date_of_birth").value;
    if (editor.creating || birth !== editor.birth) values.date_of_birth = birth;
    // The picture is sent when it was chosen, changed or taken away; never from a field of the form.
    if (editor.picture !== editor.avatar) values.avatar = editor.picture;
    return values;
  }

  function fieldErrors(form, errors, local = false) {
    let first = null;
    for (const name of Object.keys(LABELS)) {
      // The form's own field, by id: a field added under the same name is not the form's.
      const input = form.querySelector(`#identity-${name}`);
      const output = form.querySelector(`[data-field-error="${name}"]`);
      if (!input || !output) continue;
      const invalid = Object.prototype.hasOwnProperty.call(errors || {}, name);
      input.setAttribute("aria-invalid", String(invalid));
      output.hidden = !invalid;
      output.textContent = invalid ? (local && typeof errors[name] === "string" ? errors[name]
        : `Check ${PROPER_LABELS.includes(name) ? LABELS[name] : LABELS[name].toLowerCase()} and try again.`) : "";
      // The picture's own field is not shown: the button that opens it takes the focus.
      if (invalid && !first) first = name === "avatar" ? form.querySelector('[data-identity-action="choose-picture"]') : input;
    }
    const folded = first?.closest("details");
    if (folded) folded.open = true;
    if (first) first.focus();
  }

  async function save(event) {
    const form = event.target.closest("[data-identity-form]");
    if (!form || !section.contains(form)) return;
    event.preventDefault();
    if (!isCurrent() || !editor || editor.busy || editor.uncertain) return;
    fieldErrors(form, {});
    // A field the browser itself finds wrong (a number out of range, say) must be on show for the
    // browser to point at it: one that is folded under "More details" is brought out first.
    const folded = form.querySelector("input:invalid, textarea:invalid, select:invalid")?.closest("details");
    if (folded) folded.open = true;
    if (!form.reportValidity()) return;
    const state = editor;
    const values = valuesFrom(form);
    const checked = validateIdentity(values, { creating: state.creating, kind: state.kind, today: identityToday() });
    // What every registered player is asked for is read from the form as it stands: on a change
    // only what was changed is sent, so the sent values alone do not say what the record will hold.
    const lacking = {};
    if (asked && state.kind === "self") {
      // The league's photo stands in for a picture. For an identity that exists, while what is on
      // record is not known, no picture is asked for.
      if (!state.picture && !leaguePhotoOf(state) && (state.creating || profile !== null)) lacking.avatar = NEEDED.avatar;
      if (!form.querySelector("#identity-date_of_birth").value) lacking.date_of_birth = NEEDED.date_of_birth;
      if (!form.elements.namedItem("phone").value.trim()) lacking.phone = NEEDED.phone;
      if (!form.elements.namedItem("preferred_number").value.trim()) lacking.preferred_number = NEEDED.preferred_number;
    }
    const problems = { ...lacking, ...checked.errors };
    if (Object.keys(problems).length) {
      announce("Review the highlighted fields and try again.", true);
      fieldErrors(form, problems, true);
      return;
    }
    const generation = detailGeneration;
    const controller = new AbortController();
    saveController = controller;
    state.busy = true;
    form.querySelector("fieldset").disabled = true;
    form.setAttribute("aria-busy", "true");
    announce("Saving your identity...");
    const active = () => isCurrent() && editor === state && generation === detailGeneration && !controller.signal.aborted;
    try {
      const saved = state.creating
        ? await service.create(state.kind, checked.data, { signal: controller.signal })
        : await service.update(state.id, checked.data, { signal: controller.signal, kind: state.kind });
      if (!active()) return;
      const savedSummary = summary(saved);
      if (!savedSummary || (!state.creating && saved.id !== state.id)) throw { code: "save_unconfirmed" };
      // Filled in from the league, and the league's photo kept as the picture: its address is put
      // on record. (The database does that by linking the identity to the league's record. With a
      // picture of their own nothing of the league's is kept.)
      let photoLost = false;
      if (state.creating && state.template?.photo && !state.picture) {
        let kept = null;
        if (typeof league?.link === "function") {
          try { kept = (await league.link(state.template.ref, state.template.extension, { signal: controller.signal }))?.photo || null; }
          catch (_) { kept = null; }
          if (!active()) return;
        }
        photoLost = !kept;
        ownPhoto = typeof kept === "string" ? kept : null;
        // What went wrong is said on the page: the form does not open by itself over it.
        if (photoLost) finishOpened = true;
      }
      if (state.kind === "self") rows.own = savedSummary;
      else rows.children = [...rows.children.filter((row) => row.id !== saved.id), savedSummary];
      profile = null; profileTicket += 1;   // what the saved identity lacks is read afresh
      closeEditor();
      renderList();
      void refreshProfile();
      if (photoLost) announce("Your identity was created, but your league photo could not be added. Open your identity and choose a picture.", true, true);
      else announce(state.creating ? "The player identity was created. Open it to review the saved details." : "Your changes were saved.", false, true);
    } catch (error) {
      if (!active()) return;
      state.busy = false;
      form.setAttribute("aria-busy", "false");
      announce(errorText(error, true), true, true);
      if (error?.code === "invalid_identity") {
        form.querySelector("fieldset").disabled = false;
        fieldErrors(form, error.fields);
      } else {
        state.uncertain = true;
        form.querySelector("[data-identity-recovery]").hidden = false;
      }
    }
  }

  function click(event) {
    const button = event.target.closest("button[data-identity-action]");
    if (!button || !section.contains(button) || button.disabled || !isCurrent()) return;
    const action = button.dataset.identityAction;
    if (action === "reload" && !editor) void loadList();
    else if (action === "open") void openDetail(button.dataset.identityId);
    else if (action === "retry-detail" && failedSelection) void openDetail(failedSelection);
    else if (action === "create-self" || action === "create-child") {
      if (!rows || editor || listBusy || (action === "create-self" && rows.own)) return;
      detailGeneration += 1;
      detailController?.abort();
      announce("");
      showEditor(action === "create-self" ? "self" : "child");
    } else if (action === "choose-picture" && editor && !editor.busy && !editor.uncertain) {
      detail.querySelector("#identity-avatar")?.click();
    } else if (action === "remove-picture" && editor && !editor.busy && !editor.uncertain) {
      editor.choosing += 1;   // a photo still being prepared no longer counts
      editor.picture = null;
      pictureProblem("");
      showPicture(editor.avatar ? "The picture will be removed when you save." : "");
      detail.querySelector('[data-identity-action="choose-picture"]')?.focus();
    } else if (action === "cancel" && editor && !editor.busy && !editor.uncertain) {
      closeEditor();
      announce("Unsaved local changes discarded.", false, true);
    } else if (action === "recover" && editor?.uncertain && !editor.busy) {
      closeEditor();
      void loadList();
    }
  }

  function change(event) {
    if (isCurrent() && editor && event.target.id === "identity-avatar" && detail.contains(event.target)) {
      void choosePicture(event.target);
      return;
    }
    if (!isCurrent() || !editor || editor.busy || editor.uncertain || event.target.name !== "is_public") return;
    detail.querySelector("[data-identity-public-state]").textContent = event.target.checked
      ? editor.verification === "verified"
        ? "Saving this choice makes the approved public fields available through the public roster data view immediately."
        : "If saved, this identity will be opted in but will not be publicly available until verified."
      : "Saving this choice excludes this identity from the public roster data view.";
  }

  function cleanup() {
    if (disposed) return;
    disposed = true;
    listGeneration += 1;
    detailGeneration += 1;
    listController?.abort(); detailController?.abort(); saveController?.abort();
    section.removeEventListener("click", click);
    section.removeEventListener("submit", save);
    section.removeEventListener("change", change);
    context?.signal?.removeEventListener("abort", cleanup);
    stopFallback();
    leagueBlock?.dispose();
    passwordPart?.dispose();
    clearValues(section);
    editor = rows = failedSelection = null;
    section.replaceChildren();
  }

  section.addEventListener("click", click);
  section.addEventListener("submit", save);
  section.addEventListener("change", change);
  context?.signal?.addEventListener("abort", cleanup, { once: true });
  emptyDetail();
  if (available) void loadList();
  else {
    list.setAttribute("aria-busy", "false");
    mount(list, html`<p>Identity services are unavailable. Reload the page or sign in again to try.</p>`);
    syncControls();
  }
  return cleanup;
}
