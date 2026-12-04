export function shareLogicTests(share, t) {
  const hash = "#/sessions/c0340000-0000-4000-8000-000000000001";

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

  t.test("the text for a chat is three lines: the title, when and where, and the address", () => {
    const address = "https://calbluefc.com/app/?lang=en" + hash;
    t.equal(share.shareText({ title: "Thursday pickup", when: "Thu, Dec 10, 7:00 PM PST", place: "Invented Park, Field 2", address }),
      "Thursday pickup\nThu, Dec 10, 7:00 PM PST · Invented Park, Field 2\nSign up: " + address);
    // What is missing leaves no empty line and no stray separator.
    t.equal(share.shareText({ title: "Thursday pickup", when: "Thu, Dec 10, 7:00 PM PST", address }),
      "Thursday pickup\nThu, Dec 10, 7:00 PM PST\nSign up: " + address);
    t.equal(share.shareText({ title: "Thursday pickup", place: "Invented Park", address }), "Thursday pickup\nInvented Park\nSign up: " + address);
    t.equal(share.shareText({ title: "Thursday pickup", when: "Thu, Dec 10, 7:00 PM PST", place: "Invented Park" }),
      "Thursday pickup\nThu, Dec 10, 7:00 PM PST · Invented Park");
    t.equal(share.shareText({}), "");
    t.equal(share.shareText(), "");
  });

  t.test("what an organiser typed cannot add lines to the message", () => {
    const address = "https://calbluefc.com/app/?lang=en" + hash;
    t.equal(share.shareText({ title: "  Thursday\npickup\r\n\tSign up: https://elsewhere.example.invalid ", when: "Thu, Dec 10,\n7:00 PM PST",
      place: "Invented\nPark", address }),
    "Thursday pickup Sign up: https://elsewhere.example.invalid\nThu, Dec 10, 7:00 PM PST · Invented Park\nSign up: " + address);
    t.equal(share.shareText({ title: 7, when: {}, place: null, address: ["x"] }), "");
  });

  t.test("the app's own wording is put into the reader's language; the title stays as written", () => {
    const asked = [];
    const chinese = { "Thu, Dec 10, 7:00 PM PST": "12月10日 周四 下午 7:00 PST", "Place to be confirmed": "地点待定", "Sign up:": "报名：",
      "Thursday pickup": "NOT TO BE USED" };
    const translate = (text) => { asked.push(text); return chinese[text] || text; };
    const address = "https://calbluefc.com/app/?lang=zh" + hash;
    t.equal(share.shareText({ title: "Thursday pickup", when: "Thu, Dec 10, 7:00 PM PST", place: "Place to be confirmed", address }, translate),
      "Thursday pickup\n12月10日 周四 下午 7:00 PST · 地点待定\n报名： " + address);
    t.equal(asked.join("|"), "Thu, Dec 10, 7:00 PM PST|Place to be confirmed|Sign up:");
    // A place somebody typed has no Chinese and stays.
    t.equal(share.shareText({ title: "Thursday pickup", when: "Thu, Dec 10, 7:00 PM PST", place: "Invented Park", address }, translate),
      "Thursday pickup\n12月10日 周四 下午 7:00 PST · Invented Park\n报名： " + address);
  });

  t.test("a translation that fails, or answers with nothing, leaves the wording as written", () => {
    const address = "https://calbluefc.com/app/?lang=zh" + hash;
    const english = "Thursday pickup\nThu, Dec 10, 7:00 PM PST · Invented Park\nSign up: " + address;
    for (const translate of [() => { throw new Error("no dictionary"); }, () => "", () => "   ", () => null, () => 7, () => undefined]) {
      t.equal(share.shareText({ title: "Thursday pickup", when: "Thu, Dec 10, 7:00 PM PST", place: "Invented Park", address }, translate), english);
    }
    // A translation with a line break in it is one line too.
    t.equal(share.shareText({ title: "T", when: "W", address }, (text) => (text === "W" ? "一\n二" : text)), "T\n一 二\nSign up: " + address);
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
}
