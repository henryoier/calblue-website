// Session presets (migration 0008): what an admin types again every week, kept under a name.
//
// A preset holds a session's type, organising team, place, clock times, limit, kit, notes and
// teams. It holds no date and no fee. The app fills a new draft from it for the next such
// weekday, and that draft is saved like any other (save_pickup_game), so a preset gives nobody a
// right they do not have. Only an admin reads, saves, changes or deletes a preset; the database
// decides. A preset is changed where it stands (migration 0026) from a session's details too:
// the Manage sessions form, filled with the preset's details on its next day.
import { sessionId } from "./sessions.js";
import { PICKUP_SESSION_TYPES, PICKUP_TEAM_LIMITS, pickupLocalInput, pickupLocalToInstant } from "./pickup.js";

export const PRESET_LIMITS = Object.freeze({ name: 60, presets: 40, minutes: 5000000 });

const PRESET_CLOCK = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const PRESET_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;
const presetObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function presetError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

/** Text of 1 to `maximum` characters with no control characters, or null. */
function presetText(value, maximum) {
  return typeof value === "string" && value.length >= 1 && value.length <= maximum
    && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value) ? value : null;
}
const presetOptionalText = (value, maximum) => (value === null ? null : presetText(value, maximum));
/** The moment a preset was last changed, as the database wrote it; null when it is not such a moment. */
const presetInstant = (value) => (typeof value === "string" && PRESET_INSTANT.test(value)
  && Number.isFinite(Date.parse(value.replace(/(\.\d{3})\d+/, "$1"))) ? value : null);
const presetOptionalId = (value) => (value === null ? null : sessionId(value));
const presetOptionalMinutes = (value) => (value === null ? null
  : Number.isInteger(value) && Math.abs(value) <= PRESET_LIMITS.minutes ? value : undefined);

/** The name a preset is saved under: trimmed, 1 to 60 characters, on one line. Null when it is not one. */
export function presetName(value) {
  if (typeof value !== "string" || /[\u0000-\u001f\u007f]/.test(value)) return null;
  const name = value.trim();
  return name.length >= 1 && name.length <= PRESET_LIMITS.name ? name : null;
}

/** A preset as the database answers it, read strictly. Null when anything is not as expected. */
export function presetClean(source) {
  if (!presetObject(source)) return null;
  const id = sessionId(source.id);
  const name = presetName(source.name);
  const title = presetText(source.title, 200);
  const timezone = presetText(source.timezone, 100);
  const fieldLabel = presetOptionalText(source.field_label, 200);
  const kit = presetOptionalText(source.kit_color, 100);
  const notes = presetOptionalText(source.notes, 8000);
  const team = presetOptionalId(source.team_id);
  const venue = presetOptionalId(source.venue_id);
  const minutes = ["gather_minutes", "duration_minutes", "opens_minutes", "closes_minutes"].map((key) => presetOptionalMinutes(source[key]));
  // Since migration 0012 a preset remembers the session's address; one kept before it has none.
  const address = source.address === undefined || source.address === null ? null : presetText(source.address, 200);
  if (!id || !name || name !== source.name || (source.address != null && address === null)
      || !title || !timezone || !PICKUP_SESSION_TYPES.includes(source.game_type)
      || !Number.isInteger(source.weekday) || source.weekday < 1 || source.weekday > 7
      || typeof source.start_clock !== "string" || !PRESET_CLOCK.test(source.start_clock)
      || (source.field_label !== null && fieldLabel === null) || (source.kit_color !== null && kit === null)
      || (source.notes !== null && notes === null) || (source.team_id !== null && !team)
      || (source.venue_id !== null && !venue) || minutes.includes(undefined)
      || !(source.capacity === null || (Number.isInteger(source.capacity) && source.capacity >= 1 && source.capacity <= 10000))
      || !Array.isArray(source.teams) || source.teams.length > PICKUP_TEAM_LIMITS.teams) return null;
  const teams = [];
  for (const item of source.teams) {
    const teamName = presetObject(item) ? presetText(item.name, PICKUP_TEAM_LIMITS.name) : null;
    if (!teamName || !Number.isInteger(item.capacity) || item.capacity < 1 || item.capacity > PICKUP_TEAM_LIMITS.capacity
        || (item.outside !== undefined && typeof item.outside !== "boolean")) return null;
    // A preset kept before migration 0011 says nothing of whose a team is: it is then the club's own.
    teams.push({ name: teamName, capacity: item.capacity, outside: item.outside === true });
  }
  return { id, name, game_type: source.game_type, team_id: team, venue_id: venue, title, field_label: fieldLabel, timezone,
    weekday: source.weekday, start_clock: source.start_clock, gather_minutes: minutes[0], duration_minutes: minutes[1],
    opens_minutes: minutes[2], closes_minutes: minutes[3], capacity: source.capacity, kit_color: kit, notes, teams, address,
    // When it was last changed: what the database asks back before it changes the preset (migration 0026).
    updated_at: presetInstant(source.updated_at) };
}

