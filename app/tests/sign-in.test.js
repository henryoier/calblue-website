import { signInView } from "../views/sign-in.js";
import { testAsync } from "./runner.js";

// All email requests in this suite are local stubs. No authentication service or
// real mailbox is contacted. The DOM/focus/constraint checks require a browser.
async function withSignIn(options, run) {
  const originalFocus = document.activeElement;
  const main = document.createElement("main");
  main.className = "app-main";
  document.body.append(main);
  const cleanup = signInView(main, { requestLink: async () => ({ sent: true }), ...options });
  const elements = {
    main,
    cleanup,
    form: main.querySelector("form"),
    email: main.querySelector("input"),
    send: main.querySelector(".app-sign-in-submit"),
    retry: main.querySelector(".app-sign-in-retry"),
    status: main.querySelector(".app-sign-in-status"),
    error: main.querySelector(".app-sign-in-error"),
  };
  try {
    await run(elements);
  } finally {
    cleanup();
    main.remove();
    if (originalFocus?.isConnected && typeof originalFocus.focus === "function") originalFocus.focus();
  }
}

function submit(form) {
  const event = new Event("submit", { bubbles: true, cancelable: true });
  form.dispatchEvent(event);
  return event;
}

// Await the local request promise and the view's async continuation, without a
// timer or network dependency.
async function settle() {
  await Promise.resolve();
  await Promise.resolve();
}

testAsync("[sign-in] email form has a label, native validation, and delivery guidance", async (t) => {
  await withSignIn({}, async ({ main, form, email, send, retry, status }) => {
    t.equal(email.type, "email");
    t.assert(email.required, "email must be required");
    t.equal(email.autocomplete, "email");
    t.equal(email.getAttribute("inputmode"), "email");
    t.equal(main.querySelector("label").htmlFor, email.id);
    for (const id of email.getAttribute("aria-describedby").split(" ")) {
      t.assert(main.querySelector(`[id="${id}"]`), "input description must exist");
    }
    t.equal(form.getAttribute("aria-busy"), "false");
    t.equal(status.getAttribute("role"), "status");
    t.equal(status.getAttribute("aria-live"), "polite");
    t.assert(!send.disabled);
    t.assert(retry.hidden);
    t.assert(main.textContent.includes("same browser and on the same device"));
    t.assert(main.textContent.includes("Use only the latest link"));
    t.assert(main.textContent.includes("used once and expires"));
    t.assert(main.textContent.includes("one minute"));
    t.assert(!main.querySelector('input[type="password"]'));
  });
});

testAsync("[sign-in] missing and malformed emails never request a link", async (t) => {
  let calls = 0;
  await withSignIn({ requestLink: async () => { calls += 1; } }, async ({ form, email, send }) => {
    for (const value of ["", "not-an-email", "member@example.com other@example.com"]) {
      email.value = value;
      t.assert(!email.checkValidity());
      t.assert(submit(form).defaultPrevented, "the form must not navigate");
      await settle();
    }
    t.equal(calls, 0);
    t.assert(!send.disabled, "a validation error must not leave the form busy");
    t.equal(form.getAttribute("aria-busy"), "false");
  });
});

testAsync("[sign-in] one pending request disables duplicates and then announces generic success", async (t) => {
  const calls = [];
  let release;
  await withSignIn({ requestLink: (email) => {
    calls.push(email);
    return new Promise((resolve) => { release = resolve; });
  } }, async ({ form, email, send, retry, status }) => {
    email.value = "  demo.member@example.com  ";
    t.assert(submit(form).defaultPrevented);
    submit(form);
    t.equal(calls.length, 1);
    t.equal(calls[0], "demo.member@example.com");
    t.equal(form.getAttribute("aria-busy"), "true");
    t.assert(send.disabled);
    t.assert(email.readOnly);
    t.assert(retry.hidden);
    release({ sent: true, message: "PRIVATE ACCOUNT EXISTS" });
    await settle();
    t.equal(form.getAttribute("aria-busy"), "false");
    t.assert(send.disabled, "success requires deliberate retry before sending again");
    t.assert(!retry.hidden);
    t.assert(status.textContent.includes("If this email address can receive"));
    t.assert(!status.textContent.includes("PRIVATE ACCOUNT EXISTS"));
    t.assert(!status.textContent.includes("demo.member@example.com"));
    t.equal(document.activeElement, status, "success must have a focused accessible message");
    submit(form);
    t.equal(calls.length, 1, "submitting again after success must not auto-resend");
  });
});

