// A chosen photo, made into the small square JPEG an identity keeps (migration 0010): cut to its
// middle square, scaled down, and compressed until it is short enough for the club's records.
// The work is done on a canvas in this browser; the photo itself goes nowhere.
import { identityPicture } from "../js/identity.js";

// Tried in this order until the picture is short enough: the size first asked for, at falling
// quality, then smaller.
const PICTURE_SIDES = [128, 96, 64];
const PICTURE_QUALITIES = [0.85, 0.75, 0.65, 0.55, 0.45];
const PICTURE_LARGEST_FILE = 40 * 1024 * 1024;

function pictureError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

// The photo as something a canvas can draw, the way up its own orientation says.
async function pictureDecode(doc, file) {
  const view = doc.defaultView || globalThis;
  if (typeof view.createImageBitmap === "function") {
    try {
      const bitmap = await view.createImageBitmap(file, { imageOrientation: "from-image" });
      return { source: bitmap, width: bitmap.width, height: bitmap.height,
        close() { if (typeof bitmap.close === "function") bitmap.close(); } };
    } catch { /* some browsers decode a kind of picture only as an image element */ }
  }
  const address = view.URL.createObjectURL(file);
  try {
    const image = doc.createElement("img");
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(pictureError("unreadable"));
      image.src = address;
    });
    return { source: image, width: image.naturalWidth, height: image.naturalHeight, close() {} };
  } finally { view.URL.revokeObjectURL(address); }
}

/**
 * The picture to keep for a chosen file: a JPEG as a data address that identityPicture accepts.
 * Throws an error whose code says why there is none: not_a_picture (the file is no image),
 * too_large (over 40 MB), unreadable (the browser cannot open it), unsupported (no canvas, or no
 * JPEG short enough could be made).
 */
export async function pictureFromFile(file, { doc = document } = {}) {
  if (!file || typeof file !== "object" || !/^image\//i.test(typeof file.type === "string" ? file.type : "")) {
    throw pictureError("not_a_picture");
  }
  if (file.size > PICTURE_LARGEST_FILE) throw pictureError("too_large");
  let decoded = null;
  try { decoded = await pictureDecode(doc, file); } catch { throw pictureError("unreadable"); }
  try {
    const side = Math.min(decoded.width, decoded.height);
    if (!(side > 0)) throw pictureError("unreadable");
    let canvas = null;
    let context = null;
    try {
      canvas = doc.createElement("canvas");
      context = canvas.getContext("2d");
    } catch { context = null; }
    if (!context) throw pictureError("unsupported");
    for (const target of PICTURE_SIDES) {
      canvas.width = target;
      canvas.height = target;
      // A white ground: where a picture is see-through, a JPEG would otherwise be black.
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, target, target);
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
      context.drawImage(decoded.source, (decoded.width - side) / 2, (decoded.height - side) / 2, side, side, 0, 0, target, target);
      for (const quality of PICTURE_QUALITIES) {
        const made = identityPicture(canvas.toDataURL("image/jpeg", quality));
        if (made) return made;
      }
    }
    throw pictureError("unsupported");
  } finally { decoded.close(); }
}
