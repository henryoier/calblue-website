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
    sign_up_open: true, started: false, teams: [], ...values });
  const listing = (values = {}) => ({ sessions: [{ ...summary(), my_sign_ups: [] }], has_more: true, players: [],
    signed_in: false, ...values });
  const detail = (values = {}) => ({ session: summary(), viewer: { signed_in: false,
    can_check_in: false, is_admin: false }, my_sign_ups: [], players: [], attendees: [], waitlist: [],
    roster: null, ...values });
  const team = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  const phone = "d".repeat(64);
  const seat = (values = {}) => ({ player_id: player, status: "registered", waitlist_position: null,
    team_id: null, late_cancel: false, ...values });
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
    a.equal(JSON.stringify(client.calls[0].parameters), JSON.stringify({ p_offset: 20, p_device: null }));
    a.equal(client.calls[0].signal, signal);
    a.equal(page.sessions[0].id, one);
    a.equal(page.hasMore, true);
    a.equal(page.signedIn, false);
    a.equal((await service(client).list()).hasMore, false);
    a.equal(JSON.stringify(client.calls[1].parameters), JSON.stringify({ p_offset: 0, p_device: null }));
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
    a.equal(JSON.stringify(client.calls[0].parameters), JSON.stringify({ p_session: one, p_device: null }));
    a.equal(loaded.session.id, one);
    a.equal(loaded.attendees.length, 0);
    await rejects(service(client).detail(one), "load_failed", a);
    await rejects(service(client).detail("not-an-id"), "not_found", a);
    a.equal(client.calls.length, 2);
  });

  t.testAsync("[sessions data] signing up sends the session and the player and reports the place", async (a) => {
    const client = database(result(seat()), result(seat({ status: "waitlisted", waitlist_position: 3 })));
    const first = await service(client).signUp(one, player);
    a.equal(client.calls[0].name, "sign_up_for_session");
    a.equal(JSON.stringify(client.calls[0].parameters), JSON.stringify({ p_session: one, p_player: player, p_team: null }));
    a.equal(first.status, "registered");
    a.equal(first.waitlistPosition, null);
    const second = await service(client).signUp(one, player);
    a.equal(second.status, "waitlisted");
    a.equal(second.waitlistPosition, 3);
  });

  t.testAsync("[sessions data] cancelling reports a late cancellation", async (a) => {
    const client = database(result(seat({ status: "cancelled", late_cancel: true })));
    const cancelled = await service(client, { device: { get: () => phone } }).cancel(one, player, { reason: "　个人原因 \n" });
    a.equal(client.calls[0].name, "leave_session");
    a.equal(JSON.stringify(client.calls[0].parameters),
      JSON.stringify({ p_session: one, p_player: player, p_reason: "个人原因", p_device: null }));
    a.equal(cancelled.status, "cancelled");
    a.equal(cancelled.lateCancel, true);
  });

  t.testAsync("[sessions data] personal leave needs a reason; staff removal has its own checked RPC", async (a) => {
    const client = database(result(seat({ status: "cancelled" })), result(seat({ status: "cancelled" })),
      refused("22023", "session_invalid_reason"));
    const api = service(client, { device: { get: () => phone } });
    for (const reason of [null, undefined, 22, "", "\u00a0\u3000\u0085\u200b\u200c\u200d\u2060", "⚽".repeat(121)]) {
      await rejects(api.cancel(one, player, { reason }), "invalid_reason", a);
      await rejects(api.cancelByName(one, player, { reason }), "invalid_reason", a);
    }
    a.equal(client.calls.length, 0);
    const reason = "🏃".repeat(120);
    await api.cancel(one, player, { reason });
    a.equal(client.calls[0].parameters.p_reason, reason);
    await api.removePlayer(one, player);
    a.equal(client.calls[1].name, "cancel_session_sign_up");
    a.equal(JSON.stringify(client.calls[1].parameters), JSON.stringify({ p_session: one, p_player: player }));
    await rejects(api.cancel(one, player, { reason: "Travel" }), "invalid_reason", a);
    a.equal(sessions.sessionProblemText("invalid_reason"), "Enter a reason of 1 to 120 characters.");
  });

  t.testAsync("[sessions data] leave text and metadata never fall through to a visitor or another player", async (a) => {
    const row = { display_name: "Sun", photo_url: "bad", chinese_name: "小孙", player_id: player, team_name: "Red",
      reason: "<b>Family</b>", cancelled_at: "2026-12-05T21:00:00Z", private_note: "SECRET" };
    const current = { leaves: [row], can_view_leave_reasons: true };
    const client = database(result(detail()), result(detail({ ...current, can_view_leave_reasons: false })),
      result(detail(current)), result(detail({ ...current, players: [{ id: player, is_self: true, by_name: false,
        can_sign_up: true, display_name: "Sun" }] })), result(detail({ ...current, can_view_leave_reasons: "true" })),
      result(detail({ ...current, leaves: [{ ...row, reason: " " }] })));
    const api = service(client);
    const old = await api.detail(one);
    a.equal(old.canViewLeaveReasons, false);
    a.equal(old.leaves.length, 0);
    const visitor = await api.detail(one);
    a.equal(visitor.canViewLeaveReasons, false);
    a.equal(visitor.leaves[0].chinese_name, "小孙");
    for (const key of ["reason", "cancelled_at", "player_id", "team_name"]) a.equal(visitor.leaves[0][key], null);
    const peer = (await api.detail(one)).leaves[0];
    a.equal(peer.reason, row.reason);
    a.equal(peer.player_id, null);
    a.equal(peer.team_name, null);
    a.equal(peer.photo_url, undefined);
    a.equal(peer.private_note, undefined);
    const own = (await api.detail(one)).leaves[0];
    a.equal(own.player_id, player);
    a.equal(own.team_name, "Red");
    await rejects(api.detail(one), "load_failed", a);
    await rejects(api.detail(one), "load_failed", a);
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
      await rejects(service(database(response)).cancel(one, player, { reason: "Travel" }), code, a);
    }
  });

  t.testAsync("[sessions data] a change with no clear answer is reported as unconfirmed", async (a) => {
    const unclear = [new Error("network"), null, { error: null }, refused("XX000", "internal"), refused("P0001", "something new"),
      result(null), result(seat({ player_id: one })), result(seat({ status: "cancelled" })),
      result(seat({ status: "waitlisted" })), result(seat({ waitlist_position: 2 })), result(seat({ late_cancel: "no" }))];
    for (const response of unclear) await rejects(service(database(response)).signUp(one, player), "unconfirmed", a);
    await rejects(service(database(result(seat()))).cancel(one, player, { reason: "Travel" }), "unconfirmed", a);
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
      billable: true, payer_name: null, via_guardian: false, unmarked: false }], not_charged: [], players: 1, total: 5, ...values });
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

  const organised = (values = {}) => ({ ...counts(), player_id: player, capacity: 17,
    teams: [{ id: team, name: "Black", capacity: 12, taken: 12 }], ...values });

  t.testAsync("[sessions data] an admin adds a player, to a team or not, present or not", async (a) => {
    const client = database(result(organised({ signed_up: 4 })), result(organised({ capacity: null, teams: [] })));
    const added = await service(client).addPlayer(one, player, { team, present: true });
    a.equal(client.calls[0].name, "add_session_player");
    a.equal(JSON.stringify(client.calls[0].parameters),
      JSON.stringify({ p_session: one, p_player: player, p_team: team, p_present: true }));
    a.equal(added.capacity, 17);
    a.equal(added.signed_up, 4);
    a.equal(added.teams[0].capacity, 12);
    a.equal((await service(client).addPlayer(one, player)).capacity, null);
    a.equal(JSON.stringify(client.calls[1].parameters),
      JSON.stringify({ p_session: one, p_player: player, p_team: null, p_present: false }));
    await rejects(service(database(result(organised({ player_id: one })))).addPlayer(one, player), "unconfirmed", a);
    await rejects(service(database(result(organised({ capacity: 0 })))).addPlayer(one, player), "unconfirmed", a);
    await rejects(service(database(result(organised({ teams: undefined })))).addPlayer(one, player), "unconfirmed", a);
    const idle = database();
    await rejects(service(idle).addPlayer(one, "x"), "invalid_session", a);
    await rejects(service(idle).addPlayer(one, player, { team: "x" }), "invalid_session", a);
    await rejects(service(idle).addPlayer(one, player, { present: "yes" }), "invalid_session", a);
    a.equal(idle.calls.length, 0);
  });

  t.testAsync("[sessions data] an organiser moves a player into a team", async (a) => {
    const client = database(result(organised()));
    const moved = await service(client).move(one, player, team);
    a.equal(client.calls[0].name, "move_session_player");
    a.equal(JSON.stringify(client.calls[0].parameters), JSON.stringify({ p_session: one, p_player: player, p_team: team }));
    a.equal(moved.teams[0].taken, 12);
    await rejects(service(database()).move(one, player, null), "invalid_session", a);
    await rejects(service(database(refused("42501", "session_forbidden"))).move(one, player, team), "access_denied", a);
    await rejects(service(database(refused("P0001", "session_conflict"))).move(one, player, team), "conflict", a);
  });

  t.testAsync("[sessions data] signing up names the team, and a full team is reported as such", async (a) => {
    const client = database(result(seat({ team_id: team })), refused("P0001", "session_team_full"));
    const joined = await service(client).signUp(one, player, { team });
    a.equal(JSON.stringify(client.calls[0].parameters), JSON.stringify({ p_session: one, p_player: player, p_team: team }));
    a.equal(joined.teamId, team);
    await rejects(service(client).signUp(one, player, { team }), "team_full", a);
    await rejects(service(database()).signUp(one, player, { team: "black" }), "invalid_session", a);
    await rejects(service(database(result(seat({ status: "waitlisted", waitlist_position: 1, team_id: team })))).signUp(one, player),
      "unconfirmed", a);
    await rejects(service(database(result(seat({ team_id: undefined })))).signUp(one, player), "unconfirmed", a);
  });

  t.testAsync("[sessions data] a sign-up for a team with no place may answer with a wait for that team", async (a) => {
    const client = database(result(seat({ status: "waitlisted", waitlist_position: 2, waiting_team_id: team })));
    const waiting = await service(client).signUp(one, player, { team });
    a.equal(`${waiting.status}|${waiting.waitlistPosition}|${waiting.teamId}|${waiting.waitingTeamId}`, `waitlisted|2|null|${team}`);
    // A database from before migration 0024 says nothing about a team that is waited for, and null is no team.
    for (const answer of [seat({ status: "waitlisted", waitlist_position: 1 }),
      seat({ status: "waitlisted", waitlist_position: 1, waiting_team_id: null }), seat({ waiting_team_id: null })]) {
      const plain = await service(database(result(answer))).signUp(one, player);
      a.equal(Object.prototype.hasOwnProperty.call(plain, "waitingTeamId"), false);
    }
    // Only a wait has such a team, and it is an id.
    await rejects(service(database(result(seat({ waiting_team_id: team })))).signUp(one, player, { team }), "unconfirmed", a);
    await rejects(service(database(result(seat({ status: "waitlisted", waitlist_position: 1, waiting_team_id: "reds" })))).signUp(one, player),
      "unconfirmed", a);
  });

  const device = (known = null) => {
    const state = { secret: known, made: 0 };
    return { state, get: () => state.secret, ensure: () => { if (!state.secret) { state.secret = phone; state.made += 1; } return state.secret; } };
  };
  const named = (client, values = {}) => sessions.createSessionService({ client, newId: () => player, ...values });

  t.testAsync("[sessions data] a name is added without an account, with this phone's secret and an id for the name", async (a) => {
    const client = database(result(seat({ team_id: team })));
    const thisPhone = device();
    const added = await named(client, { device: thisPhone }).signUpByName(one, { name: "  Guest   One ", team });
    a.equal(client.calls[0].name, "sign_up_by_name");
    a.equal(JSON.stringify(client.calls[0].parameters),
      JSON.stringify({ p_session: one, p_device: phone, p_player: player, p_name: "Guest One", p_team: team }));
    a.equal(added.status, "registered");
    a.equal(added.teamId, team);
    a.equal(thisPhone.state.made, 1, "the phone's secret is made on the first name");
  });

  t.testAsync("[sessions data] a name whose answer was lost is sent again with the same id", async (a) => {
    let next = 0;
    const ids = [player, one];
    const client = database(new Error("network"), result(seat()), result(seat({ player_id: one })));
    const service = sessions.createSessionService({ client, device: device(phone), newId: () => ids[next++] });
    await rejects(service.signUpByName(one, { name: "Guest One" }), "unconfirmed", a);
    a.equal((await service.signUpByName(one, { name: "Guest One" })).playerId, player);
    a.equal(client.calls[1].parameters.p_player, player, "the retry keeps the id of the first try");
    a.equal((await service.signUpByName(one, { name: "Guest One" })).playerId, one, "once confirmed, the same words are a new name");
  });

  t.testAsync("[sessions data] a name this phone added is signed up and cancelled by its id", async (a) => {
    const client = database(result(seat()), result(seat({ status: "cancelled" })));
    const service = named(client, { device: device(phone) });
    await service.signUpByName(one, { player });
    a.equal(JSON.stringify(client.calls[0].parameters),
      JSON.stringify({ p_session: one, p_device: phone, p_player: player, p_name: "", p_team: null }));
    const cancelled = await service.cancelByName(one, player, { reason: " Family " });
    a.equal(client.calls[1].name, "leave_session");
    a.equal(JSON.stringify(client.calls[1].parameters),
      JSON.stringify({ p_session: one, p_player: player, p_reason: "Family", p_device: phone }));
    a.equal(cancelled.status, "cancelled");
  });

  t.testAsync("[sessions data] names need a usable name and a phone that can remember, and reads carry the phone", async (a) => {
    const idle = database();
    for (const name of ["", "   ", "n".repeat(41), null]) {
      await rejects(named(idle, { device: device() }).signUpByName(one, { name }), "invalid_name", a);
    }
    await rejects(named(idle).signUpByName(one, { name: "Guest" }), "no_device", a);
    await rejects(named(idle, { device: { get: () => null, ensure() { throw new Error("storage"); } } })
      .signUpByName(one, { name: "Guest" }), "no_device", a);
    await rejects(named(idle, { device: device() }).cancelByName(one, player), "access_denied", a);
    await rejects(named(idle, { device: device(phone) }).signUpByName(one, { player: "x" }), "invalid_session", a);
    a.equal(idle.calls.length, 0);
    await rejects(named(database(refused("P0001", "session_busy")), { device: device(phone) })
      .signUpByName(one, { name: "Guest" }), "names_busy", a);
    const client = database(result(listing()), result(detail()));
    const reader = named(client, { device: device(phone) });
    await reader.list();
    await reader.detail(one);
    a.equal(client.calls[0].parameters.p_device, phone);
    a.equal(JSON.stringify(client.calls[1].parameters), JSON.stringify({ p_session: one, p_device: phone }));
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

  // A stand-in for the table query builder: records every step, answers once awaited. Each `from`
  // begins a query of its own (`queries`); `steps` has every step in order. The answers are given
  // in order, and the last one answers every query after it.
  function table(...responses) {
    const steps = [];
    const queries = [];
    const client = { steps, queries, tables: [], rpc() { throw new Error("no function call here"); },
      from(name) {
        client.tables.push(name);
        const own = [];
        queries.push(own);
        const response = responses[Math.min(queries.length, responses.length) - 1];
        const builder = {
          then(resolve, reject) {
            return Promise.resolve().then(() => {
              if (response instanceof Error) throw response;
              return response;
            }).then(resolve, reject);
          },
        };
        for (const step of ["select", "ilike", "order", "limit", "insert", "single", "abortSignal"]) {
          builder[step] = (...args) => { steps.push([step, ...args]); own.push([step, ...args]); return builder; };
        }
        return builder;
      } };
    return client;
  }
  const people = (client, values = {}) => sessions.createSessionPeopleService({ client, ...values });

  t.testAsync("[sessions people] a search reads three columns of at most twenty players, by name and then by Chinese name", async (a) => {
    const client = table(result([{ id: player, display_name: "Sam Example", chinese_name: null, legal_name: "PRIVATE" }]), result([]));
    const signal = { aborted: false };
    const found = await people(client).find("  Sam ", { signal });
    a.equal(client.tables.join(), "players,players");
    const asked = (column) => [["select", "id,display_name,chinese_name"], ["ilike", column, "%Sam%"],
      ["order", "display_name", { ascending: true }], ["order", "id", { ascending: true }], ["limit", 20],
      ["abortSignal", signal]];
    a.equal(JSON.stringify(client.queries), JSON.stringify([asked("display_name"), asked("chinese_name")]));
    a.equal(JSON.stringify(found), JSON.stringify([{ id: player, display_name: "Sam Example", chinese_name: null }]));
    const idle = table(result([]));
    for (const bad of ["", "a", null]) await rejects(people(idle).find(bad), "invalid_session", a);
    a.equal(idle.tables.length, 0);
    await rejects(people(table(refused("42501", "denied"))).find("Sam"), "access_denied", a);
    await rejects(people(table(new Error("network"))).find("Sam"), "load_failed", a);
    await rejects(people(table(result([{ id: "x", display_name: "Sam" }]))).find("Sam"), "load_failed", a);
    await rejects(people(table(result(Array.from({ length: 21 }, () => ({ id: player, display_name: "Sam" }))))).find("Sam"), "load_failed", a);
    await rejects(people(table(result([])), { isCurrent: () => false }).find("Sam"), "stale_request", a);
  });

  t.testAsync("[sessions people] a player is found by the Chinese name, from one character, and each player once", async (a) => {
    const id = (number) => `cccccccc-cccc-4ccc-8ccc-${String(number).padStart(12, "0")}`;
    const amy = { id: id(1), display_name: "Amy Example", chinese_name: "秦生" };
    const both = { id: id(2), display_name: "Bo 秦", chinese_name: " 秦博 " };
    const sam = { id: id(3), display_name: "Sam 秦", chinese_name: null };
    const zed = { id: id(4), display_name: "Zed Example", chinese_name: "小秦" };
    // By name: Sam and Bo. By Chinese name: Zed, Bo again, and Amy.
    const client = table(result([both, sam]), result([zed, both, amy]));
    const found = await people(client).find("秦");
    a.equal(JSON.stringify(client.queries.map((query) => query[1])), JSON.stringify([["ilike", "display_name", "%秦%"], ["ilike", "chinese_name", "%秦%"]]));
    a.equal(found.map((one) => one.display_name).join(" | "), "Amy Example | Bo 秦 | Sam 秦 | Zed Example", "in the order of the names on the lists");
    a.equal(JSON.stringify(found.map((one) => one.chinese_name)), JSON.stringify(["秦生", "秦博", null, "小秦"]));
    // No more than twenty in all.
    const many = (from) => Array.from({ length: 20 }, (_unused, index) => ({ id: id(100 + from + index),
      display_name: `Player ${String(from + index).padStart(2, "0")}`, chinese_name: "秦" }));
    const full = await people(table(result(many(0)), result(many(10)))).find("秦");
    a.equal(full.length, 20);
    a.equal(`${full[0].display_name} … ${full[19].display_name}`, "Player 00 … Player 19");
    // One Latin letter is still too little, and asks nothing.
    const idle = table(result([]));
    await rejects(people(idle).find("q"), "invalid_session", a);
    a.equal(idle.tables.length, 0);
    // A Chinese name that is not one, in either answer, stops the search.
    for (const bad of [7, "", "x".repeat(41), "秦\u0000"]) {
      await rejects(people(table(result([{ ...amy, chinese_name: bad }]), result([]))).find("秦"), "load_failed", a);
      await rejects(people(table(result([]), result([{ ...amy, chinese_name: bad }]))).find("秦"), "load_failed", a);
    }
    await rejects(people(table(result([]), refused("42501", "denied"))).find("秦"), "access_denied", a);
    await rejects(people(table(result([]), result(Array.from({ length: 21 }, () => amy)))).find("秦"), "load_failed", a);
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
    await rejects(members.cancel(one, player, { reason: "Travel" }), "busy", a);
    a.equal(client.calls.length, 1);
    pending.resolve(result(seat()));
    a.equal((await first).status, "registered");
    a.equal((await members.cancel(one, player, { reason: "Travel" })).status, "cancelled");
  });
}
