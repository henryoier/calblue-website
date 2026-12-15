// Session presets: what the app accepts from the database, the draft it makes from a preset, and
// what it sends. Invented sessions and ids. Shared by the browser page and the command line. No
// network or database call is made.
export function presetLogicTests(presets, t) {
  const id = (number) => `c0380000-0000-4000-8000-${String(number).padStart(12, "0")}`;
  const row = (values = {}) => ({ id: id(1), name: "Thursday pickup", game_type: "pickup", team_id: id(301), venue_id: null,
    title: "Thursday pickup", field_label: "Invented Park, Field 2", timezone: "America/Los_Angeles", weekday: 4,
    start_clock: "19:05", gather_minutes: 20, duration_minutes: 95, opens_minutes: 8640, closes_minutes: 120, capacity: 22,
    kit_color: "Black or white", notes: "Bring both shirts", teams: [{ name: "Black", capacity: 11 }, { name: "White", capacity: 11 }],
    updated_at: "2026-12-03T05:00:00+00:00", ...values });
  const failure = (code, message = "") => ({ data: null, error: { code, message } });
  const client = (answers) => {
    const calls = [];
    return { calls, rpc(name, parameters) { calls.push([name, parameters]); return Promise.resolve(answers[name]()); } };
  };
  const rejects = async (promise, code) => {
    let caught = null;
    try { await promise; } catch (error) { caught = error; }
    t.equal(caught?.code, code);
  };

  t.test("[presets] a preset's name is trimmed, on one line, and 1 to 60 characters", () => {
    t.equal(presets.presetName("  Thursday pickup  "), "Thursday pickup");
    t.equal(presets.presetName("x".repeat(60)), "x".repeat(60));
    for (const bad of ["", "   ", "x".repeat(61), "two\nlines", "tab\there", null, undefined, 7, ["x"]]) {
      t.equal(presets.presetName(bad), null, JSON.stringify(bad));
    }
    t.equal(presets.PRESET_LIMITS.name, 60);
    t.equal(presets.PRESET_LIMITS.presets, 40);
  });

  t.test("[presets] the database's answer is read strictly, and only what a draft or a change needs is kept", () => {
    const clean = presets.presetClean(row());
    t.equal(JSON.stringify(clean), JSON.stringify({ id: id(1), name: "Thursday pickup", game_type: "pickup", team_id: id(301),
      venue_id: null, title: "Thursday pickup", field_label: "Invented Park, Field 2", timezone: "America/Los_Angeles", weekday: 4,
      start_clock: "19:05", gather_minutes: 20, duration_minutes: 95, opens_minutes: 8640, closes_minutes: 120, capacity: 22,
      kit_color: "Black or white", notes: "Bring both shirts",
      teams: [{ name: "Black", capacity: 11, outside: false }, { name: "White", capacity: 11, outside: false }], address: null,
      updated_at: "2026-12-03T05:00:00+00:00" }));
    // When it was last changed: what the database asks back before it changes the preset (migration 0026). Kept as it
    // was written; what is not such a moment is null, and the preset is still one: a draft can start from it.
    for (const fine of ["2026-12-03T05:00:00Z", "2026-12-03T05:00:00.123456+00:00", "2026-12-03T05:00:00.1-08:00"]) {
      t.equal(presets.presetClean(row({ updated_at: fine })).updated_at, fine);
    }
    for (const odd of [undefined, null, 7, "", "yesterday", "2026-12-03", "2026-12-03 05:00:00+00", "2026-13-45T05:00:00Z", ["2026-12-03T05:00:00Z"]]) {
      const read = presets.presetClean(row({ updated_at: odd }));
      t.equal(`${read?.name} ${read?.updated_at}`, "Thursday pickup null", `updated_at: ${JSON.stringify(odd)}`);
    }
    // The session's address (migration 0012): kept as the database says it. A preset from before has none.
    t.equal(presets.presetClean(row({ address: "12 Invented Road" })).address, "12 Invented Road");
    t.equal(presets.presetClean(row({ address: null })).address, null);
    for (const odd of [7, "", "x".repeat(201), ["12 Invented Road"]]) t.equal(presets.presetClean(row({ address: odd })), null, `address: ${JSON.stringify(odd).slice(0, 20)}`);
    t.equal(presets.presetDraft(presets.presetClean(row({ address: "12 Invented Road" })), Date.parse("2026-12-07T18:00:00Z")).address, "12 Invented Road");
    t.equal(presets.presetDraft(presets.presetClean(row()), Date.parse("2026-12-07T18:00:00Z")).address, null);
    // Whose a team is (migration 0011): kept as the database says it. A preset from before says nothing.
    t.equal(JSON.stringify(presets.presetClean(row({ teams: [{ name: "Black", capacity: 11, outside: false }, { name: "Visitors", capacity: 11, outside: true }] })).teams),
      JSON.stringify([{ name: "Black", capacity: 11, outside: false }, { name: "Visitors", capacity: 11, outside: true }]));
    for (const odd of ["yes", 1, null]) t.equal(presets.presetClean(row({ teams: [{ name: "Black", capacity: 11, outside: odd }] })), null, `outside: ${JSON.stringify(odd)}`);
    const bare = presets.presetClean(row({ team_id: null, field_label: null, gather_minutes: null, duration_minutes: null,
      opens_minutes: null, closes_minutes: null, capacity: null, kit_color: null, notes: null, teams: [], game_type: "training" }));
    t.equal(bare.teams.length, 0);
    t.equal(bare.capacity, null);
    t.equal(presets.presetClean(presets.presetClean(row())).name, "Thursday pickup", "a clean preset reads as itself");
    const broken = [null, [], "x", row({ id: "1" }), row({ name: "" }), row({ name: " padded " }), row({ name: "x".repeat(61) }),
      row({ game_type: "league" }), row({ team_id: "team" }), row({ venue_id: 7 }), row({ title: "" }), row({ title: null }),
      row({ timezone: "" }), row({ weekday: 0 }), row({ weekday: 8 }), row({ weekday: "4" }), row({ weekday: 4.5 }),
      row({ start_clock: "7:05" }), row({ start_clock: "24:00" }), row({ start_clock: "19:05:00" }), row({ start_clock: null }),
      row({ gather_minutes: "20" }), row({ duration_minutes: 1.5 }), row({ opens_minutes: 5000001 }), row({ closes_minutes: undefined }),
      row({ capacity: 0 }), row({ capacity: 10001 }), row({ capacity: "22" }), row({ field_label: 5 }), row({ kit_color: "" }),
      row({ notes: 5 }), row({ teams: null }), row({ teams: {} }), row({ teams: [{ name: "", capacity: 11 }] }),
      row({ teams: [{ name: "Black", capacity: 0 }] }), row({ teams: [{ name: "Black", capacity: 201 }] }),
      row({ teams: [{ name: "Black" }] }), row({ teams: ["Black"] }),
      row({ teams: Array.from({ length: 21 }, (_, index) => ({ name: `Team ${index}`, capacity: 5 })) })];
    for (const bad of broken) t.equal(presets.presetClean(bad), null, JSON.stringify(bad).slice(0, 90));
  });

  t.test("[presets] the weekday and the clock time, as the list shows them", () => {
    t.equal([1, 2, 3, 4, 5, 6, 7].map(presets.presetWeekday).join(), "Monday,Tuesday,Wednesday,Thursday,Friday,Saturday,Sunday");
    t.equal(presets.presetWeekday(0) + presets.presetWeekday(8), "");
    t.equal(presets.presetClockText("19:05"), "7:05 PM");
    t.equal(presets.presetClockText("00:00"), "12:00 AM");
    t.equal(presets.presetClockText("12:30"), "12:30 PM");
    t.equal(presets.presetClockText("09:00"), "9:00 AM");
    t.equal(presets.presetClockText("9:00") + presets.presetClockText(null), "");
  });

  t.test("[presets] a draft is for the next such weekday, with every time at its distance from the kick-off", () => {
    // Monday December 7, 2026, 10:00 in Los Angeles. The Thursday is December 10; 19:05 there is 03:05 UTC on the 11th.
    const draft = presets.presetDraft(presets.presetClean(row()), Date.parse("2026-12-07T18:00:00Z"));
    t.equal(draft.day, "2026-12-10");
    t.equal(draft.start_time, "2026-12-11T03:05:00Z");
    t.equal(draft.gather_time, "2026-12-11T02:45:00Z");
    t.equal(draft.end_time, "2026-12-11T04:40:00Z");
    t.equal(draft.registration_opens_at, "2026-12-05T03:05:00Z");
    t.equal(draft.registration_closes_at, "2026-12-11T01:05:00Z");
    t.equal(JSON.stringify(draft.teams),
      JSON.stringify([{ id: null, name: "Black", capacity: 11, outside: false }, { id: null, name: "White", capacity: 11, outside: false }]));
    // A draft from a preset with another club's team starts with that team marked.
    const visiting = presets.presetDraft(presets.presetClean(row({ teams: [{ name: "Black", capacity: 11 }, { name: "Visitors", capacity: 11, outside: true }] })),
      Date.parse("2026-12-07T18:00:00Z"));
    t.equal(visiting.teams.map((each) => `${each.name}:${each.outside}`).join(), "Black:false,Visitors:true");
    t.equal([draft.id, draft.fee_override].join(), ",", "a draft from a preset has no id and no fee");
    t.equal(`${draft.game_type}|${draft.team_id}|${draft.venue_id}|${draft.title}|${draft.field_label}|${draft.timezone}|${draft.capacity}|${draft.kit_color}|${draft.notes}`,
      `pickup|${id(301)}|null|Thursday pickup|Invented Park, Field 2|America/Los_Angeles|22|Black or white|Bring both shirts`);
  });

  t.test("[presets] on the day itself the draft is for today until kick-off, and for next week after it", () => {
    const preset = presets.presetClean(row());
    t.equal(presets.presetDraft(preset, Date.parse("2026-12-10T18:00:00Z")).day, "2026-12-10", "Thursday morning");
    t.equal(presets.presetDraft(preset, Date.parse("2026-12-11T03:04:59Z")).day, "2026-12-10", "a second before kick-off");
    t.equal(presets.presetDraft(preset, Date.parse("2026-12-11T03:05:00Z")).day, "2026-12-17", "at kick-off");
    t.equal(presets.presetDraft(preset, Date.parse("2026-12-11T04:00:00Z")).start_time, "2026-12-18T03:05:00Z", "Thursday evening");
  });

  t.test("[presets] times a session did not have stay unset, and the day is that of the preset's own time zone", () => {
    const bare = presets.presetClean(row({ gather_minutes: null, duration_minutes: null, opens_minutes: null, closes_minutes: null,
      timezone: "UTC", weekday: 5, start_clock: "04:00", teams: [], capacity: 30 }));
    // Thursday evening in Los Angeles is already Friday in UTC: the Friday the draft is for is that one.
    const draft = presets.presetDraft(bare, Date.parse("2026-12-11T01:00:00Z"));
    t.equal(draft.day, "2026-12-11");
    t.equal(draft.start_time, "2026-12-11T04:00:00Z");
    t.equal([draft.gather_time, draft.end_time, draft.registration_opens_at, draft.registration_closes_at].join(), ",,,");
    t.equal(draft.teams.length, 0);
    t.equal(draft.capacity, 30);
  });

  t.test("[presets] a kick-off that the clocks skip that week is set for the week after; an unknown time zone gives no draft", () => {
    // In Los Angeles the clocks go from 02:00 to 03:00 on Sunday March 14, 2027: 02:30 does not exist that day.
    const night = presets.presetClean(row({ weekday: 7, start_clock: "02:30", gather_minutes: null, duration_minutes: null,
      opens_minutes: null, closes_minutes: null }));
    const draft = presets.presetDraft(night, Date.parse("2027-03-10T20:00:00Z"));
    t.equal(draft.day, "2027-03-21");
    t.equal(draft.start_time, "2027-03-21T09:30:00Z");
    t.equal(presets.presetDraft(presets.presetClean(row({ timezone: "Invented/Nowhere" })), Date.parse("2026-12-07T18:00:00Z")), null);
    t.equal(presets.presetDraft(row({ weekday: 9 }), Date.parse("2026-12-07T18:00:00Z")), null, "a preset that is not one");
    t.equal(presets.presetDraft(presets.presetClean(row()), Number.NaN), null);
  });

  t.testAsync("[presets service] the list is every preset the database answers, read strictly", async () => {
    const double = client({ list_session_presets: () => ({ data: [row(), row({ id: id(2), name: "Tuesday training", game_type: "training" })], error: null }) });
    const list = await presets.createPresetService({ client: double }).list();
    t.equal(list.map((preset) => preset.name).join("|"), "Thursday pickup|Tuesday training");
    t.equal(JSON.stringify(double.calls), JSON.stringify([["list_session_presets", {}]]));
    const answers = [() => ({ data: [row(), row()], error: null }), () => ({ data: [row({ weekday: 9 })], error: null }),
      () => ({ data: { presets: [] }, error: null }), () => ({ data: Array.from({ length: 41 }, (_, index) => row({ id: id(index + 1) })), error: null }),
      () => ({ error: null }), () => null, () => failure("PGRST202", "Could not find the function")];
    for (const answer of answers) {
      await rejects(presets.createPresetService({ client: client({ list_session_presets: answer }) }).list(), "load_failed");
    }
    await rejects(presets.createPresetService({ client: client({ list_session_presets: () => failure("42501", "preset_forbidden") }) }).list(), "access_denied");
    await rejects(presets.createPresetService({ client: { rpc() { throw new Error("offline"); } } }).list(), "load_failed");
    let made = null;
    try { presets.createPresetService({ client: null }); } catch (error) { made = error; }
    t.equal(made?.code, "load_failed");
  });

  t.testAsync("[presets service] saving sends the session, the trimmed name and whether to replace, and reads the preset back", async () => {
    const double = client({ save_session_preset: () => ({ data: row(), error: null }) });
    const service = presets.createPresetService({ client: double });
    const saved = await service.saveFrom(id(900), "  Thursday pickup ");
    t.equal(saved.id, id(1));
    await service.saveFrom(id(900), "Thursday pickup", { replace: true });
    t.equal(JSON.stringify(double.calls), JSON.stringify([
      ["save_session_preset", { p_session: id(900), p_name: "Thursday pickup", p_replace: false }],
      ["save_session_preset", { p_session: id(900), p_name: "Thursday pickup", p_replace: true }]]));
    for (const [session, name, options] of [["nine", "Name", {}], [null, "Name", {}], [id(900), "", {}], [id(900), "x".repeat(61), {}],
      [id(900), "Name", { replace: "yes" }]]) {
      await rejects(service.saveFrom(session, name, options), "invalid");
    }
    t.equal(double.calls.length, 2, "what is not a session or a name is never sent");
  });

  t.testAsync("[presets service] each refusal of a save is named; no answer, or another preset's answer, is unconfirmed", async () => {
    const tried = (answer) => presets.createPresetService({ client: client({ save_session_preset: answer }) }).saveFrom(id(900), "Thursday pickup");
    await rejects(tried(() => failure("P0001", "preset_exists")), "exists");
    await rejects(tried(() => failure("P0001", "preset_limit")), "full");
    await rejects(tried(() => failure("22023", "preset_invalid")), "invalid");
    await rejects(tried(() => failure("42501", "preset_forbidden")), "access_denied");
    await rejects(tried(() => failure("P0001", "something_else")), "unconfirmed");
    await rejects(tried(() => failure("57014", "canceling statement")), "unconfirmed");
    await rejects(tried(() => ({ data: row({ name: "Another name" }), error: null })), "unconfirmed");
    await rejects(tried(() => ({ data: row({ weekday: 9 }), error: null })), "unconfirmed");
    await rejects(tried(() => null), "unconfirmed");
    await rejects(presets.createPresetService({ client: { rpc() { throw new Error("offline"); } } }).saveFrom(id(900), "Thursday pickup"), "unconfirmed");
  });

  // A session's details as the form of Manage sessions hands them over for a preset (pickupPresetDetails).
  const details = (values = {}) => ({ team_id: id(301), venue_id: null, title: "Thursday pickup", field_label: "Invented Park, Field 2",
    timezone: "America/Los_Angeles", gather_time: "2026-12-11T02:45:00Z", start_time: "2026-12-11T03:05:00Z", end_time: "2026-12-11T04:40:00Z",
    capacity: 22, registration_opens_at: null, registration_closes_at: null, kit_color: "Black or white", notes: null, address: null,
    game_type: "pickup", teams: [{ name: "Black", capacity: 11, outside: false }, { name: "White", capacity: 11, outside: false }], ...values });

  t.testAsync("[presets service] changing a preset sends its id, the moment it was read, the trimmed name and the details, and reads the preset back", async () => {
    const answer = () => ({ data: row({ name: "Friday pickup", weekday: 5, updated_at: "2026-12-14T06:00:00.123456+00:00" }), error: null });
    const double = client({ update_session_preset: answer });
    const service = presets.createPresetService({ client: double });
    const listed = presets.presetClean(row());
    const saved = await service.update(listed, "  Friday pickup ", details());
    t.equal(`${saved.id} ${saved.name} ${saved.weekday} ${saved.updated_at}`, `${id(1)} Friday pickup 5 2026-12-14T06:00:00.123456+00:00`);
    t.equal(JSON.stringify(double.calls), JSON.stringify([["update_session_preset",
      { p_preset: id(1), p_expected_updated_at: "2026-12-03T05:00:00+00:00", p_name: "Friday pickup", p_details: details() }]]));
    // What is not a preset as it was read, not a name, or not what a preset keeps, is never sent.
    const wrong = [[null, "Name", details()], [{ id: "one", updated_at: listed.updated_at }, "Name", details()],
      [{ id: id(1) }, "Name", details()], [{ id: id(1), updated_at: "yesterday" }, "Name", details()],
      [{ id: id(1), updated_at: null }, "Name", details()], [id(1), "Name", details()],
      [listed, "", details()], [listed, "x".repeat(61), details()], [listed, "two\nlines", details()], [listed, null, details()],
      [listed, "Name", null], [listed, "Name", []], [listed, "Name", "details"],
      [listed, "Name", details({ game_type: "league" })], [listed, "Name", details({ game_type: undefined })],
      [listed, "Name", details({ teams: null })], [listed, "Name", details({ teams: {} })],
      [listed, "Name", details({ fee_override: null })], [listed, "Name", details({ fee_override: 5 })],
      [listed, "Name", details({ opponent: "Invented United" })]];
    for (const [preset, name, sent] of wrong) await rejects(service.update(preset, name, sent), "invalid");
    t.equal(double.calls.length, 1, "none of them is sent");
    // An opponent that is null is no opponent.
    await service.update(listed, "Friday pickup", details({ opponent: null }));
    t.equal(double.calls.length, 2);
  });

  t.testAsync("[presets service] each refusal of a change is named; no answer, or another preset's answer, is unconfirmed", async () => {
    const listed = presets.presetClean(row());
    const tried = (answer) => presets.createPresetService({ client: client({ update_session_preset: answer }) }).update(listed, "Thursday pickup", details());
    await rejects(tried(() => failure("P0001", "preset_conflict")), "conflict");
    await rejects(tried(() => failure("P0001", "preset_missing")), "missing");
    await rejects(tried(() => failure("P0001", "preset_exists")), "exists");
    await rejects(tried(() => failure("22023", "preset_invalid")), "invalid");
    await rejects(tried(() => failure("22023", "pickup_invalid")), "invalid");
    await rejects(tried(() => failure("42501", "preset_forbidden")), "access_denied");
    await rejects(tried(() => failure("P0001", "something_else")), "unconfirmed");
    // A database that does not have the call yet (the app ahead of migration 0026).
    await rejects(tried(() => failure("PGRST202", "Could not find the function")), "unconfirmed");
    await rejects(tried(() => ({ data: row({ id: id(2) }), error: null })), "unconfirmed");
    await rejects(tried(() => ({ data: row({ name: "Another name" }), error: null })), "unconfirmed");
    await rejects(tried(() => ({ data: row({ weekday: 9 }), error: null })), "unconfirmed");
    await rejects(tried(() => null), "unconfirmed");
    await rejects(presets.createPresetService({ client: { rpc() { throw new Error("offline"); } } }).update(listed, "Thursday pickup", details()), "unconfirmed");
    // One change at a time, and nothing for a screen that is gone.
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const slow = { calls: 0, rpc() { this.calls += 1; return gate.then(() => ({ data: row(), error: null })); } };
    const service = presets.createPresetService({ client: slow });
    const first = service.update(listed, "Thursday pickup", details());
    await rejects(service.update(listed, "Thursday pickup", details()), "busy");
    await rejects(service.remove(id(1)), "busy");
    release();
    t.equal((await first).name, "Thursday pickup");
    t.equal(slow.calls, 1);
    const gone = client({ update_session_preset: () => ({ data: row(), error: null }) });
    await rejects(presets.createPresetService({ client: gone, isCurrent: () => false }).update(listed, "Thursday pickup", details()), "stale_request");
    t.equal(gone.calls.length, 0);
  });

  t.testAsync("[presets service] deleting names the preset and is confirmed by its id", async () => {
    const double = client({ delete_session_preset: () => ({ data: { id: id(1) }, error: null }) });
    const service = presets.createPresetService({ client: double });
    t.equal(JSON.stringify(await service.remove(id(1))), JSON.stringify({ id: id(1) }));
    t.equal(JSON.stringify(double.calls), JSON.stringify([["delete_session_preset", { p_preset: id(1) }]]));
    await rejects(service.remove("one"), "invalid");
    const tried = (answer) => presets.createPresetService({ client: client({ delete_session_preset: answer }) }).remove(id(1));
    await rejects(tried(() => failure("P0001", "preset_missing")), "missing");
    await rejects(tried(() => failure("42501", "preset_forbidden")), "access_denied");
    await rejects(tried(() => ({ data: { id: id(2) }, error: null })), "unconfirmed");
    await rejects(tried(() => ({ data: null, error: null })), "unconfirmed");
  });

  t.testAsync("[presets service] one change at a time, and nothing for a screen that is gone", async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const slow = { calls: 0, rpc() { this.calls += 1; return gate.then(() => ({ data: row(), error: null })); } };
    const service = presets.createPresetService({ client: slow });
    const first = service.saveFrom(id(900), "Thursday pickup");
    await rejects(service.saveFrom(id(900), "Another"), "busy");
    await rejects(service.remove(id(1)), "busy");
    release();
    t.equal((await first).name, "Thursday pickup");
    t.equal(slow.calls, 1);
    const gone = client({ list_session_presets: () => ({ data: [], error: null }), save_session_preset: () => ({ data: row(), error: null }) });
    const stale = presets.createPresetService({ client: gone, isCurrent: () => false });
    await rejects(stale.list(), "stale_request");
    await rejects(stale.saveFrom(id(900), "Thursday pickup"), "stale_request");
    t.equal(gone.calls.length, 0);
    let shown = true;
    const leaving = presets.createPresetService({ client: { rpc() { shown = false; return Promise.resolve({ data: row(), error: null }); } },
      isCurrent: () => shown });
    await rejects(leaving.saveFrom(id(900), "Thursday pickup"), "unconfirmed");
  });
}
