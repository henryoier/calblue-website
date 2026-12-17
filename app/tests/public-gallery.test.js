// The public gallery and the albums photographers add (gallery-albums.js), on the site's own
// pages. Each case opens a real page in a frame of its own and answers for the database itself:
// nothing is asked of the club's project. Invented albums; their photos are asked for at this
// server, where there are none.
import { testAsync } from "./runner.js";

const KEY = "calblue.lang";
const MEDIA = `${location.origin}/app/tests/no-such-media`;
const API = Object.freeze({ url: "https://database.example.invalid", key: "public-key-of-the-test" });
const frames = [];
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const words = (element) => (element ? element.textContent.replace(/\s+/g, " ").trim() : null);

// A page of the site in a frame. `answers` are what the database says to each call, by its name:
// a value, or a function of the call's parameters; "offline" fails the request, "refused" answers
// 500, and NOT_PUBLISHED answers as the database does for an album that is not published.
const NOT_PUBLISHED = Object.freeze({ refusal: { code: "P0001", details: null, hint: null, message: "gallery_not_found" } });
const NO_FOLDER = Object.freeze({ refusal: { code: "22023", details: null, hint: null, message: "gallery_invalid" } });
async function open(address, answers = {}) {
  const frame = document.createElement("iframe");
  frame.title = "public page";
  frame.style.cssText = "position:absolute;left:-9999px;top:0;width:420px;height:640px;border:0";
  const loaded = new Promise((resolve, reject) => {
    frame.addEventListener("load", resolve, { once: true });
    frame.addEventListener("error", () => reject(new Error(`could not load ${address}`)), { once: true });
  });
  frame.src = `../../${address}`;
  document.body.append(frame);
  frames.push(frame);
  await loaded;
  const win = frame.contentWindow;
  const calls = [];
  win.CALBLUE_MEDIA = Object.freeze({ baseUrl: MEDIA });
  win.fetch = async (url, options) => {
    const name = String(url).split("/rest/v1/rpc/")[1];
    calls.push({ url: String(url), name, method: options.method, headers: options.headers, parameters: JSON.parse(options.body) });
    const answer = typeof answers[name] === "function" ? answers[name](JSON.parse(options.body)) : answers[name];
    if (answer === "offline") throw new TypeError("Failed to fetch");
    if (answer === "refused" || answer === undefined) return { ok: false, status: 500, json: async () => ({ message: "no" }) };
    if (answer && answer.refusal) return { ok: false, status: 400, json: async () => answer.refusal };
    return { ok: true, status: 200, json: async () => answer };
  };
  return { win, doc: frame.contentDocument, calls, start: () => win.CalBlueAlbums.start(API) };
}
async function withPages(run) {
  localStorage.removeItem(KEY);
  try { await run(); } finally {
    while (frames.length) frames.pop().remove();
    localStorage.removeItem(KEY);
  }
}

// What the database gives everyone: an album of before, and albums photographers added.
const before = (slug, title, day, photos, cover) => ({ slug, title, competition: "2026 Kylin Cup", played_on: day, photos, cover, legacy: true, credit: null });
const added = (number, values = {}) => ({ slug: `2026-12-0${number}-invented-album-${number}`, title: `Invented Album ${number}`, competition: null,
  played_on: `2026-12-0${number}`, photos: 3, cover: 1, legacy: false, credit: null, ...values });
const THIRD = before("kylin-dallas-third", "CalBlue vs Dallas Dragon", "2026-09-06", 14, 5);
const FIRST = added(6, { competition: "Invented Cup", credit: "Pat Example, Sam Example", cover: 2 });
const SECOND = added(5, { photos: 1 });
const latest = (doc) => doc.querySelector("[data-gallery-latest]");
const cards = (doc) => [...doc.querySelectorAll("[data-gallery-latest] .album-card")];
const made = (doc) => [...doc.querySelectorAll("[data-gallery-added]")];   // the sections made for competitions the page has none for

testAsync("[public gallery] with only the albums of before, the gallery page is as it is written", (t) => withPages(async () => {
  const page = await open("gallery.html", { list_gallery_albums: [THIRD] });
  const written = page.doc.querySelector("main").innerHTML;
  const done = await page.start();
  t.equal(JSON.stringify(done), JSON.stringify({ page: "gallery", state: "shown", latest: 0, placed: 0, added: 0 }));
  t.equal(page.doc.querySelector("main").innerHTML, written, "nothing is added to the page");
  t.equal(page.doc.documentElement.dataset.galleryAlbums, "shown", "the page says that the database was read");
  t.equal(latest(page.doc), null);
  // What is asked, and as whom: the public function, with the key every visitor has.
  t.equal(page.calls.length, 1);
  const call = page.calls[0];
  t.equal(call.url, "https://database.example.invalid/rest/v1/rpc/list_gallery_albums");
  t.equal([call.method, JSON.stringify(call.parameters), call.headers.apikey, call.headers.Authorization, call.headers["Content-Type"]].join(" | "),
    "POST | {} | public-key-of-the-test | Bearer public-key-of-the-test | application/json");
}));

