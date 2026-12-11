// The photographer role: what the app accepts from the database, and what it sends. Invented
// accounts. Shared by the browser page and the command line. No network or database call is made.
export function photographerLogicTests(photographers, t) {
  const id = (number) => `c0480000-0000-4000-8000-${String(number).padStart(12, "0")}`;
  const moment = "2026-12-10T16:19:40.123456+00:00";
  const person = (number, values = {}) => ({ account_id: id(number), email: `member-${number}@example.invalid`, display_name: "",
    player: `Invented Member ${number}`, chinese_name: "", ...values });
  const standing = (values = {}) => ({ photographer: false, admin: false, request: "none", requested_at: null, ...values });
  const result = (data) => ({ data, error: null });
  const failure = (code, message = "") => ({ data: null, error: { code, message } });
  const client = (answers) => {
    const calls = [];
    return { calls, rpc(name, parameters) { calls.push([name, parameters]); return Promise.resolve(answers[name]()); } };
  };
  const made = (double, values = {}) => photographers.createPhotographerService({ client: double, ...values });
  const offline = { rpc() { throw new Error("offline"); } };
  async function rejects(promise, code, a, label = "") {
    let caught = null;
    try { await promise; } catch (error) { caught = error; }
    a.equal(caught?.code, code, label);
  }

  t.testAsync("[photographers] the line for the admins is on one line, without spaces around it, and at most 300 characters", async (a) => {
    a.equal(photographers.photographerNote("  I take   photos\nat the\tgames "), "I take photos at the games");
    for (const none of [null, undefined, "", "   ", "\n"]) a.equal(photographers.photographerNote(none), "", JSON.stringify(none));
    a.equal(photographers.photographerNote("x".repeat(300)), "x".repeat(300));
    a.equal(photographers.photographerNote(` ${"x".repeat(300)} `), "x".repeat(300), "the limit is on what is sent");
    for (const bad of ["x".repeat(301), "bell\u0007", "escape\u001b[0m", 7, {}, ["line"], true]) {
      a.equal(photographers.photographerNote(bad), null, JSON.stringify(bad));
    }
    a.equal(photographers.PHOTOGRAPHER_LIMITS.note, 300);
  });

  t.testAsync("[photographers] a moment is shown as a day on the club's calendar", async (a) => {
    a.equal(photographers.photographerDayText("2026-12-11T03:30:00+00:00"), "Dec 10, 2026", "half past seven in the evening in California");
    a.equal(photographers.photographerDayText("2026-07-01T06:59:00Z"), "Jun 30, 2026");
    a.equal(photographers.photographerDayText(moment), "Dec 10, 2026");
    for (const bad of [null, undefined, "", "yesterday", 5, {}]) a.equal(photographers.photographerDayText(bad), "", JSON.stringify(bad));
  });

  t.testAsync("[photographers] a person is shown by the name on the sign-up lists, else the account's own name, else the email", async (a) => {
    const shown = photographers.photographerShownName;
    a.equal(shown({ player: "Invented Player", display_name: "Invented Account", email: "a@example.invalid" }), "Invented Player");
    a.equal(shown({ player: "  ", display_name: " Invented Account ", email: "a@example.invalid" }), "Invented Account");
    a.equal(shown({ player: "", display_name: "", email: "a@example.invalid" }), "a@example.invalid");
    a.equal(shown(null), "");
  });

  t.testAsync("[photographers] where an account stands is read strictly", async (a) => {
    const clean = photographers.photographerCleanStatus;
    a.equal(JSON.stringify(clean(standing())), JSON.stringify({ photographer: false, admin: false, request: "none", requestedAt: null, allowed: false }));
    a.equal(JSON.stringify(clean(standing({ request: "pending", requested_at: moment }))),
      JSON.stringify({ photographer: false, admin: false, request: "pending", requestedAt: moment, allowed: false }));
    a.equal(clean(standing({ request: "declined" })).request, "declined");
    a.equal(clean(standing({ photographer: true })).allowed, true, "a photographer may");
    a.equal(clean(standing({ admin: true })).allowed, true, "an admin may, without the role");
    a.equal(clean(standing({ admin: true })).photographer, false);
    // An admin who asked before being one: the request still shows, and they may already.
    a.equal(clean(standing({ admin: true, request: "pending", requested_at: moment })).allowed, true);
    const { requested_at: _left, ...withoutTime } = standing();
    a.equal(clean(withoutTime).request, "none", "no moment at all reads as none");
    for (const bad of [null, undefined, [], "none", standing({ photographer: "yes" }), standing({ admin: 1 }), standing({ request: "approved" }),
      standing({ request: "pending" }), standing({ request: "none", requested_at: moment }),
      standing({ request: "declined", requested_at: moment }), standing({ request: "pending", requested_at: "soon" }),
      standing({ request: "pending", requested_at: 5 }), standing({ photographer: true, request: "pending", requested_at: moment }),
      standing({ photographer: true, request: "declined" }), { photographer: false, admin: false }]) {
      a.equal(clean(bad), null, JSON.stringify(bad));
    }
  });

  t.testAsync("[photographers service] the standing is asked without parameters and read strictly", async (a) => {
    const double = client({ photographer_status: () => result(standing({ request: "pending", requested_at: moment })) });
    const read = await made(double).status();
    a.equal(read.request, "pending");
    a.equal(JSON.stringify(double.calls), JSON.stringify([["photographer_status", {}]]));
    for (const answer of [() => result(standing({ request: "approved" })), () => result(null), () => result([standing()]), () => ({ error: null }),
      () => null, () => failure("PGRST202", "Could not find the function"), () => failure("P0001", "photographer_conflict"),
      () => failure("22023", "photographer_invalid")]) {
      await rejects(made(client({ photographer_status: answer })).status(), "load_failed", a);
    }
    await rejects(made(client({ photographer_status: () => failure("42501", "photographer_forbidden") })).status(), "access_denied", a);
    await rejects(made(offline).status(), "load_failed", a);
    let refused = null;
    try { photographers.createPhotographerService({ client: null }); } catch (error) { refused = error; }
    a.equal(refused?.code, "load_failed");
  });

  t.testAsync("[photographers service] asking sends the line, or nothing, and is confirmed only by a waiting request", async (a) => {
    const waiting = () => result(standing({ request: "pending", requested_at: moment }));
    const double = client({ request_photographer: waiting });
    const service = made(double);
    a.equal((await service.request("  I take   photos\nat the games ")).request, "pending");
    await service.request("");
    await service.request();
    a.equal(JSON.stringify(double.calls), JSON.stringify([["request_photographer", { p_note: "I take photos at the games" }],
      ["request_photographer", { p_note: null }], ["request_photographer", { p_note: null }]]));
    for (const bad of ["x".repeat(301), "bell\u0007", 7, {}]) await rejects(service.request(bad), "invalid", a, JSON.stringify(bad));
    a.equal(double.calls.length, 3, "a line that cannot be sent is never sent");
    const tried = (answer) => made(client({ request_photographer: answer })).request("A line");
    await rejects(tried(() => failure("P0001", "photographer_conflict")), "conflict", a);
    await rejects(tried(() => failure("22023", "photographer_invalid")), "invalid", a);
    await rejects(tried(() => failure("42501", "photographer_forbidden")), "access_denied", a);
    await rejects(tried(() => failure("P0001", "something_else")), "unconfirmed", a);
    await rejects(tried(() => failure("57014", "canceling statement")), "unconfirmed", a);
    // An answer that does not say the request waits does not confirm it.
    await rejects(tried(() => result(standing())), "unconfirmed", a);
    await rejects(tried(() => result(standing({ photographer: true }))), "unconfirmed", a);
    await rejects(tried(() => result(standing({ request: "declined" }))), "unconfirmed", a);
    await rejects(tried(() => result(null)), "unconfirmed", a);
    await rejects(tried(() => null), "unconfirmed", a);
    await rejects(made(offline).request("A line"), "unconfirmed", a);
  });

  t.testAsync("[photographers service] the admins' list: requests in the database's order, photographers by name, nobody twice", async (a) => {
    const answer = { requests: [{ ...person(3), note: "I take photos", requested_at: moment }, { ...person(2, { player: "", display_name: "Invented Account" }), note: null, requested_at: moment }],
      photographers: [{ ...person(9, { player: "Invented Zed" }), since: moment }, { ...person(8, { player: "Invented Amy", chinese_name: " 艾米 " }), since: null }] };
    const double = client({ list_photographers: () => result(answer) });
    const listed = await made(double).list();
    a.equal(JSON.stringify(double.calls), JSON.stringify([["list_photographers", {}]]));
    a.equal(listed.requests.map((one) => one.id).join(), [id(3), id(2)].join(), "the longest waiting first, as the database orders them");
    a.equal(JSON.stringify(listed.requests[0]), JSON.stringify({ id: id(3), email: "member-3@example.invalid", display_name: "",
      player: "Invented Member 3", alias: "", note: "I take photos", requestedAt: moment }));
    a.equal(listed.requests[1].note, "", "no line reads as an empty one");
    a.equal(listed.photographers.map((one) => photographers.photographerShownName(one)).join("|"), "Invented Amy|Invented Zed");
    a.equal(listed.photographers[0].alias, "艾米");
    a.equal(listed.photographers[0].since, null);
    a.equal(listed.photographers[1].since, moment);
    const empty = await made(client({ list_photographers: () => result({ requests: [], photographers: [] }) })).list();
    a.equal(empty.requests.length + empty.photographers.length, 0);
    const request = (values = {}) => ({ ...person(3), note: null, requested_at: moment, ...values });
    const holder = (values = {}) => ({ ...person(9), since: null, ...values });
    for (const bad of [null, [], { requests: [] }, { requests: {}, photographers: [] },
      { requests: [request({ email: "" })], photographers: [] }, { requests: [request({ account_id: "three" })], photographers: [] },
      { requests: [request({ requested_at: null })], photographers: [] }, { requests: [request({ note: "" })], photographers: [] },
      { requests: [request({ note: "x".repeat(301) })], photographers: [] }, { requests: [request({ player: null })], photographers: [] },
      { requests: [], photographers: [holder({ since: "long ago" })] }, { requests: [], photographers: [holder({ chinese_name: 5 })] },
      { requests: [request()], photographers: [holder({ account_id: id(3) })] }, { requests: [request(), request()], photographers: [] },
      { requests: Array.from({ length: 101 }, (_, index) => request({ account_id: id(1000 + index) })), photographers: [] },
      { requests: [], photographers: Array.from({ length: 201 }, (_, index) => holder({ account_id: id(2000 + index) })) }]) {
      await rejects(made(client({ list_photographers: () => result(bad) })).list(), "load_failed", a, JSON.stringify(bad).slice(0, 80));
    }
    await rejects(made(client({ list_photographers: () => failure("42501", "photographer_forbidden") })).list(), "access_denied", a);
    await rejects(made(offline).list(), "load_failed", a);
  });

  t.testAsync("[photographers service] giving and taking the role name the account, and are confirmed by that account's answer", async (a) => {
    const double = client({ set_photographer: () => result({ ...person(4), photographer: true }) });
    const service = made(double);
    const given = await service.set(id(4).toUpperCase(), true);
    a.equal(given.id, id(4));
    a.equal(given.photographer, true);
    a.equal(JSON.stringify(double.calls), JSON.stringify([["set_photographer", { p_account: id(4), p_photographer: true }]]));
    const taken = await made(client({ set_photographer: () => result({ ...person(4), photographer: false }) })).set(id(4), false);
    a.equal(taken.photographer, false);
    for (const [account, value] of [["four", true], [null, true], [id(4), "yes"], [id(4), null], [id(4), undefined]]) {
      await rejects(service.set(account, value), "invalid", a, JSON.stringify([account, value]));
    }
    a.equal(double.calls.length, 1, "what is not an account and a yes or no is never sent");
    const tried = (answer, value = true) => made(client({ set_photographer: answer })).set(id(4), value);
    await rejects(tried(() => failure("42501", "photographer_forbidden")), "access_denied", a);
    await rejects(tried(() => failure("P0001", "photographer_conflict")), "conflict", a);
    await rejects(tried(() => failure("22023", "photographer_invalid")), "invalid", a);
    // Another account's answer, the opposite answer, or no answer: not confirmed.
    await rejects(tried(() => result({ ...person(5), photographer: true })), "unconfirmed", a);
    await rejects(tried(() => result({ ...person(4), photographer: false })), "unconfirmed", a);
    await rejects(tried(() => result({ ...person(4), photographer: true }), false), "unconfirmed", a);
    await rejects(tried(() => result({ ...person(4) })), "unconfirmed", a);
    await rejects(tried(() => result(null)), "unconfirmed", a);
    await rejects(made(offline).set(id(4), true), "unconfirmed", a);
  });

  t.testAsync("[photographers service] turning a request down names the account, and is confirmed by that account's answer", async (a) => {
    const double = client({ decline_photographer_request: () => result({ ...person(3), photographer: false }) });
    const declined = await made(double).decline(id(3));
    a.equal(declined.id, id(3));
    a.equal(declined.photographer, false);
    a.equal(JSON.stringify(double.calls), JSON.stringify([["decline_photographer_request", { p_account: id(3) }]]));
    await rejects(made(double).decline("three"), "invalid", a);
    a.equal(double.calls.length, 1);
    const tried = (answer) => made(client({ decline_photographer_request: answer })).decline(id(3));
    await rejects(tried(() => failure("P0001", "photographer_conflict")), "conflict", a);
    await rejects(tried(() => failure("42501", "photographer_forbidden")), "access_denied", a);
    await rejects(tried(() => result({ ...person(3), photographer: true })), "unconfirmed", a);
    await rejects(tried(() => result({ ...person(4), photographer: false })), "unconfirmed", a);
    await rejects(made(offline).decline(id(3)), "unconfirmed", a);
  });

  t.testAsync("[photographers service] one change at a time, and nothing for a screen that is gone", async (a) => {
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const calls = [];
    const slow = { rpc(name, parameters) { calls.push([name, parameters]); return held; } };
    const service = made(slow);
    const first = service.set(id(4), true);
    await rejects(service.set(id(5), true), "busy", a);
    await rejects(service.decline(id(3)), "busy", a);
    await rejects(service.request("A line"), "busy", a);
    release(result({ ...person(4), photographer: true }));
    a.equal((await first).id, id(4));
    a.equal(calls.length, 1);
    // A screen that is gone before the call: nothing is sent. Gone while the call was out: not confirmed.
    const gone = client({ set_photographer: () => result({ ...person(4), photographer: true }), photographer_status: () => result(standing()) });
    await rejects(made(gone, { isCurrent: () => false }).set(id(4), true), "stale_request", a);
    await rejects(made(gone, { isCurrent: () => false }).status(), "stale_request", a);
    await rejects(made(gone, { isCurrent: () => { throw new Error("gone"); } }).status(), "stale_request", a);
    a.equal(gone.calls.length, 0);
    let here = true;
    const leaving = { rpc() { here = false; return Promise.resolve(result({ ...person(4), photographer: true })); } };
    await rejects(made(leaving, { isCurrent: () => here }).set(id(4), true), "unconfirmed", a);
    // A request that was called off before it was sent (what an AbortController's signal says).
    await rejects(made(gone).status({ signal: { aborted: true } }), "stale_request", a);
    await rejects(made(gone).set(id(4), true, { signal: { aborted: true } }), "stale_request", a);
    a.equal(gone.calls.length, 0);
  });
}
