// The sign-in page with two tabs, Sign in and Register: what the app shows when passwords, new
// accounts and the emails' codes are all on, which is how it ships. Every operation is a local
// double. No authentication service, account or mailbox is contacted, and the addresses and
// passwords are invented.
import { signInView } from "../views/sign-in.js";
import { testAsync } from "./runner.js";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function settle() { for (let turn = 0; turn < 4; turn += 1) await tick(); }
const submit = (form) => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
const failing = (code) => async () => { const error = new Error("raw secret@example.com detail"); error.code = code; throw error; };
const CODE_REQUESTED = "If this email address can receive a sign-in email, it will arrive shortly. Check your inbox and spam folder, then type its code here. Wait at least one minute before asking for another email.";
const REGISTER_SENT = "Almost done. If this address can have a new account, an email with a code is on its way to it. Type the code below to finish. If you already have an account, sign in instead.";

async function withAccount(options, run) {
  const previousFocus = document.activeElement;
  const main = document.createElement("main");
  main.className = "app-main";
  document.body.append(main);
  const calls = [];
  const cleanup = signInView(main, {
    requestLink: async (email) => { calls.push(["email", email]); return { sent: true }; },
    verifyCode: async (email, code) => { calls.push(["code", email, code]); return { signedIn: true, returnTo: "#/" }; },
    signInWithPassword: async (email, password) => { calls.push(["signIn", email, password]); return { signedIn: true, returnTo: "#/" }; },
    createAccount: async (email, password) => { calls.push(["create", email, password]); return { signedIn: false, confirm: true }; },
    ...options });
  const q = (selector) => main.querySelector(selector);
  const view = { main, cleanup, calls, q,
    tabs: () => [...main.querySelectorAll('[role="tab"]')],
    shown: () => [...main.querySelectorAll('[role="tabpanel"]')].filter((panel) => !panel.hidden)
      .map((panel) => panel.dataset.signInPanel).join(","),
    signIn: { form: q(".app-sign-in-password"), email: q("#app-sign-in-password-email"), password: q("#app-sign-in-password"),
      status: q(".app-sign-in-password-status"), error: q(".app-sign-in-password-error") },
    byCode: { part: q("[data-sign-in-by-code]"), form: q(".app-sign-in-code"), email: q("#app-sign-in-code-email"),
      code: q("#app-sign-in-code"), send: q(".app-sign-in-code-send"), sendStatus: q(".app-sign-in-code-send-status"),
      sendError: q(".app-sign-in-code-send-error"), status: q(".app-sign-in-code-status"), error: q(".app-sign-in-code-error") },
    register: { form: q(".app-sign-in-register"), email: q("#app-sign-in-register-email"),
      password: q("#app-sign-in-register-password"), status: q(".app-sign-in-register-status"),
      error: q(".app-sign-in-register-error") },
    confirm: { form: q("[data-sign-in-register-code]"), code: q("#app-sign-in-register-code"),
      resend: q(".app-sign-in-register-resend"), status: q(".app-sign-in-register-code-status"),
      error: q(".app-sign-in-register-code-error") } };
  try { await run(view); }
  finally {
    cleanup(); main.remove();
    if (previousFocus?.isConnected && typeof previousFocus.focus === "function") previousFocus.focus();
  }
}

// Fills the Register form and sends it.
async function register(view, email = "new@example.com", password = "long enough") {
  view.register.email.value = email;
  view.register.password.value = password;
  submit(view.register.form);
  await settle();
}

