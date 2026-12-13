"""The public gallery reads the albums photographers add from the club's database.

Offline checks of how the pages are wired and of what the script may do. What the script draws is
tested in a real browser (app/tests/public-gallery.test.js) and end to end.
"""

import json
from pathlib import Path
import re
import unittest


ROOT = Path(__file__).resolve().parents[1]
SCRIPT = (ROOT / "gallery-albums.js").read_text(encoding="utf-8")
START = (ROOT / "gallery-albums-start.js").read_text(encoding="utf-8")
ANY = ROOT / "gallery-album.html"
BEFORE = sorted(path for path in ROOT.glob("gallery-*.html") if path != ANY)
# Every sentence the script puts on a page, as it is written in the script.
SENTENCES = ("Photos by", "Complete album →", "Latest albums", "New", "Competition", "Expanded match photograph", "Album not found", "Album not loaded",
             "This album is not in the gallery. It may have been taken down.",
             "The album could not be loaded. Check your connection and reload the page.")


def loads(page):
    """The script files a page loads, in order, each with its kind: 'defer', 'module' or ''."""
    found = []
    for attributes in re.findall(r"<script\b([^>]*)>", page.read_text(encoding="utf-8")):
        source = re.search(r'src="([^"?]+)', attributes)
        if source:
            found.append((source[1], "module" if 'type="module"' in attributes else "defer" if "defer" in attributes.split() else ""))
    return found


