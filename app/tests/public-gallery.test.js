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

testAsync("[public gallery] with only the albums of before, the gallery page is as it is written", (t) => withPages(async () => {
  const page = await open("gallery.html", { list_gallery_albums: [THIRD] });
  const written = page.doc.querySelector("main").innerHTML;
  const done = await page.start();
  t.equal(JSON.stringify(done), JSON.stringify({ page: "gallery", state: "shown", latest: 0 }));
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

testAsync("[public gallery] the albums photographers added stand first on the gallery page, the latest first, each with who its photos are by", (t) => withPages(async () => {
  const page = await open("gallery.html", { list_gallery_albums: [FIRST, SECOND, THIRD] });
  const sections = page.doc.querySelectorAll(".gallery-category").length;
  await page.start();
  const section = latest(page.doc);
  t.assert(section !== null, "the section is there");
  t.equal(page.doc.querySelector(".gallery-category"), section, "above the albums of before");
  t.equal(page.doc.querySelectorAll(".gallery-category").length, sections + 1);
  t.equal([section.id, section.getAttribute("aria-labelledby"), words(section.querySelector("h3")), words(section.querySelector(".gallery-category-heading p"))].join(" | "),
    "latest-albums | latest-albums-heading | Latest albums | New");
  t.equal(page.doc.getElementById("latest-albums-heading"), section.querySelector("h3"));
  t.equal(words(section.querySelector(".gallery-category-meta span")), "2 albums • 4 photos");
  // The page's own menu of sections leads to it, first.
  const link = page.doc.querySelector(".gallery-category-nav a");
  t.equal([link.getAttribute("href"), words(link.querySelector("span")), words(link.querySelector("strong"))].join(" | "), "#latest-albums | New | Latest albums");
  // The cards, as the page's own cards are written.
  const [first, second] = cards(page.doc);
  t.equal(cards(page.doc).length, 2);
  t.equal(first.tagName + "." + first.className, "A.album-card");
  t.equal(first.getAttribute("href"), "gallery-album.html?album=2026-12-06-invented-album-6");
  const image = first.querySelector("img");
  t.equal([image.getAttribute("src"), image.getAttribute("alt"), image.getAttribute("loading")].join(" | "),
    `${MEDIA}/gallery/2026-12-06-invented-album-6/thumb/002.jpg | Invented Album 6 | lazy`, "the chosen cover, as the small copy");
  t.equal(words(first.querySelector(".album-card-copy > span")), "December 6, 2026 • Invented Cup");
  t.equal(words(first.querySelector("h3")), "Invented Album 6");
  t.equal(first.querySelector("h3").getAttribute("translate"), "no", "a title is as it was typed");
  t.equal([...first.querySelectorAll(".album-card-meta > span")].map(words).join(" | "), "3 photos | Photos by Pat Example, Sam Example");
  t.equal(first.querySelector('.album-card-credit [translate="no"]').textContent, "Pat Example, Sam Example", "the names are the people's own");
  // Without a competition and without a credit.
  t.equal(words(second.querySelector(".album-card-copy > span")), "December 5, 2026");
  t.equal([...second.querySelectorAll(".album-card-meta > span")].map(words).join(" | "), "1 photo | Complete album →");
  // Asked again, the page shows what the database says then: one album, and then none.
  page.win.fetch = async () => ({ ok: true, json: async () => [SECOND, THIRD] });
  await page.start();
  t.equal(page.doc.querySelectorAll("[data-gallery-latest]").length, 1, "one section, however often it is drawn");
  t.equal(cards(page.doc).map((card) => words(card.querySelector("h3"))).join(" | "), "Invented Album 5");
  t.equal(words(latest(page.doc).querySelector(".gallery-category-meta span")), "1 album • 1 photo");
  t.equal(page.doc.querySelectorAll("[data-gallery-latest-link]").length, 1);
  page.win.fetch = async () => ({ ok: true, json: async () => [THIRD] });
  await page.start();
  t.equal(latest(page.doc), null, "with no such album the section is gone");
  t.equal(page.doc.querySelector("[data-gallery-latest-link]"), null);
}));

testAsync("[public gallery] what a photographer typed is shown as text, and never as markup", (t) => withPages(async () => {
  const typed = '<img src=x onerror="window.__typed = 1">';
  const page = await open("gallery.html", { list_gallery_albums: [added(6, { title: typed, competition: "<b>Cup</b>", credit: "<i>Pat</i>" })] });
  await page.start();
  const [card] = cards(page.doc);
  t.equal(card.querySelector("h3").textContent, typed);
  t.equal([card.querySelectorAll("img").length, card.querySelectorAll("b, i").length, card.querySelectorAll("h3 *").length].join(","), "1,0,0",
    "the cover is the card's one picture, and no element was made of what was typed");
  t.equal(card.querySelector('.album-card-credit [translate="no"]').textContent, "<i>Pat</i>");
  t.equal(words(card.querySelector(".album-card-copy > span")), "December 6, 2026 • <b>Cup</b>");
  t.equal(card.querySelector("img").getAttribute("alt"), typed);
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
    "最新相册 | 最新 | 2 本相册 • 4 张照片");
  const [first, second] = cards(page.doc);
  t.equal(words(first.querySelector(".album-card-copy > span")), "2026年12月6日 • Invented Cup");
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
