// Sign-in with a password: the form on the sign-in page, and the block on My identity that sets one.
// Every operation is a local double. No authentication service, account or mailbox is contacted,
// and the passwords are invented.
import { signInView } from "../views/sign-in.js";
import { passwordBlock } from "../views/password.js";
import { identityView } from "../views/identity.js";
import { testAsync } from "./runner.js";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function settle() { for (let turn = 0; turn < 4; turn += 1) await tick(); }
const submit = (form) => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
const failing = (code) => async () => { const error = new Error("raw secret@example.com detail"); error.code = code; throw error; };

async function withPassword(options, run) {
  const previousFocus = document.activeElement;
  const main = document.createElement("main");
  main.className = "app-main";
  document.body.append(main);
  const calls = [];
  const cleanup = signInView(main, { requestLink: async () => ({ sent: true }),
    signInWithPassword: async (email, password) => { calls.push(["signIn", email, password]); return { signedIn: true, returnTo: "#/" }; },
    createAccount: async (email, password) => { calls.push(["create", email, password]); return { signedIn: false, confirm: true }; },
    ...options });
  const form = main.querySelector(".app-sign-in-password");
  const elements = { main, cleanup, calls, form,
    title: form?.querySelector("h2"), email: form?.querySelector('input[name="email"]'),
    password: form?.querySelector('input[name="password"]'), button: form?.querySelector(".app-sign-in-password-submit"),
    mode: form?.querySelector(".app-sign-in-password-mode"), status: form?.querySelector(".app-sign-in-password-status"),
    error: form?.querySelector(".app-sign-in-password-error"), help: form?.querySelector(".app-sign-in-help"),
    forgot: form?.querySelector(".app-sign-in-password-forgot") };
  try { await run(elements); }
  finally {
    cleanup(); main.remove();
    if (previousFocus?.isConnected && typeof previousFocus.focus === "function") previousFocus.focus();
  }
}

testAsync("[sign-in password] without the option the page is the page it was", async (t) => {
  await withPassword({ signInWithPassword: null }, async ({ main, form }) => {
    t.equal(form, null);
    t.equal(main.querySelectorAll("form").length, 1);
    t.equal(main.querySelector("#app-sign-in-link-title"), null);
    t.equal(main.querySelector('[role="tablist"]'), null, "one way to sign in needs no tabs");
    t.equal(main.querySelector('[role="tabpanel"]'), null);
    t.equal(main.querySelector("form").getAttribute("aria-labelledby"), "app-sign-in-title", "the one form is named by the page's heading, as before");
    t.assert(!/password/i.test(main.textContent.replace("No password is needed.", "")), "no mention of a password that cannot be used");
  });
  await withPassword({ available: false }, async ({ form }) => { t.equal(form, null); });
  await withPassword({ authenticated: true }, async ({ form }) => { t.equal(form, null); });
});

testAsync("[sign-in password] the password form is on the first tab, and the email link on the tab beside it", async (t) => {
  await withPassword({}, async ({ main, form, title, email, password, button, mode, help, forgot, status }) => {
    const forms = [...main.querySelectorAll("form")];
    t.equal(forms.length, 2);
    t.equal(forms[0], form, "the password form is the first form on the page");
    t.equal(title.textContent, "Sign in with your password");
    const tabs = [...main.querySelectorAll('[role="tab"]')];
    t.equal(tabs.map((tab) => tab.textContent).join(" | "), "Password | Email link");
    const passwordPanel = main.querySelector('[data-sign-in-panel="password"]');
    const linkPanel = main.querySelector('[data-sign-in-panel="link"]');
    t.assert(passwordPanel.contains(form), "the password form is in its own panel");
    t.equal(passwordPanel.hidden, false, "the page opens on the password");
    t.equal(linkPanel.hidden, true, "the email link waits behind its tab");
    t.equal(linkPanel.querySelector("#app-sign-in-link-title").textContent, "Sign in with an email link");
    t.equal(forms[1].getAttribute("aria-labelledby"), "app-sign-in-link-title", "each form is named by its own heading");
    t.equal(form.getAttribute("aria-labelledby"), "app-sign-in-password-title");
    t.equal(main.querySelector('label[for="app-sign-in-password-email"]').textContent, "Email address");
    t.equal(main.querySelector('label[for="app-sign-in-password"]').textContent, "Password");
    t.equal(email.type, "email");
    t.equal(email.getAttribute("autocomplete"), "username", "a password manager files the password under this address");
    t.equal(password.type, "password");
    t.equal(password.getAttribute("autocomplete"), "current-password");
    t.equal(button.textContent, "Sign in");
    t.equal(mode.textContent, "Create an account instead");
    t.equal(mode.type, "button");
    t.equal(help.hidden, true, "the rule for a new password is shown only when one is being made");
    t.equal(forgot.hidden, false);
    t.equal(forgot.textContent, "No password yet, or forgot it? Sign in from the Email link tab, then set a password in My identity.");
    t.equal(status.getAttribute("role"), "status");
    t.equal(form.getAttribute("aria-busy"), "false");
    // The link form is behind its tab, and works as it did.
    tabs[1].click();
    t.equal(linkPanel.hidden, false);
    t.equal(passwordPanel.hidden, true, "one form on the screen at a time");
    forms[1].querySelector("input").value = "member@example.com";
    submit(forms[1]);
    await settle();
    const sent = forms[1].querySelector(".app-sign-in-status").textContent;
    t.assert(sent.startsWith("If this email address can receive a sign-in link"), sent);
    t.assert(!sent.includes("code"), "no mention of a code this page cannot take");
  });
});