testAsync("[sign-in account] with passwords, new accounts and codes on, the page has two tabs: Sign in, which is open, and Register", async (t) => {
  await withAccount({}, async ({ main, q, tabs, shown, byCode }) => {
    t.equal(q("h1").textContent, "Sign in");
    t.equal(q('[role="tablist"]').getAttribute("aria-label"), "Sign in or register");
    t.equal(tabs().map((tab) => tab.textContent).join(" | "), "Sign in | Register");
    for (const tab of tabs()) {
      t.equal(tab.type, "button", "pressing a tab submits nothing");
      t.equal(q(`#${tab.getAttribute("aria-controls")}`).getAttribute("aria-labelledby"), tab.id);
    }
    t.equal(shown(), "signin");
    t.equal(tabs().map((tab) => `${tab.getAttribute("aria-selected")}:${tab.tabIndex}`).join(" "), "true:0 false:-1",
      "the Tab key stops at the chosen tab only");
    // No tab and no form for the email's link. The email still carries one, and it still works.
    t.equal(q('[data-sign-in-tab="link"]'), null);
    t.equal(q("#app-sign-in-email"), null);
    // The way in without a password is folded under the password form, on the same tab.
    t.equal(byCode.part.open, false);
    t.equal(byCode.part.querySelector("summary").textContent, "Forgot your password, or never set one? Sign in with a code by email");
    t.assert(q('[data-sign-in-panel="signin"]').contains(byCode.part));
    t.assert(byCode.part.contains(byCode.send) && byCode.part.contains(byCode.code), "asking for the code and typing it are in one place");
    // A form inside a part that is folded away is not on the screen, although the browser keeps a box for it.
    const onScreen = () => [...main.querySelectorAll("form")]
      .filter((form) => form.offsetParent !== null && !form.closest("details:not([open])"));
    t.equal(onScreen().length, 1, "one form on the screen");
    t.assert(onScreen()[0].classList.contains("app-sign-in-password"));
    t.equal(main.querySelectorAll("h1, h2, .app-eyebrow").length, 1, "just one account heading");
    t.equal(q(".app-sign-in-password").getAttribute("aria-labelledby"), q("h1").id);
    t.equal(q(".app-sign-in-password-submit").textContent, "Sign in");
    t.equal(q("[data-sign-in-guest]").closest('[role="tabpanel"]'), null, "both tabs share the guest route");

    tabs()[1].click();
    t.equal(shown(), "register");
    t.equal(tabs().map((tab) => tab.getAttribute("aria-selected")).join(" "), "false true");
    t.equal(q("h1").textContent, "Create a player account");
    t.equal(q(".app-sign-in-register").getAttribute("aria-labelledby"), q("h1").id);
    t.equal(q(".app-sign-in-register-submit").textContent, "Create account");
    t.equal(q("#app-sign-in-register-password").getAttribute("autocomplete"), "new-password");
    t.equal(q("#app-sign-in-register-help").textContent, "At least 8 characters");
    t.equal(q("#app-sign-in-register-password").getAttribute("aria-describedby"), "app-sign-in-register-help");
    t.equal(q(".app-sign-in-next").textContent, "Next: check your email to confirm your account.");
    t.equal(q("[data-sign-in-register-code]").hidden, true, "no code is asked for before an account is made");
    t.equal(onScreen().length, 1);
    t.equal(q("[data-sign-in-guest]").textContent.replace(/\s+/g, " ").trim(),
      "Playing for an outside team at pickup? No account needed. Add your name on the session page. All sessions");
    t.equal(q("[data-sign-in-guest] a").getAttribute("href"), "#/sessions");
  });
  // The page can be opened on Register.
  await withAccount({ firstTab: "register" }, async ({ shown, q }) => {
    t.equal(shown(), "register");
    t.equal(q("h1").textContent, "Create a player account");
  });
  // Without new accounts, without the code or without passwords, the page is the one it was.
  for (const without of [{ createAccount: null }, { verifyCode: null }, { signInWithPassword: null }]) {
    await withAccount(without, async ({ main }) => {
      const what = Object.keys(without).join();
      t.equal(main.querySelector('[data-sign-in-tab="register"]'), null, what);
      t.assert(main.querySelector("#app-sign-in-email"), `${what}: the email link's form is there`);
    });
  }
});

