import * as layout from "../js/layout.js";
import { layoutLogicTests } from "./layout.logic.js";
import { test, testAsync, equal, assert } from "./runner.js";
import { homeView } from "../views/home.js";

layoutLogicTests(layout, { test, equal, assert });

test("[layout] signed-in chrome with a long email fits a 360px container", () => {
  const fixture = document.createElement("div");
  fixture.style.width = "360px";
  const headerEl = document.createElement("header");
  const navEl = document.createElement("nav");
  const footerEl = document.createElement("footer");
  headerEl.className = "app-header";
  navEl.className = "app-nav";
  footerEl.className = "app-footer";
  fixture.append(headerEl, navEl, footerEl);
  document.body.appendChild(fixture);

  layout.renderLayout({
    headerEl,
    navEl,
    footerEl,
    authenticated: true,
    roles: ["admin"],
    profile: { displayName: "", email: "a-very-long-member-address@example.com" },
    session: null,
    currentPath: "/admin/verify",
    supabaseConfigured: true,
  });

  assert(fixture.scrollWidth <= 360, `chrome overflowed: ${fixture.scrollWidth}px`);
  assert(
    [...fixture.querySelectorAll(".app-nav-list a")].every(
      (link) => Number.parseFloat(getComputedStyle(link).minHeight) >= 44
    ),
    "navigation targets should be at least 44px tall"
  );
  fixture.remove();
});

test("[layout] with the session screens on, the menu marks the entry the open page belongs to", () => {
  const draw = (currentPath, state = { authenticated: true, roles: ["admin"] }) => {
    const headerEl = document.createElement("header");
    const navEl = document.createElement("nav");
    const footerEl = document.createElement("footer");
    layout.renderLayout({ headerEl, navEl, footerEl, profile: { displayName: "Invented Admin" }, session: null, currentPath,
      supabaseConfigured: true, sessionsEnabled: true, ...state });
    return [...navEl.querySelectorAll(".app-nav-list a")].map((link) =>
      `${link.textContent.trim()}${link.hasAttribute("aria-current") ? "=" + link.getAttribute("aria-current") : ""}`).join("|");
  };
  // The app's first page is the list of sessions: at "/" the Sessions entry is the open page.
  equal(draw("/"), "Sessions=page|My identity|Manage");
  equal(draw("/sessions"), "Sessions=page|My identity|Manage");
  equal(draw("/sessions/c0340000-0000-4000-8000-000000000001"), "Sessions=true|My identity|Manage");
  equal(draw("/identity"), "Sessions|My identity=page|Manage");
  equal(draw("/manage"), "Sessions|My identity|Manage=page");
  for (const path of ["/manage/pickup", "/sessions/run", "/admin/fees", "/admin/admins", "/admin/verify"]) {
    equal(draw(path), "Sessions|My identity|Manage=true", path);
  }
  // A visitor has one page, the list: a menu of one entry is not drawn.
  equal(draw("/sign-in", { authenticated: false, roles: [] }), "");
  equal(draw("/", { authenticated: false, roles: [] }), "");
  // A member who is not an admin has two entries; a page behind Manage marks none of them.
  equal(draw("/identity", { authenticated: true, roles: [] }), "Sessions|My identity=page");
  equal(draw("/manage", { authenticated: true, roles: ["player"] }), "Sessions|My identity");
  // With the session screens off the menu has its Home entry, and "/" is that page.
  equal(draw("/", { authenticated: false, roles: [], sessionsEnabled: false }), "Home=page|Games");
});

test("[layout] the top is one row, and what belongs to the account is at the foot of the page", () => {
  const draw = (state) => {
    const headerEl = document.createElement("header");
    const navEl = document.createElement("nav");
    const footerEl = document.createElement("footer");
    layout.renderLayout({ headerEl, navEl, footerEl, session: null, currentPath: "/sessions", supabaseConfigured: true,
      sessionsEnabled: true, signInHref: "#/sign-in?returnTo=%23%2Fsessions", ...state });
    const text = (element) => element.textContent.replace(/\s+/g, " ").trim();
    return { headerEl, navEl, footerEl, top: text(headerEl), foot: text(footerEl) };
  };
  // A visitor: the club's name, a place for the language switch, and Sign in. No menu, no note under it.
  const visitor = draw({ authenticated: false, roles: [], profile: null });
  equal(visitor.top, "CALBLUE members Sign in");
  equal(visitor.headerEl.querySelector(".app-brand").getAttribute("href"), "#/");
  equal(visitor.headerEl.querySelector(".app-link-primary").getAttribute("href"), "#/sign-in?returnTo=%23%2Fsessions");
  assert(Boolean(visitor.headerEl.querySelector(".app-header-tools .app-header-lang")), "the language switch has its place in the row");
  equal(visitor.navEl.hidden, true);
  equal(visitor.navEl.childElementCount, 0);
  equal(visitor.foot, "© CalBlue Soccer Club · Public site");
  equal(visitor.footerEl.querySelector("[data-account]"), null);
  // An account: no name and no Sign out in the top row. They are at the foot, with Refresh my access.
  const refreshed = [];
  const member = draw({ authenticated: true, roles: [], profile: { displayName: "Invented Member" },
    onRefreshAccess: () => refreshed.push("asked") });
  equal(member.top, "CALBLUE members");
  equal(member.headerEl.querySelector(".app-link-primary"), null);
  equal(member.navEl.hidden, false);
  equal(member.navEl.querySelector(".app-nav-hint"), null, "nothing stands under the menu");
  equal(member.navEl.querySelector("button"), null);
  equal(member.foot, "Signed in as Invented Member · Sign out Access changed by an admin? Refresh my access © CalBlue Soccer Club · Public site");
  equal(member.footerEl.querySelector(".app-user").getAttribute("translate"), "no", "a name is never translated");
  equal(member.footerEl.querySelector('[data-account] a[href="#/sign-out"]').textContent, "Sign out");
  const button = member.footerEl.querySelector("[data-refresh-access]");
  equal(button.disabled, false);
  button.click();
  equal(refreshed.join(), "asked");
  equal(member.footerEl.querySelector("[data-access-status]").getAttribute("role"), "status");
  // While it runs the button says so and cannot be pressed again; a failure is an alert.
  const running = draw({ authenticated: true, roles: [], profile: { displayName: "Invented Member" }, refreshing: true,
    refreshMessage: "Refreshing your access…" });
  equal(running.footerEl.querySelector("[data-refresh-access]").disabled, true);
  equal(running.footerEl.querySelector("[data-refresh-access]").textContent, "Refreshing access…");
  equal(running.footerEl.querySelector("[data-access-status]").textContent, "Refreshing your access…");
  const failed = draw({ authenticated: true, roles: [], profile: { displayName: "Invented Member" }, refreshFailed: true,
    refreshMessage: "Your access could not be refreshed. Check your connection and try again, or sign out and sign in again." });
  equal(failed.footerEl.querySelector("[data-access-status]").getAttribute("role"), "alert");
  // With the session screens off the top and the foot are the same; only the menu differs.
  const off = draw({ authenticated: false, roles: [], profile: null, sessionsEnabled: false });
  equal(off.top, "CALBLUE members Sign in");
  equal(off.navEl.hidden, false);
  equal(off.foot, "© CalBlue Soccer Club · Public site");
});

