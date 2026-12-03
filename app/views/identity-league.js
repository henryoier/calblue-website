// My identity: the link between the member's own identity and the NCCSF league's record of them.
// Linked, the league's small photo shows beside their name on the session lists.
import { html, mount } from "../js/dom.js";
import { avatarTemplate, avatarFallback } from "./avatar.js";
import { leaguePicker } from "./league-picker.js";

const PROBLEMS = {
  taken: "Another account is already linked to that league player. If that is you, tell an organiser.",
  no_identity: "Create your identity first.",
  access_denied: "Sign in again to change the link.",
  unconfirmed: "We could not confirm that the link was saved. Reload and check before trying again.",
};
const OTHER_PROBLEM = "The link could not be saved. Check your connection and try again.";

/**
 * Draws into `root`. `league` is the league service (js/league.js).
 * Returns { show(name), hide(), dispose() }: show(name) is called once the member's own identity
 * is known, with its display name; hide() when there is none.
 */
export function identityLeague(root, { league, isCurrent = () => true } = {}) {
  const available = ["lists", "links", "link", "unlink"].every((name) => typeof league?.[name] === "function");
  let name = "";
  let state = "hidden";   // hidden | loading | failed | unlinked | linked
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
    mount(root, html`<section class="app-state app-identity-league" aria-labelledby="identity-league-title" aria-busy="${busy ? "true" : "false"}">
      <h2 id="identity-league-title">League photo</h2>
      ${state === "loading" ? html`<p role="status">Loading your league link…</p>`
        : state === "failed" ? html`<p>Your league link could not be loaded.</p>
          <button type="button" class="app-button" data-identity-league="reload">Try again</button>`
        : state === "linked" ? html`<p class="app-league-picked">${avatarTemplate(name, mine.photo)}<span>Linked to your record in the NCCSF league. Your league photo shows beside your name on the session lists.</span></p>
          <button type="button" class="app-button" data-identity-league="unlink">Remove the link</button>`
        : html`<div data-identity-league-picker></div>`}
      <p data-identity-league-status role="${problem ? "alert" : "status"}" class="${problem ? "app-error" : ""}" tabindex="-1">${message}</p>
    </section>`);
    for (const button of root.querySelectorAll("button")) button.disabled = busy;
    const slot = root.querySelector("[data-identity-league-picker]");
    if (slot) picker = leaguePicker(slot, { league, isCurrent, onPick(player) { if (player) void link(player); } });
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
    try {
      const result = await action(controller.signal);
      if (ticket !== generation || !isCurrent()) return;
      mine = { playerId: result.playerId, ref: result.ref, photo: result.photo };
      state = mine.ref ? "linked" : "unlinked";
      message = done;
    } catch (error) {
      if (ticket !== generation || !isCurrent()) return;
      message = PROBLEMS[error?.code] || OTHER_PROBLEM;
      problem = true;
    }
    busy = false;
    draw();
    root.querySelector("[data-identity-league-status]")?.focus();
  }

  const link = (player) => change((signal) => league.link(player.ref, player.extension, { signal }),
    "Linked. Your league photo now shows beside your name on the session lists.");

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
    show(displayName) { name = typeof displayName === "string" ? displayName : ""; void load(); },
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
