// A QR code for an address: which of its squares are dark. Written here because the app has no
// build step and one pinned external dependency (ADR 0001): a session's picture needs a code to
// scan, and nothing else in the app needs a library for it.
//
// What it makes: a QR code (Model 2) in byte mode, at error-correction level M, in versions 1 to
// 10: up to 213 bytes, and a session's address is about 80. The steps are those of ISO/IEC 18004:
// the data bits, Reed-Solomon codewords in interleaved blocks, the fixed patterns, the zigzag of
// data, the mask with the lowest penalty, and the format and version bits.
//
// The tests compare whole codes with ones made by an independent encoder (tests/qr.logic.js).

const QR_MAX_VERSION = 10;
// Level M, by version: error-correction codewords in each block, and the number of blocks.
const QR_ECC_PER_BLOCK = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
const QR_BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
const QR_LEVEL_M = 0;   // the two bits that name level M in the format information
const QR_PENALTY_RUN = 3;
const QR_PENALTY_BLOCK = 3;
const QR_PENALTY_FINDER = 40;
const QR_PENALTY_BALANCE = 10;

const qrBit = (value, index) => ((value >>> index) & 1) !== 0;

/** How many modules of a version carry data and error correction, the remainder bits included. */
function qrRawModules(version) {
  let result = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const alignments = Math.floor(version / 7) + 2;
    result -= (25 * alignments - 10) * alignments - 55;
    if (version >= 7) result -= 36;
  }
  return result;
}

const qrDataCodewords = (version) => Math.floor(qrRawModules(version) / 8) - QR_ECC_PER_BLOCK[version] * QR_BLOCKS[version];

/** The bytes a version holds in byte mode. The mode (4 bits) and the count (8 bits; 16 in version 10) come first. */
export function qrCapacity(version) {
  if (!Number.isInteger(version) || version < 1 || version > QR_MAX_VERSION) return 0;
  return Math.floor((qrDataCodewords(version) * 8 - 4 - (version < 10 ? 8 : 16)) / 8);
}

/** Text as UTF-8 bytes. Written out: not every engine the tests run on has TextEncoder. */
export function qrBytes(text) {
  const bytes = [];
  for (const symbol of String(text)) {
    let code = symbol.codePointAt(0);
    if (code >= 0xD800 && code <= 0xDFFF) code = 0xFFFD;   // half of a pair on its own
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) bytes.push(0xC0 | (code >>> 6), 0x80 | (code & 0x3F));
    else if (code < 0x10000) bytes.push(0xE0 | (code >>> 12), 0x80 | ((code >>> 6) & 0x3F), 0x80 | (code & 0x3F));
    else bytes.push(0xF0 | (code >>> 18), 0x80 | ((code >>> 12) & 0x3F), 0x80 | ((code >>> 6) & 0x3F), 0x80 | (code & 0x3F));
  }
  return bytes;
}

// ---- Reed-Solomon over GF(2^8), with the field's polynomial x^8 + x^4 + x^3 + x^2 + 1 ------------

