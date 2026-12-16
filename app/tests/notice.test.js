// Where a result or a problem is shown on a session screen, tested with the real stylesheet and
// real scrolling. A phone shows a small part of a long page: after a tap, the message has to be
// on screen and the page has to stay where it is.
import { createNotice, NOTICE_MS } from "../js/notice.js";
import { sessionsView, sessionDetailView } from "../views/sessions.js";
import { testAsync } from "./runner.js";
import { sessionTestService, sessionTestSummary, sessionTestSettle } from "./sessions.test.js";

// The test page switches the site's smooth scrolling off (see index.html), so a scroll, if one
// happens, has happened by the time these tests look.
async function onTallPage(render, setup, run) {
  const previousFocus = document.activeElement;
  const main = document.createElement("main"); main.className = "app-main"; document.body.append(main);
  const cleanup = render(main, setup);
  try { await sessionTestSettle(); await run(main); }
  finally {
    cleanup(); main.remove(); window.scrollTo(0, 0);
    if (previousFocus?.isConnected && typeof previousFocus.focus === "function") previousFocus.focus({ preventScroll: true });
  }
}
// A jump is hundreds of pixels: the page going to wherever the status line used to sit. The headless
// run was once seen a few pixels off with nothing changed on the page, so a line or two is allowed.
// That the page keeps its exact height is checked on its own, below.
const STEADY = 48;
const steady = (now, before) => Math.abs(now - before) <= STEADY;
// Timers only: the headless test run draws no frames, so nothing here may wait for one.
async function settled() {
  await sessionTestSettle();
  await new Promise((resolve) => setTimeout(resolve, 30));
  await sessionTestSettle();
}
// Scrolls so that the control is a little below the top edge, as it is when someone taps it.
function bringToTop(control) {
  window.scrollTo(0, control.getBoundingClientRect().top + window.scrollY - 120);
}
const top = (element) => Math.round(element.getBoundingClientRect().top);
const onScreen = (element) => {
  const box = element.getBoundingClientRect();
  return box.height > 0 && box.top >= 0 && box.bottom <= window.innerHeight;
};
// Where things are, for the message of a failed check.
const where = (main, landmark) => JSON.stringify({ scrollY: Math.round(window.scrollY), page: document.documentElement.scrollHeight,
  screen: window.innerHeight, main: top(main) + Math.round(window.scrollY), landmark: top(landmark) });
const players = (count) => Array.from({ length: count }, (_, index) => ({ display_name: `Invented Player ${index + 1}`,
  jersey_number: null, participation: "player", team_id: null }));

testAsync("[messages] after signing up on a long session page, the result is on screen and the page has not moved", async (t) => {
  const service = sessionTestService({ attendees: players(80) });
  // As the app ships: a list of the club's own takes no typed names, so there is nothing to choose and one tap signs up.
  await onTallPage(sessionDetailView, { service, session: sessionTestSummary().id, accountLists: true }, async (main) => {
    // Somewhere down the names. The page's one button is on screen all the same, in its bar at the bottom.
    const face = () => main.querySelectorAll(".app-sessions-faces li")[40];
    bringToTop(face());
    await settled();
    const before = top(face());
    const start = where(main, face());
    t.assert(window.scrollY > 0 && document.documentElement.scrollHeight > window.innerHeight * 2, "the page is long and scrolled");
    const button = main.querySelector('[data-session-bar] [data-session-action="sign_up"]');
    t.assert(onScreen(button), JSON.stringify(button.getBoundingClientRect()));
    button.click();
    await settled();
    const status = main.querySelector("[data-sessions-status]");
    t.equal(status.textContent, "You're in.");
    t.equal(document.activeElement, status);
    t.equal(main.querySelector("[data-session-sheet]").hidden, true, "nothing was opened");
    t.assert(steady(top(face()), before), `the page has moved: ${start} then ${where(main, face())}`);
    t.assert(onScreen(status), JSON.stringify(status.getBoundingClientRect()));
  });
});

testAsync("[messages] after signing up far down the list, the result is on screen and the page has not moved", async (t) => {
  const sessions = Array.from({ length: 20 }, (_, index) => sessionTestSummary(index + 1));
  await onTallPage(sessionsView, { service: sessionTestService({ sessions }) }, async (main) => {
    const row = () => [...main.querySelectorAll("[data-session-row]")].pop();
    bringToTop(row().querySelector('[data-session-action="sign_up"]'));
    await settled();
    const before = top(row());
    const start = where(main, row());
    t.assert(window.scrollY > window.innerHeight, "the tapped session is far below the top of the list");
    row().querySelector('[data-session-action="sign_up"]').click();
    await settled();
    const status = main.querySelector("[data-sessions-status]");
    t.equal(status.textContent, "You're in.");
    t.assert(steady(top(row()), before), `the tapped session has moved: ${start} then ${where(main, row())}`);
    t.assert(onScreen(status), JSON.stringify(status.getBoundingClientRect()));
  });
});

testAsync("[messages] a problem is on screen too, and the page has not moved", async (t) => {
  const service = sessionTestService({ attendees: players(80), players: [], signedIn: false });
  await onTallPage(sessionDetailView, { service, session: sessionTestSummary().id }, async (main) => {
    // Somewhere down the names, with the sign-up open: the form for a name is in its sheet.
    const face = () => main.querySelectorAll(".app-sessions-faces li")[40];
    bringToTop(face());
    await settled();
    main.querySelector("[data-session-sheet-open]").click();
    await settled();
    const form = () => main.querySelector("[data-session-name-form]");
    t.assert(onScreen(form().elements.namedItem("name")), "the field is on screen, in the sheet");
    const before = top(face());
    const start = where(main, face());
    form().dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settled();
    const problem = main.querySelector("[data-sessions-error]");
    t.equal(problem.textContent, "Type a name of 1 to 40 characters.");
    t.assert(steady(top(face()), before), `the page has moved: ${start} then ${where(main, face())}`);
    t.assert(onScreen(problem), JSON.stringify(problem.getBoundingClientRect()));
    // The sheet stays, and the message is where it does not reach: at the top of the screen.
    t.equal(main.querySelector("[data-session-sheet]").hidden, false);
    t.assert(problem.getBoundingClientRect().top < 40, JSON.stringify(problem.getBoundingClientRect()));
  });
});

