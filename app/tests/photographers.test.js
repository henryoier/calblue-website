import { photographersView } from "../views/photographers.js";
import { testAsync } from "./runner.js";
import { sessionTestSettle, sessionTestId, sessionTestError } from "./sessions.test.js";
import { adminTestService } from "./admins.test.js";

// Native DOM tests for the admins' Photographers page, with invented in-memory services.
// The accounts are those of the Admins page's double: Morgan (702), one with no name (703),
// Riley (704, found by the name of their player, with a Chinese name), and the owner (701).
const MORGAN = sessionTestId(702);
const NONAME = sessionTestId(703);
const RILEY = sessionTestId(704);
const AMY = sessionTestId(705);
const PHOTOGRAPHER_TEST_MOMENT = "2026-12-11T03:30:00+00:00";   // the evening of December 10 in California
const morgan = { id: MORGAN, email: "morgan@example.invalid", display_name: "Invented Morgan", player: "", alias: "" };
const riley = { id: RILEY, email: "r7@example.invalid", display_name: "", player: "Invented Riley", alias: "莱利" };
const amy = { id: AMY, email: "amy@example.invalid", display_name: "", player: "Invented Amy", alias: "" };
export function photographerTestService(start = {}, overrides = {}) {
  let requests = start.requests || [{ ...morgan, note: "I take photos at the Saturday games", requestedAt: PHOTOGRAPHER_TEST_MOMENT },
    { ...riley, note: "", requestedAt: "2026-12-12T20:00:00+00:00" }];
  let photographers = start.photographers || [{ ...amy, since: PHOTOGRAPHER_TEST_MOMENT }];
  // Whoever the admin may make a photographer directly, as the account search shows them.
  const known = [morgan, riley, amy, { id: NONAME, email: "noname@example.invalid", display_name: "", player: "", alias: "" }];
  const calls = { list: [], set: [], decline: [] };
  const implementations = {
    list: async () => ({ requests: requests.map((person) => ({ ...person })), photographers: photographers.map((person) => ({ ...person })) }),
    set: async (id, photographer) => {
      const person = known.find((candidate) => candidate.id === id);
      requests = requests.filter((candidate) => candidate.id !== id);
      photographers = photographers.filter((candidate) => candidate.id !== id);
      if (photographer) photographers = [...photographers, { ...person, since: PHOTOGRAPHER_TEST_MOMENT }];
      return { ...person, photographer };
    },
    decline: async (id) => {
      const person = known.find((candidate) => candidate.id === id);
      requests = requests.filter((candidate) => candidate.id !== id);
      return { ...person, photographer: false };
    },
    ...overrides,
  };
  const service = { calls };
  for (const name of Object.keys(calls)) service[name] = (...args) => {
    calls[name].push(args);
    return Promise.resolve().then(() => implementations[name](...args));
  };
  return service;
}
async function withPhotographers(setup, run) {
  const main = document.createElement("main"); main.className = "app-main"; document.body.append(main);
  const service = setup.service === undefined ? photographerTestService() : setup.service;
  const accounts = setup.accounts === undefined ? adminTestService() : setup.accounts;
  // The pause before a typed search is none here: the tests wait for no clock.
  const cleanup = photographersView(main, { searchDelay: 0, ...setup, service, accounts });
  const lines = (selector) => [...main.querySelectorAll(selector)].map((line) => line.textContent.replace(/\s+/g, " ").trim());
  const view = { main, service, accounts, cleanup, status: () => main.querySelector("[data-sessions-status]"), error: () => main.querySelector("[data-sessions-error]"),
    requests: () => lines("[data-photographer-request]"), holders: () => lines("[data-photographer-holder]"),
    found: () => lines("[data-photographer-account]"),
    press: async (selector) => { main.querySelector(selector).click(); await sessionTestSettle(); },
    type: async (text) => {
      const field = main.querySelector("#photographers-q");
      field.focus();
      field.value = text;
      field.dispatchEvent(new Event("input", { bubbles: true }));
      await sessionTestSettle();
    },
    search: async (text) => {
      const form = main.querySelector("[data-photographers-search]");
      form.elements.namedItem("q").value = text;
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await sessionTestSettle();
    } };
  try { await sessionTestSettle(); await run(view); } finally { cleanup(); main.remove(); }
}