testAsync("[sign-in account] guests can go straight back to a public session, never a private or malformed destination", async (t) => {
  const here = "#/sessions/c0380000-0000-4000-8000-000000000001";
  await withAccount({ firstTab: "register", returnTo: here }, async ({ q, tabs, calls }) => {
    t.equal(q("[data-sign-in-back]").textContent, "Back to session");
    t.equal(q("[data-sign-in-guest] a").textContent, "View session");
    for (const tab of tabs()) {
      tab.click();
      for (const link of [q("[data-sign-in-back]"), q("[data-sign-in-guest] a")]) {
        t.equal(link.getAttribute("href"), here);
        t.assert(link.offsetParent !== null, "the link is visible on either tab");
      }
    }
    t.equal(calls.length, 0);
  });
  for (const returnTo of [null, "#/identity", "#/sessions", "#/sessions/run", `${here}/check-in`, `${here}?tab=one`,
    "#/sessions/../sign-out", "#/sessions/%2f%2fexample.com", "https://example.com", "#//example.com", "javascript:alert(1)"]) {
    await withAccount({ returnTo }, async ({ q }) => {
      t.equal(q("[data-sign-in-back]"), null);
      t.equal(q("[data-sign-in-guest] a").getAttribute("href"), "#/sessions");
    });
  }
});

testAsync("[sign-in account] the arrow keys move between the two tabs", async (t) => {
  await withAccount({}, async ({ tabs, shown, q }) => {
    const press = (tab, key) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      tab.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const [signIn, register] = tabs();
    signIn.focus();
    t.equal(press(signIn, "ArrowRight"), true, "the page does not scroll sideways instead");
    t.equal(shown(), "register");
    t.equal(q("h1").textContent, "Create a player account");
    t.equal(document.activeElement, register, "the keyboard follows the tab");
    press(register, "ArrowRight");
    t.equal(shown(), "signin", "after the last tab comes the first");
    t.equal(q("h1").textContent, "Sign in");
    press(signIn, "End");
    t.equal(shown(), "register");
    press(register, "Home");
    t.equal(shown(), "signin");
    t.equal(press(signIn, "a"), false, "other keys are left alone");
    t.equal(shown(), "signin");
  });
});

testAsync("[sign-in account] Show and Hide act only on the current password, without submitting or copying it", async (t) => {
  await withAccount({}, async ({ tabs, main, signIn, register, calls }) => {
    const [loginTab, registerTab] = tabs();
    for (const [tab, otherTab, field, autocomplete] of [[loginTab, registerTab, signIn, "current-password"],
      [registerTab, loginTab, register, "new-password"]]) {
      tab.click();
      const toggle = field.form.querySelector(".app-sign-in-toggle");
      const password = field.password;
      t.equal(toggle.type, "button");
      t.equal(toggle.getAttribute("aria-controls"), password.id);
      t.equal(toggle.getAttribute("aria-label"), "Show password");
      t.equal(password.type, "password");
      password.value = "invented for the toggle";
      toggle.focus();
      toggle.click();
      t.equal(document.activeElement, toggle);
      t.equal(toggle.textContent, "Hide");
      t.equal(toggle.getAttribute("aria-label"), "Hide password");
      t.equal(password.type, "text");
      t.equal(password.autocomplete, autocomplete);
      t.assert(!main.textContent.includes(password.value) && !password.hasAttribute("value"));
      toggle.click();
      t.equal(toggle.textContent, "Show");
      t.equal(password.type, "password");
      toggle.click();
      otherTab.click();
      t.equal(password.type, "password", "leaving the tab masks its field");
      t.equal(toggle.getAttribute("aria-label"), "Show password");
      t.assert(password.value === "invented for the toggle", "the draft stays in the same field");
    }
    t.equal(calls.length, 0);
  });
});