testAsync("[public gallery] a competition the page has no section for gets one; an album that names none stands under Latest albums", (t) => withPages(async () => {
  const page = await open("gallery.html", { list_gallery_albums: [FIRST, SECOND, THIRD] });
  const written = page.doc.querySelector("main").innerHTML;
  const sections = page.doc.querySelectorAll(".gallery-category").length;
  const done = await page.start();
  t.equal(JSON.stringify(done), JSON.stringify({ page: "gallery", state: "shown", latest: 1, placed: 1, added: 1 }));
  t.equal(page.doc.querySelectorAll(".gallery-category").length, sections + 2);
  t.equal([...page.doc.querySelectorAll(".gallery-category")].slice(0, 3).map((one) => one.id).join(" | "), "latest-albums | added-invented-cup | swpl-2026",
    "above the page's own sections");
  // The album that names no competition: under Latest albums.
  const section = latest(page.doc);
  t.equal([section.id, section.getAttribute("aria-labelledby"), words(section.querySelector("h3")), words(section.querySelector(".gallery-category-heading p"))].join(" | "),
    "latest-albums | latest-albums-heading | Latest albums | New");
  t.equal(page.doc.getElementById("latest-albums-heading"), section.querySelector("h3"));
  t.equal(words(section.querySelector(".gallery-category-meta span")), "1 album • 1 photo");
  const [second] = cards(page.doc);
  t.equal(cards(page.doc).length, 1);
  t.equal(words(second.querySelector(".album-card-copy > span")), "December 5, 2026");
  t.equal([...second.querySelectorAll(".album-card-meta > span")].map(words).join(" | "), "1 photo | Complete album →");
  // The album of a competition the page has no section for: in a section named after the competition.
  const [own] = made(page.doc);
  t.equal(made(page.doc).length, 1);
  t.equal([own.id, own.getAttribute("aria-labelledby"), own.dataset.galleryCompetitions, words(own.querySelector("h3")), words(own.querySelector(".gallery-category-heading p"))].join(" | "),
    "added-invented-cup | added-invented-cup-heading | Invented Cup | Invented Cup | Competition");
  t.equal(page.doc.getElementById("added-invented-cup-heading"), own.querySelector("h3"));
  t.equal(words(own.querySelector(".gallery-category-meta span")), "1 match album • 3 photos");
  // The page's own menu of sections leads to both, first.
  const links = [...page.doc.querySelectorAll(".gallery-category-nav a")].slice(0, 3);
  t.equal(links.map((link) => [link.getAttribute("href"), words(link.querySelector("span")), words(link.querySelector("strong"))].join(" / ")).join(" | "),
    "#latest-albums / New / Latest albums | #added-invented-cup / Competition / Invented Cup | #swpl-2026 / League / 2026 SWPL Pacific Premier League");
  // The card, as the page's own cards are written.
  const first = own.querySelector(".album-card");
  t.equal(own.querySelectorAll(".album-card").length, 1);
  t.equal(first.tagName + "." + first.className, "A.album-card");
  t.equal(first.getAttribute("href"), "gallery-album.html?album=2026-12-06-invented-album-6");
  const image = first.querySelector("img");
  t.equal([image.getAttribute("src"), image.getAttribute("alt"), image.getAttribute("loading")].join(" | "),
    `${MEDIA}/gallery/2026-12-06-invented-album-6/thumb/002.jpg | Invented Album 6 | lazy`, "the chosen cover, as the small copy");
  t.equal(words(first.querySelector(".album-card-copy > span")), "December 6, 2026", "the section says which competition: the card does not say it again");
  t.equal(words(first.querySelector("h3")), "Invented Album 6");
  t.equal(first.querySelector("h3").getAttribute("translate"), "no", "a title is as it was typed");
  t.equal([...first.querySelectorAll(".album-card-meta > span")].map(words).join(" | "), "3 photos | Photos by Pat Example, Sam Example");
  t.equal(first.querySelector('.album-card-credit [translate="no"]').textContent, "Pat Example, Sam Example", "the names are the people's own");
  // Drawn again, each section, each link and each album is there once.
  await page.start();
  t.equal([page.doc.querySelectorAll("[data-gallery-latest]").length, made(page.doc).length, page.doc.querySelectorAll("[data-gallery-latest-link]").length,
    page.doc.querySelectorAll("[data-gallery-added-link]").length, page.doc.querySelectorAll(".album-card[data-album-slug]").length].join(","), "1,1,1,1,2");
  // One more album of that competition, typed with other capitals and spacing, and one of another competition:
  // one section a competition, the competition of the latest album first.
  const more = [added(7, { competition: "Other Cup" }), FIRST, added(4, { competition: " invented   CUP ", photos: 10 }), SECOND, THIRD];
  page.win.fetch = async () => ({ ok: true, json: async () => more });
  t.equal(JSON.stringify(await page.start()), JSON.stringify({ page: "gallery", state: "shown", latest: 1, placed: 3, added: 2 }));
  t.equal(made(page.doc).map((one) => `${one.id}: ${words(one.querySelector("h3"))}: ${words(one.querySelector(".gallery-category-meta span"))}: `
    + [...one.querySelectorAll(".album-card h3")].map(words).join(", ")).join(" | "),
    "added-other-cup: Other Cup: 1 match album • 3 photos: Invented Album 7 | added-invented-cup: Invented Cup: 2 match albums • 13 photos: Invented Album 6, Invented Album 4");
  t.equal([...page.doc.querySelectorAll(".gallery-category")].slice(0, 4).map((one) => one.id).join(" | "), "latest-albums | added-other-cup | added-invented-cup | swpl-2026");
  t.equal([...page.doc.querySelectorAll(".gallery-category-nav a")].slice(0, 4).map((link) => link.getAttribute("href")).join(" | "),
    "#latest-albums | #added-other-cup | #added-invented-cup | #swpl-2026");
  // One album is left, which names no competition: the sections that were made are gone. Then none: the page is as it is written.
  page.win.fetch = async () => ({ ok: true, json: async () => [SECOND, THIRD] });
  await page.start();
  t.equal([made(page.doc).length, page.doc.querySelectorAll("[data-gallery-added-link]").length, cards(page.doc).map((card) => words(card.querySelector("h3"))).join(" | "),
    words(latest(page.doc).querySelector(".gallery-category-meta span"))].join(" / "), "0 / 0 / Invented Album 5 / 1 album • 1 photo");
  t.equal(page.doc.querySelectorAll("[data-gallery-latest]").length, 1, "one section, however often it is drawn");
  page.win.fetch = async () => ({ ok: true, json: async () => [THIRD] });
  await page.start();
  t.equal(latest(page.doc), null, "with no such album the section is gone");
  t.equal(page.doc.querySelector("[data-gallery-latest-link]"), null);
  t.equal(page.doc.querySelector("main").innerHTML, written, "and the page is as it is written again");
}));

