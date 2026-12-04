import * as auth from "../js/auth.js";
import { authLogicTests, authTestEnvironment } from "./auth.logic.js";
import { test, testAsync, equal, assert } from "./runner.js";

authLogicTests(auth, { test, equal, assert });

const pendingKey = "calblue.magic-link.v1";
function authClient() {
  const calls = { links: [], exchanges: [] };
  return {
    calls,
    auth: {
      async signInWithOtp(options) { calls.links.push(options); return { error: null }; },
      async exchangeCodeForSession(code) {
        calls.exchanges.push(code);
        return { data: { session: { access_token: "synthetic-session", user: { id: "one" } } }, error: null };
      },
    },
  };
}
function pending(environment, returnTo = "#/identity", age = 0) {
  environment.storage.setItem(pendingKey, JSON.stringify({ version: 1, createdAt: environment.clock - age, returnTo }));
}
async function rejectsCode(promise, code, t) {
  let error;
  try { await promise; } catch (caught) { error = caught; }
  t.equal(error?.code, code);
  return error;
}
function deferredAuth() {
  let resolve;
  const promise = new Promise((yes) => { resolve = yes; });
  return { promise, resolve };
}

testAsync("[auth] requesting a link uses only validated email, exact redirect and explicit signup option", async (t) => {
  const environment = authTestEnvironment({ hash: "#/sign-in?returnTo=https://evil.example" });
  const client = authClient();
  const flow = auth.createAuthFlow(environment);
  const result = await flow.requestLink(client, "  Member+club@EXAMPLE.COM  ", "#/identity");
  t.equal(result.sent, true);
  t.equal(client.calls.links.length, 1);
  t.equal(client.calls.links[0].email, "Member+club@example.com");
  t.equal(client.calls.links[0].options.emailRedirectTo, "http://localhost:8080/app/");
  t.equal(client.calls.links[0].options.shouldCreateUser, true);
  t.equal(Object.keys(client.calls.links[0].options).sort().join(","), "emailRedirectTo,shouldCreateUser");
  const stored = environment.storage.getItem(pendingKey);
  t.equal(JSON.parse(stored).returnTo, "#/identity");
  t.assert(!stored.includes("Member") && !stored.includes("example.com") && !stored.includes("synthetic-session"));
});

testAsync("[auth] invalid email and unsupported origins never request email", async (t) => {
  const client = authClient();
  const valid = auth.createAuthFlow(authTestEnvironment());
  await rejectsCode(valid.requestLink(client, "not-an-email"), "invalid_email", t);
  const wrongOrigin = auth.createAuthFlow(authTestEnvironment({ origin: "http://127.0.0.1:8080" }));
  await rejectsCode(wrongOrigin.requestLink(client, "member@example.com"), "unsupported_origin", t);
  t.equal(client.calls.links.length, 0);
});

testAsync("[auth] blocked or non-persistent storage prevents an unusable PKCE email", async (t) => {
  for (const storage of [null, { setItem() { throw new Error("quota details"); } },
    { setItem() {}, getItem() { return null; }, removeItem() {} }]) {
    const client = authClient();
    const environment = authTestEnvironment();
    environment.storage = storage;
    await rejectsCode(auth.createAuthFlow(environment).requestLink(client, "member@example.com"), "storage_unavailable", t);
    t.equal(client.calls.links.length, 0);
  }
});

testAsync("[auth] concurrent requests send one email and a stored cooldown covers reloads", async (t) => {
  const environment = authTestEnvironment();
  const client = authClient();
  const wait = deferredAuth();
  client.auth.signInWithOtp = async (request) => { client.calls.links.push(request); return wait.promise; };
  const flow = auth.createAuthFlow(environment);
  const first = flow.requestLink(client, "member@example.com");
  await rejectsCode(flow.requestLink(client, "someone@example.com"), "auth_busy", t);
  wait.resolve({ error: null });
  await first;
  await rejectsCode(auth.createAuthFlow(environment).requestLink(client, "member@example.com"), "rate_limited", t);
  t.equal(client.calls.links.length, 1);
  environment.clock += 60000;
  await flow.requestLink(client, "member@example.com", "https://evil.example");
  t.equal(client.calls.links.length, 2);
  t.equal(JSON.parse(environment.storage.getItem(pendingKey)).returnTo, "#/");
});

testAsync("[auth] failed requests also cool down and provider details never reach callers", async (t) => {
  const environment = authTestEnvironment();
  const client = authClient();
  client.auth.signInWithOtp = async () => ({ error: { message: "UNTRUSTED private provider detail", status: 500 } });
  const flow = auth.createAuthFlow(environment);
  const error = await rejectsCode(flow.requestLink(client, "member@example.com"), "request_failed", t);
  t.assert(!error.message.includes("UNTRUSTED"));
  t.equal(error.cause, undefined);
  await rejectsCode(flow.requestLink(client, "member@example.com"), "rate_limited", t);
  environment.clock += 60000;
  client.auth.signInWithOtp = async () => ({ error: { status: 429, message: "UNTRUSTED" } });
  await rejectsCode(flow.requestLink(client, "member@example.com"), "rate_limited", t);
});