testAsync("[sign-in password] one tab for each way to sign in, and one form on the screen at a time", async (t) => {
  await withPassword({ verifyCode: async () => ({ signedIn: true, returnTo: "#/" }) }, async ({ main }) => {
    const list = main.querySelector('[role="tablist"]');
    const tabs = [...list.querySelectorAll('[role="tab"]')];
    const panels = [...main.querySelectorAll('[role="tabpanel"]')];
    const shown = () => panels.filter((panel) => !panel.hidden).map((panel) => panel.dataset.signInPanel).join(",");
    const selected = () => tabs.filter((tab) => tab.getAttribute("aria-selected") === "true").map((tab) => tab.dataset.signInTab).join(",");
    t.equal(list.getAttribute("aria-label"), "Ways to sign in");
    t.equal(tabs.map((tab) => tab.textContent).join(" | "), "Password | Email link | Email code");
    t.equal(panels.length, 3);
    for (const [index, tab] of tabs.entries()) {
      t.equal(tab.type, "button", "pressing a tab submits nothing");
      t.equal(tab.getAttribute("aria-controls"), panels[index].id);
      t.equal(panels[index].getAttribute("aria-labelledby"), tab.id);
    }
    t.assert(panels[0].querySelector(".app-sign-in-password"), "the password form is on the first tab");
    t.assert(panels[1].querySelector("#app-sign-in-email"), "the email link is on the second");
    t.assert(panels[2].querySelector(".app-sign-in-code"), "the code is on the third");
    t.equal(shown(), "password");
    t.equal(selected(), "password");
    t.equal(tabs.map((tab) => tab.tabIndex).join(","), "0,-1,-1", "the Tab key stops at the chosen tab only");
    tabs[2].click();
    t.equal(shown(), "code");
    t.equal(selected(), "code");
    t.equal(tabs.map((tab) => tab.tabIndex).join(","), "-1,-1,0");
    t.equal(getComputedStyle(panels[0]).display, "none", "a form behind another tab takes no room");
    t.equal(main.querySelector("#app-sign-in-code-title").textContent, "Type the code from the email");
    tabs[1].click();
    t.equal(shown(), "link");
    t.equal(selected(), "link");
    // With the code on the page, the answer to a request says where the code is typed.
    const linkForm = panels[1].querySelector("form");
    linkForm.querySelector("input").value = "member@example.com";
    submit(linkForm);
    await settle();
    t.equal(linkForm.querySelector(".app-sign-in-status").textContent, "If this email address can receive a sign-in link, it will arrive shortly. Check your inbox and spam folder. Wait at least one minute before requesting another link. The email also carries a code: you can type it on the Email code tab instead of opening the link.");
    t.equal(main.querySelector("#app-sign-in-code-email").value, "member@example.com", "the code tab has the address already");
  });
});

