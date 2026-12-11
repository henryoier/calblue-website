import { albumUploadSummary, albumView } from "../views/album.js";
import { albumsPanel } from "../views/albums.js";
import { photoPrepare } from "../js/photo-files.js";
import { offThread, testAsync } from "./runner.js";
import { galleryTestAlbum, galleryTestService } from "./albums.test.js";
import { sessionTestSettle, sessionTestError, sessionTestGate } from "./sessions.test.js";

// Native DOM tests for one album's page, with an invented in-memory service. Files are made
// ready and put by stand-ins, except in the last test, where the browser really decodes pictures.
const ALBUM_PAGE_BASE = "https://media.example.invalid";
const settle = async () => { for (let turn = 0; turn < 8; turn += 1) await sessionTestSettle(); };
// Behaves like the real service for one photographer: numbers are given once, and the photos
// that are confirmed are the album's from then on.
export function albumTestService(start = {}, overrides = {}) {
  let album = galleryTestAlbum(1, { photos: 0, cover: null, ...start.album });
  let photos = (start.photos || []).map((photo) => ({ ...photo }));
  let unfinished = [...(start.unfinished || [])];
  let next = start.next || (photos.length ? photos[photos.length - 1].number + 1 : 1);
  const uploading = start.uploading !== false;
  album = { ...album, photos: photos.length, cover: photos.length ? photos[0].number : null };
  const calls = { photos: [], reserve: [], confirm: [] };
  const implementations = {
    photos: async () => ({ album: { ...album }, uploading, photos: photos.map((photo) => ({ ...photo })), unfinished: [...unfinished] }),
    reserve: async (_about, sizes) => ({ album: { ...album }, seconds: 900,
      photos: sizes.map(() => { const number = next; next += 1; return { number, full: `full-${number}`, thumb: `thumb-${number}` }; }) }),
    confirm: async (_about, arrived, failed) => {
      photos = [...photos, ...arrived.map((number) => ({ number, mine: true }))].sort((left, right) => left.number - right.number);
      unfinished = unfinished.filter((number) => !failed.includes(number));
      album = { ...album, photos: photos.length, cover: photos.length ? photos[0].number : null };
      return { ...album };
    },
    ...overrides,
  };
  const service = { calls };
  for (const name of Object.keys(calls)) service[name] = (...args) => {
    calls[name].push(args);
    // As the real service does: what is handed on to the database's client must be the browser's own kind of signal.
    const signal = args[args.length - 1]?.signal;
    if (signal !== undefined && !(signal instanceof AbortSignal)) return Promise.reject(sessionTestError("unconfirmed"));
    return Promise.resolve().then(() => implementations[name](...args));
  };
  return service;
}
const file = (name, bytes = 1000) => new File([new Uint8Array(bytes)], name, { type: "image/jpeg" });
async function withAlbum(setup, run) {
  const main = document.createElement("main"); main.className = "app-main"; document.body.append(main);
  const service = setup.service === undefined ? albumTestService() : setup.service;
  const puts = [];
  const stop = albumView(main, { album: galleryTestAlbum(1).id, mediaBase: ALBUM_PAGE_BASE,
    prepare: async (one) => ({ full: { size: one.size }, thumb: { size: 10 } }),
    put: async (url, _blob, { onProgress } = {}) => { puts.push(url); if (onProgress) onProgress(1); }, ...setup, service });
  const all = (selector) => [...main.querySelectorAll(selector)];
  const view = { main, service, puts, stop, status: () => main.querySelector("[data-sessions-status]").textContent,
    error: () => (main.querySelector("[data-sessions-error]").hidden ? "" : main.querySelector("[data-sessions-error]").textContent),
    tiles: () => all("[data-album-photos] [data-photo]").map((tile) => tile.dataset.photo).join(","),
    rows: () => all("[data-upload]").map((row) => `${row.querySelector(".app-album-file-name").textContent}: ${row.querySelector("[data-upload-status]").textContent}`),
    buttons: (row) => [...row.querySelectorAll("button")].map((button) => button.textContent.trim()).join("|"),
    choose: async (files) => {
      const input = main.querySelector("[data-album-files]");
      const data = new DataTransfer();
      for (const one of files) data.items.add(one);
      input.files = data.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await settle();
    },
    press: async (action, row) => { (row || main).querySelector(`[data-album-action="${action}"]`).click(); await settle(); } };
  try { await settle(); await run(view); } finally { stop(); main.remove(); }
}