testAsync("[auth] valid callbacks exchange once and restore only the stored validated destination", async (t) => {
  const environment = authTestEnvironment({ search: "?code=synthetic-code_123&next=https://evil.example", hash: "#/admin/audit" });
  pending(environment, "#/identity");
  const flow = auth.createAuthFlow(environment);
  const client = authClient();
  const first = flow.completeCallback(client);
  const second = flow.completeCallback(client);
  t.equal(first, second);
  const result = await first;
  t.equal(result.handled, true);
  t.equal(result.returnTo, "#/identity");
  t.equal(result.error, undefined);
  t.equal(client.calls.exchanges.length, 1);
  t.equal(client.calls.exchanges[0], "synthetic-code_123");
  t.equal(environment.storage.getItem(pendingKey), null);
  t.equal(await flow.completeCallback(client), result);
  t.equal(client.calls.exchanges.length, 1);
});

testAsync("[auth] SDK loader failure preserves the callback until a usable client exists", async (t) => {
  const environment = authTestEnvironment({ search: "?code=synthetic-code_123" });
  pending(environment);
  const flow = auth.createAuthFlow(environment);
  await rejectsCode(flow.completeCallback(null), "request_failed", t);
  const client = authClient();
  t.equal((await flow.completeCallback(client)).returnTo, "#/identity");
  t.equal(client.calls.exchanges.length, 1);
});

testAsync("[auth] no pending same-browser request, stale state and unsafe destinations fail before exchange", async (t) => {
  for (const state of ["missing", "expired", "future", "unsafe", "malformed"]) {
    const environment = authTestEnvironment({ search: "?code=synthetic-code_123" });
    if (state === "expired") pending(environment, "#/identity", 3600001);
    if (state === "future") pending(environment, "#/identity", -1);
    if (state === "unsafe") pending(environment, "https://evil.example");
    if (state === "malformed") environment.storage.setItem(pendingKey, "not-json");
    const client = authClient();
    const result = await auth.createAuthFlow(environment).completeCallback(client);
    t.equal(result.code, "callback_failed");
    t.assert(result.error.includes("same browser"));
    t.equal(client.calls.exchanges.length, 0);
  }
});

testAsync("[auth] implicit tokens and provider errors are scrubbed and never exchanged", async (t) => {
  for (const url of [{ hash: "#access_token=synthetic&refresh_token=private" },
    { search: "?error_description=UNTRUSTED", hash: "#code=synthetic" },
    { search: "?code=a&code=b" }]) {
    const environment = authTestEnvironment(url);
    pending(environment);
    const client = authClient();
    const flow = auth.createAuthFlow(environment);
    const result = await flow.completeCallback(client);
    t.equal(result.code, "callback_invalid");
    t.assert(!result.error.includes("UNTRUSTED"));
    t.equal(client.calls.exchanges.length, 0);
    t.equal(environment.replacements.length, 1);
  }
});

testAsync("[auth] exchange failures are not replayed and allow requesting a new link", async (t) => {
  const environment = authTestEnvironment({ search: "?code=synthetic-code_123" });
  pending(environment);
  const client = authClient();
  client.auth.exchangeCodeForSession = async (code) => {
    client.calls.exchanges.push(code);
    return { data: null, error: { message: "UNTRUSTED verifier details", code: "bad_code_verifier" } };
  };
  const flow = auth.createAuthFlow(environment);
  const result = await flow.completeCallback(client);
  t.equal(result.code, "callback_failed");
  t.equal(result.returnTo, "#/identity", "recovery preserves the validated intended destination");
  t.assert(!result.error.includes("UNTRUSTED"));
  t.equal(await flow.completeCallback(client), result);
  t.equal(client.calls.exchanges.length, 1);
  await flow.requestLink(client, "member@example.com");
  t.equal(client.calls.links.length, 1);
});

testAsync("[auth] thrown exchange errors and empty session responses stay generic", async (t) => {
  for (const throws of [true, false]) {
    const environment = authTestEnvironment({ search: "?code=synthetic-code_123" });
    pending(environment);
    const client = authClient();
    client.auth.exchangeCodeForSession = async () => {
      if (throws) throw new Error("UNTRUSTED transport detail");
      return { data: { session: null }, error: null };
    };
    const result = await auth.createAuthFlow(environment).completeCallback(client);
    t.equal(result.code, "callback_failed");
    t.assert(!result.error.includes("UNTRUSTED"));
  }
});

testAsync("[auth] callbacks on unsupported origins do not exchange and unrelated visits remain ordinary", async (t) => {
  const client = authClient();
  const environment = authTestEnvironment({ search: "?code=synthetic-code_123", origin: "https://evil.example" });
  pending(environment);
  t.equal((await auth.createAuthFlow(environment).completeCallback(client)).code, "unsupported_origin");
  t.equal((await auth.createAuthFlow(authTestEnvironment()).completeCallback(client)).handled, false);
  t.equal(client.calls.exchanges.length, 0);
});