testAsync("[sign-in password] the arrow keys move along the tabs", async (t) => {
  await withPassword({ verifyCode: async () => ({}) }, async ({ main }) => {
    const tabs = [...main.querySelectorAll('[role="tab"]')];
    const press = (tab, key) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      tab.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const chosen = () => tabs.findIndex((tab) => tab.getAttribute("aria-selected") === "true");
    tabs[0].focus();
    t.equal(press(tabs[0], "ArrowRight"), true, "the page does not scroll sideways instead");
    t.equal(chosen(), 1);
    t.equal(document.activeElement, tabs[1], "the keyboard follows the tab");
    press(tabs[1], "ArrowRight");
    t.equal(chosen(), 2);
    press(tabs[2], "ArrowRight");
    t.equal(chosen(), 0, "after the last tab comes the first");
    press(tabs[0], "ArrowLeft");
    t.equal(chosen(), 2);
    press(tabs[2], "Home");
    t.equal(chosen(), 0);
    press(tabs[0], "End");
    t.equal(chosen(), 2);
    t.equal(press(tabs[2], "a"), false, "other keys are left alone");
    t.equal(chosen(), 2);
    t.equal(main.querySelector('[data-sign-in-panel="code"]').hidden, false);
    t.equal(main.querySelector('[data-sign-in-panel="password"]').hidden, true);
  });
});

testAsync("[sign-in password] a link that could not be used opens the Email link tab, where a new one is asked for", async (t) => {
  await withPassword({ callbackError: "expired", verifyCode: async () => ({}) }, async ({ main }) => {
    const panels = [...main.querySelectorAll('[role="tabpanel"]')];
    t.equal(panels.filter((panel) => !panel.hidden).map((panel) => panel.dataset.signInPanel).join(","), "link");
    t.equal(main.querySelector('[data-sign-in-tab="link"]').getAttribute("aria-selected"), "true");
    t.assert(main.textContent.includes("Request a new link below"), "and the form it speaks of is the one shown");
  });
});

testAsync("[sign-in password] leaving the page switches the tabs off", async (t) => {
  await withPassword({ verifyCode: async () => ({}) }, async ({ main, cleanup }) => {
    const tabs = [...main.querySelectorAll('[role="tab"]')];
    cleanup();
    t.equal(tabs.every((tab) => tab.disabled), true);
    tabs[2].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    t.equal(main.querySelector('[data-sign-in-panel="code"]').hidden, true, "a late press changes nothing");
    t.equal(main.querySelector('[data-sign-in-panel="password"]').hidden, false);
  });
});

testAsync("[sign-in password] signing in sends the trimmed email and the password as typed, and clears the password", async (t) => {
  await withPassword({}, async ({ form, email, password, button, status, error, calls }) => {
    email.value = "  member@example.com ";
    password.value = " two words! ";
    submit(form);
    t.equal(status.textContent, "Signing in...");
    t.equal(button.disabled, true);
    t.equal(form.getAttribute("aria-busy"), "true");
    await settle();
    t.equal(JSON.stringify(calls), JSON.stringify([["signIn", "member@example.com", " two words! "]]));
    t.equal(status.textContent, "Signed in.");
    t.equal(password.value, "", "the password is not left on the page");
    t.equal(error.hidden, true);
    t.equal(button.disabled, false);
  });
});

testAsync("[sign-in password] Create an account turns the same form into the one for a new account, and back", async (t) => {
  await withPassword({}, async ({ form, title, password, button, mode, help, forgot, error }) => {
    password.value = "half typed";
    mode.click();
    t.equal(title.textContent, "Create an account");
    t.equal(button.textContent, "Create account");
    t.equal(mode.textContent, "I have an account: sign in");
    t.equal(password.getAttribute("autocomplete"), "new-password");
    t.equal(help.hidden, false);
    t.equal(help.textContent, "Use 8 characters or more.");
    t.equal(forgot.hidden, true);
    t.equal(password.value, "", "what was typed for the other use is not carried over");
    t.equal(document.activeElement, password);
    mode.click();
    t.equal(title.textContent, "Sign in with your password");
    t.equal(button.textContent, "Sign in");
    t.equal(password.getAttribute("autocomplete"), "current-password");
    t.equal(help.hidden, true);
    t.equal(forgot.hidden, false);
    t.equal(error.hidden, true);
    t.equal(form.getAttribute("aria-busy"), "false");
  });
  await withPassword({ createAccount: null }, async ({ mode, button }) => {
    t.equal(mode, null, "with no way to create an account the form only signs in");
    t.equal(button.textContent, "Sign in");
  });
});