testAsync("[album] an album's page: its facts, its photos, and the button that adds photos", async (t) => {
  const photos = [{ number: 1, mine: true }, { number: 3, mine: false }, { number: 1000, mine: true }];
  await withAlbum({ service: albumTestService({ photos, album: { published: true, competition: "Invented Cup" } }) }, async (view) => {
    t.equal(view.main.querySelector("h1").textContent, "Invented Album 1");
    t.equal(view.main.querySelector("h1").getAttribute("translate"), "no");
    t.equal(view.main.querySelector("[data-album-back]").getAttribute("href"), "#/photos");
    t.equal(view.main.querySelector("[data-album-back]").textContent, "Back to Photos");
    t.equal(view.main.querySelector("[data-album-day]").textContent, "Dec 5, 2026");
    t.equal(view.main.querySelector("[data-album-competition]").textContent, "Invented Cup");
    t.equal(view.main.querySelector("[data-album-standing]").dataset.albumState, "published");
    t.equal(view.main.querySelector("[data-album-status]").textContent, "Published");
    t.equal(view.main.querySelector("[data-album-count]").textContent, "3 photos");
    t.equal(view.main.querySelector("[data-album-draft-note]"), null, "a published album has no note about drafts");
    t.equal(view.service.calls.photos.length, 1);
    t.equal(view.service.calls.photos[0][0], galleryTestAlbum(1).id, "the album is asked for by the id in the address");
    // The photos: a grid of small copies, in order, each with its number.
    t.equal(view.tiles(), "1,3,1000");
    const tiles = [...view.main.querySelectorAll("[data-photo]")];
    t.equal(tiles[0].querySelector("img").getAttribute("src"), `${ALBUM_PAGE_BASE}/gallery/2026-12-05-invented-album-1/thumb/001.jpg`);
    t.equal(tiles[2].querySelector("img").getAttribute("src"), `${ALBUM_PAGE_BASE}/gallery/2026-12-05-invented-album-1/thumb/1000.jpg`);
    t.equal([tiles[0].querySelector("img").getAttribute("alt"), tiles[0].querySelector("img").getAttribute("loading")].join("|"), "Photo 1|lazy");
    t.equal(tiles.map((tile) => tile.dataset.photoMine).join(","), "yes,no,yes");
    t.equal(tiles[1].querySelector(".app-album-number").textContent, "3");
    t.equal(view.main.querySelector("[data-album-none]"), null);
    // Adding photos: one button, and a file field behind it that takes several JPEG or PNG files.
    const button = view.main.querySelector('[data-album-action="choose"]');
    t.equal([button.textContent, button.disabled].join("|"), "Add photos|false");
    const input = view.main.querySelector("[data-album-files]");
    t.equal([input.type, input.multiple, input.getAttribute("accept"), input.hidden, input.getAttribute("aria-label")].join("|"),
      "file|true|image/jpeg,image/png|true|Choose photos");
    t.equal(view.main.querySelector("[data-album-add-note]").textContent,
      "JPEG or PNG, up to 40 MB each. A photo keeps its size. Where and when it was taken, and the camera's details, are left out.");
    let opened = 0;
    input.click = () => { opened += 1; };
    button.click();
    t.equal(opened, 1, "the button opens the file chooser");
    t.equal(view.main.querySelector("[data-album-queue]"), null, "no list of uploads before anything is chosen");
    t.equal(view.main.querySelector("[data-album-unfinished]"), null);
    t.equal(view.status() + view.error(), "", "opening the page says nothing");
  });
  // A draft without photos, and no competition.
  await withAlbum({ service: albumTestService({ album: { competition: "" } }) }, async (view) => {
    t.equal(view.main.querySelector("[data-album-status]").textContent, "Draft");
    t.equal(view.main.querySelector("[data-album-count]").textContent, "No photos yet");
    t.equal(view.main.querySelector("[data-album-competition]"), null);
    t.equal(view.main.querySelector("[data-album-draft-note]").textContent,
      "Only its photographer and the admins see this album until it is published, on the Photos page.");
    t.equal(view.main.querySelector("[data-album-none]").textContent, "No photos yet.");
    t.equal(view.main.querySelector("[data-album-photos]"), null);
  });
  // Without knowing where photos are served from, no picture is asked for.
  await withAlbum({ service: albumTestService({ photos: [{ number: 1, mine: true }] }), mediaBase: "" }, async (view) => {
    t.equal(view.main.querySelector("img"), null);
    t.equal(view.tiles(), "1");
  });
});