testAsync("[sign-in account] signing in sends the trimmed email and the password as typed, and clears the password", async (t) => {
  await withAccount({}, async ({ signIn, calls }) => {
    signIn.email.value = "  member@example.com ";
    signIn.password.value = " two words! ";
    const toggle = signIn.form.querySelector(".app-sign-in-toggle");
    toggle.click();
    submit(signIn.form);
    t.equal(signIn.password.type, "password");
    t.equal(toggle.disabled, true);
    t.equal(signIn.status.textContent, "Signing in...");
    t.equal(signIn.form.getAttribute("aria-busy"), "true");
    await settle();
    t.equal(toggle.disabled, false);
    t.equal(JSON.stringify(calls), JSON.stringify([["signIn", "member@example.com", " two words! "]]));
    t.equal(signIn.status.textContent, "Signed in.");
    t.equal(signIn.password.value, "");
    t.equal(signIn.form.getAttribute("aria-busy"), "false");
  });
});

testAsync("[sign-in account] a refused password points to the code by email, and opens it with the address that was typed", async (t) => {
  await withAccount({ signInWithPassword: failing("password_failed") }, async ({ signIn, byCode }) => {
    signIn.email.value = "member@example.com";
    signIn.password.value = "not the password";
    submit(signIn.form);
    await settle();
    t.equal(signIn.error.textContent, "The email or password is not right. If this account has no password yet, sign in with a code by email, below, then set one in My identity.");
    t.equal(signIn.error.hidden, false);
    t.equal(document.activeElement, signIn.error, "the problem is read out");
    t.equal(signIn.status.textContent, "");
    t.equal(signIn.password.value, "", "the password is cleared");
    t.equal(byCode.part.open, true);
    t.equal(byCode.email.value, "member@example.com");
    t.assert(!signIn.form.textContent.includes("raw secret"), "an error's own text is never shown");
  });
  await withAccount({ signInWithPassword: failing("email_not_confirmed") }, async ({ signIn, byCode }) => {
    signIn.email.value = "new@example.com";
    signIn.password.value = "long enough";
    submit(signIn.form);
    await settle();
    t.equal(signIn.error.textContent, "This email address is not confirmed yet. Ask for a code by email, below, and type it to finish.");
    t.equal(byCode.part.open, true);
    t.equal(byCode.email.value, "new@example.com");
  });
  // Other problems keep their fixed sentences, and leave the code part closed.
  for (const [code, text] of [["rate_limited", "Too many attempts. Wait at least one minute, then try again."],
    ["password_missing", "Enter your password."], ["invalid_email", "Enter a valid email address."],
    ["auth_busy", "Another sign-in request is still finishing. Wait a moment, then try again."],
    ["anything else", "Sign-in could not be completed. Check your connection and try again."]]) {
    await withAccount({ signInWithPassword: failing(code) }, async ({ signIn, byCode }) => {
      submit(signIn.form);
      await settle();
      t.equal(signIn.error.textContent, text, code);
      t.equal(byCode.part.open, false, code);
    });
  }
  // An answer that carries an error is a failure too.
  await withAccount({ signInWithPassword: async () => ({ error: { code: "password_failed" } }) }, async ({ signIn }) => {
    submit(signIn.form);
    await settle();
    t.assert(signIn.error.textContent.startsWith("The email or password is not right."), signIn.error.textContent);
  });
});