testAsync("[public gallery] what a photographer typed is shown as text, and never as markup", (t) => withPages(async () => {
  const typed = '<img src=x onerror="window.__typed = 1">';
  const page = await open("gallery.html", { list_gallery_albums: [added(6, { title: typed, competition: "<b>Cup</b>", credit: "<i>Pat</i>" }), added(5, { title: typed, credit: "<i>Sam</i>" })] });
  await page.start();
  // The first album's competition is one the page has no section for: the section is named after it, as text.
  const [section] = made(page.doc);
  const link = page.doc.querySelector("[data-gallery-added-link]");
  t.equal([section.id, section.querySelector("h3").textContent, section.dataset.galleryCompetitions, link.getAttribute("href"), link.querySelector("strong").textContent].join(" | "),
    "added-b-cup-b | <b>Cup</b> | <b>Cup</b> | #added-b-cup-b | <b>Cup</b>");
  // Its card, and the card of the album under Latest albums.
  for (const [card, credit, where] of [[section.querySelector(".album-card"), "<i>Pat</i>", section], [cards(page.doc)[0], "<i>Sam</i>", latest(page.doc)]]) {
    t.equal(card.querySelector("h3").textContent, typed);
    t.equal([where.querySelectorAll("img").length, where.querySelectorAll("b, i").length, card.querySelectorAll("h3 *").length].join(","), "1,0,0",
      "the cover is the section's one picture, and no element was made of what was typed");
    t.equal(card.querySelector('.album-card-credit [translate="no"]').textContent, credit);
    t.equal(card.querySelector("img").getAttribute("alt"), typed);
  }
  t.equal(link.querySelectorAll("b, i").length, 0);
  t.equal(words(section.querySelector(".album-card .album-card-copy > span")), "December 6, 2026");
  await tick();
  t.equal(page.win.__typed, undefined, "nothing of it ran");
}));

testAsync("[public gallery] an answer that is not the list of albums, or no answer, leaves the gallery page as it is written", (t) => withPages(async () => {
  const wrong = [
    ["no answer", "offline"], ["a refusal", "refused"], ["not a list", { albums: [] }], ["nothing", null],
    ["an album without a title", [{ ...FIRST, title: "" }]], ["a folder that is no folder", [{ ...FIRST, slug: "../other" }]],
    ["a folder with a capital", [{ ...FIRST, slug: "Invented" }]], ["a day that is no day", [{ ...FIRST, played_on: "2026-02-30" }]],
    ["photos that are no number", [{ ...FIRST, photos: "3" }]], ["no photo", [{ ...FIRST, photos: 0 }]], ["no cover", [{ ...FIRST, cover: null }]],
    ["a cover that is no number", [{ ...FIRST, cover: 1.5 }]], ["a credit that is no text", [{ ...FIRST, credit: 7 }]],
    ["a word on legacy that is no yes or no", [{ ...FIRST, legacy: "no" }]], ["an album twice", [FIRST, FIRST]],
    ["a title with a line break", [{ ...FIRST, title: "Invented\nAlbum" }]], ["a title of 121 characters", [{ ...FIRST, title: "x".repeat(121) }]],
  ];
  const page = await open("gallery.html");
  const written = page.doc.querySelector("main").innerHTML;
  for (const [label, answer] of wrong) {
    page.win.fetch = answer === "offline" ? async () => { throw new TypeError("Failed to fetch"); }
      : answer === "refused" ? async () => ({ ok: false, status: 500, json: async () => ({}) }) : async () => ({ ok: true, json: async () => answer });
    const done = await page.start();
    t.equal(JSON.stringify(done), JSON.stringify({ page: "gallery", state: "failed" }), label);
    t.equal(page.doc.querySelector("main").innerHTML === written, true, label);
  }
  // An answer that is not JSON at all.
  page.win.fetch = async () => ({ ok: true, json: async () => { throw new SyntaxError("not JSON"); } });
  t.equal((await page.start()).state, "failed");
  // Without the database's address, its key or the photos' address, nothing is asked.
  let asked = 0;
  page.win.fetch = async () => { asked += 1; return { ok: true, json: async () => [FIRST] }; };
  for (const api of [null, {}, { url: "database.example.invalid", key: "k" }, { url: API.url, key: "" }]) {
    t.equal((await page.win.CalBlueAlbums.start(api)).state, "failed");
  }
  page.win.CALBLUE_MEDIA = Object.freeze({});
  t.equal((await page.start()).state, "failed", "no address for the photos");
  t.equal(asked, 0);
  t.equal(latest(page.doc), null);
}));

// The league's albums of before, as the database lists them: the page's own cards lead to "gallery-<slug>.html".
const LEAGUE_BEFORE = [["abronzino-south-san-francisco-ac", "2026-11-22", 126], ["swpl-legends-sc", "2026-11-14", 159], ["swpl-south-san-francisco-ac", "2026-11-08", 301],
  ["swpl-albion-sc-silicon-valley", "2026-10-03", 301], ["swpl-bay-area-united", "2026-09-19", 341], ["swpl-sf-glens", "2026-09-13", 99], ["nccsf-hunters", "2026-11-08", 69]]
  .map(([slug, day, photos]) => ({ ...before(slug, `Invented ${slug}`, day, photos, 1), competition: "2026 Invented League" }));
const LEAGUE = added(6, { slug: "2026-12-06-calblue-vs-invented-rovers", title: "CalBlue vs Invented Rovers", competition: "2026 SWPL Pacific Premier League", photos: 198, cover: 87 });
const CUP = added(4, { slug: "2026-11-18-calblue-vs-invented-athletic", title: "CalBlue vs Invented Athletic", competition: "abronzino  cup Semifinal", played_on: "2026-11-18", photos: 12 });
const FALL = added(5, { slug: "2026-12-05-calblue-vs-invented-town", title: "CalBlue vs Invented Town", competition: "2026 NCCSF Fall League", photos: 173, cover: 49 });
const held = (doc, id) => [...doc.querySelectorAll(`#${id} .album-card`)].map((card) => card.getAttribute("href"));
const says = (doc, id) => words(doc.querySelector(`#${id} .gallery-category-meta span`));

