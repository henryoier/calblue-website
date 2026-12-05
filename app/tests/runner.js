// Minimal browser test runner.
//
// There is no node on the development machine (ADR 0001), so tests run in the page. Open
// app/tests/ in a browser: green means every assertion passed, red lists the failures.
// The page also sets document.title and window.__testResults so a headless driver can read them.

const results = [];
let pending = Promise.resolve();
let current = null;

const starting = [];
/** Calls `listener(name)` as each test starts. The text recorder uses it to say which suite showed a piece of text. */
export function onTestStart(listener) { starting.push(listener); }
function announce(name) {
  // For the headless run: when the page never reports, it prints which test was running.
  document.documentElement.dataset.runningTest = name;
  for (const listener of starting) listener(name);
}

export function test(name, fn) {
  current = { name, failures: [] };
  results.push(current);
  announce(name);
  try {
    fn();
  } catch (error) {
    current.failures.push(`threw: ${error && error.message ? error.message : error}`);
  }
  current = null;
}

export function assert(condition, message) {
  if (!condition) current.failures.push(message || "assertion failed");
}

export function equal(actual, expected, message) {
  if (actual !== expected) {
    current.failures.push(
      `${message || "not equal"}\n      expected: ${JSON.stringify(expected)}\n      actual:   ${JSON.stringify(actual)}`
    );
  }
}

export function throws(fn, message) {
  try {
    fn();
    current.failures.push(message || "expected a throw, got none");
  } catch (_) {
    /* expected */
  }
}

let beforeEach = null;
/** One hook that runs, and is waited for, before every async test. The test page paces address changes with it. */
export function beforeEachAsync(hook) { beforeEach = hook; }

export function testAsync(name, fn) {
  const record = { name, failures: [] };
  results.push(record);
  const scoped = {
    assert(condition, message) {
      if (!condition) record.failures.push(message || "assertion failed");
    },
    equal(actual, expected, message) {
      if (actual !== expected) {
        record.failures.push(
          `${message || "not equal"}\n      expected: ${JSON.stringify(expected)}\n      actual:   ${JSON.stringify(actual)}`
        );
      }
    },
  };
  // Router/DOM tests share one browser URL and document; run async cases in order.
  pending = pending.then(() => (beforeEach ? beforeEach() : undefined)).then(() => { announce(name); return fn(scoped); }).catch((error) => {
    record.failures.push(`threw: ${error && error.message ? error.message : error}`);
  });
}

/**
 * Waits for work the browser does away from the page's own thread, such as decoding a picture
 * for createImageBitmap. Returns the promise it was given.
 *
 * The headless run's clock is virtual (scripts/run_browser_tests.py). It stands still while a
 * request is on its way. When the page has nothing queued it jumps ahead: to the next timer or,
 * with none, to its end, and then the browser prints the page as it is. The clock knows about
 * requests and timers. It does not know about work that is neither, so a test that waits for
 * such work with nothing else queued lets the clock run to its end: the page never reports, and
 * the run fails with "the page did not finish". A small picture is usually decoded before that
 * happens. Now and then it is not.
 *
 * While the promise is pending, this passes a message back and forth, so that the page always
 * has a task queued and the clock stays where it is. Put it around that one wait and never
 * around a whole test: no timer fires while it runs.
 */
export function offThread(promise) {
  let settled = false;
  const stop = () => { settled = true; };
  Promise.resolve(promise).then(stop, stop);
  const channel = new MessageChannel();
  channel.port1.onmessage = () => {
    if (settled) channel.port1.close();
    else channel.port2.postMessage(0);
  };
  channel.port2.postMessage(0);
  return promise;
}

// Synchronous rendering is independently testable without waiting on the test
// queue itself. Synthetic report fixtures must never become real test results.
export function renderReport(into, records) {
  const failed = records.filter((record) => record.failures.length);
  const total = records.length;
  const summary = document.createElement("p");
  summary.className = `summary ${failed.length ? "bad" : "ok"}`;
  summary.textContent = failed.length ? `${failed.length} of ${total} failed` : `all ${total} passed`;
  const list = document.createElement("ul");
  for (const r of records) {
    const ok = r.failures.length === 0;
    const item = document.createElement("li");
    item.className = ok ? "ok" : "bad";
    item.textContent = `${ok ? "PASS" : "FAIL"} — ${r.name}`;
    const detail = document.createElement("pre");
    detail.textContent = r.failures.map((f) => `\n      ${f}`).join("");
    item.appendChild(detail);
    list.appendChild(item);
  }
  into.replaceChildren(summary, list);
  return { total, failed: failed.length, results: records };
}

// Only the final page bootstrap calls this after registering every suite.
// Calling it from a queued test would wait on that test's own completion.
export async function report(into) {
  await pending;
  delete document.documentElement.dataset.runningTest;
  const result = renderReport(into, results);
  window.__testResults = result;
  document.title = result.failed ? `FAIL ${result.failed}/${result.total}` : `PASS ${result.total}/${result.total}`;
}
