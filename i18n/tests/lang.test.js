// The language switch in a real browser. Each case opens a page in a frame of its own, because
// i18n/lang.js decides the language once, when the page loads. No network beyond this repository.
import { testAsync } from "../../app/tests/runner.js";

const KEY = "calblue.lang";
const SKIPPED = new Set(["SCRIPT", "STYLE", "SVG", "NOSCRIPT", "TEMPLATE", "TEXTAREA", "CODE", "PRE"]);
const ATTRIBUTES = ["aria-label", "alt", "title", "placeholder"];
// The site's own pages whose text is in i18n/zh.js. scripts/check_i18n.py checks every page's
// source; these are also put through the real script with the real dictionary.
const REAL_PAGES = ["index.html", "404.html", "competitions.html", "competition-swpl.html", "competition-nccsf.html",
  "gallery.html", "players.html", "news.html", "gallery-swpl-sf-glens.html", "gallery-kylin-dallas-third.html",
  "gallery-upsl-athletico.html"];
// What the deploy workflow regenerates on the home page is not text of the page.
const GENERATED = /<!-- homepage-(poster|schedule|strip):start -->[\s\S]*?<!-- homepage-\1:end -->/g;

const frames = [];
const squash = (value) => String(value).replace(/\s+/g, " ").trim();
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function open(address, { markup, width = 420 } = {}) {
  const frame = document.createElement("iframe");
  frame.title = "test page";
  frame.style.cssText = `position:absolute;left:-9999px;top:0;width:${width}px;height:400px;border:0`;
  const loaded = new Promise((resolve, reject) => {
    frame.addEventListener("load", resolve, { once: true });
    frame.addEventListener("error", () => reject(new Error(`could not load ${address}`)), { once: true });
  });
  if (markup) frame.srcdoc = markup;
  else frame.src = address;
  document.body.append(frame);
  frames.push(frame);
  await loaded;
  const doc = frame.contentDocument;
  return { frame, doc, win: frame.contentWindow, text: (id) => doc.getElementById(id).textContent };
}

// Every case starts with no remembered choice and leaves none behind.
async function withPages(run) {
  localStorage.removeItem(KEY);
  try { await run(); } finally {
    while (frames.length) frames.pop().remove();
    localStorage.removeItem(KEY);
  }
}

