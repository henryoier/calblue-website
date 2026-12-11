import { albumCountText, albumsPanel } from "../views/albums.js";
import { photosView } from "../views/photos.js";
import { html, mount } from "../js/dom.js";
import { createNotice } from "../js/notice.js";
import { testAsync } from "./runner.js";
import { photoTestService } from "./photos.test.js";
import { sessionTestSettle, sessionTestError, sessionTestGate } from "./sessions.test.js";

// Native DOM tests for the albums on the Photos page, with an invented in-memory service.
const albumId = (number) => `c0490000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const ALBUM_TEST_BASE = "https://media.example.invalid";
export function galleryTestAlbum(number, values = {}) {
  return { id: albumId(number), slug: `2026-12-05-invented-album-${number}`, title: `Invented Album ${number}`, competition: "Invented Cup",
    playedOn: "2026-12-05", photos: 0, cover: null, legacy: false, published: false, mine: true, canEdit: true,
    updatedAt: "2026-12-11T02:55:05.651337+00:00", credit: "", creditWritten: "", ...values };
}
// Behaves like the real service for one photographer: an album is created as a draft, changed,
// published, taken down and deleted, and each change gives the album a new version.
export function galleryTestService(albums = [], overrides = {}) {
  let held = albums.map((album) => ({ ...album }));
  let made = 100;
  let tick = 0;
  // A test that hands in `imports` gets a service that knows imports from a shared folder.
  const calls = { list: [], create: [], save: [], publish: [], remove: [], ...(overrides.imports ? { imports: [], requestImport: [] } : {}) };
  const line = (text) => String(text || "").replace(/\s+/g, " ").trim();
  const changed = (album, values) => {
    const saved = { ...held.find((one) => one.id === album.id), ...values, updatedAt: `2026-12-11T03:00:${String(++tick).padStart(2, "0")}.000001+00:00` };
    held = held.map((one) => (one.id === saved.id ? saved : one));
    return { ...saved };
  };
  const implementations = {
    list: async () => held.map((album) => ({ ...album })),
    create: async (details) => {
      const album = galleryTestAlbum(++made, { title: line(details.title), playedOn: details.played_on, competition: line(details.competition),
        credit: line(details.credit), creditWritten: line(details.credit) });
      held = [album, ...held];
      return { ...album };
    },
    // A written credit is the album's credit; an empty one gives the uploaders' names, which this double calls "Invented Uploader".
    save: async (album, details) => changed(album, { title: line(details.title), playedOn: details.played_on, competition: line(details.competition),
      ...(details.credit === undefined ? {} : { creditWritten: line(details.credit),
        credit: line(details.credit) || (held.find((one) => one.id === album.id).photos ? "Invented Uploader" : "") }) }),
    publish: async (album, published) => changed(album, { published }),
    remove: async (album) => { held = held.filter((one) => one.id !== album.id); return album.id; },
    ...overrides,
  };
  const service = { calls, held: () => held.map((album) => ({ ...album })) };
  for (const name of Object.keys(calls)) service[name] = (...args) => {
    calls[name].push(args);
    return Promise.resolve().then(() => implementations[name](...args));
  };
  return service;
}
const DRAFT = galleryTestAlbum(1);
const SHOWN = galleryTestAlbum(2, { published: true, photos: 3, cover: 2, playedOn: "2026-11-28", competition: "" });
const READY = galleryTestAlbum(3, { photos: 2, cover: 1, playedOn: "2026-11-21" });
const BEFORE = galleryTestAlbum(4, { slug: "invented-album-of-before", legacy: true, published: true, mine: false, canEdit: false, photos: 135,
  cover: 127, playedOn: "2026-05-24" });
const THEIRS = galleryTestAlbum(5, { published: true, mine: false, canEdit: false, photos: 1, cover: 1, playedOn: "2026-05-17" });

async function withAlbums(setup, run) {
  const main = document.createElement("main"); main.className = "app-main"; document.body.append(main);
  mount(main, html`
    <section class="app-sessions app-photos">
      <p data-sessions-status role="status" tabindex="-1"></p>
      <div data-sessions-error class="app-error" role="alert" tabindex="-1" hidden></div>
      <div data-test-host></div>
    </section>`);
  const notice = createNotice(main.querySelector("[data-sessions-status]"), main.querySelector("[data-sessions-error]"));
  const service = setup.service === undefined ? galleryTestService([DRAFT, SHOWN, READY, BEFORE, THEIRS]) : setup.service;
  const stop = albumsPanel(main.querySelector("[data-test-host]"), { say: notice.say, today: () => "2026-12-10", ...setup, service });
  const all = (selector) => [...main.querySelectorAll(selector)];
  const view = { main, service, stop, status: () => main.querySelector("[data-sessions-status]").textContent,
    error: () => (main.querySelector("[data-sessions-error]").hidden ? "" : main.querySelector("[data-sessions-error]").textContent),
    card: (album) => main.querySelector(`[data-album="${album.id}"]`),
    titles: (list) => all(`[data-albums-${list}] [data-album] h4`).map((heading) => heading.textContent).join("|"),
    buttons: (album) => all(`[data-album="${album.id}"] button`).map((button) => button.textContent.trim()).join("|"),
    press: async (action, album) => {
      main.querySelector(album ? `[data-album="${album.id}"] [data-album-action="${action}"]` : `[data-album-action="${action}"]`).click();
      await sessionTestSettle();
    },
    form: () => main.querySelector("[data-album-form]"),
    fill: (values) => { for (const [name, value] of Object.entries(values)) main.querySelector(`[data-album-form] [name="${name}"]`).value = value; },
    submit: async () => {
      main.querySelector("[data-album-form]").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await sessionTestSettle();
    } };
  try { await sessionTestSettle(); await run(view); } finally { stop(); notice.dispose(); main.remove(); }
}
const words = (element) => element.textContent.replace(/\s+/g, " ").trim();

testAsync("[albums] what the photographer may change comes first, drafts before what is published; then the albums of the site", async (t) => {
  await withAlbums({ mediaBase: ALBUM_TEST_BASE }, async (view) => {
    t.equal(view.main.querySelector("h2").textContent, "Albums");
    t.equal([...view.main.querySelectorAll("[data-albums-body] h3")].map((heading) => heading.textContent).join("|"), "Yours to change|On the site");
    t.equal(view.titles("own"), "Invented Album 1|Invented Album 3|Invented Album 2", "the two drafts, then the published one");
    t.equal(view.titles("others"), "Invented Album 4|Invented Album 5", "in the order the database gives");
    t.equal(view.service.calls.list.length, 1);
    // One card: its title and competition as they were typed, its day, its state and its photos.
    const card = view.card(DRAFT);
    t.equal(card.dataset.albumState, "draft");
    t.equal(card.querySelector("h4").getAttribute("translate"), "no");
    t.equal(card.querySelector("[data-album-day]").textContent, "Dec 5, 2026");
    t.equal(card.querySelector("[data-album-competition]").textContent, "Invented Cup");
    t.equal(card.querySelector("[data-album-competition]").getAttribute("translate"), "no");
    t.equal(card.querySelector("[data-album-status]").textContent, "Draft");
    t.equal(card.querySelector("[data-album-count]").textContent, "No photos yet");
    t.equal(view.card(SHOWN).dataset.albumState, "published");
    t.equal(view.card(SHOWN).querySelector("[data-album-status]").textContent, "Published");
    t.equal(view.card(SHOWN).querySelector("[data-album-count]").textContent, "3 photos");
    t.equal(view.card(SHOWN).querySelector("[data-album-competition]"), null, "no competition, no word for it");
    t.equal(view.card(THEIRS).querySelector("[data-album-count]").textContent, "1 photo");
    t.equal(view.card(BEFORE).querySelector("[data-album-count]").textContent, "135 photos");
    // What can be done with each. An album without a photo can be deleted and not published.
    t.equal(view.buttons(DRAFT), "Edit|Delete");
    t.equal(view.card(DRAFT).querySelector("[data-album-empty]").textContent, "It can be published once it has a photo.");
    t.equal(view.buttons(READY), "Edit|Publish");
    t.equal(view.card(READY).querySelector("[data-album-empty]"), null);
    t.equal(view.buttons(SHOWN), "Edit|Take down");
    t.equal(view.buttons(BEFORE), "", "an album of before is not changed here");
    t.equal(view.buttons(THEIRS), "", "another photographer's album is not changed here");
    // The cover is the chosen photo's small copy; an album without a photo has an empty frame.
    t.equal(view.card(SHOWN).querySelector("img.app-albums-cover").getAttribute("src"),
      `${ALBUM_TEST_BASE}/gallery/2026-12-05-invented-album-2/thumb/002.jpg`);
    t.equal(view.card(BEFORE).querySelector("img.app-albums-cover").getAttribute("src"), `${ALBUM_TEST_BASE}/gallery/invented-album-of-before/thumb/127.jpg`);
    t.equal(view.card(SHOWN).querySelector("img").getAttribute("alt"), "");
    t.equal(view.card(DRAFT).querySelector("img"), null);
    t.assert(Boolean(view.card(DRAFT).querySelector(".app-albums-cover-none")), "an empty frame");
    t.equal(view.main.querySelector('[data-album-action="new"]').textContent, "New album");
    t.equal(view.main.querySelector('[data-album-action="new"]').hidden, false);
    t.equal(view.form(), null);
    t.equal(view.status() + view.error(), "", "opening the page says nothing");
  });
  // Without knowing where the photos are served from, no picture is asked for.
  for (const mediaBase of ["", undefined, "javascript:alert(1)", "media.example.invalid", 7]) {
    await withAlbums({ mediaBase }, async (view) => {
      t.equal(view.main.querySelector("img"), null, JSON.stringify(mediaBase));
      t.equal(view.main.querySelectorAll(".app-albums-cover-none").length, 5, JSON.stringify(mediaBase));
    });
  }
  t.equal([0, 1, 2, 135].map(albumCountText).join("|"), "No photos yet|1 photo|2 photos|135 photos");
});

testAsync("[albums] without an album of their own the page says how to start one; without any album it has no second list", async (t) => {
  await withAlbums({ service: galleryTestService([BEFORE, THEIRS]) }, async (view) => {
    t.equal(view.main.querySelector("[data-albums-none]").textContent, 'You have no album yet. "New album" starts one.');
    t.equal(view.main.querySelector("[data-albums-own]"), null);
    t.equal(view.titles("others"), "Invented Album 4|Invented Album 5");
  });
  await withAlbums({ service: galleryTestService([]) }, async (view) => {
    t.equal(Boolean(view.main.querySelector("[data-albums-none]")), true);
    t.equal([...view.main.querySelectorAll("[data-albums-body] h3")].map((heading) => heading.textContent).join("|"), "Yours to change");
    t.equal(view.main.querySelector("[data-albums-others]"), null);
  });
});

testAsync("[albums] creating an album: the form, what is sent, and the new draft at the top", async (t) => {
  await withAlbums({}, async (view) => {
    await view.press("new");
    const form = view.form();
    t.equal(form.dataset.albumForm, "new");
    t.equal(form.querySelector("h3").textContent, "New album");
    t.equal(view.main.querySelector('[data-album-action="new"]').hidden, true, "one form at a time");
    t.equal([...form.querySelectorAll("label")].map((label) => label.textContent).join("|"), "Title|Day|Competition (optional)|Photo credit (optional)");
    const title = form.querySelector('[name="title"]');
    t.equal(document.activeElement, title, "the first field has the keyboard");
    t.equal(title.getAttribute("maxlength"), "120");
    t.equal(form.querySelector(`#${title.getAttribute("aria-describedby")}`).textContent, "For a game, name both teams.");
    const day = form.querySelector('[name="played_on"]');
    t.equal([day.type, day.getAttribute("min"), day.getAttribute("max"), day.value].join("|"), "date|1990-01-01|2026-12-11|", "from 1990 to tomorrow");
    t.equal(form.querySelector('[name="competition"]').getAttribute("maxlength"), "120");
    t.equal(form.querySelector("[data-album-form-note]").textContent, "The album starts as a draft: only you and the admins see it until you publish it.");
    t.equal([...form.querySelectorAll("button")].map((button) => button.textContent).join("|"), "Create album|Cancel");
    // The fields are drawn as the app's other fields are.
    t.equal(getComputedStyle(form.querySelector('label[for="album-title"]')).fontWeight, "700");
    t.assert(parseFloat(getComputedStyle(title).paddingLeft) >= 8, getComputedStyle(title).paddingLeft);
    t.equal(getComputedStyle(form.querySelector("#album-title-help")).marginTop, "0px", "the hint stands close under its label");
    view.fill({ title: "  Invented  Album 9 ", played_on: "2026-12-06", competition: "Invented League" });
    await view.submit();
    t.equal(view.service.calls.create.length, 1);
    t.equal(JSON.stringify(view.service.calls.create[0][0]), JSON.stringify({ title: "  Invented  Album 9 ", played_on: "2026-12-06", competition: "Invented League", credit: "" }),
      "what was typed goes to the service, which makes it ready");
    t.equal(view.status(), "The album was created. It is a draft.");
    t.equal(view.form(), null);
    t.equal(view.main.querySelector('[data-album-action="new"]').hidden, false);
    t.equal(view.titles("own"), "Invented Album 9|Invented Album 1|Invented Album 3|Invented Album 2", "the new draft is first");
    t.equal(view.service.calls.list.length, 1, "the list is not read again for a change that was confirmed");
    const created = view.main.querySelector("[data-albums-own] [data-album]");
    t.equal(words(created.querySelector(".app-albums-text p")), "Dec 6, 2026 Invented League");
    // Cancel closes the form and sends nothing.
    await view.press("new");
    view.fill({ title: "Invented Album 10", played_on: "2026-12-06" });
    await view.press("cancel");
    t.equal(view.form(), null);
    t.equal(view.service.calls.create.length, 1);
    t.equal(document.activeElement, view.main.querySelector('[data-album-action="new"]'));
  });
});

