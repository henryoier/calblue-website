// The management service with sessions switched on (migration 0006): training sessions, typed rows
// and a type chosen at creation. Exact RPC doubles; no network, Auth or database call.
export function pickupSessionDataTests(pickup, t) {
  const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const team = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const timestamp = "2026-09-22T12:00:00.123456+00:00";
  const changed = "2026-09-22T12:01:00.654321+00:00";
  const details = (values = {}) => ({ team_id: team, venue_id: null, title: "Sunday training",
    field_label: null, timezone: "America/Los_Angeles", gather_time: null,
    start_time: "2026-10-04T17:00:00Z", end_time: null, capacity: null,
    registration_opens_at: null, registration_closes_at: null, kit_color: null, notes: null, ...values });
  const row = (values = {}) => ({ id, ...details(), game_date: "2026-10-04", fee_override: null,
    status: "draft", cancellation_reason: null, updated_at: timestamp, created_at: timestamp, ...values });
  const options = { can_override_fee: true, teams: [{ id: team, name: "CalBlue" }], venues: [] };
  const result = (data) => ({ data, error: null });
  function database(...responses) {
    const queue = [...responses];
    const client = { calls: [],
      from() { throw new Error("Management must use RPCs, not tables."); },
      rpc(name, parameters) {
        client.calls.push({ name, parameters });
        const builder = { abortSignal() { return builder; },
          then(resolve, reject) { return Promise.resolve(queue.shift()).then(resolve, reject); } };
        return builder;
      } };
    return client;
  }
  async function ready(client, sessions) {
    const service = pickup.createPickupService({ client, sessions });
    await service.options();
    return service;
  }
  async function code(promise) { try { await promise; return null; } catch (error) { return error.code; } }

  t.testAsync("[pickup sessions] the two session types are fixed, and a local time moves by whole days", async (a) => {
    a.equal(pickup.PICKUP_SESSION_TYPES.join(), "pickup,training");
    a.assert(Object.isFrozen(pickup.PICKUP_SESSION_TYPES));
    a.equal(pickup.pickupShiftLocal("2030-06-15T19:00", 7), "2030-06-22T19:00");
    a.equal(pickup.pickupShiftLocal("2030-12-28T09:30:15.123", 7), "2031-01-04T09:30:15.123");
    a.equal(pickup.pickupShiftLocal("2032-02-25T10:00", 7), "2032-03-03T10:00");
    a.equal(pickup.pickupShiftLocal("2030-03-08T02:30", 7), "2030-03-15T02:30");
    for (const bad of ["", null, "2030-06-15", "2030-02-30T10:00", "9999-12-30T10:00", "tomorrow"]) {
      a.equal(pickup.pickupShiftLocal(bad, 7), "", String(bad));
    }
    a.equal(pickup.pickupShiftLocal("2030-06-15T19:00", 1.5), "");
  });

  t.testAsync("[pickup sessions] the list comes from the typed function and every row carries its type", async (a) => {
    const client = database(result(options), result([row({ game_type: "training" }),
      row({ id: id.replace(/a/g, "b"), game_type: "pickup" })]));
    const service = await ready(client, true);
    const page = await service.list();
    a.equal(client.calls[1].name, "list_managed_sessions");
    a.equal(JSON.stringify(client.calls[1].parameters), JSON.stringify({ p_offset: 0 }));
    a.equal(page.rows.map((entry) => entry.game_type).join(), "training,pickup");
    for (const bad of [row(), row({ game_type: "league" }), row({ game_type: null })]) {
      a.equal(await code((await ready(database(result(options), result([bad])), true)).list()), "load_failed");
    }
  });

  t.testAsync("[pickup sessions] without the switch the list and the save are exactly the pickup ones", async (a) => {
    const client = database(result(options), result([row()]), result([row({ updated_at: changed })]));
    const service = await ready(client, false);
    const page = await service.list();
    a.equal(client.calls[1].name, "list_pickup_games");
    a.equal(page.rows[0].game_type, undefined);
    const saved = await service.save(details(), { row: null, type: "training" });
    a.equal(client.calls[2].parameters.p_details.game_type, undefined);
    a.equal(saved.game_type, undefined);
  });

  t.testAsync("[pickup sessions] a new session sends its type once, and an edit never sends one", async (a) => {
    const created = database(result(options), result([row()]));
    const service = await ready(created, true);
    const saved = await service.save(details(), { row: null, type: "training" });
    a.equal(created.calls[1].name, "save_pickup_game");
    a.equal(created.calls[1].parameters.p_details.game_type, "training");
    a.equal(created.calls[1].parameters.p_game_id, null);
    a.equal(saved.game_type, "training");

    const edited = database(result(options), result([row({ title: "Renamed", updated_at: changed })]));
    const editor = await ready(edited, true);
    const kept = await editor.save(details({ title: "Renamed" }), { row: row({ game_type: "training" }), type: "pickup" });
    a.equal(Object.prototype.hasOwnProperty.call(edited.calls[1].parameters.p_details, "game_type"), false);
    a.equal(edited.calls[1].parameters.p_game_id, id);
    a.equal(kept.game_type, "training");

    const idle = database(result(options));
    const chooser = await ready(idle, true);
    a.equal(await code(chooser.save(details(), { row: null, type: "league" })), "invalid_pickup");
    a.equal(await code(chooser.save(details(), { row: row(), type: "pickup" })), "invalid_pickup");
    a.equal(idle.calls.length, 1, "nothing was sent for an unknown type or an untyped row");
  });

  t.testAsync("[pickup sessions] publishing keeps the row's type", async (a) => {
    const client = database(result(options), result([row({ status: "published", updated_at: changed })]));
    const service = await ready(client, true);
    const published = await service.transition(row({ game_type: "training" }), "publish");
    a.equal(client.calls[1].name, "transition_pickup_game");
    a.equal(published.status, "published");
    a.equal(published.game_type, "training");
  });
}
