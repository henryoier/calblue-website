// Who is an admin. Admins create and publish sessions, run check-in, set fees and make other
// admins. The released database lets only an admin read other accounts and change roles; this
// service asks and shows the answer.
// No imports: the command-line test runner loads this file on its own.
const ADMIN_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Every role an account's row may hold (migrations 0001 and 0018). An account with a role this
// list does not know is refused as an answer that is not as expected.
const ADMIN_ROLES = ["player", "coach", "referee", "treasurer", "admin", "developer", "photographer"];
const ADMIN_COLUMNS = "id,display_name,email,roles";
// An account's own player profile carries the name its owner typed when they first signed up for
// a session. An account row's own name is empty unless something set it, so this is the name
// people know each other by. Its Chinese name, when it has one, is shown beside it and found too.
const ADMIN_PLAYER_COLUMNS = "account_id,display_name,chinese_name";
// One character is enough to search for when it is a Chinese, Japanese or Korean one: a family
// name is often a single character. Of Latin letters, digits and signs it takes two.
const ADMIN_ONE_IS_ENOUGH = /^[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]$/;
// How many accounts' players are asked for in one request: the ids travel in the address.
const ADMIN_NAMES_AT_ONCE = 50;

function adminError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

/** Text typed to find an account, as a LIKE pattern that matches it anywhere and nothing else. */
export function adminSearchPattern(text) {
  if (typeof text !== "string") return null;
  const wanted = text.trim().replace(/\s+/g, " ");
  if ((wanted.length < 2 && !ADMIN_ONE_IS_ENOUGH.test(wanted)) || wanted.length > 80
      || /[\u0000-\u001f\u007f-\u009f]/.test(wanted)) return null;
  return `%${wanted.replace(/[\\%_]/g, "\\$&")}%`;
}

function adminCleanAccount(source) {
  if (source === null || typeof source !== "object" || Array.isArray(source)) return null;
  if (typeof source.id !== "string" || !ADMIN_UUID.test(source.id) || typeof source.display_name !== "string"
      || source.display_name.length > 400 || typeof source.email !== "string" || source.email.length > 320
      || !Array.isArray(source.roles) || source.roles.length > ADMIN_ROLES.length
      || source.roles.some((role) => !ADMIN_ROLES.includes(role))) return null;
  return { id: source.id.toLowerCase(), display_name: source.display_name, email: source.email,
    roles: [...source.roles], admin: source.roles.includes("admin"), player: "", alias: "" };
}

function adminCleanPlayer(source) {
  if (source === null || typeof source !== "object" || Array.isArray(source)) return null;
  if (typeof source.account_id !== "string" || !ADMIN_UUID.test(source.account_id)
      || typeof source.display_name !== "string" || source.display_name.length > 400) return null;
  // The Chinese name (migration 0010) is null where the player gave none.
  const chinese = source.chinese_name === null ? "" : source.chinese_name;
  if (typeof chinese !== "string" || chinese.length > 80) return null;
  return { account_id: source.account_id.toLowerCase(), display_name: source.display_name, chinese_name: chinese.trim() };
}

/** The name an account is shown by: its player's name, else the account's own name, else its email. */
export function adminShownName(account) {
  return (typeof account?.player === "string" && account.player.trim()) || account.display_name.trim() || account.email;
}

