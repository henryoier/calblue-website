import { adminsView } from "../views/admins.js";
import { testAsync } from "./runner.js";
import { sessionTestSettle, sessionTestId, sessionTestError } from "./sessions.test.js";

// Native DOM tests for the Admins page, with an invented in-memory service.
const ME = sessionTestId(701);
const MORGAN = sessionTestId(702);
const NONAME = sessionTestId(703);
export function adminTestService(overrides = {}) {
  const accounts = [{ id: ME, display_name: "Invented Owner", email: "owner@example.invalid", roles: ["admin"], admin: true },
    { id: MORGAN, display_name: "Invented Morgan", email: "morgan@example.invalid", roles: ["player"], admin: false },
    { id: NONAME, display_name: "", email: "noname@example.invalid", roles: [], admin: false }];
  const calls = { list: [], find: [], setAdmin: [] };
  const implementations = {
    list: async () => accounts.filter((account) => account.admin).map((account) => ({ ...account })),
    find: async (text) => accounts.filter((account) => `${account.display_name} ${account.email}`.toLowerCase()
      .includes(text.trim().toLowerCase())).map((account) => ({ ...account })),
    setAdmin: async (id, admin) => {
      const account = accounts.find((candidate) => candidate.id === id);
      account.admin = admin;
      account.roles = admin ? [...account.roles, "admin"] : account.roles.filter((role) => role !== "admin");
      return { ...account };
    },
    ...overrides,
  };
  const service = { calls, accounts };
  for (const name of Object.keys(calls)) service[name] = (...args) => {
    calls[name].push(args);
    return Promise.resolve().then(() => implementations[name](...args));
  };
  return service;
}
async function withAdmins(setup, run) {
  const main = document.createElement("main"); main.className = "app-main"; document.body.append(main);
  const service = setup.service === undefined ? adminTestService() : setup.service;
  const cleanup = adminsView(main, { self: ME, ...setup, service });
  const view = { main, service, status: () => main.querySelector("[data-sessions-status]"), error: () => main.querySelector("[data-sessions-error]"),
    search: async (text) => {
      const form = main.querySelector("[data-admins-search]");
      form.elements.namedItem("q").value = text;
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await sessionTestSettle();
    } };
  try { await sessionTestSettle(); await run(view); } finally { cleanup(); main.remove(); }
}

testAsync("[admins] the page lists the admins, and the signed-in admin cannot remove themselves", async (t) => {
  await withAdmins({}, async (view) => {
    t.equal(view.main.querySelector("h1").textContent, "Admins");
    const rows = view.main.querySelectorAll("[data-admins-list] [data-admin-account]");
    t.equal(rows.length, 1);
    t.assert(rows[0].textContent.includes("Invented Owner") && rows[0].textContent.includes("owner@example.invalid"), rows[0].textContent);
    t.equal(rows[0].querySelector("[data-admin-self]").textContent, "you");
    t.equal(view.main.querySelector("[data-admin-remove]"), null);
  });
});

testAsync("[admins] an account is found by name or email and made an admin, then can be removed", async (t) => {
  await withAdmins({}, async (view) => {
    await view.search("morgan");
    t.equal(view.status().textContent, "1 found.");
    const add = view.main.querySelector(`[data-admin-add="${MORGAN}"]`);
    t.equal(add.textContent, "Make Invented Morgan an admin");
    add.click(); await sessionTestSettle();
    t.equal(JSON.stringify(view.service.calls.setAdmin[0].slice(0, 2)), JSON.stringify([MORGAN, true]));
    t.equal(JSON.stringify(view.service.calls.setAdmin[0][2].roles), JSON.stringify(["player"]));
    t.equal(view.service.calls.setAdmin[0][2].self, ME);
    t.equal(view.status().textContent, "Invented Morgan is now an admin.");
    t.equal(view.main.querySelectorAll("[data-admins-list] [data-admin-account]").length, 2);
    t.equal(view.main.querySelector("[data-admins-results]"), null, "the search results are cleared");
    view.main.querySelector(`[data-admin-remove="${MORGAN}"]`).click(); await sessionTestSettle();
    t.equal(JSON.stringify(view.service.calls.setAdmin[1].slice(0, 2)), JSON.stringify([MORGAN, false]));
    t.equal(view.status().textContent, "Invented Morgan is no longer an admin.");
    await view.search("example.invalid");
    t.equal(view.main.querySelectorAll("[data-admins-results] [data-admin-account]").length, 3);
    t.assert(view.main.querySelector(`[data-admins-results] [data-admin-account="${ME}"]`).textContent.includes("already an admin"));
    t.equal(view.main.querySelector(`[data-admin-add="${NONAME}"]`).textContent, "Make noname@example.invalid an admin");
  });
});

testAsync("[admins] a search that finds nobody says why, and refusals are explained", async (t) => {
  await withAdmins({}, async (view) => {
    await view.search("nobody");
    t.equal(view.main.querySelector("[data-admins-none]").textContent, "No account matches. They need to sign in to the app once first.");
  });
  const short = adminTestService({ find: async () => { throw sessionTestError("invalid_search"); } });
  await withAdmins({ service: short }, async (view) => {
    await view.search("a");
    t.equal(view.error().textContent, "Type at least two letters of the name or email.");
  });
  const changed = adminTestService({ setAdmin: async () => { throw sessionTestError("changed"); } });
  await withAdmins({ service: changed }, async (view) => {
    await view.search("morgan");
    view.main.querySelector(`[data-admin-add="${MORGAN}"]`).click(); await sessionTestSettle();
    t.assert(view.error().textContent.startsWith("This account changed since the list was loaded."), view.error().textContent);
    t.equal(changed.calls.list.length, 2, "the list is read again");
  });
  const denied = adminTestService({ list: async () => { throw sessionTestError("access_denied"); } });
  await withAdmins({ service: denied }, async (view) => {
    t.equal(view.error().textContent, "Only admins can see and change who is an admin.");
  });
  await withAdmins({ service: null }, async (view) => {
    t.equal(view.error().textContent, "Accounts could not be loaded. Check your connection and reload.");
  });
});

testAsync("[admins] names and emails from the database are shown as text", async (t) => {
  const hostile = '<img src=x onerror="window.__adminEscaped = true">';
  const service = adminTestService({ list: async () => [{ id: MORGAN, display_name: hostile, email: "x@example.invalid", roles: ["admin"], admin: true }] });
  await withAdmins({ service }, async (view) => {
    t.equal(view.main.querySelectorAll("img").length, 0);
    t.assert(view.main.querySelector("[data-admin-account]").textContent.includes(hostile));
    t.equal(window.__adminEscaped, undefined);
  });
});
