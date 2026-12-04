import { html, mount } from "../js/dom.js";

// A page whose screen does not exist yet. With `issue` (pages only admins reach) it names the
// issue that will build it. Without one it shows the description alone: what a member reads.
export function placeholderView(mainEl, { eyebrow, title, description, issue }) {
  mount(mainEl, html`
    <section class="app-state">
      <p class="app-eyebrow">${eyebrow}</p>
      <h1>${title}</h1>
      <p>${description}</p>
      ${issue === undefined ? null
        : html`<p class="app-muted">Not available yet. This is a placeholder for issue #${issue}; it does not read or change these records.</p>`}
    </section>
  `);
}
