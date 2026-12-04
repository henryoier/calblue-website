// A session's picture for a chat, drawn on a canvas in this browser and handed back as a PNG.
// Nothing is sent anywhere: the picture is made from what the page already shows.
import { posterDraw, posterPlan, POSTER_FONTS } from "../js/poster.js";
import { qrCode } from "../js/qr.js";

// The crest, on this site, wherever the page that shows the app stands.
export const SESSION_POSTER_CREST = new URL("../../assets/calblue-logo-web.jpg", import.meta.url).href;

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// The crest, or nothing when it does not arrive in time: the picture is then drawn without it.
function loadImage(doc, address, patienceMs) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => { if (!settled) { settled = true; resolve(value); } };
    try {
      const image = doc.createElement("img");
      image.onload = () => finish(image.naturalWidth > 0 ? image : null);
      image.onerror = () => finish(null);
      setTimeout(() => finish(null), patienceMs);
      image.src = address;
    } catch { finish(null); }
  });
}

/**
 * The picture: { dataUrl, width, height, scale, plan }, or null where it cannot be made (an
 * address too long for the code, a browser with no canvas).
 *   details  { kind, title, when, place, address, caption, site }: text in the reader's language;
 *            `address` is what the code opens
 *   crest    the crest's address, on this site; "" for a picture without it
 *   scale    canvas pixels for each unit of the layout (2: sharp on a phone)
 * The crest and the page's font are waited for at most `patienceMs` each; the picture is then
 * drawn with what arrived.
 */
export async function sessionPoster(doc, details, { crest = SESSION_POSTER_CREST, scale = 2, patienceMs = 2500 } = {}) {
  const code = qrCode(details?.address);
  if (!code) return null;
  let canvas = null;
  let context = null;
  try {
    canvas = doc.createElement("canvas");
    context = canvas.getContext("2d");
  } catch { return null; }
  if (!context) return null;
  // The page's own font if it arrives in time; the phone's font otherwise.
  try {
    if (typeof doc.fonts?.load === "function") {
      await Promise.race([Promise.all(POSTER_FONTS.map((font) => doc.fonts.load(font))), wait(patienceMs)]);
    }
  } catch { /* the phone's font */ }
  const image = crest ? await loadImage(doc, crest, patienceMs) : null;
  try {
    const plan = posterPlan(details, (text, font) => { context.font = font; return context.measureText(text).width; }, code);
    if (!plan) return null;
    canvas.width = plan.width * scale;     // sizing a canvas clears it and its settings
    canvas.height = plan.height * scale;
    context.scale(scale, scale);
    posterDraw(context, plan, { crest: image });
    return { dataUrl: canvas.toDataURL("image/png"), width: canvas.width, height: canvas.height, scale, plan };
  } catch { return null; }
}
