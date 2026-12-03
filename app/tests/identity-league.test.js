// My identity: linking one's own identity to a league player, with invented players.
// Every operation is an injected double; no account, database or other site is contacted.
import { identityLeague } from "../views/identity-league.js";
import { identityView } from "../views/identity.js";
import { testAsync } from "./runner.js";
import { sessionTestSettle } from "./sessions.test.js";
import { leagueTestService, leagueTestPhoto, LEAGUE_TEST_ME } from "./league-picker.test.js";

async function withBlock(setup, run) {
  const previousFocus = document.activeElement;
  const root = document.createElement("div"); document.body.append(root);
  const league = setup.league === undefined ? leagueTestService() : setup.league;
  const block = identityLeague(root, { league, ...setup.options });
  const view = { root, league, block,
    button: (action) => root.querySelector(`[data-identity-league="${action}"]`),
    status: () => root.querySelector("[data-identity-league-status]"),
    picker: () => root.querySelector("[data-league]"),
    text: () => root.textContent.replace(/\s+/g, " ").trim(),
    async pick(team, ref) {
      root.querySelector('[data-league-action="open"]').click(); await sessionTestSettle();
      const select = root.querySelector("[data-league-team]");
      select.value = String(team); select.dispatchEvent(new Event("change", { bubbles: true })); await sessionTestSettle();
      root.querySelector(`[data-league-player="${ref}"]`).click(); await sessionTestSettle();
    } };
  try { await run(view); }
  finally {
    block.dispose(); root.remove();
    if (previousFocus?.isConnected && typeof previousFocus.focus === "function") previousFocus.focus();
  }
}

testAsync("[identity league] nothing is shown or asked until the member's own identity is known", async (t) => {
  await withBlock({}, async (view) => {
    await sessionTestSettle();
    t.equal(view.root.childNodes.length, 0);
    t.equal(view.league.calls.links.length, 0);
    view.block.show("Demo Member");
    await sessionTestSettle();
    t.equal(view.league.calls.links.length, 1);
    t.equal(view.root.querySelector("h2").textContent, "League photo");
    view.block.hide();
    t.equal(view.root.childNodes.length, 0);
  });
});

testAsync("[identity league] an account with no identity of its own has nothing to link", async (t) => {
  await withBlock({ league: leagueTestService({ mine: null }) }, async (view) => {
    view.block.show("Demo Member");
    await sessionTestSettle();
    t.equal(view.root.childNodes.length, 0);
  });
});

testAsync("[identity league] not linked yet: the picker is offered, closed", async (t) => {
  await withBlock({}, async (view) => {
    view.block.show("Demo Member");
    await sessionTestSettle();
    t.equal(view.picker().dataset.league, "closed");
    t.equal(view.button("unlink"), null);
    t.equal(view.status().textContent, "");
    t.equal(view.league.calls.lists.length, 0, "the league's lists are fetched only when the picker is opened");
  });
});

testAsync("[identity league] tapping oneself links at once, and the page then shows the link", async (t) => {
  await withBlock({}, async (view) => {
    view.block.show("Demo Member");
    await sessionTestSettle();
    await view.pick(701, "nccsf:12345");
    t.equal(view.league.calls.link.length, 1);
    t.equal(view.league.calls.link[0][0], "nccsf:12345");
    t.equal(view.league.calls.link[0][1], "jpg");
    t.equal(view.picker(), null, "the picker is gone");
    t.assert(view.text().includes("Linked to your record in the NCCSF league."), view.text());
    t.equal(view.status().textContent, "Linked. Your league photo now shows beside your name on the session lists.");
    t.equal(view.status().getAttribute("role"), "status");
    t.equal(document.activeElement, view.status(), "the result has the focus");
    t.equal(view.button("unlink").textContent, "Remove the link");
    t.equal(view.root.querySelector(".app-avatar").dataset.initials, "DM", "the member's own initials stay under the photo");
  });
});

testAsync("[identity league] already linked: the link is shown, and Remove the link takes it away", async (t) => {
  const league = leagueTestService({ mine: { playerId: LEAGUE_TEST_ME, ref: "nccsf:12345", photo: leagueTestPhoto(12345) }, taken: ["nccsf:12345"] });
  await withBlock({ league }, async (view) => {
    view.block.show("Demo Member");
    await sessionTestSettle();
    t.equal(view.picker(), null);
    t.equal(view.status().textContent, "");
    view.button("unlink").click();
    await sessionTestSettle();
    t.equal(league.calls.unlink.length, 1);
    t.equal(league.calls.unlink[0][0], null, "one's own link: no player is named");
    t.equal(view.status().textContent, "The link is removed.");
    t.equal(view.picker().dataset.league, "closed", "the picker is offered again");
    t.equal(view.button("unlink"), null);
  });
});

testAsync("[identity league] a league player somebody else holds is refused in plain words, and nothing changes", async (t) => {
  for (const [code, sentence] of [
    ["taken", "Another account is already linked to that league player. If that is you, tell an organiser."],
    ["no_identity", "Create your identity first."],
    ["access_denied", "Sign in again to change the link."],
    ["unconfirmed", "We could not confirm that the link was saved. Reload and check before trying again."],
    ["load_failed", "The link could not be saved. Check your connection and try again."],
    ["something_new", "The link could not be saved. Check your connection and try again."]]) {
    await withBlock({ league: leagueTestService({ fail: { link: code } }) }, async (view) => {
      view.block.show("Demo Member");
      await sessionTestSettle();
      await view.pick(701, "nccsf:12345");
      t.equal(view.status().textContent, sentence, code);
      t.equal(view.status().getAttribute("role"), "alert");
      t.equal(view.status().className, "app-error");
      t.equal(view.picker().dataset.league, "closed", "still not linked: the picker is offered");
      t.equal(view.button("unlink"), null);
    });
  }
});

