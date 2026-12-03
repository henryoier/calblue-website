// The admin service against a stand-in for the table query builder, shared by the browser page
// and the command line. No network, Auth or database call is made.
export function adminDataTests(admins, t) {
  const me = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const other = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const account = (id, name, values = {}) => ({ id, display_name: name, email: `${name.toLowerCase().replace(/\s+/g, ".") || "nameless"}@example.invalid`,
    roles: [], ...values });
  const result = (data) => ({ data, error: null });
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
        for (const step of ["select", "contains", "containedBy", "ilike", "order", "limit", "update", "eq", "abortSignal"]) {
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

  t.testAsync("[admins data] the list reads the accounts whose roles include admin", async (a) => {
    const client = table(result([account(other, "Zed", { roles: ["admin", "player"] }), account(me, "Amy", { roles: ["admin"] })]));
    const list = await service(client).list();
    a.equal(JSON.stringify(client.queries[0]), JSON.stringify([["from", "profiles"], ["select", "id,display_name,email,roles"],
      ["contains", "roles", ["admin"]], ["order", "display_name", { ascending: true }], ["order", "id", { ascending: true }], ["limit", 200]]));
    a.equal(list.map((entry) => entry.display_name).join(), "Amy,Zed");
    a.equal(list[1].admin, true);
    await rejects(service(table(refused("42501"))).list(), "access_denied", a);
    await rejects(service(table(new Error("network"))).list(), "load_failed", a);
    for (const bad of [null, result({}), result([account("x", "Amy")]), result([account(me, "Amy", { roles: ["owner"] })]),
      result([account(me, "Amy", { email: 7 })])]) await rejects(service(table(bad)).list(), "load_failed", a);
    await rejects(service(table(result([])), { isCurrent: () => false }).list(), "stale_request", a);
  });

  t.testAsync("[admins data] a search looks in names and in emails and returns each account once", async (a) => {
    const client = table(result([account(other, "Sam Example")]), result([account(other, "Sam Example"), account(me, "", { email: "sam@example.invalid" })]));
    const found = await service(client).find("  sam ");
    a.equal(JSON.stringify(client.queries[0].slice(2, 3)), JSON.stringify([["ilike", "display_name", "%sam%"]]));
    a.equal(JSON.stringify(client.queries[1].slice(2, 3)), JSON.stringify([["ilike", "email", "%sam%"]]));
    a.equal(found.length, 2);
    a.equal(admins.adminSearchPattern("50%_x"), "%50\\%\\_x%");
    const idle = table();
    for (const bad of ["", "a", null, "x".repeat(81)]) await rejects(service(idle).find(bad), "invalid_search", a);
    a.equal(idle.queries.length, 0);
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