testAsync("[photographers] the page lists who is waiting, with what they wrote and when they asked, and who is a photographer", async (t) => {
  await withPhotographers({}, async (view) => {
    t.equal(view.main.querySelector("h1").textContent, "Photographers");
    t.equal([...view.main.querySelectorAll("h2")].map((heading) => heading.textContent).join("|"),
      "Requests|Current photographers|Make someone a photographer");
    t.equal(view.requests().join(" / "),
      "Invented Morgan morgan@example.invalid Asked on Dec 10, 2026 I take photos at the Saturday games Approve Decline / "
      + "Invented Riley 莱利 r7@example.invalid Asked on Dec 12, 2026 Approve Decline");
    // What a member typed, and a Chinese name, are theirs: neither is translated.
    t.equal(view.main.querySelector("[data-photographer-note]").getAttribute("translate"), "no");
    t.equal(view.main.querySelector("[data-photographer-alias]").getAttribute("lang"), "zh-Hans");
    t.equal(view.main.querySelectorAll("[data-photographer-note]").length, 1, "a request without a line shows none");
    t.equal(view.holders().join(" / "), "Invented Amy amy@example.invalid Since Dec 10, 2026 Remove photographer");
    t.equal(view.status().textContent, "");
    t.equal(view.service.calls.list.length, 1);
    t.equal(view.service.calls.set.length + view.service.calls.decline.length, 0);
  });
  await withPhotographers({ service: photographerTestService({ requests: [], photographers: [] }) }, async (view) => {
    t.equal(view.main.querySelector("[data-photographers-no-requests]").textContent, "No request is waiting.");
    t.equal(view.main.querySelector("[data-photographers-nobody]").textContent, "Nobody is a photographer yet.");
  });
  // A photographer an admin made one before requests were kept has no day: none is shown.
  await withPhotographers({ service: photographerTestService({ requests: [], photographers: [{ ...amy, since: null }] }) }, async (view) => {
    t.equal(view.holders().join(), "Invented Amy amy@example.invalid Remove photographer");
  });
});

testAsync("[photographers] approving makes the account a photographer; declining takes the request off the list", async (t) => {
  await withPhotographers({}, async (view) => {
    await view.press(`[data-photographer-approve="${MORGAN}"]`);
    t.equal(JSON.stringify(view.service.calls.set.map((call) => call.slice(0, 2))), JSON.stringify([[MORGAN, true]]));
    t.equal(view.status().textContent, "Invented Morgan is now a photographer.");
    t.equal(view.requests().length, 1);
    t.equal(view.holders().map((line) => line.split(" ").slice(0, 2).join(" ")).join("|"), "Invented Amy|Invented Morgan");
    t.equal(view.service.calls.list.length, 2, "the list is read again after a change");
    await view.press(`[data-photographer-decline="${RILEY}"]`);
    t.equal(JSON.stringify(view.service.calls.decline.map((call) => call[0])), JSON.stringify([RILEY]));
    t.equal(view.status().textContent, "The request of Invented Riley was declined.");
    t.equal(view.requests().length, 0);
    t.equal(view.main.querySelector("[data-photographers-no-requests]").textContent, "No request is waiting.");
    t.equal(view.holders().length, 2, "declining makes nobody a photographer");
  });
});

testAsync("[photographers] an account is found by name or email and made a photographer directly; who already is one, and who asked, is said", async (t) => {
  await withPhotographers({ service: photographerTestService({ requests: [{ ...riley, note: "", requestedAt: PHOTOGRAPHER_TEST_MOMENT }],
    photographers: [{ ...morgan, since: PHOTOGRAPHER_TEST_MOMENT }] }) }, async (view) => {
    const field = view.main.querySelector("#photographers-q");
    t.equal(view.main.querySelector(`#${field.getAttribute("aria-describedby")}`).textContent,
      "The name is the one the person shows on the sign-up lists, or their Chinese name. Results appear as you type.");
    await view.search("example.invalid");
    t.equal(view.status().textContent, "4 found.");
    t.equal(view.accounts.calls.find[0][0], "example.invalid");
    const row = (id) => view.main.querySelector(`[data-photographers-results] [data-photographer-account="${id}"]`).textContent.replace(/\s+/g, " ").trim();
    t.equal(row(MORGAN), "Invented Morgan morgan@example.invalid already a photographer");
    t.equal(view.main.querySelector(`[data-photographer-add="${MORGAN}"]`), null);
    t.equal(row(RILEY), "Invented Riley 莱利 r7@example.invalid Make Invented Riley a photographer has asked");
    t.equal(row(NONAME), "noname@example.invalid Make noname@example.invalid a photographer", "an email that stands alone is not written twice");
    await view.press(`[data-photographer-add="${NONAME}"]`);
    t.equal(JSON.stringify(view.service.calls.set.map((call) => call.slice(0, 2))), JSON.stringify([[NONAME, true]]));
    t.equal(view.status().textContent, "noname@example.invalid is now a photographer.");
    t.equal(view.main.querySelector("[data-photographers-results]"), null, "the search results are cleared");
    t.equal(view.holders().length, 2);
    // Somebody who asked can be made a photographer from the search as well: the request goes with it.
    await view.search("riley");
    await view.press(`[data-photographer-add="${RILEY}"]`);
    t.equal(view.status().textContent, "Invented Riley is now a photographer.");
    t.equal(view.requests().length, 0);
    await view.search("nobody-of-that-name");
    t.equal(view.status().textContent, "No account matches.");
    t.equal(view.main.querySelector("[data-photographers-none]").textContent, "No account matches. They need to sign in to the app once first.");
  });
});

