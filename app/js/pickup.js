// The data side of the "Manage pickup" screen. It has three jobs.
//
// 1. Times. An organiser types local times at the venue ("Thursday, 7:55 pm"); the database stores
//    instants. pickupLocalToInstant and pickupLocalInput convert between the two in the game's time
//    zone, never the browser's, and refuse a local time that does not exist, or exists twice, on a
//    night the clocks change.
//
// 2. Checks. validatePickupDetails says what is wrong with a form before anything is sent. The same
//    checks read every row the database returns: a row that is not exactly what the screen expects
//    is refused whole, never shown half understood.
//
// 3. The four calls: options, list, save, transition. The database functions decide who may do what
//    and make each change in one step, only if the game is still as it was last read. Nothing here
//    reads or writes a table directly.
//
// One rule runs through the two calls that change something. When an answer is lost or cannot be
// read, the change may or may not have been made. The service then refuses every further change
// ("save_unconfirmed") until the list has been read again, so that nobody repeats a change blind.

export const PICKUP_LIMITS = Object.freeze({
  page: 20, title: 200, field_label: 200, kit_color: 100, notes: 4000,
  reason: 2000, capacity: 10000, fee: 99999999.99, options: 1000, opponent: 100, address: 200,
});

const PICKUP_TEXT_FIELDS = ["title", "field_label", "kit_color", "notes"];
const PICKUP_TIME_FIELDS = ["gather_time", "start_time", "end_time", "registration_opens_at", "registration_closes_at"];
// A game's details, as save_pickup_game takes them. A fee override is extra: only an admin sends it.
const PICKUP_DETAIL_FIELDS = [
  "team_id", "venue_id", "title", "field_label", "timezone", "gather_time",
  "start_time", "end_time", "capacity", "registration_opens_at",
  "registration_closes_at", "kit_color", "notes",
];
// What a session carries beside those details since migration 0012: who the game is against, and an
// address typed for this one session. They are sent with the details when the caller has them, are
// not in the database's answer to a save, and are read from the organisers' list.
const PICKUP_EXTRA_FIELDS = ["opponent", "address"];

/**
 * A game's details as save() takes them, read from the game as the list has it, with `changes` in
 * their place: for a change of one detail outside the form. The opponent, the address, the fee and
 * the teams are not among them, and so stay as they are.
 */
export function pickupDetailsOf(row, changes = {}) {
  const details = {};
  for (const field of PICKUP_DETAIL_FIELDS) details[field] = row?.[field] ?? null;
  return { ...details, ...changes };
}
// Everything a row from the database carries, in the order the screen keeps it.
const PICKUP_ROW_FIELDS = [
  "id", "team_id", "venue_id", "title", "field_label", "timezone", "gather_time",
  "start_time", "end_time", "game_date", "capacity", "registration_opens_at",
  "registration_closes_at", "kit_color", "notes", "fee_override", "status",
  "cancellation_reason", "updated_at", "created_at",
];
const PICKUP_STATUSES = ["draft", "published", "reg_closed", "completed", "locked", "cancelled"];
// A game can be edited, closed or cancelled until it is completed, locked or cancelled.
const PICKUP_OPEN_STATUSES = ["draft", "published", "reg_closed"];
// What each action needs the game to be, and what it makes of it.
const PICKUP_ACTIONS = {
  publish: { from: ["draft"], to: "published" },
  close: { from: ["published"], to: "reg_closed" },
  cancel: { from: PICKUP_OPEN_STATUSES, to: "cancelled" },
};
// Refusals of the database that mean "these details cannot be saved": a bad value, a broken rule,
// a team or venue that is gone.
const PICKUP_REJECTED_CODES = ["22023", "22007", "22008", "23514", "23503"];

// ---------------------------------------------------------------------------------------------
// Small checks

const PICKUP_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const pickupHas = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const pickupIsObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
/** The id in lower case, or null when the value is not an id. */
const pickupId = (value) => typeof value === "string" && PICKUP_UUID.test(value) ? value.toLowerCase() : null;
/** Length as a person counts it: an emoji is one character. */
const pickupLength = (value) => [...value].length;
/** Half of a character pair on its own: text that was cut in the middle of a character. */
const pickupHasBrokenCharacter = (value) => [...value].some((character) => character.length === 1
  && character.charCodeAt(0) >= 0xd800 && character.charCodeAt(0) <= 0xdfff);
/** Control characters a field must not hold. Notes and reasons may hold line breaks and tabs. */
const pickupControlCharacters = (field) => ["notes", "reason"].includes(field)
  ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/ : /[\u0000-\u001f\u007f-\u009f]/;

/** Every failure of this module is an Error with a `code`, and `fields` when a form can show them. */
function pickupError(code, fields) {
  const error = new Error(code);
  error.code = code;
  if (fields) error.fields = { ...fields };
  return error;
}

// ---------------------------------------------------------------------------------------------
// Times

/** Whether the numbers name a real date and time of day, in the years 1 to 9999. */
function pickupIsCalendarTime(year, month, day, hour = 0, minute = 0, second = 0) {
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return year >= 1 && year <= 9999 && month >= 1 && month <= 12 && day >= 1
    && day <= days[month - 1] && hour >= 0 && hour < 24 && minute >= 0 && minute < 60 && second >= 0 && second < 60;
}