testAsync("[sign-in] request-another restores the email field without automatically resending", async (t) => {
  let calls = 0;
  await withSignIn({ requestLink: async () => { calls += 1; return { sent: true }; } }, async ({ form, email, send, retry, status }) => {
    email.value = "first@example.com";
    submit(form);
    await settle();
    retry.click();
    t.equal(calls, 1);
    t.equal(email.value, "first@example.com");
    t.assert(!email.readOnly);
    t.assert(!send.disabled);
    t.assert(retry.hidden);
    t.equal(status.textContent, "");
    t.equal(document.activeElement, email);
    email.value = "second@example.com";
    submit(form);
    await settle();
    t.equal(calls, 2, "a deliberate submit may ask the service to resend");
  });
});

testAsync("[sign-in] raw request errors are not displayed and a retry remains possible", async (t) => {
  let calls = 0;
  const privateDetail = '<img src=x onerror="alert(1)"> account already exists: secret@example.com';
  await withSignIn({ requestLink: async () => {
    calls += 1;
    if (calls === 1) throw new Error(privateDetail);
    return { sent: true };
  } }, async ({ main, form, email, send, error, status }) => {
    email.value = "demo@example.com";
    submit(form);
    await settle();
    t.assert(!error.hidden);
    t.equal(error.getAttribute("role"), "alert");
    t.assert(error.textContent.includes("wait at least one minute"));
    t.assert(!main.textContent.includes(privateDetail));
    t.assert(!main.textContent.includes("secret@example.com"));
    t.equal(main.querySelector("img"), null);
    t.equal(document.activeElement, error);
    t.assert(!send.disabled);
    t.assert(!email.readOnly);
    t.equal(form.getAttribute("aria-busy"), "false");
    submit(form);
    await settle();
    t.equal(calls, 2);
    t.assert(error.hidden);
    t.equal(error.textContent, "");
    t.assert(status.textContent.includes("If this email address"));
  });
});

testAsync("[sign-in] recognized request codes select only fixed actionable guidance", async (t) => {
  const cases = [
    ["invalid_email", "Enter a valid email address"],
    ["storage_unavailable", "Allow browser storage"],
    ["unsupported_origin", "official CalBlue members app"],
    ["rate_limited", "wait at least one minute"],
    ["auth_busy", "Another sign-in request"],
    ["request_failed", "Check your connection"],
    ["unknown", "Check your connection"],
  ];
  for (const [code, expected] of cases) {
    await withSignIn({ requestLink: async () => { throw { code, message: "PRIVATE DETAIL" }; } }, async ({ form, email, error }) => {
      email.value = "demo@example.com";
      submit(form);
      await settle();
      t.assert(error.textContent.includes(expected), `${code} should give the expected recovery step`);
      t.assert(!error.textContent.includes("PRIVATE DETAIL"));
    });
  }
});

testAsync("[sign-in] returned error objects are failures, not false success", async (t) => {
  await withSignIn({ requestLink: async () => ({ error: { message: "PRIVATE", code: "rate_limited" } }) }, async ({ form, email, error, status, retry }) => {
    email.value = "demo@example.com";
    submit(form);
    await settle();
    t.assert(!error.hidden);
    t.assert(error.textContent.includes("wait at least one minute"));
    t.equal(status.textContent, "");
    t.assert(retry.hidden);
  });
});

