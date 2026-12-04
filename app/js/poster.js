// A session's picture for a chat: what is drawn, and where. The layout is pure: the only thing
// asked of the outside is how wide a piece of text is in a font. posterDraw puts the layout on a
// canvas; views/session-poster.js owns the canvas, the fonts and the crest.
//
// The picture is 750 units wide, the usual width of a picture made for a phone's chat. It has the
// crest and the club's name on dark blue, and a white card with the kind of session, its title,
// when and where it is, and a code to scan that opens the session's page.

export const POSTER_WIDTH = 750;
const POSTER_FAMILY = '"DM Sans", system-ui, -apple-system, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
const POSTER_NAVY = "#071b3f";
const POSTER_YELLOW = "#ffc51b";
const POSTER_BLUE = "#1268e8";
const POSTER_WHITE = "#ffffff";
const POSTER_SLATE = "#475569";
const POSTER_MIST = "#cbd5e1";
const POSTER_RULE = "#e2e8f0";
const POSTER_QUIET = 4;          // the light margin a code needs around it, in modules
const POSTER_CODE_SIDE = 330;    // the code with its margin is at most this wide

/** A canvas font: posterFont(700, 54). */
export function posterFont(weight, size) {
  return `${weight} ${size}px ${POSTER_FAMILY}`;
}

/** The weights the picture is drawn in, for loading the page's font before anything is measured. */
export const POSTER_FONTS = [400, 500, 600, 700].map((weight) => posterFont(weight, 32));

// Never the first character of a line.
const POSTER_NO_LINE_START = "，。、；：！？）》」』”’,.;:!?)";

/**
 * Text broken into lines no wider than `width`; `measure(text)` says how wide a piece is.
 * A run of Latin letters, digits and their punctuation stays together where it can; any other
 * character (a Chinese character, an emoji) may end a line. Text that needs more than `maxLines`
 * ends with "…".
 */
export function posterWrap(text, width, measure, maxLines = 2) {
  const clean = typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";
  if (!clean || !(width > 0) || !(maxLines >= 1) || typeof measure !== "function") return [];
  const fits = (candidate) => measure(candidate) <= width;
  const pieces = clean.match(/[\u0021-\u007e\u00a1-\u024f]+| |[^]/gu) || [];
  const lines = [];
  let line = "";
  const end = () => { lines.push(line.trimEnd()); line = ""; };
  for (const piece of pieces) {
    if (fits(line + piece) || (line && POSTER_NO_LINE_START.includes(piece))) { line += piece; continue; }
    if (line) {
      end();
      if (piece === " ") continue;
    }
    if (fits(piece)) { line = piece; continue; }
    // One word wider than a whole line: broken where it must be.
    for (const symbol of piece) {
      if (line && !fits(line + symbol)) end();
      line += symbol;
    }
  }
  if (line.trim()) end();
  if (lines.length <= maxLines) return lines;
  let last = lines[maxLines - 1];
  while (last && !fits(`${last}…`)) last = Array.from(last).slice(0, -1).join("").trimEnd();
  return lines.slice(0, maxLines - 1).concat(`${last}…`);
}

/**
 * The picture as a list of things to draw, in order: { width, height, items }.
 *   details  { kind, title, when, place, caption, site }: text, already in the reader's language
 *   measure  (text, font) => its width
 *   code     the code to scan: { size, modules } (js/qr.js)
 * null without a code. A piece of text that is empty takes no room.
 */
