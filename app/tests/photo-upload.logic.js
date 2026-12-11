// The upload queue: what it asks of the album service, in which order it puts copies, and what
// it does when something fails. Invented files; nothing is decoded, drawn or sent.
export function photoUploadLogicTests(upload, t) {
  const id = "c04a0000-0000-4000-8000-000000000001";
  const album = (photos = 0) => ({ id, slug: "2026-12-05-invented-album", photos, updatedAt: "2026-12-11T02:55:05.651337+00:00" });
  const file = (name, size = 1000) => ({ name, size });
  const error = (code) => { const made = new Error(code); made.code = code; return made; };
  // An album service that gives numbers from `next` on, and remembers what it was asked.
  function service({ next = 1, reserve, confirm } = {}) {
    const calls = { reserve: [], confirm: [] };
    let number = next;
    let held = 0;
    return { calls,
      reserve(about, sizes) {
        calls.reserve.push(sizes);
        if (reserve) { const refused = reserve(calls.reserve.length); if (refused) return Promise.reject(error(refused)); }
        const photos = sizes.map(() => { const given = number; number += 1; return { number: given, full: `full-${given}`, thumb: `thumb-${given}` }; });
        return Promise.resolve({ album: about, seconds: 900, photos });
      },
      confirm(about, arrived, failed) {
        calls.confirm.push([arrived, failed]);
        if (confirm) { const refused = confirm(calls.confirm.length); if (refused) return Promise.reject(error(refused)); }
        held += arrived.length;
        return Promise.resolve({ ...about, photos: held });
      } };
  }
  // Runs a queue to its end and returns what happened.
  async function run({ files, about = album(), prepare, put, made = service(), act }) {
    const puts = [];
    const events = [];
    const prepared = [];
    const queue = upload.createPhotoUploader({ service: made, album: about,
      prepare: prepare || (async (one) => { prepared.push(one.name); return { full: { size: one.size }, thumb: { size: 10 } }; }),
      put: put || (async (url, blob, { onProgress } = {}) => { puts.push(url); if (onProgress) onProgress(1); }),
      onChange: (state, event) => events.push({ state, event }), pause: async () => {} });
    queue.add(files);
    const settle = async () => { for (let turn = 0; turn < 400 && (queue.state().running || turn < 3); turn += 1) await Promise.resolve(); };
    await settle();
    if (act) { await act(queue); await settle(); }
    return { queue, state: queue.state(), puts, events, prepared, calls: made.calls };
  }
  const summary = (state) => state.items.map((item) => `${item.name}:${item.status}${item.number ? `#${item.number}` : ""}${item.problem ? `(${item.problem})` : ""}`).join(" ");

  t.testAsync("[photo upload] files go three at a time: made ready, given numbers, put small copy first, then confirmed", async (a) => {
    const names = ["a.jpg", "b.jpg", "c.jpg", "d.jpg", "e.jpg"];
    const done = await run({ files: names.map((name, index) => file(name, 1000 + index)) });
    a.equal(done.prepared.join(","), names.join(","), "made ready in the order chosen");
    a.equal(JSON.stringify(done.calls.reserve), JSON.stringify([[{ full: 1000, thumb: 10 }, { full: 1001, thumb: 10 }, { full: 1002, thumb: 10 }],
      [{ full: 1003, thumb: 10 }, { full: 1004, thumb: 10 }]]), "three, then the other two: each with the sizes of its two copies");
    a.equal(JSON.stringify(done.calls.confirm), JSON.stringify([[[1, 2, 3], []], [[4, 5], []]]));
    a.equal(done.puts.length, 10);
    for (const number of [1, 2, 3, 4, 5]) a.assert(done.puts.indexOf(`thumb-${number}`) < done.puts.indexOf(`full-${number}`), `photo ${number}: the small copy first`);
    a.assert(done.puts.indexOf("full-3") < done.puts.indexOf("thumb-4"), "the second round starts after the first is confirmed");
    a.equal(summary(done.state), "a.jpg:done#1 b.jpg:done#2 c.jpg:done#3 d.jpg:done#4 e.jpg:done#5");
    a.equal([done.state.running, done.state.halted, done.state.added, done.state.album.photos].join("|"), "false||5|5", "the album is as the last confirmation answered it");
    a.equal(JSON.stringify(done.events.map((entry) => entry.event.added).filter(Boolean)), JSON.stringify([[1, 2, 3], [4, 5]]), "the page is told which photos arrived");
    a.equal(upload.UPLOAD_LIMITS.batch, 3);
    // Photos are added to an album that has some: the numbers are the ones the database gives.
    const more = await run({ files: [file("f.jpg")], made: service({ next: 136 }) });
    a.equal(summary(more.state), "f.jpg:done#136");
  });

  t.testAsync("[photo upload] a file that cannot be made ready is named and the others go on; a copy that does not arrive is given up and can be tried again", async (a) => {
    const prepare = async (one) => { if (one.name === "notes.txt") throw error("not_a_photo"); if (one.name === "huge.jpg") throw error("too_large"); return { full: { size: one.size }, thumb: { size: 10 } }; };
    const first = await run({ files: [file("a.jpg"), file("notes.txt"), file("huge.jpg"), file("b.jpg")], prepare });
    a.equal(summary(first.state), "a.jpg:done#1 notes.txt:failed(not_a_photo) huge.jpg:failed(too_large) b.jpg:done#2");
    a.equal(JSON.stringify(first.calls.reserve), JSON.stringify([[{ full: 1000, thumb: 10 }], [{ full: 1000, thumb: 10 }]]), "numbers are asked only for what is ready");
    a.equal(first.state.halted, "", "the queue is not stopped by a file that is no photo");
    // The connection fails for one photo's full-size copy, twice: tried once more, then given up.
    const attempts = [];
    const put = async (url) => { attempts.push(url); if (url === "full-2") throw error("upload_failed"); };
    const second = await run({ files: [file("a.jpg"), file("b.jpg"), file("c.jpg")], put });
    a.equal(attempts.filter((url) => url === "full-2").length, 2, "tried once more");
    a.equal(JSON.stringify(second.calls.confirm), JSON.stringify([[[1, 3], [2]]]), "the database is told which arrived and which did not");
    a.equal(summary(second.state), "a.jpg:done#1 b.jpg:failed(upload_failed) c.jpg:done#3");
    a.equal(second.state.added, 2);
    // Trying it again gives it a new number: a number that was given up is not used again.
    let fails = true;
    const third = await run({ files: [file("a.jpg"), file("b.jpg")], put: async (url) => { if (fails && url === "thumb-2") throw error("upload_failed"); },
      act: async (queue) => { fails = false; queue.retry(queue.state().items[1].key); } });
    a.equal(summary(third.state), "a.jpg:done#1 b.jpg:done#3");
    a.equal(JSON.stringify(third.calls.confirm), JSON.stringify([[[1], [2]], [[3], []]]));
    // A link the bucket refuses is not tried again.
    const refused = [];
    const fourth = await run({ files: [file("a.jpg")], put: async (url) => { refused.push(url); throw error("link_refused"); } });
    a.equal(refused.join(","), "thumb-1");
    a.equal(summary(fourth.state), "a.jpg:failed(link_refused)");
    a.equal(JSON.stringify(fourth.calls.confirm), JSON.stringify([[[], [1]]]));
  });

  t.testAsync("[photo upload] a refusal of the database ends the queue, and says why; trying again takes it up", async (a) => {
    for (const code of ["not_set_up", "full", "too_many", "access_denied", "conflict"]) {
      const made = service({ reserve: () => code });
      const done = await run({ files: [file("a.jpg"), file("b.jpg"), file("c.jpg"), file("d.jpg"), file("e.jpg")], made });
      a.equal(done.state.halted, code, code);
      a.equal(summary(done.state), `a.jpg:failed(${code}) b.jpg:failed(${code}) c.jpg:failed(${code}) d.jpg:waiting e.jpg:waiting`, code);
      a.equal(done.calls.reserve.length, 1, "the next files are not asked for");
      a.equal(done.puts.length, 0);
    }
    // A refusal nobody named is treated as not confirmed. The page that was left ends quietly.
    a.equal((await run({ files: [file("a.jpg")], made: service({ reserve: () => "something_else" }) })).state.halted, "unconfirmed");
    a.equal((await run({ files: [file("a.jpg"), file("b.jpg"), file("c.jpg"), file("d.jpg"), file("e.jpg")], made: service({ reserve: () => "stale_request" }) })).state.halted,
      "stale_request");
    // Refused once, then set right: trying again uploads everything.
    const made = service({ reserve: (call) => (call === 1 ? "not_set_up" : "") });
    const again = await run({ files: [file("a.jpg"), file("b.jpg")], made, act: async (queue) => queue.retry() });
    a.equal(summary(again.state), "a.jpg:done#1 b.jpg:done#2");
    a.equal(again.state.halted, "");
  });

  t.testAsync("[photo upload] a confirmation that does not come is asked for again; without one nothing is called added", async (a) => {
    const made = service({ confirm: (call) => (call < 3 ? "unconfirmed" : "") });
    const done = await run({ files: [file("a.jpg"), file("b.jpg")], made });
    a.equal(done.calls.confirm.length, 3, "asked three times");
    a.equal(summary(done.state), "a.jpg:done#1 b.jpg:done#2");
    const never = await run({ files: [file("a.jpg"), file("b.jpg"), file("c.jpg"), file("d.jpg"), file("e.jpg")], made: service({ confirm: () => "unconfirmed" }) });
    a.equal(never.calls.confirm.length, 3);
    a.equal(never.state.halted, "unconfirmed");
    a.equal(never.state.added, 0);
    a.equal(summary(never.state), "a.jpg:failed(unconfirmed) b.jpg:failed(unconfirmed) c.jpg:failed(unconfirmed) d.jpg:waiting e.jpg:waiting");
    // A refusal that asking again cannot change is asked once.
    const refused = await run({ files: [file("a.jpg")], made: service({ confirm: () => "conflict" }) });
    a.equal(refused.calls.confirm.length, 1);
    a.equal(refused.state.halted, "conflict");
  });

  t.testAsync("[photo upload] the list: a file is taken off, added files are forgotten, and a page that is left asks for nothing more", async (a) => {
    const done = await run({ files: [file("a.jpg"), file("notes.txt")], prepare: async (one) => { if (one.name === "notes.txt") throw error("not_a_photo"); return { full: { size: 5 }, thumb: { size: 5 } }; },
      act: async (queue) => {
        const [added, failed] = queue.state().items;
        queue.remove(added.key);
        a.equal(queue.state().items.length, 2, "a file that was added is not taken off the list by Remove");
        queue.remove(failed.key);
        a.equal(summary(queue.state()), "a.jpg:done#1");
        queue.clear();
        a.equal(queue.state().items.length, 0);
        a.equal(queue.state().added, 1, "how many were added is still known");
      } });
    a.equal(done.state.items.length, 0);
    // The page is left before the files are made ready: nothing is asked of the database.
    const made = service();
    const queue = upload.createPhotoUploader({ service: made, album: album(), prepare: async () => ({ full: { size: 5 }, thumb: { size: 5 } }), put: async () => {}, pause: async () => {} });
    queue.add([file("a.jpg"), file("b.jpg")]);
    queue.stop();
    for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
    a.equal(made.calls.reserve.length, 0);
    queue.add([file("c.jpg")]);
    queue.retry();
    a.equal(queue.state().items.length, 2, "nothing is added to a queue that was stopped");
    // What is handed to the album service and to what puts a copy is one signal, and it is the
    // browser's own kind where there is one: the database's client takes no other.
    const signals = [];
    const watched = service();
    const reserve = watched.reserve;
    watched.reserve = (about, sizes, options) => { signals.push(options.signal); return reserve(about, sizes, options); };
    await run({ files: [file("a.jpg")], made: watched, put: async (_url, _blob, options) => { signals.push(options.signal); } });
    a.equal(signals.length, 3);
    a.assert(signals.every((signal) => signal === signals[0]), "one signal for the calls and the copies");
    a.assert(typeof AbortSignal === "undefined" ? signals[0] === undefined : signals[0] instanceof AbortSignal, "the browser's own kind of signal, or none");
    // Files without a name or a size, and no files at all, are taken as they come.
    const odd = await run({ files: [{}, null] });
    a.equal(odd.state.items.length, 2);
    a.equal((await run({ files: null })).state.items.length, 0);
  });

  // ---- Removing photos --------------------------------------------------------------------------
  // An album service that hides photos and forgets them, and remembers what it was asked.
  function remover({ refuse, forget } = {}) {
    const calls = { removePhotos: [], forgetPhotos: [] };
    let shown = 50;
    return { calls,
      removePhotos(about, numbers, options) {
        calls.removePhotos.push({ numbers, signal: options?.signal, photos: about.photos });
        const refused = refuse ? refuse(calls.removePhotos.length) : "";
        if (refused) return Promise.reject(error(refused));
        shown -= numbers.length;
        return Promise.resolve({ album: { ...about, photos: shown }, seconds: 900,
          photos: numbers.map((number) => ({ number, full: `delete-full-${number}`, thumb: `delete-thumb-${number}` })) });
      },
      forgetPhotos(about, numbers, options) {
        calls.forgetPhotos.push({ numbers, signal: options?.signal });
        const refused = forget ? forget(calls.forgetPhotos.length) : "";
        if (refused) return Promise.reject(error(refused));
        return Promise.resolve({ ...about, forgotten: (about.forgotten || 0) + numbers.length });
      } };
  }

  t.testAsync("[photo upload] removing photos: hidden, their files deleted, then forgotten; twenty at a time", async (a) => {
    const deleted = [];
    const made = remover();
    const done = await upload.removeAlbumPhotos({ service: made, album: album(50), numbers: [7, 3, 7, 5], remove: async (url) => { deleted.push(url); } });
    a.equal(JSON.stringify(made.calls.removePhotos.map((call) => call.numbers)), "[[3,5,7]]", "each number once, in order");
    a.equal(JSON.stringify(made.calls.forgetPhotos.map((call) => call.numbers)), "[[3,5,7]]");
    a.equal([...deleted].sort().join(","), "delete-full-3,delete-full-5,delete-full-7,delete-thumb-3,delete-thumb-5,delete-thumb-7");
    for (const number of [3, 5, 7]) a.assert(deleted.indexOf(`delete-thumb-${number}`) < deleted.indexOf(`delete-full-${number}`), "the small copy goes first");
    a.equal(JSON.stringify([done.removed, done.left, done.problem, done.album.photos, done.album.forgotten]), JSON.stringify([[3, 5, 7], [], "", 47, 3]));
    // Forty-five photos go in three requests, each finished before the next begins.
    const many = remover();
    const order = [];
    const numbers = Array.from({ length: 45 }, (_, index) => index + 1);
    const all = await upload.removeAlbumPhotos({ service: { removePhotos: (...args) => { order.push("hide"); return many.removePhotos(...args); },
      forgetPhotos: (...args) => { order.push("forget"); return many.forgetPhotos(...args); } }, album: album(50), numbers, remove: async () => {} });
    a.equal(many.calls.removePhotos.map((call) => call.numbers.length).join(","), "20,20,5");
    a.equal(many.calls.removePhotos.map((call) => call.photos).join(","), "50,30,10", "each request is made with the album as the last answer gave it");
    a.equal(order.join(","), "hide,forget,hide,forget,hide,forget");
    a.equal([all.removed.length, all.left.length, all.problem, all.album.photos, all.album.forgotten].join("|"), "45|0||5|45");
    // A file that cannot be deleted leaves its photo hidden and unforgotten; the others are finished.
    const partly = remover();
    const part = await upload.removeAlbumPhotos({ service: partly, album: album(50), numbers: [1, 2, 3],
      remove: async (url) => { if (url === "delete-full-2") throw error("upload_failed"); } });
    a.equal(JSON.stringify(partly.calls.forgetPhotos.map((call) => call.numbers)), "[[1,3]]");
    a.equal(JSON.stringify([part.removed, part.left, part.problem]), JSON.stringify([[1, 3], [2], ""]));
    // A small copy that cannot be deleted: the full-size copy of that photo is not tried.
    const tried = [];
    await upload.removeAlbumPhotos({ service: remover(), album: album(50), numbers: [9],
      remove: async (url) => { tried.push(url); throw error("upload_failed"); } });
    a.equal(tried.join(","), "delete-thumb-9");
    // No file could be deleted: nothing is forgotten.
    const none = remover();
    const nothing = await upload.removeAlbumPhotos({ service: none, album: album(50), numbers: [1, 2], remove: async () => { throw error("link_refused"); } });
    a.equal(none.calls.forgetPhotos.length, 0);
    a.equal(JSON.stringify([nothing.removed, nothing.left, nothing.problem, nothing.album.photos]), JSON.stringify([[], [1, 2], "", 48]));
  });

  t.testAsync("[photo upload] removing photos: a refusal stops it, says why, and keeps what was removed", async (a) => {
    // Refused at once: nothing is deleted.
    for (const code of ["last_photo", "access_denied", "conflict", "not_set_up", "unconfirmed", "busy"]) {
      const deleted = [];
      const made = remover({ refuse: () => code });
      const done = await upload.removeAlbumPhotos({ service: made, album: album(50), numbers: [1], remove: async (url) => { deleted.push(url); } });
      a.equal(JSON.stringify([done.removed, done.left, done.problem, deleted.length, made.calls.forgetPhotos.length, done.album.photos]),
        JSON.stringify([[], [], code, 0, 0, 50]), code);
    }
    // Refused at the second request: the first twenty stay removed.
    const second = remover({ refuse: (count) => (count === 2 ? "last_photo" : "") });
    const numbers = Array.from({ length: 25 }, (_, index) => index + 1);
    const part = await upload.removeAlbumPhotos({ service: second, album: album(50), numbers, remove: async () => {} });
    a.equal([part.removed.length, part.left.length, part.problem, part.album.photos, part.album.forgotten].join("|"), "20|0|last_photo|30|20");
    // The database does not confirm that it forgot them: they are hidden, and still to finish.
    const lost = remover({ forget: () => "unconfirmed" });
    const unsure = await upload.removeAlbumPhotos({ service: lost, album: album(50), numbers: [4, 2], remove: async () => {} });
    a.equal(JSON.stringify([unsure.removed, unsure.left, unsure.problem, unsure.album.photos]), JSON.stringify([[], [2, 4], "unconfirmed", 48]));
    // A failure without a code is not confirmed; and nothing is thrown.
    const odd = await upload.removeAlbumPhotos({ service: { removePhotos: () => Promise.reject(new Error("no code")) }, album: album(1), numbers: [1], remove: async () => {} });
    a.equal(odd.problem, "unconfirmed");
    // The signal is handed on to the calls and to what deletes a file.
    const signals = [];
    const watched = remover();
    const mark = typeof AbortController === "function" ? new AbortController().signal : undefined;
    await upload.removeAlbumPhotos({ service: watched, album: album(50), numbers: [1], signal: mark, remove: async (_url, options) => { signals.push(options.signal); } });
    a.equal(signals.length, 2);
    a.assert([...signals, watched.calls.removePhotos[0].signal, watched.calls.forgetPhotos[0].signal].every((signal) => signal === mark), "one signal for all of it");
    // No numbers: nothing is asked.
    const idle = remover();
    for (const numbers of [[], null, undefined]) {
      const empty = await upload.removeAlbumPhotos({ service: idle, album: album(50), numbers, remove: async () => {} });
      a.equal(JSON.stringify([empty.removed, empty.left, empty.problem, idle.calls.removePhotos.length]), JSON.stringify([[], [], "", 0]));
    }
  });
}