testAsync("[sign-in] unavailable clients disable the form and cannot request email", async (t) => {
  let calls = 0;
  for (const options of [
    { available: false, requestLink: async () => { calls += 1; } },
    { available: true, requestLink: undefined },
  ]) {
    await withSignIn(options, async ({ main, form, email, send }) => {
      t.assert(email.disabled);
      t.assert(send.disabled);
      t.assert(main.textContent.includes("Sign-in is temporarily unavailable"));
      email.value = "demo@example.com";
      submit(form);
      await settle();
    });
  }
  t.equal(calls, 0);
});

testAsync("[sign-in] signed-out and callback failure notices use code-owned text", async (t) => {
  const rawError = '<script>alert(1)</script> PRIVATE CALLBACK TOKEN';
  await withSignIn({ signedOut: true, callbackError: rawError }, async ({ main, form }) => {
    t.assert(main.textContent.includes("signed out on this device"));
    t.assert(main.textContent.includes("That sign-in link could not be used"));
    t.assert(main.textContent.includes("Request a new link below"));
    t.assert(!main.textContent.includes("PRIVATE CALLBACK TOKEN"));
    t.equal(main.querySelector("script"), null);
    t.assert(form, "the failure state must still offer a new link");
  });
  for (const [code, expected] of [
    ["storage_unavailable", "Allow browser storage"],
    ["unsupported_origin", "official CalBlue members app"],
    ["callback_failed", "That sign-in link could not be used"],
  ]) {
    await withSignIn({ callbackError: { code, message: rawError } }, async ({ main }) => {
      t.assert(main.textContent.includes(expected));
      t.assert(!main.textContent.includes("PRIVATE CALLBACK TOKEN"));
    });
  }
});

testAsync("[sign-in] authenticated users get a continue link instead of an email form", async (t) => {
  await withSignIn({ authenticated: true, signedOut: true, returnTo: "#/games/demo?tab=details" }, async ({ main, form }) => {
    t.equal(form, null);
    t.assert(main.textContent.includes("already signed in"));
    t.assert(!main.textContent.includes("signed out on this device"));
    t.equal(main.querySelector("a").getAttribute("href"), "#/games/demo?tab=details");
  });
});

testAsync("[sign-in] a failed callback remains visible when an existing account is signed in", async (t) => {
  await withSignIn({ authenticated: true, callbackError: { code: "callback_failed", message: "PRIVATE CALLBACK TOKEN" }, returnTo: "#/identity" }, async ({ main, form }) => {
    const notice = main.querySelector('[role="alert"]');
    t.assert(notice.textContent.includes("That sign-in link could not be used"));
    t.assert(notice.textContent.includes("existing account is still signed in"));
    t.assert(!notice.textContent.includes("PRIVATE CALLBACK TOKEN"));
    t.assert(!notice.textContent.includes("below"), "an authenticated route does not have an email form below");
    t.equal(notice.querySelector("a").getAttribute("href"), "#/sign-out");
    t.equal(main.querySelector(".app-link-primary").getAttribute("href"), "#/identity");
    t.equal(form, null, "the failed link must not silently replace or resubmit the existing session");
  });
});

testAsync("[sign-in] continue rendering cannot turn untrusted destinations into external URLs", async (t) => {
  for (const returnTo of ["https://example.com", "//example.com", "javascript:alert(1)", "#//example.com", "#/bad\\path", "#/bad\npath", null]) {
    await withSignIn({ authenticated: true, returnTo }, async ({ main }) => {
      t.equal(main.querySelector("a").getAttribute("href"), "#/", "invalid destination must fall back to members home");
    });
  }
  const returnTo = '#/games?text=" onclick="alert(1)';
  await withSignIn({ authenticated: true, returnTo }, async ({ main }) => {
    const link = main.querySelector("a");
    t.equal(link.getAttribute("href"), returnTo);
    t.equal(link.getAttribute("onclick"), null, "fragment contents must remain escaped attributes");
  });
});

