// My identity: the member's own identity and the NCCSF league's record of them. It stands inside
// "Your player identity", with no heading of its own.
//   - An account with no identity finds itself in the league's lists, and the identity is created
//     from the league's record: its name, and its photo through the link.
//   - An account with an identity links it to the league's record, or removes the link. Linked,
//     the league's small photo shows beside their name on the session lists, unless they chose a
//     picture of their own (migration 0010), which comes first; the name they chose stays as it is.
import { html, mount } from "../js/dom.js";
import { identityPicture } from "../js/identity.js";
import { avatarTemplate, avatarFallback } from "./avatar.js";
import { leaguePicker } from "./league-picker.js";

const PROBLEMS = {
  taken: "Another account is already linked to that league player. If that is you, tell an organiser.",
  no_identity: "Create your identity first.",
  access_denied: "Sign in again to change the link.",
  unconfirmed: "We could not confirm that the link was saved. Reload and check before trying again.",
};
const OTHER_PROBLEM = "The link could not be saved. Check your connection and try again.";

/** Why a link could not be saved, in plain words. */
export function identityLeagueProblem(code) {
  return PROBLEMS[code] || OTHER_PROBLEM;
}

/**
 * Draws into `root`. `league` is the league service (js/league.js).
 * Returns { show(name, picture), offer(), hide(), dispose() }:
 *   show(name, picture)  the member's own identity is known, with its display name and, when
 *               they chose one, their own picture: the lists show it before the league's photo;
 *   offer()     the account has no identity yet: it can be created from the league's record;
 *   hide()      nothing is known, or a form is open.
 * `createIdentity(name, { signal })` creates the account's own identity with that display name and
 * resolves to it. Without it nothing is offered to an account with no identity.
 * `onCreated({ identity, linked, problem })` is told the outcome: `identity` when it was created
 * (else `problem` is the error that stopped it), and `linked` whether the link was saved too (else
 * `problem` is the sentence that says why).
 * `onBusy(busy)` is told while a creation is on its way, so the page can hold its other buttons.
 * `onLink()` is told after a link was made or removed: what the league's photo stands for on the
 * page may have changed.
 */
