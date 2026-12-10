// Finding yourself in the league: the picker, with invented teams and players.
// No picture is fetched: this page refuses pictures from other sites (see index.html).
import { leaguePicker } from "../views/league-picker.js";
import { avatarTemplate, avatarFallback } from "../views/avatar.js";
import { mount } from "../js/dom.js";
import { testAsync } from "./runner.js";
import { sessionTestSettle, sessionTestError, sessionTestGate } from "./sessions.test.js";

export const leagueTestPhoto = (player, extension = "jpg") => `https://nccsf.org/en/img/player/photo/${Math.floor(player / 100)}/thumb-${player}.${extension}`;
const leagueTestPlayer = (id, name, extension = "jpg") => ({ ref: `nccsf:${id}`, name, photo: leagueTestPhoto(id, extension), extension });
export const LEAGUE_TEST_TEAMS = [
  { id: 701, name: "Invented Rovers", players: [leagueTestPlayer(12301, "Kim Example", "png"), leagueTestPlayer(12345, "Sam Example")] },
  { id: 702, name: "Invented United", players: [leagueTestPlayer(4401, "Robin Example", "jpeg"), leagueTestPlayer(7, "Alex Example")] },
];
export const LEAGUE_TEST_ME = "c0370000-0000-4000-8000-000000000604";

/** A double of the league service: records each call; `fail` names a call and the error it ends with. */
// `holders` is what an admin is told: [{ playerId, name, ref }]. Without it the answer is a member's.
export function leagueTestService({ teams = LEAGUE_TEST_TEAMS, taken = [], mine = { playerId: LEAGUE_TEST_ME, ref: null, photo: null },
  fail = {}, gates = {}, holders = null } = {}) {
  const calls = { lists: [], links: [], link: [], unlink: [] };
  const state = { mine, taken: [...taken], holders: holders ? holders.map((holder) => ({ ...holder })) : null };
  const answer = async (name, value) => {
    if (gates[name]) await gates[name].promise;
    if (fail[name]) throw sessionTestError(fail[name]);
    return value();
  };
  return { calls, state,
    lists: (...args) => { calls.lists.push(args); return answer("lists", () => ({ updatedAt: "2026-12-03T05:00:00+00:00", teams })); },
    links: (...args) => { calls.links.push(args); return answer("links", () => ({ mine: state.mine, taken: [...state.taken],
      links: state.holders ? state.holders.map((holder) => ({ ...holder })) : null })); },
    link: (ref, extension, ...rest) => { calls.link.push([ref, extension, ...rest]); return answer("link", () => {
      const number = Number(ref.slice(6));
      state.mine = { playerId: LEAGUE_TEST_ME, ref, photo: extension ? leagueTestPhoto(number, extension) : null };
      return { ...state.mine };
    }); },
    unlink: (...args) => { calls.unlink.push(args); return answer("unlink", () => {
      const named = args[0];
      if (named && state.holders) {
        const held = state.holders.find((holder) => holder.playerId === named);
        state.holders = state.holders.filter((holder) => holder.playerId !== named);
        if (held) state.taken = state.taken.filter((ref) => ref !== held.ref);
        return { playerId: named, ref: null, photo: null };
      }
      state.mine = { playerId: LEAGUE_TEST_ME, ref: null, photo: null };
      return { ...state.mine };
    }); },
  };
}

async function withPicker(setup, run) {
  const root = document.createElement("div"); document.body.append(root);
  const picks = [];
  const league = setup.league === undefined ? leagueTestService() : setup.league;
  const picker = leaguePicker(root, { league, onPick: (player) => picks.push(player), ...setup.options });
  const view = { root, league, picker, picks,
    state: () => root.querySelector("[data-league]")?.dataset.league,
    button: (action) => root.querySelector(`[data-league-action="${action}"]`),
    team: () => root.querySelector("[data-league-team]"),
    faces: () => [...root.querySelectorAll(".app-league-faces > li")],
    face: (ref) => root.querySelector(`[data-league-player="${ref}"]`),
    text: () => root.textContent.replace(/\s+/g, " ").trim(),
    async open() { view.button("open").click(); await sessionTestSettle(); },
    async choose(team) { view.team().value = String(team); view.team().dispatchEvent(new Event("change", { bubbles: true })); await sessionTestSettle(); } };
  try { await sessionTestSettle(); await run(view); }
  finally { picker.dispose(); root.remove(); }
}

testAsync("[league picker] it starts closed, and asks for nothing until it is opened", async (t) => {
  await withPicker({}, async (view) => {
    t.equal(view.state(), "closed");
    t.assert(view.text().includes("Play in the NCCSF league?"), view.text());
    t.equal(view.button("open").textContent, "Find yourself in the league");
    t.equal(view.league.calls.lists.length + view.league.calls.links.length, 0);
    t.equal(view.picker.picked(), null);
  });
});

