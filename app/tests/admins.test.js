import { adminsView } from "../views/admins.js";
import { testAsync } from "./runner.js";
import { sessionTestSettle, sessionTestId, sessionTestError, sessionTestGate } from "./sessions.test.js";

// Native DOM tests for the Admins page, with an invented in-memory service.
const ME = sessionTestId(701);
const MORGAN = sessionTestId(702);
const NONAME = sessionTestId(703);
const RILEY = sessionTestId(704);
export function adminTestService(overrides = {}) {
  // `player` is the name of the account's own player profile: the one on the sign-up lists.
  const accounts = [{ id: ME, display_name: "Invented Owner", email: "owner@example.invalid", roles: ["admin"], admin: true, player: "" },
    { id: MORGAN, display_name: "Invented Morgan", email: "morgan@example.invalid", roles: ["player"], admin: false, player: "" },
    { id: NONAME, display_name: "", email: "noname@example.invalid", roles: [], admin: false, player: "" },
    // `alias` is the Chinese name of the account's player: only this one has one.
    { id: RILEY, display_name: "", email: "r7@example.invalid", roles: [], admin: false, player: "Invented Riley", alias: "莱利" }];
  const calls = { list: [], find: [], setAdmin: [] };
  const implementations = {
    list: async () => accounts.filter((account) => account.admin).map((account) => ({ ...account })),
    find: async (text) => accounts.filter((account) => `${account.display_name} ${account.email} ${account.player} ${account.alias || ""}`.toLowerCase()
      .includes(text.trim().toLowerCase())).map((account) => ({ ...account })),
    setAdmin: async (id, admin) => {
      const account = accounts.find((candidate) => candidate.id === id);
      account.admin = admin;
      account.roles = admin ? [...account.roles, "admin"] : account.roles.filter((role) => role !== "admin");
      // The real service answers with the account row alone, which carries no player name.
      return { ...account, player: "" };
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
  // The pause before a typed search is none here: the tests wait for no clock.
  const cleanup = adminsView(main, { self: ME, searchDelay: 0, ...setup, service });
  const view = { main, service, cleanup, status: () => main.querySelector("[data-sessions-status]"), error: () => main.querySelector("[data-sessions-error]"),
    field: () => main.querySelector("#admins-q"),
    // Types into the field, as a person does: the keyboard is in it, and no button is pressed.
    type: async (text) => {
      const field = main.querySelector("#admins-q");
      field.focus();
      field.value = text;
      field.dispatchEvent(new Event("input", { bubbles: true }));
      await sessionTestSettle();
    },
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
    t.equal(view.main.querySelectorAll("[data-admins-results] [data-admin-account]").length, 4);
    t.assert(view.main.querySelector(`[data-admins-results] [data-admin-account="${ME}"]`).textContent.includes("already an admin"));
    t.equal(view.main.querySelector(`[data-admin-add="${NONAME}"]`).textContent, "Make noname@example.invalid an admin");
  });
});

testAsync("[admins] an account is found and shown by the name of its player, with no email asked for", async (t) => {
  await withAdmins({}, async (view) => {
    const field = view.main.querySelector("#admins-q");
    const help = view.main.querySelector(`#${field.getAttribute("aria-describedby")}`);
    t.equal(help.textContent, "The name is the one the person shows on the sign-up lists, or their Chinese name. Results appear as you type.");
    // The account has no name of its own, and "riley" is not in its email.
    await view.search("riley");
    t.equal(view.status().textContent, "1 found.");
    const row = view.main.querySelector(`[data-admins-results] [data-admin-account="${RILEY}"]`);
    t.equal(row.querySelector("span").firstChild.textContent.trim(), "Invented Riley", "the player's name comes first");
    t.equal(row.querySelector(".app-muted").textContent, "r7@example.invalid", "the email beside it tells two people of one name apart");
    const add = view.main.querySelector(`[data-admin-add="${RILEY}"]`);
    t.equal(add.textContent, "Make Invented Riley an admin");
    add.click(); await sessionTestSettle();
    t.equal(view.status().textContent, "Invented Riley is now an admin.", "by the name the row showed, though the saved row carries none");
    const listed = view.main.querySelector(`[data-admins-list] [data-admin-account="${RILEY}"]`);
    t.assert(listed.textContent.includes("Invented Riley") && listed.textContent.includes("r7@example.invalid"), listed.textContent);
    view.main.querySelector(`[data-admin-remove="${RILEY}"]`).click(); await sessionTestSettle();
    t.equal(view.status().textContent, "Invented Riley is no longer an admin.");
    // With neither name, the email stands alone and is not written twice.
    await view.search("noname");
    const bare = view.main.querySelector(`[data-admins-results] [data-admin-account="${NONAME}"]`);
    t.equal(bare.querySelector("span").textContent, "noname@example.invalid");
    t.equal(bare.querySelector("span .app-muted"), null);
  });
});