testAsync("[sign-in password] a new account whose address must be confirmed is told what to do next", async (t) => {
  await withPassword({}, async ({ form, email, password, mode, status, calls }) => {
    mode.click();
    email.value = "new@example.com";
    password.value = "long enough";
    submit(form);
    t.equal(status.textContent, "Creating your account...");
    await settle();
    t.equal(JSON.stringify(calls), JSON.stringify([["create", "new@example.com", "long enough"]]));
    t.equal(status.textContent, "Almost done. If this address can have a new account, an email is on its way to it. Open its link in this browser to finish. If you already have an account, sign in instead.");
    t.assert(status.classList.contains("app-success"));
    t.equal(document.activeElement, status);
    t.equal(password.value, "");
  });
  // With the code form on the page, the sentence names the code, and the code form has the address.
  await withPassword({ verifyCode: async () => ({ signedIn: true, returnTo: "#/" }) }, async ({ main, form, email, password, mode, status }) => {
    mode.click();
    email.value = "new@example.com";
    password.value = "long enough";
    submit(form);
    await settle();
    t.assert(status.textContent.includes("Open its link in this browser, or type its code on the Email code tab, to finish."), status.textContent);
    t.equal(main.querySelector("#app-sign-in-code-email").value, "new@example.com");
  });
  // On a project that confirms nothing, the new account is signed in at once.
  await withPassword({ createAccount: async () => ({ signedIn: true, returnTo: "#/" }) }, async ({ form, email, password, mode, status }) => {
    mode.click();
    email.value = "new@example.com";
    password.value = "long enough";
    submit(form);
    await settle();
    t.equal(status.textContent, "Signed in.");
  });
});

testAsync("[sign-in password] each problem selects fixed guidance, the password is cleared, and raw errors are never shown", async (t) => {
  const signingIn = [
    ["invalid_email", "Enter a valid email address."],
    ["password_missing", "Enter your password."],
    ["password_failed", "The email or password is not right. If this account has no password yet, sign in from the Email link tab, then set one in My identity."],
    ["email_not_confirmed", "This email address is not confirmed yet. Open the link in the email that was sent to it."],
    ["rate_limited", "Too many attempts. Wait at least one minute, then try again."],
    ["auth_busy", "Another sign-in request is still finishing. Wait a moment, then try again."],
    ["password_unavailable", "Sign-in could not be completed. Check your connection and try again."],
    ["something_else", "Sign-in could not be completed. Check your connection and try again."]];
  for (const [code, text] of signingIn) {
    await withPassword({ signInWithPassword: failing(code) }, async ({ form, password, error, status, button }) => {
      password.value = "long enough";
      submit(form);
      await settle();
      t.equal(error.textContent, text, code);
      t.equal(error.hidden, false);
      t.equal(document.activeElement, error, code);
      t.equal(status.textContent, "");
      t.equal(password.value, "", "a refused password is not left on the page");
      t.equal(button.disabled, false, "another try is possible");
    });
  }
  const creating = [
    ["password_weak", "Use a password of 8 to 72 characters."],
    ["password_refused", "That password was refused as too weak. Choose a longer or less common one."],
    ["account_exists", "This email address has an account already. Sign in instead."],
    ["sign_up_closed", "New accounts cannot be created right now. Contact a CalBlue administrator."],
    ["storage_unavailable", "Allow browser storage for this website, then reload the page and try again."],
    ["unsupported_origin", "New accounts cannot be created at this website address. Open the official CalBlue members app, or contact a CalBlue administrator for the correct link."],
    ["create_failed", "The account could not be created. Check your connection and try again."],
    ["something_else", "The account could not be created. Check your connection and try again."]];
  for (const [code, text] of creating) {
    await withPassword({ createAccount: failing(code) }, async ({ form, mode, error }) => {
      mode.click();
      submit(form);
      await settle();
      t.equal(error.textContent, text, code);
    });
  }
  await withPassword({ verifyCode: async () => ({}), signInWithPassword: failing("email_not_confirmed") }, async ({ form, error }) => {
    submit(form);
    await settle();
    t.equal(error.textContent, "This email address is not confirmed yet. Open the link in the email that was sent to it, or type that email's code on the Email code tab.");
  });
  await withPassword({ signInWithPassword: async () => ({ error: { code: "password_failed" } }) }, async ({ form, error }) => {
    submit(form);
    await settle();
    t.assert(error.textContent.startsWith("The email or password is not right."), "a returned error object is a failure");
  });
});

