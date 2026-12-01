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
