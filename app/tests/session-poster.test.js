// A session's picture, made on a real canvas and read back from the PNG it is handed over as.
// The address is invented; nothing is fetched but this site's own crest.
import { sessionPoster, SESSION_POSTER_CREST } from "../views/session-poster.js";
import { qrCode } from "../js/qr.js";
import { testAsync } from "./runner.js";

const POSTER_ADDRESS = "https://calblue.example.invalid/app/?lang=en#/sessions/c0340000-0000-4000-8000-000000000001";
const POSTER_DETAILS = { kind: "Pickup", title: "Invented pickup 1", when: "Sat, Jun 15, 2030, 7:00 PM PDT", place: "Invented Park, Field 2",
  address: POSTER_ADDRESS, caption: "Scan the code to sign up", site: "calblue.example.invalid" };
const QUICK = { crest: "", patienceMs: 1500 };

// The picture's pixels, by the layout's own units.
async function posterPixels(made) {
  const image = new Image();
  await new Promise((resolve, reject) => {
    image.onload = resolve; image.onerror = () => reject(new Error("the PNG does not load")); image.src = made.dataUrl;
  });
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d");
  context.drawImage(image, 0, 0);
  const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
  const at = (x, y) => {
    const index = (Math.round(y * made.scale) * canvas.width + Math.round(x * made.scale)) * 4;
    return data[index] + data[index + 1] + data[index + 2];
  };
  return { width: canvas.width, height: canvas.height, at,
    dark: (x, y) => at(x, y) < 200,      // the code's dark blue: 7 + 27 + 63
    light: (x, y) => at(x, y) > 700 };
}
const itemOf = (made, type) => made.plan.items.find((item) => item.type === type);

testAsync("[session poster] the picture is a PNG of the layout's size, two pixels to a unit", async (t) => {
  const made = await sessionPoster(document, POSTER_DETAILS, QUICK);
  t.assert(made.dataUrl.startsWith("data:image/png;base64,"), made.dataUrl.slice(0, 40));
  t.equal(made.scale, 2);
  t.equal(made.width, 1500);
  t.equal(made.height, made.plan.height * 2);
  const pixels = await posterPixels(made);
  t.equal(`${pixels.width}x${pixels.height}`, `${made.width}x${made.height}`, "the PNG is as large as it says");
  t.assert(pixels.dark(3, 3) && pixels.dark(747, made.plan.height - 3), "the background is the club's dark blue to the corners");
  const card = made.plan.items.filter((item) => item.type === "rect")[1];
  t.assert(pixels.light(card.x + 40, card.y + 10) && pixels.light(card.x + card.w - 40, card.y + card.h - 10), "the card is white");
  t.assert(pixels.dark(card.x + 2, card.y + 2), "and its corners are rounded");
});

testAsync("[session poster] every module of the code is dark or light as the code says, inside a light margin", async (t) => {
  const made = await sessionPoster(document, POSTER_DETAILS, QUICK);
  const pixels = await posterPixels(made);
  const drawn = itemOf(made, "qr");
  const code = qrCode(POSTER_ADDRESS);
  t.equal(drawn.size, code.size);
  let wrong = 0;
  for (let row = 0; row < code.size; row += 1) {
    for (let column = 0; column < code.size; column += 1) {
      const x = drawn.x + (column + drawn.quiet + 0.5) * drawn.module;
      const y = drawn.y + (row + drawn.quiet + 0.5) * drawn.module;
      if ((code.modules[row][column] ? pixels.dark(x, y) : pixels.light(x, y)) !== true) wrong += 1;
      // A module is one colour edge to edge: its corners agree with its middle.
      for (const [dx, dy] of [[-0.35, -0.35], [0.35, 0.35]]) {
        if (pixels.dark(x + dx * drawn.module, y + dy * drawn.module) !== code.modules[row][column]) wrong += 1;
      }
    }
  }
  t.equal(wrong, 0, `${code.size * code.size} modules, three points each`);
  // The margin: four modules of light on every side.
  const side = (drawn.size + 2 * drawn.quiet) * drawn.module;
  let margin = 0;
  for (let step = 0.5; step < drawn.size + 2 * drawn.quiet; step += 1) {
    for (const ring of [0.5, 1.5, 2.5, 3.5]) {
      const along = drawn.x + step * drawn.module;
      const down = drawn.y + step * drawn.module;
      for (const [x, y] of [[along, drawn.y + ring * drawn.module], [along, drawn.y + side - ring * drawn.module],
        [drawn.x + ring * drawn.module, down], [drawn.x + side - ring * drawn.module, down]]) {
        if (!pixels.light(x, y)) margin += 1;
      }
    }
  }
  t.equal(margin, 0, "nothing is drawn in the margin");
});

