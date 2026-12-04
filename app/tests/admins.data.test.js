// The admin service against a stand-in for the table query builder, shared by the browser page
// and the command line. No network, Auth or database call is made.
export function adminDataTests(admins, t) {
  const me = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const other = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const account = (id, name, values = {}) => ({ id, display_name: name, email: `${name.toLowerCase().replace(/\s+/g, ".") || "nameless"}@example.invalid`,
    roles: [], ...values });
  const result = (data) => ({ data, error: null });
  // An account's own player profile: the name its owner shows on the sign-up lists.
  const player = (accountId, name) => ({ account_id: accountId, display_name: name });
  const third = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const refused = (code) => ({ data: null, error: { code, message: "PRIVATE" } });
  function table(...responses) {
    const queue = [...responses];
    const client = { queries: [], rpc() { throw new Error("no function call here"); },
      from(name) {
        const steps = [["from", name]];
        client.queries.push(steps);
        const builder = { then(resolve, reject) {
          const response = queue.shift();
          return Promise.resolve().then(() => { if (response instanceof Error) throw response; return response; }).then(resolve, reject);
        } };
        for (const step of ["select", "contains", "containedBy", "ilike", "in", "not", "order", "limit", "update", "eq", "abortSignal"]) {
          builder[step] = (...args) => { steps.push([step, ...args]); return builder; };
        }
        return builder;
      } };
    return client;
  }
  const service = (client, values = {}) => admins.createAdminService({ client, ...values });
  async function rejects(promise, code, a) {
    let error;
    try { await promise; } catch (caught) { error = caught; }
    a.equal(error?.code, code);
  }

  t.testAsync("[admins data] the list reads the accounts whose roles include admin, and the name of each one's player", async (a) => {
    const client = table(result([account(other, "Zed", { roles: ["admin", "player"] }), account(me, "", { roles: ["admin"] })]),
      result([player(me, "Amy Player")]));
    const list = await service(client).list();
    a.equal(JSON.stringify(client.queries[0]), JSON.stringify([["from", "profiles"], ["select", "id,display_name,email,roles"],
      ["contains", "roles", ["admin"]], ["order", "display_name", { ascending: true }], ["order", "id", { ascending: true }], ["limit", 200]]));
    a.equal(JSON.stringify(client.queries[1]), JSON.stringify([["from", "players"], ["select", "account_id,display_name"],
      ["in", "account_id", [other, me]], ["limit", 2]]));
    a.equal(list.map((entry) => admins.adminShownName(entry)).join(), "Amy Player,Zed", "in the order of the names they are shown by");
    a.equal(JSON.stringify(list.map((entry) => entry.player)), JSON.stringify(["Amy Player", ""]));
    a.equal(list[1].admin, true);
    // No admin: nothing more is asked.
    const none = table(result([]));
    a.equal((await service(none).list()).length, 0);
    a.equal(none.queries.length, 1);
    await rejects(service(table(refused("42501"))).list(), "access_denied", a);
    await rejects(service(table(new Error("network"))).list(), "load_failed", a);
    for (const bad of [null, result({}), result([account("x", "Amy")]), result([account(me, "Amy", { roles: ["owner"] })]),
      result([account(me, "Amy", { email: 7 })])]) await rejects(service(table(bad)).list(), "load_failed", a);
    // The players' answer is checked the same way: more rows than accounts, or a row that is not a name for an account.
    for (const bad of [null, refused("XX000"), result([player(me, "A"), player(other, "B")]), result([player("x", "A")]),
      result([player(me, 7)]), result([player(me, "x".repeat(401))])]) {
      await rejects(service(table(result([account(me, "Amy", { roles: ["admin"] })]), bad)).list(), "load_failed", a);
    }
    await rejects(service(table(result([account(me, "Amy", { roles: ["admin"] })]), refused("42501"))).list(), "access_denied", a);
    await rejects(service(table(result([])), { isCurrent: () => false }).list(), "stale_request", a);
  });

  t.testAsync("[admins data] the players of many accounts are asked for fifty at a time", async (a) => {
    const id = (number) => `dddddddd-dddd-4ddd-8ddd-${String(number).padStart(12, "0")}`;
    const many = Array.from({ length: 51 }, (_unused, index) => account(id(index), `Admin ${String(index).padStart(2, "0")}`, { roles: ["admin"] }));
    const client = table(result(many), result([player(id(0), "First Player")]), result([player(id(50), "Last Player")]));
    const list = await service(client).list();
    a.equal(client.queries.length, 3);
    a.equal(client.queries[1][2][2].length, 50);
    a.equal(JSON.stringify(client.queries[1][3]), JSON.stringify(["limit", 50]));
    a.equal(JSON.stringify(client.queries[2].slice(2)), JSON.stringify([["in", "account_id", [id(50)]], ["limit", 1]]));
    a.equal(list.length, 51);
    a.equal(list.find((entry) => entry.id === id(0)).player, "First Player");
    a.equal(list.find((entry) => entry.id === id(50)).player, "Last Player");
    a.equal(list.find((entry) => entry.id === id(7)).player, "");
  });

  t.testAsync("[admins data] an account is shown by its player's name, then its own name, then its email", (a) => {
    a.equal(admins.adminShownName({ display_name: "Account Name", email: "x@example.invalid", player: "Player Name" }), "Player Name");
    a.equal(admins.adminShownName({ display_name: " Account Name ", email: "x@example.invalid", player: "  " }), "Account Name");
    a.equal(admins.adminShownName({ display_name: "", email: "x@example.invalid", player: "" }), "x@example.invalid");
    a.equal(admins.adminShownName({ display_name: "", email: "x@example.invalid" }), "x@example.invalid", "an account row with no player field");
  });

  t.testAsync("[admins data] a search looks in account names, in emails and in players' names, and returns each account once", async (a) => {
    // The account's own name and email find two accounts; a player's name finds one of them again and a third.
    const client = table(result([account(other, "Sam Example")]), result([account(other, "Sam Example"), account(me, "", { email: "sam@example.invalid" })]),
      result([player(other, "Sammy"), player(third, "Sam Third")]), result([account(third, "")]),
      result([player(other, "Sammy"), player(third, "Sam Third")]));
    const found = await service(client).find("  sam ");
    a.equal(JSON.stringify(client.queries[0].slice(2, 3)), JSON.stringify([["ilike", "display_name", "%sam%"]]));
    a.equal(JSON.stringify(client.queries[1].slice(2, 3)), JSON.stringify([["ilike", "email", "%sam%"]]));
    a.equal(JSON.stringify(client.queries[2]), JSON.stringify([["from", "players"], ["select", "account_id,display_name"],
      ["ilike", "display_name", "%sam%"], ["not", "account_id", "is", null], ["order", "display_name", { ascending: true }],
      ["order", "account_id", { ascending: true }], ["limit", 20]]), "only players who have an account");
    a.equal(JSON.stringify(client.queries[3]), JSON.stringify([["from", "profiles"], ["select", "id,display_name,email,roles"],
      ["in", "id", [third]], ["limit", 1]]), "only the account not found already is read");
    a.equal(JSON.stringify(client.queries[4].slice(2)), JSON.stringify([["in", "account_id", [other, me, third]], ["limit", 3]]));
    a.equal(client.queries.length, 5);
    a.equal(found.length, 3);
    a.equal(found.map((entry) => admins.adminShownName(entry)).sort().join(" | "), "Sam Third | Sammy | sam@example.invalid");
    a.equal(admins.adminShownName(found[0]), "Sam Third", "in the order of the names they are shown by");
    a.equal(found.find((entry) => entry.id === third).display_name, "", "found by the player's name alone");
    a.equal(admins.adminSearchPattern("50%_x"), "%50\\%\\_x%");
    const idle = table();
    for (const bad of ["", "a", null, "x".repeat(81)]) await rejects(service(idle).find(bad), "invalid_search", a);
    a.equal(idle.queries.length, 0);
  });

  t.testAsync("[admins data] a search that every player's account already answered asks for no account again, and one that finds nobody asks for no names", async (a) => {
    const known = table(result([account(other, "Sam Example")]), result([]), result([player(other, "Sam Example")]), result([player(other, "Sam Example")]));
    const found = await service(known).find("sam");
    a.equal(known.queries.length, 4, "name, email, players, the names");
    a.equal(found.length, 1);
    a.equal(found[0].player, "Sam Example");
    const nobody = table(result([]), result([]), result([]));
    a.equal((await service(nobody).find("nobody")).length, 0);
    a.equal(nobody.queries.length, 3);
    // A refused or broken answer about the players stops the search; it is not shown half-done.
    await rejects(service(table(result([]), result([]), refused("42501"))).find("sam"), "access_denied", a);
    await rejects(service(table(result([]), result([]), result([{ account_id: null, display_name: "Guest" }]))).find("sam"), "load_failed", a);
    // A player whose account this admin cannot read is not shown, and no name is asked for.
    const hidden = table(result([]), result([]), result([player(third, "Sam Third")]), result([]));
    a.equal((await service(hidden).find("sam")).length, 0);
    a.equal(hidden.queries.length, 4);
  });

  t.testAsync("[admins data] making an admin adds the role and matches the roles that were shown", async (a) => {
    const client = table(result([account(other, "Sam Example", { roles: ["player", "admin"] })]));
    const saved = await service(client).setAdmin(other, true, { roles: ["player"], self: me });
    a.equal(JSON.stringify(client.queries[0]), JSON.stringify([["from", "profiles"], ["update", { roles: ["player", "admin"] }],
      ["eq", "id", other], ["contains", "roles", ["player"]], ["containedBy", "roles", ["player"]],
      ["select", "id,display_name,email,roles"]]));
    a.equal(saved.admin, true);
    const removing = table(result([account(other, "Sam Example", { roles: ["player"] })]));
    const removed = await service(removing).setAdmin(other, false, { roles: ["admin", "player"], self: me });
    a.equal(JSON.stringify(removing.queries[0][1]), JSON.stringify(["update", { roles: ["player"] }]));
    a.equal(removed.admin, false);
  });

  t.testAsync("[admins data] nobody changes their own admin role, and unclear answers are reported apart", async (a) => {
    const idle = table();
    await rejects(service(idle).setAdmin(me, false, { roles: ["admin"], self: me }), "own_role", a);
    await rejects(service(idle).setAdmin("x", true, { roles: [], self: me }), "invalid_change", a);
    await rejects(service(idle).setAdmin(other, "yes", { roles: [], self: me }), "invalid_change", a);
    await rejects(service(idle).setAdmin(other, true, { roles: ["owner"], self: me }), "invalid_change", a);
    await rejects(service(idle).setAdmin(other, true, { roles: [] }), "invalid_change", a);
    a.equal(idle.queries.length, 0);
    await rejects(service(table(result([]))).setAdmin(other, true, { roles: [], self: me }), "changed", a);
    await rejects(service(table(refused("42501"))).setAdmin(other, true, { roles: [], self: me }), "access_denied", a);
    for (const unclear of [new Error("network"), null, refused("XX000"), result([account(other, "Sam", { roles: [] })]),
      result([account(me, "Amy", { roles: ["admin"] })])]) {
      await rejects(service(table(unclear)).setAdmin(other, true, { roles: [], self: me }), "unconfirmed", a);
    }
    let error;
    try { admins.createAdminService({ client: {} }); } catch (caught) { error = caught; }
    a.equal(error?.code, "load_failed");
  });
}
