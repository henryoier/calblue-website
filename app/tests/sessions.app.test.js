// Browser-only app integration for the session screens. The session store, the Auth flow and
// the session service are all injected: no email link, SDK, database or network is contacted.
import { createApp } from "../js/app.js";
import { html, mount } from "../js/dom.js";
import { testAsync } from "./runner.js";
import { sessionTestService, sessionTestSettle, sessionTestId, SESSION_TEST_ME } from "./sessions.test.js";

const SESSION_APP_ACCOUNT_A = "c0340000-0000-4000-8000-000000000701";
const SESSION_APP_ACCOUNT_B = "c0340000-0000-4000-8000-000000000702";
function sessionAppSession({ authenticated = false, roles = [], accountId = SESSION_APP_ACCOUNT_A } = {}) {
  const listeners = new Set();
  let state = { authenticated, roles, accountId };
  const emit = () => { for (const listener of listeners) listener(state); };
  const session = {
    initSession: async (client) => { if (!client) state = { ...state, authenticated: false, roles: [] }; emit(); },
    getSession: () => state.authenticated ? { user: { id: state.accountId, email: "sessions-browser@example.invalid" } } : null,
    getProfile: () => state.authenticated ? { displayName: "Invented member" } : null,
    getRoles: () => state.roles,
    getSessionError: () => null,
    isAuthenticated: () => state.authenticated,
    onSessionChange: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    disposeSession: () => listeners.clear(),
    set: (next) => { state = { ...state, ...next }; emit(); },
    signOut: async () => session.set({ authenticated: false, roles: [] }),
    refreshAccess: async () => {},
  };
  return session;
}
function sessionAppFactory() {
  const instances = [];
  const factory = (scope) => {
    const service = sessionTestService({ players: [SESSION_TEST_ME] });
    instances.push({ scope, service });
    return service;
  };
  factory.instances = instances;
  return factory;
}
function sessionAppFixture({ hash = "#/sessions", session = sessionAppSession(), factory = sessionAppFactory(),
  client = {}, enabled = true } = {}) {
  const originalUrl = location.href; const originalTitle = document.title; const previousFocus = document.activeElement;
  history.replaceState(null, "", hash);
  const root = document.createElement("div");
  mount(root, html`
    <a id="app-skip" href="#app">Skip to content</a>
    <header id="app-header" class="app-header"></header><nav id="app-nav" class="app-nav"></nav>
    <div id="app-status" class="app-status" hidden></div><main id="app" class="app-main" tabindex="-1"></main>
    <footer id="app-footer" class="app-footer"></footer>
  `);
  document.body.append(root);
  const options = { root, session, loadClient: async () => client, configured: () => true,
    authFlow: { assertSafeToLoad() {}, completeCallback: async () => ({ handled: false }), clearPending() {},
      requestLink: async () => { throw new Error("This test must not request an email link."); } },
    createSessions: factory };
  // Leaving the switch out proves what the shipped default does.
  if (enabled !== undefined) options.sessionsEnabled = enabled;
  const app = createApp(options);
  const main = root.querySelector("#app");
  return { app, root, main, session, factory,
    nav: () => [...root.querySelectorAll("#app-nav a")].map((anchor) => anchor.textContent.trim()),
    dispose() {
      app.destroy(); root.remove(); history.replaceState(null, "", originalUrl); document.title = originalTitle;
      if (previousFocus?.isConnected && typeof previousFocus.focus === "function") previousFocus.focus();
    } };
}

testAsync("[sessions app] as shipped, the session screens are switched off", async (t) => {
  for (const enabled of [undefined, false]) {
    const view = sessionAppFixture({ enabled });
    try {
      await view.app.start(); await sessionTestSettle();
      t.equal(view.factory.instances.length, 0);
      t.assert(view.nav().includes("Games") && !view.nav().includes("Sessions"), view.nav().join(","));
      t.equal(view.main.querySelector(".app-sessions"), null);
      t.equal(view.main.querySelector("h1").textContent, "Page not found");
    } finally { view.dispose(); }
  }
  const games = sessionAppFixture({ enabled: false, hash: "#/games" });
  try {
    await games.app.start(); await sessionTestSettle();
    t.equal(games.main.querySelector("h1").textContent, "Games");
    t.assert(games.main.textContent.includes("Not available yet."));
    t.equal(games.factory.instances.length, 0);
  } finally { games.dispose(); }
});