testAsync("[league picker] opened, it lists the league's teams; a team's players appear once the team is chosen", async (t) => {
  await withPicker({}, async (view) => {
    await view.open();
    t.equal(view.state(), "open");
    t.equal(view.league.calls.lists.length, 1);
    t.equal(view.league.calls.links.length, 1);
    t.equal([...view.team().options].map((option) => option.textContent).join("|"), "Choose a team|Invented Rovers|Invented United");
    t.equal(view.team().labels[0].textContent, "Your team in the league");
    t.equal(view.faces().length, 0, "no faces before a team is chosen");
    t.equal(document.activeElement, view.team(), "the team list has the focus");
    await view.choose(702);
    t.equal(view.team().value, "702");
    t.equal(view.faces().map((face) => face.textContent.replace(/\s+/g, " ").trim()).join("|"), "Robin Example|Alex Example");
    t.assert(view.root.querySelector("[data-league-hint]").textContent.startsWith("Tap yourself:"), "the hint says whose record to tap");
    await view.choose(701);
    t.equal(view.faces().map((face) => face.textContent.replace(/\s+/g, " ").trim()).join("|"), "Kim Example|Sam Example");
    await view.choose("");
    t.equal(view.faces().length, 0);
  });
});

testAsync("[league picker] names from the league are not translated, and each face is a button with the name", async (t) => {
  await withPicker({}, async (view) => {
    await view.open();
    await view.choose(701);
    for (const option of [...view.team().options].slice(1)) t.equal(option.getAttribute("translate"), "no");
    const face = view.face("nccsf:12345");
    t.equal(face.tagName, "BUTTON");
    t.equal(face.type, "button");
    t.equal(face.querySelector("span[translate='no']").textContent, "Sam Example");
    t.equal(face.querySelector(".app-avatar").getAttribute("aria-hidden"), "true");
    t.equal(face.querySelector(".app-avatar").dataset.initials, "SE");
  });
});

testAsync("[league picker] tapping a face picks that player and tells the page; Not me takes it back", async (t) => {
  await withPicker({}, async (view) => {
    await view.open();
    await view.choose(701);
    view.face("nccsf:12345").click();
    t.equal(view.state(), "picked");
    t.equal(JSON.stringify(view.picks), JSON.stringify([{ ref: "nccsf:12345", name: "Sam Example", photo: leagueTestPhoto(12345),
      extension: "jpg", team: "Invented Rovers" }]));
    t.equal(view.picker.picked().ref, "nccsf:12345");
    t.equal(view.text(), "Sam ExampleInvented Rovers Not me");
    view.button("clear").click();
    t.equal(view.state(), "open");
    t.equal(view.picks.length, 2);
    t.equal(view.picks[1], null);
    t.equal(view.picker.picked(), null);
    t.equal(view.team().value, "701", "the team stays chosen");
    t.equal(view.league.calls.lists.length, 1, "the lists are not fetched again");
  });
});

testAsync("[league picker] a player another account is linked to is shown and cannot be picked", async (t) => {
  const league = leagueTestService({ taken: ["nccsf:12345"] });
  await withPicker({ league }, async (view) => {
    await view.open();
    await view.choose(701);
    t.equal(view.face("nccsf:12345"), null, "no button for a taken player");
    const taken = view.root.querySelector('[data-league-taken="nccsf:12345"]');
    t.equal(taken.tagName, "DIV");
    t.equal(taken.textContent.replace(/\s+/g, " ").trim(), "Sam ExampleLinked to another account");
    taken.click();
    t.equal(view.state(), "open");
    t.equal(view.picks.length, 0);
    t.equal(view.face("nccsf:12301").tagName, "BUTTON", "the others can be picked");
  });
});

testAsync("[league picker] the member's own link is theirs to pick again", async (t) => {
  const league = leagueTestService({ taken: ["nccsf:12345", "nccsf:12301"],
    mine: { playerId: LEAGUE_TEST_ME, ref: "nccsf:12345", photo: leagueTestPhoto(12345) } });
  await withPicker({ league }, async (view) => {
    await view.open();
    await view.choose(701);
    t.equal(view.face("nccsf:12345").tagName, "BUTTON");
    t.equal(view.face("nccsf:12301"), null);
  });
});

testAsync("[league picker] lists that cannot be loaded say so, and Try again loads them", async (t) => {
  const failures = { lists: "load_failed" };
  const league = leagueTestService({ fail: failures });
  await withPicker({ league }, async (view) => {
    await view.open();
    t.equal(view.state(), "failed");
    t.equal(view.root.querySelector("[data-league-problem]").textContent,
      "The league's players could not be loaded. Check your connection and try again.");
    t.equal(view.root.querySelector("[data-league-problem]").getAttribute("role"), "alert");
    t.equal(view.button("open").textContent, "Try again");
    delete failures.lists;
    await view.open();
    t.equal(view.state(), "open");
    t.equal(league.calls.lists.length, 2);
  });
  const links = leagueTestService({ fail: { links: "access_denied" } });
  await withPicker({ league: links }, async (view) => {
    await view.open();
    t.equal(view.state(), "failed", "without the list of taken players nothing is offered");
  });
});

