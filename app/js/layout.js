// Shared application chrome and state views.

import { html, raw, mount } from "./dom.js";

export const NAV_ITEMS = [
  { href: "#/", path: "/", label: "Home" },
  { href: "#/games", path: "/games", label: "Games" },
  { href: "#/identity", path: "/identity", label: "My identity", auth: true },
  // Team organizer grants live in the database, not the global roles array.
  // The screen independently refuses accounts without a matching grant/admin.
  { href: "#/manage/pickup", path: "/manage/pickup", label: "Manage pickup", auth: true },
  { href: "#/admin/verify", path: "/admin/verify", label: "Verify players", roles: ["admin"] },
  { href: "#/admin/payments", path: "/admin/payments", label: "Payments", roles: ["admin"] },
  { href: "#/admin/audit", path: "/admin/audit", label: "Audit log", roles: ["admin"] },
  { href: "#/admin/clubs", path: "/admin/clubs", label: "Clubs & teams", roles: ["admin"] },
];

// With the session screens on, the menu is short: Sessions for everyone, My identity for a
// signed-in account, and Manage for an admin. Everything an admin does stands on one page,
// Manage (the sessions themselves, views/pickup.js, with links to the other admin pages). (The owner's request of 2026-12-03: an admin's menu had twelve
// entries, one for each screen.) There is no Home entry: the list of sessions is the app's first
// page, at "/" as well as at "/sessions". (The owner's request of 2026-12-08: the pages showed
// too much, and what people come for was not in front.)
export const SESSIONS_NAV_ITEM = { href: "#/sessions", path: "/sessions", label: "Sessions" };
// The entry is the admins'. A team's organisers, whose grants live in the database and not in the
// roles array, reach the same page by its address; the page shows an account what it may open,
// and each screen behind it refuses whoever has no right to it.
export const MANAGE_NAV_ITEM = { href: "#/manage", path: "/manage", label: "Manage", roles: ["admin"] };
const SESSIONS_MENU = [SESSIONS_NAV_ITEM, NAV_ITEMS.find((item) => item.path === "/identity"), MANAGE_NAV_ITEM];
// Photos (migration 0018) is the photographers' page, and the admins', who may do what
// photographers do. It is in the menu only where the photographers' pages are switched on
// (app/config.js). A member who is not a photographer reaches the page from My identity, to ask.
export const PHOTOS_NAV_ITEM = { href: "#/photos", path: "/photos", label: "Photos", roles: ["photographer", "admin"] };
const SESSIONS_MENU_WITH_PHOTOS = [SESSIONS_MENU[0], SESSIONS_MENU[1], PHOTOS_NAV_ITEM, MANAGE_NAV_ITEM];

export function visibleNavItems({ authenticated = false, roles = [], sessionsEnabled = false, photographersEnabled = false } = {}) {
  // Match the exact, typed JWT role array accepted by migration 0003.
  const available = new Set(Array.isArray(roles) && roles.every((role) => typeof role === "string") ? roles : []);
  const menu = sessionsEnabled !== true ? NAV_ITEMS : photographersEnabled === true ? SESSIONS_MENU_WITH_PHOTOS : SESSIONS_MENU;
  return menu.filter((item) => {
    if (item.auth && !authenticated) return false;
    if (!item.roles || item.roles.length === 0) return true;
    return authenticated && item.roles.some((role) => available.has(role));
  });
}

/**
 * The menu entry a page belongs to, by its path. With the short menu most pages are not in the
 * menu themselves: the first page and a session's page belong to Sessions, everything an
 * organiser or an admin opens from the Manage page belongs to Manage, and an album's page
 * belongs to Photos.
 */
export function navSection(path, sessionsEnabled = false) {
  if (sessionsEnabled !== true || typeof path !== "string") return path;
  if (path === "/manage" || path.startsWith("/manage/") || path.startsWith("/admin/")
    || path === "/sessions/run" || /^\/sessions\/[^/]+\/check-in$/.test(path)) return "/manage";
  if (path === "/" || path === "/sessions" || path.startsWith("/sessions/") || path === "/games") return "/sessions";
  if (path.startsWith("/photos/")) return "/photos";
  return path;
}

