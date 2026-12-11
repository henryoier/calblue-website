"""The importer of gallery photos (scripts/import_gallery_photos.py), without a network.

A JPEG's bytes are held to the same invented files, built byte by byte, that
app/tests/photo-files.logic.js holds the browser's reader to: the two must keep the same bytes.
Drive, the database and the bucket are stand-ins here. The importer against a real database, a
real S3-compatible store and a stand-in for Drive over HTTP is the end-to-end run's part.
"""

import base64
import hashlib
import io
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
from unittest import mock
import urllib.parse

from scripts import import_gallery_photos as importer

try:
    from PIL import Image
except Exception:  # noqa: BLE001
    Image = None

ROOT = Path(__file__).resolve().parents[1]
TOKEN = "invented-importer-token-for-tests-only-0002"
DRIVE_KEY = "INVENTED-DRIVE-KEY-0002"


# ---- Invented JPEG files, as app/tests/photo-files.logic.js builds them -------------------------

def text(value):
    return value.encode("latin-1")


def part(marker, payload):
    payload = bytes(payload)
    return bytes([0xFF, marker]) + (len(payload) + 2).to_bytes(2, "big") + payload


SOI, EOI = b"\xff\xd8", b"\xff\xd9"
JFIF = part(0xE0, text("JFIF\0") + bytes([1, 1, 0, 0, 1, 0, 1, 0, 0]))
PREVIEW = part(0xE0, text("JFXX\0") + bytes([0x10]) + text("INVENTED-PREVIEW"))
XMP = part(0xE1, text("http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>INVENTED-XMP</x:xmpmeta>"))
PROFILE = part(0xE2, text("ICC_PROFILE\0") + bytes([1, 1]) + text("INVENTED-PROFILE"))
APPENDED = part(0xE2, text("MPF\0") + text("INVENTED-LIST-OF-APPENDED-PICTURES"))
IPTC = part(0xED, text("Photoshop 3.0\0INVENTED-IPTC-CAPTION"))
MAKER = part(0xE7, text("INVENTED-MAKER-PART"))
ADOBE = part(0xEE, text("Adobe") + bytes([0, 100, 0, 0, 0, 0, 1]))
COMMENT = part(0xFE, text("INVENTED-COMMENT"))
TABLES = part(0xDB, bytes([0] + [1] * 64))
CODES = part(0xC4, bytes([0] + [0] * 16))
RESTART = part(0xDD, bytes([0, 4]))
SCAN = part(0xDA, bytes([3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0]))
DATA = bytes([0x12, 0xFF, 0x00, 0x34, 0xFF, 0xD0, 0x56, 0xFF, 0x00, 0xFF, 0x00, 0x78, 0xFF, 0xD7, 0x9A])   # stuffed bytes and restart markers
AFTER = text("INVENTED-VIDEO-APPENDED-AFTER-THE-PICTURE")


def exif(orientation, little=False, kind=3, count=1, directory=8):
    """Exif with two entries: the camera's make, and which way up the picture is."""
    order = "little" if little else "big"

    def u16(value):
        return value.to_bytes(2, order)

    def u32(value):
        return value.to_bytes(4, order)

    return part(0xE1, text("Exif\0\0") + (b"II" if little else b"MM") + u16(42) + u32(directory) + u16(2)
                + u16(0x010F) + u16(2) + u32(16) + u32(38)
                + u16(0x0112) + u16(kind) + u32(count) + u16(orientation) + bytes([0, 0])
                + u32(0) + text("INVENTED-CAMERA\0") + text("GPS 37.0000 N 122.0000 W INVENTED-PLACE"))


def frame(width, height, marker=0xC0):
    return part(marker, bytes([8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]))


def orientation_part(value):
    return bytes([0xFF, 0xE1, 0x00, 0x22]) + text("Exif\0\0") + bytes([0x4D, 0x4D, 0x00, 0x2A, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, value, 0, 0,
                                                                         0, 0, 0, 0])


def file(*pieces):
    return b"".join(bytes(piece) for piece in pieces)


