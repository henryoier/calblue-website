// Drafts from the schedule: which sessions the club should create next.
//
// A weekly training or pickup that starts within the next eight days and does not exist yet is
// suggested as a copy of the latest one on that weekday and time. The league games are suggested
// from the schedule files the public site already publishes. Nothing here writes. The screen shows the suggestions; an organiser creates them as drafts, and nobody
// can sign up for a draft until it is published.
import { pickupLocalInput, pickupLocalToInstant, pickupShiftLocal } from "./pickup.js";

export const DRAFT_LIMITS = Object.freeze({
  recentDays: 15,       // a weekly slot is one that ran in the last 15 days or is coming up
  aheadDays: 8,         // a weekly session is suggested from eight days before it starts
  fixtureDays: 28,      // a game is suggested when it starts within 28 days
  slotHours: 12,        // a session of the same type this close to a suggested start is that session
  fixtureMinutes: 90,   // a game this close to a fixture's kick-off is that fixture
  gatherMinutes: 30,    // players are asked to be at a game 30 minutes before kick-off
  fixtures: 60,         // fixtures read from one schedule file
});
export const DRAFT_CLUB_ZONE = "America/Los_Angeles";

const DRAFT_DAY = 86400000;
const DRAFT_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

/** Milliseconds since 1970 for a timestamp with a timezone, or NaN. */
function draftTime(value) {
  return typeof value === "string" && DRAFT_INSTANT.test(value) ? Date.parse(value.replace(/\.\d+/, "")) : NaN;
}
const draftInstant = (time) => new Date(time).toISOString().slice(0, 19) + "Z";

function draftText(value, limit) {
  if (typeof value !== "string") return "";
  const text = value.trim().replace(/\s+/g, " ");
  return text && [...text].length <= limit && !/[\u0000-\u001f\u007f-\u009f]/.test(text) ? text : "";
}

/**
 * The scheduled fixtures of one schedule file of the public site (data/nccsf.json, data/swpl.json),
 * or null when the file is not such a file. An entry that is not a scheduled game with two team
 * names and a kick-off time is left out and counted in `skipped`.
 */
export function draftCleanFixtures(source, label) {
  if (source === null || typeof source !== "object" || Array.isArray(source) || !Array.isArray(source.fixtures)
      || !draftText(label, 40)) return null;
  const fixtures = [];
  let skipped = 0;
  for (const item of source.fixtures.slice(0, DRAFT_LIMITS.fixtures)) {
    const entry = item !== null && typeof item === "object" ? item : {};
    if (entry.status !== undefined && entry.status !== "scheduled") continue;
    const id = draftText(entry.id, 100);
    const home = draftText(entry.home?.name, 200);
    const away = draftText(entry.away?.name, 200);
    const starts = draftTime(entry.startsAt);
    if (!id || !home || !away || !Number.isFinite(starts)) { skipped += 1; continue; }
    const map = draftText(entry.venue?.mapUrl, 2000);
    fixtures.push({ id: `${label}:${id}`, source: label, starts, home, away,
      competition: draftText(entry.competition, 200), round: draftText(entry.round, 100),
      venue: draftText(entry.venue?.name, 200), mapUrl: /^https:\/\/\S+$/.test(map) ? map : "" });
  }
  return { fixtures, skipped };
}

/**
 * Reads the schedule files. `sources` is [{ label, url }]; `fetcher` is the browser's fetch.
 * A file that cannot be read or is not a schedule is named in `failed`; the others still count.
 */
export async function draftLoadFixtures(fetcher, sources, { signal } = {}) {
  const fixtures = [];
  const failed = [];
  for (const source of Array.isArray(sources) ? sources : []) {
    try {
      const response = await fetcher(source.url, { cache: "no-store", signal });
      const clean = response && response.ok === true ? draftCleanFixtures(await response.json(), source.label) : null;
      if (!clean) throw new Error("not a schedule");
      fixtures.push(...clean.fixtures);
    } catch { failed.push(typeof source?.label === "string" ? source.label : "A schedule"); }
  }
  return { fixtures, failed };
}

// The same local time of day, `days` later, in the session's own timezone. A clock change in
// between moves the instant by an hour, so that 7:30 PM stays 7:30 PM.
function draftMoved(row, field, days) {
  if (row[field] === null) return null;
  return pickupLocalToInstant(pickupShiftLocal(pickupLocalInput(row[field], row.timezone), days), row.timezone);
}

