import { html, mount } from "../js/dom.js";
import { sessionId } from "../js/sessions.js";

const REQUEST_FAILED = "We could not request a sign-in link. Check your connection, wait at least one minute, and try again. If it still does not work, contact a CalBlue administrator.";
const LINK_REQUESTED = "If this email address can receive a sign-in link, it will arrive shortly. Check your inbox and spam folder. Wait at least one minute before requesting another link.";
const LINK_REQUESTED_WITH_CODE = `${LINK_REQUESTED} The email also carries a code: you can type it on the Email code tab instead of opening the link.`;
// The name on each way's tab.
const TAB_NAMES = { password: "Password", link: "Email link", code: "Email code" };
const CALLBACK_FAILED = "That sign-in link could not be used. It may have expired, already been used, or been opened in a different browser. Request a new link below and open it in this browser.";
// The link of the newer emails is used by pressing a button on this page, in any browser.
const LINK_FAILED = "That sign-in link has been used already or has expired. A link and its code work once, for one hour. Ask for a new email.";

// The app validates returnTo before passing it here. Keep the rendering boundary
// fragment-only as well: escaping an attribute does not make an arbitrary URL safe.
function continueHref(returnTo) {
  return typeof returnTo === "string" && /^#\/(?!\/)/.test(returnTo) && !/[\u0000-\u001f\u007f\\]/.test(returnTo)
    ? returnTo
    : "#/";
}

// Provider messages may include account details or untrusted text. Only recognized
// error codes can select code-owned guidance; never render an error's message.
function requestErrorMessage(error) {
  switch (error?.code) {
    case "invalid_email":
      return "Enter a valid email address, then request a new sign-in link.";
    case "storage_unavailable":
      return "Allow browser storage for this website, then reload the page and request a new sign-in link.";
    case "unsupported_origin":
      return "Sign-in is not available at this website address. Open the official CalBlue members app or contact a CalBlue administrator for the correct link.";
    case "rate_limited":
      return "Please wait at least one minute before requesting another sign-in link. If you already requested one, check your inbox and spam folder.";
    case "auth_busy":
      return "Another sign-in request is still finishing. Wait at least one minute, then try again.";
    default:
      return REQUEST_FAILED;
  }
}

function codeErrorMessage(error) {
  switch (error?.code) {
    case "invalid_email":
      return "Enter the email address the code was sent to.";
    case "invalid_code":
      return "Enter the code from the email. It has digits only.";
    case "rate_limited":
      return "Too many attempts. Wait at least one minute, then request a new email and use its code.";
    case "auth_busy":
      return "Another sign-in request is still finishing. Wait a moment, then try again.";
    default:
      return "That code did not work. Check it against the newest email for this address. A code works once, and signing in with the link in the same email uses it up. If that happened, ask for a new email and type its code.";
  }
}

// Pressing the button on the page the email's link opens.
function confirmErrorMessage(error) {
  switch (error?.code) {
    case "link_failed":
      return LINK_FAILED;
    case "rate_limited":
      return "Too many attempts. Wait at least one minute, then press the button again.";
    case "auth_busy":
      return "Another sign-in request is still finishing. Wait a moment, then try again.";
    default:
      return "Sign-in could not be completed. Check your connection and press the button again.";
  }
}

// Asking for the email from the Email code tab: the same request as the link's, in that tab's words.
const CODE_REQUESTED = "If this email address can receive a sign-in email, it will arrive shortly. Check your inbox and spam folder, then type its code here. Wait at least one minute before asking for another email.";
function codeSendErrorMessage(error) {
  switch (error?.code) {
    case "invalid_email":
      return "Enter a valid email address.";
    case "rate_limited":
      return "Please wait at least one minute before asking for another email. If you already asked for one, check your inbox and spam folder.";
    case "storage_unavailable":
    case "unsupported_origin":
    case "auth_busy":
      return requestErrorMessage(error);
    default:
      return "The email could not be sent. Check your connection, wait at least one minute, and try again. If it still does not work, contact a CalBlue administrator.";
  }
}

// `creating` is true when the form was making a new account; `withCode` when the code form is on the page.
function passwordErrorMessage(error, creating, withCode) {
  switch (error?.code) {
    case "invalid_email":
      return "Enter a valid email address.";
    case "password_missing":
      return "Enter your password.";
    case "password_failed":
      return "The email or password is not right. If this account has no password yet, sign in from the Email link tab, then set one in My identity.";
    case "email_not_confirmed":
      return withCode
        ? "This email address is not confirmed yet. Open the link in the email that was sent to it, or type that email's code on the Email code tab."
        : "This email address is not confirmed yet. Open the link in the email that was sent to it.";
    case "password_weak":
      return "Use a password of 8 to 72 characters.";
    case "password_refused":
      return "That password was refused as too weak. Choose a longer or less common one.";
    case "account_exists":
      return "This email address has an account already. Sign in instead.";
    case "sign_up_closed":
      return "New accounts cannot be created right now. Contact a CalBlue administrator.";
    case "rate_limited":
      return "Too many attempts. Wait at least one minute, then try again.";
    case "auth_busy":
      return "Another sign-in request is still finishing. Wait a moment, then try again.";
    case "storage_unavailable":
      return "Allow browser storage for this website, then reload the page and try again.";
    case "unsupported_origin":
      return "New accounts cannot be created at this website address. Open the official CalBlue members app, or contact a CalBlue administrator for the correct link.";
    default:
      return creating ? "The account could not be created. Check your connection and try again."
        : "Sign-in could not be completed. Check your connection and try again.";
  }
}

function callbackErrorMessage(error, authenticated) {
  if (error?.code === "storage_unavailable" || error?.code === "unsupported_origin") {
    return requestErrorMessage(error) + (authenticated ? " Your existing account is still signed in." : "");
  }
  if (error?.code === "link_failed" && !authenticated) return LINK_FAILED;
  return authenticated
    ? "That sign-in link could not be used. Your existing account is still signed in. Continue with that account, or sign out before requesting a new link for a different account."
    : CALLBACK_FAILED;
}