testAsync("[sign-in password] a second press while signing in sends nothing, and leaving the page ignores the answer", async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let calls = 0;
  await withPassword({ signInWithPassword: async () => { calls += 1; await gate; return { signedIn: true, returnTo: "#/" }; } },
    async ({ form, status, cleanup, email, password, button, mode }) => {
      password.value = "long enough";
      submit(form);
      submit(form);
      mode.click();
      await settle();
      t.equal(calls, 1);
      t.equal(button.textContent, "Sign in", "the form does not change its use while a request is on its way");
      cleanup();
      t.equal(email.disabled && password.disabled && button.disabled && mode.disabled, true, "the form is switched off with the page");
      t.equal(password.value, "", "the password leaves the page with it");
      release();
      await settle();
      t.equal(status.textContent, "Signing in...", "the late answer changed nothing");
    });
});

testAsync("[sign-in password] a 360px form fits its container with touch-sized controls", async (t) => {
  await withPassword({ verifyCode: async () => ({}) }, async ({ main, email, password, button, mode }) => {
    main.style.width = "360px";
    t.assert(main.scrollWidth <= 360, `the sign-in page overflowed: ${main.scrollWidth}px`);
    for (const control of [email, password, button, mode]) t.assert(parseFloat(getComputedStyle(control).minHeight) >= 44, control.className || control.name);
    t.assert(parseFloat(getComputedStyle(password).fontSize) >= 16, "a phone must not zoom into the password field");
    t.equal(main.querySelectorAll("form").length, 3, "password, link and code");
    // The three tabs stand in one row and fill it, each a full touch target that holds its whole name.
    const tabs = [...main.querySelectorAll('[role="tab"]')];
    t.equal(tabs.length, 3);
    const list = main.querySelector('[role="tablist"]').getBoundingClientRect();
    const first = tabs[0].getBoundingClientRect();
    for (const tab of tabs) {
      const box = tab.getBoundingClientRect();
      t.assert(box.height >= 44, `${tab.textContent} is ${box.height}px high`);
      t.equal(box.top, first.top, "the tabs stand in one row");
      t.equal(box.height, first.height, "and are one height");
      t.assert(box.left >= list.left - 0.5 && box.right <= list.right + 0.5, `${tab.textContent} stays inside the row`);
      t.assert(tab.scrollWidth <= tab.clientWidth + 1, `${tab.textContent} does not fit its tab: ${tab.scrollWidth} in ${tab.clientWidth}`);
    }
    t.assert(Math.abs(tabs[2].getBoundingClientRect().right - list.right) <= 1, "the row is filled to its end");
    for (const tab of tabs) {
      tab.click();
      t.assert(main.scrollWidth <= 360, `${tab.textContent}: the page overflowed: ${main.scrollWidth}px`);
    }
  });
});

// ---- My identity: setting a password ----------------------------------------------------------

async function withBlock(options, run) {
  const previousFocus = document.activeElement;
  const root = document.createElement("div"); document.body.append(root);
  const calls = [];
  const block = passwordBlock(root, { setPassword: async (password) => { calls.push(password); return { saved: true }; },
    email: "member@example.com", ...options });
  const form = root.querySelector("[data-password-form]");
  const view = { root, block, calls, form, input: form?.querySelector('input[name="password"]'),
    button: form?.querySelector("[data-password-save]"), status: form?.querySelector("[data-password-status]"),
    error: form?.querySelector("[data-password-error]") };
  try { await run(view); }
  finally {
    block.dispose(); root.remove();
    if (previousFocus?.isConnected && typeof previousFocus.focus === "function") previousFocus.focus();
  }
}

testAsync("[password] the block asks for a new password and says what it is for", async (t) => {
  await withBlock({}, async ({ root, form, input, button, status }) => {
    t.equal(root.querySelector("h2").textContent, "Password");
    t.assert(root.textContent.includes("Set a password to sign in without waiting for an email. A new password replaces the one you had."), root.textContent);
    t.equal(root.querySelector('label[for="account-password"]').textContent, "New password");
    t.equal(input.type, "password");
    t.equal(input.getAttribute("autocomplete"), "new-password");
    t.equal(root.querySelector("#account-password-help").textContent, "8 characters or more.");
    t.equal(button.textContent, "Save password");
    t.equal(status.getAttribute("role"), "status");
    const account = form.querySelector('input[name="username"]');
    t.equal(account.value, "member@example.com", "a password manager is told which account the password belongs to");
    t.equal(account.hidden && account.readOnly, true);
  });
  await withBlock({ email: "" }, async ({ form }) => { t.equal(form.querySelector('input[name="username"]'), null); });
  await withBlock({ setPassword: null }, async ({ root }) => { t.equal(root.childNodes.length, 0, "without a way to save one there is no block"); });
});

