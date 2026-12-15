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
  equal(visitor.top, "CALBLUE members Main site Sign in");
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
  equal(member.top, "CALBLUE members Main site");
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
  equal(off.top, "CALBLUE members Main site Sign in");
  equal(off.navEl.hidden, false);
  equal(off.foot, "© CalBlue Soccer Club · Public site");
});

test("[layout] the top row has a link to the main site, before the language switch; the club's name still leads to the app's first page", () => {
  const states = [["a visitor", { authenticated: false, roles: [] }], ["a member", { authenticated: true, roles: [] }],
    ["an admin", { authenticated: true, roles: ["admin"] }],
    ["with the session screens off", { authenticated: false, roles: [], sessionsEnabled: false }],
    ["in a preview", { authenticated: false, roles: [], previewing: true }]];
  for (const [label, state] of states) {
    const headerEl = document.createElement("header");
    const navEl = document.createElement("nav");
    const footerEl = document.createElement("footer");
    layout.renderLayout({ headerEl, navEl, footerEl, session: null, profile: null, currentPath: "/sessions", supabaseConfigured: true,
      sessionsEnabled: true, ...state });
    const tools = headerEl.querySelector(".app-header-tools");
    const link = headerEl.querySelector(".app-site-link");
    equal(headerEl.querySelectorAll(".app-site-link").length, 1, label);
    equal(link.tagName, "A", label);
    equal(link.textContent.trim(), "Main site", `${label}: the words are in the link, for whoever cannot see its crest`);
    equal(link.querySelector(".app-site-link-words").textContent, "Main site", label);
    equal(link.getAttribute("href"), "../", label);
    equal(link.hasAttribute("target"), false, `${label}: in the same tab`);
    equal(link.querySelector("img"), null, `${label}: the crest is drawn by the stylesheet, so no picture needs a text of its own`);
    // Its place: the first thing on the row's right side, before the language switch and Sign in.
    equal(tools.firstElementChild, link, label);
    equal(link.nextElementSibling.className, "app-header-lang", label);
    equal(tools.lastElementChild.textContent.trim(), state.authenticated ? "" : "Sign in", label);
    // From every address of the app it is the site's first page, with nothing of the app's address left.
    for (const page of ["https://calbluefc.com/app/", "https://calbluefc.com/app/#/sessions/0a1b2c",
      "https://calbluefc.com/app/?lang=zh#/sign-in?returnTo=%23%2F", "https://www.calbluefc.com/app/index.html#/manage"]) {
      const there = new URL(link.getAttribute("href"), page);
      equal(there.pathname + there.search + there.hash, "/", `${label}: from ${page}`);
      equal(there.host, new URL(page).host, `${label}: on the same site`);
    }
    // The club's name is as it was: it leads to the app's first page, and is the first thing in the row.
    const brand = headerEl.querySelector(".app-brand");
    equal(headerEl.querySelector(".app-header-inner").firstElementChild, brand, label);
    equal(brand.textContent.replace(/\s+/g, " ").trim(), "CALBLUE members", label);
    equal(brand.getAttribute("href"), "#/", label);
    // The footer's link is as it was.
    equal(footerEl.querySelector('a[href="../"]').textContent, "Public site", label);
  }
});

test("[layout] where the top row is narrow the words of the main-site link give way and its crest stays; nothing runs off the row", () => {
  const draw = (width, state) => {
    const fixture = document.createElement("div");
    fixture.style.width = `${width}px`;
    const headerEl = document.createElement("header");
    headerEl.className = "app-header";
    const navEl = document.createElement("nav");
    const footerEl = document.createElement("footer");
    fixture.append(headerEl, navEl, footerEl);
    document.body.appendChild(fixture);
    layout.renderLayout({ headerEl, navEl, footerEl, session: null, profile: null, currentPath: "/sessions", supabaseConfigured: true,
      sessionsEnabled: true, ...state });
    // The language switch, which i18n/lang.js puts into the row on the app's own page.
    const lang = document.createElement("a");
    lang.className = "lang-switch"; lang.href = "#"; lang.setAttribute("translate", "no"); lang.textContent = "\u4e2d\u6587";
    headerEl.querySelector(".app-header-lang").append(lang);
    const box = (selector) => headerEl.querySelector(selector)?.getBoundingClientRect() ?? null;
    const link = box(".app-site-link"), words = box(".app-site-link-words"), row = box(".app-header-inner");
    const style = getComputedStyle(headerEl.querySelector(".app-site-link"), "::before");
    const seen = { over: fixture.scrollWidth - width, link: link.width, height: link.height,
      wordsShown: words.top < link.top + 22 && words.right <= link.right + 0.5,   // on the link's one line, and inside it
      crest: [Number.parseFloat(style.width), Number.parseFloat(style.height), style.backgroundImage.includes("calblue-crest-180.png")].join(),
      inRow: link.left >= box(".app-brand").right && box(".app-header-tools").right <= row.right + 0.5,
      brand: box(".app-brand").height, lang: box(".lang-switch").width, signIn: box(".app-link-primary")?.width ?? 0,
      signInHeight: box(".app-link-primary")?.height ?? 0 };
    fixture.remove();
    return seen;
  };
  const visitor = { authenticated: false, roles: [] }, member = { authenticated: true, roles: [], profile: { displayName: "Invented Member" } };
  // A wide row: the crest and the words.
  const wide = draw(700, visitor);
  equal(wide.wordsShown, true, JSON.stringify(wide));
  equal(wide.crest, "28,28,true");
  equal(wide.height, 44, "a full touch target's height");
  // A phone's row with Sign in: no room for the words. The crest is left, whole, beside the switch.
  const phone = draw(390, visitor);
  equal(phone.wordsShown, false, JSON.stringify(phone));
  assert(phone.link >= 36 && phone.link < wide.link, `the link is as wide as its crest needs, and narrower than with its words: ${phone.link}`);
  equal(phone.height, 44);
  // The same phone signed in: Sign in is not there, and the words have their room.
  equal(draw(390, member).wordsShown, true);
  // Whatever the width, nothing runs off the row, the club's name stays on one line, and the switch and Sign in keep their width.
  for (const [width, state, label] of [[700, visitor, "wide"], [430, visitor, "a large phone"], [390, visitor, "a phone"],
    [390, member, "a member's phone"], [375, member, "a member's small phone"]]) {
    const seen = draw(width, state);
    assert(seen.over <= 0, `${label}: the row is ${seen.over} px wider than its place`);
    equal(seen.inRow, true, `${label}: ${JSON.stringify(seen)}`);
    assert(seen.brand < 40, `${label}: the club's name is on one line (${seen.brand} px high)`);
    assert(Math.abs(seen.lang - wide.lang) < 0.6, `${label}: the language switch keeps its width (${seen.lang}, ${wide.lang})`);
    if (state === visitor) {
      assert(Math.abs(seen.signIn - wide.signIn) < 0.6, `${label}: Sign in keeps its width (${seen.signIn}, ${wide.signIn})`);
      assert(seen.signInHeight <= 44, `${label}: Sign in is on one line`);
    }
  }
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