/** Milliseconds since 1970 for [year, month, day, hour, minute, second] read as UTC. */
function pickupUtcMillis(parts) {
  // Date.UTC reads the years 0 to 99 as 1900 to 1999; setting the full year avoids that.
  const date = new Date(0);
  date.setUTCFullYear(parts[0], parts[1] - 1, parts[2]);
  date.setUTCHours(parts[3] || 0, parts[4] || 0, parts[5] || 0, 0);
  return date.getTime();
}

/**
 * An instant as the database writes it ("2026-10-04T17:00:00.123456+00:00"), read exactly:
 * { seconds, micros, fraction }, or null when the text is not such an instant. JavaScript's Date
 * keeps milliseconds only, so the fraction is carried beside it and never rounded.
 */
function pickupInstant(value) {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(?:Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if (!match) return null;
  const parts = match.slice(1, 7).map(Number);
  if (!pickupIsCalendarTime(...parts) || Number(match[9] || 0) > 23 || Number(match[10] || 0) > 59) return null;
  const offset = (Number(match[9] || 0) * 60 + Number(match[10] || 0)) * (match[8] === "-" ? -1 : 1);
  const seconds = pickupUtcMillis(parts) / 1000 - offset * 60;
  const micros = Number((match[7] || "").padEnd(6, "0"));
  const utcYear = new Date(seconds * 1000).getUTCFullYear();
  if (utcYear < 1 || utcYear > 9999) return null;
  return { seconds, micros, fraction: match[7] || "" };
}

/** Negative, zero or positive as the first instant is before, at or after the second. */
function pickupCompareInstants(left, right) {
  const a = pickupInstant(left);
  const b = pickupInstant(right);
  return a.seconds === b.seconds ? a.micros - b.micros : a.seconds - b.seconds;
}

const pickupClocks = new Map();          // time zone name -> its clock (at most 32 kept)
const pickupClockEras = new WeakMap();   // clock -> how it writes the era of the year 1970

/**
 * The browser's clock for a time zone: an Intl formatter that splits an instant into the date and
 * time of day there. Throws "invalid_pickup" for a name the browser does not know. The database
 * checks the name again on its side.
 */
function pickupClock(timezone) {
  // Names look like "America/Los_Angeles"; old single names such as "CET" exist too. A raw offset
  // ("+08:00") is not a time zone: it knows nothing of clock changes.
  if (typeof timezone !== "string" || timezone.length > 100
    || !/^[A-Za-z_][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/.test(timezone)) {
    throw pickupError("invalid_pickup", { _form: "Choose a valid IANA timezone, such as America/Los_Angeles." });
  }
  if (pickupClocks.has(timezone)) return pickupClocks.get(timezone);
  try {
    // The Gregorian calendar with Latin digits, whatever the browser's language, so that the parts
    // are the numbers the database uses. The era is asked for to tell the year 5 from 5 BC.
    const clock = new Intl.DateTimeFormat("en-CA-u-nu-latn", {
      calendar: "gregory", timeZone: timezone, era: "short", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    });
    // Browsers word the era differently ("AD", "CE"). Whatever this clock calls the era of 1970 is
    // the era every accepted date must have.
    const era = clock.formatToParts(new Date(0)).find((part) => part.type === "era")?.value;
    if (typeof era !== "string" || !era) throw new Error("Era unavailable");
    pickupClockEras.set(clock, era);
    if (pickupClocks.size >= 32) pickupClocks.delete(pickupClocks.keys().next().value);
    pickupClocks.set(timezone, clock);
    return clock;
  } catch {
    throw pickupError("invalid_pickup", { _form: "This timezone is unavailable. Choose a valid IANA timezone." });
  }
}

/** [year, month, day, hour, minute, second] of an instant (milliseconds) on a time zone's clock. */
function pickupClockParts(millis, clock) {
  const found = {};
  for (const part of clock.formatToParts(new Date(millis))) {
    if (part.type === "era") found.era = part.value;
    if (["year", "month", "day", "hour", "minute", "second"].includes(part.type)) found[part.type] = Number(part.value);
  }
  const parts = [found.year, found.month, found.day, found.hour, found.minute, found.second];
  if (!pickupClockEras.has(clock) || found.era !== pickupClockEras.get(clock)
    || !pickupIsCalendarTime(...parts)) throw pickupError("invalid_pickup", { _form: "Choose a date from year 0001 through 9999." });
  return parts;
}

/** The text a date-and-time field holds: "2026-10-04T10:00", with seconds only when there are some. */
function pickupFieldText(parts, fraction = "") {
  const [year, month, day, hour, minute, second] = parts.map((part, index) => String(part).padStart(index === 0 ? 4 : 2, "0"));
  const trimmed = fraction.replace(/0+$/, "");
  return `${year}-${month}-${day}T${hour}:${minute}` + (second !== "00" || trimmed ? `:${second}${trimmed ? "." + trimmed : ""}` : "");
}

/** A stored instant as the text of a date-and-time field, in the given time zone. "" for none. */
export function pickupLocalInput(timestamp, timezone) {
  if (timestamp === null || timestamp === "") return "";
  const instant = pickupInstant(timestamp);
  if (!instant) throw pickupError("invalid_pickup", { _form: "Reload the game before editing its times." });
  return pickupFieldText(pickupClockParts(instant.seconds * 1000, pickupClock(timezone)), instant.fraction);
}

/**
 * The text of a date-and-time field, read in the given time zone, as an instant ("…Z").
 * Throws "invalid_pickup" when that local time does not exist there (clocks went forward) or
 * exists twice (clocks went back): the organiser has to choose another time.
 */
export function pickupLocalToInstant(value, timezone) {
  const clock = pickupClock(timezone);
  const match = typeof value === "string" && /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?$/.exec(value);
  if (!match) throw pickupError("invalid_pickup", { _form: "Enter a valid local date and time." });
  const parts = match.slice(1, 7).map((part) => Number(part || 0));
  if (!pickupIsCalendarTime(...parts)) throw pickupError("invalid_pickup", { _form: "Enter a valid local date and time." });
  // The typed time, read as if it were UTC. The real instant is this minus the zone's offset from
  // UTC, and that offset is what has to be found.
  const naive = pickupUtcMillis(parts);
  // Every offset the zone uses within two days of the typed time: one normally, two around a
  // change of clocks (also changes that are not a whole hour, or that skip a day).
  const offsets = new Set();
  for (let hours = -48; hours <= 48; hours += 1) {
    const sample = naive + hours * 3600000;
    const year = new Date(sample).getUTCFullYear();
    if (year < 1 || year > 9999) continue;
    try { offsets.add(pickupUtcMillis(pickupClockParts(sample, clock)) - sample); } catch { /* outside the years 1 to 9999 */ }
  }
  // An offset is right when the instant it gives shows the typed time on the zone's clock.
  // None is right: the time was skipped. Two are right: the time happened twice.
  const matches = [];
  for (const offset of offsets) {
    const candidate = naive - offset;
    try {
      if (pickupClockParts(candidate, clock).every((part, index) => part === parts[index])) matches.push(candidate);
    } catch { /* outside the years 1 to 9999 */ }
  }
  if (!matches.length) throw pickupError("invalid_pickup", { _form: "This local time does not exist in the chosen timezone. Choose another time." });
  if (matches.length !== 1) throw pickupError("invalid_pickup", { _form: "This local time occurs twice during a clock change. Choose an unambiguous time." });
  const instant = new Date(matches[0]).toISOString().slice(0, 19) + (match[7] ? "." + match[7] : "") + "Z";
  if (!pickupInstant(instant)) throw pickupError("invalid_pickup", { _form: "Choose a date from year 0001 through 9999." });
  return instant;
}

/** A local date-time field value moved by whole days, keeping the time of day: for a copy on a new date. */
export function pickupShiftLocal(value, days) {
  const match = typeof value === "string" && /^(\d{4})-(\d{2})-(\d{2})(T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?)$/.exec(value);
  if (!match || !Number.isInteger(days) || !pickupIsCalendarTime(Number(match[1]), Number(match[2]), Number(match[3]))) return "";
  const moved = new Date(0);
  moved.setUTCFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days);
  const year = moved.getUTCFullYear();
  if (year < 1 || year > 9999) return "";
  return `${String(year).padStart(4, "0")}-${String(moved.getUTCMonth() + 1).padStart(2, "0")}-${
    String(moved.getUTCDate()).padStart(2, "0")}${match[4]}`;
}

// ---------------------------------------------------------------------------------------------
// The details of a game

/**
 * Text typed into a field: trimmed, or null when empty. A problem is written into `errors` and
 * undefined is returned.
 */
function pickupTypedText(value, field, errors, required = false) {
  if (value !== null && value !== undefined && typeof value !== "string") {
    errors[field] = "Enter text for this field.";
    return undefined;
  }
  const text = typeof value === "string" ? value.trim() : "";
  if (required && !text) errors[field] = field === "reason" ? "Enter a reason for cancelling this game." : "Enter a game title.";
  else if (pickupLength(text) > PICKUP_LIMITS[field]) errors[field] = `Use ${PICKUP_LIMITS[field]} characters or fewer.`;
  else if (pickupControlCharacters(field).test(text) || pickupHasBrokenCharacter(text)) errors[field] = "Remove unsupported control characters.";
  else return text || null;
  return undefined;
}

/**
 * Whether text already stored in the database can be shown. Stored text is taken as it is, spaces
 * at its ends included: games saved before this screen existed must still open, and a row must
 * compare equal to itself when it is sent back as "the game as I last saw it".
 */
function pickupStoredTextIsFine(value, field, mayBeNull = true) {
  return (mayBeNull && value === null) || (typeof value === "string"
    && pickupLength(value) <= PICKUP_LIMITS[field]
    && !pickupControlCharacters(field).test(value) && !pickupHasBrokenCharacter(value));
}

/** An amount of money from 0 to 99999999.99 with at most two decimals; null for none; undefined when it is not one. */
function pickupMoney(value) {
  if (value === null || value === "") return null;
  if (typeof value !== "number" && typeof value !== "string") return undefined;
  const text = typeof value === "string" ? value.trim() : String(value);
  if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(text)) return undefined;
  const result = Number(text);
  return Number.isFinite(result) && result >= 0 && result <= PICKUP_LIMITS.fee ? result : undefined;
}

