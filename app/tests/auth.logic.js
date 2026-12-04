export function authTestEnvironment(overrides = {}) {
  const values = new Map();
  const location = { origin: "http://localhost:8080", pathname: "/app/", search: "", hash: "#/sign-in", ...overrides };
  const environment = {
    location,
    clock: 1000000000000,
    replacements: [],
    values,
    storage: {
      getItem(key) { return values.has(key) ? values.get(key) : null; },
      setItem(key, value) { values.set(key, String(value)); },
      removeItem(key) { values.delete(key); },
    },
    history: {
      replaceState(_state, _title, url) {
        environment.replacements.push(url);
        location.search = "";
        location.hash = "#/sign-in";
      },
    },
    now: () => environment.clock,
    locks: null,
  };
  return environment;
}

export function authLogicTests(auth, t) {
  t.test("auth redirect URLs are exactly the four configured origin/path pairs", () => {
    for (const [origin, pathname] of [["http://localhost:8080", "/app/"],
      ["http://localhost:8091", "/app/"], ["https://app.calbluefc.com", "/"], ["https://calbluefc.com", "/app/"]]) {
      t.equal(auth.allowedRedirectUrl({ origin, pathname, search: "?code=secret", hash: "#/identity" }), origin + pathname);
    }
    for (const [origin, pathname] of [["http://127.0.0.1:8080", "/app/"],
      ["http://localhost:8081", "/app/"], ["http://localhost:8080", "/app"],
      ["https://app.calbluefc.com.evil.example", "/"], ["http://app.calbluefc.com", "/"],
      ["https://app.calbluefc.com", "/app/"], ["https://app.calbluefc.com", "/?next=evil"],
      // The site's own address is the secure one, with the trailing slash, and nothing near it.
      ["http://calbluefc.com", "/app/"], ["https://www.calbluefc.com", "/app/"], ["https://calbluefc.com", "/app"],
      ["https://calbluefc.com", "/app/index.html"], ["https://calbluefc.com", "/"], ["https://calbluefc.com", "/app//"],
      ["https://calbluefc.com", "/APP/"], ["https://calbluefc.com.evil.example", "/app/"],
      ["https://evilcalbluefc.com", "/app/"], ["https://calbluefc.com:8443", "/app/"]]) {
      t.equal(auth.allowedRedirectUrl({ origin, pathname }), null, origin + pathname);
    }
  });

  t.test("return destinations allow only known static internal routes", () => {
    for (const route of ["/", "/games", "/identity", "/admin/verify", "/admin/payments", "/admin/audit", "/admin/clubs"]) {
      t.equal(auth.safeReturnTo(route), "#" + route);
      t.equal(auth.safeReturnTo("#" + route), "#" + route);
    }
    for (const value of [null, {}, "https://evil.example", "//evil.example", "#//evil.example", "javascript:alert(1)",
      "#/sign-in", "#/sign-out", "#/missing", "#/identity?next=https://evil.example", "#/%69dentity", "#/../identity",
      "#/identity/", "#/identity\\evil", "#/identity\n"]) {
      t.equal(auth.safeReturnTo(value), "#/");
    }
  });

  t.test("return destinations allow the session list and one session by its id, and nothing near them", () => {
    const session = "/sessions/c0340000-0000-4000-8000-000000000001";
    for (const route of ["/sessions", "/sessions/run", "/admin/attendance", "/admin/fees", "/admin/admins", session, session + "/check-in"]) {
      t.equal(auth.safeReturnTo(route), "#" + route);
      t.equal(auth.safeReturnTo("#" + route), "#" + route);
    }
    for (const value of ["#/sessions/", "#/sessions/abc", "#" + session + "/", "#" + session + "?next=//evil.example",
      "#" + session.toUpperCase(), "#" + session + "\n", "#/sessions/../identity", "#" + session + "0",
      "#/sessions//c0340000-0000-4000-8000-000000000001", "#/session/c0340000-0000-4000-8000-000000000001",
      "#" + session + "/check-in/", "#" + session + "/check-out", "#/sessions/run/", "#/sessions/check-in"]) {
      t.equal(auth.safeReturnTo(value), "#/", value);
    }
  });

  t.test("email validation trims, preserves local-part case and normalizes the domain", () => {
    t.equal(auth.normalizeEmail("  Member+club@EXAMPLE.COM  "), "Member+club@example.com");
    for (const email of [null, {}, "", "plain-address", "a@@example.com", "a@localhost", "a@-example.com",
      "a@example..com", ".a@example.com", "a..b@example.com", "a.@example.com", "a b@example.com",
      "a\u0000@example.com", "Name <a@example.com>", "a@example.com\nBcc:b@example.com", "x".repeat(65) + "@example.com"]) {
      t.equal(auth.normalizeEmail(email), null);
    }
  });

  t.test("only a single explicit top-level PKCE code is accepted", () => {
    t.equal(auth.parseAuthCallback({ search: "?code=synthetic-code_123", hash: "" }).kind, "code");
    t.equal(auth.parseAuthCallback({ search: "?co%64e=synthetic-code_123", hash: "" }).code, "synthetic-code_123");
    t.equal(auth.parseAuthCallback({ search: "?code=synthetic-code_123&next=https://evil.example", hash: "#/admin/audit" }).kind, "code");
    t.equal(auth.parseAuthCallback({ search: "", hash: "#/identity" }).kind, "none");
    t.equal(auth.parseAuthCallback({ search: "?campaign=club", hash: "#/games" }).kind, "none");
    for (const search of ["?code=", "?code=a&code=b", "?code=a&error=denied", "?code=%broken", "?code=a+b", "?CODE=a",
      "?error_description=UNTRUSTED", "?access_token=token&refresh_token=other", "?type=recovery"]) {
      t.equal(auth.parseAuthCallback({ search, hash: "" }).kind, "error");
    }
  });

  t.test("implicit tokens, fragment codes and route-query callback material are rejected", () => {
    for (const hash of ["#code=synthetic-code_123", "#?code=synthetic-code_123", "#?access_token=token",
      "#?%63ode=synthetic-code_123", "#access_token=token&refresh_token=other",
      "#error_description=UNTRUSTED", "#/sign-in?code=synthetic-code_123", "#/games?provider_token=secret"]) {
      t.equal(auth.parseAuthCallback({ search: "", hash }).kind, "error");
      t.equal(auth.parseAuthCallback({ search: "?code=synthetic-code_123", hash }).kind, "error");
    }
  });

  t.test("a sign-in email's own link is the hash of its key and the kind email, in the address's query and nowhere else", () => {
    const key = "pkce_" + "0123456789abcdef".repeat(3) + "01234567";
    const link = auth.parseAuthCallback({ search: "?token_hash=" + key + "&type=email", hash: "" });
    t.equal(link.kind, "link");
    t.equal(link.tokenHash, key);
    t.equal(auth.parseAuthCallback({ search: "?type=email&token_hash=" + key, hash: "#/sign-in" }).kind, "link", "either order, before the app's own route");
    t.equal(auth.parseAuthCallback({ search: "?token_hash=" + key + "&type=email&utm_source=mail", hash: "" }).kind, "link",
      "what a mail program adds is ignored");
    t.equal(auth.parseAuthCallback({ search: "?token_hash=" + key.slice(5) + "&type=email", hash: "" }).tokenHash, key.slice(5),
      "a key without the prefix");
    for (const search of ["?token_hash=" + key, "?token_hash=" + key + "&type=recovery", "?token_hash=" + key + "&type=signup",
      "?token_hash=" + key + "&type=magiclink", "?token_hash=" + key + "&type=", "?token_hash=" + key + "&type=email&code=abc",
      "?token_hash=" + key + "&token_hash=" + key + "&type=email", "?token_hash=" + key + "&type=email&type=email",
      "?token_hash=short&type=email", "?token_hash=&type=email", "?token_hash=" + "a".repeat(257) + "&type=email",
      "?token_hash=has+space0000000000&type=email", "?token_hash=" + key + "%3Cb%3E&type=email", "?TOKEN_HASH=" + key + "&type=email",
      "?token_hash=" + key + "&TYPE=email", "?token_hash=" + key + "&type=EMAIL", "?token_hash=" + key + "&type=email&error=denied",
      "?token_hash=%broken&type=email"]) {
      t.equal(auth.parseAuthCallback({ search, hash: "" }).kind, "error", search);
    }
    for (const hash of ["#token_hash=" + key + "&type=email", "#/sign-in?token_hash=" + key + "&type=email",
      "#?token_hash=" + key + "&type=email"]) {
      t.equal(auth.parseAuthCallback({ search: "", hash }).kind, "error", hash);
      t.equal(auth.parseAuthCallback({ search: "?token_hash=" + key + "&type=email", hash }).kind, "error", "both: " + hash);
    }
  });

  t.test("factory scrubs callback material synchronously, before any SDK load", () => {
    for (const callback of [{ search: "?code=synthetic-code_123", hash: "#/identity" },
      { search: "?token_hash=pkce_0123456789abcdef0123456789abcdef&type=email", hash: "" },
      { search: "", hash: "#?code=synthetic-code_123" },
      { search: "?error_description=UNTRUSTED", hash: "#access_token=secret" }]) {
      const environment = authTestEnvironment(callback);
      const flow = auth.createAuthFlow(environment);
      t.equal(environment.replacements.length, 1);
      t.equal(environment.replacements[0], "http://localhost:8080/app/#/sign-in");
      t.equal(environment.location.search, "");
      flow.assertSafeToLoad();
    }
    const ordinary = authTestEnvironment({ hash: "#/identity" });
    auth.createAuthFlow(ordinary);
    t.equal(ordinary.replacements.length, 0);
  });

  t.test("a failed URL scrub forbids SDK construction without leaking callback text", () => {
    const environment = authTestEnvironment({ search: "?code=private-code" });
    environment.history.replaceState = () => { throw new Error("UNTRUSTED provider details"); };
    const flow = auth.createAuthFlow(environment);
    let error;
    try { flow.assertSafeToLoad(); } catch (caught) { error = caught; }
    t.equal(error?.code, "callback_scrub_failed");
    t.assert(!error.message.includes("private-code"));
    t.assert(!error.message.includes("UNTRUSTED"));
  });
}
