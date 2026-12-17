// Browser integration for sign-in with a password, with injected session, client and Auth doubles.
// No SDK, email, database or network is contacted, and the passwords are invented.
import { createApp } from "../js/app.js";
import { html, mount } from "../js/dom.js";
import { testAsync } from "./runner.js";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function settle() { for (let turn = 0; turn < 4; turn += 1) await tick(); }
const ACCOUNT = "c0380000-0000-4000-8000-000000000001";

function passwordFixture({ hash = "#/sign-in", passwordSignIn, authenticated = false, flow = {} } = {}) {
  const originalUrl = location.href;
  history.replaceState(null, "", hash);
  const listeners = new Set();
  let signedIn = authenticated;
  const session = {
    initSession: async () => { for (const listener of listeners) listener(); },
    getSession: () => signedIn ? { user: { id: ACCOUNT, email: "member@example.invalid" } } : null,
    getProfile: () => signedIn ? { displayName: "Invented member" } : null,
    getRoles: () => [], getSessionError: () => null, isAuthenticated: () => signedIn,
    onSessionChange: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    disposeSession: () => listeners.clear(),
    signIn: () => { signedIn = true; for (const listener of listeners) listener(); },
    signOut: async () => {}, refreshAccess: async () => {},
  };
  const client = { name: "the client the app loaded" };
  const root = document.createElement("div");
  mount(root, html`
    <a id="app-skip" href="#app">Skip to content</a>
    <header id="app-header" class="app-header"></header><nav id="app-nav" class="app-nav"></nav>
    <div id="app-status" class="app-status" hidden></div><main id="app" class="app-main" tabindex="-1"></main>
    <footer id="app-footer" class="app-footer"></footer>
  `);
  document.body.append(root);
  const authFlow = { assertSafeToLoad() {}, completeCallback: async () => ({ handled: false }), clearPending() {},
    requestLink: async () => ({ sent: true }) };
  for (const [name, run] of Object.entries(flow)) authFlow[name] = (...args) => run(session, ...args);
  // About sign-in and the password block only: the session screens are left out (sessions.app.test.js has them).
  const options = { root, session, loadClient: async () => client, configured: () => true, authFlow,
    loadFixtures: async () => ({ fixtures: [], failed: [] }), sessionsEnabled: false, leagueLink: false, sessionPresets: false,
    createIdentity: () => ({ list: async () => ({ own: null, children: [] }), load: async () => { throw new Error("not used"); },
      create: async () => { throw new Error("not used"); }, update: async () => { throw new Error("not used"); } }) };
  if (passwordSignIn !== undefined) options.passwordSignIn = passwordSignIn;
  const app = createApp(options);
  return { app, client, main: root.querySelector("#app"),
    dispose() { app.destroy(); root.remove(); history.replaceState(null, "", originalUrl); } };
}
const allThree = { signInWithPassword: async () => ({ signedIn: true, returnTo: "#/" }),
  createAccount: async () => ({ signedIn: false, confirm: true }), setPassword: async () => ({ saved: true }) };

testAsync("[sign-in password app] switched off, or with an Auth flow without it, no page mentions a password", async (t) => {
  for (const setup of [{ passwordSignIn: false, flow: allThree }, { passwordSignIn: true }, {}]) {
    const view = passwordFixture(setup);
    try {
      await view.app.start(); await settle();
      t.equal(view.main.querySelector("h1").textContent, "Sign in");
      t.equal(view.main.querySelector(".app-sign-in-password"), null, JSON.stringify(Object.keys(setup)));
      t.equal(view.main.querySelectorAll("form").length, 1);
    } finally { view.dispose(); }
    const identity = passwordFixture({ ...setup, hash: "#/identity", authenticated: true });
    try {
      await identity.app.start(); await settle();
      t.equal(identity.main.querySelector("h1").textContent, "My identity");
      t.equal(identity.main.querySelector("[data-identity-password]").childNodes.length, 0);
    } finally { identity.dispose(); }
  }
});

testAsync("[sign-in password app] as shipped the sign-in page begins with the password form and My identity has the password block", async (t) => {
  // The switch is left out, which proves what app/config.js does on its own.
  const view = passwordFixture({ flow: allThree });
  try {
    await view.app.start(); await settle();
    t.equal(view.main.querySelector("h1").textContent, "Sign in");
    const forms = [...view.main.querySelectorAll("form")];
    t.equal(forms.length, 2, "the password form and the email link's form");
    t.assert(forms[0].classList.contains("app-sign-in-password"), "the password form comes first");
    t.equal([...view.main.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent).join(" | "), "Password | Email link");
    t.equal(view.main.querySelector('[data-sign-in-panel="password"]').hidden, false, "the page opens on the password");
    t.equal(view.main.querySelector('[data-sign-in-panel="link"]').hidden, true);
  } finally { view.dispose(); }
  const identity = passwordFixture({ flow: allThree, hash: "#/identity", authenticated: true });
  try {
    await identity.app.start(); await settle();
    t.equal(identity.main.querySelector("h1").textContent, "My identity");
    t.assert(identity.main.querySelector("[data-identity-password]").childNodes.length > 0, "the password block is drawn");
  } finally { identity.dispose(); }
});

