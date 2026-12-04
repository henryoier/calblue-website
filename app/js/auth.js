// Explicit email PKCE flow for the pinned auth-js 2.65.0 client, and sign-in with the code the
// same email carries, for a browser that never receives the link (one inside a chat app).
// Also sign-in with a password, for the same accounts: an email each time is then not needed.
// IMPORTANT: that release auto-detects PKCE even with detectSessionInUrl:false.
// Construct this service (and scrub its callback) BEFORE constructing the SDK.
// No passwords, tokens, callback codes or email addresses are stored here. A password goes from
// the caller to one SDK call and is kept in no variable that outlives that call.

const PENDING_KEY = "calblue.magic-link.v1";
const PROBE_KEY = "calblue.magic-link.storage-probe";
const RETURN_TTL = 60 * 60 * 1000;
const RESEND_DELAY = 60 * 1000;
// What the app asks of a new password. The project may ask for less; bcrypt reads 72 bytes at most.
export const PASSWORD_LIMITS = Object.freeze({ minimum: 8, maximum: 72 });
const SAFE_ROUTES = new Set([
  "/", "/games", "/identity", "/admin/verify", "/admin/payments", "/admin/audit", "/admin/clubs", "/sessions",
  "/sessions/run", "/admin/attendance", "/admin/fees", "/admin/admins",
]);
// One session's page or its check-in: signing in from either should lead back to it.
const SAFE_SESSION_ROUTE = /^\/sessions\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\/check-in)?$/;
const MESSAGES = {
  invalid_email: "Enter a valid email address.",
  unsupported_origin: "Open the configured CalBlue app URL before requesting a sign-in link.",
  storage_unavailable: "Enable browser storage, then request a new link in this browser.",
  rate_limited: "Wait at least one minute before requesting another sign-in link.",
  auth_busy: "Another sign-in operation is in progress. Wait for it to finish before trying again.",
  request_failed: "The sign-in link could not be requested. Wait at least one minute and try again.",
  callback_invalid: "This sign-in link is not supported. Request a new email link from this page.",
  callback_failed: "This link could not sign you in. Open it in the same browser where you requested it, or request a new link here.",
  callback_scrub_failed: "The sign-in link could not be cleared safely. Close this tab and open the app again.",
  invalid_code: "Enter the code from the email. It has digits only.",
  code_failed: "That code did not work. Use the code from the newest email. Signing in with that email's link uses its code up.",
  link_failed: "That sign-in link has been used already or has expired. Ask for a new email.",
  link_unavailable: "Sign-in could not be completed. Check your connection and try again.",
  password_missing: "Enter your password.",
  password_failed: "The email or password is not right.",
  password_unavailable: "Sign-in could not be completed. Check your connection and try again.",
  email_not_confirmed: "This email address is not confirmed yet. Open the link in the email that was sent to it, or type that email's code.",
  password_weak: "Use a password of 8 to 72 characters.",
  password_refused: "That password was refused as too weak. Choose a longer or less common one.",
  account_exists: "This email address has an account already. Sign in instead.",
  sign_up_closed: "New accounts cannot be created right now.",
  create_failed: "The account could not be created. Check your connection and try again.",
  password_same: "That is the password this account has now.",
  sign_in_again: "Sign out, sign in again, and then set the password.",
  password_not_saved: "The password could not be saved. Check your connection and try again.",
};

// What the Auth service said, as one of this service's own codes. Its message can hold an
// email address, so only its status and its documented code are read.
function refusal(error, fallback) {
  if (!error) return null;
  const code = typeof error.code === "string" ? error.code : "";
  const status = typeof error.status === "number" ? error.status : 0;
  if (status === 429 || code.startsWith("over_")) return "rate_limited";
  // An older Auth service names this case in its message only. The message is compared, never shown.
  if (code === "email_not_confirmed" || (!code && /^email not confirmed$/i.test(String(error.message || "")))) return "email_not_confirmed";
  if (code === "user_already_exists" || code === "email_exists") return "account_exists";
  // The project's own rules refused it (its minimum length, required characters, or a known leaked password).
  if (code === "weak_password") return "password_refused";
  if (code === "same_password") return "password_same";
  if (code === "signup_disabled" || code === "email_provider_disabled") return "sign_up_closed";
  if (code === "reauthentication_needed" || code === "reauthentication_not_valid" || code === "session_not_found"
      || status === 401 || status === 403) return "sign_in_again";
  return fallback;
}

