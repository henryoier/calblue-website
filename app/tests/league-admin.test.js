// The Admins page: who is linked to which league player, and removing a link. Invented people and
// league players; every operation is a local double.
import { leagueLinksBlock } from "../views/league-admin.js";
import { adminsView } from "../views/admins.js";
import { testAsync } from "./runner.js";
import { sessionTestSettle } from "./sessions.test.js";
import { leagueTestService, LEAGUE_TEST_ME } from "./league-picker.test.js";
import { adminTestService } from "./admins.test.js";

const OTHER = "c0370000-0000-4000-8000-000000000605";
const GONE = "c0370000-0000-4000-8000-000000000606";
const HOLDERS = [{ playerId: LEAGUE_TEST_ME, name: "Sam Example", ref: "nccsf:12345" },
  { playerId: OTHER, name: "Kim Example", ref: "nccsf:4401" },
  { playerId: GONE, name: "Pat Example", ref: "nccsf:999" }];   // a league player the league's lists no longer hold

async function withLinks(setup, run) {
  const previousFocus = document.activeElement;
  const root = document.createElement("div"); root.className = "app-sessions"; document.body.append(root);
  const league = setup.league === undefined ? leagueTestService({ holders: HOLDERS, taken: HOLDERS.map((holder) => holder.ref) }) : setup.league;
  const block = leagueLinksBlock(root, { league, ...setup.options });
  const view = { root, league, block,
    rows: () => [...root.querySelectorAll("[data-league-link]")],
    row: (player) => root.querySelector(`[data-league-link="${player}"]`),
    button: (action, player) => root.querySelector(`[data-league-links="${action}"]${player ? `[data-player="${player}"]` : ""}`),
    status: () => root.querySelector("[data-league-links-status]"),
    text: () => root.textContent.replace(/\s+/g, " ").trim() };
  try { await sessionTestSettle(); await run(view); }
  finally {
    block.dispose(); root.remove();
    if (previousFocus?.isConnected && typeof previousFocus.focus === "function") previousFocus.focus();
  }
}

testAsync("[league links] each link shows the member, and the league player by name and team", async (t) => {
  await withLinks({}, async (view) => {
    t.equal(view.root.querySelector("h2").textContent, "League links");
    t.assert(view.text().includes("A link is first come, first served."), view.text());
    t.equal(view.rows().length, 3);
    const lines = view.rows().map((row) => row.querySelector("span:not(.app-avatar)").textContent.replace(/\s+/g, " ").trim());
    t.equal(lines.join("|"), "Sam ExampleLinked to Sam Example, Invented Rovers|Kim ExampleLinked to Robin Example, Invented United|Pat ExampleLinked to nccsf:999",
      "a league player the lists no longer hold is shown by its reference");
    for (const row of view.rows()) {
      t.equal(row.querySelector("[translate='no']") !== null, true, "the league's names are not translated");
      t.equal(row.querySelector("button").textContent, "Remove the link");
    }
    t.equal(view.row(LEAGUE_TEST_ME).querySelector(".app-avatar").dataset.initials, "SE");
    t.equal(view.status().textContent, "");
    t.equal(view.league.calls.links.length, 1);
    t.equal(view.league.calls.lists.length, 1);
  });
});

testAsync("[league links] removing a link asks first; Keep changes nothing", async (t) => {
  await withLinks({}, async (view) => {
    view.button("ask", OTHER).click();
    t.equal(view.row(OTHER).querySelector("[data-league-links-ask]").textContent, "Remove this link?");
    t.equal([...view.row(OTHER).querySelectorAll("button")].map((button) => button.textContent).join("|"), "Yes, remove|Keep");
    t.equal(document.activeElement, view.button("keep"), "the safe answer has the focus");
    t.equal(view.row(LEAGUE_TEST_ME).querySelector("button").textContent, "Remove the link", "only that row asks");
    view.button("keep").click();
    t.equal(view.row(OTHER).querySelector("button").textContent, "Remove the link");
    t.equal(view.league.calls.unlink.length, 0);
  });
});

testAsync("[league links] Remove takes the link away for that player, reloads the list and says so", async (t) => {
  await withLinks({}, async (view) => {
    view.button("ask", OTHER).click();
    view.button("confirm", OTHER).click();
    await sessionTestSettle();
    t.equal(view.league.calls.unlink.length, 1);
    t.equal(view.league.calls.unlink[0][0], OTHER, "the player is named: it is not the admin's own link");
    t.equal(view.rows().length, 2);
    t.equal(view.row(OTHER), null);
    t.equal(view.status().textContent, "The link is removed.");
    t.equal(view.status().getAttribute("role"), "status");
    t.equal(document.activeElement, view.status());
    t.equal(view.league.calls.links.length, 2, "the list was read again");
  });
});

