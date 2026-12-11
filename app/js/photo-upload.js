// Uploading photos to an album, and removing them: the queue behind the album's page.
//
// A chosen file is made ready in the browser (js/photo-files.js), the database gives it a number
// and two links (migration 0020), the browser puts its small copy and its full-size copy to the
// links, and the database is told which photos arrived. Files go three at a time: each link is
// used as soon as it is given, and a phone holds few photos at once.
// What makes a file ready, what puts a copy, and the album service are handed in: the
// command-line test runner loads this file on its own. No imports.
export const UPLOAD_LIMITS = Object.freeze({ batch: 3, together: 3, tries: 2, confirms: 3 });
// Refusals that end the whole queue: asking again for the next file would be refused the same way.
const UPLOAD_HALTS = Object.freeze(["not_set_up", "full", "too_many", "access_denied", "conflict", "busy", "unconfirmed", "load_failed", "invalid"]);

function uploadError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

/**
 * Put one copy to its link. Resolves when the bucket took it. Fails with link_refused (the
 * bucket did not accept the link: it ran out, or the file is not the one it was signed for),
 * upload_failed (the connection, or the bucket) or stopped.
 */
export function uploadPut(url, blob, { onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(uploadError("stopped")); return; }
    const request = new XMLHttpRequest();
    request.open("PUT", url);
    request.setRequestHeader("Content-Type", "image/jpeg");
    if (typeof onProgress === "function") {
      request.upload.onprogress = (event) => { if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total); };
    }
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) resolve();
      else reject(uploadError(request.status === 403 || request.status === 400 ? "link_refused" : "upload_failed"));
    };
    request.onerror = () => reject(uploadError("upload_failed"));
    request.onabort = () => reject(uploadError("stopped"));
    if (signal) signal.addEventListener("abort", () => request.abort(), { once: true });
    request.send(blob);
  });
}

/**
 * Delete one file of the bucket through its link. Resolves when the bucket says it is gone (it
 * says so too when the file was not there). Fails with link_refused, upload_failed or stopped.
 */
export function uploadDelete(url, { signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(uploadError("stopped")); return; }
    const request = new XMLHttpRequest();
    request.open("DELETE", url);
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) resolve();
      else reject(uploadError(request.status === 403 || request.status === 400 ? "link_refused" : "upload_failed"));
    };
    request.onerror = () => reject(uploadError("upload_failed"));
    request.onabort = () => reject(uploadError("stopped"));
    if (signal) signal.addEventListener("abort", () => request.abort(), { once: true });
    request.send();
  });
}

/**
 * Remove photos of an album, twenty at a time: the database hides them and gives links, their
 * files are deleted through the links, and the database then forgets their rows. Answers
 * { album, removed, left, problem }: the album as it is afterwards, the numbers that are gone,
 * the numbers that are hidden with files still to delete, and "" or the code that stopped it
 * (the album service's: last_photo, access_denied, conflict, not_set_up, unconfirmed, ...).
 * It never throws: what was removed before a refusal stays removed.
 */
export async function removeAlbumPhotos({ service, album, numbers, remove = uploadDelete, signal } = {}) {
  let current = album;
  const removed = [];
  const left = [];
  const wanted = [...new Set(numbers || [])].sort((first, second) => first - second);
  const code = (error) => (typeof error?.code === "string" ? error.code : "unconfirmed");
  for (let start = 0; start < wanted.length; start += 20) {
    let given;
    try { given = await service.removePhotos(current, wanted.slice(start, start + 20), { signal }); }
    catch (error) { return { album: current, removed, left, problem: code(error) }; }
    current = given.album;
    const gone = [];
    await Promise.all(given.photos.map(async (photo) => {
      // The small copy first: it is what the pages show.
      try { await remove(photo.thumb, { signal }); await remove(photo.full, { signal }); gone.push(photo.number); }
      catch { left.push(photo.number); }
    }));
    gone.sort((first, second) => first - second);
    if (gone.length) {
      try { current = await service.forgetPhotos(current, gone, { signal }); removed.push(...gone); }
      catch (error) { left.push(...gone); left.sort((first, second) => first - second); return { album: current, removed, left, problem: code(error) }; }
    }
  }
  left.sort((first, second) => first - second);
  return { album: current, removed, left, problem: "" };
}

/**
 * The queue of one album's page. `service` is the album service (reserve, confirm), `album` the
 * album as the page read it, `prepare(file)` makes a file ready ({ full, thumb }), `put` puts a
 * copy. `onChange(state, event)` is called whenever something changed; `event.added` are the
 * numbers of photos that just arrived.
 *
 * state: { album, running, halted, items, added }. An item: { key, name, bytes, status,
 * progress, number, problem }. status: waiting, preparing, uploading, done, failed. `problem` is
 * a code: one of photo-files' (not_a_photo, too_large, too_many_pixels, cannot_convert), one of
 * the album service's, or upload_failed, link_refused, stopped. `halted` is the code that
 * stopped the queue, "" while it runs or is done.
 */