testAsync("[sign-in] leaving a pending request ignores success and never focuses another route", async (t) => {
  let current = true;
  let release;
  await withSignIn({ context: { isCurrent: () => current }, requestLink: () => new Promise((resolve) => { release = resolve; }) }, async ({ main, form, email, status }) => {
    email.value = "demo@example.com";
    submit(form);
    current = false;
    const nextView = document.createElement("button");
    nextView.textContent = "Next route";
    main.replaceChildren(nextView);
    nextView.focus();
    release({ sent: true });
    await settle();
    t.equal(main.textContent, "Next route");
    t.equal(document.activeElement, nextView);
    t.equal(status.textContent, "Requesting your sign-in link...", "stale status must not be updated");
  });
});

testAsync("[sign-in] replaced content also fences errors without a router context", async (t) => {
  let rejectRequest;
  await withSignIn({ requestLink: () => new Promise((_resolve, reject) => { rejectRequest = reject; }) }, async ({ main, form, email, error }) => {
    email.value = "demo@example.com";
    submit(form);
    main.textContent = "Replacement view";
    rejectRequest(new Error("PRIVATE DETAIL"));
    await settle();
    t.equal(main.textContent, "Replacement view");
    t.assert(error.hidden, "detached error state must not receive a late response");
  });
});

testAsync("[sign-in] cleanup is idempotent and ignores a pending response", async (t) => {
  let release;
  let calls = 0;
  await withSignIn({ requestLink: () => {
    calls += 1;
    return new Promise((resolve) => { release = resolve; });
  } }, async ({ cleanup, form, email, send, retry, status }) => {
    email.value = "demo@example.com";
    submit(form);
    cleanup();
    cleanup();
    t.assert(email.disabled);
    t.assert(send.disabled);
    t.assert(retry.disabled);
    t.assert(!submit(form).defaultPrevented, "cleanup must remove its submit listener");
    release({ sent: true });
    await settle();
    t.equal(calls, 1);
    t.equal(status.textContent, "Requesting your sign-in link...");
    t.assert(retry.hidden);
  });
});

testAsync("[sign-in] abort removes listeners and suppresses a delayed rejection", async (t) => {
  const controller = new AbortController();
  let rejectRequest;
  await withSignIn({ context: { signal: controller.signal, isCurrent: () => true }, requestLink: () => new Promise((_resolve, reject) => { rejectRequest = reject; }) }, async ({ form, email, send, error }) => {
    email.value = "demo@example.com";
    submit(form);
    controller.abort();
    t.assert(send.disabled);
    t.assert(!submit(form).defaultPrevented);
    rejectRequest(new Error("PRIVATE DETAIL"));
    await settle();
    t.assert(error.hidden);
  });
});

testAsync("[sign-in] an already-stale view does not replace existing content", async (t) => {
  const main = document.createElement("main");
  main.textContent = "Current route";
  const controller = new AbortController();
  controller.abort();
  for (const context of [{ isCurrent: () => false }, { signal: controller.signal }]) {
    const cleanup = signInView(main, { context });
    t.equal(main.textContent, "Current route");
    cleanup();
  }
});

testAsync("[sign-in] a 360px form fits its container with touch-sized controls", async (t) => {
  await withSignIn({}, async ({ main, email, send }) => {
    main.style.width = "360px";
    t.assert(main.scrollWidth <= 360, `sign-in form overflowed: ${main.scrollWidth}px`);
    t.assert(parseFloat(getComputedStyle(email).minHeight) >= 44);
    t.assert(parseFloat(getComputedStyle(send).minHeight) >= 44);
    t.assert(parseFloat(getComputedStyle(email).fontSize) >= 16, "mobile email input should not trigger text zoom");
  });
});