testAsync("[sign-in account] the code by email: Send me the code and the code's field are in one place, and the code signs in", async (t) => {
  await withAccount({}, async ({ byCode, signIn, calls }) => {
    // Opening the part brings the address typed for the password.
    signIn.email.value = " member@example.com ";
    byCode.part.open = true;
    byCode.part.dispatchEvent(new Event("toggle"));
    t.equal(byCode.email.value, "member@example.com");
    byCode.send.click();
    t.equal(byCode.sendStatus.textContent, "Sending the email...");
    t.equal(byCode.send.disabled, true);
    byCode.send.click();
    await settle();
    t.equal(JSON.stringify(calls), JSON.stringify([["email", "member@example.com"]]), "asked for once");
    t.equal(byCode.sendStatus.textContent, CODE_REQUESTED);
    t.assert(byCode.sendStatus.classList.contains("app-success"));
    t.equal(byCode.send.textContent, "Send the code again");
    t.equal(byCode.send.disabled, false);
    t.equal(document.activeElement, byCode.code, "the code is what is typed next");
    byCode.code.value = "123456";
    submit(byCode.form);
    t.equal(byCode.status.textContent, "Checking the code...");
    await settle();
    t.equal(JSON.stringify(calls[1]), JSON.stringify(["code", "member@example.com", "123456"]));
    t.equal(byCode.status.textContent, "Signed in.");
    t.equal(byCode.code.value, "");
  });
  // With no address there is nothing to send to.
  await withAccount({}, async ({ byCode, calls }) => {
    byCode.part.open = true;
    byCode.send.click();
    await settle();
    t.equal(byCode.sendError.textContent, "Enter a valid email address.");
    t.equal(document.activeElement, byCode.email);
    t.equal(calls.length, 0);
  });
  // Enter in the email field asks for the email; with a code typed it is left to sign in.
  await withAccount({}, async ({ byCode, calls }) => {
    byCode.part.open = true;
    byCode.email.value = "member@example.com";
    const enter = () => {
      const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
      byCode.email.dispatchEvent(event);
      return event.defaultPrevented;
    };
    t.equal(enter(), true);
    await settle();
    t.equal(calls.length, 1);
    byCode.code.value = "123456";
    t.equal(enter(), false);
  });
  // Each problem selects fixed guidance.
  for (const [code, text] of [["rate_limited", "Please wait at least one minute before asking for another email. If you already asked for one, check your inbox and spam folder."],
    ["anything else", "The email could not be sent. Check your connection, wait at least one minute, and try again. If it still does not work, contact a CalBlue administrator."]]) {
    await withAccount({ requestLink: failing(code) }, async ({ byCode }) => {
      byCode.part.open = true;
      byCode.email.value = "member@example.com";
      byCode.send.click();
      await settle();
      t.equal(byCode.sendError.textContent, text, code);
      t.equal(byCode.sendStatus.textContent, "", code);
      t.equal(byCode.send.disabled, false, "it can be asked for again");
    });
  }
  for (const [code, text] of [["invalid_code", "Enter the code from the email. It has digits only."],
    ["rate_limited", "Too many attempts. Wait at least one minute, then request a new email and use its code."]]) {
    await withAccount({ verifyCode: failing(code) }, async ({ byCode }) => {
      byCode.part.open = true;
      byCode.email.value = "member@example.com";
      byCode.code.value = "12";
      submit(byCode.form);
      await settle();
      t.equal(byCode.error.textContent, text, code);
      t.equal(document.activeElement, byCode.error, code);
      t.assert(!byCode.form.textContent.includes("raw secret"), code);
    });
  }
});