testAsync("[albums] details that cannot be sent are named at their field, and nothing is sent", async (t) => {
  await withAlbums({}, async (view) => {
    await view.press("new");
    for (const [values, field, message] of [
      [{ title: "   ", played_on: "2026-12-06", competition: "" }, "title", "Give the album a title of up to 120 characters."],
      [{ title: "Invented Album 9", played_on: "", competition: "" }, "played_on", "Choose the day: from 1990, and not after tomorrow."],
      [{ title: "Invented Album 9", played_on: "2026-12-12", competition: "" }, "played_on", "Choose the day: from 1990, and not after tomorrow."],
      [{ title: "Invented Album 9", played_on: "1989-12-31", competition: "" }, "played_on", "Choose the day: from 1990, and not after tomorrow."],
      [{ title: "Invented Album 9", played_on: "2026-12-06", competition: "x".repeat(121) }, "competition", "The competition can be up to 120 characters."],
    ]) {
      view.fill(values);
      await view.submit();
      const input = view.form().querySelector(`[name="${field}"]`);
      t.equal(view.error(), message, JSON.stringify(values));
      t.equal(input.getAttribute("aria-invalid"), "true", field);
      t.equal(document.activeElement, input, field);
      t.equal(view.form().querySelectorAll('[aria-invalid="true"]').length, 1, "only the field that is wrong is marked");
    }
    t.equal(view.service.calls.create.length, 0);
    // A field that is typed into is no longer marked as wrong, before the form is sent again.
    const marked = view.form().querySelector('[name="competition"]');
    t.equal(marked.getAttribute("aria-invalid"), "true");
    marked.value = "Invented League";
    marked.dispatchEvent(new Event("input", { bubbles: true }));
    t.equal(marked.hasAttribute("aria-invalid"), false);
    // Put right, it goes.
    view.fill({ title: "Invented Album 9", played_on: "2026-12-11", competition: "" });
    await view.submit();
    t.equal(view.service.calls.create.length, 1, "tomorrow is allowed");
    t.equal(view.error(), "");
  });
});

