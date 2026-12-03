// Linking to a league player: what the app accepts from the site's league file and from the
// database, and what it sends. Invented teams, players and ids. Shared by the browser page and the
// command line. No network or database call is made.
export function leagueLogicTests(league, t) {
  const me = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const other = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const photo = (player, extension = "jpg") => `https://nccsf.org/en/img/player/photo/${Math.floor(player / 100)}/thumb-${player}.${extension}`;
  const player = (id, name, extension = "jpg") => ({ id: String(id), name, photo: photo(id, extension) });
  const file = (values = {}) => ({ schemaVersion: 1, leagueId: 36, updatedAt: "2026-12-03T05:00:00+00:00",
    source: "https://nccsf.org/en/league/team?a=teams&lid=36",
    teams: [{ id: 702, name: "Invented United", updatedAt: "2026-12-03T05:00:00+00:00",
      players: [player(4401, "Robin Example", "jpeg"), player(7, "Alex Example", "png")] },
    { id: 701, name: "Invented Rovers", updatedAt: "2026-12-02T05:00:00+00:00",
      players: [player(12301, "Kim Example"), player(12345, "Sam Example")] }], ...values });
  const changed = (edit) => { const copy = JSON.parse(JSON.stringify(file())); edit(copy); return copy; };

  t.test("[league] a league player's reference is nccsf: and the league's id, and nothing else", () => {
    for (const ref of ["nccsf:1", "nccsf:1122", "nccsf:999999999"]) t.equal(league.leagueRef(ref), ref);
    for (const bad of [null, undefined, 1122, "", "1122", "nccsf:", "nccsf:0", "nccsf:01", "nccsf:1234567890", "NCCSF:1122",
      "swpl:1122", " nccsf:1122", "nccsf:1122 ", "nccsf:11a", { toString: () => "nccsf:1122" }]) {
      t.equal(league.leagueRef(bad), null, String(bad));
    }
  });

  t.test("[league] the site's league file becomes teams in name order, each player with a reference and a photo", () => {
    const lists = league.leagueCleanLists(file());
    t.equal(lists.updatedAt, "2026-12-03T05:00:00+00:00");
    t.equal(lists.teams.map((team) => `${team.id}:${team.name}:${team.players.length}`).join("|"),
      "701:Invented Rovers:2|702:Invented United:2");
    t.equal(JSON.stringify(lists.teams[0].players[1]),
      JSON.stringify({ ref: "nccsf:12345", name: "Sam Example", photo: photo(12345), extension: "jpg" }));
    t.equal(lists.teams[1].players.map((entry) => `${entry.ref}/${entry.extension}`).join(), "nccsf:4401/jpeg,nccsf:7/png");
    t.equal(Object.keys(lists.teams[0]).join(), "id,name,players", "nothing else of a team is kept");
  });

  t.test("[league] an empty league file is an empty list, not a broken one", () => {
    t.equal(JSON.stringify(league.leagueCleanLists({ schemaVersion: 1, leagueId: 36, updatedAt: null, source: "x", teams: [] })),
      JSON.stringify({ updatedAt: null, teams: [] }));
    t.equal(league.leagueCleanLists(changed((copy) => { copy.updatedAt = null; })), null, "players with no date");
  });

  t.test("[league] a file that is not exactly a league file is refused whole", () => {
    const first = (copy) => copy.teams[0].players[0];
    const cases = {
      "not an object": () => [], "no teams": (copy) => { delete copy.teams; }, "another version": (copy) => { copy.schemaVersion = 2; },
      "a date that is none": (copy) => { copy.updatedAt = "yesterday"; }, "a team twice": (copy) => { copy.teams[1].id = 702; },
      "a team id as text": (copy) => { copy.teams[0].id = "702"; }, "a team with no name": (copy) => { copy.teams[0].name = " "; },
      "a team with nobody": (copy) => { copy.teams[0].players = []; }, "a player twice": (copy) => { copy.teams[1].players[0].id = "4401"; copy.teams[1].players[0].photo = photo(4401, "jpeg"); },
      "an id as a number": (copy) => { first(copy).id = 4401; }, "an id that starts with 0": (copy) => { first(copy).id = "04401"; },
      "a name of two lines": (copy) => { first(copy).name = "Robin\nExample"; }, "no name": (copy) => { first(copy).name = ""; },
      "a name of 81 characters": (copy) => { first(copy).name = "x".repeat(81); },
      "another player's photo": (copy) => { first(copy).photo = photo(4402, "jpeg"); },
      "a photo in the wrong folder": (copy) => { first(copy).photo = "https://nccsf.org/en/img/player/photo/45/thumb-4401.jpeg"; },
      "a photo on another site": (copy) => { first(copy).photo = "https://photos.example.invalid/en/img/player/photo/44/thumb-4401.jpeg"; },
      "a full-size photo": (copy) => { first(copy).photo = "https://nccsf.org/en/img/player/photo/44/4401_AbCdEf.jpeg"; },
      "a photo address with a script": (copy) => { first(copy).photo = "javascript:alert(1)"; },
      "no photo": (copy) => { delete first(copy).photo; },
    };
    for (const [label, edit] of Object.entries(cases)) {
      const value = label === "not an object" ? [] : changed(edit);
      t.equal(league.leagueCleanLists(value), null, label);
    }
    t.equal(league.leagueCleanLists(changed((copy) => { copy.teams = Array.from({ length: 61 }, (_, index) => ({ id: index + 1,
      name: `Invented Team ${index + 1}`, players: [player(1000 + index, "Sam Example")] })); })), null, "more teams than a league has");
    t.assert(league.leagueCleanLists(file()) !== null, "the unchanged file is accepted");
  });

  t.test("[league] what the database says about links: one's own, the taken ones, and for an admin who holds each", () => {
    const member = league.leagueCleanLinks({ mine: { player_id: me.toUpperCase(), league_ref: "nccsf:12345", photo_url: photo(12345) },
      taken: ["nccsf:12345", "nccsf:7"], links: null });
    t.equal(JSON.stringify(member), JSON.stringify({ mine: { playerId: me, ref: "nccsf:12345", photo: photo(12345) },
      taken: ["nccsf:12345", "nccsf:7"], links: null }));
    const unlinked = league.leagueCleanLinks({ mine: { player_id: me, league_ref: null, photo_url: null }, taken: [], links: null });
    t.equal(JSON.stringify(unlinked.mine), JSON.stringify({ playerId: me, ref: null, photo: null }));
    t.equal(league.leagueCleanLinks({ mine: null, taken: [], links: null }).mine, null, "an account with no identity");
    const admin = league.leagueCleanLinks({ mine: null, taken: ["nccsf:7"],
      links: [{ player_id: other, display_name: "Alex Example", league_ref: "nccsf:7" }] });
    t.equal(JSON.stringify(admin.links), JSON.stringify([{ playerId: other, name: "Alex Example", ref: "nccsf:7" }]));
    // A photo that is not one of the league's is not shown; the link itself stands.
    t.equal(league.leagueCleanLinks({ mine: { player_id: me, league_ref: "nccsf:7", photo_url: "https://photos.example.invalid/me.jpg" },
      taken: ["nccsf:7"], links: null }).mine.photo, null);
    for (const [label, value] of Object.entries({
      "not an object": null, "no taken list": { mine: null, links: null },
      "a taken reference that is none": { mine: null, taken: ["nccsf:0"], links: null },
      "an identity that is no id": { mine: { player_id: "me", league_ref: null, photo_url: null }, taken: [], links: null },
      "a link that is no reference": { mine: { player_id: me, league_ref: "league:1", photo_url: null }, taken: [], links: null },
      "links that are no list": { mine: null, taken: [], links: {} },
      "a holder twice": { mine: null, taken: [], links: [{ player_id: other, display_name: "A", league_ref: "nccsf:7" },
        { player_id: other, display_name: "A", league_ref: "nccsf:8" }] },
      "a holder with no name": { mine: null, taken: [], links: [{ player_id: other, league_ref: "nccsf:7" }] },
    })) t.equal(league.leagueCleanLinks(value), null, label);
  });

  // A double of the Supabase client: records each call and answers with what the test gives it.
  function client(answers) {
    const calls = [];
    return { calls, rpc(name, parameters) {
      calls.push([name, parameters]);
      const answer = answers.shift();
      return typeof answer === "function" ? answer() : Promise.resolve(answer);
    } };
  }
  const refused = async (work) => { try { await work(); return "no error"; } catch (error) { return error.code; } };
  const service = (answers, values = {}) => {
    const double = client(answers);
    return { double, league: league.createLeagueService({ client: double, fetcher: async () => ({ ok: true, json: async () => file() }),
      url: "../data/nccsf-league.json", ...values }) };
  };

  t.testAsync("[league] the lists are fetched from the site, fresh, and a file that is not one is a failed load", async (a) => {
    const asked = [];
    const made = league.createLeagueService({ client: client([]), url: "../data/nccsf-league.json",
      fetcher: async (url, init) => { asked.push([url, init.cache]); return { ok: true, json: async () => file() }; } });
    a.equal((await made.lists()).teams.length, 2);
    a.equal(JSON.stringify(asked), JSON.stringify([["../data/nccsf-league.json", "no-cache"]]));
    for (const fetcher of [async () => { throw new Error("offline"); }, async () => ({ ok: false, json: async () => file() }),
      async () => ({ ok: true, json: async () => { throw new Error("not JSON"); } }), async () => ({ ok: true, json: async () => ({ teams: "x" }) })]) {
      const broken = league.createLeagueService({ client: client([]), url: "x", fetcher });
      a.equal(await refused(() => broken.lists()), "load_failed");
    }
    const gone = league.createLeagueService({ client: client([]), url: "x", isCurrent: () => false,
      fetcher: async () => ({ ok: true, json: async () => file() }) });
    a.equal(await refused(() => gone.lists()), "stale_request", "a page that is no longer shown asks for nothing");
  });

  t.testAsync("[league] links are read with one call that takes no argument", async (a) => {
    const { double, league: made } = service([{ data: { mine: null, taken: ["nccsf:7"], links: null }, error: null }]);
    a.equal(JSON.stringify(await made.links()), JSON.stringify({ mine: null, taken: ["nccsf:7"], links: null }));
    a.equal(JSON.stringify(double.calls), JSON.stringify([["league_links", {}]]));
    a.equal(await refused(() => service([{ data: null, error: { code: "42501", message: "authentication_required" } }]).league.links()), "access_denied");
    a.equal(await refused(() => service([{ data: { taken: "x" }, error: null }]).league.links()), "load_failed");
    a.equal(await refused(() => service([() => Promise.reject(new Error("offline"))]).league.links()), "load_failed");
  });

  t.testAsync("[league] linking sends the reference and the photo's kind, and answers with the link", async (a) => {
    const { double, league: made } = service([{ data: { player_id: me, league_ref: "nccsf:12345", photo_url: photo(12345) }, error: null }]);
    a.equal(JSON.stringify(await made.link("nccsf:12345", "jpg")), JSON.stringify({ playerId: me, ref: "nccsf:12345", photo: photo(12345) }));
    a.equal(JSON.stringify(double.calls), JSON.stringify([["link_league_player", { p_ref: "nccsf:12345", p_extension: "jpg" }]]));
    const plain = service([{ data: { player_id: me, league_ref: "nccsf:7", photo_url: null }, error: null }]);
    a.equal((await plain.league.link("nccsf:7", null)).photo, null, "a link without a photo");
    a.equal(JSON.stringify(plain.double.calls[0][1]), JSON.stringify({ p_ref: "nccsf:7", p_extension: null }));
  });

  t.testAsync("[league] what cannot be a league player or a photo's kind is never sent", async (a) => {
    for (const [ref, extension] of [["nccsf:0", "jpg"], ["swpl:5", "jpg"], [null, "jpg"], ["nccsf:7", "gif"], ["nccsf:7", undefined], ["nccsf:7", "JPG"]]) {
      const { double, league: made } = service([]);
      a.equal(await refused(() => made.link(ref, extension)), "invalid_player", `${ref} ${extension}`);
      a.equal(double.calls.length, 0);
    }
    const { double, league: made } = service([]);
    a.equal(await refused(() => made.unlink("not an id")), "invalid_player");
    a.equal(double.calls.length, 0);
  });

  t.testAsync("[league] the database's refusals are named: taken, no identity yet, not signed in", async (a) => {
    const answer = (code, message) => [{ data: null, error: { code, message } }];
    a.equal(await refused(() => service(answer("P0001", "league_player_taken")).league.link("nccsf:7", "jpg")), "taken");
    a.equal(await refused(() => service(answer("P0001", "identity_required")).league.link("nccsf:7", "jpg")), "no_identity");
    a.equal(await refused(() => service(answer("42501", "authentication_required")).league.link("nccsf:7", "jpg")), "access_denied");
    a.equal(await refused(() => service(answer("22023", "league_player_invalid")).league.link("nccsf:7", "jpg")), "invalid_player");
    a.equal(await refused(() => service(answer("42501", "player_league_link_forbidden")).league.unlink(other)), "access_denied");
    a.equal(await refused(() => service(answer("P0001", "something else")).league.link("nccsf:7", "jpg")), "unconfirmed");
  });

  t.testAsync("[league] an answer that does not confirm the change leaves it unconfirmed", async (a) => {
    const wrongPlayer = [{ data: { player_id: me, league_ref: "nccsf:8", photo_url: null }, error: null }];
    a.equal(await refused(() => service(wrongPlayer).league.link("nccsf:7", "jpg")), "unconfirmed");
    a.equal(await refused(() => service([{ data: null, error: null }]).league.link("nccsf:7", "jpg")), "unconfirmed");
    a.equal(await refused(() => service([() => Promise.reject(new Error("lost"))]).league.link("nccsf:7", "jpg")), "unconfirmed");
    const stillLinked = [{ data: { player_id: me, league_ref: "nccsf:7", photo_url: null }, error: null }];
    a.equal(await refused(() => service(stillLinked).league.unlink()), "unconfirmed");
  });

  t.testAsync("[league] removing a link: one's own with no argument, and a named player's for an admin", async (a) => {
    const done = { data: { player_id: me, league_ref: null, photo_url: null }, error: null };
    const own = service([done]);
    a.equal(JSON.stringify(await own.league.unlink()), JSON.stringify({ playerId: me, ref: null, photo: null }));
    a.equal(JSON.stringify(own.double.calls), JSON.stringify([["unlink_league_player", { p_player: null }]]));
    const named = service([{ data: { player_id: other, league_ref: null, photo_url: null }, error: null }]);
    a.equal((await named.league.unlink(other.toUpperCase())).playerId, other);
    a.equal(JSON.stringify(named.double.calls), JSON.stringify([["unlink_league_player", { p_player: other }]]));
  });

  t.testAsync("[league] one change at a time, and a page that is no longer shown changes nothing", async (a) => {
    let release;
    const waiting = new Promise((resolve) => { release = resolve; });
    const { double, league: made } = service([() => waiting, { data: { player_id: me, league_ref: null, photo_url: null }, error: null }]);
    const first = made.link("nccsf:7", "jpg");
    a.equal(await refused(() => made.unlink()), "busy");
    a.equal(double.calls.length, 1);
    release({ data: { player_id: me, league_ref: "nccsf:7", photo_url: null }, error: null });
    a.equal((await first).ref, "nccsf:7");
    a.equal((await made.unlink()).ref, null, "the next change goes through");
    const gone = service([], { isCurrent: () => false });
    a.equal(await refused(() => gone.league.link("nccsf:7", "jpg")), "stale_request");
    a.equal(gone.double.calls.length, 0);
    let shown = true;
    const leaving = service([() => { shown = false; return Promise.resolve({ data: { player_id: me, league_ref: "nccsf:7", photo_url: null }, error: null }); }],
      { isCurrent: () => shown });
    a.equal(await refused(() => leaving.league.link("nccsf:7", "jpg")), "unconfirmed", "sent, and the page left before the answer");
  });
}
