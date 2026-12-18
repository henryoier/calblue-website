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
const SESSION_TYPES = ["pickup", "training", "friendly"];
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

// The only pictures a list shows. One is the NCCSF league's small photo of a player, at the
// address the site's league lists publish (scripts/sync_league.py) and the database stores
// (migration 0007). The other is a player's own picture: a small JPEG as a data address, as the
// database keeps it (migration 0010; keep in step with identityPicture in js/identity.js).
const SESSION_PHOTO = /^https:\/\/nccsf\.org\/en\/img\/player\/photo\/[0-9]{1,7}\/thumb-[1-9][0-9]{0,8}\.(?:jpg|jpeg|png)$/;
const SESSION_PICTURE = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;
const SESSION_PICTURE_LIMIT = 12000;

/** A picture's address when a list may show it, and null for anything else. */
export function sessionPhoto(value) {
  return typeof value === "string" && (SESSION_PHOTO.test(value)
    || (value.length <= SESSION_PICTURE_LIMIT && SESSION_PICTURE.test(value))) ? value : null;
}

/** A player's Chinese name as a list shows it: one line of 1 to 40 characters, and null for anything else. */
export function sessionChineseName(value) {
  if (typeof value !== "string" || /[\u0000-\u001f\u007f-\u009f]/.test(value)) return null;
  const name = value.trim();
  return name && Array.from(name).length <= 40 ? name : null;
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

// A web address inside a text someone typed: http or https, then printable ASCII without quotes,
// angle brackets, the backtick and the backslash. Chinese text right after an address ends it.
const SESSION_LINK_IN_TEXT = "https?:\\/\\/[\\x21\\x23-\\x26\\x28-\\x3b\\x3d\\x3f-\\x5b\\x5d-\\x5f\\x61-\\x7e]+";
// Its host is a name with a dot, and nothing stands before it: no "user@", no bare number.
const SESSION_LINK_HOST = /^https?:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,}(?::[0-9]{1,5})?(?:[/?#]|$)/i;
const SESSION_LINK_OPENERS = { ")": "(", "]": "[", "}": "{" };

// The address without what ends the sentence around it: a full stop, a comma, a closing bracket
// that the address did not open.
function sessionLinkEnd(address) {
  let end = address.length;
  while (end > 0) {
    const last = address[end - 1];
    if (".,;:!?".includes(last)) { end -= 1; continue; }
    const opener = SESSION_LINK_OPENERS[last];
    if (opener) {
      const held = address.slice(0, end);
      if (held.split(last).length > held.split(opener).length) { end -= 1; continue; }
    }
    break;
  }
  return end;
}

/**
 * A text an organiser typed (an address, the notes), cut into what a page draws: the text, and the
 * web addresses in it, which a page shows as links that can be tapped. Returns the pieces in
 * order, [{ text }, { text, href }, ...]; every character of the text is in exactly one piece.
 * A text with no web address is one piece, and no text is no piece.
 */
export function sessionTextParts(value) {
  if (typeof value !== "string" || !value) return [];
  const parts = [];
  const plain = (text) => {
    if (!text) return;
    const last = parts[parts.length - 1];
    if (last && !last.href) last.text += text; else parts.push({ text });
  };
  const pattern = new RegExp(SESSION_LINK_IN_TEXT, "gi");
  let from = 0;
  for (let found = pattern.exec(value); found; found = pattern.exec(value)) {
    const address = found[0].slice(0, sessionLinkEnd(found[0]));
    // An address glued to the word before it ("seehttps://…") is left as it was typed.
    const glued = found.index > 0 && /[A-Za-z0-9]/.test(value[found.index - 1]);
    if (glued || !SESSION_LINK_HOST.test(address) || !sessionSafeUrl(address)) continue;
    plain(value.slice(from, found.index));
    parts.push({ text: address, href: address });
    from = found.index + address.length;
  }
  plain(value.slice(from));
  return parts;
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
  // A weekend game is stored as type "friendly": a fixture with a plain sign-up list.
  return { pickup: "Pickup", training: "Training", friendly: "Game" }[type] || "Session";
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

// On the member screens the day and weekday sit in a tile under the month. Use the same
// instant and session zone for all three pieces (not the phone's date, or a split UTC string).
export function sessionCalendar(session) {
  const local = (options) => sessionFormat(session.start_time, session.timezone, options);
  return { month: local({ month: "short", year: "numeric" }), day: local({ day: "numeric" }),
    weekday: local({ weekday: "short" }) };
}

/** "7:00 PM" by default; compact 24-hour times on the member screens. */
export function sessionClockText(value, timezone, withZone = false, compact = false) {
  if (!value) return "";
  const options = compact ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }
    : { hour: "numeric", minute: "2-digit", hour12: true };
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
  const teams = sessionCleanTeams(source.teams);
  if (!teams) return null;
  // Since migration 0012: who the game is against, and an address typed for this session. A
  // database from before it sends neither.
  const opponent = sessionText(source.opponent === undefined ? null : source.opponent, { nullable: true, maximum: 100 });
  const address = sessionText(source.address === undefined ? null : source.address, { nullable: true, maximum: 200 });
  if (!opponent.ok || !address.ok) return null;
  try { sessionFormatter(texts.timezone.value, { year: "numeric" }); } catch { return null; }
  const clean = { id, teams, game_type: source.game_type, status: source.status, venue, game_date: source.game_date,
    capacity: source.capacity, waitlist_enabled: source.waitlist_enabled, sign_up_open: source.sign_up_open,
    started: source.started, fee: source.fee, places_taken: source.places_taken, waiting: source.waiting,
    opponent: opponent.value, address: address.value };
  for (const [field, text] of Object.entries(texts)) clean[field] = text.value;
  for (const [field, time] of Object.entries(times)) clean[field] = time.value;
  return clean;
}

// The teams inside a session, in the organiser's order. An empty list is one plain list.
function sessionCleanTeams(source) {
  if (!Array.isArray(source) || source.length > 20) return null;
  const seen = new Set();
  const clean = [];
  for (const item of source) {
    const id = sessionObject(item) ? sessionId(item.id) : null;
    const name = id ? sessionText(item.name, { maximum: 60 }) : { ok: false };
    if (!id || seen.has(id) || !name.ok || !Number.isInteger(item.capacity) || item.capacity < 1 || item.capacity > 1000
        || !sessionCount(item.taken) || (item.outside !== undefined && typeof item.outside !== "boolean")) return null;
    seen.add(id);
    // `outside`: the team is another club's (migration 0011). A database from before it says nothing.
    clean.push({ id, name: name.value, capacity: item.capacity, taken: item.taken, outside: item.outside === true });
  }
  return clean;
}
const sessionTeamId = (value) => value === null ? { ok: true, value: null }
  : sessionId(value) ? { ok: true, value: sessionId(value) } : { ok: false };

function sessionCleanSignUps(source) {
  if (!Array.isArray(source) || source.length > 200) return null;
  const seen = new Set();
  const clean = [];
  for (const item of source) {
    const player = sessionObject(item) ? sessionId(item.player_id) : null;
    const name = player ? sessionText(item.display_name, { maximum: 400 }) : { ok: false };
    const waiting = player && item.status === "waitlisted";
    const team = player ? sessionTeamId(item.team_id) : { ok: false };
    // Since migration 0024 a waiter may wait for a team. A database from before it says nothing.
    const waited = player ? sessionTeamId(item.waiting_team_id === undefined ? null : item.waiting_team_id) : { ok: false };
    if (!player || seen.has(player) || !name.ok || !["registered", "waitlisted"].includes(item.status)
        || !team.ok || (waiting && team.value !== null) || !waited.ok || (!waiting && waited.value !== null)
        || !SESSION_ATTENDANCE.includes(item.attendance)
        || (waiting ? !(Number.isInteger(item.waitlist_position) && item.waitlist_position >= 1) : item.waitlist_position !== null)) return null;
    seen.add(player);
    clean.push({ player_id: player, display_name: name.value, status: item.status,
      waitlist_position: item.waitlist_position, team_id: team.value, attendance: item.attendance,
      ...(waited.value ? { waiting_team_id: waited.value } : {}) });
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
    if (!id || seen.has(id) || !name.ok || !sessionBoolean(item.is_self) || !sessionBoolean(item.can_sign_up)
        || !sessionBoolean(item.by_name) || (item.by_name && item.is_self)) return null;
    seen.add(id);
    // by_name: a name added from this phone without an account.
    clean.push({ id, display_name: name.value, is_self: item.is_self, can_sign_up: item.can_sign_up, by_name: item.by_name });
  }
  return clean;
}

function sessionCleanNames(source, withNumber) {
  if (!Array.isArray(source) || source.length > SESSION_LIMITS.people) return undefined;
  const clean = [];
  for (const item of source) {
    const name = sessionObject(item) ? sessionText(item.display_name, { maximum: 400 }) : { ok: false };
    if (!name.ok) return undefined;
    // A name has a photo_url only when there is a picture to show, and a chinese_name only when the
    // player gave one. A database without migration 0007 or 0010 sends neither; a picture that is
    // not one a list may show, or a name that is not one line, is left out, not refused.
    const photo = sessionPhoto(item.photo_url);
    const chinese = sessionChineseName(item.chinese_name);
    const shown = { ...(photo ? { photo_url: photo } : {}), ...(chinese ? { chinese_name: chinese } : {}) };
    if (!withNumber) {
      // A waiter. Since migration 0024 it carries the team that is waited for; a database from
      // before it sends none, and so does a waiter without a team.
      const waited = sessionTeamId(item.team_id === undefined ? null : item.team_id);
      if (!waited.ok) return undefined;
      clean.push({ display_name: name.value, ...shown, ...(waited.value ? { team_id: waited.value } : {}) });
      continue;
    }
    const number = item.jersey_number;
    const team = sessionTeamId(item.team_id);
    if (!(number === null || (Number.isInteger(number) && number >= 0 && number <= 99)) || !team.ok
        || !["player", "keeper"].includes(item.participation)) return undefined;
    clean.push({ display_name: name.value, jersey_number: number, participation: item.participation, team_id: team.value, ...shown });
  }
  return clean;
}

// PostgreSQL counts Unicode code points, not UTF-16 code units. Match leave_session's trim.
export function sessionReasonText(value) {
  const text = typeof value === "string" ? value.replace(/^[\s\u0085\u200b]+|[\s\u0085\u200b]+$/gu, "") : "";
  return /[^\s\u0085\u200b-\u200d\u2060]/u.test(text) && !text.includes("\0") ? text : "";
}

function sessionReason(value) {
  const text = sessionReasonText(value);
  if (!text || Array.from(text).length > 120) throw sessionError("invalid_reason");
  return text;
}

// Never copy extra fields from a row. Even on the participant list only the player's own
// account or phone and the session's staff get an id and the previous team.
function sessionCleanLeaves(source, visible, players, staff) {
  if (!Array.isArray(source) || source.length > SESSION_LIMITS.people) return null;
  const mine = new Set(players.map((player) => player.id));
  const clean = [];
  for (const item of source) {
    if (!sessionObject(item) || !sessionText(item.display_name, { maximum: 400 }).ok) return null;
    const photo = sessionPhoto(item.photo_url);
    const chinese = sessionChineseName(item.chinese_name);
    const id = visible ? sessionId(item.player_id) : null;
    const identified = id && (staff || mine.has(id));
    const team = identified ? sessionText(item.team_name ?? null, { nullable: true }) : { ok: true, value: null };
    const when = sessionInstant(visible ? item.cancelled_at : null, !visible);
    if (!team.ok || !when.ok) return null;
    let reason = null;
    if (visible) {
      try { reason = sessionReason(item.reason); } catch { return null; }
    }
    clean.push({ display_name: item.display_name, ...(photo ? { photo_url: photo } : {}),
      ...(chinese ? { chinese_name: chinese } : {}), player_id: identified ? id : null,
      team_name: team.value, reason, cancelled_at: when.value });
  }
  return clean;
}

// The check-in roster: every sign-up of the session, for the people who may mark attendance.
function sessionCleanRoster(source) {
  if (source === null) return null;
  if (!Array.isArray(source) || source.length > SESSION_LIMITS.people) return undefined;
  const seen = new Set();
  const clean = [];
  for (const item of source) {
    const player = sessionObject(item) ? sessionId(item.player_id) : null;
    const name = player ? sessionText(item.display_name, { maximum: 400 }) : { ok: false };
    const joined = player ? sessionInstant(item.registered_at) : { ok: false };
    const number = player ? item.jersey_number : undefined;
    if (!player || seen.has(player) || !name.ok || !joined.ok
        || !(number === null || (Number.isInteger(number) && number >= 0 && number <= 99))
        || !Array.isArray(item.positions) || item.positions.length > 20
        || item.positions.some((position) => typeof position !== "string" || position.length > 40)
        || !["player", "keeper", "coach", "volunteer"].includes(item.participation)
        || !["registered", "waitlisted", "cancelled"].includes(item.status)
        || !SESSION_ATTENDANCE.includes(item.attendance)
        || !sessionBoolean(item.late_cancel) || !sessionBoolean(item.billable)
        || !sessionTeamId(item.team_id).ok) return undefined;
    // Since migration 0024: the team a waiter waits for. Only a waiter has one.
    const waited = sessionTeamId(item.waiting_team_id === undefined ? null : item.waiting_team_id);
    if (!waited.ok || (item.status !== "waitlisted" && waited.value !== null)) return undefined;
    seen.add(player);
    clean.push({ player_id: player, display_name: name.value, jersey_number: number, positions: [...item.positions],
      participation: item.participation, status: item.status, attendance: item.attendance,
      late_cancel: item.late_cancel, registered_at: joined.value, billable: item.billable,
      team_id: sessionTeamId(item.team_id).value, ...(waited.value ? { waiting_team_id: waited.value } : {}) });
  }
  return clean;
}

const SESSION_COUNT_KEYS = ["signed_up", "present", "absent", "excused", "unmarked", "waiting"];
function sessionCleanCounts(source) {
  if (!sessionObject(source) || !SESSION_COUNT_KEYS.every((key) => sessionCount(source[key]))) return null;
  const clean = {};
  for (const key of SESSION_COUNT_KEYS) clean[key] = source[key];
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
  const roster = sessionCleanRoster(source.roster === undefined ? null : source.roster);
  const viewer = source.viewer;
  if (!session || !signUps || !players || attendees === undefined || waitlist === undefined || roster === undefined
      || !["signed_in", "can_check_in", "is_admin"].every((key) => sessionBoolean(viewer[key]))
      || (roster !== null) !== viewer.can_check_in) return null;
  // A pre-0027 detail has neither key. Missing permission always means a public list.
  const canViewLeaveReasons = sessionOwn(source, "can_view_leave_reasons") ? source.can_view_leave_reasons : false;
  if (!sessionBoolean(canViewLeaveReasons)) return null;
  const leaves = sessionCleanLeaves(sessionOwn(source, "leaves") ? source.leaves : [], canViewLeaveReasons, players, viewer.can_check_in);
  if (!leaves) return null;
  return { session, signUps, players, attendees, waitlist, roster, leaves, canViewLeaveReasons,
    viewer: { signedIn: viewer.signed_in, canCheckIn: viewer.can_check_in, isAdmin: viewer.is_admin } };
}

/** Sessions past kick-off that the viewer may finish, each with its attendance counts. */
export function sessionCleanToFinish(source) {
  if (!sessionObject(source) || !Array.isArray(source.sessions) || source.sessions.length > 50) return null;
  const sessions = [];
  const seen = new Set();
  for (const item of source.sessions) {
    const summary = sessionCleanSummary(item);
    const counts = summary ? sessionCleanCounts(item.counts) : null;
    if (!summary || !counts || seen.has(summary.id)) return null;
    seen.add(summary.id);
    sessions.push({ ...summary, counts });
  }
  return { sessions };
}

const sessionCents = (value) => Math.round(value * 100);

/** Who would be charged and who would not, as the database worked it out. */
export function sessionCleanPreview(source) {
  if (!sessionObject(source) || !Array.isArray(source.charged) || !Array.isArray(source.not_charged)
      || source.charged.length > SESSION_LIMITS.people || source.not_charged.length > SESSION_LIMITS.people
      || !sessionBoolean(source.can_finish) || !sessionBoolean(source.finished)) return null;
  const session = sessionCleanSummary(source.session);
  const money = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;
  if (!session || !money(source.fee) || !money(source.no_show_fee) || !money(source.total)
      || !sessionCount(source.players)) return null;
  const charged = [];
  const notCharged = [];
  const seen = new Set();
  for (const item of [...source.charged, ...source.not_charged]) {
    const player = sessionObject(item) ? sessionId(item.player_id) : null;
    const name = player ? sessionText(item.display_name, { maximum: 400 }) : { ok: false };
    if (!player || seen.has(player) || !name.ok || !sessionBoolean(item.unmarked)) return null;
    seen.add(player);
    if (charged.length < source.charged.length) {
      const payer = sessionText(item.payer_name, { nullable: true, maximum: 400 });
      if (!["game_fee", "no_show"].includes(item.kind) || !money(item.amount) || item.amount <= 0 || !payer.ok
          || !sessionBoolean(item.billable) || !sessionBoolean(item.via_guardian)) return null;
      // Only someone who played can be unmarked: an absence is always somebody's mark.
      if (item.unmarked && item.kind !== "game_fee") return null;
      charged.push({ player_id: player, display_name: name.value, kind: item.kind, amount: item.amount,
        billable: item.billable, payer_name: payer.value, via_guardian: item.via_guardian, unmarked: item.unmarked });
    } else {
      if (!["absent", "excused", "no_fee"].includes(item.reason) || (item.unmarked && item.reason !== "no_fee")) return null;
      notCharged.push({ player_id: player, display_name: name.value, reason: item.reason, unmarked: item.unmarked });
    }
  }
  // The total and the count must be the ones the lines add up to: they are sent back when finishing.
  if (source.players !== charged.length
      || sessionCents(source.total) !== charged.reduce((sum, line) => sum + sessionCents(line.amount), 0)) return null;
  return { session, fee: source.fee, noShowFee: source.no_show_fee, canFinish: source.can_finish,
    finished: source.finished, charged, notCharged, players: source.players, total: source.total };
}

/** A calendar date typed into a date field, "2026-12-31", or null. */
export function sessionDate(value) {
  if (typeof value !== "string" || !SESSION_DATE.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return year >= 2000 && year <= 2999 && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? value : null;
}

/** The calendar quarter that holds a date: { from: "2026-10-01", to: "2026-12-31" }. */
export function sessionQuarter(today) {
  const date = sessionDate(today);
  if (!date) return null;
  const [year, month] = date.split("-").map(Number);
  const first = Math.floor((month - 1) / 3) * 3 + 1;
  const last = new Date(Date.UTC(year, first + 2, 0)).getUTCDate();
  const two = (value) => String(value).padStart(2, "0");
  return { from: `${year}-${two(first)}-01`, to: `${year}-${two(first + 2)}-${two(last)}` };
}

/** Today's date at the club, whatever the timezone of the device. */
export function sessionClubToday(now = Date.now()) {
  const parts = sessionFormatter("America/Los_Angeles", { year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(new Date(now));
  const part = (type) => parts.find((entry) => entry.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** The attendance report as the database returned it, or null when anything is not as expected. */
export function sessionCleanReport(source) {
  if (!sessionObject(source) || !sessionDate(source.from) || !sessionDate(source.to)
      || !Array.isArray(source.sessions) || !Array.isArray(source.players)
      || source.sessions.length > 2000 || source.players.length > 5000) return null;
  const sessions = [];
  for (const item of source.sessions) {
    const id = sessionObject(item) ? sessionId(item.id) : null;
    const title = id ? sessionText(item.title) : { ok: false };
    if (!id || !title.ok || !SESSION_TYPES.includes(item.game_type) || !sessionDate(item.game_date)
        || !["published", "reg_closed", "completed", "locked"].includes(item.status) || !sessionBoolean(item.started)
        || !["signed_up", "played", "present", "absent", "excused", "unmarked", "late_cancels"].every((key) => sessionCount(item[key]))
        // The list is the attendance: whoever is marked present played, and so did the unmarked once it started.
        || item.played !== item.present + (item.started ? item.unmarked : 0)) return null;
    // Since migration 0014: of those who played, how many were in another club's team. A database
    // from before it does not say.
    const outside = item.outside === undefined ? 0 : item.outside;
    if (!sessionCount(outside) || outside > item.played) return null;
    sessions.push({ id, title: title.value, game_type: item.game_type, game_date: item.game_date, status: item.status,
      started: item.started, signed_up: item.signed_up, played: item.played, present: item.present, absent: item.absent,
      excused: item.excused, unmarked: item.unmarked, late_cancels: item.late_cancels, outside });
  }
  const players = [];
  for (const item of source.players) {
    const id = sessionObject(item) ? sessionId(item.player_id) : null;
    const name = id ? sessionText(item.display_name, { maximum: 400 }) : { ok: false };
    if (!id || !name.ok
        || !sessionBoolean(item.has_account)
        || !["pickup", "training", "games", "absent", "excused", "late_cancels"].every((key) => sessionCount(item[key]))) return null;
    // Since migration 0014: the sessions this player played in another club's team. They are in
    // none of the three counts above, so they are in no amount due.
    const outside = item.outside === undefined ? 0 : item.outside;
    if (!sessionCount(outside)) return null;
    players.push({ player_id: id, display_name: name.value, has_account: item.has_account, pickup: item.pickup,
      training: item.training, games: item.games, absent: item.absent, excused: item.excused,
      late_cancels: item.late_cancels, outside });
  }
  return { from: source.from, to: source.to, sessions, players };
}

// A spreadsheet treats a cell that starts with = + - or @ as a formula. Names come from members.
function sessionCsvCell(value) {
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** How many sessions a player of the report took part in, on the club's own lists and in other clubs' teams. */
export function sessionPlayedTotal(player) { return player.pickup + player.training + player.games + (player.outside || 0); }

/**
 * What a player of the report owes, in dollars: the sessions they played on the club's own lists,
 * of each type, times the price of one session of that type. A session played in another club's
 * team is that club's to charge for: it is counted, and adds nothing. `prices` is { pickup, training, friendly }, each a number of
 * dollars or null for "no price yet". null when the player played a type that has no price.
 */
export function sessionAmountDue(player, prices) {
  let cents = 0;
  for (const [count, type] of [[player.pickup, "pickup"], [player.training, "training"], [player.games, "friendly"]]) {
    if (!count) continue;
    const price = prices ? prices[type] : null;
    if (typeof price !== "number" || !Number.isFinite(price) || price < 0) return null;
    cents += count * Math.round(price * 100);
  }
  return cents / 100;
}

/** "$96.00" for an amount due, "$0.00" for nothing due, and a dash when it is not known. */
export function sessionAmountText(amount) {
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) return "—";
  const cents = Math.round(amount * 100);
  return `$${String(Math.floor(cents / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${String(cents % 100).padStart(2, "0")}`;
}

/** Where a session of the report stands. Its numbers are final only once it is finished. */
export function sessionReportState(session, finishing = true) {
  // Where sessions are not finished one by one, a session that has kicked off has been played.
  if (finishing !== true) return session.status === "locked" || session.started ? "Played" : "Not started";
  return session.status === "locked" ? "Finished" : session.started ? "Not finished" : "Not started";
}

/** The report's two tables as CSV text: one row per player, or one row per session. */
export function sessionReportCsv(report, table, prices = null, finishing = true) {
  // With prices, the players' table ends with what each player owes: a plain number, or nothing
  // when a session they played has no price.
  const due = (player) => { const amount = sessionAmountDue(player, prices); return amount === null ? "" : amount.toFixed(2); };
  const rows = table === "sessions"
    ? [["Date", "Session", "Type", "State", "Signed up", "Played", "Absent", "Excused", "Late cancellations", "Other clubs' teams"],
      ...report.sessions.map((session) => [session.game_date, session.title, sessionTypeLabel(session.game_type),
        sessionReportState(session, finishing), session.signed_up, session.played, session.absent, session.excused, session.late_cancels,
        session.outside || 0])]
    : [["Player", "Account", "Total played", "Pickup sessions", "Training sessions", "Games", "Absent", "Excused",
      "Late cancellations", "Other clubs' teams", ...(prices ? ["Amount due"] : [])],
      ...report.players.map((player) => [player.display_name, player.has_account ? "yes" : "no", sessionPlayedTotal(player),
        player.pickup, player.training, player.games, player.absent, player.excused, player.late_cancels, player.outside || 0,
        ...(prices ? [due(player)] : [])])];
  return rows.map((row) => row.map(sessionCsvCell).join(",")).join("\r\n") + "\r\n";
}

export function sessionAttendanceLabel(attendance) {
  return { present: "Present", absent: "Absent", excused: "Excused", unknown: "Not marked" }[attendance] || "Not marked";
}

/**
 * The roster's counts in one line. The club does not take roll: once a session has started,
 * everyone on its list played. An absence or an excuse recorded in the database is still counted.
 */
export function sessionCountsText(counts, started) {
  const exceptions = (counts.absent ? ` · Absent ${counts.absent}` : "") + (counts.excused ? ` · Excused ${counts.excused}` : "");
  return started === true
    ? `On the list ${counts.signed_up} · Played ${counts.present + counts.unmarked}${exceptions}`
    : `Signed up ${counts.signed_up}${exceptions}`;
}

/**
 * A finishing preview as people read it: who played and who did not, each list by name.
 * `charged` says the line carries an amount; a no-show fee belongs to someone who did not play.
 */
export function sessionPreviewGroups(preview) {
  const byName = (left, right) => (left.display_name < right.display_name ? -1 : left.display_name > right.display_name ? 1
    : left.player_id < right.player_id ? -1 : left.player_id > right.player_id ? 1 : 0);
  const played = [...preview.charged.filter((line) => line.kind === "game_fee").map((line) => ({ ...line, charged: true })),
    ...preview.notCharged.filter((line) => line.reason === "no_fee").map((line) => ({ ...line, charged: false }))].sort(byName);
  const notPlayed = [
    ...preview.charged.filter((line) => line.kind === "no_show").map((line) => ({ ...line, reason: "absent", charged: true })),
    ...preview.notCharged.filter((line) => line.reason !== "no_fee").map((line) => ({ ...line, charged: false }))].sort(byName);
  return { played, notPlayed };
}

/** One line of those who played: the amount, when the session has a fee. */
export function sessionPlayedText(line) {
  return line.charged ? sessionChargeText(line) : "";
}

/** Why someone on the list did not play, and what it costs when the session has a no-show fee. */
export function sessionNotPlayedText(line) {
  const why = { absent: "absent", excused: "excused" }[line.reason] || "";
  return line.charged ? `${why}, ${sessionChargeText(line)}` : why;
}

/** "$5.00", and where the charge goes when it is not the player's own account. */
export function sessionChargeText(line) {
  const amount = sessionFeeText(line.amount) + (line.kind === "no_show" ? " no-show fee" : "");
  if (!line.billable) return `${amount}, no account to bill: collect it in person`;
  if (line.via_guardian) return `${amount}, billed to ${line.payer_name?.trim() || "the parent's account"} (parent)`;
  return amount;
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

/**
 * The teams of a session a player may join. Whoever collects the money keeps the list (the
 * admins' rules of 2026-12-09): with `accountLists`, a name without an account (`by_name`) joins
 * another club's team only; an account joins any team.
 */
export function sessionTeamsFor(session, player, { accountLists = false } = {}) {
  const teams = Array.isArray(session?.teams) ? session.teams : [];
  return accountLists === true && player?.by_name === true ? teams.filter((team) => team.outside === true) : teams;
}

/**
 * The teams whose places a waiter for `teamId` is given (migration 0024). Another club's team is a
 * line of its own; the club's own teams share one line. [] for a waiter without a team, and for a
 * team the session does not have: such a waiter waits for the session.
 */
export function sessionWaitTeams(session, teamId) {
  const teams = Array.isArray(session?.teams) ? session.teams : [];
  const asked = teamId ? teams.find((team) => team.id === teamId) : null;
  if (!asked) return [];
  return asked.outside === true ? [asked] : teams.filter((team) => team.outside !== true);
}

/** The name of that line: "Reds", or "Blue / White" for the club's own teams. "" for the session's one line. */
export function sessionWaitLabel(session, teamId) {
  return sessionWaitTeams(session, teamId).map((team) => team.name.trim() || "Team").join(" / ");
}

/**
 * The lines a player may join now, each as { team_id, label }: one for the club's own teams when
 * none of them has a place (with a place in any of them the player is seated there), then one for
 * every other club's team that has no place. `joinable` are the teams the player may join
 * (sessionTeamsFor). None where the session keeps no waitlist.
 */
export function sessionWaitLines(session, joinable) {
  if (session?.waitlist_enabled !== true || !Array.isArray(joinable)) return [];
  const full = (team) => team.taken >= team.capacity;
  const own = joinable.filter((team) => team.outside !== true);
  const lines = own.length && own.every(full) ? [{ team_id: own[0].id, label: sessionWaitLabel(session, own[0].id) }] : [];
  for (const team of joinable) {
    if (team.outside === true && full(team)) lines.push({ team_id: team.id, label: sessionWaitLabel(session, team.id) });
  }
  return lines;
}

/** Where a waiter for a team stands, in one sentence. `label` names the line (sessionWaitLabel). */
export function sessionWaitText(player, position, label) {
  const name = player.display_name.trim() || "This player";
  return player.is_self
    ? `You're number ${position} on the waitlist for ${label}. If a place opens you move in automatically.`
    : `${name} is number ${position} on the waitlist for ${label}. If a place opens they move in automatically.`;
}

/**
 * Whether a name without an account may be added to this session at all: with `accountLists`,
 * only where another club has a team. A game, a training and a pickup of the club's own teams
 * are then for registered players.
 */
export function sessionNamesAllowed(session, { accountLists = false } = {}) {
  return accountLists !== true || (Array.isArray(session?.teams) && session.teams.some((team) => team.outside === true));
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
  // A cancelled session keeps its sign-ups for the record, but nobody is "in" any more.
  if (session.status === "cancelled" && choice.state !== "none") {
    const before = choice.state === "in" ? "had a place" : (player.is_self ? "were on the waitlist" : "was on the waitlist");
    return `${player.is_self ? "You" : name} ${before}. This session is cancelled.`;
  }
  // The list is locked at kick-off: whoever is on it stays on it, and whoever was waiting is not on it.
  if (choice.state === "in") return (player.is_self ? "You're in." : `${name} is in.`) + (session.started ? " The list is locked." : "");
  if (choice.state === "waiting") {
    if (session.started) {
      return player.is_self ? "You were on the waitlist at kick-off, so you are not on the list."
        : `${name} was on the waitlist at kick-off, so is not on the list.`;
    }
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

/**
 * What to say after a sign-up or a cancellation, from what the database answered. With the
 * `session`, a wait for a team (migration 0024) names the line.
 */
export function sessionResultText(result, player, session = null) {
  const name = player.display_name.trim() || "This player";
  if (result.status === "registered") return player.is_self ? "You're in." : `${name} is in.`;
  if (result.status === "waitlisted") {
    const line = session && result.waitingTeamId ? sessionWaitLabel(session, result.waitingTeamId) : "";
    if (line) {
      return player.is_self
        ? `No place in ${line} right now. You're number ${result.waitlistPosition} on the waitlist, and you move in automatically if a place opens there.`
        : `No place in ${line} right now. ${name} is number ${result.waitlistPosition} on the waitlist, and moves in automatically if a place opens there.`;
    }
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
    case "not_started": return "A session can be finished only after kick-off.";
    case "changed": return "Attendance changed after this preview was shown. Check the new preview before finishing.";
    case "period_closed": return "This session's date is in a quarter that is already closed, so it can no longer be finished.";
    case "guest_unconfirmed": return "We could not confirm that the guest was added. Search for the name before adding it again, so the guest is not recorded twice.";
    case "guest_not_added": return "The guest was recorded but could not be added to this session. Find them by name above and add them; do not record them again.";
    case "team_full": return "That team is full. Pick another team.";
    case "account_required": return "This list is for registered players. Sign in to sign up.";
    case "names_busy": return "Too many names were added in a short time. Sign in to sign up, or ask an organiser to add you.";
    case "no_device": return "This browser cannot remember a name. Sign in to sign up.";
    case "invalid_reason": return "Enter a reason of 1 to 120 characters.";
    case "invalid_name": return "Type a name of 1 to 40 characters.";
    case "invalid_range": return "Choose a start date and an end date, at most a year apart.";
    case "invalid_session": return "That did not work. Reload and try again.";
    case "unconfirmed": return "We could not confirm that change. Reload to see where the sign-up stands. Trying again is safe.";
    default: return reading
      ? "Sessions could not be loaded. Check your connection and reload."
      : "That did not work. Check your connection and reload.";
  }
}

// How many colours an avatar can have. The stylesheet has one rule for each: app-avatar-0 to app-avatar-7.
const SESSION_AVATAR_TONES = 8;

/**
 * What stands in a player's round avatar where there is no photo: two characters from the name,
 * and which of the eight colours it has. The same name always gets the same characters and colour.
 *   "Sam Example" -> "SE"    the first letters of the first and the last word
 *   "Robin"       -> "Ro"    one word: its first two letters
 *   a name in Chinese characters -> its last two characters
 */
export function sessionAvatar(name) {
  const text = typeof name === "string" ? name.replace(/\s+/g, " ").trim() : "";
  const han = text.match(/[\u3400-\u9fff\uf900-\ufaff]/g);
  let shown = "?";
  if (han) shown = han.slice(-2).join("");
  else {
    const words = text.split(/[\s\-_.]+/)
      .map((word) => [...word].filter((character) => /[\p{L}\p{N}]/u.test(character)))
      .filter((letters) => letters.length > 0);
    if (words.length >= 2) shown = (words[0][0] + words[words.length - 1][0]).toUpperCase();
    else if (words.length === 1) shown = words[0][0].toUpperCase() + (words[0][1] || "").toLowerCase();
  }
  let sum = 0;
  for (const character of text.toLowerCase()) sum = (sum * 31 + character.codePointAt(0)) % 1000003;
  return { text: shown, tone: sum % SESSION_AVATAR_TONES };
}

/**
 * Whether a sign-up list already carries this name: the name as the list shows it, or null.
 * Names are compared as a person reads them: capitals, and the spaces around and between the
 * words, make no difference. An entry's Chinese name counts as its name too.
 */
export function sessionNameOnList(name, people) {
  const tidy = (text) => (typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "");
  const fold = (text) => tidy(text).normalize("NFKC").toLowerCase();
  const wanted = fold(name);
  if (!wanted || !Array.isArray(people)) return null;
  for (const entry of people) {
    if (fold(entry?.display_name) === wanted) return tidy(entry.display_name);
    if (fold(entry?.chinese_name) === wanted) return tidy(entry.chinese_name);
  }
  return null;
}

/** A name as it will be stored: one line, 1 to 40 characters. null when it cannot be used. */
export function sessionListName(text) {
  if (typeof text !== "string") return null;
  const name = text.replace(/\s+/g, " ").trim();
  return name.length >= 1 && name.length <= 40 && !/[\u0000-\u001f\u007f-\u009f]/.test(name) ? name : null;
}

function sessionNewId() {
  const crypto = globalThis.crypto;
  if (typeof crypto?.randomUUID === "function") return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40; bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// `device` remembers this phone's secret for names added without an account (js/device.js):
// get() returns it or null, ensure() creates one. `newId` makes the id of a new name.
export function createSessionService({ client, isCurrent = () => true, device = null, newId = sessionNewId }) {
  if (!client || typeof client.rpc !== "function") throw sessionError("load_failed");
  let writing = false;
  const pendingNames = new Map();   // a typed name keeps its id until its sign-up is confirmed
  const secret = () => { try { return device?.get?.() || null; } catch { return null; } };

  function live(signal, sent = false) {
    let current = false;
    try { current = isCurrent() === true && !signal?.aborted; } catch { /* fail closed */ }
    if (!current) throw sessionError(sent ? "unconfirmed" : "stale_request");
  }

  // Database refusals, by the names migration 0006 raises.
  function refusal(error) {
    if (!error) return null;
    // A name without an account on a list that is for registered players. Migration 0013 raises
    // it; the pages do not offer the button, so it is met only by a page that was open while a
    // session's teams changed.
    if (error.message === "session_invalid_reason") return "invalid_reason";
    if (error.message === "session_account_required") return "account_required";
    if (error.code === "42501") return "access_denied";
    if (error.code === "22023") return "invalid_session";
    if (error.code === "P0001") {
      return { session_not_found: "not_found", session_closed: "closed", session_full: "full",
        session_conflict: "conflict", session_not_started: "not_started", session_changed: "changed",
        session_team_full: "team_full", session_busy: "names_busy" }[error.message] || null;
    }
    if (error.code === "23514" && error.message === "billing_history_closed") return "period_closed";
    return null;
  }

  // One staff write at a time, shared with sign-up and cancel. Each of these is safe to repeat.
  async function staffChange(name, parameters, signal, clean) {
    live(signal);
    if (writing) throw sessionError("busy");
    writing = true;
    try {
      const result = clean(await call(name, parameters, signal, true));
      if (!result) throw sessionError("unconfirmed");
      return result;
    } finally { writing = false; }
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

  // One sign-up change. `build` makes the parameters once the ids are known to be well formed.
  async function change(name, session, player, team, signal, statuses, build) {
    const sessionKey = sessionId(session);
    const playerKey = sessionId(player);
    const teamKey = team === null || team === undefined ? null : sessionId(team);
    if (!sessionKey || !playerKey || (team !== null && team !== undefined && !teamKey)) throw sessionError("invalid_session");
    live(signal);
    if (writing) throw sessionError("busy");
    writing = true;
    try {
      const data = await call(name, build(sessionKey, playerKey, teamKey), signal, true);
      const position = sessionObject(data) ? data.waitlist_position : undefined;
      const placed = sessionObject(data) ? sessionTeamId(data.team_id) : { ok: false };
      // Since migration 0024: the team a waiter waits for. A database from before it says nothing.
      const waited = sessionObject(data) ? sessionTeamId(data.waiting_team_id === undefined ? null : data.waiting_team_id) : { ok: false };
      if (!sessionObject(data) || sessionId(data.player_id) !== playerKey || !statuses.includes(data.status)
          || !sessionBoolean(data.late_cancel) || !placed.ok || (data.status !== "registered" && placed.value !== null)
          || !waited.ok || (data.status !== "waitlisted" && waited.value !== null)
          || (data.status === "waitlisted" ? !(Number.isInteger(position) && position >= 1) : position !== null)) {
        throw sessionError("unconfirmed");
      }
      return { playerId: playerKey, status: data.status, waitlistPosition: position, teamId: placed.value,
        lateCancel: data.late_cancel, ...(waited.value ? { waitingTeamId: waited.value } : {}) };
    } finally { writing = false; }
  }

  // The counts an organiser's change returns, with the session's limit and its teams.
  function organised(playerKey) {
    return (data) => {
      const counts = sessionCleanCounts(data);
      const capacity = sessionObject(data) ? data.capacity : undefined;
      const teams = sessionObject(data) ? sessionCleanTeams(data.teams) : null;
      if (!counts || !teams || sessionId(data.player_id) !== playerKey
          || !(capacity === null || (Number.isInteger(capacity) && capacity >= 1))) return null;
      return { ...counts, capacity, teams };
    };
  }

  return {
    /** Open sessions that have not started, twenty to a page. Works signed out. */
    async list({ offset = 0, signal } = {}) {
      if (!Number.isInteger(offset) || offset < 0 || offset > SESSION_LIMITS.offset) throw sessionError("invalid_session");
      const clean = sessionCleanList(await call("list_sessions", { p_offset: offset, p_device: secret() }, signal, false));
      if (!clean) throw sessionError("load_failed");
      return clean;
    },

    /** One session, with names only for viewers the database allows. Works signed out. */
    async detail(session, { signal } = {}) {
      const key = sessionId(session);
      if (!key) throw sessionError("not_found");
      const clean = sessionCleanDetail(await call("session_detail", { p_session: key, p_device: secret() }, signal, false));
      if (!clean || clean.session.id !== key) throw sessionError("load_failed");
      return clean;
    },

    /**
     * Take a place, or a waitlist spot when full, with an account. `team` names the team to join
     * in a session with teams; with none, the emptiest is chosen. Repeating it returns the same
     * sign-up; with another team it changes team.
     */
    signUp(session, player, { team = null, signal } = {}) {
      return change("sign_up_for_session", session, player, team, signal, ["registered", "waitlisted"],
        (p_session, p_player, p_team) => ({ p_session, p_player, p_team }));
    },

    /** Give a place or a place in line back, with a reason visible to the session. */
    cancel(session, player, { reason, signal } = {}) {
      return change("leave_session", session, player, null, signal, ["cancelled"],
        (p_session, p_player) => ({ p_session, p_player, p_reason: sessionReason(reason), p_device: null }));
    },

    /** Administrative correction only, not personal leave. The database checks both parties. */
    removePlayer(session, player, { signal } = {}) {
      return change("cancel_session_sign_up", session, player, null, signal, ["cancelled"],
        (p_session, p_player) => ({ p_session, p_player }));
    },

    /**
     * Put a name on the list without an account. `player` is a name this phone added before; with
     * none, `name` is added as a new one. The phone remembers it, so only this phone and the
     * admins can take it off again. Safe to repeat: the same name keeps its id until confirmed.
     */
    async signUpByName(session, { player = null, name = "", team = null, signal } = {}) {
      let playerKey = player === null ? null : sessionId(player);
      const typed = player === null ? sessionListName(name) : "";
      if (player === null && !typed) throw sessionError("invalid_name");
      if (player !== null && !playerKey) throw sessionError("invalid_session");
      let phone = null;
      try { phone = device?.ensure?.() || null; } catch { phone = null; }
      if (!phone) throw sessionError("no_device");
      if (!playerKey) {
        if (!pendingNames.has(typed)) pendingNames.set(typed, sessionId(newId()));
        playerKey = pendingNames.get(typed);
      }
      const result = await change("sign_up_by_name", session, playerKey, team, signal, ["registered", "waitlisted"],
        (p_session, p_player, p_team) => ({ p_session, p_device: phone, p_player, p_name: typed, p_team }));
      pendingNames.delete(typed);
      return result;
    },

    /** Take a name this phone added off the list. Repeating it changes nothing. */
    async cancelByName(session, player, { reason, signal } = {}) {
      const phone = secret();
      if (!phone) throw sessionError("access_denied");
      return change("leave_session", session, player, null, signal, ["cancelled"],
        (p_session, p_player) => ({ p_session, p_player, p_reason: sessionReason(reason), p_device: phone }));
    },

    /** Sessions past kick-off that this account may finish. Empty for everyone else. */
    async toFinish({ signal } = {}) {
      const clean = sessionCleanToFinish(await call("list_sessions_to_finish", {}, signal, false));
      if (!clean) throw sessionError("load_failed");
      return clean;
    },

    /** Attendance between two dates, counted by the database. Admins only. */
    async report(from, to, { signal } = {}) {
      const start = sessionDate(from);
      const end = sessionDate(to);
      if (!start || !end || end < start || (Date.parse(end) - Date.parse(start)) / 86400000 > 366) throw sessionError("invalid_range");
      const clean = sessionCleanReport(await call("attendance_report", { p_from: start, p_to: end }, signal, false));
      if (!clean || clean.from !== start || clean.to !== end) throw sessionError("load_failed");
      return clean;
    },

    /** Mark signed-up players present, absent, excused or not marked. Admins and captains. */
    mark(session, players, attendance, { signal } = {}) {
      const key = sessionId(session);
      const ids = Array.isArray(players) ? players.map(sessionId) : [];
      if (!key || ids.length < 1 || ids.length > 500 || ids.includes(null) || new Set(ids).size !== ids.length
          || !SESSION_ATTENDANCE.includes(attendance)) return Promise.reject(sessionError("invalid_session"));
      return staffChange("mark_session_attendance", { p_session: key, p_players: ids, p_attendance: attendance },
        signal, sessionCleanCounts);
    },

    /**
     * Put someone on the list: a member, a waiting player or a guest. Admins only. `present` also
     * marks them present. A full session grows by one, in that team when it has teams.
     */
    addPlayer(session, player, { team = null, present = false, signal } = {}) {
      const key = sessionId(session);
      const playerKey = sessionId(player);
      const teamKey = team === null ? null : sessionId(team);
      if (!key || !playerKey || (team !== null && !teamKey) || !sessionBoolean(present)) {
        return Promise.reject(sessionError("invalid_session"));
      }
      return staffChange("add_session_player", { p_session: key, p_player: playerKey, p_team: teamKey, p_present: present },
        signal, organised(playerKey));
    },

    /** Move a signed-up or waiting player into a team. Admins and the session's captains. */
    move(session, player, team, { signal } = {}) {
      const key = sessionId(session);
      const playerKey = sessionId(player);
      const teamKey = sessionId(team);
      if (!key || !playerKey || !teamKey) return Promise.reject(sessionError("invalid_session"));
      return staffChange("move_session_player", { p_session: key, p_player: playerKey, p_team: teamKey },
        signal, organised(playerKey));
    },

    /** Who would be charged, how much and why. Nothing is written. */
    async preview(session, { signal } = {}) {
      const key = sessionId(session);
      if (!key) throw sessionError("not_found");
      const clean = sessionCleanPreview(await call("preview_session_charges", { p_session: key }, signal, false));
      if (!clean || clean.session.id !== key) throw sessionError("load_failed");
      return clean;
    },

    /**
     * Finish the session: write the charges and lock it. `players` and `total` are the numbers the
     * preview showed; if attendance changed since, the database refuses and nothing is written.
     */
    finish(session, players, total, { signal } = {}) {
      const key = sessionId(session);
      if (!key || !sessionCount(players) || typeof total !== "number" || !Number.isFinite(total) || total < 0) {
        return Promise.reject(sessionError("invalid_session"));
      }
      return staffChange("finalise_session", { p_session: key, p_expected_players: players, p_expected_total: total },
        signal, (data) => {
          if (!sessionObject(data) || data.status !== "locked" || !sessionBoolean(data.already_finished)
              || !sessionCount(data.players) || typeof data.total !== "number" || !Number.isFinite(data.total)
              || data.total < 0) return null;
          return { alreadyFinished: data.already_finished, players: data.players, total: data.total };
        });
    },
  };
}

// One character is enough to search for when it is a Chinese, Japanese or Korean one: a family
// name is often a single character. Of Latin letters, digits and signs it takes two.
const SESSION_ONE_IS_ENOUGH = /^[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]$/;

/** A name typed by an admin, as a LIKE pattern that matches it anywhere and nothing else. */
export function sessionNamePattern(text) {
  if (typeof text !== "string") return null;
  const wanted = text.trim().replace(/\s+/g, " ");
  if ((wanted.length < 2 && !SESSION_ONE_IS_ENOUGH.test(wanted)) || wanted.length > 80
      || /[\u0000-\u001f\u007f-\u009f]/.test(wanted)) return null;
  return `%${wanted.replace(/[\\%_]/g, "\\$&")}%`;
}

/** A guest's name as it will be stored, or null when it cannot be used. */
export function sessionGuestName(text) {
  if (typeof text !== "string") return null;
  const name = text.trim().replace(/\s+/g, " ");
  return name.length >= 1 && name.length <= 120 && !/[\u0000-\u001f\u007f-\u009f]/.test(name) ? name : null;
}

// Finding a member and recording a guest at check-in. Only admins can do either: the released
// row-level rules let nobody else read the player list or add an identity for someone else.
export function createSessionPeopleService({ client, isCurrent = () => true }) {
  if (!client || typeof client.from !== "function") throw sessionError("load_failed");

  function live(signal, sent = false) {
    let current = false;
    try { current = isCurrent() === true && !signal?.aborted; } catch { /* fail closed */ }
    if (!current) throw sessionError(sent ? "unconfirmed" : "stale_request");
  }
  const bound = (query, signal) => signal && typeof query?.abortSignal === "function" ? query.abortSignal(signal) : query;
  // `chinese_name` is there when it was asked for: null where the player gave none.
  const person = (row) => {
    const id = sessionObject(row) ? sessionId(row.id) : null;
    if (!id || typeof row.display_name !== "string" || row.display_name.length > 400) return null;
    if (row.chinese_name === undefined) return { id, display_name: row.display_name };
    const chinese = row.chinese_name === null ? null : sessionChineseName(row.chinese_name);
    if (row.chinese_name !== null && chinese === null) return null;
    return { id, display_name: row.display_name, chinese_name: chinese };
  };

  return {
    /** Up to twenty players whose name, or whose Chinese name, contains the text. */
    async find(text, { signal } = {}) {
      const pattern = sessionNamePattern(text);
      if (!pattern) throw sessionError("invalid_session");
      const search = async (column) => {
        live(signal);
        let response;
        try {
          response = await bound(client.from("players").select("id,display_name,chinese_name").ilike(column, pattern)
            .order("display_name", { ascending: true }).order("id", { ascending: true }).limit(20), signal);
        } catch { live(signal); throw sessionError("load_failed"); }
        live(signal);
        if (response?.error?.code === "42501") throw sessionError("access_denied");
        if (!response || response.error || !Array.isArray(response.data) || response.data.length > 20) throw sessionError("load_failed");
        const people = response.data.map(person);
        if (people.includes(null)) throw sessionError("load_failed");
        return people;
      };
      // Each player once, whichever of the two names matched; in the order of the names on the lists.
      const found = new Map();
      for (const one of [...await search("display_name"), ...await search("chinese_name")]) found.set(one.id, one);
      return [...found.values()].sort((left, right) => left.display_name.localeCompare(right.display_name)
        || (left.id < right.id ? -1 : 1)).slice(0, 20);
    },

    /** Record a guest who has no account. Not safe to repeat: a second call adds a second guest. */
    async addGuest(text, { signal } = {}) {
      const name = sessionGuestName(text);
      if (!name) throw sessionError("invalid_session");
      live(signal);
      let response;
      try {
        response = await bound(client.from("players").insert({ display_name: name }).select("id,display_name").single(), signal);
      } catch { throw sessionError("guest_unconfirmed"); }
      live(signal, true);
      if (response?.error?.code === "42501") throw sessionError("access_denied");
      if (response?.error && ["22023", "23514", "23502"].includes(response.error.code)) throw sessionError("invalid_session");
      const guest = response && !response.error ? person(response.data) : null;
      if (!guest || guest.display_name !== name) throw sessionError("guest_unconfirmed");
      return guest;
    },
  };
}