testAsync("[identity league] a link that cannot be loaded says so, and Try again loads it", async (t) => {
  const failures = { links: "load_failed" };
  const league = leagueTestService({ fail: failures });
  await withBlock({ league }, async (view) => {
    view.block.show("Demo Member");
    await sessionTestSettle();
    t.assert(view.text().includes("Your league link could not be loaded."), view.text());
    t.equal(view.picker(), null);
    delete failures.links;
    view.button("reload").click();
    await sessionTestSettle();
    t.equal(view.picker().dataset.league, "closed");
    t.equal(league.calls.links.length, 2);
  });
});

testAsync("[identity league] while a change is on its way the buttons wait, and a second tap does nothing", async (t) => {
  const league = leagueTestService({ mine: { playerId: LEAGUE_TEST_ME, ref: "nccsf:12345", photo: leagueTestPhoto(12345) } });
  let release;
  const slow = new Promise((resolve) => { release = resolve; });
  const unlink = league.unlink;
  league.unlink = async (...args) => { await slow; return unlink(...args); };
  await withBlock({ league }, async (view) => {
    view.block.show("Demo Member");
    await sessionTestSettle();
    const button = view.button("unlink");
    button.click();
    t.equal(button.disabled, true);
    button.click();
    release();
    await sessionTestSettle();
    t.equal(league.calls.unlink.length, 1);
    t.equal(view.status().textContent, "The link is removed.");
  });
});

testAsync("[identity league] an answer for a page that is no longer shown is dropped", async (t) => {
  let shown = true;
  await withBlock({ options: { isCurrent: () => shown } }, async (view) => {
    view.block.show("Demo Member");
    shown = false;
    await sessionTestSettle();
    t.assert(view.text().includes("Loading your league link…"), "what was on the screen stays as it was");
  });
  await withBlock({ league: null }, async (view) => {
    view.block.show("Demo Member");
    await sessionTestSettle();
    t.equal(view.root.childNodes.length, 0, "without a league service there is no block");
  });
});

// ---- Inside My identity ------------------------------------------------------------------------

const IDENTITY_SELF = "c0250000-0000-4000-8000-000000000201";
function identityOwnService(own) {
  const row = own ? { id: IDENTITY_SELF, display_name: "Demo Member", verification_status: "pending", is_public: false,
    default_positions: ["CM"], preferred_number: 7 } : null;
  return { calls: { list: 0 },
    async list() { this.calls.list += 1; return { own: row, children: [] }; },
    async load() { throw new Error("not used"); }, async create() { throw new Error("not used"); }, async update() { throw new Error("not used"); } };
}
async function withIdentityPage(options, run) {
  const previousFocus = document.activeElement;
  const main = document.createElement("main"); main.className = "app-main"; document.body.append(main);
  const cleanup = identityView(main, options);
  try { await sessionTestSettle(); await sessionTestSettle(); await run(main); }
  finally {
    cleanup(); main.remove();
    if (previousFocus?.isConnected && typeof previousFocus.focus === "function") previousFocus.focus();
  }
}

testAsync("[identity league] My identity shows the league block under the member's own identity", async (t) => {
  const league = leagueTestService();
  await withIdentityPage({ service: identityOwnService(true), league }, async (main) => {
    const block = main.querySelector("[data-identity-league]");
    t.equal(block.querySelector("h2").textContent, "League photo");
    t.equal(block.querySelector("[data-league]").dataset.league, "closed");
    t.equal(league.calls.links.length, 1);
    const order = [...main.querySelectorAll("[data-identity-list], [data-identity-league], [data-identity-detail]")]
      .map((element) => Object.keys(element.dataset)[0]).join();
    t.equal(order, "identityList,identityLeague,identityDetail", "after the identities, before the private details");
  });
});

testAsync("[identity league] My identity has no league block without an identity of one's own, or with the option off", async (t) => {
  const league = leagueTestService();
  await withIdentityPage({ service: identityOwnService(false), league }, async (main) => {
    t.equal(main.querySelector("[data-identity-league]").childNodes.length, 0);
    t.equal(league.calls.links.length, 0);
  });
  await withIdentityPage({ service: identityOwnService(true) }, async (main) => {
    t.equal(main.querySelector("[data-identity-league]").childNodes.length, 0);
  });
});

testAsync("[identity league] leaving My identity clears the league block with the rest", async (t) => {
  const league = leagueTestService({ mine: { playerId: LEAGUE_TEST_ME, ref: "nccsf:12345", photo: leagueTestPhoto(12345) } });
  const main = document.createElement("main"); main.className = "app-main"; document.body.append(main);
  const cleanup = identityView(main, { service: identityOwnService(true), league });
  try {
    await sessionTestSettle(); await sessionTestSettle();
    t.assert(main.textContent.includes("Linked to your record in the NCCSF league."), "the link is shown");
    cleanup();
    t.equal(main.querySelector(".app-identity").childNodes.length, 0);
  } finally { cleanup(); main.remove(); }
});