testAsync("[league links] a removal that fails says why in fixed words, and the list is read again", async (t) => {
  for (const [code, sentence] of [
    ["access_denied", "Only admins can remove someone else's link."],
    ["no_identity", "That player is no longer there. The list is reloaded."],
    ["unconfirmed", "We could not confirm that the link was removed. The list is reloaded; check it before trying again."],
    ["busy", "A change is already in progress. Wait for its result."],
    ["something_else", "The link could not be removed. Check your connection and try again."]]) {
    const league = leagueTestService({ holders: HOLDERS, fail: { unlink: code } });
    await withLinks({ league }, async (view) => {
      view.button("ask", OTHER).click();
      view.button("confirm", OTHER).click();
      await sessionTestSettle();
      t.equal(view.status().textContent, sentence, code);
      t.equal(view.status().getAttribute("role"), "alert");
      t.equal(view.rows().length, 3, "nothing was removed");
      t.equal(league.calls.links.length, 2);
    });
  }
});

testAsync("[league links] with nobody linked, with the links not loading, and for an account that is not an admin", async (t) => {
  await withLinks({ league: leagueTestService({ holders: [] }) }, async (view) => {
    t.equal(view.root.querySelector("[data-league-links-none]").textContent, "Nobody has linked a league player yet.");
    t.equal(view.root.querySelectorAll("button").length, 0);
  });
  const failures = { links: "load_failed" };
  const league = leagueTestService({ holders: HOLDERS, fail: failures });
  await withLinks({ league }, async (view) => {
    t.assert(view.text().includes("The links could not be loaded."), view.text());
    delete failures.links;
    view.button("reload").click();
    await sessionTestSettle();
    t.equal(view.rows().length, 3);
  });
  // The database tells only an admin who holds each link.
  await withLinks({ league: leagueTestService({ taken: ["nccsf:12345"] }) }, async (view) => {
    t.equal(view.root.querySelector("[data-league-links-none]").textContent, "Only admins can see the links.");
    t.equal(view.rows().length, 0);
  });
});

testAsync("[league links] when the league's lists cannot be loaded the links are still listed, by reference", async (t) => {
  const league = leagueTestService({ holders: HOLDERS, fail: { lists: "load_failed" } });
  await withLinks({ league }, async (view) => {
    t.equal(view.rows().length, 3);
    t.equal(view.rows().map((row) => row.querySelector("[translate='no']").textContent).join("|"), "nccsf:12345|nccsf:4401|nccsf:999");
    t.equal(view.root.querySelectorAll(".app-avatar img").length, 0);
  });
});

testAsync("[league links] a second press while removing sends nothing more, and a page that is gone is left alone", async (t) => {
  const league = leagueTestService({ holders: HOLDERS });
  let release;
  const slow = new Promise((resolve) => { release = resolve; });
  const unlink = league.unlink;
  league.unlink = async (...args) => { await slow; return unlink(...args); };
  await withLinks({ league }, async (view) => {
    view.button("ask", OTHER).click();
    const confirm = view.button("confirm", OTHER);
    confirm.click();
    t.equal(confirm.disabled, true);
    confirm.click();
    release();
    await sessionTestSettle();
    t.equal(league.calls.unlink.length, 1);
    t.equal(view.rows().length, 2);
  });
  let shown = true;
  const other = leagueTestService({ holders: HOLDERS });
  const failing = other.unlink;
  other.unlink = async (...args) => { shown = false; return failing(...args); };
  await withLinks({ league: other, options: { isCurrent: () => shown } }, async (view) => {
    view.button("ask", OTHER).click();
    view.button("confirm", OTHER).click();
    await sessionTestSettle();
    t.equal(other.calls.links.length, 1, "nothing is read again for a page that is no longer shown");
  });
  await withLinks({ league: null }, async (view) => { t.equal(view.root.childNodes.length, 0, "without a league service there is no block"); });
});

testAsync("[league links] the Admins page has the block under its own two parts when it is given the league service", async (t) => {
  const draw = async (options, run) => {
    const main = document.createElement("main"); main.className = "app-main"; document.body.append(main);
    const cleanup = adminsView(main, { service: adminTestService(), self: null, ...options });
    try { await sessionTestSettle(); await run(main); } finally { cleanup(); main.remove(); }
  };
  const league = leagueTestService({ holders: HOLDERS });
  await draw({ league }, async (main) => {
    t.equal([...main.querySelectorAll("h2")].map((heading) => heading.textContent).join("|"), "Current admins|Make someone an admin|League links");
    t.equal(main.querySelectorAll("[data-league-link]").length, 3);
    // The page's own buttons still work beside it.
    t.assert(main.querySelector("[data-admin-remove]") !== null || main.querySelector("[data-admin-self]") !== null, "the admins are listed");
  });
  await draw({}, async (main) => {
    t.equal(main.querySelector("[data-admins-league]").childNodes.length, 0);
    t.equal(main.querySelectorAll("h2").length, 2);
  });
});