/**
 * Checks a game's details and returns { data, errors }: `data` is what can be sent to the database,
 * `errors` has a message per field that is wrong (`_form` for the whole).
 *
 * The details come from one of three places, and `from` says which:
 *   "form"   what the organiser typed: times are local to the game's time zone, a field that is
 *            missing counts as empty;
 *   "save"   details about to be sent: times are instants, and every field must be there;
 *   "row"    a row the database returned: as "save", and text is accepted as stored.
 *
 * `options` (the teams and venues this account may use, and whether it may set a fee) adds the
 * checks that depend on them. `originalRow` is the game being edited, for "form" only.
 *
 * The order of the checks is the order of the keys in `data` and `errors`; tests compare both as
 * JSON, so the order is part of the behaviour.
 */
function pickupCheckDetails(values, { from, options = null, originalRow = null }) {
  const typed = from === "form";
  const source = pickupIsObject(values) ? values : {};
  const data = {};
  const errors = {};
  if (source !== values) errors._form = "Enter the game details.";

  for (const field of PICKUP_TEXT_FIELDS) {
    if (from !== "row") data[field] = pickupTypedText(source[field], field, errors, field === "title");
    else if (pickupStoredTextIsFine(source[field], field, field !== "title")) data[field] = source[field];
    else errors[field] = "Reload the game details.";
  }

  // The opponent and the address are part of the details only when the caller put them there.
  for (const field of PICKUP_EXTRA_FIELDS) {
    if (from !== "row" && pickupHas(source, field)) data[field] = pickupTypedText(source[field], field, errors);
  }

  for (const field of ["team_id", "venue_id"]) {
    const value = source[field];
    if (value === null || value === "" || (typed && value === undefined)) data[field] = null;
    else if (pickupId(value)) data[field] = pickupId(value);
    else errors[field] = "Choose an available option.";
  }

  const timezone = typeof source.timezone === "string" ? source.timezone.trim() : source.timezone;
  if (options) {
    // A game belongs to a team this account manages; only an admin may leave the team empty.
    if (data.team_id !== null && !options.teams?.some((team) => team.id === data.team_id)) errors.team_id = "Choose a team you can manage.";
    if (!options.can_override_fee && data.team_id === null) errors.team_id = "Choose a team you can manage.";
    // A saved venue brings its own time zone.
    if (data.venue_id) {
      const venue = options.venues?.find((item) => item.id === data.venue_id);
      if (!venue) errors.venue_id = "Choose an available venue.";
      else if (timezone !== venue.timezone) errors.timezone = "Use the selected venue's timezone.";
    }
  }
  try { pickupClock(timezone); data.timezone = timezone; }
  catch { errors.timezone = "Choose a valid IANA timezone, such as America/Los_Angeles."; }

  for (const field of PICKUP_TIME_FIELDS) {
    const value = source[field];
    if (value === "" || value === null || (typed && value === undefined)) {
      if (field === "start_time") errors[field] = "Enter a start time.";
      else data[field] = null;
    } else if (!typed) {
      if (pickupInstant(value)) data[field] = value;
      else errors[field] = "Enter a valid date and time with a timezone.";
    } else if (!errors.timezone) {
      try { data[field] = pickupTypedInstant(value, field, timezone, originalRow); }
      catch (error) { errors[field] = error.fields?._form || "Enter a valid local date and time."; }
    }
  }

  const capacity = source.capacity;
  if (capacity === "" || capacity === null || (typed && capacity === undefined)) data.capacity = null;
  else {
    const number = typeof capacity === "number" ? capacity : typeof capacity === "string" && /^\d+$/.test(capacity.trim()) ? Number(capacity.trim()) : NaN;
    if (!Number.isInteger(number) || number < 1 || number > PICKUP_LIMITS.capacity) errors.capacity = "Enter a whole number from 1 to 10000, or leave it blank.";
    else data.capacity = number;
  }

  // The fee override is part of the details only when the caller put it there.
  if (pickupHas(source, "fee_override")) {
    const fee = pickupMoney(source.fee_override);
    if (options && !options.can_override_fee) errors.fee_override = "Only an administrator can change the fee override.";
    else if (fee === undefined) errors.fee_override = "Enter an amount from 0 to 99999999.99 with at most two decimal places, or leave it blank.";
    else data.fee_override = fee;
  }

  // Gather, then kick-off, then the end; registration opens, then closes, no later than kick-off.
  if (data.start_time) {
    if (data.gather_time && pickupCompareInstants(data.gather_time, data.start_time) > 0) errors.gather_time = "Gather time must be at or before the start.";
    if (data.end_time && pickupCompareInstants(data.end_time, data.start_time) <= 0) errors.end_time = "End time must be after the start.";
    if (data.registration_closes_at && pickupCompareInstants(data.registration_closes_at, data.start_time) > 0) errors.registration_closes_at = "Registration must close at or before the start.";
    const limit = data.registration_closes_at || data.start_time;
    if (data.registration_opens_at && pickupCompareInstants(data.registration_opens_at, limit) > 0) errors.registration_opens_at = "Registration must open at or before closing and the game start.";
  }

  if (!typed && PICKUP_DETAIL_FIELDS.some((field) => !pickupHas(source, field))) errors._form = "Complete every game field before saving.";
  return { data, errors };
}