testAsync("[messages] the page is the same height with and without a message", async (t) => {
  await onTallPage(sessionDetailView, { service: sessionTestService({ attendees: players(80) }), session: sessionTestSummary().id }, async (main) => {
    const status = main.querySelector("[data-sessions-status]");
    const empty = document.documentElement.scrollHeight;
    t.equal(status.getBoundingClientRect().height, 0, "with nothing to say the bar has no size");
    main.querySelector('[data-session-action="sign_up"]').click();
    await settled();
    t.equal(status.textContent, "You're in.");
    t.equal(document.documentElement.scrollHeight, empty);
    t.equal(getComputedStyle(status).position, "fixed");
    status.click();
    await settled();
    t.equal(status.textContent, "", "a tap dismisses the message");
    t.equal(document.documentElement.scrollHeight, empty);
  });
});

function noticeParts() {
  const holder = document.createElement("div");
  const status = document.createElement("p");
  const failure = document.createElement("div");
  status.tabIndex = -1; failure.tabIndex = -1; failure.hidden = true;
  holder.append(status, failure);
  document.body.append(holder);
  const timers = [];
  const cancelled = [];
  const focused = [];
  for (const element of [status, failure]) {
    const focus = element.focus.bind(element);
    element.focus = (options) => { focused.push({ element, options }); focus(options); };
  }
  const notice = createNotice(status, failure, { later: (run, ms) => { timers.push({ run, ms }); return timers.length; },
    cancel: (id) => cancelled.push(id) });
  return { holder, status, failure, notice, timers, cancelled, focused };
}

testAsync("[messages] a confirmation takes focus without moving the page and leaves after a while", async (t) => {
  const parts = noticeParts();
  try {
    parts.notice.say("Saving…");
    t.equal(parts.status.textContent, "Saving…");
    t.equal(parts.focused.length, 0, "progress takes no focus");
    t.equal(parts.timers.length, 0, "progress stays until the result");
    parts.notice.say("You're in.", false, true);
    t.equal(parts.status.textContent, "You're in.");
    t.equal(parts.failure.hidden, true);
    t.equal(parts.focused[0].element, parts.status);
    t.equal(parts.focused[0].options.preventScroll, true);
    t.equal(document.activeElement, parts.status);
    t.equal(parts.timers.length, 1);
    t.equal(parts.timers[0].ms, NOTICE_MS);
    t.equal(NOTICE_MS, 8000);
    parts.timers[0].run();
    t.equal(parts.status.textContent, "", "the confirmation left");
  } finally { parts.notice.dispose(); parts.holder.remove(); }
});

testAsync("[messages] a problem stays, a newer message replaces an older one, and a tap dismisses", async (t) => {
  const parts = noticeParts();
  try {
    parts.notice.say("That team is full. Pick another team.", true, true);
    t.equal(parts.failure.textContent, "That team is full. Pick another team.");
    t.equal(parts.failure.hidden, false);
    t.equal(parts.status.textContent, "");
    t.equal(parts.focused[0].element, parts.failure);
    t.equal(parts.timers.length, 0, "a problem does not leave on its own");
    parts.failure.click();
    t.equal(parts.failure.hidden, true);
    t.equal(parts.failure.textContent, "");

    parts.notice.say("First.", false, true);
    parts.notice.say("Second.", false, true);
    t.equal(parts.cancelled.join(), "1", "the first message's timer was cancelled");
    parts.timers[0].run();
    t.equal(parts.status.textContent, "Second.", "an old timer never clears a newer message");
    parts.status.click();
    t.equal(parts.status.textContent, "");
    t.equal(parts.cancelled.join(), "1,2");
  } finally { parts.notice.dispose(); parts.holder.remove(); }
});

testAsync("[messages] a confirmation leaves in any language, and never takes away what something else wrote", async (t) => {
  const parts = noticeParts();
  try {
    // The language switch rewrites the words in place (i18n/lang.js): the confirmation still leaves.
    parts.notice.say("You're in.", false, true);
    parts.status.firstChild.data = "你已报上名。";
    parts.timers[0].run();
    t.equal(parts.status.textContent, "", "the confirmation left, though its words had changed");
    // Words that something else put there are not this confirmation's to remove.
    parts.notice.say("You're in.", false, true);
    parts.status.textContent = "Reloading…";
    parts.timers[1].run();
    t.equal(parts.status.textContent, "Reloading…");
  } finally { parts.notice.dispose(); parts.holder.remove(); }
});

testAsync("[messages] once the screen is gone, nothing is shown and no timer is left", async (t) => {
  const parts = noticeParts();
  try {
    parts.notice.say("You're in.", false, true);
    parts.notice.dispose();
    t.equal(parts.cancelled.join(), "1");
    parts.notice.say("Late answer.", false, true);
    t.equal(parts.status.textContent, "You're in.", "a late message is not shown");
    parts.status.click();
    t.equal(parts.status.textContent, "You're in.", "taps do nothing any more");
    t.equal(parts.timers.length, 1);
  } finally { parts.holder.remove(); }
});