testAsync("[password] saving sends the password as typed, clears it, and says how to sign in next time", async (t) => {
  await withBlock({}, async ({ form, input, button, status, error, calls }) => {
    input.value = " two words! ";
    submit(form);
    t.equal(status.textContent, "Saving the password...");
    t.equal(button.disabled, true);
    await settle();
    t.equal(JSON.stringify(calls), JSON.stringify([" two words! "]));
    t.equal(input.value, "", "the password is not left on the page");
    t.equal(status.textContent, "Password saved. Next time, sign in with your email address and this password.");
    t.assert(status.classList.contains("app-success"));
    t.equal(document.activeElement, status);
    t.equal(error.hidden, true);
    t.equal(button.disabled, false);
  });
});

testAsync("[password] each problem selects fixed guidance, and raw errors are never shown", async (t) => {
  for (const [code, text] of [
    ["password_weak", "Use a password of 8 to 72 characters."],
    ["password_refused", "That password was refused as too weak. Choose a longer or less common one."],
    ["password_same", "That is the password this account has now."],
    ["sign_in_again", "Sign out, sign in again, and then set the password."],
    ["rate_limited", "Too many attempts. Wait at least one minute, then try again."],
    ["auth_busy", "Another sign-in request is still finishing. Wait a moment, then try again."],
    ["password_not_saved", "The password could not be saved. Check your connection and try again."],
    ["something_else", "The password could not be saved. Check your connection and try again."]]) {
    await withBlock({ setPassword: failing(code) }, async ({ form, input, error, status, button }) => {
      input.value = "long enough";
      submit(form);
      await settle();
      t.equal(error.textContent, text, code);
      t.equal(error.hidden, false);
      t.equal(document.activeElement, error, code);
      t.equal(status.textContent, "");
      t.equal(input.value, "");
      t.equal(button.disabled, false);
    });
  }
  await withBlock({ setPassword: async () => ({ error: { code: "password_weak" } }) }, async ({ form, error }) => {
    submit(form);
    await settle();
    t.equal(error.textContent, "Use a password of 8 to 72 characters.", "a returned error object is a failure");
  });
});

testAsync("[password] a second press while saving sends nothing, and a page that is gone is left alone", async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let calls = 0;
  await withBlock({ setPassword: async () => { calls += 1; await gate; return { saved: true }; } }, async ({ form, input, button, status, block }) => {
    input.value = "long enough";
    submit(form);
    submit(form);
    await settle();
    t.equal(calls, 1);
    block.dispose();
    t.equal(input.disabled && button.disabled, true);
    t.equal(input.value, "");
    release();
    await settle();
    t.equal(status.textContent, "Saving the password...", "the late answer changed nothing");
  });
  let shown = true;
  await withBlock({ isCurrent: () => shown, setPassword: async () => { shown = false; return { saved: true }; } }, async ({ form, input, status }) => {
    input.value = "long enough";
    submit(form);
    await settle();
    t.equal(status.textContent, "Saving the password...");
  });
});

testAsync("[password] My identity has the block when it is given a way to save a password, and not otherwise", async (t) => {
  const service = { async list() { return { own: null, children: [] }; }, async load() { throw new Error("not used"); },
    async create() { throw new Error("not used"); }, async update() { throw new Error("not used"); } };
  const draw = async (options, run) => {
    const main = document.createElement("main"); main.className = "app-main"; document.body.append(main);
    const cleanup = identityView(main, { service, ...options });
    try { await settle(); await run(main); } finally { cleanup(); main.remove(); }
  };
  const saved = [];
  await draw({ setPassword: async (password) => { saved.push(password); return { saved: true }; }, email: "member@example.com" }, async (main) => {
    const slot = main.querySelector("[data-identity-password]");
    t.equal(slot.querySelector("h2").textContent, "Password");
    const order = [...main.querySelectorAll("[data-identity-list], [data-identity-league], [data-identity-password], [data-identity-detail]")]
      .map((element) => Object.keys(element.dataset)[0]).join();
    t.equal(order, "identityList,identityLeague,identityPassword,identityDetail");
    slot.querySelector('input[name="password"]').value = "long enough";
    submit(slot.querySelector("form"));
    await settle();
    t.equal(saved.join(), "long enough");
    t.equal(main.querySelector("[data-identity-form]"), null, "saving a password is not the identity form");
  });
  await draw({}, async (main) => { t.equal(main.querySelector("[data-identity-password]").childNodes.length, 0); });
});
