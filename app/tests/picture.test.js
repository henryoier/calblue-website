// A chosen photo made into the small picture an identity keeps (views/picture.js). Most cases run
// against a document double, so that each step can be watched; the last ones use a real canvas.
import { pictureFromFile } from "../views/picture.js";
import { identityPicture } from "../js/identity.js";
import { offThread, testAsync } from "./runner.js";

const PICTURE_SHORT = "data:image/jpeg;base64," + "A".repeat(377);
const PICTURE_LONG = "data:image/jpeg;base64," + "A".repeat(13000);
const pictureFile = (overrides = {}) => ({ name: "photo.jpg", type: "image/jpeg", size: 2000000, ...overrides });

// A document whose canvas answers what `encode(side, quality)` says, and remembers what was drawn.
function pictureDocument({ width = 400, height = 300, encode = () => PICTURE_SHORT, bitmap = true, context = true, image = "loads" } = {}) {
  const seen = { drawn: [], filled: [], encoded: [], closed: 0, revoked: [], made: [] };
  const canvas = { width: 0, height: 0,
    getContext: (kind) => (context && kind === "2d" ? {
      set fillStyle(value) { seen.fill = value; },
      fillRect: (...args) => seen.filled.push([seen.fill, ...args]),
      drawImage: (...args) => seen.drawn.push(args.slice(1)),
    } : null),
    toDataURL: (type, quality) => { seen.encoded.push([type, canvas.width, canvas.height, quality]); return encode(canvas.width, quality); } };
  const doc = { seen,
    defaultView: {
      createImageBitmap: bitmap ? async (file, options) => {
        seen.options = options;
        if (bitmap === "fails") throw new Error("cannot decode");
        return { width, height, close() { seen.closed += 1; } };
      } : undefined,
      URL: { createObjectURL: () => "blob:invented", revokeObjectURL: (address) => seen.revoked.push(address) },
    },
    createElement(tag) {
      seen.made.push(tag);
      if (tag === "canvas") return canvas;
      const element = { naturalWidth: width, naturalHeight: height };
      Object.defineProperty(element, "src", { set() { setTimeout(() => (image === "loads" ? element.onload() : element.onerror()), 0); } });
      return element;
    } };
  return doc;
}
async function pictureProblem(promise) {
  try { await promise; } catch (error) { return error?.code || String(error); }
  return "no error";
}

testAsync("[picture] a photo is cut to its middle square, drawn at 128 on a white ground, and kept as a JPEG", async (t) => {
  const doc = pictureDocument({ width: 400, height: 300 });
  t.equal(await pictureFromFile(pictureFile(), { doc }), PICTURE_SHORT);
  t.equal(JSON.stringify(doc.seen.options), JSON.stringify({ imageOrientation: "from-image" }), "the way up the photo says");
  t.equal(JSON.stringify(doc.seen.filled), JSON.stringify([["#ffffff", 0, 0, 128, 128]]));
  t.equal(JSON.stringify(doc.seen.drawn), JSON.stringify([[50, 0, 300, 300, 0, 0, 128, 128]]), "a wide photo loses its sides");
  t.equal(JSON.stringify(doc.seen.encoded), JSON.stringify([["image/jpeg", 128, 128, 0.85]]));
  t.equal(doc.seen.closed, 1, "the decoded photo is let go");
  const tall = pictureDocument({ width: 300, height: 500 });
  await pictureFromFile(pictureFile(), { doc: tall });
  t.equal(JSON.stringify(tall.seen.drawn), JSON.stringify([[0, 100, 300, 300, 0, 0, 128, 128]]), "a tall photo loses its top and bottom");
  const small = pictureDocument({ width: 40, height: 40 });
  await pictureFromFile(pictureFile(), { doc: small });
  t.equal(JSON.stringify(small.seen.drawn), JSON.stringify([[0, 0, 40, 40, 0, 0, 128, 128]]), "a small photo is the whole of it");
});

testAsync("[picture] a picture that is too long is made again at lower quality, then smaller, until it is short enough", async (t) => {
  // Short enough only at quality 0.55.
  const quality = pictureDocument({ encode: (_side, q) => (q <= 0.55 ? PICTURE_SHORT : PICTURE_LONG) });
  t.equal(await pictureFromFile(pictureFile(), { doc: quality }), PICTURE_SHORT);
  t.equal(quality.seen.encoded.map((step) => `${step[1]}@${step[3]}`).join(), "128@0.85,128@0.75,128@0.65,128@0.55");
  // Short enough only at 64.
  const size = pictureDocument({ encode: (side) => (side <= 64 ? PICTURE_SHORT : PICTURE_LONG) });
  t.equal(await pictureFromFile(pictureFile(), { doc: size }), PICTURE_SHORT);
  t.equal(size.seen.encoded.length, 11, "five qualities at 128, five at 96, then the first at 64");
  t.equal(size.seen.encoded[10].slice(1).join(), "64,64,0.85");
  t.equal(size.seen.drawn.map((step) => step.slice(6).join("x")).join(), "128x128,96x96,64x64", "drawn again at each size");
  // Never short enough, or never a JPEG: no picture, and the photo is still let go.
  for (const encode of [() => PICTURE_LONG, () => "data:image/png;base64,AAAA", () => "", () => null]) {
    const never = pictureDocument({ encode });
    t.equal(await pictureProblem(pictureFromFile(pictureFile(), { doc: never })), "unsupported");
    t.equal(never.seen.encoded.length, 15);
    t.equal(never.seen.closed, 1);
  }
});