export function posterPlan(details, measure, code) {
  if (!code || !Array.isArray(code.modules) || !(code.size > 0) || code.modules.length !== code.size
    || typeof measure !== "function") return null;
  const line = (value) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");
  const kind = line(details?.kind);
  const title = line(details?.title);
  const when = line(details?.when);
  const place = line(details?.place);
  const caption = line(details?.caption);
  const site = line(details?.site);

  const width = POSTER_WIDTH;
  const cardX = 40;
  const cardY = 208;
  const cardWidth = width - 2 * cardX;
  const padding = 44;
  const left = cardX + padding;
  const inner = cardWidth - 2 * padding;

  // The top: the crest on a white disc, the club's name, and the site.
  const brand = posterFont(700, 46);
  const top = [
    { type: "disc", x: 104, y: 104, r: 62, fill: POSTER_WHITE },
    { type: "image", name: "crest", x: 46, y: 46, w: 116, h: 116 },
    { type: "text", text: "CAL", x: 190, y: 102, font: brand, fill: POSTER_WHITE, align: "left" },
    { type: "text", text: "BLUE", x: 190 + measure("CAL", brand), y: 102, font: brand, fill: POSTER_YELLOW, align: "left" },
  ];
  if (site) top.push({ type: "text", text: site, x: 190, y: 144, font: posterFont(500, 26), fill: POSTER_MIST, align: "left" });

  // The card's content, top to bottom. `y` is where the next piece begins.
  const content = [];
  let y = cardY + padding;
  const put = (lines, size, leading, weight, fill, x = left, align = "left") => {
    const font = posterFont(weight, size);
    lines.forEach((text, index) => {
      content.push({ type: "text", text, x, y: y + Math.round(size * 0.82) + index * leading, font, fill, align });
    });
    if (lines.length) y += size + (lines.length - 1) * leading;
  };
  const wrap = (text, size, weight, maxLines) => posterWrap(text, inner, (piece) => measure(piece, posterFont(weight, size)), maxLines);

  if (kind) { put([kind.toUpperCase()], 26, 34, 600, POSTER_BLUE); y += 16; }
  put(wrap(title, 54, 700, 3), 54, 64, 700, POSTER_NAVY);
  y += 30;
  content.push({ type: "rect", x: left, y, w: inner, h: 2, fill: POSTER_RULE, radius: 0 });
  y += 2 + 26;
  put(wrap(when, 34, 600, 2), 34, 46, 600, POSTER_NAVY);
  if (when && place) y += 14;
  put(wrap(place, 30, 400, 2), 30, 42, 400, POSTER_SLATE);
  y += 40;

  // The code, with its light margin, in the middle.
  const module = Math.max(4, Math.floor(POSTER_CODE_SIDE / (code.size + 2 * POSTER_QUIET)));
  const side = (code.size + 2 * POSTER_QUIET) * module;
  content.push({ type: "qr", x: Math.round((width - side) / 2), y, module, quiet: POSTER_QUIET, size: code.size,
    modules: code.modules, dark: POSTER_NAVY, light: POSTER_WHITE });
  y += side + 12;
  put(wrap(caption, 28, 600, 2), 28, 38, 600, POSTER_NAVY, width / 2, "center");
  y += padding;

  const height = y + 40;
  return { width, height, items: [
    { type: "rect", x: 0, y: 0, w: width, h: height, fill: POSTER_NAVY, radius: 0 },
    ...top,
    { type: "rect", x: cardX, y: cardY, w: cardWidth, h: y - cardY, fill: POSTER_WHITE, radius: 28 },
    ...content,
  ] };
}

function posterRounded(context, x, y, w, h, radius) {
  const r = Math.min(radius, w / 2, h / 2);
  context.beginPath();
  context.moveTo(x + r, y);
  context.arcTo(x + w, y, x + w, y + h, r);
  context.arcTo(x + w, y + h, x, y + h, r);
  context.arcTo(x, y + h, x, y, r);
  context.arcTo(x, y, x + w, y, r);
  context.closePath();
}

/** Draws a plan on a canvas's 2D context. `images` holds what was loaded: { crest }; a missing one is left out. */
export function posterDraw(context, plan, images = {}) {
  for (const item of plan.items) {
    if (item.type === "rect") {
      context.fillStyle = item.fill;
      if (item.radius) { posterRounded(context, item.x, item.y, item.w, item.h, item.radius); context.fill(); }
      else context.fillRect(item.x, item.y, item.w, item.h);
    } else if (item.type === "disc") {
      context.fillStyle = item.fill;
      context.beginPath();
      context.arc(item.x, item.y, item.r, 0, Math.PI * 2);
      context.fill();
    } else if (item.type === "text") {
      context.font = item.font;
      context.fillStyle = item.fill;
      context.textAlign = item.align;
      context.textBaseline = "alphabetic";
      context.fillText(item.text, item.x, item.y);
    } else if (item.type === "image") {
      const image = images[item.name];
      if (!image) continue;
      context.save();
      context.beginPath();
      context.arc(item.x + item.w / 2, item.y + item.h / 2, Math.min(item.w, item.h) / 2, 0, Math.PI * 2);
      context.clip();
      context.drawImage(image, item.x, item.y, item.w, item.h);
      context.restore();
    } else if (item.type === "qr") {
      const side = (item.size + 2 * item.quiet) * item.module;
      context.fillStyle = item.light;
      context.fillRect(item.x, item.y, side, side);
      context.fillStyle = item.dark;
      for (let row = 0; row < item.size; row += 1) {
        for (let column = 0; column < item.size; column += 1) {
          if (item.modules[row][column]) {
            context.fillRect(item.x + (column + item.quiet) * item.module, item.y + (row + item.quiet) * item.module, item.module, item.module);
          }
        }
      }
    }
  }
}
