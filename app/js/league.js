// Linking a member's identity to the NCCSF league's record of them (migration 0007).
//
// The league's players are not in the database. The public site publishes them
// (data/nccsf-league.json, built by scripts/sync_league.py): every team, and for each player the
// league's id, their name and the address of their small photo. The database keeps only which
// league player an identity is linked to, as "nccsf:<the league's id>", and lets one identity hold
// each league player. Nothing proves that a member is the player they picked; an admin can remove
// a link.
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

/** What the database says about links: the caller's own, the taken ones, and (for an admin) who holds each. */
export function leagueCleanLinks(source) {
  if (!leagueObject(source) || !Array.isArray(source.taken) || source.taken.length > 100000) return null;
  const taken = [];
  for (const item of source.taken) {
    const ref = leagueRef(item);
    if (!ref) return null;
    taken.push(ref);
  }
  let mine = null;
  if (source.mine !== null) {
    const player = leagueObject(source.mine) ? sessionId(source.mine.player_id) : null;
    const ref = player && source.mine.league_ref !== null ? leagueRef(source.mine.league_ref) : null;
    if (!player || (source.mine.league_ref !== null && !ref)) return null;
    mine = { playerId: player, ref, photo: sessionPhoto(source.mine.photo_url) };
  }
  let links = null;
  if (source.links !== null && source.links !== undefined) {
    if (!Array.isArray(source.links) || source.links.length > 100000) return null;
    links = [];
    const seen = new Set();
    for (const item of source.links) {
      const player = leagueObject(item) ? sessionId(item.player_id) : null;
      const ref = player ? leagueRef(item.league_ref) : null;
      if (!player || !ref || seen.has(player) || typeof item.display_name !== "string" || item.display_name.length > 400) return null;
      seen.add(player);
      links.push({ playerId: player, name: item.display_name, ref });
    }
  }
  return { mine, taken, links };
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
 * taken (another account is linked to that league player), no_identity.
 */
export function createLeagueService({ client, fetcher, url, isCurrent = () => true }) {
  if (!client || typeof client.rpc !== "function") throw leagueError("load_failed");
  let writing = false;

  function live(signal, sent = false) {
    let current = false;
    try { current = isCurrent() === true && !signal?.aborted; } catch { /* fail closed */ }
    if (!current) throw leagueError(sent ? "unconfirmed" : "stale_request");
  }

  // Database refusals, by the names migration 0007 raises.
  function refusal(error) {
    if (!error) return null;
    if (error.code === "42501") return "access_denied";
    if (error.code === "22023") return "invalid_player";
    if (error.code === "P0001") return { league_player_taken: "taken", identity_required: "no_identity" }[error.message] || null;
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

    /** The caller's own link, the league players that are taken and, for an admin, who holds each. */
    async links({ signal } = {}) {
      const links = leagueCleanLinks(await call("league_links", {}, signal, false));
      if (!links) throw leagueError("load_failed");
      return links;
    },

    /** Links the caller's own identity to a league player and takes the league's photo of them. */
    async link(ref, extension, { signal } = {}) {
      const wanted = leagueRef(ref);
      if (!wanted || !(extension === null || ["jpg", "jpeg", "png"].includes(extension))) throw leagueError("invalid_player");
      return change("link_league_player", { p_ref: wanted, p_extension: extension }, signal, wanted);
    },

    /** Removes a link: the caller's own with no argument, or (for an admin) the named player's. */
    async unlink(playerId = null, { signal } = {}) {
      const player = playerId === null ? null : sessionId(playerId);
      if (playerId !== null && !player) throw leagueError("invalid_player");
      return change("unlink_league_player", { p_player: player }, signal, null);
    },
  };
}
