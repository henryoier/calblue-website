// "Find yourself in the league": a member picks their own record from the NCCSF league's player
// lists, so that their name and photo are filled in. Used on a session's page by a member who
// signs up for the first time, and on My identity.
//
// Team and player names come from the league and are not translated (translate="no").
import { html, mount, raw } from "../js/dom.js";
import { avatarTemplate, avatarFallback } from "./avatar.js";

/**
 * Draws the picker into `root`. `league` is the league service (js/league.js).
 * `onPick(player)` is told the pick: { ref, name, photo, extension, team }, or null when it is
 * taken back. Returns { picked(), reset(), dispose() }.
 */
export function leaguePicker(root, { league, onPick = () => {}, isCurrent = () => true } = {}) {
  const available = typeof league?.lists === "function" && typeof league?.links === "function";
  let state = "closed";   // closed | loading | failed | empty | open | picked
  let teams = [];
  let taken = new Set();
  let team = null;
  let picked = null;
  let generation = 0;
  let controller = null;
  const stopFallback = avatarFallback(root);

  // A player another account is linked to is shown, so that the real player can see it, but cannot be picked.
  const face = (player) => (taken.has(player.ref)
    ? html`<li><div class="app-league-face app-league-face-taken" data-league-taken="${player.ref}">${
      avatarTemplate(player.name, player.photo)}<span translate="no">${player.name}</span><span
      class="app-league-taken">Linked to another account</span></div></li>`
    : html`<li><button type="button" class="app-league-face" data-league-player="${player.ref}">${
      avatarTemplate(player.name, player.photo)}<span translate="no">${player.name}</span></button></li>`);

  function draw() {
    if (!available) { mount(root, html``); return; }
    if (state === "picked" && picked) {
      mount(root, html`<div class="app-league" data-league="picked">
        <p class="app-league-picked">${avatarTemplate(picked.name, picked.photo)}<span><strong translate="no">${picked.name}</strong><br><span
          translate="no" class="app-muted">${picked.team}</span></span>
          <button type="button" class="app-button" data-league-action="clear">Not me</button></p>
      </div>`);
      return;
    }
    if (state === "open") {
      const chosen = teams.find((item) => item.id === team) || null;
      mount(root, html`<div class="app-league" data-league="open">
        <div class="app-sessions-field"><label for="league-team">Your team in the league</label>
          <select id="league-team" data-league-team>
            <option value="">Choose a team</option>
            ${teams.map((item) => html`<option translate="no" value="${item.id}"${item.id === team ? raw(" selected") : null}>${item.name}</option>`)}
          </select></div>
        ${chosen ? html`<p class="app-muted" data-league-hint>Tap yourself. Link only your own record: your photo will show beside your name on the lists.</p>
          <ul class="app-league-faces">${chosen.players.map(face)}</ul>` : null}
        <div class="app-sessions-actions"><button type="button" class="app-button" data-league-action="close">Cancel</button></div>
      </div>`);
      return;
    }
    mount(root, html`<div class="app-league" data-league="${state}">
      ${state === "loading" ? html`<p role="status" data-league-status>Loading the league's players…</p>`
        : state === "failed" ? html`<p class="app-error" role="alert" data-league-problem>The league's players could not be loaded. Check your connection and try again.</p>
          <button type="button" class="app-button" data-league-action="open">Try again</button>`
        : state === "empty" ? html`<p class="app-muted" data-league-problem>The league's player lists are not available right now.</p>`
        : html`<p class="app-muted">Play in the NCCSF league? Your name and photo can be filled in from the league's site.</p>
          <button type="button" class="app-button" data-league-action="open">Find yourself in the league</button>`}
    </div>`);
  }

  async function open() {
    if (!available || state === "loading") return;
    const ticket = ++generation;
    controller?.abort();
    controller = new AbortController();
    state = "loading"; draw();
    try {
      const [lists, links] = await Promise.all([league.lists({ signal: controller.signal }),
        league.links({ signal: controller.signal })]);
      if (ticket !== generation || !isCurrent()) return;
      teams = lists.teams;
      // The member's own link is theirs to pick again.
      taken = new Set(links.taken.filter((ref) => ref !== links.mine?.ref));
      state = teams.length ? "open" : "empty";
    } catch {
      if (ticket !== generation || !isCurrent()) return;
      state = "failed";
    }
    draw();
    if (state === "open") root.querySelector("[data-league-team]")?.focus();
  }

  function pick(ref) {
    const chosen = teams.find((item) => item.id === team);
    const player = chosen?.players.find((item) => item.ref === ref);
    if (!player || taken.has(ref)) return;
    picked = { ...player, team: chosen.name };
    state = "picked"; draw();
    onPick(picked);
  }

  function clear(next) {
    const had = picked;
    picked = null; state = next; draw();
    if (had) onPick(null);
  }

  function click(event) {
    const button = event.target.closest("button");
    if (!button || button.disabled || !root.contains(button)) return;
    if (button.dataset.leagueAction === "open") void open();
    else if (button.dataset.leagueAction === "close") { generation += 1; clear("closed"); }
    else if (button.dataset.leagueAction === "clear") clear(teams.length ? "open" : "closed");
    else if (button.dataset.leaguePlayer) pick(button.dataset.leaguePlayer);
  }

  function change(event) {
    if (!event.target.matches("[data-league-team]")) return;
    const value = Number(event.target.value);
    team = teams.some((item) => item.id === value) ? value : null;
    draw();
    root.querySelector("[data-league-team]")?.focus();
  }

  root.addEventListener("click", click);
  root.addEventListener("change", change);
  draw();
  return {
    picked: () => picked,
    reset() { generation += 1; controller?.abort(); picked = null; team = null; state = "closed"; draw(); },
    dispose() {
      generation += 1;
      controller?.abort();
      stopFallback();
      root.removeEventListener("click", click);
      root.removeEventListener("change", change);
    },
  };
}
