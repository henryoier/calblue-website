// A session's page with the league: a first-time member picks themselves instead of typing, and
// league photos stand on the list. Invented sessions, people and league players; no other site
// is contacted.
import { sessionDetailView } from "../views/sessions.js";
import { testAsync } from "./runner.js";
import { sessionTestService, sessionTestSettle, sessionTestId, sessionTestSummary, sessionTestWithDetail as withDetail,
  sessionTestProfiles, sessionNameForm, sessionSubmitName, sessionLine } from "./sessions.test.js";
import { leagueTestService, leagueTestPhoto } from "./league-picker.test.js";

const LEAGUE_TAKEN = "That league player is already linked to another account, so your photo was not added. If that is you, tell an organiser.";
const LEAGUE_OTHER = "Your league photo could not be added. You can add it later in My identity.";
const leagueSlot = (view) => view.main.querySelector("[data-session-league]");
const leagueState = (view) => view.main.querySelector("[data-session-league] [data-league]")?.dataset.league || null;
async function leaguePick(view, team, ref) {
  view.main.querySelector('[data-league-action="open"]').click(); await sessionTestSettle();
  const select = view.main.querySelector("[data-league-team]");
  select.value = String(team); select.dispatchEvent(new Event("change", { bubbles: true })); await sessionTestSettle();
  view.main.querySelector(`[data-league-player="${ref}"]`).click(); await sessionTestSettle();
}
// The three steps of a first sign-up, in the order they were made.
function leagueOrder(service, createProfile, league) {
  const order = [];
  const profile = async (...args) => { order.push("profile"); return createProfile(...args); };
  profile.calls = createProfile.calls;
  const link = league.link;
  league.link = (...args) => { order.push("link"); return link(...args); };
  const signUp = service.signUp;
  service.signUp = (...args) => { order.push("sign-up"); return signUp(...args); };
  return { order, profile };
}

testAsync("[session page] a member signing up for the first time is offered to find themselves in the league", async (t) => {
  const service = sessionTestService({ players: [] });
  const league = leagueTestService();
  await withDetail({ service, createProfile: sessionTestProfiles(service), league }, async (view) => {
    t.equal(sessionNameForm(view).dataset.sessionNameForm, "member");
    t.equal(leagueState(view), "closed");
    t.assert(sessionNameForm(view).contains(leagueSlot(view)), "inside the name form, under the note");
    t.equal(league.calls.lists.length + league.calls.links.length, 0, "nothing is asked until the picker is opened");
  });
});

testAsync("[session page] the league picker is for a first sign-up with an account, and only when the league is on", async (t) => {
  const first = () => sessionTestService({ players: [] });
  for (const [label, setup] of [
    ["no league service", (service) => ({ service, createProfile: sessionTestProfiles(service) })],
    ["a member who has a profile", () => ({ service: sessionTestService(), league: leagueTestService() })],
    ["a visitor who is not signed in", () => ({ service: sessionTestService({ players: [], signedIn: false }), league: leagueTestService() })],
    ["no way to save a profile", (service) => ({ service, league: leagueTestService() })],
  ]) {
    await withDetail(setup(first()), async (view) => {
      t.equal(leagueSlot(view), null, label);
      t.equal(view.main.querySelector("[data-league]"), null, label);
    });
  }
});

testAsync("[session page] picking oneself fills the name; signing up saves the profile, links the league player, then signs up", async (t) => {
  const service = sessionTestService({ players: [] });
  const league = leagueTestService();
  const { order, profile } = leagueOrder(service, sessionTestProfiles(service), league);
  await withDetail({ service, createProfile: profile, league }, async (view) => {
    await leaguePick(view, 701, "nccsf:12345");
    t.equal(leagueState(view), "picked");
    const input = sessionNameForm(view).elements.namedItem("name");
    t.equal(input.value, "Sam Example", "the league's name is in the field");
    sessionNameForm(view).dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await sessionTestSettle();
    t.equal(order.join(), "profile,link,sign-up");
    t.equal(profile.calls[0][0], "Sam Example");
    t.equal(league.calls.link[0][0], "nccsf:12345");
    t.equal(league.calls.link[0][1], "jpg");
    t.equal(service.calls.signUp[0][1], sessionTestId(977), "signed up as the profile that was just saved");
    t.equal(view.status().textContent, "You're in.");
    t.equal(view.main.querySelector("[data-session-league-note]"), null, "nothing to explain when the link went through");
    t.equal(sessionLine(view, sessionTestId(977)), "You're in. Cancel my place");
    t.equal(leagueSlot(view), null, "the picker was for the first sign-up only");
  });
});