testAsync("[admins] typing finds accounts with no button pressed, and the field keeps the keyboard", async (t) => {
  await withAdmins({}, async (view) => {
    const field = view.field();
    await view.type("mor");
    t.equal(view.service.calls.find.length, 1);
    t.equal(view.service.calls.find[0][0], "mor");
    t.assert(view.main.querySelector(`[data-admins-results] [data-admin-account="${MORGAN}"]`), "the account is on the page");
    t.equal(view.field(), field, "the field is the one that was typed into");
    t.equal(document.activeElement, field, "the keyboard stays in the field");
    t.equal(field.disabled, false);
    t.equal(field.value, "mor");
    t.equal(view.status().textContent, "", "no message covers the screen's bottom edge while typing");
    t.equal(view.main.querySelector("[data-admins-found]").getAttribute("aria-live"), "polite", "a screen reader hears the results");
    // More letters: the results follow.
    await view.type("riley");
    t.equal(view.main.querySelector(`[data-admins-results] [data-admin-account="${MORGAN}"]`), null);
    t.assert(view.main.querySelector(`[data-admins-results] [data-admin-account="${RILEY}"]`));
    await view.type("zzz");
    t.equal(view.main.querySelector("[data-admins-none]").textContent, "No account matches. They need to sign in to the app once first.");
    // One letter is too little to search for: nothing is asked, nothing is complained about, and the old answer goes.
    await view.type("z");
    t.equal(view.service.calls.find.length, 3);
    t.equal(view.main.querySelector("[data-admins-found]").children.length, 0);
    t.equal(view.error().hidden, true);
    t.equal(document.activeElement, field);
    // An account found by typing is made an admin like any other.
    await view.type("morgan");
    view.main.querySelector(`[data-admin-add="${MORGAN}"]`).click(); await sessionTestSettle();
    t.equal(view.status().textContent, "Invented Morgan is now an admin.");
    t.equal(view.main.querySelector("[data-admins-results]"), null);
  });
});

testAsync("[admins] of two searches started by typing only the newer answer is shown, and a failure does not take the keyboard", async (t) => {
  const first = sessionTestGate();
  let asked = 0;
  const slow = adminTestService({ find: async () => {
    asked += 1;
    return asked === 1 ? first.promise
      : [{ id: RILEY, display_name: "", email: "r7@example.invalid", roles: [], admin: false, player: "Invented Riley" }];
  } });
  await withAdmins({ service: slow }, async (view) => {
    await view.type("mor");       // its answer is still on the way
    t.equal(view.field().disabled, false, "the field is usable while its search runs");
    await view.type("riley");
    t.equal(slow.calls.find.length, 2);
    t.assert(slow.calls.find[0][1].signal.aborted, "the older request is given up");
    t.assert(!slow.calls.find[1][1].signal.aborted);
    first.resolve([{ id: MORGAN, display_name: "Invented Morgan", email: "morgan@example.invalid", roles: ["player"], admin: false, player: "" }]);
    await sessionTestSettle();
    t.equal(view.main.querySelector(`[data-admins-results] [data-admin-account="${MORGAN}"]`), null, "the late answer is not shown");
    t.assert(view.main.querySelector(`[data-admins-results] [data-admin-account="${RILEY}"]`));
  });
  const failing = adminTestService({ find: async () => { throw sessionTestError("load_failed"); } });
  await withAdmins({ service: failing }, async (view) => {
    await view.type("mor");
    t.equal(view.error().textContent, "Accounts could not be loaded. Check your connection and reload.");
    t.equal(document.activeElement, view.field(), "the problem is said without taking the keyboard");
    t.equal(view.field().disabled, false);
  });
});

