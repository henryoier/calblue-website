// Runs after the app's own modules (app/js/sessions.js, fees.js, pickup.js, device.js, admins.js, drafts.js, league.js,
// presets.js, photographers.js, gallery.js), with:
//   SAMPLES     what the real database answered for each call, by name
//   FACTS       the ids and dates the calls used
//   SIGNATURES  the parameter names of each database function, read from the database
// Each answer goes through the real service the screens use. The services refuse any answer that
// is not exactly as they expect, so "accepted" here means a screen would show it.
const results = [];
let current = null;

function answering(functions = {}, tables = {}) {
  // A table's answer may depend on what was asked of it: then it is a function of the steps of the query.
  const answer = (data) => {
    const steps = [];
    const builder = { then(resolve, reject) {
      return Promise.resolve({ data: typeof data === "function" ? data(steps) : data, error: null }).then(resolve, reject);
    } };
    for (const step of ["abortSignal", "select", "is", "in", "not", "ilike", "order", "limit", "insert", "single", "contains", "containedBy",
      "eq", "update"]) builder[step] = (...args) => { steps.push([step, ...args]); return builder; };
    return builder;
  };
  const own = (source, name) => Object.prototype.hasOwnProperty.call(source, name);
  return {
    rpc(name, parameters) {
      if (!own(functions, name)) throw new Error(`unexpected function ${name}`);
      // The API finds a function by its name and parameter names: they must match exactly.
      const sent = Object.keys(parameters || {}).sort().join(", ");
      const takes = own(SIGNATURES, name) ? [...SIGNATURES[name]].sort().join(", ") : null;
      if (sent !== takes) current.problems.push(`calls ${name}(${sent}) but the database function takes (${takes})`);
      return answer(functions[name]);
    },
    from(name) { if (!own(tables, name)) throw new Error(`unexpected table ${name}`); return answer(tables[name]); },
  };
}

async function accepted(sample, run, facts = {}) {
  const record = { sample, problems: [] };
  results.push(record);
  current = record;
  if (!Object.prototype.hasOwnProperty.call(SAMPLES, sample)) {
    record.problems.push("the database returned nothing for this call");
    return;
  }
  let value;
  try { value = await run(SAMPLES[sample]); } catch (error) {
    record.problems.push(`the screen code refused the answer (${error && error.code ? error.code : String(error)})`);
    return;
  }
  for (const [label, holds] of Object.entries(facts)) {
    let ok = false;
    try { ok = holds(value) === true; } catch { ok = false; }
    if (!ok) record.problems.push(`read wrongly: ${label}`);
  }
}

const sessions = (name, data) => createSessionService({ client: answering({ [name]: data }) });
// The same service on the phone that added names: it sends that phone's secret.
const phoneDevice = { get: () => FACTS.phone, ensure: () => FACTS.phone };
const onPhone = (name, data) => createSessionService({ client: answering({ [name]: data }), device: phoneDevice });
const { open, played, cancelled, sam, pat, lee, guest, from, to, teams, black, white, name_1, name_2, kim } = FACTS;

