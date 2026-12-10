// My identity: the NCCSF league's record of a player, as a template for a new identity (the
// owner's rule of 2026-12-09). An account with no identity yet can find itself in the league's
// lists. The page then opens its form filled in with the league's name and photo; the person
// adds the rest and saves. From then on the identity is their own, and nothing here is shown.
// This block saves nothing itself, and has no heading: it stands inside "Your player identity".
import { html, mount } from "../js/dom.js";
import { leaguePicker } from "./league-picker.js";

/**
 * Draws into `root`. `league` is the league service (js/league.js): its lists are read when the
 * picker is opened, and not before.
 * `onPick(player)` is told the league player the person picked as themselves:
 * { ref, name, photo, extension }.
 * Returns { offer(), hide(), dispose() }:
 *   offer()  the account has no identity yet: the picker is offered, closed;
 *   hide()   nothing is shown: an identity exists, a form is open, or nothing is known.
 */
export function identityLeague(root, { league, isCurrent = () => true, onPick = () => {} } = {}) {
  const available = ["lists", "links"].every((name) => typeof league?.[name] === "function");
  let offered = false;
  let picker = null;

  function draw() {
    picker?.dispose();
    picker = null;
    if (!available || !offered) { mount(root, html``); return; }
    mount(root, html`<div class="app-identity-league" data-identity-league-state="offered"><div data-identity-league-picker></div></div>`);
    picker = leaguePicker(root.querySelector("[data-identity-league-picker]"), { league, isCurrent,
      onPick(player) {
        if (!player || !offered || !isCurrent()) return;
        onPick({ ref: player.ref, name: player.name, photo: player.photo, extension: player.extension });
      } });
  }

  return {
    offer() {
      if (offered && picker) return;    // already offered: an open picker stays as it is
      offered = true;
      draw();
    },
    hide() {
      if (!offered && !picker) return;
      offered = false;
      draw();
    },
    dispose() {
      offered = false;
      picker?.dispose();
      picker = null;
      root.replaceChildren();
    },
  };
}