/**
 * The instant a typed local time means. A time the organiser left as it was, in the time zone it
 * was shown in, keeps the stored instant exactly: with its microseconds, and with the right one of
 * the two instants when that local time happened twice.
 */
function pickupTypedInstant(value, field, timezone, originalRow) {
  if (pickupIsObject(originalRow) && originalRow.timezone === timezone && pickupInstant(originalRow[field])
    && pickupLocalInput(originalRow[field], timezone) === value) return originalRow[field];
  return pickupLocalToInstant(value, timezone);
}

/**
 * Checks the values of the form. Times are the text of date-and-time fields in the game's time
 * zone, never the browser's. Pass { ...options, originalRow: row } while editing a game.
 */
export function validatePickupDetails(form, options = {}) {
  return pickupCheckDetails(form, { from: "form", options, originalRow: options.originalRow || null });
}

// ---------------------------------------------------------------------------------------------
// What the database returns

/** A game as the database returned it, with exactly the known fields; null when anything is off. */
function pickupReadRow(source) {
  if (!pickupIsObject(source) || PICKUP_ROW_FIELDS.some((field) => !pickupHas(source, field))
    || !pickupId(source.id) || !pickupInstant(source.updated_at) || !pickupInstant(source.created_at)
    || !PICKUP_STATUSES.includes(source.status)
    || typeof source.game_date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(source.game_date)
    || !pickupIsCalendarTime(...source.game_date.split("-").map(Number))) return null;

  // The details must pass the checks unchanged: nothing trimmed, nothing converted.
  const checked = pickupCheckDetails(source, { from: "row" });
  if (Object.keys(checked.errors).length || PICKUP_DETAIL_FIELDS.some((field) => {
    if (["team_id", "venue_id"].includes(field)) return source[field] !== null && !pickupId(source[field]);
    return checked.data[field] !== source[field];
  }) || pickupMoney(source.fee_override) === undefined
    || !(source.fee_override === null || typeof source.fee_override === "number")
    || !(source.cancellation_reason === null || typeof source.cancellation_reason === "string")) return null;
  if (!pickupStoredTextIsFine(source.cancellation_reason, "reason")) return null;
  // The game's date is the date of its kick-off in its own time zone.
  try { if (pickupLocalInput(source.start_time, source.timezone).slice(0, 10) !== source.game_date) return null; } catch { return null; }

  const row = {};
  for (const field of PICKUP_ROW_FIELDS) row[field] = source[field];
  for (const field of ["id", "team_id", "venue_id"]) row[field] = pickupId(row[field]);
  row.fee_override = pickupMoney(row.fee_override);
  return row;
}