export function createPhotoUploader({ service, album, prepare, put = uploadPut, onChange = () => {},
  pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  const items = [];
  let current = album;
  let running = false;
  let stopped = false;
  let halted = "";
  let serial = 0;
  let added = 0;
  // What stops the calls and the copies on their way when the page is left. It is the browser's
  // own kind of signal: the database's client and the request that puts a copy take no other.
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const signal = controller ? controller.signal : undefined;

  const state = () => ({ album: current, running, halted, added,
    items: items.map((item) => ({ key: item.key, name: item.name, bytes: item.bytes, status: item.status, progress: item.progress,
      number: item.number, problem: item.problem })) });
  const tell = (event = {}) => { try { onChange(state(), event); } catch { /* the page's own trouble is not the queue's */ } };
  function fail(item, problem) {
    item.status = "failed"; item.problem = problem || "upload_failed"; item.progress = 0; item.number = null; item.ready = null; item.links = null;
  }

  // Put one copy, once more if the connection failed. A link the bucket refused is not tried again.
  async function sent(url, blob, onProgress) {
    let last = "upload_failed";
    for (let attempt = 0; attempt < UPLOAD_LIMITS.tries; attempt += 1) {
      if (stopped) throw uploadError("stopped");
      try {
        await put(url, blob, { onProgress, signal });
        return;
      } catch (error) {
        last = typeof error?.code === "string" ? error.code : "upload_failed";
        if (last !== "upload_failed") break;
      }
    }
    throw uploadError(last);
  }

  async function batch(chosen) {
    // 1. Each file is made ready, one after the other.
    const ready = [];
    for (const item of chosen) {
      if (stopped) return;
      item.status = "preparing"; item.problem = ""; tell();
      try {
        const made = await prepare(item.file);
        if (!(made?.full?.size >= 1) || !(made?.thumb?.size >= 1)) throw uploadError("not_a_photo");
        item.ready = made; ready.push(item);
      } catch (error) { fail(item, typeof error?.code === "string" ? error.code : "not_a_photo"); tell(); }
    }
    if (stopped || !ready.length) return;
    // 2. The database gives each a number and two links.
    let given;
    try {
      given = await service.reserve(current, ready.map((item) => ({ full: item.ready.full.size, thumb: item.ready.thumb.size })), { signal });
    } catch (error) {
      const code = typeof error?.code === "string" ? error.code : "unconfirmed";
      for (const item of ready) fail(item, code);
      // Whatever the refusal, asking for the next files would be refused the same way: the queue ends here.
      halted = UPLOAD_HALTS.includes(code) || code === "stale_request" ? code : "unconfirmed";
      tell();
      return;
    }
    current = given.album;
    ready.forEach((item, index) => { item.links = given.photos[index]; item.number = given.photos[index].number; item.status = "uploading"; item.progress = 0; });
    tell();
    // 3. The two copies of each photo are put, the small one first, the photos side by side.
    const arrived = [];
    const lost = [];
    const waiting = [...ready];
    const worker = async () => {
      for (let item = waiting.shift(); item; item = waiting.shift()) {
        try {
          await sent(item.links.thumb, item.ready.thumb);
          await sent(item.links.full, item.ready.full, (part) => { item.progress = Math.max(0, Math.min(1, part)); tell(); });
          arrived.push(item.number);
        } catch (error) { lost.push(item.number); item.trouble = typeof error?.code === "string" ? error.code : "upload_failed"; }
      }
    };
    await Promise.all(Array.from({ length: Math.min(UPLOAD_LIMITS.together, ready.length) }, worker));
    arrived.sort((left, right) => left - right); lost.sort((left, right) => left - right);
    // 4. The database is told which arrived. Its answer is asked for again when it does not come.
    let confirmed = null;
    let refused = "";
    for (let attempt = 0; attempt < UPLOAD_LIMITS.confirms && !confirmed && !stopped; attempt += 1) {
      try { confirmed = await service.confirm(current, arrived, lost, { signal }); }
      catch (error) {
        refused = typeof error?.code === "string" ? error.code : "unconfirmed";
        if (!["unconfirmed", "busy", "load_failed"].includes(refused)) break;
        await pause(1500 * (attempt + 1));
      }
    }
    if (!confirmed) {
      // The photos may be in the bucket; the database does not show them. The page reads the album again.
      for (const item of ready) fail(item, stopped ? "stopped" : "unconfirmed");
      if (!stopped) halted = UPLOAD_HALTS.includes(refused) ? refused : "unconfirmed";
      tell();
      return;
    }
    current = confirmed;
    for (const item of ready) {
      if (arrived.includes(item.number)) { item.status = "done"; item.progress = 1; item.ready = null; item.links = null; item.file = null; added += 1; }
      else fail(item, item.trouble);
    }
    tell({ added: arrived });
  }

  async function run() {
    if (running || stopped) return;
    running = true; tell();
    try {
      while (!stopped && !halted) {
        const chosen = items.filter((item) => item.status === "waiting").slice(0, UPLOAD_LIMITS.batch);
        if (!chosen.length) break;
        await batch(chosen);
      }
    } finally { running = false; tell(); }
  }

  return {
    state,
    /** Add chosen files to the queue, in their order, and start. */
    add(files) {
      if (stopped) return;
      for (const file of Array.from(files || [])) {
        items.push({ key: serial += 1, name: typeof file?.name === "string" ? file.name : "", bytes: Number.isFinite(file?.size) ? file.size : 0,
          status: "waiting", progress: 0, number: null, problem: "", file, ready: null, links: null, trouble: "" });
      }
      tell();
      void run();
    },
    /** Try the files again that were not added: all of them, or the one with this key. */
    retry(key) {
      if (stopped) return;
      for (const item of items) {
        if (item.status === "failed" && item.file && (key === undefined || item.key === key)) { item.status = "waiting"; item.problem = ""; item.trouble = ""; }
      }
      halted = "";
      tell();
      void run();
    },
    /** Take a file off the queue that is waiting or was not added. */
    remove(key) {
      const index = items.findIndex((item) => item.key === key && (item.status === "waiting" || item.status === "failed"));
      if (index >= 0) { items.splice(index, 1); tell(); }
    },
    /** Forget the files that were added: the list then shows only what is left to do. */
    clear() {
      for (let index = items.length - 1; index >= 0; index -= 1) if (items[index].status === "done") items.splice(index, 1);
      tell();
    },
    /** The page is left: nothing more is asked or put. */
    stop() {
      stopped = true;
      if (controller) controller.abort();
    },
  };
}
