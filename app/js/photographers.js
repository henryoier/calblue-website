// Photographers (migration 0018): who may add photos to the club's galleries.
//
// A member asks to be a photographer and an admin approves, or an admin makes an account one
// directly. The database decides who may do what. This service asks, and reads each answer
// strictly: an answer that is not exactly as expected is refused.
// No imports: the command-line test runner loads this file on its own.
const PHOTOGRAPHER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const PHOTOGRAPHER_LIMITS = Object.freeze({ note: 300, requests: 100, photographers: 200 });

function photographerError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}
const photographerObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const photographerId = (value) => (typeof value === "string" && PHOTOGRAPHER_UUID.test(value) ? value.toLowerCase() : null);
// A moment as the database writes one ("2026-12-10T16:19:40.123456+00:00"), or null.
const photographerInstant = (value) => (typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value)) ? value : null);

/**
 * The line a member may send with a request: on one line, without spaces around it, at most 300
 * characters. "" when there is none. Null when it cannot be sent as it is.
 */
export function photographerNote(value) {
  if (value === null || value === undefined) return "";
  if (typeof value !== "string") return null;
  // Line breaks and tabs become spaces, as in the database. Any other control character is refused.
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(value)) return null;
  const note = value.replace(/\s+/g, " ").trim();
  return note.length <= PHOTOGRAPHER_LIMITS.note ? note : null;
}

/** "Dec 10, 2026" for a moment, on the club's calendar (Pacific time). "" when it is not a moment. */
export function photographerDayText(value) {
  const millis = typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(millis)) return "";
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", year: "numeric" })
      .format(new Date(millis));
  } catch { return ""; }
}

/** The name a person is shown by: the name on the sign-up lists, else the account's own name, else its email. */
export function photographerShownName(person) {
  return (typeof person?.player === "string" && person.player.trim())
    || (typeof person?.display_name === "string" && person.display_name.trim()) || person?.email || "";
}

/**
 * Where the signed-in account stands, read strictly: { photographer, admin, request, requestedAt,
 * allowed }. `request` is "none", "pending" or "declined". `allowed` says whether the account may
 * do what photographers do: a photographer, or an admin. Null when the answer is not as expected.
 */
export function photographerCleanStatus(source) {
  if (!photographerObject(source) || typeof source.photographer !== "boolean" || typeof source.admin !== "boolean"
      || !["none", "pending", "declined"].includes(source.request)) return null;
  const given = source.requested_at !== null && source.requested_at !== undefined;
  const asked = given ? photographerInstant(source.requested_at) : null;
  // Only a waiting request has the moment it was made, and a photographer has no open request.
  if ((given && asked === null) || (source.request === "pending") !== (asked !== null)
      || (source.photographer && source.request !== "none")) return null;
  return { photographer: source.photographer, admin: source.admin, request: source.request, requestedAt: asked,
    allowed: source.photographer || source.admin };
}

/** An account as the admins' page shows it, read strictly. Null when anything is not as expected. */
export function photographerCleanPerson(source) {
  if (!photographerObject(source)) return null;
  const id = photographerId(source.account_id);
  if (!id || typeof source.email !== "string" || source.email.length < 1 || source.email.length > 320
      || typeof source.display_name !== "string" || source.display_name.length > 400
      || typeof source.player !== "string" || source.player.length > 400
      || typeof source.chinese_name !== "string" || source.chinese_name.length > 80) return null;
  return { id, email: source.email, display_name: source.display_name, player: source.player, alias: source.chinese_name.trim() };
}

function photographerCleanRequest(source) {
  const person = photographerCleanPerson(source);
  const asked = person ? photographerInstant(source.requested_at) : null;
  if (!person || !asked || !(source.note === null || (typeof source.note === "string" && source.note.length >= 1
      && source.note.length <= PHOTOGRAPHER_LIMITS.note))) return null;
  return { ...person, note: source.note || "", requestedAt: asked };
}

function photographerCleanHolder(source) {
  const person = photographerCleanPerson(source);
  if (!person || !(source.since === null || photographerInstant(source.since))) return null;
  return { ...person, since: source.since };
}