testAsync("[public gallery] an album stands in the section of its competition, by its day, and the section counts it", (t) => withPages(async () => {
  const page = await open("gallery.html", { list_gallery_albums: [LEAGUE, FALL, CUP, ...LEAGUE_BEFORE, THIRD] });
  const written = page.doc.querySelector("main").innerHTML;
  t.equal([says(page.doc, "swpl-2026"), says(page.doc, "nccsf-fall-2026")].join(" | "), "6 match albums • 1,327 photos | 1 match album • 69 photos");
  const done = await page.start();
  t.equal(JSON.stringify(done), JSON.stringify({ page: "gallery", state: "shown", latest: 0, placed: 3, added: 0 }));
  t.equal([latest(page.doc), made(page.doc).length].join(","), ",0", "no other section for them");
  t.equal(page.doc.querySelector("[data-gallery-latest-link]"), null);
  // The league: the game of December first; the cup's game of November 18 between the albums of November 22 and 14.
  t.equal(held(page.doc, "swpl-2026").join(" | "), ["gallery-album.html?album=2026-12-06-calblue-vs-invented-rovers", "gallery-abronzino-south-san-francisco-ac.html",
    "gallery-album.html?album=2026-11-18-calblue-vs-invented-athletic", "gallery-swpl-legends-sc.html", "gallery-swpl-south-san-francisco-ac.html",
    "gallery-swpl-albion-sc-silicon-valley.html", "gallery-swpl-bay-area-united.html", "gallery-swpl-sf-glens.html"].join(" | "));
  t.equal(says(page.doc, "swpl-2026"), "8 match albums • 1,537 photos");
  t.equal(held(page.doc, "nccsf-fall-2026").join(" | "), "gallery-album.html?album=2026-12-05-calblue-vs-invented-town | gallery-nccsf-hunters.html");
  t.equal(says(page.doc, "nccsf-fall-2026"), "2 match albums • 242 photos");
  t.equal(says(page.doc, "kylin-cup-2026"), "4 match albums • 127 photos", "a section with no such album is as it is written");
  // The card is the one every album a photographer added gets.
  const card = page.doc.querySelector('#swpl-2026 .album-card[data-album-slug="2026-12-06-calblue-vs-invented-rovers"]');
  t.equal(card.querySelector("img").getAttribute("src"), `${MEDIA}/gallery/2026-12-06-calblue-vs-invented-rovers/thumb/087.jpg`);
  // The section is named after the league: a card in it does not say so again. The cup's game, in the same section, names its cup.
  t.equal(words(card.querySelector(".album-card-copy > span")), "December 6, 2026");
  t.equal(words(page.doc.querySelector('#swpl-2026 .album-card[data-album-slug="2026-11-18-calblue-vs-invented-athletic"] .album-card-copy > span')),
    "November 18, 2026 • abronzino cup Semifinal");
  t.equal(words(page.doc.querySelector("#nccsf-fall-2026 .album-card[data-album-slug] .album-card-copy > span")), "December 5, 2026");
  t.equal([words(card.querySelector("h3")), words(card.querySelector(".album-card-meta span"))].join(" | "), "CalBlue vs Invented Rovers | 198 photos");
  // A page that the deploy built for an album is where its card leads, also after the cards are drawn again.
  card.setAttribute("href", "gallery-2026-12-06-calblue-vs-invented-rovers.html");
  await page.start();
  t.equal(held(page.doc, "swpl-2026")[0], "gallery-2026-12-06-calblue-vs-invented-rovers.html");
  t.equal(page.doc.querySelectorAll("#swpl-2026 .album-card").length, 8, "drawn again, each album stands once");
  // Asked again, the page shows what the database says then: the cup's album alone, then none.
  page.win.fetch = async () => ({ ok: true, json: async () => [CUP, ...LEAGUE_BEFORE, THIRD] });
  t.equal(JSON.stringify(await page.start()), JSON.stringify({ page: "gallery", state: "shown", latest: 0, placed: 1, added: 0 }));
  t.equal([says(page.doc, "swpl-2026"), says(page.doc, "nccsf-fall-2026")].join(" | "), "7 match albums • 1,339 photos | 1 match album • 69 photos");
  t.equal(held(page.doc, "nccsf-fall-2026").join(" | "), "gallery-nccsf-hunters.html");
  page.win.fetch = async () => ({ ok: true, json: async () => [...LEAGUE_BEFORE, THIRD] });
  await page.start();
  t.equal(page.doc.querySelector("main").innerHTML, written, "with no such album the page is as it is written again");
}));

testAsync("[public gallery] albums in their league's section, in a section made for their competition and under Latest albums stand side by side; in Chinese the counts are in Chinese", (t) => withPages(async () => {
  // Without the albums of before in the answer, a card of the page's own counts as the oldest: the album stands first.
  const page = await open("gallery.html", { list_gallery_albums: [FIRST, FALL, SECOND, THIRD] });
  t.equal(JSON.stringify(await page.start()), JSON.stringify({ page: "gallery", state: "shown", latest: 1, placed: 2, added: 1 }));
  t.equal(cards(page.doc).map((card) => words(card.querySelector("h3"))).join(" | "), "Invented Album 5");
  t.equal(made(page.doc).map((one) => words(one.querySelector("h3"))).join(" | "), "Invented Cup");
  t.equal(held(page.doc, "nccsf-fall-2026").join(" | "), "gallery-album.html?album=2026-12-05-calblue-vs-invented-town | gallery-nccsf-hunters.html");
  t.equal(page.doc.querySelectorAll(".album-card[data-album-slug]").length, 3, "each album stands once on the page");
  // Which of the page's own sections holds a competition: the name, any capitals and spacing; a name that ends with * holds what begins so.
  const sections = [...page.doc.querySelectorAll(".gallery-category:not([data-gallery-latest]):not([data-gallery-added])")];
  const of = (competition) => { const section = page.win.CalBlueAlbums.sectionOf(sections, competition); return section ? section.id : "none"; };
  t.equal([of("2026 SWPL Pacific Premier League"), of(" 2026  swpl pacific premier LEAGUE "), of("Abronzino Cup Group Stage"), of("abronzino cup"), of("2026 NCCSF Fall League"),
    of("2026 NCCSF"), of("2026 Kylin Cup")].join(" | "), "swpl-2026 | swpl-2026 | swpl-2026 | swpl-2026 | nccsf-fall-2026 | nccsf-2026 | kylin-cup-2026");
  t.equal([of("2027 SWPL Pacific Premier League"), of("Invented Cup"), of("NCCSF Fall League"), of(""), of(null), of("*")].join(" | "), "none | none | none | none | none | none");
  // In Chinese the page's own counts are read as numbers, and what the script writes is put into Chinese.
  const chinese = await open("gallery.html?lang=zh", { list_gallery_albums: [LEAGUE, FALL, ...LEAGUE_BEFORE, THIRD] });
  await tick(); await tick();
  await chinese.start();
  await tick(); await tick();
  t.equal([says(chinese.doc, "swpl-2026"), says(chinese.doc, "nccsf-fall-2026")].join(" | "), "7 本比赛相册 • 1,525 张照片 | 2 本比赛相册 • 242 张照片");
  t.equal(words(chinese.doc.querySelector("#nccsf-fall-2026 .album-card .album-card-copy > span")), "2026年12月5日");
  t.equal(words(chinese.doc.querySelector("#nccsf-fall-2026 h3")), "2026 NCCSF 秋季联赛", "the section's heading says which league");
}));

