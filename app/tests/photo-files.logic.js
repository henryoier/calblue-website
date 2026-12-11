// A photo's bytes: what the gallery keeps of a JPEG and what it leaves out. Invented files, built
// here byte by byte. Shared by the browser page and the command line. Nothing is decoded or drawn.
export function photoFileLogicTests(files, t) {
  const text = (value) => [...value].map((character) => character.charCodeAt(0));
  const part = (marker, payload) => [0xff, marker, ((payload.length + 2) >> 8) & 0xff, (payload.length + 2) & 0xff, ...payload];
  const SOI = [0xff, 0xd8];
  const EOI = [0xff, 0xd9];
  const jfif = part(0xe0, [...text("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  const preview = part(0xe0, [...text("JFXX\0"), 0x10, ...text("INVENTED-PREVIEW")]);
  // Exif with two entries: the camera's make, and which way up the picture is. Big-endian unless asked.
  const exif = (orientation, { little = false, type = 3, count = 1, directory = 8 } = {}) => {
    const u16 = (value) => (little ? [value & 255, value >> 8] : [value >> 8, value & 255]);
    const u32 = (value) => (little ? [value & 255, (value >> 8) & 255, (value >> 16) & 255, value >>> 24]
      : [value >>> 24, (value >> 16) & 255, (value >> 8) & 255, value & 255]);
    return part(0xe1, [...text("Exif\0\0"), ...(little ? [0x49, 0x49] : [0x4d, 0x4d]), ...u16(42), ...u32(directory), ...u16(2),
      ...u16(0x010f), ...u16(2), ...u32(16), ...u32(38),
      ...u16(0x0112), ...u16(type), ...u32(count), ...u16(orientation), 0, 0,
      ...u32(0), ...text("INVENTED-CAMERA\0"), ...text("GPS 37.0000 N 122.0000 W INVENTED-PLACE")]);
  };
  const xmp = part(0xe1, text("http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>INVENTED-XMP</x:xmpmeta>"));
  const profile = part(0xe2, [...text("ICC_PROFILE\0"), 1, 1, ...text("INVENTED-PROFILE")]);
  const appended = part(0xe2, [...text("MPF\0"), ...text("INVENTED-LIST-OF-APPENDED-PICTURES")]);
  const iptc = part(0xed, text("Photoshop 3.0\0INVENTED-IPTC-CAPTION"));
  const maker = part(0xe7, text("INVENTED-MAKER-PART"));
  const adobe = part(0xee, [...text("Adobe"), 0, 100, 0, 0, 0, 0, 1]);
  const comment = part(0xfe, text("INVENTED-COMMENT"));
  const tables = part(0xdb, [0, ...Array(64).fill(1)]);
  const frame = (width, height, marker = 0xc0) => part(marker, [8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  const codes = part(0xc4, [0, ...Array(16).fill(0)]);
  const restart = part(0xdd, [0, 4]);
  const scan = part(0xda, [3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0]);
  const data = [0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0xff, 0x00, 0xff, 0x00, 0x78, 0xff, 0xd7, 0x9a];   // stuffed bytes and restart markers
  const after = text("INVENTED-VIDEO-APPENDED-AFTER-THE-PICTURE");
  const file = (...pieces) => Uint8Array.from(pieces.flat());
  const joined = (parts) => parts.reduce((all, piece) => all.concat([...piece]), []);
  const same = (left, right) => left.length === right.length && left.every((byte, index) => byte === right[index]);
  const holds = (bytes, needle) => String.fromCharCode(...bytes).includes(needle);
  const orientationPart = (value) => [0xff, 0xe1, 0x00, 0x22, ...text("Exif\0\0"), 0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, value, 0, 0,
    0, 0, 0, 0];

  t.testAsync("[photo files] a JPEG keeps its picture data byte for byte; what is beside the picture is left out, except which way up it is and its colours", async (a) => {
    const original = file(SOI, jfif, exif(6), xmp, profile, appended, iptc, maker, adobe, comment, tables, frame(4032, 3024), codes, restart, scan, data,
      codes, scan, data, EOI, after);
    const read = files.photoJpeg(original);
    const expected = [SOI, jfif, orientationPart(6), profile, adobe, tables, frame(4032, 3024), codes, restart, scan, data, codes, scan, data, EOI].flat();
    const cleaned = joined(read.parts);
    a.assert(same(cleaned, expected), "the kept bytes are exactly: the start, JFIF, which way up, the colour profile, Adobe's note, and the picture");
    a.equal(read.size, expected.length);
    a.equal(read.orientation, 6);
    a.equal(`${read.width}x${read.height}`, "3024x4032", "as it is shown: turned on its side");
    a.equal(read.dropped, original.length - expected.length, "how much shorter the cleaned file is");
    a.assert(read.dropped > 0, String(read.dropped));
    for (const gone of ["INVENTED-CAMERA", "GPS", "INVENTED-PLACE", "INVENTED-XMP", "MPF", "INVENTED-LIST", "INVENTED-IPTC", "INVENTED-MAKER", "INVENTED-COMMENT",
      "INVENTED-VIDEO"]) a.equal(holds(cleaned, gone), false, gone);
    for (const kept of ["JFIF", "ICC_PROFILE", "INVENTED-PROFILE", "Adobe"]) a.equal(holds(cleaned, kept), true, kept);
    // The picture data itself: both scans, with their stuffed bytes and restart markers, as they were.
    const picture = [scan, data, codes, scan, data, EOI].flat();
    a.assert(same(cleaned.slice(cleaned.length - picture.length), picture), "the cleaned file ends with the picture data");
    a.assert(same([...original].slice(original.length - after.length - picture.length, original.length - after.length), picture),
      "which is the original's, byte for byte");
    // Cleaning what was cleaned changes nothing.
    const again = files.photoJpeg(Uint8Array.from(cleaned));
    a.assert(same(joined(again.parts), cleaned), "a cleaned file is cleaned to itself");
    a.equal(again.dropped, 0);
    a.equal(again.orientation, 6);
  });

  t.testAsync("[photo files] which way up: read from either byte order, written back only when the picture is turned or mirrored", async (a) => {
    const picture = [tables, frame(4032, 3024), codes, scan, data, EOI];
    for (const [orientation, shown] of [[1, "4032x3024"], [2, "4032x3024"], [3, "4032x3024"], [4, "4032x3024"], [5, "3024x4032"], [6, "3024x4032"],
      [7, "3024x4032"], [8, "3024x4032"]]) {
      for (const little of [false, true]) {
        const read = files.photoJpeg(file(SOI, jfif, exif(orientation, { little }), ...picture));
        a.equal(read.orientation, orientation, `${orientation} ${little ? "little" : "big"}-endian`);
        a.equal(`${read.width}x${read.height}`, shown, String(orientation));
        const cleaned = joined(read.parts);
        a.assert(same(cleaned, [SOI, jfif, ...(orientation === 1 ? [] : [orientationPart(orientation)]), ...picture].flat()), `kept for ${orientation}`);
      }
    }
    // No Exif at all, or Exif that does not say, or says it wrongly: the picture is taken as it is.
    a.equal(files.photoJpeg(file(SOI, jfif, ...picture)).orientation, 1);
    for (const odd of [exif(9), exif(0), exif(6, { type: 4 }), exif(6, { count: 2 }), exif(6, { directory: 4 }), exif(6, { directory: 9000 }),
      part(0xe1, [...text("Exif\0\0"), 0x4d, 0x4d]), part(0xe1, [...text("Exif\0\0"), 0x41, 0x41, 0, 42, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0]),
      part(0xe1, [...text("Exif\0\0"), 0x4d, 0x4d, 0, 43, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0])]) {
      const read = files.photoJpeg(file(SOI, odd, ...picture));
      a.equal(read.orientation, 1, JSON.stringify(odd.slice(10, 24)));
      a.assert(same(joined(read.parts), [SOI, ...picture].flat()));
    }
    // Without a JFIF part, which way up stands first. Of two Exif parts the first one counts.
    a.assert(same(joined(files.photoJpeg(file(SOI, exif(8), profile, ...picture)).parts), [SOI, orientationPart(8), profile, ...picture].flat()));
    a.equal(files.photoJpeg(file(SOI, exif(3), exif(6), ...picture)).orientation, 3);
  });

  t.testAsync("[photo files] a preview, a second JFIF kind and fill bytes; a progressive picture; nothing after the picture", async (a) => {
    const picture = [tables, frame(1600, 1200, 0xc2), codes, scan, data, codes, scan, data, EOI];
    const read = files.photoJpeg(file(SOI, jfif, preview, [0xff, 0xff], comment, ...picture));
    a.assert(same(joined(read.parts), [SOI, jfif, ...picture].flat()), "the preview and the comment are left out; fill bytes before a marker are read over");
    a.equal(`${read.width}x${read.height}`, "1600x1200");
    a.equal(read.dropped, preview.length + comment.length + 2);
    const bare = files.photoJpeg(file(SOI, ...picture));
    a.equal(bare.dropped, 0);
    a.equal(bare.size, [SOI, ...picture].flat().length);
    a.equal(bare.parts.length, 2 + 3, "the start, three kept parts, and the picture data");
    // Every kind of frame a camera writes is read for its size.
    for (const marker of [0xc0, 0xc1, 0xc2, 0xc3, 0xc9, 0xca]) {
      a.equal(files.photoJpeg(file(SOI, tables, frame(640, 480, marker), codes, scan, data, EOI)).width, 640, marker.toString(16));
    }
  });

  t.testAsync("[photo files] what is not a whole JPEG is not taken for one", async (a) => {
    const good = [SOI, jfif, tables, frame(800, 600), codes, scan, data, EOI];
    a.equal(files.photoJpeg(file(...good)).width, 800);
    const cut = (count) => Uint8Array.from(good.flat().slice(0, good.flat().length - count));
    for (const [label, bytes] of [
      ["no bytes", new Uint8Array(0)], ["a PNG", file([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], text("INVENTED"))],
      ["text", file(text("INVENTED TEXT, NOT A PICTURE"))], ["only the start", file(SOI)], ["the start and the end", file(SOI, EOI)],
      ["cut off before its end", cut(2)], ["cut off in the picture data", cut(6)], ["cut off in a part", cut(good.flat().length - 30)],
      ["no picture data", file(SOI, jfif, tables, frame(800, 600), codes, EOI)], ["no frame", file(SOI, jfif, tables, codes, scan, data, EOI)],
      ["two frames", file(SOI, tables, frame(800, 600), frame(800, 600), codes, scan, data, EOI)],
      ["a frame without a width", file(SOI, tables, frame(0, 600), codes, scan, data, EOI)],
      ["a frame without a height", file(SOI, tables, frame(800, 0), codes, scan, data, EOI)],
      ["a part shorter than its own length field", file(SOI, [0xff, 0xdb, 0, 1], frame(800, 600), codes, scan, data, EOI)],
      ["a part longer than the file", file(SOI, [0xff, 0xdb, 0xff, 0xff, 1, 2, 3])],
      ["a second start", file(SOI, SOI, tables, frame(800, 600), codes, scan, data, EOI)],
      ["bytes that are no marker", file(SOI, [0x12, 0x34], tables, frame(800, 600), codes, scan, data, EOI)],
      ["a second start in the picture data", file(SOI, tables, frame(800, 600), codes, scan, data, SOI, EOI)],
    ]) a.equal(files.photoJpeg(bytes), null, label);
    for (const other of [null, undefined, "", [0xff, 0xd8, 0xff, 0xd9], good.flat(), { length: 4 }, 7]) a.equal(files.photoJpeg(other), null, JSON.stringify(other)?.slice(0, 30));
  });

  t.testAsync("[photo files] the small copy's size, and a size as a person reads it", async (a) => {
    const small = (width, height) => { const size = files.photoSmallSize(width, height); return size && `${size.width}x${size.height}`; };
    a.equal(small(4032, 3024), "1200x900");
    a.equal(small(3024, 4032), "900x1200");
    a.equal(small(8064, 6048), "1200x900", "a 48-megapixel picture");
    a.equal(small(1200, 800), "1200x800", "a picture that is small already keeps its size");
    a.equal(small(800, 600), "800x600", "a picture is never made larger");
    a.equal(small(10000, 10), "1200x1");
    a.equal(small(1, 1), "1x1");
    for (const [width, height] of [[0, 10], [10, 0], [-1, 5], [NaN, 5], ["800", 600], [Infinity, 5], [undefined, undefined]]) a.equal(small(width, height), null);
    a.equal([640, 1023, 1024, 831488, 1048576, 4613734, 10485760, 41943040].map(files.photoSizeText).join("|"),
      "640 bytes|1023 bytes|1 KB|812 KB|1.0 MB|4.4 MB|10 MB|40 MB");
    for (const bad of [-1, NaN, "5", null, undefined]) a.equal(files.photoSizeText(bad), "", String(bad));
    a.equal([files.PHOTO_LIMITS.full, files.PHOTO_LIMITS.thumb, files.PHOTO_LIMITS.side].join("|"), "41943040|2097152|1200", "the limits are the database's");
  });
}
