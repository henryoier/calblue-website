// The pacing of address changes, with a made-up clock. See address-guard.js for why it exists.
import { ADDRESS_LIMIT, createAddressPacer } from "./address-guard.js";
import { testAsync } from "./runner.js";

function pacerWithClock() {
  let clock = 0;
  const slept = [];
  const announced = [];
  const pacer = createAddressPacer({ now: () => clock, onWait: (ms) => announced.push(ms),
    sleep: async (ms) => { slept.push(ms); clock += ms; } });
  return { pacer, slept, announced, pass: (ms) => { clock += ms; } };
}
// Makes `count` changes and returns how many of them the browser would honour.
const changes = (pacer, count) => {
  let honoured = 0;
  for (let made = 0; made < count; made += 1) if (pacer.change()) honoured += 1;
  return honoured;
};

testAsync("[test page] the count is the browser's: 200 pass, the next passes only after ten seconds and begins a new count", async (t) => {
  const { pacer, pass } = pacerWithClock();
  t.equal(changes(pacer, 200), 200);
  t.equal(pacer.change(), false, "the 201st, at once");
  pass(10000);
  t.equal(pacer.change(), false, "exactly ten seconds is not more than ten seconds");
  pass(1);
  t.equal(pacer.change(), true);
  t.equal(pacer.state.count, 1, "it is the first of a new count");
  t.equal(pacer.state.since, 10001);
  t.equal(changes(pacer, 199), 199);
  t.equal(pacer.change(), false, "and the new count has the same limit");
  t.equal(pacer.state.total, 403);
  t.equal(JSON.stringify(ADDRESS_LIMIT), JSON.stringify({ changes: 200, windowMs: 10000, headroom: 40, marginMs: 250 }));
  t.assert(Object.isFrozen(ADDRESS_LIMIT));
});

testAsync("[test page] while a whole test fits, or once the ten seconds are over, a test starts at once", async (t) => {
  const { pacer, slept, pass } = pacerWithClock();
  t.equal(await pacer.pace(), 0, "nothing has changed the address yet");
  changes(pacer, 160);
  pass(1000);
  t.equal(await pacer.pace(), 0, "160 changes leave room for 40 more");
  pacer.change();
  pass(9001);
  t.equal(await pacer.pace(), 0, "161 changes, but the ten seconds are over");
  t.equal(slept.length, 0);
  t.equal(pacer.state.pauses, 0);
});

testAsync("[test page] when a test no longer fits, it waits for the ten seconds to end, and the next count begins inside it", async (t) => {
  const { pacer, slept, announced, pass } = pacerWithClock();
  changes(pacer, 161);
  pass(2000);
  t.equal(await pacer.pace(), 8250, "the eight seconds that are left, and a margin");
  t.equal(JSON.stringify(slept), "[8250]");
  t.equal(JSON.stringify(announced), "[8250]", "the page is told before the wait");
  t.equal(pacer.state.pauses, 1);
  t.equal(await pacer.pace(), 0, "the test after it starts at once");
  t.equal(changes(pacer, 40), 40, "every change of the test is honoured, also the one that passes 200");
  t.equal(pacer.state.count, 1);
  t.equal(pacer.state.since, 10250);
  t.equal(await pacer.pace(), 0);
});

testAsync("[test page] the ten seconds run from where the browser began its count, however slowly the changes came", async (t) => {
  const { pacer, pass } = pacerWithClock();
  // 200 changes, one every quarter of a second: all honoured, and the count never began again.
  for (let made = 0; made < 200; made += 1) { pacer.change(); pass(250); }
  t.equal(pacer.state.count, 200);
  // The 201st comes 50 s after the start: honoured, and the first of a count that begins now.
  t.equal(pacer.change(), true);
  t.equal(pacer.state.since, 50000);
  changes(pacer, 46);
  pass(4500);
  changes(pacer, 114);
  // 161 changes within 4.5 s of that beginning. A test's 40 more would be ignored from the 201st on.
  t.equal(await pacer.pace(), 5750, "it waits until ten seconds after 50 s, not after any earlier time");
  t.equal(changes(pacer, 40), 40);
});

testAsync("[test page] the most changes one test made is kept, and loading the suites counts for no test", async (t) => {
  const { pacer } = pacerWithClock();
  changes(pacer, 30);
  await pacer.pace();
  t.equal(pacer.state.largest, 0, "changes before the first test belong to no test");
  changes(pacer, 5);
  await pacer.pace();
  changes(pacer, 12);
  await pacer.pace();
  changes(pacer, 3);
  await pacer.pace();
  t.equal(pacer.state.largest, 12);
});
