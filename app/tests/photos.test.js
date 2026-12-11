import { photosView } from "../views/photos.js";
import { testAsync } from "./runner.js";
import { sessionTestSettle, sessionTestError, sessionTestGate } from "./sessions.test.js";

// Native DOM tests for the Photos page, with an invented in-memory service.
const PHOTO_TEST_MOMENT = "2026-12-11T03:30:00+00:00";   // the evening of December 10 in California
const WHAT = "Photographers add photos to the club's galleries: they create albums and upload the photos of a game.";
export function photoTestService(start = {}, overrides = {}) {
  let standing = { photographer: false, admin: false, request: "none", requestedAt: null, allowed: false, ...start };
  const calls = { status: [], request: [] };
  const implementations = {
    status: async () => ({ ...standing }),
    request: async () => { standing = { ...standing, request: "pending", requestedAt: PHOTO_TEST_MOMENT }; return { ...standing }; },
    ...overrides,
  };
  const service = { calls, become: (next) => { standing = { ...standing, ...next }; } };
  for (const name of Object.keys(calls)) service[name] = (...args) => {
    calls[name].push(args);
    return Promise.resolve().then(() => implementations[name](...args));
  };
  return service;
}
async function withPhotos(setup, run) {
  const main = document.createElement("main"); main.className = "app-main"; document.body.append(main);
  const service = setup.service === undefined ? photoTestService() : setup.service;
  const cleanup = photosView(main, { ...setup, service });
  const view = { main, service, cleanup, status: () => main.querySelector("[data-sessions-status]"), error: () => main.querySelector("[data-sessions-error]"),
    state: () => main.querySelector("[data-photos-state]")?.dataset.photosState || null,
    text: () => main.querySelector("[data-photos-standing]").textContent.replace(/\s+/g, " ").trim(),
    ask: async (line) => {
      const form = main.querySelector("[data-photos-ask]");
      if (line !== undefined) form.elements.namedItem("note").value = line;
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await sessionTestSettle();
    } };
  try { await sessionTestSettle(); await run(view); } finally { cleanup(); main.remove(); }
}

testAsync("[photos] a member who has not asked reads what photographers do, and asks with a line or without one", async (t) => {
  await withPhotos({}, async (view) => {
    t.equal(view.main.querySelector("h1").textContent, "Photos");
    t.equal(view.state(), "none");
    t.assert(view.text().startsWith(`${WHAT} To become one, ask here. An admin answers your request.`), view.text());
    const field = view.main.querySelector("#photos-note");
    t.equal(view.main.querySelector('label[for="photos-note"]').textContent, "A line for the admins (optional)");
    t.equal(view.main.querySelector(`#${field.getAttribute("aria-describedby")}`).textContent, "For example who you are, or which games you photograph.");
    t.equal(field.getAttribute("maxlength"), "300");
    t.equal(field.required, false);
    // The field is drawn as the app's other fields are: a bold label, room inside, across the card.
    t.equal(getComputedStyle(view.main.querySelector('label[for="photos-note"]')).fontWeight, "700");
    t.assert(parseFloat(getComputedStyle(field).paddingLeft) >= 8, getComputedStyle(field).paddingLeft);
    t.assert(field.getBoundingClientRect().width >= view.main.querySelector("[data-photos-ask]").getBoundingClientRect().width - 2,
      "the field is as wide as its form");
    t.equal(view.main.querySelector('[data-photos-ask] button[type="submit"]').textContent, "Ask to be a photographer");
    t.equal(view.service.calls.request.length, 0, "nothing is asked by opening the page");
    await view.ask("I take photos at the Saturday games");
    t.equal(view.service.calls.request.length, 1);
    t.equal(view.service.calls.request[0][0], "I take photos at the Saturday games");
    t.equal(view.status().textContent, "Your request was sent.");
    t.equal(view.state(), "pending");
    t.equal(view.main.querySelector("[data-photos-ask]"), null, "there is nothing more to ask");
    t.equal(view.main.querySelector("[data-photos-asked]").textContent, "Asked on Dec 10, 2026");
  });
  await withPhotos({}, async (view) => {
    await view.ask();
    t.equal(view.service.calls.request[0][0], "", "no line is sent as none");
    t.equal(view.state(), "pending");
  });
});

testAsync("[photos] a waiting request shows the day it was made and nothing to press; one that was turned down says an admin can still decide", async (t) => {
  await withPhotos({ service: photoTestService({ request: "pending", requestedAt: PHOTO_TEST_MOMENT }) }, async (view) => {
    t.equal(view.state(), "pending");
    t.equal(view.text(), "Your request is waiting for an admin. Asked on Dec 10, 2026 You become a photographer as soon as an admin approves it. "
      + "Open this page again to see the answer.");
    t.equal(view.main.querySelector("[data-photos-standing] button, [data-photos-standing] input"), null);
    t.equal(view.status().textContent, "");
  });
  await withPhotos({ service: photoTestService({ request: "declined" }) }, async (view) => {
    t.equal(view.state(), "declined");
    t.equal(view.text(), "Your request was not approved. An admin can still make you a photographer. Talk to one if you think it should be different.");
    t.equal(view.main.querySelector("[data-photos-ask]"), null, "a request that was turned down is not asked again here");
  });
});