testAsync("[photographers] a photographer is removed; typing finds accounts with no button pressed", async (t) => {
  await withPhotographers({}, async (view) => {
    await view.press(`[data-photographer-remove="${AMY}"]`);
    t.equal(JSON.stringify(view.service.calls.set.map((call) => call.slice(0, 2))), JSON.stringify([[AMY, false]]));
    t.equal(view.status().textContent, "Invented Amy is no longer a photographer.");
    t.equal(view.main.querySelector("[data-photographers-nobody]").textContent, "Nobody is a photographer yet.");
    const field = view.main.querySelector("#photographers-q");
    await view.type("mor");
    t.equal(view.accounts.calls.find.length, 1);
    t.equal(view.accounts.calls.find[0][0], "mor");
    t.equal(view.found().join(), "Invented Morgan morgan@example.invalid Make Invented Morgan a photographer has asked");
    t.equal(view.main.querySelector("#photographers-q"), field, "the field is the one that was typed into");
    t.equal(document.activeElement, field, "and it keeps the keyboard");
    await view.type("m");
    t.equal(view.accounts.calls.find.length, 1, "one letter is too short to search for");
    t.equal(view.main.querySelector("[data-photographers-results]"), null, "and the results for the earlier text go");
  });
});

testAsync("[photographers] a change that is refused or not confirmed says so and reads the list again; a list that cannot be read says so", async (t) => {
  for (const [code, sentence] of [
    ["conflict", "This changed since the list was loaded. The list is reloaded; check it and try again."],
    ["unconfirmed", "We could not confirm that change. The list is reloaded; check it before trying again."],
    ["access_denied", "Only admins can see and change who is a photographer."],
    ["busy", "A change is already in progress. Wait for its result."]]) {
    const service = photographerTestService({}, { set: async () => { throw sessionTestError(code); }, decline: async () => { throw sessionTestError(code); } });
    await withPhotographers({ service }, async (view) => {
      await view.press(`[data-photographer-approve="${MORGAN}"]`);
      t.equal(view.error().textContent, sentence, code);
      t.equal(view.error().hidden, false);
      t.equal(service.calls.list.length, 2, "the list is read again");
      t.equal(view.requests().length, 2, "and shows what the database holds");
      await view.press(`[data-photographer-decline="${RILEY}"]`);
      t.equal(view.error().textContent, sentence, code);
    });
  }
  await withPhotographers({ service: photographerTestService({}, { list: async () => { throw sessionTestError("access_denied"); } }) }, async (view) => {
    t.equal(view.error().textContent, "Only admins can see and change who is a photographer.");
    t.equal(view.requests().length + view.holders().length, 0);
  });
  await withPhotographers({ service: photographerTestService({}, { list: async () => { throw sessionTestError("load_failed"); } }) }, async (view) => {
    t.equal(view.error().textContent, "Photographers could not be loaded. Check your connection and reload.");
  });
  await withPhotographers({ service: null }, async (view) => {
    t.equal(view.error().textContent, "Photographers could not be loaded. Check your connection and reload.");
    t.equal([...view.main.querySelectorAll("button, input")].every((control) => control.disabled), true);
  });
  // A search that fails says why, and one for a text too short to search for is refused by the account search.
  const failing = adminTestService({ find: async () => { throw sessionTestError("invalid_search"); } });
  await withPhotographers({ accounts: failing }, async (view) => {
    await view.search("x");
    t.equal(view.error().textContent, "Type at least two letters of the name or email, or one Chinese character.");
  });
  // Without an account search the page still answers requests; only its search cannot be used.
  await withPhotographers({ accounts: null }, async (view) => {
    t.equal(view.main.querySelector("#photographers-q").disabled, true);
    t.equal(view.main.querySelector('[data-photographers-search] button[type="submit"]').disabled, true);
    t.equal(view.main.querySelector(`[data-photographer-approve="${MORGAN}"]`).disabled, false);
  });
});
