// Runs after the app's own modules (app/js/sessions.js, fees.js, pickup.js), with:
//   SAMPLES     what the real database answered for each call, by name
//   FACTS       the ids and dates the calls used
//   SIGNATURES  the parameter names of each database function, read from the database
// Each answer goes through the real service the screens use. The services refuse any answer that
// is not exactly as they expect, so "accepted" here means a screen would show it.
const results = [];
let current = null;

function answering(functions = {}, tables = {}) {
  const answer = (data) => {
    const builder = { then(resolve, reject) { return Promise.resolve({ data, error: null }).then(resolve, reject); } };
    for (const step of ["abortSignal", "select", "is", "in", "ilike", "order", "limit", "insert", "single"]) builder[step] = () => builder;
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
const { open, played, cancelled, sam, pat, lee, guest, from, to } = FACTS;

(async () => {
  await accepted("list.signed_out", (data) => sessions("list_sessions", data).list(), {
    "signed out": (list) => list.signedIn === false && list.players.length === 0,
    "one open session": (list) => list.sessions.length === 1 && list.sessions[0].id === open,
    "the fee from the fee list": (list) => list.sessions[0].fee === 5,
    "two places, none taken": (list) => list.sessions[0].capacity === 2 && list.sessions[0].places_taken === 0,
  });
  await accepted("detail.signed_out", (data) => sessions("session_detail", data).detail(open), {
    "no names for a signed-out visitor": (detail) => detail.attendees === null && detail.waitlist === null && detail.roster === null,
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
    "numbers only for an unverified parent": (detail) => detail.viewer.namesVisible === false && detail.attendees === null,
  });
  await accepted("detail.names", (data) => sessions("session_detail", data).detail(open), {
    "names for a verified member": (detail) => detail.viewer.namesVisible === true
      && detail.attendees.length === 2 && detail.waitlist.length === 1,
    "no check-in roster for a member": (detail) => detail.roster === null && detail.viewer.canCheckIn === false,
  });
  await accepted("detail.no_names", (data) => sessions("session_detail", data).detail(open), {
    "numbers only for an unverified member": (detail) => detail.viewer.namesVisible === false && detail.attendees === null,
  });
  await accepted("cancel", (data) => sessions("cancel_session_sign_up", data).cancel(open, sam), {
    "cancelled in time": (result) => result.status === "cancelled" && result.lateCancel === false,
  });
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
  await accepted("walk_in", (data) => sessions("add_walk_in", data).addWalkIn(played, guest), {
    "the guest has a place and is present": (counts) => counts.signed_up === 4 && counts.present === 3 && counts.capacity === null,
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
    "three charges of the session's own fee": (preview) => preview.players === 3 && preview.total === 10.5 && preview.fee === 3.5,
    "can be finished": (preview) => preview.canFinish === true && preview.finished === false,
    "the unmarked player is not charged": (preview) => preview.notCharged.length === 1 && preview.notCharged[0].reason === "unmarked",
    "the child is billed to the parent": (preview) => preview.charged.some((line) => line.player_id === lee
      && line.via_guardian === true && line.payer_name === "Pat Example" && line.billable === true),
    "the guest is billed to nobody": (preview) => preview.charged.some((line) => line.player_id === guest && line.billable === false),
  });
  await accepted("finish", (data) => sessions("finalise_session", data).finish(played, 3, 10.5), {
    "written once": (done) => done.alreadyFinished === false && done.players === 3 && done.total === 10.5,
  });
  await accepted("finish.again", (data) => sessions("finalise_session", data).finish(played, 3, 10.5), {
    "nothing written twice": (done) => done.alreadyFinished === true && done.players === 3 && done.total === 10.5,
  });
  await accepted("preview.finished", (data) => sessions("preview_session_charges", data).preview(played), {
    "what was charged": (preview) => preview.finished === true && preview.players === 3 && preview.total === 10.5,
    "the unmarked player was recorded as absent": (preview) => preview.notCharged.length === 1 && preview.notCharged[0].reason === "absent",
  });
  await accepted("detail.finished", (data) => sessions("session_detail", data).detail(played), {
    "a finished session": (detail) => detail.session.status === "locked" && detail.roster.length === 4,
    "the unmarked player is recorded as absent": (detail) => detail.roster.filter((row) => row.attendance === "absent").length === 1,
  });
  await accepted("report", (data) => sessions("attendance_report", data).report(from, to), {
    "the open and the finished session, not the cancelled one": (report) => report.sessions.length === 2,
    "training attendance per player": (report) => report.players.filter((player) => player.training === 1).length === 3,
  });
  await accepted("managed", async (data) => {
    const service = createPickupService({ sessions: true,
      client: answering({ pickup_game_options: SAMPLES.options, list_managed_sessions: data }) });
    await service.options();
    return service.list();
  }, {
    "three sessions with their types": (page) => page.rows.length === 3
      && page.rows.filter((row) => row.game_type === "training").length === 1,
  });
  await accepted("fees", (data) => createFeeService({ client: answering({}, { fee_schedules: data }) }).list(), {
    "the pickup fee": (rows) => rows.length === 1 && rows[0].game_type === "pickup" && rows[0].amount === 5,
  });
  await accepted("fee.set", (data) => createFeeService({ client: answering({}, { fee_schedules: data }) })
    .set("training", "3.5", "2031-01-01"), {
    "the new training fee": (row) => row.amount === 3.5 && row.effective_from === "2031-01-01",
  });
  await accepted("people", (data) => createSessionPeopleService({ client: answering({}, { players: data }) }).find("example"), {
    "six players found by name": (people) => people.length === 6,
  });
  await accepted("guest", (data) => createSessionPeopleService({ client: answering({}, { players: data }) }).addGuest("Guest Two"), {
    "the guest as recorded": (person) => person.display_name === "Guest Two",
  });
  process.stdout.write(JSON.stringify(results));
})().catch((error) => { process.stderr.write(String(error && error.stack ? error.stack : error)); process.exitCode = 1; });