export function identityLeague(root, { league, isCurrent = () => true, createIdentity = null, onCreated = () => {},
  onBusy = () => {}, onLink = () => {} } = {}) {
  const available = ["lists", "links", "link", "unlink"].every((name) => typeof league?.[name] === "function");
  const canCreate = available && typeof createIdentity === "function";
  let name = "";
  let own = null;         // the member's own picture, when they chose one
  let state = "hidden";   // hidden | loading | failed | unlinked | linked | create
  let mine = null;
  let picker = null;
  let busy = false;
  let generation = 0;
  let controller = null;
  let message = "";
  let problem = false;
  const stopFallback = avatarFallback(root);

  function draw() {
    picker?.dispose();
    picker = null;
    if (!available || state === "hidden") { mount(root, html``); return; }
    mount(root, html`<div class="app-identity-league" data-identity-league-state="${state}" aria-busy="${busy ? "true" : "false"}">
      ${state === "loading" ? html`<p role="status">Loading your league link…</p>`
        : state === "failed" ? html`<p>Your league link could not be loaded.</p>
          <button type="button" class="app-button" data-identity-league="reload">Try again</button>`
        : state === "linked" ? html`<p class="app-league-picked">${avatarTemplate(name, own || mine.photo)}<span>${own
            ? "Linked to your record in the NCCSF league. Your own picture shows beside your name on the session lists."
            : "Linked to your record in the NCCSF league. Your league photo shows beside your name on the session lists."}</span></p>
          <button type="button" class="app-button" data-identity-league="unlink">Remove the link</button>`
        : html`<div data-identity-league-picker></div>`}
      <p data-identity-league-status role="${problem ? "alert" : "status"}" class="${problem ? "app-error" : ""}" tabindex="-1">${message}</p>
    </div>`);
    for (const button of root.querySelectorAll("button")) button.disabled = busy;
    const slot = root.querySelector("[data-identity-league-picker]");
    // With an identity a pick links it. With none, a pick creates the identity from the league's record.
    if (slot) picker = leaguePicker(slot, { league, isCurrent,
      onPick(player) { if (player) void (state === "create" ? create(player) : link(player)); } });
  }

  async function load() {
    if (!available) return;
    const ticket = ++generation;
    controller?.abort();
    controller = new AbortController();
    state = "loading"; message = ""; problem = false; draw();
    try {
      const links = await league.links({ signal: controller.signal });
      if (ticket !== generation || !isCurrent()) return;
      mine = links.mine;
      state = !mine ? "hidden" : mine.ref ? "linked" : "unlinked";
    } catch {
      if (ticket !== generation || !isCurrent()) return;
      state = "failed";
    }
    draw();
  }

  async function change(action, done) {
    if (busy) return;
    const ticket = ++generation;
    controller?.abort();
    controller = new AbortController();
    busy = true; message = ""; problem = false;
    for (const button of root.querySelectorAll("button")) button.disabled = true;
    let changed = false;
    try {
      const result = await action(controller.signal);
      if (ticket !== generation || !isCurrent()) return;
      mine = { playerId: result.playerId, ref: result.ref, photo: result.photo };
      state = mine.ref ? "linked" : "unlinked";
      message = done;
      changed = true;
    } catch (error) {
      if (ticket !== generation || !isCurrent()) return;
      message = PROBLEMS[error?.code] || OTHER_PROBLEM;
      problem = true;
    }
    busy = false;
    draw();
    root.querySelector("[data-identity-league-status]")?.focus();
    if (changed) onLink();
  }

  const link = (player) => change((signal) => league.link(player.ref, player.extension, { signal }),
    own ? "Linked. Your own picture stays beside your name on the session lists."
      : "Linked. Your league photo now shows beside your name on the session lists.");

  // An account with no identity: the identity is created with the league's name, then linked to
  // the league's record. The page is told the outcome and draws what the account has now.
  async function create(player) {
    if (busy || !canCreate) return;
    const ticket = ++generation;
    controller?.abort();
    controller = new AbortController();
    const current = () => ticket === generation && isCurrent();
    busy = true; message = "Creating your identity from your league record…"; problem = false;
    for (const button of root.querySelectorAll("button")) button.disabled = true;
    const status = root.querySelector("[data-identity-league-status]");
    if (status) { status.textContent = message; status.setAttribute("role", "status"); status.className = ""; }
    onBusy(true);
    let identity = null;
    let linked = null;
    let outcome;
    try {
      identity = await createIdentity(player.name, { signal: controller.signal });
      if (!current()) { onBusy(false); return; }
      try {
        linked = await league.link(player.ref, player.extension, { signal: controller.signal });
        outcome = { identity, linked: true, problem: null };
      } catch (error) {
        outcome = { identity, linked: false, problem: identityLeagueProblem(error?.code) };
      }
    } catch (error) {
      outcome = { identity: null, linked: false, problem: error };
    }
    if (!current()) { onBusy(false); return; }
    busy = false; message = "";
    if (identity) {
      // The account has an identity now: this block shows its link, or offers to link it.
      name = player.name;
      own = null;   // a new identity has no picture of its own yet
      mine = linked ? { playerId: linked.playerId, ref: linked.ref, photo: linked.photo } : { playerId: null, ref: null, photo: null };
      state = mine.ref ? "linked" : "unlinked";
    }
    draw();   // not created: the picker is offered again, closed
    onBusy(false);
    onCreated(outcome);
  }

  function click(event) {
    const button = event.target.closest("button[data-identity-league]");
    if (!button || button.disabled || !root.contains(button)) return;
    if (button.dataset.identityLeague === "reload") void load();
    else if (button.dataset.identityLeague === "unlink") {
      void change((signal) => league.unlink(null, { signal }), "The link is removed.");
    }
  }

  root.addEventListener("click", click);
  return {
    show(displayName, picture = null) {
      name = typeof displayName === "string" ? displayName : "";
      own = identityPicture(picture);
      void load();
    },
    offer() {
      if (!canCreate) { generation += 1; controller?.abort(); state = "hidden"; draw(); return; }
      if (state === "create") return;    // already offered: an open picker stays as it is
      generation += 1; controller?.abort();
      name = ""; own = null; mine = null; message = ""; problem = false; busy = false; state = "create"; draw();
    },
    hide() { generation += 1; controller?.abort(); state = "hidden"; draw(); },
    dispose() {
      generation += 1;
      controller?.abort();
      picker?.dispose();
      stopFallback();
      root.removeEventListener("click", click);
      root.replaceChildren();
    },
  };
}