testAsync("[auth] optional cross-tab lock is bounded and acquired before the storage cooldown check", async (t) => {
  const environment = authTestEnvironment();
  const client = authClient();
  let lockCalls = 0;
  environment.locks = { request(name, options, operation) {
    lockCalls += 1;
    t.equal(name, "calblue-magic-link");
    t.equal(options.ifAvailable, true);
    pending(environment);
    return Promise.resolve().then(() => operation({ name }));
  } };
  await rejectsCode(auth.createAuthFlow(environment).requestLink(client, "member@example.com"), "rate_limited", t);
  t.equal(lockCalls, 1);
  t.equal(client.calls.links.length, 0);
  environment.locks = { request(_name, _options, operation) { return Promise.resolve().then(() => operation(null)); } };
  await rejectsCode(auth.createAuthFlow(environment).requestLink(client, "member@example.com"), "auth_busy", t);
});

testAsync("[auth] clearing pending metadata cancels unsent work without touching SDK credentials", async (t) => {
  const environment = authTestEnvironment();
  environment.storage.setItem("sb-example-auth-token", "synthetic-sdk-owned-value");
  const flow = auth.createAuthFlow(environment);
  const client = authClient();
  const request = flow.requestLink(client, "member@example.com");
  flow.clearPending();
  await rejectsCode(request, "auth_busy", t);
  t.equal(client.calls.links.length, 0);
  t.equal(environment.storage.getItem(pendingKey), null);
  t.equal(environment.storage.getItem("sb-example-auth-token"), "synthetic-sdk-owned-value");
});

testAsync("[auth] a callback that cannot acquire the lock does not erase another tab's pending request", async (t) => {
  const environment = authTestEnvironment({ search: "?code=synthetic-code_123" });
  pending(environment);
  const original = environment.storage.getItem(pendingKey);
  environment.locks = { request(_name, _options, operation) { return Promise.resolve().then(() => operation(null)); } };
  const client = authClient();
  await auth.createAuthFlow(environment).completeCallback(client);
  t.equal(environment.storage.getItem(pendingKey), original);
  t.equal(client.calls.exchanges.length, 0);
});

testAsync("[auth] unsupported callback material does not consume a valid pending request", async (t) => {
  const environment = authTestEnvironment({ hash: "#?code=synthetic-code_123" });
  pending(environment);
  const original = environment.storage.getItem(pendingKey);
  const client = authClient();
  const result = await auth.createAuthFlow(environment).completeCallback(client);
  t.equal(result.code, "callback_invalid");
  t.equal(result.returnTo, "#/identity");
  t.equal(environment.storage.getItem(pendingKey), original);
  t.equal(client.calls.exchanges.length, 0);
});

testAsync("[auth] callback completion cannot erase a newer intent or succeed after cancellation", async (t) => {
  const environment = authTestEnvironment({ search: "?code=synthetic-code_123" });
  pending(environment);
  const client = authClient();
  const wait = deferredAuth();
  client.auth.exchangeCodeForSession = () => wait.promise;
  const flow = auth.createAuthFlow(environment);
  const finishing = flow.completeCallback(client);
  await Promise.resolve();
  flow.clearPending();
  environment.clock += 60000;
  pending(environment, "#/games");
  const replacement = environment.storage.getItem(pendingKey);
  wait.resolve({ data: { session: { access_token: "synthetic-session", user: { id: "one" } } }, error: null });
  const result = await finishing;
  t.equal(result.code, "callback_failed");
  t.equal(environment.storage.getItem(pendingKey), replacement);
});

// Sign-in with the code the email carries. The doubles below stand in for the Auth service.
function codeClient(answer = async () => ({ data: { session: { access_token: "synthetic-session", user: { id: "one" } } }, error: null })) {
  const calls = [];
  return { calls, auth: { async verifyOtp(options) { calls.push(options); return answer(options); },
    async signInWithOtp() { return { error: null }; } } };
}

testAsync("[auth] a typed code signs in with the email and the code, and leads to the validated destination", async (t) => {
  const environment = authTestEnvironment();
  const client = codeClient();
  const flow = auth.createAuthFlow(environment);
  pending(environment, "#/identity");
  const result = await flow.verifyCode(client, "  Member+club@EXAMPLE.COM ", " 123 456 ", "#/sessions");
  t.equal(JSON.stringify(client.calls), JSON.stringify([{ email: "Member+club@example.com", token: "123456", type: "email" }]));
  t.equal(JSON.stringify(result), JSON.stringify({ signedIn: true, returnTo: "#/sessions" }));
  t.equal(environment.storage.getItem(pendingKey), null, "a link requested in this browser is no longer needed");
  const elsewhere = await auth.createAuthFlow(authTestEnvironment()).verifyCode(codeClient(), "member@example.com", "12345678",
    "https://evil.example");
  t.equal(elsewhere.returnTo, "#/", "an unsafe destination becomes the home page");
});