// Sign-in with the code the email carries. Offered only when the view is given verifyCode.
async function withCode(options, run) {
  const main = document.createElement("main");
  main.className = "app-main";
  document.body.append(main);
  const calls = [];
  const cleanup = signInView(main, { requestLink: async () => ({ sent: true }),
    verifyCode: async (email, code) => { calls.push([email, code]); return { signedIn: true, returnTo: "#/" }; }, ...options });
  const form = main.querySelector(".app-sign-in-code");
  // The code form is behind its tab: open it, as a person would before typing into it.
  main.querySelector('[data-sign-in-tab="code"]')?.click();
  const elements = { main, cleanup, calls, form,
    email: form?.querySelector('input[name="email"]'), code: form?.querySelector('input[name="code"]'),
    send: form?.querySelector(".app-sign-in-code-send"), sendStatus: form?.querySelector(".app-sign-in-code-send-status"),
    sendError: form?.querySelector(".app-sign-in-code-send-error"),
    button: form?.querySelector(".app-sign-in-code-submit"), status: form?.querySelector(".app-sign-in-code-status"),
    error: form?.querySelector(".app-sign-in-code-error") };
  try { await run(elements); } finally { cleanup(); main.remove(); }
}

testAsync("[sign-in code] without the option the page has the one form it always had", async (t) => {
  await withSignIn({}, async ({ main }) => {
    t.equal(main.querySelectorAll("form").length, 1);
    t.equal(main.querySelector(".app-sign-in-code"), null);
    t.equal(main.querySelector('[role="tablist"]'), null, "one way to sign in needs no tabs");
    t.assert(!main.textContent.includes("code from the email"), "no mention of a code the emails do not carry");
  });
  await withCode({ verifyCode: null }, async ({ form }) => { t.equal(form, null); });
  await withCode({ available: false }, async ({ form }) => { t.equal(form, null); });
  await withCode({ authenticated: true }, async ({ form }) => { t.equal(form, null); });
});

testAsync("[sign-in code] the form on the Email code tab sends the email and the code, and says what happened", async (t) => {
  await withCode({}, async ({ main, form, email, code, button, status, error, calls }) => {
    t.equal(main.querySelectorAll("form").length, 2);
    t.equal([...main.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent).join(" | "), "Email link | Email code");
    t.equal(main.querySelector('[data-sign-in-panel="code"]').hidden, false, "the helper opened the code's tab");
    t.equal(main.querySelector('[data-sign-in-panel="link"]').hidden, true);
    t.equal(main.querySelector("#app-sign-in-code-title").textContent, "Type the code from the email");
    const about = form.querySelector("p").textContent;
    t.assert(about.startsWith("Enter your email address and press Send me the code."), about);
    t.assert(about.includes("instead of opening the link") && about.includes("opening the link uses the code up"), about);
    t.assert(!/six|\d+[- ]digit/i.test(form.textContent), "the page names no code length: the project decides it");
    t.equal(main.querySelector('label[for="app-sign-in-code"]').textContent, "Code from the email");
    t.equal(code.getAttribute("inputmode"), "numeric");
    t.equal(code.getAttribute("autocomplete"), "one-time-code");
    t.equal(button.textContent, "Sign in with the code");
    email.value = "  member@example.com ";
    code.value = "123456";
    submit(form);
    t.equal(status.textContent, "Checking the code...");
    t.equal(button.disabled, true);
    await settle();
    t.equal(JSON.stringify(calls), JSON.stringify([["member@example.com", "123456"]]));
    t.equal(status.textContent, "Signed in.");
    t.equal(error.hidden, true);
    t.equal(code.value, "", "the used code is not left on the page");
    t.equal(button.disabled, false);
  });
});

