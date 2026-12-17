// Browser-only app integration for the session screens. The session store, the Auth flow and
// the session service are all injected: no email link, SDK, database or network is contacted.
import { createApp } from "../js/app.js";
import { html, mount } from "../js/dom.js";
import { testAsync } from "./runner.js";
import { sessionTestService, sessionTestSettle, sessionTestId, sessionTestSummary, SESSION_TEST_ME } from "./sessions.test.js";
import { sessionRunTestService, sessionRunTestPeople } from "./session-run.test.js";
import { feeTestService, reportTestService } from "./session-admin.test.js";
import { pickupTestService, pickupTestRow } from "./pickup.test.js";
import { adminTestService } from "./admins.test.js";
import { photoTestService } from "./photos.test.js";
import { photographerTestService } from "./photographers.test.js";
import { galleryTestAlbum, galleryTestService } from "./albums.test.js";
import { albumTestService } from "./album.test.js";
import { draftTestService } from "./session-drafts.test.js";
import { leagueTestService } from "./league-picker.test.js";
import { presetTestService } from "./presets.test.js";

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
  client = {}, enabled = true, peopleFactory = null, feeFactory = null, pickupFactory = null, preview = null,
  adminFactory = null, loadFixtures = null, identityFactory = null, leagueFactory = null, leagueLink = false,
  presetFactory = null, sessionPresets = false, shareTools = "shipped", sessionFinish = true, profileRequired = false,
  accountLists = false, register = false, photographers = false, photographerFactory = null, galleryFactory = null,
  teamWaiting = false } = {}) {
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
      requestLink: async () => { throw new Error("This test must not request an email link."); },
      // `register`: the sign-in page can create an account, so a page may lead to its Register tab.
      ...(register ? { createAccount: async () => { throw new Error("This test must not create an account."); } } : {}) },
    createSessions: factory };
  if (peopleFactory) options.createSessionPeople = peopleFactory;
  if (feeFactory) options.createFees = feeFactory;
  if (pickupFactory) options.createPickup = pickupFactory;
  if (preview) options.preview = preview;
  if (adminFactory) options.createAdmins = adminFactory;
  if (photographerFactory) options.createPhotographers = photographerFactory;
  // The albums of the Photos page: an in-memory service without albums unless a test brings its own. No test asks for a picture.
  options.createGallery = galleryFactory || (() => galleryTestService([]));
  options.mediaBase = "";
  // No test of the app decodes a picture or sends one: files are made ready and put by stand-ins.
  options.albumTools = { prepare: async (file) => ({ full: { size: file.size }, thumb: { size: 10 } }), put: async () => {} };
  // Most of these tests run without the photographers' pages; "shipped" leaves the switch out,
  // which proves what app/config.js does on its own (the pages are on since December 11, 2026).
  if (photographers !== "shipped") options.photographers = photographers;
  if (identityFactory) options.createIdentity = identityFactory;
  // The tests never fetch the public site's league lists: without a double there is no league service.
  options.createLeague = leagueFactory || (() => null);
  // "shipped" leaves the switch out, which proves what app/config.js does on its own.
  if (leagueLink !== "shipped") options.leagueLink = leagueLink;
  if (presetFactory) options.createPresets = presetFactory;
  if (sessionPresets !== "shipped") options.sessionPresets = sessionPresets;
  // Most of these tests run with finishing on, as it was built; "shipped" leaves the switch out,
  // which proves what app/config.js does on its own.
  if (sessionFinish !== "shipped") options.sessionFinish = sessionFinish;
  // Most of these tests run with the profile rule off, where a first sign-up makes the profile on
  // the session's page, as it was built; "shipped" leaves the switch out, which proves what
  // app/config.js does on its own.
  if (profileRequired !== "shipped") options.profileRequired = profileRequired;
  // Most of these tests run with typed names on every list, as it was built; "shipped" leaves the
  // switch out, which proves what app/config.js does on its own.
  if (accountLists !== "shipped") options.accountLists = accountLists;
  // And without a waitlist for a full team, as it was built; "shipped" leaves the switch out.
  if (teamWaiting !== "shipped") options.teamWaiting = teamWaiting;
  // The tests never fetch the public site's schedule files.
  options.loadFixtures = loadFixtures || (async () => ({ fixtures: [], failed: [] }));
  options.loadGames = async () => [];   // the tests of the app never fetch the public site's schedules
  // The tests never touch this browser's real storage for names added without an account.
  options.sessionDevice = { get: () => null, ensure: () => "t".repeat(64) };
  // "shipped" leaves the switch out, which proves what app/config.js does on its own.
  if (enabled !== "shipped") options.sessionsEnabled = enabled;
  // "shipped" leaves the app to read this page's own address, clipboard and title for Share.
  if (shareTools !== "shipped") options.shareTools = shareTools;
  const app = createApp(options);
  const main = root.querySelector("#app");
  return { app, root, main, session, factory,
    nav: () => [...root.querySelectorAll("#app-nav a")].map((anchor) => anchor.textContent.trim()),
    // The menu's own entries, in order, without the links of the note under it.
    menu: () => [...root.querySelectorAll("#app-nav .app-nav-list a")].map((anchor) => anchor.textContent.trim()).join("|"),
    dispose() {
      app.destroy(); root.remove(); history.replaceState(null, "", originalUrl); document.title = originalTitle;
      if (previousFocus?.isConnected && typeof previousFocus.focus === "function") previousFocus.focus();
    } };
}