export function renderLayout({
  headerEl,
  navEl,
  footerEl,
  authenticated,
  roles,
  profile,
  session,
  currentPath = "/",
  supabaseConfigured,
  signInHref = "#/sign-in",
  refreshing = false,
  refreshMessage = "",
  refreshFailed = false,
  onRefreshAccess,
  sessionsEnabled = false,
  photographersEnabled = false,
  previewing = false,
  onEndPreview,
}) {
  const items = visibleNavItems({ authenticated, roles, sessionsEnabled, photographersEnabled });
  const section = navSection(currentPath, sessionsEnabled);
  // With the session screens on, "/" is the list of sessions: the page the Sessions entry opens.
  const here = sessionsEnabled === true && currentPath === "/" ? SESSIONS_NAV_ITEM.path : currentPath;
  const displayName = profile?.displayName
    || profile?.email
    || session?.user?.email
    || "Member";

  // One row: the club's name, the way to the main site, the language switch, and for a visitor
  // the way in. The club's name leads to the app's first page. "Main site", with the club's
  // crest, leads to the public site's home page, in the same tab. (The owner's ask of
  // 2026-12-14: the app's only way to the main site was a line in its footer.) Where the row
  // has no room for the words, the crest alone is left (css/app.css). The switch is put into
  // the element the page names in data-lang-switch-in (i18n/lang.js), and put back each time
  // this row is drawn. What belongs to the account, signing out and refreshing access, is at
  // the foot of the page: it is needed rarely, and the top of every page is for the page.
  mount(headerEl, html`
    <div class="app-header-inner">
      <a class="app-brand" href="#/">CAL<span>BLUE</span> <small>members</small></a>
      <div class="app-header-tools">
        <a class="app-site-link" href="../"><span class="app-site-link-words">Main site</span></a>
        <span class="app-header-lang"></span>
        ${authenticated ? null : html`<a class="app-link app-link-primary" href="${signInHref}">Sign in</a>`}
      </div>
    </div>
    ${!supabaseConfigured
      ? html`<div class="app-banner" role="status">
          Account services are not configured. Public app routes remain available;
          no demo login or private data is provided.
        </div>`
      : null}
    ${previewing
      ? html`<div class="app-banner" role="status" data-preview-banner>
          Preview: the session screens are switched on in this browser only. Members do not see them yet.
          <button class="app-button" type="button" data-preview-end>Turn the preview off</button>
        </div>`
      : null}
  `);
  const endPreview = headerEl.querySelector("[data-preview-end]");
  if (endPreview && onEndPreview) endPreview.addEventListener("click", onEndPreview);

  // A menu of one entry is no menu: a visitor's only page is the list, which the club's name opens.
  const menu = items.length > 1;
  navEl.hidden = !menu;
  mount(navEl, !menu ? null : html`
    <ul class="app-nav-list">
      ${items.map((item) => html`
        <li>
          <a href="${item.href}"${item.path === here ? raw(' aria-current="page"')
            : item.path === section ? raw(' aria-current="true"') : null}>
            ${item.label}
          </a>
        </li>
      `)}
    </ul>
  `);

  // The account's own things. "Refresh my access" is for someone an admin has just given a role:
  // the role is in the account's token, which is otherwise renewed within the hour.
  mount(footerEl, html`
    ${authenticated ? html`<div class="app-account" data-account>
        <p>Signed in as <span class="app-user" translate="no" title="${displayName}">${displayName}</span>
          · <a class="app-account-action" href="#/sign-out">Sign out</a></p>
        <p>Access changed by an admin?
          <button class="app-account-action" type="button" data-refresh-access>Refresh my access</button></p>
        <p data-access-status role="${refreshFailed ? "alert" : "status"}" aria-live="polite">${refreshMessage}</p>
      </div>` : null}
    <p>© CalBlue Soccer Club · <a href="../">Public site</a></p>
  `);
  const refreshButton = footerEl.querySelector("[data-refresh-access]");
  if (refreshButton) {
    refreshButton.disabled = refreshing;
    refreshButton.textContent = refreshing ? "Refreshing access…" : "Refresh my access";
    if (onRefreshAccess) refreshButton.addEventListener("click", onRefreshAccess);
  }
}

export function renderLoading(mainEl, message = "Loading…") {
  mount(mainEl, html`
    <div class="app-loading" role="status" aria-live="polite">
      <span class="app-spinner" aria-hidden="true"></span> ${message}
    </div>
  `);
}

export function renderError(mainEl, message) {
  mount(mainEl, html`
    <div class="app-error" role="alert">
      <strong>Something went wrong.</strong> ${message || "Please try again."}
    </div>
  `);
}

export function renderConnectionStatus(statusEl, { error, busy = false, onRetry } = {}) {
  if (!error && !busy) {
    statusEl.replaceChildren();
    statusEl.hidden = true;
    return;
  }
  statusEl.hidden = false;
  mount(statusEl, error ? html`
    <div class="app-error" role="alert">
      <p>Account services could not be loaded completely. Public app routes are still available.</p>
      <button class="app-button" type="button">Retry connection</button>
    </div>
  ` : html`<p class="app-muted" role="status">Checking your session…</p>`);
  const retry = statusEl.querySelector("button");
  if (retry && onRetry) retry.addEventListener("click", onRetry);
}

export function renderAccessDenied(mainEl, { authenticated, signInHref = "#/sign-in" } = {}) {
  mount(mainEl, html`
    <section class="app-state">
      <p class="app-eyebrow">Access</p>
      <h1>${authenticated ? "You do not have access" : "Sign in required"}</h1>
      <p>
        ${authenticated
          ? "Your current role does not permit this screen."
          : "Sign in to open this members-only screen."}
      </p>
      ${authenticated ? html`<p class="app-muted" data-access-hint>If an admin has just given you access, press "Refresh my access" at the bottom of this page.</p>` : null}
      <p>
        <a class="app-link app-link-primary" href="${authenticated ? "#/" : signInHref}">
          ${authenticated ? "Back to members home" : "Go to sign in"}
        </a>
      </p>
    </section>
  `);
}

export function renderNotFound(mainEl) {
  mount(mainEl, html`
    <section class="app-state">
      <p class="app-eyebrow">404</p>
      <h1>Page not found</h1>
      <p>That route does not exist in the members app.</p>
      <p><a class="app-link app-link-primary" href="#/">Back to members home</a></p>
    </section>
  `);
}
