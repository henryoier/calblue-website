export function sessionLogicTests(sessions, t) {
  const one = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const two = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const me = { id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", display_name: "Sam Example", is_self: true, can_sign_up: true, by_name: false };
  const child = { id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", display_name: "Lee Example", is_self: false, can_sign_up: true, by_name: false };
  const black = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  const white = "ffffffff-ffff-4fff-8fff-ffffffffffff";
  const teams = [{ id: black, name: "Black", capacity: 11, taken: 9 }, { id: white, name: "White", capacity: 11, taken: 11 }];
  // 7:00 PM on Saturday 5 December 2026 in Los Angeles.
  const summary = (values = {}) => ({ id: one, game_type: "pickup", title: "Saturday pickup",
    venue: { name: "Example Park", address: "1 Example Road", map_url: "https://maps.example/park" },
    field_label: "Field 2", timezone: "America/Los_Angeles", gather_time: "2026-12-06T02:45:00+00:00",
    start_time: "2026-12-06T03:00:00+00:00", end_time: "2026-12-06T05:00:00+00:00", game_date: "2026-12-05",
    capacity: 16, waitlist_enabled: true, registration_opens_at: null, registration_closes_at: null,
    kit_color: "White and dark", notes: "Bring both shirts", status: "published", cancellation_reason: null,
    fee: 5, places_taken: 12, waiting: 0, sign_up_open: true, started: false, teams: [], ...values });
  const signUp = (player, values = {}) => ({ player_id: player.id, display_name: player.display_name,
    status: "registered", waitlist_position: null, team_id: null, attendance: "unknown", ...values });
  const listing = (values = {}) => ({ sessions: [{ ...summary(), my_sign_ups: [] }], has_more: false,
    players: [me], signed_in: true, ...values });
  const detail = (values = {}) => ({ session: summary(), viewer: { signed_in: true,
    can_check_in: false, is_admin: false }, my_sign_ups: [], players: [me],
    attendees: [{ display_name: "Sam Example", jersey_number: 7, participation: "player", team_id: null }],
    waitlist: [{ display_name: "Lee Example" }], roster: null, ...values });
  const in2026 = Date.parse("2026-11-30T12:00:00Z");

  t.test("compact member clocks keep the session zone, including midnight and the DST change", () => {
    const local = (instant, zone = "America/Los_Angeles") => sessions.sessionClockText(instant, zone, false, true);
    t.equal(local("2026-12-06T08:00:00Z"), "00:00");
    t.equal(local("2026-12-06T03:00:00Z"), "19:00");
    t.equal(local("2026-12-06T03:00:00Z", "Asia/Shanghai"), "11:00");
    t.equal(local("2026-03-08T09:59:00Z"), "01:59");
    t.equal(local("2026-03-08T10:00:00Z"), "03:00");
    t.assert(/^19:00 (PST|GMT-8)$/.test(sessions.sessionClockText(summary().start_time, summary().timezone, true, true)));
    t.equal(local(null), "");
  });

  t.test("session limits are fixed and match the database page", () => {
    t.assert(Object.isFrozen(sessions.SESSION_LIMITS));
    t.equal(sessions.SESSION_LIMITS.page, 20);
  });

  t.test("a list shows a player's own picture: a small JPEG as a data address, and no other data address", () => {
    const picture = (length = 400) => "data:image/jpeg;base64," + "A".repeat(length - 23);
    for (const shown of [picture(), picture(12000), "data:image/jpeg;base64,/9j/4AAQSkZJRg=="]) t.equal(sessions.sessionPhoto(shown), shown);
    for (const other of [picture(12001), "data:image/jpeg;base64,", "data:image/jpeg;base64,AA AA", "data:image/jpeg;base64,AA\nAA",
      "data:image/jpeg;base64,AA===", "data:image/jpeg,AAAA", "DATA:image/jpeg;base64,AAAA", " " + picture(), picture() + "\n",
      "data:image/svg+xml;base64,AAAA", "data:image/gif;base64,AAAA", "data:text/html;base64,AAAA", { toString: () => picture() }]) {
      t.equal(sessions.sessionPhoto(other), null, String(other).slice(0, 40));
    }
  });

  t.test("a player's Chinese name on a list: one line of 1 to 40 characters, trimmed", () => {
    t.equal(sessions.sessionChineseName("示例"), "示例");
    t.equal(sessions.sessionChineseName("  示例 "), "示例");
    t.equal(sessions.sessionChineseName("名".repeat(40)), "名".repeat(40));
    t.equal(sessions.sessionChineseName("𠮷".repeat(40)), "𠮷".repeat(40), "counted in characters");
    t.equal(sessions.sessionChineseName("Sam 山姆"), "Sam 山姆", "whatever the player wrote there");
    for (const other of ["", "   ", "名".repeat(41), "two\nlines", "tab\tbed", "next\u0085line", null, undefined, 7, {}, ["示例"]]) {
      t.equal(sessions.sessionChineseName(other), null, String(other).slice(0, 12));
    }
  });

  t.test("a name on a list carries the player's own picture and Chinese name; what is neither is left out without refusing the list", () => {
    const picture = "data:image/jpeg;base64," + "B".repeat(377);
    const league = "https://nccsf.org/en/img/player/photo/11/thumb-1122.jpg";
    const named = (values) => ({ display_name: "Sam Example", jersey_number: 7, participation: "player", team_id: null, ...values });
    const clean = sessions.sessionCleanDetail(detail({
      attendees: [named({ photo_url: picture, chinese_name: "山姆" }), named({ display_name: "Kim Example", photo_url: league, chinese_name: null }),
        named({ display_name: "Pat Example", photo_url: "data:image/png;base64,AAAA", chinese_name: "two\nlines" }),
        named({ display_name: "Lee Example", photo_url: null, chinese_name: 7 }), named({ display_name: "Guest One" })],
      waitlist: [{ display_name: "Lee Example", photo_url: picture, chinese_name: "小明" }, { display_name: "Guest One", chinese_name: "" }] }));
    t.assert(clean !== null, "the list is accepted");
    t.equal(JSON.stringify(clean.attendees.map((entry) => [entry.photo_url || null, entry.chinese_name || null])),
      JSON.stringify([[picture, "山姆"], [league, null], [null, null], [null, null], [null, null]]));
    t.equal(JSON.stringify(clean.attendees.map((entry) => Object.keys(entry).includes("chinese_name"))),
      JSON.stringify([true, false, false, false, false]), "a name without a Chinese name has no chinese_name at all");
    t.equal(JSON.stringify(clean.waitlist), JSON.stringify([{ display_name: "Lee Example", photo_url: picture, chinese_name: "小明" },
      { display_name: "Guest One" }]));
  });

  t.test("a list shows a photo only when it is the league's small photo of a player, or the player's own picture", () => {
    const photo = "https://nccsf.org/en/img/player/photo/11/thumb-1122.jpg";
    for (const shown of [photo, "https://nccsf.org/en/img/player/photo/0/thumb-7.png",
      "https://nccsf.org/en/img/player/photo/123/thumb-12345.jpeg"]) t.equal(sessions.sessionPhoto(shown), shown);
    for (const other of [null, undefined, 7, "", " " + photo, photo + " ", photo + "?next=x", photo + "#x",
      "http://nccsf.org/en/img/player/photo/11/thumb-1122.jpg", "https://nccsf.org.example.invalid/en/img/player/photo/11/thumb-1122.jpg",
      "https://example.invalid/https://nccsf.org/en/img/player/photo/11/thumb-1122.jpg",
      "https://nccsf.org/en/img/player/photo/11/1122_AbCdEf.jpg", "https://nccsf.org/en/img/player/photo/11/thumb-0.jpg",
      "https://nccsf.org/en/img/player/photo/11/thumb-1122.gif", "https://nccsf.org/en/img/player/photo//11/thumb-1122.jpg",
      "javascript:alert(1)", "data:image/png;base64,AAAA", { toString: () => photo }]) {
      t.equal(sessions.sessionPhoto(other), null, String(other));
    }
  });

  t.test("a name on a list keeps its league photo, and any other photo address is left out without refusing the list", () => {
    const photo = "https://nccsf.org/en/img/player/photo/11/thumb-1122.jpg";
    const named = (values) => ({ display_name: "Sam Example", jersey_number: 7, participation: "player", team_id: null, ...values });
    const clean = sessions.sessionCleanDetail(detail({
      attendees: [named({ photo_url: photo }), named({ display_name: "Kim Example", photo_url: null }),
        named({ display_name: "Pat Example", photo_url: "https://photos.example.invalid/me.jpg" }),
        named({ display_name: "Lee Example", photo_url: 7 }), named({ display_name: "Guest One" })],
      waitlist: [{ display_name: "Lee Example", photo_url: photo }, { display_name: "Guest One", photo_url: "javascript:alert(1)" }] }));
    t.assert(clean !== null, "the list is accepted");
    t.equal(JSON.stringify(clean.attendees.map((entry) => entry.photo_url || null)), JSON.stringify([photo, null, null, null, null]));
    t.equal(JSON.stringify(clean.attendees.map((entry) => Object.keys(entry).includes("photo_url"))),
      JSON.stringify([true, false, false, false, false]), "a name without a photo has no photo_url at all");
    t.equal(JSON.stringify(clean.waitlist), JSON.stringify([{ display_name: "Lee Example", photo_url: photo }, { display_name: "Guest One" }]));
    // A database without the league link sends no photo_url: the list is what it was.
    t.equal(JSON.stringify(sessions.sessionCleanDetail(detail()).attendees),
      JSON.stringify([{ display_name: "Sam Example", jersey_number: 7, participation: "player", team_id: null }]));
  });

  t.test("session ids are accepted only as UUIDs and are lower-cased", () => {
    t.equal(sessions.sessionId("AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA"), one);
    for (const bad of [null, undefined, 7, "", "abc", one + "0", " " + one, { toString: () => one }]) {
      t.equal(sessions.sessionId(bad), null, String(bad));
    }
  });

  t.test("session fees are worded in dollars, and a free session says so", () => {
    t.equal(sessions.sessionFeeText(5), "$5.00");
    t.equal(sessions.sessionFeeText(5.5), "$5.50");
    t.equal(sessions.sessionFeeText(0.07), "$0.07");
    t.equal(sessions.sessionFeeText(1234.5), "$1,234.50");
    t.equal(sessions.sessionFeeText(0), "No fee");
    for (const bad of [-1, NaN, Infinity, "5", null, undefined]) t.equal(sessions.sessionFeeText(bad), "Fee unavailable", String(bad));
  });

  t.test("session type labels cover both types", () => {
    t.equal(sessions.sessionTypeLabel("pickup"), "Pickup");
    t.equal(sessions.sessionTypeLabel("training"), "Training");
    t.equal(sessions.sessionTypeLabel("league"), "Session");
  });

  t.test("session places are worded for open, full, waiting and unlimited sessions", () => {
    t.equal(sessions.sessionPlacesText(summary()), "12 of 16 places taken");
    t.equal(sessions.sessionPlacesText(summary({ places_taken: 16 })), "Full");
    t.equal(sessions.sessionPlacesText(summary({ places_taken: 16, waiting: 2 })), "Full, 2 waiting");
    t.equal(sessions.sessionPlacesText(summary({ capacity: null })), "12 signed up");
    t.equal(sessions.sessionPlacesText(summary({ capacity: null, waiting: 1 })), "12 signed up, 1 waiting");
    t.equal(sessions.sessionPlacesText(summary({ places_taken: 0 })), "0 of 16 places taken");
  });

  t.test("session days and times use the session's own timezone", () => {
    t.equal(sessions.sessionDayText(summary(), in2026), "Sat, Dec 5");
    t.equal(sessions.sessionDayText(summary(), Date.parse("2027-01-02T12:00:00Z")), "Sat, Dec 5, 2026");
    t.equal(sessions.sessionClockText("2026-12-06T03:00:00+00:00", "America/Los_Angeles"), "7:00 PM");
    t.equal(sessions.sessionClockText("2026-12-06T03:00:00+00:00", "America/New_York"), "10:00 PM");
    t.equal(sessions.sessionDayText(summary({ timezone: "Asia/Tokyo" }), in2026), "Sun, Dec 6");
    t.assert(/^7:00 PM (PST|GMT-8)$/.test(sessions.sessionClockText("2026-12-06T03:00:00+00:00", "America/Los_Angeles", true)),
      sessions.sessionClockText("2026-12-06T03:00:00+00:00", "America/Los_Angeles", true));
    t.equal(sessions.sessionClockText(null, "America/Los_Angeles"), "");
    t.equal(sessions.sessionClockText("2026-12-06T03:00:00+00:00", "Not/AZone"), "Time unavailable");
  });

  t.test("session links are kept only when they are plain http or https addresses", () => {
    t.equal(sessions.sessionSafeUrl("https://maps.example/park?q=1"), "https://maps.example/park?q=1");
    t.equal(sessions.sessionSafeUrl("http://maps.example/"), "http://maps.example/");
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "//maps.example", "https://a b", 'https://a"b',
      "https://a<b", " https://maps.example", "", null, 7, "https://" + "a".repeat(2000)]) {
      t.equal(sessions.sessionSafeUrl(bad), null, String(bad).slice(0, 30));
    }
  });

  t.test("a web address in a typed text is a piece of its own, to be shown as a link; everything else stays text", () => {
    const map = "https://maps.example.invalid/abc123";
    const link = (address) => ({ text: address, href: address });
    const samples = [
      // A map link pasted as a session's address: the whole text is the link.
      [map, [link(map)]],
      // In the notes, after other words and a line break.
      [`Invented league, Sat-13\nMap: ${map}`, [{ text: "Invented league, Sat-13\nMap: " }, link(map)]],
      // Text on both sides; the address keeps its question, its ampersand and its fragment.
      ["Park at http://maps.example.invalid/lot?level=2&row=b#gate then walk",
        [{ text: "Park at " }, link("http://maps.example.invalid/lot?level=2&row=b#gate"), { text: " then walk" }]],
      // What ends the sentence is not part of the address.
      [`See ${map}.`, [{ text: "See " }, link(map), { text: "." }]],
      [`Gate B (${map}), north side`, [{ text: "Gate B (" }, link(map), { text: "), north side" }]],
      [`${map}, ${map}/b!`, [link(map), { text: ", " }, link(`${map}/b`), { text: "!" }]],
      // A bracket the address opened itself belongs to it.
      ["https://maps.example.invalid/Field_(north)", [link("https://maps.example.invalid/Field_(north)")]],
      // Chinese right after the address ends it.
      [`地图：${map}，从北门进`, [{ text: "地图：" }, link(map), { text: "，从北门进" }]],
      ["HTTPS://Maps.Example.Invalid/A", [link("HTTPS://Maps.Example.Invalid/A")]],
    ];
    for (const [text, wanted] of samples) {
      const parts = sessions.sessionTextParts(text);
      t.equal(JSON.stringify(parts), JSON.stringify(wanted), text);
      t.equal(parts.map((part) => part.text).join(""), text, "every character is in exactly one piece");
    }
    // Not a link: words, an address without http or https, another scheme, a host that is no name
    // with a dot, a name before an @, an address glued to a word.
    for (const text of ["12 Invented Road", "maps.example.invalid/abc", "javascript:alert(1)", "ftp://files.example.invalid/a",
      "https://localhost/a", "http://127.0.0.1/a", "https://club.example.invalid@elsewhere.example.invalid/a",
      "seehttps://maps.example.invalid/a", "https://", "https://...", '<a href="https://maps.example.invalid/a">x</a> onclick']) {
      const parts = sessions.sessionTextParts(text);
      t.equal(parts.filter((part) => part.href).length, text.startsWith("<a") ? 1 : 0, text);
      t.equal(parts.map((part) => part.text).join(""), text, text);
    }
    // Markup around an address stays text: only the address itself is the link.
    t.equal(JSON.stringify(sessions.sessionTextParts('<a href="https://maps.example.invalid/a">x</a>')),
      JSON.stringify([{ text: '<a href="' }, link("https://maps.example.invalid/a"), { text: '">x</a>' }]));
    for (const none of ["", null, undefined, 7, {}, []]) t.equal(JSON.stringify(sessions.sessionTextParts(none)), "[]", String(none));
  });

  t.test("session list answers are copied field by field", () => {
    const clean = sessions.sessionCleanList(listing({ sessions: [{ ...summary({ surprise: "x" }), my_sign_ups: [signUp(me)] }] }));
    t.equal(clean.sessions.length, 1);
    t.equal(clean.sessions[0].title, "Saturday pickup");
    t.equal(clean.sessions[0].surprise, undefined);
    t.equal(clean.sessions[0].my_sign_ups[0].player_id, me.id);
    t.equal(clean.hasMore, false);
    t.equal(clean.signedIn, true);
    t.equal(clean.players[0].can_sign_up, true);
    t.equal(sessions.sessionCleanList(listing({ sessions: [], players: [], signed_in: false })).sessions.length, 0);
    const unsafe = sessions.sessionCleanList(listing({ sessions: [{ ...summary({ venue: { name: "Park", address: null, map_url: "javascript:alert(1)" } }), my_sign_ups: [] }] }));
    t.equal(unsafe.sessions[0].venue.map_url, null);
    t.equal(sessions.sessionCleanList(listing({ sessions: [{ ...summary({ venue: null, capacity: null, notes: null }), my_sign_ups: [] }] })).sessions[0].venue, null);
  });

  t.test("session list answers that are not as expected are refused whole", () => {
    const withSession = (values, signUps = []) => listing({ sessions: [{ ...summary(values), my_sign_ups: signUps }] });
    const bad = {
      "not an object": null, "an array": [], "sessions missing": { has_more: false, players: [], signed_in: true },
      "has_more not boolean": listing({ has_more: "no" }), "signed_in missing": listing({ signed_in: undefined }),
      "players not a list": listing({ players: null }), "player without id": listing({ players: [{ ...me, id: "x" }] }),
      "duplicate player": listing({ players: [me, me] }),
      "too many sessions": listing({ sessions: Array.from({ length: 21 }, (_, index) => ({
        ...summary({ id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(index).padStart(12, "0")}` }), my_sign_ups: [] })) }),
      "duplicate session": listing({ sessions: [{ ...summary(), my_sign_ups: [] }, { ...summary(), my_sign_ups: [] }] }),
      "sign-ups missing": listing({ sessions: [summary()] }),
      "bad id": withSession({ id: "nope" }), "bad type": withSession({ game_type: "league" }),
      "draft status": withSession({ status: "draft" }), "title not text": withSession({ title: 5 }),
      "bad start": withSession({ start_time: "tomorrow" }), "start missing": withSession({ start_time: null }),
      "bad date": withSession({ game_date: "5 Dec" }), "zero capacity": withSession({ capacity: 0 }),
      "fractional capacity": withSession({ capacity: 2.5 }), "negative fee": withSession({ fee: -1 }),
      "fee as text": withSession({ fee: "5.00" }), "negative count": withSession({ places_taken: -1 }),
      "count as text": withSession({ waiting: "2" }), "bad timezone": withSession({ timezone: "Not/AZone" }),
      "open not boolean": withSession({ sign_up_open: 1 }), "venue as text": withSession({ venue: "Park" }),
      "venue without name": withSession({ venue: { address: null, map_url: null } }),
      "waiting without a position": withSession({}, [signUp(me, { status: "waitlisted" })]),
      "place with a position": withSession({}, [signUp(me, { waitlist_position: 1 })]),
      "cancelled sign-up": withSession({}, [signUp(me, { status: "cancelled" })]),
      "bad attendance": withSession({}, [signUp(me, { attendance: "late" })]),
      "duplicate sign-up": withSession({}, [signUp(me), signUp(me)]),
    };
    for (const [label, value] of Object.entries(bad)) t.equal(sessions.sessionCleanList(value), null, label);
  });

  t.test("session detail answers carry the open list of names for everyone", () => {
    const clean = sessions.sessionCleanDetail(detail());
    t.equal(clean.viewer.canCheckIn, false);
    t.equal(clean.viewer.namesVisible, undefined);
    t.equal(clean.attendees[0].jersey_number, 7);
    t.equal(clean.attendees[0].team_id, null);
    t.equal(clean.waitlist[0].display_name, "Lee Example");
    const signedOut = sessions.sessionCleanDetail(detail({ players: [],
      viewer: { signed_in: false, can_check_in: false, is_admin: false } }));
    t.equal(signedOut.attendees.length, 1);
    t.equal(signedOut.viewer.signedIn, false);
    const bad = {
      "names missing": detail({ attendees: null }), "waiting list missing": detail({ waitlist: null }),
      "viewer missing": detail({ viewer: null }),
      "viewer flag missing": detail({ viewer: { signed_in: true, can_check_in: false } }),
      "shirt number out of range": detail({ attendees: [{ display_name: "Sam", jersey_number: 100, participation: "player", team_id: null }] }),
      "coach in the player list": detail({ attendees: [{ display_name: "Sam", jersey_number: null, participation: "coach", team_id: null }] }),
      "team not an id": detail({ attendees: [{ display_name: "Sam", jersey_number: null, participation: "player", team_id: "black" }] }),
      "team missing": detail({ attendees: [{ display_name: "Sam", jersey_number: null, participation: "player" }] }),
      "name not text": detail({ waitlist: [{ display_name: 7 }] }), "session missing": detail({ session: null }),
    };
    for (const [label, value] of Object.entries(bad)) t.equal(sessions.sessionCleanDetail(value), null, label);
  });


  t.test("an avatar shows two characters of the name, and the same name always has the same colour", () => {
    const shown = (name) => sessions.sessionAvatar(name).text;
    t.equal(shown("Sam Example"), "SE");
    t.equal(shown("  sam   van der example "), "SE");
    t.equal(shown("Robin"), "Ro");
    t.equal(shown("R O B I N"), "RN");
    t.equal(shown("Guest 1"), "G1");
    t.equal(shown("Jean-Luc Example"), "JE");
    t.equal(shown("x"), "X");
    t.equal(shown("\u738b\u5c0f\u660e"), "\u5c0f\u660e", "a name in Chinese characters: its last two");
    t.equal(shown("\u5f20\u4e09"), "\u5f20\u4e09");
    t.equal(shown("Sam\u738b\u5c0f\u660e"), "\u5c0f\u660e");
    t.equal(shown("\ud83d\ude00 Sam \ud83d\ude00"), "Sa", "an emoji is not a letter");
    for (const nothing of ["", "   ", "\ud83d\ude00", null, undefined, 7]) t.equal(shown(nothing), "?");
    const tones = ["Sam Example", "Kim Example", "Pat Example", "Lee Example", "Guest One"].map((name) => sessions.sessionAvatar(name).tone);
    for (const tone of tones) t.assert(Number.isInteger(tone) && tone >= 0 && tone <= 7, String(tone));
    t.equal(sessions.sessionAvatar("Sam Example").tone, sessions.sessionAvatar("  sam   EXAMPLE ").tone, "spaces and capitals do not change the colour");
    t.assert(new Set(tones).size >= 3, "different names spread over the colours: " + tones.join(","));
  });
  t.test("whose lists: with the club's own lists for registered players, a name without an account is for another club's team", () => {
    const own = { id: black, name: "Black", capacity: 11, taken: 9, outside: false };
    const visiting = { id: white, name: "Visitors", capacity: 11, taken: 5, outside: true };
    const pickup = { teams: [own, visiting] };
    const account = { id: me.id, display_name: "Sam Example", is_self: true, can_sign_up: true, by_name: false };
    const named = { id: two, display_name: "Guest One", is_self: false, can_sign_up: true, by_name: true };
    const on = { accountLists: true };
    // An account joins any team; a typed name joins another club's team only.
    t.equal(sessions.sessionTeamsFor(pickup, account, on).map((team) => team.name).join(), "Black,Visitors");
    t.equal(sessions.sessionTeamsFor(pickup, named, on).map((team) => team.name).join(), "Visitors");
    t.equal(sessions.sessionTeamsFor({ teams: [own] }, named, on).length, 0);
    t.equal(sessions.sessionTeamsFor({ teams: [] }, named, on).length, 0);
    // With the rule off, or with nothing said about it, every team is for everyone, as before.
    t.equal(sessions.sessionTeamsFor(pickup, named, { accountLists: false }).length, 2);
    t.equal(sessions.sessionTeamsFor(pickup, named).length, 2);
    // A team that does not say whose it is (a database from before migration 0011) is the club's own.
    t.equal(sessions.sessionTeamsFor({ teams: [{ id: black, name: "Black", capacity: 11, taken: 0 }] }, named, on).length, 0);
    t.equal(sessions.sessionTeamsFor(null, named, on).length + sessions.sessionTeamsFor({}, named, on).length, 0);
    // Whether a name may be added at all: only where another club has a team.
    t.equal(sessions.sessionNamesAllowed(pickup, on), true);
    t.equal(sessions.sessionNamesAllowed({ teams: [own] }, on), false, "a pickup of the club's own teams");
    t.equal(sessions.sessionNamesAllowed({ teams: [] }, on), false, "a training, a game: one plain list");
    t.equal(sessions.sessionNamesAllowed(null, on), false);
    t.equal(sessions.sessionNamesAllowed({ teams: [] }, { accountLists: false }), true);
    t.equal(sessions.sessionNamesAllowed({ teams: [] }), true);
    t.equal(sessions.sessionProblemText("account_required"), "This list is for registered players. Sign in to sign up.");
  });
  t.test("a session's teams, the team of a sign-up and names added without an account are read strictly", () => {
    const clean = sessions.sessionCleanDetail(detail({ session: summary({ teams }),
      my_sign_ups: [signUp(me, { team_id: black })],
      players: [me, { id: two, display_name: "Guest One", is_self: false, can_sign_up: true, by_name: true }],
      attendees: [{ display_name: "Sam Example", jersey_number: 7, participation: "player", team_id: black }] }));
    t.equal(clean.session.teams.length, 2);
    t.equal(clean.session.teams[1].taken, 11);
    // The opponent and the address (migration 0012). A database from before it sends neither.
    t.equal(`${clean.session.opponent}|${clean.session.address}`, "null|null");
    const facts = sessions.sessionCleanDetail(detail({ session: summary({ opponent: "Invented Rovers", address: "12 Invented Road" }) }));
    t.equal(`${facts.session.opponent}|${facts.session.address}`, "Invented Rovers|12 Invented Road");
    t.equal(sessions.sessionCleanDetail(detail({ session: summary({ opponent: null, address: null }) })).session.opponent, null);
    for (const odd of [{ opponent: 7 }, { address: ["x"] }, { opponent: "x".repeat(101) }, { address: "x".repeat(201) }]) {
      t.equal(sessions.sessionCleanDetail(detail({ session: summary(odd) })), null, JSON.stringify(odd).slice(0, 30));
    }
    // Whose a team is (migration 0011). A database from before it says nothing: the club's own.
    t.equal(clean.session.teams.map((each) => each.outside).join(), "false,false");
    const visiting = sessions.sessionCleanDetail(detail({ session: summary({ teams: [{ ...teams[0], outside: false }, { ...teams[1], outside: true }] }) }));
    t.equal(visiting.session.teams.map((each) => `${each.name}:${each.outside}`).join(), "Black:false,White:true");
    t.equal(clean.signUps[0].team_id, black);
    t.equal(clean.players[1].by_name, true);
    t.equal(clean.attendees[0].team_id, black);
    t.equal(sessions.sessionTypeLabel("friendly"), "Game");
    t.equal(sessions.sessionCleanDetail(detail({ session: summary({ game_type: "friendly" }) })).session.game_type, "friendly");
    const bad = {
      "teams missing": detail({ session: summary({ teams: undefined }) }),
      "team twice": detail({ session: summary({ teams: [teams[0], teams[0]] }) }),
      "team without a limit": detail({ session: summary({ teams: [{ id: black, name: "Black", capacity: 0, taken: 0 }] }) }),
      "team name not text": detail({ session: summary({ teams: [{ id: black, name: 7, capacity: 11, taken: 0 }] }) }),
      "whose a team is, not as true or false": detail({ session: summary({ teams: [{ id: black, name: "Black", capacity: 11, taken: 0, outside: "yes" }] }) }),
      "too many teams": detail({ session: summary({ teams: Array.from({ length: 21 }, () => teams[0]) }) }),
      "a waiting sign-up with a team": detail({ my_sign_ups: [signUp(me, { status: "waitlisted", waitlist_position: 1, team_id: black })] }),
      "sign-up team not an id": detail({ my_sign_ups: [signUp(me, { team_id: "x" })] }),
      "by_name missing": detail({ players: [{ id: two, display_name: "Guest", is_self: false, can_sign_up: true }] }),
      "a name without an account marked as the account's own": detail({ players: [{ id: two, display_name: "Guest", is_self: true, can_sign_up: true, by_name: true }] }),
    };
    for (const [label, value] of Object.entries(bad)) t.equal(sessions.sessionCleanDetail(value), null, label);
    t.equal(sessions.sessionListName("  Guest   One "), "Guest One");
    for (const unusable of ["", "   ", "n".repeat(41), "Bad\u0007name", null, 7]) t.equal(sessions.sessionListName(unusable), null);
    // A name that is on a list already, as the list shows it: capitals and spaces make no difference,
    // and a Chinese name counts as the entry's name.
    const listed = [{ display_name: " Sam   Example ", chinese_name: "山姆" }, { display_name: "Lee Example" }, { display_name: "Ｋｉｍ" }];
    t.equal(sessions.sessionNameOnList("sam example", listed), "Sam Example");
    t.equal(sessions.sessionNameOnList("  LEE  example ", listed), "Lee Example");
    t.equal(sessions.sessionNameOnList("山姆", listed), "山姆");
    t.equal(sessions.sessionNameOnList("kim", listed), "Ｋｉｍ", "full-width letters are the same letters");
    for (const absent of ["Sam", "Sam Example Jr", "", "   ", null]) t.equal(sessions.sessionNameOnList(absent, listed), null, String(absent));
    t.equal(sessions.sessionNameOnList("Sam Example", null), null);
    t.equal(sessions.sessionNameOnList("Sam Example", []), null);
    t.equal(sessions.sessionProblemText("team_full"), "That team is full. Pick another team.");
    t.assert(sessions.sessionProblemText("names_busy").startsWith("Too many names were added"));
  });

  const rosterRow = (values = {}) => ({ player_id: me.id, display_name: "Sam Example", jersey_number: 7,
    positions: ["CM"], participation: "player", status: "registered", attendance: "unknown", late_cancel: false,
    registered_at: "2026-12-01T18:00:00.123456+00:00", billable: true, team_id: null, ...values });
  const staffViewer = { signed_in: true, can_check_in: true, is_admin: false };
  const counts = (values = {}) => ({ signed_up: 3, present: 1, absent: 0, excused: 0, unmarked: 2, waiting: 1, ...values });
  const charge = (values = {}) => ({ player_id: me.id, display_name: "Sam Example", kind: "game_fee", amount: 5,
    billable: true, payer_name: null, via_guardian: false, unmarked: false, ...values });
  const spared = (values = {}) => ({ player_id: child.id, display_name: "Lee Example", reason: "excused", unmarked: false, ...values });
  const preview = (values = {}) => ({ session: summary({ started: true, sign_up_open: false }), fee: 5, no_show_fee: 0,
    can_finish: true, finished: false, charged: [charge()], not_charged: [spared()], players: 1, total: 5, ...values });

  t.test("the check-in roster comes only with the right to check in", () => {
    const clean = sessions.sessionCleanDetail(detail({ viewer: staffViewer, roster: [rosterRow(),
      rosterRow({ player_id: child.id, display_name: "Lee Example", status: "waitlisted", jersey_number: null, positions: [], billable: false })] }));
    t.equal(clean.roster.length, 2);
    t.equal(clean.roster[0].positions[0], "CM");
    t.equal(clean.roster[1].billable, false);
    t.equal(clean.viewer.canCheckIn, true);
    t.equal(sessions.sessionCleanDetail(detail()).roster, null);
    const bad = {
      "roster without the right": detail({ roster: [rosterRow()] }),
      "the right without a roster": detail({ viewer: staffViewer }),
      "duplicate player": detail({ viewer: staffViewer, roster: [rosterRow(), rosterRow()] }),
      "unknown status": detail({ viewer: staffViewer, roster: [rosterRow({ status: "late" })] }),
      "unknown attendance": detail({ viewer: staffViewer, roster: [rosterRow({ attendance: "maybe" })] }),
      "positions not a list": detail({ viewer: staffViewer, roster: [rosterRow({ positions: "CM" })] }),
      "billable missing": detail({ viewer: staffViewer, roster: [rosterRow({ billable: undefined })] }),
      "bad sign-up time": detail({ viewer: staffViewer, roster: [rosterRow({ registered_at: "noon" })] }),
    };
    for (const [label, value] of Object.entries(bad)) t.equal(sessions.sessionCleanDetail(value), null, label);
  });

  t.test("the to-finish list carries attendance counts for each session", () => {
    const clean = sessions.sessionCleanToFinish({ sessions: [{ ...summary({ started: true }), counts: counts() }] });
    t.equal(clean.sessions[0].counts.unmarked, 2);
    t.equal(clean.sessions[0].counts.waiting, 1);
    t.equal(sessions.sessionCleanToFinish({ sessions: [] }).sessions.length, 0);
    for (const bad of [null, {}, { sessions: [summary()] }, { sessions: [{ ...summary(), counts: counts({ present: -1 }) }] },
      { sessions: [{ ...summary(), counts: { signed_up: 3 } }] },
      { sessions: [{ ...summary(), counts: counts() }, { ...summary(), counts: counts() }] }]) {
      t.equal(sessions.sessionCleanToFinish(bad), null);
    }
  });

  t.test("a finishing preview is accepted only when its lines add up to its total", () => {
    const clean = sessions.sessionCleanPreview(preview());
    t.equal(clean.players, 1);
    t.equal(clean.total, 5);
    t.equal(clean.charged[0].kind, "game_fee");
    t.equal(clean.notCharged[0].reason, "excused");
    t.equal(clean.charged[0].unmarked, false);
    t.equal(sessions.sessionCleanPreview(preview({ charged: [charge({ unmarked: true })] })).charged[0].unmarked, true);
    t.equal(sessions.sessionCleanPreview(preview({ fee: 0, charged: [], players: 0, total: 0,
      not_charged: [spared({ reason: "no_fee", unmarked: true })] })).notCharged[0].unmarked, true);
    t.equal(clean.canFinish, true);
    t.equal(clean.noShowFee, 0);
    const two = sessions.sessionCleanPreview(preview({ no_show_fee: 3, players: 2, total: 8.1, charged: [charge({ amount: 5.1 }),
      charge({ player_id: child.id, display_name: "Lee Example", kind: "no_show", amount: 3 })], not_charged: [] }));
    t.equal(two.total, 8.1);
    t.equal(sessions.sessionCleanPreview(preview({ charged: [], not_charged: [], players: 0, total: 0 })).players, 0);
    const bad = {
      "count does not match": preview({ players: 2 }), "total does not match": preview({ total: 6 }),
      "total a cent off": preview({ total: 5.01 }), "free charge line": preview({ charged: [charge({ amount: 0 })], total: 0 }),
      "unknown kind": preview({ charged: [charge({ kind: "tip" })] }), "unknown reason": preview({ not_charged: [spared({ reason: "forgiven" })] }),
      "the reason of the old rule": preview({ not_charged: [spared({ reason: "unmarked" })] }),
      "same player twice": preview({ not_charged: [spared({ player_id: me.id, reason: "absent" })] }),
      "mark flag missing": preview({ charged: [charge({ unmarked: undefined })] }),
      "mark flag missing on a spared line": preview({ not_charged: [spared({ unmarked: undefined })] }),
      "an absence nobody marked": preview({ not_charged: [spared({ reason: "absent", unmarked: true })] }),
      "a no-show fee nobody marked": preview({ no_show_fee: 3, total: 3, charged: [charge({ kind: "no_show", amount: 3, unmarked: true })] }),
      "negative fee": preview({ fee: -5 }), "flag missing": preview({ can_finish: undefined }),
      "session missing": preview({ session: null }), "amount as text": preview({ charged: [charge({ amount: "5" })] }),
    };
    for (const [label, value] of Object.entries(bad)) t.equal(sessions.sessionCleanPreview(value), null, label);
  });

  t.test("check-in and finishing words say who pays and why others do not", () => {
    t.equal(sessions.sessionAttendanceLabel("present"), "Present");
    t.equal(sessions.sessionAttendanceLabel("unknown"), "Not marked");
    t.equal(sessions.sessionAttendanceLabel("other"), "Not marked");
    // The club does not take roll: once a session has started, everyone on its list played.
    t.equal(sessions.sessionCountsText(counts(), false), "Signed up 3");
    t.equal(sessions.sessionCountsText(counts(), true), "On the list 3 · Played 3");
    // An absence or an excuse recorded in the database is still counted.
    t.equal(sessions.sessionCountsText(counts({ absent: 1, unmarked: 1 }), true), "On the list 3 · Played 2 · Absent 1");
    t.equal(sessions.sessionCountsText(counts({ present: 0, excused: 1, unmarked: 2 }), true), "On the list 3 · Played 2 · Excused 1");
    t.equal(sessions.sessionChargeText(charge()), "$5.00");
    t.equal(sessions.sessionChargeText(charge({ via_guardian: true, payer_name: "Pat Example" })), "$5.00, billed to Pat Example (parent)");
    t.equal(sessions.sessionChargeText(charge({ via_guardian: true })), "$5.00, billed to the parent's account (parent)");
    t.equal(sessions.sessionChargeText(charge({ billable: false })), "$5.00, no account to bill: collect it in person");
    t.equal(sessions.sessionChargeText(charge({ kind: "no_show", amount: 3 })), "$3.00 no-show fee");
    t.equal(sessions.sessionProblemText("not_started"), "A session can be finished only after kick-off.");
    t.assert(sessions.sessionProblemText("changed").startsWith("Attendance changed after this preview was shown."));
    t.assert(sessions.sessionProblemText("period_closed").includes("already closed"));
  });

  const reported = (values = {}) => ({ from: "2026-10-01", to: "2026-12-31",
    sessions: [{ id: one, title: "Saturday pickup", game_type: "pickup", game_date: "2026-12-05", status: "locked", started: true,
      signed_up: 16, played: 14, present: 14, absent: 1, excused: 1, unmarked: 0, late_cancels: 2 }],
    players: [{ player_id: me.id, display_name: "Sam Example", has_account: true, pickup: 9, training: 6, games: 2,
      absent: 1, excused: 0, late_cancels: 0 }],
    ...values });

  t.test("report dates are real calendar dates, and the default range is the club's current quarter", () => {
    t.equal(sessions.sessionDate("2026-12-31"), "2026-12-31");
    for (const bad of ["2026-02-30", "2026-00-10", "12/31/2026", "", null, "1999-01-01", "2026-12-31T00:00"]) {
      t.equal(sessions.sessionDate(bad), null, String(bad));
    }
    t.equal(JSON.stringify(sessions.sessionQuarter("2026-11-30")), JSON.stringify({ from: "2026-10-01", to: "2026-12-31" }));
    t.equal(JSON.stringify(sessions.sessionQuarter("2026-01-01")), JSON.stringify({ from: "2026-01-01", to: "2026-03-31" }));
    t.equal(JSON.stringify(sessions.sessionQuarter("2028-05-15")), JSON.stringify({ from: "2028-04-01", to: "2028-06-30" }));
    t.equal(JSON.stringify(sessions.sessionQuarter("2026-09-30")), JSON.stringify({ from: "2026-07-01", to: "2026-09-30" }));
    t.equal(sessions.sessionQuarter("soon"), null);
    // 05:00 UTC on 1 December is still 30 November in California.
    t.equal(sessions.sessionClubToday(Date.parse("2026-12-01T05:00:00Z")), "2026-11-30");
    t.equal(sessions.sessionClubToday(Date.parse("2026-12-01T09:00:00Z")), "2026-12-01");
  });

  t.test("a finishing preview reads as who played and who did not, by name", () => {
    const groups = sessions.sessionPreviewGroups(sessions.sessionCleanPreview(preview({ no_show_fee: 3, players: 3, total: 13,
      charged: [charge({ player_id: one, display_name: "Zed Example", unmarked: true }), charge(),
        charge({ player_id: two, display_name: "Abe Example", kind: "no_show", amount: 3 })],
      not_charged: [spared()] })));
    t.equal(groups.played.map((line) => line.display_name).join("|"), "Sam Example|Zed Example");
    t.equal(groups.notPlayed.map((line) => line.display_name).join("|"), "Abe Example|Lee Example");
    t.equal(sessions.sessionPlayedText(groups.played[0]), "$5.00");
    t.equal(sessions.sessionPlayedText(groups.played[1]), "$5.00");
    t.equal(sessions.sessionNotPlayedText(groups.notPlayed[0]), "absent, $3.00 no-show fee");
    t.equal(sessions.sessionNotPlayedText(groups.notPlayed[1]), "excused");
    // With no fee set nobody is charged, and everyone on the list still played.
    const free = sessions.sessionPreviewGroups(sessions.sessionCleanPreview(preview({ fee: 0, charged: [], players: 0, total: 0,
      not_charged: [spared({ reason: "no_fee", unmarked: true }), spared({ player_id: me.id, display_name: "Sam Example", reason: "no_fee" }),
        spared({ player_id: one, display_name: "Abe Example", reason: "absent" })] })));
    t.equal(free.played.map((line) => `${line.display_name}:${sessions.sessionPlayedText(line)}`).join("|"),
      "Lee Example:|Sam Example:");
    t.equal(free.notPlayed.map((line) => `${line.display_name}:${sessions.sessionNotPlayedText(line)}`).join("|"), "Abe Example:absent");
  });

  t.test("the attendance report is copied field by field or refused whole", () => {
    const clean = sessions.sessionCleanReport(reported());
    t.equal(clean.sessions[0].present, 14);
    t.equal(clean.sessions[0].played, 14);
    t.equal(clean.players[0].training, 6);
    t.equal(sessions.sessionPlayedTotal(clean.players[0]), 17);
    // Sessions played in another club's team (migration 0014). A database from before it does not say: none.
    t.equal(`${clean.players[0].outside}|${clean.sessions[0].outside}`, "0|0");
    const mixed = sessions.sessionCleanReport(reported({ sessions: [{ ...reported().sessions[0], outside: 3 }],
      players: [{ ...reported().players[0], outside: 4 }] }));
    t.equal(`${mixed.players[0].outside}|${mixed.sessions[0].outside}`, "4|3");
    // They are part of what the player played, and of no amount due.
    t.equal(sessions.sessionPlayedTotal(mixed.players[0]), 21);
    t.equal(sessions.sessionAmountDue(mixed.players[0], { pickup: 8, training: 5, friendly: 10 }),
      sessions.sessionAmountDue(clean.players[0], { pickup: 8, training: 5, friendly: 10 }));
    // Someone who only ever played in another club's team owes nothing, whatever the prices, even with none set.
    const visitor = { ...reported().players[0], pickup: 0, training: 0, games: 0, outside: 6 };
    t.equal(sessions.sessionAmountDue(sessions.sessionCleanReport(reported({ players: [visitor] })).players[0], null), 0);
    t.equal(sessions.sessionPlayedTotal(sessions.sessionCleanReport(reported({ players: [visitor] })).players[0]), 6);
    t.equal(sessions.sessionReportState(clean.sessions[0]), "Finished");
    // Where sessions are not finished one by one: played once it has kicked off, whatever its status.
    t.equal(sessions.sessionReportState(clean.sessions[0], false), "Played");
    t.equal(sessions.sessionReportState({ status: "published", started: true }, false), "Played");
    t.equal(sessions.sessionReportState({ status: "published", started: false }, false), "Not started");
    t.equal(sessions.sessionReportState({ status: "published", started: true }), "Not finished");
    // The list is the attendance: once a session has started the unmarked played; before, nobody has.
    const open = { ...reported().sessions[0], status: "published", present: 3, unmarked: 11 };
    t.equal(sessions.sessionReportState(sessions.sessionCleanReport(reported({ sessions: [{ ...open, played: 14 }] })).sessions[0]), "Not finished");
    t.equal(sessions.sessionReportState(sessions.sessionCleanReport(reported({ sessions: [{ ...open, started: false, played: 3 }] })).sessions[0]),
      "Not started");
    t.equal(clean.from, "2026-10-01");
    t.equal(sessions.sessionCleanReport(reported({ sessions: [], players: [] })).players.length, 0);
    const session = reported().sessions[0];
    const player = reported().players[0];
    const bad = {
      "not an object": null, "bad start": reported({ from: "October" }), "sessions missing": reported({ sessions: null }),
      "cancelled session": reported({ sessions: [{ ...session, status: "cancelled" }] }),
      "league session": reported({ sessions: [{ ...session, game_type: "league" }] }),
      "negative count": reported({ sessions: [{ ...session, present: -1 }] }),
      "played missing": reported({ sessions: [{ ...session, played: undefined }] }),
      "started missing": reported({ sessions: [{ ...session, started: undefined }] }),
      "played is not present plus unmarked": reported({ sessions: [{ ...session, played: 13 }] }),
      "unmarked counted before kick-off": reported({ sessions: [{ ...open, started: false, played: 14 }] }),
      "count missing": reported({ players: [{ ...player, excused: undefined }] }),
      "player without id": reported({ players: [{ ...player, player_id: "x" }] }),
      "name not text": reported({ players: [{ ...player, display_name: null }] }),
      "outside not a count": reported({ players: [{ ...player, outside: -1 }] }),
      "outside as text": reported({ players: [{ ...player, outside: "2" }] }),
      "more in other clubs' teams than played": reported({ sessions: [{ ...session, outside: 15 }] }),
      "a session's outside not a count": reported({ sessions: [{ ...session, outside: null }] }),
    };
    for (const [label, value] of Object.entries(bad)) t.equal(sessions.sessionCleanReport(value), null, label);
  });

  t.test("the report downloads as CSV that a spreadsheet cannot mistake for a formula", () => {
    const report = sessions.sessionCleanReport(reported({ players: [
      { player_id: me.id, display_name: 'Sam "Sammy" Example, Jr', has_account: true, pickup: 9, training: 6, games: 3, absent: 1, excused: 0, late_cancels: 0 },
      { player_id: child.id, display_name: "=HYPERLINK(1)", has_account: false, pickup: 1, training: 0, games: 0, absent: 0, excused: 0, late_cancels: 1 },
      { player_id: one, display_name: "-Dash", has_account: true, pickup: 0, training: 2, games: 0, absent: 0, excused: 1, late_cancels: 0 }] }));
    t.equal(sessions.sessionReportCsv(report, "players"), [
      "Player,Account,Total played,Pickup sessions,Training sessions,Games,Absent,Excused,Late cancellations,Other clubs' teams",
      '"Sam ""Sammy"" Example, Jr",yes,18,9,6,3,1,0,0,0', "'=HYPERLINK(1),no,1,1,0,0,0,0,1,0", "'-Dash,yes,2,0,2,0,0,1,0,0", ""].join("\r\n"));
    t.equal(sessions.sessionReportCsv(report, "sessions"), [
      "Date,Session,Type,State,Signed up,Played,Absent,Excused,Late cancellations,Other clubs' teams",
      "2026-12-05,Saturday pickup,Pickup,Finished,16,14,1,1,2,0", ""].join("\r\n"));
    t.equal(sessions.sessionProblemText("invalid_range"), "Choose a start date and an end date, at most a year apart.");
    // With prices, the players' table ends with what each owes; the sessions' table is the same.
    t.equal(sessions.sessionReportCsv(report, "players", { pickup: 8, training: 5, friendly: null }), [
      "Player,Account,Total played,Pickup sessions,Training sessions,Games,Absent,Excused,Late cancellations,Other clubs' teams,Amount due",
      '"Sam ""Sammy"" Example, Jr",yes,18,9,6,3,1,0,0,0,', "'=HYPERLINK(1),no,1,1,0,0,0,0,1,0,8.00", "'-Dash,yes,2,0,2,0,0,1,0,0,10.00", ""].join("\r\n"));
    // A player with sessions in another club's team: they are in the total and in their own column, and not in the amount.
    const away = sessions.sessionCleanReport(reported({ players: [
      { player_id: me.id, display_name: "Sam Example", has_account: true, pickup: 2, training: 0, games: 0, absent: 0, excused: 0, late_cancels: 0, outside: 3 }] }));
    t.equal(sessions.sessionReportCsv(away, "players", { pickup: 8, training: 5, friendly: null }).split("\r\n")[1], "Sam Example,yes,5,2,0,0,0,0,0,3,16.00");
    t.equal(sessions.sessionReportCsv(report, "sessions", { pickup: 8, training: 5, friendly: null }), sessions.sessionReportCsv(report, "sessions"));
  });

  t.test("what a player owes is the sessions played times the price of one; it is not known while a price is missing", () => {
    const player = { pickup: 9, training: 6, games: 3 };
    t.equal(sessions.sessionAmountDue(player, { pickup: 8, training: 5, friendly: 0 }), 102);
    t.equal(sessions.sessionAmountDue(player, { pickup: 8.5, training: 5.25, friendly: 10 }), 138);
    t.equal(sessions.sessionAmountDue(player, { pickup: 8, training: 5, friendly: null }), null, "games were played and have no price");
    t.equal(sessions.sessionAmountDue({ pickup: 2, training: 0, games: 0 }, { pickup: 8, training: null, friendly: null }), 16,
      "a price is needed only for what was played");
    t.equal(sessions.sessionAmountDue({ pickup: 0, training: 0, games: 0 }, null), 0);
    for (const bad of [-1, NaN, Infinity, "8", undefined]) {
      t.equal(sessions.sessionAmountDue({ pickup: 1, training: 0, games: 0 }, { pickup: bad }), null, String(bad));
    }
    // Cents are added as whole numbers: three sessions at ten cents are thirty cents exactly.
    t.equal(sessions.sessionAmountDue({ pickup: 3, training: 0, games: 0 }, { pickup: 0.1 }), 0.3);
    t.equal(sessions.sessionAmountText(102), "$102.00");
    t.equal(sessions.sessionAmountText(1234.5), "$1,234.50");
    t.equal(sessions.sessionAmountText(0), "$0.00");
    t.equal(sessions.sessionAmountText(null), "—");
    t.equal(sessions.sessionAmountText(-1), "—");
  });

  t.test("a typed name becomes a pattern that matches that text and nothing wider", () => {
    t.equal(sessions.sessionNamePattern("  Sam   Ex "), "%Sam Ex%");
    t.equal(sessions.sessionNamePattern("100%_real\\name"), "%100\\%\\_real\\\\name%");
    for (const bad of ["", " ", "a", "a".repeat(81), "Sam\u0000", null, 7]) t.equal(sessions.sessionNamePattern(bad), null, String(bad).slice(0, 10));
    // One character is enough when it is a Chinese, Japanese or Korean one; of anything else it takes two.
    for (const one of ["秦", "㐀", "あ", "カ", "김"]) t.equal(sessions.sessionNamePattern(` ${one} `), `%${one}%`, one);
    for (const bad of ["é", "7", "%", "_", "。", "，", "Ａ", "\u3000"]) t.equal(sessions.sessionNamePattern(bad), null, bad);
    t.equal(sessions.sessionNamePattern("秦_"), "%秦\\_%");
    t.equal(sessions.sessionGuestName("  Guest   G  "), "Guest G");
    t.equal(sessions.sessionGuestName("G"), "G");
    for (const bad of ["", "   ", "a".repeat(121), "Guest\u0007", null, {}]) t.equal(sessions.sessionGuestName(bad), null);
    t.assert(sessions.sessionProblemText("guest_unconfirmed").includes("Search for the name before adding it again"));
    t.assert(sessions.sessionProblemText("guest_not_added").includes("do not record them again"));
  });

  t.test("session choices follow what the list says, for someone with no sign-up", () => {
    const choose = (values, player = me) => sessions.sessionChoice(summary(values), player, []);
    t.equal(choose({}).action, "sign_up");
    t.equal(choose({ places_taken: 16 }).action, "join_waitlist");
    t.equal(choose({ places_taken: 16, waitlist_enabled: false }).reason, "full");
    t.equal(choose({ places_taken: 16, waitlist_enabled: false }).action, null);
    t.equal(choose({ capacity: null, places_taken: 400 }).action, "sign_up");
    t.equal(choose({ sign_up_open: false, status: "reg_closed" }).reason, "closed");
    t.equal(choose({ sign_up_open: false, registration_opens_at: "2999-01-01T00:00:00+00:00" }).reason, "not_open_yet");
    t.equal(choose({ sign_up_open: false, registration_opens_at: "2000-01-01T00:00:00+00:00" }).reason, "closed");
    t.equal(choose({ sign_up_open: false, started: true }).reason, "started");
    t.equal(choose({ sign_up_open: false, status: "locked", started: true }).reason, "started");
    t.equal(choose({ sign_up_open: false, status: "cancelled" }).reason, "cancelled");
    t.equal(choose({}, { ...me, can_sign_up: false }).reason, "guardian");
    t.equal(choose({}, { ...me, can_sign_up: false }).action, null);
  });

  t.test("session choices for a sign-up allow cancelling until kick-off or check-in", () => {
    const choose = (values, mine) => sessions.sessionChoice(summary(values), me, [mine]);
    t.equal(choose({}, signUp(me)).state, "in");
    t.equal(choose({}, signUp(me)).action, "cancel");
    t.equal(choose({ status: "reg_closed", sign_up_open: false }, signUp(me)).action, "cancel");
    t.equal(choose({ started: true, sign_up_open: false }, signUp(me)).action, null);
    t.equal(choose({}, signUp(me, { attendance: "present" })).action, null);
    t.equal(choose({ status: "cancelled", sign_up_open: false }, signUp(me)).action, null);
    const waiting = choose({ places_taken: 16 }, signUp(me, { status: "waitlisted", waitlist_position: 2 }));
    t.equal(waiting.state, "waiting");
    t.equal(waiting.position, 2);
    t.equal(waiting.action, "leave_waitlist");
    t.equal(sessions.sessionChoice(summary(), child, [signUp(me)]).action, "sign_up");
  });

  t.test("session buttons and sentences name a child and say you to the member", () => {
    t.equal(sessions.sessionActionLabel("sign_up", me), "Sign up");
    t.equal(sessions.sessionActionLabel("join_waitlist", me), "Join the waitlist");
    t.equal(sessions.sessionActionLabel("cancel", me), "Cancel my place");
    t.equal(sessions.sessionActionLabel("leave_waitlist", me), "Leave the waitlist");
    t.equal(sessions.sessionActionLabel("sign_up", child), "Sign up Lee Example");
    t.equal(sessions.sessionActionLabel("cancel", child), "Cancel Lee Example's place");
    t.equal(sessions.sessionActionLabel("leave_waitlist", child), "Take Lee Example off the waitlist");
    t.equal(sessions.sessionActionLabel("erase", me), "");
    const state = (choice, player = me, values = {}) => sessions.sessionStateText(choice, player, summary(values), in2026);
    t.equal(state({ state: "in" }), "You're in.");
    t.equal(state({ state: "in" }, child), "Lee Example is in.");
    t.equal(state({ state: "waiting", position: 2 }), "You're number 2 on the waitlist. If a place opens you move in automatically.");
    // The list is locked at kick-off: whoever is on it stays, and whoever was waiting is not on it.
    t.equal(state({ state: "in" }, me, { started: true }), "You're in. The list is locked.");
    t.equal(state({ state: "in" }, child, { started: true }), "Lee Example is in. The list is locked.");
    t.equal(state({ state: "waiting", position: 2 }, me, { started: true }), "You were on the waitlist at kick-off, so you are not on the list.");
    t.equal(state({ state: "waiting", position: 2 }, child, { started: true }), "Lee Example was on the waitlist at kick-off, so is not on the list.");
    t.equal(state({ state: "none", reason: "closed" }), "Sign-up is closed.");
    t.equal(state({ state: "none", reason: "full" }), "This session is full.");
    t.equal(state({ state: "none", reason: "not_open_yet" }, me, { registration_opens_at: "2026-12-01T17:00:00+00:00" }),
      "Sign-up opens Tue, Dec 1 at 9:00 AM.");
    t.equal(state({ state: "none", reason: null }), "");
    // A cancelled session keeps its sign-ups, but nobody is told they are in.
    t.equal(state({ state: "in" }, me, { status: "cancelled" }), "You had a place. This session is cancelled.");
    t.equal(state({ state: "in" }, child, { status: "cancelled" }), "Lee Example had a place. This session is cancelled.");
    t.equal(state({ state: "waiting", position: 2 }, me, { status: "cancelled" }), "You were on the waitlist. This session is cancelled.");
    t.equal(state({ state: "waiting", position: 2 }, child, { status: "cancelled" }), "Lee Example was on the waitlist. This session is cancelled.");
    t.equal(state({ state: "none", reason: "cancelled" }, me, { status: "cancelled" }), "This session is cancelled.");
  });

  t.test("session results and problems are worded from the database's answer", () => {
    t.equal(sessions.sessionResultText({ status: "registered" }, me), "You're in.");
    t.equal(sessions.sessionResultText({ status: "registered" }, child), "Lee Example is in.");
    t.equal(sessions.sessionResultText({ status: "waitlisted", waitlistPosition: 3 }, me),
      "The session is full. You're number 3 on the waitlist, and you move in automatically if a place opens.");
    t.equal(sessions.sessionResultText({ status: "cancelled", lateCancel: false }, me), "Your sign-up is cancelled.");
    t.equal(sessions.sessionResultText({ status: "cancelled", lateCancel: true }, child),
      "Lee Example's sign-up is cancelled. It was after the sign-up deadline, so it is recorded as a late cancellation.");
    t.equal(sessions.sessionProblemText("stale_request"), "");
    t.equal(sessions.sessionProblemText("full"), "This session is full and has no waitlist.");
    t.equal(sessions.sessionProblemText("closed"), "Sign-up for this session is closed.");
    t.assert(sessions.sessionProblemText("unconfirmed").includes("Trying again is safe"));
    t.equal(sessions.sessionProblemText("anything else", true), "Sessions could not be loaded. Check your connection and reload.");
    t.equal(sessions.sessionProblemText("anything else"), "That did not work. Check your connection and reload.");
  });
  // A full team has its own waitlist (migration 0024, the owner's ask of 2026-12-12).
  t.test("a waiter waits for a team: another club's team is a line of its own, and the club's own teams share one", () => {
    const reds = "99999999-9999-4999-8999-999999999999";
    const greens = "88888888-8888-4888-8888-888888888888";
    const four = (b, w, r, g, values = {}) => summary({ capacity: 44, places_taken: b + w + r + g, teams: [
      { id: black, name: "Black", capacity: 11, taken: b, outside: false }, { id: white, name: "White", capacity: 11, taken: w, outside: false },
      { id: reds, name: "Reds", capacity: 11, taken: r, outside: true }, { id: greens, name: "Greens", capacity: 11, taken: g, outside: true }], ...values });
    const session = four(11, 11, 11, 4);
    const names = (teamId) => sessions.sessionWaitTeams(session, teamId).map((team) => team.name).join();
    t.equal(names(reds), "Reds");
    t.equal(names(black), "Black,White");
    t.equal(names(white), "Black,White");
    t.equal(names(null) + names(undefined) + names(one), "", "no team, or a team the session does not have: the session's one line");
    t.equal(sessions.sessionWaitTeams(null, reds).length + sessions.sessionWaitTeams({}, reds).length, 0);
    t.equal(sessions.sessionWaitLabel(session, reds), "Reds");
    t.equal(sessions.sessionWaitLabel(session, white), "Black / White");
    t.equal(sessions.sessionWaitLabel(session, null), "");
    // A team without the flag is the club's own (a database from before migration 0011).
    t.equal(sessions.sessionWaitLabel({ teams }, black), "Black / White");
    // The lines a player may join now.
    const short = { [black]: "black", [reds]: "reds", [greens]: "greens" };
    const lines = (value, joinable = value.teams) => sessions.sessionWaitLines(value, joinable)
      .map((line) => `${line.label}=${short[line.team_id] || "?"}`).join("|");
    t.equal(lines(four(11, 11, 11, 4)), "Black / White=black|Reds=reds");
    t.equal(lines(four(11, 5, 11, 4)), "Reds=reds", "with a place in one of the club's own teams there is nothing to wait for there");
    t.equal(lines(four(11, 11, 11, 11)), "Black / White=black|Reds=reds|Greens=greens");
    t.equal(lines(four(9, 5, 4, 4)), "");
    // A name without an account is offered other clubs' teams only.
    const full = four(11, 11, 11, 11);
    t.equal(lines(full, sessions.sessionTeamsFor(full, { by_name: true }, { accountLists: true })), "Reds=reds|Greens=greens");
    // No lines where the session keeps no waitlist, and none without a list of teams.
    t.equal(lines(four(11, 11, 11, 11, { waitlist_enabled: false })), "");
    t.equal(sessions.sessionWaitLines(full, null).length + sessions.sessionWaitLines(null, full.teams).length, 0);
    // The sentences.
    t.equal(sessions.sessionWaitText(me, 2, "Reds"), "You're number 2 on the waitlist for Reds. If a place opens you move in automatically.");
    t.equal(sessions.sessionWaitText(child, 1, "Black / White"),
      "Lee Example is number 1 on the waitlist for Black / White. If a place opens they move in automatically.");
    t.equal(sessions.sessionResultText({ status: "waitlisted", waitlistPosition: 3, waitingTeamId: reds }, me, session),
      "No place in Reds right now. You're number 3 on the waitlist, and you move in automatically if a place opens there.");
    t.equal(sessions.sessionResultText({ status: "waitlisted", waitlistPosition: 1, waitingTeamId: white }, child, session),
      "No place in Black / White right now. Lee Example is number 1 on the waitlist, and moves in automatically if a place opens there.");
    // Without a team, or without the session, the sentence is the one it was.
    t.equal(sessions.sessionResultText({ status: "waitlisted", waitlistPosition: 3 }, me, session),
      "The session is full. You're number 3 on the waitlist, and you move in automatically if a place opens.");
    t.equal(sessions.sessionResultText({ status: "waitlisted", waitlistPosition: 3, waitingTeamId: reds }, me),
      "The session is full. You're number 3 on the waitlist, and you move in automatically if a place opens.");
  });

  t.test("what the database answers about a wait for a team is read, and refused when it cannot be so", () => {
    const reds = "99999999-9999-4999-8999-999999999999";
    const waiter = signUp(me, { status: "waitlisted", waitlist_position: 2, waiting_team_id: reds });
    const clean = sessions.sessionCleanDetail(detail({ my_sign_ups: [waiter],
      waitlist: [{ display_name: "Lee Example", team_id: reds }, { display_name: "Kim Example", team_id: null }, { display_name: "Pat Example" }] }));
    t.equal(clean.signUps[0].waiting_team_id, reds);
    t.equal(clean.signUps[0].team_id, null);
    t.equal(JSON.stringify(clean.waitlist),
      JSON.stringify([{ display_name: "Lee Example", team_id: reds }, { display_name: "Kim Example" }, { display_name: "Pat Example" }]));
    // A database from before the migration says nothing about it, and null is no team: read as a wait for the session.
    const has = (value) => Object.prototype.hasOwnProperty.call(value, "waiting_team_id");
    t.equal(has(sessions.sessionCleanDetail(detail({ my_sign_ups: [signUp(me, { status: "waitlisted", waitlist_position: 2 })] })).signUps[0]), false);
    t.equal(has(sessions.sessionCleanDetail(detail({ my_sign_ups: [signUp(me, { waiting_team_id: null })] })).signUps[0]), false);
    // Refused: a seat with a team that is waited for; a team that is not an id; a waiter on the page with such a team.
    t.equal(sessions.sessionCleanDetail(detail({ my_sign_ups: [signUp(me, { waiting_team_id: reds })] })), null);
    t.equal(sessions.sessionCleanDetail(detail({ my_sign_ups: [{ ...waiter, waiting_team_id: "reds" }] })), null);
    t.equal(sessions.sessionCleanDetail(detail({ waitlist: [{ display_name: "Lee Example", team_id: "reds" }] })), null);
    // The roster of those who run the session.
    const row = (values) => ({ player_id: me.id, display_name: "Sam Example", jersey_number: null, positions: [], participation: "player",
      status: "waitlisted", attendance: "unknown", late_cancel: false, registered_at: "2026-12-01T18:00:00+00:00", billable: true,
      team_id: null, ...values });
    const staff = (roster) => sessions.sessionCleanDetail(detail({ viewer: { signed_in: true, can_check_in: true, is_admin: true }, roster }));
    t.equal(staff([row({ waiting_team_id: reds })]).roster[0].waiting_team_id, reds);
    t.equal(has(staff([row({})]).roster[0]), false);
    t.equal(staff([row({ status: "registered", waiting_team_id: reds })]), null, "only a waiter waits for a team");
    t.equal(staff([row({ waiting_team_id: 5 })]), null);
  });
}
