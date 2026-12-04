"""What a chat app or a phone's share menu is told about the members app.

A link to the app is shared in chats. The reader of such a link (a chat app's server, a phone's
share menu) fetches app/index.html as it is served and runs no script, so the name, the line and
the picture of the card are written into that file. These tests read the file and the picture.
"""

import html.parser
import pathlib
import struct
import unittest


ROOT = pathlib.Path(__file__).resolve().parents[1]
PAGE = ROOT / "app" / "index.html"
SITE = "https://calbluefc.com/"


class Head(html.parser.HTMLParser):
    """The meta and link tags of a page's head, and its title."""

    def __init__(self):
        super().__init__()
        self.meta, self.links, self.title, self.in_head, self.in_title = {}, [], "", False, False

    def handle_starttag(self, tag, attributes):
        attributes = dict(attributes)
        if tag == "head":
            self.in_head = True
        elif tag == "title" and self.in_head:
            self.in_title = True
        elif tag == "meta" and self.in_head:
            key = attributes.get("property") or attributes.get("name")
            if key:
                self.meta.setdefault(key, []).append(attributes.get("content"))
        elif tag == "link" and self.in_head:
            self.links.append(attributes)

    def handle_endtag(self, tag):
        if tag == "head":
            self.in_head = False
        elif tag == "title":
            self.in_title = False

    def handle_data(self, data):
        if self.in_title:
            self.title += data


def picture_size(path):
    """(kind, width, height) of a PNG or a JPEG, read from its own header."""
    data = pathlib.Path(path).read_bytes()
    if data[:8] == b"\x89PNG\r\n\x1a\n" and data[12:16] == b"IHDR":
        return ("png",) + struct.unpack(">II", data[16:24])
    if data[:2] == b"\xff\xd8":
        position = 2
        while position + 9 < len(data):
            if data[position] != 0xFF:
                position += 1
                continue
            marker = data[position + 1]
            if marker in (0xD8, 0x01) or 0xD0 <= marker <= 0xD7:
                position += 2
                continue
            length = struct.unpack(">H", data[position + 2:position + 4])[0]
            # A start-of-frame marker holds the picture's height and width.
            if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
                height, width = struct.unpack(">HH", data[position + 5:position + 9])
                return ("jpeg", width, height)
            position += 2 + length
    raise AssertionError(f"{path} is neither a PNG nor a JPEG this test can read")


class AppShareCardTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.head = Head()
        cls.head.feed(PAGE.read_text(encoding="utf-8"))

    def one(self, key):
        values = self.head.meta.get(key, [])
        self.assertEqual(len(values), 1, f"{key} must be given once, found {len(values)}")
        self.assertTrue(values[0] and values[0].strip(), key)
        return values[0]

    def test_the_card_has_a_name_a_line_and_a_picture(self):
        self.assertEqual(self.one("og:type"), "website")
        self.assertEqual(self.one("og:site_name"), "CalBlue Soccer Club")
        title = self.one("og:title")
        self.assertIn("CalBlue", title)
        self.assertLessEqual(len(title), 40, "a chat card cuts a long title")
        description = self.one("og:description")
        self.assertEqual(self.one("description"), description, "readers that know no og tags are told the same")
        self.assertLessEqual(len(description), 90)
        # The card is read by people who read Chinese and people who read English.
        for text in (title, description):
            self.assertRegex(text, r"[\u4e00-\u9fff]", text)
            self.assertRegex(text, r"[A-Za-z]{4}", text)

    def test_the_picture_is_a_whole_address_to_a_file_of_this_site(self):
        address = self.one("og:image")
        self.assertTrue(address.startswith(SITE), "such readers follow no relative address, and no other site is named")
        self.assertNotIn("?", address)
        file = ROOT / address[len(SITE):]
        self.assertTrue(file.is_file(), f"{address} is not a file of this site")
        kind, width, height = picture_size(file)
        self.assertEqual(kind, "jpeg")
        self.assertEqual((str(width), str(height)), (self.one("og:image:width"), self.one("og:image:height")))
        self.assertEqual(width, height, "a square picture survives the square thumbnail of a chat card")
        self.assertGreaterEqual(width, 300, "smaller pictures are passed over")
        self.assertLessEqual(file.stat().st_size, 300 * 1024, "a heavy picture times out and the card has none")

    def test_the_card_names_no_address_of_its_own(self):
        # Every address of the app is served this one file. An og:url would tell a reader that each
        # session's link is "really" the app's front page.
        self.assertNotIn("og:url", self.head.meta)

    def test_the_phone_icon_is_the_crest(self):
        icons = [link for link in self.head.links if link.get("rel") == "apple-touch-icon"]
        self.assertEqual(len(icons), 1)
        file = (PAGE.parent / icons[0]["href"]).resolve()
        self.assertTrue(file.is_file(), icons[0]["href"])
        self.assertEqual(picture_size(file), ("png", 180, 180))
        self.assertLessEqual(file.stat().st_size, 60 * 1024)

    def test_the_page_is_still_kept_out_of_search_results_and_sends_no_referrer(self):
        self.assertEqual(self.one("robots"), "noindex")
        self.assertEqual(self.one("referrer"), "no-referrer")
        self.assertEqual(self.head.title, "CalBlue — members", "the title the app starts with; the app renames it for each page")

    def test_the_reader_of_pictures_reads_both_kinds(self):
        self.assertEqual(picture_size(ROOT / "assets" / "calblue-logo-web.jpg"), ("jpeg", 800, 800))
        self.assertEqual(picture_size(ROOT / "assets" / "calblue-crest-180.png"), ("png", 180, 180))
        with self.assertRaises(AssertionError):
            picture_size(PAGE)


if __name__ == "__main__":
    unittest.main()
