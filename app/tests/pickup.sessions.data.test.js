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

  t.testAsync("[pickup sessions] the three session types are fixed, and a local time moves by whole days", async (a) => {
    a.equal(pickup.PICKUP_SESSION_TYPES.join(), "pickup,training,friendly");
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
    const black = { id: team.replace(/c/g, "e"), name: "Black", capacity: 11, taken: 9 };
    const client = database(result(options), result([row({ game_type: "training", teams: [] }),
      row({ id: id.replace(/a/g, "b"), game_type: "pickup", teams: [black] }),
      row({ id: id.replace(/a/g, "d"), game_type: "friendly", teams: [] })]));
    const service = await ready(client, true);
    const page = await service.list();
    a.equal(client.calls[1].name, "list_managed_sessions");
    a.equal(JSON.stringify(client.calls[1].parameters), JSON.stringify({ p_offset: 0 }));
    a.equal(page.rows.map((entry) => entry.game_type).join(), "training,pickup,friendly");
    a.equal(page.rows[1].teams[0].taken, 9);
    a.equal(page.rows[0].teams.length, 0);
    for (const bad of [row({ teams: [] }), row({ game_type: "league", teams: [] }), row({ game_type: null, teams: [] }),
      row({ game_type: "pickup" }), row({ game_type: "pickup", teams: [black, black] }),
      row({ game_type: "pickup", teams: [{ ...black, capacity: 0 }] }), row({ game_type: "pickup", teams: [{ ...black, id: "x" }] })]) {
      a.equal(await code((await ready(database(result(options), result([bad])), true)).list()), "load_failed");
    }
  });

  t.testAsync("[pickup sessions] a session's opponent and address travel with its details, and are read from the list", async (a) => {
    // Sent trimmed, with the details. The database's answer has no such columns: the saved row carries what was sent.
    const created = database(result(options), result([row()]));
    const saved = await (await ready(created, true)).save({ ...details(), opponent: "  Invented Rovers ", address: " 12 Invented Road " },
      { row: null, type: "friendly" });
    const sent = created.calls[1].parameters.p_details;
    a.equal(`${sent.opponent}|${sent.address}`, "Invented Rovers|12 Invented Road");
    a.equal(`${saved.opponent}|${saved.address}`, "Invented Rovers|12 Invented Road");
    // Left out by the caller: not sent, so the database keeps what the session has, and so does the saved row.
    const kept = database(result(options), result([row({ updated_at: changed })]));
    const again = await (await ready(kept, true)).save(details(), { row: row({ game_type: "friendly", teams: [], opponent: "Invented Rovers", address: null }) });
    a.equal("opponent" in kept.calls[1].parameters.p_details || "address" in kept.calls[1].parameters.p_details, false);
    a.equal(`${again.opponent}|${again.address}`, "Invented Rovers|null");
    // Emptied in the form: sent as nothing, which clears them.
    const cleared = database(result(options), result([row({ updated_at: changed })]));
    const emptied = await (await ready(cleared, true)).save({ ...details(), opponent: "", address: "   " },
      { row: row({ game_type: "friendly", teams: [], opponent: "Invented Rovers", address: "12 Invented Road" }) });
    a.equal(JSON.stringify([cleared.calls[1].parameters.p_details.opponent, cleared.calls[1].parameters.p_details.address]), "[null,null]");
    a.equal(`${emptied.opponent}|${emptied.address}`, "null|null");
    // Too long, or more than one line, or not text: said under the field, and nothing is sent.
    for (const [field, value] of [["opponent", "x".repeat(101)], ["address", "x".repeat(201)], ["opponent", "two\nlines"], ["address", 7]]) {
      const idle = database(result(options));
      let caught = null;
      try { await (await ready(idle, true)).save({ ...details(), [field]: value }, { row: null, type: "friendly" }); } catch (error) { caught = error; }
      a.equal(caught?.code, "invalid_pickup", `${field}: ${String(value).slice(0, 12)}`);
      a.assert(Boolean(caught?.fields?.[field]), `${field} is named: ${JSON.stringify(caught?.fields)}`);
      a.equal(idle.calls.length, 1, "nothing was sent");
    }
    // The longest that is accepted.
    const long = database(result(options), result([row()]));
    await (await ready(long, true)).save({ ...details(), opponent: "x".repeat(100), address: "y".repeat(200) }, { row: null, type: "friendly" });
    a.equal(long.calls[1].parameters.p_details.opponent.length + long.calls[1].parameters.p_details.address.length, 300);
    // Without the session screens the two are never sent: the pickup-only save is as it was.
    const plain = database(result(options), result([row()]));
    const old = await (await ready(plain, false)).save({ ...details(), opponent: "Invented Rovers", address: "12 Invented Road" }, { row: null });
    a.equal("opponent" in plain.calls[1].parameters.p_details || "address" in plain.calls[1].parameters.p_details, false);
    a.equal(old.opponent, undefined);
    // The organisers' list: each row carries the two; a database from before migration 0012 sends neither.
    const listed = database(result(options), result([row({ game_type: "friendly", teams: [], opponent: "Invented Rovers", address: "12 Invented Road" }),
      row({ id: id.replace(/a/g, "b"), game_type: "training", teams: [], opponent: null, address: null }),
      row({ id: id.replace(/a/g, "d"), game_type: "pickup", teams: [] })]));
    const page = await (await ready(listed, true)).list();
    a.equal(page.rows.map((entry) => `${entry.opponent}|${entry.address}`).join(" / "), "Invented Rovers|12 Invented Road / null|null / null|null");
    for (const bad of [row({ game_type: "friendly", teams: [], opponent: 7 }), row({ game_type: "friendly", teams: [], address: "x".repeat(201) }),
      row({ game_type: "friendly", teams: [], opponent: "two\nlines" })]) {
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
    a.equal(JSON.stringify(created.calls[1].parameters.p_details.teams), "[]");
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

  t.testAsync("[pickup sessions] details for a preset carry the type and the teams, and neither a fee, an opponent nor a team's id", async (a) => {
    const black = team.replace(/c/g, "e");
    const sent = pickup.pickupPresetDetails(details({ capacity: 5, address: "12 Invented Road", opponent: "Invented United", kit_color: "Blue" }),
      { type: "pickup", options, teams: [{ id: black, name: " Black ", capacity: "11" }, { name: "Visitors", capacity: 9, outside: true }] });
    a.equal(Object.keys(sent).sort().join(), ["address", "capacity", "end_time", "field_label", "game_type", "gather_time", "kit_color", "notes",
      "registration_closes_at", "registration_opens_at", "start_time", "team_id", "teams", "timezone", "title", "venue_id"].join());
    a.equal(`${sent.game_type} | ${sent.address} | ${sent.kit_color} | ${sent.title} | ${sent.start_time} | ${sent.team_id} | ${sent.timezone}`,
      `pickup | 12 Invented Road | Blue | Sunday training | 2026-10-04T17:00:00Z | ${team} | America/Los_Angeles`);
    // A preset's teams are names, limits and whose each is; with teams the limit is their sum, whatever was typed.
    a.equal(JSON.stringify(sent.teams), JSON.stringify([{ name: "Black", capacity: 11, outside: false }, { name: "Visitors", capacity: 9, outside: true }]));
    a.equal(sent.capacity, 20);
    // Without teams the limit that was typed stays; details without an address carry none.
    const plain = pickup.pickupPresetDetails(details({ capacity: 30 }), { type: "training", teams: [], options });
    a.equal(`${plain.game_type} ${plain.capacity} ${JSON.stringify(plain.teams)} ${"address" in plain} ${"opponent" in plain}`, "training 30 [] false false");
    const refused = (given, config) => { try { pickup.pickupPresetDetails(given, config); } catch (error) { return error; } return null; };
    a.equal(refused(details(), { type: "league", teams: [], options })?.code, "invalid_pickup");
    a.equal(refused(details(), { teams: [], options })?.code, "invalid_pickup", "without a type");
    a.assert(Boolean(refused(details(), { type: "pickup", teams: [{ name: "A", capacity: 0 }], options })?.fields?.teams), "a team without a place");
    a.assert(Boolean(refused(details(), { type: "pickup", teams: [{ name: "A", capacity: 5 }, { name: "a", capacity: 5 }], options })?.fields?.teams), "two teams of one name");
    a.assert(Boolean(refused(details(), { type: "pickup", teams: null, options })?.fields?.teams), "no list of teams");
    // A preset keeps no fee: details that carry one are refused, not sent without it.
    a.equal(refused(details({ fee_override: 5 }), { type: "pickup", teams: [], options })?.fields?.fee_override, "A preset keeps no fee.");
    a.equal(refused(details({ fee_override: null }), { type: "pickup", teams: [], options })?.fields?.fee_override, "A preset keeps no fee.");
    // What a session's own check refuses.
    a.assert(Boolean(refused(details({ title: "" }), { type: "pickup", teams: [], options })?.fields?.title), "no title");
    a.assert(Boolean(refused(details({ team_id: black }), { type: "pickup", teams: [], options })?.fields?.team_id), "a team this account cannot use");
    a.equal(refused(null, { type: "pickup", teams: [], options })?.code, "invalid_pickup");
  });

  t.testAsync("[pickup sessions] teams are checked, sent with the form, and set the session's limit", async (a) => {
    const black = team.replace(/c/g, "e");
    a.equal(JSON.stringify(pickup.pickupTeams([{ name: " Black ", capacity: "11" }, { id: black, name: "White", capacity: 9 }])),
      JSON.stringify([{ id: null, name: "Black", capacity: 11, outside: false }, { id: black, name: "White", capacity: 9, outside: false }]));
    a.equal(JSON.stringify(pickup.pickupTeams([])), "[]");
    // Whose a team is: the club's own unless the form says it is another club's. Only true and false say so.
    a.equal(JSON.stringify(pickup.pickupTeams([{ name: "Visitors", capacity: 11, outside: true }, { name: "Black", capacity: 11, outside: false }])),
      JSON.stringify([{ id: null, name: "Visitors", capacity: 11, outside: true }, { id: null, name: "Black", capacity: 11, outside: false }]));
    for (const odd of ["yes", 1, null, "true"]) a.equal(pickup.pickupTeams([{ name: "A", capacity: 11, outside: odd }]), null, `outside: ${JSON.stringify(odd)}`);
    for (const bad of [null, "x", [{ name: "", capacity: 11 }], [{ name: "A", capacity: 0 }], [{ name: "A", capacity: 201 }],
      [{ name: "A", capacity: "1.5" }], [{ name: "A", capacity: 11 }, { name: "a", capacity: 11 }], [{ id: "x", name: "A", capacity: 11 }],
      [{ id: black, name: "A", capacity: 11 }, { id: black, name: "B", capacity: 11 }], [{ name: "n".repeat(61), capacity: 11 }],
      Array.from({ length: 21 }, (_, index) => ({ name: `Team ${index}`, capacity: 11 }))]) {
      a.equal(pickup.pickupTeams(bad), null, JSON.stringify(bad).slice(0, 40));
    }
    a.assert(Object.isFrozen(pickup.PICKUP_TEAM_LIMITS));

    const created = database(result(options), result([row({ capacity: 22 })]));
    const service = await ready(created, true);
    const saved = await service.save(details({ capacity: 5 }), { row: null, type: "pickup",
      teams: [{ name: "Black", capacity: 11 }, { name: "White", capacity: 11 }] });
    a.equal(created.calls[1].parameters.p_details.capacity, 22, "the limit sent is the sum of the team limits");
    a.equal(JSON.stringify(created.calls[1].parameters.p_details.teams),
      JSON.stringify([{ id: null, name: "Black", capacity: 11, outside: false }, { id: null, name: "White", capacity: 11, outside: false }]));
    a.equal(saved.capacity, 22);

    // Another club's team is sent as such, and every team says which it is: the database keeps the
    // flag of a team that is sent without one, so leaving it out could not clear it.
    const mixed = database(result(options), result([row({ capacity: 22 })]));
    await (await ready(mixed, true)).save(details(), { row: null, type: "pickup",
      teams: [{ name: "Black", capacity: 11, outside: false }, { name: "Visitors", capacity: 11, outside: true }] });
    a.equal(JSON.stringify(mixed.calls[1].parameters.p_details.teams.map((each) => `${each.name}:${each.outside}`)), '["Black:false","Visitors:true"]');

    const idle = database(result(options));
    const checker = await ready(idle, true);
    let caught = null;
    try { await checker.save(details(), { row: null, type: "pickup", teams: [{ name: "", capacity: 11 }] }); } catch (error) { caught = error; }
    a.equal(caught?.code, "invalid_pickup");
    a.assert(caught?.fields?.teams?.startsWith("Give each team a name"), JSON.stringify(caught?.fields));
    a.equal(idle.calls.length, 1, "nothing was sent");
  });

  t.testAsync("[pickup sessions] an edit that names no teams keeps the teams the session has, and a refusal about players is explained", async (a) => {
    const black = { id: team.replace(/c/g, "e"), name: "Black", capacity: 11, taken: 9 };
    const edited = database(result(options), result([row({ capacity: 11, updated_at: changed })]));
    const service = await ready(edited, true);
    await service.save(details(), { row: row({ game_type: "pickup", capacity: 11, teams: [black] }) });
    a.equal(JSON.stringify(edited.calls[1].parameters.p_details.teams), JSON.stringify([{ id: black.id, name: "Black", capacity: 11, outside: false }]));
    a.equal(edited.calls[1].parameters.p_details.capacity, 11);
    // The teams it keeps stay whose they were: another club's team is not made the club's own.
    const visitors = { id: team.replace(/c/g, "d"), name: "Visitors", capacity: 11, taken: 2, outside: true };
    const kept = database(result(options), result([row({ capacity: 22, updated_at: changed })]));
    await (await ready(kept, true)).save(details(), { row: row({ game_type: "pickup", capacity: 22, teams: [{ ...black, outside: false }, visitors] }) });
    a.equal(JSON.stringify(kept.calls[1].parameters.p_details.teams),
      JSON.stringify([{ id: black.id, name: "Black", capacity: 11, outside: false }, { id: visitors.id, name: "Visitors", capacity: 11, outside: true }]));

    const refusing = database(result(options), { data: null, error: { code: "22023", message: "pickup_capacity_conflict" } });
    const refused = await ready(refusing, true);
    let caught = null;
    try { await refused.save(details(), { row: row({ game_type: "pickup", teams: [black] }), teams: [] }); } catch (error) { caught = error; }
    a.equal(caught?.code, "invalid_pickup");
    a.assert(caught?.fields?._form?.includes("a team that has players cannot be removed"), JSON.stringify(caught?.fields));
  });
}
