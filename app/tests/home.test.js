// The members home page. With the session screens off it is the page it always was; with them
// on it sends people to the sessions instead of describing features as unfinished.
import { homeView } from "../views/home.js";
import { test, assert, equal } from "./runner.js";

function home(state) {
  const main = document.createElement("main");
  homeView(main, { profile: null, roles: [], authenticated: false, session: null, ...state });
  return { main, text: main.textContent.replace(/\s+/g, " ").trim(),
    links: [...main.querySelectorAll("a")].map((anchor) => anchor.getAttribute("href")) };
}

test("[home] with the session screens off, the page is the one it always was", () => {
  for (const state of [{}, { sessionsEnabled: false }, { sessionsEnabled: "true" }]) {
    const { text, links } = home(state);
    assert(text.includes("Registration, check-in, and billing are still being built."), "the old status sentence");
    assert(text.includes("Games — placeholder for issue #34"), "the old Games line");
    equal(JSON.stringify(links), JSON.stringify(["#/sign-in", "#/games"]));
  }
  const signedIn = home({ authenticated: true, roles: [], profile: { displayName: "Invented Member" } });
  assert(signedIn.text.includes("Signed in as Invented Member. Roles: none assigned."));
  equal(JSON.stringify(signedIn.links), JSON.stringify(["#/games", "#/identity", "#/manage/pickup"]));
});

test("[home] with the session screens on, a visitor is sent to the sessions and nothing is called unfinished", () => {
  const { main, text, links } = home({ sessionsEnabled: true });
  equal(main.querySelector("h1").textContent, "Members home");
  assert(!/placeholder|still being built|issue #/i.test(text), text);
  equal(main.querySelector("[data-home-sessions]").getAttribute("href"), "#/sessions");
  equal(main.querySelector("[data-home-sessions]").textContent, "See the sessions");
  assert(main.querySelector("[data-home-sign-in]").textContent.includes("add your name to a session without an account"));
  equal(JSON.stringify(links), JSON.stringify(["#/sessions", "#/sign-in", "#/sessions"]));
  equal(main.querySelector("[data-home-account]"), null);
});

test("[home] with the session screens on, a member sees their name and their pages, and no empty role line", () => {
  const { main, text, links } = home({ sessionsEnabled: true, authenticated: true, roles: [],
    profile: { displayName: "Invented Member" } });
  equal(main.querySelector("[data-home-account]").textContent, "Signed in as Invented Member.");
  assert(!text.includes("none assigned") && !text.includes("Roles:"), text);
  equal(JSON.stringify(links), JSON.stringify(["#/sessions", "#/sessions", "#/identity", "#/manage/pickup"]));
  assert(text.includes("Manage sessions: create and publish sessions"), "the manage link is named for sessions");
  equal(main.querySelector("[data-home-sign-in]"), null);
});

test("[home] with the session screens on, an admin also gets the pages for running a session", () => {
  const { main, links } = home({ sessionsEnabled: true, authenticated: true, roles: ["admin"],
    profile: { displayName: "Invented Admin" } });
  equal(main.querySelector("[data-home-account]").textContent, "Signed in as Invented Admin. Roles: admin.");
  equal(JSON.stringify(links), JSON.stringify(["#/sessions", "#/sessions", "#/identity", "#/manage/pickup", "#/sessions/run", "#/admin/verify"]));
});

test("[home] a name is text, never markup, and an account without a name is told what the page shows instead", () => {
  const name = '<img src=x onerror="alert(1)">';
  const { main } = home({ sessionsEnabled: true, authenticated: true, roles: [], profile: { displayName: name } });
  equal(main.querySelector("[data-home-account] strong").textContent, name);
  equal(main.querySelector("img"), null);
  const empty = home({ sessionsEnabled: true, authenticated: true, roles: [],
    profile: { email: "member@example.invalid", isEmpty: true } });
  equal(empty.main.querySelector("[data-home-account] strong").textContent, "member@example.invalid");
  assert(empty.text.includes("It does not have a display name yet"));
});
