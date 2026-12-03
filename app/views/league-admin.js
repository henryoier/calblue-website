// The Admins page: which identities are linked to a player of the NCCSF league, and removing a
// link. A link is first come, first served and nothing proves it, so an admin can take one away.
import { html, mount } from "../js/dom.js";
import { avatarTemplate, avatarFallback } from "./avatar.js";

const PROBLEMS = {
  access_denied: "Only admins can remove someone else's link.",
  no_identity: "That player is no longer there. The list is reloaded.",
  unconfirmed: "We could not confirm that the link was removed. The list is reloaded; check it before trying again.",
  busy: "A change is already in progress. Wait for its result.",
};
const OTHER_PROBLEM = "The link could not be removed. Check your connection and try again.";

/** Draws into `root`. `league` is the league service (js/league.js). Returns { dispose() }. */
export function leagueLinksBlock(root, { league, isCurrent = () => true } = {}) {
  const available = ["links", "lists", "unlink"].every((name) => typeof league?.[name] === "function");
  if (!available) { mount(root, html``); return { dispose() {} }; }
  let state = "loading";   // loading | failed | denied | ready
  let links = [];
  let known = new Map();   // a league player's reference -> { name, team, photo }, from the league's lists
  let asking = null;       // the player whose link the admin is about to remove
  let busy = false;
  let disposed = false;
  let generation = 0;
  let controller = null;
  let message = "";
  let problem = false;
  const stopFallback = avatarFallback(root);
  const current = () => !disposed && isCurrent();

  function row(link) {
    const player = known.get(link.ref);
    return html`<li data-league-link="${link.playerId}">${avatarTemplate(link.name, player?.photo)}
      <span><strong>${link.name.trim() || "Unnamed player"}</strong><br><span class="app-muted">Linked to <span
        translate="no">${player ? `${player.name}, ${player.team}` : link.ref}</span></span></span>
      ${asking === link.playerId
        ? html`<span data-league-links-ask>Remove this link?</span>
          <button type="button" class="app-button" data-league-links="confirm" data-player="${link.playerId}">Yes, remove</button>
          <button type="button" class="app-button" data-league-links="keep">Keep</button>`
        : html`<button type="button" class="app-button" data-league-links="ask" data-player="${link.playerId}">Remove the link</button>`}</li>`;
  }

  function draw() {
    mount(root, html`<section class="app-state" aria-labelledby="admins-league" aria-busy="${busy || state === "loading" ? "true" : "false"}">
      <h2 id="admins-league">League links</h2>
      <p class="app-muted">Members who linked their identity to a player of the NCCSF league. A link is first come, first served. Remove one that is not the member's own, and the right member can link again.</p>
      ${state === "loading" ? html`<p role="status">Loading the links…</p>`
        : state === "denied" ? html`<p data-league-links-none>Only admins can see the links.</p>`
        : state === "failed" ? html`<p>The links could not be loaded.</p>
          <button type="button" class="app-button" data-league-links="reload">Try again</button>`
        : links.length === 0 ? html`<p data-league-links-none>Nobody has linked a league player yet.</p>`
        : html`<ul class="app-sessions-found app-league-links">${links.map(row)}</ul>`}
      <p data-league-links-status role="${problem ? "alert" : "status"}" class="${problem ? "app-error" : ""}" tabindex="-1">${message}</p>
    </section>`);
    for (const button of root.querySelectorAll("button")) button.disabled = busy;
  }

  async function load(note = "", failed = false) {
    const ticket = ++generation;
    controller?.abort();
    controller = new AbortController();
    const signal = controller.signal;
    state = "loading"; asking = null; message = note; problem = failed; draw();
    try {
      // Without the league's lists a link is shown by its reference: the list of links still loads.
      const [answer, lists] = await Promise.all([league.links({ signal }), league.lists({ signal }).catch(() => null)]);
      if (ticket !== generation || !current()) return;
      known = new Map();
      for (const team of lists?.teams || []) {
        for (const player of team.players) known.set(player.ref, { name: player.name, team: team.name, photo: player.photo });
      }
      links = answer.links || [];
      state = answer.links === null ? "denied" : "ready";
    } catch {
      if (ticket !== generation || !current()) return;
      state = "failed";
    }
    draw();
    if (note) root.querySelector("[data-league-links-status]")?.focus();
  }

  async function remove(playerId) {
    if (busy || !current()) return;
    busy = true; message = ""; problem = false;
    for (const button of root.querySelectorAll("button")) button.disabled = true;
    let note = "The link is removed.";
    let failed = false;
    try { await league.unlink(playerId); }
    catch (error) { note = PROBLEMS[error?.code] || OTHER_PROBLEM; failed = true; }
    busy = false;
    if (current()) await load(note, failed);
  }

  function click(event) {
    const button = event.target.closest("button[data-league-links]");
    if (!button || button.disabled || !root.contains(button) || !current()) return;
    const action = button.dataset.leagueLinks;
    if (action === "reload") void load();
    else if (action === "ask") { asking = button.dataset.player; message = ""; problem = false; draw(); root.querySelector('[data-league-links="keep"]')?.focus(); }
    else if (action === "keep") { asking = null; draw(); }
    else if (action === "confirm" && button.dataset.player === asking) void remove(asking);
  }

  root.addEventListener("click", click);
  void load();
  return {
    dispose() {
      disposed = true;
      generation += 1;
      controller?.abort();
      stopFallback();
      root.removeEventListener("click", click);
    },
  };
}