testAsync("[album] choosing photos uploads them: each file's state, its progress, and the photos joining the page", async (t) => {
  const ready = sessionTestGate();
  const sent = sessionTestGate();
  const prepare = async (one) => { await ready.promise; return { full: { size: one.size }, thumb: { size: 10 } }; };
  const put = async (url, _blob, { onProgress } = {}) => { if (url.startsWith("full-")) { onProgress(0.42); await sent.promise; onProgress(1); } };
  await withAlbum({ service: albumTestService({ photos: [{ number: 1, mine: false }] }), prepare, put }, async (view) => {
    await view.choose([file("a.jpg", 4613734), file("b.jpg", 831488)]);
    // Being made ready: the first is at work, the second waits; nothing has been asked of the database.
    t.equal(view.main.querySelector("#album-queue-title").textContent, "Uploads");
    t.equal(view.main.querySelector("[data-album-queue-summary]").textContent, "Uploading. Keep this page open until the photos are added.");
    t.equal(view.rows().join(" / "), "a.jpg: Getting ready… / b.jpg: Waiting");
    t.equal([...view.main.querySelectorAll("[data-upload-size]")].map((size) => size.textContent).join("|"), "4.4 MB|812 KB");
    t.equal(view.main.querySelector(".app-album-file-name").getAttribute("translate"), "no", "a file's name is the photographer's own");
    t.equal(view.service.calls.reserve.length, 0);
    t.equal(view.buttons(view.main.querySelector('[data-upload-state="waiting"]')), "Remove", "a file that waits can be taken off");
    t.equal(view.buttons(view.main.querySelector('[data-upload-state="preparing"]')), "");
    t.equal(view.main.querySelector('[data-album-action="choose"]').disabled, false, "more photos can be chosen meanwhile");
    ready.resolve();
    await settle();
    // On their way: numbers were given, each has a bar.
    t.equal(JSON.stringify(view.service.calls.reserve[0][1]), JSON.stringify([{ full: 4613734, thumb: 10 }, { full: 831488, thumb: 10 }]));
    t.assert(view.service.calls.reserve[0][2].signal instanceof AbortSignal, "the calls carry a signal the database's client can take");
    t.equal(view.rows().join(" / "), "a.jpg: Uploading… 42% / b.jpg: Uploading… 42%");
    t.equal([...view.main.querySelectorAll("[data-upload-progress]")].map((bar) => `${bar.value}/${bar.max}`).join("|"), "42/100|42/100");
    t.equal(view.tiles(), "1", "nothing joins the page before the database confirmed it");
    sent.resolve();
    await settle();
    // Added: the list says so, the photos are on the page as the photographer's own, and the count follows.
    t.equal(JSON.stringify(view.service.calls.confirm[0].slice(1, 3)), JSON.stringify([[2, 3], []]));
    t.equal(view.rows().join(" / "), "a.jpg: Added as photo 2 / b.jpg: Added as photo 3");
    t.equal(view.main.querySelector("[data-album-queue-summary]").textContent, "2 added.");
    t.equal(view.main.querySelector("[data-upload-progress]"), null);
    t.equal(view.tiles(), "1,2,3");
    t.equal([...view.main.querySelectorAll("[data-photo]")].map((tile) => tile.dataset.photoMine).join(","), "no,yes,yes");
    t.equal(view.main.querySelector("[data-album-count]").textContent, "3 photos");
    t.equal(view.status(), "Photos added: 2.");
    t.equal(view.service.calls.photos.length, 1, "the album is not read again for photos that were confirmed");
    // The list is cleared; the photos stay.
    t.equal(view.buttons(view.main.querySelector("[data-album-queue-host]")), "Clear the list");
    await view.press("clear");
    t.equal(view.main.querySelector("[data-album-queue]"), null);
    t.equal(view.tiles(), "1,2,3");
    // A second round counts only its own photos.
    await view.choose([file("c.jpg")]);
    t.equal(view.status(), "Photos added: 1.");
    t.equal(view.tiles(), "1,2,3,4");
  });
  // Photos dropped onto the page are taken like chosen ones. The first photos of an empty album draw its grid.
  await withAlbum({}, async (view) => {
    const data = new DataTransfer();
    data.items.add(file("dropped.jpg"));
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", { value: data });
    view.main.querySelector(".app-album").dispatchEvent(drop);
    await settle();
    t.equal(drop.defaultPrevented, true);
    t.equal(view.rows().join(" / "), "dropped.jpg: Added as photo 1");
    t.equal(view.tiles(), "1");
    t.equal(view.main.querySelector("[data-album-none]"), null);
    t.equal(view.main.querySelector("[data-album-count]").textContent, "1 photo");
  });
  t.equal(JSON.stringify([albumUploadSummary(0, 0), albumUploadSummary(5, 0), albumUploadSummary(3, 2), albumUploadSummary(0, 4)]),
    JSON.stringify([["", false], ["Photos added: 5.", false], ["Photos added: 3. Not added: 2, see the list.", true], ["No photo was added: see the list.", true]]));
});