export function createAdminService({ client, isCurrent = () => true }) {
  if (!client || typeof client.from !== "function") throw adminError("load_failed");
  let writing = false;

  function live(signal, sent = false) {
    let current = false;
    try { current = isCurrent() === true && !signal?.aborted; } catch { /* fail closed */ }
    if (!current) throw adminError(sent ? "unconfirmed" : "stale_request");
  }
  const bound = (query, signal) => signal && typeof query?.abortSignal === "function" ? query.abortSignal(signal) : query;
  async function rows(build, signal, maximum, cleaned = adminCleanAccount) {
    live(signal);
    let response;
    try { response = await bound(build(), signal); } catch { live(signal); throw adminError("load_failed"); }
    live(signal);
    if (response?.error?.code === "42501") throw adminError("access_denied");
    if (!response || response.error || !Array.isArray(response.data) || response.data.length > maximum) throw adminError("load_failed");
    const clean = response.data.map(cleaned);
    if (clean.includes(null)) throw adminError("load_failed");
    return clean;
  }
  const byName = (left, right) => adminShownName(left).localeCompare(adminShownName(right)) || (left.id < right.id ? -1 : 1);

  /**
   * The same accounts, each with the name of its own player profile as `player` and that player's
   * Chinese name as `alias` ("" when it has none).
   */
  async function named(accounts, signal) {
    const names = new Map();
    for (let start = 0; start < accounts.length; start += ADMIN_NAMES_AT_ONCE) {
      const ids = accounts.slice(start, start + ADMIN_NAMES_AT_ONCE).map((account) => account.id);
      // An account has at most one player profile, so there are never more answers than ids.
      const players = await rows(() => client.from("players").select(ADMIN_PLAYER_COLUMNS).in("account_id", ids).limit(ids.length),
        signal, ids.length, adminCleanPlayer);
      for (const player of players) names.set(player.account_id, player);
    }
    return accounts.map((account) => ({ ...account, player: names.get(account.id)?.display_name || "",
      alias: names.get(account.id)?.chinese_name || "" }));
  }

  return {
    /** Every account that is an admin. */
    async list({ signal } = {}) {
      return (await named(await rows(() => client.from("profiles").select(ADMIN_COLUMNS).contains("roles", ["admin"])
        .order("display_name", { ascending: true }).order("id", { ascending: true }).limit(200), signal, 200), signal)).sort(byName);
    },

    /**
     * Up to twenty accounts found by the text: in the name of the account's player profile, in
     * that player's Chinese name, in the account's own name, or in its email.
     */
    async find(text, { signal } = {}) {
      const pattern = adminSearchPattern(text);
      if (!pattern) throw adminError("invalid_search");
      const search = (column) => rows(() => client.from("profiles").select(ADMIN_COLUMNS).ilike(column, pattern)
        .order("display_name", { ascending: true }).order("id", { ascending: true }).limit(20), signal, 20);
      const found = new Map();
      for (const account of [...await search("display_name"), ...await search("email")]) found.set(account.id, account);
      // Players with that name, or that Chinese name, who have an account. A name added to a list
      // without an account has none.
      const owned = (column) => rows(() => client.from("players").select(ADMIN_PLAYER_COLUMNS).ilike(column, pattern)
        .not("account_id", "is", null).order("display_name", { ascending: true }).order("account_id", { ascending: true }).limit(20),
        signal, 20, adminCleanPlayer);
      const players = [...await owned("display_name"), ...await owned("chinese_name")];
      const missing = [...new Set(players.map((player) => player.account_id))].filter((id) => !found.has(id));
      if (missing.length) {
        for (const account of await rows(() => client.from("profiles").select(ADMIN_COLUMNS).in("id", missing).limit(missing.length),
          signal, missing.length)) found.set(account.id, account);
      }
      return (await named([...found.values()], signal)).sort(byName).slice(0, 20);
    },

    /**
     * Make an account an admin, or stop it being one. `roles` are the roles it was shown with: the
     * change is refused when they have changed since. An account cannot change its own admin role
     * here (`self` is the signed-in account's id), so the last admin cannot lock everyone out.
     */
    async setAdmin(account, admin, { roles, self, signal } = {}) {
      const id = typeof account === "string" && ADMIN_UUID.test(account) ? account.toLowerCase() : null;
      const own = typeof self === "string" && ADMIN_UUID.test(self) ? self.toLowerCase() : null;
      if (!id || !own || typeof admin !== "boolean" || !Array.isArray(roles)
          || roles.some((role) => !ADMIN_ROLES.includes(role))) throw adminError("invalid_change");
      if (id === own) throw adminError("own_role");
      const next = admin ? [...new Set([...roles, "admin"])] : roles.filter((role) => role !== "admin");
      live(signal);
      if (writing) throw adminError("busy");
      writing = true;
      try {
        let response;
        try {
          // The match on the roles that were shown makes this a compare-and-set.
          response = await bound(client.from("profiles").update({ roles: next }).eq("id", id)
            .contains("roles", roles).containedBy("roles", roles).select(ADMIN_COLUMNS), signal);
        } catch { throw adminError("unconfirmed"); }
        live(signal, true);
        if (response?.error?.code === "42501") throw adminError("access_denied");
        if (!response || response.error || !Array.isArray(response.data)) throw adminError("unconfirmed");
        if (response.data.length === 0) throw adminError("changed");
        const saved = response.data.length === 1 ? adminCleanAccount(response.data[0]) : null;
        if (!saved || saved.id !== id || saved.admin !== admin) throw adminError("unconfirmed");
        return saved;
      } finally { writing = false; }
    },
  };
}
