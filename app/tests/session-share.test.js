// "Share" on a session's page, with invented sessions and an invented address.
// The clipboard and the phone's share menu are doubles; nothing leaves this page.
import { sessionShare } from "../views/session-share.js";
import { sessionDetailView } from "../views/sessions.js";
import { testAsync } from "./runner.js";
import { sessionTestService, sessionTestSummary, sessionTestSettle, sessionTestId } from "./sessions.test.js";

// The text as the app gives it for the tests' own pickup: ⚽️ its title, ⏰ when, 📍 where, an empty line, 📋 the address.
const SHARE_TEXT = "\u26BD\uFE0F Invented pickup 1\n\u23F0 Sat, Jun 15, 2030, 7:00 PM PDT\n\u{1F4CD} Invented Park, Field 2\n\n\u{1F4CB} Sign up: https://calblue.example.invalid/app/?lang=en#/sessions/"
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
    // The field is as tall as its five lines, the empty one included: nothing of the text is scrolled out of sight.
    t.equal(view.area().rows, 5);
    t.assert(view.area().scrollHeight <= view.area().clientHeight + 2, `the text is ${view.area().scrollHeight} px tall in a field of ${view.area().clientHeight}`);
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
    t.assert(view.area().value.startsWith("\u26BD\uFE0F Invented pickup, renamed\n"), view.area().value);
  });
});

// ---- On the session's page -----------------------------------------------------------------------