(async () => {
  await accepted("list.signed_out", (data) => sessions("list_sessions", data).list(), {
    "signed out": (list) => list.signedIn === false && list.players.length === 0,
    "the open pickup first, then the game": (list) => list.sessions.length === 2 && list.sessions[0].id === open
      && list.sessions[1].id === teams && list.sessions[1].game_type === "friendly",
    "the fee from the fee list": (list) => list.sessions[0].fee === 5,
    "two places, none taken": (list) => list.sessions[0].capacity === 2 && list.sessions[0].places_taken === 0,
  });
  await accepted("detail.signed_out", (data) => sessions("session_detail", data).detail(open), {
    "the open list, empty, and no roster for a signed-out visitor": (detail) => detail.attendees.length === 0
      && detail.waitlist.length === 0 && detail.roster === null,
    "the organiser's notes for everyone": (detail) => detail.session.notes === "Bring both shirts",
    "signed out": (detail) => detail.viewer.signedIn === false && detail.viewer.canCheckIn === false,
  });
  await accepted("sign_up.place", (data) => sessions("sign_up_for_session", data).signUp(open, sam), {
    "a place": (result) => result.status === "registered" && result.waitlistPosition === null,
  });
  await accepted("sign_up.repeat", (data) => sessions("sign_up_for_session", data).signUp(open, sam), {
    "the same place": (result) => result.status === "registered" && result.waitlistPosition === null,
  });
  await accepted("sign_up.parent", (data) => sessions("sign_up_for_session", data).signUp(open, pat), {
    "the last place": (result) => result.status === "registered",
  });
  await accepted("sign_up.waitlist", (data) => sessions("sign_up_for_session", data).signUp(open, lee), {
    "first on the waitlist": (result) => result.status === "waitlisted" && result.waitlistPosition === 1,
  });
  await accepted("list.member", (data) => sessions("list_sessions", data).list(), {
    "signed in with two players": (list) => list.signedIn === true && list.players.length === 2,
    "full with one waiting": (list) => list.sessions[0].places_taken === 2 && list.sessions[0].waiting === 1,
  });
  await accepted("detail.parent", (data) => sessions("session_detail", data).detail(open), {
    "the parent has a place and the child is first in the queue": (detail) => detail.signUps.length === 2 && detail.players.length === 2,
    "the names for a parent who is not verified": (detail) => detail.attendees.length === 2,
  });
  await accepted("detail.names", (data) => sessions("session_detail", data).detail(open), {
    "the names for a member": (detail) => detail.attendees.length === 2 && detail.waitlist.length === 1,
    "no check-in roster for a member": (detail) => detail.roster === null && detail.viewer.canCheckIn === false,
    // Migration 0010: a member's own picture and Chinese name are on the list; the others have neither.
    "a member's own picture and Chinese name on the list": (detail) => detail.attendees.filter((entry) => entry.display_name === "Pat Example"
      && entry.photo_url === FACTS.picture && entry.chinese_name === "帕特").length === 1
      && detail.attendees.filter((entry) => "photo_url" in entry || "chinese_name" in entry).length === 1
      && detail.waitlist.every((entry) => !("photo_url" in entry) && !("chinese_name" in entry)),
  });
  await accepted("detail.no_names", (data) => sessions("session_detail", data).detail(open), {
    "the names for a member who is not verified": (detail) => detail.attendees.length === 2 && detail.roster === null,
  });
  await accepted("cancel", (data) => sessions("leave_session", data).cancel(open, sam, { reason: "Travel" }), {
    "cancelled in time": (result) => result.status === "cancelled" && result.lateCancel === false,
  });
  await accepted("leave.self", (data) => sessions("session_detail", data).detail(open), {
    "my current leave": (d) => d.canViewLeaveReasons && d.leaves.length === 1 && d.leaves[0].player_id === sam
      && d.leaves[0].reason === "Travel" && d.signUps.length === 0,
  });
  await accepted("leave.member", (data) => sessions("session_detail", data).detail(open), {
    "the promoted player and a readable reason without an id": (d) => d.canViewLeaveReasons && d.leaves[0].player_id === null
      && d.leaves[0].reason === "Travel" && d.attendees.length === 2 && d.waitlist.length === 0,
  });
  for (const sample of ["leave.outsider", "leave.public"]) {
    await accepted(sample, (data) => sessions("session_detail", data).detail(open), {
      "no reason or metadata even before decoding": (d) => !d.canViewLeaveReasons && d.leaves.length === 1
        && ["reason", "cancelled_at", "player_id", "team_name"].every((key) => SAMPLES[sample].leaves[0][key] === null),
    });
  }
  await accepted("detail.cancelled", (data) => sessions("session_detail", data).detail(cancelled), {
    "a cancelled session": (detail) => detail.session.status === "cancelled",
  });
  await accepted("detail.staff", (data) => sessions("session_detail", data).detail(played), {
    "the roster for an admin": (detail) => detail.viewer.canCheckIn === true && detail.viewer.isAdmin === true
      && detail.roster.length === 3,
  });
  await accepted("mark", (data) => sessions("mark_session_attendance", data).mark(played, [sam, lee], "present"), {
    "two present, one not marked": (counts) => counts.present === 2 && counts.unmarked === 1 && counts.signed_up === 3,
  });
  await accepted("walk_in", (data) => sessions("add_session_player", data).addPlayer(played, guest, { present: true }), {
    "the guest has a place and is present": (counts) => counts.signed_up === 4 && counts.present === 3
      && counts.capacity === null && counts.teams.length === 0,
  });
  await accepted("detail.marked", (data) => sessions("session_detail", data).detail(played), {
    "the roster after check-in": (detail) => detail.roster.length === 4
      && detail.roster.filter((row) => row.attendance === "present").length === 3,
    "the guest cannot be billed": (detail) => detail.roster.some((row) => row.player_id === guest && row.billable === false),
  });
  await accepted("to_finish", (data) => sessions("list_sessions_to_finish", data).toFinish(), {
    "one session to finish, with its counts": (due) => due.sessions.length === 1 && due.sessions[0].id === played
      && due.sessions[0].counts.present === 3,
  });
  await accepted("preview", (data) => sessions("preview_session_charges", data).preview(played), {
    "four charges of the session's own fee": (preview) => preview.players === 4 && preview.total === 14 && preview.fee === 3.5,
    "can be finished": (preview) => preview.canFinish === true && preview.finished === false,
    // The list is the attendance: nobody marked Kim, so Kim played.
    "the unmarked player played and is charged": (preview) => preview.notCharged.length === 0
      && preview.charged.filter((line) => line.unmarked).length === 1 && preview.charged.find((line) => line.unmarked).player_id === kim,
    "the child is billed to the parent": (preview) => preview.charged.some((line) => line.player_id === lee
      && line.via_guardian === true && line.payer_name === "Pat Example" && line.billable === true),
    "the guest is billed to nobody": (preview) => preview.charged.some((line) => line.player_id === guest && line.billable === false),
  });
  await accepted("finish", (data) => sessions("finalise_session", data).finish(played, 4, 14), {
    "written once": (done) => done.alreadyFinished === false && done.players === 4 && done.total === 14,
  });
  await accepted("finish.again", (data) => sessions("finalise_session", data).finish(played, 4, 14), {
    "nothing written twice": (done) => done.alreadyFinished === true && done.players === 4 && done.total === 14,
  });
  await accepted("preview.finished", (data) => sessions("preview_session_charges", data).preview(played), {
    "what was charged": (preview) => preview.finished === true && preview.players === 4 && preview.total === 14,
    "nobody is unmarked once finished": (preview) => preview.notCharged.length === 0
      && preview.charged.every((line) => line.unmarked === false),
  });
  await accepted("detail.finished", (data) => sessions("session_detail", data).detail(played), {
    "a finished session": (detail) => detail.session.status === "locked" && detail.roster.length === 4,
    "the unmarked player is recorded as present": (detail) => detail.roster.filter((row) => row.attendance === "present").length === 4,
  });
  await accepted("report", (data) => sessions("attendance_report", data).report(from, to), {
    "the open, the finished and the game session, not the cancelled one": (report) => report.sessions.length === 3,
    "training attendance per player": (report) => report.players.filter((player) => player.training === 1).length === 4,
    "who played, by the rule": (report) => report.sessions.find((session) => session.id === played).played === 4
      && report.sessions.filter((session) => !session.started).every((session) => session.played === 0),
    "who has no account": (report) => report.players.filter((player) => !player.has_account).length === 1,
    // Migration 0014: every row says how many sessions were played in another club's team. Here, none.
    "nobody played in another club's team": (report) => report.players.every((player) => player.outside === 0)
      && report.sessions.every((session) => session.outside === 0),
  });
  await accepted("managed", async (data) => {
    const service = createPickupService({ sessions: true,
      client: answering({ pickup_game_options: SAMPLES.options, list_managed_sessions: data }) });
    await service.options();
    return service.list();
  }, {
    "four sessions with their types and teams": (page) => page.rows.length === 4
      && page.rows.filter((row) => row.game_type === "training").length === 1
      && page.rows.filter((row) => row.game_type === "friendly" && row.teams.length === 2).length === 1,
    // Migration 0012: the organisers' list carries a session's opponent and address; the others have neither.
    "the game's opponent and address, and no other session's": (page) => page.rows.filter((row) => row.opponent === "Example FC"
      && row.address === "1 Example Road, Example City").length === 1
      && page.rows.filter((row) => row.opponent === null && row.address === null).length === 3,
    // Migration 0011: an organiser reads whose each team is.
    "the game's second team is another club's": (page) => page.rows.filter((row) => row.game_type === "friendly")
      .every((row) => row.teams.map((team) => team.outside).join() === "false,true"),
  });
  await accepted("fees", (data) => createFeeService({ client: answering({}, { fee_schedules: data }) }).list(), {
    "the pickup fee": (rows) => rows.length === 1 && rows[0].game_type === "pickup" && rows[0].amount === 5,
  });
  await accepted("fee.set", (data) => createFeeService({ client: answering({}, { fee_schedules: data }) })
    .set("training", "3.5", "2031-01-01"), {
    "the new training fee": (row) => row.amount === 3.5 && row.effective_from === "2031-01-01",
  });
  // The roster's search asks the players' table twice: by name, and by Chinese name.
  const lookedUp = (byName, byChinese) => createSessionPeopleService({ client: answering({}, {
    players: (steps) => (steps.some(([step, column]) => step === "ilike" && column === "chinese_name") ? SAMPLES[byChinese] : SAMPLES[byName]),
  }) });
  for (const name of ["people", "people.chinese"]) await accepted(name, () => lookedUp("people", "people.chinese").find("example"), {
    "six players found by name": (people) => people.length === 6,
    "the one who has a Chinese name carries it, the others carry none": (people) => people.filter((one) => one.chinese_name !== null).length === 1
      && people.find((one) => one.id === pat).chinese_name === FACTS.pat_chinese,
  });
  for (const name of ["people.one", "people.one.chinese"]) await accepted(name, () => lookedUp("people.one", "people.one.chinese").find(FACTS.pat_chinese[0]), {
    "one player, found by one character of the Chinese name alone": (people) => people.length === 1 && people[0].id === pat
      && people[0].display_name === "Pat Example" && people[0].chinese_name === FACTS.pat_chinese,
  });
  await accepted("guest", (data) => createSessionPeopleService({ client: answering({}, { players: data }) }).addGuest("Guest Two"), {
    "the guest as recorded": (person) => person.display_name === "Guest Two",
  });
  // A game with two teams of two, and names added from a phone with no account.
  await accepted("team.join", (data) => sessions("sign_up_for_session", data).signUp(teams, sam, { team: black }), {
    "a place in the chosen team": (result) => result.status === "registered" && result.teamId === black,
  });
  for (const sample of ["name.add", "name.again"]) {
    await accepted(sample, (data) => onPhone("sign_up_by_name", data).signUpByName(teams, { player: name_1, team: white }), {
      "the name has a place in the other club's team": (result) => result.status === "registered" && result.teamId === white
        && result.playerId === name_1,
    });
  }
  await accepted("name.second", (data) => onPhone("sign_up_by_name", data).signUpByName(teams, { player: name_2 }), {
    "with no team named, the other club's team, never the club's own": (result) => result.status === "registered" && result.teamId === white,
  });
  await accepted("team.detail", (data) => onPhone("session_detail", data).detail(teams), {
    "a game with two teams": (detail) => detail.session.game_type === "friendly" && detail.session.teams.length === 2
      && detail.session.teams[0].taken === 1 && detail.session.teams[1].taken === 2 && detail.session.capacity === 4,
    // Migration 0012: everyone who reads a session reads its opponent and its address.
    "the game's opponent and address": (detail) => detail.session.opponent === "Example FC" && detail.session.address === "1 Example Road, Example City",
    // Migration 0011: everyone who reads a session reads whose each team is.
    "the second team is another club's": (detail) => detail.session.teams.map((team) => team.outside).join() === "false,true",
    "the phone's two names, and their sign-ups": (detail) => detail.players.length === 2
      && detail.players.every((player) => player.by_name && player.can_sign_up && !player.is_self)
      && detail.signUps.length === 2 && detail.signUps.every((signUp) => signUp.team_id !== null),
    "the names by team, for a signed-out visitor": (detail) => detail.viewer.signedIn === false && detail.roster === null
      && detail.attendees.length === 3 && detail.attendees.filter((entry) => entry.team_id === white).length === 2,
  });
  await accepted("team.list", (data) => onPhone("list_sessions", data).list(), {
    "the phone's names in the list": (list) => list.players.length === 2 && list.signedIn === false,
    "the game with its teams": (list) => list.sessions.some((session) => session.id === teams && session.teams.length === 2
      && session.my_sign_ups.length === 2),
  });
  await accepted("name.cancel", (data) => onPhone("leave_session", data).cancelByName(teams, name_2, { reason: "Family" }), {
    "the name is off the list": (result) => result.status === "cancelled" && result.teamId === null,
  });
  await accepted("leave.phone", (data) => onPhone("session_detail", data).detail(teams), {
    "the original phone sees the text and previous team": (d) => d.canViewLeaveReasons && !d.viewer.signedIn
      && d.leaves[0].player_id === name_2 && d.leaves[0].reason === "Family" && !!d.leaves[0].team_name,
  });
  await accepted("team.move", (data) => sessions("move_session_player", data).move(teams, sam, white), {
    "the player is in the other team": (counts) => counts.teams[0].taken === 0 && counts.teams[1].taken === 2 && counts.capacity === 4,
  });
  await accepted("team.add", (data) => sessions("add_session_player", data).addPlayer(teams, kim, { team: black }), {
    "added to a team, not marked present": (counts) => counts.signed_up === 3 && counts.present === 0 && counts.teams[0].taken === 1
      && counts.teams[1].taken === 2,
  });
  await accepted("team.roster", (data) => sessions("session_detail", data).detail(teams), {
    "staff can read current leave and the previous team": (d) => d.canViewLeaveReasons && d.viewer.canCheckIn
      && d.leaves[0].player_id === name_2 && d.leaves[0].reason === "Family" && !!d.leaves[0].team_name,
    "the roster with each player's team": (detail) => detail.roster.filter((row) => row.status === "registered").length === 3
      && detail.roster.filter((row) => row.team_id === white).length === 2,
    "the name with no account cannot be billed": (detail) => detail.roster.some((row) => row.player_id === name_1 && !row.billable),
  });
  // The Admins page asks several things of two tables. Each answer below is the database's own answer to that
  // question: accounts found by name or email, accounts read by id, players found by name, players read by account.
  const asked = (steps, step, column) => steps.some(([name, at]) => name === step && at === column);
  const accounts = ({ profiles, byId, players, chinese, names }) => createAdminService({ client: answering({}, {
    profiles: (steps) => (asked(steps, "in", "id") ? byId : profiles),
    players: (steps) => (asked(steps, "ilike", "display_name") ? players : asked(steps, "ilike", "chinese_name") ? chinese : names),
  }) });
  const sample = (name) => SAMPLES[name];
  // One reading of the page uses several answers; it is run once for each, so that each is marked as read.
  const listed = () => accounts({ profiles: sample("admins.list"), names: sample("admins.list.names") }).list();
  for (const name of ["admins.list", "admins.list.names"]) await accepted(name, listed, {
    "the one admin": (list) => list.length === 1 && list[0].id === FACTS.admin_account && list[0].admin === true,
    "shown by the name of their player": (list) => list[0].player === "Admin Example" && list[0].display_name === "",
  });
  const byEmail = () => accounts({ profiles: sample("admins.find"), players: sample("admins.find.players"),
    chinese: sample("admins.find.chinese"), names: sample("admins.find.names") }).find("contract-3");
  for (const name of ["admins.find", "admins.find.players", "admins.find.chinese", "admins.find.names"]) await accepted(name, byEmail, {
    "six accounts found by email": (list) => list.length === 6 && list.every((account) => account.email.includes("contract-3")),
    "the four that have a player carry its name": (list) => list.map((account) => account.player).filter(Boolean).sort().join()
      === "Admin Example,Kim Example,Pat Example,Sam Example",
    "the one whose player has a Chinese name carries it": (list) => list.filter((account) => account.alias).length === 1
      && list.find((account) => account.id === FACTS.pat_account).alias === FACTS.pat_chinese,
  });
  const byName = () => accounts({ profiles: sample("admins.name.profiles"), players: sample("admins.name.players"),
    chinese: sample("admins.name.chinese"), byId: sample("admins.name.account"), names: sample("admins.name.names") }).find("sam ex");
  for (const name of ["admins.name.profiles", "admins.name.players", "admins.name.chinese", "admins.name.account", "admins.name.names"]) await accepted(name, byName, {
    "one account, found by its player's name alone": (list) => list.length === 1 && list[0].id === FACTS.sam_account
      && list[0].display_name === "" && !list[0].email.includes("sam") && list[0].player === "Sam Example" && list[0].alias === "",
  });
  const byCharacter = () => accounts({ profiles: sample("admins.one.profiles"), players: sample("admins.one.players"),
    chinese: sample("admins.one.chinese"), byId: sample("admins.one.account"), names: sample("admins.one.names") }).find(FACTS.pat_chinese[0]);
  for (const name of ["admins.one.profiles", "admins.one.players", "admins.one.chinese", "admins.one.account", "admins.one.names"]) await accepted(name, byCharacter, {
    "one account, found by one character of its player's Chinese name alone": (list) => list.length === 1 && list[0].id === FACTS.pat_account
      && list[0].player === "Pat Example" && list[0].alias === FACTS.pat_chinese,
  });
  await accepted("admins.set", (data) => accounts({ profiles: data }).setAdmin(FACTS.sam_account, true, { roles: [], self: FACTS.admin_account }), {
    "the account is now an admin": (account) => account.id === FACTS.sam_account && account.admin === true,
  });
  // Drafts from the schedule. The draft the app builds for a league fixture is, key for key, the
  // one the database was sent; the database's answer to it is accepted; and once the draft exists
  // the fixture is no longer suggested.
  const canonical = (value) => JSON.stringify(value, (_key, item) => (item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map((name) => [name, item[name]])) : item));
  // A league player as a template (migrations 0007 and 0015): the app's league service reads each answer.
  const leagues = (name, data) => createLeagueService({ client: answering({ [name]: data }), url: "",
    fetcher: async () => { throw new Error("the contract never fetches the league's lists"); } });
  const leaguePhoto = "https://nccsf.org/en/img/player/photo/123/thumb-12345.jpg";
  await accepted("league.link", (data) => leagues("link_league_player", data).link("nccsf:12345", "jpg"), {
    "the identity carries the league player, with the league's photo of that player": (link) => link.playerId === sam
      && link.ref === "nccsf:12345" && link.photo === leaguePhoto,
  });
  await accepted("league.link.second", (data) => leagues("link_league_player", data).link("nccsf:12345", "jpg"), {
    "a second account picks the same league player and is not refused": (link) => link.playerId === kim
      && link.ref === "nccsf:12345" && link.photo === leaguePhoto,
  });
  await accepted("league.detail", (data) => onPhone("session_detail", data).detail(teams), {
    "both players made from the one league record carry its photo on the list, and nobody else has one": (detail) => {
      const shown = detail.attendees.filter((entry) => entry.photo_url);
      return detail.attendees.length === 3 && shown.length === 2 && shown.every((entry) => entry.photo_url === leaguePhoto)
        && shown.map((entry) => entry.display_name).sort().join() === "Kim Example,Sam Example";
    },
  });
  // Presets (migration 0008): the app's preset service reads each answer, and makes a draft from the preset.
  const presetsFor = (name, data) => createPresetService({ client: answering({ [name]: data }) });
  await accepted("team.remove", (data) => sessions("cancel_session_sign_up", data).removePlayer(teams, kim), {
    "an admin removed a different player's place": (result) => result.playerId === kim && result.status === "cancelled",
  });
  await accepted("preset.none", (data) => presetsFor("list_session_presets", data).list(), {
    "no preset to begin with": (list) => list.length === 0,
  });
  await accepted("preset.save", (data) => presetsFor("save_session_preset", data).saveFrom(teams, "Thursday pickup"), {
    "the preset has the name and the two teams, each with a limit": (preset) => preset.name === "Thursday pickup"
      && preset.teams.map((team) => team.name).join() === "Black,White" && preset.teams.every((team) => team.capacity >= 2),
    // Migration 0012: a preset keeps the session's address, and a draft made from it starts with it.
    "the preset keeps the address": (preset) => preset.address === "1 Example Road, Example City"
      && presetDraft(preset, FACTS.now_ms).address === "1 Example Road, Example City",
    // Migration 0011: a preset keeps whose each team is, and a draft made from it starts that way.
    "the preset keeps whose each team is": (preset) => preset.teams.map((team) => team.outside).join() === "false,true"
      && presetDraft(preset, FACTS.now_ms).teams.map((team) => team.outside).join() === "false,true",
    "a draft made from it is for a day still to come, with the same teams": (preset) => {
      const draft = presetDraft(preset, FACTS.now_ms);
      return Boolean(draft) && Date.parse(draft.start_time) > FACTS.now_ms && draft.teams.length === 2
        && draft.teams.every((team) => team.id === null) && draft.game_type === preset.game_type;
    },
  });
  await accepted("preset.list", (data) => presetsFor("list_session_presets", data).list(), {
    "the list holds the one preset": (list) => list.length === 1 && list[0].name === "Thursday pickup"
      && list[0].id === SAMPLES["preset.save"].id,
  });
  // Changing a preset where it stands (migration 0026). What the app makes of the form's details is, key for key, what
  // the database was sent; the database took it, and its answer is the same preset as the app reads one.
  await accepted("preset.update", async (data) => {
    const listed = presetClean(SAMPLES["preset.save"]);   // the preset as the list showed it
    const pickups = createPickupService({ sessions: true, client: answering({ pickup_game_options: SAMPLES.options }) });
    const options = await pickups.options();
    const details = pickupPresetDetails(FACTS.preset_form.details, { type: FACTS.preset_form.type, teams: FACTS.preset_form.teams, options });
    let sent = null;
    const answers = answering({ update_session_preset: data });
    const client = { from: answers.from, rpc(name, parameters) { sent = parameters; return answers.rpc(name, parameters); } };
    const saved = await createPresetService({ client }).update(listed, "Friday game", details);
    return { listed, sent, saved };
  }, {
    "what the app sends is what the database was sent": ({ listed, sent }) => sent.p_preset === listed.id
      && sent.p_expected_updated_at === listed.updated_at && sent.p_name === "Friday game"
      && canonical(sent.p_details) === canonical(FACTS.preset_details),
    "it is the same preset, under its new name": ({ listed, saved }) => saved.id === listed.id && saved.name === "Friday game"
      && saved.title === "League game, Fridays" && saved.game_type === "friendly",
    "it keeps the weekday and the clock of the kick-off it was sent, on Los Angeles's clock": ({ saved }) => {
      const local = pickupLocalInput(FACTS.preset_details.start_time, "America/Los_Angeles");
      const day = new Date(`${local.slice(0, 10)}T12:00:00Z`).getUTCDay();
      return saved.start_clock === local.slice(11, 16) && saved.weekday === ((day + 6) % 7) + 1 && saved.timezone === "America/Los_Angeles";
    },
    "the other times are minutes from the kick-off": ({ saved }) => saved.gather_minutes === 30 && saved.duration_minutes === 100
      && saved.closes_minutes === 60 && saved.opens_minutes === null,
    "the teams, whose each is, and their sum as the limit": ({ saved }) => saved.capacity === 7
      && saved.teams.map((team) => `${team.name}:${team.capacity}:${team.outside}`).join() === "Black:3:false,Visitors:4:true",
    "the place, the kit and the address": ({ saved }) => saved.field_label === "Example Park, Field 3" && saved.kit_color === "Blue"
      && saved.address === "2 Example Road, Example City" && saved.notes === null,
    "the answer says when it was changed, so it can be changed again": ({ listed, saved }) => typeof saved.updated_at === "string"
      && Date.parse(saved.updated_at) >= Date.parse(listed.updated_at),
    "a draft made from it is at that clock, with those teams": ({ saved }) => {
      const draft = presetDraft(saved, FACTS.now_ms);
      return Boolean(draft) && pickupLocalInput(draft.start_time, "America/Los_Angeles").slice(11, 16) === saved.start_clock
        && draft.teams.map((team) => `${team.id}:${team.name}:${team.outside}`).join() === "null:Black:false,null:Visitors:true";
    },
  });
  await accepted("preset.delete", (data) => presetsFor("delete_session_preset", data).remove(SAMPLES["preset.save"].id), {
    "the deleted preset is the one that was saved": (gone) => gone.id === SAMPLES["preset.save"].id,
  });
  const gamesToSuggest = async (managed) => {
    const service = createPickupService({ sessions: true,
      client: answering({ pickup_game_options: SAMPLES.options, list_managed_sessions: managed }) });
    const options = await service.options();
    const { rows } = await service.list();
    const { fixtures } = draftCleanFixtures({ fixtures: [FACTS.draft_fixture] }, "NCCSF");
    return draftSuggestions({ rows, fixtures, options, now: FACTS.now_ms }).filter((item) => item.kind === "fixture");
  };
  await accepted("draft.save", async (data) => {
    const [suggestion] = await gamesToSuggest(SAMPLES.managed);
    let sent = null;
    const answers = answering({ pickup_game_options: SAMPLES.options, save_pickup_game: data });
    const client = { from: answers.from, rpc(name, parameters) {
      if (name === "save_pickup_game") sent = parameters;
      return answers.rpc(name, parameters);
    } };
    const service = createPickupService({ client, sessions: true });
    await service.options();
    const saved = await service.save(suggestion.details, { row: null, type: suggestion.type, teams: suggestion.teams });
    return { suggestion, sent, saved };
  }, {
    "the fixture is suggested as a game": ({ suggestion }) => suggestion.type === "friendly"
      && suggestion.key === `fixture:NCCSF:${FACTS.draft_fixture.id}`,
    "what the app sends is what the database was sent": ({ sent }) => sent.p_game_id === null
      && sent.p_expected_updated_at === null && canonical(sent.p_details) === canonical(FACTS.draft_details),
    "it comes back as a draft game at that kick-off": ({ saved }) => saved.status === "draft" && saved.game_type === "friendly"
      && saved.title === "Invented Rovers vs CalBlue" && Date.parse(saved.start_time) === Date.parse(FACTS.draft_details.start_time),
  });
  await accepted("draft.listed", (data) => gamesToSuggest(data), {
    "once the draft exists the fixture is not suggested again": (suggestions) => suggestions.length === 0,
  });
  // Photographers (migration 0018): the app's photographer service reads each answer.
  const photographersFor = (name, data) => createPhotographerService({ client: answering({ [name]: data }) });
  const standing = (data) => photographersFor("photographer_status", data).status();
  await accepted("photographer.status.member", standing, {
    "a member who has not asked": (status) => status.photographer === false && status.admin === false && status.request === "none"
      && status.requestedAt === null && status.allowed === false,
  });
  await accepted("photographer.request", (data) => photographersFor("request_photographer", data).request("I take photos at the games"), {
    "the request waits, with the moment it was made": (status) => status.request === "pending" && Number.isFinite(Date.parse(status.requestedAt))
      && status.photographer === false,
  });
  await accepted("photographer.status.pending", standing, {
    "still waiting, and the day it was asked can be shown": (status) => status.request === "pending" && status.allowed === false
      && /^[A-Z][a-z]{2} \d{1,2}, \d{4}$/.test(photographerDayText(status.requestedAt)),
  });
  await accepted("photographer.list", (data) => photographersFor("list_photographers", data).list(), {
    "one request, named as the sign-up lists name its account": (list) => list.requests.length === 1
      && list.requests[0].id === FACTS.pat_account && list.requests[0].player === "Pat Example" && list.requests[0].alias === FACTS.pat_chinese
      && photographerShownName(list.requests[0]) === "Pat Example" && list.requests[0].email.startsWith("contract-33@"),
    "with the line the member wrote": (list) => list.requests[0].note === "I take photos at the games",
    "nobody is a photographer yet": (list) => list.photographers.length === 0,
  });
  await accepted("photographer.approve", (data) => photographersFor("set_photographer", data).set(FACTS.pat_account, true), {
    "the account is a photographer": (person) => person.id === FACTS.pat_account && person.photographer === true,
  });
  await accepted("photographer.status.holder", standing, {
    "a photographer, with no open request": (status) => status.photographer === true && status.allowed === true && status.request === "none",
  });
  await accepted("photographer.list.after", (data) => photographersFor("list_photographers", data).list(), {
    "no request waits": (list) => list.requests.length === 0,
    "one photographer, since a moment that can be shown as a day": (list) => list.photographers.length === 1
      && list.photographers[0].id === FACTS.pat_account && photographerDayText(list.photographers[0].since) !== "",
  });
  await accepted("photographer.request.second", (data) => photographersFor("request_photographer", data).request(""), {
    "asked without a line": (status) => status.request === "pending",
  });
  await accepted("photographer.decline", (data) => photographersFor("decline_photographer_request", data).decline(FACTS.kim_account), {
    "the request of that account was turned down": (person) => person.id === FACTS.kim_account && person.photographer === false,
  });
  await accepted("photographer.status.declined", standing, {
    "turned down, and no photographer": (status) => status.request === "declined" && status.allowed === false && status.requestedAt === null,
  });
  await accepted("photographer.remove", (data) => photographersFor("set_photographer", data).set(FACTS.pat_account, false), {
    "the account is no photographer any more": (person) => person.id === FACTS.pat_account && person.photographer === false,
  });
  await accepted("photographer.status.admin", standing, {
    "an admin may do what photographers do, without the role": (status) => status.admin === true && status.photographer === false
      && status.allowed === true,
  });
  // The gallery's albums (migration 0019): the app's gallery service reads each answer.
  const galleryFor = (name, data) => createGalleryService({ client: answering({ [name]: data }) });
  const albumsList = (data) => galleryFor("list_gallery_albums_to_manage", data).list();
  await accepted("gallery.list", albumsList, {
    "the nineteen albums of before: published, not the caller's to change, each with photos and a cover": (albums) => albums.length === 19
      && albums.every((album) => album.legacy && album.published && !album.mine && !album.canEdit && album.photos > 0 && album.cover !== null),
    "none of them has a photo credit": (albums) => albums.every((album) => album.credit === "" && album.creditWritten === ""),
    "the latest first": (albums) => albums.every((album, index) => index === 0 || albums[index - 1].playedOn >= album.playedOn),
    "1,951 photos in all": (albums) => albums.reduce((sum, album) => sum + album.photos, 0) === 1951,
    "a cover has its place in the bucket, and a day can be shown": (albums) => /^gallery\/[a-z0-9-]+\/thumb\/\d{3}\.jpg$/.test(
      galleryPhotoPath(albums[0].slug, albums[0].cover)) && /^[A-Z][a-z]{2} \d{1,2}, \d{4}$/.test(galleryDayText(albums[0].playedOn)),
  });
  await accepted("gallery.create", (data) => galleryFor("save_gallery_album", data).create(FACTS.album_details), {
    "a draft of the caller's own, without photos, in a folder named by its day and title": (album) => !album.published && album.mine
      && album.canEdit && !album.legacy && album.photos === 0 && album.cover === null && album.slug === FACTS.album_slug,
  });
  const albumCreated = galleryCleanAlbum(SAMPLES["gallery.create"]);
  await accepted("gallery.save", (data) => galleryFor("save_gallery_album", data).save(albumCreated, FACTS.album_changed), {
    "the same album with its new details, in the same folder, with another version": (album) => albumCreated !== null
      && album.id === albumCreated.id && album.slug === albumCreated.slug && album.title === FACTS.album_changed.title
      && album.playedOn === FACTS.album_changed.played_on && album.competition === "" && album.updatedAt !== albumCreated.updatedAt,
  });
  const albumSaved = galleryCleanAlbum(SAMPLES["gallery.save"]);
  await accepted("gallery.takedown", (data) => galleryFor("set_gallery_album_published", data).publish(albumSaved, false), {
    "a draft that is asked to be taken down is answered as it is": (album) => albumSaved !== null && album.id === albumSaved.id
      && album.published === false && album.updatedAt === albumSaved.updatedAt,
  });
  await accepted("gallery.list.mine", albumsList, {
    "the draft is listed with the nineteen, as the caller's own": (albums) => albums.length === 20
      && albums.filter((album) => album.mine && album.canEdit && !album.published && album.slug === FACTS.album_slug).length === 1,
  });
  // Photos (migration 0020), in an album of before.
  const tiger = galleryCleanAlbum(((SAMPLES["gallery.list"] || {}).albums || []).find((album) => album.slug === "tiger"));
  await accepted("gallery.photos", (data) => galleryFor("list_gallery_photos", data).photos(tiger), {
    "its 135 photos by number, none of them the caller's own, nothing unfinished, and uploading is set up": (read) => read.photos.length === 135
      && read.photos.every((photo, index) => photo.number === index + 1 && photo.mine === false) && read.unfinished.length === 0 && read.uploading === true
      && read.album.photos === 135 && read.album.cover === 127,
    "a photographer may remove none of the photos of before, and no removal waits": (read) => read.photos.every((photo) => photo.removable === false)
      && read.removing.length === 0,
  });
  await accepted("gallery.reserve", (data) => galleryFor("reserve_gallery_photos", data).reserve(tiger, [{ full: 4567890, thumb: 98765 }]), {
    "the next number after the album's last, with a link for each of its two copies, good for fifteen minutes": (given) => given.photos.length === 1
      && given.photos[0].number === 136 && given.seconds === 900
      && given.photos[0].full.startsWith("https://contract-store.example.invalid/contract-bucket/gallery/tiger/full/136.jpg?X-Amz-Algorithm=AWS4-HMAC-SHA256"
        + "&X-Amz-Credential=CONTRACTACCESSKEY01%2F")
      && given.photos[0].thumb.startsWith("https://contract-store.example.invalid/contract-bucket/gallery/tiger/thumb/136.jpg?"),
    "a link says what was signed with it, and does not hold the key": (given) => [given.photos[0].full, given.photos[0].thumb].every((link) =>
      /&X-Amz-Expires=900&X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost&X-Amz-Signature=[0-9a-f]{64}$/.test(link)
      && !link.includes("contract/secret") && !link.includes("contract%2Fsecret") && !link.includes("tests/only")),
  });
  await accepted("gallery.confirm", (data) => galleryFor("confirm_gallery_photos", data).confirm(tiger, [136], []), {
    "the album has one photo more, and its cover stays": (album) => tiger !== null && album.id === tiger.id && album.photos === 136 && album.cover === 127
      && album.legacy === true,
  });
  await accepted("gallery.photos.after", (data) => galleryFor("list_gallery_photos", data).photos(tiger), {
    "the new photo is listed last, as the caller's own": (read) => read.photos.length === 136 && read.photos[135].number === 136
      && read.photos[135].mine === true && read.photos[134].mine === false,
    "and it is the one photo the caller may remove": (read) => read.photos.filter((photo) => photo.removable).map((photo) => photo.number).join(",") === "136",
  });
  // Removing a photo, and the photo credit (migration 0021).
  await accepted("gallery.removePhotos", (data) => galleryFor("remove_gallery_photos", data).removePhotos(tiger, [136]), {
    "the photo is hidden at once, and each of its two files has a link, good for fifteen minutes": (given) => given.photos.length === 1
      && given.photos[0].number === 136 && given.seconds === 900 && given.album.photos === 135 && given.album.cover === 127
      && given.photos[0].full.startsWith("https://contract-store.example.invalid/contract-bucket/gallery/tiger/full/136.jpg?X-Amz-Algorithm=AWS4-HMAC-SHA256"
        + "&X-Amz-Credential=CONTRACTACCESSKEY01%2F")
      && given.photos[0].thumb.startsWith("https://contract-store.example.invalid/contract-bucket/gallery/tiger/thumb/136.jpg?"),
    "a link that deletes signs the address alone, and does not hold the key": (given) => [given.photos[0].full, given.photos[0].thumb].every((link) =>
      /&X-Amz-Expires=900&X-Amz-SignedHeaders=host&X-Amz-Signature=[0-9a-f]{64}$/.test(link)
      && !link.includes("contract/secret") && !link.includes("contract%2Fsecret") && !link.includes("tests/only")),
  });
  await accepted("gallery.photos.removing", (data) => galleryFor("list_gallery_photos", data).photos(tiger), {
    "the photo is no longer listed, and is named as a removal the caller may finish": (read) => read.photos.length === 135
      && read.removing.join(",") === "136" && read.photos.every((photo) => photo.removable === false) && read.album.photos === 135,
  });
  await accepted("gallery.forgetPhotos", (data) => galleryFor("forget_gallery_photos", data).forgetPhotos(tiger, [136]), {
    "the album is as it was before the photo": (album) => tiger !== null && album.id === tiger.id && album.photos === 135 && album.cover === 127
      && album.credit === "",
  });
  // Imports from a shared Drive folder (migration 0022).
  let importId = null;
  await accepted("gallery.imports", (data) => galleryFor("list_gallery_imports", data).imports(tiger), {
    "importing is set up, and the album has no import yet": (read) => read.importing === true && read.imports.length === 0,
  });
  await accepted("gallery.requestImport", (data) => galleryFor("request_gallery_import", data)
    .requestImport(tiger, galleryFolder(`https://drive.google.com/drive/folders/${FACTS.import_folder}?usp=sharing`)), {
    "the import waits, as the caller's own, and can be stopped": (read) => {
      importId = read.imports[0].id;
      return read.importing === true && read.imports.length === 1 && read.imports[0].status === "queued" && read.imports[0].mine === true
        && read.imports[0].canStop === true;
    },
    "nothing was found or added yet, and it has not ended": (read) => read.imports[0].found === null && read.imports[0].already === 0
      && read.imports[0].added === 0 && read.imports[0].skipped === 0 && read.imports[0].problem === "" && read.imports[0].notes.length === 0
      && read.imports[0].finishedAt === "",
  });
  await accepted("gallery.imports.waiting", (data) => galleryFor("list_gallery_imports", data).imports(tiger), {
    "the import is listed as it was answered": (read) => importId !== null && read.imports.length === 1 && read.imports[0].id === importId
      && read.imports[0].status === "queued" && read.imports[0].canStop === true,
  });
  await accepted("gallery.stopImport", (data) => galleryFor("stop_gallery_import", data).stopImport(importId), {
    "the import is stopped, says when, and cannot be stopped again": (read) => read.imports.length === 1 && read.imports[0].id === importId
      && read.imports[0].status === "stopped" && read.imports[0].canStop === false && read.imports[0].finishedAt !== "" && read.imports[0].added === 0,
  });
  await accepted("gallery.save.credit", (data) => galleryFor("save_gallery_album", data).save(albumSaved, FACTS.album_credited), {
    "the credit that was written is the album's credit": (album) => albumSaved !== null && album.id === albumSaved.id
      && album.credit === FACTS.album_credited.credit && album.creditWritten === FACTS.album_credited.credit
      && album.title === FACTS.album_changed.title,
  });
  await accepted("gallery.delete", (data) => galleryFor("delete_gallery_album", data).remove(albumSaved), {
    "the album that is gone is the one that was asked": (gone) => albumSaved !== null && gone === albumSaved.id,
  });
  process.stdout.write(JSON.stringify(results));
})().catch((error) => { process.stderr.write(String(error && error.stack ? error.stack : error)); process.exitCode = 1; });