testAsync("[albums] changing an album: the form holds what the album has; saving puts the new details on its card", async (t) => {
  await withAlbums({}, async (view) => {
    await view.press("edit", SHOWN);
    const form = view.form();
    t.equal(form.dataset.albumForm, "edit");
    t.equal(form.querySelector("h3").textContent, "Change the album");
    t.equal(["title", "played_on", "competition"].map((name) => form.querySelector(`[name="${name}"]`).value).join("|"), "Invented Album 2|2026-11-28|");
    t.equal(form.querySelector("[data-album-form-note]").textContent, "The album's address stays as it is.");
    t.equal([...form.querySelectorAll("button")].map((button) => button.textContent).join("|"), "Save|Cancel");
    view.fill({ title: "Invented Album 20", played_on: "2026-11-29", competition: "Invented League" });
    await view.submit();
    t.equal(view.service.calls.save.length, 1);
    const [about, typed] = view.service.calls.save[0];
    t.equal([about.id, about.updatedAt].join("|"), [SHOWN.id, SHOWN.updatedAt].join("|"), "the album as the page last read it");
    t.equal(JSON.stringify(typed), JSON.stringify({ title: "Invented Album 20", played_on: "2026-11-29", competition: "Invented League", credit: "" }),
      "what was typed, with the credit field as it is: empty");
    t.equal(view.status(), "The album was saved.");
    t.equal(view.form(), null);
    t.equal(words(view.card(SHOWN).querySelector(".app-albums-text")).startsWith("Invented Album 20 Nov 29, 2026 Invented League Published 3 photos"), true,
      words(view.card(SHOWN).querySelector(".app-albums-text")));
    // The next change of that album is sent with the version the save answered.
    await view.press("takedown", SHOWN);
    await view.press("confirm", SHOWN);
    t.equal(view.service.calls.publish[0][0].updatedAt, "2026-12-11T03:00:01.000001+00:00");
    // Opening a form closes a question, and a question closes a form.
    await view.press("delete", DRAFT);
    await view.press("edit", READY);
    t.equal(view.main.querySelector("[data-album-confirm]"), null);
    await view.press("publish", READY);
    t.equal(view.form(), null);
    t.equal(view.main.querySelectorAll("[data-album-confirm]").length, 1);
  });
});

testAsync("[albums] publishing, taking down and deleting ask first", async (t) => {
  await withAlbums({}, async (view) => {
    await view.press("publish", READY);
    const question = view.card(READY).querySelector("[data-album-confirm]");
    t.equal(question.dataset.albumConfirm, "publish");
    t.equal(question.querySelector("p").textContent, "Publish this album? Everyone can then see it in the club's gallery.");
    t.equal(view.buttons(READY), "Publish|Cancel", "the question takes the place of the buttons");
    t.equal(document.activeElement, question.querySelector('[data-album-action="confirm"]'));
    t.equal(view.buttons(DRAFT), "Edit|Delete", "the other albums keep theirs");
    await view.press("back", READY);
    t.equal(view.buttons(READY), "Edit|Publish");
    t.equal(view.service.calls.publish.length, 0, "asking and stepping back sends nothing");
    await view.press("publish", READY);
    await view.press("confirm", READY);
    t.equal(view.service.calls.publish.length, 1);
    t.equal([view.service.calls.publish[0][0].id, view.service.calls.publish[0][1]].join("|"), `${READY.id}|true`);
    t.equal(view.status(), "The album is published.");
    t.equal(view.card(READY).dataset.albumState, "published");
    t.equal(view.buttons(READY), "Edit|Take down");
    t.equal(view.titles("own"), "Invented Album 1|Invented Album 2|Invented Album 3", "published albums follow the drafts");
    // Taking down.
    await view.press("takedown", READY);
    t.equal(view.card(READY).querySelector("[data-album-confirm] p").textContent,
      "Take this album down? It becomes a draft again, which only its photographer and the admins see. Its photos are kept.");
    t.equal(view.buttons(READY), "Take down|Cancel");
    await view.press("confirm", READY);
    t.equal([view.service.calls.publish[1][0].id, view.service.calls.publish[1][1]].join("|"), `${READY.id}|false`);
    t.equal(view.status(), "The album was taken down. It is a draft again.");
    t.equal(view.card(READY).dataset.albumState, "draft");
    // Deleting an album without photos.
    await view.press("delete", DRAFT);
    t.equal(view.card(DRAFT).querySelector("[data-album-confirm] p").textContent, "Delete this album? It has no photos. This cannot be undone.");
    t.equal(view.buttons(DRAFT), "Delete album|Cancel");
    await view.press("confirm", DRAFT);
    t.equal(view.service.calls.remove.length, 1);
    t.equal(view.service.calls.remove[0][0].id, DRAFT.id);
    t.equal(view.status(), "The album was deleted.");
    t.equal(view.card(DRAFT), null);
    t.equal(view.titles("own"), "Invented Album 3|Invented Album 2");
    t.equal(view.service.calls.list.length, 1, "none of this read the list again");
  });
});

