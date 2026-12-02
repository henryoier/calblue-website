import { html, mount } from "../js/dom.js";

// `sessionsEnabled`: the session screens are on (for everyone, or in this browser's preview).
// Without it the page is word for word what it was before those screens existed.
export function homeView(mainEl, { profile, roles, authenticated, session, sessionsEnabled = false }) {
  const displayName = profile?.displayName || profile?.email || session?.user?.email || "Member";
  if (sessionsEnabled === true) {
    const admin = authenticated && roles.includes("admin");
    mount(mainEl, html`
      <section class="app-home">
        <p class="app-eyebrow">CalBlue members</p>
        <h1>Members home</h1>
        <p>Sign up for training, pickup and games, and see who is coming.</p>
        <p><a class="app-link app-link-primary" href="#/sessions" data-home-sessions>See the sessions</a></p>
        ${authenticated
          ? html`<p data-home-account>Signed in as <strong>${displayName}</strong>.${roles.length ? ` Roles: ${roles.join(", ")}.` : ""}</p>`
          : html`<p data-home-sign-in><a href="#/sign-in">Sign in with an email link</a> to sign up with one tap; no password is needed.
              You can also add your name to a session without an account.</p>`}
        ${authenticated && profile?.isEmpty
          ? html`<p>Your account is ready. It does not have a display name yet, so we use your email for now.
              Create or edit your player details in My identity. Your player name is separate from your sign-in account name.</p>` : null}
        <ul class="app-home-links">
          <li><a href="#/sessions">Sessions</a>: training, pickup and games</li>
          ${authenticated ? html`<li><a href="#/identity">My identity</a>: your player details</li>` : null}
          ${authenticated ? html`<li><a href="#/manage/pickup">Manage sessions</a>: create and publish sessions, for administrators and team organisers</li>` : null}
          ${admin ? html`<li><a href="#/sessions/run">Run sessions</a>: check-in and finishing</li>` : null}
          ${admin ? html`<li><a href="#/admin/verify">Verify players</a>: review pending identities and search decisions</li>` : null}
        </ul>
      </section>
    `);
    return;
  }
  mount(mainEl, html`
    <section class="app-home">
      <p class="app-eyebrow">Team operations</p>
      <h1>Members home</h1>
      <p>The foundation for CalBlue identities, registrations, check-in, and billing.</p>
      <p>Email sign-in and player identities are ready. Registration, check-in, and billing are still being built.</p>
      ${authenticated
        ? html`<p>Signed in as <strong>${displayName}</strong>. Roles: ${roles.join(", ") || "none assigned"}.</p>`
        : html`<p><a class="app-link app-link-primary" href="#/sign-in">Sign in with an email link</a> — no password needed.</p>`}
      ${authenticated && profile?.isEmpty
        ? html`<p>Your account is ready. It does not have a display name yet, so we use your email for now.
            Create or edit your player details in My identity. Your player name is separate from your sign-in account name.</p>` : null}
      <ul class="app-home-links">
        <li><a href="#/games">Games</a> — placeholder for issue #34</li>
        ${authenticated ? html`<li><a href="#/identity">My identity</a> — your player details and guardian-managed identities</li>` : null}
        ${authenticated ? html`<li><a href="#/manage/pickup">Manage pickup</a> — create and manage games with administrator or team-organizer access</li>` : null}
        ${authenticated && roles.includes("admin") ? html`<li><a href="#/admin/verify">Verify players</a> — review pending identities and search decisions</li>` : null}
      </ul>
    </section>
  `);
}