testAsync("[admins] Enter and the Search button search at once, in place of a search that typing started; leaving the page drops one", async (t) => {
  // A pause that does not end within the test: only the form can have searched.
  await withAdmins({ searchDelay: 60000 }, async (view) => {
    const field = view.field();
    field.value = "morgan";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await view.search("morgan");
    t.equal(view.service.calls.find.length, 1, "one search, not two");
    t.equal(view.status().textContent, "1 found.");
  });
  const service = adminTestService();
  await withAdmins({ service }, async (view) => {
    const field = view.field();
    field.value = "morgan";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    view.cleanup();
    await sessionTestSettle();
    t.equal(service.calls.find.length, 0, "nothing is asked for after the page was left");
  });
});

testAsync("[admins] an account is found by its player's Chinese name, from one character, and that name stands beside the name", async (t) => {
  await withAdmins({}, async (view) => {
    await view.type("莱");
    t.equal(view.service.calls.find.length, 1, "one Chinese character is searched for");
    t.equal(view.service.calls.find[0][0], "莱");
    const row = view.main.querySelector(`[data-admins-results] [data-admin-account="${RILEY}"]`);
    const alias = row.querySelector("[data-admin-alias]");
    t.equal(alias.textContent, "莱利");
    t.equal(`${alias.getAttribute("lang")} ${alias.getAttribute("translate")}`, "zh-Hans no", "a name is in its own language and is never translated");
    t.equal(row.querySelector("span").textContent.replace(/\s+/g, " ").trim(), "Invented Riley 莱利 r7@example.invalid");
    t.equal(view.main.querySelector(`[data-admin-add="${RILEY}"]`).textContent, "Make Invented Riley an admin");
    // One Latin letter is still too little: nothing is asked, and the results go.
    await view.type("r");
    t.equal(view.service.calls.find.length, 1);
    t.equal(view.main.querySelector("[data-admins-found]").children.length, 0);
    // An account whose player has no Chinese name shows none.
    await view.type("morgan");
    t.equal(view.main.querySelector(`[data-admin-account="${MORGAN}"] [data-admin-alias]`), null);
    // Made an admin, the account keeps its Chinese name on the list of admins.
    await view.type("莱利");
    view.main.querySelector(`[data-admin-add="${RILEY}"]`).click(); await sessionTestSettle();
    t.equal(view.status().textContent, "Invented Riley is now an admin.");
    t.equal(view.main.querySelector(`[data-admins-list] [data-admin-account="${RILEY}"] [data-admin-alias]`).textContent, "莱利");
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
    t.equal(view.error().textContent, "Type at least two letters of the name or email, or one Chinese character.");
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
  const service = adminTestService({ list: async () => [{ id: MORGAN, display_name: hostile, email: "x@example.invalid", roles: ["admin"], admin: true, player: "" }] });
  await withAdmins({ service }, async (view) => {
    t.equal(view.main.querySelectorAll("img").length, 0);
    t.assert(view.main.querySelector("[data-admin-account]").textContent.includes(hostile));
    t.equal(window.__adminEscaped, undefined);
  });
  const byPlayer = adminTestService({ list: async () => [{ id: MORGAN, display_name: "", email: "x@example.invalid", roles: ["admin"], admin: true, player: hostile }] });
  await withAdmins({ service: byPlayer }, async (view) => {
    t.equal(view.main.querySelectorAll("img").length, 0);
    t.assert(view.main.querySelector("[data-admin-account]").textContent.includes(hostile));
    t.equal(window.__adminEscaped, undefined);
  });
});