test("[layout] a page an account may not open says where access is refreshed", () => {
  const mainEl = document.createElement("main");
  layout.renderAccessDenied(mainEl, { authenticated: true });
  equal(mainEl.querySelector("h1").textContent, "You do not have access");
  equal(mainEl.querySelector("[data-access-hint]").textContent,
    'If an admin has just given you access, press "Refresh my access" at the bottom of this page.');
  layout.renderAccessDenied(mainEl, { authenticated: false });
  equal(mainEl.querySelector("h1").textContent, "Sign in required");
  equal(mainEl.querySelector("[data-access-hint]"), null);
});

testAsync("[layout] a real 360px viewport fits chrome and readable app content", async (t) => {
  const frame = document.createElement("iframe");
  frame.title = "360px layout fixture";
  frame.style.cssText = "width:360px;height:640px;border:0;display:block";
  document.body.append(frame);
  try {
    const doc = frame.contentDocument;
    const sources = await Promise.all(["../../styles.css", "../css/app.css"].map(async (path) => {
      const response = await fetch(new URL(path, import.meta.url));
      if (!response.ok) throw new Error("Local layout stylesheet could not load");
      return response.text();
    }));
    const style = doc.createElement("style");
    // Test layout without contacting the public site's Google Fonts import.
    style.textContent = sources.map((source) => source.replace(/^@import[^\n]+;\s*$/gm, "")).join("\n");
    doc.head.append(style);
    const headerEl = doc.createElement("header");
    const navEl = doc.createElement("nav");
    const mainEl = doc.createElement("main");
    const footerEl = doc.createElement("footer");
    headerEl.className = "app-header";
    navEl.className = "app-nav";
    mainEl.className = "app-main";
    footerEl.className = "app-footer";
    doc.body.append(headerEl, navEl, mainEl, footerEl);
    for (const state of [
      { authenticated: false, roles: [], profile: null },
      { authenticated: true, roles: ["admin"], profile: { displayName: "VeryLongDemoName".repeat(12) } },
      { authenticated: false, roles: [], profile: null, sessionsEnabled: true },
      { authenticated: true, roles: ["admin"], profile: { displayName: "VeryLongDemoName".repeat(12) }, sessionsEnabled: true },
    ]) {
      layout.renderLayout({ headerEl, navEl, footerEl, ...state, currentPath: "/", supabaseConfigured: true });
      homeView(mainEl, { ...state, session: null });
      t.equal(frame.contentWindow.innerWidth, 360, "this is a viewport, not just a narrow container");
      t.assert(doc.documentElement.scrollWidth <= 360, "page must not scroll horizontally");
      // The page's own content starts within two short rows of the top: the row with the club's
      // name, and the menu when there is one.
      const top = mainEl.getBoundingClientRect().top;
      if (state.sessionsEnabled) t.assert(top <= 110, `the content starts ${top}px down`);
      t.assert(headerEl.getBoundingClientRect().height <= 60, `the top row is ${headerEl.getBoundingClientRect().height}px tall`);
      if (state.sessionsEnabled && !state.authenticated) t.equal(navEl.getBoundingClientRect().height, 0, "a visitor has no menu row");
      const heading = frame.contentWindow.getComputedStyle(mainEl.querySelector("h1"));
      t.assert(parseFloat(heading.fontSize) <= 40, "marketing heading sizes must not leak into the app");
      t.assert(parseFloat(heading.lineHeight) >= parseFloat(heading.fontSize), "heading lines must not overlap");
    }
  } finally { frame.remove(); }
});

test("[layout] untrusted names render as text, not markup", () => {
  const headerEl = document.createElement("header");
  const navEl = document.createElement("nav");
  const footerEl = document.createElement("footer");
  const name = '<img src=x onerror="alert(1)">';
  layout.renderLayout({ headerEl, navEl, footerEl, authenticated: true, roles: [],
    profile: { displayName: name }, currentPath: "/", supabaseConfigured: true });
  equal(footerEl.querySelector(".app-user").textContent, name);
  assert(!footerEl.querySelector("img") && !headerEl.querySelector("img"));
});