testAsync("[session poster] the title, the time, the place and the caption are drawn where the layout puts them", async (t) => {
  const made = await sessionPoster(document, POSTER_DETAILS, QUICK);
  const pixels = await posterPixels(made);
  for (const text of ["PICKUP", "Invented pickup 1", "Sat, Jun 15, 2030, 7:00 PM PDT", "Invented Park, Field 2", "Scan the code to sign up"]) {
    const item = made.plan.items.find((candidate) => candidate.type === "text" && candidate.text === text);
    t.assert(item, `the layout has "${text}"`);
    if (!item) continue;
    const size = Number(/(\d+)px/.exec(item.font)[1]);
    const from = item.align === "center" ? item.x - 60 : item.x;
    let inked = 0;
    for (let x = from; x < from + 120; x += 1) {
      for (let y = item.y - size * 0.7; y < item.y; y += 1) { if (!pixels.light(x, y)) inked += 1; }
    }
    t.assert(inked > 40, `"${text}" left ${inked} inked points`);
  }
});

testAsync("[session poster] the crest is drawn when it arrives, and the picture is made without it when it does not", async (t) => {
  const inked = async (made) => {
    const pixels = await posterPixels(made);
    const place = itemOf(made, "image");
    let count = 0;
    for (let x = place.x + 20; x < place.x + place.w - 20; x += 2) {
      for (let y = place.y + 20; y < place.y + place.h - 20; y += 2) { if (!pixels.light(x, y)) count += 1; }
    }
    return count;
  };
  t.assert(SESSION_POSTER_CREST.endsWith("/assets/calblue-logo-web.jpg"), SESSION_POSTER_CREST);
  t.equal(new URL(SESSION_POSTER_CREST).origin, location.origin, "the crest is this site's own file");
  const withCrest = await sessionPoster(document, POSTER_DETAILS, { patienceMs: 4000 });
  t.assert(await inked(withCrest) > 150, "the crest's blue and gold are on the white disc");
  t.assert(withCrest.dataUrl.startsWith("data:image/png;base64,"), "a picture with this site's crest can still be handed over");
  const none = await sessionPoster(document, POSTER_DETAILS, QUICK);
  t.equal(await inked(none), 0, "without a crest the disc is white");
  const started = Date.now();
  const missing = await sessionPoster(document, POSTER_DETAILS, { crest: "/assets/no-such-crest.jpg", patienceMs: 1500 });
  t.equal(await inked(missing), 0, "a crest that does not load is left out");
  t.assert(Date.now() - started < 6000, "and is not waited for long");
  t.equal(missing.plan.height, withCrest.plan.height, "the picture is the same size either way");
});

testAsync("[session poster] no picture for an address the code cannot hold, or where there is no canvas", async (t) => {
  t.equal(await sessionPoster(document, { ...POSTER_DETAILS, address: `https://calblue.example.invalid/${"x".repeat(300)}` }, QUICK), null);
  t.equal(await sessionPoster(document, { ...POSTER_DETAILS, address: "" }, QUICK), null);
  t.equal(await sessionPoster(document, null, QUICK), null);
  t.equal(await sessionPoster({ createElement() { throw new Error("no canvas"); } }, POSTER_DETAILS, QUICK), null);
  t.equal(await sessionPoster({ createElement: () => ({ getContext: () => null }) }, POSTER_DETAILS, QUICK), null);
  const refuses = { createElement: () => ({ getContext: () => ({ measureText() { throw new Error("refused"); } }) }) };
  t.equal(await sessionPoster(refuses, POSTER_DETAILS, QUICK), null, "a canvas that refuses is an answer, not an error");
});

testAsync("[session poster] a long title makes a taller picture, and the code stays whole", async (t) => {
  const short = await sessionPoster(document, POSTER_DETAILS, QUICK);
  const long = await sessionPoster(document, { ...POSTER_DETAILS,
    title: "Invented league game against the Example Football Club United of the Peninsula and the South Bay Reserves" }, QUICK);
  t.assert(long.height > short.height, `${long.height} > ${short.height}`);
  const pixels = await posterPixels(long);
  const drawn = itemOf(long, "qr");
  const code = qrCode(POSTER_ADDRESS);
  let wrong = 0;
  for (let row = 0; row < code.size; row += 1) {
    for (let column = 0; column < code.size; column += 1) {
      const x = drawn.x + (column + drawn.quiet + 0.5) * drawn.module;
      const y = drawn.y + (row + drawn.quiet + 0.5) * drawn.module;
      if (pixels.dark(x, y) !== code.modules[row][column]) wrong += 1;
    }
  }
  t.equal(wrong, 0);
});