testAsync("[album] a file that is not added says why, and can be tried again or taken off the list", async (t) => {
  let online = false;
  const prepare = async (one) => {
    if (one.name === "notes.txt") throw sessionTestError("not_a_photo");
    if (one.name === "huge.jpg") throw sessionTestError("too_large");
    if (one.name === "poster.png") throw sessionTestError("too_many_pixels");
    return { full: { size: one.size }, thumb: { size: 10 } };
  };
  const put = async (url) => { if (!online && url === "full-2") throw sessionTestError("upload_failed"); };
  await withAlbum({ prepare, put }, async (view) => {
    await view.choose([file("a.jpg"), file("notes.txt"), file("huge.jpg"), file("b.jpg"), file("poster.png")]);
    t.equal(view.rows().join(" / "), ["a.jpg: Added as photo 1", "notes.txt: This is not a photo this browser can read. Use a JPEG or a PNG.",
      "huge.jpg: This photo is over 40 MB.", "b.jpg: The upload did not get through. Check your connection and try again.",
      "poster.png: This picture is too large to convert here. Save it as a JPEG first."].join(" / "));
    t.equal(view.status(), "");
    t.equal(view.error(), "Photos added: 1. Not added: 4, see the list.");
    t.equal(view.main.querySelector("[data-album-queue-summary]").textContent, "1 added, 4 not added.");
    const row = (name) => [...view.main.querySelectorAll("[data-upload]")].find((one) => one.querySelector(".app-album-file-name").textContent === name);
    t.equal(view.buttons(row("notes.txt")), "Remove", "what is no photo cannot be tried again");
    t.equal(view.buttons(row("huge.jpg")), "Remove");
    t.equal(view.buttons(row("b.jpg")), "Try again|Remove");
    t.equal(view.buttons(row("a.jpg")), "");
    t.equal(row("b.jpg").querySelector("[data-upload-status]").className, "app-album-file-problem");
    t.equal(view.service.calls.confirm.map((call) => JSON.stringify(call.slice(1, 3))).join(" "), "[[1],[]] [[],[2]]",
      "the number of the photo that did not arrive is given up");
    t.equal(view.tiles(), "1");
    // Taken off the list; then the connection is back and the photo is tried again: it gets a new number.
    await view.press("remove", row("notes.txt"));
    await view.press("remove", row("huge.jpg"));
    await view.press("remove", row("poster.png"));
    online = true;
    await view.press("retry", row("b.jpg"));
    t.equal(view.rows().join(" / "), "a.jpg: Added as photo 1 / b.jpg: Added as photo 3");
    t.equal(view.status(), "Photos added: 1.");
    t.equal(view.tiles(), "1,3");
  });
  // No photo at all was added.
  await withAlbum({ prepare }, async (view) => {
    await view.choose([file("notes.txt")]);
    t.equal(view.error(), "No photo was added: see the list.");
    t.equal(view.service.calls.reserve.length, 0, "nothing is asked of the database for what is no photo");
  });
});