testAsync("[albums] a change that is refused says why; the list is read again when the page may be out of date", async (t) => {
  // Refusals that mean the page is out of date: the list is read again, and what was open is closed.
  for (const [code, message] of [["conflict", "This album changed since the list was loaded, or is gone. The list is reloaded; check it and try again."],
    ["unconfirmed", "We could not confirm that change. The list is reloaded; check it before trying again."],
    ["access_denied", "You may not change this album. The list is reloaded."]]) {
    const service = galleryTestService([DRAFT, READY], { save: async () => { throw sessionTestError(code); }, publish: async () => { throw sessionTestError(code); },
      remove: async () => { throw sessionTestError(code); } });
    await withAlbums({ service }, async (view) => {
      await view.press("edit", READY);
      view.fill({ title: "Invented Album 30" });
      await view.submit();
      t.equal(view.error(), message, code);
      t.equal(view.form(), null, code);
      t.equal(service.calls.list.length, 2, code);
      await view.press("publish", READY);
      await view.press("confirm", READY);
      t.equal(view.error(), message, code);
      t.equal(view.main.querySelector("[data-album-confirm]"), null, code);
      t.equal(service.calls.list.length, 3, code);
      await view.press("delete", DRAFT);
      await view.press("confirm", DRAFT);
      t.equal(service.calls.list.length, 4, code);
      t.equal(view.titles("own"), "Invented Album 1|Invented Album 3", "the albums are as the database has them");
    });
  }
  // Refusals that say what to do: the list stays, and a form keeps what was typed.
  const limited = galleryTestService([DRAFT, READY], { create: async () => { throw sessionTestError("limit"); },
    publish: async () => { throw sessionTestError("empty"); }, remove: async () => { throw sessionTestError("not_empty"); },
    save: async () => { throw sessionTestError("busy"); } });
  await withAlbums({ service: limited }, async (view) => {
    await view.press("new");
    view.fill({ title: "Invented Album 31", played_on: "2026-12-06" });
    await view.submit();
    t.equal(view.error(), "You have twenty drafts. Publish or delete one before starting another.");
    t.equal(view.form().querySelector('[name="title"]').value, "Invented Album 31", "what was typed is still there");
    t.equal(view.form().querySelector('[name="title"]').disabled, false);
    await view.press("cancel");
    await view.press("publish", READY);
    await view.press("confirm", READY);
    t.equal(view.error(), "An album can be published once it has a photo.");
    t.equal(view.buttons(READY), "Edit|Publish", "the question is closed");
    await view.press("delete", DRAFT);
    await view.press("confirm", DRAFT);
    t.equal(view.error(), "An album with photos cannot be deleted. Take it down instead.");
    await view.press("edit", READY);
    await view.submit();
    t.equal(view.error(), "A change is already in progress. Wait for its result.");
    t.equal(limited.calls.list.length, 1, "none of these read the list again");
  });
  // A refusal the service cannot name is treated as not confirmed, without reading the list again.
  await withAlbums({ service: galleryTestService([READY], { publish: async () => { throw sessionTestError("load_failed"); } }) }, async (view) => {
    await view.press("publish", READY);
    await view.press("confirm", READY);
    t.equal(view.error(), "We could not confirm that change. The list is reloaded; check it before trying again.");
  });
});

testAsync("[albums] while a change is on its way nothing can be pressed; a list that cannot be read says so; a page that was left shows nothing more", async (t) => {
  const gate = sessionTestGate();
  const slow = galleryTestService([DRAFT, READY], { publish: () => gate.promise });
  await withAlbums({ service: slow }, async (view) => {
    await view.press("publish", READY);
    await view.press("confirm", READY);
    t.equal(view.status(), "Publishing…");
    t.equal([...view.main.querySelectorAll("[data-albums] button")].every((button) => button.disabled), true, "every button is off");
    t.equal(view.main.querySelector("[data-albums-body]").getAttribute("aria-busy"), "true");
    t.equal(view.buttons(READY), "Publish|Cancel", "the question stays, switched off, until the answer is there");
    view.main.querySelector(`[data-album="${DRAFT.id}"] [data-album-action="delete"]`).click();
    view.main.querySelector('[data-album-action="new"]').click();
    await sessionTestSettle();
    t.equal(view.form(), null, "a press in the meantime does nothing");
    t.equal(slow.calls.publish.length, 1);
    gate.resolve({ ...READY, published: true, updatedAt: "2026-12-11T03:10:00.000001+00:00" });
    await sessionTestSettle();
    t.equal(view.status(), "The album is published.");
    t.equal([...view.main.querySelectorAll("[data-albums] button")].some((button) => button.disabled), false);
    t.equal(view.main.querySelector("[data-albums-body]").getAttribute("aria-busy"), "false");
  });
  for (const [code, message] of [["load_failed", "The albums could not be loaded. Check your connection and reload."],
    ["access_denied", "Only photographers and admins see the albums here. Reload the page."], [undefined, "The albums could not be loaded. Check your connection and reload."]]) {
    await withAlbums({ service: galleryTestService([DRAFT], { list: async () => { throw sessionTestError(code); } }) }, async (view) => {
      t.equal(view.error(), message, String(code));
      t.equal(view.main.querySelector("[data-album]"), null, String(code));
    });
  }
  // No service: nothing can be pressed.
  await withAlbums({ service: null }, async (view) => {
    t.equal(view.error(), "The albums could not be loaded. Check your connection and reload.");
    t.equal(view.main.querySelector('[data-album-action="new"]').disabled, true);
  });
  // A page that was left: a late answer draws nothing.
  const late = sessionTestGate();
  const host = document.createElement("div"); document.body.append(host);
  const stop = albumsPanel(host, { service: galleryTestService([DRAFT], { list: () => late.promise }) });
  await sessionTestSettle();
  stop();
  late.resolve([DRAFT]);
  await sessionTestSettle();
  t.equal(host.querySelector("[data-album]"), null);
  host.remove();
});