function shareTools(overrides = {}) {
  const calls = { titles: [], copied: [], addresses: [], cards: [], pictures: [] };
  return { calls,
    setCard: (card) => { calls.cards.push(card); },
    picture: async (details) => { calls.pictures.push(details); return SHARE_PICTURE; },
    sendPicture: null, download: true,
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

testAsync("[session page] Share stands in the bar at the bottom of the screen, and gives the session's title, time, place and address", async (t) => {
  const share = shareTools();
  await withSessionPage({ share }, async (page) => {
    const slot = page.main.querySelector("[data-session-share]");
    const bar = slot.closest("[data-session-bar]");
    t.assert(Boolean(bar), "in the bar, beside the page's one button");
    t.equal(slot.closest("header"), null, "no longer under the session's details");
    t.assert(Boolean(slot.compareDocumentPosition(bar.querySelector("[data-session-sheet-open]")) & Node.DOCUMENT_POSITION_FOLLOWING), "Share first, then the button");
    t.assert(page.toggle().getBoundingClientRect().height >= 44 && page.toggle().getBoundingClientRect().bottom <= window.innerHeight, "on screen, a full touch target");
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
    t.equal(page.area().value, "\u26BD\uFE0F Invented pickup 1\n\u23F0 2030年6月15日 周六 下午 7:00 PDT\n\u{1F4CD} 地点待定\n\n\u{1F4CB} 报名： https://calblue.example.invalid/app/?lang=zh#/sessions/"
      + sessionTestId(1));
  });
});

testAsync("[session page] the first mark of the text says what kind of session it is", async (t) => {
  // A ball for a pickup, an arm for a training, a ground for a game (stored as type "friendly").
  const marks = { pickup: "\u26BD\uFE0F", training: "\u{1F4AA}", friendly: "\u{1F3DF}\uFE0F" };
  for (const [type, mark] of Object.entries(marks)) {
    const service = sessionTestService({ sessions: [sessionTestSummary(1, { game_type: type, title: `Invented ${type}` })] });
    await withSessionPage({ share: shareTools(), service }, async (page) => {
      page.toggle().click();
      const lines = page.area().value.split("\n");
      t.equal(lines[0], `${mark} Invented ${type}`, type);
      t.equal(lines.length, 5, `${type}: ${JSON.stringify(lines)}`);
      t.assert(lines[1].startsWith("\u23F0 Sat, Jun 15, 2030") && lines[2] === "\u{1F4CD} Invented Park, Field 2" && lines[3] === ""
        && lines[4] === `\u{1F4CB} Sign up: https://calblue.example.invalid/app/?lang=en#/sessions/${sessionTestId(1)}`, `${type}: ${JSON.stringify(lines)}`);
    });
  }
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

// ---- The picture ---------------------------------------------------------------------------------

// A PNG of one transparent pixel: what the picture's maker hands back, in these tests.
const SHARE_PICTURE = { dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  width: 1500, height: 1926 };

testAsync("[session share] Make a picture is offered where the browser can make one, and shows the picture to press and hold", async (t) => {
  await withShare({}, async (view) => {
    view.button("toggle").click();
    t.equal(view.button("picture"), null, "no maker, no button");
  });
  let asked = 0;
  await withShare({ picture: async () => { asked += 1; return SHARE_PICTURE; } }, async (view) => {
    view.button("toggle").click();
    t.equal(view.button("picture").textContent, "Make a picture");
    t.equal(view.root.querySelector("[data-share-picture]"), null, "nothing is made until it is asked for");
    t.equal(asked, 0);
    view.button("picture").click();
    t.equal(view.status().textContent, "Making the picture…");
    t.equal(view.button("copy").disabled, true, "the buttons wait");
    await sessionTestSettle();
    const image = view.root.querySelector("[data-share-picture]");
    t.equal(image.getAttribute("src"), SHARE_PICTURE.dataUrl);
    t.equal(image.getAttribute("alt"), "A picture of this session, with a code to scan");
    t.equal(`${image.getAttribute("width")}x${image.getAttribute("height")}`, "1500x1926");
    const hint = view.root.querySelector("[data-share-picture-hint]");
    t.equal(hint.textContent, "Press and hold the picture to send it or save it.");
    t.equal(document.activeElement, hint, "the hint has the focus");
    const save = view.root.querySelector("[data-share-download]");
    t.equal(save.textContent, "Save the picture");
    t.equal(save.getAttribute("href"), SHARE_PICTURE.dataUrl);
    t.equal(save.getAttribute("download"), "calblue-session.png");
    t.equal(view.button("picture"), null, "made once");
    t.equal(view.button("send-picture"), null, "no phone menu for pictures in a browser that has none");
    t.equal(view.status().textContent, "");
    t.equal(view.button("copy").disabled, false);
    t.equal(view.area().value, SHARE_TEXT, "the text is still there");
    t.equal(asked, 1);
  });
});

testAsync("[session share] a picture that cannot be made says so, and only a PNG made by the page is ever shown", async (t) => {
  const makers = [async () => null, async () => { throw new Error("no canvas"); }, () => "a picture", async () => ({ width: 10, height: 10 }),
    async () => ({ dataUrl: "https://elsewhere.example.invalid/x.png", width: 10, height: 10 }),
    async () => ({ dataUrl: "javascript:window.__shared = 1", width: 10, height: 10 }),
    async () => ({ dataUrl: "data:text/html;base64,PGI+", width: 10, height: 10 }),
    async () => ({ dataUrl: SHARE_PICTURE.dataUrl, width: 0, height: 10 }),
    async () => ({ dataUrl: SHARE_PICTURE.dataUrl, width: 10 })];
  for (const picture of makers) {
    await withShare({ picture }, async (view) => {
      view.button("toggle").click();
      view.button("picture").click();
      await sessionTestSettle();
      t.equal(view.root.querySelector("[data-share-picture], [data-share-download]"), null);
      t.equal(view.status().textContent, "This browser could not make the picture. Copy the text instead.");
      t.equal(view.status().getAttribute("role"), "alert");
      t.equal(document.activeElement, view.status());
      t.equal(view.button("picture").disabled, false, "it can be tried again");
      t.equal(view.area().value, SHARE_TEXT);
    });
  }
  t.equal(window.__shared, undefined);
});

testAsync("[session share] where the phone's menu takes pictures, Share the picture… hands it the picture", async (t) => {
  const sent = [];
  await withShare({ picture: async () => SHARE_PICTURE, sendPicture: async (url) => { sent.push(url); } }, async (view) => {
    view.button("toggle").click();
    view.button("picture").click();
    await sessionTestSettle();
    t.equal(view.button("send-picture").textContent, "Share the picture…");
    view.button("send-picture").click();
    await sessionTestSettle();
    t.equal(sent.join(), SHARE_PICTURE.dataUrl);
    t.equal(view.status().textContent, "", "the menu is its own answer");
    t.assert(view.root.querySelector("[data-share-picture]"), "the picture stays");
  });
  const closed = Object.assign(new Error("cancelled"), { name: "AbortError" });
  await withShare({ picture: async () => SHARE_PICTURE, sendPicture: async () => { throw closed; } }, async (view) => {
    view.button("toggle").click();
    view.button("picture").click();
    await sessionTestSettle();
    view.button("send-picture").click();
    await sessionTestSettle();
    t.equal(view.status().textContent, "", "closing the menu is not a failure");
  });
  await withShare({ picture: async () => SHARE_PICTURE, sendPicture: async () => { throw new Error("NotAllowedError"); } }, async (view) => {
    view.button("toggle").click();
    view.button("picture").click();
    await sessionTestSettle();
    view.button("send-picture").click();
    await sessionTestSettle();
    t.equal(view.status().textContent, "The share menu did not open. Press and hold the picture instead.");
    t.equal(view.status().getAttribute("role"), "alert");
    t.assert(view.root.querySelector("[data-share-picture]"), "the picture is still there to press and hold");
  });
});

testAsync("[session share] in a browser that saves no file from a link, the picture has no save link", async (t) => {
  await withShare({ picture: async () => SHARE_PICTURE, download: false }, async (view) => {
    view.button("toggle").click();
    view.button("picture").click();
    await sessionTestSettle();
    t.assert(view.root.querySelector("[data-share-picture]"));
    t.equal(view.root.querySelector("[data-share-download]"), null);
    t.equal(view.root.querySelector(".app-share-picture .app-sessions-actions"), null, "and no empty row of buttons");
    t.equal(view.root.querySelector("[data-share-picture-hint]").textContent, "Press and hold the picture to send it or save it.");
  });
  await withShare({ picture: async () => SHARE_PICTURE, download: false, sendPicture: async () => {} }, async (view) => {
    view.button("toggle").click();
    view.button("picture").click();
    await sessionTestSettle();
    t.equal(view.root.querySelector("[data-share-download]"), null);
    t.equal(view.button("send-picture").textContent, "Share the picture…");
  });
});

testAsync("[session share] closing Share puts the picture away, and a session that changed gets a new one", async (t) => {
  let words = SHARE_TEXT;
  let made = 0;
  await withShare({ text: () => words, picture: async () => { made += 1; return SHARE_PICTURE; } }, async (view) => {
    view.button("toggle").click();
    view.button("picture").click();
    await sessionTestSettle();
    view.part.refresh();
    t.assert(view.root.querySelector("[data-share-picture]"), "loaded again and nothing changed: the picture stays");
    words = SHARE_TEXT.replace("Invented pickup 1", "Invented pickup, renamed");
    view.part.refresh();
    t.equal(view.root.querySelector("[data-share-picture]"), null, "a picture of the session as it was is taken away");
    t.equal(view.button("picture").textContent, "Make a picture");
    t.assert(view.area().value.startsWith("\u26BD\uFE0F Invented pickup, renamed\n"), view.area().value);
    view.button("picture").click();
    await sessionTestSettle();
    t.equal(made, 2);
    t.assert(view.root.querySelector("[data-share-picture]"));
    view.button("toggle").click();
    view.button("toggle").click();
    t.equal(view.root.querySelector("[data-share-picture]"), null, "closed and opened again");
    t.equal(view.button("picture").textContent, "Make a picture");
  });
});

testAsync("[session share] a picture that arrives after the page was left is dropped", async (t) => {
  let shown = true;
  let release;
  const slow = new Promise((resolve) => { release = resolve; });
  await withShare({ isCurrent: () => shown, picture: async () => { await slow; return SHARE_PICTURE; } }, async (view) => {
    view.button("toggle").click();
    view.button("picture").click();
    shown = false;
    release();
    await sessionTestSettle();
    t.equal(view.root.querySelector("[data-share-picture]"), null);
  });
});

testAsync("[session page] the picture is asked for with the session's details in the page's language, and the address its code opens", async (t) => {
  const share = shareTools();
  await withSessionPage({ share }, async (page) => {
    page.toggle().click();
    page.main.querySelector('[data-share-action="picture"]').click();
    await sessionTestSettle();
    t.equal(JSON.stringify(share.calls.pictures), JSON.stringify([{ kind: "Pickup", title: "Invented pickup 1",
      when: "Sat, Jun 15, 2030, 7:00 PM PDT", place: "Invented Park, Field 2",
      address: `https://calblue.example.invalid/app/?lang=en#/sessions/${sessionTestId(1)}`,
      caption: "Scan the code to sign up", site: "calblue.example.invalid" }]));
    t.equal(page.main.querySelector("[data-share-picture]").getAttribute("src"), SHARE_PICTURE.dataUrl);
  });
  // In Chinese: the app's own words are translated for the picture, what was typed stays.
  const chinese = { Pickup: "野球", "Sat, Jun 15, 2030, 7:00 PM PDT": "2030年6月15日 周六 下午 7:00 PDT", "Place to be confirmed": "地点待定",
    "Scan the code to sign up": "长按识别二维码报名", "Sign up:": "报名：", "Invented pickup 1": "NOT TO BE USED" };
  const zh = shareTools({ translate: (text) => chinese[text] || text, address: (hash) => `https://calblue.example.invalid/app/?lang=zh${hash}` });
  const service = sessionTestService({ sessions: [sessionTestSummary(1, { venue: null, field_label: null })] });
  await withSessionPage({ share: zh, service }, async (page) => {
    page.toggle().click();
    page.main.querySelector('[data-share-action="picture"]').click();
    await sessionTestSettle();
    t.equal(JSON.stringify(zh.calls.pictures), JSON.stringify([{ kind: "野球", title: "Invented pickup 1",
      when: "2030年6月15日 周六 下午 7:00 PDT", place: "地点待定",
      address: `https://calblue.example.invalid/app/?lang=zh#/sessions/${sessionTestId(1)}`,
      caption: "长按识别二维码报名", site: "calblue.example.invalid" }]));
  });
  // Without a maker the page offers the text only.
  await withSessionPage({ share: shareTools({ picture: null }) }, async (page) => {
    page.toggle().click();
    t.equal(page.main.querySelector('[data-share-action="picture"]'), null);
    t.equal(page.main.querySelector('[data-share-action="copy"]').textContent, "Copy the text");
  });
});

testAsync("[session page] the page's card says which session it is, and the app's own words again once the page is left", async (t) => {
  const share = shareTools();
  await withSessionPage({ share }, async () => {
    t.equal(JSON.stringify(share.calls.cards), JSON.stringify([{ title: "Invented pickup 1",
      description: "Sat, Jun 15, 2030, 7:00 PM PDT · Invented Park, Field 2" }]));
  });
  t.equal(JSON.stringify(share.calls.cards.slice(1)), "[null]", "leaving the page puts the card back");
  // In Chinese the card's line is in Chinese; the title stays as typed.
  const chinese = { "Sat, Jun 15, 2030, 7:00 PM PDT": "2030年6月15日 周六 下午 7:00 PDT", "Place to be confirmed": "地点待定" };
  const zh = shareTools({ translate: (text) => chinese[text] || text });
  const service = sessionTestService({ sessions: [sessionTestSummary(1, { venue: null, field_label: null })] });
  await withSessionPage({ share: zh, service }, async () => {
    t.equal(JSON.stringify(zh.calls.cards), JSON.stringify([{ title: "Invented pickup 1", description: "2030年6月15日 周六 下午 7:00 PDT · 地点待定" }]));
  });
  // A session that cannot be loaded has no card of its own.
  const missing = shareTools();
  await withSessionPage({ share: missing, session: sessionTestId(77) }, async () => {
    t.equal(JSON.stringify(missing.calls.cards), "[null]");
  });
});
