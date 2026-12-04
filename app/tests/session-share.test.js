// "Share" on a session's page, with invented sessions and an invented address.
// The clipboard and the phone's share menu are doubles; nothing leaves this page.
import { sessionShare } from "../views/session-share.js";
import { sessionDetailView } from "../views/sessions.js";
import { testAsync } from "./runner.js";
import { sessionTestService, sessionTestSummary, sessionTestSettle, sessionTestId } from "./sessions.test.js";

const SHARE_TEXT = "Invented pickup 1\nSat, Jun 15, 2030, 7:00 PM PDT · Invented Park, Field 2\nSign up: https://calblue.example.invalid/app/?lang=en#/sessions/"
  + sessionTestId(1);

async function withShare(options, run) {
  const previousFocus = document.activeElement;
  const root = document.createElement("div"); document.body.append(root);
  const part = sessionShare(root, { text: () => SHARE_TEXT, link: () => ({ title: "Invented pickup 1", url: "https://calblue.example.invalid/app/" }), ...options });
  const view = { root, part,
    button: (action) => root.querySelector(`[data-share-action="${action}"]`),
    area: () => root.querySelector("[data-share-text]"),
    status: () => root.querySelector("[data-share-status]"),
    state: () => root.querySelector("[data-share]").dataset.share };
  try { await run(view); }
  finally {
    part.dispose(); root.remove();
    if (previousFocus?.isConnected && typeof previousFocus.focus === "function") previousFocus.focus();
  }
}

testAsync("[session share] one button until it is pressed; then the text for a chat, and Copy", async (t) => {
  await withShare({}, async (view) => {
    t.equal(view.state(), "closed");
    t.equal(view.button("toggle").textContent, "Share");
    t.equal(view.button("toggle").getAttribute("aria-expanded"), "false");
    t.equal(view.area(), null, "the text is not on the page until it is asked for");
    view.button("toggle").click();
    t.equal(view.state(), "open");
    t.equal(view.button("toggle").textContent, "Close");
    t.equal(view.button("toggle").getAttribute("aria-expanded"), "true");
    t.equal(view.area().value, SHARE_TEXT);
    t.equal(view.area().readOnly, true);
    t.equal(view.root.querySelector(`label[for="${view.area().id}"]`).textContent, "Text for a chat");
    t.equal(document.activeElement, view.area(), "the text has the focus");
    t.equal(view.button("copy").textContent, "Copy the text");
    t.equal(view.button("send"), null, "no phone menu in a browser that has none");
    t.equal(view.status().textContent, "");
    view.button("toggle").click();
    t.equal(view.state(), "closed");
    t.equal(view.area(), null);
    t.equal(document.activeElement, view.button("toggle"));
  });
});

testAsync("[session share] the whole text is shown: the field is as tall as its text, at a phone's width", async (t) => {
  const frame = document.createElement("div");
  frame.style.width = "330px";   // the panel on a 390 px phone
  document.body.append(frame);
  const part = sessionShare(frame, { text: () => SHARE_TEXT });
  try {
    frame.querySelector('[data-share-action="toggle"]').click();
    const area = frame.querySelector("[data-share-text]");
    t.assert(area.clientHeight > 0, "the field is drawn");
    t.assert(area.scrollHeight <= area.clientHeight + 2, `nothing to scroll inside the field: ${area.scrollHeight} > ${area.clientHeight}`);
    t.assert(area.scrollWidth <= area.clientWidth + 2, "and the address wraps inside it");
    const short = area.clientHeight;
    part.refresh();
    t.equal(area.clientHeight, short, "showing the same text again keeps the height");
  } finally { part.dispose(); frame.remove(); }
});

testAsync("[session share] what an organiser typed is shown as text, never as markup", async (t) => {
  const typed = '<img src=x onerror="window.__shared = 1">\n</textarea><b>bold</b>';
  await withShare({ text: () => typed }, async (view) => {
    view.button("toggle").click();
    t.equal(view.area().value, typed);
    t.equal(view.root.querySelector("img, b"), null);
    t.equal(window.__shared, undefined);
  });
});

testAsync("[session share] Copy puts the text on the clipboard and says so", async (t) => {
  const copied = [];
  await withShare({ clipboard: { writeText: async (text) => { copied.push(text); } }, legacyCopy: () => { throw new Error("not needed"); } }, async (view) => {
    view.button("toggle").click();
    view.button("copy").click();
    t.equal(view.button("copy").disabled, true, "the button waits for the clipboard");
    await sessionTestSettle();
    t.equal(JSON.stringify(copied), JSON.stringify([SHARE_TEXT]));
    t.equal(view.status().textContent, "Copied. Paste it into the chat.");
    t.equal(view.status().getAttribute("role"), "status");
    t.equal(document.activeElement, view.status(), "the result has the focus");
    t.equal(view.button("copy").disabled, false);
    t.equal(view.area().value, SHARE_TEXT, "the text stays to be read");
  });
});