testAsync("[photos] a photographer and an admin have the albums on the page; a member does not", async (t) => {
  async function page(standing, run) {
    const main = document.createElement("main"); main.className = "app-main"; document.body.append(main);
    const gallery = galleryTestService([DRAFT, BEFORE]);
    const cleanup = photosView(main, { service: photoTestService(standing), gallery, mediaBase: ALBUM_TEST_BASE });
    try { await sessionTestSettle(); await sessionTestSettle(); await run(main, gallery); } finally { cleanup(); main.remove(); }
  }
  for (const standing of [{ photographer: true, allowed: true }, { admin: true, allowed: true }]) {
    await page(standing, async (main, gallery) => {
      t.equal(gallery.calls.list.length, 1, JSON.stringify(standing));
      t.equal(main.querySelectorAll("[data-photos-albums] [data-album]").length, 2);
      t.equal(main.querySelector("[data-photos-how]").textContent, "To add photos, open an album below.");
      // The albums stand under what the page says about the account, and use the page's message bar.
      t.equal(main.querySelector("[data-photos-standing]").compareDocumentPosition(main.querySelector("[data-albums]"))
        & Node.DOCUMENT_POSITION_FOLLOWING, Node.DOCUMENT_POSITION_FOLLOWING);
      main.querySelector(`[data-album="${DRAFT.id}"] [data-album-action="delete"]`).click();
      await sessionTestSettle();
      main.querySelector('[data-album-action="confirm"]').click();
      await sessionTestSettle();
      t.equal(main.querySelector("[data-sessions-status]").textContent, "The album was deleted.");
      t.equal(main.querySelectorAll("[data-sessions-status]").length, 1, "one message bar on the page");
    });
  }
  for (const standing of [{}, { request: "pending", requestedAt: "2026-12-11T03:30:00+00:00" }, { request: "declined" }]) {
    await page(standing, async (main, gallery) => {
      t.equal(gallery.calls.list.length, 0, JSON.stringify(standing));
      t.equal(main.querySelector("[data-albums]"), null);
    });
  }
  // Without the album service the page is as it was: where the account stands, and no albums.
  const main = document.createElement("main"); document.body.append(main);
  const cleanup = photosView(main, { service: photoTestService({ photographer: true, allowed: true }) });
  await sessionTestSettle();
  t.equal(main.querySelector("[data-albums]"), null);
  t.equal(main.querySelector("[data-photos-how]"), null, "and no word about albums");
  cleanup(); main.remove();
});

testAsync("[albums] the photo credit: a field of the form, sent with the details, and shown on the album's card", async (t) => {
  const credited = galleryTestAlbum(6, { photos: 2, cover: 1, credit: "Pat Example, Sam Example" });
  const written = galleryTestAlbum(7, { photos: 1, cover: 1, credit: "Invented Studio", creditWritten: "Invented Studio", playedOn: "2026-11-01" });
  await withAlbums({ service: galleryTestService([DRAFT, credited, written]) }, async (view) => {
    // The card says who the photos are by; an album nobody is known for says nothing.
    const line = (album) => view.card(album).querySelector("[data-album-credit]");
    t.equal(words(line(credited)), "Photos by Pat Example, Sam Example");
    t.equal(line(credited).querySelector('[translate="no"]').textContent, "Pat Example, Sam Example", "the names are the people's own");
    t.equal(words(line(written)), "Photos by Invented Studio");
    t.equal(line(DRAFT), null);
    // New album: the field is empty, and what is typed is sent.
    await view.press("new");
    const field = view.form().querySelector('[name="credit"]');
    t.equal([field.value, field.getAttribute("maxlength"), field.type].join("|"), "|120|text");
    t.equal(view.form().querySelector('label[for="album-credit"]').textContent, "Photo credit (optional)");
    t.equal(view.form().querySelector("#album-credit-help").textContent, "Who took the photos. Leave it empty to name whoever uploads them.");
    t.equal(field.getAttribute("aria-describedby"), "album-credit-help");
    view.fill({ title: "Invented Album 30", played_on: "2026-12-06", credit: "  Invented   Friend " });
    await view.submit();
    t.equal(JSON.stringify(view.service.calls.create[0][0]), JSON.stringify({ title: "Invented Album 30", played_on: "2026-12-06", competition: "",
      credit: "  Invented   Friend " }));
    t.equal(words(view.main.querySelector("[data-albums-own] [data-album] [data-album-credit]")), "Photos by Invented Friend");
    // Changing an album: the field holds the credit that was written, and not the uploaders' names.
    await view.press("edit", credited);
    t.equal(view.form().querySelector('[name="credit"]').value, "", "a credit that comes from the uploaders is not in the field");
    await view.press("cancel");
    await view.press("edit", written);
    t.equal(view.form().querySelector('[name="credit"]').value, "Invented Studio");
    // Emptied, the album names its uploaders again.
    view.fill({ credit: "" });
    await view.submit();
    t.equal(view.service.calls.save[0][1].credit, "");
    t.equal(words(line(written)), "Photos by Invented Uploader");
    t.equal(view.status(), "The album was saved.");
    // More than 120 characters cannot be typed; put there otherwise, it is refused at its field.
    await view.press("edit", written);
    view.form().querySelector('[name="credit"]').removeAttribute("maxlength");
    view.fill({ credit: "y".repeat(121) });
    await view.submit();
    t.equal(view.error(), "The photo credit can be up to 120 characters.");
    t.equal(view.form().querySelector('[name="credit"]').getAttribute("aria-invalid"), "true");
    t.equal(document.activeElement, view.form().querySelector('[name="credit"]'));
    t.equal(view.service.calls.save.length, 1, "nothing was sent");
  });
});

// What the form of a new album offers: the club's games, as galleryGames gives them.
const ALBUM_TEST_GAMES = [
  { id: "SWPL:s3", day: "2026-12-06", opponent: "Invented United", title: "CalBlue vs Invented United", competition: "2026 SWPL Pacific Premier League",
    label: "2026-12-06 · CalBlue vs Invented United" },
  { id: "NCCSF:n1", day: "2026-11-29", opponent: "Invented Rovers", title: "CalBlue vs Invented Rovers", competition: "",
    label: "2026-11-29 · CalBlue vs Invented Rovers" },
];
const albumFormLabels = (view) => [...view.form().querySelectorAll("label")].map((label) => label.textContent).join("|");
const albumFormValues = (view) => ["title", "played_on", "competition", "credit"].map((name) => view.form().querySelector(`[name="${name}"]`).value).join("|");
function albumChooseGame(view, value) {
  const select = view.form().querySelector('select[name="game"]');
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
}
// What the form shows of the title, the day and the competition: "fields", or the line of the chosen game.
function albumFormShows(view) {
  const details = view.form().querySelector("[data-album-details]");
  const summary = view.form().querySelector("[data-album-game-summary]");
  if (!summary || summary.hidden) return details.hidden ? "nothing" : "fields";
  if (!details.hidden) return "both";
  const competition = summary.querySelector("[data-album-game-competition]");
  return [summary.querySelector("[data-album-game-title]").textContent, summary.querySelector("[data-album-game-day]").textContent,
    competition.hidden ? "(no competition)" : competition.textContent].join(" / ");
}

