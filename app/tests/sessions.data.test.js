// The session service against exact RPC doubles, shared by the browser page and the command
// line. No network, Auth or database call is made.
export function sessionDataTests(sessions, t) {
  const one = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const player = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const summary = (values = {}) => ({ id: one, game_type: "pickup", title: "Saturday pickup", venue: null,
    field_label: null, timezone: "America/Los_Angeles", gather_time: null,
    start_time: "2026-12-06T03:00:00+00:00", end_time: null, game_date: "2026-12-05", capacity: 16,
    waitlist_enabled: true, registration_opens_at: null, registration_closes_at: null, kit_color: null,
    notes: null, status: "published", cancellation_reason: null, fee: 5, places_taken: 12, waiting: 0,
    sign_up_open: true, started: false, ...values });
  const listing = (values = {}) => ({ sessions: [{ ...summary(), my_sign_ups: [] }], has_more: true, players: [],
    signed_in: false, ...values });
  const detail = (values = {}) => ({ session: summary(), viewer: { signed_in: false, names_visible: false,
    can_check_in: false, is_admin: false }, my_sign_ups: [], players: [], attendees: null, waitlist: null,
    roster: null, ...values });
  const seat = (values = {}) => ({ player_id: player, status: "registered", waitlist_position: null,
    late_cancel: false, ...values });
  const result = (data) => ({ data, error: null });
  const refused = (code, message) => ({ data: null, error: { code, message, details: "PRIVATE", hint: "PRIVATE" } });

  function gate() {
    let resolve;
    const promise = new Promise((yes) => { resolve = yes; });
    return { promise, resolve };
  }
  function database(...responses) {
    const queue = [...responses];
    const client = {
      calls: [],
      from() { throw new Error("Sessions must use the checked functions, not tables."); },
      rpc(name, parameters) {
        const call = { name, parameters, signal: null };
        client.calls.push(call);
        const builder = {
          abortSignal(signal) { call.signal = signal; return builder; },
          then(resolve, reject) {
            const response = queue.shift();
            return Promise.resolve().then(() => {
              if (response instanceof Error) throw response;
              return typeof response === "function" ? response(call) : response;
            }).then(resolve, reject);
          },
        };
        return builder;
      },
    };
    return client;
  }
  const service = (client, values = {}) => sessions.createSessionService({ client, ...values });
  async function rejects(promise, code, a) {
    let error;
    try { await promise; } catch (caught) { error = caught; }
    a.equal(error?.code, code);
    // Nothing the database said beyond the code reaches the caller.
    if (error) a.equal(error.message, code);
  }

  t.testAsync("[sessions data] a service needs a client that can call functions", async (a) => {
    for (const bad of [null, undefined, {}, { rpc: "no" }]) {
      let error;
      try { sessions.createSessionService({ client: bad }); } catch (caught) { error = caught; }
      a.equal(error?.code, "load_failed");
    }
  });

  t.testAsync("[sessions data] the list asks for one page and returns what the database sent", async (a) => {
    const client = database(result(listing()), result(listing({ has_more: false })));
    const signal = { aborted: false };
    const page = await service(client).list({ offset: 20, signal });
    a.equal(client.calls.length, 1);
    a.equal(client.calls[0].name, "list_sessions");
    a.equal(JSON.stringify(client.calls[0].parameters), JSON.stringify({ p_offset: 20 }));
    a.equal(client.calls[0].signal, signal);
    a.equal(page.sessions[0].id, one);
    a.equal(page.hasMore, true);
    a.equal(page.signedIn, false);
    a.equal((await service(client).list()).hasMore, false);
    a.equal(JSON.stringify(client.calls[1].parameters), JSON.stringify({ p_offset: 0 }));
  });

  t.testAsync("[sessions data] a bad page number is refused before any call", async (a) => {
    const client = database();
    for (const offset of [-1, 1.5, "0", null, 100001, NaN]) await rejects(service(client).list({ offset }), "invalid_session", a);
    a.equal(client.calls.length, 0);
  });

  t.testAsync("[sessions data] reads report refusals, failures and unexpected answers apart", async (a) => {
    const cases = [
      [refused("42501", "permission denied"), "access_denied"],
      [refused("P0001", "session_not_found"), "not_found"],
      [refused("22023", "session_invalid"), "invalid_session"],
      [refused("P0001", "something new"), "load_failed"],
      [refused("XX000", "internal"), "load_failed"],
      [new Error("network"), "load_failed"],
      [result({ sessions: "none" }), "load_failed"],
      [{ error: null }, "load_failed"],
      [null, "load_failed"],
    ];
    for (const [response, code] of cases) await rejects(service(database(response)).list(), code, a);
  });

  t.testAsync("[sessions data] an answer for a screen that is gone is dropped", async (a) => {
    await rejects(service(database(result(listing())), { isCurrent: () => false }).list(), "stale_request", a);
    await rejects(service(database(result(listing()))).list({ signal: { aborted: true } }), "stale_request", a);
    let current = true;
    const client = database(() => { current = false; return result(listing()); });
    await rejects(service(client, { isCurrent: () => current }).list(), "stale_request", a);
    await rejects(service(database(result(listing())), { isCurrent: () => { throw new Error("gone"); } }).list(), "stale_request", a);
  });

  t.testAsync("[sessions data] one session is read by its id and must be the one asked for", async (a) => {
    const client = database(result(detail()), result(detail({ session: summary({ id: player }) })));
    const loaded = await service(client).detail(one.toUpperCase());
    a.equal(client.calls[0].name, "session_detail");
    a.equal(JSON.stringify(client.calls[0].parameters), JSON.stringify({ p_session: one }));
    a.equal(loaded.session.id, one);
    a.equal(loaded.attendees, null);
    await rejects(service(client).detail(one), "load_failed", a);
    await rejects(service(client).detail("not-an-id"), "not_found", a);
    a.equal(client.calls.length, 2);
  });

  t.testAsync("[sessions data] signing up sends the session and the player and reports the place", async (a) => {
    const client = database(result(seat()), result(seat({ status: "waitlisted", waitlist_position: 3 })));
    const first = await service(client).signUp(one, player);
    a.equal(client.calls[0].name, "sign_up_for_session");
    a.equal(JSON.stringify(client.calls[0].parameters), JSON.stringify({ p_session: one, p_player: player }));
    a.equal(first.status, "registered");
    a.equal(first.waitlistPosition, null);
    const second = await service(client).signUp(one, player);
    a.equal(second.status, "waitlisted");
    a.equal(second.waitlistPosition, 3);
  });

  t.testAsync("[sessions data] cancelling reports a late cancellation", async (a) => {
    const client = database(result(seat({ status: "cancelled", late_cancel: true })));
    const cancelled = await service(client).cancel(one, player);
    a.equal(client.calls[0].name, "cancel_session_sign_up");
    a.equal(JSON.stringify(client.calls[0].parameters), JSON.stringify({ p_session: one, p_player: player }));
    a.equal(cancelled.status, "cancelled");
    a.equal(cancelled.lateCancel, true);
  });

  t.testAsync("[sessions data] the database's refusals of a change keep their meaning", async (a) => {
    const cases = [
      [refused("42501", "session_forbidden"), "access_denied"],
      [refused("P0001", "session_not_found"), "not_found"],
      [refused("P0001", "session_closed"), "closed"],
      [refused("P0001", "session_full"), "full"],
      [refused("P0001", "session_conflict"), "conflict"],
      [refused("22023", "session_invalid"), "invalid_session"],
    ];
    for (const [response, code] of cases) {
      await rejects(service(database(response)).signUp(one, player), code, a);
      await rejects(service(database(response)).cancel(one, player), code, a);
    }
  });

  t.testAsync("[sessions data] a change with no clear answer is reported as unconfirmed", async (a) => {
    const unclear = [new Error("network"), null, { error: null }, refused("XX000", "internal"), refused("P0001", "something new"),
      result(null), result(seat({ player_id: one })), result(seat({ status: "cancelled" })),
      result(seat({ status: "waitlisted" })), result(seat({ waitlist_position: 2 })), result(seat({ late_cancel: "no" }))];
    for (const response of unclear) await rejects(service(database(response)).signUp(one, player), "unconfirmed", a);
    await rejects(service(database(result(seat()))).cancel(one, player), "unconfirmed", a);
    let current = true;
    const client = database(() => { current = false; return result(seat()); });
    await rejects(service(client, { isCurrent: () => current }).signUp(one, player), "unconfirmed", a);
  });

  t.testAsync("[sessions data] a change needs two ids and a current screen before anything is sent", async (a) => {
    const client = database();
    await rejects(service(client).signUp("x", player), "invalid_session", a);
    await rejects(service(client).cancel(one, null), "invalid_session", a);
    await rejects(service(client, { isCurrent: () => false }).signUp(one, player), "stale_request", a);
    a.equal(client.calls.length, 0);
  });

  const counts = (values = {}) => ({ signed_up: 3, present: 1, absent: 0, excused: 0, unmarked: 2, waiting: 0, ...values });
  const previewed = (values = {}) => ({ session: summary({ started: true, sign_up_open: false }), fee: 5, no_show_fee: 0,
    can_finish: true, finished: false, charged: [{ player_id: player, display_name: "Sam", kind: "game_fee", amount: 5,
      billable: true, payer_name: null, via_guardian: false }], not_charged: [], players: 1, total: 5, ...values });
  const finished = (values = {}) => ({ status: "locked", already_finished: false, players: 1, total: 5, ...values });

  t.testAsync("[sessions data] the to-finish list is one call with no arguments", async (a) => {
    const client = database(result({ sessions: [{ ...summary({ started: true }), counts: counts() }] }), result({ sessions: "x" }));
    const due = await service(client).toFinish();
    a.equal(client.calls[0].name, "list_sessions_to_finish");
    a.equal(JSON.stringify(client.calls[0].parameters), "{}");
    a.equal(due.sessions[0].counts.present, 1);
    await rejects(service(client).toFinish(), "load_failed", a);
    await rejects(service(database(refused("42501", "session_forbidden"))).toFinish(), "access_denied", a);
  });

  t.testAsync("[sessions data] marking attendance sends the players once each and returns the counts", async (a) => {
    const client = database(result(counts({ present: 2, unmarked: 1 })));
    const marked = await service(client).mark(one, [player, one.toUpperCase()], "present");
    a.equal(client.calls[0].name, "mark_session_attendance");
    a.equal(JSON.stringify(client.calls[0].parameters),
      JSON.stringify({ p_session: one, p_players: [player, one], p_attendance: "present" }));
    a.equal(marked.present, 2);
    const idle = database();
    for (const [players, attendance] of [[[], "present"], [[player, player], "present"], [["x"], "present"],
      [[player], "late"], [null, "present"], [Array.from({ length: 501 }, () => player), "absent"]]) {
      await rejects(service(idle).mark(one, players, attendance), "invalid_session", a);
    }
    await rejects(service(idle).mark("x", [player], "present"), "invalid_session", a);
    a.equal(idle.calls.length, 0);
    await rejects(service(database(refused("P0001", "session_conflict"))).mark(one, [player], "absent"), "conflict", a);
    await rejects(service(database(refused("42501", "session_forbidden"))).mark(one, [player], "absent"), "access_denied", a);
    await rejects(service(database(result({ present: 1 }))).mark(one, [player], "absent"), "unconfirmed", a);
  });

  t.testAsync("[sessions data] a walk-in returns the counts and the session's new limit", async (a) => {
    const client = database(result({ ...counts({ signed_up: 4 }), player_id: player, capacity: 17 }),
      result({ ...counts(), player_id: player, capacity: null }));
    const added = await service(client).addWalkIn(one, player);
    a.equal(client.calls[0].name, "add_walk_in");
    a.equal(JSON.stringify(client.calls[0].parameters), JSON.stringify({ p_session: one, p_player: player }));
    a.equal(added.capacity, 17);
    a.equal(added.signed_up, 4);
    a.equal((await service(client).addWalkIn(one, player)).capacity, null);
    await rejects(service(database(result({ ...counts(), player_id: one, capacity: 17 }))).addWalkIn(one, player), "unconfirmed", a);
    await rejects(service(database(result({ ...counts(), player_id: player, capacity: 0 }))).addWalkIn(one, player), "unconfirmed", a);
    await rejects(service(database()).addWalkIn(one, "x"), "invalid_session", a);
  });

  t.testAsync("[sessions data] the preview is read for one session and must be that session", async (a) => {
    const client = database(result(previewed()), result(previewed({ session: summary({ id: player }) })), result(previewed({ total: 9 })));
    const shown = await service(client).preview(one);
    a.equal(client.calls[0].name, "preview_session_charges");
    a.equal(JSON.stringify(client.calls[0].parameters), JSON.stringify({ p_session: one }));
    a.equal(shown.players, 1);
    a.equal(shown.total, 5);
    await rejects(service(client).preview(one), "load_failed", a);
    await rejects(service(client).preview(one), "load_failed", a);
    await rejects(service(client).preview("x"), "not_found", a);
    a.equal(client.calls.length, 3);
  });

  t.testAsync("[sessions data] finishing sends back the count and total that were shown", async (a) => {
    const client = database(result(finished()), result(finished({ already_finished: true })));
    const done = await service(client).finish(one, 1, 5);
    a.equal(client.calls[0].name, "finalise_session");
    a.equal(JSON.stringify(client.calls[0].parameters),
      JSON.stringify({ p_session: one, p_expected_players: 1, p_expected_total: 5 }));
    a.equal(done.alreadyFinished, false);
    a.equal(done.players, 1);
    a.equal(done.total, 5);
    a.equal((await service(client).finish(one, 0, 0)).alreadyFinished, true);
    const idle = database();
    for (const [players, total] of [[-1, 5], [1.5, 5], [1, -1], [1, "5"], [1, NaN], [null, 5]]) {
      await rejects(service(idle).finish(one, players, total), "invalid_session", a);
    }
    a.equal(idle.calls.length, 0);
  });

  t.testAsync("[sessions data] finishing keeps the database's reasons, and an unclear answer is unconfirmed", async (a) => {
    const cases = [
      [refused("P0001", "session_changed"), "changed"], [refused("P0001", "session_not_started"), "not_started"],
      [refused("P0001", "session_conflict"), "conflict"], [refused("42501", "session_forbidden"), "access_denied"],
      [refused("23514", "billing_history_closed"), "period_closed"], [refused("23514", "something else"), "unconfirmed"],
      [refused("P0001", "session_charge_mismatch"), "unconfirmed"], [new Error("network"), "unconfirmed"],
      [result({ status: "completed", already_finished: false, players: 1, total: 5 }), "unconfirmed"],
      [result(finished({ total: -5 })), "unconfirmed"],
    ];
    for (const [response, code] of cases) await rejects(service(database(response)).finish(one, 1, 5), code, a);
  });

  t.testAsync("[sessions data] the report is asked for two dates at most a year apart", async (a) => {
    const answer = { from: "2026-10-01", to: "2026-12-31", sessions: [], players: [] };
    const client = database(result(answer), result({ ...answer, to: "2026-12-30" }), result({ ...answer, sessions: "x" }));
    const report = await service(client).report("2026-10-01", "2026-12-31");
    a.equal(client.calls[0].name, "attendance_report");
    a.equal(JSON.stringify(client.calls[0].parameters), JSON.stringify({ p_from: "2026-10-01", p_to: "2026-12-31" }));
    a.equal(report.sessions.length, 0);
    await rejects(service(client).report("2026-10-01", "2026-12-31"), "load_failed", a);
    await rejects(service(client).report("2026-10-01", "2026-12-31"), "load_failed", a);
    const idle = database();
    for (const [from, to] of [["2026-12-31", "2026-10-01"], ["2026-10-01", ""], ["soon", "2026-12-31"],
      ["2025-01-01", "2026-12-31"], [null, null]]) {
      await rejects(service(idle).report(from, to), "invalid_range", a);
    }
    a.equal(idle.calls.length, 0);
    a.equal((await service(database(result({ from: "2026-01-01", to: "2027-01-02", sessions: [], players: [] })))
      .report("2026-01-01", "2027-01-02")).to, "2027-01-02");
    await rejects(service(database(refused("42501", "session_forbidden"))).report("2026-10-01", "2026-12-31"), "access_denied", a);
  });

  // A stand-in for the table query builder: records every step, answers once awaited.
  function table(response) {
    const steps = [];
    const builder = {
      steps,
      then(resolve, reject) {
        return Promise.resolve().then(() => {
          if (response instanceof Error) throw response;
          return response;
        }).then(resolve, reject);
      },
    };
    for (const name of ["select", "ilike", "order", "limit", "insert", "single", "abortSignal"]) {
      builder[name] = (...args) => { steps.push([name, ...args]); return builder; };
    }
    const client = { steps, tables: [], rpc() { throw new Error("no function call here"); },
      from(name) { client.tables.push(name); return builder; } };
    return client;
  }
  const people = (client, values = {}) => sessions.createSessionPeopleService({ client, ...values });

  t.testAsync("[sessions people] a search reads two columns of at most twenty players by name", async (a) => {
    const client = table(result([{ id: player, display_name: "Sam Example", legal_name: "PRIVATE" }]));
    const signal = { aborted: false };
    const found = await people(client).find("  Sam ", { signal });
    a.equal(client.tables.join(), "players");
    a.equal(JSON.stringify(client.steps), JSON.stringify([["select", "id,display_name"], ["ilike", "display_name", "%Sam%"],
      ["order", "display_name", { ascending: true }], ["order", "id", { ascending: true }], ["limit", 20],
      ["abortSignal", signal]]));
    a.equal(JSON.stringify(found), JSON.stringify([{ id: player, display_name: "Sam Example" }]));
    const idle = table(result([]));
    for (const bad of ["", "a", null]) await rejects(people(idle).find(bad), "invalid_session", a);
    a.equal(idle.tables.length, 0);
    await rejects(people(table(refused("42501", "denied"))).find("Sam"), "access_denied", a);
    await rejects(people(table(new Error("network"))).find("Sam"), "load_failed", a);
    await rejects(people(table(result([{ id: "x", display_name: "Sam" }]))).find("Sam"), "load_failed", a);
    await rejects(people(table(result(Array.from({ length: 21 }, () => ({ id: player, display_name: "Sam" }))))).find("Sam"), "load_failed", a);
    await rejects(people(table(result([])), { isCurrent: () => false }).find("Sam"), "stale_request", a);
  });

  t.testAsync("[sessions people] a guest is stored with a name only, and an unclear answer says so", async (a) => {
    const client = table(result({ id: player, display_name: "Guest G" }));
    const guest = await people(client).addGuest("  Guest   G ");
    a.equal(JSON.stringify(client.steps), JSON.stringify([["insert", { display_name: "Guest G" }], ["select", "id,display_name"], ["single"]]));
    a.equal(guest.id, player);
    a.equal(guest.display_name, "Guest G");
    await rejects(people(table(result(null))).addGuest(""), "invalid_session", a);
    await rejects(people(table(refused("42501", "denied"))).addGuest("Guest G"), "access_denied", a);
    await rejects(people(table(new Error("network"))).addGuest("Guest G"), "guest_unconfirmed", a);
    await rejects(people(table(result({ id: player, display_name: "Someone else" }))).addGuest("Guest G"), "guest_unconfirmed", a);
    await rejects(people(table(result(null))).addGuest("Guest G"), "guest_unconfirmed", a);
    let error;
    try { sessions.createSessionPeopleService({ client: { rpc() {} } }); } catch (caught) { error = caught; }
    a.equal(error?.code, "load_failed");
  });

  t.testAsync("[sessions data] only one change runs at a time, and the next one works afterwards", async (a) => {
    const pending = gate();
    const client = database(() => pending.promise, result(seat({ status: "cancelled" })));
    const members = service(client);
    const first = members.signUp(one, player);
    await rejects(members.cancel(one, player), "busy", a);
    a.equal(client.calls.length, 1);
    pending.resolve(result(seat()));
    a.equal((await first).status, "registered");
    a.equal((await members.cancel(one, player)).status, "cancelled");
  });
}
