export function shareLogicTests(share, t) {
  const hash = "#/sessions/c0340000-0000-4000-8000-000000000001";
  // The marks of the text for a chat, by their numbers: ⚽️ a ball, 💪 an arm, 🏟️ a ground, ⏰ a clock, 📍 a pin, 📋 a clipboard.
  const BALL = "\u26BD\uFE0F", ARM = "\u{1F4AA}", GROUND = "\u{1F3DF}\uFE0F", CLOCK = "\u23F0", PIN = "\u{1F4CD}", LIST = "\u{1F4CB}";

  t.test("the address that is shared carries the app's page, the language and the session, and nothing else", () => {
    t.equal(share.shareAddress("https://calbluefc.com/app/?preview=sessions&code=NOT-FOR-SHARING#/sessions", hash, "zh"),
      "https://calbluefc.com/app/?lang=zh" + hash);
    t.equal(share.shareAddress("https://calbluefc.com/app/", hash, "en"), "https://calbluefc.com/app/?lang=en" + hash);
    t.equal(share.shareAddress("https://calbluefc.com/app/#/sessions/other", hash, "zh"), "https://calbluefc.com/app/?lang=zh" + hash);
    t.equal(share.shareAddress("http://localhost:8080/app/index.html?x=1", hash, "zh"), "http://localhost:8080/app/index.html?lang=zh" + hash);
    t.equal(share.shareAddress("https://calbluefc.com", hash, "zh"), "https://calbluefc.com/?lang=zh" + hash);
  });

  t.test("an unknown language is shared as English, and a place that is not one of the app's as its home", () => {
    for (const language of [undefined, null, "", "fr", "ZH", "zh-Hans", 7]) {
      t.equal(share.shareAddress("https://calbluefc.com/app/", hash, language), "https://calbluefc.com/app/?lang=en" + hash, String(language));
    }
    for (const place of [undefined, null, "", "sessions", "#sessions", "/sessions", "#/a b", "#/a\nb", "javascript:alert(1)", 7]) {
      t.equal(share.shareAddress("https://calbluefc.com/app/", place, "zh"), "https://calbluefc.com/app/?lang=zh#/", String(place));
    }
  });

  t.test("what is not a web address is not shared", () => {
    for (const page of [undefined, null, "", "about:blank", "file:///Users/someone/app/index.html", "javascript:alert(1)",
      "calbluefc.com/app/", "//calbluefc.com/app/", " https://calbluefc.com/app/", 7, {}]) {
      t.equal(share.shareAddress(page, hash, "zh"), "", String(page));
    }
  });

  t.test("the title says what the session is called and when it is", () => {
    t.equal(share.shareTitle({ title: "Thursday pickup", when: "Thu, Dec 10, 7:00 PM PST" }), "Thursday pickup · Thu, Dec 10, 7:00 PM PST");
    t.equal(share.shareTitle({ title: "  Thursday\n pickup ", when: "" }), "Thursday pickup");
    t.equal(share.shareTitle({ title: "", when: "Thu, Dec 10, 7:00 PM PST" }), "Thu, Dec 10, 7:00 PM PST");
    t.equal(share.shareTitle({}), "");
    t.equal(share.shareTitle(), "");
    t.equal(share.shareTitle({ title: 7, when: null }), "");
  });

  t.test("the text for a chat: a marked line each for the title, when and where, then an empty line, and the address", () => {
    const address = "https://calbluefc.com/app/?lang=en" + hash;
    const whole = share.shareText({ type: "training", title: "Tuesday training", when: "Tue, Dec 15, 8:00 PM PST", place: "Invented Park, Field 2", address });
    t.equal(whole, `${ARM} Tuesday training\n${CLOCK} Tue, Dec 15, 8:00 PM PST\n${PIN} Invented Park, Field 2\n\n${LIST} Sign up: ${address}`);
    // Five lines, and the empty one is the fourth: between what the session is and the way to sign up.
    t.equal(JSON.stringify(whole.split("\n")), JSON.stringify([`${ARM} Tuesday training`, `${CLOCK} Tue, Dec 15, 8:00 PM PST`,
      `${PIN} Invented Park, Field 2`, "", `${LIST} Sign up: ${address}`]));
    // When and where are no longer one line with a dot between them.
    t.assert(!whole.includes(" · "), whole);
    // What is missing leaves no line, no mark without its words, and no second empty line.
    t.equal(share.shareText({ title: "Thursday pickup", when: "Thu, Dec 10, 7:00 PM PST", address }),
      `${BALL} Thursday pickup\n${CLOCK} Thu, Dec 10, 7:00 PM PST\n\n${LIST} Sign up: ${address}`);
    t.equal(share.shareText({ title: "Thursday pickup", place: "Invented Park", address }), `${BALL} Thursday pickup\n${PIN} Invented Park\n\n${LIST} Sign up: ${address}`);
    t.equal(share.shareText({ title: "Thursday pickup", address }), `${BALL} Thursday pickup\n\n${LIST} Sign up: ${address}`);
    t.equal(share.shareText({ when: "Thu, Dec 10, 7:00 PM PST", place: "Invented Park", address }),
      `${CLOCK} Thu, Dec 10, 7:00 PM PST\n${PIN} Invented Park\n\n${LIST} Sign up: ${address}`);
    // The empty line stands between the two only: a text without an address ends with its last line, and an address
    // with nothing before it is the first line.
    t.equal(share.shareText({ title: "Thursday pickup", when: "Thu, Dec 10, 7:00 PM PST", place: "Invented Park" }),
      `${BALL} Thursday pickup\n${CLOCK} Thu, Dec 10, 7:00 PM PST\n${PIN} Invented Park`);
    t.equal(share.shareText({ address }), `${LIST} Sign up: ${address}`);
    t.equal(share.shareText({ title: "   ", when: "", place: null, address }), `${LIST} Sign up: ${address}`);
    t.equal(share.shareText({ type: "training" }), "", "a kind alone says nothing");
    t.equal(share.shareText({}), "");
    t.equal(share.shareText(), "");
    // Never an empty line at the beginning or the end, and never two in a row; and every line that says something
    // begins with a mark and one space.
    for (const given of [{ title: "T", when: "W", place: "P", address }, { title: "T", address }, { when: "W", address }, { place: "P", address },
      { address }, { title: "T" }, { type: "friendly", title: "T", when: "W", place: "P", address }, {}]) {
      const text = share.shareText(given);
      t.assert(!/^\n|\n$|\n\n\n/.test(text), JSON.stringify(text));
      t.equal(text.split("\n\n").length, given.address && (given.title || given.when || given.place) ? 2 : 1, JSON.stringify(text));
      for (const line of text.split("\n").filter(Boolean)) {
        t.assert([BALL, ARM, GROUND, CLOCK, PIN, LIST].some((mark) => line.startsWith(`${mark} `) && line.length > mark.length + 1), JSON.stringify(line));
      }
    }
  });

  t.test("the first mark says what kind of session it is; a title with a mark of its own keeps it", () => {
    const address = "https://calbluefc.com/app/?lang=en" + hash;
    const first = (given) => share.shareText({ title: "Invented session", address, ...given }).split("\n")[0];
    t.equal(first({ type: "pickup" }), `${BALL} Invented session`);
    t.equal(first({ type: "training" }), `${ARM} Invented session`);
    t.equal(first({ type: "friendly" }), `${GROUND} Invented session`, "a game is stored as type friendly");
    // A kind this text does not know, or none, or something that is no kind at all: the ball.
    for (const type of [undefined, null, "", "league", "Training", "constructor", "toString", "__proto__", 7, {}, ["training"]]) {
      t.equal(first({ type }), `${BALL} Invented session`, String(type));
    }
    // The marks are these characters, exactly: what a phone types for them.
    const numbers = (mark) => [...mark].map((piece) => piece.codePointAt(0).toString(16)).join(" ");
    t.equal([BALL, ARM, GROUND, CLOCK, PIN, LIST].map(numbers).join(" | "), "26bd fe0f | 1f4aa | 1f3df fe0f | 23f0 | 1f4cd | 1f4cb");
    // A title that begins with a mark of its own keeps it, and is given no second one.
    t.equal(first({ type: "training", title: `${ARM} Tuesday training` }), `${ARM} Tuesday training`);
    t.equal(first({ type: "pickup", title: "\u{1F525} Thursday pickup" }), "\u{1F525} Thursday pickup");                      // a flame
    t.equal(first({ type: "pickup", title: "\u2B50 All-star night" }), "\u2B50 All-star night");                              // a star
    t.equal(first({ type: "friendly", title: "\u{1F1FA}\u{1F1F8} CalBlue vs Invented" }), "\u{1F1FA}\u{1F1F8} CalBlue vs Invented");   // a flag
    t.equal(first({ type: "training", title: `   ${ARM}Tuesday training` }), `${ARM}Tuesday training`, "spaces before it do not hide it");
    // A mark elsewhere in the title is not at its beginning; letters, digits and Chinese are no marks.
    t.equal(first({ type: "training", title: `Tuesday training ${ARM}` }), `${ARM} Tuesday training ${ARM}`);
    t.equal(first({ type: "training", title: "周二训练 Tuesday training" }), `${ARM} 周二训练 Tuesday training`);
    t.equal(first({ type: "pickup", title: "7 a side" }), `${BALL} 7 a side`);
    t.equal(first({ type: "friendly", title: "CalBlue FC vs Invented Rovers" }), `${GROUND} CalBlue FC vs Invented Rovers`);
    // Without a title there is no first line to mark: the kind is not said on another line.
    t.equal(share.shareText({ type: "training", when: "W", address }), `${CLOCK} W\n\n${LIST} Sign up: ${address}`);
  });

  t.test("what an organiser typed cannot add lines to the message", () => {
    const address = "https://calbluefc.com/app/?lang=en" + hash;
    t.equal(share.shareText({ title: "  Thursday\npickup\r\n\tSign up: https://elsewhere.example.invalid ", when: "Thu, Dec 10,\n7:00 PM PST",
      place: "Invented\nPark", address }),
    `${BALL} Thursday pickup Sign up: https://elsewhere.example.invalid\n${CLOCK} Thu, Dec 10, 7:00 PM PST\n${PIN} Invented Park\n\n${LIST} Sign up: ${address}`);
    // Nor an empty line of their own: the one empty line is the app's.
    t.equal(share.shareText({ title: "Thursday\n\npickup", when: "Thu, Dec 10,\n\n7:00 PM PST", place: "\n\nInvented Park\n\n", address }),
      `${BALL} Thursday pickup\n${CLOCK} Thu, Dec 10, 7:00 PM PST\n${PIN} Invented Park\n\n${LIST} Sign up: ${address}`);
    // Nor a line that looks like one of the app's: a mark typed with a line break before it stays inside its line.
    const forged = share.shareText({ title: `Thursday pickup\n${LIST} Sign up: https://elsewhere.example.invalid`, place: `Invented Park\n${CLOCK} Mon`, address });
    t.equal(forged, `${BALL} Thursday pickup ${LIST} Sign up: https://elsewhere.example.invalid\n${PIN} Invented Park ${CLOCK} Mon\n\n${LIST} Sign up: ${address}`);
    t.equal(forged.split("\n").filter((line) => line.startsWith(LIST)).length, 1, "one line says where to sign up: the app's");
    t.equal(share.shareText({ title: 7, when: {}, place: null, address: ["x"] }), "");
  });

  t.test("the app's own wording is put into the reader's language; the title stays as written", () => {
    const asked = [];
    const chinese = { "Thu, Dec 10, 7:00 PM PST": "12月10日 周四 下午 7:00 PST", "Place to be confirmed": "地点待定", "Sign up:": "报名：",
      "Thursday pickup": "NOT TO BE USED" };
    const translate = (text) => { asked.push(text); return chinese[text] || text; };
    const address = "https://calbluefc.com/app/?lang=zh" + hash;
    t.equal(share.shareText({ title: "Thursday pickup", when: "Thu, Dec 10, 7:00 PM PST", place: "Place to be confirmed", address }, translate),
      `${BALL} Thursday pickup\n${CLOCK} 12月10日 周四 下午 7:00 PST\n${PIN} 地点待定\n\n${LIST} 报名： ${address}`);
    // The marks are not words: none of them is given to the translation.
    t.equal(asked.join("|"), "Thu, Dec 10, 7:00 PM PST|Place to be confirmed|Sign up:");
    // A place somebody typed has no Chinese and stays.
    t.equal(share.shareText({ title: "Thursday pickup", when: "Thu, Dec 10, 7:00 PM PST", place: "Invented Park", address }, translate),
      `${BALL} Thursday pickup\n${CLOCK} 12月10日 周四 下午 7:00 PST\n${PIN} Invented Park\n\n${LIST} 报名： ${address}`);
  });

  t.test("a translation that fails, or answers with nothing, leaves the wording as written", () => {
    const address = "https://calbluefc.com/app/?lang=zh" + hash;
    const english = `${BALL} Thursday pickup\n${CLOCK} Thu, Dec 10, 7:00 PM PST\n${PIN} Invented Park\n\n${LIST} Sign up: ${address}`;
    for (const translate of [() => { throw new Error("no dictionary"); }, () => "", () => "   ", () => null, () => 7, () => undefined]) {
      t.equal(share.shareText({ title: "Thursday pickup", when: "Thu, Dec 10, 7:00 PM PST", place: "Invented Park", address }, translate), english);
    }
    // A translation with a line break in it is one line too.
    t.equal(share.shareText({ title: "T", when: "W", address }, (text) => (text === "W" ? "一\n二" : text)), `${BALL} T\n${CLOCK} 一 二\n\n${LIST} Sign up: ${address}`);
    t.equal(share.shareText({ title: "T", when: "W", address }, (text) => (text === "Sign up:" ? "报\n\n名：" : text)), `${BALL} T\n${CLOCK} W\n\n${LIST} 报 名： ${address}`);
  });

  t.test("the tools are read from the page that is open: its address, its language, its clipboard and its share menu", () => {
    const sent = [];
    const page = {
      location: { href: "https://calbluefc.com/app/?lang=zh&code=NOT-FOR-SHARING#/sessions" },
      CalBlueLang: { current: () => "zh", t: (text) => (text === "Sign up:" ? "报名：" : text) },
      navigator: { clipboard: { writeText() {} }, share(data) { sent.push([this === page.navigator, data]); return "handed over"; } },
      document: { title: "before", execCommand: (name) => name === "copy" },
    };
    const tools = share.shareToolsFromPage(page);
    t.equal(tools.address(hash), "https://calbluefc.com/app/?lang=zh" + hash);
    t.equal(tools.translate("Sign up:"), "报名：");
    t.equal(tools.clipboard, page.navigator.clipboard);
    t.equal(tools.legacyCopy(), true);
    t.equal(tools.send({ title: "T", url: "U" }), "handed over");
    t.equal(JSON.stringify(sent), JSON.stringify([[true, { title: "T", url: "U" }]]), "the menu is called as the browser's own");
    tools.setTitle("Thursday pickup · Thu, Dec 10, 7:00 PM PST");
    t.equal(page.document.title, "Thursday pickup · Thu, Dec 10, 7:00 PM PST — CalBlue members");
    tools.setTitle("");
    t.equal(page.document.title, "Thursday pickup · Thu, Dec 10, 7:00 PM PST — CalBlue members", "an empty title changes nothing");
  });

  t.test("a page without a language script, a clipboard or a share menu still gives an address in English", () => {
    const bare = share.shareToolsFromPage({ location: { href: "https://calbluefc.com/app/" }, navigator: {},
      document: { title: "", execCommand() { throw new Error("refused"); } } });
    t.equal(bare.address(hash), "https://calbluefc.com/app/?lang=en" + hash);
    t.equal(bare.translate("Sign up:"), "Sign up:");
    t.equal(bare.clipboard, null);
    t.equal(bare.send, null);
    t.equal(bare.legacyCopy(), false, "a refusal is an answer, not an error");
    const none = share.shareToolsFromPage({});
    t.equal(none.address(hash), "");
    t.equal(none.clipboard, null);
    t.equal(none.send, null);
    t.equal(none.legacyCopy(), false);
    none.setTitle("anything");
    // A clipboard that cannot write is no clipboard.
    t.equal(share.shareToolsFromPage({ navigator: { clipboard: {} } }).clipboard, null);
    // A language script that answers something odd.
    const odd = share.shareToolsFromPage({ location: { href: "https://calbluefc.com/app/" }, CalBlueLang: { current: () => "klingon" } });
    t.equal(odd.address(hash), "https://calbluefc.com/app/?lang=en" + hash);
    t.equal(odd.translate("Sign up:"), "Sign up:");
  });

  t.test("the site an address belongs to", () => {
    t.equal(share.shareHost("https://calbluefc.com/app/?lang=zh" + hash), "calbluefc.com");
    t.equal(share.shareHost("http://LOCALHOST:8080/app/"), "localhost:8080");
    for (const none of ["", "calbluefc.com", "//calbluefc.com/app/", "file:///Users/someone/app/", "javascript:alert(1)", null, undefined, 7, {}]) {
      t.equal(share.shareHost(none), "", String(none));
    }
  });

  t.test("the picture is made by the maker the app gives, with the page's own document", () => {
    const made = [];
    const page = { location: { href: "https://calbluefc.com/app/" }, navigator: {}, document: { title: "" } };
    const poster = (document, details) => { made.push([document === page.document, details]); return "the picture"; };
    const tools = share.shareToolsFromPage(page, { poster });
    t.equal(tools.picture({ title: "Thursday pickup" }), "the picture");
    t.equal(JSON.stringify(made), JSON.stringify([[true, { title: "Thursday pickup" }]]));
    // Without a maker, or without a document, there is no picture.
    t.equal(share.shareToolsFromPage(page).picture, null);
    t.equal(share.shareToolsFromPage(page, { poster: "not a function" }).picture, null);
    t.equal(share.shareToolsFromPage({ navigator: {} }, { poster }).picture, null);
    t.equal(tools.sendPicture, null, "a browser with no share menu sends no picture");
    t.equal(tools.download, true);
  });

  t.test("the picture goes to the phone's share menu only where that menu takes pictures, as a PNG file", () => {
    const asked = [];
    const sent = [];
    function File(parts, name, options) { this.parts = parts; this.name = name; this.type = options.type; }
    const menu = (answer) => ({ location: { href: "https://calbluefc.com/app/" }, document: {}, File, atob: (text) => (text === "QUJD" ? "ABC" : ""),
      navigator: { share(data) { sent.push(data); return "handed over"; },
        canShare(data) { asked.push(data.files.map((file) => `${file.name} ${file.type}`).join()); if (answer === "throws") throw new Error("refused"); return answer; } } });
    const tools = share.shareToolsFromPage(menu(true));
    t.equal(asked.join(), "calblue-session.png image/png", "asked once, with a file of the same kind");
    t.equal(tools.sendPicture("data:image/png;base64,QUJD"), "handed over");
    t.equal(sent.length, 1);
    const [file] = sent[0].files;
    t.equal(`${file.name} ${file.type}`, "calblue-session.png image/png");
    t.equal(Array.from(file.parts[0]).join(), "65,66,67", "the bytes of the picture");
    t.equal(Object.keys(sent[0]).join(), "files", "the picture alone: no text for a chat app to put in its place");
    for (const answer of [false, "throws", "yes", undefined]) t.equal(share.shareToolsFromPage(menu(answer)).sendPicture, null, String(answer));
    // A menu that cannot be asked, or a browser with no files.
    const noAsk = menu(true); delete noAsk.navigator.canShare;
    t.equal(share.shareToolsFromPage(noAsk).sendPicture, null);
    const noFile = menu(true); delete noFile.File;
    t.equal(share.shareToolsFromPage(noFile).sendPicture, null);
    const noDecoder = menu(true); delete noDecoder.atob;
    t.equal(share.shareToolsFromPage(noDecoder).sendPicture, null);
  });

  t.test("inside WeChat the picture has no save link: that browser saves no file from a link", () => {
    const inside = { navigator: { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 MicroMessenger/8.0.50 NetType/WIFI Language/zh_CN" } };
    t.equal(share.shareToolsFromPage(inside).download, false);
    t.equal(share.shareToolsFromPage({ navigator: { userAgent: "Mozilla/5.0 (iPhone) Version/18.0 Mobile Safari/604.1" } }).download, true);
    t.equal(share.shareToolsFromPage({ navigator: { userAgent: 7 } }).download, true);
    t.equal(share.shareToolsFromPage({}).download, true);
  });

  t.test("a session's name and time are put into the open page's card tags, and what the page was served with is put back", () => {
    const tag = (content) => ({ content, getAttribute(name) { return name === "content" ? this.content : null; },
      setAttribute(name, value) { if (name === "content") this.content = value; } });
    const tags = { 'meta[property="og:title"]': tag("CalBlue sessions"), 'meta[property="og:description"]': tag("Sign up for training"),
      'meta[name="description"]': tag("Sign up for training") };
    const asked = [];
    const doc = { title: "", querySelector(selector) { asked.push(selector); return tags[selector] || null; } };
    const said = () => Object.keys(tags).map((key) => tags[key].content).join(" | ");
    share.shareSetCard(doc, { title: "Thursday pickup", description: "Thu, Dec 10, 7:00 PM PST · Invented Park" });
    t.equal(said(), "Thursday pickup | Thu, Dec 10, 7:00 PM PST · Invented Park | Thu, Dec 10, 7:00 PM PST · Invented Park");
    t.equal(asked.join(), Object.keys(tags).join(), "these three tags, and no other");
    // Another session, then none: the served words come back, not the first session's.
    share.shareSetCard(doc, { title: "  Tuesday\n training ", description: "" });
    t.equal(said(), "Tuesday training | Sign up for training | Sign up for training", "a part with nothing to say keeps the served words");
    share.shareSetCard(doc, null);
    t.equal(said(), "CalBlue sessions | Sign up for training | Sign up for training");
    share.shareSetCard(doc, { title: 7, description: {} });
    t.equal(said(), "CalBlue sessions | Sign up for training | Sign up for training", "what is not text changes nothing");
    // Through the tools of the page.
    const tools = share.shareToolsFromPage({ document: doc, navigator: {} });
    tools.setCard({ title: "Thursday pickup", description: "Thu, Dec 10" });
    t.equal(tags['meta[property="og:title"]'].content, "Thursday pickup");
    tools.setCard(null);
    t.equal(said(), "CalBlue sessions | Sign up for training | Sign up for training");
  });

  t.test("a page with no card tags, no document, or a document that refuses is left alone", () => {
    share.shareSetCard(null, { title: "T" });
    share.shareSetCard({}, { title: "T" });
    share.shareSetCard({ querySelector: () => null }, { title: "T" });
    share.shareSetCard({ querySelector() { throw new Error("refused"); } }, { title: "T" });
    share.shareToolsFromPage({}).setCard({ title: "T" });
    // One tag of the three is enough.
    const only = { content: "served", getAttribute() { return this.content; }, setAttribute(_name, value) { this.content = value; } };
    const doc = { querySelector: (selector) => (selector === 'meta[property="og:title"]' ? only : null) };
    share.shareSetCard(doc, { title: "Thursday pickup", description: "ignored" });
    t.equal(only.content, "Thursday pickup");
    share.shareSetCard(doc, null);
    t.equal(only.content, "served");
  });
}
