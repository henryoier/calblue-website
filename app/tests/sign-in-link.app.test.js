// Browser integration for the link in a sign-in email, with injected session, client and Auth doubles.
// No SDK, email, database or network is contacted.
import { createApp } from "../js/app.js";
import { html, mount } from "../js/dom.js";
import { testAsync } from "./runner.js";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function settle() { for (let turn = 0; turn < 4; turn += 1) await tick(); }
const LINK_FAILED = "That sign-in link has been used already or has expired. A link and its code work once, for one hour. Ask for a new email.";

// `waiting`: a sign-in email's link was opened in this browser. `completeLink(session)` is what the button does.
function linkFixture({ hash = "#/sign-in", waiting = true, signedIn = false, completeLink, withoutLink = false } = {}) {
  const originalUrl = location.href;
  history.replaceState(null, "", hash);
  const listeners = new Set();
  let authenticated = signedIn;
  const session = {
    initSession: async () => { for (const listener of listeners) listener(); },
    getSession: () => authenticated ? { user: { id: "c0380000-0000-4000-8000-000000000001", email: "member@example.invalid" } } : null,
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
  const calls = { clients: [], dismissed: 0 };
  let linkIsWaiting = waiting;
  const authFlow = { assertSafeToLoad() {}, clearPending() { linkIsWaiting = false; },
    completeCallback: async () => linkIsWaiting && !withoutLink ? { handled: false, link: true } : { handled: false },
    requestLink: async () => ({ sent: true }), verifyCode: async () => ({ signedIn: true, returnTo: "#/" }),
    signInWithPassword: async () => ({ signedIn: true, returnTo: "#/" }), createAccount: async () => ({ signedIn: false, confirm: true }) };
  if (!withoutLink) {
    authFlow.linkWaiting = () => linkIsWaiting;
    authFlow.dismissLink = () => { calls.dismissed += 1; linkIsWaiting = false; };
    authFlow.completeLink = async (used) => {
      calls.clients.push(used);
      try {
        const result = await completeLink(session);
        linkIsWaiting = false;
        return result;
      } catch (error) {
        if (error.code === "link_failed") linkIsWaiting = false;   // as js/auth.js does: a refused link is spent
        throw error;
      }
    };
  }
  // About the sign-in page only: the session screens are left out (sessions.app.test.js has them).
  const app = createApp({ root, session, loadClient: async () => client, configured: () => true, authFlow,
    loadFixtures: async () => ({ fixtures: [], failed: [] }), sessionsEnabled: false, leagueLink: false, sessionPresets: false,
    signInCode: true, passwordSignIn: true });
  return { app, client, calls, main: root.querySelector("#app"),
    dispose() { app.destroy(); root.remove(); history.replaceState(null, "", originalUrl); } };
}
const failing = (code) => async () => { const error = new Error("raw secret detail"); error.code = code; throw error; };

testAsync("[sign-in link app] an opened link shows one button; pressing it uses the loaded client, and the person goes where they were going", async (t) => {
  const view = linkFixture({ completeLink: async (session) => { session.signIn(); return { signedIn: true, returnTo: "#/identity" }; } });
  try {
    await view.app.start(); await settle();
    t.equal(view.main.querySelector("h1").textContent, "Sign in");
    t.equal(view.main.querySelectorAll("form").length, 0, "no form beside the button");
    t.equal(view.calls.clients.length, 0, "starting the app uses nothing");
    view.main.querySelector(".app-sign-in-confirm-submit").click();
    await settle();
    t.equal(view.calls.clients.length, 1);
    t.equal(view.calls.clients[0], view.client);
    t.equal(location.hash, "#/identity");
  } finally { view.dispose(); }
});

testAsync("[sign-in link app] a refused link brings back the ordinary sign-in page, with the reason on top", async (t) => {
  const view = linkFixture({ completeLink: failing("link_failed") });
  try {
    await view.app.start(); await settle();
    view.main.querySelector(".app-sign-in-confirm-submit").click();
    await settle();
    t.assert(location.hash.startsWith("#/sign-in"), location.hash);
    t.equal(view.main.querySelector("[data-sign-in-confirm]"), null, "the button is gone");
    t.equal(view.main.querySelector('[role="alert"]').textContent.trim(), LINK_FAILED);
    t.equal([...view.main.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent).join(" | "), "Password | Email link | Email code");
    t.assert(!view.main.textContent.includes("raw secret detail"));
  } finally { view.dispose(); }
});

testAsync("[sign-in link app] a problem that may pass keeps the button, and Sign in another way brings the ordinary page with no complaint", async (t) => {
  const view = linkFixture({ completeLink: failing("link_unavailable") });
  try {
    await view.app.start(); await settle();
    const button = view.main.querySelector(".app-sign-in-confirm-submit");
    button.click();
    await settle();
    t.equal(view.main.querySelector(".app-sign-in-confirm-submit"), button, "the same page");
    t.equal(button.disabled, false);
    t.equal(view.main.querySelector(".app-sign-in-confirm-error").textContent, "Sign-in could not be completed. Check your connection and press the button again.");
    view.main.querySelector(".app-sign-in-confirm-dismiss").click();
    await settle();
    t.equal(view.calls.dismissed, 1);
    t.equal(view.main.querySelector("[data-sign-in-confirm]"), null);
    t.equal(view.main.querySelector('[role="alert"]:not([hidden])'), null, "nothing went wrong: no notice");
    t.equal(view.main.querySelectorAll('[role="tab"]').length, 3);
  } finally { view.dispose(); }
});

testAsync("[sign-in link app] a signed-in account keeps its session and is told the link was not used; with no link the page is the ordinary one", async (t) => {
  const signedIn = linkFixture({ signedIn: true, completeLink: async () => ({ signedIn: true, returnTo: "#/" }) });
  try {
    await signedIn.app.start(); await settle();
    t.equal(signedIn.main.querySelector(".app-sign-in-confirm-submit"), null);
    t.assert(signedIn.main.querySelector("[data-sign-in-link-unused]"), signedIn.main.textContent);
    t.equal(signedIn.calls.clients.length, 0);
  } finally { signedIn.dispose(); }
  for (const setup of [{ waiting: false }, { withoutLink: true }]) {
    const view = linkFixture(setup);
    try {
      await view.app.start(); await settle();
      t.equal(view.main.querySelector("[data-sign-in-confirm]"), null, JSON.stringify(setup));
      t.equal(view.main.querySelectorAll('[role="tab"]').length, 3);
    } finally { view.dispose(); }
  }
});