testAsync("[sessions app] switched on, a signed-out visitor reads the list and is offered sign-in", async (t) => {
  const view = sessionAppFixture();
  try {
    await view.app.start(); await sessionTestSettle();
    t.equal(view.factory.instances.length, 1);
    t.assert(view.nav().includes("Sessions") && !view.nav().includes("Games"), view.nav().join(","));
    t.equal(view.root.querySelector('#app-nav a[href="#/sessions"]').getAttribute("aria-current"), "page");
    t.equal(view.main.querySelector("h1").textContent, "Sessions");
    t.equal(view.main.querySelectorAll("[data-session-row]").length, 1);
    t.equal(document.title.includes("Sessions"), true);
  } finally { view.dispose(); }
});

testAsync("[sessions app] the sign-in link on a session screen leads back to it", async (t) => {
  const factory = () => sessionTestService({ players: [], signedIn: false });
  const view = sessionAppFixture({ factory, hash: `#/sessions/${sessionTestId(1)}` });
  try {
    await view.app.start(); await sessionTestSettle();
    const link = [...view.main.querySelectorAll("a")].find((anchor) => anchor.textContent === "Sign in");
    t.assert(link.getAttribute("href").startsWith("#/sign-in?returnTo="), link.getAttribute("href"));
    t.assert(decodeURIComponent(link.getAttribute("href")).endsWith(`#/sessions/${sessionTestId(1)}`), link.getAttribute("href"));
  } finally { view.dispose(); }
});

testAsync("[sessions app] the old Games address shows the session list when switched on", async (t) => {
  const view = sessionAppFixture({ hash: "#/games" });
  try {
    await view.app.start(); await sessionTestSettle();
    t.equal(view.main.querySelector("h1").textContent, "Sessions");
    t.equal(view.factory.instances.length, 1);
  } finally { view.dispose(); }
});

testAsync("[sessions app] a session's address opens that session", async (t) => {
  const view = sessionAppFixture({ hash: `#/sessions/${sessionTestId(1)}`, session: sessionAppSession({ authenticated: true }) });
  try {
    await view.app.start(); await sessionTestSettle();
    t.equal(view.factory.instances.length, 1);
    t.equal(view.factory.instances[0].service.calls.detail[0][0], sessionTestId(1));
    t.equal(view.main.querySelector("h1").textContent, "Invented pickup 1");
    t.equal(view.main.querySelector('[data-session-action="sign_up"]').textContent, "Sign up");
  } finally { view.dispose(); }
});

testAsync("[sessions app] signing in, switching account or signing out starts the screen again", async (t) => {
  const view = sessionAppFixture();
  try {
    await view.app.start(); await sessionTestSettle();
    const first = view.factory.instances[0];
    t.equal(first.scope.isCurrent(), true);
    view.session.set({ authenticated: true });
    await sessionTestSettle();
    t.equal(first.scope.isCurrent(), false, "the signed-out screen's service is no longer current");
    t.equal(view.factory.instances.length, 2);
    const second = view.factory.instances[1];
    t.equal(second.scope.isCurrent(), true);
    view.session.set({ accountId: SESSION_APP_ACCOUNT_B });
    await sessionTestSettle();
    t.equal(second.scope.isCurrent(), false, "another account never receives this account's answers");
    t.equal(view.factory.instances.length, 3);
    await view.session.signOut();
    await sessionTestSettle();
    t.equal(view.factory.instances[2].scope.isCurrent(), false);
    t.equal(view.factory.instances.length, 4);
    t.equal(view.main.querySelector("h1").textContent, "Sessions");
  } finally { view.dispose(); }
});

testAsync("[sessions app] without the account service the screen says so and builds no service", async (t) => {
  const view = sessionAppFixture({ client: null });
  try {
    await view.app.start(); await sessionTestSettle();
    t.equal(view.factory.instances.length, 0);
    t.equal(view.main.querySelector("[data-sessions-error]").textContent,
      "Sessions could not be loaded. Check your connection and reload.");
  } finally { view.dispose(); }
});
