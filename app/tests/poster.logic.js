// The layout of a session's picture (js/poster.js), with a ruler in place of a canvas: a Latin
// letter is 0.55 of the font's size wide, any other character as wide as the size.
export function posterLogicTests(poster, t) {
  const sizeOf = (font) => Number(/(\d+)px/.exec(font)[1]);
  const widthOf = (text, size) => Array.from(text).reduce((sum, symbol) => sum + (symbol.charCodeAt(0) < 0x2e80 ? size * 0.55 : size), 0);
  const measure = (text, font) => widthOf(text, sizeOf(font));
  const ruler = (size) => (text) => widthOf(text, size);
  // A code of 21 modules: a chequered square is enough to see where it is drawn.
  const code = { size: 21, modules: Array.from({ length: 21 }, (_row, y) => Array.from({ length: 21 }, (_cell, x) => (x + y) % 2 === 0)) };
  const details = { kind: "Pickup", title: "Thursday pickup", when: "Thu, Dec 10, 7:00 PM PST", place: "Invented Park, Field 2",
    caption: "Scan the code to sign up", site: "calblue.example.invalid" };
  const texts = (plan) => plan.items.filter((item) => item.type === "text").map((item) => item.text);
  const only = (plan, type) => plan.items.filter((item) => item.type === type);

  t.test("text that fits stays on one line; Latin words break at spaces", () => {
    t.equal(poster.posterWrap("Thursday pickup", 400, ruler(20)).join("|"), "Thursday pickup");
    t.equal(poster.posterWrap("  Thursday \n pickup  ", 400, ruler(20)).join("|"), "Thursday pickup", "runs of spaces are one space");
    // 11 units a letter: "League game" is 121 wide, "League game vs" 154.
    t.equal(poster.posterWrap("League game vs Example FC", 125, ruler(20), 3).join("|"), "League game|vs Example|FC");
    t.equal(poster.posterWrap("7:00 PM PST", 50, ruler(20), 3).join("|"), "7:00|PM|PST", "a time stays in one piece");
  });

  t.test("Chinese breaks between any two characters, and a line never begins with closing punctuation", () => {
    t.equal(poster.posterWrap("周四晚上野球报名", 80, ruler(20), 3).join("|"), "周四晚上|野球报名");
    t.equal(poster.posterWrap("周四野球，欢迎大家", 80, ruler(20), 3).join("|"), "周四野球，|欢迎大家");
    t.equal(poster.posterWrap("【测试】周二训练 Tuesday", 100, ruler(20), 4).join("|"), "【测试】周|二训练|Tuesday");
    t.equal(poster.posterWrap("野球🙂野球", 60, ruler(20), 3).join("|"), "野球🙂|野球", "an emoji is one character");
  });

  t.test("a word wider than a line is broken, and text with too many lines ends with an ellipsis", () => {
    t.equal(poster.posterWrap("abcdefghij", 44, ruler(20), 5).join("|"), "abcd|efgh|ij");
    const lines = poster.posterWrap("one two three four five six seven eight nine ten", 100, ruler(20), 2);
    t.equal(lines.length, 2);
    t.equal(lines[0], "one two");
    t.assert(lines[1].endsWith("…"), lines[1]);
    t.assert(lines.every((line) => widthOf(line, 20) <= 100), `every line fits: ${lines.join("|")}`);
    t.equal(poster.posterWrap("周四晚上野球报名开始了", 80, ruler(20), 2).join("|"), "周四晚上|野球报…");
    t.equal(poster.posterWrap("one two three", 100, ruler(20), 1).join("|"), "one two…");
  });

  t.test("nothing to wrap, no room, or no ruler: no lines", () => {
    for (const nothing of ["", "   ", "\n", null, undefined, 7, {}]) t.equal(poster.posterWrap(nothing, 100, ruler(20)).length, 0, String(nothing));
    t.equal(poster.posterWrap("text", 0, ruler(20)).length, 0);
    t.equal(poster.posterWrap("text", -5, ruler(20)).length, 0);
    t.equal(poster.posterWrap("text", 100, ruler(20), 0).length, 0);
    t.equal(poster.posterWrap("text", 100, null).length, 0);
  });

  t.test("the picture: the club's name, the session's details in order, the code and its caption", () => {
    const plan = poster.posterPlan(details, measure, code);
    t.equal(plan.width, 750);
    t.equal(poster.POSTER_WIDTH, 750);
    t.equal(texts(plan).join("|"), "CAL|BLUE|calblue.example.invalid|PICKUP|Thursday pickup|Thu, Dec 10, 7:00 PM PST|Invented Park, Field 2|Scan the code to sign up");
    const [background, card] = only(plan, "rect");
    t.equal(`${background.x},${background.y},${background.w},${background.h}`, `0,0,750,${plan.height}`, "the first thing drawn fills the picture");
    t.equal(plan.items[0], background);
    t.equal(card.radius > 0 && card.x === 40 && card.w === 670, true, "the white card");
    t.equal(card.y + card.h + 40, plan.height, "the same margin under the card as beside it");
    // Everything about the session is on the card, from top to bottom.
    const onCard = plan.items.slice(plan.items.indexOf(card) + 1);
    let last = card.y;
    for (const item of onCard) {
      const top = item.type === "text" ? item.y - sizeOf(item.font) : item.y;
      const bottom = item.type === "text" ? item.y : item.y + (item.h || (item.size + 2 * item.quiet) * item.module);
      t.assert(top >= card.y && bottom <= card.y + card.h, `${item.type} ${item.text || ""} is on the card`);
      t.assert(bottom >= last, `${item.type} ${item.text || ""} is below what stands before it`);
      last = bottom;
    }
    t.equal(only(plan, "image").map((item) => item.name).join(), "crest");
    t.equal(Number.isInteger(plan.height), true);
  });

  t.test("the code keeps its light margin, is drawn in whole pixels and stands in the middle", () => {
    const plan = poster.posterPlan(details, measure, code);
    const [drawn] = only(plan, "qr");
    t.equal(drawn.modules, code.modules, "the modules are the code's own");
    t.equal(drawn.size, 21);
    t.equal(drawn.quiet, 4, "four light modules around the code, as the standard asks");
    t.equal(drawn.module, 11, "330 units for 21 + 8 modules");
    const side = (drawn.size + 2 * drawn.quiet) * drawn.module;
    t.assert(Math.abs(drawn.x + side / 2 - 375) <= 0.5, `in the middle, to the pixel: ${drawn.x}`);
    t.equal(Number.isInteger(drawn.x) && Number.isInteger(drawn.y) && Number.isInteger(drawn.module), true, "whole pixels: sharp edges");
    // The largest code this app makes (57 modules) still has modules a phone's camera can tell apart.
    const large = { size: 57, modules: Array.from({ length: 57 }, () => new Array(57).fill(true)) };
    const [big] = only(poster.posterPlan(details, measure, large), "qr");
    t.equal(big.module, 5);
    t.assert((big.size + 2 * big.quiet) * big.module <= 330);
    t.assert(only(plan, "qr").length === 1);
  });

  t.test("what is missing takes no room, and what is long takes more", () => {
    const full = poster.posterPlan(details, measure, code);
    const bare = poster.posterPlan({ title: "Thursday pickup", place: "Invented Park", caption: "Scan the code to sign up" }, measure, code);
    t.equal(texts(bare).join("|"), "CAL|BLUE|Thursday pickup|Invented Park|Scan the code to sign up");
    t.assert(bare.height < full.height, `${bare.height} < ${full.height}`);
    const long = poster.posterPlan({ ...details, title: "League game against the Example Football Club United of the Peninsula and the South Bay Reserves",
      place: "Nordvik Park, the far field behind the tennis courts, next to the car park and the school" }, measure, code);
    t.assert(long.height > full.height);
    const lines = texts(long);
    const titleLines = lines.slice(lines.indexOf("GAME") + 1 || lines.indexOf("PICKUP") + 1, lines.indexOf("Thu, Dec 10, 7:00 PM PST"));
    t.equal(titleLines.length, 3, "a title takes at most three lines");
    t.assert(titleLines[2].endsWith("…"), titleLines[2]);
    t.assert(lines.filter((line) => line.endsWith("…")).length === 2, "the place takes at most two");
    // No piece at all: the picture is still the club's name and the code.
    t.equal(texts(poster.posterPlan({}, measure, code)).join("|"), "CAL|BLUE");
    t.equal(texts(poster.posterPlan(null, measure, code)).join("|"), "CAL|BLUE");
  });

  t.test("what an organiser typed is one line of plain text on the picture", () => {
    const plan = poster.posterPlan({ ...details, title: "Thursday\npickup\t<b>bold</b>", place: "  Invented \n Park " }, measure, code);
    t.assert(texts(plan).includes("Invented Park"));
    t.assert(texts(plan).every((text) => !/[\n\t]/.test(text)), "no line breaks inside a piece");
    t.assert(texts(plan).join(" ").includes("<b>bold</b>"), "markup is drawn as the characters it is");
    t.equal(texts(poster.posterPlan({ ...details, title: 7, when: {}, place: ["x"], kind: null }, measure, code)).join("|"),
      "CAL|BLUE|calblue.example.invalid|Scan the code to sign up");
  });

  t.test("no code, no picture", () => {
    for (const none of [null, undefined, {}, { size: 21 }, { size: 0, modules: [] }, { size: 21, modules: [[true]] }, { size: 21, modules: "x" }]) {
      t.equal(poster.posterPlan(details, measure, none), null);
    }
    t.equal(poster.posterPlan(details, null, code), null);
  });

  t.test("drawing: the background first, each dark module once, text in its font, and the crest when it arrived", () => {
    const plan = poster.posterPlan(details, measure, code);
    const calls = [];
    const context = { fillStyle: "", font: "", textAlign: "", textBaseline: "",
      fillRect(...args) { calls.push(["fillRect", this.fillStyle, ...args]); },
      fillText(...args) { calls.push(["fillText", this.fillStyle, this.font, this.textAlign, this.textBaseline, ...args]); },
      drawImage(...args) { calls.push(["drawImage", ...args]); },
      beginPath() { calls.push(["beginPath"]); }, closePath() {}, moveTo() {}, arcTo() {}, arc(...args) { calls.push(["arc", ...args]); },
      fill() { calls.push(["fill", this.fillStyle]); }, clip() { calls.push(["clip"]); }, save() { calls.push(["save"]); },
      restore() { calls.push(["restore"]); } };
    poster.posterDraw(context, plan, {});
    t.equal(calls[0].join(), ["fillRect", "#071b3f", 0, 0, 750, plan.height].join());
    t.equal(calls.filter((call) => call[0] === "drawImage").length, 0, "without the crest nothing is drawn in its place");
    const [drawn] = only(plan, "qr");
    const modules = calls.filter((call) => call[0] === "fillRect" && call[4] === drawn.module && call[5] === drawn.module);
    t.equal(modules.length, 221, "21 × 21 chequered: 221 dark modules");
    t.assert(modules.every((call) => call[1] === "#071b3f"), "dark modules are dark");
    const side = (drawn.size + 2 * drawn.quiet) * drawn.module;
    t.assert(calls.some((call) => call.join() === ["fillRect", "#ffffff", drawn.x, drawn.y, side, side].join()), "the code's light square, margin included");
    t.equal(modules[0].slice(2, 4).join(), [drawn.x + 4 * drawn.module, drawn.y + 4 * drawn.module].join(), "the first module stands after the margin");
    const title = calls.find((call) => call[0] === "fillText" && call[5] === "Thursday pickup");
    t.equal(title.slice(1, 5).join("|"), `#071b3f|${poster.posterFont(700, 54)}|left|alphabetic`);
    const caption = calls.find((call) => call[0] === "fillText" && call[5] === "Scan the code to sign up");
    t.equal(caption[3], "center");
    t.equal(caption[6], 375);
    // With the crest: clipped to a circle, and the clip is taken off again.
    const crest = { name: "an image" };
    const withCrest = [];
    const second = { ...context, fillRect() {}, fillText() {}, fill() {},
      drawImage(...args) { withCrest.push(["drawImage", ...args]); }, clip() { withCrest.push(["clip"]); },
      save() { withCrest.push(["save"]); }, restore() { withCrest.push(["restore"]); }, beginPath() {}, arc() {} };
    poster.posterDraw(second, plan, { crest });
    t.equal(withCrest.map((call) => call[0]).join(), "save,clip,drawImage,restore");
    t.equal(withCrest[2][1], crest);
  });

  t.test("the fonts name the page's own face first and Chinese faces after it", () => {
    t.equal(poster.POSTER_FONTS.length, 4);
    t.assert(poster.posterFont(700, 54).startsWith('700 54px "DM Sans", '), poster.posterFont(700, 54));
    for (const face of ["PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", "sans-serif"]) t.assert(poster.posterFont(400, 30).includes(face), face);
  });
}
