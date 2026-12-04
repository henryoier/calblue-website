import { html, mount } from "../js/dom.js";

// Manage: everything an admin or a team's organiser does, on one page. For an admin it is the
// menu's fourth entry when the session screens are on (js/layout.js); everyone else who is signed
// in reaches it from the home page. Training, pickup and games are all sessions: they are
// created, run and counted on the same screens.
//
// `admin` marks what only an admin is shown. The first two are also for a team's organisers,
// whose grants live in the database and not in the roles array: every signed-in account is shown
// them, and each screen refuses whoever has no right to it.
export const MANAGE_LINKS = Object.freeze([
  { href: "#/manage/pickup", label: "Manage sessions", about: "Create, change, publish and cancel sessions." },
  { href: "#/sessions/run", label: "Run sessions", about: "Open a session's roster, and finish the session after it is played." },
  { href: "#/admin/attendance", label: "Attendance", about: "Who played, for the dates you choose.", admin: true },
  { href: "#/admin/fees", label: "Fees", about: "What a session costs.", admin: true },
  { href: "#/admin/admins", label: "Admins", about: "Who is an admin, and which league player each member is linked to.", admin: true },
  { href: "#/admin/verify", label: "Verify players", about: "Review player identities for the official leagues.", admin: true },
]);

/** Draws the page into `mainEl`. `roles` is the account's role array, as the session holds it. */
export function manageView(mainEl, { roles = [] } = {}) {
  // Match the exact, typed JWT role array accepted by migration 0003.
  const admin = Array.isArray(roles) && roles.every((role) => typeof role === "string") && roles.includes("admin");
  const links = MANAGE_LINKS.filter((link) => admin || link.admin !== true);
  mount(mainEl, html`
    <section class="app-state app-manage" aria-labelledby="manage-title" data-manage>
      <p class="app-eyebrow">Admins and organisers</p>
      <h1 id="manage-title">Manage</h1>
      <p>Training, pickup and games are all sessions. They are created, run and counted in the same places.</p>
      <ul class="app-manage-list">
        ${links.map((link) => html`<li><a href="${link.href}">${link.label}</a><span>${link.about}</span></li>`)}
      </ul>
      ${admin ? null : html`<p class="app-muted" data-manage-note>These pages are for admins and team organisers. If you are neither, there is nothing on them for you to change.</p>`}
    </section>
  `);
}