const PRESET_WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** "Thursday" for 4 (ISO: Monday is 1). */
export function presetWeekday(weekday) {
  return PRESET_WEEKDAYS[weekday - 1] || "";
}

/** "7:05 PM" for "19:05". */
export function presetClockText(clock) {
  const match = typeof clock === "string" ? PRESET_CLOCK.exec(clock) : null;
  if (!match) return "";
  const hour = Number(clock.slice(0, 2));
  return `${hour % 12 === 0 ? 12 : hour % 12}:${clock.slice(3)} ${hour < 12 ? "AM" : "PM"}`;
}

const presetInstantText = (millis) => new Date(millis).toISOString().slice(0, 19) + "Z";

/**
 * A new draft's details from a preset: the first day from today whose weekday is the preset's
 * and whose kick-off is still to come, on the clock of the preset's time zone. The other times
 * keep their distance from the kick-off. The answer is shaped like a session of the Manage
 * sessions list, with no id; `day` is the date that was chosen ("2026-12-10").
 * Null when no such day can be found (a time zone this browser does not know).
 */
export function presetDraft(preset, now = Date.now()) {
  const clean = presetClean({ ...preset, id: preset?.id });
  if (!clean || !Number.isFinite(now)) return null;
  let today;
  try { today = pickupLocalInput(presetInstantText(now), clean.timezone).slice(0, 10); } catch { return null; }
  const [year, month, date] = today.split("-").map(Number);
  // Three weeks of days: a kick-off that falls into a change of clocks is skipped for the week after.
  for (let ahead = 0; ahead <= 21; ahead += 1) {
    const day = new Date(Date.UTC(year, month - 1, date + ahead));
    if (((day.getUTCDay() + 6) % 7) + 1 !== clean.weekday) continue;
    const text = day.toISOString().slice(0, 10);
    let start;
    try { start = Date.parse(pickupLocalToInstant(`${text}T${clean.start_clock}`, clean.timezone)); } catch { continue; }
    if (!Number.isFinite(start) || start <= now) continue;
    const from = (minutes, sign) => (minutes === null ? null : presetInstantText(start + sign * minutes * 60000));
    return { id: null, day: text, game_type: clean.game_type, team_id: clean.team_id, venue_id: clean.venue_id,
      title: clean.title, field_label: clean.field_label, timezone: clean.timezone, capacity: clean.capacity,
      kit_color: clean.kit_color, notes: clean.notes, fee_override: null, address: clean.address,
      gather_time: from(clean.gather_minutes, -1), start_time: presetInstantText(start), end_time: from(clean.duration_minutes, 1),
      registration_opens_at: from(clean.opens_minutes, -1), registration_closes_at: from(clean.closes_minutes, -1),
      teams: clean.teams.map((team) => ({ id: null, name: team.name, capacity: team.capacity, outside: team.outside })) };
  }
  return null;
}