// English that a visitor reading Chinese would still meet: Latin letters, no Chinese character or
// full-width mark, and not a name the dictionary keeps in English.
function leftEnglish(doc, win) {
  const keep = new Set(win.CALBLUE_ZH.keep);
  // Kept in English on purpose: a name on the keep list, also as an item of a list, before an
  // arrow or after a year ("CalBlue • 2026", "Beyond the Game →", "2026 Kylin Cup").
  const names = (win.CALBLUE_ZH.names || []).map((name) => new RegExp(name));
  const kept = (text, depth = 0) => {
    if (!/[A-Za-z]/.test(text) || keep.has(text) || names.some((name) => name.test(text))) return true;
    if (depth > 3) return false;
    for (const separator of [" · ", " • ", " | "]) {
      if (text.includes(separator)) return text.split(separator).every((item) => kept(item, depth + 1));
    }
    const wrapped = /^(.+) (?:→|↗)$/.exec(text) || /^20\d{2} (.+)$/.exec(text);
    return wrapped ? kept(wrapped[1], depth + 1) : false;
  };
  const english = (text) => /[A-Za-z]/.test(text) && !/[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/.test(text) && !kept(text);
  const found = [];
  const visit = (element) => {
    if (SKIPPED.has(element.nodeName.toUpperCase()) || element.getAttribute("translate") === "no") return;
    for (const name of ATTRIBUTES) {
      const value = squash(element.getAttribute(name) || "");
      if (english(value)) found.push(`${name}: ${value}`);
    }
    for (const child of element.childNodes) {
      if (child.nodeType === 1) visit(child);
      else if (child.nodeType === 3 && english(squash(child.data))) found.push(squash(child.data));
    }
  };
  visit(doc.documentElement);
  return found;
}

testAsync("[language] asked for Chinese, a page's text, blocks, patterns and attributes are swapped", (t) => withPages(async () => {
  const { doc, win, text } = await open("fixture.html?lang=zh");
  t.equal(doc.documentElement.lang, "zh-Hans");
  t.equal(doc.documentElement.dataset.lang, "zh");
  t.equal(doc.title, "测试页面", "the title");
  t.equal(text("plain"), "新闻", "text between line breaks and spaces");
  t.equal(text("block"), "今天就看积分榜。", "a sentence with a link in it");
  t.equal(doc.querySelector("#block a").getAttribute("href"), "#table", "the link stays where the page has it");
  t.equal(doc.querySelector("#block a").textContent, "积分榜");
  t.equal(doc.getElementById("heading").innerHTML, "第一行<br>第二行。", "a heading with a line break");
  // A heading that holds Chinese is set for Chinese type; one that stays in English keeps the design.
  t.equal(doc.getElementById("heading").hasAttribute("data-zh"), true);
  t.equal(win.getComputedStyle(doc.getElementById("heading")).zoom, "0.72");
  t.equal(text("page-heading"), "新闻");
  t.equal(win.getComputedStyle(doc.getElementById("page-heading")).zoom, "0.72", "a page heading too");
  t.equal(doc.getElementById("name-heading").hasAttribute("data-zh"), false);
  t.equal(win.getComputedStyle(doc.getElementById("name-heading")).zoom, "1");
  t.equal(text("role"), "主场", "the same English, by place");
  t.equal(text("home-link"), "首页");
  t.equal(text("countdown"), "5 天后", "a pattern with a number");
  t.equal(text("date"), "2026年9月13日", "a pattern with a table");
  t.equal(text("album"), "相册：新闻", "a pattern that translates what it matched");
  t.equal(text("list"), "新闻 · 加入 · Sam Example", "a list, item by item; a name stays");
  t.equal(text("year-known"), "2026 新闻", "a general pattern around text that has an entry");
  t.equal(text("entity"), "猫和老鼠", "text written with an entity");
  t.equal(doc.getElementById("mixed").innerHTML, "新闻<strong>CalBlue</strong>新闻", "text around an element");
  t.equal(doc.getElementById("menu").getAttribute("aria-label"), "打开导航菜单");
  t.equal(doc.querySelector("[data-menu-toggle]").getAttribute("aria-label"), "打开导航菜单");
  t.equal(doc.getElementById("crest").getAttribute("alt"), "队徽");
  t.equal(doc.getElementById("search").getAttribute("placeholder"), "搜索球员");
  t.equal(doc.getElementById("search").getAttribute("title"), "悬停文字");
  t.equal(win.CalBlueLang.current(), "zh");
  t.equal(win.CalBlueLang.t("News"), "新闻");
  t.equal(win.CalBlueLang.t("No entry"), "No entry");
}));

testAsync("[language] text with no entry, and text marked translate=\"no\", stays as written", (t) => withPages(async () => {
  const { doc, text } = await open("fixture.html?lang=zh");
  t.equal(text("unknown"), "No entry for this sentence.");
  t.equal(text("list-of-names"), "Sam Example · Lee Example", "a list with no item to translate");
  t.equal(text("year-name"), "2026 Sam Example", "a general pattern around a name changes nothing");
  t.equal(doc.getElementById("year-name").hasAttribute("data-zh"), false, "and its heading keeps the design");
  t.equal(text("stray"), "and the", "an entry given only for a place does not apply elsewhere");
  t.equal(text("placed"), "和");
  t.equal(text("marked"), "News");
  t.equal(text("nested"), "News", "also inside a marked element");
  t.equal(text("code"), "News", "preformatted text");
}));

testAsync("[language] asked for English, the page is as written", (t) => withPages(async () => {
  const { doc, win, text } = await open("fixture.html?lang=en");
  t.equal(doc.documentElement.lang, "en");
  t.equal(doc.title, "Fixture page");
  t.equal(doc.getElementById("heading").hasAttribute("data-zh"), false);
  t.equal(squash(text("plain")), "News");
  t.equal(text("block"), "Read the league table today.");
  t.equal(doc.getElementById("menu").getAttribute("aria-label"), "Open navigation");
  t.equal(win.CalBlueLang.current(), "en");
  t.equal(win.CalBlueLang.t("News"), "News");
}));

testAsync("[language] what scripts add or change later is translated too", (t) => withPages(async () => {
  const { doc, text } = await open("fixture.html?lang=zh");
  const later = doc.getElementById("later");
  later.innerHTML = '<p id="added">Added later</p><p id="added-block">Read the <a href="#x">league table</a> today.</p>'
    + '<img id="added-image" alt="A crest"><p id="added-marked" translate="no">Added later</p>';
  await settle();
  t.equal(text("added"), "后来添加的", "an element added by a script");
  t.equal(text("added-block"), "今天就看积分榜。", "a block added by a script");
  t.equal(doc.getElementById("added-image").getAttribute("alt"), "队徽");
  t.equal(text("added-marked"), "Added later");
  doc.getElementById("countdown").textContent = "In 4 days";
  doc.getElementById("added").firstChild.data = "Changed later";
  doc.getElementById("menu").setAttribute("aria-label", "Close navigation");
  await settle();
  t.equal(text("countdown"), "4 天后", "text replaced by a script");
  t.equal(text("added"), "后来修改的", "text changed in place");
  t.equal(doc.getElementById("menu").getAttribute("aria-label"), "关闭导航菜单", "an attribute changed by a script");
  // A sentence a script builds piece by piece becomes its block once it is whole.
  const slow = doc.createElement("p");
  later.append(slow);
  slow.append("Read the ");
  await settle();
  const link = doc.createElement("a");
  link.textContent = "league table";
  slow.append(link);
  await settle();
  slow.append(" today.");
  await settle();
  t.equal(slow.textContent, "今天就看积分榜。");
}));

testAsync("[language] the choice in the address is remembered and wins over the remembered one", (t) => withPages(async () => {
  await open("fixture.html?lang=zh");
  t.equal(localStorage.getItem(KEY), "zh", "asking for Chinese is remembered");
  const remembered = await open("fixture.html");
  t.equal(remembered.doc.documentElement.dataset.lang, "zh", "the next page follows the remembered choice");
  t.equal(remembered.text("plain"), "新闻");
  const english = await open("fixture.html?lang=en");
  t.equal(english.doc.documentElement.dataset.lang, "en", "the address wins");
  t.equal(localStorage.getItem(KEY), "en");
  const unknown = await open("fixture.html?lang=xx");
  t.equal(unknown.doc.documentElement.dataset.lang, "en", "an unknown language in the address is ignored");
  t.equal(localStorage.getItem(KEY), "en");
}));

testAsync("[language] with no choice made, the browser's first language decides, and nothing is remembered", (t) => withPages(async () => {
  for (const [browser, wanted] of [["zh-CN", "zh"], ["zh-TW", "zh"], ["zh", "zh"], ["en-US", "en"], ["fr-FR", "en"]]) {
    const { doc } = await open(`fixture.html?browser=${browser}`);
    t.equal(doc.documentElement.dataset.lang, wanted, browser);
  }
  t.equal(localStorage.getItem(KEY), null);
  localStorage.setItem(KEY, "en");
  const { doc } = await open("fixture.html?browser=zh-CN");
  t.equal(doc.documentElement.dataset.lang, "en", "a remembered choice wins over the browser");
}));

testAsync("[language] the switch is a link to the same page in the other language", (t) => withPages(async () => {
  const chinese = await open("fixture.html?lang=zh&poster=1#news");
  const toEnglish = chinese.doc.querySelector(".site-nav [data-lang-switch]");
  t.equal(toEnglish.textContent, "English");
  t.equal(toEnglish.getAttribute("lang"), "en");
  t.equal(toEnglish.getAttribute("aria-label"), "Switch to English");
  const address = new URL(toEnglish.href);
  t.equal(address.pathname.split("/").pop(), "fixture.html");
  t.equal(address.searchParams.get("lang"), "en");
  t.equal(address.searchParams.get("poster"), "1", "the rest of the address is kept");
  t.equal(address.hash, "#news");
  const nav = chinese.doc.querySelector(".site-nav");
  t.equal(nav.lastElementChild.className, "button", "the menu's button stays last");
  t.equal(nav.lastElementChild.previousElementSibling, toEnglish);
  // Where the menu folds away, the same link also stands beside the menu button; the frame is narrow.
  const beside = chinese.doc.querySelector("[data-menu-toggle]").previousElementSibling;
  t.equal(beside.getAttribute("data-lang-switch"), "en");
  t.equal(beside.href, toEnglish.href);
  t.equal(beside.textContent, "English");
  t.equal(chinese.doc.querySelectorAll("[data-lang-switch]").length, 2);
  t.equal(chinese.win.getComputedStyle(beside).display, "inline-flex", "beside the menu button on a narrow screen");
  t.equal(chinese.win.getComputedStyle(toEnglish).display, "none", "and not in the folded menu");
  chinese.frame.style.width = "1200px";
  t.equal(chinese.win.getComputedStyle(beside).display, "none", "on a wide screen it is in the menu only");
  t.assert(chinese.win.getComputedStyle(toEnglish).display !== "none", "shown in the menu on a wide screen");
  const english = await open("fixture.html?lang=en");
  const toChinese = english.doc.querySelector(".site-nav [data-lang-switch]");
  t.equal(toChinese.textContent, "中文");
  t.equal(toChinese.getAttribute("lang"), "zh-Hans");
  t.equal(new URL(toChinese.href).searchParams.get("lang"), "zh");
}));

testAsync("[language] a page whose menu is drawn by a script says where the switch goes, and gets it back when the menu is drawn again", (t) => withPages(async () => {
  for (const [language, label, other] of [["zh", "English", "en"], ["en", "中文", "zh"]]) {
    const { doc, win } = await open(`fixture-placed.html?lang=${language}`);
    const links = () => [...doc.querySelectorAll("#menu li")].map((item) => item.textContent).join("|");
    t.equal(links(), language === "zh" ? `新闻|加入|${label}` : `News|Join|${label}`, "the switch is the menu's last item");
    const first = doc.querySelector("#menu [data-lang-switch]");
    t.equal(first.getAttribute("data-lang-switch"), other);
    t.equal(new URL(first.href).searchParams.get("lang"), other);
    t.equal(first.parentNode.className, "lang-switch-item");
    win.drawMenu(["News", "Join", "Sam Example"]);
    await settle();
    t.equal(links(), language === "zh" ? `新闻|加入|Sam Example|${label}` : `News|Join|Sam Example|${label}`, "after the menu is drawn again");
    t.assert(doc.querySelector("#menu [data-lang-switch]") !== first, "a new link, in the new menu");
    t.equal(doc.querySelectorAll("[data-lang-switch]").length, 1, "and only there");
  }
}));

testAsync("[language] a page without a menu gets the switch in a corner", (t) => withPages(async () => {
  const { doc, win, text } = await open("fixture-plain.html?lang=zh");
  const link = doc.querySelector("[data-lang-switch]");
  t.equal(link.textContent, "English");
  t.equal(link.parentNode, doc.body);
  t.equal(win.getComputedStyle(link).position, "fixed");
  t.equal(text("plain"), "新闻");
}));

testAsync("[language] the page is shown once the first pass is done", (t) => withPages(async () => {
  const { doc, win } = await open("fixture.html?lang=zh");
  t.equal(doc.documentElement.classList.contains("lang-pending"), false);
  t.equal(win.getComputedStyle(doc.body).visibility, "visible");
  doc.documentElement.classList.add("lang-pending");
  t.equal(win.getComputedStyle(doc.body).visibility, "hidden", "lang.css hides the page while it is pending");
}));

testAsync("[language] without a dictionary the page stays as written and offers no switch", (t) => withPages(async () => {
  const { doc, win, text } = await open("fixture-none.html?lang=zh");
  t.equal(doc.documentElement.dataset.lang, "en");
  t.equal(text("plain"), "News");
  t.equal(doc.querySelector("[data-lang-switch]"), null);
  t.equal(doc.documentElement.classList.contains("lang-pending"), false);
  t.equal(win.CalBlueLang.current(), "en");
}));

// The site's own pages, with the real script and the real dictionary. A page's markup is put into
// an empty page that loads both, without its scripts, styles and pictures, so nothing is requested.
async function realPage(name) {
  const source = (await (await fetch(`../../${name}`)).text()).replace(GENERATED, "");
  const parsed = new DOMParser().parseFromString(source, "text/html");
  parsed.querySelectorAll("script, style, link").forEach((node) => node.remove());
  parsed.querySelectorAll("img, source").forEach((node) => { node.removeAttribute("src"); node.removeAttribute("srcset"); });
  const page = await open("fixture-real.html?lang=zh");
  page.doc.title = parsed.title;
  page.doc.body.append(...[...parsed.body.childNodes].map((node) => page.doc.importNode(node, true)));
  await settle();
  return page;
}

// What the site's scripts and the deploy workflow draw: results, dates, times, counts. The samples
// are strings those scripts produce (i18n/tests/samples.json); names of clubs, fields and people in
// them stay as written.
testAsync("[language] what the site's scripts draw is in Chinese: dates, times, fixtures, news cards, counts", (t) => withPages(async () => {
  const samples = await (await fetch("samples.json")).json();
  const { doc } = await open("fixture-real.html?lang=zh");
  const line = (english) => { const p = doc.createElement("p"); p.textContent = english; doc.body.append(p); return p; };
  const stripVenue = doc.createElement("span");
  stripVenue.setAttribute("data-strip-venue", "");
  stripVenue.textContent = "Fair Oaks Park Field 3";
  doc.body.append(stripVenue);
  const texts = samples.text.map(([english, chinese]) => [english, chinese, line(english)]);
  const unchanged = samples.unchanged.map((english) => [english, line(english)]);
  const attributes = samples.attributes.map(([english, chinese]) => {
    const p = line(""); p.setAttribute("aria-label", english); return [english, chinese, p];
  });
  await settle();
  t.equal(stripVenue.textContent, "Fair Oaks Park 3 号场");
  for (const [english, chinese, p] of texts) t.equal(p.textContent, chinese, english);
  for (const [english, p] of unchanged) t.equal(p.textContent, english, `stays as written: ${english}`);
  for (const [english, chinese, p] of attributes) t.equal(p.getAttribute("aria-label"), chinese, english);
  t.assert(texts.length >= 50 && attributes.length >= 8, "the samples were read");
}));

// The members app has its own dictionary (i18n/zh-app.js). What its screens can show is held to
// it by the last test of the app's own test page (app/tests/zh.guard.js); here, sentences with a
// name, a number or a date in them are held to the exact Chinese.
testAsync("[language] the members app's text is in Chinese: sign-up, waitlist, teams, dates and times", (t) => withPages(async () => {
  const samples = await (await fetch("app-samples.json")).json();
  const { doc, win } = await open("fixture-app.html?lang=zh");
  for (const [english, chinese] of samples.text) t.equal(win.CalBlueLang.t(english), chinese, english);
  for (const english of samples.unchanged) t.equal(win.CalBlueLang.t(english), english, `stays as written: ${english}`);
  t.assert(samples.text.length >= 80, "the samples were read");
  // A sentence around a link is translated as a whole, on the page.
  const sentence = doc.createElement("p");
  sentence.append("To sign up with your account, first add your player profile in ");
  const link = doc.createElement("a"); link.href = "#/identity"; link.textContent = "My identity";
  sentence.append(link, ".");
  const list = doc.createElement("p"); list.textContent = "7:00 PM PDT · Fair Oaks Park Field 2";
  doc.body.append(sentence, list);
  await settle();
  t.equal(sentence.textContent, "要用账号报名，请先到我的资料添加球员资料。");
  t.equal(sentence.querySelector("a").getAttribute("href"), "#/identity");
  t.equal(list.textContent, "下午 7:00 PDT · Fair Oaks Park Field 2", "a time and a field");
  t.equal(doc.querySelectorAll("[data-lang-switch]").length, 1, "the page offers the way back to English");
}));

// Exercise the actual header and its scripts together. No photos, fonts or live feeds.
testAsync("[language] the public menu separates sign-up and contact, with one disclosure open at a time", (t) => withPages(async () => {
  const source = await (await fetch("../../index.html")).text();
  const header = source.match(/<header\b[\s\S]*?<\/header>/)[0].replace(/<img\b[^>]*>/g, "");
  const markup = `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <script src="../zh.js"></script><script src="../lang.js"></script>
    <script defer src="../../script.js"></script></head><body>${header}<main></main></body></html>`;
  localStorage.setItem(KEY, "zh");
  const { doc, win } = await open("phone menu", { markup, width: 390 });
  const toggle = doc.querySelector("[data-menu-toggle]");
  const nav = doc.querySelector("[data-nav]");
  const escape = () => doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape" }));
  t.assert(nav.inert, "the closed menu is not tabbable");
  toggle.click();
  await settle();
  t.equal(toggle.getAttribute("aria-label"), "关闭导航菜单");
  t.assert(!nav.inert && doc.querySelector("main").inert);
  t.equal(nav.querySelector('a[href="app/#/sessions"]').textContent, "活动报名");
  t.equal(nav.querySelector('a[href="#join"]').textContent, "联系入队");
  t.equal(nav.querySelector('a[href="app/#/sign-in"]').textContent, "登录或注册");
  const buttons = [...nav.querySelectorAll("button[aria-controls]")];
  t.equal(buttons.length, 3);
  const panel = button => doc.getElementById(button.getAttribute("aria-controls"));
  t.assert(buttons.every(button => panel(button).hidden));
  buttons[0].click();
  t.assert(!panel(buttons[0]).hidden);
  buttons[1].click();
  t.assert(panel(buttons[0]).hidden && !panel(buttons[1]).hidden);
  t.equal(panel(buttons[1]).querySelector('a[href="gallery.html#nccsf-fall-2026"]').textContent, "NCCSF 秋季联赛");
  escape();
  t.assert(panel(buttons[1]).hidden && doc.activeElement === buttons[1]);
  escape();
  t.assert(nav.inert && !doc.querySelector("main").inert && doc.activeElement === toggle);

  const desktop = await open("desktop menu", { markup, width: 1280 });
  const wide = desktop.doc.querySelector("[data-nav]");
  t.assert(!wide.inert);
  t.equal(wide.querySelector(".lang-switch-menu").textContent, "English");
  t.equal(wide.querySelector('a[href="app/#/sign-in"]').textContent, "登录");
  t.equal(wide.lastElementChild.getAttribute("href"), "app/#/sessions");
  t.equal(wide.querySelectorAll('a[href="players.html"]').length, 1);
}));

// The home page as committed, with the match center and poster the deploy workflow last drew into
// it. Names of clubs and fields stay; the words around them must not.
testAsync("[language] the home page's match center and poster, as last drawn by the deploy, read in Chinese", (t) => withPages(async () => {
  const source = await (await fetch("../../index.html")).text();
  const parsed = new DOMParser().parseFromString(source, "text/html");
  parsed.querySelectorAll("script, style, link").forEach((node) => node.remove());
  parsed.querySelectorAll("img, source").forEach((node) => { node.removeAttribute("src"); node.removeAttribute("srcset"); });
  const page = await open("fixture-real.html?lang=zh");
  for (const selector of ["[data-match-strip]", "#matchday", "#schedule"]) page.doc.body.append(page.doc.importNode(parsed.querySelector(selector), true));
  // Also exercise an upcoming row when the committed snapshot is between seasons.
  const list = page.doc.querySelector("[data-fixture-list]");
  if (!list.children.length) list.innerHTML = '<li><time>Nov 15</time><a><strong>Away vs Deep Shoreline</strong></a></li>';
  await settle();
  const strip = page.doc.querySelector("[data-match-strip]");
  const labels = { next: "下场比赛", result: "最近赛果", pending: "赛程待定" };
  t.equal(strip.querySelector("[data-strip-label]").textContent, labels[strip.dataset.matchStrip]);
  const words = /\b(home|away|view|schedule|days?|league|upcoming|deck|kickoff|venue|date|poster|match|crest|open|tomorrow|official|checked)\b/i;
  t.equal(leftEnglish(page.doc, page.win).filter((text) => words.test(text)).join(" | "), "");
  t.equal(page.doc.querySelector("#matchday h2").innerHTML, "比赛日<br>海报。");
  t.equal(page.doc.querySelector("[data-fixture-list] li a strong").textContent.startsWith("客场 vs ")
    || page.doc.querySelector("[data-fixture-list] li a strong").textContent.startsWith("主场 vs "), true,
    page.doc.querySelector("[data-fixture-list] li a strong").textContent);
  t.assert(/^\d{1,2}月\d{1,2}日$/.test(page.doc.querySelector("[data-fixture-list] li time").textContent),
    page.doc.querySelector("[data-fixture-list] li time").textContent);
}));

for (const name of REAL_PAGES) {
  testAsync(`[language] ${name} in Chinese: no English is left but the names the dictionary keeps`, (t) => withPages(async () => {
    const { doc, win } = await realPage(name);
    t.equal(leftEnglish(doc, win).join(" | "), "");
    t.assert(/[\u3400-\u9fff]/.test(doc.title), `the title is in Chinese: ${doc.title}`);
  }));
}

testAsync("[language] the home page in Chinese: menu, sentences with links and headings read as written in the dictionary", (t) => withPages(async () => {
  const { doc } = await realPage("index.html");
  const menu = [...doc.querySelectorAll(".site-nav > a")].map((link) => link.textContent).join("|");
  t.equal(menu, "新闻|俱乐部|球队|球员|相册|赛事|联系我们|加入 CalBlue|登录");
  t.equal(doc.querySelector(".hero-pitch").textContent, "扎根湾区的华人足球俱乐部");
  t.equal(doc.querySelector(".hero-copy").textContent, "从每周训练、野球，到联赛和杯赛。");
  const find = doc.querySelector('.hero-actions a[href="app/#/sessions"]');
  t.equal(find.firstChild.textContent.trim(), "活动报名");
  t.equal(find.querySelector('[aria-hidden="true"]').textContent, "→");
  t.equal(doc.querySelector('.hero-actions a[href="#join"]').textContent, "联系入队");
  t.equal(squash(doc.querySelector("#club .club-claim").textContent), "CalBlue FC 是首支代表美国华人征战美国足协（USSF）半职业联赛 ↗的社区足球俱乐部。");
  t.equal(doc.querySelector(".club-claim a").getAttribute("href"), "https://pacific.swplsoccer.com/teams");
  t.equal(doc.querySelector("#news h2").textContent, "最新动态");
  t.equal(doc.querySelector("#values h3").textContent, "拼搏");
  t.equal([...doc.querySelectorAll(".footer-links > div > span")].map((label) => label.textContent).join("|"), "导航|联系|关注我们");
  t.equal(squash(doc.querySelector(".schedule-source").textContent).startsWith("赛程数据来自 CalBlue 的 SWPL 官方主页 ↗ 和 2026 NCCSF 秋季联赛官方赛程 ↗。"), true,
    squash(doc.querySelector(".schedule-source").textContent));
  t.equal(doc.querySelector(".brand span").textContent, "CALBLUE", "the wordmark stays");
}));

testAsync("[language] Join and Contact share one captain card and still offer email", (t) => withPages(async () => {
  const { doc } = await realPage("index.html");
  const card = doc.querySelector("#join .captain-card");
  t.equal(doc.querySelectorAll(".captain-card").length, 1);
  t.equal(card.open, false);
  t.equal(squash(card.querySelector("summary").textContent), "现任队长的微信");
  const shortcut = doc.querySelector('#contact a[href="#captain-wechat"]');
  t.equal(shortcut.textContent, "现任队长的微信");
  t.equal(doc.querySelector(shortcut.hash), card.querySelector("#captain-wechat"));
  card.querySelector("summary").click();
  t.equal(card.open, true);
  t.equal(card.querySelector("img").alt, "CalBlue 现任队长的微信二维码");
  t.equal(card.querySelector("a").getAttribute("href"), "assets/captain-contact.png");
  t.equal(squash(card.querySelector("a").textContent), "打开原图");
  t.assert(card.querySelector("p").textContent.includes("长按图片"));
  t.assert(doc.querySelector('#join a[href^="mailto:"]').textContent.includes("给球队发邮件"));
  t.assert(doc.querySelector('#contact a[href^="mailto:"]'));
}));

// Real markup and scripts, but a local image, deterministic clock and no calls to the gallery.
async function heroPage({ reduced = false, width = 390 } = {}) {
  const source = await (await fetch("../../index.html")).text();
  const hero = source.match(/<section class="hero"[\s\S]*?<\/section>/)[0];
  const urls = [...hero.matchAll(/(?:data-)?src="([^"]+)"/g)].map(m => m[1]);
  const local = hero.replace(/(?:https:\/\/)[^"]+\.jpg/g, "../../assets/calblue-logo-web.jpg");
  const markup = `<!doctype html><html lang="en"><head>
    <link rel="stylesheet" href="../../hero-photos.css">
    <script src="../zh.js"></script><script src="../lang.js"></script>
    <script>
      const clock = new Map(), set = window.setTimeout, clear = window.clearTimeout;
      window.clock = clock;
      window.setTimeout = (fn,ms,...args) => {
        if (ms !== 7000) return set(fn,ms,...args);
        const token = {}; clock.set(token,fn); return token;
      };
      window.clearTimeout = id => clock.delete(id) || clear(id);
      const media = window.matchMedia.bind(window);
      window.matchMedia = query => query.includes('prefers-reduced-motion')
        ? { matches: ${reduced}, addEventListener() {} } : media(query);
      window.IntersectionObserver = class { constructor(cb) { window.inView = on => cb([{isIntersecting:on}]); } observe() {} };
      HTMLImageElement.prototype.decode = () => Promise.resolve();
    </script><script defer src="../../hero-photos.js"></script></head><body>${local}</body></html>`;
  const page = await open("club photos", { markup, width });
  const { doc, win } = page;
  return { ...page, urls, frame: doc.querySelector('[data-hero-photos]'),
    photos: [...doc.querySelectorAll('[data-hero-photos] img')], toggle: doc.querySelector('[data-rotate]'),
    counter: () => doc.querySelector('.hero-position').textContent,
    tick: async () => { const [task] = win.clock.values(); task(); await settle(); } };
}

testAsync("[language] six photos, only one eager image, rotation pauses offscreen and after manual choice", (t) => withPages(async () => {
  localStorage.setItem(KEY, "zh");
  const { doc, win, frame, photos, urls, toggle, counter, tick } = await heroPage();
  t.equal(new Set(urls).size, 6);
  t.equal(new Set(urls.map(url => url.split('/thumb/')[0])).size, 5);
  t.assert(urls[1].endsWith('/tiger/thumb/075.jpg') && urls[3].endsWith('/tiger/thumb/089.jpg'),
    'the NCCSF final contributes the old huddle and full-squad trophy photo');
  t.assert(urls[2].endsWith('/swpl-sf-glens/thumb/026.jpg') && urls[4].endsWith('/upsl-athletico/thumb/030.jpg'),
    'both season-opening lineups are included');
  t.equal(photos.filter(img => img.hasAttribute('src')).length, 1);
  t.equal(toggle.getAttribute('aria-label'), '暂停轮播');
  t.equal(frame.querySelector('[data-next]').getAttribute('aria-label'), '下一张');
  t.equal(counter(), '01 / 06');
  t.equal(win.clock.size, 1);
  const top = doc.querySelector('.hero-register').getBoundingClientRect().top;
  win.inView(false);
  t.equal(win.clock.size, 0);
  win.inView(true);
  await tick();
  t.equal(counter(), '02 / 06');
  t.equal(photos[1].alt, 'CalBlue 球员赛前围成一圈');
  t.equal(doc.querySelector('.hero-register').getBoundingClientRect().top, top);
  t.equal(frame.querySelector('.hero-credit').textContent, photos[1].dataset.credit);
  frame.querySelector('[data-previous]').click();
  await settle();
  t.equal(counter(), '01 / 06');
  t.equal(win.clock.size, 0);
  t.equal(toggle.getAttribute('aria-label'), '播放轮播');
  t.assert(frame.querySelector('.hero-credit').textContent.includes('PHOTO HA'));
  toggle.click();
  t.equal(win.clock.size, 1);
  toggle.click();
  t.equal(win.clock.size, 0);
}));

testAsync("[language] reduced motion, keyboard wrap, horizontal swipes and failed images", (t) => withPages(async () => {
  localStorage.setItem(KEY, "en");
  const { win, frame, photos, toggle, counter } = await heroPage({ reduced: true, width: 320 });
  t.equal(win.clock.size, 0);
  t.equal(toggle.getAttribute('aria-label'), 'Play slideshow');
  toggle.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
  await settle();
  t.equal(counter(), '06 / 06');
  t.equal(photos.filter(img => !img.hidden).length, 1);
  const swipe = async (x, y) => {
    for (const [type, dx, dy] of [['pointerdown', 0, 0], ['pointerup', x, y]]) {
      frame.dispatchEvent(new win.PointerEvent(type, { pointerType: 'touch', isPrimary: true, pointerId: 4, clientX: 150 + dx, clientY: 80 + dy }));
    }
    await settle();
  };
  await swipe(-74, 90);
  t.equal(counter(), '06 / 06', 'leave vertical scrolling alone');
  await swipe(-74, 4);
  t.equal(counter(), '01 / 06');
  photos[1].decode = () => Promise.reject(new Error('missing photo'));
  frame.querySelector('[data-next]').click();
  await settle();
  t.equal(counter(), '03 / 06');
  t.equal(win.clock.size, 0);
  t.assert(!photos[2].hidden && photos[1].hidden);
  let complete;
  photos[3].decode = () => new Promise(resolve => { complete = resolve; });
  frame.querySelector('[data-next]').click();
  frame.querySelector('[data-previous]').click();
  complete();
  await settle();
  t.equal(counter(), '01 / 06', 'a stale download cannot replace the newer choice');
}));