testAsync("[auth] a typed code needs no stored request and works at any address", async (t) => {
  // The page inside a chat app's browser: nothing was requested here, and its address is not a redirect address.
  const environment = authTestEnvironment({ origin: "https://elsewhere.example", pathname: "/app/" });
  const client = codeClient();
  const result = await auth.createAuthFlow(environment).verifyCode(client, "member@example.com", "654321");
  t.equal(result.signedIn, true);
  t.equal(client.calls.length, 1);
  const blocked = authTestEnvironment();
  blocked.storage.setItem = () => { throw new Error("blocked"); };
  t.equal((await auth.createAuthFlow(blocked).verifyCode(codeClient(), "member@example.com", "654321")).signedIn, true,
    "blocked storage does not stop a code");
});

testAsync("[auth] a malformed email or code never reaches the service", async (t) => {
  const client = codeClient();
  const flow = auth.createAuthFlow(authTestEnvironment());
  await rejectsCode(flow.verifyCode(client, "not-an-email", "123456"), "invalid_email", t);
  for (const code of ["", "12345", "12345678901", "12a456", "１２３４５６", null, 123456]) {
    await rejectsCode(flow.verifyCode(client, "member@example.com", code), "invalid_code", t);
  }
  await rejectsCode(flow.verifyCode({ auth: {} }, "member@example.com", "123456"), "code_failed", t);
  t.equal(client.calls.length, 0);
});

testAsync("[auth] a refused code is generic, a rate limit is named, and provider details never reach callers", async (t) => {
  const environment = authTestEnvironment();
  const refused = await rejectsCode(auth.createAuthFlow(environment).verifyCode(
    codeClient(async () => ({ data: { session: null }, error: { status: 403, message: "Token has expired for secret@example.com" } })),
    "member@example.com", "123456"), "code_failed", t);
  t.assert(!refused.message.includes("secret@example.com") && !refused.message.includes("expired"), refused.message);
  await rejectsCode(auth.createAuthFlow(environment).verifyCode(
    codeClient(async () => ({ data: null, error: { status: 429, message: "raw" } })), "member@example.com", "123456"), "rate_limited", t);
  await rejectsCode(auth.createAuthFlow(environment).verifyCode(
    codeClient(async () => { throw new Error("network secret"); }), "member@example.com", "123456"), "code_failed", t);
  for (const empty of [{ data: {}, error: null }, { data: { session: { user: { id: "one" } } }, error: null },
    { data: { session: { access_token: "x", user: {} } }, error: null }, null]) {
    await rejectsCode(auth.createAuthFlow(environment).verifyCode(codeClient(async () => empty), "member@example.com", "123456"),
      "code_failed", t);
  }
});

testAsync("[auth] one sign-in operation at a time: a code waits for nothing and blocks a second code and a link request", async (t) => {
  const gate = deferredAuth();
  const client = codeClient(() => gate.promise);
  const flow = auth.createAuthFlow(authTestEnvironment());
  const first = flow.verifyCode(client, "member@example.com", "123456");
  await rejectsCode(flow.verifyCode(client, "member@example.com", "654321"), "auth_busy", t);
  await rejectsCode(flow.requestLink(client, "member@example.com"), "auth_busy", t);
  gate.resolve({ data: { session: { access_token: "synthetic-session", user: { id: "one" } } }, error: null });
  t.equal((await first).signedIn, true);
  t.equal((await flow.verifyCode(client, "member@example.com", "654321")).signedIn, true, "the next one works afterwards");
  // A sign-out or a cancelled sign-in while the code is being checked: the answer is not used.
  const late = deferredAuth();
  const cancelled = auth.createAuthFlow(authTestEnvironment());
  const waiting = cancelled.verifyCode(codeClient(() => late.promise), "member@example.com", "123456");
  await Promise.resolve(); await Promise.resolve();
  cancelled.clearPending();
  late.resolve({ data: { session: { access_token: "synthetic-session", user: { id: "one" } } }, error: null });
  await rejectsCode(waiting, "auth_busy", t);
});

// ---- The email's own link: one button, in any browser ------------------------------------------
const LINK_KEY = "pkce_" + "0123456789abcdef".repeat(3) + "01234567";
const linkPage = (overrides = {}) => authTestEnvironment({ search: "?token_hash=" + LINK_KEY + "&type=email", hash: "", ...overrides });
const SIGNED_IN = { data: { session: { access_token: "synthetic-session", user: { id: "one" } } }, error: null };

testAsync("[auth link] opening the email's link uses nothing: it waits, and the button signs in with the key's hash", async (t) => {
  const environment = linkPage();
  pending(environment, "#/identity");
  const flow = auth.createAuthFlow(environment);
  t.equal(environment.replacements[0], "http://localhost:8080/app/#/sign-in", "the key leaves the address at once");
  const client = codeClient();
  client.auth.exchangeCodeForSession = async () => { throw new Error("a link is never exchanged"); };
  t.equal(JSON.stringify(await flow.completeCallback(client)), JSON.stringify({ handled: false, link: true }));
  t.equal(JSON.stringify(await flow.completeCallback(null)), JSON.stringify({ handled: false, link: true }), "it needs no client to wait");
  t.equal(client.calls.length, 0, "loading the page sends nothing");
  t.equal(flow.linkWaiting(), true);
  t.equal(environment.storage.getItem(pendingKey) !== null, true, "the request made in this browser is kept until the button is pressed");
  const result = await flow.completeLink(client);
  t.equal(JSON.stringify(client.calls), JSON.stringify([{ token_hash: LINK_KEY, type: "email" }]));
  t.equal(JSON.stringify(result), JSON.stringify({ signedIn: true, returnTo: "#/identity" }));
  t.equal(flow.linkWaiting(), false);
  t.equal(environment.storage.getItem(pendingKey), null, "a link requested in this browser is no longer needed");
  await rejectsCode(flow.completeLink(client), "link_failed", t);
  t.equal(client.calls.length, 1, "a link that signed in is not sent again");
});