testAsync("[sign-in password app] switched on, a password is checked with the loaded client, and the person goes where they were going", async (t) => {
  const calls = [];
  const view = passwordFixture({ hash: "#/sign-in?returnTo=%23%2Fidentity", passwordSignIn: true, flow: { ...allThree,
    signInWithPassword: async (session, client, email, password, returnTo) => {
      calls.push({ client, email, password, returnTo });
      session.signIn();
      return { signedIn: true, returnTo };
    } } });
  try {
    await view.app.start(); await settle();
    const form = view.main.querySelector(".app-sign-in-password");
    form.querySelector('input[name="email"]').value = "member@example.invalid";
    form.querySelector('input[name="password"]').value = "long enough";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    t.equal(calls.length, 1);
    t.equal(calls[0].client, view.client);
    t.equal(`${calls[0].email} ${calls[0].password} ${calls[0].returnTo}`, "member@example.invalid long enough #/identity");
    t.equal(location.hash, "#/identity");
  } finally { view.dispose(); }
});

testAsync("[sign-in password app] a new account that must confirm its address stays on the sign-in page", async (t) => {
  const calls = [];
  const view = passwordFixture({ hash: "#/sign-in?returnTo=%23%2Fsessions", passwordSignIn: true, flow: { ...allThree,
    createAccount: async (_session, client, email, password, returnTo) => { calls.push({ client, email, password, returnTo }); return { signedIn: false, confirm: true }; } } });
  try {
    await view.app.start(); await settle();
    const form = view.main.querySelector(".app-sign-in-password");
    form.querySelector(".app-sign-in-password-mode").click();
    form.querySelector('input[name="email"]').value = "new@example.invalid";
    form.querySelector('input[name="password"]').value = "long enough";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    t.equal(`${calls[0].email} ${calls[0].returnTo}`, "new@example.invalid #/sessions");
    t.equal(calls[0].client, view.client);
    t.assert(location.hash.startsWith("#/sign-in"), location.hash);
    t.assert(form.querySelector(".app-sign-in-password-status").textContent.startsWith("Almost done."));
  } finally { view.dispose(); }
});

testAsync("[sign-in password app] Register from a session keeps that destination through the inline code", async (t) => {
  const here = "#/sessions/c0380000-0000-4000-8000-000000000002";
  const destinations = [];
  const view = passwordFixture({ hash: `#/sign-in?returnTo=${encodeURIComponent(here)}&tab=register`, flow: { ...allThree,
    createAccount: async (_session, _client, _email, _password, returnTo) => {
      destinations.push(returnTo);
      return { signedIn: false, confirm: true };
    },
    verifyCode: async (session, _client, _email, _code, returnTo) => {
      destinations.push(returnTo);
      session.signIn();
      return { signedIn: true, returnTo };
    } } });
  try {
    await view.app.start(); await settle();
    const q = (selector) => view.main.querySelector(selector);
    t.equal(q("h1").textContent, "Create a player account");
    t.equal(q("[data-sign-in-back]").getAttribute("href"), here);
    t.equal(q("[data-sign-in-guest] a").getAttribute("href"), here);
    q("#app-sign-in-register-email").value = "new@example.invalid";
    q("#app-sign-in-register-password").value = "long enough";
    q(".app-sign-in-register-submit").click();
    await settle();
    t.equal(q("[data-sign-in-register-code]").hidden, false);
    t.equal(location.hash.startsWith("#/sign-in?"), true);
    q("#app-sign-in-register-code").value = "654321";
    q(".app-sign-in-register-code-submit").click();
    await settle();
    t.equal(destinations.join("|"), `${here}|${here}`);
    t.equal(location.hash, here);
  } finally { view.dispose(); }
});

testAsync("[sign-in password app] a refused password stays on the sign-in page", async (t) => {
  const view = passwordFixture({ passwordSignIn: true, flow: { ...allThree,
    signInWithPassword: async () => { const error = new Error("raw"); error.code = "password_failed"; throw error; } } });
  try {
    await view.app.start(); await settle();
    const form = view.main.querySelector(".app-sign-in-password");
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    t.assert(location.hash.startsWith("#/sign-in"), location.hash);
    t.assert(form.querySelector(".app-sign-in-password-error").textContent.startsWith("The email or password is not right."));
  } finally { view.dispose(); }
});

testAsync("[sign-in password app] switched on, My identity sets a password for the signed-in account with the loaded client", async (t) => {
  const calls = [];
  const view = passwordFixture({ hash: "#/identity", passwordSignIn: true, authenticated: true, flow: { ...allThree,
    setPassword: async (_session, client, password) => { calls.push({ client, password }); return { saved: true }; } } });
  try {
    await view.app.start(); await settle();
    const slot = view.main.querySelector("[data-identity-password]");
    t.equal(slot.querySelector('input[name="username"]').value, "member@example.invalid", "the account's own address");
    slot.querySelector('input[name="password"]').value = "long enough";
    slot.querySelector("form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    t.equal(calls.length, 1);
    t.equal(calls[0].client, view.client);
    t.equal(calls[0].password, "long enough");
    t.assert(slot.querySelector("[data-password-status]").textContent.startsWith("Password saved."));
  } finally { view.dispose(); }
});
