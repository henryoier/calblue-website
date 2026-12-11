// A photo, made ready for the gallery in the photographer's own browser, before it is uploaded.
//
// The gallery keeps each photo twice: a full-size copy and a small copy for the pages that show
// many. The owner's rule (2026-12-10): a photo keeps the size it has.
//
// So a JPEG is not drawn and saved again. Its picture data is taken as it is, byte for byte: the
// same pixels, the same quality. Only what is beside the picture is left out: where and when it
// was taken, the camera and its owner, comments, a preview, and anything a phone appends after
// the picture (a short video, a second picture). Two things beside the picture are kept, because
// the picture is wrong without them: which way up it is, and its colour profile.
// A picture of another kind (PNG, HEIC where the browser reads it) is drawn and saved as a JPEG
// of the same size, which a phone can do for up to 16 million pixels.
//
// The first half of this file reads bytes and needs no browser: the command-line test runner
// loads it on its own. No imports.
export const PHOTO_LIMITS = Object.freeze({ full: 41943040, thumb: 2097152, side: 1200, pixels: 16000000, quality: 0.86, converted: 0.92 });

function photoError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}
const photoAscii = (bytes, at, text) => {
  if (at + text.length > bytes.length) return false;
  for (let index = 0; index < text.length; index += 1) if (bytes[at + index] !== text.charCodeAt(index)) return false;
  return true;
};

// Which way up the picture is (1 to 8), from the Exif part that starts at `start`. 1 when it does not say.
function photoExifOrientation(bytes, start, end) {
  const tiff = start + 10;   // marker (2), length (2), "Exif\0\0" (6)
  if (end - tiff < 14) return 1;
  const little = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49;
  if (!little && !(bytes[tiff] === 0x4d && bytes[tiff + 1] === 0x4d)) return 1;
  const u16 = (at) => (little ? bytes[at] | (bytes[at + 1] << 8) : (bytes[at] << 8) | bytes[at + 1]);
  const u32 = (at) => (little ? (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)) >>> 0
    : ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0);
  if (u16(tiff + 2) !== 42) return 1;
  const offset = u32(tiff + 4);
  if (offset < 8 || tiff + offset + 2 > end) return 1;
  const directory = tiff + offset;
  const entries = u16(directory);
  for (let index = 0; index < entries; index += 1) {
    const entry = directory + 2 + index * 12;
    if (entry + 12 > end) return 1;
    if (u16(entry) !== 0x0112) continue;
    const value = u16(entry + 8);
    return u16(entry + 2) === 3 && u32(entry + 4) === 1 && value >= 1 && value <= 8 ? value : 1;
  }
  return 1;
}

// The one fact beside the picture that is written back: which way up it is.
function photoOrientationPart(orientation) {
  return Uint8Array.from([0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00,   // APP1, 34 bytes, "Exif\0\0"
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,                                     // big-endian TIFF; the directory is at 8
    0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00,   // one entry: Orientation, a short
    0x00, 0x00, 0x00, 0x00]);                                                           // no further directory
}

// Whether a part before the picture data is kept. Everything the picture is decoded with is
// kept; of what describes it, only the colour profile and Adobe's colour note.
function photoKeptPart(bytes, marker, start, end) {
  if (marker === 0xe0) return photoAscii(bytes, start + 4, "JFIF\0");            // not JFXX: that is a preview
  if (marker === 0xe2) return photoAscii(bytes, start + 4, "ICC_PROFILE\0");     // not MPF: that lists appended pictures
  if (marker === 0xee) return photoAscii(bytes, start + 4, "Adobe");
  if ((marker >= 0xe1 && marker <= 0xef) || marker === 0xfe) return false;  // Exif, XMP, IPTC, maker's parts, comments
  return end > start;
}

/**
 * Read a JPEG's bytes (a Uint8Array) and say what the gallery keeps of it:
 * { width, height, orientation, parts, size, dropped }. `width` and `height` are as the picture
 * is shown (turned by its orientation). `parts` are pieces of the same bytes, in order, that
 * together are the cleaned file; `size` is their length; `dropped` is how many bytes shorter
 * that is than the file. Null when the bytes are not a whole JPEG.
 */