testAsync("[session page] the name from the league can be changed before signing up, and the link is still made", async (t) => {
  const service = sessionTestService({ players: [] });
  const league = leagueTestService();
  const createProfile = sessionTestProfiles(service);
  await withDetail({ service, createProfile, league }, async (view) => {
    await leaguePick(view, 702, "nccsf:4401");
    t.equal(sessionNameForm(view).elements.namedItem("name").value, "Robin Example");
    await sessionSubmitName(view, "Robbie");
    t.equal(createProfile.calls[0][0], "Robbie");
    t.equal(league.calls.link[0][0], "nccsf:4401");
    t.equal(league.calls.link[0][1], "jpeg");
  });
});

testAsync("[session page] Not me takes the pick back: the typed name is used and nothing is linked", async (t) => {
  const service = sessionTestService({ players: [] });
  const league = leagueTestService();
  const createProfile = sessionTestProfiles(service);
  await withDetail({ service, createProfile, league }, async (view) => {
    await leaguePick(view, 701, "nccsf:12345");
    view.main.querySelector('[data-league-action="clear"]').click();
    t.equal(leagueState(view), "open");
    await sessionSubmitName(view, "Robin Example");
    t.equal(createProfile.calls[0][0], "Robin Example");
    t.equal(league.calls.link.length, 0);
    t.equal(service.calls.signUp.length, 1);
    t.equal(view.status().textContent, "You're in.");
  });
});

testAsync("[session page] a league player that cannot be linked never stops the sign-up, and the page says why there is no photo", async (t) => {
  for (const [code, sentence] of [["taken", LEAGUE_TAKEN], ["unconfirmed", LEAGUE_OTHER], ["access_denied", LEAGUE_OTHER]]) {
    const service = sessionTestService({ players: [] });
    const league = leagueTestService({ fail: { link: code } });
    const createProfile = sessionTestProfiles(service);
    await withDetail({ service, createProfile, league }, async (view) => {
      await leaguePick(view, 701, "nccsf:12345");
      sessionNameForm(view).dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await sessionTestSettle();
      t.equal(league.calls.link.length, 1, code);
      t.equal(service.calls.signUp.length, 1, "the sign-up goes through");
      t.equal(view.status().textContent, "You're in.");
      t.equal(view.main.querySelector("[data-session-league-note]").textContent, sentence, code);
      t.equal(view.error().hidden, true, "it is a note, not a failure of the sign-up");
    });
  }
});

testAsync("[session page] a profile that cannot be saved links nothing and signs nobody up", async (t) => {
  const service = sessionTestService({ players: [] });
  const league = leagueTestService();
  const createProfile = async () => { const error = new Error("identity_exists"); error.code = "identity_exists"; throw error; };
  await withDetail({ service, createProfile, league }, async (view) => {
    await leaguePick(view, 701, "nccsf:12345");
    sessionNameForm(view).dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await sessionTestSettle();
    t.equal(league.calls.link.length, 0);
    t.equal(service.calls.signUp.length, 0);
    t.equal(view.error().textContent, "Your account already has a player profile. Use the button above.");
    t.equal(leagueState(view), "picked", "the pick is kept for another try");
    t.equal(sessionNameForm(view).elements.namedItem("name").value, "Sam Example");
  });
});

testAsync("[session page] the picker keeps what it shows while the page around it is drawn again", async (t) => {
  const service = sessionTestService({ players: [] });
  const league = leagueTestService();
  await withDetail({ service, createProfile: sessionTestProfiles(service), league }, async (view) => {
    view.main.querySelector('[data-league-action="open"]').click(); await sessionTestSettle();
    const select = view.main.querySelector("[data-league-team]");
    select.value = "702"; select.dispatchEvent(new Event("change", { bubbles: true })); await sessionTestSettle();
    view.page("reload").click();
    await sessionTestSettle();
    t.equal(service.calls.detail.length, 2, "the page was drawn again");
    t.equal(leagueState(view), "open");
    t.equal(view.main.querySelector("[data-league-team]").value, "702");
    t.equal(view.main.querySelectorAll(".app-league-faces > li").length, 2);
    t.equal(league.calls.lists.length, 1, "the lists are not fetched again");
  });
});

testAsync("[session page] while a sign-up is on its way the picker's buttons wait with the page's", async (t) => {
  const service = sessionTestService({ players: [] });
  const league = leagueTestService();
  let release;
  const slow = new Promise((resolve) => { release = resolve; });
  const inner = sessionTestProfiles(service);
  const createProfile = async (...args) => { await slow; return inner(...args); };
  await withDetail({ service, createProfile, league }, async (view) => {
    await leaguePick(view, 701, "nccsf:12345");
    sessionNameForm(view).dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await sessionTestSettle();
    t.equal(view.main.querySelector('[data-league-action="clear"]').disabled, true);
    release();
    await sessionTestSettle();
    t.equal(view.status().textContent, "You're in.");
  });
});

