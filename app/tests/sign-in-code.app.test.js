// Browser integration for sign-in with a code, with injected session, client and Auth doubles.
// No SDK, email, database or network is contacted.
import { createApp } from "../js/app.js";
import { html, mount } from "../js/dom.js";
import { testAsync } from "./runner.js";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function settle() { for (let turn = 0; turn < 4; turn += 1) await tick(); }

function codeFixture({ hash = "#/sign-in", signInCode, verifyCode } = {}) {
  const originalUrl = location.href;
  history.replaceState(null, "", hash);
  const listeners = new Set();
  let authenticated = false;
  const session = {
    initSession: async () => { for (const listener of listeners) listener(); },
    getSession: () => authenticated ? { user: { id: "c0360000-0000-4000-8000-000000000001", email: "member@example.invalid" } } : null,
    getProfile: () => authenticated ? { displayName: "Invented member" } : null,
    getRoles: () => [], getSessionError: () => null, isAuthenticated: () => authenticated,
    onSessionChange: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    disposeSession: () => listeners.clear(),
    signIn: () => { authenticated = true; for (const listener of listeners) listener(); },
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
  if (verifyCode) authFlow.verifyCode = (...args) => verifyCode(session, ...args);
  // About the sign-in page only: the session screens are left out (sessions.app.test.js has them).
  const options = { root, session, loadClient: async () => client, configured: () => true, authFlow,
    loadFixtures: async () => ({ fixtures: [], failed: [] }), sessionsEnabled: false, leagueLink: false, sessionPresets: false };
  if (signInCode !== undefined) options.signInCode = signInCode;
  const app = createApp(options);
  return { app, client, main: root.querySelector("#app"),
    dispose() { app.destroy(); root.remove(); history.replaceState(null, "", originalUrl); } };
}

testAsync("[sign-in code app] as shipped the sign-in page offers the code; switched off, or with an Auth flow without it, it offers none", async (t) => {
  // The first setup leaves the switch out, which proves what app/config.js does on its own.
  for (const [setup, offered] of [[{ verifyCode: async () => ({ signedIn: true, returnTo: "#/" }) }, true], [{ signInCode: true }, false],
    [{ signInCode: false, verifyCode: async () => ({ signedIn: true, returnTo: "#/" }) }, false], [{}, false]]) {
    const view = codeFixture(setup);
    try {
      await view.app.start(); await settle();
      t.equal(view.main.querySelector("h1").textContent, "Sign in");
      t.equal(Boolean(view.main.querySelector(".app-sign-in-code")), offered, JSON.stringify(Object.keys(setup)));
    } finally { view.dispose(); }
  }
});

testAsync("[sign-in code app] switched on, a typed code is checked with the loaded client, and the person goes where they were going", async (t) => {
  const calls = [];
  const view = codeFixture({ hash: "#/sign-in?returnTo=%23%2Fidentity", signInCode: true,
    verifyCode: async (session, client, email, code, returnTo) => {
      calls.push({ client, email, code, returnTo });
      session.signIn();
      return { signedIn: true, returnTo };
    } });
  try {
    await view.app.start(); await settle();
    const form = view.main.querySelector(".app-sign-in-code");
    form.querySelector('input[name="email"]').value = "member@example.invalid";
    form.querySelector('input[name="code"]').value = "123456";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    t.equal(calls.length, 1);
    t.equal(calls[0].client, view.client);
    t.equal(`${calls[0].email} ${calls[0].code} ${calls[0].returnTo}`, "member@example.invalid 123456 #/identity");
    t.equal(location.hash, "#/identity");
  } finally { view.dispose(); }
});

testAsync("[sign-in code app] a refused code stays on the sign-in page", async (t) => {
  const view = codeFixture({ signInCode: true, verifyCode: async () => { const error = new Error("raw"); error.code = "code_failed"; throw error; } });
  try {
    await view.app.start(); await settle();
    const form = view.main.querySelector(".app-sign-in-code");
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    t.assert(location.hash.startsWith("#/sign-in"), location.hash);
    t.assert(form.querySelector(".app-sign-in-code-error").textContent.startsWith("That code did not work."));
  } finally { view.dispose(); }
});
