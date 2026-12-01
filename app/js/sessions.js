// Sessions: the pickup and training games a member signs up for.
//
// Every read and write goes through the checked database functions of migration 0006. The
// database decides who gets a place and who waits; nothing here pre-checks "places left" and
// acts on it. This module only validates what comes back and words it for the screens.
// No imports: the command-line test runner loads this file on its own.
export const SESSION_LIMITS = Object.freeze({ page: 20, text: 4000, people: 2000, offset: 100000 });

const SESSION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
const SESSION_DATE = /^\d{4}-\d{2}-\d{2}$/;
const SESSION_TYPES = ["pickup", "training"];
const SESSION_STATUSES = ["published", "reg_closed", "completed", "locked", "cancelled"];
const SESSION_ATTENDANCE = ["unknown", "present", "absent", "excused"];
const sessionOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const sessionObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const sessionCount = (value) => Number.isInteger(value) && value >= 0 && value <= 1000000;
const sessionBoolean = (value) => value === true || value === false;

function sessionError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

export function sessionId(value) {
  return typeof value === "string" && SESSION_UUID.test(value) ? value.toLowerCase() : null;
}

function sessionText(value, { nullable = false, maximum = SESSION_LIMITS.text } = {}) {
  if (value === null && nullable) return { ok: true, value: null };
  return typeof value === "string" && value.length <= maximum ? { ok: true, value } : { ok: false };
}

function sessionInstant(value, nullable = false) {
  if (value === null && nullable) return { ok: true, value: null };
  if (typeof value !== "string" || !SESSION_TIME.test(value) || !Number.isFinite(new Date(value).getTime())) return { ok: false };
  return { ok: true, value };
}