class PublicGalleryAlbumsTest(unittest.TestCase):
    def test_the_gallery_page_and_every_album_page_start_the_script(self):
        self.assertEqual(len(BEFORE), 19)
        for page in [ROOT / "gallery.html", ANY, *BEFORE]:
            with self.subTest(page=page.name):
                files = loads(page)
                names = [name for name, _ in files]
                for name, kind in (("media-config.js", "defer"), ("gallery-albums.js", "defer"), ("gallery-albums-start.js", "module"), ("script.js", "defer")):
                    self.assertEqual(files.count((name, kind)), 1, f"{page.name} should load {name} once, as {kind}")
                # The photos' address first, then the script, then what starts it; the lightbox after them.
                order = [names.index(name) for name in ("media-config.js", "gallery-albums.js", "gallery-albums-start.js", "script.js")]
                self.assertEqual(order, sorted(order), names)
        for page in BEFORE:
            # A page of an album of before draws its own photos first.
            names = [name for name, _ in loads(page)]
            self.assertLess(names.index("album.js"), names.index("gallery-albums.js"), page.name)
        self.assertNotIn("album.js", [name for name, _ in loads(ANY)])
        # No other page asks the database.
        for page in sorted(ROOT.glob("*.html")):
            if page.name != "gallery.html" and not page.name.startswith("gallery-"):
                self.assertNotIn("gallery-albums", page.read_text(encoding="utf-8"), page.name)

    def test_the_page_for_any_album_is_an_album_page_without_an_album(self):
        page = ANY.read_text(encoding="utf-8")
        tiger = (ROOT / "gallery-tiger.html").read_text(encoding="utf-8")
        part = lambda text, tag: text[text.index(f"<{tag}"):text.index(f"</{tag}>")]
        for tag in ("header", "footer"):
            self.assertEqual(part(page, tag), part(tiger, tag), f"the {tag} should be the one of every album page")
        self.assertIn('<main id="main" data-album-page="" data-album-source="database" data-album-state="loading">', page)
        self.assertIn('<meta name="robots" content="noindex" />', page)
        self.assertNotIn('rel="canonical"', page)
        for name in ("eyebrow", "title", "credit", "count", "message", "grid", "note"):
            self.assertEqual(page.count(f"data-album-{name}"), 1, name)
        self.assertRegex(page, r'<h1 translate="no" data-album-title></h1>')
        self.assertRegex(page, r'<p class="album-credit" data-album-credit hidden></p>')
        self.assertRegex(page, r'<p class="album-message" data-album-message role="status">Loading the album…</p>')
        self.assertIn("data-lightbox", page)
        # Nothing of the album it was written from is left in it.
        for word in ("Tiger", "tiger", "135", "May 24", "Drive"):
            self.assertNotIn(word, page, word)
        # A page of an album of before is not drawn from the database.
        for other in BEFORE:
            self.assertNotIn("data-album-source", other.read_text(encoding="utf-8"), other.name)

    def test_the_script_writes_text_and_never_markup(self):
        for word in ("innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "DOMParser", "eval(", "new Function", "setAttribute('on", "srcdoc"):
            self.assertNotIn(word, SCRIPT, word)
        # A link and a picture's address are built from a folder's name the script has checked, and from nothing else.
        self.assertEqual(SCRIPT.count("setAttribute('href'"), 3)
        self.assertIn("card.setAttribute('href', href);", SCRIPT)
        self.assertIn("link.setAttribute('href', '#latest-albums');", SCRIPT)
        # The section that is made for a competition: its id holds the name's letters and digits, and nothing else of what was typed.
        self.assertIn("link.setAttribute('href', `#${section.id}`);", SCRIPT)
        self.assertIn("const word = key.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'competition';", SCRIPT)
        self.assertIn("for (let more = 2; documentRef.getElementById(id); more += 1) id = `added-${word}-${more}`;", SCRIPT)
        self.assertIn("const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;", SCRIPT)
        self.assertIn("if (!line(slug, 80) || !SLUG.test(slug) || !whole(number, MOST_PHOTOS) || (kind !== 'thumb' && kind !== 'full')) return '';", SCRIPT)

    def test_the_script_asks_as_a_visitor_and_reads_nothing_of_a_signed_in_member(self):
        # The members app is on the same origin: its session is in that origin's storage. This script must not touch it.
        for word in ("localStorage", "sessionStorage", "document.cookie", "indexedDB", "supabase.auth", "access_token", "credentials"):
            self.assertNotIn(word, SCRIPT + START, word)
        self.assertEqual(re.findall(r"ask\(api, '([a-z_]+)'", SCRIPT), ["gallery_album", "list_gallery_albums"])
        self.assertEqual(SCRIPT.count("root.fetch("), 1)
        self.assertIn("headers: { apikey: api.key, Authorization: `Bearer ${api.key}`, 'Content-Type': 'application/json' },", SCRIPT)
        # Both functions are the ones the database gives everyone (migration 0019), and they still are after 0021.
        albums = (ROOT / "supabase/migrations/0019_gallery_albums.sql").read_text(encoding="utf-8")
        for name in ("list_gallery_albums()", "gallery_album(text)"):
            self.assertIn(f"grant execute on function public.{name} to anon, authenticated;", albums, name)

    def test_what_starts_the_script_uses_the_apps_public_address_and_key_on_the_clubs_site_only(self):
        self.assertIn("import { SUPABASE_ANON_KEY, SUPABASE_URL } from './app/config.js';", START)
        self.assertIn("const HOSTS = ['calbluefc.com', 'www.calbluefc.com', 'localhost'];", START)
        self.assertIn("if (window.CalBlueAlbums && HOSTS.includes(window.location.hostname)) {", START)
        self.assertIn("window.CalBlueAlbums.start({ url: SUPABASE_URL, key: SUPABASE_ANON_KEY })", START)
        self.assertEqual(len(re.findall(r"^import ", START, re.M)), 1)
        config = (ROOT / "app/config.js").read_text(encoding="utf-8")
        self.assertRegex(config, r'export const SUPABASE_URL = "https://[a-z0-9]+\.supabase\.co";')
        self.assertRegex(config, r'export const SUPABASE_ANON_KEY = "[^"]+";')

    def test_every_sentence_the_script_shows_has_chinese(self):
        dictionary = (ROOT / "i18n/zh.js").read_text(encoding="utf-8")
        samples = {english: chinese for english, chinese in json.loads((ROOT / "i18n/tests/samples.json").read_text(encoding="utf-8"))["text"]}
        for sentence in SENTENCES:
            with self.subTest(sentence=sentence):
                self.assertIn(f"'{sentence}'", SCRIPT, "the script no longer shows this sentence: take it off this list")
                plain = sentence[:-2] if sentence.endswith(" →") else sentence
                self.assertIn(f'"{plain}": "', dictionary)
        # Sentences with a number or a day in them are held by a sample each.
        for sample in ("2 albums • 57 photos", "1 album • 1 photo", "1 photo.", "December 6, 2026 • 2026 Kylin Cup", "Open photo 2 of 3"):
            self.assertIn(sample, samples, sample)
        # And the list above is every sentence: no other quoted text with a space and a capital stands in the script.
        quoted = set(re.findall(r"'([A-Z][^'\n]* [^'\n]*)'", SCRIPT))
        self.assertEqual(quoted - set(SENTENCES), set(), "a sentence the script shows is not on this test's list")

    def test_the_styles_the_script_needs_are_there(self):
        styles = (ROOT / "styles.css").read_text(encoding="utf-8")
        for rule in (".album-hero-any h1 {", ".album-credit[hidden], .album-message[hidden] { display: none; }", ".album-message {", ".album-card-credit {",
                     '[data-album-state="missing"] .gallery-heading, [data-album-state="failed"] .gallery-heading,'):
            self.assertIn(rule, styles, rule)


if __name__ == "__main__":
    unittest.main()