/**
 * What pickup_game_options returned: { can_override_fee, teams: [{ id, name }],
 * venues: [{ id, name, timezone, address, map_url }] }; null when anything is off.
 */
function pickupReadOptions(source) {
  if (!pickupIsObject(source) || ["can_override_fee", "teams", "venues"].some((field) => !pickupHas(source, field))
    || typeof source.can_override_fee !== "boolean"
    || !Array.isArray(source.teams) || !Array.isArray(source.venues)
    || source.teams.length > PICKUP_LIMITS.options || source.venues.length > PICKUP_LIMITS.options) return null;
  const longText = (value) => value === null || (typeof value === "string" && pickupLength(value) <= 4000 && !pickupHasBrokenCharacter(value));
  const result = { can_override_fee: source.can_override_fee, teams: [], venues: [] };
  for (const field of ["teams", "venues"]) {
    const seen = new Set();
    for (const item of source[field]) {
      if (!pickupIsObject(item) || !pickupHas(item, "id") || !pickupHas(item, "name") || !pickupId(item.id)
        || seen.has(pickupId(item.id)) || typeof item.name !== "string"
        || pickupLength(item.name) > 1000 || /[\u0000-\u001f\u007f-\u009f]/.test(item.name) || pickupHasBrokenCharacter(item.name)) return null;
      const clean = { id: pickupId(item.id), name: item.name };
      seen.add(clean.id);
      if (field === "venues") {
        if (["timezone", "address", "map_url"].some((key) => !pickupHas(item, key))
          || !longText(item.address) || !longText(item.map_url)) return null;
        try { pickupClock(item.timezone); } catch { return null; }
        clean.timezone = item.timezone;
        clean.address = item.address;
        // The screen does not show the map address. A screen that makes a link of it must check
        // where it leads first.
        clean.map_url = item.map_url;
      }
      result[field].push(clean);
    }
  }
  return result;
}

/** What a refusal by the database means for the screen; null for one this module does not know. */
function pickupRefusal(refusal) {
  if (refusal?.code === "42501") return pickupError("access_denied");
  if (refusal?.code === "P0001" && refusal.message === "pickup_conflict") return pickupError("pickup_conflict");
  if (refusal?.code === "22023" && refusal.message === "pickup_capacity_conflict") {
    return pickupError("invalid_pickup", { _form: "A limit cannot be lower than the players already signed up, and a team that has players cannot be removed." });
  }
  if (PICKUP_REJECTED_CODES.includes(refusal?.code)) {
    return pickupError("invalid_pickup", { _form: "The game could not be changed. Reload its options and check the details." });
  }
  return null;
}

/** Whether a saved game is the one that was asked for: the sent details, and nothing else changed. */
function pickupSavedAsAsked(saved, data, original) {
  if (original && (saved.id !== original.id || saved.status !== original.status
    || pickupCompareInstants(saved.updated_at, original.updated_at) <= 0
    || pickupCompareInstants(saved.created_at, original.created_at) !== 0
    || saved.cancellation_reason !== original.cancellation_reason)) return false;
  if (!original && saved.status !== "draft") return false;
  // A fee that was not sent stays what it was.
  if (!pickupHas(data, "fee_override") && saved.fee_override !== (original?.fee_override ?? null)) return false;
  for (const [field, value] of Object.entries(data)) {
    if (PICKUP_TIME_FIELDS.includes(field)) {
      // The database may write the same instant differently ("+00:00" for "Z").
      if (value === null ? saved[field] !== null : !saved[field] || pickupCompareInstants(saved[field], value) !== 0) return false;
    } else if (saved[field] !== value) return false;
  }
  return true;
}