/** A web address is shown as a link only when it is plainly http or https. */
export function sessionSafeUrl(value) {
  if (typeof value !== "string" || value.length > 2000 || !/^https?:\/\/[^\s<>"'`\\]+$/i.test(value)) return null;
  return value;
}

/** "$5.00", or "No fee" for a free session. */
export function sessionFeeText(fee) {
  if (typeof fee !== "number" || !Number.isFinite(fee) || fee < 0) return "Fee unavailable";
  const cents = Math.round(fee * 100);
  if (cents === 0) return "No fee";
  const dollars = String(Math.floor(cents / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `$${dollars}.${String(cents % 100).padStart(2, "0")}`;
}

export function sessionTypeLabel(type) {
  return { pickup: "Pickup", training: "Training" }[type] || "Session";
}

/** How full a session is, in words. The database, not this text, decides who gets a place. */
export function sessionPlacesText(session) {
  const taken = session.places_taken;
  const waiting = session.waiting > 0 ? `, ${session.waiting} waiting` : "";
  if (session.capacity === null) return `${taken} signed up${waiting}`;
  if (taken >= session.capacity) return `Full${waiting}`;
  return `${taken} of ${session.capacity} places taken${waiting}`;
}

const sessionFormatters = new Map();
function sessionFormatter(timezone, options) {
  const key = timezone + JSON.stringify(options);
  if (!sessionFormatters.has(key)) {
    if (sessionFormatters.size >= 48) sessionFormatters.clear();
    sessionFormatters.set(key, new Intl.DateTimeFormat("en-US", { ...options, timeZone: timezone }));
  }
  return sessionFormatters.get(key);
}

function sessionFormat(value, timezone, options) {
  try {
    // Some engines put a narrow no-break space before AM/PM; screens and tests use a plain space.
    return sessionFormatter(timezone, options).format(new Date(value)).replace(/[\u202f\u00a0]/g, " ");
  } catch {
    return "";
  }
}

function sessionDayOf(value, timezone, now) {
  const year = (instant) => sessionFormat(instant, timezone, { year: "numeric" });
  return sessionFormat(value, timezone, year(value) === year(now)
    ? { weekday: "short", month: "short", day: "numeric" }
    : { weekday: "short", month: "short", day: "numeric", year: "numeric" }) || "Date unavailable";
}

/** "Sat, Dec 5", in the session's own timezone. The year is added when it is not this year. */
export function sessionDayText(session, now = Date.now()) {
  return sessionDayOf(session.start_time, session.timezone, now);
}

/** "7:00 PM" in the session's own timezone, or "7:00 PM PST" with the zone named. */
export function sessionClockText(value, timezone, withZone = false) {
  if (!value) return "";
  const options = { hour: "numeric", minute: "2-digit", hour12: true };
  if (withZone) options.timeZoneName = "short";
  return sessionFormat(value, timezone, options) || "Time unavailable";
}

function sessionCleanSummary(source) {
  if (!sessionObject(source)) return null;
  const id = sessionId(source.id);
  const texts = {
    title: sessionText(source.title), field_label: sessionText(source.field_label, { nullable: true }),
    timezone: sessionText(source.timezone, { maximum: 100 }), kit_color: sessionText(source.kit_color, { nullable: true }),
    notes: sessionText(source.notes, { nullable: true }),
    cancellation_reason: sessionText(source.cancellation_reason, { nullable: true }),
  };
  const times = {
    gather_time: sessionInstant(source.gather_time, true), start_time: sessionInstant(source.start_time),
    end_time: sessionInstant(source.end_time, true),
    registration_opens_at: sessionInstant(source.registration_opens_at, true),
    registration_closes_at: sessionInstant(source.registration_closes_at, true),
  };
  let venue = null;
  if (source.venue !== null) {
    if (!sessionObject(source.venue)) return null;
    const name = sessionText(source.venue.name);
    const address = sessionText(source.venue.address, { nullable: true });
    const map = sessionText(source.venue.map_url, { nullable: true });
    if (!name.ok || !address.ok || !map.ok) return null;
    venue = { name: name.value, address: address.value, map_url: sessionSafeUrl(map.value) };
  }
  if (!id || !SESSION_TYPES.includes(source.game_type) || !SESSION_STATUSES.includes(source.status)
      || Object.values(texts).some((text) => !text.ok) || Object.values(times).some((time) => !time.ok)
      || typeof source.game_date !== "string" || !SESSION_DATE.test(source.game_date)
      || !(source.capacity === null || (Number.isInteger(source.capacity) && source.capacity >= 1 && source.capacity <= 1000000))
      || !sessionBoolean(source.waitlist_enabled) || !sessionBoolean(source.sign_up_open) || !sessionBoolean(source.started)
      || typeof source.fee !== "number" || !Number.isFinite(source.fee) || source.fee < 0
      || !sessionCount(source.places_taken) || !sessionCount(source.waiting)) return null;
  try { sessionFormatter(texts.timezone.value, { year: "numeric" }); } catch { return null; }
  const clean = { id, game_type: source.game_type, status: source.status, venue, game_date: source.game_date,
    capacity: source.capacity, waitlist_enabled: source.waitlist_enabled, sign_up_open: source.sign_up_open,
    started: source.started, fee: source.fee, places_taken: source.places_taken, waiting: source.waiting };
  for (const [field, text] of Object.entries(texts)) clean[field] = text.value;
  for (const [field, time] of Object.entries(times)) clean[field] = time.value;
  return clean;
}

function sessionCleanSignUps(source) {
  if (!Array.isArray(source) || source.length > 200) return null;
  const seen = new Set();
  const clean = [];
  for (const item of source) {
    const player = sessionObject(item) ? sessionId(item.player_id) : null;
    const name = player ? sessionText(item.display_name, { maximum: 400 }) : { ok: false };
    const waiting = player && item.status === "waitlisted";
    if (!player || seen.has(player) || !name.ok || !["registered", "waitlisted"].includes(item.status)
        || !SESSION_ATTENDANCE.includes(item.attendance)
        || (waiting ? !(Number.isInteger(item.waitlist_position) && item.waitlist_position >= 1) : item.waitlist_position !== null)) return null;
    seen.add(player);
    clean.push({ player_id: player, display_name: name.value, status: item.status,
      waitlist_position: item.waitlist_position, attendance: item.attendance });
  }
  return clean;
}

function sessionCleanPlayers(source) {
  if (!Array.isArray(source) || source.length > 200) return null;
  const seen = new Set();
  const clean = [];
  for (const item of source) {
    const id = sessionObject(item) ? sessionId(item.id) : null;
    const name = id ? sessionText(item.display_name, { maximum: 400 }) : { ok: false };
    if (!id || seen.has(id) || !name.ok || !sessionBoolean(item.is_self) || !sessionBoolean(item.can_sign_up)) return null;
    seen.add(id);
    clean.push({ id, display_name: name.value, is_self: item.is_self, can_sign_up: item.can_sign_up });
  }
  return clean;
}

function sessionCleanNames(source, withNumber) {
  if (source === null) return null;
  if (!Array.isArray(source) || source.length > SESSION_LIMITS.people) return undefined;
  const clean = [];
  for (const item of source) {
    const name = sessionObject(item) ? sessionText(item.display_name, { maximum: 400 }) : { ok: false };
    if (!name.ok) return undefined;
    if (!withNumber) { clean.push({ display_name: name.value }); continue; }
    const number = item.jersey_number;
    if (!(number === null || (Number.isInteger(number) && number >= 0 && number <= 99))
        || !["player", "keeper"].includes(item.participation)) return undefined;
    clean.push({ display_name: name.value, jersey_number: number, participation: item.participation });
  }
  return clean;
}

/** The member list as the database returned it, or null when anything is not as expected. */
export function sessionCleanList(source) {
  if (!sessionObject(source) || !Array.isArray(source.sessions) || source.sessions.length > SESSION_LIMITS.page
      || !sessionBoolean(source.has_more) || !sessionBoolean(source.signed_in)) return null;
  const players = sessionCleanPlayers(source.players);
  if (!players) return null;
  const sessions = [];
  const seen = new Set();
  for (const item of source.sessions) {
    const summary = sessionCleanSummary(item);
    const signUps = summary ? sessionCleanSignUps(item.my_sign_ups) : null;
    if (!summary || !signUps || seen.has(summary.id)) return null;
    seen.add(summary.id);
    sessions.push({ ...summary, my_sign_ups: signUps });
  }
  return { sessions, hasMore: source.has_more, players, signedIn: source.signed_in };
}

/** One session as the database returned it, or null when anything is not as expected. */
export function sessionCleanDetail(source) {
  if (!sessionObject(source) || !sessionObject(source.viewer)) return null;
  const session = sessionCleanSummary(source.session);
  const signUps = sessionCleanSignUps(source.my_sign_ups);
  const players = sessionCleanPlayers(source.players);
  const attendees = sessionCleanNames(source.attendees, true);
  const waitlist = sessionCleanNames(source.waitlist, false);
  const viewer = source.viewer;
  if (!session || !signUps || !players || attendees === undefined || waitlist === undefined
      || !["signed_in", "names_visible", "can_check_in", "is_admin"].every((key) => sessionBoolean(viewer[key]))
      || (attendees === null) !== (waitlist === null) || (attendees !== null) !== viewer.names_visible) return null;
  return { session, signUps, players, attendees, waitlist,
    viewer: { signedIn: viewer.signed_in, namesVisible: viewer.names_visible,
      canCheckIn: viewer.can_check_in, isAdmin: viewer.is_admin } };
}

/**
 * What one of the viewer's players can do in a session, and why not when nothing.
 * state: "in" | "waiting" | "none". action: "sign_up" | "join_waitlist" | "cancel" | "leave_waitlist" | null.
 * The action is what the button says. Whether a sign-up lands a place or a waitlist spot is
 * decided by the database when the button is pressed, and reported afterwards.
 */
export function sessionChoice(session, player, signUps) {
  const mine = signUps.find((signUp) => signUp.player_id === player.id) || null;
  const open = ["published", "reg_closed"].includes(session.status) && !session.started;
  if (mine) {
    const canCancel = open && mine.attendance === "unknown";
    return mine.status === "registered"
      ? { state: "in", position: null, action: canCancel ? "cancel" : null, reason: canCancel ? null : "fixed" }
      : { state: "waiting", position: mine.waitlist_position, action: canCancel ? "leave_waitlist" : null,
        reason: canCancel ? null : "fixed" };
  }
  const none = (reason) => ({ state: "none", position: null, action: null, reason });
  if (session.status === "cancelled") return none("cancelled");
  if (session.started || ["completed", "locked"].includes(session.status)) return none("started");
  if (!player.can_sign_up) return none("guardian");
  if (!session.sign_up_open) {
    const opens = session.registration_opens_at;
    return none(session.status === "published" && opens && new Date(opens).getTime() > Date.now() ? "not_open_yet" : "closed");
  }
  const full = session.capacity !== null && session.places_taken >= session.capacity;
  if (!full) return { state: "none", position: null, action: "sign_up", reason: null };
  return session.waitlist_enabled ? { state: "none", position: null, action: "join_waitlist", reason: null } : none("full");
}

/** The words on the button for an action. `player.is_self` is the signed-in person. */
export function sessionActionLabel(action, player) {
  const name = player.display_name.trim() || "this player";
  if (player.is_self) {
    return { sign_up: "Sign up", join_waitlist: "Join the waitlist", cancel: "Cancel my place",
      leave_waitlist: "Leave the waitlist" }[action] || "";
  }
  return { sign_up: `Sign up ${name}`, join_waitlist: `Add ${name} to the waitlist`,
    cancel: `Cancel ${name}'s place`, leave_waitlist: `Take ${name} off the waitlist` }[action] || "";
}

/** Where a player stands in a session, in one sentence. `choice` comes from sessionChoice. */
export function sessionStateText(choice, player, session, now = Date.now()) {
  const name = player.display_name.trim() || "This player";
  if (choice.state === "in") return player.is_self ? "You're in." : `${name} is in.`;
  if (choice.state === "waiting") {
    return player.is_self
      ? `You're number ${choice.position} on the waitlist. If a place opens you move in automatically.`
      : `${name} is number ${choice.position} on the waitlist. If a place opens they move in automatically.`;
  }
  switch (choice.reason) {
    case "cancelled": return "This session is cancelled.";
    case "started": return "This session has started.";
    case "guardian": return player.is_self
      ? "Players under 18 are signed up by a parent or guardian, from the parent's account."
      : `${name} cannot be signed up from this account.`;
    case "not_open_yet": return `Sign-up opens ${sessionDayOf(session.registration_opens_at, session.timezone, now)} at ${
      sessionClockText(session.registration_opens_at, session.timezone)}.`;
    case "closed": return "Sign-up is closed.";
    case "full": return "This session is full.";
    default: return "";
  }
}

/** What to say after a sign-up or a cancellation, from what the database answered. */
export function sessionResultText(result, player) {
  const name = player.display_name.trim() || "This player";
  if (result.status === "registered") return player.is_self ? "You're in." : `${name} is in.`;
  if (result.status === "waitlisted") {
    return player.is_self
      ? `The session is full. You're number ${result.waitlistPosition} on the waitlist, and you move in automatically if a place opens.`
      : `The session is full. ${name} is number ${result.waitlistPosition} on the waitlist, and moves in automatically if a place opens.`;
  }
  const late = result.lateCancel ? " It was after the sign-up deadline, so it is recorded as a late cancellation." : "";
  return (player.is_self ? "Your sign-up is cancelled." : `${name}'s sign-up is cancelled.`) + late;
}

/** What to say when a read or a change did not work. "" means: say nothing. */
export function sessionProblemText(code, reading = false) {
  switch (code) {
    case "stale_request": return "";
    case "access_denied": return "This account cannot do that. A player under 18 is signed up by a parent or guardian.";
    case "not_found": return "This session is not available. It may have been removed.";
    case "closed": return "Sign-up for this session is closed.";
    case "full": return "This session is full and has no waitlist.";
    case "conflict": return "This sign-up can no longer be changed here. Reload to see where it stands.";
    case "busy": return "A change is already in progress. Wait for its result.";
    case "invalid_session": return "That did not work. Reload and try again.";
    case "unconfirmed": return "We could not confirm that change. Reload to see where the sign-up stands. Trying again is safe.";
    default: return reading
      ? "Sessions could not be loaded. Check your connection and reload."
      : "That did not work. Check your connection and reload.";
  }
}

export function createSessionService({ client, isCurrent = () => true }) {
  if (!client || typeof client.rpc !== "function") throw sessionError("load_failed");
  let writing = false;

  function live(signal, sent = false) {
    let current = false;
    try { current = isCurrent() === true && !signal?.aborted; } catch { /* fail closed */ }
    if (!current) throw sessionError(sent ? "unconfirmed" : "stale_request");
  }

  // Database refusals, by the names migration 0006 raises.
  function refusal(error) {
    if (!error) return null;
    if (error.code === "42501") return "access_denied";
    if (error.code === "22023") return "invalid_session";
    if (error.code === "P0001") {
      return { session_not_found: "not_found", session_closed: "closed", session_full: "full",
        session_conflict: "conflict" }[error.message] || null;
    }
    return null;
  }

  async function call(name, parameters, signal, write) {
    live(signal);
    let response;
    try {
      const request = client.rpc(name, parameters);
      response = await (signal && typeof request?.abortSignal === "function" ? request.abortSignal(signal) : request);
    } catch {
      live(signal, write);
      // A write that never answered may still have happened. Both writes are safe to repeat.
      throw sessionError(write ? "unconfirmed" : "load_failed");
    }
    live(signal, write);
    const refused = refusal(response?.error);
    if (refused) throw sessionError(refused);
    if (!response || response.error || !sessionOwn(response, "data")) throw sessionError(write ? "unconfirmed" : "load_failed");
    return response.data;
  }

  async function change(name, session, player, signal, statuses) {
    const sessionKey = sessionId(session);
    const playerKey = sessionId(player);
    if (!sessionKey || !playerKey) throw sessionError("invalid_session");
    live(signal);
    if (writing) throw sessionError("busy");
    writing = true;
    try {
      const data = await call(name, { p_session: sessionKey, p_player: playerKey }, signal, true);
      const position = sessionObject(data) ? data.waitlist_position : undefined;
      if (!sessionObject(data) || sessionId(data.player_id) !== playerKey || !statuses.includes(data.status)
          || !sessionBoolean(data.late_cancel)
          || (data.status === "waitlisted" ? !(Number.isInteger(position) && position >= 1) : position !== null)) {
        throw sessionError("unconfirmed");
      }
      return { playerId: playerKey, status: data.status, waitlistPosition: position, lateCancel: data.late_cancel };
    } finally { writing = false; }
  }

  return {
    /** Open sessions that have not started, twenty to a page. Works signed out. */
    async list({ offset = 0, signal } = {}) {
      if (!Number.isInteger(offset) || offset < 0 || offset > SESSION_LIMITS.offset) throw sessionError("invalid_session");
      const clean = sessionCleanList(await call("list_sessions", { p_offset: offset }, signal, false));
      if (!clean) throw sessionError("load_failed");
      return clean;
    },

    /** One session, with names only for viewers the database allows. Works signed out. */
    async detail(session, { signal } = {}) {
      const key = sessionId(session);
      if (!key) throw sessionError("not_found");
      const clean = sessionCleanDetail(await call("session_detail", { p_session: key }, signal, false));
      if (!clean || clean.session.id !== key) throw sessionError("load_failed");
      return clean;
    },

    /** Take a place, or a waitlist spot when full. Repeating it returns the same sign-up. */
    signUp(session, player, { signal } = {}) {
      return change("sign_up_for_session", session, player, signal, ["registered", "waitlisted"]);
    },

    /** Give the place back. Repeating it changes nothing. */
    cancel(session, player, { signal } = {}) {
      return change("cancel_session_sign_up", session, player, signal, ["cancelled"]);
    },
  };
}
