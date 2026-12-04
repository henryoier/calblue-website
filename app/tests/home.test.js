// The members home page. With the session screens off it says what is here and that sign-up is
// being tried out; with them on it sends people to the sessions. Neither calls anything unfinished.
import { homeView } from "../views/home.js";
import { test, assert, equal } from "./runner.js";

function home(state) {
  const main = document.createElement("main");
  homeView(main, { profile: null, roles: [], authenticated: false, session: null, ...state });
  return { main, text: main.textContent.replace(/\s+/g, " ").trim(),
    links: [...main.querySelectorAll("a")].map((anchor) => anchor.getAttribute("href")) };
}

test("[home] with the session screens off, a visitor reads what is here and that sign-up is being tried out", () => {
  for (const state of [{}, { sessionsEnabled: false }, { sessionsEnabled: "true" }]) {
    const { main, text, links } = home(state);
    equal(main.querySelector("h1").textContent, "Members home");
    assert(text.includes("Your CalBlue account and your player details are kept here."), text);
    equal(main.querySelector("[data-home-trial]").textContent,
      "Signing up for training, pickup and games here is being tried out with a small group first. It is not open to everyone yet.");
    assert(!/placeholder|still being built|issue #|foundation|none assigned/i.test(text), text);
    equal(main.querySelector("[data-home-sign-in]").textContent.trim(), "Sign in or create an account");
    equal(JSON.stringify(links), JSON.stringify(["#/sign-in"]));
    equal(main.querySelector("ul"), null, "a visitor gets no empty list");
    equal(main.querySelector("[data-home-sessions]"), null, "and no way into screens that are off");
  }
});

test("[home] with the session screens off, a member sees their name and their pages, and no empty role line", () => {
  const member = home({ authenticated: true, roles: [], profile: { displayName: "Invented Member" } });
  equal(member.main.querySelector("[data-home-account]").textContent, "Signed in as Invented Member.");
  assert(!member.text.includes("none assigned") && !member.text.includes("Roles:"), member.text);
  equal(JSON.stringify(member.links), JSON.stringify(["#/identity", "#/manage/pickup"]));
  equal(member.main.querySelector("[data-home-sign-in]"), null);
  assert(Boolean(member.main.querySelector("[data-home-trial]")), "a member reads the same sentence about sign-up");
  const admin = home({ authenticated: true, roles: ["admin"], profile: { displayName: "Invented Admin" } });
  equal(admin.main.querySelector("[data-home-account]").textContent, "Signed in as Invented Admin. Roles: admin.");
  equal(JSON.stringify(admin.links), JSON.stringify(["#/identity", "#/manage/pickup", "#/admin/verify"]));
  const unnamed = home({ authenticated: true, roles: [], profile: { email: "member@example.invalid", isEmpty: true } });
  equal(unnamed.main.querySelector("[data-home-account] strong").textContent, "member@example.invalid");
  assert(unnamed.text.includes("It does not have a display name yet"));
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
  equal(JSON.stringify(links), JSON.stringify(["#/sessions", "#/sessions", "#/identity", "#/manage"]));
  assert(text.includes("Manage: create and run sessions, for administrators and team organisers"), text);
  equal(main.querySelector("[data-home-sign-in]"), null);
});

test("[home] with the session screens on, an admin has the same three pages, and Manage says what is behind it", () => {
  const { main, text, links } = home({ sessionsEnabled: true, authenticated: true, roles: ["admin"],
    profile: { displayName: "Invented Admin" } });
  equal(main.querySelector("[data-home-account]").textContent, "Signed in as Invented Admin. Roles: admin.");
  equal(JSON.stringify(links), JSON.stringify(["#/sessions", "#/sessions", "#/identity", "#/manage"]));
  assert(text.includes("Manage: sessions, attendance, fees, admins and player verification"), text);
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