testAsync("[picture] what is not a photo, is too large, or cannot be opened gives no picture and says why", async (t) => {
  for (const file of [null, undefined, "photo.jpg", {}, pictureFile({ type: "application/pdf" }), pictureFile({ type: "text/html" }), pictureFile({ type: 7 })]) {
    const doc = pictureDocument();
    t.equal(await pictureProblem(pictureFromFile(file, { doc })), "not_a_picture");
    t.equal(doc.seen.made.length, 0, "nothing is opened");
  }
  const large = pictureDocument();
  t.equal(await pictureProblem(pictureFromFile(pictureFile({ size: 40 * 1024 * 1024 + 1 }), { doc: large })), "too_large");
  t.equal(large.seen.made.length, 0);
  t.equal(await pictureFromFile(pictureFile({ size: 40 * 1024 * 1024 }), { doc: pictureDocument() }), PICTURE_SHORT);
  // A photo the browser cannot open either way.
  const closed = pictureDocument({ bitmap: "fails", image: "fails" });
  t.equal(await pictureProblem(pictureFromFile(pictureFile(), { doc: closed })), "unreadable");
  t.equal(closed.seen.revoked.join(), "blob:invented", "its temporary address is given back");
  t.equal(await pictureProblem(pictureFromFile(pictureFile(), { doc: pictureDocument({ width: 0, height: 0 }) })), "unreadable");
  // A browser with no canvas to draw on.
  t.equal(await pictureProblem(pictureFromFile(pictureFile(), { doc: pictureDocument({ context: false }) })), "unsupported");
});

testAsync("[picture] a browser that opens a kind of photo only as an image element still makes the picture", async (t) => {
  for (const bitmap of ["fails", false]) {
    const doc = pictureDocument({ bitmap, width: 200, height: 100 });
    t.equal(await pictureFromFile(pictureFile({ type: "image/heic" }), { doc }), PICTURE_SHORT);
    t.equal(JSON.stringify(doc.seen.drawn), JSON.stringify([[50, 0, 100, 100, 0, 0, 128, 128]]));
    t.equal(doc.seen.revoked.join(), "blob:invented");
    t.equal(doc.seen.made.join(), "img,canvas");
  }
});

// ---- With a real canvas ---------------------------------------------------------------------------
// Here the browser decodes a real file, away from the page's own thread. Each such wait is
// wrapped in offThread (runner.js), or the headless run's clock could run out during it.

const pictureCanvas = (() => { try { return Boolean(document.createElement("canvas").getContext("2d")); } catch { return false; } })();

// A photo 300 wide and 200 high: a red third, a green third and a blue third, as a real file.
async function picturePhoto(type = "image/png") {
  const canvas = document.createElement("canvas");
  canvas.width = 300; canvas.height = 200;
  const context = canvas.getContext("2d");
  ["#ff0000", "#00ff00", "#0000ff"].forEach((colour, index) => { context.fillStyle = colour; context.fillRect(index * 100, 0, 100, 200); });
  const blob = await new Promise((resolve) => { canvas.toBlob(resolve, type); });
  return new File([blob], "photo.png", { type });
}
async function picturePixels(address) {
  const image = new Image();
  await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = () => reject(new Error("the picture does not load")); image.src = address; });
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d");
  context.drawImage(image, 0, 0);
  return { width: canvas.width, height: canvas.height, at: (x, y) => [...context.getImageData(x, y, 1, 1).data].slice(0, 3) };
}

testAsync("[picture] a real photo becomes a 128 by 128 JPEG of its middle square that an identity can keep", async (t) => {
  if (!pictureCanvas) return;   // no canvas here: the cases above still ran
  const made = await offThread(pictureFromFile(await picturePhoto()));
  t.equal(identityPicture(made), made, "it is a picture an identity can keep");
  t.assert(made.length < 6000, `a flat picture is short: ${made.length} characters`);
  const pixels = await picturePixels(made);
  t.equal(`${pixels.width}x${pixels.height}`, "128x128");
  // The middle square of 300 by 200 runs from 50 to 250: a quarter red, a half green, a quarter blue.
  const near = (colour, expected) => colour.every((value, index) => Math.abs(value - expected[index]) < 70);
  t.assert(near(pixels.at(8, 64), [255, 0, 0]), `red at the left: ${pixels.at(8, 64)}`);
  t.assert(near(pixels.at(64, 64), [0, 255, 0]), `green in the middle: ${pixels.at(64, 64)}`);
  t.assert(near(pixels.at(120, 64), [0, 0, 255]), `blue at the right: ${pixels.at(120, 64)}`);
  t.assert(near(pixels.at(64, 4), [0, 255, 0]) && near(pixels.at(64, 124), [0, 255, 0]), "top to bottom");
});

testAsync("[picture] a see-through photo gets a white ground, and a file that is not a photo inside is refused", async (t) => {
  if (!pictureCanvas) return;
  const canvas = document.createElement("canvas");
  canvas.width = 64; canvas.height = 64;   // nothing drawn: wholly see-through
  const blob = await new Promise((resolve) => { canvas.toBlob(resolve, "image/png"); });
  const pixels = await picturePixels(await offThread(pictureFromFile(new File([blob], "clear.png", { type: "image/png" }))));
  t.assert(pixels.at(64, 64).every((value) => value > 240), `white, not black: ${pixels.at(64, 64)}`);
  const fake = new File(["this is not a picture"], "fake.jpg", { type: "image/jpeg" });
  t.equal(await pictureProblem(offThread(pictureFromFile(fake))), "unreadable");
});
