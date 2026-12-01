export function feeLogicTests(fees, t) {
  const row = (id, values = {}) => ({ id, name: "Fee", game_type: "pickup", amount: 5, effective_from: "2026-01-01",
    effective_to: null, created_at: "2026-01-01T10:00:00+00:00", ...values });

  t.test("fee amounts are dollars with at most two decimals, and 0 means no fee", () => {
    for (const [text, amount] of [["5", 5], ["5.5", 5.5], ["5.50", 5.5], [" 12.25 ", 12.25], ["$7", 7], ["0", 0], ["9999.99", 9999.99]]) {
      t.equal(fees.feeAmount(text), amount, text);
    }
    for (const bad of ["", "abc", "-5", "5.555", "1e3", "10000", "5,00", "5 dollars", null, 5, "$"]) {
      t.equal(fees.feeAmount(bad), null, String(bad));
    }
    t.equal(fees.feeText(5), "$5.00");
    t.equal(fees.feeText(1234.5), "$1,234.50");
    t.equal(fees.feeText(0), "No fee");
    t.equal(fees.feeText(-1), "Fee unavailable");
  });

  t.test("fee dates are real calendar dates and are worded in full", () => {
    t.equal(fees.feeDate("2026-12-01"), "2026-12-01");
    for (const bad of ["2026-02-30", "2026-13-01", "26-12-01", "2026-12-1", "", null, "1999-12-31"]) t.equal(fees.feeDate(bad), null, String(bad));
    t.equal(fees.feeDateText("2026-12-01"), "Dec 1, 2026");
    t.equal(fees.feeDateText("2027-01-31"), "Jan 31, 2027");
    t.equal(fees.feeDateText("nope"), "Date unavailable");
  });

  t.test("the fee in force is the latest entry that has started and not ended, as the database picks it", () => {
    const rows = [row("a"), row("b", { amount: 7, effective_from: "2026-06-01" }),
      row("c", { amount: 9, effective_from: "2027-01-01" }), row("d", { game_type: "training", amount: 3 })];
    t.equal(fees.feeInForce(rows, "pickup", "2026-03-01").id, "a");
    t.equal(fees.feeInForce(rows, "pickup", "2026-06-01").id, "b");
    t.equal(fees.feeInForce(rows, "pickup", "2026-12-31").id, "b");
    t.equal(fees.feeInForce(rows, "pickup", "2027-01-01").id, "c");
    t.equal(fees.feeInForce(rows, "pickup", "2025-12-31"), null);
    t.equal(fees.feeInForce(rows, "training", "2026-03-01").id, "d");
    t.equal(fees.feeInForce([], "pickup", "2026-03-01"), null);
    // Two entries from the same day: the one written later wins; an ended entry no longer counts.
    const sameDay = [row("a", { created_at: "2026-01-01T10:00:00+00:00" }), row("b", { amount: 6, created_at: "2026-01-01T11:00:00+00:00" })];
    t.equal(fees.feeInForce(sameDay, "pickup", "2026-02-01").id, "b");
    t.equal(fees.feeInForce([row("a", { effective_to: "2026-01-31" })], "pickup", "2026-02-01"), null);
    t.equal(fees.feeInForce([row("a", { effective_to: "2026-02-01" })], "pickup", "2026-02-01").id, "a");
  });

  t.test("upcoming fee changes are listed soonest first", () => {
    const rows = [row("a"), row("c", { effective_from: "2027-06-01" }), row("b", { effective_from: "2027-01-01" }),
      row("d", { game_type: "training", effective_from: "2027-03-01" })];
    t.equal(fees.feeUpcoming(rows, "pickup", "2026-12-01").map((entry) => entry.id).join(), "b,c");
    t.equal(fees.feeUpcoming(rows, "training", "2026-12-01").map((entry) => entry.id).join(), "d");
    t.equal(fees.feeUpcoming(rows, "pickup", "2027-06-01").length, 0);
  });

  t.test("fee limits and types are fixed", () => {
    t.assert(Object.isFrozen(fees.FEE_TYPES) && Object.isFrozen(fees.FEE_LIMITS));
    t.equal(fees.FEE_TYPES.join(), "pickup,training,friendly");
  });
}