function qrMultiply(x, y) {
  let z = 0;
  for (let i = 7; i >= 0; i -= 1) {
    z = (z << 1) ^ ((z >>> 7) * 0x11D);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

/** The generator polynomial of a degree: the product of (x - 2^i), without its leading 1. */
function qrDivisor(degree) {
  const result = new Array(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i += 1) {
    for (let j = 0; j < degree; j += 1) {
      result[j] = qrMultiply(result[j], root);
      if (j + 1 < degree) result[j] ^= result[j + 1];
    }
    root = qrMultiply(root, 0x02);
  }
  return result;
}

function qrRemainder(data, divisor) {
  const result = divisor.map(() => 0);
  for (const byte of data) {
    const factor = byte ^ result.shift();
    result.push(0);
    divisor.forEach((coefficient, i) => { result[i] ^= qrMultiply(coefficient, factor); });
  }
  return result;
}

/** The data codewords in their blocks, each followed by its error correction, read column by column. */
function qrInterleave(data, version) {
  const count = QR_BLOCKS[version];
  const eccLength = QR_ECC_PER_BLOCK[version];
  const raw = Math.floor(qrRawModules(version) / 8);
  const shortBlocks = count - (raw % count);
  const shortLength = Math.floor(raw / count);
  const divisor = qrDivisor(eccLength);
  const blocks = [];
  for (let i = 0, start = 0; i < count; i += 1) {
    const block = data.slice(start, start + shortLength - eccLength + (i < shortBlocks ? 0 : 1));
    start += block.length;
    const ecc = qrRemainder(block, divisor);
    if (i < shortBlocks) block.push(0);   // a placeholder, skipped below, so that every block is as long
    blocks.push(block.concat(ecc));
  }
  const result = [];
  for (let i = 0; i < blocks[0].length; i += 1) {
    blocks.forEach((block, j) => {
      if (i !== shortLength - eccLength || j >= shortBlocks) result.push(block[i]);
    });
  }
  return result;
}

// ---- The grid ------------------------------------------------------------------------------------

function qrAlignment(version, size) {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2;
  const step = Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
  const result = [6];
  for (let position = size - 7; result.length < count; position -= step) result.splice(1, 0, position);
  return result;
}

/** The fifteen format bits: level M and the mask, their BCH check bits, and the fixed mask over them. */
function qrFormatBits(mask) {
  const data = (QR_LEVEL_M << 3) | mask;
  let remainder = data;
  for (let i = 0; i < 10; i += 1) remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
  return ((data << 10) | remainder) ^ 0x5412;
}

function qrDrawFormat(set, size, mask) {
  const bits = qrFormatBits(mask);
  for (let i = 0; i <= 5; i += 1) set(8, i, qrBit(bits, i));
  set(8, 7, qrBit(bits, 6));
  set(8, 8, qrBit(bits, 7));
  set(7, 8, qrBit(bits, 8));
  for (let i = 9; i < 15; i += 1) set(14 - i, 8, qrBit(bits, i));
  // The second copy.
  for (let i = 0; i < 8; i += 1) set(size - 1 - i, 8, qrBit(bits, i));
  for (let i = 8; i < 15; i += 1) set(8, size - 15 + i, qrBit(bits, i));
  set(8, size - 8, true);   // always dark
}

function qrDrawVersion(set, size, version) {
  if (version < 7) return;
  let remainder = version;
  for (let i = 0; i < 12; i += 1) remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1F25);
  const bits = (version << 12) | remainder;
  for (let i = 0; i < 18; i += 1) {
    const a = size - 11 + (i % 3);
    const b = Math.floor(i / 3);
    set(a, b, qrBit(bits, i));
    set(b, a, qrBit(bits, i));
  }
}

const QR_MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

// A run of 1:1:3:1:1 dark-light-dark-light-dark with four light modules on one side looks like a
// finder pattern. `history` holds the lengths of the last seven runs, the newest first.
function qrFinderLike(history) {
  const n = history[1];
  const core = n > 0 && history[2] === n && history[3] === n * 3 && history[4] === n && history[5] === n;
  return (core && history[0] >= n * 4 && history[6] >= n ? 1 : 0) + (core && history[6] >= n * 4 && history[0] >= n ? 1 : 0);
}

function qrPenalty(modules) {
  const size = modules.length;
  let result = 0;
  const line = (at) => {
    let color = false;
    let run = 0;
    const history = [0, 0, 0, 0, 0, 0, 0];
    const remember = (length) => {
      history.pop();
      history.unshift(history[0] === 0 ? length + size : length);   // the first run of a line begins at the light border
    };
    for (let i = 0; i < size; i += 1) {
      if (at(i) === color) {
        run += 1;
        if (run === 5) result += QR_PENALTY_RUN;
        else if (run > 5) result += 1;
      } else {
        remember(run);
        if (!color) result += qrFinderLike(history) * QR_PENALTY_FINDER;
        color = at(i);
        run = 1;
      }
    }
    // The end of the line: a dark run is closed, and the light border counts as a light run.
    if (color) { remember(run); run = 0; }
    remember(run + size);
    result += qrFinderLike(history) * QR_PENALTY_FINDER;
  };
  for (let y = 0; y < size; y += 1) line((x) => modules[y][x]);
  for (let x = 0; x < size; x += 1) line((y) => modules[y][x]);
  let dark = 0;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (modules[y][x]) dark += 1;
      if (x + 1 < size && y + 1 < size && modules[y][x] === modules[y][x + 1]
        && modules[y][x] === modules[y + 1][x] && modules[y][x] === modules[y + 1][x + 1]) result += QR_PENALTY_BLOCK;
    }
  }
  const total = size * size;
  result += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * QR_PENALTY_BALANCE;
  return result;
}