testAsync("[auth link] the link needs no stored request: another browser, blocked storage and any address sign in", async (t) => {
  // The browser the mail app opened: nothing was asked for here.
  const result = await auth.createAuthFlow(linkPage()).completeLink(codeClient());
  t.equal(JSON.stringify(result), JSON.stringify({ signedIn: true, returnTo: "#/" }));
  const blocked = linkPage();
  blocked.storage.getItem = () => { throw new Error("blocked"); };
  blocked.storage.setItem = () => { throw new Error("blocked"); };
  blocked.storage.removeItem = () => { throw new Error("blocked"); };
  t.equal((await auth.createAuthFlow(blocked).completeLink(codeClient())).returnTo, "#/", "blocked storage does not stop a link");
  const elsewhere = linkPage({ origin: "https://elsewhere.example", pathname: "/app/" });
  t.equal((await auth.createAuthFlow(elsewhere).completeLink(codeClient())).signedIn, true);
  const unsafe = linkPage();
  pending(unsafe, "https://evil.example");
  t.equal((await auth.createAuthFlow(unsafe).completeLink(codeClient())).returnTo, "#/", "an unsafe stored destination becomes the home page");
  const old = linkPage();
  pending(old, "#/identity", 60 * 60 * 1000 + 1);
  t.equal((await auth.createAuthFlow(old).completeLink(codeClient())).returnTo, "#/", "a request older than an hour is not followed");
});

testAsync("[auth link] a refused link is spent; a rate limit, a failing service and a dropped connection leave it for another press", async (t) => {
  const attempt = (answer) => {
    const flow = auth.createAuthFlow(linkPage());
    return { flow, done: flow.completeLink(codeClient(answer)) };
  };
  const spent = attempt(async () => ({ data: { session: null, user: null },
    error: { status: 403, code: "otp_expired", message: "Email link is invalid or has expired for secret@example.com" } }));
  const refused = await rejectsCode(spent.done, "link_failed", t);
  t.assert(!refused.message.includes("secret@example.com") && !refused.message.includes("invalid"), refused.message);
  t.equal(spent.flow.linkWaiting(), false, "a refused link is not offered again");
  for (const answer of [{ data: {}, error: null }, { data: { session: { user: { id: "one" } } }, error: null },
    { data: { session: { access_token: "x", user: {} } }, error: null }, null,
    { data: null, error: { status: 400, message: "raw" } }, { data: null, error: { status: 422, message: "raw" } }]) {
    const nothing = attempt(async () => answer);
    await rejectsCode(nothing.done, "link_failed", t);
    t.equal(nothing.flow.linkWaiting(), false, JSON.stringify(answer));
  }
  for (const [answer, code] of [
    [async () => ({ data: null, error: { status: 429, message: "raw secret" } }), "rate_limited"],
    [async () => ({ data: null, error: { status: 500, message: "raw secret" } }), "link_unavailable"],
    [async () => ({ data: null, error: { status: 0, name: "AuthRetryableFetchError", message: "raw secret" } }), "link_unavailable"],
    [async () => ({ data: null, error: { message: "raw secret, no status" } }), "link_unavailable"],
    [async () => { throw new Error("network secret"); }, "link_unavailable"]]) {
    const later = attempt(answer);
    const error = await rejectsCode(later.done, code, t);
    t.assert(!error.message.includes("secret"), error.message);
    t.equal(later.flow.linkWaiting(), true, code + ": the link can be pressed again");
    t.equal((await later.flow.completeLink(codeClient())).signedIn, true, code + ": and then signs in");
  }
  const noService = auth.createAuthFlow(linkPage());
  await rejectsCode(noService.completeLink({ auth: {} }), "link_unavailable", t);
  await rejectsCode(noService.completeLink(null), "link_unavailable", t);
  t.equal(noService.linkWaiting(), true);
  const none = auth.createAuthFlow(authTestEnvironment());
  t.equal(none.linkWaiting(), false);
  await rejectsCode(none.completeLink(codeClient()), "link_failed", t);
  const older = auth.createAuthFlow(authTestEnvironment({ search: "?code=synthetic-code_123" }));
  t.equal(older.linkWaiting(), false, "an older email's code is not a link to press");
});