testAsync("[albums] the form of a new album offers the club's games: choosing one fills in the title, the day and the competition, and folds them into one line", async (t) => {
  const asked = [];
  await withAlbums({ loadGames: async (request) => { asked.push(request); return ALBUM_TEST_GAMES; } }, async (view) => {
    t.equal(asked.length, 1, "the games are read once, when the albums are");
    t.assert(asked[0].signal instanceof AbortSignal, "with a signal that ends with the page");
    await view.press("new");
    const form = view.form();
    t.equal(albumFormLabels(view), "Game (optional)|Title|Day|Competition (optional)|Photo credit (optional)");
    const select = form.querySelector('select[name="game"]');
    t.equal([...select.options].map((option) => `${option.value}=${option.textContent}`).join("|"),
      "=Type the details yourself|SWPL:s3=2026-12-06 · CalBlue vs Invented United|NCCSF:n1=2026-11-29 · CalBlue vs Invented Rovers");
    t.equal([...select.options].slice(1).every((option) => option.getAttribute("translate") === "no"), true, "a game's line is the same in every language");
    t.equal(form.querySelector(`#${select.getAttribute("aria-describedby")}`).textContent, "Choose a game: its title, day and competition are filled in for you.");
    t.equal(document.activeElement, select, "the list of games is the first thing to do, and has the keyboard");
    t.equal(getComputedStyle(form.querySelector('label[for="album-game"]')).fontWeight, "700", "drawn as the form's other fields are");
    t.assert(select.getBoundingClientRect().height >= 36, `the list is a finger high: ${select.getBoundingClientRect().height}`);
    t.equal(albumFormShows(view), "fields", "until a game is chosen the form is as it is without games");
    // Choosing a game fills in the three fields, takes a mark off them, and folds them into one line.
    form.querySelector('[name="title"]').setAttribute("aria-invalid", "true");
    albumChooseGame(view, "SWPL:s3");
    t.equal(albumFormValues(view), "CalBlue vs Invented United|2026-12-06|2026 SWPL Pacific Premier League|");
    t.equal(form.querySelector('[name="title"]').hasAttribute("aria-invalid"), false);
    t.equal(albumFormShows(view), "CalBlue vs Invented United / Dec 6, 2026 / 2026 SWPL Pacific Premier League");
    const summary = form.querySelector("[data-album-game-summary]");
    t.equal([summary.querySelector("[data-album-game-title]").getAttribute("translate"), summary.querySelector("[data-album-game-competition]").getAttribute("translate")].join("|"),
      "no|no", "a team's name and a competition stay as they are written");
    t.equal(summary.querySelector("[data-album-game-existing]").hidden, true, "no album of that game is on the page");
    t.equal(form.querySelector('[name="title"]').getBoundingClientRect().height, 0, "the three fields take no room");
    t.assert(form.querySelector('[name="credit"]').getBoundingClientRect().height > 0, "the photo credit stays: it is the photographer's to write");
    t.equal([...form.querySelectorAll("button")].filter((button) => button.getBoundingClientRect().height > 0).map((button) => button.textContent).join("|"),
      "Change the details|Create album|Cancel");
    // Another game replaces them, an empty competition included.
    albumChooseGame(view, "NCCSF:n1");
    t.equal(albumFormValues(view), "CalBlue vs Invented Rovers|2026-11-29||");
    t.equal(albumFormShows(view), "CalBlue vs Invented Rovers / Nov 29, 2026 / (no competition)");
    // "Change the details" shows the three fields, filled in, with the keyboard in the first.
    await view.press("details");
    t.equal(albumFormShows(view), "fields");
    t.equal(albumFormValues(view), "CalBlue vs Invented Rovers|2026-11-29||");
    t.equal(document.activeElement, form.querySelector('[name="title"]'));
    t.equal(select.value, "NCCSF:n1", "the list still names the game the details came from");
    // "Type the details yourself" shows the fields too, and leaves what is in them.
    albumChooseGame(view, "SWPL:s3");
    t.equal(albumFormShows(view), "CalBlue vs Invented United / Dec 6, 2026 / 2026 SWPL Pacific Premier League");
    albumChooseGame(view, "");
    t.equal(albumFormShows(view), "fields");
    t.equal(albumFormValues(view), "CalBlue vs Invented United|2026-12-06|2026 SWPL Pacific Premier League|");
    // A game and one press: the album is created with the game's details. The game itself is not sent:
    // an album has a title, a day and a competition.
    albumChooseGame(view, "NCCSF:n1");
    view.fill({ credit: "Invented Studio" });
    await view.submit();
    t.equal(JSON.stringify(view.service.calls.create[0][0]),
      JSON.stringify({ title: "CalBlue vs Invented Rovers", played_on: "2026-11-29", competition: "", credit: "Invented Studio" }));
    t.equal(view.status(), "The album was created. It is a draft.");
    t.equal(view.titles("own").split("|")[0], "CalBlue vs Invented Rovers");
    // The form that changes an album offers no game, and always shows its fields.
    await view.press("edit", DRAFT);
    t.equal(view.form().dataset.albumForm, "edit");
    t.equal(view.form().querySelector('select[name="game"]'), null);
    t.equal(view.form().querySelector("[data-album-games]"), null);
    t.equal(albumFormShows(view), "fields");
    await view.press("cancel");
    // Opened again, the form is empty, unfolded, and offers the games again.
    await view.press("new");
    t.equal(view.form().querySelector('select[name="game"]').value, "");
    t.equal(albumFormValues(view), "|||");
    t.equal(albumFormShows(view), "fields");
    t.equal(asked.length, 1, "the games are not read again");
  });
});

testAsync("[albums] a game that already has an album says so and leads to it; a game whose details cannot be sent shows its fields", async (t) => {
  // "Invented Album 2" is a published album of November 28.
  const held = { id: "NCCSF:n9", day: "2026-11-28", opponent: "album 2", title: "CalBlue vs Invented Album 2", competition: "", label: "2026-11-28 · CalBlue vs Invented Album 2" };
  const other = { ...held, id: "NCCSF:n8", day: "2026-11-27", label: "2026-11-27 · CalBlue vs Invented Album 2" };
  // A game the schedule dates after tomorrow could not be an album's day.
  const late = { id: "SWPL:s9", day: "2026-12-25", opponent: "Invented City", title: "CalBlue vs Invented City", competition: "", label: "2026-12-25 · CalBlue vs Invented City" };
  await withAlbums({ loadGames: async () => [late, held, other] }, async (view) => {
    await view.press("new");
    albumChooseGame(view, "NCCSF:n9");
    const note = view.form().querySelector("[data-album-game-existing]");
    t.equal(note.hidden, false);
    t.equal(words(note), "This game already has an album. Open that album");
    t.equal(note.querySelector("a").getAttribute("href"), `#/photos/${SHOWN.id}`, "the album's own page, where photos are added");
    t.equal([...view.form().querySelectorAll("button")].some((button) => button.textContent === "Create album" && !button.disabled), true, "a second album can still be created");
    // The same team on another day is another game.
    albumChooseGame(view, "NCCSF:n8");
    t.equal(note.hidden, true);
    // Details that cannot be sent: the fields are shown, and the one that is wrong is named.
    albumChooseGame(view, "SWPL:s9");
    t.equal(albumFormShows(view), "CalBlue vs Invented City / Dec 25, 2026 / (no competition)");
    await view.submit();
    t.equal(view.error(), "Choose the day: from 1990, and not after tomorrow.");
    t.equal(albumFormShows(view), "fields");
    const day = view.form().querySelector('[name="played_on"]');
    t.equal([day.getAttribute("aria-invalid"), document.activeElement === day].join("|"), "true|true");
    t.equal(view.service.calls.create.length, 0);
  });
});