testAsync("[album] when the database stops the uploads the page says why; where it may be out of date it reads the album again", async (t) => {
  for (const [code, message, reloads] of [
    ["too_many", "Too many photos are on their way. Wait a moment and try again, or clear the ones that never arrived.", false],
    ["full", "This album has its 9,999 photos. No more can be added.", false],
    ["not_set_up", "Uploading is not switched on. No photo was sent.", false],
    ["access_denied", "You may not add photos to this album.", false],
    ["conflict", "This album changed, or is gone. Reload the page.", true],
    ["unconfirmed", "We could not confirm what was added. The album is reloaded; check it before trying again.", true]]) {
    let refuse = true;
    const service = albumTestService({}, { reserve: async (_about, sizes) => {
      if (refuse) throw sessionTestError(code);
      return { album: galleryTestAlbum(1), seconds: 900, photos: sizes.map((_size, index) => ({ number: index + 1, full: `full-${index + 1}`, thumb: `thumb-${index + 1}` })) };
    } });
    await withAlbum({ service }, async (view) => {
      await view.choose([file("a.jpg"), file("b.jpg")]);
      t.equal(view.error(), message, code);
      t.equal(view.service.calls.photos.length, reloads ? 2 : 1, code);
      t.equal(view.puts.length, 0, code);
      t.equal(view.main.querySelectorAll('[data-upload-state="failed"]').length, 2, code);
      t.assert(view.buttons(view.main.querySelector("[data-album-queue-host]")).split("|").includes("Try again"), "the whole list can be tried again: " + code);
      // Tried again once the cause is gone, everything is added.
      refuse = false;
      view.main.querySelector('[data-album-action="retry-all"]').click();
      await settle();
      t.equal(view.rows().join(" / "), "a.jpg: Added as photo 1 / b.jpg: Added as photo 2", code);
      t.equal(view.status(), "Photos added: 2.", code);
    });
  }
});