/**
 * The photographer role, for the signed-in account and for admins. Failures carry a code:
 * access_denied (not signed in, or not an admin), invalid (not an account, or not a line that can
 * be sent), conflict (it changed meanwhile: read again), busy, load_failed, stale_request,
 * unconfirmed (no answer to a change: read again before trying once more).
 */
export function createPhotographerService({ client, isCurrent = () => true }) {
  if (!client || typeof client.rpc !== "function") throw photographerError("load_failed");
  let writing = false;

  function live(signal, sent = false) {
    let current = false;
    try { current = isCurrent() === true && !signal?.aborted; } catch { /* fail closed */ }
    if (!current) throw photographerError(sent ? "unconfirmed" : "stale_request");
  }

  // Database refusals, by the names migration 0018 raises. Only a change is refused as not
  // valid or as overtaken: the two reads take no parameters.
  function refusal(error, write) {
    if (!error) return null;
    if (error.code === "42501") return "access_denied";
    if (write && error.code === "22023") return "invalid";
    if (write && error.code === "P0001" && error.message === "photographer_conflict") return "conflict";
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
      throw photographerError(write ? "unconfirmed" : "load_failed");
    }
    live(signal, write);
    const refused = refusal(response?.error, write);
    if (refused) throw photographerError(refused);
    if (!response || response.error || !Object.prototype.hasOwnProperty.call(response, "data")) {
      throw photographerError(write ? "unconfirmed" : "load_failed");
    }
    return response.data;
  }

  async function change(run) {
    if (writing) throw photographerError("busy");
    writing = true;
    try { return await run(); } finally { writing = false; }
  }

  // The answer to giving, taking or declining: the account, and whether it is a photographer now.
  function decided(data, id, photographer) {
    const person = photographerCleanPerson(data);
    if (!person || person.id !== id || data.photographer !== photographer) throw photographerError("unconfirmed");
    return { ...person, photographer };
  }
  const byName = (left, right) => photographerShownName(left).localeCompare(photographerShownName(right)) || (left.id < right.id ? -1 : 1);

  return {
    /** Where the signed-in account stands. */
    async status({ signal } = {}) {
      const status = photographerCleanStatus(await call("photographer_status", {}, signal, false));
      if (!status) throw photographerError("load_failed");
      return status;
    },

    /** Ask to be a photographer, with a line for the admins if there is one. Answers where the account stands now. */
    async request(note, { signal } = {}) {
      live(signal);
      const line = photographerNote(note);
      if (line === null) throw photographerError("invalid");
      return change(async () => {
        const status = photographerCleanStatus(await call("request_photographer", { p_note: line || null }, signal, true));
        if (!status || status.request !== "pending") throw photographerError("unconfirmed");
        return status;
      });
    },

    /** For admins: { requests, photographers }. Requests the longest waiting first; photographers by name. */
    async list({ signal } = {}) {
      const data = await call("list_photographers", {}, signal, false);
      if (!photographerObject(data) || !Array.isArray(data.requests) || !Array.isArray(data.photographers)
          || data.requests.length > PHOTOGRAPHER_LIMITS.requests || data.photographers.length > PHOTOGRAPHER_LIMITS.photographers) {
        throw photographerError("load_failed");
      }
      const requests = data.requests.map(photographerCleanRequest);
      const photographers = data.photographers.map(photographerCleanHolder);
      const ids = [...requests, ...photographers].map((person) => person?.id);
      // Nobody is listed twice: a photographer has no waiting request.
      if (ids.includes(undefined) || new Set(ids).size !== ids.length) throw photographerError("load_failed");
      return { requests, photographers: photographers.sort(byName) };
    },

    /** For admins: make an account a photographer (true), or stop it being one (false). */
    async set(account, photographer, { signal } = {}) {
      live(signal);
      const id = photographerId(account);
      if (!id || typeof photographer !== "boolean") throw photographerError("invalid");
      return change(async () => decided(await call("set_photographer", { p_account: id, p_photographer: photographer }, signal, true),
        id, photographer));
    },

    /** For admins: turn a waiting request down. */
    async decline(account, { signal } = {}) {
      live(signal);
      const id = photographerId(account);
      if (!id) throw photographerError("invalid");
      return change(async () => decided(await call("decline_photographer_request", { p_account: id }, signal, true), id, false));
    },
  };
}