testAsync("[sign-in code] the Email code tab sends the email itself, then takes its code", async (t) => {
  const asked = [];
  await withCode({ requestLink: async (email) => { asked.push(email); return { sent: true }; } },
    async ({ form, email, code, send, sendStatus, sendError, calls }) => {
      t.equal(send.textContent, "Send me the code");
      t.equal(send.type, "button", "pressing it does not check a code");
      t.equal(send.disabled, false);
      t.assert(send.compareDocumentPosition(code) & Node.DOCUMENT_POSITION_FOLLOWING, "the button stands between the address and the code");
      // With no address there is nothing to send to.
      send.click();
      await settle();
      t.equal(asked.length, 0);
      t.equal(sendError.textContent, "Enter a valid email address.");
      t.equal(sendError.hidden, false);
      t.equal(document.activeElement, email);
      email.value = "  member@example.com ";
      send.click();
      t.equal(sendStatus.textContent, "Sending the email...");
      t.equal(send.disabled, true);
      t.equal(sendError.hidden, true, "the earlier problem is gone");
      await settle();
      t.equal(JSON.stringify(asked), JSON.stringify(["member@example.com"]), "the same request as the Email link tab makes");
      t.equal(sendStatus.textContent, "If this email address can receive a sign-in email, it will arrive shortly. Check your inbox and spam folder, then type its code here. Wait at least one minute before asking for another email.");
      t.assert(sendStatus.classList.contains("app-success"));
      t.equal(send.textContent, "Send the code again");
      t.equal(send.disabled, false);
      t.equal(document.activeElement, code, "the code is typed next");
      code.value = "123456";
      submit(form);
      await settle();
      t.equal(JSON.stringify(calls), JSON.stringify([["member@example.com", "123456"]]));
      send.click();
      await settle();
      t.equal(asked.length, 2, "the email can be asked for again");
    });
  await withCode({ requestLink: null }, async ({ send }) => { t.equal(send.disabled, true, "with nothing to ask with, the button is off"); });
});

testAsync("[sign-in code] Enter in the email field sends the email; with a code typed it is left to sign in", async (t) => {
  const asked = [];
  await withCode({ requestLink: async (email) => { asked.push(email); return { sent: true }; } }, async ({ email, code, calls }) => {
    const press = () => {
      const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
      email.dispatchEvent(event);
      return event.defaultPrevented;
    };
    email.value = "member@example.com";
    t.equal(press(), true, "an empty code is not sent to be checked");
    await settle();
    t.equal(asked.length, 1);
    t.equal(calls.length, 0);
    code.value = "123456";
    t.equal(press(), false, "with a code typed, Enter signs in as in any form");
    await settle();
    t.equal(asked.length, 1);
  });
});

testAsync("[sign-in code] a refused request for the email selects fixed guidance, and raw errors are never shown", async (t) => {
  const cases = [["invalid_email", "Enter a valid email address."],
    ["rate_limited", "Please wait at least one minute before asking for another email. If you already asked for one, check your inbox and spam folder."],
    ["auth_busy", "Another sign-in request is still finishing. Wait at least one minute, then try again."],
    ["unsupported_origin", "Sign-in is not available at this website address. Open the official CalBlue members app or contact a CalBlue administrator for the correct link."],
    ["something_else", "The email could not be sent. Check your connection, wait at least one minute, and try again. If it still does not work, contact a CalBlue administrator."]];
  for (const [code, text] of cases) {
    const requestLink = async () => { const error = new Error("raw secret@example.com detail"); error.code = code; throw error; };
    await withCode({ requestLink }, async ({ email, send, sendStatus, sendError }) => {
      email.value = "member@example.com";
      send.click();
      await settle();
      t.equal(sendError.textContent, text, code);
      t.equal(sendError.hidden, false);
      t.equal(document.activeElement, sendError, code);
      t.equal(sendStatus.textContent, "");
      t.equal(send.disabled, false, "another try is possible");
      t.equal(send.textContent, "Send me the code");
    });
  }
  await withCode({ requestLink: async () => ({ error: { code: "rate_limited" } }) }, async ({ email, send, sendError }) => {
    email.value = "member@example.com";
    send.click();
    await settle();
    t.assert(sendError.textContent.startsWith("Please wait at least one minute before asking for another email."), "a returned error object is a failure");
  });
});