testAsync("[auth link] one sign-in operation at a time; a dismissed link and a sign-out forget it", async (t) => {
  const gate = deferredAuth();
  const flow = auth.createAuthFlow(linkPage());
  const client = codeClient(() => gate.promise);
  const first = flow.completeLink(client);
  await rejectsCode(flow.completeLink(client), "auth_busy", t);
  await rejectsCode(flow.verifyCode(client, "member@example.com", "123456"), "auth_busy", t);
  await rejectsCode(flow.requestLink(client, "member@example.com"), "auth_busy", t);
  gate.resolve(SIGNED_IN);
  t.equal((await first).signedIn, true);
  t.equal(client.calls.length, 1);
  // The person chose another way: the page stops offering the link, and nothing was sent.
  const dismissed = auth.createAuthFlow(linkPage());
  const unused = codeClient();
  dismissed.dismissLink();
  t.equal(dismissed.linkWaiting(), false);
  await rejectsCode(dismissed.completeLink(unused), "link_failed", t);
  t.equal(unused.calls.length, 0);
  t.equal((await dismissed.verifyCode(unused, "member@example.com", "123456")).signedIn, true, "the code of the same email can still be typed");
  // A sign-out while the link is being checked: the answer is not used, and the link is forgotten.
  const late = deferredAuth();
  const cancelled = auth.createAuthFlow(linkPage());
  const waiting = cancelled.completeLink(codeClient(() => late.promise));
  await Promise.resolve(); await Promise.resolve();
  cancelled.clearPending();
  late.resolve(SIGNED_IN);
  await rejectsCode(waiting, "auth_busy", t);
  t.equal(cancelled.linkWaiting(), false);
});

// ---- Sign-in with a password -------------------------------------------------------------------

const PASSWORD_SESSION = { data: { session: { access_token: "synthetic-session", user: { id: "one" } }, user: { id: "one" } }, error: null };
function passwordClient(answers = {}) {
  const calls = [];
  const answer = (name, fallback) => (answers[name] ? answers[name]() : fallback);
  return { calls, auth: {
    async signInWithPassword(options) { calls.push(["signIn", options]); return answer("signIn", PASSWORD_SESSION); },
    async signUp(options) { calls.push(["signUp", options]); return answer("signUp", { data: { user: { id: "new" }, session: null }, error: null }); },
    async updateUser(options) { calls.push(["update", options]); return answer("update", { data: { user: { id: "one" } }, error: null }); },
  } };
}
const refusedWith = (status, code, message = "raw provider text for member@example.com") => () => ({ data: { session: null, user: null },
  error: { status, code, message } });

testAsync("[auth password] a password signs in with the trimmed email and the password exactly as typed", async (t) => {
  const environment = authTestEnvironment();
  const client = passwordClient();
  pending(environment, "#/identity");
  const result = await auth.createAuthFlow(environment).signInWithPassword(client, "  Member+club@EXAMPLE.COM ", " two words! ", "#/sessions");
  t.equal(JSON.stringify(client.calls), JSON.stringify([["signIn", { email: "Member+club@example.com", password: " two words! " }]]));
  t.equal(JSON.stringify(result), JSON.stringify({ signedIn: true, returnTo: "#/sessions" }));
  t.equal(environment.storage.getItem(pendingKey), null, "a link requested in this browser is no longer needed");
  const elsewhere = await auth.createAuthFlow(authTestEnvironment()).signInWithPassword(passwordClient(), "member@example.com", "long enough",
    "https://evil.example");
  t.equal(elsewhere.returnTo, "#/", "an unsafe destination becomes the home page");
});

testAsync("[auth password] a password needs no stored request and works at any address", async (t) => {
  // The page inside a chat app's browser, at an address that is not a redirect address.
  const environment = authTestEnvironment({ origin: "https://elsewhere.example", pathname: "/app/" });
  t.equal((await auth.createAuthFlow(environment).signInWithPassword(passwordClient(), "member@example.com", "long enough")).signedIn, true);
  const blocked = authTestEnvironment();
  blocked.storage.setItem = () => { throw new Error("blocked"); };
  t.equal((await auth.createAuthFlow(blocked).signInWithPassword(passwordClient(), "member@example.com", "long enough")).signedIn, true,
    "blocked storage does not stop a password");
});

testAsync("[auth password] a wrong password and an unknown address get one answer; other refusals are named", async (t) => {
  const tried = (answer) => auth.createAuthFlow(authTestEnvironment()).signInWithPassword(passwordClient({ signIn: answer }),
    "member@example.com", "long enough");
  const wrong = await rejectsCode(tried(refusedWith(400, "invalid_credentials")), "password_failed", t);
  t.equal(wrong.message, "The email or password is not right.");
  t.assert(!wrong.message.includes("member@example.com"), "the provider's text never leaves the service");
  await rejectsCode(tried(refusedWith(400, undefined, "Invalid login credentials")), "password_failed", t);
  await rejectsCode(tried(refusedWith(400, "email_not_confirmed")), "email_not_confirmed", t);
  await rejectsCode(tried(refusedWith(400, undefined, "Email not confirmed")), "email_not_confirmed", t);
  await rejectsCode(tried(refusedWith(429, "over_request_rate_limit")), "rate_limited", t);
  await rejectsCode(tried(refusedWith(500, "unexpected_failure")), "password_unavailable", t);
  await rejectsCode(tried(refusedWith(0, undefined, "Failed to fetch")), "password_unavailable", t);
  await rejectsCode(tried(() => { throw new Error("offline"); }), "password_unavailable", t);
  for (const empty of [null, {}, { data: {} }, { data: { session: { user: {} } } }, { data: { session: { access_token: "x", user: {} } } }]) {
    await rejectsCode(tried(() => empty), "password_unavailable", t);
  }
});