testAsync("[league picker] an empty league file says the lists are not available", async (t) => {
  await withPicker({ league: leagueTestService({ teams: [] }) }, async (view) => {
    await view.open();
    t.equal(view.state(), "empty");
    t.equal(view.text(), "The league's player lists are not available right now.");
    t.equal(view.root.querySelectorAll("button").length, 0);
  });
});

testAsync("[league picker] Cancel closes it, and an answer that arrives afterwards is dropped", async (t) => {
  const gate = sessionTestGate();
  const league = leagueTestService({ gates: { lists: gate } });
  await withPicker({ league }, async (view) => {
    view.button("open").click();
    await sessionTestSettle();
    t.equal(view.state(), "loading");
    t.equal(view.root.querySelector("[data-league-status]").getAttribute("role"), "status");
    view.picker.reset();
    t.equal(view.state(), "closed");
    gate.resolve();
    await sessionTestSettle();
    t.equal(view.state(), "closed", "the late answer does not open it");
  });
  await withPicker({}, async (view) => {
    await view.open();
    await view.choose(701);
    view.button("close").click();
    t.equal(view.state(), "closed");
    t.equal(view.picks.length, 0);
  });
});

testAsync("[league picker] a page that is no longer shown gets nothing drawn into it", async (t) => {
  let shown = true;
  await withPicker({ options: { isCurrent: () => shown } }, async (view) => {
    view.button("open").click();
    shown = false;
    await sessionTestSettle();
    t.equal(view.state(), "loading", "what was on the screen stays as it was");
  });
});

testAsync("[league picker] without a league service there is no picker", async (t) => {
  for (const league of [null, {}, { lists: () => Promise.resolve({}) }]) {
    await withPicker({ league }, async (view) => {
      t.equal(view.root.childNodes.length, 0);
    });
  }
});

// ---- Avatars with a photo --------------------------------------------------------------------

// A document that shows nothing: a picture in it is never fetched, so its element stays as drawn.
const leagueInert = () => document.implementation.createHTMLDocument("pictures");

testAsync("[avatar] a league photo is a picture over the initials; any other address draws no picture", async (t) => {
  const page = leagueInert();
  const root = page.createElement("div"); page.body.append(root);
  mount(root, avatarTemplate("Sam Example", leagueTestPhoto(12345, "jpeg")));
  const avatar = root.querySelector(".app-avatar");
  const image = avatar.querySelector("img");
  t.equal(image.getAttribute("src"), "https://nccsf.org/en/img/player/photo/123/thumb-12345.jpeg");
  t.equal(image.getAttribute("alt"), "", "the name is beside it: the picture says nothing more");
  t.equal(image.getAttribute("loading"), "lazy");
  t.equal(avatar.dataset.initials, "SE", "the initials stay under the picture");
  t.equal(avatar.getAttribute("aria-hidden"), "true");
  t.equal(avatar.textContent, "");
  for (const other of [null, undefined, "", "https://photos.example.invalid/me.jpg", "javascript:alert(1)",
    "https://nccsf.org/en/img/player/photo/123/12345_AbCdEf.jpeg", '"><img src=x onerror=alert(1)>']) {
    mount(root, avatarTemplate("Sam Example", other));
    t.equal(root.querySelectorAll("img").length, 0, String(other));
    t.equal(root.querySelector(".app-avatar").dataset.initials, "SE");
  }
});

testAsync("[avatar] a photo that cannot be loaded is taken away, and the initials show", async (t) => {
  t.assert(document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content.includes("img-src 'self'"),
    "this page must refuse pictures from other sites");
  const root = document.createElement("div"); document.body.append(root);
  const stop = avatarFallback(root);
  try {
    // In this page the browser refuses the picture, as it would be refused when the league's site is down.
    mount(root, avatarTemplate("Sam Example", leagueTestPhoto(12345)));
    t.equal(root.querySelectorAll("img").length, 1);
    for (let turn = 0; turn < 50 && root.querySelector("img"); turn += 1) await sessionTestSettle();
    t.equal(root.querySelectorAll("img").length, 0, "the picture that did not load is gone");
    const avatar = root.querySelector(".app-avatar");
    t.equal(getComputedStyle(avatar, "::before").content, '"SE"');
    t.equal(getComputedStyle(avatar).position, "relative");
    // Only an avatar's own picture is taken away.
    const other = document.createElement("img"); root.append(other);
    other.dispatchEvent(new Event("error"));
    t.equal(other.isConnected, true);
    stop();
    mount(root, avatarTemplate("Sam Example", leagueTestPhoto(12346)));
    root.querySelector("img").dispatchEvent(new Event("error"));
    t.equal(root.querySelectorAll("img").length, 1, "after stop() nothing is listened for");
  } finally { stop(); root.remove(); }
});