testAsync("[album] numbers that never arrived can be cleared; uploading that is not switched on offers nothing", async (t) => {
  await withAlbum({ service: albumTestService({ photos: [{ number: 1, mine: true }], unfinished: [4, 5], next: 6 }) }, async (view) => {
    const note = view.main.querySelector("[data-album-unfinished]");
    t.equal(note.querySelector("[data-album-unfinished-count]").textContent, "Photos that were started here and never arrived: 2.");
    t.equal(note.querySelectorAll("p")[1].textContent, "If you are not uploading in another window, clear them.");
    t.equal(view.buttons(note), "Clear them");
    await view.press("give-up");
    t.equal(JSON.stringify(view.service.calls.confirm[0].slice(1, 3)), JSON.stringify([[], [4, 5]]));
    t.equal(view.status(), "Cleared.");
    t.equal(view.main.querySelector("[data-album-unfinished]"), null);
    t.equal(view.service.calls.photos.length, 2, "the album is read again");
    t.equal(view.tiles(), "1");
  });
  // More than twenty are cleared twenty at a time. A refusal reads the album again and says so.
  const many = Array.from({ length: 45 }, (_, index) => index + 10);
  await withAlbum({ service: albumTestService({ unfinished: many, next: 60 }) }, async (view) => {
    t.equal(view.main.querySelector("[data-album-unfinished-count]").textContent, "Photos that were started here and never arrived: 45.");
    await view.press("give-up");
    t.equal(view.service.calls.confirm.map((call) => call[2].length).join(","), "20,20,5");
    t.equal(view.main.querySelector("[data-album-unfinished]"), null);
  });
  await withAlbum({ service: albumTestService({ unfinished: [2], next: 3 }, { confirm: async () => { throw sessionTestError("conflict"); } }) }, async (view) => {
    await view.press("give-up");
    t.equal(view.error(), "They could not be cleared. The album is reloaded; check it and try again.");
    t.equal(view.service.calls.photos.length, 2);
    t.equal(view.main.querySelector('[data-album-action="give-up"]').disabled, false);
  });
  // Uploading is not switched on: the album is shown, and nothing is offered.
  await withAlbum({ service: albumTestService({ uploading: false, photos: [{ number: 1, mine: false }] }) }, async (view) => {
    t.equal(view.main.querySelector("[data-album-not-set-up]").textContent, "Uploading is not switched on yet.");
    t.equal(view.main.querySelector('[data-album-action="choose"]'), null);
    t.equal(view.main.querySelector("[data-album-files]"), null);
    t.equal(view.tiles(), "1");
    const data = new DataTransfer();
    data.items.add(file("dropped.jpg"));
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", { value: data });
    view.main.querySelector(".app-album").dispatchEvent(drop);
    await settle();
    t.equal(view.service.calls.reserve.length, 0, "a dropped photo is not taken either");
  });
});

testAsync("[album] an album that cannot be opened says why; a page that was left shows nothing more and sends nothing", async (t) => {
  for (const [code, message] of [["conflict", "This album is not there, or is somebody else's draft."],
    ["access_denied", "Only photographers and admins can open an album here."], ["invalid", "This is not the address of an album."],
    ["load_failed", "The album could not be loaded. Check your connection and reload."], [undefined, "The album could not be loaded. Check your connection and reload."]]) {
    await withAlbum({ service: albumTestService({}, { photos: async () => { throw sessionTestError(code); } }) }, async (view) => {
      t.equal(view.error(), message, String(code));
      t.equal(view.main.querySelector("h1").textContent, "", String(code));
      t.equal(view.main.querySelector("[data-album-add]"), null, String(code));
      t.equal(view.main.querySelector("[data-album-back]").getAttribute("href"), "#/photos", "the way back is always there");
    });
  }
  await withAlbum({ service: null }, async (view) => {
    t.equal(view.error(), "The album could not be loaded. Check your connection and reload.");
  });
  // Left while the album is being read: a late answer draws nothing.
  const late = sessionTestGate();
  const main = document.createElement("main"); document.body.append(main);
  const stop = albumView(main, { service: albumTestService({}, { photos: () => late.promise }), album: galleryTestAlbum(1).id });
  await settle();
  stop();
  late.resolve({ album: galleryTestAlbum(1), uploading: true, photos: [], unfinished: [] });
  await settle();
  t.equal(main.querySelector("[data-album-add]"), null);
  main.remove();
  // Left while photos are being made ready: nothing is asked of the database afterwards.
  const ready = sessionTestGate();
  const service = albumTestService();
  await withAlbum({ service, prepare: async (one) => { await ready.promise; return { full: { size: one.size }, thumb: { size: 10 } }; } }, async (view) => {
    await view.choose([file("a.jpg")]);
    view.stop();
    ready.resolve();
    await settle();
    t.equal(service.calls.reserve.length, 0);
  });
  // Left while a copy is on its way: the copy is stopped, through the signal it was given.
  const going = sessionTestGate();
  let stoppedCopy = null;
  const put = (_url, _blob, { signal }) => new Promise((_resolve, reject) => {
    going.resolve();
    signal.addEventListener("abort", () => { stoppedCopy = signal.aborted; reject(sessionTestError("stopped")); }, { once: true });
  });
  await withAlbum({ put }, async (view) => {
    await view.choose([file("a.jpg")]);
    await going.promise;
    view.stop();
    await settle();
    t.equal(stoppedCopy, true, "leaving the page stops the copy that is on its way");
  });
});