// ---- League photos on the list -----------------------------------------------------------------

// A document that shows nothing: a picture in it is never fetched, so its element stays as drawn.
async function withQuietDetail(setup, run) {
  const page = document.implementation.createHTMLDocument("pictures");
  const main = page.createElement("main"); page.body.append(main);
  const cleanup = sessionDetailView(main, { session: sessionTestId(1), ...setup });
  try { await sessionTestSettle(); await run(main); }
  finally { cleanup(); }
}
const TEAM_BLACK = sessionTestId(801);
const person = (name, values = {}) => ({ display_name: name, jersey_number: null, participation: "player", team_id: null, ...values });

testAsync("[session page] a name with a league photo has the photo in its avatar, over the initials", async (t) => {
  const service = sessionTestService({ players: [], signedIn: false,
    attendees: [person("Sam Example", { photo_url: leagueTestPhoto(12345), jersey_number: 7 }), person("Kim Example"),
      person("Lee Example", { photo_url: leagueTestPhoto(7, "png") })],
    waitlist: [{ display_name: "Pat Example", photo_url: leagueTestPhoto(4401, "jpeg") }, { display_name: "Guest One" }] });
  await withQuietDetail({ service }, async (main) => {
    const faces = [...main.querySelectorAll(".app-sessions-faces li")];
    t.equal(faces.length, 5);
    t.equal(faces.map((face) => face.querySelector(".app-avatar img")?.getAttribute("src") || "-").join("|"),
      [leagueTestPhoto(12345), "-", leagueTestPhoto(7, "png"), leagueTestPhoto(4401, "jpeg"), "-"].join("|"));
    for (const image of main.querySelectorAll(".app-avatar img")) {
      t.equal(image.getAttribute("alt"), "");
      t.equal(image.getAttribute("loading"), "lazy");
      t.equal(image.parentNode.getAttribute("aria-hidden"), "true");
    }
    t.equal(faces.map((face) => face.querySelector(".app-avatar").dataset.initials).join("|"), "SE|KE|LE|PE|GO",
      "every avatar keeps its initials, with or without a photo");
    // What the list says is what it said without photos.
    t.equal(faces.map((face) => face.textContent.replace(/\s+/g, " ").trim()).join("|"),
      "#7 Sam Example|Kim Example|Lee Example|Pat Example|Guest One");
  });
});

testAsync("[session page] an address that is not a league photo never becomes a picture", async (t) => {
  const odd = ["https://photos.example.invalid/me.jpg", "javascript:alert(1)", "//nccsf.org/en/img/player/photo/123/thumb-12345.jpg",
    "https://nccsf.org/en/img/player/photo/123/thumb-12345.jpg?x=1", '"><img src=x onerror=alert(1)>', 7, {}, ""];
  const service = sessionTestService({ players: [], signedIn: false,
    attendees: odd.map((photo_url, index) => person(`Invented Player ${index + 1}`, { photo_url })),
    waitlist: [{ display_name: "Pat Example", photo_url: odd[0] }] });
  await withQuietDetail({ service }, async (main) => {
    t.equal(main.querySelectorAll(".app-sessions-faces li").length, odd.length + 1);
    t.equal(main.querySelectorAll("img").length, 0);
  });
});

testAsync("[session page] photos stand in a session with teams too, and a photo that cannot be loaded leaves the initials", async (t) => {
  const teams = sessionTestSummary(1, { capacity: 22, places_taken: 1,
    teams: [{ id: TEAM_BLACK, name: "Black", capacity: 11, taken: 1 }] });
  const service = sessionTestService({ players: [], signedIn: false, sessions: [teams],
    attendees: [person("Sam Example", { photo_url: leagueTestPhoto(12345), team_id: TEAM_BLACK })] });
  await withQuietDetail({ service }, async (main) => {
    t.equal(main.querySelector(".app-sessions-faces .app-avatar img").getAttribute("src"), leagueTestPhoto(12345));
  });
  // In this page the browser refuses the picture, as when the league's site cannot be reached.
  await withDetail({ service }, async (view) => {
    for (let turn = 0; turn < 50 && view.main.querySelector(".app-avatar img"); turn += 1) await sessionTestSettle();
    t.equal(view.main.querySelectorAll(".app-avatar img").length, 0);
    const avatar = view.main.querySelector(".app-sessions-faces .app-avatar");
    t.equal(getComputedStyle(avatar, "::before").content, '"SE"');
  });
});