testAsync("[albums] without games the form is as it is without them; games that arrive late leave what was typed", async (t) => {
  // No game in the schedules, schedules that cannot be read, an answer that is no list, nothing to ask: no field, and no message.
  for (const [label, loadGames] of [["no game", async () => []], ["a failure", async () => { throw new Error("offline"); }], ["no list", async () => ({ games: ALBUM_TEST_GAMES })],
    ["a failure at once", () => { throw new Error("offline"); }], ["nothing to ask", null]]) {
    await withAlbums({ loadGames }, async (view) => {
      await view.press("new");
      t.equal(view.form().querySelector('select[name="game"]'), null, label);
      t.equal(albumFormLabels(view), "Title|Day|Competition (optional)|Photo credit (optional)", label);
      t.equal(albumFormShows(view), "fields", label);
      t.equal(document.activeElement, view.form().querySelector('[name="title"]'), label);
      t.equal(view.error(), "", label);
    });
  }
  // A game that lacks one of its six facts is not offered.
  const whole = ALBUM_TEST_GAMES[1];
  await withAlbums({ loadGames: async () => [null, { id: 7, label: "x" }, { id: "x" }, { ...whole, id: "a", opponent: "" }, { ...whole, id: "b", competition: null },
    { ...whole, id: "c", title: undefined }, { ...whole, id: "d", day: 20261129 }, whole] }, async (view) => {
    await view.press("new");
    t.equal([...view.form().querySelector('select[name="game"]').options].map((option) => option.value).join("|"), "|NCCSF:n1");
  });
  // The games arrive after the form was opened and typed into.
  const gate = sessionTestGate();
  await withAlbums({ loadGames: () => gate.promise }, async (view) => {
    await view.press("new");
    t.equal(view.form().querySelector('select[name="game"]'), null);
    view.fill({ title: "Invented Album 12", played_on: "2026-12-06", credit: "Invented Studio" });
    gate.resolve(ALBUM_TEST_GAMES);
    await sessionTestSettle();
    t.equal(view.form().querySelector('select[name="game"]').options.length, 3, "the field appears in the open form");
    t.equal(albumFormValues(view), "Invented Album 12|2026-12-06||Invented Studio", "what was typed stays");
    t.equal(albumFormShows(view), "fields", "and stays on show");
    albumChooseGame(view, "SWPL:s3");
    t.equal(albumFormValues(view), "CalBlue vs Invented United|2026-12-06|2026 SWPL Pacific Premier League|Invented Studio", "the credit is the photographer's to write");
  });
  // While a change is on its way the list of games and "Change the details" are off with the form's other fields.
  const slow = sessionTestGate();
  const service = galleryTestService([DRAFT], { create: () => slow.promise });
  await withAlbums({ service, loadGames: async () => ALBUM_TEST_GAMES }, async (view) => {
    await view.press("new");
    albumChooseGame(view, "SWPL:s3");
    await view.submit();
    t.equal(view.status(), "Creating the album…");
    t.equal(view.form().querySelector('select[name="game"]').disabled, true);
    t.equal(view.form().querySelector('[data-album-action="details"]').disabled, true);
    view.form().querySelector('[data-album-action="details"]').click();
    t.equal(albumFormShows(view), "CalBlue vs Invented United / Dec 6, 2026 / 2026 SWPL Pacific Premier League", "a press in the meantime does nothing");
    slow.resolve(galleryTestAlbum(77, { title: "CalBlue vs Invented United", playedOn: "2026-12-06", competition: "2026 SWPL Pacific Premier League" }));
    await sessionTestSettle();
    t.equal(view.form(), null);
  });
  // A page that was left before the games arrived draws nothing more.
  const late = sessionTestGate();
  let left = null;
  await withAlbums({ loadGames: () => late.promise }, async (view) => { await view.press("new"); left = view; });
  late.resolve(ALBUM_TEST_GAMES);
  await sessionTestSettle();
  t.equal(left.main.querySelector('select[name="game"]'), null);
});

// ---- A Drive folder's link in the form of a new album --------------------------------------------
const DRIVE_FOLDER = "1INVENTEDfolder_0000000000-0000001";
const DRIVE_LINK = `https://drive.google.com/drive/folders/${DRIVE_FOLDER}?usp=sharing`;
const driveOn = (overrides = {}) => ({ imports: async () => ({ importing: true, imports: [] }),
  requestImport: async () => ({ importing: true, imports: [] }), ...overrides });
const driveLabels = (view) => [...view.form().querySelectorAll("label")].map((label) => label.textContent).join("|");