testAsync("[albums] every album on the Photos page leads to its own page", async (t) => {
  const main = document.createElement("main"); main.className = "app-main"; document.body.append(main);
  const mine = galleryTestAlbum(1);
  const other = galleryTestAlbum(4, { slug: "invented-album-of-before", legacy: true, published: true, mine: false, canEdit: false, photos: 135, cover: 127 });
  const stop = albumsPanel(main, { service: galleryTestService([mine, other]) });
  await settle();
  t.equal([...main.querySelectorAll("[data-album-open]")].map((link) => `${link.textContent} ${link.getAttribute("href")}`).join(" | "),
    `Open album #/photos/${mine.id} | Open album #/photos/${other.id}`, "the photographer's own, and one they may only add to");
  stop(); main.remove();
});

// ---- The browser really reads pictures here -----------------------------------------------------
// Decoding a picture, drawing it and reading a file are done away from the page's own thread:
// each such wait is wrapped in offThread (runner.js), or the headless run's clock could run out.
const pictureBytes = async (width, height, type) => {
  const canvas = document.createElement("canvas");
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext("2d");
  const shade = context.createLinearGradient(0, 0, width, height);
  shade.addColorStop(0, "#0b2a5b"); shade.addColorStop(1, "#f5c518");
  context.fillStyle = shade; context.fillRect(0, 0, width, height);
  context.fillStyle = "#ffffff"; context.fillRect(Math.round(width * 0.1), Math.round(height * 0.1), Math.round(width * 0.2), Math.round(height * 0.2));
  const blob = await offThread(new Promise((resolve) => canvas.toBlob(resolve, type, 0.9)));
  return new Uint8Array(await offThread(blob.arrayBuffer()));
};
const letters = (text) => [...text].map((character) => character.charCodeAt(0));
// An Exif part as a camera writes one: which way up, and an invented camera and place.
const cameraPart = (orientation) => {
  const payload = [...letters("Exif\0\0"), 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0,
    ...letters("INVENTED-CAMERA GPS 37.0000 N 122.0000 W INVENTED-PLACE")];
  return [0xff, 0xe1, (payload.length + 2) >> 8, (payload.length + 2) & 255, ...payload];
};
const sizeOf = async (blob) => {
  const bitmap = await offThread(createImageBitmap(blob, { imageOrientation: "from-image" }));
  const size = `${bitmap.width}x${bitmap.height}`;
  bitmap.close();
  return size;
};
const bytesOf = async (blob) => new Uint8Array(await offThread(blob.arrayBuffer()));