testAsync("[auth password] what cannot be an email or a password is never sent", async (t) => {
  const client = passwordClient();
  const flow = auth.createAuthFlow(authTestEnvironment());
  await rejectsCode(flow.signInWithPassword(client, "not-an-email", "long enough"), "invalid_email", t);
  for (const none of ["", null, undefined, 12345678]) await rejectsCode(flow.signInWithPassword(client, "member@example.com", none), "password_missing", t);
  await rejectsCode(flow.signInWithPassword(client, "member@example.com", "x".repeat(1001)), "password_failed", t);
  await rejectsCode(flow.createAccount(client, "not-an-email", "long enough"), "invalid_email", t);
  for (const weak of ["", "seven77", "x".repeat(73), null, 12345678]) {
    await rejectsCode(flow.createAccount(client, "member@example.com", weak), "password_weak", t);
    await rejectsCode(flow.setPassword(client, weak), "password_weak", t);
  }
  t.equal(client.calls.length, 0);
  t.equal(auth.PASSWORD_LIMITS.minimum, 8);
  t.equal(auth.PASSWORD_LIMITS.maximum, 72);
  await rejectsCode(flow.signInWithPassword({ auth: {} }, "member@example.com", "long enough"), "password_unavailable", t);
  await rejectsCode(flow.createAccount({ auth: {} }, "member@example.com", "long enough"), "create_failed", t);
  await rejectsCode(flow.setPassword({ auth: {} }, "long enough"), "password_not_saved", t);
});

testAsync("[auth password] a new account whose address must be confirmed: the email's link can come back to this browser", async (t) => {
  const environment = authTestEnvironment();
  const client = passwordClient();
  const result = await auth.createAuthFlow(environment).createAccount(client, " New.Member@EXAMPLE.COM ", "long enough", "#/sessions");
  t.equal(JSON.stringify(client.calls), JSON.stringify([["signUp", { email: "New.Member@example.com", password: "long enough",
    options: { emailRedirectTo: "http://localhost:8080/app/" } }]]));
  t.equal(JSON.stringify(result), JSON.stringify({ signedIn: false, confirm: true }));
  const kept = JSON.parse(environment.storage.getItem(pendingKey));
  t.equal(kept.returnTo, "#/sessions", "the confirmation link leads on to where the person was going");
  t.assert(!JSON.stringify(kept).includes("long enough") && !JSON.stringify(kept).includes("example.com"),
    "neither the password nor the address is stored");
});

testAsync("[auth password] a new account on a project that confirms nothing is signed in at once", async (t) => {
  const environment = authTestEnvironment();
  const result = await auth.createAuthFlow(environment).createAccount(passwordClient({ signUp: () => PASSWORD_SESSION }),
    "new@example.com", "long enough", "#/identity");
  t.equal(JSON.stringify(result), JSON.stringify({ signedIn: true, returnTo: "#/identity" }));
  t.equal(environment.storage.getItem(pendingKey), null);
});

testAsync("[auth password] creating an account: each refusal is named, and attempts are a minute apart", async (t) => {
  const tried = (answer, environment = authTestEnvironment()) => auth.createAuthFlow(environment).createAccount(
    passwordClient({ signUp: answer }), "new@example.com", "long enough");
  await rejectsCode(tried(refusedWith(422, "user_already_exists")), "account_exists", t);
  await rejectsCode(tried(refusedWith(422, "email_exists")), "account_exists", t);
  await rejectsCode(tried(refusedWith(422, "weak_password")), "password_refused", t);
  await rejectsCode(tried(refusedWith(422, "signup_disabled")), "sign_up_closed", t);
  await rejectsCode(tried(refusedWith(429, "over_email_send_rate_limit")), "rate_limited", t);
  await rejectsCode(tried(refusedWith(500, "unexpected_failure")), "create_failed", t);
  await rejectsCode(tried(() => { throw new Error("offline"); }), "create_failed", t);
  await rejectsCode(tried(undefined, authTestEnvironment({ origin: "https://elsewhere.example", pathname: "/app/" })), "unsupported_origin", t);
  const blocked = authTestEnvironment();
  blocked.storage.setItem = () => { throw new Error("blocked"); };
  await rejectsCode(tried(undefined, blocked), "storage_unavailable", t);
  // A second attempt within a minute sends nothing: each attempt may send an email.
  const environment = authTestEnvironment();
  const client = passwordClient();
  const flow = auth.createAuthFlow(environment);
  await flow.createAccount(client, "new@example.com", "long enough");
  await rejectsCode(flow.createAccount(client, "new@example.com", "long enough"), "rate_limited", t);
  t.equal(client.calls.length, 1);
  environment.clock += 61 * 1000;
  t.equal((await flow.createAccount(client, "new@example.com", "long enough")).confirm, true);
});