const OPENED = { ...FIRST, photos: 3, numbers: [1, 2, 4] };

testAsync("[public gallery] the page of an album a photographer added: its title, who its photos are by, and its photos", (t) => withPages(async () => {
  const page = await open("gallery-album.html?album=2026-12-06-invented-album-6", { gallery_album: OPENED });
  const main = page.doc.querySelector("main");
  t.equal([main.dataset.albumState, words(page.doc.querySelector("[data-album-message]")), page.doc.querySelector("[data-album-message]").hidden].join(" | "),
    "loading | Loading the album… | false", "until the database answers");
  t.equal(page.doc.querySelector("[data-album-credit]").hidden, true);
  const done = await page.start();
  t.equal(JSON.stringify(done), JSON.stringify({ page: "album", state: "shown" }));
  t.equal(JSON.stringify(page.calls.map((call) => [call.name, call.parameters])), JSON.stringify([["gallery_album", { p_slug: "2026-12-06-invented-album-6" }]]));
  t.equal([main.dataset.albumState, main.dataset.albumPage].join(" | "), "shown | 2026-12-06-invented-album-6");
  t.equal(page.doc.querySelector("[data-album-message]").hidden, true);
  t.equal(words(page.doc.querySelector("[data-album-eyebrow]")), "Invented Cup • December 6, 2026");
  const title = page.doc.querySelector("h1");
  t.equal([title.textContent, title.getAttribute("translate")].join(" | "), "Invented Album 6 | no");
  t.equal(page.win.getComputedStyle(page.doc.querySelector(".gallery-heading")).display !== "none", true);
  const credit = page.doc.querySelector("[data-album-credit]");
  t.equal([credit.hidden, words(credit), credit.querySelector('[translate="no"]').textContent].join(" | "), "false | Photos by Pat Example, Sam Example | Pat Example, Sam Example");
  t.equal(words(page.doc.querySelector("[data-album-count]")), "3 photos.");
  t.equal(words(page.doc.querySelector("[data-album-note]")), "Invented Album 6 • December 6, 2026 • 3 photos");
  t.equal(page.doc.title, "Invented Album 6 | CalBlue");
  t.equal(page.doc.querySelector(".album-hero").style.backgroundImage, `url("${MEDIA}/gallery/2026-12-06-invented-album-6/full/002.jpg")`, "the cover, at full size");
  // The photos: the numbers the database holds, in order, counted 1 to 3 on the page.
  const photos = [...page.doc.querySelectorAll("[data-album-grid] .album-photo")];
  t.equal(photos.map((photo) => photo.dataset.galleryPhoto).join(","), "001,002,004");
  t.equal(photos.map((photo) => words(photo.querySelector("span"))).join(" | "), "1 / 3 | 2 / 3 | 3 / 3");
  const last = photos[2];
  t.equal([last.tagName, last.type, last.getAttribute("aria-label"), last.dataset.galleryAlbum, last.hasAttribute("data-gallery-item")].join(" | "),
    "BUTTON | button | Open photo 3 of 3 | 2026-12-06-invented-album-6 | true");
  t.equal(last.dataset.gallerySrc, `${MEDIA}/gallery/2026-12-06-invented-album-6/full/004.jpg`);
  t.equal(last.dataset.galleryCaption, "Invented Album 6 • December 6, 2026 • Photo 3 of 3");
  t.equal(last.dataset.galleryAlt, "Invented Album 6, Invented Cup photo 3 of 3");
  const image = last.querySelector("img");
  t.equal([image.getAttribute("src"), image.getAttribute("alt"), image.getAttribute("loading")].join(" | "),
    `${MEDIA}/gallery/2026-12-06-invented-album-6/thumb/004.jpg | Invented Album 6, Invented Cup photo 3 of 3 | eager`);
  // A photo opens larger, and the arrows move through the photos that were drawn after the page was loaded.
  const dialog = page.doc.querySelector("[data-lightbox]");
  t.equal(dialog.getAttribute("aria-label"), "Expanded match photograph");
  t.equal(dialog.open, false);
  photos[1].querySelector("img").click();
  t.equal(dialog.open, true, "a click on the picture opens the photo");
  t.equal(words(dialog.querySelector("[data-lightbox-caption]")), "Invented Album 6 • December 6, 2026 • Photo 2 of 3");
  t.assert(dialog.querySelector("img").getAttribute("src").endsWith("/gallery/2026-12-06-invented-album-6/full/002.jpg"), dialog.querySelector("img").getAttribute("src"));
  dialog.querySelector("[data-lightbox-next]").click();
  t.equal(words(dialog.querySelector("[data-lightbox-caption]")), "Invented Album 6 • December 6, 2026 • Photo 3 of 3");
  dialog.querySelector("[data-lightbox-next]").click();
  t.equal(words(dialog.querySelector("[data-lightbox-caption]")), "Invented Album 6 • December 6, 2026 • Photo 1 of 3", "after the last comes the first");
  dialog.querySelector("[data-lightbox-prev]").click();
  t.equal(words(dialog.querySelector("[data-lightbox-caption]")), "Invented Album 6 • December 6, 2026 • Photo 3 of 3");
  dialog.querySelector("[data-lightbox-close]").click();
  t.equal(dialog.open, false);
  dialog.querySelector("img").removeAttribute("src");
}));