testAsync("[photo files] in a real browser: a camera's JPEG keeps its picture data and loses what is beside it; its small copy is the right way up", async (t) => {
  const plain = await pictureBytes(2000, 1500, "image/jpeg");
  t.equal([plain[0], plain[1], plain[2], plain[3]].join(","), "255,216,255,224", "the browser's JPEG starts with a JFIF part");
  const jfifEnd = 4 + ((plain[4] << 8) | plain[5]);
  const camera = cameraPart(6);
  const after = letters("INVENTED-VIDEO-APPENDED-AFTER-THE-PICTURE");
  const taken = Uint8Array.from([...plain.slice(0, jfifEnd), ...camera, ...plain.slice(jfifEnd), ...after]);
  const ready = await offThread(photoPrepare(new File([taken], "IMG_0001.JPG", { type: "image/jpeg" })));
  t.equal([ready.kept, ready.name, ready.full.type, ready.thumb.type].join("|"), "as it is|IMG_0001.JPG|image/jpeg|image/jpeg");
  t.equal(`${ready.width}x${ready.height}`, "1500x2000", "as it is shown: the camera was held upright");
  const full = await bytesOf(ready.full);
  t.equal(full.length, plain.length + 36, "the picture's own bytes, and 36 for which way up");
  const without = Uint8Array.from([...full.slice(0, jfifEnd), ...full.slice(jfifEnd + 36)]);
  t.assert(without.length === plain.length && without.every((byte, index) => byte === plain[index]), "byte for byte the picture the browser made");
  const text = new TextDecoder("latin1").decode(full);
  for (const gone of ["INVENTED-CAMERA", "INVENTED-PLACE", "INVENTED-VIDEO"]) t.equal(text.includes(gone), false, gone);
  // The browser shows the cleaned file upright, and the small copy is drawn upright from it.
  t.equal(await sizeOf(ready.full), "1500x2000");
  t.equal(await sizeOf(ready.thumb), "900x1200");
  t.assert(ready.thumb.size < ready.full.size, `${ready.thumb.size} < ${ready.full.size}`);
  const small = await bytesOf(ready.thumb);
  t.equal(new TextDecoder("latin1").decode(small).includes("Exif"), false, "the small copy says nothing beside the picture");
  // A picture that lies as it was taken stays as it is, without a word on which way up.
  const level = await offThread(photoPrepare(new File([plain], "level.jpg", { type: "image/jpeg" })));
  t.equal([level.full.size, `${level.width}x${level.height}`, await sizeOf(level.thumb)].join("|"), `${plain.length}|2000x1500|1200x900`);
  // A small picture is not made larger.
  const tiny = await offThread(photoPrepare(new File([await pictureBytes(300, 200, "image/jpeg")], "tiny.jpg", { type: "image/jpeg" })));
  t.equal(await sizeOf(tiny.thumb), "300x200");
});

testAsync("[photo files] in a real browser: a PNG is saved as a JPEG of the same size; what is no picture is refused", async (t) => {
  const png = await pictureBytes(800, 600, "image/png");
  t.equal([png[0], png[1], png[2], png[3]].join(","), "137,80,78,71");
  const ready = await offThread(photoPrepare(new File([png], "poster.png", { type: "image/png" })));
  t.equal([ready.kept, ready.full.type, `${ready.width}x${ready.height}`].join("|"), "converted|image/jpeg|800x600");
  const full = await bytesOf(ready.full);
  t.equal([full[0], full[1]].join(","), "255,216", "a JPEG");
  t.equal(await sizeOf(ready.full), "800x600");
  t.equal(await sizeOf(ready.thumb), "800x600");
  const refused = async (source, code, label) => {
    let caught = null;
    try { await offThread(photoPrepare(source)); } catch (error) { caught = error; }
    t.equal(caught?.code, code, label);
  };
  await refused(new File(["INVENTED TEXT, NOT A PICTURE"], "notes.txt", { type: "text/plain" }), "not_a_photo", "text");
  await refused(new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], "empty.jpg", { type: "image/jpeg" }), "not_a_photo", "a JPEG without a picture");
  await refused(new File([], "nothing.jpg", { type: "image/jpeg" }), "not_a_photo", "no bytes");
  await refused(null, "not_a_photo", "no file");
  // A file far over the limit is refused without being read.
  let read = false;
  await refused({ size: 90000000, name: "film.mov", arrayBuffer: async () => { read = true; return new ArrayBuffer(0); } }, "too_large", "90 MB");
  t.equal(read, false);
});
