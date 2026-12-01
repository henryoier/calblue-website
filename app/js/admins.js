// Who is an admin. Admins create and publish sessions, run check-in, set fees and make other
// admins. The released database lets only an admin read other accounts and change roles; this
// service asks and shows the answer.
// No imports: the command-line test runner loads this file on its own.
const ADMIN_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ADMIN_ROLES = ["player", "coach", "referee", "treasurer", "admin", "developer"];
const ADMIN_COLUMNS = "id,display_name,email,roles";

function adminError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

/** Text typed to find an account, as a LIKE pattern that matches it anywhere and nothing else. */
export function adminSearchPattern(text) {
  if (typeof text !== "string") return null;
  const wanted = text.trim().replace(/\s+/g, " ");
  if (wanted.length < 2 || wanted.length > 80 || /[\u0000-\u001f\u007f-\u009f]/.test(wanted)) return null;
  return `%${wanted.replace(/[\\%_]/g, "\\$&")}%`;
}

function adminCleanAccount(source) {
  if (source === null || typeof source !== "object" || Array.isArray(source)) return null;
  if (typeof source.id !== "string" || !ADMIN_UUID.test(source.id) || typeof source.display_name !== "string"
      || source.display_name.length > 400 || typeof source.email !== "string" || source.email.length > 320
      || !Array.isArray(source.roles) || source.roles.length > ADMIN_ROLES.length
      || source.roles.some((role) => !ADMIN_ROLES.includes(role))) return null;
  return { id: source.id.toLowerCase(), display_name: source.display_name, email: source.email,
    roles: [...source.roles], admin: source.roles.includes("admin") };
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
  async function rows(build, signal, maximum) {
    live(signal);
    let response;
    try { response = await bound(build(), signal); } catch { live(signal); throw adminError("load_failed"); }
    live(signal);
    if (response?.error?.code === "42501") throw adminError("access_denied");
    if (!response || response.error || !Array.isArray(response.data) || response.data.length > maximum) throw adminError("load_failed");
    const clean = response.data.map(adminCleanAccount);
    if (clean.includes(null)) throw adminError("load_failed");
    return clean;
  }
  const byName = (left, right) => (left.display_name || left.email).localeCompare(right.display_name || right.email)
    || (left.id < right.id ? -1 : 1);

  return {
    /** Every account that is an admin. */
    async list({ signal } = {}) {
      return (await rows(() => client.from("profiles").select(ADMIN_COLUMNS).contains("roles", ["admin"])
        .order("display_name", { ascending: true }).order("id", { ascending: true }).limit(200), signal, 200)).sort(byName);
    },

    /** Up to twenty accounts whose name or email contains the text. */
    async find(text, { signal } = {}) {
      const pattern = adminSearchPattern(text);
      if (!pattern) throw adminError("invalid_search");
      const search = (column) => rows(() => client.from("profiles").select(ADMIN_COLUMNS).ilike(column, pattern)
        .order("display_name", { ascending: true }).order("id", { ascending: true }).limit(20), signal, 20);
      const found = new Map();
      for (const account of [...await search("display_name"), ...await search("email")]) found.set(account.id, account);
      return [...found.values()].sort(byName).slice(0, 20);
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