/**
 * The QR code of a text: { version, size, mask, modules }, where modules[y][x] is true for a dark
 * square, or null when the text is empty or too long for version 10 (213 bytes).
 * `mask` (0 to 7) fixes the mask; without it the one with the lowest penalty is chosen.
 */
export function qrCode(text, { mask = null } = {}) {
  const bytes = qrBytes(typeof text === "string" ? text : "");
  let version = 1;
  while (version <= QR_MAX_VERSION && bytes.length > qrCapacity(version)) version += 1;
  if (bytes.length === 0 || version > QR_MAX_VERSION) return null;

  // The data: the mode, the count, the bytes, the terminator, and padding to the version's capacity.
  const bits = [];
  const push = (value, length) => { for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1); };
  push(0x4, 4);
  push(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) push(byte, 8);
  const capacity = qrDataCodewords(version) * 8;
  push(0, Math.min(4, capacity - bits.length));
  push(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xEC; bits.length < capacity; pad ^= 0xEC ^ 0x11) push(pad, 8);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j];
    data.push(byte);
  }
  const codewords = qrInterleave(data, version);

  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Array(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x, y, dark) => { modules[y][x] = dark; fixed[y][x] = true; };

  // The fixed patterns: timing, the three finders with their separators, alignment, format, version.
  for (let i = 0; i < size; i += 1) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [centerX, centerY] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy += 1) {
      for (let dx = -4; dx <= 4; dx += 1) {
        const distance = Math.max(Math.abs(dx), Math.abs(dy));
        const x = centerX + dx;
        const y = centerY + dy;
        if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, distance !== 2 && distance !== 4);
      }
    }
  }
  const places = qrAlignment(version, size);
  const last = places.length - 1;
  places.forEach((centerX, i) => places.forEach((centerY, j) => {
    if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;   // a finder stands there
    for (let dy = -2; dy <= 2; dy += 1) {
      for (let dx = -2; dx <= 2; dx += 1) set(centerX + dx, centerY + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }));
  qrDrawFormat(set, size, 0);   // keeps the format's modules out of the data; the real bits follow the mask
  qrDrawVersion(set, size, version);

  // The codewords, in a zigzag of two-module columns from the bottom right, around the fixed patterns.
  let index = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;   // the vertical timing pattern has a column to itself
    for (let step = 0; step < size; step += 1) {
      for (let j = 0; j < 2; j += 1) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - step : step;
        if (!fixed[y][x] && index < codewords.length * 8) {
          modules[y][x] = qrBit(codewords[index >>> 3], 7 - (index & 7));
          index += 1;
        }
      }
    }
  }

  const flip = (which) => {
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        if (!fixed[y][x] && QR_MASKS[which](x, y)) modules[y][x] = !modules[y][x];
      }
    }
  };
  let chosen = Number.isInteger(mask) && mask >= 0 && mask <= 7 ? mask : -1;
  if (chosen === -1) {
    let least = Infinity;
    for (let candidate = 0; candidate < 8; candidate += 1) {
      flip(candidate);
      qrDrawFormat(set, size, candidate);
      const penalty = qrPenalty(modules);
      if (penalty < least) { chosen = candidate; least = penalty; }
      flip(candidate);   // flipping twice gives the unmasked grid back
    }
  }
  flip(chosen);
  qrDrawFormat(set, size, chosen);
  return { version, size, mask: chosen, modules: modules.map((row) => Object.freeze(row.slice())) };
}

/** A code's rows as text, one character a module: "1" dark, "0" light. For tests and for reading by eye. */
export function qrRows(code) {
  return code ? code.modules.map((row) => row.map((dark) => (dark ? "1" : "0")).join("")) : [];
}