testAsync("[albums] where photos can come from a Drive folder, the form of a new album takes its link: the album is created, its photos asked for, its page opened", async (t) => {
  const opened = [];
  const service = galleryTestService([DRAFT, SHOWN, READY, BEFORE, THEIRS], driveOn());
  await withAlbums({ service, open: (id) => opened.push(id) }, async (view) => {
    t.equal(JSON.stringify(service.calls.imports.map((call) => call[0])), JSON.stringify([DRAFT.id]), "whether it is set up is asked once, with the first album of the list");
    await view.press("new");
    t.equal(driveLabels(view), "Title|Day|Competition (optional)|Photo credit (optional)|Google Drive folder (optional)");
    const field = view.form().querySelector('[name="drive"]');
    t.equal([field.type, field.getAttribute("translate"), field.getAttribute("autocomplete"), field.maxLength].join("|"), "url|no|off|2000");
    t.equal(view.form().querySelector(`#${field.getAttribute("aria-describedby")}`).textContent,
      "Paste the link of a folder that is shared with “Anyone with the link”: its photos are added to the new album in the background.");
    t.assert(field.compareDocumentPosition(view.form().querySelector('[name="credit"]')) & Node.DOCUMENT_POSITION_PRECEDING, "after the photo credit");
    t.assert(field.compareDocumentPosition(view.form().querySelector('button[type="submit"]')) & Node.DOCUMENT_POSITION_FOLLOWING, "before Create album");
    view.fill({ title: "Invented Album 9", played_on: "2026-12-06", drive: DRIVE_LINK });
    await view.submit();
    await sessionTestSettle();
    t.equal(service.calls.create.length, 1);
    t.equal(JSON.stringify(service.calls.create[0][0]), JSON.stringify({ title: "Invented Album 9", played_on: "2026-12-06", competition: "", credit: "" }),
      "the link is no detail of the album");
    const created = service.held()[0];
    t.equal(created.title, "Invented Album 9");
    t.equal(JSON.stringify(service.calls.requestImport.map((call) => call.slice(0, 2))), JSON.stringify([[created.id, { folder: DRIVE_FOLDER, resourceKey: "" }]]),
      "the new album and the folder's id");
    t.equal(JSON.stringify(opened), JSON.stringify([created.id]), "the album's own page is opened: it says how the photos are coming");
    t.equal(view.status(), "The album was created. It is a draft.", "what this page says on its way out is true");
    t.equal(view.form(), null);
    t.equal(view.titles("own").split("|")[0], "Invented Album 9");
    t.equal(service.calls.imports.length, 1, "it is not asked again");
    // Without a link the form is as it was: the album is created, nothing is asked for, no page is opened.
    await view.press("new");
    view.fill({ title: "Invented Album 10", played_on: "2026-12-06", drive: "   " });
    await view.submit();
    t.equal(service.calls.create.length, 2);
    t.equal(service.calls.requestImport.length, 1);
    t.equal(opened.length, 1);
    t.equal(view.status(), "The album was created. It is a draft.");
    // Changing an album has no such field.
    await view.press("edit", DRAFT);
    t.equal(driveLabels(view), "Title|Day|Competition (optional)|Photo credit (optional)");
    t.equal(view.form().querySelector('[name="drive"]'), null);
  });
});

testAsync("[albums] a link that is not a folder's is refused at its field before anything is created; a folder that cannot be asked for leaves the album", async (t) => {
  const opened = [];
  const service = galleryTestService([DRAFT], driveOn());
  await withAlbums({ service, open: (id) => opened.push(id) }, async (view) => {
    await view.press("new");
    const field = () => view.form().querySelector('[name="drive"]');
    view.fill({ title: "Invented Album 9", played_on: "2026-12-06", drive: "https://drive.google.com/file/d/1INVENTEDfile_000000000000000001/view?usp=sharing" });
    await view.submit();
    t.equal(view.error(), "That is a link to one file. Paste the link of the folder that holds the photos.");
    t.equal(field().getAttribute("aria-invalid"), "true");
    t.equal(document.activeElement, field());
    view.fill({ drive: "https://invented.example/album" });
    field().dispatchEvent(new Event("input", { bubbles: true }));
    t.equal(field().hasAttribute("aria-invalid"), false, "typing takes the mark back");
    await view.submit();
    t.equal(view.error(), "That is not a link to a Google Drive folder. In Google Drive, open the folder, choose Share, then Copy link.");
    t.equal(service.calls.create.length, 0, "no album was created for a link that cannot be used");
    t.equal(view.form().querySelector('[name="title"]').value, "Invented Album 9", "what was typed stays");
    // A title that cannot be sent is named first, as before.
    view.fill({ title: "", drive: DRIVE_LINK });
    await view.submit();
    t.equal(view.error(), "Give the album a title of up to 120 characters.");
    t.equal(service.calls.create.length, 0);
  });
  // The album is created, and then its folder cannot be asked for: the album is there, and the page says where the link goes.
  for (const code of ["not_set_up", "unconfirmed", "access_denied", "too_many_imports"]) {
    const refusing = galleryTestService([DRAFT], driveOn({ requestImport: async () => { throw sessionTestError(code); } }));
    const went = [];
    await withAlbums({ service: refusing, open: (id) => went.push(id) }, async (view) => {
      await view.press("new");
      view.fill({ title: "Invented Album 9", played_on: "2026-12-06", drive: DRIVE_LINK });
      await view.submit();
      await sessionTestSettle();
      t.equal(view.error(), "The album was created, but its folder's photos could not be asked for. Open the album and paste the link there.", code);
      t.equal(view.titles("own").split("|")[0], "Invented Album 9", `${code}: the album is on the list`);
      t.equal(went.length, 0, `${code}: no page is opened`);
      t.equal(view.form(), null);
    });
  }
  // An album that could not be created says so as before, and nothing is asked for.
  const failing = galleryTestService([DRAFT], driveOn({ create: async () => { throw sessionTestError("limit"); } }));
  await withAlbums({ service: failing, open: () => {} }, async (view) => {
    await view.press("new");
    view.fill({ title: "Invented Album 9", played_on: "2026-12-06", drive: DRIVE_LINK });
    await view.submit();
    await sessionTestSettle();
    t.equal(view.error(), "You have twenty drafts. Publish or delete one before starting another.");
    t.equal(failing.calls.requestImport.length, 0);
    t.equal(view.form().querySelector('[name="drive"]').value, DRIVE_LINK, "the form stays, with the link");
  });
});

testAsync("[albums] where photos cannot come from a Drive folder the form has no such field; an answer that comes late adds it and leaves what was typed", async (t) => {
  for (const [label, overrides] of [["a service from before", {}], ["importing is not set up", driveOn({ imports: async () => ({ importing: false, imports: [] }) })],
    ["the answer cannot be read", driveOn({ imports: async () => { throw sessionTestError("load_failed"); } })]]) {
    const service = galleryTestService([DRAFT, SHOWN], overrides);
    await withAlbums({ service }, async (view) => {
      await view.press("new");
      t.equal(driveLabels(view), "Title|Day|Competition (optional)|Photo credit (optional)", label);
      view.fill({ title: "Invented Album 9", played_on: "2026-12-06" });
      await view.submit();
      t.equal(view.status(), "The album was created. It is a draft.", label);
    });
  }
  // A photographer without any album to ask about: no field, and nothing is asked.
  const empty = galleryTestService([], driveOn());
  await withAlbums({ service: empty }, async (view) => {
    await view.press("new");
    t.equal(driveLabels(view), "Title|Day|Competition (optional)|Photo credit (optional)");
    t.equal(empty.calls.imports.length, 0);
  });
  // The answer comes after the form was opened and typed into.
  const gate = sessionTestGate();
  const late = galleryTestService([DRAFT], driveOn({ imports: async () => { await gate.promise; return { importing: true, imports: [] }; } }));
  await withAlbums({ service: late, open: () => {} }, async (view) => {
    await view.press("new");
    view.fill({ title: "Invented Album 9" });
    t.equal(view.form().querySelector('[name="drive"]'), null);
    gate.resolve();
    await sessionTestSettle();
    await sessionTestSettle();
    t.assert(view.form().querySelector('[name="drive"]'), "the field is there now");
    t.equal(view.form().querySelector('[name="title"]').value, "Invented Album 9", "what was typed stays");
  });
});

