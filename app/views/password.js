// My identity: setting a password for the account that is signed in. An account that has only ever
// used the email link has none; this sets its first, and replaces an old one.
import { html, mount } from "../js/dom.js";

const PROBLEMS = {
  password_weak: "Use a password of 8 to 72 characters.",
  password_refused: "That password was refused as too weak. Choose a longer or less common one.",
  password_same: "That is the password this account has now.",
  sign_in_again: "Sign out, sign in again, and then set the password.",
  rate_limited: "Too many attempts. Wait at least one minute, then try again.",
  auth_busy: "Another sign-in request is still finishing. Wait a moment, then try again.",
};
const OTHER_PROBLEM = "The password could not be saved. Check your connection and try again.";

/**
 * Draws into `root`. `setPassword(password)` saves it and rejects with an error whose `code` names
 * the problem. `email` is the account's address: it stands in a hidden field so that a password
 * manager files the password under it. Returns { dispose() }.
 */
export function passwordBlock(root, { setPassword, email = "", isCurrent = () => true } = {}) {
  if (typeof setPassword !== "function") { mount(root, html``); return { dispose() {} }; }
  mount(root, html`<section class="app-state app-password" aria-labelledby="account-password-title">
    <h2 id="account-password-title">Password</h2>
    <p>Set a password to sign in without waiting for an email. A new password replaces the one you had.</p>
    <form data-password-form novalidate autocomplete="off" aria-busy="false">
      ${email ? html`<input type="email" name="username" autocomplete="username" value="${email}" readonly hidden>` : null}
      <div class="app-sessions-field"><label for="account-password">New password</label>
        <input id="account-password" name="password" type="password" autocomplete="new-password" autocapitalize="none"
          spellcheck="false" maxlength="200" aria-describedby="account-password-help"></div>
      <p id="account-password-help" class="app-muted">8 characters or more.</p>
      <button type="submit" class="app-button" data-password-save>Save password</button>
      <p data-password-status role="status" aria-live="polite" tabindex="-1"></p>
      <p data-password-error class="app-error" role="alert" tabindex="-1" hidden></p>
    </form>
  </section>`);
  const form = root.querySelector("[data-password-form]");
  const input = form.querySelector('input[name="password"]');
  const button = form.querySelector("[data-password-save]");
  const status = form.querySelector("[data-password-status]");
  const failure = form.querySelector("[data-password-error]");
  let busy = false;
  let disposed = false;
  const current = () => !disposed && isCurrent();

  async function submit(event) {
    event.preventDefault();
    if (!current() || busy) return;
    failure.hidden = true;
    failure.textContent = "";
    status.classList.remove("app-success");
    status.textContent = "Saving the password...";
    busy = true;
    form.setAttribute("aria-busy", "true");
    button.disabled = true;
    // The password is read once and handed on. It is cleared from the page whatever the answer.
    const typed = input.value;
    try {
      const result = await setPassword(typed);
      if (!current()) return;
      if (result?.error) throw result.error;
      input.value = "";
      status.textContent = "Password saved. Next time, sign in with your email address and this password.";
      status.classList.add("app-success");
      status.focus();
    } catch (error) {
      if (!current()) return;
      input.value = "";
      status.textContent = "";
      failure.textContent = PROBLEMS[error?.code] || OTHER_PROBLEM;
      failure.hidden = false;
      failure.focus();
    } finally {
      busy = false;
      if (current()) { form.setAttribute("aria-busy", "false"); button.disabled = false; }
    }
  }

  form.addEventListener("submit", submit);
  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      form.removeEventListener("submit", submit);
      input.value = "";
      input.disabled = true;
      button.disabled = true;
    },
  };
}