function draftWeekly(rows, type, now) {
  const live = rows.filter((row) => row.game_type === type && row.status !== "cancelled" && Number.isFinite(draftTime(row.start_time)));
  if (!live.length) return [];
  const latest = live.reduce((best, row) => (draftTime(row.start_time) > draftTime(best.start_time) ? row : best));
  const recent = live.filter((row) => draftTime(row.start_time) >= now - DRAFT_LIMITS.recentDays * DRAFT_DAY);
  // One slot per weekday and time of day. With nothing recent, the latest session stands for its slot.
  const slots = new Map();
  for (const row of recent.length ? recent : [latest]) {
    let local;
    try { local = pickupLocalInput(row.start_time, row.timezone); } catch { continue; }
    const weekday = new Date(Date.UTC(Number(local.slice(0, 4)), Number(local.slice(5, 7)) - 1, Number(local.slice(8, 10)))).getUTCDay();
    const key = `${weekday} ${local.slice(11, 16)} ${row.timezone}`;
    const known = slots.get(key);
    if (!known || draftTime(row.start_time) > draftTime(known.start_time)) slots.set(key, row);
  }
  const suggestions = [];
  for (const row of slots.values()) {
    // Whole weeks after the slot's latest session, starting with the first one after now.
    const first = Math.max(1, Math.ceil((now - draftTime(row.start_time)) / (7 * DRAFT_DAY)));
    for (let weeks = first; weeks <= first + 2; weeks += 1) {
      try {
        const moved = (field) => draftMoved(row, field, 7 * weeks);
        const start = moved("start_time");
        const at = draftTime(start);
        if (!(at > now)) continue;
        if (at > now + DRAFT_LIMITS.aheadDays * DRAFT_DAY) break;
        if (live.some((other) => Math.abs(draftTime(other.start_time) - at) < DRAFT_LIMITS.slotHours * 3600000)) continue;
        // Next week's teams are this week's, as new teams: their names, their limits, and whose each is.
        const teams = (row.teams || []).map((team) => ({ id: null, name: team.name, capacity: team.capacity, outside: team.outside === true }));
        suggestions.push({ key: `weekly:${type}:${start}`, kind: "weekly", type, title: row.title, at, teams,
          from: { title: row.title, start_time: row.start_time, timezone: row.timezone },
          details: { team_id: row.team_id, venue_id: row.venue_id, title: row.title, field_label: row.field_label,
            timezone: row.timezone, gather_time: moved("gather_time"), start_time: start, end_time: moved("end_time"),
            capacity: teams.length ? null : row.capacity, registration_opens_at: moved("registration_opens_at"),
            registration_closes_at: moved("registration_closes_at"), kit_color: row.kit_color, notes: row.notes,
            // Next week's session is at the same address. Its opponent, if it had one, is not carried over.
            ...(row.address ? { address: row.address } : {}) } });
      } catch { /* a local time that does not exist on the new date: left to the organiser */ }
    }
  }
  return suggestions;
}

// The team new games are created for: the only one the organiser manages, else the one used most recently.
function draftTeam(rows, options) {
  const allowed = options.teams.map((team) => team.id);
  if (allowed.length <= 1) return allowed[0] || null;
  const used = rows.find((row) => row.team_id && allowed.includes(row.team_id));
  return used ? used.team_id : allowed[0];
}

function draftGames(rows, fixtures, options, now) {
  const games = rows.filter((row) => row.game_type === "friendly" && row.status !== "cancelled");
  const team = draftTeam(rows, options);
  const suggestions = [];
  const seen = new Set();
  for (const fixture of fixtures) {
    if (seen.has(fixture.id) || !(fixture.starts > now) || fixture.starts > now + DRAFT_LIMITS.fixtureDays * DRAFT_DAY) continue;
    seen.add(fixture.id);
    if (games.some((row) => Math.abs(draftTime(row.start_time) - fixture.starts) < DRAFT_LIMITS.fixtureMinutes * 60000)) continue;
    const venue = fixture.venue
      ? options.venues.find((item) => item.name.trim().toLowerCase() === fixture.venue.toLowerCase()) || null : null;
    const title = [...`${fixture.home} vs ${fixture.away}`].slice(0, 200).join("");
    // A venue the club has not saved becomes the field label, so that the sign-up list says where
    // the game is; its map link goes into the notes. The organiser checks both before publishing.
    const notes = [[fixture.competition, fixture.round].filter(Boolean).join(", "),
      venue || !fixture.mapUrl ? "" : `Map: ${fixture.mapUrl}`]
      .filter(Boolean).join("\n") || null;
    suggestions.push({ key: `fixture:${fixture.id}`, kind: "fixture", type: "friendly", title, at: fixture.starts, teams: [],
      from: { source: fixture.source, competition: fixture.competition, venue: fixture.venue },
      details: { team_id: team, venue_id: venue ? venue.id : null, title, field_label: venue ? null : fixture.venue || null,
        timezone: venue ? venue.timezone : DRAFT_CLUB_ZONE,
        gather_time: draftInstant(fixture.starts - DRAFT_LIMITS.gatherMinutes * 60000), start_time: draftInstant(fixture.starts),
        end_time: null, capacity: null, registration_opens_at: null, registration_closes_at: null, kit_color: null, notes } });
  }
  return suggestions;
}

/**
 * The sessions to suggest, earliest first. `rows` are the organiser's sessions as the management
 * list returns them (newest created first), `fixtures` come from draftCleanFixtures, `options` are
 * the organiser's teams and venues, `now` is in milliseconds.
 * Each suggestion is { key, kind: "weekly" | "fixture", type, title, at, teams, from, details }:
 * `details` and `teams` are what the management service's save() takes for a new draft.
 */
export function draftSuggestions({ rows = [], fixtures = [], options = { teams: [], venues: [] }, now = Date.now() } = {}) {
  return [...draftWeekly(rows, "training", now), ...draftWeekly(rows, "pickup", now), ...draftGames(rows, fixtures, options, now)]
    .sort((left, right) => left.at - right.at || (left.key < right.key ? -1 : 1));
}
