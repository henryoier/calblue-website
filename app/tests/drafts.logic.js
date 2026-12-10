// What the drafts screen suggests, from invented sessions and invented schedule files.
// Shared by the browser page and the command line. No network or database call is made.
export function draftLogicTests(drafts, t) {
  const zone = "America/Los_Angeles";
  const team = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const other = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const park = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  let serial = 0;
  const row = (type, start, values = {}) => {
    serial += 1;
    return { id: `dddddddd-dddd-4ddd-8ddd-${String(serial).padStart(12, "0")}`, team_id: team, venue_id: null,
      title: `${type} session`, field_label: null, timezone: zone, gather_time: null, start_time: start, end_time: null,
      game_date: start.slice(0, 10), capacity: null, registration_opens_at: null, registration_closes_at: null, kit_color: null,
      notes: null, fee_override: null, status: "locked", cancellation_reason: null, updated_at: "2026-11-01T00:00:00+00:00",
      created_at: "2026-11-01T00:00:00+00:00", game_type: type, teams: [], ...values };
  };
  const options = (values = {}) => ({ can_override_fee: true, teams: [{ id: team, name: "CalBlue" }], venues: [], ...values });
  const fixture = (id, startsAt, values = {}) => ({ id, date: startsAt.slice(0, 10), startsAt, competition: "Invented League",
    round: "Sun-10", home: { name: "Invented Rovers" }, away: { name: "CalBlue" },
    venue: { name: "Invented Park", mapUrl: "https://maps.example.invalid/park" }, status: "scheduled", ...values });
  // Wednesday 2 December 2026, noon in Los Angeles.
  const now = Date.parse("2026-12-02T20:00:00Z");
  const suggest = (rows, values = {}) => drafts.draftSuggestions({ rows, options: options(), now, ...values });

  t.test("next week's training is a copy of the latest one, one week later, with every time moved", () => {
    const latest = row("training", "2026-12-02T03:30:00+00:00", { title: "Tuesday training", gather_time: "2026-12-02T03:15:00+00:00",
      end_time: "2026-12-02T05:00:00+00:00", registration_closes_at: "2026-12-02T02:30:00+00:00", kit_color: "Any",
      notes: "Bring a ball", capacity: 30, field_label: "Field 2", venue_id: park });
    const found = suggest([latest]);
    t.equal(found.length, 1);
    t.equal(found[0].kind, "weekly");
    t.equal(found[0].type, "training");
    t.equal(found[0].title, "Tuesday training");
    t.equal(found[0].at, Date.parse("2026-12-09T03:30:00Z"));
    t.equal(JSON.stringify(found[0].details), JSON.stringify({ team_id: team, venue_id: park, title: "Tuesday training",
      field_label: "Field 2", timezone: zone, gather_time: "2026-12-09T03:15:00Z", start_time: "2026-12-09T03:30:00Z",
      end_time: "2026-12-09T05:00:00Z", capacity: 30, registration_opens_at: null, registration_closes_at: "2026-12-09T02:30:00Z",
      kit_color: "Any", notes: "Bring a ball" }));
    t.equal(found[0].teams.length, 0);
    t.equal(found[0].from.start_time, "2026-12-02T03:30:00+00:00");
    t.equal(JSON.stringify(Object.keys(found[0].details)), JSON.stringify(["team_id", "venue_id", "title", "field_label", "timezone",
      "gather_time", "start_time", "end_time", "capacity", "registration_opens_at", "registration_closes_at", "kit_color", "notes"]));
  });

  t.test("a pickup with teams is suggested with the same teams and limits, as new teams", () => {
    const black = { id: other, name: "Black", capacity: 11, taken: 11 };
    const white = { id: park, name: "White", capacity: 11, taken: 9 };
    const found = suggest([row("pickup", "2026-11-27T04:00:00+00:00", { title: "Thursday pickup", capacity: 22, teams: [black, white] })]);
    t.equal(found.length, 1);
    t.equal(found[0].details.start_time, "2026-12-04T04:00:00Z");
    t.equal(found[0].details.capacity, null, "with teams, the limit is their sum and the service sets it");
    t.equal(JSON.stringify(found[0].teams),
      JSON.stringify([{ id: null, name: "Black", capacity: 11, outside: false }, { id: null, name: "White", capacity: 11, outside: false }]));
    // Whose each team is goes with it: next week's draft has the visiting team marked as this week's session has.
    const visiting = suggest([row("pickup", "2026-11-27T04:00:00+00:00", { title: "Thursday pickup", capacity: 22,
      teams: [{ ...black, outside: false }, { ...white, name: "Visitors", outside: true }] })]);
    t.equal(visiting[0].teams.map((each) => `${each.name}:${each.outside}`).join(), "Black:false,Visitors:true");
  });

  t.test("the time of day is kept across a clock change", () => {
    // Tuesday 27 October 2026, 7:30 PM daylight time. Clocks go back on 1 November.
    const found = drafts.draftSuggestions({ rows: [row("training", "2026-10-28T02:30:00+00:00")], options: options(),
      now: Date.parse("2026-10-29T18:00:00Z") });
    t.equal(found.length, 1);
    t.equal(found[0].details.start_time, "2026-11-04T03:30:00Z", "7:30 PM standard time, an hour later on the clock of the world");
  });

  t.test("a session that already exists for that slot is not suggested again, whatever its state", () => {
    const last = row("training", "2026-12-02T03:30:00+00:00");
    for (const status of ["draft", "published", "reg_closed"]) {
      t.equal(suggest([row("training", "2026-12-09T03:30:00+00:00", { status }), last]).length, 0, status);
    }
    t.equal(suggest([row("training", "2026-12-09T04:00:00+00:00", { status: "draft" }), last]).length, 0, "moved by half an hour");
    t.equal(suggest([row("training", "2026-12-09T03:30:00+00:00", { status: "cancelled" }), last]).length, 1, "a cancelled one does not count");
    t.equal(suggest([row("pickup", "2026-12-09T03:30:00+00:00"), last]).map((item) => item.type).join(), "training",
      "another type at the same time is another session");
  });

  t.test("only the next eight days are suggested, and nothing without a first session", () => {
    t.equal(suggest([]).length, 0);
    t.equal(suggest([row("training", "2026-12-02T03:30:00+00:00", { status: "cancelled" })]).length, 0);
    // The latest ran six weeks ago: the next one is still the coming Tuesday.
    const old = suggest([row("training", "2026-10-21T02:30:00+00:00")]);
    t.equal(old.length, 1);
    t.equal(old[0].details.start_time, "2026-12-09T03:30:00Z");
    // One is planned for tomorrow evening: next week's is more than eight days away, until tomorrow's has started.
    const tomorrow = row("training", "2026-12-04T03:30:00+00:00", { status: "published" });
    t.equal(suggest([tomorrow]).length, 0);
    const after = drafts.draftSuggestions({ rows: [tomorrow], options: options(), now: Date.parse("2026-12-04T03:31:00Z") });
    t.equal(after.length, 1);
    t.equal(after[0].details.start_time, "2026-12-11T03:30:00Z");
    // This week's was never created: both this week's and, from eight days before, next week's are missing.
    const both = drafts.draftSuggestions({ rows: [row("training", "2026-11-26T03:30:00+00:00")], options: options(),
      now: Date.parse("2026-12-02T04:00:00Z") });
    t.equal(both.map((item) => item.details.start_time).join(), "2026-12-03T03:30:00Z,2026-12-10T03:30:00Z");
  });

  t.test("two weekly slots of one type are each suggested, earliest first", () => {
    const found = suggest([row("training", "2026-12-02T03:30:00+00:00", { title: "Tuesday training" }),
      row("training", "2026-11-28T02:00:00+00:00", { title: "Friday training" }),
      row("training", "2026-11-25T03:30:00+00:00", { title: "Tuesday training, the week before" })]);
    t.equal(found.map((item) => `${item.title} ${item.details.start_time}`).join("|"),
      "Friday training 2026-12-05T02:00:00Z|Tuesday training 2026-12-09T03:30:00Z");
  });

  t.test("a coming league game is suggested as a game, with the place as its field label and the map in the notes", () => {
    const { fixtures } = drafts.draftCleanFixtures({ fixtures: [fixture("3455", "2026-12-13T17:00:00-08:00")] }, "NCCSF");
    const found = suggest([], { fixtures });
    t.equal(found.length, 1);
    t.equal(found[0].kind, "fixture");
    t.equal(found[0].type, "friendly");
    t.equal(found[0].key, "fixture:NCCSF:3455");
    t.equal(JSON.stringify(found[0].details), JSON.stringify({ team_id: team, venue_id: null, title: "Invented Rovers vs CalBlue",
      field_label: "Invented Park", timezone: zone, gather_time: "2026-12-14T00:30:00Z", start_time: "2026-12-14T01:00:00Z", end_time: null,
      capacity: null, registration_opens_at: null, registration_closes_at: null, kit_color: null,
      notes: "Invented League, Sun-10\nMap: https://maps.example.invalid/park" }));
    t.equal(found[0].from.source, "NCCSF");
    t.equal(found[0].teams.length, 0);
  });

  t.test("a game that exists, has been played or is far ahead is not suggested", () => {
    const { fixtures } = drafts.draftCleanFixtures({ fixtures: [fixture("past", "2026-11-29T17:00:00-08:00"),
      fixture("made", "2026-12-06T18:30:00-08:00"), fixture("next", "2026-12-13T17:00:00-08:00"),
      fixture("far", "2027-01-31T17:00:00-08:00"), fixture("next", "2026-12-13T17:00:00-08:00")] }, "SWPL");
    const made = row("friendly", "2026-12-07T02:30:00+00:00", { status: "draft" });
    t.equal(suggest([made], { fixtures }).map((item) => item.key).join(), "fixture:SWPL:next");
    const moved = row("friendly", "2026-12-07T03:15:00+00:00", { status: "published" });
    t.equal(suggest([moved], { fixtures }).map((item) => item.key).join(), "fixture:SWPL:next", "a game 45 minutes off is the same game");
    const sameDay = row("friendly", "2026-12-06T22:00:00+00:00");
    t.equal(suggest([sameDay], { fixtures }).map((item) => item.key).join(), "fixture:SWPL:made,fixture:SWPL:next",
      "another game earlier that day is another game");
    t.equal(suggest([row("friendly", "2026-12-07T02:30:00+00:00", { status: "cancelled" })], { fixtures }).length, 2);
  });

  t.test("a venue the club has saved is used, and the team is the organiser's own", () => {
    const { fixtures } = drafts.draftCleanFixtures({ fixtures: [fixture("3455", "2026-12-13T17:00:00-08:00")] }, "NCCSF");
    const saved = options({ venues: [{ id: park, name: " invented park ", timezone: "America/Denver", address: null, map_url: null }] });
    const [game] = drafts.draftSuggestions({ rows: [], fixtures, options: saved, now });
    t.equal(game.details.venue_id, park);
    t.equal(game.details.timezone, "America/Denver");
    t.equal(game.details.notes, "Invented League, Sun-10");
    const two = options({ teams: [{ id: other, name: "Second" }, { id: team, name: "CalBlue" }] });
    t.equal(drafts.draftSuggestions({ rows: [], fixtures, options: two, now })[0].details.team_id, other, "the first team when none was used");
    t.equal(drafts.draftSuggestions({ rows: [row("pickup", "2026-10-01T03:00:00+00:00")], fixtures, options: two, now })
      .find((item) => item.kind === "fixture").details.team_id, team, "the team used most recently");
    t.equal(drafts.draftSuggestions({ rows: [], fixtures, options: options({ teams: [] }), now })[0].details.team_id, null);
  });

  t.test("a schedule file is read entry by entry, and a file that is not a schedule is refused", () => {
    for (const bad of [null, [], "x", {}, { fixtures: "none" }]) t.equal(drafts.draftCleanFixtures(bad, "NCCSF"), null);
    t.equal(drafts.draftCleanFixtures({ fixtures: [] }, ""), null);
    const read = drafts.draftCleanFixtures({ fixtures: [fixture("ok", "2026-12-13T17:00:00-08:00"),
      fixture("done", "2026-12-13T17:00:00-08:00", { status: "completed" }),
      fixture("no-time", "soon"), fixture("no-home", "2026-12-13T17:00:00-08:00", { home: {} }), null, "x",
      fixture("http-map", "2026-12-20T17:00:00-08:00", { venue: { name: "  Other   Park ", mapUrl: "http://maps.example.invalid" } }),
      fixture("bare", "2026-12-27T17:00:00Z", { venue: undefined, competition: undefined, round: 7, status: undefined })] }, "SWPL");
    t.equal(read.skipped, 4);
    t.equal(read.fixtures.map((item) => item.id).join(), "SWPL:ok,SWPL:http-map,SWPL:bare");
    t.equal(read.fixtures[1].venue, "Other Park");
    t.equal(read.fixtures[1].mapUrl, "", "only an https map link is kept");
    t.equal(JSON.stringify(read.fixtures[2]), JSON.stringify({ id: "SWPL:bare", source: "SWPL", starts: Date.parse("2026-12-27T17:00:00Z"),
      home: "Invented Rovers", away: "CalBlue", competition: "", round: "", venue: "", mapUrl: "" }));
    t.equal(drafts.draftCleanFixtures({ fixtures: Array.from({ length: 80 }, (_, index) => fixture(`f${index}`, "2026-12-13T17:00:00-08:00")) },
      "NCCSF").fixtures.length, drafts.DRAFT_LIMITS.fixtures);
    t.assert(Object.isFrozen(drafts.DRAFT_LIMITS));
    t.equal(drafts.DRAFT_CLUB_ZONE, zone);
  });

  t.testAsync("[drafts] schedule files are fetched fresh, and one that fails does not hide the other", async (a) => {
    const asked = [];
    const fetcher = async (url, init) => {
      asked.push([url, init.cache]);
      if (url === "broken") throw new Error("offline");
      if (url === "missing") return { ok: false, json: async () => ({}) };
      if (url === "wrong") return { ok: true, json: async () => ({ games: [] }) };
      return { ok: true, json: async () => ({ fixtures: [fixture("3455", "2026-12-13T17:00:00-08:00")] }) };
    };
    const loaded = await drafts.draftLoadFixtures(fetcher, [{ label: "NCCSF", url: "good" }, { label: "SWPL", url: "broken" },
      { label: "Cup", url: "missing" }, { label: "Other", url: "wrong" }]);
    a.equal(loaded.fixtures.map((item) => item.id).join(), "NCCSF:3455");
    a.equal(loaded.failed.join(), "SWPL,Cup,Other");
    a.equal(JSON.stringify(asked[0]), JSON.stringify(["good", "no-store"]));
    a.equal(JSON.stringify(await drafts.draftLoadFixtures(fetcher, null)), JSON.stringify({ fixtures: [], failed: [] }));
  });
}
