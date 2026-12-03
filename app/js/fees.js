// The fee list for pickup and training: what a session costs each player who played, and from
// which date. Admins write it; the database picks the fee in force on a session's date when the
// session is finished, and copies it into each charge.
// No imports: the command-line test runner loads this file on its own.
// "friendly" is a game: a weekend fixture with a plain sign-up list.
export const FEE_TYPES = Object.freeze(["pickup", "training", "friendly"]);
const FEE_NAMES = { pickup: "Pickup", training: "Training", friendly: "Game" };
export const FEE_LIMITS = Object.freeze({ rows: 200, maximum: 9999.99 });

const FEE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FEE_DATE = /^\d{4}-\d{2}-\d{2}$/;
const FEE_COLUMNS = "id,name,competition_id,game_type,amount,effective_from,effective_to,created_at";

function feeError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

/** A calendar date from a date field, or null. */
export function feeDate(value) {
  if (typeof value !== "string" || !FEE_DATE.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return year >= 2000 && year <= 2999 && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? value : null;
}

/** "Dec 1, 2026" for "2026-12-01". */
export function feeDateText(value) {
  const date = feeDate(value);
  if (!date) return "Date unavailable";
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" })
    .format(new Date(`${date}T00:00:00Z`));
}

/** Dollars typed by an admin, as a number: "5", "5.5" or "5.00". 0 means no fee. */
export function feeAmount(text) {
  if (typeof text !== "string") return null;
  const typed = text.trim().replace(/^\$/, "");
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(typed)) return null;
  const amount = Number(typed);
  return amount <= FEE_LIMITS.maximum ? amount : null;
}

/** "$5.00", or "No fee". */
export function feeText(amount) {
  const cents = Math.round(amount * 100);
  if (!Number.isFinite(cents) || cents < 0) return "Fee unavailable";
  if (cents === 0) return "No fee";
  return `$${String(Math.floor(cents / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${String(cents % 100).padStart(2, "0")}`;
}

const feeNewestFirst = (left, right) => (left.effective_from < right.effective_from ? 1 : left.effective_from > right.effective_from ? -1
  : left.created_at < right.created_at ? 1 : left.created_at > right.created_at ? -1
    : left.id < right.id ? -1 : left.id > right.id ? 1 : 0);

/**
 * The fee the database would use for a session of this type on this date, when the session has
 * no fee of its own: the latest entry that has started and has not ended. null means no fee.
 */
export function feeInForce(rows, type, date) {
  return rows.filter((row) => row.game_type === type && row.effective_from <= date
    && (row.effective_to === null || row.effective_to >= date)).sort(feeNewestFirst)[0] || null;
}

/** Entries that start after the date, soonest first. */
export function feeUpcoming(rows, type, date) {
  return rows.filter((row) => row.game_type === type && row.effective_from > date
    && (row.effective_to === null || row.effective_to >= row.effective_from))
    .sort((left, right) => -feeNewestFirst(left, right));
}

function feeCleanRow(source) {
  if (source === null || typeof source !== "object" || Array.isArray(source)) return null;
  const amount = typeof source.amount === "string" && /^\d+(\.\d+)?$/.test(source.amount) ? Number(source.amount) : source.amount;
  if (typeof source.id !== "string" || !FEE_UUID.test(source.id) || source.competition_id !== null
      || !FEE_TYPES.includes(source.game_type) || typeof source.name !== "string" || source.name.length > 400
      || typeof amount !== "number" || !Number.isFinite(amount) || amount < 0
      || !feeDate(source.effective_from) || !(source.effective_to === null || feeDate(source.effective_to))
      || typeof source.created_at !== "string" || !Number.isFinite(new Date(source.created_at).getTime())) return null;
  return { id: source.id.toLowerCase(), name: source.name, game_type: source.game_type, amount,
    effective_from: source.effective_from, effective_to: source.effective_to, created_at: source.created_at };
}

export function createFeeService({ client, isCurrent = () => true }) {
  if (!client || typeof client.from !== "function") throw feeError("load_failed");
  let writing = false;

  function live(signal, sent = false) {
    let current = false;
    try { current = isCurrent() === true && !signal?.aborted; } catch { /* fail closed */ }
    if (!current) throw feeError(sent ? "unconfirmed" : "stale_request");
  }
  const bound = (query, signal) => signal && typeof query?.abortSignal === "function" ? query.abortSignal(signal) : query;

  return {
    /** Every club-wide fee entry for pickup and training, newest first. */
    async list({ signal } = {}) {
      live(signal);
      let response;
      try {
        response = await bound(client.from("fee_schedules").select(FEE_COLUMNS).is("competition_id", null)
          .in("game_type", [...FEE_TYPES]).order("effective_from", { ascending: false })
          .order("created_at", { ascending: false }).order("id", { ascending: true }).limit(FEE_LIMITS.rows), signal);
      } catch { live(signal); throw feeError("load_failed"); }
      live(signal);
      if (response?.error?.code === "42501") throw feeError("access_denied");
      if (!response || response.error || !Array.isArray(response.data) || response.data.length > FEE_LIMITS.rows) throw feeError("load_failed");
      const rows = response.data.map(feeCleanRow);
      if (rows.includes(null)) throw feeError("load_failed");
      return rows;
    },

    /** Add an entry: this type costs this much from this date. Earlier entries are kept. */
    async set(type, amountText, from, { signal } = {}) {
      const amount = feeAmount(amountText);
      const start = feeDate(from);
      if (!FEE_TYPES.includes(type) || amount === null || !start) throw feeError("invalid_fee");
      live(signal);
      if (writing) throw feeError("busy");
      writing = true;
      try {
        let response;
        try {
          response = await bound(client.from("fee_schedules").insert({
            name: `${FEE_NAMES[type]} fee from ${start}`, game_type: type, amount, effective_from: start,
          }).select(FEE_COLUMNS).single(), signal);
        } catch { throw feeError("unconfirmed"); }
        live(signal, true);
        if (response?.error?.code === "42501") throw feeError("access_denied");
        if (response?.error && ["22023", "23514", "23502", "22003"].includes(response.error.code)) throw feeError("invalid_fee");
        const row = response && !response.error ? feeCleanRow(response.data) : null;
        if (!row || row.game_type !== type || row.effective_from !== start
            || Math.round(row.amount * 100) !== Math.round(amount * 100)) throw feeError("unconfirmed");
        return row;
      } finally { writing = false; }
    },
  };
}