testAsync("[auth password] a signed-in account sets a password; each refusal is named", async (t) => {
  const client = passwordClient();
  const flow = auth.createAuthFlow(authTestEnvironment({ origin: "https://elsewhere.example", pathname: "/app/" }));
  t.equal(JSON.stringify(await flow.setPassword(client, "long enough")), JSON.stringify({ saved: true }));
  t.equal(JSON.stringify(client.calls), JSON.stringify([["update", { password: "long enough" }]]));
  const tried = (answer) => auth.createAuthFlow(authTestEnvironment()).setPassword(passwordClient({ update: answer }), "long enough");
  await rejectsCode(tried(refusedWith(422, "same_password")), "password_same", t);
  await rejectsCode(tried(refusedWith(422, "weak_password")), "password_refused", t);
  await rejectsCode(tried(refusedWith(400, "reauthentication_needed")), "sign_in_again", t);
  await rejectsCode(tried(refusedWith(401, "bad_jwt")), "sign_in_again", t);
  await rejectsCode(tried(refusedWith(403, "session_not_found")), "sign_in_again", t);
  await rejectsCode(tried(refusedWith(429, "over_request_rate_limit")), "rate_limited", t);
  await rejectsCode(tried(refusedWith(500, "unexpected_failure")), "password_not_saved", t);
  await rejectsCode(tried(() => { throw new Error("offline"); }), "password_not_saved", t);
  await rejectsCode(tried(() => ({ data: { user: null }, error: null })), "password_not_saved", t);
});

testAsync("[auth password] one sign-in operation at a time, and a cancelled one is not reported as done", async (t) => {
  const gate = deferredAuth();
  const client = passwordClient({ signIn: () => gate.promise });
  const flow = auth.createAuthFlow(authTestEnvironment());
  const first = flow.signInWithPassword(client, "member@example.com", "long enough");
  await rejectsCode(flow.signInWithPassword(client, "member@example.com", "another one"), "auth_busy", t);
  await rejectsCode(flow.createAccount(client, "new@example.com", "long enough"), "auth_busy", t);
  await rejectsCode(flow.setPassword(client, "long enough"), "auth_busy", t);
  await rejectsCode(flow.requestLink(client, "member@example.com"), "auth_busy", t);
  await rejectsCode(flow.verifyCode(client, "member@example.com", "123456"), "auth_busy", t);
  gate.resolve(PASSWORD_SESSION);
  t.equal((await first).signedIn, true);
  t.equal((await flow.setPassword(client, "long enough")).saved, true, "the next one works afterwards");
  const late = deferredAuth();
  const cancelled = auth.createAuthFlow(authTestEnvironment());
  const waiting = cancelled.signInWithPassword(passwordClient({ signIn: () => late.promise }), "member@example.com", "long enough");
  cancelled.clearPending(); // a sign-out meanwhile
  late.resolve(PASSWORD_SESSION);
  await rejectsCode(waiting, "auth_busy", t);
});

testAsync("[auth] at calbluefc.com/app/ a sign-in email, a new account and the link that comes back all use that address", async (t) => {
  const site = (overrides = {}) => authTestEnvironment({ origin: "https://calbluefc.com", pathname: "/app/", ...overrides });
  const client = authClient();
  await auth.createAuthFlow(site()).requestLink(client, "member@example.com", "#/sessions");
  t.equal(client.calls.links.length, 1);
  t.equal(client.calls.links[0].options.emailRedirectTo, "https://calbluefc.com/app/");
  const account = passwordClient();
  t.equal((await auth.createAuthFlow(site()).createAccount(account, "new@example.com", "long enough")).confirm, true);
  t.equal(account.calls[0][0], "signUp");
  t.equal(account.calls[0][1].options.emailRedirectTo, "https://calbluefc.com/app/");
  // The link in the email comes back to the same address: its code is exchanged and the address is cleaned.
  const back = site({ search: "?code=synthetic-code_123" });
  pending(back, "#/sessions");
  const returning = authClient();
  const result = await auth.createAuthFlow(back).completeCallback(returning);
  t.equal(result.handled, true);
  t.equal(result.error, undefined);
  t.equal(result.returnTo, "#/sessions");
  t.equal(returning.calls.exchanges.join(), "synthetic-code_123");
  t.equal(back.replacements[0], "https://calbluefc.com/app/#/sign-in");
});

testAsync("[auth] plain http, the www host and the page's file name are not the site's address: no email is asked for", async (t) => {
  for (const [origin, pathname] of [["http://calbluefc.com", "/app/"], ["https://www.calbluefc.com", "/app/"],
    ["https://calbluefc.com", "/app/index.html"], ["https://calbluefc.com", "/app"]]) {
    const client = authClient();
    await rejectsCode(auth.createAuthFlow(authTestEnvironment({ origin, pathname })).requestLink(client, "member@example.com"),
      "unsupported_origin", t);
    t.equal(client.calls.links.length, 0, origin + pathname);
    const account = passwordClient();
    await rejectsCode(auth.createAuthFlow(authTestEnvironment({ origin, pathname })).createAccount(account, "new@example.com", "long enough"),
      "unsupported_origin", t);
    t.equal(account.calls.length, 0, origin + pathname);
  }
});
