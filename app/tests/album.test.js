import { albumImportLines, albumUploadSummary, albumView } from "../views/album.js";
import { albumsPanel } from "../views/albums.js";
import { photoPrepare } from "../js/photo-files.js";
import { offThread, testAsync } from "./runner.js";
import { galleryTestAlbum, galleryTestService } from "./albums.test.js";
import { sessionTestSettle, sessionTestError, sessionTestGate } from "./sessions.test.js";

// Native DOM tests for one album's page, with an invented in-memory service. Files are made
// ready and put by stand-ins, except in the last test, where the browser really decodes pictures.
const ALBUM_PAGE_BASE = "https://media.example.invalid";
const settle = async () => { for (let turn = 0; turn < 8; turn += 1) await sessionTestSettle(); };
// An import from a shared folder, as the album service reads one: waiting, unless a test says otherwise.
export function albumTestImport(number, values = {}) {
  return { id: `c04c0000-0000-4000-8000-${String(number).padStart(12, "0")}`, status: "queued", found: null, already: 0, added: 0, skipped: 0,
    problem: "", notes: [], finishedAt: "", mine: true, canStop: true, ...values };
}
// A minute ago, whenever the tests run: an import that is over is shown for a week.
const IMPORT_ENDED = new Date(Date.now() - 60000).toISOString();
// Behaves like the real service for one photographer: numbers are given once, and the photos
// that are confirmed are the album's from then on. With `start.imports` ({ importing, imports })
// it also knows imports from a shared folder, and `importer(changes, numbers)` does what the
// importer would do meanwhile: change the latest import, and add photos as the photographer's.
export function albumTestService(start = {}, overrides = {}) {
  let album = galleryTestAlbum(1, { photos: 0, cover: null, ...start.album });
  // A photo of the caller's own is theirs to remove, unless a test says otherwise.
  let photos = (start.photos || []).map((photo) => ({ removable: photo.mine === true, ...photo }));
  let unfinished = [...(start.unfinished || [])];
  let removing = [...(start.removing || [])];
  let version = 0;
  // The cover that was chosen while it is among the photos; otherwise the first photo.
  const cover = () => (photos.some((photo) => photo.number === album.cover) ? album.cover : photos.length ? photos[0].number : null);
  let next = start.next || (photos.length ? photos[photos.length - 1].number + 1 : 1);
  const uploading = start.uploading !== false;
  album = { ...album, photos: photos.length, cover: cover() };
  const imports = start.imports ? { importing: start.imports.importing !== false, imports: [...(start.imports.imports || [])] } : null;
  const listed = () => ({ importing: imports.importing, imports: imports.imports.map((one) => ({ ...one, notes: one.notes.map((note) => ({ ...note })) })) });
  const calls = { photos: [], reserve: [], confirm: [], removePhotos: [], forgetPhotos: [], save: [],
    ...(imports ? { imports: [], requestImport: [], stopImport: [] } : {}) };
  const implementations = {
    imports: async () => listed(),
    requestImport: async () => { imports.imports = [albumTestImport(90 + imports.imports.length), ...imports.imports].slice(0, 5); return listed(); },
    stopImport: async (id) => {
      imports.imports = imports.imports.map((one) => (one.id === id && ["queued", "running"].includes(one.status)
        ? { ...one, status: "stopped", canStop: false, finishedAt: IMPORT_ENDED } : one));
      return listed();
    },
    photos: async () => ({ album: { ...album }, uploading, photos: photos.map((photo) => ({ ...photo })), unfinished: [...unfinished],
      removing: [...removing] }),
    // Hidden at once; the links name the photos' files.
    removePhotos: async (_about, numbers) => {
      const named = [...numbers].sort((left, right) => left - right);
      photos = photos.filter((photo) => !named.includes(photo.number));
      removing = [...new Set([...removing, ...named])].sort((left, right) => left - right);
      album = { ...album, photos: photos.length, cover: cover() };
      return { album: { ...album }, seconds: 900, photos: named.map((number) => ({ number, full: `delete-full-${number}`, thumb: `delete-thumb-${number}` })) };
    },
    forgetPhotos: async (_about, numbers) => { removing = removing.filter((number) => !numbers.includes(number)); return { ...album }; },
    save: async (_about, details) => {
      version += 1;
      album = { ...album, cover: details.cover === undefined ? album.cover : details.cover,
        updatedAt: `2026-12-11T04:00:${String(version).padStart(2, "0")}.000001+00:00` };
      return { ...album };
    },
    reserve: async (_about, sizes) => ({ album: { ...album }, seconds: 900,
      photos: sizes.map(() => { const number = next; next += 1; return { number, full: `full-${number}`, thumb: `thumb-${number}` }; }) }),
    confirm: async (_about, arrived, failed) => {
      photos = [...photos, ...arrived.map((number) => ({ number, mine: true, removable: true }))].sort((left, right) => left.number - right.number);
      unfinished = unfinished.filter((number) => !failed.includes(number));
      album = { ...album, photos: photos.length, cover: cover() };
      return { ...album };
    },
    ...overrides,
  };
  const service = { calls };
  if (imports) {
    service.importer = (changes, numbers = []) => {
      imports.imports[0] = { ...imports.imports[0], ...changes };
      photos = [...photos, ...numbers.map((number) => ({ number, mine: true, removable: true }))].sort((left, right) => left.number - right.number);
      album = { ...album, photos: photos.length, cover: cover() };
    };
  }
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
  const deleted = [];
  const stop = albumView(main, { album: galleryTestAlbum(1).id, mediaBase: ALBUM_PAGE_BASE,
    prepare: async (one) => ({ full: { size: one.size }, thumb: { size: 10 } }),
    put: async (url, _blob, { onProgress } = {}) => { puts.push(url); if (onProgress) onProgress(1); },
    remove: async (url) => { deleted.push(url); }, ...setup, service });
  const all = (selector) => [...main.querySelectorAll(selector)];
  const view = { main, service, puts, deleted, stop, status: () => main.querySelector("[data-sessions-status]").textContent,
    // Tap a photo, as a finger does; what is selected, and the buttons that are offered for it.
    tap: async (number) => { main.querySelector(`[data-photo="${number}"] [data-album-action="pick"]`).click(); await settle(); },
    press: async (action) => { main.querySelector(`[data-album-action="${action}"]`).click(); await settle(); },
    picked: () => all('[data-photo][data-photo-picked="yes"]').map((tile) => tile.dataset.photo).join(","),
    offered: () => all("[data-album-selection] button").map((button) => button.textContent.trim()).join("|"),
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

// ---- Removing photos, the cover and the credit --------------------------------------------------
const THREE = [{ number: 1, mine: true }, { number: 2, mine: false }, { number: 3, mine: true }];

testAsync("[album] photos are selected by tapping; what is offered depends on whose they are and whose the album is", async (t) => {
  // The photographer's own published album: every photo can be selected (any of them can be the cover), their own can be removed.
  await withAlbum({ service: albumTestService({ photos: THREE, album: { published: true } }) }, async (view) => {
    t.equal(view.main.querySelector("[data-album-pick-note]").textContent, "Tap a photo to select it.");
    t.equal(view.main.querySelectorAll('[data-album-action="pick"]').length, 3);
    t.equal(view.main.querySelector("[data-album-selection]"), null, "nothing is selected at first");
    const first = view.main.querySelector('[data-photo="1"] [data-album-action="pick"]');
    t.equal([first.getAttribute("aria-label"), first.getAttribute("aria-pressed"), first.type].join("|"), "Photo 1|false|button");
    t.equal(view.main.querySelector('[data-photo="1"] [data-photo-cover]').textContent, "Cover", "the album's cover is marked");
    t.equal(view.main.querySelectorAll("[data-photo-cover]").length, 1);
    await view.tap(1);
    t.equal(view.picked(), "1");
    t.equal(first.getAttribute("aria-pressed"), "true");
    t.equal(view.main.querySelector("[data-album-selected]").textContent, "Selected: 1");
    t.equal(view.main.querySelector("[data-album-selection]").getAttribute("aria-label"), "Selected photos");
    t.equal(view.offered(), "Remove|Clear selection", "the cover is not offered as cover again");
    await view.tap(3);
    t.equal([view.picked(), view.main.querySelector("[data-album-selected]").textContent, view.offered()].join(" / "), "1,3 / Selected: 2 / Remove|Clear selection");
    // Somebody else's photo among them: nothing is removed.
    await view.tap(2);
    t.equal(view.picked(), "1,2,3");
    t.equal(view.offered(), "Clear selection");
    t.equal(view.main.querySelector("[data-album-not-removable]").textContent, "A photo is removed by whoever uploaded it, or by an admin.");
    // Tapped again, a photo is no longer selected.
    await view.tap(1); await view.tap(3);
    t.equal([view.picked(), view.offered()].join(" / "), "2 / Use as cover|Clear selection", "one photo of an album that may be changed can be made its cover");
    await view.press("unpick");
    t.equal(view.picked(), "");
    t.equal(view.main.querySelector("[data-album-selection]"), null);
    t.equal(first.getAttribute("aria-pressed"), "false");
    t.equal(view.service.calls.removePhotos.length + view.service.calls.save.length, 0, "selecting sends nothing");
  });
  // Somebody else's album: only the caller's own photos can be selected, and only to remove them.
  await withAlbum({ service: albumTestService({ photos: THREE, album: { published: true, mine: false, canEdit: false } }) }, async (view) => {
    t.equal([...view.main.querySelectorAll('[data-album-action="pick"]')].map((button) => button.closest("[data-photo]").dataset.photo).join(","), "1,3");
    t.equal(view.main.querySelector('[data-photo="2"] img') !== null && view.main.querySelector('[data-photo="2"] button') === null, true,
      "a photo nothing can be done with is a picture, not a button");
    await view.tap(3);
    t.equal(view.offered(), "Remove|Clear selection", "no cover is chosen for an album that is not the caller's to change");
  });
  // An album of before, for a photographer: nothing to select, and no word about selecting.
  await withAlbum({ service: albumTestService({ photos: [{ number: 1, mine: false }, { number: 2, mine: false }],
    album: { legacy: true, published: true, mine: false, canEdit: false } }) }, async (view) => {
    t.equal(view.main.querySelectorAll('[data-album-action="pick"]').length, 0);
    t.equal(view.main.querySelector("[data-album-pick-note]"), null);
  });
  // For an admin every photo is theirs to remove.
  await withAlbum({ service: albumTestService({ photos: [{ number: 1, mine: false, removable: true }, { number: 2, mine: false, removable: true }],
    album: { legacy: true, published: true, mine: false, canEdit: false } }) }, async (view) => {
    await view.tap(1); await view.tap(2);
    t.equal(view.offered(), "Remove|Clear selection");
  });
});

testAsync("[album] removing photos asks first, deletes their files, and takes them off the page", async (t) => {
  await withAlbum({ service: albumTestService({ photos: THREE, album: { published: true } }) }, async (view) => {
    await view.tap(1); await view.tap(3);
    await view.press("take-out");
    const question = view.main.querySelector('[data-album-confirm="remove"]');
    t.equal(question.querySelector("p").textContent, "Remove the selected photos? They are deleted from the gallery and cannot be brought back.");
    t.equal(view.offered(), "Remove|Cancel");
    t.equal(document.activeElement.textContent.trim(), "Cancel", "the careful answer has the keyboard");
    t.equal(view.service.calls.removePhotos.length, 0, "asking removes nothing");
    await view.press("take-out-no");
    t.equal([view.offered(), view.picked()].join(" / "), "Remove|Clear selection / 1,3", "Cancel leaves the photos selected");
    await view.press("take-out");
    await view.press("take-out-yes");
    // The database hid them, their files were deleted (the small copy first), and the database forgot them.
    t.equal(JSON.stringify(view.service.calls.removePhotos[0][1]), "[1,3]");
    t.equal([...view.deleted].sort().join(","), "delete-full-1,delete-full-3,delete-thumb-1,delete-thumb-3");
    for (const number of [1, 3]) {
      t.assert(view.deleted.indexOf(`delete-thumb-${number}`) < view.deleted.indexOf(`delete-full-${number}`), `photo ${number}: the small copy first`);
    }
    t.equal(JSON.stringify(view.service.calls.forgetPhotos[0][1]), "[1,3]");
    t.assert(view.service.calls.removePhotos[0][2].signal instanceof AbortSignal, "the calls carry a signal the database's client can take");
    t.equal(view.tiles(), "2");
    t.equal(view.main.querySelector("[data-album-count]").textContent, "1 photo");
    t.equal(view.status(), "Photos removed: 2.");
    t.equal(view.main.querySelector("[data-album-selection]"), null);
    t.equal(view.main.querySelector("[data-album-removing]"), null);
    t.equal(view.main.querySelector('[data-photo="2"] [data-photo-cover]').textContent, "Cover", "the album shows its first photo as cover again");
    t.equal(view.service.calls.photos.length, 1, "the album is not read again for a removal that was confirmed");
  });
  // A file that cannot be deleted: its photo stays hidden, and the page offers to finish.
  let stuck = true;
  const deleted = [];
  const remove = async (url) => { if (stuck && url === "delete-full-3") throw sessionTestError("upload_failed"); deleted.push(url); };
  await withAlbum({ service: albumTestService({ photos: THREE, album: { published: true } }), remove }, async (view) => {
    await view.tap(1); await view.tap(3);
    await view.press("take-out");
    await view.press("take-out-yes");
    t.equal(JSON.stringify(view.service.calls.forgetPhotos.map((call) => call[1])), "[[1]]", "only the photo whose files are gone is forgotten");
    t.equal(view.error(), "Photos removed: 1. Still to finish: 1.");
    t.equal(view.tiles(), "2", "both are off the page: the database hid them");
    const block = view.main.querySelector("[data-album-removing]");
    t.equal(block.querySelector("[data-album-removing-count]").textContent, "Photos that are hidden and whose files are still to delete: 1.");
    t.equal(view.buttons(block), "Finish removing");
    stuck = false;
    await view.press("finish");
    t.equal(JSON.stringify(view.service.calls.removePhotos.map((call) => call[1])), "[[1,3],[3]]", "the database is asked for links again");
    t.equal(JSON.stringify(view.service.calls.forgetPhotos.map((call) => call[1])), "[[1],[3]]");
    t.equal(deleted.filter((url) => url.endsWith("-3")).join(","), "delete-thumb-3,delete-thumb-3,delete-full-3");
    t.equal(view.status(), "The removal is finished.");
    t.equal(view.main.querySelector("[data-album-removing]"), null);
  });
  // A removal that was left unfinished earlier is offered when the page opens.
  await withAlbum({ service: albumTestService({ photos: [{ number: 1, mine: true }], removing: [5, 6] }) }, async (view) => {
    t.equal(view.main.querySelector("[data-album-removing-count]").textContent, "Photos that are hidden and whose files are still to delete: 2.");
    await view.press("finish");
    t.equal(JSON.stringify(view.service.calls.removePhotos[0][1]), "[5,6]");
    t.equal(view.status(), "The removal is finished.");
    t.equal(view.tiles(), "1");
  });
});

testAsync("[album] a removal the database refuses says why; where the page may be out of date it reads the album again", async (t) => {
  for (const [code, message, reloads] of [
    ["last_photo", "A published album keeps at least one photo. Take the album down first, on the Photos page.", false],
    ["not_set_up", "Removing photos is not switched on.", false],
    ["conflict", "These photos changed, or are gone. The album is reloaded.", true],
    ["access_denied", "You may not remove these photos. The album is reloaded.", true],
    ["unconfirmed", "We could not confirm the removal. The album is reloaded; check it before trying again.", true]]) {
    const service = albumTestService({ photos: [{ number: 1, mine: true }], album: { published: true } },
      { removePhotos: async () => { throw sessionTestError(code); } });
    await withAlbum({ service }, async (view) => {
      await view.tap(1);
      await view.press("take-out");
      await view.press("take-out-yes");
      t.equal(view.error(), message, code);
      t.equal(view.tiles(), "1", code);
      t.equal(view.deleted.length, 0, code);
      t.equal(view.service.calls.photos.length, reloads ? 2 : 1, code);
      t.equal(view.main.querySelector('[data-album-confirm="remove"]'), null, "the question is closed: " + code);
    });
  }
  // The files were deleted and the database did not confirm: the photo stays hidden and to finish, and the album is read again.
  const service = albumTestService({ photos: THREE, album: { published: true } }, { forgetPhotos: async () => { throw sessionTestError("unconfirmed"); } });
  await withAlbum({ service }, async (view) => {
    await view.tap(1);
    await view.press("take-out");
    await view.press("take-out-yes");
    t.equal(view.error(), "We could not confirm the removal. The album is reloaded; check it before trying again.");
    t.equal(view.service.calls.photos.length, 2);
    t.equal(view.tiles(), "2,3");
    t.equal(view.main.querySelector("[data-album-removing-count]").textContent, "Photos that are hidden and whose files are still to delete: 1.");
  });
});

testAsync("[album] one photo is made the album's cover; the credit says who the photos are by", async (t) => {
  await withAlbum({ service: albumTestService({ photos: THREE, album: { published: true, competition: "Invented Cup", credit: "Pat Example, Sam Example" } }) }, async (view) => {
    const credit = view.main.querySelector("[data-album-credit]");
    t.equal(credit.textContent.replace(/\s+/g, " ").trim(), "Photos by Pat Example, Sam Example");
    t.equal(credit.querySelector('[translate="no"]').textContent, "Pat Example, Sam Example", "the names are the people's own");
    await view.tap(3);
    t.equal(view.offered(), "Use as cover|Remove|Clear selection");
    await view.press("cover");
    const sent = view.service.calls.save[0];
    t.equal(JSON.stringify(sent[1]), JSON.stringify({ title: "Invented Album 1", played_on: "2026-12-05", competition: "Invented Cup", cover: 3 }),
      "the album's details as they are, and the cover: no word on the credit");
    t.equal(sent[0].id, galleryTestAlbum(1).id);
    t.equal(view.status(), "The cover was changed.");
    t.equal([...view.main.querySelectorAll("[data-photo-cover]")].map((mark) => mark.closest("[data-photo]").dataset.photo).join(","), "3");
    t.equal(view.picked(), "", "the selection is cleared");
    // The next change is sent with the album's new version.
    await view.tap(2);
    await view.press("cover");
    t.equal(view.service.calls.save[1][0].updatedAt, "2026-12-11T04:00:01.000001+00:00");
    t.equal(view.service.calls.save[1][1].cover, 2);
  });
  // No credit: no line. An album that changed meanwhile is read again.
  const service = albumTestService({ photos: THREE }, { save: async () => { throw sessionTestError("conflict"); } });
  await withAlbum({ service }, async (view) => {
    t.equal(view.main.querySelector("[data-album-credit]"), null);
    await view.tap(2);
    await view.press("cover");
    t.equal(view.error(), "This album changed, or is gone. The album is reloaded.");
    t.equal(view.service.calls.photos.length, 2);
  });
  await withAlbum({ service: albumTestService({ photos: THREE }, { save: async () => { throw sessionTestError("unconfirmed"); } }) }, async (view) => {
    await view.tap(2);
    await view.press("cover");
    t.equal(view.error(), "The cover could not be changed. The album is reloaded; check it and try again.");
  });
});

// ---- Importing from a shared Google Drive folder ------------------------------------------------
const IMPORT_FOLDER = "1INVENTEDfolder_0000000000-0000001";
const IMPORT_LINK = `https://drive.google.com/drive/folders/${IMPORT_FOLDER}?usp=sharing`;
// What the page runs later is kept, and run when a test says so.
function importClock() {
  const looks = [];
  return { looks, wait: (run, milliseconds) => { const look = { run, milliseconds, off: false }; looks.push(look); return () => { look.off = true; }; },
    // Run the look that waits, as the clock would.
    next: async () => { const look = looks.filter((item) => !item.off && !item.ran).pop(); look.ran = true; look.run(); await settle(); },
    waiting: () => looks.filter((item) => !item.off && !item.ran).length };
}
const importCard = (view) => {
  const card = view.main.querySelector("[data-album-drive-state]");
  return card ? `${card.dataset.albumDriveState}: ${[...card.querySelectorAll("[data-album-drive-line]")].map((line) => line.textContent).join(" / ")}` : "";
};
const importButtons = (view) => [...view.main.querySelectorAll("[data-album-drive-state] button, [data-album-drive-form] button")]
  .map((button) => button.textContent.trim()).join("|");
async function typeLink(view, text, submit = true) {
  const field = view.main.querySelector("[data-album-drive-link]");
  field.value = text;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  if (submit) view.main.querySelector("[data-album-drive-form]").requestSubmit();
  await settle();
}

testAsync("[album] importing from a Google Drive folder is offered where the database says it is set up, and nowhere else", async (t) => {
  // A service from before importing, importing that is not set up, and an album without uploading: no field.
  for (const [label, service] of [["a service without imports", albumTestService()],
    ["importing is not set up", albumTestService({ imports: { importing: false } })],
    ["uploading is not set up", albumTestService({ uploading: false, imports: { importing: false } })]]) {
    await withAlbum({ service }, async (view) => {
      t.equal(view.main.querySelector("[data-album-drive-form]"), null, label);
      t.equal(view.main.querySelector("[data-album-drive-state]"), null, label);
      t.equal(view.error(), "", label);
    });
  }
  // The imports cannot be read (a database from before importing): the page is as it is without them.
  await withAlbum({ service: albumTestService({ imports: {} }, { imports: async () => { throw sessionTestError("load_failed"); } }) }, async (view) => {
    t.equal(view.main.querySelector("[data-album-drive-form]"), null);
    t.equal(view.error(), "");
    t.assert(view.main.querySelector('[data-album-action="choose"]'), "Add photos is there as before");
  });
  const clock = importClock();
  await withAlbum({ service: albumTestService({ imports: {} }), wait: clock.wait }, async (view) => {
    const form = view.main.querySelector("[data-album-drive-form]");
    t.assert(form && view.main.querySelector("[data-album-add]").contains(form), "the field stands with Add photos");
    t.assert(form.compareDocumentPosition(view.main.querySelector('[data-album-action="choose"]')) & Node.DOCUMENT_POSITION_PRECEDING, "below it");
    const field = form.querySelector("[data-album-drive-link]");
    t.equal(form.querySelector("label").textContent, "Or add photos from a Google Drive folder");
    t.equal(form.querySelector("label").htmlFor, field.id);
    t.equal([field.type, field.getAttribute("translate"), field.getAttribute("autocomplete"), field.getAttribute("spellcheck"), field.maxLength].join("|"), "url|no|off|false|2000");
    t.equal(field.getAttribute("aria-describedby"), "album-drive-help");
    t.equal(view.main.querySelector("#album-drive-help").textContent,
      "Share the folder with “Anyone with the link” and paste its link. The photos are added in the background: it starts within a minute, and a hundred photos take about five minutes. You can close this page. Photos in folders inside it are not imported.");
    t.equal(importButtons(view), "Import");
    t.equal(form.hasAttribute("novalidate"), true, "the page says what is wrong with a link, not the browser");
    t.equal(view.main.querySelector("[data-album-drive-state]"), null, "no import yet: nothing is said about one");
    t.equal(view.service.calls.imports.length, 1, "how the imports stand was read once");
    t.equal(JSON.stringify(view.service.calls.imports[0][0]), JSON.stringify(galleryTestAlbum(1).id));
    t.equal(clock.waiting(), 0, "nothing waits or is at work: the page does not look again");
  });
});

testAsync("[album] a link that is not a folder's is refused at its field", async (t) => {
  await withAlbum({ service: albumTestService({ imports: {} }), wait: importClock().wait }, async (view) => {
    const field = () => view.main.querySelector("[data-album-drive-link]");
    const wrong = () => view.main.querySelector("[data-album-drive-error]")?.textContent || "";
    await typeLink(view, "   ");
    t.equal(wrong(), "Paste the link of a Google Drive folder.");
    t.equal(field().getAttribute("aria-invalid"), "true");
    t.equal(field().getAttribute("aria-describedby"), "album-drive-help album-drive-error");
    t.equal(document.activeElement, field(), "the keyboard is in the field");
    // Typing takes the message back.
    await typeLink(view, "https://drive.google.com/file/d/1INVENTEDfile_000000000000000001/view?usp=sharing", false);
    t.equal(wrong(), "");
    t.equal(field().hasAttribute("aria-invalid"), false);
    t.equal(field().getAttribute("aria-describedby"), "album-drive-help");
    await typeLink(view, "https://drive.google.com/file/d/1INVENTEDfile_000000000000000001/view?usp=sharing");
    t.equal(wrong(), "That is a link to one file. Paste the link of the folder that holds the photos.");
    t.equal(field().value, "https://drive.google.com/file/d/1INVENTEDfile_000000000000000001/view?usp=sharing");
    await typeLink(view, "https://invented.example/album");
    t.equal(wrong(), "That is not a link to a Google Drive folder. In Google Drive, open the folder, choose Share, then Copy link.");
    await typeLink(view, IMPORT_FOLDER);
    t.equal(wrong(), "That is not a link to a Google Drive folder. In Google Drive, open the folder, choose Share, then Copy link.");
    t.equal(view.service.calls.requestImport.length, 0, "nothing was asked of the database");
    t.equal(view.error(), "", "what is wrong is said at the field, not at the top of the page");
  });
});

testAsync("[album] a folder's link asks for the import; the page then reads how it stands, and the photos it adds join the page", async (t) => {
  const clock = importClock();
  const service = albumTestService({ photos: [{ number: 1, mine: true }], imports: {} });
  await withAlbum({ service, wait: clock.wait }, async (view) => {
    await typeLink(view, `  ${IMPORT_LINK} `);
    t.equal(JSON.stringify(service.calls.requestImport.map((call) => call.slice(0, 2))),
      JSON.stringify([[galleryTestAlbum(1).id, { folder: IMPORT_FOLDER, resourceKey: "" }]]), "the folder's id is sent, and nothing else of the link");
    t.equal(view.status(), "The import was asked for. The photos arrive in the background.");
    t.equal(view.main.querySelector("[data-album-drive-form]"), null, "one import at a time: the field is away while it waits");
    t.equal(importCard(view), "queued: Import from Google Drive: waiting to start. It usually starts within a minute. If it has not started after five minutes, stop it and import again.");
    t.equal(importButtons(view), "Refresh|Stop the import");
    t.equal(document.activeElement, view.main.querySelector('[data-album-action="drive-refresh"]'), "the keyboard is on what can be done next");
    t.equal(clock.waiting(), 1);
    t.equal(clock.looks[clock.looks.length - 1].milliseconds, 15000, "the page looks again in fifteen seconds");
    t.equal(service.calls.photos.length, 1, "the photos are not read again for an import that added none");
    // The importer takes it, and reads the folder.
    service.importer({ status: "running" });
    await clock.next();
    t.equal(importCard(view), "running: Import from Google Drive: reading the folder.");
    service.importer({ found: 7, already: 1 });
    await clock.next();
    t.equal(importCard(view), "running: Import from Google Drive: 0 of 6 added so far.");
    t.equal(service.calls.photos.length, 1);
    // Two photos arrive: the album is read again, quietly, and they are on the page.
    service.importer({ added: 2 }, [2, 3]);
    await clock.next();
    t.equal(importCard(view), "running: Import from Google Drive: 2 of 6 added so far.");
    t.equal(view.tiles(), "1,2,3");
    t.equal(view.main.querySelector("[data-album-count]").textContent, "3 photos");
    t.equal(service.calls.photos.length, 2);
    t.equal(view.status(), "The import was asked for. The photos arrive in the background.", "the page does not say Loading while it reads");
    t.equal(clock.waiting(), 1);
    // It ends: what was added and what was not is said, the field is back, and the page stops looking.
    service.importer({ status: "done", added: 5, skipped: 1, canStop: false, finishedAt: new Date(Date.now() - 1000).toISOString(),
      notes: [{ name: "Invented clip.MOV", reason: "not_a_photo" }] }, [4, 5, 6]);
    await clock.next();
    t.equal(importCard(view), "done: Import from Google Drive: done. Photos added: 5. / Already in the album: 1. / Not added: 1.");
    t.equal(view.status(), "Import from Google Drive: done. Photos added: 5.", "the page says that the import it watched has ended");
    t.equal([...view.main.querySelectorAll("[data-album-drive-notes] li")].map((item) => [...item.children].map((child) => child.textContent).join(" | ")).join("; "),
      "Invented clip.MOV | not a photo");
    t.equal(view.main.querySelector("[data-album-drive-notes] li span").getAttribute("translate"), "no", "a file's name is not put into Chinese");
    t.equal(view.tiles(), "1,2,3,4,5,6");
    t.assert(view.main.querySelector("[data-album-drive-form]"), "the field is back");
    t.equal(view.main.querySelector("[data-album-drive-link]").value, "", "and empty");
    t.equal(importButtons(view), "Import");
    t.equal(clock.waiting(), 0);
    t.equal(view.error(), "");
  });
});

testAsync("[album] an import is stopped by whoever may stop it; what it added stays", async (t) => {
  const clock = importClock();
  const running = albumTestImport(7, { status: "running", found: 9, already: 0, added: 2 });
  const service = albumTestService({ photos: [{ number: 1, mine: true }, { number: 2, mine: true }], imports: { imports: [running] } });
  await withAlbum({ service, wait: clock.wait }, async (view) => {
    t.equal(importCard(view), "running: Import from Google Drive: 2 of 9 added so far.");
    t.equal(importButtons(view), "Refresh|Stop the import");
    t.equal(clock.waiting(), 1, "an import at work is looked at again");
    await view.press("drive-stop");
    t.equal(JSON.stringify(service.calls.stopImport.map((call) => call[0])), JSON.stringify([running.id]));
    t.equal(view.status(), "The import was stopped.");
    t.equal(importCard(view), "stopped: Import from Google Drive: stopped. / Photos added before that: 2.");
    t.equal(view.tiles(), "1,2");
    t.assert(view.main.querySelector("[data-album-drive-form]"), "another import can be asked for");
    t.equal(clock.waiting(), 0, "the look that waited was called off");
  });
  // Somebody else's import: it is shown, with Refresh, and without Stop.
  await withAlbum({ service: albumTestService({ imports: { imports: [albumTestImport(8, { status: "running", found: 3, mine: false, canStop: false })] } }),
    wait: importClock().wait }, async (view) => {
    t.equal(importButtons(view), "Refresh");
    t.equal(view.main.querySelector("[data-album-drive-form]"), null);
  });
  // It had ended a moment before the button was pressed.
  const ended = albumTestService({ imports: { imports: [albumTestImport(9, { status: "running", found: 3, added: 1 })] } },
    { stopImport: async (id) => ({ importing: true, imports: [albumTestImport(9, { id, status: "done", found: 3, added: 3, canStop: false,
      finishedAt: new Date().toISOString() })] }) });
  await withAlbum({ service: ended, wait: importClock().wait }, async (view) => {
    await view.press("drive-stop");
    t.equal(view.status(), "The import had already ended.");
    t.equal(importCard(view), "done: Import from Google Drive: done. Photos added: 3.");
  });
  // Refresh reads how the import stands at once. An import that failed meanwhile is said as a problem.
  const fresh = albumTestService({ imports: { imports: [albumTestImport(10)] } });
  await withAlbum({ service: fresh, wait: importClock().wait }, async (view) => {
    fresh.importer({ status: "running", found: 4 });
    await view.press("drive-refresh");
    t.equal(importCard(view), "running: Import from Google Drive: 0 of 4 added so far.");
    t.equal(fresh.calls.imports.length, 2);
    t.equal(view.status(), "", "an import that goes on is not announced again and again");
    fresh.importer({ status: "failed", problem: "folder_not_shared", found: 0, canStop: false, finishedAt: IMPORT_ENDED });
    await view.press("drive-refresh");
    t.equal(importCard(view), "failed: Import from Google Drive: the folder could not be opened. In Google Drive, share it with “Anyone with the link”, then import again.");
    t.equal(view.error(), "Import from Google Drive: the folder could not be opened. In Google Drive, share it with “Anyone with the link”, then import again.");
  });
  // An import that was over when the page was opened is shown, and not announced.
  await withAlbum({ service: albumTestService({ imports: { imports: [albumTestImport(13, { status: "done", found: 2, added: 2, canStop: false, finishedAt: IMPORT_ENDED })] } }),
    wait: importClock().wait }, async (view) => {
    t.equal(importCard(view), "done: Import from Google Drive: done. Photos added: 2.");
    t.equal(view.status() + view.error(), "");
  });
});

testAsync("[album] what the database refuses when an import is asked for or stopped is said, and the page reads how the imports stand", async (t) => {
  for (const [code, said, reads] of [
    ["import_busy", "This album already has an import under way.", true],
    ["too_many_imports", "You have three imports under way. Wait for one to end.", false],
    ["not_set_up", "Importing is not switched on.", false],
    ["access_denied", "You may not add photos to this album.", false],
    ["conflict", "This album changed, or is gone. Reload the page.", true],
    ["busy", "A change is already in progress. Wait for its result.", false],
    ["unconfirmed", "We could not confirm that. Check below how the import stands before trying again.", true],
    ["load_failed", "We could not confirm that. Check below how the import stands before trying again.", true],
  ]) {
    const service = albumTestService({ imports: {} }, { requestImport: async () => { throw sessionTestError(code); } });
    await withAlbum({ service, wait: importClock().wait }, async (view) => {
      await typeLink(view, IMPORT_LINK);
      t.equal(view.error(), said, code);
      t.equal(service.calls.imports.length, reads ? 2 : 1, `${code}: how the imports stand is ${reads ? "read again" : "not read again"}`);
      t.equal(view.main.querySelector("[data-album-drive-link]").value, IMPORT_LINK, `${code}: the link stays in the field`);
      t.equal(view.main.querySelector('[data-album-action="drive"]').disabled, false, `${code}: it can be tried again`);
    });
  }
  // Somebody else asked a moment before: the page then shows their import in place of the field.
  let asked = false;
  const raced = albumTestService({ imports: {} }, {
    imports: async () => ({ importing: true, imports: asked ? [albumTestImport(11, { mine: false, canStop: false })] : [] }),
    requestImport: async () => { asked = true; throw sessionTestError("import_busy"); } });
  await withAlbum({ service: raced, wait: importClock().wait }, async (view) => {
    await typeLink(view, IMPORT_LINK);
    t.equal(view.error(), "This album already has an import under way.");
    t.equal(importCard(view), "queued: Import from Google Drive: waiting to start. It usually starts within a minute. If it has not started after five minutes, stop it and import again.");
    t.equal(view.main.querySelector("[data-album-drive-form]"), null);
  });
  // A page that was left says nothing.
  const left = albumTestService({ imports: {} }, { requestImport: async () => { throw sessionTestError("stale_request"); } });
  await withAlbum({ service: left, wait: importClock().wait }, async (view) => {
    await typeLink(view, IMPORT_LINK);
    t.equal(view.error(), "");
  });
  // Stopping that the database refuses: said, and how the import stands is read again.
  const refused = albumTestService({ imports: { imports: [albumTestImport(12, { status: "running", found: 2 })] } },
    { stopImport: async () => { throw sessionTestError("access_denied"); } });
  await withAlbum({ service: refused, wait: importClock().wait }, async (view) => {
    await view.press("drive-stop");
    t.equal(view.error(), "You may not add photos to this album.");
    t.equal(refused.calls.imports.length, 2);
    t.equal(importButtons(view), "Refresh|Stop the import");
  });
});

testAsync("[album] how an import stands, and how it ended, in sentences", async (t) => {
  const lines = (values) => albumImportLines(albumTestImport(1, values)).join(" / ");
  t.equal(lines({}), "Import from Google Drive: waiting to start. It usually starts within a minute. If it has not started after five minutes, stop it and import again.");
  t.equal(lines({ status: "running" }), "Import from Google Drive: reading the folder.");
  t.equal(lines({ status: "running", found: 159, already: 0, added: 12 }), "Import from Google Drive: 12 of 159 added so far.");
  t.equal(lines({ status: "running", found: 159, already: 126, added: 3 }), "Import from Google Drive: 3 of 33 added so far.");
  t.equal(lines({ status: "running", found: 0, already: 0, added: 0 }), "Import from Google Drive: 0 of 0 added so far.");
  const done = { status: "done", canStop: false, finishedAt: IMPORT_ENDED };
  t.equal(lines({ ...done, found: 159, added: 159 }), "Import from Google Drive: done. Photos added: 159.");
  t.equal(lines({ ...done, found: 1, added: 1 }), "Import from Google Drive: done. Photos added: 1.");
  t.equal(lines({ ...done, found: 162, already: 126, added: 33, skipped: 3 }), "Import from Google Drive: done. Photos added: 33. / Already in the album: 126. / Not added: 3.");
  t.equal(lines({ ...done, found: 0 }), "Import from Google Drive: the folder is empty.");
  t.equal(lines({ ...done, found: 126, already: 126 }), "Import from Google Drive: nothing new. The album already has the folder's photos.");
  t.equal(lines({ ...done, found: 4, skipped: 4 }), "Import from Google Drive: no photo was added. / Not added: 4.");
  t.equal(lines({ ...done, found: 130, already: 126, skipped: 4 }), "Import from Google Drive: no photo was added. / Not added: 4.");
  t.equal(lines({ ...done, status: "stopped", found: 9, added: 0 }), "Import from Google Drive: stopped.");
  t.equal(lines({ ...done, status: "stopped", found: 9, added: 4, skipped: 1 }), "Import from Google Drive: stopped. / Photos added before that: 4. / Not added: 1.");
  for (const [problem, said] of [
    ["folder_not_shared", "Import from Google Drive: the folder could not be opened. In Google Drive, share it with “Anyone with the link”, then import again."],
    ["not_a_folder", "Import from Google Drive: that link is not a folder. Paste the link of the folder that holds the photos."],
    ["drive_refused", "Import from Google Drive: Google Drive did not answer. Import again in a few minutes."],
    ["drive_unreachable", "Import from Google Drive: Google Drive did not answer. Import again in a few minutes."],
    ["not_allowed", "Import from Google Drive: stopped, because you may no longer add photos to this album."],
    ["album_full", "Import from Google Drive: stopped, because the album has its 9,999 photos."],
    ["too_many_uploads", "Import from Google Drive: stopped, because too many photos were on their way. Import again when your uploads are done."],
    ["storage_missing", "Import from Google Drive: stopped, because uploading is switched off."],
    ["something_new", "Import from Google Drive: it failed. Import again."], ["", "Import from Google Drive: it failed. Import again."]]) {
    t.equal(lines({ ...done, status: "failed", problem, found: 0 }), said, problem);
  }
  t.equal(lines({ ...done, status: "failed", problem: "album_full", found: 9, added: 2 }),
    "Import from Google Drive: stopped, because the album has its 9,999 photos. / Photos added before that: 2.");
  // On the page: each file that was not added, with the reason; beyond fifty, how many more.
  const notes = [["Raw", "a_folder", "a folder: what is inside a folder is not imported"], ["Invented clip.MOV", "not_a_photo", "not a photo"],
    ["Invented large.jpg", "too_large", "over 40 MB"], ["Invented wide.png", "too_many_pixels", "could not be converted"],
    ["Invented odd.heic", "cannot_convert", "could not be converted"], ["Invented gone.jpg", "cannot_read", "could not be read"],
    ["Invented late.jpg", "cannot_store", "could not be stored"], ["Invented other.jpg", "something_new", "not added"]];
  const ended = albumTestImport(2, { ...done, finishedAt: new Date(Date.now() - 3600000).toISOString(), found: 20, added: 10, skipped: 10,
    notes: notes.map(([name, reason]) => ({ name, reason })) });
  await withAlbum({ service: albumTestService({ imports: { imports: [ended] } }), wait: importClock().wait }, async (view) => {
    t.equal([...view.main.querySelectorAll("[data-album-drive-notes] li")].map((item) => [...item.children].map((child) => child.textContent).join(" | ")).join("; "),
      notes.map(([name, , said]) => `${name} | ${said}`).join("; "));
    t.equal(view.main.querySelector("[data-album-drive-more]").textContent, "And 2 more.");
    t.equal(importButtons(view), "Import", "an import that is over has no buttons of its own");
    t.assert(view.main.querySelector("[data-album-drive-form]"), "and the field is there for the next one");
  });
  // An import that ended more than seven days ago is not spoken of any more; one of six days ago is.
  const week = 7 * 86400000;
  const moment = Date.parse("2026-12-11T12:00:00Z");
  for (const [ago, shown] of [[week + 60000, false], [week - 60000, true]]) {
    const old = albumTestImport(3, { ...done, found: 3, added: 3, finishedAt: new Date(moment - ago).toISOString() });
    await withAlbum({ service: albumTestService({ imports: { imports: [old] } }), wait: importClock().wait, now: () => moment }, async (view) => {
      t.equal(Boolean(view.main.querySelector("[data-album-drive-state]")), shown, `${Math.round(ago / 3600000)} hours ago`);
      t.assert(view.main.querySelector("[data-album-drive-form]"), "the field is there either way");
    });
  }
});

testAsync("[album] while photos are uploading no import is asked for; leaving the page calls off the next look", async (t) => {
  const gate = sessionTestGate();
  const clock = importClock();
  const service = albumTestService({ imports: {} });
  await withAlbum({ service, wait: clock.wait, put: async () => { await gate.promise; } }, async (view) => {
    await view.choose([file("Invented-1.jpg")]);
    t.equal(view.main.querySelector('[data-album-action="drive"]').disabled, true, "uploading: Import waits");
    await typeLink(view, IMPORT_LINK);
    t.equal(service.calls.requestImport.length, 0);
    gate.resolve();
    await settle();
    t.equal(view.main.querySelector('[data-album-action="drive"]').disabled, false, "the uploads are done: Import can be pressed");
    t.equal(view.main.querySelector("[data-album-drive-link]").value, IMPORT_LINK, "the link that was typed is still there");
    await typeLink(view, IMPORT_LINK);
    t.equal(service.calls.requestImport.length, 1);
    t.equal(clock.waiting(), 1);
    view.stop();
    t.equal(clock.waiting(), 0, "the page was left: it does not look again");
  });
});