testAsync("[session share] a browser that refuses its clipboard: the text is selected and copied the old way", async (t) => {
  const selections = [];
  for (const clipboard of [null, {}, { writeText: async () => { throw new Error("NotAllowedError"); } }]) {
    await withShare({ clipboard, legacyCopy: () => { const area = document.querySelector("[data-share-text]");
      selections.push([area.selectionStart, area.selectionEnd, document.activeElement === area]); return true; } }, async (view) => {
      view.button("toggle").click();
      view.button("copy").click();
      await sessionTestSettle();
      t.equal(view.status().textContent, "Copied. Paste it into the chat.");
    });
  }
  t.equal(JSON.stringify(selections), JSON.stringify([[0, SHARE_TEXT.length, true], [0, SHARE_TEXT.length, true], [0, SHARE_TEXT.length, true]]),
    "the whole text was selected, in the field, when the old way was asked to copy");
});

testAsync("[session share] when nothing copies, the text is left selected and the page says how to copy it by hand", async (t) => {
  for (const legacyCopy of [null, () => false, () => { throw new Error("refused"); }, () => "yes"]) {
    await withShare({ clipboard: null, legacyCopy }, async (view) => {
      view.button("toggle").click();
      view.button("copy").click();
      await sessionTestSettle();
      t.equal(view.status().textContent, "This browser did not copy it. Press and hold the text, then choose Copy.");
      t.equal(view.status().getAttribute("role"), "alert");
      t.equal(view.status().className, "app-error");
      t.equal(view.area().selectionStart, 0);
      t.equal(view.area().selectionEnd, SHARE_TEXT.length, "the whole text is selected for the person's own Copy");
      t.equal(document.activeElement, view.area());
      t.equal(view.button("copy").disabled, false, "and Copy can be tried again");
    });
  }
});

testAsync("[session share] where the phone has a share menu, Share the link… hands it the title and the address", async (t) => {
  const sent = [];
  await withShare({ send: async (data) => { sent.push(data); } }, async (view) => {
    view.button("toggle").click();
    t.equal(view.button("send").textContent, "Share the link…");
    view.button("send").click();
    await sessionTestSettle();
    t.equal(JSON.stringify(sent), JSON.stringify([{ title: "Invented pickup 1", url: "https://calblue.example.invalid/app/" }]));
    t.equal(view.status().textContent, "", "the menu is its own answer");
    t.equal(view.button("send").disabled, false);
  });
});

testAsync("[session share] closing the phone's menu is not a failure; a menu that does not open says so", async (t) => {
  const closed = Object.assign(new Error("cancelled"), { name: "AbortError" });
  await withShare({ send: async () => { throw closed; } }, async (view) => {
    view.button("toggle").click();
    view.button("send").click();
    await sessionTestSettle();
    t.equal(view.status().textContent, "");
    t.equal(view.status().getAttribute("role"), "status");
  });
  await withShare({ send: async () => { throw new Error("NotAllowedError"); } }, async (view) => {
    view.button("toggle").click();
    view.button("send").click();
    await sessionTestSettle();
    t.equal(view.status().textContent, "The share menu did not open. Copy the text instead.");
    t.equal(view.status().getAttribute("role"), "alert");
    t.equal(view.area().value, SHARE_TEXT, "the text is still there to copy");
  });
  // With nothing to hand over, the menu is not asked.
  let asked = 0;
  await withShare({ link: () => null, send: async () => { asked += 1; } }, async (view) => {
    view.button("toggle").click();
    view.button("send").click();
    await sessionTestSettle();
    t.equal(asked, 0);
  });
});

testAsync("[session share] an answer for a page that is no longer shown is dropped, and a second tap waits for the first", async (t) => {
  let shown = true;
  let release;
  const slow = new Promise((resolve) => { release = resolve; });
  const copied = [];
  await withShare({ isCurrent: () => shown, clipboard: { writeText: async (text) => { await slow; copied.push(text); } } }, async (view) => {
    view.button("toggle").click();
    view.button("copy").click();
    view.button("copy").click();
    shown = false;
    release();
    await sessionTestSettle();
    t.equal(copied.length, 1, "one copy for two taps");
    t.equal(view.status().textContent, "", "nothing is said on a page that was left");
  });
});

testAsync("[session share] an open panel shows the text as it now is after the session was loaded again", async (t) => {
  let words = SHARE_TEXT;
  await withShare({ text: () => words }, async (view) => {
    view.button("toggle").click();
    words = SHARE_TEXT.replace("Invented pickup 1", "Invented pickup, renamed");
    view.part.refresh();
    t.assert(view.area().value.startsWith("Invented pickup, renamed\n"), view.area().value);
  });
});

// ---- On the session's page -----------------------------------------------------------------------

