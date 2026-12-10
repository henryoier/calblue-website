// The NCCSF league's record of a player, as a template for a member's identity (migrations 0007
// and 0015).
//
// The league's players are not in the database. The public site publishes them
// (data/nccsf-league.json, built by scripts/sync_league.py): every team, and for each player the
// league's id, their name and the address of their small photo. A member who picks themselves gets
// the league's name and photo filled in. The database keeps which league player an identity was
// made from, as "nccsf:<the league's id>", so that the league's photo can stand on the lists.
// Any number of identities can be made from one league player, and nothing proves that a member
// is the player they picked.
import { sessionId, sessionPhoto } from "./sessions.js";

export const LEAGUE_LIMITS = Object.freeze({ teams: 60, players: 200, name: 80 });

const LEAGUE_REF = /^nccsf:[1-9][0-9]{0,8}$/;
const leagueObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function leagueError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function leagueName(value) {
  if (typeof value !== "string" || /[\u0000-\u001f\u007f-\u009f]/.test(value)) return null;
  const name = value.replace(/\s+/g, " ").trim();
  return name.length >= 1 && name.length <= LEAGUE_LIMITS.name ? name : null;
}

/** "nccsf:1122" when the text is a league player's reference, else null. */
export function leagueRef(value) {
  return typeof value === "string" && LEAGUE_REF.test(value) ? value : null;
}

/**
 * The league's lists as the site publishes them, or null when the file is not such a file.
 * { updatedAt, teams: [{ id, name, players: [{ ref, name, photo, extension }] }] }, teams by name.
 * The file is checked as strictly as the script that writes it checks it: a photo must be the
 * league's small photo of that very player.
 */
export function leagueCleanLists(source) {
  if (!leagueObject(source) || source.schemaVersion !== 1 || !Array.isArray(source.teams)
      || source.teams.length > LEAGUE_LIMITS.teams) return null;
  const updated = source.updatedAt;
  if (updated === null) return source.teams.length === 0 ? { updatedAt: null, teams: [] } : null;
  if (typeof updated !== "string" || !Number.isFinite(new Date(updated).getTime())) return null;
  const teams = [];
  const teamIds = new Set();
  const refs = new Set();
  for (const item of source.teams) {
    const name = leagueObject(item) ? leagueName(item.name) : null;
    if (!name || !Number.isInteger(item.id) || item.id < 1 || teamIds.has(item.id) || !Array.isArray(item.players)
        || item.players.length < 1 || item.players.length > LEAGUE_LIMITS.players) return null;
    teamIds.add(item.id);
    const players = [];
    for (const entry of item.players) {
      const ref = leagueObject(entry) && typeof entry.id === "string" ? leagueRef(`nccsf:${entry.id}`) : null;
      const who = ref ? leagueName(entry.name) : null;
      const photo = ref ? sessionPhoto(entry.photo) : null;
      const match = photo ? /\/([0-9]+)\/thumb-([0-9]+)\.(jpg|jpeg|png)$/.exec(photo) : null;
      if (!ref || !who || !match || refs.has(ref) || match[2] !== entry.id
          || Number(match[1]) !== Math.floor(Number(entry.id) / 100)) return null;
      refs.add(ref);
      players.push({ ref, name: who, photo, extension: match[3] });
    }
    teams.push({ id: item.id, name, players });
  }
  teams.sort((left, right) => (left.name.toLowerCase() < right.name.toLowerCase() ? -1
    : left.name.toLowerCase() > right.name.toLowerCase() ? 1 : left.id - right.id));
  return { updatedAt: updated, teams };
}

function leagueCleanLink(source) {
  const player = leagueObject(source) ? sessionId(source.player_id) : null;
  if (!player || !(source.league_ref === null || leagueRef(source.league_ref))) return null;
  return { playerId: player, ref: source.league_ref, photo: sessionPhoto(source.photo_url) };
}

/**
 * `client` is the Supabase client of the signed-in account. `fetcher` is the browser's fetch and
 * `url` the address of the league's lists, relative to the app's page.
 * Errors carry a code: load_failed, unconfirmed, stale_request, busy, access_denied, invalid_player,
 * no_identity.
 */
export function createLeagueService({ client, fetcher, url, isCurrent = () => true }) {
  if (!client || typeof client.rpc !== "function") throw leagueError("load_failed");
  let writing = false;

  function live(signal, sent = false) {
    let current = false;
    try { current = isCurrent() === true && !signal?.aborted; } catch { /* fail closed */ }
    if (!current) throw leagueError(sent ? "unconfirmed" : "stale_request");
  }

  // Database refusals, by the names migration 0007 raises. (A database from before 0015 also refuses a
  // league player somebody else picked; that has no name here, and the photo is then not put on record.)
  function refusal(error) {
    if (!error) return null;
    if (error.code === "42501") return "access_denied";
    if (error.code === "22023") return "invalid_player";
    if (error.code === "P0001") return error.message === "identity_required" ? "no_identity" : null;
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
      // A write that never answered may still have happened. It is safe to repeat.
      throw leagueError(write ? "unconfirmed" : "load_failed");
    }
    live(signal, write);
    const refused = refusal(response?.error);
    if (refused) throw leagueError(refused);
    if (!response || response.error || !Object.prototype.hasOwnProperty.call(response, "data")) {
      throw leagueError(write ? "unconfirmed" : "load_failed");
    }
    return response.data;
  }

  async function change(name, parameters, signal, expected) {
    live(signal);
    if (writing) throw leagueError("busy");
    writing = true;
    try {
      const result = leagueCleanLink(await call(name, parameters, signal, true));
      if (!result || result.ref !== expected) throw leagueError("unconfirmed");
      return result;
    } finally { writing = false; }
  }

  return {
    /** The league's teams and players, as the site publishes them. An empty list is not an error. */
    async lists({ signal } = {}) {
      live(signal);
      let lists = null;
      try {
        const response = await fetcher(url, { cache: "no-cache", signal });
        lists = response && response.ok === true ? leagueCleanLists(await response.json()) : null;
      } catch { lists = null; }
      live(signal);
      if (!lists) throw leagueError("load_failed");
      return lists;
    },

    /** Puts on record which league player the caller's own identity was made from, and takes the league's photo of them. */
    async link(ref, extension, { signal } = {}) {
      const wanted = leagueRef(ref);
      if (!wanted || !(extension === null || ["jpg", "jpeg", "png"].includes(extension))) throw leagueError("invalid_player");
      return change("link_league_player", { p_ref: wanted, p_extension: extension }, signal, wanted);
    },
  };
}
