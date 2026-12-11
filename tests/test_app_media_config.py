"""The members app and the public site read the gallery's photos from the same place."""

from pathlib import Path
import re
import unittest


ROOT = Path(__file__).resolve().parents[1]


class AppMediaConfigTest(unittest.TestCase):
    def test_the_app_reads_photos_from_where_the_public_site_does(self):
        site = re.search(r"baseUrl:\s*'([^']+)'", (ROOT / "media-config.js").read_text(encoding="utf-8"))
        app = re.findall(r'^export const MEDIA_BASE_URL = "([^"]*)";$', (ROOT / "app/config.js").read_text(encoding="utf-8"), re.M)
        self.assertIsNotNone(site, "media-config.js no longer says where the photos are served from")
        self.assertEqual(len(app), 1, "app/config.js must say once where the photos are served from")
        self.assertEqual(app[0], site[1])
        # The album view asks for "<base>/gallery/<slug>/thumb/NNN.jpg": an https address, without a slash at its end.
        self.assertRegex(app[0], r"^https://[a-z0-9.-]+$")

    def test_the_app_builds_a_photos_address_as_the_public_site_does(self):
        album = (ROOT / "album.js").read_text(encoding="utf-8")
        gallery = (ROOT / "app/js/gallery.js").read_text(encoding="utf-8")
        # The public site: gallery/<slug>/thumb/<three digits>.jpg and .../full/...
        self.assertRegex(album, r"gallery/\$\{slug\}/thumb/\$\{number\}\.jpg")
        self.assertIn("padStart(3, '0')", album)
        self.assertIn('return `gallery/${slug}/${kind}/${String(number).padStart(3, "0")}.jpg`;', gallery)


if __name__ == "__main__":
    unittest.main()