function passwordOk(password) {
  return typeof password === "string" && password.length >= PASSWORD_LIMITS.minimum && password.length <= PASSWORD_LIMITS.maximum;
}

function failure(code) {
  const error = new Error(MESSAGES[code]);
  error.code = code;
  return error;
}

export function safeReturnTo(input) {
  if (typeof input !== "string") return "#/";
  const path = input.startsWith("#") ? input.slice(1) : input;
  return SAFE_ROUTES.has(path) || SAFE_SESSION_ROUTE.test(path) ? "#" + path : "#/";
}

// The addresses a sign-in email may come back to, and so the only ones a link or a new account can
// be asked for at. The Supabase project lists the same ones (Authentication, URL Configuration,
// Redirect URLs): an address on one list and not on the other still fails.
// https://calbluefc.com/app/ is where the public site serves the app today.
// https://app.calbluefc.com/ is the separate origin planned for launch (docs/design/DESIGN.md §2).
// What sharing the public site's origin means: app/sign-in.md, "The app at calbluefc.com/app/".
const AUTH_REDIRECT_ADDRESSES = Object.freeze(["https://calbluefc.com/app/", "https://app.calbluefc.com/",
  "http://localhost:8080/app/", "http://localhost:8091/app/"]);

export function allowedRedirectUrl(location) {
  const address = (location?.origin || "") + (location?.pathname || "");
  return AUTH_REDIRECT_ADDRESSES.includes(address) ? address : null;
}

export function normalizeEmail(input) {
  if (typeof input !== "string") return null;
  const email = input.trim();
  if (email.length > 254 || !/^[\x21-\x7e]+$/.test(email)) return null;
  const parts = email.split("@");
  if (parts.length !== 2 || !parts[0] || parts[0].length > 64
      || !/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(parts[0])
      || parts[0].startsWith(".") || parts[0].endsWith(".") || parts[0].includes("..")) return null;
  const labels = parts[1].split(".");
  if (labels.length < 2 || labels.some((label) => !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label))) return null;
  return parts[0] + "@" + parts[1].toLowerCase();
}

function parameters(input) {
  let valid = true;
  const pairs = [];
  for (const part of input.split("&")) {
    if (!part) continue;
    const equals = part.indexOf("=");
    const rawKey = equals < 0 ? part : part.slice(0, equals);
    const rawValue = equals < 0 ? "" : part.slice(equals + 1);
    try {
      pairs.push([decodeURIComponent(rawKey.replace(/\+/g, " ")),
        decodeURIComponent(rawValue.replace(/\+/g, " "))]);
    } catch (_) {
      valid = false;
      // Retain a decodable key so code=%broken is still scrubbed and rejected.
      let key = rawKey;
      try { key = decodeURIComponent(rawKey); } catch (_) { /* malformed key */ }
      pairs.push([key, ""]);
    }
  }
  return { valid, pairs };
}