testAsync("[public gallery] an album without a competition and a credit; an album that is not there; an address that names none", (t) => withPages(async () => {
  const plain = await open("gallery-album.html?album=2026-12-05-invented-album-5", { gallery_album: { ...SECOND, cover: 7, numbers: [7] } });
  await plain.start();
  t.equal(words(plain.doc.querySelector("[data-album-eyebrow]")), "December 5, 2026");
  t.equal(plain.doc.querySelector("[data-album-credit]").hidden, true);
  t.equal(plain.doc.querySelector("[data-album-credit]").childNodes.length, 0);
  t.equal(words(plain.doc.querySelector("[data-album-count]")), "1 photo.");
  t.equal(plain.doc.querySelector(".album-photo").dataset.galleryAlt, "Invented Album 5, photo 1 of 1");
  // Taken down, or never there: the database refuses with "gallery_not_found".
  const gone = await open("gallery-album.html?album=2026-12-04-invented-album-4", { gallery_album: NOT_PUBLISHED });
  t.equal(JSON.stringify(await gone.start()), JSON.stringify({ page: "album", state: "missing" }));
  t.equal(gone.doc.documentElement.dataset.galleryAlbums, "missing");
  const message = gone.doc.querySelector("[data-album-message]");
  t.equal([gone.doc.querySelector("main").dataset.albumState, message.hidden, words(message)].join(" | "),
    "missing | false | This album is not in the gallery. It may have been taken down.");
  t.equal(gone.doc.querySelectorAll(".album-photo").length, 0);
  const heading = gone.doc.querySelector("h1");
  t.equal([heading.textContent, heading.hasAttribute("translate")].join(" | "), "Album not found | false", "the heading is the page's own word, and may be translated");
  t.equal(gone.win.getComputedStyle(gone.doc.querySelector(".gallery-heading")).display, "none", "a page with no album does not speak of photos");
  // The database's other way of saying that there is no such album, and an answer of nothing at all.
  for (const answer of [NO_FOLDER, null]) {
    const none = await open("gallery-album.html?album=2026-12-04-invented-album-4", { gallery_album: answer });
    t.equal(JSON.stringify(await none.start()), JSON.stringify({ page: "album", state: "missing" }), JSON.stringify(answer));
  }
  // An address that names no album, or something that is no album's folder: nothing is asked.
  for (const address of ["gallery-album.html", "gallery-album.html?album=", "gallery-album.html?album=../gallery", "gallery-album.html?album=Invented%20Album",
    `gallery-album.html?album=${"x".repeat(81)}`]) {
    const none = await open(address, { gallery_album: OPENED });
    t.equal(JSON.stringify(await none.start()), JSON.stringify({ page: "album", state: "missing" }), address);
    t.equal(none.calls.length, 0, address);
    t.equal(words(none.doc.querySelector("[data-album-message]")), "This album is not in the gallery. It may have been taken down.", address);
  }
  // No answer, or one that is not an album: the page says so, and draws nothing.
  for (const [label, answer] of [["no answer", "offline"], ["a refusal", "refused"], ["numbers that are not the album's photos", { ...OPENED, numbers: [1, 2] }],
    ["another refusal of the database", { refusal: { code: "P0001", message: "gallery_conflict" } }], ["a refusal without a code", { refusal: { message: "gallery_not_found" } }],
    ["numbers out of order", { ...OPENED, numbers: [2, 1, 4] }], ["a cover that is not among the photos", { ...OPENED, cover: 3 }],
    ["a number twice", { ...OPENED, numbers: [1, 1, 4] }], ["no numbers", { ...FIRST }]]) {
    const failed = await open("gallery-album.html?album=2026-12-06-invented-album-6", { gallery_album: answer });
    t.equal(JSON.stringify(await failed.start()), JSON.stringify({ page: "album", state: "failed" }), label);
    t.equal(words(failed.doc.querySelector("[data-album-message]")), "The album could not be loaded. Check your connection and reload the page.", label);
    t.equal(failed.doc.querySelectorAll(".album-photo").length, 0, label);
    t.equal(failed.doc.querySelector("h1").textContent, "Album not loaded", label);
  }
}));