testAsync("[photos] a photographer and an admin read that they may; only an admin gets the link to the admins' page", async (t) => {
  await withPhotos({ service: photoTestService({ photographer: true, allowed: true }) }, async (view) => {
    t.equal(view.state(), "photographer");
    t.equal(view.text(), `You are a photographer. ${WHAT} Creating albums and uploading are not on this page yet. They are being built.`);
    t.equal(view.main.querySelector("[data-photos-admin]"), null);
    t.equal(view.main.querySelector("[data-photos-ask]"), null);
  });
  await withPhotos({ service: photoTestService({ admin: true, allowed: true }) }, async (view) => {
    t.equal(view.state(), "admin");
    t.assert(view.text().startsWith(`As an admin you can do what photographers do. ${WHAT}`), view.text());
    const link = view.main.querySelector("[data-photos-admin]");
    t.equal(link.getAttribute("href"), "#/admin/photographers");
    t.equal(link.textContent, "Photographers: who asked, and who is one");
  });
  // An admin who is a photographer as well reads the photographer's line, and has the link.
  await withPhotos({ service: photoTestService({ photographer: true, admin: true, allowed: true }) }, async (view) => {
    t.equal(view.state(), "photographer");
    t.assert(Boolean(view.main.querySelector("[data-photos-admin]")));
  });
});

testAsync("[photos] a line that is too long is not sent; a request that is refused or not confirmed shows where the account stands", async (t) => {
  await withPhotos({}, async (view) => {
    await view.ask("x".repeat(301));
    t.equal(view.service.calls.request.length, 0);
    t.equal(view.error().textContent, "The line for the admins can be up to 300 characters.");
    t.equal(view.error().hidden, false);
    t.equal(view.main.querySelector("#photos-note").getAttribute("aria-invalid"), "true");
    t.equal(view.state(), "none");
    await view.ask("A shorter line");
    t.equal(view.service.calls.request.length, 1);
    t.equal(view.error().hidden, true);
  });
  // Meanwhile an admin made the account a photographer: the request is refused, and the page is read again.
  const became = photoTestService({}, { request: async () => { became.become({ photographer: true, allowed: true }); throw sessionTestError("conflict"); } });
  await withPhotos({ service: became }, async (view) => {
    await view.ask("A line");
    t.equal(view.error().textContent, "Your request could not be sent. This page now shows where you stand.");
    t.equal(view.state(), "photographer");
    t.equal(became.calls.status.length, 2, "the standing is read again");
  });
  const lost = photoTestService({}, { request: async () => { lost.become({ request: "pending", requestedAt: PHOTO_TEST_MOMENT }); throw sessionTestError("unconfirmed"); } });
  await withPhotos({ service: lost }, async (view) => {
    await view.ask("A line");
    t.equal(view.error().textContent,
      "We could not confirm that your request was sent. This page now shows where you stand; check it before asking again.");
    t.equal(view.state(), "pending", "it did arrive: the page shows that");
  });
  // Any other failure leaves the form as it was, with what was typed.
  const down = photoTestService({}, { request: async () => { throw sessionTestError("load_failed"); } });
  await withPhotos({ service: down }, async (view) => {
    await view.ask("A line I typed");
    t.equal(view.error().textContent, "This page could not be loaded. Check your connection and reload.");
    t.equal(view.state(), "none");
    t.equal(view.main.querySelector("#photos-note").value, "A line I typed");
    t.equal(view.main.querySelector('[data-photos-ask] button[type="submit"]').disabled, false);
  });
});

testAsync("[photos] while a request is on its way nothing can be pressed; a page that cannot be read says so; a page that was left shows nothing more", async (t) => {
  const gate = sessionTestGate();
  await withPhotos({ service: photoTestService({}, { request: () => gate.promise }) }, async (view) => {
    await view.ask("A line");
    t.equal(view.status().textContent, "Sending your request…");
    t.equal(view.main.querySelector('[data-photos-ask] button[type="submit"]').disabled, true);
    t.equal(view.main.querySelector("#photos-note").disabled, true);
    await view.ask("Again");
    t.equal(view.service.calls.request.length, 1, "a second press sends nothing");
    gate.resolve({ photographer: false, admin: false, request: "pending", requestedAt: PHOTO_TEST_MOMENT, allowed: false });
    await sessionTestSettle();
    t.equal(view.state(), "pending");
  });
  await withPhotos({ service: photoTestService({}, { status: async () => { throw sessionTestError("access_denied"); } }) }, async (view) => {
    t.equal(view.error().textContent, "Sign in again to open this page.");
    t.equal(view.state(), null);
  });
  await withPhotos({ service: null }, async (view) => {
    t.equal(view.error().textContent, "This page could not be loaded. Check your connection and reload.");
  });
  const slow = sessionTestGate();
  const main = document.createElement("main"); document.body.append(main);
  const cleanup = photosView(main, { service: photoTestService({}, { status: () => slow.promise }) });
  await sessionTestSettle();
  cleanup();
  slow.resolve({ photographer: true, admin: false, request: "none", requestedAt: null, allowed: true });
  await sessionTestSettle();
  t.equal(main.querySelector("[data-photos-state]"), null, "an answer that arrives after the page was left is not drawn");
  main.remove();
});
