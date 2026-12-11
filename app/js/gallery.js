// The gallery's albums (migration 0019), for photographers and admins.
//
// A photographer creates an album: a draft, which only they and the admins see, until they
// publish it. Whoever created an album, and any admin, may change its details, publish it, take
// it down again, and delete it while it has no photos. The database decides who may do what.
// This service asks, and reads each answer strictly: an answer that is not exactly as expected
// is refused.
// No imports: the command-line test runner loads this file on its own.
const GALLERY_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GALLERY_SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const GALLERY_LIMITS = Object.freeze({ title: 120, competition: 120, credit: 120, albums: 1000, photos: 9999, firstYear: 1990,
  // Uploading (migration 0020): a photo's two copies in bytes, how many photos one request names, how long a link is good.
  full: 41943040, thumb: 2097152, batch: 20, seconds: 3600 });

function galleryError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}
const galleryObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const galleryId = (value) => (typeof value === "string" && GALLERY_UUID.test(value) ? value.toLowerCase() : null);
// A moment as the database writes one ("2026-12-10T16:19:40.123456+00:00"), or null. It is sent
// back as it came: a JavaScript date would lose its last three digits.
const galleryInstant = (value) => (typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value)) ? value : null);
const galleryNumber = (value) => Number.isInteger(value) && value >= 1 && value <= GALLERY_LIMITS.photos;
const two = (value) => String(value).padStart(2, "0");

/** A day, "2026-12-06", that is in the calendar, from 1990 on. Null when it is not one. */
export function galleryDay(value) {
  const found = typeof value === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
  if (!found) return null;
  const [year, month, day] = [Number(found[1]), Number(found[2]), Number(found[3])];
  if (year < GALLERY_LIMITS.firstYear || year > 2099 || month < 1 || month > 12 || day < 1) return null;
  // Day 0 of the next month is the last day of this one.
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate() ? value : null;
}

/** Today on the club's calendar (Pacific time), as "2026-12-10". */
export function galleryToday(now = Date.now()) {
  const parts = {};
  for (const part of new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(new Date(now))) parts[part.type] = part.value;
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** The day after a day: "2026-12-31" gives "2027-01-01". */
function galleryNextDay(day) {
  const [year, month, date] = day.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, date + 1));
  return `${next.getUTCFullYear()}-${two(next.getUTCMonth() + 1)}-${two(next.getUTCDate())}`;
}

/** "Dec 6, 2026" for the day "2026-12-06". "" when it is not a day. */
export function galleryDayText(value) {
  const day = galleryDay(value);
  if (!day) return "";
  const [year, month, date] = day.split("-").map(Number);
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" })
      .format(new Date(Date.UTC(year, month - 1, date, 12)));
  } catch { return ""; }
}

// One line as the database keeps it: line breaks and tabs become spaces, runs of spaces one
// space, none around it. Null when it has another control character or is longer than `limit`.
function galleryLine(value, limit) {
  if (typeof value !== "string" || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(value)) return null;
  const line = value.replace(/\s+/g, " ").trim();
  return line.length <= limit ? line : null;
}

/**
 * An album's details as a form gives them ({ title, played_on, competition, credit }), ready to send:
 * { details }. Or { problem } naming the first field that cannot be sent: "title", "day" (not a
 * day, before 1990, or after tomorrow) or "competition".
 */
export function galleryDetails(source, today = galleryToday()) {
  const title = galleryLine(source?.title, GALLERY_LIMITS.title);
  if (!title) return { problem: "title" };
  const day = galleryDay(source?.played_on);
  if (!day || !galleryDay(today) || day > galleryNextDay(today)) return { problem: "day" };
  const competition = galleryLine(source?.competition ?? "", GALLERY_LIMITS.competition);
  if (competition === null) return { problem: "competition" };
  const details = { title, played_on: day, competition: competition || null };
  // The photo credit is sent only when the form has one: an empty one asks for the uploaders' names.
  if (source?.credit !== undefined) {
    const credit = galleryLine(source.credit ?? "", GALLERY_LIMITS.credit);
    if (credit === null) return { problem: "credit" };
    details.credit = credit || null;
  }
  return { details };
}