class JpegBytesTest(unittest.TestCase):
    def test_a_jpeg_keeps_its_picture_data_byte_for_byte(self):
        original = file(SOI, JFIF, exif(6), XMP, PROFILE, APPENDED, IPTC, MAKER, ADOBE, COMMENT, TABLES, frame(4032, 3024), CODES, RESTART, SCAN, DATA,
                        CODES, SCAN, DATA, EOI, AFTER)
        read = importer.jpeg_clean(original)
        expected = file(SOI, JFIF, orientation_part(6), PROFILE, ADOBE, TABLES, frame(4032, 3024), CODES, RESTART, SCAN, DATA, CODES, SCAN, DATA, EOI)
        self.assertEqual(read["bytes"], expected, "the start, JFIF, which way up, the colour profile, Adobe's note, and the picture")
        self.assertEqual(read["orientation"], 6)
        self.assertEqual((read["width"], read["height"]), (3024, 4032), "as it is shown: turned on its side")
        self.assertEqual(read["dropped"], len(original) - len(expected))
        self.assertGreater(read["dropped"], 0)
        for gone in (b"INVENTED-CAMERA", b"GPS", b"INVENTED-PLACE", b"INVENTED-XMP", b"MPF", b"INVENTED-LIST", b"INVENTED-IPTC", b"INVENTED-MAKER",
                     b"INVENTED-COMMENT", b"INVENTED-VIDEO"):
            self.assertNotIn(gone, read["bytes"], gone)
        for kept in (b"JFIF", b"ICC_PROFILE", b"INVENTED-PROFILE", b"Adobe"):
            self.assertIn(kept, read["bytes"], kept)
        # The picture data itself: both scans, with their stuffed bytes and restart markers, as they were.
        picture = file(SCAN, DATA, CODES, SCAN, DATA, EOI)
        self.assertTrue(read["bytes"].endswith(picture))
        self.assertEqual(original[len(original) - len(AFTER) - len(picture):len(original) - len(AFTER)], picture, "which is the original's, byte for byte")
        # Cleaning what was cleaned changes nothing.
        again = importer.jpeg_clean(read["bytes"])
        self.assertEqual(again["bytes"], read["bytes"])
        self.assertEqual((again["dropped"], again["orientation"]), (0, 6))
        self.assertEqual(importer.jpeg_clean(bytearray(original))["bytes"], expected, "a bytearray is read as bytes are")

    def test_which_way_up_is_read_from_either_byte_order_and_written_back_only_when_turned(self):
        picture = [TABLES, frame(4032, 3024), CODES, SCAN, DATA, EOI]
        for orientation, shown in ((1, (4032, 3024)), (2, (4032, 3024)), (3, (4032, 3024)), (4, (4032, 3024)), (5, (3024, 4032)), (6, (3024, 4032)),
                                   (7, (3024, 4032)), (8, (3024, 4032))):
            for little in (False, True):
                with self.subTest(orientation=orientation, little=little):
                    read = importer.jpeg_clean(file(SOI, JFIF, exif(orientation, little=little), *picture))
                    self.assertEqual(read["orientation"], orientation)
                    self.assertEqual((read["width"], read["height"]), shown)
                    self.assertEqual(read["bytes"], file(SOI, JFIF, *([] if orientation == 1 else [orientation_part(orientation)]), *picture))
        # No Exif at all, or Exif that does not say, or says it wrongly: the picture is taken as it is.
        self.assertEqual(importer.jpeg_clean(file(SOI, JFIF, *picture))["orientation"], 1)
        for odd in (exif(9), exif(0), exif(6, kind=4), exif(6, count=2), exif(6, directory=4), exif(6, directory=9000),
                    part(0xE1, text("Exif\0\0") + bytes([0x4D, 0x4D])), part(0xE1, text("Exif\0\0") + bytes([0x41, 0x41, 0, 42, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0])),
                    part(0xE1, text("Exif\0\0") + bytes([0x4D, 0x4D, 0, 43, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0]))):
            with self.subTest(odd=odd[10:24]):
                read = importer.jpeg_clean(file(SOI, odd, *picture))
                self.assertEqual(read["orientation"], 1)
                self.assertEqual(read["bytes"], file(SOI, *picture))
        # Without a JFIF part, which way up stands first. Of two Exif parts the first one counts.
        self.assertEqual(importer.jpeg_clean(file(SOI, exif(8), PROFILE, *picture))["bytes"], file(SOI, orientation_part(8), PROFILE, *picture))
        self.assertEqual(importer.jpeg_clean(file(SOI, exif(3), exif(6), *picture))["orientation"], 3)

    def test_a_preview_fill_bytes_a_progressive_picture_and_nothing_after_the_picture(self):
        picture = [TABLES, frame(1600, 1200, 0xC2), CODES, SCAN, DATA, CODES, SCAN, DATA, EOI]
        read = importer.jpeg_clean(file(SOI, JFIF, PREVIEW, b"\xff\xff", COMMENT, *picture))
        self.assertEqual(read["bytes"], file(SOI, JFIF, *picture), "the preview and the comment are left out; fill bytes before a marker are read over")
        self.assertEqual((read["width"], read["height"]), (1600, 1200))
        self.assertEqual(read["dropped"], len(PREVIEW) + len(COMMENT) + 2)
        bare = importer.jpeg_clean(file(SOI, *picture))
        self.assertEqual(bare["dropped"], 0)
        self.assertEqual(len(bare["bytes"]), len(file(SOI, *picture)))
        # Every kind of frame a camera writes is read for its size.
        for marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC9, 0xCA):
            self.assertEqual(importer.jpeg_clean(file(SOI, TABLES, frame(640, 480, marker), CODES, SCAN, DATA, EOI))["width"], 640, hex(marker))

    def test_what_is_not_a_whole_jpeg_is_not_taken_for_one(self):
        good = file(SOI, JFIF, TABLES, frame(800, 600), CODES, SCAN, DATA, EOI)
        self.assertEqual(importer.jpeg_clean(good)["width"], 800)
        for label, data in (
            ("no bytes", b""), ("a PNG", bytes([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) + text("INVENTED")),
            ("text", text("INVENTED TEXT, NOT A PICTURE")), ("only the start", SOI), ("the start and the end", SOI + EOI),
            ("cut off before its end", good[:-2]), ("cut off in the picture data", good[:-6]), ("cut off in a part", good[:30]),
            ("no picture data", file(SOI, JFIF, TABLES, frame(800, 600), CODES, EOI)), ("no frame", file(SOI, JFIF, TABLES, CODES, SCAN, DATA, EOI)),
            ("two frames", file(SOI, TABLES, frame(800, 600), frame(800, 600), CODES, SCAN, DATA, EOI)),
            ("a frame without a width", file(SOI, TABLES, frame(0, 600), CODES, SCAN, DATA, EOI)),
            ("a frame without a height", file(SOI, TABLES, frame(800, 0), CODES, SCAN, DATA, EOI)),
            ("a part shorter than its own length field", file(SOI, b"\xff\xdb\x00\x01", frame(800, 600), CODES, SCAN, DATA, EOI)),
            ("a part longer than the file", file(SOI, b"\xff\xdb\xff\xff\x01\x02\x03")),
            ("a second start", file(SOI, SOI, TABLES, frame(800, 600), CODES, SCAN, DATA, EOI)),
            ("bytes that are no marker", file(SOI, b"\x12\x34", TABLES, frame(800, 600), CODES, SCAN, DATA, EOI)),
            ("a second start in the picture data", file(SOI, TABLES, frame(800, 600), CODES, SCAN, DATA, SOI, EOI)),
        ):
            self.assertIsNone(importer.jpeg_clean(data), label)
        for other in (None, "", [0xFF, 0xD8, 0xFF, 0xD9], list(good), {"length": 4}, 7):
            self.assertIsNone(importer.jpeg_clean(other), repr(other)[:30])

    def test_the_small_copys_size_is_the_browsers(self):
        for size, small in (((4032, 3024), (1200, 900)), ((3024, 4032), (900, 1200)), ((8064, 6048), (1200, 900)), ((1200, 800), (1200, 800)),
                            ((800, 600), (800, 600)), ((10000, 10), (1200, 1)), ((1, 1), (1, 1)),
                            ((2400, 5), (1200, 3)), ((2400, 3), (1200, 2)), ((2400, 1), (1200, 1))):   # a half goes up, as the browser rounds
            self.assertEqual(importer.small_size(*size), small, size)
        for width, height in ((0, 10), (10, 0), (-1, 5), (float("nan"), 5), ("800", 600), (float("inf"), 5), (None, None)):
            self.assertIsNone(importer.small_size(width, height), (width, height))
        # The limits are the browser's, which are the database's.
        limits = re.search(r"export const PHOTO_LIMITS = Object\.freeze\(\{ full: (\d+), thumb: (\d+), side: (\d+), pixels: \d+, quality: 0\.(\d+), converted: 0\.(\d+) \}\);",
                           (ROOT / "app/js/photo-files.js").read_text(encoding="utf-8"))
        self.assertEqual([int(value) for value in limits.groups()],
                         [importer.LIMITS["full"], importer.LIMITS["thumb"], importer.LIMITS["side"], importer.LIMITS["quality"], importer.LIMITS["converted"]])


class NamesTest(unittest.TestCase):
    def test_files_are_taken_in_the_order_people_read_their_names(self):
        names = ["IMG_10.jpg", "img_2.JPG", "IMG_1.jpg", "b.jpg", "A.jpg", "IMG_2b.jpg", "10.jpg", "9.jpg", "", "IMG_02.jpg"]
        self.assertEqual(sorted(names, key=importer.name_order),
                         ["", "9.jpg", "10.jpg", "A.jpg", "b.jpg", "IMG_1.jpg", "img_2.JPG", "IMG_02.jpg", "IMG_2b.jpg", "IMG_10.jpg"])

    def test_a_name_is_shown_as_one_short_line(self):
        self.assertEqual(importer.shown_name("  IMG_0004.MOV \n"), "IMG_0004.MOV")
        self.assertEqual(importer.shown_name("a\tb\x00c\x7fd\x85e"), "a b c d e")
        self.assertEqual(len(importer.shown_name("n" * 500)), 200)
        for nothing in ("", "   ", "\n\t", None, 7):
            self.assertEqual(importer.shown_name(nothing), "(no name)")
        # What the database takes for a note's name: one to 200 characters, no control character.
        for name in ("a\tb", "n" * 500, "", "x" * 199 + " y"):
            shown = importer.shown_name(name)
            self.assertTrue(1 <= len(shown) <= 200 and not re.search(r"[\x00-\x1f\x7f]", shown), repr(shown))

    def test_what_looks_like_a_photo(self):
        for item in ({"mime": "image/jpeg", "name": "x"}, {"mime": "image/heic", "name": "x"}, {"mime": "application/octet-stream", "name": "IMG_1.HEIC"},
                     {"mime": "", "name": "a.jpeg"}, {"mime": None, "name": "a.webp"}):
            self.assertTrue(importer.looks_like_photo(item), item)
        for item in ({"mime": "video/quicktime", "name": "IMG_4.MOV"}, {"mime": "application/pdf", "name": "plan.pdf"}, {"mime": importer.FOLDER, "name": "Raw"},
                     {"mime": "", "name": ""}, {"mime": "text/plain", "name": "notes.txt"}):
            self.assertFalse(importer.looks_like_photo(item), item)


# ---- Stand-ins --------------------------------------------------------------------------------

# An invented RSA key for these tests: two primes that were drawn for them. It signs nothing outside these tests, and no
# key file is kept in the repository: the tests build one from the primes.
KEY_P = int(
    "d692626f98fa445d392882a26c863218b9ebc2c7809a3641dfb251845517ef0a"
    "94a1c06abc6162e8dd2dee171db3044e2dcfb911277c7be67e1d6f53643fa9d0"
    "b02dc5d38542c99459a72fb5cc309feeff28d856d1a54de865bc81cdc69b3bed"
    "c6b2a87e34bf366fb99a8843c4ce2f98834183035ae4e4e4e8c08dece2de90f1", 16)
KEY_Q = int(
    "f544c3d665fc7984def6b1c8718a8c20cf8f34b9b8fa5d7c2aa5e4d5556da47a"
    "b5e6fe01af893e6df451e8044be9c72cc8cc9a48d1d92688fb3e9eecb048e0bb"
    "1df9500643491a9db7efde7b3d0e1d718059f9a4cfc9f69ffc0be33f623ca34c"
    "b7c57698d3826fe00e05244c0cbb210352b42fda39ec100ba7b8bcb0b157d699", 16)
KEY_N, KEY_E = KEY_P * KEY_Q, 65537
KEY_D = pow(KEY_E, -1, (KEY_P - 1) * (KEY_Q - 1))


def der(tag, content):
    size = len(content)
    return bytes([tag]) + (bytes([size]) if size < 128 else bytes([0x80 | len(size.to_bytes((size.bit_length() + 7) // 8, "big"))]) + size.to_bytes((size.bit_length() + 7) // 8, "big")) + content


def der_number(value):
    return der(0x02, value.to_bytes(value.bit_length() // 8 + 1, "big"))


def key_pkcs1():
    return der(0x30, b"".join(der_number(value) for value in (0, KEY_N, KEY_E, KEY_D, KEY_P, KEY_Q, KEY_D % (KEY_P - 1), KEY_D % (KEY_Q - 1), pow(KEY_Q, -1, KEY_P))))


def key_pkcs8(inner=None, kind=bytes.fromhex("2a864886f70d010101")):
    return der(0x30, der_number(0) + der(0x30, der(0x06, kind) + der(0x05, b"")) + der(0x04, key_pkcs1() if inner is None else inner))


def pem(data, label="PRIVATE KEY"):
    text = base64.b64encode(data).decode("ascii")
    return f"-----BEGIN {label}-----\n" + "\n".join(text[at:at + 64] for at in range(0, len(text), 64)) + f"\n-----END {label}-----\n"


ACCOUNT_EMAIL = "calblue-invented@invented-project.iam.gserviceaccount.com"


def account_file(**changes):
    details = {"type": "service_account", "project_id": "invented-project", "private_key_id": "0" * 40, "private_key": pem(key_pkcs8()),
               "client_email": ACCOUNT_EMAIL, "client_id": "100000000000000000000", "token_uri": "https://oauth2.googleapis.com/token", **changes}
    return json.dumps({name: value for name, value in details.items() if value is not None})


def unpadded(text):
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def verified(statement):
    """The claims of a signed statement, when its signature is this key's (checked with the public half alone)."""
    head, claims, signature = statement.split(".")
    digest = hashlib.sha256(f"{head}.{claims}".encode("ascii")).digest()
    opened = pow(int.from_bytes(unpadded(signature), "big"), KEY_E, KEY_N).to_bytes(256, "big")
    assert opened == b"\x00\x01" + b"\xff" * 202 + b"\x00" + bytes.fromhex("3031300d060960864801650304020105000420") + digest, "the signature is not this key's"
    assert json.loads(unpadded(head)) == {"alg": "RS256", "typ": "JWT"}
    return json.loads(unpadded(claims))


class Steps(list):
    """One answer after another, each (status, body); the last one is given again."""


class Wire:
    """Requests, answered from a list of (method, pattern in the address, status, body). Every request is kept."""

    def __init__(self, answers):
        self.answers, self.asked = list(answers), []

    def __call__(self, method, url, headers=None, body=None, timeout=60, most=None):
        self.asked.append({"method": method, "url": url, "headers": dict(headers or {}), "body": body, "most": most})
        for index, (wanted, pattern, status, answer) in enumerate(self.answers):
            if wanted == method and re.search(pattern, url):
                if isinstance(answer, Steps):
                    status, answer = answer.pop(0) if len(answer) > 1 else answer[0]
                return status, answer if isinstance(answer, bytes) else json.dumps(answer).encode("utf-8")
        return 404, b"{}"


def no_sleep(seconds):
    pass


class DriveTest(unittest.TestCase):
    FOLDER = "FOLDER_invented_0001"

    def drive(self, answers):
        wire = Wire(answers)
        return importer.Drive(DRIVE_KEY, "https://drive.invalid/v3", wire, no_sleep), wire

    def test_a_folders_entries_are_listed_page_by_page_with_the_key_and_the_resource_key(self):
        first = {"nextPageToken": "PAGE2", "files": [
            {"id": "FILE_aaaaaaaaaa01", "name": "IMG_2.jpg", "mimeType": "image/jpeg", "size": "4567890"},
            {"id": "FILE_bbbbbbbbbb02", "name": "Raw", "mimeType": importer.FOLDER},
            {"id": "short", "name": "bad id.jpg", "mimeType": "image/jpeg", "size": "10"},
            {"id": "FILE/with/slashes", "name": "bad id 2.jpg", "mimeType": "image/jpeg", "size": "10"},
            "not an entry"]}
        second = {"files": [{"id": "FILE_cccccccccc03", "name": "IMG_1.heic", "mimeType": "image/heic", "size": 98765, "resourceKey": "0-KEY_file"},
                            {"id": "FILE_dddddddddd04", "mimeType": "video/quicktime", "size": "-5", "resourceKey": "bad key!"}]}
        drive, wire = self.drive([("GET", r"/files/FOLDER_invented_0001\?", 200, {"id": self.FOLDER, "mimeType": importer.FOLDER}),
                                  ("GET", r"/files\?.*pageToken=PAGE2", 200, second), ("GET", r"/files\?", 200, first)])
        found = drive.files(self.FOLDER, "0-KEY_folder")
        self.assertEqual(found, [
            {"id": "FILE_aaaaaaaaaa01", "name": "IMG_2.jpg", "mime": "image/jpeg", "size": 4567890, "resource_key": None},
            {"id": "FILE_bbbbbbbbbb02", "name": "Raw", "mime": importer.FOLDER, "size": None, "resource_key": None},
            {"id": "FILE_cccccccccc03", "name": "IMG_1.heic", "mime": "image/heic", "size": 98765, "resource_key": "0-KEY_file"},
            {"id": "FILE_dddddddddd04", "name": "", "mime": "video/quicktime", "size": None, "resource_key": None}])
        self.assertEqual(len(wire.asked), 3)
        for asked in wire.asked:
            query = urllib.parse.parse_qs(urllib.parse.urlsplit(asked["url"]).query)
            self.assertEqual(query["key"], [DRIVE_KEY])
            self.assertEqual(asked["headers"].get("X-Goog-Drive-Resource-Keys"), f"{self.FOLDER}/0-KEY_folder")
            self.assertEqual(asked["method"], "GET")
        listing = urllib.parse.parse_qs(urllib.parse.urlsplit(wire.asked[1]["url"]).query)
        self.assertEqual(listing["q"], [f"'{self.FOLDER}' in parents and trashed = false"])
        self.assertEqual(listing["fields"], ["nextPageToken,files(id,name,mimeType,size,resourceKey)"])
        self.assertEqual(listing["pageSize"], ["1000"])
        self.assertNotIn("pageToken", listing)
        self.assertEqual(urllib.parse.parse_qs(urllib.parse.urlsplit(wire.asked[2]["url"]).query)["pageToken"], ["PAGE2"])
        # Without a resource key no such header is sent.
        drive, wire = self.drive([("GET", r"/files/FOLDER_invented_0001\?", 200, {"mimeType": importer.FOLDER}), ("GET", r"/files\?", 200, {"files": []})])
        self.assertEqual(drive.files(self.FOLDER), [])
        self.assertTrue(all("X-Goog-Drive-Resource-Keys" not in asked["headers"] for asked in wire.asked))

    def test_a_folder_that_cannot_be_read_says_why(self):
        folder = {"mimeType": importer.FOLDER}
        for answers, problem in (
            ([("GET", r"/files/FOLDER", 404, {"error": {"code": 404}})], "folder_not_shared"),
            ([("GET", r"/files/FOLDER", 400, {"error": {"message": "API key not valid"}})], "drive_refused"),
            ([("GET", r"/files/FOLDER", 403, {"error": {"message": "accessNotConfigured"}})], "drive_refused"),
            ([("GET", r"/files/FOLDER", 429, {})], "drive_refused"),
            ([("GET", r"/files/FOLDER", 0, b"")], "drive_unreachable"),
            ([("GET", r"/files/FOLDER", 500, b"")], "drive_unreachable"),
            ([("GET", r"/files/FOLDER", 200, b"not json")], "drive_unreachable"),
            ([("GET", r"/files/FOLDER", 200, {"mimeType": "image/jpeg"})], "not_a_folder"),
            ([("GET", r"/files/FOLDER", 200, folder), ("GET", r"/files\?", 403, {})], "drive_refused"),
            ([("GET", r"/files/FOLDER", 200, folder), ("GET", r"/files\?", 503, b"")], "drive_unreachable"),
            ([("GET", r"/files/FOLDER", 200, folder), ("GET", r"/files\?", 200, {"files": "none"})], "drive_unreachable"),
        ):
            with self.subTest(problem=problem, answers=str(answers)[:60]):
                drive, _ = self.drive(answers)
                with self.assertRaises(importer.Problem) as raised:
                    drive.files(self.FOLDER)
                self.assertEqual(raised.exception.code, problem)

    def test_a_busy_drive_is_asked_again_twice_at_most(self):
        drive, wire = self.drive([("GET", r"/files/FOLDER", 200, {"mimeType": importer.FOLDER}),
                                  ("GET", r"/files\?", 0, Steps([(503, b""), (0, b""), (200, json.dumps({"files": []}).encode())]))])
        self.assertEqual(drive.files(self.FOLDER), [])
        self.assertEqual(len(wire.asked), 4)
        drive, wire = self.drive([("GET", r"/files/FOLDER", 0, Steps([(503, b""), (503, b""), (503, b""), (200, b"{}")]))])
        with self.assertRaises(importer.Problem):
            drive.files(self.FOLDER)
        self.assertEqual(len(wire.asked), 3, "three tries, and no more")

    def test_a_folder_gives_at_most_five_thousand_entries(self):
        pages = Steps((200, json.dumps({"nextPageToken": f"P{page}", "files": [{"id": f"FILE_{page:04d}_{index:05d}", "name": "x.jpg", "mimeType": "image/jpeg"}
                                                                                  for index in range(1000)]}).encode()) for page in range(8))
        drive, wire = self.drive([("GET", r"/files/FOLDER", 200, {"mimeType": importer.FOLDER}), ("GET", r"/files\?", 0, pages)])
        self.assertEqual(len(drive.files(self.FOLDER)), 5000)
        self.assertEqual(len(wire.asked), 6)

    def test_a_file_is_read_up_to_a_size_and_with_its_own_resource_key(self):
        drive, wire = self.drive([("GET", r"/files/FILE_aaaaaaaaaa01\?", 200, b"x" * 100), ("GET", r"/files/FILE_bbbbbbbbbb02\?", 200, b"x" * 101),
                                  ("GET", r"/files/FILE_cccccccccc03\?", 404, b""), ("GET", r"/files/FILE_dddddddddd04\?", 200, b"")])
        self.assertEqual(drive.download({"id": "FILE_aaaaaaaaaa01", "resource_key": "0-KEY_file"}, 100), b"x" * 100)
        self.assertEqual(wire.asked[0]["most"], 100)
        self.assertEqual(wire.asked[0]["headers"]["X-Goog-Drive-Resource-Keys"], "FILE_aaaaaaaaaa01/0-KEY_file")
        self.assertEqual(urllib.parse.parse_qs(urllib.parse.urlsplit(wire.asked[0]["url"]).query), {"alt": ["media"], "supportsAllDrives": ["true"], "key": [DRIVE_KEY]})
        self.assertIsNone(drive.download({"id": "FILE_bbbbbbbbbb02", "resource_key": None}, 100), "longer than it may be")
        self.assertNotIn("X-Goog-Drive-Resource-Keys", wire.asked[1]["headers"])
        self.assertIsNone(drive.download({"id": "FILE_cccccccccc03"}, 100), "not there")
        self.assertIsNone(drive.download({"id": "FILE_dddddddddd04"}, 100), "empty")


    def test_a_file_that_is_not_handed_over_for_a_passing_reason_is_told_apart_from_one_that_cannot_be_read(self):
        item = lambda size=None: {"id": "FILE_aaaaaaaaaa01", "resource_key": None, "size": size}
        refusal = lambda reason, domain="usageLimits": {"error": {"code": 403, "message": "invented", "errors": [{"domain": domain, "reason": reason}]}}
        for status, body, busy in (
                (0, b"", True), (408, b"", True), (429, b"", True), (500, b"", True), (502, b"", True), (503, b"", True), (504, b"", True),
                (403, refusal("userRateLimitExceeded"), True), (403, refusal("rateLimitExceeded"), True), (403, refusal("downloadQuotaExceeded"), True),
                (403, refusal("dailyLimitExceeded"), True), (403, b"<html>Our systems have detected unusual traffic</html>", True), (403, b"", True),
                (403, refusal("cannotDownloadFile", "global"), False), (403, refusal("insufficientFilePermissions", "global"), False),
                # The API not being switched on is no passing reason, though its domain is named after limits.
                (403, refusal("accessNotConfigured"), False),
                (404, b"", False), (400, b"", False), (401, b"", False), (410, b"", False)):
            drive, wire = self.drive([("GET", r"/files/FILE_aaaaaaaaaa01\?", status, body)])
            if busy:
                with self.assertRaises(importer.Busy, msg=f"{status} {body!r:.60}") as raised:
                    drive.download(item(), 100)
                self.assertEqual(raised.exception.status, status)
            else:
                self.assertIsNone(drive.download(item(), 100), f"{status} {body!r:.60}")
            self.assertEqual(len(wire.asked), 1, "a download asks once: the import decides about asking again")
        # An answer that broke off: fewer bytes than Drive says the file has. It is not taken for the file.
        drive, _ = self.drive([("GET", r"/files/FILE_aaaaaaaaaa01\?", 200, b"x" * 60)])
        with self.assertRaises(importer.Busy) as raised:
            drive.download(item(100), 100)
        self.assertEqual(raised.exception.status, 0)
        self.assertEqual(drive.download(item(60), 100), b"x" * 60)
        self.assertEqual(drive.download(item(), 100), b"x" * 60, "a file whose size Drive did not say")
        self.assertIs(drive.closed, False)

    def test_a_refusal_that_is_about_a_limit(self):
        said = lambda *reasons: json.dumps({"error": {"errors": [{"reason": reason, "domain": "usageLimits"} for reason in reasons]}}).encode()
        for body, limited in ((said("rateLimitExceeded"), True), (said("userRateLimitExceeded"), True), (said("sharingRateLimitExceeded"), True),
                              (said("downloadQuotaExceeded"), True), (said("quotaExceeded"), True), (said("forbidden", "dailyLimitExceeded"), True),
                              (said("forbidden"), False), (said("cannotDownloadFile"), False), (said("accessNotConfigured"), False), (said(), False),
                              (b'{"error": {"message": "invented"}}', False), (b'{"error": "text"}', True), (b"[]", True), (b"not JSON", True), (b"", True)):
            self.assertIs(importer.limited(body), limited, body[:70])


class FetchTest(unittest.TestCase):
    class Answer:
        status = 200

        def __init__(self, data, step):
            self.data, self.step, self.reads = data, step, []

        def read(self, amount=None):
            size = self.step if amount is None else min(self.step, amount)
            self.reads.append(amount)
            piece, self.data = self.data[:size], self.data[size:]
            return piece

        def __enter__(self):
            return self

        def __exit__(self, *_):
            return False

    def fetched(self, answer, tick, **options):
        ticks = iter(range(0, 10 ** 9, tick))
        with mock.patch.object(importer.urllib.request, "urlopen", lambda request, timeout: answer):
            return importer.fetch("GET", "https://drive.invalid/v3/files/FILE_aaaaaaaaaa01", clock=lambda: next(ticks), **options)

    def test_an_answer_is_read_whole_and_with_a_limit_one_byte_more_than_the_limit(self):
        self.assertEqual(self.fetched(self.Answer(b"abcdefghij", 3), 1, timeout=120), (200, b"abcdefghij"))
        answer = self.Answer(b"x" * 100, 10)
        self.assertEqual(self.fetched(answer, 1, timeout=120, most=24), (200, b"x" * 25))
        self.assertEqual(answer.reads, [25, 15, 5], "never more is asked for than the limit and one byte")
        self.assertEqual(self.fetched(self.Answer(b"", 10), 1, timeout=120, most=24), (200, b""))

    def test_an_answer_that_only_trickles_in_is_given_up_when_its_time_is_over(self):
        # Ten bytes for every fifty seconds of the clock: after 120 seconds it is given up, with nothing of it.
        answer = self.Answer(b"x" * 1000, 10)
        self.assertEqual(self.fetched(answer, 50, timeout=120, most=5000), (0, b""))
        self.assertLessEqual(len(answer.reads), 3)
        self.assertEqual(self.fetched(self.Answer(b"x" * 1000, 10), 50, timeout=120), (0, b""), "without a limit too")

    def test_what_goes_wrong_on_the_way_is_no_answer_and_raises_nothing(self):
        def broken(request, timeout):
            raise ConnectionResetError("invented")

        with mock.patch.object(importer.urllib.request, "urlopen", broken):
            self.assertEqual(importer.fetch("GET", "https://drive.invalid/v3/files/FILE_aaaaaaaaaa01"), (0, b""))


class KeyTest(unittest.TestCase):
    def test_the_numbers_of_a_key_are_read_from_either_form_google_and_openssl_write(self):
        for label, text in (("PKCS#8", pem(key_pkcs8())), ("PKCS#1", pem(key_pkcs1(), "RSA PRIVATE KEY")),
                            ("with text around it and Windows line ends", "invented text\r\n" + pem(key_pkcs8()).replace("\n", "\r\n") + "more")):
            self.assertEqual(importer.rsa_key(text), (KEY_N, KEY_E, KEY_D), label)

    def test_what_is_no_rsa_key_is_refused_in_words_that_hold_nothing_of_it(self):
        short = der(0x30, b"".join(der_number(value) for value in (0, 3233, 17, 413)))
        for label, text in (
                ("nothing", ""), ("no text", None), ("text", "an invented sentence"), ("a public key", pem(key_pkcs1(), "PUBLIC KEY")),
                ("no base64", "-----BEGIN PRIVATE KEY-----\n!!!!\n-----END PRIVATE KEY-----"), ("an empty key", pem(b"")), ("cut off", pem(key_pkcs8()[:300])),
                ("not a sequence", pem(der_number(7))), ("a key of another kind", pem(key_pkcs8(kind=bytes.fromhex("2a8648ce3d0201")))),
                ("PKCS#8 around something else", pem(key_pkcs8(inner=der_number(7)))), ("too few numbers", pem(der(0x30, der_number(0) + der_number(KEY_N)), "RSA PRIVATE KEY")),
                ("another version", pem(der(0x30, b"".join(der_number(value) for value in (1, KEY_N, KEY_E, KEY_D))), "RSA PRIVATE KEY")),
                ("a key of 12 bits", pem(short, "RSA PRIVATE KEY")), ("a length that runs past the end", pem(b"\x30\x84\xff\xff\xff\xff\x02\x01\x00")),
                ("a length of five bytes", pem(b"\x30\x85\x00\x00\x00\x00\x01\x00"))):
            with self.assertRaises(ValueError, msg=label) as raised:
                importer.rsa_key(text)
            self.assertLess(len(str(raised.exception)), 40, label)
            self.assertNotRegex(str(raised.exception), r"[0-9a-fA-F]{12}|BEGIN", label)

    def test_a_signature_is_the_one_the_standard_names_and_verifies_with_the_public_half(self):
        key = importer.rsa_key(pem(key_pkcs8()))
        signature = importer.rs256(b"an invented message", key)
        self.assertEqual(len(signature), 256)
        digest = hashlib.sha256(b"an invented message").digest()
        self.assertEqual(pow(int.from_bytes(signature, "big"), KEY_E, KEY_N).to_bytes(256, "big"),
                         b"\x00\x01" + b"\xff" * 202 + b"\x00" + bytes.fromhex("3031300d060960864801650304020105000420") + digest)
        self.assertEqual(importer.rs256(b"an invented message", key), signature, "the same message, the same signature")
        self.assertNotEqual(importer.rs256(b"another invented message", key), signature)
        # Numbers that do not belong together sign nothing.
        with self.assertRaises(ValueError):
            importer.rs256(b"an invented message", (KEY_N, KEY_E, KEY_D + 2))

    @unittest.skipUnless(shutil.which("openssl"), "openssl is not installed here")
    def test_openssl_reads_the_key_and_takes_the_signature(self):
        with tempfile.TemporaryDirectory() as folder:
            at = Path(folder)
            (at / "key.pem").write_text(pem(key_pkcs8()), encoding="ascii")
            (at / "message").write_bytes(b"an invented message")
            (at / "signature").write_bytes(importer.rs256(b"an invented message", importer.rsa_key(pem(key_pkcs8()))))
            public = subprocess.run(["openssl", "rsa", "-in", str(at / "key.pem"), "-pubout", "-out", str(at / "public.pem")], capture_output=True, text=True)
            self.assertEqual(public.returncode, 0, public.stderr[-200:])
            checked = subprocess.run(["openssl", "dgst", "-sha256", "-verify", str(at / "public.pem"), "-signature", str(at / "signature"), str(at / "message")],
                                     capture_output=True, text=True)
            self.assertEqual(checked.stdout.strip(), "Verified OK", checked.stderr[-200:])
            theirs = subprocess.run(["openssl", "dgst", "-sha256", "-sign", str(at / "key.pem"), str(at / "message")], capture_output=True)
            self.assertEqual(theirs.stdout, (at / "signature").read_bytes(), "the same bytes as openssl's own signature")


class AccountTest(unittest.TestCase):
    TOKEN = "ya29.invented-access-token_0001"

    def account(self, answers, **options):
        wire = Wire(answers)
        self.now = 1797030000.0
        return importer.Account(account_file(), fetch=wire, sleep=no_sleep, clock=lambda: self.now, **options), wire

    def test_signing_in_sends_a_statement_signed_with_the_key_and_keeps_the_token_until_it_runs_out(self):
        account, wire = self.account([("POST", r"^https://oauth2\.googleapis\.com/token$", 200, {"access_token": self.TOKEN, "expires_in": 3599, "token_type": "Bearer"})])
        self.assertEqual(account.bearer(), self.TOKEN)
        asked = wire.asked[0]
        self.assertEqual((asked["method"], asked["url"], asked["headers"]), ("POST", "https://oauth2.googleapis.com/token", {"Content-Type": "application/x-www-form-urlencoded"}))
        sent = urllib.parse.parse_qs(asked["body"].decode("ascii"))
        self.assertEqual(sorted(sent), ["assertion", "grant_type"])
        self.assertEqual(sent["grant_type"], ["urn:ietf:params:oauth:grant-type:jwt-bearer"])
        self.assertEqual(verified(sent["assertion"][0]), {"iss": ACCOUNT_EMAIL, "scope": "https://www.googleapis.com/auth/drive.readonly",
                                                          "aud": "https://oauth2.googleapis.com/token", "iat": 1797029990, "exp": 1797033590})
        # It asks to read, and for nothing else.
        self.assertEqual(importer.SCOPE, "https://www.googleapis.com/auth/drive.readonly")
        # The token is kept: fifty minutes later it is still the one; five minutes before it runs out, another is asked for.
        self.now += 50 * 60
        self.assertEqual(account.bearer(), self.TOKEN)
        self.assertEqual(len(wire.asked), 1)
        self.now += 5 * 60
        self.assertEqual(account.bearer(), self.TOKEN)
        self.assertEqual(len(wire.asked), 2)
        self.assertEqual(verified(urllib.parse.parse_qs(wire.asked[1]["body"].decode("ascii"))["assertion"][0])["iat"], 1797029990 + 55 * 60)
        self.assertEqual(account.signed_in, 2)
        account.forget()
        self.assertEqual(account.bearer(), self.TOKEN)
        self.assertEqual(len(wire.asked), 3, "a token that was not taken is asked for anew")

    def test_a_refusal_is_named_and_not_asked_again_for_a_minute(self):
        for status, body, problem in ((400, {"error": "invalid_grant", "error_description": "Invalid JWT Signature."}, "invalid_grant"),
                                      (401, {"error": "invalid_client"}, "invalid_client"), (403, b"<html>", "http_403"), (0, b"", "http_0"),
                                      (200, {"access_token": "short"}, "http_200"), (200, {"access_token": "has a space in it, and is long enough"}, "http_200"),
                                      (200, {"access_token": "line\nbreak-in-a-token-that-is-long"}, "http_200"), (200, {"token_type": "Bearer"}, "http_200"),
                                      (200, [], "http_200"), (400, {"error": "A sentence, not a code"}, "http_400")):
            account, wire = self.account([("POST", r"/token$", status, body)])
            self.assertEqual(account.bearer(), "", problem)
            self.assertEqual(account.problem, problem)
            asked = len(wire.asked)
            self.assertEqual(asked, 3 if status == 0 else 1, "an address that is not reached is tried three times, a refusal once")
            self.assertEqual(account.bearer(), "")
            self.assertEqual(len(wire.asked), asked, "not again at once")
            self.now += 61
            account.bearer()
            self.assertGreater(len(wire.asked), asked, "a minute later it is tried again")
        # A refusal after a token: the token is gone.
        account, wire = self.account([("POST", r"/token$", 0, Steps([(200, json.dumps({"access_token": self.TOKEN, "expires_in": 3599}).encode()), (400, b"{}")]))])
        self.assertEqual(account.bearer(), self.TOKEN)
        self.now += 3400
        self.assertEqual(account.bearer(), "")
        self.assertEqual(account.problem, "http_400")

    def test_how_long_a_token_lasts_is_taken_from_the_answer_when_it_makes_sense(self):
        for lasts, again_after in ((3599, 3300), (600, 301), (None, 3301), ("3599", 3301), (True, 3301), (5, 3301), (10 ** 9, 3301)):
            account, wire = self.account([("POST", r"/token$", 200, {"access_token": self.TOKEN, **({} if lasts is None else {"expires_in": lasts})})])
            account.bearer()
            self.now += again_after - 2
            account.bearer()
            self.assertEqual(len(wire.asked), 1, lasts)
            self.now += 3
            account.bearer()
            self.assertEqual(len(wire.asked), 2, lasts)

    def test_what_is_no_service_accounts_key_file_is_refused_in_words_that_hold_nothing_of_it(self):
        for label, text in (("nothing", ""), ("no JSON", "invented"), ("a list", "[]"), ("a user's file", account_file(type="authorized_user")),
                            ("no address", account_file(client_email=None)), ("an address that is no service account's", account_file(client_email="invented@example.com")),
                            ("an address with a line break", account_file(client_email="invented@invented-project.iam.gserviceaccount.com\nX: y")),
                            ("another place to sign in", account_file(token_uri="https://sign-in.invalid/token")),
                            ("no key", account_file(private_key=None)), ("a key that is none", account_file(private_key="invented")), ("no text", None)):
            with self.assertRaises(ValueError, msg=label) as raised:
                importer.Account(text)
            self.assertLess(len(str(raised.exception)), 50, label)
            self.assertNotIn("invented", str(raised.exception), label)
        # A file that does not say where to sign in signs in at Google's.
        self.assertEqual(importer.Account(account_file(token_uri=None)).address, "https://oauth2.googleapis.com/token")
        self.assertEqual(importer.SIGN_IN, "https://oauth2.googleapis.com/token")

    def test_the_statement_is_signed_for_googles_address_wherever_it_is_sent(self):
        account, wire = self.account([("POST", r"^http://127\.0\.0\.1:9002/token$", 200, {"access_token": self.TOKEN})], address="http://127.0.0.1:9002/token")
        self.assertEqual(account.bearer(), self.TOKEN)
        self.assertEqual(verified(urllib.parse.parse_qs(wire.asked[0]["body"].decode("ascii"))["assertion"][0])["aud"], "https://oauth2.googleapis.com/token")


class SignedInTest(unittest.TestCase):
    FOLDER = "FOLDER_invented_0001"
    TOKEN = "ya29.invented-access-token_0001"

    def drive(self, answers, key=DRIVE_KEY, token=TOKEN):
        wire = Wire(answers)
        account = types.SimpleNamespace(tokens=[token] * 9 if isinstance(token, str) else list(token), forgotten=0, problem="invalid_grant")
        account.bearer = lambda: account.tokens[0] if account.tokens else ""
        account.forget = lambda: (account.tokens.pop(0), setattr(account, "forgotten", account.forgotten + 1))
        return importer.Drive(key, "https://drive.invalid/v3", wire, no_sleep, account=account), wire, account

    def test_signed_in_every_request_carries_the_token_and_not_the_key(self):
        drive, wire, _ = self.drive([("GET", r"/files/FOLDER", 200, {"mimeType": importer.FOLDER}),
                                     ("GET", r"/files\?", 200, {"files": [{"id": "FILE_aaaaaaaaaa01", "name": "IMG_1.jpg", "mimeType": "image/jpeg", "size": "100"}]}),
                                     ("GET", r"/files/FILE_aaaaaaaaaa01\?", 200, b"x" * 100)])
        files = drive.files(self.FOLDER, "0-KEY_folder")
        self.assertEqual(drive.download(files[0], 1000), b"x" * 100)
        self.assertEqual(len(wire.asked), 3)
        for asked in wire.asked:
            self.assertEqual(asked["headers"]["Authorization"], f"Bearer {self.TOKEN}")
            self.assertNotIn("key", urllib.parse.parse_qs(urllib.parse.urlsplit(asked["url"]).query))
            self.assertNotIn(DRIVE_KEY, asked["url"])
        self.assertEqual(wire.asked[0]["headers"]["X-Goog-Drive-Resource-Keys"], f"{self.FOLDER}/0-KEY_folder", "a folder's resource key goes with it as before")
        self.assertEqual(urllib.parse.parse_qs(urllib.parse.urlsplit(wire.asked[2]["url"]).query), {"alt": ["media"], "supportsAllDrives": ["true"]})
        self.assertEqual(drive.with_key, 0)

    def test_a_token_that_is_not_taken_is_asked_for_anew_once(self):
        answers = [("GET", r"/files/FILE_aaaaaaaaaa01\?", 0, Steps([(401, b"{}"), (200, b"x" * 100)]))]
        drive, wire, account = self.drive(answers, token=["ya29.the-first-invented-token", "ya29.the-second-invented-token"])
        self.assertEqual(drive.download({"id": "FILE_aaaaaaaaaa01", "resource_key": None}, 1000), b"x" * 100)
        self.assertEqual([asked["headers"]["Authorization"] for asked in wire.asked], ["Bearer ya29.the-first-invented-token", "Bearer ya29.the-second-invented-token"])
        self.assertEqual(account.forgotten, 1)
        # Refused again with the new token: that is the answer. The file cannot be read; it is not asked for a third time.
        drive, wire, account = self.drive([("GET", r"/files/FILE_aaaaaaaaaa01\?", 401, b"{}")], key="", token=["ya29.the-first-invented-token", "ya29.the-second-invented-token"])
        self.assertIsNone(drive.download({"id": "FILE_aaaaaaaaaa01", "resource_key": None}, 1000))
        self.assertEqual(len(wire.asked), 2)

    def test_when_signing_in_fails_the_key_is_used_and_counted_and_without_a_key_nothing_is_asked(self):
        drive, wire, _ = self.drive([("GET", r"/files/FILE_aaaaaaaaaa01\?", 200, b"x" * 100)], token=[])
        self.assertEqual(drive.download({"id": "FILE_aaaaaaaaaa01", "resource_key": None}, 1000), b"x" * 100)
        self.assertNotIn("Authorization", wire.asked[0]["headers"])
        self.assertEqual(urllib.parse.parse_qs(urllib.parse.urlsplit(wire.asked[0]["url"]).query)["key"], [DRIVE_KEY])
        self.assertEqual(drive.with_key, 1)
        drive, wire, _ = self.drive([("GET", r"/files/FOLDER", 200, {"mimeType": importer.FOLDER})], key="", token=[])
        with self.assertRaises(importer.Problem) as raised:
            drive.files(self.FOLDER)
        self.assertEqual(raised.exception.code, "drive_refused")
        self.assertEqual(wire.asked, [], "without a token and without a key there is nothing to ask with")

    def test_signed_in_a_limit_comes_as_drives_own_refusal_and_is_a_passing_reason(self):
        limit = {"error": {"code": 403, "errors": [{"domain": "usageLimits", "reason": "userRateLimitExceeded"}]}}
        drive, _, _ = self.drive([("GET", r"/files/FILE_aaaaaaaaaa01\?", 403, limit)])
        with self.assertRaises(importer.Busy):
            drive.download({"id": "FILE_aaaaaaaaaa01", "resource_key": None}, 1000)
        # Without an account everything is as it was: the key, and no word of a token.
        wire = Wire([("GET", r"/files/FILE_aaaaaaaaaa01\?", 200, b"x" * 100)])
        plain = importer.Drive(DRIVE_KEY, "https://drive.invalid/v3", wire, no_sleep)
        self.assertEqual(plain.download({"id": "FILE_aaaaaaaaaa01", "resource_key": None}, 1000), b"x" * 100)
        self.assertNotIn("Authorization", wire.asked[0]["headers"])
        self.assertEqual(plain.with_key, 0)


class DatabaseTest(unittest.TestCase):
    def test_the_importers_calls_carry_its_token_and_the_visitors_key(self):
        wire = Wire([("POST", r"/rest/v1/rpc/claim_gallery_import$", 200, b"null"), ("POST", r"/rpc/gallery_import_waiting$", 200, b"true"),
                     ("POST", r"/rpc/progress_gallery_import$", 200, {"status": "running"})])
        database = importer.Database("https://db.invalid/", "PUBLIC-KEY", TOKEN, wire, no_sleep)
        self.assertIsNone(database.call("claim_gallery_import"))
        self.assertIs(database.call("gallery_import_waiting"), True)
        self.assertEqual(database.call("progress_gallery_import", p_import="i", p_found=3, p_already=1), {"status": "running"})
        self.assertEqual([asked["url"] for asked in wire.asked], ["https://db.invalid/rest/v1/rpc/claim_gallery_import", "https://db.invalid/rest/v1/rpc/gallery_import_waiting",
                                                                  "https://db.invalid/rest/v1/rpc/progress_gallery_import"])
        self.assertEqual([json.loads(asked["body"]) for asked in wire.asked],
                         [{"p_token": TOKEN}, {}, {"p_token": TOKEN, "p_import": "i", "p_found": 3, "p_already": 1}])
        for asked in wire.asked:
            self.assertEqual((asked["headers"]["apikey"], asked["headers"]["Authorization"], asked["headers"]["Content-Type"]),
                             ("PUBLIC-KEY", "Bearer PUBLIC-KEY", "application/json"))
            self.assertNotIn(TOKEN, asked["url"])
            self.assertNotIn(TOKEN, json.dumps(asked["headers"]))
        # Asked without a token (whether an import waits), no token is sent.
        wire = Wire([("POST", r"/rpc/gallery_import_waiting$", 200, b"false")])
        self.assertIs(importer.Database("https://db.invalid", "PUBLIC-KEY", None, wire, no_sleep).call("gallery_import_waiting"), False)
        self.assertEqual(json.loads(wire.asked[0]["body"]), {})

    def test_a_refusal_is_named_as_the_database_names_it(self):
        for status, body, code in ((400, {"code": "P0001", "message": "gallery_conflict"}, "gallery_conflict"),
                                   (403, {"code": "42501", "message": "gallery_forbidden"}, "gallery_forbidden"),
                                   (400, {"code": "P0001", "message": "gallery_import_not_allowed"}, "gallery_import_not_allowed"),
                                   (400, {"code": "22023", "message": "something else <b>entirely</b>"}, "http_400"),
                                   (404, {"message": "Could not find the function"}, "http_404"), (500, b"<html>", "http_500"), (0, b"", "http_0"),
                                   (400, ["a list"], "http_400")):
            with self.subTest(code=code):
                wire = Wire([("POST", r"/rpc/", status, body)])
                with self.assertRaises(importer.Refused) as raised:
                    importer.Database("https://db.invalid", "PUBLIC-KEY", TOKEN, wire, no_sleep).call("claim_gallery_import")
                self.assertEqual(raised.exception.code, code)
                self.assertNotIn(TOKEN, str(raised.exception))
        # A database that was not reached, or failed, is asked again twice at most; a refusal is not asked again.
        wire = Wire([("POST", r"/rpc/", 0, Steps([(0, b""), (502, b""), (200, b"null")]))])
        self.assertIsNone(importer.Database("https://db.invalid", "K", TOKEN, wire, no_sleep).call("claim_gallery_import"))
        self.assertEqual(len(wire.asked), 3)
        wire = Wire([("POST", r"/rpc/", 400, {"message": "gallery_conflict"})])
        with self.assertRaises(importer.Refused):
            importer.Database("https://db.invalid", "K", TOKEN, wire, no_sleep).call("claim_gallery_import")
        self.assertEqual(len(wire.asked), 1)

    def test_the_address_and_the_key_are_the_members_apps(self):
        url, key = importer.api(ROOT)
        config = (ROOT / "app/config.js").read_text(encoding="utf-8")
        self.assertEqual(url, re.search(r'SUPABASE_URL = "([^"]+)"', config)[1])
        self.assertEqual(key, re.search(r'SUPABASE_ANON_KEY = "([^"]+)"', config)[1])
        self.assertTrue(url.startswith("https://"))

    def test_a_photo_is_put_as_a_jpeg_and_a_busy_bucket_is_asked_again(self):
        wire = Wire([("PUT", r"^https://bucket\.invalid/gallery/x/full/001\.jpg\?X-Amz-Signature=abc$", 200, b"")])
        self.assertTrue(importer.put("https://bucket.invalid/gallery/x/full/001.jpg?X-Amz-Signature=abc", b"JPEG-BYTES", wire, no_sleep))
        self.assertEqual((wire.asked[0]["method"], wire.asked[0]["headers"], wire.asked[0]["body"]), ("PUT", {"Content-Type": "image/jpeg"}, b"JPEG-BYTES"))
        wire = Wire([("PUT", r"bucket", 0, Steps([(503, b""), (200, b"")]))])
        self.assertTrue(importer.put("https://bucket.invalid/a", b"x", wire, no_sleep))
        self.assertEqual(len(wire.asked), 2)
        for status in (403, 400, 404, 0):
            wire = Wire([("PUT", r"bucket", status, b"<Error><Code>SignatureDoesNotMatch</Code></Error>")])
            self.assertFalse(importer.put("https://bucket.invalid/a", b"x", wire, no_sleep), status)


class FakeDatabase:
    """The database's side of an import, as migration 0022 answers. Every call is kept."""

    def __init__(self, first_number=7, refuse=None, stop_after=None, lose_confirm=False):
        self.calls, self.next, self.added, self.status = [], first_number, 0, "running"
        self.refuse, self.stop_after, self.lose_confirm = dict(refuse or {}), stop_after, lose_confirm
        self.pending, self.shown = {}, {}

    def call(self, name, **arguments):
        self.calls.append((name, arguments))
        if name in self.refuse and self.refuse[name]:
            raise importer.Refused(self.refuse[name].pop(0))
        if name == "progress_gallery_import":
            return {"status": self.status}
        if name == "reserve_gallery_import_photos":
            if self.status != "running":
                raise importer.Refused("gallery_conflict")
            photos = []
            for photo in arguments["p_photos"]:
                photos.append({"number": self.next, "file": photo["file"], "full": f"https://bucket.invalid/full/{self.next}?size={photo['full']}",
                               "thumb": f"https://bucket.invalid/thumb/{self.next}?size={photo['thumb']}"})
                self.pending[self.next] = photo["file"]
                self.next += 1
            return {"seconds": 900, "photos": photos}
        if name == "confirm_gallery_import_photos":
            if self.lose_confirm:
                raise importer.Refused("gallery_conflict")
            for number in arguments["p_failed"]:
                self.pending.pop(number)
            if self.status != "running":
                for photo in arguments["p_arrived"]:
                    self.pending.pop(photo["number"])
                return {"status": self.status, "added": self.added}
            for photo in arguments["p_arrived"]:
                assert self.pending.pop(photo["number"]) == photo["file"]
                self.shown[photo["number"]] = photo["file"]
            self.added += len(arguments["p_arrived"])
            if self.stop_after is not None and self.added >= self.stop_after:
                self.status = "stopped"
            return {"status": "running", "added": self.added}
        if name == "finish_gallery_import":
            if self.status == "running":
                self.status = arguments["p_result"]["status"]
            return {"status": self.status}
        raise AssertionError(name)

    def named(self, name):
        return [arguments for called, arguments in self.calls if called == name]


class FakeDrive:
    """`busy`: for a file, the statuses with which it is not handed over before it is. `closes_after`: how many
    answers about files it gives before it hands nothing over any more, with the status `closed_with`."""

    def __init__(self, entries, problem=None, unreadable=(), busy=None, closes_after=None, closed_with=429):
        self.entries, self.problem, self.unreadable, self.asked, self.read = entries, problem, set(unreadable), [], []
        self.busy = {identifier: list(statuses) for identifier, statuses in (busy or {}).items()}
        self.closes_after, self.closed_with, self.handed, self.closed = closes_after, closed_with, 0, False

    def files(self, folder, resource_key=None):
        self.asked.append((folder, resource_key))
        if self.problem:
            raise importer.Problem(self.problem)
        return [dict(entry) for entry in self.entries]

    def download(self, item, most):
        self.read.append(item["id"])
        if self.closes_after is not None and self.handed >= self.closes_after:
            raise importer.Busy(self.closed_with)
        if self.busy.get(item["id"]):
            raise importer.Busy(self.busy[item["id"]].pop(0))
        self.handed += 1
        return None if item["id"] in self.unreadable else f"BYTES-OF-{item['id']}".encode()


def entry(identifier, name, mime="image/jpeg", size=1000):
    return {"id": identifier, "name": name, "mime": mime, "size": size, "resource_key": None}


def made_ready(data, name="", mime=""):
    """In place of Pillow: a full copy and a small copy that say which file they are of."""
    if b"TEXT" in data:
        raise importer.Skip("not_a_photo")
    return b"FULL:" + data, b"SMALL:" + data[-4:]


JOB = {"import": "11111111-2222-4333-8444-555555555555", "folder": "FOLDER_invented_0001", "resource_key": "0-KEY_folder",
       "album": {"slug": "2026-12-05-invented-album", "title": "Invented album"}, "added": 0, "files": ["FILE_held000001"]}


class ImportTest(unittest.TestCase):
    def run_import(self, database, drive, job=JOB, **options):
        self.puts, self.lines = [], []
        fails = options.pop("put_fails", ())

        def put(link, data):
            self.puts.append((link, data))
            return not any(mark in link for mark in fails)

        options.setdefault("prepare", made_ready)
        self.sleeps = []
        return importer.run_import(job, database, drive, put=put, log=self.lines.append, sleep=self.sleeps.append, **options)

    PHOTOS = [entry(f"FILE_img{index:07d}", f"IMG_{index}.jpg") for index in range(1, 11)]

    def names_nothing(self):
        printed = "\n".join(self.lines)
        for secret in ("IMG_", "FILE_", "FOLDER_", "0-KEY", "bucket.invalid", "http", JOB["import"], "invented-album"):
            self.assertNotIn(secret, printed, secret)

    def test_a_file_that_drive_does_not_hand_over_at_first_is_asked_for_again_and_keeps_its_place(self):
        drive = FakeDrive(self.PHOTOS[:5], busy={"FILE_img0000002": [429, 503]})
        database = FakeDatabase()
        self.assertEqual(self.run_import(database, drive), "done")
        self.assertEqual(self.sleeps, [5, 30], "it waits five seconds, then thirty")
        self.assertEqual(drive.read, ["FILE_img0000001", "FILE_img0000002", "FILE_img0000002", "FILE_img0000002", "FILE_img0000003", "FILE_img0000004", "FILE_img0000005"])
        # The photos have their numbers in the order of their names: the file that was waited for is not behind the others.
        self.assertEqual(database.shown, {7: "FILE_img0000001", 8: "FILE_img0000002", 9: "FILE_img0000003", 10: "FILE_img0000004", 11: "FILE_img0000005"})
        result = database.named("finish_gallery_import")[0]["p_result"]
        self.assertEqual((result["status"], result["found"], result["already"], result["skipped"], result["notes"]), ("done", 5, 0, 0, []))
        # The database hears of the import before each wait, so that it is not taken for one that was given up.
        self.assertEqual(len(database.named("progress_gallery_import")), 3)
        self.assertIn("import: Drive did not hand a file over (HTTP 429); it is asked again in 5 s", self.lines)
        self.assertIn("import: Drive did not hand a file over (HTTP 503); it is asked again in 30 s", self.lines)
        self.assertIs(drive.closed, False)
        self.names_nothing()

    def test_a_file_that_is_never_handed_over_while_another_is_is_passed_over_and_the_other_is_not_read_twice(self):
        drive = FakeDrive(self.PHOTOS[:5], busy={"FILE_img0000002": [500] * 5})
        database = FakeDatabase()
        self.assertEqual(self.run_import(database, drive), "done")
        self.assertEqual(self.sleeps, [5, 30, 90])
        # Four times; then the next file, to see whether Drive hands files over at all; then a last time.
        self.assertEqual(drive.read, ["FILE_img0000001"] + ["FILE_img0000002"] * 4 + ["FILE_img0000003", "FILE_img0000002", "FILE_img0000004", "FILE_img0000005"])
        self.assertEqual(database.shown, {7: "FILE_img0000001", 8: "FILE_img0000003", 9: "FILE_img0000004", 10: "FILE_img0000005"})
        result = database.named("finish_gallery_import")[0]["p_result"]
        self.assertEqual((result["status"], result["found"], result["skipped"], result["notes"]), ("done", 5, 1, [{"name": "IMG_2.jpg", "reason": "cannot_read"}]))
        self.assertIn("import: one file is not handed over while another is (HTTP 500); it is passed over", self.lines)
        self.assertIs(drive.closed, False)
        self.names_nothing()
        # The same when the file is the folder's last new one: a file the album holds is asked for instead.
        drive = FakeDrive(self.PHOTOS[:2], busy={"FILE_img0000002": [500] * 5})
        database = FakeDatabase()
        self.assertEqual(self.run_import(database, drive, {**JOB, "files": ["FILE_img0000001"], "added": 0}), "done")
        self.assertEqual(drive.read, ["FILE_img0000002"] * 4 + ["FILE_img0000001", "FILE_img0000002"])
        self.assertEqual(database.shown, {}, "what the album holds is not added again")
        result = database.named("finish_gallery_import")[0]["p_result"]
        self.assertEqual((result["found"], result["already"], result["skipped"]), (2, 1, 1))
        # And when the last try is answered: the file is added.
        drive = FakeDrive(self.PHOTOS[:3], busy={"FILE_img0000002": [500] * 4})
        database = FakeDatabase()
        self.assertEqual(self.run_import(database, drive), "done")
        self.assertEqual(database.shown, {7: "FILE_img0000001", 8: "FILE_img0000002", 9: "FILE_img0000003"})

    def test_a_file_that_drive_refuses_because_it_limits_the_machine_is_never_passed_over_though_others_would_be_handed_over(self):
        # As measured: a machine that is turned away is refused most files, and now and then one is let through.
        for status in (403, 429):
            drive = FakeDrive(self.PHOTOS[:5], busy={"FILE_img0000002": [status] * 9})
            database = FakeDatabase()
            self.assertEqual(self.run_import(database, drive), "closed", status)
            self.assertEqual(drive.read, ["FILE_img0000001"] + ["FILE_img0000002"] * 4, "no other file is asked for")
            self.assertEqual(database.shown, {7: "FILE_img0000001"}, "what was ready is put")
            self.assertEqual(database.named("finish_gallery_import"), [])
            self.assertNotIn("passed over", "\n".join(self.lines))
            self.assertEqual(self.lines[-1], f"import: Drive is closed to this run for now (HTTP {status}); a later run goes on")
            self.assertIs(drive.closed, True)

    def test_when_drive_closes_in_the_middle_what_is_ready_is_put_and_a_later_run_goes_on_in_order(self):
        # Five files are handed over; from the sixth on, nothing.
        drive = FakeDrive(self.PHOTOS, closes_after=5)
        database = FakeDatabase()
        self.assertEqual(self.run_import(database, drive), "closed")
        self.assertEqual(self.sleeps, [5, 30, 90])
        # The sixth file four times. No other file is asked for: where Drive limits what a machine reads, one file tells nothing about another.
        self.assertEqual(drive.read[5:], ["FILE_img0000006"] * 4)
        self.assertEqual(database.shown, {7 + index: f"FILE_img{index + 1:07d}" for index in range(5)}, "the fifth photo, which was ready, is put")
        self.assertEqual(database.pending, {})
        self.assertEqual(database.named("finish_gallery_import"), [], "the import is not ended: it is left as it is")
        self.assertEqual(self.lines[-1], "import: Drive is closed to this run for now (HTTP 429); a later run goes on")
        self.assertNotIn("passed over", "\n".join(self.lines))
        self.assertIs(drive.closed, True)
        self.names_nothing()
        # A later run takes the import up: the database names what the album holds, and how many of them this import added.
        later = FakeDrive(self.PHOTOS)
        job = {**JOB, "files": ["FILE_held000001", *database.shown.values()], "added": 5}
        self.assertEqual(self.run_import(database, later, job), "done")
        self.assertEqual(later.read, [f"FILE_img{index:07d}" for index in range(6, 11)], "what was added is not read again")
        self.assertEqual(database.shown, {6 + index: f"FILE_img{index:07d}" for index in range(1, 11)}, "the ten photos, in the order of their names")
        # What the import itself added is not counted as what the album held before it.
        self.assertEqual(database.named("progress_gallery_import")[-1], {"p_import": JOB["import"], "p_found": 10, "p_already": 0})
        result = database.named("finish_gallery_import")[0]["p_result"]
        self.assertEqual((result["status"], result["found"], result["already"], result["skipped"]), ("done", 10, 0, 0))
        self.assertEqual(database.added, 10)

    def test_a_run_that_drive_hands_nothing_ends_the_import_with_the_reason(self):
        for status, asked in ((429, ["FILE_img0000001"] * 4), (403, ["FILE_img0000001"] * 4),
                              # Not reached at all: the next file is asked for too, to tell one file's trouble from Drive's.
                              (0, ["FILE_img0000001"] * 4 + ["FILE_img0000002"]), (503, ["FILE_img0000001"] * 4 + ["FILE_img0000002"])):
            drive = FakeDrive(self.PHOTOS[:3], closes_after=0, closed_with=status)
            database = FakeDatabase()
            self.assertEqual(self.run_import(database, drive), "failed")
            self.assertEqual(drive.read, asked, status)
            self.assertEqual(database.named("finish_gallery_import"), [{"p_import": JOB["import"], "p_result": {
                "status": "failed", "found": 3, "already": 0, "skipped": 0, "problem": "drive_unreachable", "notes": []}}])
            self.assertEqual(database.shown, {})
            self.assertEqual(self.lines[-1], f"import: Drive handed nothing over to this run (HTTP {status})")
            self.assertIs(drive.closed, True, "this run takes no further import")
        # An import that an earlier run had added to: what it added stays, and is not counted as held before.
        drive = FakeDrive(self.PHOTOS[:3], closes_after=0)
        database = FakeDatabase()
        self.assertEqual(self.run_import(database, drive, {**JOB, "files": ["FILE_img0000001"], "added": 1}), "failed")
        result = database.named("finish_gallery_import")[0]["p_result"]
        self.assertEqual((result["found"], result["already"], result["problem"]), (3, 0, "drive_unreachable"))
        # A folder whose one new file is not handed over, with nothing else to ask for.
        drive = FakeDrive(self.PHOTOS[:1], busy={"FILE_img0000001": [503] * 9})
        database = FakeDatabase()
        self.assertEqual(self.run_import(database, drive, {**JOB, "files": []}), "failed")
        self.assertEqual(drive.read, ["FILE_img0000001"] * 4)
        self.assertEqual(database.named("finish_gallery_import")[0]["p_result"]["problem"], "drive_unreachable")

    def test_an_import_that_is_stopped_while_a_file_is_waited_for_is_given_up_at_once(self):
        database = FakeDatabase()

        def stop_at_the_second_word(name, **arguments):
            if name == "progress_gallery_import" and len(database.named(name)) == 1:
                database.status = "stopped"
            return FakeDatabase.call(database, name, **arguments)

        database.call = stop_at_the_second_word
        drive = FakeDrive(self.PHOTOS[:3], busy={"FILE_img0000001": [429] * 9})
        self.assertEqual(self.run_import(database, drive), "stopped")
        self.assertEqual((drive.read, self.sleeps), (["FILE_img0000001"], []), "it does not wait for a file of an import that is over")
        self.assertEqual(database.named("finish_gallery_import"), [])

    def test_the_waits_can_be_other_ones(self):
        drive = FakeDrive(self.PHOTOS[:2], busy={"FILE_img0000001": [429, 429]})
        self.assertEqual(self.run_import(FakeDatabase(), drive, pauses=(0.5, 1.5)), "done")
        self.assertEqual(self.sleeps, [0.5, 1.5])
        self.assertIn("import: Drive did not hand a file over (HTTP 429); it is asked again in 0.5 s", self.lines)
        # Without waits a file is asked for once.
        drive = FakeDrive(self.PHOTOS[:2], closes_after=0)
        self.assertEqual(self.run_import(FakeDatabase(), drive, pauses=()), "failed")
        self.assertEqual((drive.read, self.sleeps), (["FILE_img0000001"], []))

    def test_a_folders_new_photos_are_added_in_the_order_of_their_names_four_at_a_time(self):
        drive = FakeDrive([entry("FILE_img0000010", "IMG_10.jpg"), entry("FILE_img0000002", "IMG_2.jpg", size=None), entry("FILE_held000001", "IMG_1.jpg"),
                           entry("FILE_folder0001", "Raw", importer.FOLDER, None), entry("FILE_video00001", "IMG_3.MOV", "video/quicktime", 5),
                           entry("FILE_img0000004", "IMG_4.HEIC", "application/octet-stream"), entry("FILE_img0000005", "IMG_5.png", "image/png"),
                           entry("FILE_img0000006", "IMG_6.jpg"), entry("FILE_huge000001", "IMG_7.jpg", size=importer.LIMITS["full"] * 2 + 1),
                           entry("FILE_TEXT000001", "IMG_8.jpg"), entry("FILE_gone000001", "IMG_9.jpg")], unreadable={"FILE_gone000001"})
        database = FakeDatabase()
        self.assertEqual(self.run_import(database, drive), "done")
        self.assertEqual(drive.asked, [("FOLDER_invented_0001", "0-KEY_folder")])
        # What the album held is not read again; a folder, a video and a file that is far too large are not read at all.
        self.assertEqual(drive.read, ["FILE_img0000002", "FILE_img0000004", "FILE_img0000005", "FILE_img0000006", "FILE_TEXT000001", "FILE_gone000001", "FILE_img0000010"])
        self.assertEqual(database.named("progress_gallery_import")[0], {"p_import": JOB["import"], "p_found": 11, "p_already": 1})
        reserved = database.named("reserve_gallery_import_photos")
        self.assertEqual([[photo["file"] for photo in call["p_photos"]] for call in reserved],
                         [["FILE_img0000002", "FILE_img0000004", "FILE_img0000005", "FILE_img0000006"], ["FILE_img0000010"]])
        self.assertEqual(reserved[0]["p_photos"][0], {"file": "FILE_img0000002", "full": len(b"FULL:BYTES-OF-FILE_img0000002"), "thumb": len(b"SMALL:0002")})
        # Each photo's two copies go through the links given for its number, and the database is told which arrived.
        self.assertEqual(self.puts[:2], [(f"https://bucket.invalid/full/7?size={len(b'FULL:BYTES-OF-FILE_img0000002')}", b"FULL:BYTES-OF-FILE_img0000002"),
                                         ("https://bucket.invalid/thumb/7?size=10", b"SMALL:0002")])
        self.assertEqual(len(self.puts), 10)
        self.assertEqual(database.shown, {7: "FILE_img0000002", 8: "FILE_img0000004", 9: "FILE_img0000005", 10: "FILE_img0000006", 11: "FILE_img0000010"})
        self.assertEqual(database.pending, {})
        self.assertEqual(database.named("finish_gallery_import"), [{"p_import": JOB["import"], "p_result": {
            "status": "done", "found": 11, "already": 1, "skipped": 5, "problem": None,
            "notes": [{"name": "IMG_3.MOV", "reason": "not_a_photo"}, {"name": "IMG_7.jpg", "reason": "too_large"}, {"name": "IMG_8.jpg", "reason": "not_a_photo"},
                      {"name": "IMG_9.jpg", "reason": "cannot_read"}, {"name": "Raw", "reason": "a_folder"}]}}])
        # found = already + added + skipped.
        self.assertEqual(11, 1 + database.added + 5)

    def test_nothing_that_could_name_a_person_or_open_a_door_is_printed(self):
        drive = FakeDrive([entry("FILE_img0000001", "Private name of a person.jpg"), entry("FILE_TEXT000001", "Another private name.jpg")])
        self.assertEqual(self.run_import(FakeDatabase(), drive), "done")
        printed = "\n".join(self.lines)
        self.assertTrue(printed)
        for secret in ("Private", "private", "FILE_", "FOLDER_", "0-KEY", "bucket.invalid", "http", JOB["import"], "invented-album"):
            self.assertNotIn(secret, printed, secret)

    def test_a_folder_that_cannot_be_read_fails_the_import_with_the_reason(self):
        for problem in ("folder_not_shared", "not_a_folder", "drive_refused", "drive_unreachable"):
            database = FakeDatabase()
            self.assertEqual(self.run_import(database, FakeDrive([], problem=problem)), "failed")
            self.assertEqual(database.calls, [("finish_gallery_import", {"p_import": JOB["import"], "p_result": {
                "status": "failed", "found": 0, "already": 0, "skipped": 0, "problem": problem, "notes": []}})])
            self.assertEqual(self.puts, [])

    def test_an_empty_folder_and_a_folder_the_album_holds_whole_are_done_at_once(self):
        database = FakeDatabase()
        self.assertEqual(self.run_import(database, FakeDrive([])), "done")
        self.assertEqual(database.named("finish_gallery_import")[0]["p_result"], {"status": "done", "found": 0, "already": 0, "skipped": 0, "problem": None, "notes": []})
        database = FakeDatabase()
        self.assertEqual(self.run_import(database, FakeDrive([entry("FILE_held000001", "IMG_1.jpg")])), "done")
        self.assertEqual(database.named("finish_gallery_import")[0]["p_result"]["already"], 1)
        self.assertEqual(database.named("reserve_gallery_import_photos"), [])

    def test_an_import_that_was_stopped_is_given_up_without_another_word(self):
        entries = [entry(f"FILE_img{index:07d}", f"IMG_{index}.jpg") for index in range(1, 11)]
        # Stopped before it began.
        database = FakeDatabase()
        database.status = "stopped"
        drive = FakeDrive(entries)
        self.assertEqual(self.run_import(database, drive), "stopped")
        self.assertEqual((drive.read, self.puts, [name for name, _ in database.calls]), ([], [], ["progress_gallery_import"]))
        # Stopped while it worked: the batch that was on its way is the last, and nothing is said about how it ended.
        database = FakeDatabase(stop_after=4)
        drive = FakeDrive(entries)
        self.assertEqual(self.run_import(database, drive), "stopped")
        self.assertEqual(len(database.shown), 4)
        self.assertEqual(database.pending, {}, "the numbers of the batch after the stop were given up")
        self.assertEqual(len(drive.read), 8)
        self.assertEqual(database.named("finish_gallery_import"), [])

    def test_what_the_database_refuses_ends_the_import_or_leaves_it(self):
        entries = [entry("FILE_img0000001", "IMG_1.jpg")]
        for refusal, problem in (("gallery_import_not_allowed", "not_allowed"), ("gallery_full", "album_full"), ("gallery_storage_missing", "storage_missing")):
            database = FakeDatabase(refuse={"reserve_gallery_import_photos": [refusal]})
            self.assertEqual(self.run_import(database, FakeDrive(entries)), "failed", refusal)
            self.assertEqual(database.named("finish_gallery_import")[0]["p_result"],
                             {"status": "failed", "found": 1, "already": 0, "skipped": 0, "problem": problem, "notes": []})
            self.assertEqual(self.puts, [])
        # The photographer's own browser is uploading: the importer waits, three times, then says so.
        database = FakeDatabase(refuse={"reserve_gallery_import_photos": ["gallery_too_many_uploads"] * 2})
        self.assertEqual(self.run_import(database, FakeDrive(entries)), "done")
        self.assertEqual(len(database.named("reserve_gallery_import_photos")), 3)
        database = FakeDatabase(refuse={"reserve_gallery_import_photos": ["gallery_too_many_uploads"] * 4})
        self.assertEqual(self.run_import(database, FakeDrive(entries)), "failed")
        self.assertEqual(database.named("finish_gallery_import")[0]["p_result"]["problem"], "too_many_uploads")
        self.assertEqual(len(database.named("reserve_gallery_import_photos")), 4)
        # Another run of the importer has put these files: this one leaves the import to it.
        database = FakeDatabase(refuse={"reserve_gallery_import_photos": ["gallery_conflict"]})
        self.assertEqual(self.run_import(database, FakeDrive(entries)), "left")
        self.assertEqual(database.named("finish_gallery_import"), [])
        database = FakeDatabase(lose_confirm=True)
        self.assertEqual(self.run_import(database, FakeDrive(entries)), "left")
        self.assertEqual(database.named("finish_gallery_import"), [])
        # Anything else the database refuses is not the import's end: it is raised, and a later run takes the import up again.
        database = FakeDatabase(refuse={"reserve_gallery_import_photos": ["http_500"]})
        with self.assertRaises(importer.Refused):
            self.run_import(database, FakeDrive(entries))
        self.assertEqual(database.named("finish_gallery_import"), [])

    def test_a_photo_the_bucket_did_not_take_gives_its_number_up(self):
        database = FakeDatabase()
        entries = [entry("FILE_img0000001", "IMG_1.jpg"), entry("FILE_img0000002", "IMG_2.jpg"), entry("FILE_img0000003", "IMG_3.jpg")]
        self.assertEqual(self.run_import(database, FakeDrive(entries), put_fails=("thumb/8",)), "done")
        confirmed = database.named("confirm_gallery_import_photos")[0]
        self.assertEqual(confirmed["p_arrived"], [{"number": 7, "file": "FILE_img0000001"}, {"number": 9, "file": "FILE_img0000003"}])
        self.assertEqual(confirmed["p_failed"], [8])
        result = database.named("finish_gallery_import")[0]["p_result"]
        self.assertEqual((result["skipped"], result["notes"]), (1, [{"name": "IMG_2.jpg", "reason": "cannot_store"}]))
        # A full-size copy that was not taken: its small copy is not put at all.
        database = FakeDatabase()
        self.assertEqual(self.run_import(database, FakeDrive(entries[:1]), put_fails=("full/7",)), "done")
        self.assertEqual([link for link, _ in self.puts], [f"https://bucket.invalid/full/7?size={len(b'FULL:BYTES-OF-FILE_img0000001')}"])

    def test_at_most_fifty_files_are_named_and_all_are_counted(self):
        database = FakeDatabase()
        entries = [entry(f"FILE_TEXT{index:06d}", f"notes {index}.jpg") for index in range(60)]
        self.assertEqual(self.run_import(database, FakeDrive(entries)), "done")
        result = database.named("finish_gallery_import")[0]["p_result"]
        self.assertEqual((result["found"], result["skipped"], len(result["notes"])), (60, 60, 50))
        self.assertEqual(result["notes"][0], {"name": "notes 0.jpg", "reason": "not_a_photo"})

    def test_out_of_time_what_is_ready_is_put_and_the_import_is_left_for_a_later_run(self):
        ticks = iter(range(0, 100000, 10))
        database = FakeDatabase()
        entries = [entry(f"FILE_img{index:07d}", f"IMG_{index}.jpg") for index in range(1, 11)]
        self.assertEqual(self.run_import(database, FakeDrive(entries), clock=lambda: next(ticks), until=45, batch=4), "left")
        self.assertGreater(len(database.shown), 0)
        self.assertLess(len(database.shown), 10)
        self.assertEqual(database.pending, {})
        self.assertEqual(database.named("finish_gallery_import"), [])

    def test_the_database_hears_of_a_long_import_while_files_are_only_being_passed_over(self):
        ticks = iter(range(0, 1000000, 40))
        database = FakeDatabase()
        entries = [entry(f"FILE_TEXT{index:06d}", f"notes {index}.jpg") for index in range(30)]
        self.assertEqual(self.run_import(database, FakeDrive(entries), clock=lambda: next(ticks)), "done")
        self.assertGreater(len(database.named("progress_gallery_import")), 5)
        # A stop is noticed that way too.
        ticks = iter(range(0, 1000000, 40))
        database = FakeDatabase()

        def stop_at_the_third_word(name, **arguments):
            if name == "progress_gallery_import" and len(database.named(name)) == 2:
                database.status = "stopped"
            return FakeDatabase.call(database, name, **arguments)

        database.call = stop_at_the_third_word
        drive = FakeDrive(entries)
        self.assertEqual(self.run_import(database, drive, clock=lambda: next(ticks)), "stopped")
        self.assertLess(len(drive.read), 30)


class MainTest(unittest.TestCase):
    def run_main(self, arguments, environ):
        lines = []
        code = importer.main(arguments, environ, lines.append)
        return code, lines

    def test_without_its_secrets_nothing_is_imported_and_nothing_fails(self):
        for environ in ({}, {"GALLERY_IMPORT_TOKEN": TOKEN}, {"GOOGLE_DRIVE_API_KEY": DRIVE_KEY}, {"GALLERY_IMPORT_TOKEN": "", "GOOGLE_DRIVE_API_KEY": ""},
                        {"GOOGLE_DRIVE_SERVICE_ACCOUNT": account_file()}, {"GOOGLE_DRIVE_SERVICE_ACCOUNT": account_file(), "GOOGLE_DRIVE_API_KEY": DRIVE_KEY}):
            code, lines = self.run_main(["--database", "https://db.invalid", "--database-key", "K"], environ)
            self.assertEqual(code, 0)
            self.assertEqual(lines, ["import_gallery_photos: GALLERY_IMPORT_TOKEN is not set, or neither GOOGLE_DRIVE_SERVICE_ACCOUNT nor GOOGLE_DRIVE_API_KEY is; "
                                     "nothing is imported"])

    def test_an_unexpected_error_is_named_by_its_kind_and_its_line_and_by_nothing_it_says(self):
        # What an error says can hold a file's id or name. The output is a public log.
        class Taken:
            def __init__(self, *_):
                self.jobs = [{"import": "c04c0000-0000-4000-8000-000000000001", "folder": "E2EFOLDER_invented_0001", "resource_key": None, "files": []}]

            def call(self, name, **_):
                return self.jobs.pop() if name == "claim_gallery_import" and self.jobs else None

        def broken(*_, **__):
            raise KeyError("INVENTED_FILE_ID_0001 invented-name.jpg")

        lines = []
        with mock.patch.dict(sys.modules, {"PIL": types.ModuleType("PIL")}), mock.patch.object(importer, "heic", lambda: False), \
                mock.patch.object(importer, "Database", Taken), mock.patch.object(importer, "Drive", lambda *_, **__: None), \
                mock.patch.object(importer, "run_import", broken):
            code = importer.main(["--database", "https://database.invalid", "--database-key", "invented-public-key"],
                                 {"GALLERY_IMPORT_TOKEN": "invented-token", "GOOGLE_DRIVE_API_KEY": "invented-key"}, lines.append)
        self.assertEqual(code, 1)
        self.assertEqual(lines[1:3], ["import_gallery_photos: Drive is read with the key alone, without signing in", "import_gallery_photos: import 1 taken"])
        self.assertRegex(lines[-1], r"^import_gallery_photos: stopped by an unexpected KeyError at line \d+; an import that was taken is left for a later run$")
        printed = "\n".join(lines)
        for word in ("INVENTED_FILE", "invented-name", "E2EFOLDER", "invented-token", "invented-key", "Traceback"):
            self.assertNotIn(word, printed)

    def test_once_drive_is_closed_to_a_run_it_takes_no_further_import(self):
        asked = []

        class Queue:
            def __init__(self, *_):
                self.jobs = [{"import": f"c04c0000-0000-4000-8000-00000000000{index}", "folder": "FOLDER_invented_0001", "resource_key": None, "files": []}
                             for index in (2, 1)]

            def call(self, name, **_):
                asked.append(name)
                return self.jobs.pop() if name == "claim_gallery_import" and self.jobs else None

        taken = []

        def closes(job, database, drive, **options):
            taken.append((job["import"], options["pauses"]))
            drive.closed = True
            return "closed"

        lines = []
        with mock.patch.dict(sys.modules, {"PIL": types.ModuleType("PIL")}), mock.patch.object(importer, "heic", lambda: False), \
                mock.patch.object(importer, "Database", Queue), mock.patch.object(importer, "Drive", lambda *_, **__: types.SimpleNamespace(closed=False)), \
                mock.patch.object(importer, "run_import", closes):
            code = importer.main(["--database", "https://database.invalid", "--database-key", "invented-public-key", "--pauses", "1,2.5"],
                                 {"GALLERY_IMPORT_TOKEN": "invented-token", "GOOGLE_DRIVE_API_KEY": "invented-key"}, lines.append)
        self.assertEqual(code, 0)
        self.assertEqual(taken, [("c04c0000-0000-4000-8000-000000000001", (1.0, 2.5))], "one import, with the waits that were named")
        self.assertEqual(asked, ["claim_gallery_import"], "the second import is left for a later run")
        self.assertEqual(lines[-3:], ["import_gallery_photos: import 1 ended as closed", "import_gallery_photos: Drive is closed to this run; it takes no further import",
                                      "import_gallery_photos: 1 import(s) taken"])

    def test_the_waits_are_five_thirty_and_ninety_seconds_and_other_ones_must_be_sensible(self):
        self.assertEqual(importer.BUSY_PAUSES, (5, 30, 90))
        self.assertEqual(importer.DOWNLOAD_SECONDS, 240)
        for bad in ("1,2,3,4,5,6,7", "-1", "601", "soon"):
            lines = []
            self.assertEqual(importer.main(["--database", "https://database.invalid", "--database-key", "invented-public-key", "--pauses", bad], {}, lines.append), 1, bad)
            self.assertTrue(lines and lines[0].startswith("import_gallery_photos: "), bad)

    def test_what_it_prints_is_written_at_once(self):
        with mock.patch("builtins.print") as printed:
            importer.say("import: 4 added so far")
        printed.assert_called_once_with("import: 4 added so far", flush=True)
        self.assertIs(importer.main.__defaults__[-1], importer.say)

    def signed(self, environ, token_answer, argv=()):
        """main, with an importer's token, no import waiting, and a place to sign in that answers `token_answer`: (code, lines, what was asked there)."""
        asked = []

        def sign_in(method, url, headers=None, body=None, timeout=60, most=None, **_):
            asked.append(url)
            return token_answer

        class Nothing:
            def __init__(self, *_):
                pass

            def call(self, name, **_):
                return None

        lines = []
        with mock.patch.dict(sys.modules, {"PIL": types.ModuleType("PIL")}), mock.patch.object(importer, "heic", lambda: False), \
                mock.patch.object(importer, "Database", Nothing), mock.patch.object(importer, "fetch", sign_in), mock.patch.object(importer.time, "sleep", no_sleep):
            # Account takes `fetch` as a default when the class is made: hand it the stand-in.
            with mock.patch.object(importer.Account.__init__, "__defaults__", (importer.SIGN_IN, sign_in, no_sleep, importer.time.time)):
                code = importer.main(["--database", "https://database.invalid", "--database-key", "invented-public-key", *argv],
                                     {"GALLERY_IMPORT_TOKEN": "invented-token", **environ}, lines.append)
        return code, lines, asked

    def test_with_a_service_account_it_signs_in_and_says_so_and_names_nothing_of_the_account(self):
        token = json.dumps({"access_token": "ya29.invented-access-token_0001", "expires_in": 3599}).encode()
        code, lines, asked = self.signed({"GOOGLE_DRIVE_SERVICE_ACCOUNT": account_file(), "GOOGLE_DRIVE_API_KEY": "invented-key"}, (200, token))
        self.assertEqual((code, asked), (0, ["https://oauth2.googleapis.com/token"]))
        self.assertEqual(lines[1:], ["import_gallery_photos: signed in to Drive as the service account", "import_gallery_photos: 0 import(s) taken"])
        # The service account alone is enough; and another place to sign in can be named (a stand-in, in tests).
        code, lines, asked = self.signed({"GOOGLE_DRIVE_SERVICE_ACCOUNT": account_file()}, (200, token), ["--sign-in", "http://127.0.0.1:9002/token"])
        self.assertEqual((code, asked, lines[1]), (0, ["http://127.0.0.1:9002/token"], "import_gallery_photos: signed in to Drive as the service account"))
        for line in lines:
            for secret in ("ya29", "invented-project", "calblue-invented", "invented-token", "invented-key", "BEGIN", "MII"):
                self.assertNotIn(secret, line)

    def test_when_signing_in_fails_it_says_why_and_reads_with_the_key_or_stops_without_one(self):
        refusal = (400, json.dumps({"error": "invalid_grant", "error_description": "Invalid JWT Signature for invented-project"}).encode())
        code, lines, _ = self.signed({"GOOGLE_DRIVE_SERVICE_ACCOUNT": account_file(), "GOOGLE_DRIVE_API_KEY": "invented-key"}, refusal)
        self.assertEqual((code, lines[1]), (0, "import_gallery_photos: signing in to Drive failed (invalid_grant); it is read with the key"))
        code, lines, _ = self.signed({"GOOGLE_DRIVE_SERVICE_ACCOUNT": account_file()}, refusal)
        self.assertEqual((code, lines[1:]), (1, ["import_gallery_photos: signing in to Drive failed (invalid_grant); nothing is imported"]))
        # A key file that is none: said in words that hold nothing of it; with a key the import goes on without signing in.
        code, lines, asked = self.signed({"GOOGLE_DRIVE_SERVICE_ACCOUNT": account_file(private_key="invented"), "GOOGLE_DRIVE_API_KEY": "invented-key"}, refusal)
        self.assertEqual((code, asked), (0, []))
        self.assertEqual(lines[:1] + lines[2:3], ["import_gallery_photos: GOOGLE_DRIVE_SERVICE_ACCOUNT cannot be used (no private key)",
                                                  "import_gallery_photos: Drive is read with the key alone, without signing in"])
        code, lines, _ = self.signed({"GOOGLE_DRIVE_SERVICE_ACCOUNT": "not a key file"}, refusal)
        self.assertEqual((code, lines), (1, ["import_gallery_photos: GOOGLE_DRIVE_SERVICE_ACCOUNT cannot be used (not the key file of a service account)"]))
        for line in lines:
            self.assertNotIn("invented", line)

    def test_a_tree_without_the_apps_configuration_says_so(self):
        code, lines = self.run_main(["--root", str(ROOT / "tests"), "--waiting"], {})
        self.assertEqual(code, 1)
        self.assertEqual(len(lines), 1)
        self.assertNotIn("waiting=", lines[0])


class WorkflowTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.workflow = (ROOT / ".github/workflows/import-gallery-photos.yml").read_text(encoding="utf-8")

    def test_only_the_schedule_and_a_manual_run_start_it(self):
        events = self.workflow.split("\non:\n", 1)[1].split("\npermissions:", 1)[0]
        self.assertEqual(re.findall(r"^  ([a-z_]+):", events, re.M), ["schedule", "workflow_dispatch"])
        self.assertEqual(re.findall(r"cron: '([^']+)'", events), ["4-59/10 * * * *"])

    def test_it_reads_the_repository_only_and_forks_do_not_run_it(self):
        permissions = self.workflow.split("\npermissions:\n", 1)[1].split("\njobs:", 1)[0]
        self.assertEqual(permissions.strip(), "contents: read")
        self.assertIn("if: github.repository == 'henryoier/calblue-website'", self.workflow)
        self.assertIn("persist-credentials: false", self.workflow)
        self.assertIn("timeout-minutes: 300", self.workflow)
        # No two runs wait on each other: a run that waits and is passed over is cancelled, and that emails the owner.
        self.assertNotIn("concurrency:", self.workflow)

    def test_the_secrets_reach_one_step_and_no_step_can_fail_the_run(self):
        steps = re.split(r"\n      - name: ", self.workflow.split("\n    steps:\n", 1)[1])
        names = [step.splitlines()[0].replace("      - name: ", "").strip() for step in steps]
        self.assertEqual(names, ["Check out source", "Ask whether an import waits", "Set up Python for the importer", "Install what reads pictures", "Import"])
        self.assertEqual(sorted(set(re.findall(r"secrets\.([A-Z_]+)", self.workflow))), ["GALLERY_IMPORT_TOKEN", "GOOGLE_DRIVE_API_KEY", "GOOGLE_DRIVE_SERVICE_ACCOUNT"])
        for step in steps[:-1]:
            self.assertNotIn("secrets.", step)
            self.assertNotIn("env:", step)
        self.assertEqual(steps[-1].count("secrets."), 3)
        # The two steps that use an action go on when the action fails; every command ends in a warning instead of a failure.
        for step in steps:
            if "uses: " in step:
                self.assertIn("continue-on-error: true", step, step.splitlines()[0])
        self.assertEqual(re.findall(r"uses: (\S+)", self.workflow), ["actions/checkout@v4", "actions/setup-python@v5"])
        self.assertIn("|| true)", steps[1])
        self.assertIn('|| echo "::warning::', steps[3])
        self.assertIn('|| echo "::warning::', steps[4])
        # Nothing is installed and no secret is read unless an import waits.
        for step in steps[2:]:
            self.assertIn("if: steps.waiting.outputs.waiting == 'true'", step, step.splitlines()[0])
        self.assertNotIn("if:", steps[1])
        # What reads pictures is installed in the versions the importer was tried with.
        self.assertEqual(re.findall(r"'([a-z-]+==[0-9.]+)'", steps[3]), ["pillow==11.3.0", "pillow-heif==1.1.1"])
        self.assertEqual(re.findall(r"python3 -B scripts/import_gallery_photos\.py(?: --waiting)?", self.workflow),
                         ["python3 -B scripts/import_gallery_photos.py --waiting", "python3 -B scripts/import_gallery_photos.py"])


@unittest.skipUnless(Image is not None, "Pillow is not installed here; the pictures are tried where it is")
class PicturesTest(unittest.TestCase):
    """With Pillow: invented pictures (bands of colour with a white corner where the camera had its top left)."""

    @staticmethod
    def picture(width, height, mode="RGB"):
        from PIL import ImageDraw
        image = Image.new(mode, (width, height), (11, 42, 91) if mode == "RGB" else (11, 42, 91, 255))
        draw = ImageDraw.Draw(image)
        for band in range(8):
            draw.rectangle([0, band * height // 8, width, (band + 1) * height // 8], fill=(11 + band * 30, 42 + band * 20, 91))
        draw.rectangle([width // 16, height // 16, width // 4, height // 5], fill=(255, 255, 255))
        return image

    @staticmethod
    def saved(image, kind, **options):
        out = io.BytesIO()
        image.save(out, kind, **options)
        return out.getvalue()

    def test_a_jpegs_full_copy_is_its_own_picture_and_the_small_copy_stands_the_right_way_up(self):
        plain = self.saved(self.picture(3000, 2000), "JPEG", quality=90)
        self.assertEqual(plain[:4], b"\xff\xd8\xff\xe0")
        jfif_end = 4 + int.from_bytes(plain[4:6], "big")
        notes = orientation_part(6)[4:] + b"INVENTED-CAMERA GPS 37.0000 N 122.0000 W INVENTED-PLACE"
        camera = b"\xff\xe1" + (len(notes) + 2).to_bytes(2, "big") + notes
        original = plain[:jfif_end] + camera + plain[jfif_end:] + b"INVENTED-CLIP-APPENDED-AFTER-THE-PICTURE " * 400
        full, small = importer.prepare(original, "IMG_0001.JPG", "image/jpeg")
        self.assertEqual(full, plain[:jfif_end] + orientation_part(6) + plain[jfif_end:], "the file's own picture, with which way up it is, and nothing else")
        for gone in (b"INVENTED-CAMERA", b"GPS", b"INVENTED-CLIP"):
            self.assertNotIn(gone, full)
        # The same pixels: the cleaned file decodes to exactly what the original decodes to.
        self.assertEqual(Image.open(io.BytesIO(full)).tobytes(), Image.open(io.BytesIO(original)).tobytes())
        shown = Image.open(io.BytesIO(small))
        self.assertEqual((shown.format, shown.size), ("JPEG", (800, 1200)), "turned upright, its longer side 1200")
        # The white corner was at the camera's top left; held upright that is the picture's top right.
        self.assertGreater(min(shown.convert("RGB").getpixel((700, 180))), 235)
        self.assertLess(min(shown.convert("RGB").getpixel((100, 180))), 200)
        self.assertNotIn(b"Exif", small, "the small copy is drawn the right way up and says nothing else")
        self.assertLessEqual(len(small), importer.LIMITS["thumb"])

    def test_a_small_jpeg_keeps_its_size_and_a_png_becomes_a_jpeg_of_its_size_on_white(self):
        level = self.saved(self.picture(1000, 700), "JPEG", quality=88)
        full, small = importer.prepare(level)
        self.assertEqual(full, level, "nothing beside the picture: the file as it is")
        self.assertEqual(Image.open(io.BytesIO(small)).size, (1000, 700))
        clear = self.picture(800, 600, "RGBA")
        clear.putpixel((400, 300), (0, 0, 0, 0))
        from PIL import ImageDraw
        ImageDraw.Draw(clear).rectangle([300, 400, 500, 500], fill=(0, 0, 0, 0))
        full, small = importer.prepare(self.saved(clear, "PNG"), "poster.png", "image/png")
        whole = Image.open(io.BytesIO(full))
        self.assertEqual((whole.format, whole.size, whole.mode), ("JPEG", (800, 600), "RGB"))
        self.assertGreater(min(whole.getpixel((400, 450))), 240, "what was clear is white")
        self.assertEqual(Image.open(io.BytesIO(small)).size, (800, 600))

    def test_a_heic_becomes_a_jpeg_of_its_size_where_heic_is_read(self):
        if not importer.heic():
            self.skipTest("pillow-heif is not installed here; a HEIC is then passed over as not a photo")
        original = self.saved(self.picture(1600, 1200), "HEIF", quality=90)
        self.assertEqual(original[4:12], b"ftypheic")
        full, small = importer.prepare(original, "IMG_0005.HEIC", "image/heic")
        whole = Image.open(io.BytesIO(full))
        self.assertEqual((whole.format, whole.size, whole.mode), ("JPEG", (1600, 1200), "RGB"))
        self.assertGreater(min(whole.getpixel((250, 150))), 235, "the white corner is where the picture has it")
        self.assertLess(min(whole.getpixel((1200, 150))), 200)
        self.assertEqual(Image.open(io.BytesIO(small)).size, (1200, 900))

    def test_what_is_not_a_picture_or_is_too_large_is_passed_over_with_the_reason(self):
        for data, reason in ((b"INVENTED NOTES, NOT A PICTURE\n" * 40, "not_a_photo"), (b"", "not_a_photo"), (b"\xff\xd8\xff\xd9", "not_a_photo"),
                             (b"x" * (importer.LIMITS["full"] * 2 + 1), "too_large")):
            with self.assertRaises(importer.Skip) as raised:
                importer.prepare(data)
            self.assertEqual(raised.exception.code, reason)
        # A JPEG whose structure is whole but whose picture cannot be decoded is not put anywhere.
        with self.assertRaises(importer.Skip) as raised:
            importer.prepare(file(SOI, JFIF, TABLES, frame(800, 600), CODES, SCAN, DATA, EOI))
        self.assertIn(raised.exception.code, ("not_a_photo", "cannot_convert"))

    def test_a_picture_with_its_own_colours_is_shown_in_the_webs(self):
        from PIL import ImageCms
        wide = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
        with_profile = self.saved(self.picture(1600, 1200), "JPEG", quality=90, icc_profile=wide)
        full, small = importer.prepare(with_profile)
        self.assertIn(b"ICC_PROFILE", full, "the full-size copy keeps its colour profile")
        self.assertNotIn(b"ICC_PROFILE", small, "the small copy is in the web's own colours and needs none")
        self.assertEqual(Image.open(io.BytesIO(small)).size, (1200, 900))


if __name__ == "__main__":
    unittest.main()