/** Whether a game after publish, close or cancel is the same game with only its status (and reason) changed. */
function pickupMovedAsAsked(saved, original, { status, reason, timezone }) {
  return saved.id === original.id && saved.status === status
    && saved.cancellation_reason === reason
    && pickupCompareInstants(saved.updated_at, original.updated_at) > 0
    && saved.timezone === timezone
    && [...PICKUP_DETAIL_FIELDS.filter((field) => field !== "timezone"), "fee_override", "created_at"].every((field) => {
      const before = original[field];
      return [...PICKUP_TIME_FIELDS, "created_at"].includes(field) && before !== null
        ? saved[field] !== null && pickupCompareInstants(before, saved[field]) === 0 : before === saved[field];
    });
}

// ---------------------------------------------------------------------------------------------
// Sessions: the same screen once migration 0006 is in place (types and teams)

// "friendly" is a game: a weekend fixture with a plain sign-up list.
export const PICKUP_SESSION_TYPES = Object.freeze(["pickup", "training", "friendly"]);
export const PICKUP_TEAM_LIMITS = Object.freeze({ teams: 20, name: 60, capacity: 200 });

/**
 * The teams of the form, checked: [{ id: an existing team or null, name, capacity, outside }], or
 * null when a name is missing or repeated or a limit is not 1 to 200. An empty list is one plain
 * list. `outside` says the team is another club's (migration 0011); left out, it is the club's own.
 */
export function pickupTeams(teams) {
  if (!Array.isArray(teams) || teams.length > PICKUP_TEAM_LIMITS.teams) return null;
  const names = new Set();
  const ids = new Set();
  const clean = [];
  for (const item of teams) {
    if (!pickupIsObject(item)) return null;
    const blank = item.id === null || item.id === undefined || item.id === "";
    const id = blank ? null : pickupId(item.id);
    const name = typeof item.name === "string" ? item.name.trim() : "";
    const capacity = typeof item.capacity === "number" ? item.capacity
      : typeof item.capacity === "string" && /^\d{1,3}$/.test(item.capacity.trim()) ? Number(item.capacity.trim()) : NaN;
    if ((!blank && !id) || !name || pickupLength(name) > PICKUP_TEAM_LIMITS.name
        || /[\u0000-\u001f\u007f-\u009f]/.test(name) || pickupHasBrokenCharacter(name)
        || !Number.isInteger(capacity) || capacity < 1 || capacity > PICKUP_TEAM_LIMITS.capacity
        || names.has(name.toLowerCase()) || (id && ids.has(id))
        || (item.outside !== undefined && typeof item.outside !== "boolean")) return null;
    names.add(name.toLowerCase());
    if (id) ids.add(id);
    clean.push({ id, name, capacity, outside: item.outside === true });
  }
  return clean;
}

/**
 * A session's details as the database takes them to change a preset (update_session_preset,
 * migration 0026): what save() sends for a new draft, with the type and the teams, and without
 * what a preset does not keep, a fee and an opponent. `details` are checked details, as
 * validatePickupDetails answers them; `options` is what this account may use, as options()
 * answered. Throws invalid_pickup with the fields that are wrong.
 */
export function pickupPresetDetails(details, { type, teams = [], options = null } = {}) {
  const checked = pickupCheckDetails(details, { from: "save", options });
  if (!PICKUP_SESSION_TYPES.includes(type)) checked.errors._form = "Choose pickup, training or game.";
  const squads = pickupTeams(teams);
  if (!squads) checked.errors.teams = "Give each team a name and a limit from 1 to 200. Names must differ.";
  if (pickupHas(details || {}, "fee_override")) checked.errors.fee_override = "A preset keeps no fee.";
  if (Object.keys(checked.errors).length) throw pickupError("invalid_pickup", checked.errors);
  const data = { ...checked.data };
  delete data.opponent;
  // With teams, the limit is the sum of the team limits; the database sets the same.
  if (squads.length) data.capacity = squads.reduce((sum, team) => sum + team.capacity, 0);
  // A preset's teams are names, limits and whose each is: no team of a session, so no id.
  return { ...data, game_type: type, teams: squads.map(({ name, capacity, outside }) => ({ name, capacity, outside })) };
}

/** The teams of a row as the database returned them; null when anything is off. */
function pickupReadRowTeams(source) {
  if (!Array.isArray(source) || source.length > PICKUP_TEAM_LIMITS.teams) return null;
  const seen = new Set();
  const clean = [];
  for (const item of source) {
    const id = pickupIsObject(item) ? pickupId(item.id) : null;
    if (!id || seen.has(id) || typeof item.name !== "string" || pickupLength(item.name) > PICKUP_TEAM_LIMITS.name
        || !Number.isInteger(item.capacity) || item.capacity < 1 || item.capacity > 1000
        || !Number.isInteger(item.taken) || item.taken < 0
        || (item.outside !== undefined && typeof item.outside !== "boolean")) return null;
    seen.add(id);
    // A database from before migration 0011 says nothing: every team is then the club's own.
    clean.push({ id, name: item.name, capacity: item.capacity, taken: item.taken, outside: item.outside === true });
  }
  return clean;
}

// ---------------------------------------------------------------------------------------------
// The service

/**
 * The four calls of the screen, over a Supabase client.
 *
 *   options()                  the teams and venues this account may use, and whether it may set a fee
 *   list({ offset })           one page of the games it manages, newest created first
 *   save(details, { row })     a new draft, or new details for the game `row`
 *   transition(row, action, reason)   "publish", "close" or "cancel" (with a reason)
 *
 * `isCurrent` says whether the screen that asked is still the one on show. An answer that arrives
 * for a screen that is gone is dropped ("stale_request"), or counted as unconfirmed when it was
 * the answer to a change.
 *
 * `sessions: true` is the management screen once migration 0006 is in place: the list also holds
 * training sessions and games, each row carries its type and its teams, and save() takes
 * { type, teams }. Without it the service behaves exactly as before.
 */
