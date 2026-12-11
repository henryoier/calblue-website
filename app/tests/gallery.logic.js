// The gallery's albums: what the app accepts from the database, and what it sends. Invented
// albums. Shared by the browser page and the command line. No network or database call is made.
export function galleryLogicTests(gallery, t) {
  const id = (number) => `c0490000-0000-4000-8000-${String(number).padStart(12, "0")}`;
  const version = "2026-12-11T02:55:05.651337+00:00";
  const later = "2026-12-11T02:56:10.000001+00:00";
  const album = (number, values = {}) => ({ id: id(number), slug: `2026-12-05-invented-album-${number}`, title: `Invented Album ${number}`,
    competition: "Invented Cup", played_on: "2026-12-05", legacy: false, photos: 0, cover: null, published: false, mine: true,
    can_edit: true, updated_at: version, ...values });
  const result = (data) => ({ data, error: null });
  const failure = (code, message = "") => ({ data: null, error: { code, message } });
  const client = (answers) => {
    const calls = [];
    return { calls, rpc(name, parameters) { calls.push([name, parameters]); return Promise.resolve(answers[name]()); } };
  };
  const made = (double, values = {}) => gallery.createGalleryService({ client: double, ...values });
  const offline = { rpc() { throw new Error("offline"); } };
  const details = (values = {}) => ({ title: "Invented Album 1", played_on: "2026-12-05", competition: "Invented Cup", ...values });
  async function rejects(promise, code, a, label = "") {
    let caught = null;
    try { await promise; } catch (error) { caught = error; }
    a.equal(caught?.code, code, label);
  }

  t.testAsync("[gallery] a day is a day of the calendar, from 1990 on", async (a) => {
    for (const day of ["2026-12-06", "2024-02-29", "1990-01-01", "1996-05-04", "2026-01-31", "2099-12-31"]) a.equal(gallery.galleryDay(day), day, day);
    for (const bad of ["2026-02-29", "2026-02-30", "2026-04-31", "2026-13-01", "2026-00-10", "2026-12-00", "1989-12-31", "2100-01-01", "2026-12-6",
      "26-12-06", " 2026-12-06", "2026-12-06T00:00:00Z", "", null, undefined, 20261206, {}, ["2026-12-06"]]) {
      a.equal(gallery.galleryDay(bad), null, JSON.stringify(bad));
    }
    a.equal(gallery.GALLERY_LIMITS.firstYear, 1990);
  });

  t.testAsync("[gallery] today, and a day as it is shown, follow the club's calendar", async (a) => {
    a.equal(gallery.galleryToday(Date.parse("2026-12-11T03:30:00Z")), "2026-12-10", "half past seven in the evening in California");
    a.equal(gallery.galleryToday(Date.parse("2026-07-01T06:59:00Z")), "2026-06-30");
    a.equal(gallery.galleryToday(Date.parse("2027-01-01T08:00:00Z")), "2027-01-01");
    a.equal(gallery.galleryDayText("2026-12-06"), "Dec 6, 2026");
    a.equal(gallery.galleryDayText("1996-05-04"), "May 4, 1996");
    a.equal(gallery.galleryDayText("2026-01-01"), "Jan 1, 2026", "the first of a month stays in that month");
    for (const bad of [null, undefined, "", "yesterday", "2026-02-30", 5, {}]) a.equal(gallery.galleryDayText(bad), "", JSON.stringify(bad));
  });

  t.testAsync("[gallery] an album's details are made ready as the database keeps them", async (a) => {
    const ready = (source, today = "2026-12-10") => gallery.galleryDetails(source, today);
    a.equal(JSON.stringify(ready({ title: "  Invented  Album\n1 ", played_on: "2026-12-05", competition: " Invented\tCup " })),
      JSON.stringify({ details: { title: "Invented Album 1", played_on: "2026-12-05", competition: "Invented Cup" } }));
    for (const none of ["", "   ", null, undefined]) {
      a.equal(ready(details({ competition: none })).details.competition, null, "no competition: " + JSON.stringify(none));
    }
    a.equal(ready(details({ title: "x".repeat(120) })).details.title.length, 120);
    a.equal(ready(details({ title: "周六友谊赛" })).details.title, "周六友谊赛");
    for (const bad of ["", "   ", "x".repeat(121), "bell\u0007", null, undefined, 7, ["Invented"]]) {
      a.equal(ready(details({ title: bad })).problem, "title", JSON.stringify(bad));
    }
    // The day: one of the calendar, from 1990 on, and not after tomorrow on the club's calendar.
    a.equal(ready(details({ played_on: "2026-12-11" })).details.played_on, "2026-12-11", "tomorrow is allowed");
    a.equal(ready(details({ played_on: "2027-01-01" }), "2026-12-31").details.played_on, "2027-01-01", "tomorrow, over the end of a year");
    a.equal(ready(details({ played_on: "1996-05-04" })).details.played_on, "1996-05-04");
    for (const bad of ["2026-12-12", "2027-01-01", "2026-02-30", "1989-12-31", "", null, undefined, "12/05/2026"]) {
      a.equal(ready(details({ played_on: bad })).problem, "day", JSON.stringify(bad));
    }
    a.equal(ready(details(), "not a day").problem, "day", "without knowing today no day is accepted");
    for (const bad of ["x".repeat(121), "bell\u0007", 5, ["Cup"]]) a.equal(ready(details({ competition: bad })).problem, "competition", JSON.stringify(bad));
    // The first field that cannot be sent is named.
    a.equal(ready({ title: "", played_on: "", competition: "x".repeat(121) }).problem, "title");
    a.equal(ready(null).problem, "title");
    a.equal(typeof gallery.galleryDetails(details({ played_on: "1996-05-04" })).details, "object", "today is read from the clock when it is not given");
  });

  t.testAsync("[gallery] a photo's place in the media bucket", async (a) => {
    a.equal(gallery.galleryPhotoPath("tiger", 7), "gallery/tiger/thumb/007.jpg");
    a.equal(gallery.galleryPhotoPath("tiger", 127, "full"), "gallery/tiger/full/127.jpg");
    a.equal(gallery.galleryPhotoPath("2026-12-05-invented-album-1", 1000), "gallery/2026-12-05-invented-album-1/thumb/1000.jpg");
    for (const [slug, number, kind] of [["Not A Slug", 1, "thumb"], ["tiger/..", 1, "thumb"], ["", 1, "thumb"], [null, 1, "thumb"], ["tiger", 0, "thumb"],
      ["tiger", 1.5, "thumb"], ["tiger", "7", "thumb"], ["tiger", 10000, "thumb"], ["tiger", 1, "raw"], ["tiger", 1, ""]]) {
      a.equal(gallery.galleryPhotoPath(slug, number, kind), "", JSON.stringify([slug, number, kind]));
    }
  });

  t.testAsync("[gallery] an album is read strictly", async (a) => {
    const clean = gallery.galleryCleanAlbum;
    a.equal(JSON.stringify(clean(album(1))), JSON.stringify({ id: id(1), slug: "2026-12-05-invented-album-1", title: "Invented Album 1",
      competition: "Invented Cup", playedOn: "2026-12-05", photos: 0, cover: null, legacy: false, published: false, mine: true, canEdit: true,
      updatedAt: version, credit: "", creditWritten: "" }));
    // Who the photos are by, and the credit that was written by hand: text, or nothing.
    const credited = clean(album(8, { photos: 2, cover: 1, credit: "Pat Invented, Sam Invented", credit_written: null }));
    a.equal([credited.credit, credited.creditWritten].join("|"), "Pat Invented, Sam Invented|");
    const written = clean(album(8, { credit: "Invented Studio", credit_written: "Invented Studio" }));
    a.equal([written.credit, written.creditWritten].join("|"), "Invented Studio|Invented Studio");
    a.equal(clean(album(8, { credit: null, credit_written: null })).credit, "", "no credit reads as an empty one");
    for (const bad of [album(8, { credit: 7 }), album(8, { credit: "" }), album(8, { credit: ["Pat"] }), album(8, { credit: "x".repeat(2001) }),
      album(8, { credit_written: "" }), album(8, { credit_written: true }), album(8, { credit_written: "x".repeat(2001) })]) {
      a.equal(clean(bad), null, JSON.stringify(bad).slice(0, 120));
    }
    a.equal(clean(album(2, { competition: null })).competition, "", "no competition reads as an empty one");
    const before = clean(album(3, { slug: "tiger", legacy: true, published: true, mine: false, can_edit: false, photos: 135, cover: 127 }));
    a.equal([before.legacy, before.published, before.mine, before.canEdit, before.photos, before.cover].join("/"), "true/true/false/false/135/127");
    a.equal(clean(album(4, { id: id(4).toUpperCase() })).id, id(4), "an id is kept in small letters");
    a.equal(clean(album(5)).updatedAt, version, "the version is kept as the database wrote it, to the last digit");
    const { can_edit: _left, ...withoutRight } = album(6);
    for (const bad of [null, undefined, [], "album", withoutRight, album(7, { id: "seven" }), album(7, { slug: "Not A Slug" }), album(7, { slug: "x".repeat(81) }),
      album(7, { title: "" }), album(7, { title: "x".repeat(121) }), album(7, { title: 7 }), album(7, { competition: "" }),
      album(7, { competition: "x".repeat(121) }), album(7, { competition: 7 }), album(7, { played_on: "2026-02-30" }), album(7, { played_on: null }),
      album(7, { legacy: "no" }), album(7, { published: 1 }), album(7, { mine: null }), album(7, { can_edit: "true" }), album(7, { photos: -1 }),
      album(7, { photos: 1.5 }), album(7, { photos: "2" }), album(7, { photos: 10000 }), album(7, { photos: 2, cover: 0 }),
      album(7, { photos: 2, cover: 1.5 }), album(7, { photos: 2, cover: "1" }), album(7, { photos: 0, cover: 3 }), album(7, { photos: 2, cover: null }),
      album(7, { updated_at: "soon" }), album(7, { updated_at: null })]) {
      a.equal(clean(bad), null, JSON.stringify(bad));
    }
  });

  t.testAsync("[gallery service] the list: what it asks, what it accepts, what it refuses", async (a) => {
    const rows = [album(1, { published: true, photos: 2, cover: 1 }), album(2), album(3, { slug: "tiger", legacy: true, published: true, mine: false,
      can_edit: false, photos: 135, cover: 127 })];
    const double = client({ list_gallery_albums_to_manage: () => result({ albums: rows }) });
    const albums = await made(double).list();
    a.equal(JSON.stringify(double.calls), JSON.stringify([["list_gallery_albums_to_manage", {}]]));
    a.equal(albums.map((one) => one.slug).join("|"), "2026-12-05-invented-album-1|2026-12-05-invented-album-2|tiger", "in the database's order");
    a.equal((await made(client({ list_gallery_albums_to_manage: () => result({ albums: [] }) })).list()).length, 0);
    for (const [label, data] of [["not an object", [rows[0]]], ["no list", {}], ["a list that is not one", { albums: "none" }],
      ["an album that is not one", { albums: [rows[0], { ...rows[1], photos: -1 }] }], ["the same album twice", { albums: [rows[0], rows[0]] }],
      ["two albums in one folder", { albums: [rows[0], { ...rows[1], slug: rows[0].slug }] }], ["null", null]]) {
      await rejects(made(client({ list_gallery_albums_to_manage: () => result(data) })).list(), "load_failed", a, label);
    }
    await rejects(made(client({ list_gallery_albums_to_manage: () => failure("42501", "gallery_forbidden") })).list(), "access_denied", a);
    for (const error of [failure("P0001", "gallery_conflict"), failure("22023", "gallery_invalid"), failure("XX000"), { error: null }, undefined]) {
      await rejects(made(client({ list_gallery_albums_to_manage: () => error })).list(), "load_failed", a, JSON.stringify(error));
    }
    await rejects(made(offline).list(), "load_failed", a);
    let error;
    try { gallery.createGalleryService({ client: {} }); } catch (caught) { error = caught; }
    a.equal(error?.code, "load_failed");
  });

  t.testAsync("[gallery service] creating an album: what is sent, and what confirms it", async (a) => {
    const double = client({ save_gallery_album: () => result(album(1)) });
    const created = await made(double).create({ title: "  Invented  Album 1 ", played_on: "2026-12-05", competition: " Invented Cup " });
    a.equal(JSON.stringify(double.calls), JSON.stringify([["save_gallery_album", { p_album: null, p_expected_updated_at: null,
      p_details: { title: "Invented Album 1", played_on: "2026-12-05", competition: "Invented Cup" } }]]));
    a.equal(created.id, id(1));
    const bare = client({ save_gallery_album: () => result(album(1, { competition: null })) });
    await made(bare).create(details({ competition: "" }));
    a.equal(bare.calls[0][1].p_details.competition, null, "no competition is sent as none");
    // Details that cannot be sent are refused before anything is asked.
    const silent = client({ save_gallery_album: () => result(album(1)) });
    for (const bad of [details({ title: "" }), details({ played_on: "2026-02-30" }), details({ played_on: "2099-01-01" }),
      details({ competition: "x".repeat(121) }), null]) {
      await rejects(made(silent).create(bad), "invalid", a, JSON.stringify(bad));
    }
    a.equal(silent.calls.length, 0);
    // The answer must be that album: a draft of the caller's own, without photos, with the details sent.
    for (const [label, answer] of [["published", album(1, { published: true, photos: 1, cover: 1 })], ["an album of before", album(1, { legacy: true })],
      ["with a photo", album(1, { photos: 1, cover: 1 })], ["somebody else's", album(1, { mine: false })], ["not changeable", album(1, { can_edit: false })],
      ["another title", album(1, { title: "Invented Album 9" })], ["another day", album(1, { played_on: "2026-12-04" })],
      ["another competition", album(1, { competition: null })], ["not an album", { id: id(1) }], ["nothing", null]]) {
      await rejects(made(client({ save_gallery_album: () => result(answer) })).create(details()), "unconfirmed", a, label);
    }
    for (const [error, code] of [[failure("42501", "gallery_forbidden"), "access_denied"], [failure("22023", "gallery_invalid"), "invalid"],
      [failure("P0001", "gallery_limit"), "limit"], [failure("P0001", "something_else"), "unconfirmed"], [failure("XX000"), "unconfirmed"]]) {
      await rejects(made(client({ save_gallery_album: () => error })).create(details()), code, a, JSON.stringify(error));
    }
    await rejects(made(offline).create(details()), "unconfirmed", a, "no answer to a change is not a failure that can be trusted");
  });

  t.testAsync("[gallery service] changing an album's details and its cover: sent with the version last read", async (a) => {
    const held = gallery.galleryCleanAlbum(album(1, { photos: 3, cover: 1 }));
    const answer = (values = {}) => result(album(1, { photos: 3, cover: 1, title: "Invented Album 8", played_on: "2026-12-06", updated_at: later, ...values }));
    const change = { title: "Invented Album 8", played_on: "2026-12-06", competition: "Invented Cup" };
    const double = client({ save_gallery_album: () => answer() });
    const saved = await made(double).save(held, change);
    a.equal(JSON.stringify(double.calls), JSON.stringify([["save_gallery_album", { p_album: id(1), p_expected_updated_at: version, p_details: change }]]),
      "the version goes back as the database wrote it, and no cover is named");
    a.equal([saved.title, saved.playedOn, saved.updatedAt].join("|"), "Invented Album 8|2026-12-06|" + later);
    const covered = client({ save_gallery_album: () => answer({ cover: 3 }) });
    a.equal((await made(covered).save(held, { ...change, cover: 3 })).cover, 3);
    a.equal(covered.calls[0][1].p_details.cover, 3);
    const cleared = client({ save_gallery_album: () => answer({ cover: 1 }) });
    await made(cleared).save(held, { ...change, cover: null });
    a.equal(cleared.calls[0][1].p_details.cover, null, "naming no cover asks for the first photo");
    a.assert(Object.prototype.hasOwnProperty.call(cleared.calls[0][1].p_details, "cover"));
    const silent = client({ save_gallery_album: () => answer() });
    for (const [label, about, values] of [["a cover of zero", held, { ...change, cover: 0 }], ["a cover in letters", held, { ...change, cover: "3" }],
      ["a cover between two photos", held, { ...change, cover: 1.5 }], ["no title", held, { ...change, title: "" }],
      ["no album", null, change], ["an album without a version", { id: id(1) }, change], ["an album without an id", { updatedAt: version }, change]]) {
      await rejects(made(silent).save(about, values), "invalid", a, label);
    }
    a.equal(silent.calls.length, 0);
    for (const [label, wrong] of [["another album", result(album(2, { title: "Invented Album 8", played_on: "2026-12-06" }))],
      ["another title", answer({ title: "Invented Album 1" })], ["another day", answer({ played_on: "2026-12-05" })],
      ["another competition", answer({ competition: null })], ["not an album", result({ id: id(1) })]]) {
      await rejects(made(client({ save_gallery_album: () => wrong })).save(held, change), "unconfirmed", a, label);
    }
    await rejects(made(client({ save_gallery_album: () => answer({ cover: 1 }) })).save(held, { ...change, cover: 3 }), "unconfirmed", a, "another cover");
    for (const [error, code] of [[failure("P0001", "gallery_conflict"), "conflict"], [failure("42501", "gallery_forbidden"), "access_denied"],
      [failure("22023", "gallery_invalid"), "invalid"], [failure("XX000"), "unconfirmed"]]) {
      await rejects(made(client({ save_gallery_album: () => error })).save(held, change), code, a, JSON.stringify(error));
    }
  });

  t.testAsync("[gallery service] publishing and taking down", async (a) => {
    const held = gallery.galleryCleanAlbum(album(1, { photos: 2, cover: 1 }));
    const double = client({ set_gallery_album_published: () => result(album(1, { photos: 2, cover: 1, published: true, updated_at: later })) });
    const shown = await made(double).publish(held, true);
    a.equal(JSON.stringify(double.calls), JSON.stringify([["set_gallery_album_published", { p_album: id(1), p_expected_updated_at: version, p_published: true }]]));
    a.equal([shown.published, shown.updatedAt].join("|"), "true|" + later);
    // Asked for the state it is in, the database answers the album unchanged: that confirms it too.
    const same = client({ set_gallery_album_published: () => result(album(1, { photos: 2, cover: 1 })) });
    a.equal((await made(same).publish(held, false)).updatedAt, version);
    a.equal(same.calls[0][1].p_published, false);
    const silent = client({ set_gallery_album_published: () => result(album(1)) });
    for (const bad of ["yes", 1, null, undefined]) await rejects(made(silent).publish(held, bad), "invalid", a, JSON.stringify(bad));
    await rejects(made(silent).publish({ id: id(1) }, true), "invalid", a);
    a.equal(silent.calls.length, 0);
    await rejects(made(client({ set_gallery_album_published: () => result(album(1, { photos: 2, cover: 1 })) })).publish(held, true), "unconfirmed", a,
      "an answer that is not published does not confirm publishing");
    await rejects(made(client({ set_gallery_album_published: () => result(album(2, { published: true, photos: 2, cover: 1 })) })).publish(held, true),
      "unconfirmed", a, "another album");
    for (const [error, code] of [[failure("P0001", "gallery_empty"), "empty"], [failure("P0001", "gallery_conflict"), "conflict"],
      [failure("42501", "gallery_forbidden"), "access_denied"], [failure("22023", "gallery_invalid"), "invalid"]]) {
      await rejects(made(client({ set_gallery_album_published: () => error })).publish(held, true), code, a, JSON.stringify(error));
    }
    await rejects(made(offline).publish(held, true), "unconfirmed", a);
  });

  t.testAsync("[gallery service] deleting an album without photos", async (a) => {
    const held = gallery.galleryCleanAlbum(album(1));
    const double = client({ delete_gallery_album: () => result(id(1)) });
    a.equal(await made(double).remove(held), id(1));
    a.equal(JSON.stringify(double.calls), JSON.stringify([["delete_gallery_album", { p_album: id(1), p_expected_updated_at: version }]]));
    for (const wrong of [id(2), null, "", { id: id(1) }, true]) {
      await rejects(made(client({ delete_gallery_album: () => result(wrong) })).remove(held), "unconfirmed", a, JSON.stringify(wrong));
    }
    for (const [error, code] of [[failure("P0001", "gallery_not_empty"), "not_empty"], [failure("P0001", "gallery_conflict"), "conflict"],
      [failure("42501", "gallery_forbidden"), "access_denied"]]) {
      await rejects(made(client({ delete_gallery_album: () => error })).remove(held), code, a, JSON.stringify(error));
    }
    const silent = client({ delete_gallery_album: () => result(id(1)) });
    await rejects(made(silent).remove(null), "invalid", a);
    await rejects(made(silent).remove({ id: "one", updatedAt: version }), "invalid", a);
    a.equal(silent.calls.length, 0);
  });

  t.testAsync("[gallery service] one change at a time, and nothing for an account that is no longer the one signed in", async (a) => {
    let release;
    const waiting = new Promise((resolve) => { release = resolve; });
    const calls = [];
    const slow = { rpc(name) { calls.push(name); return waiting.then(() => result(album(1))); } };
    const service = made(slow);
    const first = service.create(details());
    await rejects(service.create(details()), "busy", a);
    await rejects(service.remove(gallery.galleryCleanAlbum(album(1))), "busy", a);
    a.equal(calls.length, 1, "the second change is not sent");
    release();
    a.equal((await first).id, id(1));
    a.equal((await service.create(details())).id, id(1), "after the answer the next change goes through");
    // Another account, or a page that was left: nothing is asked.
    const double = client({ list_gallery_albums_to_manage: () => result({ albums: [] }), save_gallery_album: () => result(album(1)) });
    const stale = made(double, { isCurrent: () => false });
    await rejects(stale.list(), "stale_request", a);
    await rejects(stale.create(details()), "stale_request", a);
    await rejects(made(double, { isCurrent: () => { throw new Error("gone"); } }).list(), "stale_request", a);
    await rejects(made(double).list({ signal: { aborted: true } }), "stale_request", a);
    a.equal(double.calls.length, 0);
    // The account changes while a change is on its way: its answer is not trusted.
    let current = true;
    const leaving = { rpc() { current = false; return Promise.resolve(result(album(1))); } };
    await rejects(made(leaving, { isCurrent: () => current }).create(details()), "unconfirmed", a);
  });

  // ---- Photos and uploading (migration 0020) ----------------------------------------------------
  const HOST = "https://store.example.invalid/invented-bucket";
  const link = (slug, number, kind, signature = "a".repeat(64)) => `${HOST}/gallery/${slug}/${kind}/${String(number).padStart(3, "0")}.jpg`
    + `?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=900&X-Amz-Signature=${signature}`;
  const given = (number, slug = "2026-12-05-invented-album-1") => ({ number, full: link(slug, number, "full"), thumb: link(slug, number, "thumb") });

  t.testAsync("[gallery service] an album's photos: what is asked, what is accepted, what is refused", async (a) => {
    const answer = (values = {}) => result({ album: album(1, { photos: 2, cover: 1 }), uploading: true,
      photos: [{ number: 1, mine: true }, { number: 3, mine: false }], unfinished: [4, 5], ...values });
    const double = client({ list_gallery_photos: () => answer() });
    const read = await made(double).photos(gallery.galleryCleanAlbum(album(1)));
    a.equal(JSON.stringify(double.calls), JSON.stringify([["list_gallery_photos", { p_album: id(1) }]]));
    a.equal(JSON.stringify(read.photos), JSON.stringify([{ number: 1, mine: true, removable: false }, { number: 3, mine: false, removable: false }]),
      "a database from before removing says of no photo that it may be removed");
    a.equal(JSON.stringify(read.removing), "[]");
    // With removing: which photos the caller may remove, and the removals that are theirs to finish.
    const later = await made(client({ list_gallery_photos: () => answer({ photos: [{ number: 1, mine: true, removable: true }, { number: 3, mine: false, removable: false }],
      removing: [2, 7] }) })).photos(id(1));
    a.equal(JSON.stringify(later.photos), JSON.stringify([{ number: 1, mine: true, removable: true }, { number: 3, mine: false, removable: false }]));
    a.equal(later.removing.join(","), "2,7");
    for (const [label, data] of [["a word on removing that is no yes or no", answer({ photos: [{ number: 1, mine: true, removable: "yes" }, { number: 3, mine: false }] })],
      ["removals that are no numbers", answer({ removing: ["2"] })], ["a removal twice", answer({ removing: [2, 2] })],
      ["a photo that is shown and being removed", answer({ removing: [3] })], ["a number on its way and being removed", answer({ removing: [4] })],
      ["removals that are no list", answer({ removing: 2 })]]) {
      await rejects(made(client({ list_gallery_photos: () => data })).photos(id(1)), "load_failed", a, label);
    }
    a.equal([read.uploading, read.unfinished.join(","), read.album.photos, read.album.cover].join("|"), "true|4,5|2|1");
    // The page's address carries the album's id: that opens it too.
    a.equal((await made(client({ list_gallery_photos: () => answer() })).photos(id(1).toUpperCase())).album.id, id(1));
    const empty = await made(client({ list_gallery_photos: () => result({ album: album(1), uploading: false, photos: [], unfinished: [] }) })).photos(id(1));
    a.equal([empty.uploading, empty.photos.length, empty.unfinished.length].join("|"), "false|0|0");
    for (const [label, data] of [["another album", answer({ album: album(2, { photos: 2, cover: 1 }) })], ["no album", answer({ album: null })],
      ["a count that is not the photos'", answer({ album: album(1, { photos: 3, cover: 1 }) })], ["photos out of order", answer({ photos: [{ number: 3, mine: false }, { number: 1, mine: true }] })],
      ["a photo twice", answer({ photos: [{ number: 1, mine: true }, { number: 1, mine: true }] })], ["a photo without a number", answer({ photos: [{ mine: true }, { number: 3, mine: false }] })],
      ["a photo that does not say whose it is", answer({ photos: [{ number: 1 }, { number: 3, mine: false }] })], ["no word on uploading", answer({ uploading: "yes" })],
      ["unfinished numbers that are no numbers", answer({ unfinished: ["4"] })], ["an unfinished number twice", answer({ unfinished: [4, 4] })],
      ["a photo that is also unfinished", answer({ unfinished: [3] })], ["no list", answer({ photos: null })], ["nothing", result(null)]]) {
      await rejects(made(client({ list_gallery_photos: () => data })).photos(id(1)), "load_failed", a, label);
    }
    const silent = client({ list_gallery_photos: () => answer() });
    for (const bad of [null, undefined, "one", {}, { id: "one" }, 7]) await rejects(made(silent).photos(bad), "invalid", a, JSON.stringify(bad));
    a.equal(silent.calls.length, 0);
    for (const [error, code] of [[failure("42501", "gallery_forbidden"), "access_denied"], [failure("P0001", "gallery_conflict"), "conflict"],
      [failure("22023", "gallery_invalid"), "invalid"], [failure("XX000"), "load_failed"]]) {
      await rejects(made(client({ list_gallery_photos: () => error })).photos(id(1)), code, a, JSON.stringify(error));
    }
    await rejects(made(offline).photos(id(1)), "load_failed", a, "a read that fails is a failed read, not an unconfirmed change");
  });

  t.testAsync("[gallery service] asking for numbers and links: what is sent, and what a link must be", async (a) => {
    const held = gallery.galleryCleanAlbum(album(1));
    const answer = (photos = [given(1), given(2)], values = {}) => result({ album: album(1), seconds: 900, photos, ...values });
    const double = client({ reserve_gallery_photos: () => answer() });
    const got = await made(double).reserve(held, [{ full: 4567890, thumb: 98765, name: "a.jpg" }, { full: 3000000, thumb: 54321 }]);
    a.equal(JSON.stringify(double.calls), JSON.stringify([["reserve_gallery_photos", { p_album: id(1),
      p_photos: [{ full: 4567890, thumb: 98765 }, { full: 3000000, thumb: 54321 }] }]]), "the two sizes of each photo, and nothing else about it");
    a.equal([got.seconds, got.photos.length, got.photos[0].number, got.photos[1].number].join("|"), "900|2|1|2");
    a.equal(got.photos[1].thumb, link("2026-12-05-invented-album-1", 2, "thumb"));
    const silent = client({ reserve_gallery_photos: () => answer() });
    const twentyOne = Array.from({ length: 21 }, () => ({ full: 1000, thumb: 100 }));
    for (const [label, sizes] of [["no photos", []], ["twenty-one photos", twentyOne], ["not a list", { full: 1, thumb: 1 }], ["no full size", [{ thumb: 100 }]],
      ["no small size", [{ full: 1000 }]], ["nothing in it", [{ full: 0, thumb: 100 }]], ["half a byte", [{ full: 1000.5, thumb: 100 }]],
      ["a size in letters", [{ full: "1000", thumb: 100 }]], ["over 40 MB", [{ full: 41943041, thumb: 100 }]], ["a small copy over 2 MB", [{ full: 1000, thumb: 2097153 }]],
      ["one of two is wrong", [{ full: 1000, thumb: 100 }, null]]]) {
      await rejects(made(silent).reserve(held, sizes), "invalid", a, label);
    }
    await rejects(made(silent).reserve(null, [{ full: 1000, thumb: 100 }]), "invalid", a);
    a.equal(silent.calls.length, 0);
    a.equal((await made(client({ reserve_gallery_photos: () => answer([given(1)]) })).reserve(held, [{ full: 41943040, thumb: 2097152 }])).photos.length, 1, "the limits themselves are allowed");
    // The answer: as many photos as were asked, numbered one after the other, each link naming its own object and signed.
    const two = [{ full: 1000, thumb: 100 }, { full: 1000, thumb: 100 }];
    for (const [label, wrong] of [["fewer than asked", answer([given(1)])], ["numbers that skip", answer([given(1), given(3)])],
      ["a link for another photo", answer([given(1), { ...given(2), full: link("2026-12-05-invented-album-1", 7, "full") }])],
      ["a link for another album", answer([given(1), { ...given(2), thumb: link("tiger", 2, "thumb") }])],
      ["the two links swapped", answer([given(1), { number: 2, full: given(2).thumb, thumb: given(2).full }])],
      ["a link without a signature", answer([given(1), { ...given(2), full: given(2).full.replace(/&X-Amz-Signature=.*/, "") }])],
      ["a link that is no address", answer([given(1), { ...given(2), full: "javascript:alert(1)" }])],
      ["a link with a space", answer([given(1), { ...given(2), full: given(2).full.replace("store.", "store .") }])],
      ["no number", answer([given(1), { full: given(2).full, thumb: given(2).thumb }])], ["another album", answer(undefined, { album: album(2) })],
      ["no time", answer(undefined, { seconds: 0 })], ["a day", answer(undefined, { seconds: 86400 })], ["nothing", result(null)]]) {
      await rejects(made(client({ reserve_gallery_photos: () => wrong })).reserve(held, two), "unconfirmed", a, label);
    }
    for (const [error, code] of [[failure("P0001", "gallery_storage_missing"), "not_set_up"], [failure("P0001", "gallery_full"), "full"],
      [failure("P0001", "gallery_too_many_uploads"), "too_many"], [failure("P0001", "gallery_conflict"), "conflict"],
      [failure("42501", "gallery_forbidden"), "access_denied"], [failure("22023", "gallery_invalid"), "invalid"], [failure("XX000"), "unconfirmed"]]) {
      await rejects(made(client({ reserve_gallery_photos: () => error })).reserve(held, two), code, a, JSON.stringify(error));
    }
    await rejects(made(offline).reserve(held, two), "unconfirmed", a, "numbers may have been given out");
    // An album of before: photo 136 of the album with 135, under its own folder.
    const before = gallery.galleryCleanAlbum(album(3, { slug: "tiger", legacy: true, published: true, mine: false, can_edit: false, photos: 135, cover: 127 }));
    const old = client({ reserve_gallery_photos: () => result({ album: album(3, { slug: "tiger", legacy: true, published: true, mine: false, can_edit: false, photos: 135, cover: 127 }),
      seconds: 900, photos: [given(136, "tiger")] }) });
    a.equal((await made(old).reserve(before, [{ full: 1000, thumb: 100 }])).photos[0].number, 136);
  });

  t.testAsync("[gallery service] saying which photos arrived", async (a) => {
    const held = gallery.galleryCleanAlbum(album(1));
    const answer = (arrived, values = {}) => result({ album: album(1, { photos: arrived.length, cover: arrived.length ? arrived[0] : null, ...values }), arrived });
    const double = client({ confirm_gallery_photos: () => answer([1, 3]) });
    const after = await made(double).confirm(held, [3, 1], [2]);
    a.equal(JSON.stringify(double.calls), JSON.stringify([["confirm_gallery_photos", { p_album: id(1), p_arrived: [3, 1], p_failed: [2] }]]));
    a.equal([after.photos, after.cover].join("|"), "2|1", "the album as it is now");
    a.equal((await made(client({ confirm_gallery_photos: () => answer([]) })).confirm(held, [], [2])).photos, 0, "giving a number up alone");
    const silent = client({ confirm_gallery_photos: () => answer([1]) });
    for (const [label, arrived, failed] of [["nothing at all", [], []], ["a number in both", [1], [1]], ["a number twice", [1, 1], []], ["no number", [0], []],
      ["a number in letters", ["1"], []], ["not lists", 1, 2], ["twenty-one numbers", Array.from({ length: 21 }, (_, index) => index + 1), []], ["over 9999", [10000], []]]) {
      await rejects(made(silent).confirm(held, arrived, failed), "invalid", a, label);
    }
    await rejects(made(silent).confirm({ id: "one" }, [1], []), "invalid", a);
    a.equal(silent.calls.length, 0);
    for (const [label, wrong] of [["other numbers arrived", answer([2])], ["fewer arrived", answer([1])], ["another album", result({ album: album(2, { photos: 2, cover: 1 }), arrived: [1, 3] })],
      ["no word on what arrived", result({ album: album(1, { photos: 2, cover: 1 }) })], ["nothing", result(null)]]) {
      await rejects(made(client({ confirm_gallery_photos: () => wrong })).confirm(held, [1, 3], []), "unconfirmed", a, label);
    }
    for (const [error, code] of [[failure("P0001", "gallery_conflict"), "conflict"], [failure("42501", "gallery_forbidden"), "access_denied"],
      [failure("22023", "gallery_invalid"), "invalid"]]) {
      await rejects(made(client({ confirm_gallery_photos: () => error })).confirm(held, [1], []), code, a, JSON.stringify(error));
    }
    await rejects(made(offline).confirm(held, [1], []), "unconfirmed", a);
    a.equal([gallery.GALLERY_LIMITS.full, gallery.GALLERY_LIMITS.thumb, gallery.GALLERY_LIMITS.batch].join("|"), "41943040|2097152|20", "the limits are the database's");
  });

  // ---- Removing photos, and the photo credit (migration 0021) ----------------------------------
  const deletes = (number, slug = "2026-12-05-invented-album-1") => ({ number, full: link(slug, number, "full"), thumb: link(slug, number, "thumb") });

  t.testAsync("[gallery service] removing photos: what is sent, what the links must be, and finishing", async (a) => {
    const held = gallery.galleryCleanAlbum(album(1, { photos: 5, cover: 1, published: true }));
    const answer = (photos = [deletes(2), deletes(4)], values = {}) => result({ album: album(1, { photos: 3, cover: 1, published: true }), seconds: 900, photos, ...values });
    const double = client({ remove_gallery_photos: () => answer() });
    const got = await made(double).removePhotos(held, [4, 2]);
    a.equal(JSON.stringify(double.calls), JSON.stringify([["remove_gallery_photos", { p_album: id(1), p_numbers: [2, 4] }]]), "the numbers go in order");
    a.equal([got.seconds, got.photos.map((photo) => photo.number).join(","), got.album.photos].join("|"), "900|2,4|3");
    a.equal(got.photos[0].thumb, link("2026-12-05-invented-album-1", 2, "thumb"));
    const silent = client({ remove_gallery_photos: () => answer(), forget_gallery_photos: () => result({ album: album(1), forgotten: [2] }) });
    for (const kind of ["removePhotos", "forgetPhotos"]) {
      for (const [label, numbers] of [["no numbers", []], ["twenty-one numbers", Array.from({ length: 21 }, (_, index) => index + 1)], ["a number twice", [2, 2]],
        ["no number", [0]], ["over 9999", [10000]], ["a number in letters", ["2"]], ["not a list", 2], ["nothing", null]]) {
        await rejects(made(silent)[kind](held, numbers), "invalid", a, `${kind}: ${label}`);
      }
      await rejects(made(silent)[kind]({ id: "one" }, [2]), "invalid", a, kind);
    }
    a.equal(silent.calls.length, 0);
    // The answer: as many photos as were named, in order, each link naming its own file and signed.
    for (const [label, wrong] of [["fewer than named", answer([deletes(2)])], ["other photos", answer([deletes(2), deletes(5)])], ["out of order", answer([deletes(4), deletes(2)])],
      ["a link for another photo", answer([deletes(2), { ...deletes(4), full: link("2026-12-05-invented-album-1", 5, "full") }])],
      ["a link for another album", answer([deletes(2), { ...deletes(4), thumb: link("tiger", 4, "thumb") }])],
      ["a link without a signature", answer([deletes(2), { ...deletes(4), full: deletes(4).full.replace(/&X-Amz-Signature=.*/, "") }])],
      ["another album", answer(undefined, { album: album(2, { photos: 3, cover: 1 }) })], ["no time", answer(undefined, { seconds: 0 })], ["nothing", result(null)]]) {
      await rejects(made(client({ remove_gallery_photos: () => wrong })).removePhotos(held, [2, 4]), "unconfirmed", a, label);
    }
    for (const [error, code] of [[failure("P0001", "gallery_last_photo"), "last_photo"], [failure("P0001", "gallery_storage_missing"), "not_set_up"],
      [failure("P0001", "gallery_conflict"), "conflict"], [failure("42501", "gallery_forbidden"), "access_denied"], [failure("22023", "gallery_invalid"), "invalid"],
      [failure("XX000"), "unconfirmed"]]) {
      await rejects(made(client({ remove_gallery_photos: () => error })).removePhotos(held, [2]), code, a, JSON.stringify(error));
    }
    await rejects(made(offline).removePhotos(held, [2]), "unconfirmed", a, "the photos may be hidden");
    // Finishing.
    const finish = client({ forget_gallery_photos: () => result({ album: album(1, { photos: 3, cover: 1, published: true }), forgotten: [2, 4] }) });
    const after = await made(finish).forgetPhotos(held, [4, 2]);
    a.equal(JSON.stringify(finish.calls), JSON.stringify([["forget_gallery_photos", { p_album: id(1), p_numbers: [2, 4] }]]));
    a.equal(after.photos, 3);
    for (const [label, wrong] of [["other numbers forgotten", result({ album: album(1), forgotten: [2, 5] })], ["fewer forgotten", result({ album: album(1), forgotten: [2] })],
      ["another album", result({ album: album(2), forgotten: [2, 4] })], ["no word on what was forgotten", result({ album: album(1) })], ["nothing", result(null)]]) {
      await rejects(made(client({ forget_gallery_photos: () => wrong })).forgetPhotos(held, [2, 4]), "unconfirmed", a, label);
    }
    for (const [error, code] of [[failure("P0001", "gallery_conflict"), "conflict"], [failure("42501", "gallery_forbidden"), "access_denied"]]) {
      await rejects(made(client({ forget_gallery_photos: () => error })).forgetPhotos(held, [2]), code, a, JSON.stringify(error));
    }
    await rejects(made(offline).forgetPhotos(held, [2]), "unconfirmed", a);
  });

  t.testAsync("[gallery service] the photo credit: sent only when the form has one, and read back", async (a) => {
    const today = "2026-12-10";
    const details = (values) => gallery.galleryDetails({ title: "Invented Album", played_on: "2026-12-05", competition: "", ...values }, today);
    a.equal(JSON.stringify(details({}).details), JSON.stringify({ title: "Invented Album", played_on: "2026-12-05", competition: null }), "no credit in the form: none is sent");
    a.equal(details({ credit: "  Invented   Studio " }).details.credit, "Invented Studio", "tidied");
    a.equal(details({ credit: "" }).details.credit, null, "an empty credit asks for the uploaders' names");
    a.equal(details({ credit: "   " }).details.credit, null);
    a.equal(details({ credit: null }).details.credit, null);
    a.equal(details({ credit: "y".repeat(120) }).details.credit.length, 120);
    for (const bad of ["y".repeat(121), 7, ["a"], "a\u0007b"]) a.equal(details({ credit: bad }).problem, "credit", JSON.stringify(bad).slice(0, 30));
    a.equal(gallery.GALLERY_LIMITS.credit, 120);
    // Created with a credit: the answer must hold the one that was written.
    const made1 = client({ save_gallery_album: () => result(album(1, { credit: "Invented Studio", credit_written: "Invented Studio" })) });
    const created = await made(made1).create({ title: "Invented Album 1", played_on: "2026-12-05", competition: "Invented Cup", credit: "Invented Studio" });
    a.equal(JSON.stringify(made1.calls[0][1].p_details), JSON.stringify({ title: "Invented Album 1", played_on: "2026-12-05", competition: "Invented Cup",
      credit: "Invented Studio" }));
    a.equal(created.creditWritten, "Invented Studio");
    await rejects(made(client({ save_gallery_album: () => result(album(1, { credit: "Somebody Else", credit_written: "Somebody Else" })) }))
      .create({ title: "Invented Album 1", played_on: "2026-12-05", competition: "Invented Cup", credit: "Invented Studio" }), "unconfirmed", a, "another credit came back");
    // Saved with an empty credit: the uploaders' names come back, and no written credit.
    const held = gallery.galleryCleanAlbum(album(1, { credit: "Invented Studio", credit_written: "Invented Studio" }));
    const saved = client({ save_gallery_album: () => result(album(1, { photos: 1, cover: 1, credit: "Pat Invented", credit_written: null })) });
    const back = await made(saved).save(held, { title: "Invented Album 1", played_on: "2026-12-05", competition: "Invented Cup", credit: "" });
    a.equal(saved.calls[0][1].p_details.credit, null);
    a.equal([back.credit, back.creditWritten].join("|"), "Pat Invented|");
    await rejects(made(client({ save_gallery_album: () => result(album(1, { credit: "Invented Studio", credit_written: "Invented Studio" })) }))
      .save(held, { title: "Invented Album 1", played_on: "2026-12-05", competition: "Invented Cup", credit: "" }), "unconfirmed", a, "the written credit stayed");
    // Saved without a word on the credit (the cover is chosen): none is sent, and whatever comes back is taken.
    const cover = client({ save_gallery_album: () => result(album(1, { photos: 3, cover: 2, credit: "Invented Studio", credit_written: "Invented Studio" })) });
    const chosen = await made(cover).save(gallery.galleryCleanAlbum(album(1, { photos: 3, cover: 1 })),
      { title: "Invented Album 1", played_on: "2026-12-05", competition: "Invented Cup", cover: 2 });
    a.equal("credit" in cover.calls[0][1].p_details, false);
    a.equal([chosen.cover, chosen.creditWritten].join("|"), "2|Invented Studio");
  });
  t.testAsync("[gallery] the club's games, for the form of a new album: every game up to today, the latest first", async (a) => {
    const game = (id, date, home, away, values = {}) => ({ id, date, home: { name: home }, away: { name: away }, competition: "League", ...values });
    const swpl = { label: "SWPL", data: {
      results: [game("s1", "2026-12-06", "CalBlue FC", "Invented United"),
        game("s2", "2026-11-22", "Invented Rovers", "CalBlue FC", { competition: "Invented Cup Group Stage" }),
        game("s0", "2026-08-30", "CalBlue FC", "Invented Albion")],                  // months ago: offered too
      fixtures: [game("s3", "2026-12-10", "Invented City", "CALBLUE FC"),            // today, still listed as to come
        game("s1", "2026-12-06", "CalBlue FC", "Invented United"),                   // listed twice
        game("s4", "2026-12-11", "CalBlue FC", "Invented Athletic")] } };            // tomorrow
    const nccsf = { label: "NCCSF", data: {
      results: [game("n1", "2026-12-06", "Invented Wanderers", "CalBlue", { competition: "2026 Invented Fall League" }),
        game("n2", "2026-11-05", "Cal Blue", "  Invented   Town ", { competition: "" })],
      fixtures: "none" } };
    const games = gallery.galleryGames([swpl, nccsf], "2026-12-10");
    a.equal(JSON.stringify(games), JSON.stringify([
      { id: "SWPL:s3", day: "2026-12-10", opponent: "Invented City", title: "CalBlue vs Invented City", competition: "2026 SWPL Pacific Premier League",
        label: "2026-12-10 · CalBlue vs Invented City" },
      { id: "NCCSF:n1", day: "2026-12-06", opponent: "Invented Wanderers", title: "CalBlue vs Invented Wanderers", competition: "2026 Invented Fall League",
        label: "2026-12-06 · CalBlue vs Invented Wanderers" },
      { id: "SWPL:s1", day: "2026-12-06", opponent: "Invented United", title: "CalBlue vs Invented United", competition: "2026 SWPL Pacific Premier League",
        label: "2026-12-06 · CalBlue vs Invented United" },
      { id: "SWPL:s2", day: "2026-11-22", opponent: "Invented Rovers", title: "CalBlue vs Invented Rovers", competition: "Invented Cup Group Stage",
        label: "2026-11-22 · CalBlue vs Invented Rovers" },
      { id: "NCCSF:n2", day: "2026-11-05", opponent: "Invented Town", title: "CalBlue vs Invented Town", competition: "",
        label: "2026-11-05 · CalBlue vs Invented Town" },
      { id: "SWPL:s0", day: "2026-08-30", opponent: "Invented Albion", title: "CalBlue vs Invented Albion", competition: "2026 SWPL Pacific Premier League",
        label: "2026-08-30 · CalBlue vs Invented Albion" },
    ]));
    // A game is offered on its own day, and not before it.
    a.equal(gallery.galleryGames([swpl, nccsf], "2026-12-11").map((one) => one.id)[0], "SWPL:s4");
    a.equal(gallery.galleryGames([swpl, nccsf], "2026-12-09").map((one) => one.id)[0], "NCCSF:n1");
    // What a game is filled into the form with can be sent as it is.
    for (const one of games) {
      a.equal(typeof gallery.galleryDetails({ title: one.title, played_on: one.day, competition: one.competition }, "2026-12-10").details, "object", one.id);
    }
    // What is not a game of the club with a day is left out.
    const left = (entry) => gallery.galleryGames([{ label: "SWPL", data: { results: [entry] } }], "2026-12-10").length;
    a.equal(left(game("x", "2026-12-06", "CalBlue FC", "Invented United")), 1);
    for (const [label, entry] of [["two other teams", game("x", "2026-12-06", "Invented United", "Invented Rovers")], ["the club against itself", game("x", "2026-12-06", "CalBlue", "CalBlue FC")],
      ["no day", game("x", "soon", "CalBlue FC", "Invented United")], ["a day that is not in the calendar", game("x", "2026-11-31", "CalBlue FC", "Invented United")],
      ["no id", game("", "2026-12-06", "CalBlue FC", "Invented United")], ["an id that is no text", game(7, "2026-12-06", "CalBlue FC", "Invented United")],
      ["a team without a name", { id: "x", date: "2026-12-06", home: { name: "CalBlue FC" }, away: {} }], ["a name of 101 characters", game("x", "2026-12-06", "CalBlue FC", "I".repeat(101))],
      ["a name with a control character", game("x", "2026-12-06", "CalBlue FC", "Invented\u0007United")], ["no teams", { id: "x", date: "2026-12-06" }],
      ["not an entry", "CalBlue FC vs Invented United"], ["nothing", null]]) {
      a.equal(left(entry), 0, label);
    }
    // A file that is not a schedule gives no game, and does not stop the others.
    for (const bad of [null, "SWPL", [swpl.data], { label: "SWPL" }, { label: "SWPL", data: [] }, { label: "", data: swpl.data }, { label: 7, data: swpl.data },
      { label: "SWPL", data: { results: "none", fixtures: null } }]) {
      a.equal(gallery.galleryGames([bad, nccsf], "2026-12-10").map((one) => one.id).join(","), "NCCSF:n1,NCCSF:n2", JSON.stringify(bad).slice(0, 40));
    }
    for (const bad of [null, undefined, "SWPL", {}]) a.equal(gallery.galleryGames(bad, "2026-12-10").length, 0, JSON.stringify(bad));
    for (const bad of ["soon", "", null, 20261210]) a.equal(gallery.galleryGames([swpl], bad).length, 0, JSON.stringify(bad));
    a.equal(Array.isArray(gallery.galleryGames([swpl])), true, "today is read from the clock when it is not given");
    // At most sixty, which is more than a season holds: the latest.
    const dayOf = (index) => new Date(Date.UTC(2026, 8, 1 + index)).toISOString().slice(0, 10);   // September 1 and the days after it
    const many = { label: "NCCSF", data: { results: Array.from({ length: 70 }, (_, index) => game(`m${index}`, dayOf(index), "CalBlue", `Invented Team ${index}`)) } };
    const offered = gallery.galleryGames([many], "2026-12-10");
    a.equal(offered.length, 60);
    a.equal([offered[0].day, offered[59].day].join(" to "), "2026-11-09 to 2026-09-11");
    // The year in a league game's competition is the game's own.
    a.equal(gallery.galleryGames([{ label: "SWPL", data: { results: [game("y", "2027-01-03", "CalBlue FC", "Invented United")] } }], "2027-01-05")[0].competition,
      "2027 SWPL Pacific Premier League");
  });

  t.testAsync("[gallery] reading the schedule files: each is asked for once, and one that cannot be read is left out", async (a) => {
    const game = (id, date, home, away) => ({ id, date, home: { name: home }, away: { name: away }, competition: "Invented League" });
    const asked = [];
    const files = {
      "../data/one.json": { ok: true, json: async () => ({ results: [game("a", "2026-12-06", "CalBlue", "Invented United")] }) },
      "../data/two.json": { ok: false, json: async () => ({ results: [game("b", "2026-12-06", "CalBlue", "Invented Rovers")] }) },
      "../data/four.json": { ok: true, json: async () => { throw new SyntaxError("not JSON"); } },
      "../data/five.json": { ok: true, json: async () => ({ fixtures: [game("e", "2026-12-09", "Invented Town", "CalBlue")] }) },
    };
    const fetcher = async (url, init) => {
      asked.push([url, init.cache, init.signal]);
      if (url === "../data/three.json") throw new Error("offline");
      return files[url];
    };
    const signal = { aborted: false };
    const sources = ["one", "two", "three", "four", "five"].map((name) => ({ label: `Invented ${name}`, url: `../data/${name}.json` }));
    const games = await gallery.galleryLoadGames(fetcher, sources, { signal, today: "2026-12-10" });
    a.equal(games.map((one) => `${one.id} ${one.title}`).join(" | "), "Invented five:e CalBlue vs Invented Town | Invented one:a CalBlue vs Invented United");
    a.equal(JSON.stringify(asked.map(([url, cache]) => [url, cache])), JSON.stringify(sources.map((source) => [source.url, "no-store"])));
    a.equal(asked.every(([, , sent]) => sent === signal), true, "the page's signal goes with every request");
    for (const none of [null, undefined, [], "files"]) a.equal((await gallery.galleryLoadGames(fetcher, none, { today: "2026-12-10" })).length, 0, JSON.stringify(none));
    a.equal((await gallery.galleryLoadGames(async () => { throw new Error("offline"); }, sources, { today: "2026-12-10" })).length, 0, "no file at all: no game, and no failure");
  });
}