testAsync("[sign-in code] a second press while the email is being sent sends nothing, and leaving the page ignores the answer", async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let requests = 0;
  await withCode({ requestLink: async () => { requests += 1; await gate; return { sent: true }; } },
    async ({ email, send, sendStatus, cleanup }) => {
      email.value = "member@example.com";
      send.click();
      send.click();
      email.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await settle();
      t.equal(requests, 1);
      cleanup();
      t.equal(send.disabled, true, "the button is switched off with the page");
      release();
      await settle();
      t.equal(sendStatus.textContent, "Sending the email...", "the late answer changed nothing");
      t.equal(send.textContent, "Send me the code");
    });
});

testAsync("[sign-in code] the address a link was requested for is filled in for the code", async (t) => {
  await withCode({}, async ({ main, email }) => {
    main.querySelector('[data-sign-in-tab="link"]').click();
    const first = main.querySelector("form");
    t.equal(first.id, "", "the first form is the one that asks for a link");
    t.equal(first.closest('[role="tabpanel"]').hidden, false);
    first.querySelector("input").value = "member@example.com";
    submit(first);
    await settle();
    t.equal(email.value, "member@example.com");
    t.assert(first.querySelector(".app-sign-in-status").textContent.endsWith("you can type it on the Email code tab instead of opening the link."), "the answer says where the code goes");
    email.value = "other@example.com";
    main.querySelector(".app-sign-in-retry").click();
    first.querySelector("input").value = "third@example.com";
    submit(first);
    await settle();
    t.equal(email.value, "other@example.com", "an address the person typed is kept");
  });
});

testAsync("[sign-in code] each problem selects fixed guidance, and raw errors are never shown", async (t) => {
  const cases = [["invalid_email", "Enter the email address the code was sent to."],
    ["invalid_code", "Enter the code from the email. It has digits only."],
    ["rate_limited", "Too many attempts. Wait at least one minute, then request a new email and use its code."],
    ["auth_busy", "Another sign-in request is still finishing. Wait a moment, then try again."],
    ["code_failed", "That code did not work. Check it against the newest email for this address. A code works once, and opening the link in the same email uses it up: if you opened the link, request a new email and type its code without opening the link."],
    ["something_else", "That code did not work. Check it against the newest email for this address. A code works once, and opening the link in the same email uses it up: if you opened the link, request a new email and type its code without opening the link."]];
  for (const [code, text] of cases) {
    const verifyCode = async () => { const error = new Error("raw secret@example.com detail"); error.code = code; throw error; };
    await withCode({ verifyCode }, async ({ form, error, status, button }) => {
      submit(form);
      await settle();
      t.equal(error.textContent, text, code);
      t.equal(error.hidden, false);
      t.equal(document.activeElement, error, code);
      t.equal(status.textContent, "");
      t.equal(button.disabled, false, "another try is possible");
    });
  }
  await withCode({ verifyCode: async () => ({ error: { code: "invalid_code" } }) }, async ({ form, error }) => {
    submit(form);
    await settle();
    t.equal(error.textContent, "Enter the code from the email. It has digits only.", "a returned error object is a failure");
  });
});

testAsync("[sign-in code] a second press while checking sends nothing, and leaving the page ignores the answer", async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let calls = 0;
  await withCode({ verifyCode: async () => { calls += 1; await gate; return { signedIn: true, returnTo: "#/" }; } },
    async ({ form, status, cleanup, email, code, button }) => {
      submit(form);
      submit(form);
      await settle();
      t.equal(calls, 1);
      cleanup();
      t.equal(email.disabled && code.disabled && button.disabled, true, "the form is switched off with the page");
      release();
      await settle();
      t.equal(status.textContent, "Checking the code...", "the late answer changed nothing");
    });
});