testAsync("[sessions app] as shipped, the session screens are on for everyone; switched off, they are not there", async (t) => {
  const shipped = sessionAppFixture({ enabled: "shipped" });
  try {
    await shipped.app.start(); await sessionTestSettle();
    t.assert(shipped.factory.instances.length > 0, "the Sessions page asks for the sessions");
    t.equal(shipped.nav().length, 0, "a visitor has one page, the list, so no menu");
    t.equal(shipped.root.querySelector("#app-nav").hidden, true);
    t.assert(Boolean(shipped.main.querySelector(".app-sessions")), "the Sessions page is drawn");
    t.equal(shipped.main.querySelector("h1").textContent, "Sessions");
    t.equal(shipped.root.querySelector("[data-preview-banner]"), null, "on for everyone is not a preview");
  } finally { shipped.dispose(); }
  {
    const view = sessionAppFixture({ enabled: false });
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
    // Anyone can open this page from the menu: it says what is happening and names no issue.
    t.assert(games.main.textContent.includes("Signing up for training, pickup and games here is being tried out with a small group first. It is not open to everyone yet."), games.main.textContent);
    t.assert(!/placeholder|issue #|Not available yet/i.test(games.main.textContent), games.main.textContent);
    t.equal(games.factory.instances.length, 0);
  } finally { games.dispose(); }
});

testAsync("[sessions app] switched on, a signed-out visitor reads the list and is offered sign-in", async (t) => {
  const view = sessionAppFixture();
  try {
    await view.app.start(); await sessionTestSettle();
    t.equal(view.factory.instances.length, 1);
    t.equal(view.root.querySelector("#app-nav").hidden, true, "a visitor has one page, so no menu");
    t.equal(view.root.querySelector("#app-header .app-link-primary").textContent, "Sign in", "the way in is in the top row");
    t.equal(view.root.querySelector("#app-footer [data-account]"), null);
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

testAsync("[sessions app] the preview shows the screens in this browser while the switch is off, and says so", async (t) => {
  const ended = [];
  const view = sessionAppFixture({ enabled: false, preview: { on: true, end: () => ended.push("ended") } });
  try {
    await view.app.start(); await sessionTestSettle();
    t.equal(view.main.querySelector("h1").textContent, "Sessions");
    t.assert(!view.nav().includes("Games"), view.nav().join(","));
    const banner = view.root.querySelector("[data-preview-banner]");
    t.assert(banner.textContent.includes("switched on in this browser only. Members do not see them yet."), banner.textContent);
    t.assert(!view.root.querySelector("#app-nav").textContent.includes("placeholder screens"));
    banner.querySelector("[data-preview-end]").click();
    t.equal(ended.join(), "ended");
  } finally { view.dispose(); }
});

testAsync("[sessions app] no preview, no banner; and the banner is not shown once the switch is on for everyone", async (t) => {
  for (const [enabled, preview, sessions, banner] of [[false, { on: false, end() {} }, false, false], [false, null, false, false],
    [true, { on: true, end() {} }, true, false], [false, { on: "yes", end() {} }, false, false],
    // As shipped the screens are on for everyone, so an old preview address shows no banner.
    ["shipped", { on: true, end() {} }, true, false], ["shipped", null, true, false]]) {
    const view = sessionAppFixture({ enabled, preview });
    try {
      await view.app.start(); await sessionTestSettle();
      t.equal(view.main.querySelector("h1").textContent, sessions ? "Sessions" : "Page not found", JSON.stringify([enabled, preview?.on]));
      t.equal(view.nav().includes("Games"), !sessions, JSON.stringify([enabled, preview?.on]));
      t.equal(Boolean(view.root.querySelector("[data-preview-banner]")), banner, JSON.stringify([enabled, preview?.on]));
    } finally { view.dispose(); }
  }
  const off = sessionAppFixture({ enabled: false });
  try {
    await off.app.start(); await sessionTestSettle();
    t.equal(off.root.querySelector("#app-nav .app-nav-hint"), null, "no note stands under the menu");
    t.equal(off.root.querySelector("#app-header .app-link-primary").textContent, "Sign in", "a visitor's way in is in the top row");
    t.assert(!/placeholder/i.test(off.root.querySelector("#app-nav").textContent), "the menu calls nothing a placeholder");
  } finally { off.dispose(); }
});

testAsync("[sessions app] the session service is given this browser's device for names without an account", async (t) => {
  const scopes = [];
  const view = sessionAppFixture({ factory: (scope) => { scopes.push(scope); return sessionTestService({ players: [], signedIn: false }); } });
  try {
    await view.app.start(); await sessionTestSettle();
    t.equal(typeof scopes[0].device.ensure, "function");
    t.equal(scopes[0].device.get(), null);
  } finally { view.dispose(); }
});

testAsync("[sessions app] running sessions needs a sign-in, and only admins get it in the navigation", async (t) => {
  for (const hash of ["#/sessions/run", `#/sessions/${sessionTestId(1)}/check-in`]) {
    const view = sessionAppFixture({ hash });
    try {
      await view.app.start(); await sessionTestSettle();
      t.equal(view.main.querySelector("h1").textContent, "Sign in required", hash);
      t.equal(view.factory.instances.length, 0, hash);
    } finally { view.dispose(); }
  }
  const member = sessionAppFixture({ session: sessionAppSession({ authenticated: true }) });
  try {
    await member.app.start(); await sessionTestSettle();
    t.equal(member.menu(), "Sessions|My identity", "Manage is the admins' entry");
  } finally { member.dispose(); }
  const factory = () => sessionRunTestService();
  const admin = sessionAppFixture({ hash: "#/sessions/run", factory, session: sessionAppSession({ authenticated: true, roles: ["admin"] }) });
  try {
    await admin.app.start(); await sessionTestSettle();
    t.equal(admin.menu(), "Sessions|My identity|Manage", "the page is reached from Manage, not from the menu");
    t.equal(admin.root.querySelector('#app-nav a[href="#/manage"]').getAttribute("aria-current"), "true", "and belongs to Manage");
    t.equal(admin.main.querySelector("h1").textContent, "Sessions to finish");
    t.equal(admin.main.querySelectorAll("[data-run-row]").length, 1);
  } finally { admin.dispose(); }
});

testAsync("[sessions app] check-in opens for the session in the address, and walk-ins are built for admins only", async (t) => {
  for (const [roles, expected] of [[[], 0], [["admin"], 1]]) {
    const built = [];
    const services = [];
    const view = sessionAppFixture({ hash: `#/sessions/${sessionTestId(1)}/check-in`,
      session: sessionAppSession({ authenticated: true, roles }),
      factory: () => { const service = sessionRunTestService({ admin: roles.includes("admin") }); services.push(service); return service; },
      peopleFactory: (scope) => { built.push(scope); return sessionRunTestPeople(); } });
    try {
      await view.app.start(); await sessionTestSettle();
      t.equal(built.length, expected, roles.join());
      t.equal(services[0].calls.detail[0][0], sessionTestId(1));
      t.equal(view.main.querySelector("h1").textContent, "Roster: Invented pickup 1");
      t.equal(Boolean(view.main.querySelector("#walkin-title")), expected === 1, roles.join());
      t.equal(view.main.querySelectorAll("[data-checkin-row]").length, 3);
    } finally { view.dispose(); }
  }
});

testAsync("[sessions app] as shipped, sessions are not finished one by one: no page of sessions to finish, no Finish section, nothing about finishing on Attendance", async (t) => {
  const admin = () => sessionAppSession({ authenticated: true, roles: ["admin"] });
  const roster = `#/sessions/${sessionTestId(1)}/check-in`;
  const shipped = { sessionFinish: "shipped", session: admin() };
  const toFinish = sessionAppFixture({ ...shipped, hash: "#/sessions/run", factory: () => sessionRunTestService({ admin: true }) });
  try {
    await toFinish.app.start(); await sessionTestSettle();
    t.equal(toFinish.main.querySelector("h1").textContent, "Page not found");
  } finally { toFinish.dispose(); }
  // The list of sessions, for an admin, with a session the database would list as waiting to be finished: the list does
  // not say so, has no link to the page that is not there, and does not ask the database. (The owner's report of
  // 2026-12-14: "1 session is waiting to be finished" stood on the list and could not be opened.)
  const listServices = [];
  const listFactory = () => {
    const service = sessionTestService();
    service.dueCalls = 0;
    service.toFinish = async () => { service.dueCalls += 1; return { sessions: [{}] }; };
    listServices.push(service);
    return service;
  };
  for (const hash of ["#/", "#/sessions"]) {
    const listed = sessionAppFixture({ ...shipped, hash, factory: listFactory });
    try {
      await listed.app.start(); await sessionTestSettle(); await sessionTestSettle();
      t.equal(listed.main.querySelector("h1").textContent, "Sessions", hash);
      t.equal(listed.main.querySelectorAll("[data-session-row]").length, 1, hash);
      t.equal(listed.main.querySelector("[data-sessions-due]").textContent, "", hash);
      t.equal(listed.main.querySelector('a[href="#/sessions/run"]'), null, hash);
      t.equal(listed.main.textContent.includes("waiting to be finished"), false, hash);
    } finally { listed.dispose(); }
  }
  t.equal(listServices.length, 2);
  t.equal(listServices.reduce((sum, service) => sum + service.dueCalls, 0), 0, "the database is not asked which sessions wait");
  // Switched on, the list says it, and the line leads to the page, which is there.
  const dueOn = sessionAppFixture({ session: admin(), sessionFinish: true, hash: "#/sessions", factory: listFactory });
  try {
    await dueOn.app.start(); await sessionTestSettle(); await sessionTestSettle();
    const link = dueOn.main.querySelector("[data-sessions-due] a");
    t.equal(`${link?.textContent} ${link?.getAttribute("href")}`, "1 session is waiting to be finished #/sessions/run");
    t.equal(listServices[2].dueCalls, 1);
  } finally { dueOn.dispose(); }
  const services = [];
  const page = sessionAppFixture({ ...shipped, hash: roster,
    factory: () => { const service = sessionRunTestService({ admin: true }); services.push(service); return service; },
    peopleFactory: () => sessionRunTestPeople() });
  try {
    await page.app.start(); await sessionTestSettle();
    t.equal(page.main.querySelector("h1").textContent, "Roster: Invented pickup 1");
    t.equal(page.main.querySelectorAll("[data-checkin-row]").length, 3);
    t.equal(page.main.querySelector('[data-checkin-action="preview"]'), null);
    t.equal(page.main.querySelector("#finish-title"), null);
    t.equal(page.main.querySelector('a[href="#/sessions/run"]'), null);
    t.equal(page.main.querySelector('.app-sessions-checkin a[href="#/manage"]').textContent, "Manage sessions");
    t.assert(page.main.querySelector("#walkin-title"), "an admin still adds people to the list");
    t.equal(services[0].calls.preview.length, 0);
  } finally { page.dispose(); }
  const report = sessionAppFixture({ ...shipped, hash: "#/admin/attendance", factory: () => reportTestService() });
  try {
    await report.app.start(); await sessionTestSettle(); await sessionTestSettle();
    t.equal(report.main.querySelector("[data-report-session-count]").textContent, "3 sessions");
    t.assert(!report.main.querySelector("[data-report-body]").textContent.includes("finished"));
  } finally { report.dispose(); }
  // Switched on, all of it is back.
  const on = sessionAppFixture({ session: admin(), sessionFinish: true, hash: roster,
    factory: () => sessionRunTestService({ admin: true }), peopleFactory: () => sessionRunTestPeople() });
  try {
    await on.app.start(); await sessionTestSettle();
    t.equal(on.main.querySelector('[data-checkin-action="preview"]').textContent, "Finish session");
    t.equal(on.main.querySelector('a[href="#/sessions/run"]').textContent, "Sessions to finish");
    location.hash = "#/sessions/run"; await sessionTestSettle(); await sessionTestSettle();
    t.equal(on.main.querySelector("h1").textContent, "Sessions to finish");
  } finally { on.dispose(); }
});

testAsync("[sessions app] check-in still works when the walk-in helper cannot be built", async (t) => {
  const view = sessionAppFixture({ hash: `#/sessions/${sessionTestId(1)}/check-in`,
    session: sessionAppSession({ authenticated: true, roles: ["admin"] }),
    factory: () => sessionRunTestService({ admin: true }),
    peopleFactory: () => { throw new Error("no table access"); } });
  try {
    await view.app.start(); await sessionTestSettle();
    t.equal(view.main.querySelectorAll("[data-checkin-row]").length, 3);
    t.equal(view.main.querySelector("#walkin-title"), null);
  } finally { view.dispose(); }
});

testAsync("[sessions app] the management screen handles training only when sessions are switched on", async (t) => {
  for (const [enabled, label, title, sessions] of [[true, "Manage", "Manage sessions", true],
    [false, "Manage pickup", "Manage pickup games", false]]) {
    const scopes = [];
    const view = sessionAppFixture({ hash: "#/manage/pickup", enabled, session: sessionAppSession({ authenticated: true }),
      pickupFactory: (scope) => { scopes.push(scope); return pickupTestService([{ ...pickupTestRow(1), game_type: "training" }]); } });
    try {
      await view.app.start(); await sessionTestSettle();
      t.equal(scopes.length, 1, label);
      t.equal(scopes[0].sessions, sessions, label);
      // The signed-in account here is not an admin: with the session screens on, its menu has no entry
      // for this screen, which it reached from the Manage page.
      t.equal(view.nav().includes(label), !sessions, view.nav().join(","));
      t.equal(view.main.querySelector("h1").textContent, title);
      t.equal(Boolean(view.main.querySelector('[data-pickup-action="copy"]')), sessions, label);
      t.equal(document.title.startsWith(title), true, document.title);
    } finally { view.dispose(); }
  }
});

testAsync("[sessions app] Fees and Attendance are admin screens, reached from Manage, for admins only", async (t) => {
  for (const hash of ["#/admin/fees", "#/admin/attendance"]) {
    const signedOut = sessionAppFixture({ hash });
    try {
      await signedOut.app.start(); await sessionTestSettle();
      t.equal(signedOut.main.querySelector("h1").textContent, "Sign in required", hash);
    } finally { signedOut.dispose(); }
    const member = sessionAppFixture({ hash, session: sessionAppSession({ authenticated: true }) });
    try {
      await member.app.start(); await sessionTestSettle();
      t.equal(member.main.querySelector("h1").textContent, "You do not have access", hash);
      t.equal(member.factory.instances.length, 0, hash);
      t.equal(member.menu(), "Sessions|My identity", hash);
    } finally { member.dispose(); }
    const off = sessionAppFixture({ hash, enabled: false, session: sessionAppSession({ authenticated: true, roles: ["admin"] }) });
    try {
      await off.app.start(); await sessionTestSettle();
      t.equal(off.main.querySelector("h1").textContent, "Page not found", hash);
      t.assert(!off.nav().includes("Fees") && !off.nav().includes("Attendance") && !off.nav().includes("Run sessions"), off.nav().join(","));
    } finally { off.dispose(); }
  }
  const admin = () => sessionAppSession({ authenticated: true, roles: ["admin"] });
  const fees = [];
  const feeScreen = sessionAppFixture({ hash: "#/admin/fees", session: admin(),
    feeFactory: (scope) => { const service = feeTestService(); fees.push({ scope, service }); return service; } });
  try {
    await feeScreen.app.start(); await sessionTestSettle();
    t.equal(feeScreen.main.querySelector("h1").textContent, "Fees");
    t.equal(fees.length, 1);
    t.equal(fees[0].scope.isCurrent(), true);
    t.equal(feeScreen.menu(), "Sessions|My identity|Manage");
    t.equal(feeScreen.root.querySelector('#app-nav a[href="#/manage"]').getAttribute("aria-current"), "true");
    feeScreen.session.set({ roles: [] });
    await sessionTestSettle();
    t.equal(fees[0].scope.isCurrent(), false, "the screen stops being current when the admin role goes");
    t.equal(feeScreen.main.querySelector("h1").textContent, "You do not have access");
  } finally { feeScreen.dispose(); }
  const reports = [];
  const reportScreen = sessionAppFixture({ hash: "#/admin/attendance", session: admin(),
    factory: (scope) => { const service = reportTestService(); reports.push({ scope, service }); return service; },
    feeFactory: () => feeTestService() });
  try {
    await reportScreen.app.start(); await sessionTestSettle(); await sessionTestSettle();
    t.equal(reportScreen.main.querySelector("h1").textContent, "Attendance & dues");
    t.equal(reports[0].service.calls.report.length, 1);
    t.equal(reportScreen.main.querySelector('[data-report-price="pickup"]').value, "5.00", "the app gives the page the fee list for its prices");
    t.equal(reportScreen.root.querySelector('#app-nav a[href="#/admin/attendance"]'), null, "the page is reached from Manage, not from the menu");
    t.equal(reportScreen.root.querySelector('#app-nav a[href="#/manage"]').getAttribute("aria-current"), "true");
  } finally { reportScreen.dispose(); }
});

testAsync("[sessions app] Manage opens on the sessions: an admin has the links to Attendance, Fees and Admins there and the menu's entry; anyone else signed in has neither", async (t) => {
  const places = (view) => [...view.main.querySelectorAll("[data-manage-links] a")].map((link) =>
    `${link.textContent.trim()} ${link.getAttribute("href")}`).join("|");
  const admin = sessionAppFixture({ hash: "#/manage", session: sessionAppSession({ authenticated: true, roles: ["admin"] }),
    pickupFactory: () => pickupTestService([]) });
  try {
    await admin.app.start(); await sessionTestSettle(); await sessionTestSettle();
    t.equal(admin.main.querySelector("h1").textContent, "Manage sessions");
    t.equal(document.title.startsWith("Manage sessions"), true, document.title);
    t.equal(places(admin), "Attendance #/admin/attendance|Fees #/admin/fees|Admins #/admin/admins");
    t.equal(admin.main.querySelector("[data-manage]"), null, "the page of links is gone");
    t.assert(Boolean(admin.main.querySelector('[data-pickup-action="new"]')), "creating a session is on the page the menu opens");
    t.equal(admin.root.querySelector('#app-nav a[href="#/manage"]').getAttribute("aria-current"), "page");
  } finally { admin.dispose(); }
  // The same page under its older address, with Manage marked in the menu.
  const older = sessionAppFixture({ hash: "#/manage/pickup", session: sessionAppSession({ authenticated: true, roles: ["admin"] }),
    pickupFactory: () => pickupTestService([]) });
  try {
    await older.app.start(); await sessionTestSettle(); await sessionTestSettle();
    t.equal(older.main.querySelector("h1").textContent, "Manage sessions");
    t.equal(places(older), "Attendance #/admin/attendance|Fees #/admin/fees|Admins #/admin/admins");
    t.equal(older.root.querySelector('#app-nav a[href="#/manage"]').getAttribute("aria-current"), "true");
  } finally { older.dispose(); }
  for (const roles of [[], ["player"], ["treasurer"]]) {
    const member = sessionAppFixture({ hash: "#/manage", session: sessionAppSession({ authenticated: true, roles }),
      pickupFactory: () => pickupTestService([]) });
    try {
      await member.app.start(); await sessionTestSettle(); await sessionTestSettle();
      t.equal(member.main.querySelector("h1").textContent, "Manage sessions", JSON.stringify(roles));
      t.equal(member.main.querySelector("[data-manage-links]"), null, JSON.stringify(roles));
      t.equal(member.menu(), "Sessions|My identity", "the entry is the admins'; a team's organiser opens the page by its address");
    } finally { member.dispose(); }
  }
  const visitor = sessionAppFixture({ hash: "#/manage" });
  try {
    await visitor.app.start(); await sessionTestSettle();
    t.equal(visitor.main.querySelector("h1").textContent, "Sign in required");
    t.equal(visitor.menu(), "", "a visitor has no menu");
  } finally { visitor.dispose(); }
  const off = sessionAppFixture({ hash: "#/manage", enabled: false, session: sessionAppSession({ authenticated: true, roles: ["admin"] }) });
  try {
    await off.app.start(); await sessionTestSettle();
    t.equal(off.main.querySelector("h1").textContent, "Page not found", "the page exists with the session screens");
    t.assert(!off.menu().split("|").includes("Manage"), off.menu());
  } finally { off.dispose(); }
});

testAsync("[sessions app] each link on Manage opens its page, and the menu keeps Manage marked and leads back", async (t) => {
  const session = () => sessionAppSession({ authenticated: true, roles: ["admin"] });
  const view = sessionAppFixture({ hash: "#/manage", session: session(), factory: () => sessionRunTestService(),
    pickupFactory: () => pickupTestService([]), adminFactory: () => adminTestService(), feeFactory: () => feeTestService() });
  try {
    await view.app.start(); await sessionTestSettle();
    for (const [href, heading] of [["#/admin/fees", "Fees"], ["#/admin/admins", "Admins"]]) {
      view.root.querySelector('#app-nav a[href="#/manage"]').click();
      await sessionTestSettle(); await sessionTestSettle();
      t.equal(view.main.querySelector("h1").textContent, "Manage sessions", href);
      view.main.querySelector(`[data-manage-links] a[href="${href}"]`).click();
      await sessionTestSettle(); await sessionTestSettle();
      t.equal(view.main.querySelector("h1").textContent, heading, href);
      t.equal(view.root.querySelector('#app-nav a[href="#/manage"]').getAttribute("aria-current"), "true", href);
    }
    // What v1 does not link to is still at its address: the sessions to finish.
    location.hash = "#/sessions/run"; await sessionTestSettle(); await sessionTestSettle();
    t.equal(view.main.querySelector("h1").textContent, "Sessions to finish");
  } finally { view.dispose(); }
});

testAsync("[sessions app] an unsaved draft on Manage is kept through Refresh my access, at the address the menu opens", async (t) => {
  const session = sessionAppSession({ authenticated: true, roles: ["admin"] });
  let refreshes = 0;
  session.refreshAccess = async () => { refreshes += 1; };
  const services = [];
  const view = sessionAppFixture({ hash: "#/manage", session,
    pickupFactory: () => { const service = pickupTestService([]); services.push(service); return service; } });
  try {
    await view.app.start(); await sessionTestSettle(); await sessionTestSettle();
    view.main.querySelector('[data-pickup-action="new"]').click();
    const form = view.main.querySelector("[data-pickup-form]");
    const notes = form.elements.namedItem("notes"); notes.value = "Invented unsaved note";
    view.root.querySelector("[data-refresh-access]").click();
    await sessionTestSettle(); await sessionTestSettle();
    t.equal(refreshes, 1);
    t.equal(services.length, 1, "the page was not drawn again");
    t.equal(view.main.querySelector("[data-pickup-form]"), form);
    t.equal(notes.value, "Invented unsaved note");
    t.equal(services[0].calls.options.length, 2, "the page asked again what this account may manage");
    t.equal(services[0].calls.save.length, 0);
  } finally { view.dispose(); }
});

testAsync("[sessions app] a session's page gets its Share from the app: the page's own address, and the session in the page's title", async (t) => {
  const page = { hash: `#/sessions/${sessionTestId(1)}` };
  const toggle = (view) => view.main.querySelector('[data-session-share] [data-share-action="toggle"]');
  // As the app ships: the tools are read from the page that is open.
  const shipped = sessionAppFixture(page);
  try {
    await shipped.app.start(); await sessionTestSettle();
    t.equal(shipped.main.querySelector("h1").textContent, "Invented pickup 1");
    t.equal(toggle(shipped).textContent, "Share");
    toggle(shipped).click();
    // Each line has its mark (a ball for this pickup, a clock, a pin, a clipboard), and an empty line stands before the way to sign up.
    t.equal(shipped.main.querySelector("[data-share-text]").value,
      "\u26BD\uFE0F Invented pickup 1\n\u23F0 Sat, Jun 15, 2030, 7:00 PM PDT\n\u{1F4CD} Invented Park, Field 2\n\n"
      + `\u{1F4CB} Sign up: ${location.origin}${location.pathname}?lang=en#/sessions/${sessionTestId(1)}`);
    t.equal(document.title, "Invented pickup 1 · Sat, Jun 15, 2030, 7:00 PM PDT — CalBlue members");
    // And the app as it ships makes the picture, here in this browser.
    const make = shipped.main.querySelector('[data-share-action="picture"]');
    t.equal(make.textContent, "Make a picture");
    make.click();
    const picture = () => shipped.main.querySelector("[data-share-picture]");
    for (const end = Date.now() + 12000; !picture() && Date.now() < end;) await new Promise((resolve) => { setTimeout(resolve, 25); });
    t.assert(picture(), "the picture is shown");
    if (picture()) {
      t.assert(picture().getAttribute("src").startsWith("data:image/png;base64,"), "a PNG made on this page");
      t.equal(picture().getAttribute("width"), "1500");
      t.equal(shipped.main.querySelector("[data-share-download]").getAttribute("href"), picture().getAttribute("src"));
    }
  } finally { shipped.dispose(); }
  // With tools of its own, the app hands the page exactly those.
  const asked = [];
  const tools = () => ({ address: (hash) => `https://calblue.example.invalid/app/?lang=zh${hash}`, translate: (text) => text,
    clipboard: null, legacyCopy: () => false, send: null, setTitle: (text) => { asked.push(text); } });
  const own = sessionAppFixture({ ...page, shareTools: tools });
  try {
    const before = document.title;
    await own.app.start(); await sessionTestSettle();
    toggle(own).click();
    t.assert(own.main.querySelector("[data-share-text]").value.endsWith(`\n\n\u{1F4CB} Sign up: https://calblue.example.invalid/app/?lang=zh#/sessions/${sessionTestId(1)}`));
    t.equal(JSON.stringify(asked), JSON.stringify(["Invented pickup 1 · Sat, Jun 15, 2030, 7:00 PM PDT"]));
    t.equal(document.title.includes("Invented pickup 1"), false, `the page's real title is left to the tools: ${before}`);
  } finally { own.dispose(); }
  // Without tools the page is as it was: no Share.
  for (const shareTools of [null, () => null]) {
    const none = sessionAppFixture({ ...page, shareTools });
    try {
      await none.app.start(); await sessionTestSettle();
      t.equal(none.main.querySelector("h1").textContent, "Invented pickup 1");
      t.equal(none.main.querySelector("[data-session-share]"), null);
    } finally { none.dispose(); }
  }
  // The list of sessions has no Share: a session is shared from its own page.
  const list = sessionAppFixture({});
  try {
    await list.app.start(); await sessionTestSettle();
    t.equal(list.main.querySelector("[data-share-action]"), null);
  } finally { list.dispose(); }
});

testAsync("[sessions app] the Admins page is for admins only and knows which account is signed in", async (t) => {
  const member = sessionAppFixture({ hash: "#/admin/admins", session: sessionAppSession({ authenticated: true }) });
  try {
    await member.app.start(); await sessionTestSettle();
    t.equal(member.main.querySelector("h1").textContent, "You do not have access");
    t.equal(member.menu(), "Sessions|My identity");
    t.assert(member.main.querySelector("[data-access-hint]").textContent.includes('"Refresh my access" at the bottom of this page'));
    t.assert(Boolean(member.root.querySelector("#app-footer [data-refresh-access]")), "and the button is there");
  } finally { member.dispose(); }
  const built = [];
  const admin = sessionAppFixture({ hash: "#/admin/admins", session: sessionAppSession({ authenticated: true, roles: ["admin"] }),
    adminFactory: (scope) => { const service = adminTestService(); built.push({ scope, service }); return service; } });
  try {
    await admin.app.start(); await sessionTestSettle();
    t.equal(admin.main.querySelector("h1").textContent, "Admins");
    t.equal(built.length, 1);
    t.equal(admin.menu(), "Sessions|My identity|Manage");
    // The invented admin has the id of the fixture's signed-in account: the page must know it is them.
    t.equal(admin.main.querySelector("[data-admin-self]").textContent, "you");
    t.equal(admin.main.querySelectorAll("[data-admin-remove]").length, 0, "nobody removes their own admin role");
  } finally { admin.dispose(); }
});

testAsync("[sessions app] drafts from the schedule need a sign-in, exist only when sessions are on, and use the management service", async (t) => {
  const signedOut = sessionAppFixture({ hash: "#/manage/drafts" });
  try {
    await signedOut.app.start(); await sessionTestSettle();
    t.equal(signedOut.main.querySelector("h1").textContent, "Sign in required");
  } finally { signedOut.dispose(); }
  const off = sessionAppFixture({ hash: "#/manage/drafts", enabled: false, session: sessionAppSession({ authenticated: true }) });
  try {
    await off.app.start(); await sessionTestSettle();
    t.equal(off.main.querySelector("h1").textContent, "Page not found");
  } finally { off.dispose(); }
  const scopes = [];
  const asked = [];
  const view = sessionAppFixture({ hash: "#/manage/drafts", session: sessionAppSession({ authenticated: true }),
    pickupFactory: (scope) => { scopes.push(scope); return draftTestService(); },
    loadFixtures: async (request) => { asked.push(request); return { fixtures: [], failed: [] }; } });
  try {
    await view.app.start(); await sessionTestSettle();
    t.equal(view.main.querySelector("h1").textContent, "Drafts from the schedule");
    t.equal(scopes.length, 1);
    t.equal(scopes[0].sessions, true, "the management service is built for every type of session");
    t.equal(scopes[0].isCurrent(), true);
    t.equal(asked.length, 1, "the schedule is read once");
    // The invented sessions are years ahead of today's date, so nothing is missing in the next eight days.
    t.assert(view.main.querySelector("[data-drafts-none]"), view.main.textContent.replace(/\s+/g, " ").slice(0, 300));
    t.equal(document.title.startsWith("Drafts from the schedule"), true, document.title);
    view.session.set({ accountId: SESSION_APP_ACCOUNT_B });
    await sessionTestSettle();
    t.equal(scopes[0].isCurrent(), false, "another account never receives this account's answers");
  } finally { view.dispose(); }
});

testAsync("[sessions app] the app opens on the list of sessions when they are on, and on a page that says sign-up is being tried out when they are off", async (t) => {
  for (const [options, label] of [[{}, "on"], [{ enabled: "shipped" }, "as shipped"],
    [{ enabled: false, preview: { on: true, end() {} } }, "in a preview"]]) {
    const on = sessionAppFixture({ hash: "#/", ...options });
    try {
      await on.app.start(); await sessionTestSettle();
      t.equal(on.main.querySelector("h1").textContent, "Sessions", label);
      t.equal(on.main.querySelectorAll("[data-session-row]").length, 1, label);
      t.equal(on.factory.instances.length, 1, `${label}: the first page reads the sessions`);
      t.equal(document.title.startsWith("Sessions"), true, `${label}: ${document.title}`);
      t.equal(on.main.querySelector("[data-home-trial]"), null, label);
      t.equal(on.root.querySelector("#app-header .app-brand").getAttribute("href"), "#/", label);
      // The way to the main site is in the same row; the club's name leads to this page.
      t.equal(on.root.querySelector("#app-header .app-site-link").getAttribute("href"), "../", label);
      t.equal(on.root.querySelector("#app-footer").textContent.includes("Members home"), false, `${label}: no link to a home page`);
    } finally { on.dispose(); }
  }
  // An account's menu marks Sessions as the open page there, as at the list's own address.
  for (const hash of ["#/", "#/sessions"]) {
    const member = sessionAppFixture({ hash, session: sessionAppSession({ authenticated: true }) });
    try {
      await member.app.start(); await sessionTestSettle();
      t.equal(member.menu(), "Sessions|My identity", hash);
      t.equal(member.root.querySelector('#app-nav a[href="#/sessions"]').getAttribute("aria-current"), "page", hash);
      // What belongs to the account is at the foot of the page, not above the list.
      t.equal(member.root.querySelector("#app-header").textContent.includes("Sign out"), false, hash);
      t.equal(member.root.querySelector("#app-footer .app-user").textContent, "Invented member", hash);
      t.equal(member.root.querySelector('#app-footer a[href="#/sign-out"]').textContent, "Sign out", hash);
    } finally { member.dispose(); }
  }
  const off = sessionAppFixture({ hash: "#/", enabled: false });
  try {
    await off.app.start(); await sessionTestSettle();
    t.equal(off.main.querySelector("h1").textContent, "Members home");
    t.equal(off.factory.instances.length, 0, "the home page reads no sessions");
    t.assert(Boolean(off.main.querySelector("[data-home-trial]")), "switched off, the page says sign-up is being tried out");
    t.assert(!/placeholder|still being built|issue #/i.test(off.main.textContent), off.main.textContent);
  } finally { off.dispose(); }
});

testAsync("[sessions app] My identity is the short page when the session screens are on, and the long one, which calls sign-up a future feature, when they are off", async (t) => {
  for (const [enabled, on] of [[true, true], ["shipped", true], [false, false]]) {
    const identityFactory = () => ({ list: async () => ({ own: null, children: [] }) });
    const view = sessionAppFixture({ hash: "#/identity", enabled, identityFactory, session: sessionAppSession({ authenticated: true }) });
    try {
      await view.app.start(); await sessionTestSettle();
      t.equal(view.main.querySelector("h1").textContent, "My identity");
      t.equal(Boolean(view.main.querySelector(".app-identity-short")), on, String(enabled));
      t.equal(view.main.querySelector("header").classList.contains("app-state"), !on, String(enabled));
      t.equal(view.main.textContent.includes("separate, upcoming features"), !on, String(enabled));
    } finally { view.dispose(); }
  }
});

testAsync("[sessions app] as shipped, My identity asks every registered player for five things; with the rule or the session screens off it does not", async (t) => {
  const own = { id: sessionTestId(978), account_id: SESSION_APP_ACCOUNT_A, guardian_account_id: null, display_name: "Demo Member",
    verification_status: "pending", is_public: false, default_positions: [], preferred_number: null };
  for (const [profileRequired, enabled, asked] of [["shipped", true, true], [true, true, true], [false, true, false], [true, false, false]]) {
    const reads = [];
    const identityFactory = () => ({ list: async () => ({ own, children: [] }), load: async () => { throw new Error("not used"); },
      create: async () => { throw new Error("not used"); }, update: async () => { throw new Error("not used"); },
      profileState: async () => { reads.push(1); return { id: own.id, missing: ["phone"], leaguePhoto: false }; } });
    const view = sessionAppFixture({ hash: "#/identity", session: sessionAppSession({ authenticated: true }), identityFactory, profileRequired, enabled });
    try {
      await view.app.start(); await sessionTestSettle(); await sessionTestSettle();
      const what = `${profileRequired} ${enabled}`;
      t.equal(view.main.querySelector("h1").textContent, "My identity");
      t.equal(view.main.querySelector("[data-identity-missing]").hidden, !asked, what);
      t.equal(reads.length, 1, "the record is read once either way: its league photo shows on the card");
      if (asked) t.equal(view.main.querySelector("[data-identity-missing] li").textContent, "A phone number");
    } finally { view.dispose(); }
  }
});

testAsync("[sessions app] as shipped, signing up asks for a finished profile: the session's page sends the account to My identity, which leads back", async (t) => {
  const five = ["display_name", "avatar", "date_of_birth", "phone", "preferred_number"];
  const page = `#/sessions/${sessionTestId(1)}`;
  const own = { id: sessionTestId(978), account_id: SESSION_APP_ACCOUNT_A, guardian_account_id: null, display_name: "Demo Member",
    verification_status: "pending", is_public: false, default_positions: [], preferred_number: 9 };
  // `state` is what the account's profile lacks; `mine` its identity on My identity.
  const identities = (state, mine = null) => {
    const factory = (scope) => { factory.scopes.push(scope); return { profileState: async () => state,
      list: async () => ({ own: mine, children: [] }), load: async () => { throw new Error("not used"); },
      create: async () => { throw new Error("not used"); }, update: async () => { throw new Error("not used"); } }; };
    factory.scopes = [];
    return factory;
  };
  const member = () => sessionAppSession({ authenticated: true });
  // An account with no player profile: the page asks for one and says where, and makes nothing itself.
  const none = identities({ id: null, missing: five, leaguePhoto: false, photo: null });
  const leagueFactory = sessionAppLeague();
  const first = sessionAppFixture({ hash: page, session: member(), factory: sessionAppFirstTimer(), identityFactory: none, leagueFactory,
    leagueLink: true, profileRequired: "shipped" });
  let href = "";
  try {
    await first.app.start(); await sessionTestSettle(); await sessionTestSettle();
    const notice = first.main.querySelector("[data-session-profile-needed]");
    t.equal(notice.querySelector("p").textContent, "To sign up, create your player profile first.");
    href = notice.querySelector("[data-session-profile-go]").getAttribute("href");
    t.equal(href, `#/identity?finish=1&returnTo=${encodeURIComponent(page)}`);
    t.equal(none.scopes[0].accountId, SESSION_APP_ACCOUNT_A, "what is missing is read for the account that is signed in");
    t.equal(first.main.querySelector('[data-session-name-form="member"]'), null, "the profile is not made on this page");
    t.equal(first.main.querySelector("[data-session-league]"), null, "and the league is not offered here: it is on My identity");
    t.equal(leagueFactory.made.length, 0);
  } finally { first.dispose(); }
  // That address is My identity, which leads back to the session once nothing is missing.
  const whole = identities({ id: own.id, missing: [], leaguePhoto: false, photo: null }, own);
  const identity = sessionAppFixture({ hash: href, session: member(), identityFactory: whole, profileRequired: "shipped" });
  try {
    await identity.app.start(); await sessionTestSettle(); await sessionTestSettle();
    t.equal(identity.main.querySelector("h1").textContent, "My identity");
    const back = identity.main.querySelector("[data-identity-back]");
    t.equal(back.textContent, "Back to sign up");
    t.equal(back.getAttribute("href"), page);
  } finally { identity.dispose(); }
  // An address that leads out of the app is not followed: the way back is the app's first page.
  const outside = sessionAppFixture({ hash: "#/identity?finish=1&returnTo=https%3A%2F%2Fexample.invalid%2F", session: member(), identityFactory: whole,
    profileRequired: "shipped" });
  try {
    await outside.app.start(); await sessionTestSettle(); await sessionTestSettle();
    t.equal(outside.main.querySelector("[data-identity-back]").getAttribute("href"), "#/");
  } finally { outside.dispose(); }
  // A finished profile signs up with one tap; a profile that lacks something is told what; and on the list too.
  for (const [state, blocked] of [[{ id: sessionTestId(901), missing: [], leaguePhoto: false, photo: null }, false],
    [{ id: sessionTestId(901), missing: ["phone"], leaguePhoto: false, photo: null }, true]]) {
    for (const hash of [page, "#/sessions"]) {
      const view = sessionAppFixture({ hash, session: member(), identityFactory: identities(state), profileRequired: "shipped" });
      try {
        await view.app.start(); await sessionTestSettle(); await sessionTestSettle();
        t.equal(view.main.querySelector("[data-session-profile-needed]") !== null, blocked, `${hash} ${blocked}`);
        t.equal(view.main.querySelector('[data-session-action="sign_up"]') === null, blocked, `${hash} ${blocked}`);
        if (blocked) {
          t.equal(view.main.querySelector("[data-session-profile-go]").getAttribute("href"), `#/identity?finish=1&returnTo=${encodeURIComponent(hash)}`);
        }
      } finally { view.dispose(); }
    }
  }
  // A visitor is asked for nothing; with the rule off, the first sign-up makes the profile on the page, as before.
  const visitor = identities({ id: null, missing: five });
  const signedOut = sessionAppFixture({ hash: page, identityFactory: visitor, profileRequired: "shipped" });
  try {
    await signedOut.app.start(); await sessionTestSettle(); await sessionTestSettle();
    t.equal(signedOut.main.querySelector("[data-session-profile-needed]"), null);
    t.equal(visitor.scopes.length, 0);
  } finally { signedOut.dispose(); }
  const off = sessionAppFixture({ hash: page, session: member(), factory: sessionAppFirstTimer(), identityFactory: identities({ id: null, missing: five }),
    profileRequired: false });
  try {
    await off.app.start(); await sessionTestSettle(); await sessionTestSettle();
    t.equal(off.main.querySelector("[data-session-profile-needed]"), null);
    t.equal(off.main.querySelector("[data-session-name-form]").dataset.sessionNameForm, "member");
  } finally { off.dispose(); }
});

testAsync("[sessions app] as shipped, a team that is full is a line to wait in; switched off, it is not", async (t) => {
  const black = sessionTestId(801); const visitors = sessionTestId(803);
  const factory = () => sessionTestService({ sessions: [sessionTestSummary(1, { capacity: 22, places_taken: 15,
    teams: [{ id: black, name: "Black", capacity: 11, taken: 11, outside: false }, { id: visitors, name: "Visitors", capacity: 11, taken: 4, outside: true }] })] });
  const here = `#/sessions/${sessionTestId(1)}`;
  // The rows of the choice, each by what the one button says once it is chosen.
  const offers = (view) => [...view.main.querySelectorAll("[data-player-line] input[data-session-choice]")].map((row) => row.dataset.sessionChoiceSays).join("|");
  const shipped = sessionAppFixture({ factory, hash: here, teamWaiting: "shipped" });
  try {
    await shipped.app.start(); await sessionTestSettle();
    t.equal(offers(shipped), "Confirm spot: Visitors|Confirm waitlist: Black");
  } finally { shipped.dispose(); }
  const off = sessionAppFixture({ factory, hash: here, teamWaiting: false });
  try {
    await off.app.start(); await sessionTestSettle();
    t.equal(offers(off), "Confirm spot: Visitors");
  } finally { off.dispose(); }
});

testAsync("[sessions app] as shipped, a list of the club's own is for registered players: a visitor is led to sign in or to the Register tab, and back", async (t) => {
  const factory = () => sessionTestService({ players: [], signedIn: false });
  const here = `#/sessions/${sessionTestId(1)}`;
  const view = sessionAppFixture({ factory, hash: here, accountLists: "shipped", register: true });
  try {
    await view.app.start(); await sessionTestSettle();
    t.equal(view.main.querySelector("[data-session-name-form]"), null, "no form for a typed name");
    const told = view.main.querySelector("[data-session-account-needed]");
    t.equal(told.textContent.replace(/\s+/g, " ").trim(), "This list is for registered players. Sign in or create an account to sign up.");
    const [signIn, register] = [...told.querySelectorAll("a")].map((link) => link.getAttribute("href"));
    t.equal(signIn, `#/sign-in?returnTo=${encodeURIComponent(here)}`);
    t.equal(register, `#/sign-in?returnTo=${encodeURIComponent(here)}&tab=register`);
  } finally { view.dispose(); }
  // Where the sign-in page cannot create an account, the page names one way.
  const plain = sessionAppFixture({ factory, hash: here, accountLists: "shipped" });
  try {
    await plain.app.start(); await sessionTestSettle();
    t.equal(plain.main.querySelector("[data-session-account-needed]").textContent.replace(/\s+/g, " ").trim(),
      "This list is for registered players. Sign in to sign up.");
  } finally { plain.dispose(); }
  // Switched off, a typed name joins any list, as before.
  const off = sessionAppFixture({ factory, hash: here, accountLists: false, register: true });
  try {
    await off.app.start(); await sessionTestSettle();
    t.assert(Boolean(off.main.querySelector("[data-session-name-form]")));
    t.equal(off.main.querySelector("[data-session-account-needed]"), null);
  } finally { off.dispose(); }
});

testAsync("[sessions app] a signed-in member with no player profile signs up with one field, as themselves", async (t) => {
  const factory = (scope) => { const service = sessionTestService({ players: [] }); factory.instances.push({ scope, service }); return service; };
  factory.instances = [];
  const made = [];
  const saved = [];
  const profile = sessionTestId(978);
  const identityFactory = (scope) => {
    made.push(scope);
    return { create: async (kind, values) => {
      saved.push([kind, values]);
      factory.instances[factory.instances.length - 1].service.players.push({ id: profile, display_name: values.display_name,
        is_self: true, can_sign_up: true, by_name: false });
      return { id: profile };
    } };
  };
  const view = sessionAppFixture({ hash: `#/sessions/${sessionTestId(1)}`, session: sessionAppSession({ authenticated: true }),
    factory, identityFactory });
  try {
    await view.app.start(); await sessionTestSettle();
    const form = view.main.querySelector("[data-session-name-form]");
    t.equal(form.dataset.sessionNameForm, "member");
    t.equal(made.length, 0, "nothing is made for the profile until the member asks");
    form.elements.namedItem("name").value = "Robin Example";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await sessionTestSettle();
    t.equal(made.length, 1);
    t.equal(made[0].accountId, SESSION_APP_ACCOUNT_A, "the profile is saved for the account that is signed in");
    t.equal(JSON.stringify(saved), JSON.stringify([["self", { display_name: "Robin Example" }]]));
    const service = factory.instances[factory.instances.length - 1].service;
    t.equal(service.calls.signUp[0][1], profile);
    t.equal(service.calls.signUpByName.length, 0);
    t.equal(view.main.querySelector("[data-sessions-status]").textContent, "You're in.");
  } finally { view.dispose(); }
});

testAsync("[sessions app] a visitor who is not signed in is given no way to save a profile", async (t) => {
  const factory = (scope) => { const service = sessionTestService({ players: [], signedIn: false }); factory.instances.push({ scope, service }); return service; };
  factory.instances = [];
  const made = [];
  const view = sessionAppFixture({ hash: `#/sessions/${sessionTestId(1)}`, factory,
    identityFactory: (scope) => { made.push(scope); return { create: async () => ({ id: sessionTestId(978) }) }; } });
  try {
    await view.app.start(); await sessionTestSettle();
    const form = view.main.querySelector("[data-session-name-form]");
    t.equal(form.dataset.sessionNameForm, "name");
    form.elements.namedItem("name").value = "Guest One";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await sessionTestSettle();
    t.equal(made.length, 0);
    t.equal(factory.instances[factory.instances.length - 1].service.calls.signUpByName.length, 1);
  } finally { view.dispose(); }
});

// ---- Finding yourself in the league ------------------------------------------------------------

function sessionAppFirstTimer() {
  const factory = (scope) => { const service = sessionTestService({ players: [] }); factory.instances.push({ scope, service }); return service; };
  factory.instances = [];
  return factory;
}
function sessionAppLeague() {
  const factory = (scope) => { const league = leagueTestService(); factory.made.push({ scope, league }); return league; };
  factory.made = [];
  return factory;
}

// (With the profile rule on, which is how the app ships, the session's page does not offer the
// league: the test "as shipped, signing up asks for a finished profile" has that.)
testAsync("[sessions app] with the profile rule off, finding yourself in the league is on as shipped and in a preview, and off when it is switched off", async (t) => {
  const page = { hash: `#/sessions/${sessionTestId(1)}` };
  const member = () => sessionAppSession({ authenticated: true });
  for (const [label, setup, shown] of [
    ["as shipped", { session: member(), leagueLink: "shipped" }, true],
    ["as shipped, the screens and the link", { session: member(), enabled: "shipped", leagueLink: "shipped" }, true],
    ["switched off", { session: member(), leagueLink: false }, false],
    ["switched on", { session: member(), leagueLink: true }, true],
    ["in a preview", { session: member(), enabled: false, preview: { on: true, end() {} } }, true],
    ["switched on, signed out", { leagueLink: true }, false],
  ]) {
    const leagueFactory = sessionAppLeague();
    const view = sessionAppFixture({ ...page, factory: sessionAppFirstTimer(), leagueFactory, ...setup });
    try {
      await view.app.start(); await sessionTestSettle();
      t.equal(view.main.querySelector("[data-session-name-form]") !== null, true, `${label}: the page has its name form`);
      t.equal(view.main.querySelector("[data-session-league] [data-league]") !== null, shown, label);
      t.equal(leagueFactory.made.length > 0, shown, `${label}: a league service is made only when it is used`);
      if (shown) {
        const { scope, league } = leagueFactory.made[leagueFactory.made.length - 1];
        t.equal(typeof scope.isCurrent, "function");
        t.assert(scope.client !== undefined && scope.client !== null, "the service is bound to the account's client");
        t.equal(league.calls.lists.length, 0, "nothing is asked until the member opens the picker");
      }
    } finally { view.dispose(); }
  }
});

testAsync("[sessions app] My identity offers the league to an account with no identity, inside Your player identity, when finding yourself in the league is on", async (t) => {
  const own = { id: sessionTestId(978), account_id: SESSION_APP_ACCOUNT_A, guardian_account_id: null, display_name: "Demo Member",
    verification_status: "pending", is_public: false, default_positions: [], preferred_number: null };
  const identityFactory = (mine) => () => ({ list: async () => ({ own: mine, children: [] }), load: async () => { throw new Error("not used"); },
    create: async () => { throw new Error("not used"); }, update: async () => { throw new Error("not used"); } });
  for (const [leagueLink, shown] of [[true, true], [false, false], ["shipped", true]]) {
    const leagueFactory = sessionAppLeague();
    const view = sessionAppFixture({ hash: "#/identity", session: sessionAppSession({ authenticated: true }), identityFactory: identityFactory(null),
      leagueFactory, leagueLink });
    try {
      await view.app.start(); await sessionTestSettle(); await sessionTestSettle();
      t.equal(view.main.querySelector("h1").textContent, "My identity");
      t.equal(view.main.querySelector("[data-identity-league] [data-league]") !== null, shown, String(leagueLink));
      t.equal(view.main.querySelector("[data-identity-league]").closest("[data-identity-own]") !== null, true, "it stands inside Your player identity");
      t.assert(![...view.main.querySelectorAll("h2")].some((heading) => heading.textContent === "League photo"), "and has no heading of its own");
      t.equal(leagueFactory.made.length, shown ? 1 : 0);
      if (shown) t.equal(leagueFactory.made[0].league.calls.lists.length, 0, "nothing is read from the league until the picker is opened");
    } finally { view.dispose(); }
  }
  // An account that has an identity is not shown the league: the league is a template for a new one.
  const leagueFactory = sessionAppLeague();
  const view = sessionAppFixture({ hash: "#/identity", session: sessionAppSession({ authenticated: true }), identityFactory: identityFactory(own),
    leagueFactory, leagueLink: true });
  try {
    await view.app.start(); await sessionTestSettle(); await sessionTestSettle();
    t.equal(view.main.querySelector(".app-identity-card h3").textContent, "Demo Member");
    t.equal(view.main.querySelector("[data-identity-league]").childNodes.length, 0);
    t.equal(leagueFactory.made[0].league.calls.lists.length, 0);
  } finally { view.dispose(); }
});

testAsync("[sessions app] the Admins page has no league part, whether finding yourself in the league is on or off", async (t) => {
  for (const leagueLink of [true, false, "shipped"]) {
    const leagueFactory = sessionAppLeague();
    const view = sessionAppFixture({ hash: "#/admin/admins", session: sessionAppSession({ authenticated: true, roles: ["admin"] }),
      adminFactory: () => adminTestService(), leagueFactory, leagueLink });
    try {
      await view.app.start(); await sessionTestSettle(); await sessionTestSettle();
      t.equal(view.main.querySelector("h1").textContent, "Admins");
      t.equal([...view.main.querySelectorAll("h2")].map((heading) => heading.textContent).join("|"), "Current admins|Make someone an admin", String(leagueLink));
      t.equal(view.main.querySelector("#admins-league, [data-admins-league]"), null, String(leagueLink));
      t.equal(leagueFactory.made.length, 0, "and no league service is made for it");
    } finally { view.dispose(); }
  }
});

testAsync("[sessions app] Manage sessions has the presets for an admin when they are switched on, and for nobody else", async (t) => {
  const admin = () => sessionAppSession({ authenticated: true, roles: ["admin"] });
  for (const [label, setup, shown] of [
    ["as shipped", { session: admin(), sessionPresets: "shipped" }, true],
    ["as shipped, the screens and the presets", { session: admin(), enabled: "shipped", sessionPresets: "shipped" }, true],
    ["switched off", { session: admin(), sessionPresets: false }, false],
    ["switched on", { session: admin(), sessionPresets: true }, true],
    ["switched on, a member who is not an admin", { session: sessionAppSession({ authenticated: true, roles: ["player"] }), sessionPresets: true }, false]]) {
    const made = [];
    const client = { name: "the client the app loaded" };
    const view = sessionAppFixture({ hash: "#/manage/pickup", client, pickupFactory: () => pickupTestService([]), ...setup,
      presetFactory: (scope) => { const service = presetTestService(); made.push({ scope, service }); return service; } });
    try {
      await view.app.start(); await sessionTestSettle(); await sessionTestSettle();
      t.equal(view.main.querySelector("#presets-title")?.textContent || null, shown ? "Manage presets" : null, label);
      t.equal(Boolean(view.main.querySelector('[data-presets="quick"]')), shown, label);
      t.equal(made.length, shown ? 1 : 0, `${label}: a preset service is made only when it is used`);
      if (shown) {
        t.equal(made[0].scope.client, client, "with the client the app loaded");
        t.equal(typeof made[0].scope.isCurrent, "function");
        t.equal(made[0].service.calls.list.length, 1, "the presets are read");
      }
    } finally { view.dispose(); }
  }
});

testAsync("[sessions app] the photographers' pages ship switched on; switched off there is no entry in the menu, no page, no link", async (t) => {
  const built = [];
  const factory = (scope) => { const service = photoTestService({ photographer: true, allowed: true }); built.push({ scope, service }); return service; };
  const both = () => sessionAppSession({ authenticated: true, roles: ["admin", "photographer"] });
  // As shipped: the switch is left to app/config.js, and the pages are there.
  const shippedPhotos = sessionAppFixture({ hash: "#/photos", photographers: "shipped", photographerFactory: factory, session: both() });
  try {
    await shippedPhotos.app.start(); await sessionTestSettle();
    t.equal(shippedPhotos.main.querySelector("h1").textContent, "Photos");
    t.equal(shippedPhotos.menu(), "Sessions|My identity|Photos|Manage");
  } finally { shippedPhotos.dispose(); }
  const shippedAdmin = sessionAppFixture({ hash: "#/admin/photographers", photographers: "shipped", session: both(),
    photographerFactory: () => photographerTestService(), adminFactory: () => adminTestService() });
  try {
    await shippedAdmin.app.start(); await sessionTestSettle();
    t.equal(shippedAdmin.main.querySelector("h1").textContent, "Photographers");
    t.equal(shippedAdmin.menu(), "Sessions|My identity|Photos|Manage");
  } finally { shippedAdmin.dispose(); }
  const linked = sessionAppFixture({ hash: "#/manage", photographers: "shipped", pickupFactory: () => pickupTestService([]),
    session: sessionAppSession({ authenticated: true, roles: ["admin"] }) });
  try {
    await linked.app.start(); await sessionTestSettle(); await sessionTestSettle();
    t.equal([...linked.main.querySelectorAll("[data-manage-links] a")].map((link) => link.textContent.trim()).join("|"), "Attendance|Fees|Admins|Photographers");
  } finally { linked.dispose(); }
  // Switched off: no page, no entry in the menu, no link, and nothing is asked of the database.
  built.length = 0;
  for (const hash of ["#/photos", "#/admin/photographers"]) {
    const off = sessionAppFixture({ hash, photographers: false, photographerFactory: factory, session: both() });
    try {
      await off.app.start(); await sessionTestSettle();
      t.equal(off.main.querySelector("h1").textContent, "Page not found", hash);
      t.equal(off.menu(), "Sessions|My identity|Manage", hash);
    } finally { off.dispose(); }
  }
  t.equal(built.length, 0, "nothing is asked of the database");
  const manage = sessionAppFixture({ hash: "#/manage", photographers: false, pickupFactory: () => pickupTestService([]),
    session: sessionAppSession({ authenticated: true, roles: ["admin"] }) });
  try {
    await manage.app.start(); await sessionTestSettle(); await sessionTestSettle();
    t.equal([...manage.main.querySelectorAll("[data-manage-links] a")].map((link) => link.textContent.trim()).join("|"), "Attendance|Fees|Admins");
  } finally { manage.dispose(); }
  // Without the session screens the switch alone shows nothing.
  const alone = sessionAppFixture({ hash: "#/photos", enabled: false, photographers: true, photographerFactory: factory,
    session: sessionAppSession({ authenticated: true, roles: ["photographer"] }) });
  try {
    await alone.app.start(); await sessionTestSettle();
    t.equal(alone.main.querySelector("h1").textContent, "Page not found");
  } finally { alone.dispose(); }
  t.equal(built.length, 0);
});

testAsync("[sessions app] switched on, every signed-in account opens Photos to see where it stands; the menu has it for a photographer and an admin", async (t) => {
  const built = [];
  const factory = (standing) => (scope) => { const service = photoTestService(standing); built.push({ scope, service }); return service; };
  const member = sessionAppFixture({ hash: "#/photos", photographers: true, photographerFactory: factory({}),
    session: sessionAppSession({ authenticated: true }) });
  try {
    await member.app.start(); await sessionTestSettle();
    t.equal(member.main.querySelector("h1").textContent, "Photos");
    t.equal(document.title.startsWith("Photos"), true, document.title);
    t.equal(member.menu(), "Sessions|My identity", "a member reaches the page from My identity, not from the menu");
    t.equal(member.main.querySelector("[data-photos-state]").dataset.photosState, "none");
    t.equal(built.length, 1);
    t.equal(typeof built[0].scope.client, "object");
    t.equal(built[0].scope.isCurrent(), true);
    t.equal(built[0].service.calls.status.length, 1);
    // The service is bound to the account that opened the page.
    member.session.set({ accountId: SESSION_APP_ACCOUNT_B });
    t.equal(built[0].scope.isCurrent(), false, "another account is not served by this page's service");
  } finally { member.dispose(); }
  const photographer = sessionAppFixture({ hash: "#/photos", photographers: true, photographerFactory: factory({ photographer: true, allowed: true }),
    session: sessionAppSession({ authenticated: true, roles: ["photographer"] }) });
  try {
    await photographer.app.start(); await sessionTestSettle();
    t.equal(photographer.menu(), "Sessions|My identity|Photos");
    t.equal(photographer.root.querySelector('#app-nav a[href="#/photos"]').getAttribute("aria-current"), "page");
    t.equal(photographer.main.querySelector("[data-photos-state]").dataset.photosState, "photographer");
  } finally { photographer.dispose(); }
  const admin = sessionAppFixture({ hash: "#/photos", photographers: true, photographerFactory: factory({ admin: true, allowed: true }),
    session: sessionAppSession({ authenticated: true, roles: ["admin"] }) });
  try {
    await admin.app.start(); await sessionTestSettle();
    t.equal(admin.menu(), "Sessions|My identity|Photos|Manage");
    t.equal(admin.main.querySelector("[data-photos-admin]").getAttribute("href"), "#/admin/photographers");
  } finally { admin.dispose(); }
  const visitor = sessionAppFixture({ hash: "#/photos", photographers: true, photographerFactory: factory({}) });
  const before = built.length;
  try {
    await visitor.app.start(); await sessionTestSettle();
    t.equal(visitor.main.querySelector("h1").textContent, "Sign in required");
    t.equal(built.length, before, "nothing is asked for a visitor");
  } finally { visitor.dispose(); }
  // My identity says where to ask, for every signed-in account.
  const identityFactory = () => ({ list: async () => ({ own: null, children: [] }) });
  const identity = sessionAppFixture({ hash: "#/identity", photographers: true, photographerFactory: factory({}), identityFactory,
    session: sessionAppSession({ authenticated: true }) });
  try {
    await identity.app.start(); await sessionTestSettle();
    t.equal(identity.main.querySelector("[data-identity-photos] a")?.getAttribute("href"), "#/photos");
  } finally { identity.dispose(); }
  // Switched off, My identity has no such line.
  const plain = sessionAppFixture({ hash: "#/identity", photographers: false, identityFactory, session: sessionAppSession({ authenticated: true }) });
  try {
    await plain.app.start(); await sessionTestSettle();
    t.equal(plain.main.querySelector("h1").textContent, "My identity");
    t.equal(plain.main.querySelector("[data-identity-photos]"), null);
  } finally { plain.dispose(); }
});

testAsync("[sessions app] switched on, the Photographers page is for admins only, and finds accounts with the Admins page's search", async (t) => {
  const member = sessionAppFixture({ hash: "#/admin/photographers", photographers: true,
    session: sessionAppSession({ authenticated: true, roles: ["photographer"] }) });
  try {
    await member.app.start(); await sessionTestSettle();
    t.equal(member.main.querySelector("h1").textContent, "You do not have access", "a photographer is not an admin");
  } finally { member.dispose(); }
  const built = { photographers: [], accounts: [] };
  const admin = sessionAppFixture({ hash: "#/admin/photographers", photographers: true,
    session: sessionAppSession({ authenticated: true, roles: ["admin"] }),
    photographerFactory: (scope) => { const service = photographerTestService(); built.photographers.push({ scope, service }); return service; },
    adminFactory: (scope) => { const service = adminTestService(); built.accounts.push({ scope, service }); return service; } });
  try {
    await admin.app.start(); await sessionTestSettle();
    t.equal(admin.main.querySelector("h1").textContent, "Photographers");
    t.equal(document.title.startsWith("Photographers"), true, document.title);
    t.equal(built.photographers.length, 1);
    t.equal(built.accounts.length, 1, "the account search is the Admins page's");
    t.equal(built.photographers[0].service.calls.list.length, 1);
    t.equal(admin.main.querySelectorAll("[data-photographer-request]").length, 2);
    t.equal(admin.root.querySelector('#app-nav a[href="#/manage"]').getAttribute("aria-current"), "true", "the page belongs to Manage");
    // The services work only while that admin is signed in as an admin.
    t.equal(built.photographers[0].scope.isCurrent(), true);
    admin.session.set({ roles: [] });
    t.equal(built.photographers[0].scope.isCurrent(), false);
    t.equal(built.accounts[0].scope.isCurrent(), false);
  } finally { admin.dispose(); }
  const manage = sessionAppFixture({ hash: "#/manage", photographers: true, pickupFactory: () => pickupTestService([]),
    session: sessionAppSession({ authenticated: true, roles: ["admin"] }) });
  try {
    await manage.app.start(); await sessionTestSettle(); await sessionTestSettle();
    t.equal([...manage.main.querySelectorAll("[data-manage-links] a")].map((link) => `${link.textContent.trim()} ${link.getAttribute("href")}`).join("|"),
      "Attendance #/admin/attendance|Fees #/admin/fees|Admins #/admin/admins|Photographers #/admin/photographers");
  } finally { manage.dispose(); }
});

testAsync("[sessions app] switched on, the Photos page of a photographer holds the albums, asked for the account that opened it; a member's asks for none", async (t) => {
  const built = [];
  const galleryFactory = (scope) => { const service = galleryTestService([galleryTestAlbum(1)]); built.push({ scope, service }); return service; };
  const photographer = sessionAppFixture({ hash: "#/photos", photographers: true, galleryFactory,
    photographerFactory: () => photoTestService({ photographer: true, allowed: true }),
    session: sessionAppSession({ authenticated: true, roles: ["photographer"] }) });
  try {
    await photographer.app.start(); await sessionTestSettle(); await sessionTestSettle();
    t.equal(built.length, 1);
    t.equal(typeof built[0].scope.client, "object");
    t.equal(built[0].scope.isCurrent(), true);
    t.equal(built[0].service.calls.list.length, 1);
    t.equal(photographer.main.querySelectorAll("[data-albums] [data-album]").length, 1);
    t.equal(photographer.main.querySelector("[data-albums] h4").textContent, "Invented Album 1");
    t.equal(photographer.main.querySelector("img"), null, "no picture is asked for in a test");
    // The service is bound to the account that opened the page.
    photographer.session.set({ accountId: SESSION_APP_ACCOUNT_B });
    t.equal(built[0].scope.isCurrent(), false, "another account is not served by this page's service");
  } finally { photographer.dispose(); }
  const member = sessionAppFixture({ hash: "#/photos", photographers: true, galleryFactory, photographerFactory: () => photoTestService({}),
    session: sessionAppSession({ authenticated: true }) });
  try {
    await member.app.start(); await sessionTestSettle(); await sessionTestSettle();
    t.equal(member.main.querySelector("[data-photos-state]").dataset.photosState, "none");
    t.equal(member.main.querySelector("[data-albums]"), null);
    t.equal(built[built.length - 1].service.calls.list.length, 0, "nothing is asked about albums for a member");
  } finally { member.dispose(); }
});

testAsync("[sessions app] switched on, an album has a page of its own under Photos, reached from the album's card; switched off there is none", async (t) => {
  const album = galleryTestAlbum(1);
  const built = [];
  const galleryFactory = (scope) => {
    const service = { ...galleryTestService([album]), ...albumTestService({ photos: [{ number: 1, mine: true }] }) };
    built.push({ scope, service });
    return service;
  };
  const photographer = (hash) => sessionAppFixture({ hash, photographers: true, galleryFactory,
    photographerFactory: () => photoTestService({ photographer: true, allowed: true }),
    session: sessionAppSession({ authenticated: true, roles: ["photographer"] }) });
  // The Photos page: each album leads to its page, and the page says so.
  const list = photographer("#/photos");
  try {
    await list.app.start(); await sessionTestSettle(); await sessionTestSettle();
    t.equal(list.main.querySelector("[data-album-open]").getAttribute("href"), `#/photos/${album.id}`);
    t.equal(list.main.querySelector("[data-photos-how]").textContent, "To add photos, open an album below.");
  } finally { list.dispose(); }
  const page = photographer(`#/photos/${album.id}`);
  try {
    await page.app.start(); await sessionTestSettle(); await sessionTestSettle();
    t.equal(page.main.querySelector("h1").textContent, "Invented Album 1");
    t.equal(document.title.startsWith("Album"), true, document.title);
    t.equal(page.main.querySelectorAll("[data-album-photos] [data-photo]").length, 1);
    t.equal(page.main.querySelector('[data-album-action="choose"]').textContent, "Add photos");
    t.equal(page.root.querySelector('#app-nav a[href="#/photos"]').getAttribute("aria-current"), "true", "the page belongs to Photos");
    const made = built[built.length - 1];
    t.equal(made.service.calls.photos[0][0], album.id, "the album in the address is the one that is asked for");
    t.equal(made.scope.isCurrent(), true);
    page.session.set({ accountId: SESSION_APP_ACCOUNT_B });
    t.equal(made.scope.isCurrent(), false, "another account is not served by this page's service");
  } finally { page.dispose(); }
  // A visitor is asked to sign in; with the switch off, as shipped, there is no such page.
  const visitor = sessionAppFixture({ hash: `#/photos/${album.id}`, photographers: true, galleryFactory });
  const before = built.length;
  try {
    await visitor.app.start(); await sessionTestSettle();
    t.equal(visitor.main.querySelector("h1").textContent, "Sign in required");
    t.equal(built.length, before);
  } finally { visitor.dispose(); }
  const off = sessionAppFixture({ hash: `#/photos/${album.id}`, photographers: false, galleryFactory,
    session: sessionAppSession({ authenticated: true, roles: ["photographer"] }) });
  try {
    await off.app.start(); await sessionTestSettle();
    t.equal(off.main.querySelector("h1").textContent, "Page not found");
  } finally { off.dispose(); }
});