export function signInView(mainEl, {
  authenticated = false,
  signedOut = false,
  returnTo = "#/",
  callbackError = "",
  available = true,
  requestLink,
  verifyCode = null,
  signInWithPassword = null,
  createAccount = null,
  linkWaiting = false,
  confirmLink = null,
  dismissLink = null,
  firstTab = "",
  context = {},
} = {}) {
  let disposed = false;
  const routeIsCurrent = () => !disposed && !context?.signal?.aborted &&
    (typeof context?.isCurrent !== "function" || context.isCurrent());
  if (!routeIsCurrent()) return () => {};

  const canRequest = available === true && typeof requestLink === "function";
  // Offered only when the app is told the emails carry a code (SIGN_IN_CODE_ENABLED).
  const canVerify = available === true && typeof verifyCode === "function";
  // With passwords, new accounts and codes all on, which is how the app ships, the ordinary page
  // has two tabs, Sign in and Register (accountPage, below). Every other combination keeps the
  // page it had.
  const twoTabs = canRequest && canVerify && typeof signInWithPassword === "function" && typeof createAccount === "function";

  // A sign-in email's link was opened here (js/auth.js, completeLink). One button finishes the
  // sign-in, and nothing is used up until it is pressed: the page shows that button and no form.
  if (!authenticated && linkWaiting === true && typeof confirmLink === "function") {
    const canConfirm = available === true;
    const canLeave = typeof dismissLink === "function";
    mount(mainEl, html`
      <section class="app-state app-sign-in" aria-labelledby="app-sign-in-title" data-sign-in-confirm>
        <p class="app-eyebrow">Account access</p>
        <h1 id="app-sign-in-title">Sign in</h1>
        <div class="app-sign-in-confirm" role="group" aria-labelledby="app-sign-in-confirm-title">
          <h2 id="app-sign-in-confirm-title">Finish signing in</h2>
          <p>You opened the link from a CalBlue sign-in email. Press the button to sign in in this browser.</p>
          ${!canConfirm ? html`<p class="app-error" role="status">Sign-in is temporarily unavailable on this page. Wait a moment, then open the link in the email again.</p>` : null}
          <div class="app-sign-in-actions">
            <button class="app-button app-sign-in-confirm-submit" type="button">Sign in here</button>
            ${canLeave ? html`<button class="app-button app-sign-in-confirm-dismiss" type="button">Sign in another way</button>` : null}
          </div>
          <p class="app-sign-in-confirm-status" role="status" aria-live="polite" aria-atomic="true" tabindex="-1"></p>
          <p class="app-error app-sign-in-confirm-error" role="alert" tabindex="-1" hidden></p>
        </div>
        <div class="app-sign-in-guidance">
          <h2>Asked for the email in WeChat or another app?</h2>
          ${twoTabs
            ? html`<p>The button signs in this browser, not that app. To be signed in there, go back to it and type the code from the same email on its sign-in page.</p>`
            : canVerify
              ? html`<p>The button signs in this browser, not that app. To be signed in there, go back to it and type the code from the same email on the Email code tab.</p>`
              : html`<p>The button signs in this browser, not that app.</p>`}
          <p>The link and the code in an email are one key: once one of them is used, the other stops working.</p>
        </div>
      </section>
    `);
    const section = mainEl.querySelector(".app-sign-in");
    const submit = section.querySelector(".app-sign-in-confirm-submit");
    const dismiss = section.querySelector(".app-sign-in-confirm-dismiss");
    const status = section.querySelector(".app-sign-in-confirm-status");
    const problem = section.querySelector(".app-sign-in-confirm-error");
    const isCurrent = () => routeIsCurrent() && mainEl.contains(section);
    let busy = false;
    // The link was refused or has signed in: either way the button has nothing more to do.
    let finished = false;
    submit.disabled = !canConfirm;

    async function press() {
      if (!isCurrent() || busy || finished || !canConfirm) return;
      busy = true;
      problem.hidden = true;
      problem.textContent = "";
      status.textContent = "Signing in...";
      submit.disabled = true;
      if (dismiss) dismiss.disabled = true;
      try {
        const result = await confirmLink();
        if (!isCurrent()) return;
        if (result?.error) throw result.error;
        finished = true;
        // The app shows the signed-in page next; this line is for the moment in between.
        status.textContent = "Signed in.";
      } catch (error) {
        if (!isCurrent()) return;
        finished = error?.code === "link_failed";
        status.textContent = "";
        problem.textContent = confirmErrorMessage(error);
        problem.hidden = false;
        problem.focus();
      } finally {
        busy = false;
        if (isCurrent()) {
          submit.disabled = finished || !canConfirm;
          if (dismiss) dismiss.disabled = false;
        }
      }
    }

    function leave() {
      if (!isCurrent() || busy) return;
      dismissLink();
    }

    function cleanupConfirm() {
      if (disposed) return;
      disposed = true;
      submit.removeEventListener("click", press);
      dismiss?.removeEventListener("click", leave);
      context?.signal?.removeEventListener("abort", cleanupConfirm);
      submit.disabled = true;
      if (dismiss) dismiss.disabled = true;
    }

    submit.addEventListener("click", press);
    dismiss?.addEventListener("click", leave);
    context?.signal?.addEventListener("abort", cleanupConfirm, { once: true });
    return cleanupConfirm;
  }
  // Offered only when the app is told passwords are on (PASSWORD_SIGN_IN_ENABLED).
  const canPassword = available === true && typeof signInWithPassword === "function";
  const canCreate = canPassword && typeof createAccount === "function";
  if (!authenticated && twoTabs) {
    return accountPage(mainEl, { signedOut, callbackError, firstTab, returnTo, requestLink, verifyCode, signInWithPassword, createAccount,
      routeIsCurrent, context, dispose: () => { disposed = true; } });
  }
  // One tab for each way to sign in, so the page shows one form at a time. With the email link
  // alone there is nothing to choose, and the page has no tabs.
  const ways = [canPassword ? "password" : "", "link", canVerify ? "code" : ""].filter(Boolean);
  const tabbed = ways.length > 1;
  // A link that could not be used is answered where a new one is asked for.
  const firstWay = tabbed && callbackError ? "link" : ways[0];
  const passwordPart = canPassword ? html`
    <form class="app-sign-in-form app-sign-in-password" aria-labelledby="app-sign-in-password-title" aria-busy="false" novalidate>
      <h2 id="app-sign-in-password-title">Sign in with your password</h2>
      <label for="app-sign-in-password-email">Email address</label>
      <input id="app-sign-in-password-email" name="email" type="email" autocomplete="username"
        inputmode="email" autocapitalize="none" spellcheck="false" maxlength="254">
      <label for="app-sign-in-password">Password</label>
      <input id="app-sign-in-password" name="password" type="password" autocomplete="current-password"
        autocapitalize="none" spellcheck="false" maxlength="200" aria-describedby="app-sign-in-password-help">
      <p id="app-sign-in-password-help" class="app-muted app-sign-in-help" hidden>Use 8 characters or more.</p>
      <div class="app-sign-in-actions">
        <button class="app-button app-sign-in-password-submit" type="submit">Sign in</button>
        ${canCreate ? html`<button class="app-button app-sign-in-password-mode" type="button">Create an account instead</button>` : null}
      </div>
      <p class="app-sign-in-password-status" role="status" aria-live="polite" aria-atomic="true" tabindex="-1"></p>
      <p class="app-error app-sign-in-password-error" role="alert" tabindex="-1" hidden></p>
      <p class="app-muted app-sign-in-password-forgot">No password yet, or forgot it? Sign in from the Email link tab, then set a password in My identity.</p>
    </form>
  ` : null;
  const linkPart = html`
    ${tabbed ? html`<h2 id="app-sign-in-link-title">Sign in with an email link</h2>` : null}
    <p>Enter your email address to receive a secure sign-in link. No password is needed.</p>
    ${!canRequest ? html`<p class="app-error" role="status">Sign-in is temporarily unavailable on this page. Reload the page to try again, or contact a CalBlue administrator.</p>` : null}
    <form class="app-sign-in-form" aria-labelledby="${tabbed ? "app-sign-in-link-title" : "app-sign-in-title"}" aria-busy="false">
      <label for="app-sign-in-email">Email address</label>
      <input id="app-sign-in-email" name="email" type="email" required autocomplete="email"
        inputmode="email" autocapitalize="none" spellcheck="false" maxlength="254"
        aria-describedby="app-sign-in-email-help app-sign-in-guidance">
      <p id="app-sign-in-email-help" class="app-muted app-sign-in-help">Use an email address you can open on this device.</p>
      <div class="app-sign-in-actions">
        <button class="app-button app-sign-in-submit" type="submit">Send sign-in link</button>
        <button class="app-button app-sign-in-retry" type="button" hidden>Request another link</button>
      </div>
      <p class="app-sign-in-status" role="status" aria-live="polite" aria-atomic="true" tabindex="-1"></p>
      <p class="app-error app-sign-in-error" role="alert" tabindex="-1" hidden></p>
    </form>
    <div id="app-sign-in-guidance" class="app-sign-in-guidance">
      <h2>Where the link signs you in</h2>
      ${canVerify
        ? html`<p>The link opens a page with one button, and signs in the browser it opens in. If that is not this one, for example because you are inside WeChat, type the code from the same email on the Email code tab instead: that signs in here.</p>`
        : html`<p>The link opens a page with one button, and signs in the browser it opens in.</p>`}
      <p>Use only the latest email. Its link works once and expires after an hour. If it no longer works, wait at least one minute and request a new one.</p>
      <p>On a shared device, sign out when you are finished.</p>
    </div>
  `;
  const codePart = canVerify ? html`
    <form class="app-sign-in-form app-sign-in-code" aria-labelledby="app-sign-in-code-title" aria-busy="false" novalidate>
      <h2 id="app-sign-in-code-title">Type the code from the email</h2>
      <p>Enter your email address and press Send me the code. The email that arrives carries a code as well as a link. Type the code here and you are signed in on this page. The code and the link are one key: once one of them is used, the other stops working.</p>
      <label for="app-sign-in-code-email">Email address</label>
      <input id="app-sign-in-code-email" name="email" type="email" autocomplete="email"
        inputmode="email" autocapitalize="none" spellcheck="false" maxlength="254">
      <div class="app-sign-in-actions">
        <button class="app-button app-sign-in-code-send" type="button">Send me the code</button>
      </div>
      <p class="app-sign-in-code-send-status" role="status" aria-live="polite" aria-atomic="true"></p>
      <p class="app-error app-sign-in-code-send-error" role="alert" tabindex="-1" hidden></p>
      <label for="app-sign-in-code">Code from the email</label>
      <input id="app-sign-in-code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code"
        maxlength="12" spellcheck="false">
      <div class="app-sign-in-actions">
        <button class="app-button app-sign-in-code-submit" type="submit">Sign in with the code</button>
      </div>
      <p class="app-sign-in-code-status" role="status" aria-live="polite" aria-atomic="true" tabindex="-1"></p>
      <p class="app-error app-sign-in-code-error" role="alert" tabindex="-1" hidden></p>
    </form>
  ` : null;
  const parts = { password: passwordPart, link: linkPart, code: codePart };
  mount(mainEl, html`
    <section class="app-state app-sign-in" aria-labelledby="app-sign-in-title">
      <p class="app-eyebrow">Account access</p>
      <h1 id="app-sign-in-title">Sign in</h1>
      ${signedOut && !authenticated ? html`<p class="app-success" role="status">You have been signed out on this device.</p>` : null}
      ${callbackError ? html`
        <div class="app-error" role="alert">
          <p>${callbackErrorMessage(callbackError, authenticated)}</p>
          ${authenticated ? html`<p><a href="#/sign-out">Sign out before using a different account</a>.</p>` : null}
        </div>
      ` : null}
      ${authenticated
        ? html`<p>You are already signed in.</p>
          ${linkWaiting === true ? html`<p class="app-muted" data-sign-in-link-unused>The link you opened was not used. To sign in with it as a different account, sign out first, then open the link again.</p>` : null}
          <a class="app-link-primary" href="${continueHref(returnTo)}">Continue to the members app</a>`
        : tabbed ? html`
          <div class="app-sign-in-tabs" role="tablist" aria-label="Ways to sign in">
            ${ways.map((way) => html`<button class="app-sign-in-tab" type="button" role="tab" id="app-sign-in-tab-${way}"
              data-sign-in-tab="${way}" aria-controls="app-sign-in-panel-${way}" aria-selected="false" tabindex="-1">${TAB_NAMES[way]}</button>`)}
          </div>
          ${ways.map((way) => html`<div class="app-sign-in-panel" role="tabpanel" id="app-sign-in-panel-${way}"
            data-sign-in-panel="${way}" aria-labelledby="app-sign-in-tab-${way}">${parts[way]}</div>`)}
        ` : linkPart}
    </section>
  `);

  if (authenticated) return () => { disposed = true; };

  const section = mainEl.querySelector(".app-sign-in");
  // The form that asks for a link: the one that is neither the password form nor the code form.
  const form = section.querySelector("form:not(.app-sign-in-password):not(.app-sign-in-code)");
  const emailInput = form.querySelector("input");
  const submitButton = form.querySelector(".app-sign-in-submit");
  const retryButton = form.querySelector(".app-sign-in-retry");
  const status = form.querySelector(".app-sign-in-status");
  const errorMessage = form.querySelector(".app-sign-in-error");
  const isCurrent = () => routeIsCurrent() && mainEl.contains(section);
  const tabList = section.querySelector(".app-sign-in-tabs");
  const tabs = tabList ? [...tabList.querySelectorAll('[role="tab"]')] : [];

  // Shows one way's form and hides the others. `focus` moves the keyboard to the tab, for the arrow keys.
  function showWay(way, focus = false) {
    for (const tab of tabs) {
      const chosen = tab.dataset.signInTab === way;
      tab.setAttribute("aria-selected", String(chosen));
      tab.tabIndex = chosen ? 0 : -1;
      section.querySelector(`[data-sign-in-panel="${tab.dataset.signInTab}"]`).hidden = !chosen;
      if (chosen && focus) tab.focus();
    }
  }

  function chooseTab(event) {
    const tab = event.target.closest?.('[role="tab"]');
    if (!tab || !isCurrent()) return;
    showWay(tab.dataset.signInTab);
  }

  // Left and right move along the tabs and wrap around; Home and End go to the first and the last.
  function moveTab(event) {
    const at = tabs.indexOf(event.target.closest?.('[role="tab"]'));
    if (at < 0 || !isCurrent()) return;
    const to = { ArrowRight: (at + 1) % tabs.length, ArrowLeft: (at + tabs.length - 1) % tabs.length,
      Home: 0, End: tabs.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    showWay(tabs[to].dataset.signInTab, true);
  }

  if (tabList) showWay(firstWay);
  let busy = false;
  let sent = false;
  emailInput.disabled = !canRequest;
  submitButton.disabled = !canRequest;

  function setBusy(value) {
    busy = value;
    form.setAttribute("aria-busy", String(value));
    emailInput.readOnly = value || sent;
    submitButton.disabled = !canRequest || value || sent;
    submitButton.textContent = value ? "Sending sign-in link..." : sent ? "Link requested" : "Send sign-in link";
  }

  async function submit(event) {
    event.preventDefault();
    if (!isCurrent() || !canRequest || busy || sent) return;
    emailInput.value = emailInput.value.trim();
    if (!form.reportValidity()) return;

    errorMessage.hidden = true;
    errorMessage.textContent = "";
    status.classList.remove("app-success");
    status.textContent = "Requesting your sign-in link...";
    setBusy(true);
    try {
      const result = await requestLink(emailInput.value);
      if (!isCurrent()) return;
      if (result?.error) throw result.error;
      sent = true;
      // The code form is for the same address.
      if (codeEmail && !codeEmail.value) codeEmail.value = emailInput.value;
      status.textContent = canVerify ? LINK_REQUESTED_WITH_CODE : LINK_REQUESTED;
      status.classList.add("app-success");
      retryButton.hidden = false;
      setBusy(false);
      status.focus();
    } catch (error) {
      if (!isCurrent()) return;
      status.textContent = "";
      errorMessage.textContent = requestErrorMessage(error);
      errorMessage.hidden = false;
      setBusy(false);
      errorMessage.focus();
    }
  }

  function retry() {
    if (!isCurrent() || busy || !sent || !canRequest) return;
    sent = false;
    retryButton.hidden = true;
    status.textContent = "";
    status.classList.remove("app-success");
    setBusy(false);
    emailInput.focus();
  }

  const codeForm = section.querySelector(".app-sign-in-code");
  const codeEmail = codeForm?.querySelector('input[name="email"]') || null;
  const codeInput = codeForm?.querySelector('input[name="code"]') || null;
  const codeButton = codeForm?.querySelector(".app-sign-in-code-submit") || null;
  const codeStatus = codeForm?.querySelector(".app-sign-in-code-status") || null;
  const codeError = codeForm?.querySelector(".app-sign-in-code-error") || null;
  let verifying = false;

  async function submitCode(event) {
    event.preventDefault();
    if (!isCurrent() || !canVerify || verifying) return;
    codeEmail.value = codeEmail.value.trim();
    codeError.hidden = true;
    codeError.textContent = "";
    codeStatus.textContent = "Checking the code...";
    verifying = true;
    codeForm.setAttribute("aria-busy", "true");
    codeButton.disabled = true;
    try {
      const result = await verifyCode(codeEmail.value, codeInput.value);
      if (!isCurrent()) return;
      if (result?.error) throw result.error;
      // The app shows the signed-in page next; this line is for the moment in between.
      codeStatus.textContent = "Signed in.";
      codeInput.value = "";
    } catch (error) {
      if (!isCurrent()) return;
      codeStatus.textContent = "";
      codeError.textContent = codeErrorMessage(error);
      codeError.hidden = false;
      codeError.focus();
    } finally {
      verifying = false;
      if (isCurrent()) { codeForm.setAttribute("aria-busy", "false"); codeButton.disabled = false; }
    }
  }

  const codeSend = codeForm?.querySelector(".app-sign-in-code-send") || null;
  const codeSendStatus = codeForm?.querySelector(".app-sign-in-code-send-status") || null;
  const codeSendError = codeForm?.querySelector(".app-sign-in-code-send-error") || null;
  let sendingCode = false;
  if (codeSend) codeSend.disabled = !canRequest;

  // The email that carries the code is the one the Email link tab asks for: the same request, made from this tab.
  async function sendCode() {
    if (!isCurrent() || !canRequest || sendingCode) return;
    codeEmail.value = codeEmail.value.trim();
    codeSendError.hidden = true;
    codeSendError.textContent = "";
    codeSendStatus.classList.remove("app-success");
    if (!codeEmail.value) {
      codeSendStatus.textContent = "";
      codeSendError.textContent = codeSendErrorMessage({ code: "invalid_email" });
      codeSendError.hidden = false;
      codeEmail.focus();
      return;
    }
    codeSendStatus.textContent = "Sending the email...";
    sendingCode = true;
    codeSend.disabled = true;
    try {
      const result = await requestLink(codeEmail.value);
      if (!isCurrent()) return;
      if (result?.error) throw result.error;
      codeSendStatus.textContent = CODE_REQUESTED;
      codeSendStatus.classList.add("app-success");
      codeSend.textContent = "Send the code again";
      // The code is what is typed next.
      codeInput.focus();
    } catch (error) {
      if (!isCurrent()) return;
      codeSendStatus.textContent = "";
      codeSendError.textContent = codeSendErrorMessage(error);
      codeSendError.hidden = false;
      codeSendError.focus();
    } finally {
      sendingCode = false;
      if (isCurrent()) codeSend.disabled = !canRequest;
    }
  }

  // Enter in the email field asks for the email. It does not check a code that is not typed yet;
  // with a code typed, Enter is left to sign in.
  function sendCodeOnEnter(event) {
    if (event.key !== "Enter" || codeSend.disabled || codeInput.value.trim()) return;
    event.preventDefault();
    sendCode();
  }

  const passwordForm = section.querySelector(".app-sign-in-password");
  const passwordParts = passwordForm ? {
    title: passwordForm.querySelector("h2"), email: passwordForm.querySelector('input[name="email"]'),
    password: passwordForm.querySelector('input[name="password"]'), help: passwordForm.querySelector(".app-sign-in-help"),
    submit: passwordForm.querySelector(".app-sign-in-password-submit"), mode: passwordForm.querySelector(".app-sign-in-password-mode"),
    status: passwordForm.querySelector(".app-sign-in-password-status"), error: passwordForm.querySelector(".app-sign-in-password-error"),
    forgot: passwordForm.querySelector(".app-sign-in-password-forgot") } : null;
  let creating = false;
  let passwordBusy = false;

  // One form, two uses: signing in, or making a new account with a password.
  function passwordMode(next) {
    creating = next;
    const parts = passwordParts;
    parts.title.textContent = creating ? "Create an account" : "Sign in with your password";
    parts.submit.textContent = creating ? "Create account" : "Sign in";
    if (parts.mode) parts.mode.textContent = creating ? "I have an account: sign in" : "Create an account instead";
    parts.password.setAttribute("autocomplete", creating ? "new-password" : "current-password");
    parts.help.hidden = !creating;
    parts.forgot.hidden = creating;
    parts.status.textContent = "";
    parts.status.classList.remove("app-success");
    parts.error.textContent = "";
    parts.error.hidden = true;
  }

  async function submitPassword(event) {
    event.preventDefault();
    if (!isCurrent() || !canPassword || passwordBusy) return;
    const parts = passwordParts;
    const making = creating;
    parts.email.value = parts.email.value.trim();
    parts.error.hidden = true;
    parts.error.textContent = "";
    parts.status.classList.remove("app-success");
    parts.status.textContent = making ? "Creating your account..." : "Signing in...";
    passwordBusy = true;
    passwordForm.setAttribute("aria-busy", "true");
    parts.submit.disabled = true;
    if (parts.mode) parts.mode.disabled = true;
    // The password is read once and handed on. It is cleared from the page whatever the answer.
    const typed = parts.password.value;
    try {
      const result = await (making ? createAccount : signInWithPassword)(parts.email.value, typed);
      if (!isCurrent()) return;
      if (result?.error) throw result.error;
      parts.password.value = "";
      if (result?.signedIn) {
        // The app shows the signed-in page next; this line is for the moment in between.
        parts.status.textContent = "Signed in.";
      } else {
        // (Where the emails carry a code, this page is the one with two tabs, and the code is
        // typed under the form that made the account: accountPage, below.)
        parts.status.textContent = "Almost done. If this address can have a new account, an email is on its way to it. Open its link to finish. If you already have an account, sign in instead.";
        parts.status.classList.add("app-success");
        parts.status.focus();
      }
    } catch (error) {
      if (!isCurrent()) return;
      parts.password.value = "";
      parts.status.textContent = "";
      parts.error.textContent = passwordErrorMessage(error, making, canVerify);
      parts.error.hidden = false;
      parts.error.focus();
    } finally {
      passwordBusy = false;
      if (isCurrent()) {
        passwordForm.setAttribute("aria-busy", "false");
        parts.submit.disabled = false;
        if (parts.mode) parts.mode.disabled = false;
      }
    }
  }

  function togglePasswordMode() {
    if (!isCurrent() || passwordBusy || !canCreate) return;
    passwordMode(!creating);
    passwordParts.password.value = "";
    passwordParts.password.focus();
  }

  function cleanup() {
    if (disposed) return;
    disposed = true;
    if (passwordForm) {
      passwordForm.removeEventListener("submit", submitPassword);
      passwordParts.mode?.removeEventListener("click", togglePasswordMode);
      passwordParts.password.value = "";
      for (const control of [passwordParts.email, passwordParts.password, passwordParts.submit, passwordParts.mode]) {
        if (control) control.disabled = true;
      }
    }
    if (codeForm) {
      codeForm.removeEventListener("submit", submitCode);
      codeSend.removeEventListener("click", sendCode);
      codeEmail.removeEventListener("keydown", sendCodeOnEnter);
      codeEmail.disabled = true; codeInput.disabled = true; codeButton.disabled = true; codeSend.disabled = true;
    }
    if (tabList) {
      tabList.removeEventListener("click", chooseTab);
      tabList.removeEventListener("keydown", moveTab);
      for (const tab of tabs) tab.disabled = true;
    }
    form.removeEventListener("submit", submit);
    retryButton.removeEventListener("click", retry);
    context?.signal?.removeEventListener("abort", cleanup);
    // Disable this form's own controls before its route is replaced. With its
    // listeners removed it must not fall back to a native email-bearing submit.
    emailInput.disabled = true;
    submitButton.disabled = true;
    retryButton.disabled = true;
  }

  if (tabList) {
    tabList.addEventListener("click", chooseTab);
    tabList.addEventListener("keydown", moveTab);
  }
  form.addEventListener("submit", submit);
  if (codeForm) {
    codeForm.addEventListener("submit", submitCode);
    codeSend.addEventListener("click", sendCode);
    codeEmail.addEventListener("keydown", sendCodeOnEnter);
  }
  if (passwordForm) {
    passwordForm.addEventListener("submit", submitPassword);
    passwordParts.mode?.addEventListener("click", togglePasswordMode);
  }
  retryButton.addEventListener("click", retry);
  context?.signal?.addEventListener("abort", cleanup, { once: true });
  return cleanup;
}

// ---------------------------------------------------------------------------------------------
// The page with two tabs, Sign in and Register (the admins' feedback of 2026-12-08: asking for
// the code and typing it were on two tabs, and a password could only be set after signing in).
//
// Sign in: the email and the password. Under them, folded away, the way in without a password:
// ask for an email, type its code.
// Register: the email and a password. The email that confirms the address carries a code; its
// field appears on this tab, and typing it finishes the registration and signs in.
//
// The rules of the page it replaces hold here too: a password is read once and cleared whatever
// the answer; only an error's code chooses a message; nothing is done for a page that was left.
// ---------------------------------------------------------------------------------------------
const ACCOUNT_TABS = { signin: "Sign in", register: "Register" };
const REGISTER_SENT = "Almost done. If this address can have a new account, an email with a code is on its way to it. Type the code below to finish. If you already have an account, sign in instead.";

function accountErrorMessage(error, creating) {
  switch (error?.code) {
    case "password_failed":
      return "The email or password is not right. If this account has no password yet, sign in with a code by email, below, then set one in My identity.";
    case "email_not_confirmed":
      return "This email address is not confirmed yet. Ask for a code by email, below, and type it to finish.";
    default:
      return passwordErrorMessage(error, creating, true);
  }
}

function accountPage(mainEl, { signedOut, callbackError, firstTab, returnTo, requestLink, verifyCode, signInWithPassword, createAccount,
  routeIsCurrent, context, dispose }) {
  // A valid sign-in destination need not be public (e.g. a roster). Only link guests to a session itself.
  const prefix = "#/sessions/";
  const session = typeof returnTo === "string" && returnTo.startsWith(prefix) && sessionId(returnTo.slice(prefix.length));
  const guestHref = session ? `${prefix}${session}` : "#/sessions";
  const emailField = (id, autocomplete) => html`<input id="${id}" name="email" type="email" autocomplete="${autocomplete}"
    inputmode="email" autocapitalize="none" spellcheck="false" maxlength="254" placeholder="name@example.com">`;
  const passwordToggle = (id) => html`<button type="button" class="app-sign-in-toggle" aria-controls="${id}"
    aria-label="Show password">Show</button>`;
  const codeField = (id) => html`<input id="${id}" name="code" type="text" inputmode="numeric" autocomplete="one-time-code"
    maxlength="12" spellcheck="false">`;
  mount(mainEl, html`
    <section class="app-sign-in app-sign-in-account" aria-labelledby="app-sign-in-title">
      ${session ? html`<a class="app-sign-in-back" data-sign-in-back href="${guestHref}">Back to session</a>` : null}
      <h1 id="app-sign-in-title"></h1>
      <p class="app-sign-in-intro">Sign up with your profile so attendance counts under your name.</p>
      ${signedOut ? html`<p class="app-success" role="status">You have been signed out on this device.</p>` : null}
      ${callbackError ? html`<div class="app-error" role="alert"><p>${callbackErrorMessage(callbackError, false)}</p></div>` : null}
      <div class="app-sign-in-tabs" role="tablist" aria-label="Sign in or register">
        ${Object.keys(ACCOUNT_TABS).map((way) => html`<button class="app-sign-in-tab" type="button" role="tab" id="app-sign-in-tab-${way}"
          data-sign-in-tab="${way}" aria-controls="app-sign-in-panel-${way}" aria-selected="false" tabindex="-1">${ACCOUNT_TABS[way]}</button>`)}
      </div>
      <div class="app-sign-in-panel" role="tabpanel" id="app-sign-in-panel-signin" data-sign-in-panel="signin" aria-labelledby="app-sign-in-tab-signin">
        <form class="app-sign-in-form app-sign-in-password" aria-labelledby="app-sign-in-title" aria-busy="false" novalidate>
          <label for="app-sign-in-password-email">Email address</label>
          ${emailField("app-sign-in-password-email", "username")}
          <label for="app-sign-in-password">Password</label>
          <div class="app-sign-in-secret">
            <input id="app-sign-in-password" name="password" type="password" autocomplete="current-password"
              autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="200">
            ${passwordToggle("app-sign-in-password")}
          </div>
          <div class="app-sign-in-actions">
            <button class="app-button app-sign-in-password-submit" type="submit">Sign in</button>
          </div>
          <p class="app-sign-in-password-status" role="status" aria-live="polite" aria-atomic="true" tabindex="-1"></p>
          <p class="app-error app-sign-in-password-error" role="alert" tabindex="-1" hidden></p>
        </form>
        <details class="app-sign-in-by-code" data-sign-in-by-code>
          <summary>Forgot your password, or never set one? Sign in with a code by email</summary>
          <form class="app-sign-in-form app-sign-in-code" aria-label="Sign in with a code by email" aria-busy="false" novalidate>
            <p>Press Send me the code, then type the code from the email here. The email also has a link, which signs in the browser it opens in: inside WeChat, type the code. Once signed in, you can set a password in My identity.</p>
            <label for="app-sign-in-code-email">Email address</label>
            ${emailField("app-sign-in-code-email", "email")}
            <div class="app-sign-in-actions">
              <button class="app-button app-sign-in-code-send" type="button">Send me the code</button>
            </div>
            <p class="app-sign-in-code-send-status" role="status" aria-live="polite" aria-atomic="true"></p>
            <p class="app-error app-sign-in-code-send-error" role="alert" tabindex="-1" hidden></p>
            <label for="app-sign-in-code">Code from the email</label>
            ${codeField("app-sign-in-code")}
            <div class="app-sign-in-actions">
              <button class="app-button app-sign-in-code-submit" type="submit">Sign in with the code</button>
            </div>
            <p class="app-sign-in-code-status" role="status" aria-live="polite" aria-atomic="true" tabindex="-1"></p>
            <p class="app-error app-sign-in-code-error" role="alert" tabindex="-1" hidden></p>
          </form>
        </details>
      </div>
      <div class="app-sign-in-panel" role="tabpanel" id="app-sign-in-panel-register" data-sign-in-panel="register" aria-labelledby="app-sign-in-tab-register">
        <form class="app-sign-in-form app-sign-in-register" aria-labelledby="app-sign-in-title" aria-busy="false" novalidate>
          <label for="app-sign-in-register-email">Email address</label>
          ${emailField("app-sign-in-register-email", "username")}
          <div class="app-sign-in-label">
            <label for="app-sign-in-register-password">Password</label>
            <span id="app-sign-in-register-help" class="app-muted app-sign-in-help">At least 8 characters</span>
          </div>
          <div class="app-sign-in-secret">
            <input id="app-sign-in-register-password" name="password" type="password" autocomplete="new-password"
              autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="200" aria-describedby="app-sign-in-register-help">
            ${passwordToggle("app-sign-in-register-password")}
          </div>
          <div class="app-sign-in-actions">
            <button class="app-button app-sign-in-register-submit" type="submit">Create account</button>
          </div>
          <p class="app-sign-in-next">Next: check your email to confirm your account.</p>
          <p class="app-sign-in-register-status" role="status" aria-live="polite" aria-atomic="true" tabindex="-1"></p>
          <p class="app-error app-sign-in-register-error" role="alert" tabindex="-1" hidden></p>
        </form>
        <form class="app-sign-in-form app-sign-in-register-code" data-sign-in-register-code aria-label="Confirm your email address"
          aria-busy="false" novalidate hidden>
          <label for="app-sign-in-register-code">Code from the email</label>
          ${codeField("app-sign-in-register-code")}
          <div class="app-sign-in-actions">
            <button class="app-button app-sign-in-register-code-submit" type="submit">Finish and sign in</button>
            <button class="app-button app-sign-in-register-resend" type="button">Send the code again</button>
          </div>
          <p class="app-sign-in-register-code-status" role="status" aria-live="polite" aria-atomic="true" tabindex="-1"></p>
          <p class="app-error app-sign-in-register-code-error" role="alert" tabindex="-1" hidden></p>
        </form>
      </div>
      <div class="app-sign-in-guest" data-sign-in-guest>
        <div>
          <strong>Playing for an outside team at pickup?</strong>
          <p>No account needed. Add your name on the session page.</p>
        </div>
        <a href="${guestHref}">${session ? "View session" : "All sessions"}</a>
      </div>
    </section>
  `);

  const section = mainEl.querySelector(".app-sign-in");
  let left = false;
  const isCurrent = () => !left && routeIsCurrent() && mainEl.contains(section);
  const pick = (root, selector) => root.querySelector(selector);
  const tabList = pick(section, ".app-sign-in-tabs");
  const tabs = [...tabList.querySelectorAll('[role="tab"]')];
  const heading = pick(section, "#app-sign-in-title");

  const passwordForm = pick(section, ".app-sign-in-password");
  const registerForm = pick(section, ".app-sign-in-register");
  const passwordFields = (form) => ({
    email: pick(form, 'input[name="email"]'), password: pick(form, 'input[name="password"]'),
    toggle: pick(form, ".app-sign-in-toggle"), submit: pick(form, 'button[type="submit"]'),
    status: pick(form, '[role="status"]'), error: pick(form, '[role="alert"]'),
  });
  const sign = passwordFields(passwordForm);
  const reg = passwordFields(registerForm);

  // Change only the existing field's presentation. Never copy the password into markup or a label.
  function showPassword(fields, visible) {
    fields.password.type = visible ? "text" : "password";
    fields.toggle.textContent = visible ? "Hide" : "Show";
    fields.toggle.setAttribute("aria-label", visible ? "Hide password" : "Show password");
  }
  function togglePassword(event) {
    if (!isCurrent() || event.currentTarget.disabled) return;
    const fields = event.currentTarget === sign.toggle ? sign : reg;
    showPassword(fields, fields.password.type === "password");
  }
  function setPasswordBusy(fields, busy) {
    if (busy) showPassword(fields, false);
    fields.password.form.setAttribute("aria-busy", String(busy));
    fields.submit.disabled = busy;
    fields.toggle.disabled = busy;
  }

  function showWay(way, focus = false) {
    heading.textContent = way === "register" ? "Create a player account" : "Sign in";
    showPassword(way === "register" ? sign : reg, false);
    for (const tab of tabs) {
      const chosen = tab.dataset.signInTab === way;
      tab.setAttribute("aria-selected", String(chosen));
      tab.tabIndex = chosen ? 0 : -1;
      pick(section, `[data-sign-in-panel="${tab.dataset.signInTab}"]`).hidden = !chosen;
      if (chosen && focus) tab.focus();
    }
  }
  function chooseTab(event) {
    const tab = event.target.closest?.('[role="tab"]');
    if (tab && isCurrent()) showWay(tab.dataset.signInTab);
  }
  // Left and right move along the tabs and wrap around; Home and End go to the first and the last.
  function moveTab(event) {
    const at = tabs.indexOf(event.target.closest?.('[role="tab"]'));
    if (at < 0 || !isCurrent()) return;
    const to = { ArrowRight: (at + 1) % tabs.length, ArrowLeft: (at + tabs.length - 1) % tabs.length,
      Home: 0, End: tabs.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    showWay(tabs[to].dataset.signInTab, true);
  }

  // Shows what happened in a form: a line of status, or a problem that takes the keyboard.
  const say = (status, error, text, { failed = false, good = false, focus = false } = {}) => {
    status.classList.toggle("app-success", good);
    status.textContent = failed ? "" : text;
    error.textContent = failed ? text : "";
    error.hidden = !failed;
    if (focus) (failed ? error : status).focus();
  };

  // ---- Sign in with a password
  let signing = false;

  async function submitPassword(event) {
    event.preventDefault();
    if (!isCurrent() || signing) return;
    sign.email.value = sign.email.value.trim();
    say(sign.status, sign.error, "Signing in...");
    signing = true;
    setPasswordBusy(sign, true);
    // The password is read once and handed on. It is cleared from the page whatever the answer.
    const typed = sign.password.value;
    try {
      const result = await signInWithPassword(sign.email.value, typed);
      if (!isCurrent()) return;
      if (result?.error) throw result.error;
      sign.password.value = "";
      // The app shows the signed-in page next; this line is for the moment in between.
      say(sign.status, sign.error, "Signed in.");
    } catch (error) {
      if (!isCurrent()) return;
      sign.password.value = "";
      // Both answers that point to the code open the part that asks for it, for the same address.
      if (["password_failed", "email_not_confirmed"].includes(error?.code)) openByCode(sign.email.value);
      say(sign.status, sign.error, accountErrorMessage(error, false), { failed: true, focus: true });
    } finally {
      signing = false;
      if (isCurrent()) setPasswordBusy(sign, false);
    }
  }

  // ---- Sign in with a code by email, folded under the password form
  const byCode = pick(section, "[data-sign-in-by-code]");
  const codeForm = pick(section, ".app-sign-in-code");
  const code = { email: pick(codeForm, 'input[name="email"]'), input: pick(codeForm, 'input[name="code"]'),
    send: pick(codeForm, ".app-sign-in-code-send"), sendStatus: pick(codeForm, ".app-sign-in-code-send-status"),
    sendError: pick(codeForm, ".app-sign-in-code-send-error"), submit: pick(codeForm, ".app-sign-in-code-submit"),
    status: pick(codeForm, ".app-sign-in-code-status"), error: pick(codeForm, ".app-sign-in-code-error") };
  let sendingCode = false;
  let verifying = false;

  // Opens the part, with the address that was typed for the password if it has none of its own.
  function openByCode(email = "") {
    byCode.open = true;
    if (!code.email.value && email) code.email.value = email;
  }
  function byCodeToggled() {
    if (byCode.open && isCurrent()) openByCode(sign.email.value.trim());
  }

  async function sendCode() {
    if (!isCurrent() || sendingCode) return;
    code.email.value = code.email.value.trim();
    if (!code.email.value) {
      say(code.sendStatus, code.sendError, codeSendErrorMessage({ code: "invalid_email" }), { failed: true });
      code.email.focus();
      return;
    }
    say(code.sendStatus, code.sendError, "Sending the email...");
    sendingCode = true;
    code.send.disabled = true;
    try {
      const result = await requestLink(code.email.value);
      if (!isCurrent()) return;
      if (result?.error) throw result.error;
      say(code.sendStatus, code.sendError, CODE_REQUESTED, { good: true });
      code.send.textContent = "Send the code again";
      code.input.focus();   // the code is what is typed next
    } catch (error) {
      if (!isCurrent()) return;
      say(code.sendStatus, code.sendError, codeSendErrorMessage(error), { failed: true, focus: true });
    } finally {
      sendingCode = false;
      if (isCurrent()) code.send.disabled = false;
    }
  }
  // Enter in the email field asks for the email; with a code typed, Enter is left to sign in.
  function sendCodeOnEnter(event) {
    if (event.key !== "Enter" || code.send.disabled || code.input.value.trim()) return;
    event.preventDefault();
    sendCode();
  }

  async function submitCode(event) {
    event.preventDefault();
    if (!isCurrent() || verifying) return;
    code.email.value = code.email.value.trim();
    say(code.status, code.error, "Checking the code...");
    verifying = true;
    codeForm.setAttribute("aria-busy", "true");
    code.submit.disabled = true;
    try {
      const result = await verifyCode(code.email.value, code.input.value);
      if (!isCurrent()) return;
      if (result?.error) throw result.error;
      say(code.status, code.error, "Signed in.");
      code.input.value = "";
    } catch (error) {
      if (!isCurrent()) return;
      say(code.status, code.error, codeErrorMessage(error), { failed: true, focus: true });
    } finally {
      verifying = false;
      if (isCurrent()) { codeForm.setAttribute("aria-busy", "false"); code.submit.disabled = false; }
    }
  }

  // ---- Register: a new account, then the code that confirms its address
  const confirmForm = pick(section, "[data-sign-in-register-code]");
  const conf = { input: pick(confirmForm, 'input[name="code"]'), submit: pick(confirmForm, ".app-sign-in-register-code-submit"),
    resend: pick(confirmForm, ".app-sign-in-register-resend"), status: pick(confirmForm, ".app-sign-in-register-code-status"),
    error: pick(confirmForm, ".app-sign-in-register-code-error") };
  let registering = false;
  let confirming = false;
  let resending = false;
  // The address the account was made for: the code that arrives belongs to it, whatever is typed
  // into the email field afterwards.
  let registered = "";

  async function submitRegister(event) {
    event.preventDefault();
    if (!isCurrent() || registering) return;
    reg.email.value = reg.email.value.trim();
    say(reg.status, reg.error, "Creating your account...");
    registering = true;
    setPasswordBusy(reg, true);
    const typed = reg.password.value;
    try {
      const result = await createAccount(reg.email.value, typed);
      if (!isCurrent()) return;
      if (result?.error) throw result.error;
      reg.password.value = "";
      if (result?.signedIn) {
        say(reg.status, reg.error, "Signed in.");
      } else {
        // The address must be confirmed: the field for the email's code appears, and takes the keyboard.
        registered = reg.email.value;
        say(reg.status, reg.error, REGISTER_SENT, { good: true });
        confirmForm.hidden = false;
        say(conf.status, conf.error, "");
        conf.input.value = "";
        conf.input.focus();
      }
    } catch (error) {
      if (!isCurrent()) return;
      reg.password.value = "";
      say(reg.status, reg.error, accountErrorMessage(error, true), { failed: true, focus: true });
    } finally {
      registering = false;
      if (isCurrent()) setPasswordBusy(reg, false);
    }
  }

  async function submitConfirm(event) {
    event.preventDefault();
    if (!isCurrent() || confirming || !registered) return;
    say(conf.status, conf.error, "Checking the code...");
    confirming = true;
    confirmForm.setAttribute("aria-busy", "true");
    conf.submit.disabled = true;
    try {
      const result = await verifyCode(registered, conf.input.value);
      if (!isCurrent()) return;
      if (result?.error) throw result.error;
      say(conf.status, conf.error, "Signed in.");
      conf.input.value = "";
    } catch (error) {
      if (!isCurrent()) return;
      say(conf.status, conf.error, codeErrorMessage(error), { failed: true, focus: true });
    } finally {
      confirming = false;
      if (isCurrent()) { confirmForm.setAttribute("aria-busy", "false"); conf.submit.disabled = false; }
    }
  }

  // Another email for the same address: the same request as "Send me the code".
  async function resendCode() {
    if (!isCurrent() || resending || !registered) return;
    say(conf.status, conf.error, "Sending the email...");
    resending = true;
    conf.resend.disabled = true;
    try {
      const result = await requestLink(registered);
      if (!isCurrent()) return;
      if (result?.error) throw result.error;
      say(conf.status, conf.error, CODE_REQUESTED, { good: true });
      conf.input.focus();
    } catch (error) {
      if (!isCurrent()) return;
      say(conf.status, conf.error, codeSendErrorMessage(error), { failed: true, focus: true });
    } finally {
      resending = false;
      if (isCurrent()) conf.resend.disabled = false;
    }
  }

  const controls = [...section.querySelectorAll("input, button")];
  function cleanup() {
    if (left) return;
    left = true;
    dispose();
    tabList.removeEventListener("click", chooseTab);
    tabList.removeEventListener("keydown", moveTab);
    passwordForm.removeEventListener("submit", submitPassword);
    byCode.removeEventListener("toggle", byCodeToggled);
    codeForm.removeEventListener("submit", submitCode);
    code.send.removeEventListener("click", sendCode);
    code.email.removeEventListener("keydown", sendCodeOnEnter);
    registerForm.removeEventListener("submit", submitRegister);
    confirmForm.removeEventListener("submit", submitConfirm);
    conf.resend.removeEventListener("click", resendCode);
    context?.signal?.removeEventListener("abort", cleanup);
    // No password stays on a page that was left, and with their listeners gone the forms must not
    // fall back to a native submit that would carry an address.
    for (const fields of [sign, reg]) {
      fields.toggle.removeEventListener("click", togglePassword);
      fields.password.value = "";
      showPassword(fields, false);
    }
    for (const control of controls) control.disabled = true;
  }

  for (const fields of [sign, reg]) fields.toggle.addEventListener("click", togglePassword);
  tabList.addEventListener("click", chooseTab);
  tabList.addEventListener("keydown", moveTab);
  passwordForm.addEventListener("submit", submitPassword);
  byCode.addEventListener("toggle", byCodeToggled);
  codeForm.addEventListener("submit", submitCode);
  code.send.addEventListener("click", sendCode);
  code.email.addEventListener("keydown", sendCodeOnEnter);
  registerForm.addEventListener("submit", submitRegister);
  confirmForm.addEventListener("submit", submitConfirm);
  conf.resend.addEventListener("click", resendCode);
  context?.signal?.addEventListener("abort", cleanup, { once: true });

  showWay(firstTab === "register" ? "register" : "signin");
  // A link that could not be used is answered where a new email is asked for.
  if (callbackError) openByCode();
  return cleanup;
}
