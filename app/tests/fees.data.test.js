// The fee service against a stand-in for the table query builder, shared by the browser page and
// the command line. No network, Auth or database call is made.
export function feeDataTests(fees, t) {
  const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const stored = (values = {}) => ({ id, name: "Pickup fee from 2026-12-01", competition_id: null, game_type: "pickup",
    amount: 5, effective_from: "2026-12-01", effective_to: null, created_at: "2026-11-30T10:00:00+00:00", ...values });
  const result = (data) => ({ data, error: null });
  const refused = (code) => ({ data: null, error: { code, message: "PRIVATE", details: "PRIVATE", hint: "PRIVATE" } });
  function table(response) {
    const steps = [];
    const builder = {
      then(resolve, reject) {
        return Promise.resolve().then(() => {
          if (response instanceof Error) throw response;
          return typeof response === "function" ? response() : response;
        }).then(resolve, reject);
      },
    };
    for (const name of ["select", "is", "in", "order", "limit", "insert", "single", "abortSignal"]) {
      builder[name] = (...args) => { steps.push([name, ...args]); return builder; };
    }
    const client = { steps, tables: [], rpc() { throw new Error("no function call here"); },
      from(name) { client.tables.push(name); return builder; } };
    return client;
  }
  const service = (client, values = {}) => fees.createFeeService({ client, ...values });
  async function rejects(promise, code, a) {
    let error;
    try { await promise; } catch (caught) { error = caught; }
    a.equal(error?.code, code);
    if (error) a.equal(error.message, code);
  }

  t.testAsync("[fees data] the list reads club-wide pickup and training entries, newest first", async (a) => {
    const client = table(result([stored(), stored({ id: id.replace(/a/g, "b"), game_type: "training", amount: "3.50" })]));
    const rows = await service(client).list();
    a.equal(client.tables.join(), "fee_schedules");
    a.equal(JSON.stringify(client.steps), JSON.stringify([
      ["select", "id,name,competition_id,game_type,amount,effective_from,effective_to,created_at"],
      ["is", "competition_id", null], ["in", "game_type", ["pickup", "training", "friendly"]],
      ["order", "effective_from", { ascending: false }], ["order", "created_at", { ascending: false }],
      ["order", "id", { ascending: true }], ["limit", 200]]));
    a.equal(rows.length, 2);
    a.equal(rows[0].amount, 5);
    a.equal(rows[1].amount, 3.5);
    a.equal(rows[0].competition_id, undefined);
  });

  t.testAsync("[fees data] a list that is refused, fails or looks wrong is reported apart", async (a) => {
    await rejects(service(table(refused("42501"))).list(), "access_denied", a);
    await rejects(service(table(new Error("network"))).list(), "load_failed", a);
    for (const bad of [null, { error: null }, result({}), result([stored({ competition_id: id })]),
      result([stored({ game_type: "league" })]), result([stored({ amount: -1 })]), result([stored({ effective_from: "soon" })]),
      result([stored({ id: "x" })]), result(Array.from({ length: 201 }, () => stored()))]) {
      await rejects(service(table(bad)).list(), "load_failed", a);
    }
    await rejects(service(table(result([])), { isCurrent: () => false }).list(), "stale_request", a);
    await rejects(service(table(result([]))).list({ signal: { aborted: true } }), "stale_request", a);
  });

  t.testAsync("[fees data] setting a fee adds one entry with a name, a type, an amount and a start date", async (a) => {
    const client = table(result(stored({ amount: 7.5, effective_from: "2027-01-01" })));
    const row = await service(client).set("pickup", " 7.50 ", "2027-01-01");
    a.equal(JSON.stringify(client.steps), JSON.stringify([
      ["insert", { name: "Pickup fee from 2027-01-01", game_type: "pickup", amount: 7.5, effective_from: "2027-01-01" }],
      ["select", "id,name,competition_id,game_type,amount,effective_from,effective_to,created_at"], ["single"]]));
    a.equal(row.amount, 7.5);
    const free = table(result(stored({ game_type: "training", amount: 0, effective_from: "2027-01-01" })));
    a.equal((await service(free).set("training", "0", "2027-01-01")).amount, 0);
    a.equal(free.steps[0][1].name, "Training fee from 2027-01-01");
    const game = table(result(stored({ game_type: "friendly", amount: 10, effective_from: "2027-01-01" })));
    a.equal((await service(game).set("friendly", "10", "2027-01-01")).game_type, "friendly");
    a.equal(game.steps[0][1].name, "Game fee from 2027-01-01");
  });

  t.testAsync("[fees data] a fee that is typed wrongly is refused before anything is sent", async (a) => {
    const client = table(result(stored()));
    for (const [type, amount, from] of [["league", "5", "2027-01-01"], ["pickup", "five", "2027-01-01"],
      ["pickup", "-5", "2027-01-01"], ["pickup", "5", "2027-02-30"], ["pickup", "5", ""], ["pickup", 5, "2027-01-01"]]) {
      await rejects(service(client).set(type, amount, from), "invalid_fee", a);
    }
    a.equal(client.tables.length, 0);
  });

  t.testAsync("[fees data] a save is confirmed only by the entry that was asked for", async (a) => {
    await rejects(service(table(refused("42501"))).set("pickup", "5", "2026-12-01"), "access_denied", a);
    await rejects(service(table(refused("23514"))).set("pickup", "5", "2026-12-01"), "invalid_fee", a);
    for (const unclear of [new Error("network"), null, result(null), refused("XX000"), result(stored({ amount: 6 })),
      result(stored({ game_type: "training" })), result(stored({ effective_from: "2026-12-02" }))]) {
      await rejects(service(table(unclear)).set("pickup", "5", "2026-12-01"), "unconfirmed", a);
    }
    let current = true;
    const client = table(() => { current = false; return result(stored()); });
    await rejects(service(client, { isCurrent: () => current }).set("pickup", "5", "2026-12-01"), "unconfirmed", a);
  });

  t.testAsync("[fees data] only one save runs at a time", async (a) => {
    let release;
    const pending = new Promise((resolve) => { release = resolve; });
    const client = table(() => pending);
    const admin = service(client);
    const first = admin.set("pickup", "5", "2026-12-01");
    await rejects(admin.set("pickup", "6", "2026-12-01"), "busy", a);
    release(result(stored()));
    a.equal((await first).amount, 5);
    let error;
    try { fees.createFeeService({ client: {} }); } catch (caught) { error = caught; }
    a.equal(error?.code, "load_failed");
  });
}
