// The QR code of js/qr.js. Two kinds of proof stand here.
//
// 1. Known answers. Each code in AUTO and MASKS was compared, module by module, with the one made
//    by an independent encoder (Project Nayuki's qrcodegen, for the same text, level and mask),
//    and was read back from a picture by a phone's reader, when these values were written down.
//    A fingerprint of the modules is kept here; "CalBlue" is kept whole, to be read by eye.
// 2. A reader, written here from the standard's tables and independent of the encoder: it finds
//    the format bits, takes the mask off, walks the zigzag, puts the blocks back in order, checks
//    every block's error correction and reads the text. Every code the tests make is read back.
export function qrLogicTests(qr, t) {
  const SESSION = "https://calbluefc.com/app/?lang=zh#/sessions/c0340000-0000-4000-8000-000000000001";
  const repeat = (letter, count) => new Array(count + 1).join(letter);

  // text (or [letter, how many times]), version, mask chosen, fingerprint of the modules.
  const AUTO = [["CalBlue", 1, 0, "4f4a0ebf"], ["https://calbluefc.com/app/", 2, 6, "6d13e773"], [SESSION, 5, 2, "c40bb64b"],
    [SESSION.replace("lang=zh", "lang=en"), 5, 0, "21b4a8ff"], [["x", 14], 1, 1, "979ed70d"], [["x", 15], 2, 0, "9ecc2643"],
    [["y", 26], 2, 2, "127c40a5"], [["y", 27], 3, 3, "293e9a11"], [["z", 42], 3, 0, "022cf3f7"], [["z", 43], 4, 2, "c6581dfc"],
    [["w", 62], 4, 4, "838b1f8d"], [["w", 63], 5, 2, "b1b1a42f"], [["v", 84], 5, 2, "4a121095"], [["v", 85], 6, 2, "6247b0b6"],
    [["u", 106], 6, 1, "b9b5376f"], [["u", 107], 7, 3, "305e6ee7"], [["t", 122], 7, 0, "799944f5"], [["t", 123], 8, 2, "1236b4d9"],
    [["s", 152], 8, 2, "81cbb745"], [["s", 153], 9, 2, "a9abe30b"], [["r", 180], 9, 2, "a7d937cd"], [["r", 181], 10, 2, "c4938105"],
    [["q", 213], 10, 1, "8eb6f19e"], ["训练、野球、比赛报名", 3, 6, "a0502833"], ["CalBlue 活动 · 周四野球 🙂", 3, 2, "eeb27510"]];
  // SESSION with each mask in turn, 0 to 7.
  const MASKS = ["4ac2f051", "18734abf", "c40bb64b", "5a5e83bf", "f2117c9d", "8ca631d6", "5c0c6ba7", "e0318f41"];
  const CALBLUE = ["111111100011001111111", "100000101010001000001", "101110100101101011101", "101110100101001011101",
    "101110101100101011101", "100000100100101000001", "111111101010101111111", "000000000111100000000", "101010100001000010010",
    "110110010110001101011", "110010101100100011111", "010001001000001000001", "001110111100101110001", "000000001011010110110",
    "111111100001011110111", "100000100001110000001", "101110101011011110111", "101110100010001011010", "101110101000100110001",
    "100000100100001100010", "111111101110101100011"];
  const textOf = (entry) => (typeof entry === "string" ? entry : repeat(entry[0], entry[1]));
  function fingerprint(rows) {
    let hash = 0x811c9dc5;
    const text = rows.join("\n");
    for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
    return (`0000000${hash.toString(16)}`).slice(-8);
  }

  // ---- The reader, from the standard's tables (ISO/IEC 18004, level M) -------------------------
  const LEVEL_M = { 1: { ecc: 10, blocks: [16] }, 2: { ecc: 16, blocks: [28] }, 3: { ecc: 26, blocks: [44] },
    4: { ecc: 18, blocks: [32, 32] }, 5: { ecc: 24, blocks: [43, 43] }, 6: { ecc: 16, blocks: [27, 27, 27, 27] },
    7: { ecc: 18, blocks: [31, 31, 31, 31] }, 8: { ecc: 22, blocks: [38, 38, 39, 39] }, 9: { ecc: 22, blocks: [36, 36, 36, 37, 37] },
    10: { ecc: 26, blocks: [43, 43, 43, 43, 44] } };
  const ALIGNMENT = { 1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42],
    9: [6, 26, 46], 10: [6, 28, 50] };
  const REMAINDER_BITS = { 1: 0, 2: 7, 3: 7, 4: 7, 5: 7, 6: 7, 7: 0, 8: 0, 9: 0, 10: 0 };
  // The standard's mask conditions; i is the row, j the column.
  const CONDITIONS = [(i, j) => (i + j) % 2 === 0, (i) => i % 2 === 0, (i, j) => j % 3 === 0, (i, j) => (i + j) % 3 === 0,
    (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0, (i, j) => ((i * j) % 2) + ((i * j) % 3) === 0,
    (i, j) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0, (i, j) => (((i + j) % 2) + ((i * j) % 3)) % 2 === 0];
  // GF(2^8) by powers of 2, modulo x^8 + x^4 + x^3 + x^2 + 1.
  const POWER = [];
  const LOG = [];
  for (let index = 0, value = 1; index < 255; index += 1) {
    POWER[index] = value; LOG[value] = index;
    value <<= 1;
    if (value & 0x100) value ^= 0x11D;
  }
  const times = (a, b) => (a === 0 || b === 0 ? 0 : POWER[(LOG[a] + LOG[b]) % 255]);
  const number = (bits) => bits.reduce((sum, bit) => sum * 2 + bit, 0);

  function read(code) {
    const size = code.size;
    const version = (size - 17) / 4;
    const at = (x, y) => (code.modules[y][x] ? 1 : 0);
    const problems = [];

    // The fifteen format bits, twice; bit 0 first.
    const first = [];
    for (let i = 0; i <= 5; i += 1) first.push(at(8, i));
    first.push(at(8, 7), at(8, 8), at(7, 8));
    for (let i = 9; i < 15; i += 1) first.push(at(14 - i, 8));
    const second = [];
    for (let i = 0; i < 8; i += 1) second.push(at(size - 1 - i, 8));
    for (let i = 8; i < 15; i += 1) second.push(at(8, size - 15 + i));
    if (first.join("") !== second.join("")) problems.push("the two copies of the format bits differ");
    const format = number(first.slice().reverse()) ^ 0x5412;
    let rest = format;
    for (let i = 14; i >= 10; i -= 1) { if ((rest >>> i) & 1) rest ^= 0x537 << (i - 10); }
    if (rest !== 0) problems.push("the format bits fail their check");
    const level = format >>> 13;
    const mask = (format >>> 10) & 7;
    if (!at(8, size - 8)) problems.push("the module that is always dark is light");

    // From version 7 the version stands in the code twice.
    if (version >= 7) {
      for (const copy of ["upper right", "lower left"]) {
        const bits = [];
        for (let i = 0; i < 18; i += 1) {
          const a = size - 11 + (i % 3);
          const b = Math.floor(i / 3);
          bits.push(copy === "upper right" ? at(a, b) : at(b, a));
        }
        const value = number(bits.slice().reverse());
        let left = value;
        for (let i = 17; i >= 12; i -= 1) { if ((left >>> i) & 1) left ^= 0x1F25 << (i - 12); }
        if (left !== 0 || (value >>> 12) !== version) problems.push(`the version bits (${copy}) are wrong`);
      }
    }

    // The modules that carry no data.
    const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
    const mark = (x, y, w, h) => { for (let dy = 0; dy < h; dy += 1) { for (let dx = 0; dx < w; dx += 1) fixed[y + dy][x + dx] = true; } };
    mark(0, 0, 9, 9); mark(size - 8, 0, 8, 9); mark(0, size - 8, 9, 8);   // finders, separators, format
    for (let i = 0; i < size; i += 1) { fixed[6][i] = true; fixed[i][6] = true; }   // timing
    const centers = ALIGNMENT[version];
    centers.forEach((cx) => centers.forEach((cy) => {
      const corner = (cx === 6 && cy === 6) || (cx === 6 && cy === size - 7) || (cx === size - 7 && cy === 6);
      if (!corner) mark(cx - 2, cy - 2, 5, 5);
    }));
    if (version >= 7) { mark(size - 11, 0, 3, 6); mark(0, size - 11, 6, 3); }

    // The zigzag: pairs of columns from the right, the first one upwards, never column 6.
    const bits = [];
    let upwards = true;
    for (let right = size - 1; right > 0; right -= 2) {
      if (right === 6) right -= 1;
      for (let step = 0; step < size; step += 1) {
        const y = upwards ? size - 1 - step : step;
        for (const x of [right, right - 1]) {
          if (!fixed[y][x]) bits.push(at(x, y) ^ (CONDITIONS[mask](y, x) ? 1 : 0));
        }
      }
      upwards = !upwards;
    }
    const table = LEVEL_M[version];
    const total = table.blocks.reduce((sum, length) => sum + length + table.ecc, 0);
    if (bits.length !== total * 8 + REMAINDER_BITS[version]) problems.push(`${bits.length} data modules, not ${total * 8 + REMAINDER_BITS[version]}`);
    if (bits.slice(total * 8).some((bit) => bit !== 0)) problems.push("the remainder bits are not zero");
    const words = [];
    for (let i = 0; i < total; i += 1) words.push(number(bits.slice(i * 8, i * 8 + 8)));

    // The blocks back in order, and each block's check: it is zero at 2^0 … 2^(ecc-1).
    const data = table.blocks.map(() => []);
    const ecc = table.blocks.map(() => []);
    let next = 0;
    for (let i = 0; i < Math.max(...table.blocks); i += 1) {
      table.blocks.forEach((length, block) => { if (i < length) { data[block].push(words[next]); next += 1; } });
    }
    for (let i = 0; i < table.ecc; i += 1) table.blocks.forEach((_length, block) => { ecc[block].push(words[next]); next += 1; });
    data.forEach((block, index) => {
      const whole = block.concat(ecc[index]);
      for (let root = 0; root < table.ecc; root += 1) {
        if (whole.reduce((sum, word) => times(sum, POWER[root]) ^ word, 0) !== 0) {
          problems.push(`block ${index + 1} fails its error correction at root ${root}`); break;
        }
      }
    });

    // The message: byte mode, the count, the bytes, the terminator, and the padding.
    const stream = [];
    data.forEach((block) => block.forEach((word) => { for (let i = 7; i >= 0; i -= 1) stream.push((word >>> i) & 1); }));
    const mode = number(stream.slice(0, 4));
    const countBits = version < 10 ? 8 : 16;
    const count = number(stream.slice(4, 4 + countBits));
    const bytes = [];
    for (let i = 0; i < count; i += 1) bytes.push(number(stream.slice(4 + countBits + i * 8, 12 + countBits + i * 8)));
    let position = 4 + countBits + count * 8;
    const boundary = Math.min(stream.length, Math.ceil((position + Math.min(4, stream.length - position)) / 8) * 8);
    if (stream.slice(position, boundary).some((bit) => bit !== 0)) problems.push("the terminator and the bits up to the next byte are not zero");
    position = boundary;
    for (let pad = 0; position < stream.length; pad += 1, position += 8) {
      if (number(stream.slice(position, position + 8)) !== (pad % 2 === 0 ? 0xEC : 0x11)) { problems.push("the padding is not EC, 11, EC, …"); break; }
    }
    return { version, level, mask, mode, bytes, problems };
  }

  t.test("each version holds what the standard says, and the shortest version that fits is used", () => {
    const capacity = [14, 26, 42, 62, 84, 106, 122, 152, 180, 213];
    capacity.forEach((bytes, index) => {
      const version = index + 1;
      t.equal(qr.qrCapacity(version), bytes, `version ${version}`);
      t.equal(qr.qrCode(repeat("a", bytes)).version, version, `${bytes} bytes fit version ${version}`);
      t.equal(qr.qrCode(repeat("a", bytes)).size, 17 + 4 * version);
      if (version < 10) t.equal(qr.qrCode(repeat("a", bytes + 1)).version, version + 1, `${bytes + 1} bytes need version ${version + 1}`);
    });
    for (const none of [0, 11, -1, 1.5, "1", null, undefined]) t.equal(qr.qrCapacity(none), 0, String(none));
    t.equal(qr.qrCode(SESSION).version, 5, "a session's address");
  });

  t.test("nothing to encode, too much, or not text: no code", () => {
    for (const none of ["", repeat("a", 214), repeat("训", 72), null, undefined, 7, {}, ["a"]]) {
      t.equal(qr.qrCode(none), null, String(none).slice(0, 20));
    }
    t.equal(qr.qrRows(null).length, 0);
    t.equal(qr.qrCode(repeat("训", 71)).version, 10, "71 characters of three bytes are 213 bytes");
  });

  t.test("text is encoded as UTF-8", () => {
    t.equal(qr.qrBytes("Az09").join(), "65,122,48,57");
    t.equal(qr.qrBytes("é").join(), "195,169");
    t.equal(qr.qrBytes("训").join(), "232,174,173");
    t.equal(qr.qrBytes("🙂").join(), "240,159,153,130");
    t.equal(qr.qrBytes("\ud83d").join(), "239,191,189", "half of a pair becomes the replacement character");
    t.equal(qr.qrBytes("").length, 0);
  });

  t.test("known answers: the codes are those of an independent encoder, with the mask it chooses", () => {
    for (const [entry, version, mask, expected] of AUTO) {
      const text = textOf(entry);
      const code = qr.qrCode(text);
      const label = `${text.slice(0, 24)} (${text.length})`;
      t.equal(code.version, version, `version of ${label}`);
      t.equal(code.mask, mask, `mask chosen for ${label}`);
      t.equal(fingerprint(qr.qrRows(code)), expected, `modules of ${label}`);
    }
    MASKS.forEach((expected, mask) => {
      const code = qr.qrCode(SESSION, { mask });
      t.equal(code.mask, mask);
      t.equal(fingerprint(qr.qrRows(code)), expected, `the session's address with mask ${mask}`);
    });
    t.equal(qr.qrRows(qr.qrCode("CalBlue")).join("\n"), CALBLUE.join("\n"));
  });

  t.test("the fixed patterns stand where a reader looks for them", () => {
    const finder = ["1111111", "1000001", "1011101", "1011101", "1011101", "1000001", "1111111"];
    for (const text of ["CalBlue", SESSION, repeat("q", 213)]) {
      const code = qr.qrCode(text);
      const rows = qr.qrRows(code);
      const size = code.size;
      for (const [x, y] of [[0, 0], [size - 7, 0], [0, size - 7]]) {
        t.equal(rows.slice(y, y + 7).map((row) => row.slice(x, x + 7)).join("\n"), finder.join("\n"), `finder at ${x},${y}`);
      }
      // A light line separates each finder from the rest.
      t.equal(rows[7].slice(0, 8) + rows[7].slice(size - 8), "0000000000000000");
      t.equal(rows[size - 8].slice(0, 8), "00000000");
      t.equal(rows.slice(0, 8).map((row) => row[7] + row[size - 8]).join(""), "0000000000000000");
      t.equal(rows.slice(size - 8).map((row) => row[7]).join(""), "00000000");
      // The timing patterns alternate between the finders.
      const expected = Array.from({ length: size - 16 }, (_unused, index) => (index % 2 === 0 ? "1" : "0")).join("");
      t.equal(rows[6].slice(8, size - 8), expected, "horizontal timing");
      t.equal(rows.slice(8, size - 8).map((row) => row[6]).join(""), expected, "vertical timing");
      t.equal(rows[size - 8][8], "1", "the module that is always dark");
      t.equal(rows.every((row) => row.length === size) && rows.length === size, true);
    }
  });

  t.test("every code reads back: all versions, at their shortest and longest text, with every mask", () => {
    const capacity = [0, 14, 26, 42, 62, 84, 106, 122, 152, 180, 213];
    const texts = ["a", "CalBlue", SESSION, "训练、野球、比赛报名", "CalBlue 活动 · 周四野球 🙂"];
    for (let version = 1; version <= 10; version += 1) {
      texts.push(repeat("k", capacity[version - 1] + 1), repeat("Z", capacity[version]));
    }
    let made = 0;
    for (const text of texts) {
      for (const mask of [null, 0, 1, 2, 3, 4, 5, 6, 7]) {
        const code = qr.qrCode(text, { mask });
        const answer = read(code);
        const label = `${text.slice(0, 16)} (${text.length}), mask ${mask === null ? "chosen" : mask}`;
        t.equal(answer.problems.join("; "), "", label);
        t.equal(answer.level, 0, `level M: ${label}`);
        t.equal(answer.mode, 4, `byte mode: ${label}`);
        t.equal(answer.mask, code.mask, `the mask in the format bits: ${label}`);
        if (mask !== null) t.equal(code.mask, mask);
        t.equal(answer.version, code.version);
        t.equal(answer.bytes.join(), qr.qrBytes(text).join(), `the text: ${label}`);
        made += 1;
      }
    }
    t.equal(made, 225);
  });

  t.test("the reader notices a code that is wrong", () => {
    const code = qr.qrCode(SESSION);
    const broken = (x, y) => ({ size: code.size, modules: code.modules.map((row, j) => row.map((dark, i) => (i === x && j === y ? !dark : dark))) });
    t.equal(read(code).problems.length, 0);
    t.assert(read(broken(20, 20)).problems.join().includes("error correction"), "one data module changed");
    t.assert(read(broken(8, 2)).problems.length > 0, "one format module changed");
    t.assert(read(broken(8, code.size - 8)).problems.join().includes("always dark"), "the dark module");
  });

  t.test("the same text gives the same code, and a code cannot be changed", () => {
    const one = qr.qrCode(SESSION);
    const two = qr.qrCode(SESSION);
    t.equal(qr.qrRows(one).join(), qr.qrRows(two).join());
    let refused = false;
    // A script that tries is refused: with an error in a module, silently elsewhere.
    try { one.modules[0][0] = false; refused = one.modules[0][0] === true; } catch (error) { refused = true; }
    t.equal(refused, true, "a row of the code is frozen");
    for (const odd of [-1, 8, 2.5, "3", {}, NaN]) {
      t.equal(qr.qrCode(SESSION, { mask: odd }).mask, one.mask, `mask ${String(odd)} is ignored and the best one chosen`);
    }
  });
}
