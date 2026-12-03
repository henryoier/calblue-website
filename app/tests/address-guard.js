// Paces the address changes this test page makes, so that the browser never ignores one.
//
// Chrome counts a page's address changes (history.replaceState, history.pushState, a new
// #fragment). The first 200 always pass. A later one passes only when more than ten seconds have
// gone by since the count began, and it then begins a new count. Otherwise the browser silently
// ignores it: its guard against a page that floods it.
//
// The app-level suites change the address several times per test, more than 200 times in all.
// When an ignored change is the one that sets up a test, that test and the app tests after it
// start on the page the test before left behind, and fail far from the cause ("expected My
// identity, actual Members home"). The headless run gets there first: its clock is virtual and
// moves only when a timer fires, so ten seconds never pass on their own.
//
// This module keeps the same count as the browser. Before each test, when one test's worth of
// changes no longer fits into the count and its ten seconds are not over, it waits for them to
// end. Under the headless run's virtual clock that wait costs nothing. In a normal window it is a
// real pause of up to ten seconds, and the page says so.
import { beforeEachAsync, testAsync } from "./runner.js";

// headroom: the most address changes one test may make. The last test of the run checks it.
export const ADDRESS_LIMIT = Object.freeze({ changes: 200, windowMs: 10000, headroom: 40, marginMs: 250 });

/**
 * The browser's count, mirrored, and the waiting; apart from the browser so that a made-up clock
 * can test them. `start` is when the browser began counting: the page's start, or earlier.
 */
export function createAddressPacer({ now, sleep, onWait = () => {}, limit = ADDRESS_LIMIT, start = 0 }) {
  // count: changes since `since`. largest: the most changes between two tests. checked: `total` at the last test.
  const state = { total: 0, count: 0, since: start, pauses: 0, largest: 0, checked: null };
  return {
    state,
    // One address change, counted as the browser counts it. False: the browser ignores this one.
    change() {
      state.total += 1;
      state.count += 1;
      if (state.count <= limit.changes) return true;
      const time = now();
      if (time - state.since <= limit.windowMs) return false;
      state.since = time;
      state.count = 1;
      return true;
    },
    // Called before a test. Resolves to the milliseconds waited; 0 when no wait was needed.
    async pace() {
      // Changes made before the first test (while the suites load) belong to no test.
      if (state.checked !== null) state.largest = Math.max(state.largest, state.total - state.checked);
      state.checked = state.total;
      if (state.count + limit.headroom <= limit.changes) return 0;   // a whole test still fits
      const left = state.since + limit.windowMs - now();
      if (left < 0) return 0;   // the ten seconds are over: the change that passes the limit begins a new count
      const wait = left + limit.marginMs;
      state.pauses += 1;
      onWait(wait);
      await sleep(wait);
      return wait;
    },
  };
}

const pacer = createAddressPacer({
  now: () => performance.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  onWait(ms) {
    const out = document.getElementById("out");
    if (out && out.childElementCount === 0) {
      out.textContent = `running… (waiting ${Math.ceil(ms / 1000)} s: the browser limits how often a page may change its address)`;
    }
  },
});
let firstIgnored = 0;   // the number of the first change the browser was seen to ignore; 0: none

for (const method of ["replaceState", "pushState"]) {
  const original = History.prototype[method];
  History.prototype[method] = function addressChange(data, unused, url) {
    const before = location.href;
    pacer.change();
    const result = original.apply(this, arguments);
    if (url !== undefined && url !== null && !firstIgnored) {
      let wanted = null;
      try { wanted = new URL(String(url), before).href; } catch { wanted = null; }
      if (wanted !== null && location.href !== wanted) firstIgnored = pacer.state.total;
    }
    return result;
  };
}
// A new #fragment (location.hash, a link) is counted when it has happened.
window.addEventListener("hashchange", () => { pacer.change(); });
beforeEachAsync(() => pacer.pace());

/** Registers the last test of the run. The test page calls it after every suite is loaded. */
export function addressGuardTest() {
  testAsync("[test page] the browser honoured every address change of this run", async (t) => {
    const before = location.href;
    const probe = new URL("#/address-guard-probe", before).href;
    history.replaceState(null, "", probe);
    const honoured = location.href === probe;
    history.replaceState(null, "", before);
    const { total, largest } = pacer.state;
    t.assert(honoured && firstIgnored === 0, `The browser ignored address change number ${firstIgnored || total} of ${total}. `
      + "Chrome ignores a page's address changes after 200 within ten seconds, so the app tests after that one started "
      + "on the wrong page. app/tests/address-guard.js is meant to wait before that happens.");
    t.assert(largest <= ADDRESS_LIMIT.headroom, `One test changed the address ${largest} times. The pacing leaves room for `
      + `${ADDRESS_LIMIT.headroom} per test: split that test, or raise the headroom in app/tests/address-guard.js.`);
  });
}