function shareTools(overrides = {}) {
  const calls = { titles: [], copied: [], addresses: [] };
  return { calls,
    address: (hash) => { calls.addresses.push(hash); return `https://calblue.example.invalid/app/?lang=en${hash}`; },
    translate: (text) => text,
    clipboard: { writeText: async (text) => { calls.copied.push(text); } },
    legacyCopy: () => false, send: null,
    setTitle: (text) => { calls.titles.push(text); }, ...overrides };
}
async function withSessionPage(setup, run) {
  const previousFocus = document.activeElement;
  const main = document.createElement("main"); main.className = "app-main"; document.body.append(main);
  const service = setup.service === undefined ? sessionTestService() : setup.service;
  const cleanup = sessionDetailView(main, { session: sessionTestId(1), ...setup, service });
  try { await sessionTestSettle(); await run({ main, service,
    toggle: () => main.querySelector('[data-session-share] [data-share-action="toggle"]'),
    area: () => main.querySelector("[data-session-share] [data-share-text]") }); }
  finally {
    cleanup(); main.remove();
    if (previousFocus?.isConnected && typeof previousFocus.focus === "function") previousFocus.focus();
  }
}

testAsync("[session page] Share stands under the session's details, and gives its title, time, place and address", async (t) => {
  const share = shareTools();
  await withSessionPage({ share }, async (page) => {
    const slot = page.main.querySelector("[data-session-share]");
    t.equal(slot.closest("header").querySelector("h1").textContent, "Invented pickup 1", "in the session's own header");
    t.equal(page.toggle().textContent, "Share");
    t.equal(page.area(), null);
    page.toggle().click();
    t.equal(page.area().value, SHARE_TEXT);
    t.equal(share.calls.addresses[share.calls.addresses.length - 1], `#/sessions/${sessionTestId(1)}`, "the address is asked for this session");
    page.main.querySelector('[data-share-action="copy"]').click();
    await sessionTestSettle();
    t.equal(JSON.stringify(share.calls.copied), JSON.stringify([SHARE_TEXT]));
    t.equal(page.main.querySelector("[data-share-status]").textContent, "Copied. Paste it into the chat.");
  });
});

testAsync("[session page] the page's title says which session it is, once it is loaded", async (t) => {
  const share = shareTools();
  await withSessionPage({ share }, async () => {
    t.equal(JSON.stringify(share.calls.titles), JSON.stringify(["Invented pickup 1 · Sat, Jun 15, 2030, 7:00 PM PDT"]));
  });
  // A session that cannot be loaded leaves the title alone.
  const missing = shareTools();
  await withSessionPage({ share: missing, session: sessionTestId(77) }, async (page) => {
    t.equal(missing.calls.titles.length, 0);
    t.equal(page.main.querySelector("[data-session-share]"), null);
  });
});

testAsync("[session page] the app's own wording in the text is in the page's language; what was typed stays", async (t) => {
  const chinese = { "Sat, Jun 15, 2030, 7:00 PM PDT": "2030年6月15日 周六 下午 7:00 PDT", "Sign up:": "报名：", "Place to be confirmed": "地点待定" };
  const share = shareTools({ translate: (text) => chinese[text] || text,
    address: (hash) => `https://calblue.example.invalid/app/?lang=zh${hash}` });
  const service = sessionTestService({ sessions: [sessionTestSummary(1, { venue: null, field_label: null })] });
  await withSessionPage({ share, service }, async (page) => {
    page.toggle().click();
    t.equal(page.area().value, "Invented pickup 1\n2030年6月15日 周六 下午 7:00 PDT · 地点待定\n报名： https://calblue.example.invalid/app/?lang=zh#/sessions/"
      + sessionTestId(1));
  });
});

testAsync("[session page] an open Share stays open, with its text, when the page is loaded again", async (t) => {
  const share = shareTools();
  await withSessionPage({ share }, async (page) => {
    page.toggle().click();
    page.main.querySelector('[data-sessions-action="reload"]').click();
    await sessionTestSettle();
    t.equal(page.service.calls.detail.length, 2, "the session was loaded again");
    t.equal(page.area().value, SHARE_TEXT);
    t.equal(page.toggle().textContent, "Close");
    t.equal(page.toggle().disabled, false);
  });
});

testAsync("[session page] no Share for a cancelled session, without the browser's tools, or without an address", async (t) => {
  const cancelled = sessionTestService({ sessions: [sessionTestSummary(1, { status: "cancelled", cancellation_reason: "Field closed", sign_up_open: false })] });
  await withSessionPage({ share: shareTools(), service: cancelled }, async (page) => {
    t.equal(page.main.querySelector("h1").textContent, "Invented pickup 1");
    t.equal(page.main.querySelector("[data-session-share]"), null);
  });
  await withSessionPage({}, async (page) => {
    t.equal(page.main.querySelector("h1").textContent, "Invented pickup 1");
    t.equal(page.main.querySelector("[data-session-share]"), null, "the page is as it was without the option");
  });
  for (const share of [shareTools({ address: () => "" }), shareTools({ address: null }), { setTitle() {} }]) {
    await withSessionPage({ share }, async (page) => {
      t.equal(page.main.querySelector("[data-session-share]"), null);
    });
  }
});