export function parseAuthCallback(location) {
  const query = parameters(typeof location?.search === "string" ? location.search.replace(/^\?/, "") : "");
  let hash = typeof location?.hash === "string" ? location.hash.replace(/^#/, "") : "";
  if (hash.startsWith("/") && hash.includes("?")) hash = hash.slice(hash.indexOf("?") + 1);
  // URLSearchParams (used by the pinned SDK) ignores one leading question mark.
  // Match that detection so #?code cannot escape scrubbing and auto-exchange.
  hash = hash.replace(/^\?/, "");
  const fragment = parameters(hash);
  const keys = new Set(["code", "error", "error_code", "error_description", "access_token", "refresh_token",
    "provider_token", "provider_refresh_token", "expires_in", "expires_at", "token_type", "type", "token_hash"]);
  const relevant = (pair) => keys.has(pair[0].toLowerCase());
  const top = query.pairs.filter(relevant);
  const embedded = fragment.pairs.filter(relevant);
  if (!top.length && !embedded.length) return { kind: "none" };
  if (!query.valid || !fragment.valid || embedded.length) return { kind: "error" };
  // An older email's link: Supabase checked it and sent back a code that only the browser that
  // asked for the email can exchange.
  if (top.length === 1 && top[0][0] === "code" && /^[A-Za-z0-9._~-]{1,2048}$/.test(top[0][1])) {
    return { kind: "code", code: top[0][1] };
  }
  // The email's link as the templates write it now (app/sign-in.md): it comes straight to the app
  // with the hash of the email's key and the kind "email", and nothing else that matters here.
  if (top.length === 2) {
    const hash = top.find((pair) => pair[0] === "token_hash");
    const type = top.find((pair) => pair[0] === "type");
    if (hash && type && type[1] === "email" && /^[A-Za-z0-9_-]{16,256}$/.test(hash[1])) return { kind: "link", tokenHash: hash[1] };
  }
  return { kind: "error" };
}

export function createAuthFlow({
  location = globalThis.location,
  history = globalThis.history,
  storage,
  now = () => Date.now(),
  locks = globalThis.navigator?.locks,
} = {}) {
  const page = { origin: location?.origin, pathname: location?.pathname,
    search: location?.search, hash: location?.hash };
  const redirectTo = allowedRedirectUrl(page);
  let captured = parseAuthCallback(page);
  let scrubFailed = false;
  let requestTask = null;
  let callbackTask = null;
  let callbackRunning = false;
  let verifyTask = null;
  let passwordTask = null;
  let generation = 0;
  if (storage === undefined) {
    try { storage = globalThis.localStorage; } catch (_) { storage = null; }
  }

  if (captured.kind !== "none") {
    try {
      const localPath = /^\/(?!\/)[^?#\\]*$/.test(page.pathname || "") ? page.pathname : "/";
      history.replaceState(null, "", (redirectTo || localPath) + "#/sign-in");
    } catch (_) {
      scrubFailed = true;
    }
  }

  function assertSafeToLoad() {
    if (scrubFailed) throw failure("callback_scrub_failed");
  }

  function readPending() {
    let raw;
    try { raw = storage?.getItem(PENDING_KEY); }
    catch (_) { throw failure("storage_unavailable"); }
    if (!storage) throw failure("storage_unavailable");
    try {
      const value = JSON.parse(raw);
      const age = now() - value?.createdAt;
      if (value?.version !== 1 || typeof value.createdAt !== "number" || !Number.isFinite(age)
          || age < 0 || age > RETURN_TTL || typeof value.returnTo !== "string"
          || safeReturnTo(value.returnTo) !== value.returnTo) return null;
      return { createdAt: value.createdAt, returnTo: value.returnTo, raw };
    } catch (_) { return null; }
  }

  function probeStorage() {
    try {
      storage.setItem(PROBE_KEY, "1");
      if (storage.getItem(PROBE_KEY) !== "1") throw new Error("storage did not persist");
      storage.removeItem(PROBE_KEY);
    } catch (_) { throw failure("storage_unavailable"); }
  }

  function writePending(returnTo) {
    const value = JSON.stringify({ version: 1, createdAt: now(), returnTo: safeReturnTo(returnTo) });
    try {
      storage.setItem(PENDING_KEY, value);
      if (storage.getItem(PENDING_KEY) !== value) throw new Error("storage did not persist");
    } catch (_) { throw failure("storage_unavailable"); }
  }

  function removePending() {
    try { storage?.removeItem(PENDING_KEY); } catch (_) { /* Metadata only; TTL still bounds it. */ }
  }

  function removeConsumedPending(raw) {
    if (raw === null) return;
    try {
      if (storage?.getItem(PENDING_KEY) === raw) storage.removeItem(PENDING_KEY);
    } catch (_) { /* Never erase a newer request or fail an established session. */ }
  }

  function exclusive(operation) {
    // Best-effort cross-tab coordination, not a security/rate-limit boundary.
    // Supabase remains responsible for rate limiting and PKCE validation.
    if (typeof locks?.request === "function") {
      return locks.request("calblue-magic-link", { mode: "exclusive", ifAvailable: true }, (lock) => {
        if (!lock) throw failure("auth_busy");
        return operation();
      });
    }
    return operation();
  }

  function requestLink(client, emailInput, returnTo = "#/") {
    if (requestTask || callbackRunning || verifyTask || passwordTask) return Promise.reject(failure("auth_busy"));
    const email = normalizeEmail(emailInput);
    if (!email) return Promise.reject(failure("invalid_email"));
    if (!redirectTo) return Promise.reject(failure("unsupported_origin"));
    if (!client?.auth?.signInWithOtp) return Promise.reject(failure("request_failed"));
    const epoch = generation;
    requestTask = Promise.resolve().then(() => exclusive(async () => {
      if (epoch !== generation) throw failure("auth_busy");
      assertSafeToLoad();
      probeStorage(); // The SDK must not silently fall back to in-memory PKCE storage.
      const previous = readPending();
      if (previous && now() - previous.createdAt < RESEND_DELAY) throw failure("rate_limited");
      writePending(returnTo); // Cool down attempts too; a network retry must not spam email.
      try {
        const { error } = await client.auth.signInWithOtp({
          email,
          options: { emailRedirectTo: redirectTo, shouldCreateUser: true },
        });
        if (error) throw failure(error.status === 429 ? "rate_limited" : "request_failed");
      } catch (error) {
        throw failure(error?.code === "rate_limited" ? "rate_limited" : "request_failed");
      }
      if (epoch !== generation) throw failure("auth_busy");
      return { sent: true };
    })).catch((error) => {
      // Only our finite message/code vocabulary leaves the service.
      throw failure(Object.prototype.hasOwnProperty.call(MESSAGES, error?.code) ? error.code : "request_failed");
    }).finally(() => { requestTask = null; });
    return requestTask;
  }

  function completeCallback(client) {
    assertSafeToLoad();
    if (callbackTask) return callbackTask;
    if (captured.kind === "none") return Promise.resolve({ handled: false });
    // A link that carries the key itself is never used by loading the page: it waits for the
    // person to press the button (completeLink).
    if (captured.kind === "link") return Promise.resolve({ handled: false, link: true });
    // The loader may be retried without losing the only in-memory copy of code.
    if (!client?.auth?.exchangeCodeForSession) return Promise.reject(failure("request_failed"));
    if (requestTask || verifyTask || passwordTask) return Promise.reject(failure("auth_busy"));
    const callback = captured;
    captured = { kind: "none" };
    const epoch = generation;
    let returnTo = "#/";
    let consumedPending = null;
    callbackRunning = true;
    callbackTask = Promise.resolve().then(() => exclusive(async () => {
      if (epoch !== generation) throw failure("callback_failed");
      const pending = readPending();
      if (pending) returnTo = safeReturnTo(pending.returnTo);
      if (!redirectTo) throw failure("unsupported_origin");
      if (callback.kind !== "code") throw failure("callback_invalid");
      if (!pending) throw failure("callback_failed");
      consumedPending = pending.raw;
      const { data, error } = await client.auth.exchangeCodeForSession(callback.code);
      if (epoch !== generation) throw failure("callback_failed");
      if (error || !data?.session?.user?.id || !data.session.access_token) throw failure("callback_failed");
      return { handled: true, returnTo };
    })).catch((error) => {
      const code = ["unsupported_origin", "storage_unavailable", "callback_invalid"].includes(error?.code)
        ? error.code : "callback_failed";
      return { handled: true, error: MESSAGES[code], code, returnTo };
    }).finally(() => {
      callbackRunning = false;
      callback.code = null;
      removeConsumedPending(consumedPending);
    });
    // Cache completion, including failure: a consumed code must never be replayed
    // by a render/retry. A failed exchange requires a newly requested email link.
    return callbackTask;
  }

  // The email that carries the link also carries a code. Typing it signs in whichever browser it
  // is typed into, so it needs no stored request and no redirect address. Supabase checks the
  // code, limits the attempts and lets a code work once.
  function verifyCode(client, emailInput, codeInput, returnTo = "#/") {
    if (requestTask || callbackRunning || verifyTask || passwordTask) return Promise.reject(failure("auth_busy"));
    const email = normalizeEmail(emailInput);
    if (!email) return Promise.reject(failure("invalid_email"));
    const code = typeof codeInput === "string" ? codeInput.replace(/[\s-]/g, "") : "";
    if (!/^\d{6,10}$/.test(code)) return Promise.reject(failure("invalid_code"));
    if (!client?.auth?.verifyOtp) return Promise.reject(failure("code_failed"));
    const epoch = generation;
    verifyTask = Promise.resolve().then(() => exclusive(async () => {
      if (epoch !== generation) throw failure("auth_busy");
      assertSafeToLoad();
      let result;
      try { result = await client.auth.verifyOtp({ email, token: code, type: "email" }); } catch (_) { throw failure("code_failed"); }
      if (result?.error) throw failure(result.error.status === 429 ? "rate_limited" : "code_failed");
      if (!result?.data?.session?.user?.id || !result.data.session.access_token) throw failure("code_failed");
      if (epoch !== generation) throw failure("auth_busy");
      removePending(); // A link requested in this browser is no longer needed.
      return { signedIn: true, returnTo: safeReturnTo(returnTo) };
    })).catch((error) => {
      // Only our finite message/code vocabulary leaves the service.
      throw failure(Object.prototype.hasOwnProperty.call(MESSAGES, error?.code) ? error.code : "code_failed");
    }).finally(() => { verifyTask = null; });
    return verifyTask;
  }

  // The link in the email, as the templates write it now, brings the hash of the email's key to this
  // page. Opening the page spends nothing: the key is sent only when the person presses the button.
  // So the link works in whichever browser the mail app opens, a mail program that follows links
  // uses nothing up, and the code in the same email works until one of the two is used. It needs
  // no stored request; where this browser did ask, the person goes on to where they were going.
  const linkWaiting = () => captured.kind === "link";

  function completeLink(client) {
    if (requestTask || callbackRunning || verifyTask || passwordTask) return Promise.reject(failure("auth_busy"));
    if (captured.kind !== "link") return Promise.reject(failure("link_failed"));
    if (!client?.auth?.verifyOtp) return Promise.reject(failure("link_unavailable"));
    const link = captured;
    const epoch = generation;
    verifyTask = Promise.resolve().then(() => exclusive(async () => {
      if (epoch !== generation) throw failure("auth_busy");
      assertSafeToLoad();
      let returnTo = "#/";
      try {
        const pending = readPending();
        if (pending) returnTo = safeReturnTo(pending.returnTo);
      } catch (_) { /* No storage here: the link still signs in, and leads to the home page. */ }
      let result;
      try { result = await client.auth.verifyOtp({ token_hash: link.tokenHash, type: "email" }); }
      catch (_) { throw failure("link_unavailable"); }
      if (epoch !== generation) throw failure("auth_busy");
      const status = result?.error ? result.error.status : null;
      if (status === 429) throw failure("rate_limited");
      // The service refused the key: it was used, it is too old, or it never was one. It is of no
      // further use, so the page stops offering it. Anything else may work on a second press.
      const refused = typeof status === "number" && status >= 400 && status < 500;
      if (result?.error || !signedIn(result?.data)) {
        if (refused || !result?.error) {
          if (captured === link) captured = { kind: "none" };
          throw failure("link_failed");
        }
        throw failure("link_unavailable");
      }
      if (captured === link) captured = { kind: "none" };
      removePending(); // A link requested in this browser is no longer needed.
      return { signedIn: true, returnTo };
    })).catch((error) => {
      // Only our finite message/code vocabulary leaves the service.
      throw failure(Object.prototype.hasOwnProperty.call(MESSAGES, error?.code) ? error.code : "link_unavailable");
    }).finally(() => { verifyTask = null; });
    return verifyTask;
  }

  // The person chose another way to sign in: the page stops offering the link. The email's link
  // can be opened again, and its code still works.
  function dismissLink() {
    if (captured.kind === "link") captured = { kind: "none" };
  }

  // One password operation at a time, and never beside a link request, a callback or a code.
  // Only this service's own codes leave it: `fallback` stands for anything it does not know.
  function withPassword(fallback, operation) {
    const epoch = generation;
    passwordTask = Promise.resolve().then(() => exclusive(async () => {
      if (epoch !== generation) throw failure("auth_busy");
      assertSafeToLoad();
      const result = await operation();
      if (epoch !== generation) throw failure("auth_busy");
      return result;
    })).catch((error) => {
      throw failure(Object.prototype.hasOwnProperty.call(MESSAGES, error?.code) ? error.code : fallback);
    }).finally(() => { passwordTask = null; });
    return passwordTask;
  }
  const occupied = () => Boolean(requestTask || callbackRunning || verifyTask || passwordTask);
  const signedIn = (data) => Boolean(data?.session?.user?.id && data.session.access_token);

  // Sign-in with the account's password. It needs no email, no stored request and no redirect
  // address. Supabase checks the password and limits the attempts. A wrong email and a wrong
  // password get the same answer.
  function signInWithPassword(client, emailInput, password, returnTo = "#/") {
    if (occupied()) return Promise.reject(failure("auth_busy"));
    const email = normalizeEmail(emailInput);
    if (!email) return Promise.reject(failure("invalid_email"));
    if (typeof password !== "string" || password.length === 0) return Promise.reject(failure("password_missing"));
    if (password.length > 1000) return Promise.reject(failure("password_failed"));
    if (!client?.auth?.signInWithPassword) return Promise.reject(failure("password_unavailable"));
    return withPassword("password_unavailable", async () => {
      let result;
      try { result = await client.auth.signInWithPassword({ email, password }); } catch (_) { throw failure("password_unavailable"); }
      if (result?.error) {
        const status = typeof result.error.status === "number" ? result.error.status : 0;
        // No answer from the service, or a failure of its own, is not a wrong password.
        throw failure(refusal(result.error, status >= 400 && status < 500 ? "password_failed" : "password_unavailable"));
      }
      if (!signedIn(result?.data)) throw failure("password_unavailable");
      removePending(); // A link requested in this browser is no longer needed.
      return { signedIn: true, returnTo: safeReturnTo(returnTo) };
    });
  }

  // A new account with a password. Where the project confirms addresses, an email goes out with
  // a link (and the code): the account is usable once that is opened or typed, and until then
  // nobody is signed in. The link comes back to this browser like a sign-in link, so the same
  // record is kept for it. Where the project confirms nothing, the person is signed in at once.
  function createAccount(client, emailInput, password, returnTo = "#/") {
    if (occupied()) return Promise.reject(failure("auth_busy"));
    const email = normalizeEmail(emailInput);
    if (!email) return Promise.reject(failure("invalid_email"));
    if (!passwordOk(password)) return Promise.reject(failure("password_weak"));
    if (!redirectTo) return Promise.reject(failure("unsupported_origin"));
    if (!client?.auth?.signUp) return Promise.reject(failure("create_failed"));
    return withPassword("create_failed", async () => {
      probeStorage();
      const previous = readPending();
      if (previous && now() - previous.createdAt < RESEND_DELAY) throw failure("rate_limited");
      writePending(returnTo); // Cool down attempts too: each may send an email.
      let result;
      try {
        result = await client.auth.signUp({ email, password, options: { emailRedirectTo: redirectTo } });
      } catch (_) { throw failure("create_failed"); }
      if (result?.error) throw failure(refusal(result.error, "create_failed"));
      if (signedIn(result?.data)) {
        removePending();
        return { signedIn: true, returnTo: safeReturnTo(returnTo) };
      }
      return { signedIn: false, confirm: true };
    });
  }

  // A new password for the account that is signed in. An account that has only ever used the
  // email link has none: this sets its first.
  function setPassword(client, password) {
    if (occupied()) return Promise.reject(failure("auth_busy"));
    if (!passwordOk(password)) return Promise.reject(failure("password_weak"));
    if (!client?.auth?.updateUser) return Promise.reject(failure("password_not_saved"));
    return withPassword("password_not_saved", async () => {
      let result;
      try { result = await client.auth.updateUser({ password }); } catch (_) { throw failure("password_not_saved"); }
      if (result?.error) throw failure(refusal(result.error, "password_not_saved"));
      if (!result?.data?.user?.id) throw failure("password_not_saved");
      return { saved: true };
    });
  }

  function clearPending() {
    generation += 1;
    captured = { kind: "none" };
    removePending();
  }

  return { assertSafeToLoad, requestLink, completeCallback, verifyCode, linkWaiting, completeLink, dismissLink,
    signInWithPassword, createAccount, setPassword,
    clearPending };
}