export function createPickupService({ client, isCurrent = () => true, sessions = false }) {
  if (!client || typeof client.rpc !== "function") throw pickupError("load_failed");
  let writing = false;        // a change is on its way
  let unconfirmed = false;    // a change may or may not have been made: read the list first
  let writeCount = 0;         // goes up with every change that is sent
  let available = null;       // the options as last read: what this account may use

  /** Throws unless the screen that asked is still current and the request was not aborted. */
  function stillWanted(signal, sent = false) {
    let current = false;
    try { current = isCurrent() === true && !signal?.aborted; } catch { /* treated as not current */ }
    if (!current) throw pickupError(sent ? "save_unconfirmed" : "stale_request");
  }

  function call(name, parameters, signal) {
    const request = client.rpc(name, parameters);
    return signal && typeof request?.abortSignal === "function" ? request.abortSignal(signal) : request;
  }

  /**
   * The rows of an answer, each read strictly; `code` is the failure when one is not a game.
   * `typed`: each row must also carry its type and its teams.
   */
  function readRows(data, code, maximum, typed = false) {
    if (!Array.isArray(data) || data.length > maximum) throw pickupError(code);
    const seen = new Set();
    return data.map((source) => {
      const row = pickupReadRow(source);
      if (!row || seen.has(row.id)) throw pickupError(code);
      if (typed) {
        const teams = pickupReadRowTeams(source.teams);
        if (!PICKUP_SESSION_TYPES.includes(source.game_type) || !teams) throw pickupError(code);
        row.game_type = source.game_type;
        row.teams = teams;
        // Since migration 0012 a row carries the session's opponent and address; before it, neither.
        for (const field of PICKUP_EXTRA_FIELDS) {
          const value = source[field] === undefined ? null : source[field];
          if (!pickupStoredTextIsFine(value, field)) throw pickupError(code);
          row[field] = value;
        }
      }
      seen.add(row.id);
      return row;
    });
  }

  /** A call that changes nothing. Any failure but a refusal of access is "load_failed". */
  async function read(name, parameters, signal) {
    stillWanted(signal);
    let request;
    try { request = call(name, parameters, signal); } catch { stillWanted(signal); throw pickupError("load_failed"); }
    stillWanted(signal);
    let response;
    try { response = await request; } catch { stillWanted(signal); throw pickupError("load_failed"); }
    stillWanted(signal);
    if (response?.error?.code === "42501") throw pickupError("access_denied");
    if (!response || response.error || !pickupHas(response, "data")) throw pickupError("load_failed");
    return response.data;
  }

  /** Throws unless a change may be sent now: none on its way, none unconfirmed. */
  function mayChange(signal) {
    stillWanted(signal);
    if (writing) throw pickupError("invalid_pickup", { _form: "A change is already in progress. Wait for its result." });
    if (unconfirmed) throw pickupError("save_unconfirmed");
  }

  /**
   * A call that changes a game. It returns the game as it is afterwards, once `asAsked(game)` has
   * confirmed that it is what was asked for. A refusal by the database is certain: nothing changed.
   * Everything else (no answer, an answer that cannot be read, a game that is not as asked) leaves
   * the change unconfirmed.
   */
  async function change(name, parameters, asAsked, signal, read = null) {
    mayChange(signal);
    writing = true;
    writeCount += 1;
    try {
      let request;
      try { request = call(name, parameters, signal); } catch { throw pickupError("save_unconfirmed"); }
      stillWanted(signal, true);
      let response;
      try { response = await request; } catch { throw pickupError("save_unconfirmed"); }
      stillWanted(signal, true);
      const refusal = pickupRefusal(response?.error);
      if (refusal) throw refusal;
      if (!response || response.error || !pickupHas(response, "data")) throw pickupError("save_unconfirmed");
      // An answer that is not a game (a deletion answers with the game's id) is read by `read`.
      if (read) {
        const value = read(response.data);
        if (value === null || !asAsked(value)) throw pickupError("save_unconfirmed");
        stillWanted(signal, true);
        return value;
      }
      const rows = readRows(response.data, "save_unconfirmed", 1);
      if (rows.length !== 1 || !asAsked(rows[0])) throw pickupError("save_unconfirmed");
      stillWanted(signal, true);
      return rows[0];
    } catch (error) {
      if (error.code === "save_unconfirmed") unconfirmed = true;
      throw error;
    } finally { writing = false; }
  }

  return {
    async options({ signal } = {}) {
      const clean = pickupReadOptions(await read("pickup_game_options", {}, signal));
      if (!clean) throw pickupError("load_failed");
      stillWanted(signal);
      available = clean;
      // The caller gets a copy: what it does with it must not change what save() checks against.
      return { can_override_fee: clean.can_override_fee,
        teams: clean.teams.map((team) => ({ ...team })), venues: clean.venues.map((venue) => ({ ...venue })) };
    },

    async list({ offset = 0, signal } = {}) {
      stillWanted(signal);
      if (!Number.isInteger(offset) || offset < 0 || offset > 2147483647) {
        throw pickupError("invalid_pickup", { offset: "Reload the list from its first page." });
      }
      // A list read from start to end with no change sent meanwhile shows what was and was not
      // saved: that settles an unconfirmed change.
      const settles = unconfirmed && !writing;
      const countBefore = writeCount;
      const raw = await read(sessions ? "list_managed_sessions" : "list_pickup_games", { p_offset: offset }, signal);
      if (countBefore !== writeCount) throw pickupError("stale_request");
      // One row more than a page is asked for, to know whether there is a next page.
      const rows = readRows(raw, "load_failed", PICKUP_LIMITS.page + 1, sessions);
      stillWanted(signal);
      if (settles && countBefore === writeCount && !writing) unconfirmed = false;
      return { rows: rows.slice(0, PICKUP_LIMITS.page), hasMore: rows.length > PICKUP_LIMITS.page };
    },

    async save(details, { row = null, type = "pickup", teams = null, signal } = {}) {
      mayChange(signal);
      const checked = pickupCheckDetails(details, { from: "save", options: available });
      const original = row === null ? null : pickupReadRow(row);
      if (row !== null && (!original || !PICKUP_OPEN_STATUSES.includes(original.status))) {
        checked.errors._form = "Reload the list and choose an editable game.";
      }
      // The type is chosen when a session is created and is fixed afterwards.
      const kind = sessions ? (row === null ? type : row.game_type) : "pickup";
      if (!PICKUP_SESSION_TYPES.includes(kind)) checked.errors._form = "Choose pickup, training or game.";
      // Teams are part of the form. With none given, an existing session keeps the teams it has.
      const squads = !sessions ? null
        : pickupTeams(teams ?? (Array.isArray(row?.teams) ? row.teams : []).map(({ id, name, capacity, outside }) => ({ id, name, capacity, outside })));
      if (sessions && !squads) checked.errors.teams = "Give each team a name and a limit from 1 to 200. Names must differ.";
      if (pickupHas(details || {}, "fee_override") && !available?.can_override_fee) {
        checked.errors.fee_override = "Reload your access before changing a fee override.";
      }
      if (Object.keys(checked.errors).length) throw pickupError("invalid_pickup", checked.errors);
      const data = checked.data;
      // The opponent and the address travel with a session's details, and are not in the database's
      // answer: they are taken out of what the answer is compared with.
      const extras = {};
      for (const field of PICKUP_EXTRA_FIELDS) {
        if (!pickupHas(data, field)) continue;
        if (sessions) extras[field] = data[field];
        delete data[field];
      }
      // With teams, the session's limit is the sum of the team limits; the database sets the same.
      if (squads?.length) data.capacity = squads.reduce((sum, team) => sum + team.capacity, 0);
      // "As I last saw it": the database saves only if the game's updated_at is still this one.
      const parameters = { p_game_id: original?.id || null, p_expected_updated_at: original?.updated_at || null,
        p_details: !sessions ? data : { ...data, ...extras, ...(original ? {} : { game_type: kind }), teams: squads } };
      const saved = await change("save_pickup_game", parameters, (game) => pickupSavedAsAsked(game, data, original), signal);
      // The database's answer does not carry the type; it is the one that was sent, or the row's.
      // Nor the opponent and the address: what was sent is what the session has, the rest is the row's.
      if (sessions) {
        saved.game_type = kind;
        for (const field of PICKUP_EXTRA_FIELDS) saved[field] = pickupHas(extras, field) ? extras[field] : (row?.[field] ?? null);
      }
      return saved;
    },

    async transition(row, action, reason = null, { signal } = {}) {
      mayChange(signal);
      const original = pickupReadRow(row);
      const errors = {};
      if (!pickupHas(PICKUP_ACTIONS, action) || !original || !PICKUP_ACTIONS[action]?.from.includes(original.status)) {
        errors._form = "Reload the game and choose an available action.";
      }
      const cancelReason = action === "cancel" ? pickupTypedText(reason, "reason", errors, true) : null;
      if (action !== "cancel" && reason !== null && reason !== "") errors.reason = "Only cancellation accepts a reason.";
      if (Object.keys(errors).length) throw pickupError("invalid_pickup", errors);
      const expected = {
        status: PICKUP_ACTIONS[action].to,
        reason: action === "cancel" ? cancelReason : original.cancellation_reason,
        // The database gives a game its saved venue's current time zone on every change, this one
        // included. Only the zone already read with the options is accepted; the instants stay.
        timezone: available?.venues.find((venue) => venue.id === original.venue_id)?.timezone || original.timezone,
      };
      const saved = await change("transition_pickup_game", {
        p_game_id: original.id, p_expected_updated_at: original.updated_at,
        p_action: action, p_reason: cancelReason,
      }, (game) => pickupMovedAsAsked(game, original, expected), signal);
      if (sessions && PICKUP_SESSION_TYPES.includes(row?.game_type)) saved.game_type = row.game_type;
      return saved;
    },

    /**
     * Deletes a cancelled game, and answers { id } once the database has confirmed that game's
     * id. Since migration 0017 the database archives it: the game, its sign-up list and its teams
     * are kept, and no list and no page shows them to anyone. Only a cancelled game is sent: one
     * that is not cancelled is refused here, and the database refuses it as well.
     */
    async remove(row, { signal } = {}) {
      mayChange(signal);
      const original = pickupReadRow(row);
      if (!original || original.status !== "cancelled") {
        throw pickupError("invalid_pickup", { _form: "Only a cancelled game can be deleted. Reload the games and check its state." });
      }
      const id = await change("delete_cancelled_session", { p_game_id: original.id, p_expected_updated_at: original.updated_at },
        (deleted) => deleted === pickupId(original.id), signal, (data) => (typeof data === "string" ? pickupId(data) : null));
      return { id };
    },
  };
}