testAsync("[sign-in account] registering: the account is made, then the email's code is typed on the same tab and signs in", async (t) => {
  await withAccount({ firstTab: "register" }, async (view) => {
    const { confirm, calls, shown } = view;
    view.register.email.value = "  new@example.com ";
    view.register.password.value = "long enough";
    view.q(".app-sign-in-register .app-sign-in-toggle").click();
    submit(view.register.form);
    t.equal(view.register.password.type, "password");
    t.equal(view.register.status.textContent, "Creating your account...");
    await settle();
    t.equal(JSON.stringify(calls), JSON.stringify([["create", "new@example.com", "long enough"]]));
    t.equal(view.register.status.textContent, REGISTER_SENT);
    t.assert(view.register.status.classList.contains("app-success"));
    t.equal(view.register.password.value, "", "the password is cleared");
    t.equal(confirm.form.hidden, false, "the field for the code appears");
    t.equal(confirm.form.querySelector("label").textContent, "Code from the email");
    t.equal(confirm.form.querySelector(".app-sign-in-register-code-submit").textContent, "Finish and sign in");
    t.equal(confirm.resend.textContent, "Send the code again");
    t.equal(document.activeElement, confirm.code, "and takes the keyboard");
    t.equal(shown(), "register", "on the tab where the account was made");
    // The code belongs to the address the account was made for, whatever is typed there afterwards.
    view.register.email.value = "someone-else@example.com";
    confirm.code.value = "654321";
    submit(confirm.form);
    t.equal(confirm.status.textContent, "Checking the code...");
    submit(confirm.form);
    await settle();
    t.equal(calls.length, 2, "checked once");
    t.equal(JSON.stringify(calls[1]), JSON.stringify(["code", "new@example.com", "654321"]));
    t.equal(confirm.status.textContent, "Signed in.");
    t.equal(confirm.code.value, "");
  });
  // Another email for the same address.
  await withAccount({ firstTab: "register" }, async (view) => {
    await register(view);
    view.confirm.resend.click();
    t.equal(view.confirm.resend.disabled, true);
    await settle();
    t.equal(JSON.stringify(view.calls[1]), JSON.stringify(["email", "new@example.com"]));
    t.equal(view.confirm.status.textContent, CODE_REQUESTED);
    t.equal(view.confirm.resend.disabled, false);
    t.equal(document.activeElement, view.confirm.code);
  });
  // A wrong code says so, and the field stays.
  await withAccount({ firstTab: "register", verifyCode: failing("anything") }, async (view) => {
    await register(view);
    view.confirm.code.value = "000000";
    submit(view.confirm.form);
    await settle();
    t.assert(view.confirm.error.textContent.startsWith("That code did not work."), view.confirm.error.textContent);
    t.equal(view.confirm.form.hidden, false);
    t.assert(!view.confirm.form.textContent.includes("raw secret"));
  });
  // On a project that confirms nothing, the new account is signed in at once.
  await withAccount({ firstTab: "register", createAccount: async () => ({ signedIn: true, returnTo: "#/" }) }, async (view) => {
    await register(view);
    t.equal(view.register.status.textContent, "Signed in.");
    t.equal(view.confirm.form.hidden, true);
  });
});

testAsync("[sign-in account] registering: each problem selects fixed guidance, the password is cleared, and no code is asked for", async (t) => {
  for (const [code, text] of [["password_weak", "Use a password of 8 to 72 characters."],
    ["password_refused", "That password was refused as too weak. Choose a longer or less common one."],
    ["account_exists", "This email address has an account already. Sign in instead."],
    ["sign_up_closed", "New accounts cannot be created right now. Contact a CalBlue administrator."],
    ["invalid_email", "Enter a valid email address."],
    ["rate_limited", "Too many attempts. Wait at least one minute, then try again."],
    ["anything else", "The account could not be created. Check your connection and try again."]]) {
    await withAccount({ firstTab: "register", createAccount: failing(code) }, async (view) => {
      await register(view);
      t.equal(view.register.error.textContent, text, code);
      t.equal(document.activeElement, view.register.error, code);
      t.equal(view.register.password.value, "", code);
      t.equal(view.confirm.form.hidden, true, code);
      t.assert(!view.register.form.textContent.includes("raw secret"), code);
    });
  }
});

testAsync("[sign-in account] a second press while an answer is awaited sends nothing; leaving the page clears the passwords and ignores the answer", async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let asked = 0;
  await withAccount({ signInWithPassword: async () => { asked += 1; await gate; return { signedIn: true, returnTo: "#/" }; } },
    async ({ main, signIn, register: form, cleanup }) => {
      signIn.email.value = "member@example.com";
      signIn.password.value = "long enough";
      submit(signIn.form);
      submit(signIn.form);
      await settle();
      t.equal(asked, 1);
      form.password.value = "typed and left";
      cleanup();
      t.equal(signIn.password.value, "", "no password stays on a page that was left");
      t.equal(form.password.value, "");
      t.equal([...main.querySelectorAll("input, button")].every((control) => control.disabled), true);
      release();
      await settle();
      t.equal(signIn.status.textContent, "Signing in...", "the late answer changes nothing");
      main.querySelector('[data-sign-in-tab="register"]').dispatchEvent(new MouseEvent("click", { bubbles: true }));
      t.equal(main.querySelector('[data-sign-in-panel="register"]').hidden, true, "a late press changes nothing either");
    });
});