// ---- The club's games, for the form of a new album -------------------------------------------

const GALLERY_GAME_MOST = 60;   // how many games are offered: more than a season's schedules hold

const galleryIsClub = (name) => name.toLowerCase().replace(/\s+/g, "").startsWith("calblue");

/**
 * The club's games up to today, the latest first, from the schedule files the public site
 * publishes (data/swpl.json, data/nccsf.json): every game of the season those files hold.
 * `schedules` is [{ label, data }]. Each game is { id, day, opponent, title, competition, label }:
 * `title`, `day` and `competition` are what the form of a new album is filled with. The title is
 * written as the albums of before are: "CalBlue vs <the other team>", which is also how the news
 * links a result to its album. A game is offered once, whether its file lists it as played or
 * as still to come. An entry that is not a game of the club on a day up to today is left out.
 */
export function galleryGames(schedules, today = galleryToday()) {
  const last = galleryDay(today);
  if (!last || !Array.isArray(schedules)) return [];
  const games = new Map();
  for (const schedule of schedules) {
    const source = galleryLine(schedule?.label, 40);
    if (!source || !galleryObject(schedule.data)) continue;
    for (const list of [schedule.data.results, schedule.data.fixtures]) {
      for (const item of Array.isArray(list) ? list.slice(0, 500) : []) {
        const entry = galleryObject(item) ? item : {};
        const day = galleryDay(entry.date);
        const id = galleryLine(entry.id, 100);
        const home = galleryLine(entry.home?.name, 100);
        const away = galleryLine(entry.away?.name, 100);
        if (!day || day > last || !id || !home || !away || galleryIsClub(home) === galleryIsClub(away)) continue;
        const opponent = galleryIsClub(home) ? away : home;
        const written = galleryLine(entry.competition ?? "", GALLERY_LIMITS.competition) || "";
        // The SWPL file calls a league game "League"; the albums of before name the league.
        const competition = source === "SWPL" && !/cup/i.test(written) ? `${day.slice(0, 4)} SWPL Pacific Premier League` : written;
        const key = `${source}:${id}`;
        if (!games.has(key)) {
          games.set(key, { id: key, day, opponent, title: `CalBlue vs ${opponent}`, competition, label: `${day} · CalBlue vs ${opponent}` });
        }
      }
    }
  }
  return [...games.values()].sort((a, b) => (a.day !== b.day ? (a.day < b.day ? 1 : -1) : a.id < b.id ? -1 : 1)).slice(0, GALLERY_GAME_MOST);
}

/**
 * Reads the schedule files and gives the club's games up to today. `sources` is [{ label, url }];
 * `fetcher` is the browser's fetch. A file that cannot be read is left out: the form then offers
 * fewer games, or none.
 */
export async function galleryLoadGames(fetcher, sources, { signal, today = galleryToday() } = {}) {
  const schedules = [];
  for (const source of Array.isArray(sources) ? sources : []) {
    try {
      const response = await fetcher(source.url, { cache: "no-store", signal });
      if (response && response.ok === true) schedules.push({ label: source.label, data: await response.json() });
    } catch { /* this file is left out */ }
  }
  return galleryGames(schedules, today);
}

/** Where a photo is kept in the media bucket: "gallery/<slug>/thumb/007.jpg". "" when it is not a photo. */
export function galleryPhotoPath(slug, number, kind = "thumb") {
  if (typeof slug !== "string" || !GALLERY_SLUG.test(slug) || !galleryNumber(number) || !["thumb", "full"].includes(kind)) return "";
  return `gallery/${slug}/${kind}/${String(number).padStart(3, "0")}.jpg`;
}