export function photoJpeg(bytes) {
  const total = bytes?.length;
  if (!(bytes instanceof Uint8Array) || total < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const head = [];        // [start, end, after the JFIF part or not]
  let at = 2;
  let frame = null;
  let orientation = 1;
  let scan = -1;
  while (at + 1 < total) {
    if (bytes[at] !== 0xff) return null;
    let marker = bytes[at + 1];
    while (marker === 0xff && at + 2 < total) { at += 1; marker = bytes[at + 1]; }   // fill bytes before a marker
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x00 || marker === 0xff) return null;
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { at += 2; continue; }   // markers that stand alone
    if (at + 4 > total) return null;
    const length = (bytes[at + 2] << 8) | bytes[at + 3];
    const end = at + 2 + length;
    if (length < 2 || end > total) return null;
    if (marker === 0xda) { scan = at; at = end; break; }   // the picture data starts here
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) {
      if (frame || length < 8) return null;
      frame = { height: (bytes[at + 5] << 8) | bytes[at + 6], width: (bytes[at + 7] << 8) | bytes[at + 8] };
    }
    if (marker === 0xe1 && orientation === 1 && photoAscii(bytes, at + 4, "Exif\0\0")) orientation = photoExifOrientation(bytes, at, end);
    if (photoKeptPart(bytes, marker, at, end)) head.push([at, end, marker === 0xe0]);
    at = end;
  }
  if (scan < 0 || !frame || frame.width < 1 || frame.height < 1) return null;
  // The picture data: bytes in which 0xFF is followed by 0x00 or a restart marker. Other parts
  // may stand between two scans. It ends at the end-of-image marker; what follows is left out.
  let finish = -1;
  while (at < total) {
    at = bytes.indexOf(0xff, at);
    if (at < 0 || at + 1 >= total) return null;
    const next = bytes[at + 1];
    if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) { at += 2; continue; }
    if (next === 0xff) { at += 1; continue; }
    if (next === 0xd9) { finish = at + 2; break; }
    if (next === 0xd8 || at + 4 > total) return null;
    const length = (bytes[at + 2] << 8) | bytes[at + 3];
    if (length < 2 || at + 2 + length > total) return null;
    at += 2 + length;
  }
  if (finish < 0) return null;   // cut off before its end
  // SOI; the JFIF part where there is one; which way up; the other kept parts; the picture data.
  const parts = [bytes.subarray(0, 2)];
  for (const [start, end, first] of head) if (first) parts.push(bytes.subarray(start, end));
  if (orientation !== 1) parts.push(photoOrientationPart(orientation));
  for (const [start, end, first] of head) if (!first) parts.push(bytes.subarray(start, end));
  parts.push(bytes.subarray(scan, finish));
  const size = parts.reduce((sum, part) => sum + part.length, 0);
  const turned = orientation >= 5;
  return { width: turned ? frame.height : frame.width, height: turned ? frame.width : frame.height, orientation, parts, size,
    dropped: total - size };
}

/** The size of the small copy of a picture: its longer side at most 1200, never larger than the picture. */
export function photoSmallSize(width, height, side = PHOTO_LIMITS.side) {
  if (!(Number.isFinite(width) && Number.isFinite(height) && width >= 1 && height >= 1)) return null;
  const scale = Math.min(1, side / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** "4.4 MB", "812 KB", "640 bytes": a file's size as a person reads it. */
export function photoSizeText(bytes) {
  if (!(Number.isFinite(bytes) && bytes >= 0)) return "";
  if (bytes < 1024) return `${Math.round(bytes)} bytes`;
  if (bytes < 1048576) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1048576).toFixed(bytes < 10485760 ? 1 : 0)} MB`;
}

// ---- From here on a browser is needed: pictures are decoded and drawn. ----------------------

// A picture decoded as a page shows it: the right way up. Every browser turns a picture on a page
// by what the file says about which way up it is; not every browser does so for a picture that is
// decoded off the page, so the picture is decoded as one on a page.
function photoDecoded(blob) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const address = URL.createObjectURL(blob);
    image.onload = () => { URL.revokeObjectURL(address); resolve(image); };
    image.onerror = () => { URL.revokeObjectURL(address); reject(photoError("not_a_photo")); };
    image.src = address;
  });
}

const photoSizeOf = (image) => ({ width: image.naturalWidth || image.width, height: image.naturalHeight || image.height });

function photoDrawn(image, width, height, quality) {
  const canvas = document.createElement("canvas");
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return Promise.reject(photoError("cannot_convert"));
  context.fillStyle = "#ffffff";            // a JPEG has no transparency: what was clear is white
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob && blob.size > 0 ? resolve(blob) : reject(photoError("cannot_convert"))),
    "image/jpeg", quality));
}

/**
 * Make one chosen file ready: { full, thumb, width, height, name, kept }. `full` and `thumb` are
 * JPEG blobs; `width` and `height` are the picture's, as it is shown. `kept` says whether the
 * full copy is the file's own picture data ("as it is") or was drawn again ("converted"). Fails
 * with a code: not_a_photo (not a picture this browser reads), too_large (over 40 MB),
 * too_many_pixels (a picture that is not a JPEG and has more than 16 million pixels, which a
 * phone cannot convert), cannot_convert.
 */
export async function photoPrepare(file) {
  if (!file || typeof file.arrayBuffer !== "function" || !(file.size > 0)) throw photoError("not_a_photo");
  // A file far over the limit is not read at all. (A JPEG may lose a few megabytes of extras.)
  if (file.size > PHOTO_LIMITS.full * 2) throw photoError("too_large");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const name = typeof file.name === "string" ? file.name : "";
  const jpeg = photoJpeg(bytes);
  if (jpeg && jpeg.size > PHOTO_LIMITS.full) throw photoError("too_large");
  // A JPEG: the cleaned file is the full-size copy. The small copy is drawn from the cleaned
  // file, so a file this browser cannot show is not uploaded.
  const full = jpeg ? new Blob(jpeg.parts, { type: "image/jpeg" }) : null;
  let image;
  try { image = await photoDecoded(full || new Blob([bytes], { type: typeof file.type === "string" ? file.type : "" })); }
  catch { throw photoError("not_a_photo"); }
  const { width, height } = photoSizeOf(image);
  const small = photoSmallSize(width, height);
  if (!small) throw photoError("not_a_photo");
  // Not a JPEG (a PNG, or another kind this browser reads): it is drawn at its own size.
  if (!full && width * height > PHOTO_LIMITS.pixels) throw photoError("too_many_pixels");
  const whole = full || await photoDrawn(image, width, height, PHOTO_LIMITS.converted);
  if (whole.size > PHOTO_LIMITS.full) throw photoError("too_large");
  const thumb = await photoDrawn(image, small.width, small.height, PHOTO_LIMITS.quality);
  if (thumb.size > PHOTO_LIMITS.thumb) throw photoError("cannot_convert");
  return { full: whole, thumb, width, height, name, kept: full ? "as it is" : "converted" };
}