testAsync("[public gallery] a page of an album of before keeps its photos, and follows the database when a photo was removed", (t) => withPages(async () => {
  const numbers = Array.from({ length: 14 }, (_, index) => index + 1);
  const same = await open("gallery-kylin-dallas-third.html", { gallery_album: { ...THIRD, numbers } });
  const grid = same.doc.querySelector("[data-album-grid]");
  const drawn = [...grid.children];
  t.equal(drawn.length, 14, "the page draws its photos by itself");
  t.equal(JSON.stringify(await same.start()), JSON.stringify({ page: "album", state: "kept" }));
  t.equal(JSON.stringify(same.calls.map((call) => [call.name, call.parameters])), JSON.stringify([["gallery_album", { p_slug: "kylin-dallas-third" }]]));
  t.assert([...grid.children].every((photo, index) => photo === drawn[index]), "the same photos stay where they are");
  const heading = same.doc.querySelector(".gallery-heading h2");
  const note = same.doc.querySelector(".album-footer-note span");
  const written = [words(heading), words(note)];
  t.equal(written.join(" | "), "14 photos. | CalBlue vs Dallas Dragon • Kylin Cup third-place match • September 6, 2026 • 14 photos");
  // The photos the page drew itself open larger through the page's one listener, as they always did.
  const first = same.doc.querySelector("[data-lightbox]");
  drawn[2].click();
  t.equal([first.open, words(first.querySelector("[data-lightbox-caption]"))].join(" | "), "true | CalBlue vs Dallas Dragon • September 6, 2026 • Photo 3 of 14");
  t.assert(first.querySelector("img").getAttribute("src").endsWith("/gallery/kylin-dallas-third/full/003.jpg"), first.querySelector("img").getAttribute("src"));
  first.querySelector("[data-lightbox-next]").click();
  t.equal(words(first.querySelector("[data-lightbox-caption]")), "CalBlue vs Dallas Dragon • September 6, 2026 • Photo 4 of 14");
  first.querySelector("[data-lightbox-close]").click();
  first.querySelector("img").removeAttribute("src");
  // No answer, a refusal, or an album that is not there: the page stays as it is written.
  for (const answer of ["offline", "refused", null, NOT_PUBLISHED, { ...THIRD, numbers: [1, 2] }]) {
    const kept = await open("gallery-kylin-dallas-third.html", { gallery_album: answer });
    t.equal(JSON.stringify(await kept.start()), JSON.stringify({ page: "album", state: "kept" }), JSON.stringify(answer));
    t.equal(kept.doc.querySelectorAll(".album-photo").length, 14);
  }
  // An admin removed photo 5, which was the cover: 13 photos, counted 1 to 13, and photo 5 is not asked for.
  const removed = await open("gallery-kylin-dallas-third.html", { gallery_album: { ...THIRD, photos: 13, cover: 1, numbers: numbers.filter((number) => number !== 5) } });
  t.equal(JSON.stringify(await removed.start()), JSON.stringify({ page: "album", state: "followed" }));
  const photos = [...removed.doc.querySelectorAll("[data-album-grid] .album-photo")];
  t.equal(photos.map((photo) => photo.dataset.galleryPhoto).join(","), "001,002,003,004,006,007,008,009,010,011,012,013,014");
  t.equal([words(photos[4].querySelector("span")), photos[4].getAttribute("aria-label"), photos[4].dataset.galleryCaption].join(" | "),
    "5 / 13 | Open photo 5 of 13 | CalBlue vs Dallas Dragon • September 6, 2026 • Photo 5 of 13");
  t.equal(photos[4].dataset.galleryAlt, "CalBlue vs Dallas Dragon, 2026 Kylin Cup photo 5 of 13", "as the page itself writes it");
  t.equal([words(removed.doc.querySelector(".gallery-heading h2")), words(removed.doc.querySelector(".album-footer-note span"))].join(" | "),
    "13 photos. | CalBlue vs Dallas Dragon • Kylin Cup third-place match • September 6, 2026 • 13 photos");
  // The photos that were drawn again open larger as the first ones did.
  const dialog = removed.doc.querySelector("[data-lightbox]");
  photos[4].click();
  t.equal([dialog.open, words(dialog.querySelector("[data-lightbox-caption]"))].join(" | "), "true | CalBlue vs Dallas Dragon • September 6, 2026 • Photo 5 of 13");
  t.assert(dialog.querySelector("img").getAttribute("src").endsWith("/gallery/kylin-dallas-third/full/006.jpg"), dialog.querySelector("img").getAttribute("src"));
  dialog.querySelector("[data-lightbox-close]").click();
  dialog.querySelector("img").removeAttribute("src");
}));

testAsync("[public gallery] in Chinese, what the script draws is in Chinese; what was typed stays as typed", (t) => withPages(async () => {
  const page = await open("gallery.html?lang=zh", { list_gallery_albums: [FIRST, SECOND, THIRD] });
  await page.start();
  await tick(); await tick();
  const section = latest(page.doc);
  t.equal([words(section.querySelector("h3")), words(section.querySelector(".gallery-category-heading p")), words(section.querySelector(".gallery-category-meta span"))].join(" | "),
    "最新相册 | 最新 | 1 本相册 • 1 张照片");
  const [second] = cards(page.doc);
  // The section that was made for the first album's competition: its label and its count in Chinese, its name as it was typed.
  const [own] = made(page.doc);
  t.equal([words(own.querySelector(".gallery-category-heading p")), words(own.querySelector("h3")), words(own.querySelector(".gallery-category-meta span"))].join(" | "),
    "赛事 | Invented Cup | 1 本比赛相册 • 3 张照片");
  t.equal(words(page.doc.querySelector("[data-gallery-added-link] span")), "赛事");
  const first = own.querySelector(".album-card");
  t.equal(words(first.querySelector(".album-card-copy > span")), "2026年12月6日");
  t.equal(words(first.querySelector("h3")), "Invented Album 6");
  t.equal([...first.querySelectorAll(".album-card-meta > span")].map(words).join(" | "), "3 张照片 | 摄影： Pat Example, Sam Example");
  t.equal([...second.querySelectorAll(".album-card-meta > span")].map(words).join(" | "), "1 张照片 | 完整相册 →");
  const album = await open("gallery-album.html?album=2026-12-06-invented-album-6&lang=zh", { gallery_album: OPENED });
  t.equal(words(album.doc.querySelector("[data-album-message]")), "正在载入相册…");
  await album.start();
  await tick(); await tick();
  t.equal([words(album.doc.querySelector("[data-album-eyebrow]")), album.doc.querySelector("h1").textContent, words(album.doc.querySelector("[data-album-credit]")),
    words(album.doc.querySelector("[data-album-count]")), words(album.doc.querySelector("[data-album-note]"))].join(" | "),
    "Invented Cup • 2026年12月6日 | Invented Album 6 | 摄影： Pat Example, Sam Example | 3 张照片。 | Invented Album 6 • 2026年12月6日 • 3 张照片");
  t.equal(album.doc.querySelector(".album-photo").getAttribute("aria-label"), "打开第 1 张照片，共 3 张");
  const gone = await open("gallery-album.html?album=2026-12-04-invented-album-4&lang=zh", { gallery_album: NOT_PUBLISHED });
  await gone.start();
  await tick(); await tick();
  t.equal(words(gone.doc.querySelector("[data-album-message]")), "相册里没有这本相册，它可能已经被撤下。");
  t.equal(gone.doc.querySelector("h1").textContent, "没有找到这本相册");
}));