/**
 * An album as the Photos page reads it, strictly: { id, slug, title, competition, playedOn,
 * photos, cover, legacy, published, mine, canEdit, updatedAt, credit, creditWritten }.
 * `competition` is "" when there is none; `cover` is the number of a photo, or null while the
 * album has none; `credit` is who the photos are by ("" when nobody is known) and
 * `creditWritten` the credit that was written by hand ("" when the credit is the uploaders'
 * names). Null when anything is not as expected.
 */
export function galleryCleanAlbum(source) {
  if (!galleryObject(source)) return null;
  const id = galleryId(source.id);
  const updatedAt = galleryInstant(source.updated_at);
  const none = source.competition === null;
  if (!id || !updatedAt || typeof source.slug !== "string" || source.slug.length > 80 || !GALLERY_SLUG.test(source.slug)
      || typeof source.title !== "string" || source.title.length < 1 || source.title.length > GALLERY_LIMITS.title
      || !(none || (typeof source.competition === "string" && source.competition.length >= 1 && source.competition.length <= GALLERY_LIMITS.competition))
      || !galleryDay(source.played_on)
      || [source.legacy, source.published, source.mine, source.can_edit].some((flag) => typeof flag !== "boolean")
      || !Number.isInteger(source.photos) || source.photos < 0 || source.photos > GALLERY_LIMITS.photos
      || !(source.cover === null || galleryNumber(source.cover))
      // An album has a cover exactly when it has a photo.
      || (source.photos === 0) !== (source.cover === null)
      // Who the photos are by, and the credit that was written by hand: text, or nothing. (A database
      // from before the credit says neither.)
      || ![source.credit, source.credit_written].every((text) => text === undefined || text === null
        || (typeof text === "string" && text.length >= 1 && text.length <= 2000))) return null;
  return { id, slug: source.slug, title: source.title, competition: none ? "" : source.competition, playedOn: source.played_on,
    photos: source.photos, cover: source.cover, legacy: source.legacy, published: source.published, mine: source.mine,
    canEdit: source.can_edit, updatedAt, credit: source.credit || "", creditWritten: source.credit_written || "" };
}

