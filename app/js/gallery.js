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
export const GALLERY_LIMITS = Object.freeze({ title: 120, competition: 120, albums: 1000, photos: 9999, firstYear: 1990 });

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
 * An album's details as a form gives them ({ title, played_on, competition }), ready to send:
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
  return { details: { title, played_on: day, competition: competition || null } };
}

/** Where a photo is kept in the media bucket: "gallery/<slug>/thumb/007.jpg". "" when it is not a photo. */
export function galleryPhotoPath(slug, number, kind = "thumb") {
  if (typeof slug !== "string" || !GALLERY_SLUG.test(slug) || !galleryNumber(number) || !["thumb", "full"].includes(kind)) return "";
  return `gallery/${slug}/${kind}/${String(number).padStart(3, "0")}.jpg`;
}

/**
 * An album as the Photos page reads it, strictly: { id, slug, title, competition, playedOn,
 * photos, cover, legacy, published, mine, canEdit, updatedAt }. `competition` is "" when there
 * is none; `cover` is the number of a photo, or null while the album has none. Null when
 * anything is not as expected.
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
      || (source.photos === 0) !== (source.cover === null)) return null;
  return { id, slug: source.slug, title: source.title, competition: none ? "" : source.competition, playedOn: source.played_on,
    photos: source.photos, cover: source.cover, legacy: source.legacy, published: source.published, mine: source.mine,
    canEdit: source.can_edit, updatedAt };
}

/**
 * The gallery's albums, for photographers and admins. Failures carry a code: access_denied (not
 * signed in, or neither a photographer nor an admin, or not the caller's album), invalid (not
 * details that can be sent), conflict (the album changed meanwhile, or is gone: read again),
 * empty (an album without a photo cannot be published), not_empty (an album with photos cannot
 * be deleted), limit (too many drafts), busy, load_failed, stale_request, unconfirmed (no answer
 * to a change: read again before trying once more).
 */
export function createGalleryService({ client, isCurrent = () => true }) {
  if (!client || typeof client.rpc !== "function") throw galleryError("load_failed");
  let writing = false;

  function live(signal, sent = false) {
    let current = false;
    try { current = isCurrent() === true && !signal?.aborted; } catch { /* fail closed */ }
    if (!current) throw galleryError(sent ? "unconfirmed" : "stale_request");
  }

  // Database refusals, by the names migration 0019 raises. Only a change is refused as not
  // valid or as overtaken: the list takes no parameters.
  function refusal(error, write) {
    if (!error) return null;
    if (error.code === "42501") return "access_denied";
    if (write && error.code === "22023") return "invalid";
    if (write && error.code === "P0001") {
      return { gallery_conflict: "conflict", gallery_empty: "empty", gallery_not_empty: "not_empty", gallery_limit: "limit" }[error.message] || null;
    }
    return null;
  }

  async function call(name, parameters, signal, write) {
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
    const refused = refusal(response?.error, write);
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
            || album.competition !== (ready.details.competition || "")) throw galleryError("unconfirmed");
        return album;
      });
    },

    /**
     * Change the details of an album as the page last read it. `details.cover`: the number of one
     * of its photos; null for its first photo; left out, the cover stays as it is.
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
            || (galleryNumber(cover) && saved.cover !== cover)) throw galleryError("unconfirmed");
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