// The archive keeps one link per album, even after the photographer feed changes.
const visibleAlbums = (doc) => [...doc.querySelectorAll('.archive-groups .album-card:not([hidden])')]
  .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top
    || a.getBoundingClientRect().left - b.getBoundingClientRect().left);
function searchAlbums(page, text) {
  const search = page.doc.querySelector('[data-archive-search]');
  search.value = text;
  search.dispatchEvent(new page.win.Event('input', { bubbles: true }));
}

testAsync("[public gallery] newest across competitions, with a searchable static fallback and no extra reads", (t) => withPages(async () => {
  const page = await open('gallery.html?lang=en', { list_gallery_albums: 'offline' });
  const { doc } = page;
  const count = doc.querySelector('[data-archive-count]');
  const total = doc.querySelectorAll('.gallery-category .album-card').length;
  t.equal(words(count), `${total} albums`);
  t.assert(total >= 19 && !doc.querySelector('[data-archive-controls]').hidden);
  t.assert(visibleAlbums(doc)[0].getBoundingClientRect().top < 500, 'a cover reaches the first screen');
  t.assert(doc.documentElement.scrollWidth <= doc.documentElement.clientWidth, 'no horizontal page scroll');
  await page.start();
  searchAlbums(page, '  DaLLas   dragon ');
  t.equal(visibleAlbums(doc).map((card) => card.getAttribute('href')).join('|'),
    'gallery-kylin-dallas-third.html|gallery-kylin-dallas-group.html', 'the later round first');
  doc.querySelector('[data-archive-filter="swpl"]').click();
  t.equal(visibleAlbums(doc).length, 0);
  t.assert(!doc.querySelector('[data-archive-empty]').hidden);
  doc.querySelector('[data-archive-reset]').click();
  t.equal(visibleAlbums(doc).length, total);
  t.equal(doc.activeElement, doc.querySelector('[data-archive-search]'));
  searchAlbums(page, '2026-11-08');
  t.equal(visibleAlbums(doc).length, 2, 'different competitions on the same day');
  doc.querySelector('[data-archive-filter="nccsf"]').click();
  t.equal(visibleAlbums(doc)[0].getAttribute('href'), 'gallery-nccsf-hunters.html');
  t.equal(words(count), '1 album');
  t.equal(page.calls.length, 1, 'the public feed is the only request');
}));

testAsync("[public gallery] a live refresh preserves the query and a withdrawn album disappears, also in Chinese", (t) => withPages(async () => {
  let feed = [LEAGUE, FALL, CUP, SECOND, ...LEAGUE_BEFORE];
  const page = await open('gallery.html?lang=zh', { list_gallery_albums: () => feed });
  const { doc } = page;
  await page.start(); await tick();
  const first = visibleAlbums(doc);
  t.equal(first[0].dataset.albumSlug, LEAGUE.slug);
  t.equal(first.slice(1, 3).map((card) => card.dataset.albumSlug).sort().join('|'), [FALL.slug, SECOND.slug].sort().join('|'),
    'both albums played on December 5 follow the one played on December 6, irrespective of which group comes first');
  t.equal(words(doc.querySelector('[data-archive-filter=""]')), '最新');
  t.equal(doc.querySelector('[data-archive-search]').placeholder, '搜索对手或日期');
  searchAlbums(page, '12月5日'); await tick();
  t.equal(visibleAlbums(doc).length, 2);
  doc.querySelector('[data-archive-filter="nccsf"]').click(); await tick();
  t.equal(visibleAlbums(doc).length, 1);
  t.equal(words(doc.querySelector('[data-archive-count]')), '1 本相册');
  feed = [LEAGUE, SECOND, ...LEAGUE_BEFORE];
  await page.start(); await tick();
  t.equal(visibleAlbums(doc).length, 0);
  t.equal(doc.querySelector('[data-archive-search]').value, '12月5日');
  t.equal(doc.querySelector('[data-archive-filter="nccsf"]').getAttribute('aria-pressed'), 'true');
  t.equal(doc.querySelector(`[data-album-slug="${FALL.slug}"]`), null);
}));

testAsync("[public gallery] old category bookmarks open just that competition and Newest restores all", (t) => withPages(async () => {
  const page = await open('gallery.html?lang=en#nccsf-fall-2026', { list_gallery_albums: [FALL, ...LEAGUE_BEFORE] });
  await page.start();
  const { doc } = page;
  t.equal(visibleAlbums(doc).length, 2);
  t.assert(visibleAlbums(doc).every((card) => card.closest('#nccsf-fall-2026')));
  t.assert(doc.querySelector('#nccsf-fall-2026 .gallery-category-meta a').getClientRects().length > 0);
  doc.querySelector('[data-archive-filter=""]').click();
  t.equal(page.win.location.hash, '');
  t.assert(visibleAlbums(doc).length > 2);
}));

testAsync("[public gallery] on this test page's address the pages ask nothing by themselves", (t) => withPages(async () => {
  // gallery-albums-start.js asks the database from the club's site and from "localhost"; this page is at 127.0.0.1.
  t.equal(location.hostname, "127.0.0.1");
  const source = await (await fetch("../../gallery-albums-start.js")).text();
  t.assert(source.includes("const HOSTS = ['calbluefc.com', 'www.calbluefc.com', 'localhost'];"), "the addresses the database is asked from");
  t.assert(source.includes("HOSTS.includes(window.location.hostname)"), "and the check");
  const page = await open("gallery-album.html?album=2026-12-06-invented-album-6", { gallery_album: OPENED });
  await tick();
  t.equal(page.doc.querySelector("main").dataset.albumState, "loading", "nothing was drawn before the test asked");
  t.equal(typeof page.win.CalBlueAlbums.start, "function");
}));