// A link for putting one copy of one photo: an address of the bucket that names that object and is signed.
function galleryLink(value, slug, number, kind) {
  const object = galleryPhotoPath(slug, number, kind);
  return typeof value === "string" && value.length <= 2000 && /^https?:\/\/[^\s"'<>\\]+$/.test(value) && object !== ""
    && value.includes(`/${object}?`) && /[?&]X-Amz-Signature=[0-9a-f]{64}$/.test(value) ? value : null;
}
// Numbers of photos: whole, from 1 to 9999, each once. Null when they are not.
function galleryNumbers(value) {
  if (!Array.isArray(value) || !value.every(galleryNumber) || new Set(value).size !== value.length) return null;
  return [...value];
}
const galleryWhole = (value, most) => Number.isInteger(value) && value >= 1 && value <= most;

// ---- Importing from a shared Google Drive folder (migration 0022) -----------------------------
const GALLERY_FOLDER = /^[A-Za-z0-9_-]{10,100}$/;
const GALLERY_RESOURCE_KEY = /^[A-Za-z0-9_-]{1,100}$/;
const GALLERY_IMPORT_STATES = ["queued", "running", "done", "failed", "stopped"];
const GALLERY_IMPORT_CODE = /^[a-z_]{1,40}$/;

/**
 * The folder a pasted Google Drive link names: { folder, resourceKey } (`resourceKey` is "" when
 * the link carries none). Or { problem }: "empty"; "a_file", a link to one file or document;
 * "not_a_folder_link", anything else. Only the folder's id leaves the page: the database takes
 * nothing that could be an address.
 */
export function galleryFolder(value) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return { problem: "empty" };
  const link = text.length <= 2000 ? text.match(/^https:\/\/(?:drive|docs)\.google\.com(\/[^?#\s]*)?(?:\?([^#\s]*))?(?:#\S*)?$/) : null;
  if (!link) return { problem: "not_a_folder_link" };
  const path = link[1] || "/";
  const query = Object.create(null);
  for (const pair of (link[2] || "").split("&")) {
    const at = pair.indexOf("=");
    if (at > 0 && !(pair.slice(0, at) in query)) query[pair.slice(0, at)] = pair.slice(at + 1);
  }
  if (/^\/(?:file|document|spreadsheets|presentation|forms)\//.test(path) || path === "/uc") return { problem: "a_file" };
  const named = path.match(/^\/drive\/(?:u\/\d+\/)?(?:mobile\/)?folders\/([^/]+)\/?$/);
  const folder = named ? named[1] : (["/open", "/folderview", "/embeddedfolderview"].includes(path) ? query.id : "");
  const resourceKey = query.resourcekey || "";
  if (!folder || !GALLERY_FOLDER.test(folder) || (resourceKey && !GALLERY_RESOURCE_KEY.test(resourceKey))) return { problem: "not_a_folder_link" };
  return { folder, resourceKey };
}

/**
 * An album's imports as the database lists them, strictly: { importing, imports }. `importing`
 * says whether importing is set up. Each import, the latest first: { id, status, found, already,
 * added, skipped, problem, notes, finishedAt, mine, canStop }. `status` is queued, running, done,
 * failed or stopped; `found` is null until the folder was read; `problem` is "" or why it
 * failed; `notes` are [{ name, reason }], the files that were not added. Null when anything is
 * not as expected.
 */
export function galleryCleanImports(source) {
  if (!galleryObject(source) || typeof source.importing !== "boolean" || !Array.isArray(source.imports) || source.imports.length > 5) return null;
  const count = (value, most) => Number.isInteger(value) && value >= 0 && value <= most;
  const imports = source.imports.map((one) => {
    if (!galleryObject(one)) return null;
    const id = galleryId(one.id);
    const active = one.status === "queued" || one.status === "running";
    const finishedAt = one.finished_at === null ? "" : galleryInstant(one.finished_at);
    if (!id || !GALLERY_IMPORT_STATES.includes(one.status) || !(one.found === null || count(one.found, 99999)) || !count(one.already, 99999)
        || !count(one.added, GALLERY_LIMITS.photos) || !count(one.skipped, 99999)
        || !(one.problem === null || (typeof one.problem === "string" && GALLERY_IMPORT_CODE.test(one.problem)))
        || typeof one.mine !== "boolean" || typeof one.can_stop !== "boolean" || (one.can_stop && !active)
        // An import that is over says when it ended; one that waits or is at work does not.
        || finishedAt === null || active !== (finishedAt === "")
        || !Array.isArray(one.notes) || one.notes.length > 50
        || !one.notes.every((note) => galleryObject(note) && typeof note.name === "string" && note.name.length >= 1 && note.name.length <= 200
          && typeof note.reason === "string" && GALLERY_IMPORT_CODE.test(note.reason))) return null;
    return { id, status: one.status, found: one.found, already: one.already, added: one.added, skipped: one.skipped, problem: one.problem || "",
      notes: one.notes.map((note) => ({ name: note.name, reason: note.reason })), finishedAt, mine: one.mine, canStop: one.can_stop };
  });
  if (imports.includes(null) || new Set(imports.map((one) => one.id)).size !== imports.length) return null;
  return { importing: source.importing, imports };
}

/**
 * The gallery's albums and their photos, for photographers and admins. Failures carry a code:
 * access_denied (not signed in, or neither a photographer nor an admin, or not the caller's
 * album), invalid (not details or photos that can be sent), conflict (the album changed
 * meanwhile, or is gone, or is not the caller's to see: read again), empty (an album without a
 * photo cannot be published), not_empty (an album with photos cannot be deleted), limit (too
 * many drafts), not_set_up (uploading is not set up), full (the album has its 9999 photos),
 * too_many (too many photos on their way: confirm some first), last_photo (a published album
 * keeps a photo: take it down first), import_busy (the album has an import waiting or at work),
 * too_many_imports (the caller has three), busy, load_failed, stale_request, unconfirmed (no
 * answer to a change: read again before trying once more).
 */
export function createGalleryService({ client, isCurrent = () => true }) {
  if (!client || typeof client.rpc !== "function") throw galleryError("load_failed");
  let writing = false;

  function live(signal, sent = false) {
    let current = false;
    try { current = isCurrent() === true && !signal?.aborted; } catch { /* fail closed */ }
    if (!current) throw galleryError(sent ? "unconfirmed" : "stale_request");
  }

  // Database refusals, by the names migrations 0019 and 0020 raise. Only a call that takes
  // parameters is refused as not valid or as overtaken: the list of albums takes none.
  function refusal(error, named) {
    if (!error) return null;
    if (error.code === "42501") return "access_denied";
    if (named && error.code === "22023") return "invalid";
    if (named && error.code === "P0001") {
      return { gallery_conflict: "conflict", gallery_empty: "empty", gallery_not_empty: "not_empty", gallery_limit: "limit",
        gallery_storage_missing: "not_set_up", gallery_full: "full", gallery_too_many_uploads: "too_many",
        gallery_last_photo: "last_photo", gallery_import_busy: "import_busy",
        gallery_too_many_imports: "too_many_imports" }[error.message] || null;
    }
    return null;
  }

  // `write`: a change, whose lost answer is "unconfirmed". `named`: the call takes parameters,
  // so the database may refuse it as not valid or as overtaken.
  async function call(name, parameters, signal, write, named = write) {
    live(signal);
    let response;
    try {
      const request = client.rpc(name, parameters);
      response = await (signal && typeof request?.abortSignal === "function" ? request.abortSignal(signal) : request);
    } catch {
      live(signal, write);
      throw galleryError(write ? "unconfirmed" : "load_failed");
    }
    live(signal, write);
    const refused = refusal(response?.error, named);
    if (refused) throw galleryError(refused);
    if (!response || response.error || !Object.prototype.hasOwnProperty.call(response, "data")) {
      throw galleryError(write ? "unconfirmed" : "load_failed");
    }
    return response.data;
  }

  async function change(run) {
    if (writing) throw galleryError("busy");
    writing = true;
    try { return await run(); } finally { writing = false; }
  }

  // The album a change is about, as the page last read it: its id and its version.
  function known(album) {
    const id = galleryId(album?.id);
    const updatedAt = galleryInstant(album?.updatedAt);
    return id && updatedAt ? { id, updatedAt } : null;
  }
  // The answer to a change of one album: that album, read strictly.
  function answered(data, id) {
    const album = galleryCleanAlbum(data);
    if (!album || album.id !== id) throw galleryError("unconfirmed");
    return album;
  }

  return {
    /**
     * The albums the caller may add photos to: every published album, and the drafts the caller
     * may change. The latest day first, as the database orders them.
     */
    async list({ signal } = {}) {
      const data = await call("list_gallery_albums_to_manage", {}, signal, false);
      if (!galleryObject(data) || !Array.isArray(data.albums) || data.albums.length > GALLERY_LIMITS.albums) throw galleryError("load_failed");
      const albums = data.albums.map(galleryCleanAlbum);
      // No album is listed twice, and no two share a folder.
      if (albums.includes(null) || new Set(albums.map((album) => album.id)).size !== albums.length
          || new Set(albums.map((album) => album.slug)).size !== albums.length) throw galleryError("load_failed");
      return albums;
    },

    /** Create an album from { title, played_on, competition }. Answers it: a draft of the caller's own, without photos. */
    async create(details, { signal } = {}) {
      live(signal);
      const ready = galleryDetails(details);
      if (!ready.details) throw galleryError("invalid");
      return change(async () => {
        const album = galleryCleanAlbum(await call("save_gallery_album",
          { p_album: null, p_expected_updated_at: null, p_details: ready.details }, signal, true));
        if (!album || album.published || album.legacy || album.photos !== 0 || !album.mine || !album.canEdit
            || album.title !== ready.details.title || album.playedOn !== ready.details.played_on
            || album.competition !== (ready.details.competition || "")
            || (ready.details.credit !== undefined && album.creditWritten !== (ready.details.credit || ""))) throw galleryError("unconfirmed");
        return album;
      });
    },

    /**
     * Change the details of an album as the page last read it. `details.cover`: the number of one
     * of its photos; null for its first photo; left out, the cover stays as it is.
     * `details.credit`: who the photos are by; "" for the uploaders' names; left out, the credit
     * stays as it is.
     */
    async save(album, details, { signal } = {}) {
      live(signal);
      const about = known(album);
      const ready = galleryDetails(details);
      const cover = details?.cover;
      if (!about || !ready.details || !(cover === undefined || cover === null || galleryNumber(cover))) throw galleryError("invalid");
      const sent = cover === undefined ? ready.details : { ...ready.details, cover };
      return change(async () => {
        const saved = answered(await call("save_gallery_album",
          { p_album: about.id, p_expected_updated_at: about.updatedAt, p_details: sent }, signal, true), about.id);
        if (saved.title !== sent.title || saved.playedOn !== sent.played_on || saved.competition !== (sent.competition || "")
            || (galleryNumber(cover) && saved.cover !== cover)
            || (sent.credit !== undefined && saved.creditWritten !== (sent.credit || ""))) throw galleryError("unconfirmed");
        return saved;
      });
    },

    /** Publish an album (true), or take it down again (false), as the page last read it. */
    async publish(album, published, { signal } = {}) {
      live(signal);
      const about = known(album);
      if (!about || typeof published !== "boolean") throw galleryError("invalid");
      return change(async () => {
        const saved = answered(await call("set_gallery_album_published",
          { p_album: about.id, p_expected_updated_at: about.updatedAt, p_published: published }, signal, true), about.id);
        if (saved.published !== published) throw galleryError("unconfirmed");
        return saved;
      });
    },

    /**
     * The photos of one album the caller may add to, by the album or its id:
     * { album, uploading, photos, unfinished, removing }. `photos` are [{ number, mine, removable }]
     * in order; `uploading` says whether uploading is set up; `unfinished` are numbers that were
     * given out, never arrived, and that the caller may give up; `removing` are photos that are
     * hidden, whose files are still to delete, and that the caller may finish removing.
     */
    async photos(album, { signal } = {}) {
      live(signal);
      const id = galleryId(typeof album === "string" ? album : album?.id);
      if (!id) throw galleryError("invalid");
      const data = await call("list_gallery_photos", { p_album: id }, signal, false, true);
      const about = galleryObject(data) ? galleryCleanAlbum(data.album) : null;
      const unfinished = galleryObject(data) ? galleryNumbers(data.unfinished) : null;
      // A database from before removing names no removals, and says of no photo whether it may be removed.
      const removing = galleryObject(data) ? galleryNumbers(data.removing === undefined ? [] : data.removing) : null;
      if (!about || about.id !== id || typeof data.uploading !== "boolean" || !Array.isArray(data.photos) || !unfinished || !removing
          || data.photos.length !== about.photos
          || !data.photos.every((photo, index) => galleryObject(photo) && galleryNumber(photo.number) && typeof photo.mine === "boolean"
            && (photo.removable === undefined || typeof photo.removable === "boolean")
            && (index === 0 || photo.number > data.photos[index - 1].number))
          || [...unfinished, ...removing].some((number) => data.photos.some((photo) => photo.number === number))
          || removing.some((number) => unfinished.includes(number))) throw galleryError("load_failed");
      return { album: about, uploading: data.uploading, unfinished, removing,
        photos: data.photos.map((photo) => ({ number: photo.number, mine: photo.mine, removable: photo.removable === true })) };
    },

    /**
     * Ask for numbers and links for 1 to 20 photos of an album. `sizes` are [{ full, thumb }]:
     * the bytes of each photo's two copies. Answers { album, seconds, photos }, `photos` being
     * [{ number, full, thumb }] in the order asked, each with the two links to put its copies to.
     */
    async reserve(album, sizes, { signal } = {}) {
      live(signal);
      const id = galleryId(album?.id);
      const whole = galleryWhole;
      if (!id || !Array.isArray(sizes) || sizes.length < 1 || sizes.length > GALLERY_LIMITS.batch
          || !sizes.every((size) => whole(size?.full, GALLERY_LIMITS.full) && whole(size?.thumb, GALLERY_LIMITS.thumb))) throw galleryError("invalid");
      const asked = sizes.map((size) => ({ full: size.full, thumb: size.thumb }));
      return change(async () => {
        const data = await call("reserve_gallery_photos", { p_album: id, p_photos: asked }, signal, true);
        const about = galleryObject(data) ? galleryCleanAlbum(data.album) : null;
        // Numbers were given out: an answer that cannot be read leaves them on their way.
        if (!about || about.id !== id || !whole(data.seconds, GALLERY_LIMITS.seconds) || !Array.isArray(data.photos)
            || data.photos.length !== asked.length) throw galleryError("unconfirmed");
        const photos = data.photos.map((photo, index) => {
          const number = galleryObject(photo) && galleryNumber(photo.number) ? photo.number : null;
          const full = number ? galleryLink(photo.full, about.slug, number, "full") : null;
          const thumb = number ? galleryLink(photo.thumb, about.slug, number, "thumb") : null;
          return full && thumb && (index === 0 || number === data.photos[index - 1].number + 1) ? { number, full, thumb } : null;
        });
        if (photos.includes(null)) throw galleryError("unconfirmed");
        return { album: about, seconds: data.seconds, photos };
      });
    },

    /**
     * Say what became of numbers that were given out: `arrived` are shown from now on, `failed`
     * are given up. Answers the album as it is then.
     */
    async confirm(album, arrived, failed, { signal } = {}) {
      live(signal);
      const id = galleryId(album?.id);
      const came = galleryNumbers(arrived);
      const lost = galleryNumbers(failed);
      if (!id || !came || !lost || came.length + lost.length < 1 || came.length + lost.length > GALLERY_LIMITS.batch
          || came.some((number) => lost.includes(number))) throw galleryError("invalid");
      return change(async () => {
        const data = await call("confirm_gallery_photos", { p_album: id, p_arrived: came, p_failed: lost }, signal, true);
        const about = galleryObject(data) ? galleryCleanAlbum(data.album) : null;
        const said = galleryObject(data) ? galleryNumbers(data.arrived) : null;
        if (!about || about.id !== id || !said || said.length !== came.length || !came.every((number) => said.includes(number))) {
          throw galleryError("unconfirmed");
        }
        return about;
      });
    },

    /**
     * Start removing 1 to 20 photos of an album: they are hidden at once. Answers
     * { album, seconds, photos }, `photos` being [{ number, full, thumb }] in order, each with the
     * two links that delete its two files. Asked again for a photo whose removal was started, it
     * gives links again.
     */
    async removePhotos(album, numbers, { signal } = {}) {
      live(signal);
      const id = galleryId(album?.id);
      const wanted = galleryNumbers(numbers);
      if (!id || !wanted || wanted.length < 1 || wanted.length > GALLERY_LIMITS.batch) throw galleryError("invalid");
      wanted.sort((left, right) => left - right);
      return change(async () => {
        const data = await call("remove_gallery_photos", { p_album: id, p_numbers: wanted }, signal, true);
        const about = galleryObject(data) ? galleryCleanAlbum(data.album) : null;
        // The photos are hidden: an answer that cannot be read leaves their files where they are.
        if (!about || about.id !== id || !galleryWhole(data.seconds, GALLERY_LIMITS.seconds) || !Array.isArray(data.photos)
            || data.photos.length !== wanted.length) throw galleryError("unconfirmed");
        const photos = data.photos.map((photo, index) => {
          const number = galleryObject(photo) && photo.number === wanted[index] ? photo.number : null;
          const full = number ? galleryLink(photo.full, about.slug, number, "full") : null;
          const thumb = number ? galleryLink(photo.thumb, about.slug, number, "thumb") : null;
          return full && thumb ? { number, full, thumb } : null;
        });
        if (photos.includes(null)) throw galleryError("unconfirmed");
        return { album: about, seconds: data.seconds, photos };
      });
    },

    /** Finish removing photos whose files were deleted: their rows are dropped. Answers the album as it is then. */
    async forgetPhotos(album, numbers, { signal } = {}) {
      live(signal);
      const id = galleryId(album?.id);
      const wanted = galleryNumbers(numbers);
      if (!id || !wanted || wanted.length < 1 || wanted.length > GALLERY_LIMITS.batch) throw galleryError("invalid");
      wanted.sort((left, right) => left - right);
      return change(async () => {
        const data = await call("forget_gallery_photos", { p_album: id, p_numbers: wanted }, signal, true);
        const about = galleryObject(data) ? galleryCleanAlbum(data.album) : null;
        const said = galleryObject(data) ? galleryNumbers(data.forgotten) : null;
        if (!about || about.id !== id || !said || said.length !== wanted.length || !wanted.every((number) => said.includes(number))) {
          throw galleryError("unconfirmed");
        }
        return about;
      });
    },

    /**
     * The imports of one album from shared Drive folders, by the album or its id:
     * { importing, imports }, the latest import first. (A database from before importing has no
     * such call: that is "load_failed", and the page then offers no import.)
     */
    async imports(album, { signal } = {}) {
      live(signal);
      const id = galleryId(typeof album === "string" ? album : album?.id);
      if (!id) throw galleryError("invalid");
      const read = galleryCleanImports(await call("list_gallery_imports", { p_album: id }, signal, false, true));
      if (!read) throw galleryError("load_failed");
      return read;
    },

    /**
     * Ask for the photos of a shared Drive folder to be put into an album. `folder` is what
     * galleryFolder read from the link: { folder, resourceKey }. Answers the album's imports,
     * the new one first: it waits for the importer.
     */
    async requestImport(album, folder, { signal } = {}) {
      live(signal);
      const id = galleryId(typeof album === "string" ? album : album?.id);
      const key = galleryObject(folder) ? folder.resourceKey : null;
      if (!id || !galleryObject(folder) || typeof folder.folder !== "string" || !GALLERY_FOLDER.test(folder.folder)
          || !(key === undefined || key === "" || (typeof key === "string" && GALLERY_RESOURCE_KEY.test(key)))) throw galleryError("invalid");
      return change(async () => {
        const read = galleryCleanImports(await call("request_gallery_import",
          { p_album: id, p_folder: folder.folder, p_resource_key: key || null }, signal, true));
        // The import was asked for: an answer that cannot be read leaves it waiting.
        if (!read || !read.importing || !read.imports.length || read.imports[0].status !== "queued" || !read.imports[0].mine) throw galleryError("unconfirmed");
        return read;
      });
    },

    /** Stop an import that waits or is at work, by its id. Answers the album's imports. What the import added stays. */
    async stopImport(importId, { signal } = {}) {
      live(signal);
      const id = galleryId(importId);
      if (!id) throw galleryError("invalid");
      return change(async () => {
        const read = galleryCleanImports(await call("stop_gallery_import", { p_import: id }, signal, true));
        const one = read ? read.imports.find((item) => item.id === id) : null;
        // It is over now: stopped, or it had ended a moment before.
        if (!one || one.status === "queued" || one.status === "running") throw galleryError("unconfirmed");
        return read;
      });
    },

    /** Delete an album that has no photos, as the page last read it. Answers its id. */
    async remove(album, { signal } = {}) {
      live(signal);
      const about = known(album);
      if (!about) throw galleryError("invalid");
      return change(async () => {
        const gone = galleryId(await call("delete_gallery_album", { p_album: about.id, p_expected_updated_at: about.updatedAt }, signal, true));
        if (gone !== about.id) throw galleryError("unconfirmed");
        return gone;
      });
    },
  };
}