testAsync("[sign-in account] the notices above the tabs: signed out, and a link that could not be used", async (t) => {
  await withAccount({ signedOut: true }, async ({ main, byCode }) => {
    t.equal(main.querySelector(".app-success").textContent, "You have been signed out on this device.");
    t.equal(byCode.part.open, false);
  });
  await withAccount({ callbackError: { code: "link_failed", message: "PRIVATE" } }, async ({ main, byCode, shown }) => {
    t.equal(main.querySelector('[role="alert"]').textContent.trim(),
      "That sign-in link has been used already or has expired. A link and its code work once, for one hour. Ask for a new email.");
    t.assert(!main.textContent.includes("PRIVATE"));
    t.equal(shown(), "signin");
    t.equal(byCode.part.open, true, "a new email is asked for here");
  });
});

testAsync("[sign-in account] a 360px page fits its container with touch-sized controls", async (t) => {
  await withAccount({ returnTo: "#/sessions/c0380000-0000-4000-8000-000000000001" }, async ({ main, q, tabs, byCode, signIn, register: form }) => {
    main.style.width = "360px";
    function checkForm({ form, email }) {
      const width = email.getBoundingClientRect().width;
      const submit = form.querySelector('button[type="submit"]').getBoundingClientRect();
      const toggle = form.querySelector(".app-sign-in-toggle").getBoundingClientRect();
      t.assert(width > 0 && Math.abs(submit.width - width) <= 1, "the primary action fills the row");
      t.assert(toggle.width >= 44 && toggle.height >= 44, "the password toggle is a full touch target");
    }
    checkForm(signIn);
    for (const link of [q("[data-sign-in-back]"), q("[data-sign-in-guest] a")]) {
      t.assert(link.getBoundingClientRect().height >= 44, "the session link is a full touch target");
    }
    t.assert(main.scrollWidth <= 360, `the page overflowed: ${main.scrollWidth}px`);
    const list = q('[role="tablist"]').getBoundingClientRect();
    const first = tabs()[0].getBoundingClientRect();
    for (const tab of tabs()) {
      const box = tab.getBoundingClientRect();
      t.assert(box.height >= 44, `${tab.textContent} is ${box.height}px high`);
      t.equal(box.top, first.top, "the tabs stand in one row");
      t.assert(tab.scrollWidth <= tab.clientWidth + 1, `${tab.textContent} does not fit its tab`);
    }
    t.assert(Math.abs(tabs()[1].getBoundingClientRect().right - list.right) <= 1, "the row is filled to its end");
    for (const control of [signIn.email, signIn.password, q(".app-sign-in-password-submit")]) {
      t.assert(parseFloat(getComputedStyle(control).minHeight) >= 44, control.id || control.className);
    }
    t.assert(parseFloat(getComputedStyle(signIn.password).fontSize) >= 16, "a phone must not zoom into the password field");
    t.assert(byCode.part.querySelector("summary").getBoundingClientRect().height >= 44, "the folded part's line is a full touch target");
    byCode.part.open = true;
    t.assert(main.scrollWidth <= 360, `with the code part open the page overflowed: ${main.scrollWidth}px`);
    for (const control of [byCode.email, byCode.code, byCode.send]) {
      t.assert(parseFloat(getComputedStyle(control).minHeight) >= 44, control.id || control.className);
    }
    tabs()[1].click();
    checkForm(form);
    t.assert(main.scrollWidth <= 360, `Register: the page overflowed: ${main.scrollWidth}px`);
    for (const control of [form.email, form.password, q(".app-sign-in-register-submit")]) {
      t.assert(parseFloat(getComputedStyle(control).minHeight) >= 44, control.id || control.className);
    }
    t.assert(parseFloat(getComputedStyle(form.password).fontSize) >= 16);
  });
});