/**
 * The presets, for an admin. Failures carry a code: access_denied (not an admin), load_failed,
 * stale_request, busy, invalid (not a session, not a name, or details a preset cannot keep),
 * exists (the name is in use), full (forty presets), missing (deleted meanwhile), conflict
 * (changed by someone else since it was read), unconfirmed (no answer: read the list).
 */
export function createPresetService({ client, isCurrent = () => true }) {
  if (!client || typeof client.rpc !== "function") throw presetError("load_failed");
  let writing = false;

  function live(signal, sent = false) {
    let current = false;
    try { current = isCurrent() === true && !signal?.aborted; } catch { /* fail closed */ }
    if (!current) throw presetError(sent ? "unconfirmed" : "stale_request");
  }

  // Database refusals, by the names migration 0008 raises.
  function refusal(error) {
    if (!error) return null;
    if (error.code === "42501") return "access_denied";
    if (error.code === "22023") return "invalid";
    if (error.code === "P0001") {
      return { preset_exists: "exists", preset_limit: "full", preset_missing: "missing", preset_conflict: "conflict" }[error.message] || null;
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
      throw presetError(write ? "unconfirmed" : "load_failed");
    }
    live(signal, write);
    const refused = refusal(response?.error);
    if (refused) throw presetError(refused);
    if (!response || response.error || !Object.prototype.hasOwnProperty.call(response, "data")) {
      throw presetError(write ? "unconfirmed" : "load_failed");
    }
    return response.data;
  }

  async function change(run) {
    if (writing) throw presetError("busy");
    writing = true;
    try { return await run(); } finally { writing = false; }
  }

  return {
    /** Every preset, by name. */
    async list({ signal } = {}) {
      const data = await call("list_session_presets", {}, signal, false);
      if (!Array.isArray(data) || data.length > PRESET_LIMITS.presets) throw presetError("load_failed");
      const presets = data.map(presetClean);
      if (presets.includes(null) || new Set(presets.map((preset) => preset.id)).size !== presets.length) throw presetError("load_failed");
      return presets;
    },

    /** Keeps the stored session's details under `name`. `replace`: take the place of the preset with that name. */
    async saveFrom(session, name, { replace = false, signal } = {}) {
      live(signal);
      const id = sessionId(session);
      const label = presetName(name);
      if (!id || !label || typeof replace !== "boolean") throw presetError("invalid");
      return change(async () => {
        const saved = presetClean(await call("save_session_preset", { p_session: id, p_name: label, p_replace: replace }, signal, true));
        if (!saved || saved.name !== label) throw presetError("unconfirmed");
        return saved;
      });
    },

    /**
     * Changes a preset where it stands: its name, and what it keeps of `details`, a session's
     * details with its type and its teams (pickupPresetDetails in js/pickup.js). `preset` is the
     * preset as the list answered it: the database changes it only if it is still as it was read.
     */
    async update(preset, name, details, { signal } = {}) {
      live(signal);
      const id = sessionId(preset?.id);
      const seen = presetInstant(preset?.updated_at);
      const label = presetName(name);
      if (!id || !seen || !label || !presetObject(details) || !PICKUP_SESSION_TYPES.includes(details.game_type)
          || !Array.isArray(details.teams) || Object.prototype.hasOwnProperty.call(details, "fee_override")
          || (details.opponent !== undefined && details.opponent !== null)) throw presetError("invalid");
      return change(async () => {
        const saved = presetClean(await call("update_session_preset",
          { p_preset: id, p_expected_updated_at: seen, p_name: label, p_details: details }, signal, true));
        if (!saved || saved.id !== id || saved.name !== label) throw presetError("unconfirmed");
        return saved;
      });
    },

    /** Deletes a preset. Sessions made from it are not touched. */
    async remove(preset, { signal } = {}) {
      live(signal);
      const id = sessionId(preset);
      if (!id) throw presetError("invalid");
      return change(async () => {
        const gone = await call("delete_session_preset", { p_preset: id }, signal, true);
        if (!presetObject(gone) || gone.id !== id) throw presetError("unconfirmed");
        return { id };
      });
    },
  };
}
