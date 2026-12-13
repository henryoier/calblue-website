"""scripts/build_gallery_albums.py: the static pages of the albums photographers added.

Every album here is invented. Nothing is asked of a database: the answers are written in the tests.
"""

import contextlib
import importlib.util
import io
import json
from pathlib import Path
import re
import shutil
import sys
import tempfile
import unittest
import urllib.error


ROOT = Path(__file__).resolve().parents[1]


def load(name):
    sys.path.insert(0, str(ROOT / "scripts"))
    try:
        spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / f"{name}.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module
    finally:
        sys.path.remove(str(ROOT / "scripts"))


BUILD = load("build_gallery_albums")
NEWS = load("build_news")
MEDIA = "https://pub-b8191960f89b4ae5905ae36de27a508e.r2.dev"
BEFORE = {"slug": "tiger", "title": "CalBlue vs Tiger", "competition": "2026 NCCSF", "played_on": "2026-05-24", "photos": 135, "cover": 127,
          "legacy": True, "credit": None}
FIRST = {"slug": "2026-12-06-calblue-vs-invented-united", "title": "CalBlue vs Invented United", "competition": "Invented Cup", "played_on": "2026-12-06",
         "photos": 3, "cover": 2, "legacy": False, "credit": "Pat Example, Sam Example"}
SECOND = {"slug": "2026-12-05-invented-album-5", "title": "Invented Album 5", "competition": None, "played_on": "2026-12-05", "photos": 1, "cover": 7,
          "legacy": False, "credit": None}
TYPED = {**FIRST, "slug": "2026-12-04-typed", "title": 'Typed <b>&"x"', "competition": "<i>Cup</i>", "credit": "O'Neil & <Co>", "played_on": "2026-12-04"}
# Albums whose competition has a section on the gallery page.
LEAGUE = {"slug": "2026-12-06-calblue-vs-invented-rovers", "title": "CalBlue vs Invented Rovers", "competition": "2026 SWPL Pacific Premier League",
          "played_on": "2026-12-06", "photos": 198, "cover": 87, "legacy": False, "credit": "Pat Example"}
CUP = {**LEAGUE, "slug": "2026-11-18-calblue-vs-invented-athletic", "title": "CalBlue vs Invented Athletic", "competition": "abronzino  cup Semifinal",
       "played_on": "2026-11-18", "photos": 12, "cover": 1, "credit": None}
FALL = {**LEAGUE, "slug": "2026-12-05-calblue-vs-invented-town", "title": "CalBlue vs Invented Town", "competition": "2026 NCCSF Fall League",
        "played_on": "2026-12-05", "photos": 173, "cover": 49}


def sections(gallery):
    """{section id: (what it says it holds, [the addresses its cards lead to, in order])} of a gallery page."""
    found = {}
    for section in re.finditer(r'<section class="gallery-category" id="([^"]+)"[^>]*>(.*?)</section>', gallery, re.S):
        found[section[1]] = (re.search(r'<div class="gallery-category-meta"><span>([^<]*)</span>', section[2])[1],
                             re.findall(r'<a class="album-card" href="([^"]+)"', section[2]))
    return found


class BuildGalleryAlbumsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        for name in ("gallery-album.html", "gallery.html", "sitemap.xml", "media-config.js", "gallery-tiger.html"):
            shutil.copyfile(ROOT / name, self.root / name)
        (self.root / "app").mkdir()
        shutil.copyfile(ROOT / "app" / "config.js", self.root / "app" / "config.js")
        self.original = {name: (self.root / name).read_bytes() for name in ("gallery.html", "sitemap.xml", "gallery-album.html", "gallery-tiger.html")}

    def tearDown(self):
        self.tmp.cleanup()

    def run_main(self, *args):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = BUILD.main(["--root", str(self.root), *args])
        return code, out.getvalue(), err.getvalue()

    def answer(self, albums):
        path = self.root / "answer.json"
        path.write_text(json.dumps(albums), encoding="utf-8")
        return ["--source-file", str(path)]

    def read(self, name):
        return (self.root / name).read_text(encoding="utf-8")

    def test_an_album_is_read_as_strictly_as_the_gallery_reads_it(self):
        self.assertEqual(BUILD.clean_list([FIRST, SECOND, BEFORE]), [FIRST, SECOND, BEFORE])
        for label, wrong in {
            "not a list": {"albums": []}, "nothing": None, "an album that is no object": [7],
            "no title": [{**FIRST, "title": ""}], "a title of 121 characters": [{**FIRST, "title": "x" * 121}], "a title with a line break": [{**FIRST, "title": "a\nb"}],
            "a folder that is no folder": [{**FIRST, "slug": "../other"}], "a folder with a capital": [{**FIRST, "slug": "Invented"}],
            "a folder of 81 characters": [{**FIRST, "slug": "x" * 81}], "a day that is no day": [{**FIRST, "played_on": "2026-02-30"}],
            "a day written another way": [{**FIRST, "played_on": "12/06/2026"}], "photos in letters": [{**FIRST, "photos": "3"}], "no photo": [{**FIRST, "photos": 0}],
            "photos as yes": [{**FIRST, "photos": True}], "no cover": [{**FIRST, "cover": None}], "a cover that is no whole number": [{**FIRST, "cover": 1.5}],
            "a credit that is no text": [{**FIRST, "credit": 7}], "an empty credit": [{**FIRST, "credit": ""}], "an empty competition": [{**FIRST, "competition": ""}],
            "legacy that is no yes or no": [{**FIRST, "legacy": "no"}], "an album twice": [FIRST, FIRST], "too many albums": [FIRST] * 2001,
        }.items():
            with self.subTest(label=label):
                self.assertIsNone(BUILD.clean_list(wrong))
        self.assertEqual([BUILD.day_text(day) for day in ("2026-12-06", "2026-05-24", "2026-02-30", "soon", None)], ["December 6, 2026", "May 24, 2026", "", "", ""])
        self.assertEqual([BUILD.count_text(count) for count in (1, 2, 1327)], ["1 photo", "2 photos", "1,327 photos"])

    def test_each_added_album_gets_a_page_with_its_title_description_and_cover_in_the_page_itself(self):
        code, out, _ = self.run_main(*self.answer([FIRST, SECOND, BEFORE]))
        self.assertEqual(code, 0)
        self.assertEqual(out.strip(), "build_gallery_albums: 2 album(s) a photographer added, from a saved answer: "
                                      "gallery-2026-12-05-invented-album-5.html, gallery-2026-12-06-calblue-vs-invented-united.html")
        page = self.read("gallery-2026-12-06-calblue-vs-invented-united.html")
        about = "3 photos from CalBlue vs Invented United, December 6, 2026. Photos by Pat Example, Sam Example."
        address = "https://calbluefc.com/gallery-2026-12-06-calblue-vs-invented-united.html"
        for line in (f'<meta name="description" content="{about}" />', '<meta property="og:title" content="CalBlue vs Invented United | CalBlue" />',
                     f'<meta property="og:description" content="{about}" />', f'<meta property="og:url" content="{address}" />',
                     # The small copy of the cover: a preview must not have to fetch a photo of many megabytes.
                     f'<meta property="og:image" content="{MEDIA}/gallery/2026-12-06-calblue-vs-invented-united/thumb/002.jpg" />',
                     f'<link rel="canonical" href="{address}" />', "<title>CalBlue vs Invented United | CalBlue</title>",
                     '<main id="main" data-album-page="2026-12-06-calblue-vs-invented-united" data-album-source="database" data-album-state="loading">',
                     f'<section class="subpage-hero album-hero album-hero-any" style="background-image: url(&quot;{MEDIA}/gallery/2026-12-06-calblue-vs-invented-united/full/002.jpg&quot;)">',
                     '<p class="eyebrow" data-album-eyebrow>Invented Cup • December 6, 2026</p>', '<h1 translate="no" data-album-title>CalBlue vs Invented United</h1>',
                     '<p class="album-credit" data-album-credit><span><span>Photos by</span> <span translate="no">Pat Example, Sam Example</span></span></p>',
                     "<h2 data-album-count>3 photos.</h2>", "<span data-album-note>CalBlue vs Invented United • December 6, 2026 • 3 photos</span>"):
            self.assertEqual(page.count(line), 1, line)
        # It is a page that searches may list, and its photos are still read when it is opened.
        self.assertNotIn("noindex", page)
        self.assertIn('<div class="album-grid" data-album-grid></div>', page)
        self.assertIn('<script defer src="gallery-albums.js', page)
        self.assertIn('<script type="module" src="gallery-albums-start.js', page)
        # Everything else is the page for any album, to the byte: its header, its footer, what opens a photo larger, and what it loads.
        template = self.read("gallery-album.html")
        self.assertEqual(len(page.splitlines()), len(template.splitlines()))
        part = lambda text, start, end: text[text.index(start):text.index(end, text.index(start))]
        for start, end in (("<header", "</header>"), ("<footer", "</footer>"), ("<dialog", "</dialog>"), ('<link rel="icon"', "</head>")):
            self.assertEqual(part(page, start, end), part(template, start, end), start)
        same = [new == old for new, old in zip(page.splitlines(), template.splitlines())]
        self.assertEqual(same.count(False), 12, "the lines of the page's head that name the album, and the three lines of its main part")
        # Without a competition and a credit.
        plain = self.read("gallery-2026-12-05-invented-album-5.html")
        for line in ('<meta name="description" content="1 photo from Invented Album 5, December 5, 2026." />', '<p class="eyebrow" data-album-eyebrow>December 5, 2026</p>',
                     '<p class="album-credit" data-album-credit hidden></p>', "<h2 data-album-count>1 photo.</h2>",
                     f'<meta property="og:image" content="{MEDIA}/gallery/2026-12-05-invented-album-5/thumb/007.jpg" />'):
            self.assertEqual(plain.count(line), 1, line)
        # An album of before gets no page: its page is in the repository, and is left as it is.
        self.assertEqual((self.root / "gallery-tiger.html").read_bytes(), self.original["gallery-tiger.html"])
        self.assertEqual((self.root / "gallery-album.html").read_bytes(), self.original["gallery-album.html"])
        self.assertEqual(sorted(path.name for path in self.root.glob("gallery-*.html")),
                         ["gallery-2026-12-05-invented-album-5.html", "gallery-2026-12-06-calblue-vs-invented-united.html", "gallery-album.html", "gallery-tiger.html"])

    def test_what_a_photographer_typed_is_written_as_text(self):
        self.assertEqual(self.run_main(*self.answer([TYPED]))[0], 0)
        page = self.read("gallery-2026-12-04-typed.html")
        for text in ("<b>", "<i>", "<Co>", 'content="Typed <', '"x"" />'):
            self.assertNotIn(text, page, text)
        for line in ('<h1 translate="no" data-album-title>Typed &lt;b&gt;&amp;&quot;x&quot;</h1>', "<title>Typed &lt;b&gt;&amp;&quot;x&quot; | CalBlue</title>",
                     '<p class="eyebrow" data-album-eyebrow>&lt;i&gt;Cup&lt;/i&gt; • December 4, 2026</p>',
                     '<span translate="no">O&#x27;Neil &amp; &lt;Co&gt;</span>',
                     '<meta property="og:title" content="Typed &lt;b&gt;&amp;&quot;x&quot; | CalBlue" />'):
            self.assertEqual(page.count(line), 1, line)
        gallery = self.read("gallery.html")
        self.assertIn('alt="Typed &lt;b&gt;&amp;&quot;x&quot;" loading="lazy" />', gallery)
        self.assertIn('<span>December 4, 2026</span><h3 translate="no">Typed &lt;b&gt;&amp;&quot;x&quot;</h3>', gallery)
        self.assertNotIn("<b>&", gallery)
        # Its competition is one the page has no section for: the section is named after it, as text, and its id holds letters only.
        self.assertIn('<section class="gallery-category" id="added-i-cup-i" data-gallery-added data-gallery-competitions="&lt;i&gt;Cup&lt;/i&gt;" '
                      'aria-labelledby="added-i-cup-i-heading">', gallery)
        self.assertIn('<div><p>Competition</p><h3 id="added-i-cup-i-heading">&lt;i&gt;Cup&lt;/i&gt;</h3></div>', gallery)
        self.assertIn('<a href="#added-i-cup-i" data-gallery-added-link><span>Competition</span><strong>&lt;i&gt;Cup&lt;/i&gt;</strong></a>', gallery)
        self.assertNotIn("<i>Cup", gallery)

    def test_a_competition_without_a_section_gets_one_and_an_album_without_a_competition_stands_under_latest_albums(self):
        self.assertEqual(self.run_main(*self.answer([FIRST, SECOND, BEFORE]))[0], 0)
        gallery = self.read("gallery.html")
        ids = re.findall(r'<section class="gallery-category" id="([^"]+)"', gallery)
        self.assertEqual(ids[:3], ["latest-albums", "added-invented-cup", "swpl-2026"])
        self.assertEqual(len(ids), 8)
        built = gallery[gallery.index(BUILD.START):gallery.index(BUILD.END)]
        # What gallery-albums.js looks for, and replaces with what the database says when the page is opened.
        script = (ROOT / "gallery-albums.js").read_text(encoding="utf-8")
        for needle in ("[data-gallery-latest]", "[data-gallery-added]", ".album-card[data-album-slug]", ".gallery-category-meta span", ".album-list",
                       "[data-gallery-latest-link]", "[data-gallery-added-link]"):
            self.assertIn(needle, script, needle)
        # The album that names no competition: under Latest albums.
        self.assertIn('<section class="gallery-category" id="latest-albums" data-gallery-latest aria-labelledby="latest-albums-heading">', built)
        self.assertIn('<div><p>New</p><h3 id="latest-albums-heading">Latest albums</h3></div>', built)
        self.assertIn('<div class="gallery-category-meta"><span>1 album • 1 photo</span></div>', built)
        # The album of a competition the page has no section for: in a section named after the competition, as the script makes one.
        self.assertIn('<section class="gallery-category" id="added-invented-cup" data-gallery-added data-gallery-competitions="Invented Cup" '
                      'aria-labelledby="added-invented-cup-heading">', built)
        self.assertIn('<div><p>Competition</p><h3 id="added-invented-cup-heading">Invented Cup</h3></div>', built)
        self.assertIn('<div class="gallery-category-meta"><span>1 match album • 3 photos</span></div>', built)
        for line in ("section.dataset.galleryAdded = '';", "section.dataset.galleryCompetitions = group.name;", "let id = `added-${word}`;",
                     "const word = key.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'competition';",
                     "names.append(make(documentRef, 'p', '', 'Competition'), title);"):
            self.assertIn(line, script, line)
        cards = re.findall(r'<a class="album-card" href="([^"]+)" data-album-slug="([^"]+)">', built)
        self.assertEqual(cards, [("gallery-2026-12-05-invented-album-5.html", "2026-12-05-invented-album-5"),
                                 ("gallery-2026-12-06-calblue-vs-invented-united.html", "2026-12-06-calblue-vs-invented-united")])
        # A page that was built is where the script lets the card lead: its address is of the kind the script takes.
        self.assertIn("if (/^gallery-[a-z0-9-]+\\.html$/.test(href) && href !== GENERIC_PAGE) pages.set(card.dataset.albumSlug, href);", script)
        self.assertIn(f'<img src="{MEDIA}/gallery/2026-12-06-calblue-vs-invented-united/thumb/002.jpg" alt="CalBlue vs Invented United" loading="lazy" />', built)
        # A card in the section of its competition does not name the competition again.
        self.assertIn('<div class="album-card-copy"><span>December 6, 2026</span><h3 translate="no">CalBlue vs Invented United</h3>'
                      '<span class="album-card-meta"><span>3 photos</span><span class="album-card-credit"><span>Photos by</span> '
                      '<span translate="no">Pat Example, Sam Example</span></span></span></div>', built)
        self.assertIn('<div class="album-card-copy"><span>December 5, 2026</span><h3 translate="no">Invented Album 5</h3>'
                      '<span class="album-card-meta"><span>1 photo</span><span>Complete album →</span></span></div>', built)
        nav = gallery[gallery.index('<nav class="gallery-category-nav"'):gallery.index("</nav>", gallery.index('<nav class="gallery-category-nav"'))]
        self.assertEqual(re.findall(r'<a href="(#[^"]+)"', nav)[:3], ["#latest-albums", "#added-invented-cup", "#swpl-2026"])
        self.assertIn('<a href="#latest-albums" data-gallery-latest-link><span>New</span><strong>Latest albums</strong></a>'
                      '<a href="#added-invented-cup" data-gallery-added-link><span>Competition</span><strong>Invented Cup</strong></a>', nav)
        # Without what was built, the page is the repository's, to the byte.
        without = re.sub(re.escape(BUILD.START) + r".*?" + re.escape(BUILD.END) + r"\n[ ]*", "", gallery, flags=re.S)
        without = re.sub(r"[ ]*" + re.escape(BUILD.LINK_START) + r".*?" + re.escape(BUILD.LINK_END) + r"\n", "", without, flags=re.S)
        self.assertEqual(without.encode("utf-8"), self.original["gallery.html"])
        # The news feed's reader of gallery.html does not take a built card for one of its own: the albums reach it through the list.
        self.assertEqual([album["href"] for album in NEWS.parse_gallery(gallery) if album["href"].startswith("gallery-2026-12")], [])

    def test_each_competition_gets_one_section_however_it_was_typed_the_competition_of_the_latest_album_first(self):
        album = lambda word, competition, day, photos=3: {"slug": f"{day}-{word}", "title": f"CalBlue vs Invented {word.title()}", "competition": competition,
                                                          "played_on": day, "photos": photos, "cover": 1, "legacy": False, "credit": None}
        albums = [album("alpha", "2027 Invented Spring League", "2027-03-07"), album("beta", "春季联赛", "2027-03-01"),
                  album("gamma", " 2027  invented spring LEAGUE", "2027-02-20", 10), album("delta", "杯赛", "2027-02-10"), album("zeta", None, "2027-01-15")]
        self.assertEqual(self.run_main(*self.answer([*albums, BEFORE]))[0], 0)
        gallery = self.read("gallery.html")
        built, written = sections(gallery), sections(self.original["gallery.html"].decode("utf-8"))
        # Latest albums, then a section for each competition in the order of its latest album, then the page's own, as they are written.
        self.assertEqual(list(built), ["latest-albums", "added-2027-invented-spring-league", "added-competition", "added-competition-2", *written])
        for name in written:
            self.assertEqual(built[name], written[name], name)
        self.assertEqual(built["latest-albums"], ("1 album • 3 photos", ["gallery-2027-01-15-zeta.html"]))
        # One section a competition, whatever capitals and spaces it was typed with; its name is as the latest album has it.
        self.assertEqual(built["added-2027-invented-spring-league"], ("2 match albums • 13 photos", ["gallery-2027-03-07-alpha.html", "gallery-2027-02-20-gamma.html"]))
        self.assertIn('<h3 id="added-2027-invented-spring-league-heading">2027 Invented Spring League</h3>', gallery)
        # A name without a letter or a digit of the alphabet still gets a section, and each its own id.
        self.assertEqual(built["added-competition"], ("1 match album • 3 photos", ["gallery-2027-03-01-beta.html"]))
        self.assertEqual(built["added-competition-2"], ("1 match album • 3 photos", ["gallery-2027-02-10-delta.html"]))
        self.assertIn('id="added-competition" data-gallery-added data-gallery-competitions="春季联赛" aria-labelledby="added-competition-heading">', gallery)
        self.assertIn('<h3 id="added-competition-2-heading">杯赛</h3>', gallery)
        ids = re.findall(r'\bid="([^"]+)"', gallery)
        self.assertEqual(len(ids), len(set(ids)), "every id on the page is there once")
        nav = gallery[gallery.index('<nav class="gallery-category-nav"'):gallery.index("</nav>", gallery.index('<nav class="gallery-category-nav"'))]
        self.assertEqual(re.findall(r'<a href="(#[^"]+)"', nav)[:5],
                         ["#latest-albums", "#added-2027-invented-spring-league", "#added-competition", "#added-competition-2", "#swpl-2026"])
        # An id the page has already is not given twice.
        self.assertEqual(BUILD.section_id("Kylin Cup 2026", {"added-kylin-cup-2026", "added-kylin-cup-2026-2"}), "added-kylin-cup-2026-3")
        self.assertEqual(BUILD.section_id("  2027   Spring   League!  ", set()), "added-2027-spring-league")
        # Built again, the page is the same; with no album a photographer added, it is the repository's, to the byte.
        self.assertEqual(self.run_main(*self.answer([*albums, BEFORE]))[0], 0)
        self.assertEqual(self.read("gallery.html"), gallery)
        self.assertEqual(self.run_main(*self.answer([BEFORE]))[0], 0)
        self.assertEqual((self.root / "gallery.html").read_bytes(), self.original["gallery.html"])

    def test_an_album_stands_in_the_section_of_its_competition_by_its_day_and_is_counted_there(self):
        written = sections(self.original["gallery.html"].decode("utf-8"))
        self.assertEqual(written["swpl-2026"][0], "6 match albums • 1,327 photos")
        self.assertEqual(written["nccsf-fall-2026"][0], "1 match album • 69 photos")
        self.assertEqual(self.run_main(*self.answer([LEAGUE, FALL, CUP, FIRST, BEFORE]))[0], 0)
        gallery = self.read("gallery.html")
        built = sections(gallery)
        # The league's section: the game of December first, the cup's game of November 18 between the albums of November 22 and 14.
        self.assertEqual(built["swpl-2026"], ("8 match albums • 1,537 photos", [
            "gallery-2026-12-06-calblue-vs-invented-rovers.html", "gallery-abronzino-south-san-francisco-ac.html",
            "gallery-2026-11-18-calblue-vs-invented-athletic.html", "gallery-swpl-legends-sc.html", "gallery-swpl-south-san-francisco-ac.html",
            "gallery-swpl-albion-sc-silicon-valley.html", "gallery-swpl-bay-area-united.html", "gallery-swpl-sf-glens.html"]))
        self.assertEqual(built["nccsf-fall-2026"], ("2 match albums • 242 photos", ["gallery-2026-12-05-calblue-vs-invented-town.html", "gallery-nccsf-hunters.html"]))
        # The other sections are as they are written; a competition the page has no section for gets one, above them.
        for name in ("kylin-cup-2026", "upsl-california-cup-2026", "nccsf-2026", "btg-2026"):
            self.assertEqual(built[name], written[name], name)
        self.assertEqual(list(built), ["added-invented-cup", *written])
        self.assertEqual(built["added-invented-cup"], ("1 match album • 3 photos", ["gallery-2026-12-06-calblue-vs-invented-united.html"]))
        # A card in a section is the card the script draws, and the news feed's reader of the page does not take it for one of the page's own.
        self.assertIn('              <a class="album-card" href="gallery-2026-12-06-calblue-vs-invented-rovers.html" data-album-slug="2026-12-06-calblue-vs-invented-rovers">\n'
                      f'                <img src="{MEDIA}/gallery/2026-12-06-calblue-vs-invented-rovers/thumb/087.jpg" alt="CalBlue vs Invented Rovers" loading="lazy" />\n'
                      '                <div class="album-card-copy"><span>December 6, 2026</span><h3 translate="no">CalBlue vs Invented Rovers</h3>'
                      '<span class="album-card-meta"><span>198 photos</span><span class="album-card-credit"><span>Photos by</span> <span translate="no">Pat Example</span></span></span></div>\n'
                      '              </a>\n', gallery)
        # The league's section is named after the league, and a card in it does not say so again; the cup's game, in the same section, names its cup;
        # a section that was made for a competition is named after it, and its cards do not say so again either.
        self.assertIn('<div class="album-card-copy"><span>November 18, 2026 • abronzino  cup Semifinal</span><h3 translate="no">CalBlue vs Invented Athletic</h3>', gallery)
        self.assertIn('<div class="album-card-copy"><span>December 5, 2026</span><h3 translate="no">CalBlue vs Invented Town</h3>', gallery)
        self.assertIn('<div class="album-card-copy"><span>December 6, 2026</span><h3 translate="no">CalBlue vs Invented United</h3>', gallery)
        read = NEWS.parse_gallery(gallery)
        self.assertEqual(len(read), 19)
        self.assertEqual([album["href"] for album in read if album["href"].startswith("gallery-2026-1")], [])
        # Built again, the page is the same; with fewer albums the sections follow; with none it is the repository's, to the byte.
        self.assertEqual(self.run_main(*self.answer([LEAGUE, FALL, CUP, FIRST, BEFORE]))[0], 0)
        self.assertEqual(self.read("gallery.html"), gallery)
        self.assertEqual(self.run_main(*self.answer([CUP, BEFORE]))[0], 0)
        again = sections(self.read("gallery.html"))
        self.assertEqual(again["swpl-2026"][0], "7 match albums • 1,339 photos")
        self.assertEqual(again["nccsf-fall-2026"], written["nccsf-fall-2026"])
        self.assertEqual(list(again), list(written), "no other section any more")
        self.assertEqual(self.run_main(*self.answer([BEFORE]))[0], 0)
        self.assertEqual((self.root / "gallery.html").read_bytes(), self.original["gallery.html"])

    def test_which_section_holds_a_competition_and_where_an_album_of_the_same_day_stands(self):
        opening = '<section class="gallery-category" id="x" data-gallery-competitions="2026 Invented  League| Invented Cup* |*|">'
        names = BUILD.section_names(opening)
        self.assertEqual(names, ["2026 invented league", "invented cup*", "*"])
        for competition, held in (("2026 Invented League", True), ("  2026 invented   LEAGUE ", True), ("Invented Cup", True), ("invented cup Final", True),
                                  ("2026 Invented League Playoffs", False), ("Invented", False), ("Other Cup", False), ("", False), (None, False)):
            self.assertEqual(BUILD.holds(names, competition), held, competition)
        self.assertEqual(BUILD.section_names('<section class="gallery-category" id="x">'), [])
        self.assertEqual(BUILD.holds([], "2026 Invented League"), False)
        # What the page says each section holds: what the form of a new album fills in for a game of that league.
        page = self.original["gallery.html"].decode("utf-8")
        held = {found[1]: BUILD.section_names(found[0]) for found in re.finditer(r'<section class="gallery-category" id="([^"]+)"[^>]*>', page)}
        self.assertEqual(held["swpl-2026"], ["2026 swpl pacific premier league", "abronzino cup*"])
        self.assertEqual(held["nccsf-fall-2026"], ["2026 nccsf fall league"])
        self.assertEqual(len(held), 6)
        self.assertTrue(all(held.values()), "every section names what it holds")
        # No competition is held by two sections.
        every = [name for names in held.values() for name in names]
        self.assertEqual(len(every), len(set(every)))
        # An album of the day of one of the page's own stands after it; two added albums of one day keep the database's order.
        same = {**FALL, "slug": "2026-11-08-calblue-vs-invented-city", "title": "CalBlue vs Invented City", "played_on": "2026-11-08", "photos": 1}
        twin = {**same, "slug": "2026-11-08-calblue-vs-invented-city-2"}
        older = {**FALL, "slug": "2026-10-01-calblue-vs-invented-albion", "title": "CalBlue vs Invented Albion", "played_on": "2026-10-01", "photos": 2}
        self.assertEqual(self.run_main(*self.answer([same, twin, older, BEFORE]))[0], 0)
        self.assertEqual(sections(self.read("gallery.html"))["nccsf-fall-2026"], ("4 match albums • 73 photos", [
            "gallery-nccsf-hunters.html", "gallery-2026-11-08-calblue-vs-invented-city.html", "gallery-2026-11-08-calblue-vs-invented-city-2.html",
            "gallery-2026-10-01-calblue-vs-invented-albion.html"]))

    def test_a_gallery_page_whose_sections_no_longer_fit_stops_the_build_before_anything_is_written(self):
        page = self.root / "gallery.html"
        written = page.read_text(encoding="utf-8")
        for label, old, new, said in (
                ("a section without its list", '<div class="album-list">\n              <a class="album-card" href="gallery-nccsf-hunters.html">',
                 '<div class="albums">\n              <a class="album-card" href="gallery-nccsf-hunters.html">', "a section of albums has not one list of albums"),
                ("a section that does not say how many it holds", "<span>1 match album • 69 photos</span>", "", "a section of albums does not say how many it holds")):
            self.assertEqual(written.count(old), 1, label)
            page.write_text(written.replace(old, new), encoding="utf-8")
            before = {path.name: path.read_bytes() for path in self.root.glob("*.*")}
            code, _, err = self.run_main(*self.answer([FALL, BEFORE]))
            self.assertEqual(code, 1, label)
            self.assertIn(said, err, label)
            after = {path.name: path.read_bytes() for path in self.root.glob("*.*") if path.name != "answer.json"}
            self.assertEqual(after, {name: data for name, data in before.items() if name != "answer.json"}, label)
            self.assertFalse((self.root / "data").exists(), label)

    def test_the_sitemap_and_the_list_for_the_news_feed(self):
        self.assertEqual(self.run_main(*self.answer([FIRST, SECOND, BEFORE]))[0], 0)
        sitemap = self.read("sitemap.xml")
        added = sitemap[sitemap.index(BUILD.SITEMAP_START):sitemap.index(BUILD.SITEMAP_END)]
        self.assertEqual(re.findall(r"<loc>([^<]+)</loc>\s*<lastmod>([^<]+)</lastmod>", added),
                         [("https://calbluefc.com/gallery-2026-12-06-calblue-vs-invented-united.html", "2026-12-06"),
                          ("https://calbluefc.com/gallery-2026-12-05-invented-album-5.html", "2026-12-05")])
        self.assertTrue(sitemap.rstrip().endswith(BUILD.SITEMAP_END.rstrip() + "\n</urlset>"))
        self.assertEqual(sitemap.count("<urlset"), 1)
        manifest = json.loads(self.read("data/gallery-albums.json"))
        self.assertEqual(manifest["schemaVersion"], 1)
        self.assertRegex(manifest["builtAt"], r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")
        self.assertEqual(manifest["source"], "a saved answer")
        self.assertEqual(manifest["albums"], [
            {**FIRST, "page": "gallery-2026-12-06-calblue-vs-invented-united.html", "image": f"{MEDIA}/gallery/2026-12-06-calblue-vs-invented-united/thumb/002.jpg"},
            {**SECOND, "page": "gallery-2026-12-05-invented-album-5.html", "image": f"{MEDIA}/gallery/2026-12-05-invented-album-5/thumb/007.jpg"}])

    def test_built_again_the_result_is_the_same_and_with_no_added_album_the_site_is_as_it_is_written(self):
        self.assertEqual(self.run_main(*self.answer([FIRST, SECOND, BEFORE]))[0], 0)
        once = {name: (self.root / name).read_bytes() for name in ("gallery.html", "sitemap.xml", "gallery-2026-12-06-calblue-vs-invented-united.html")}
        self.assertEqual(self.run_main(*self.answer([FIRST, SECOND, BEFORE]))[0], 0)
        for name, data in once.items():
            self.assertEqual((self.root / name).read_bytes(), data, name)
        # One album was taken down: its page goes, and its card and its line in the sitemap.
        self.assertEqual(self.run_main(*self.answer([FIRST, BEFORE]))[0], 0)
        self.assertFalse((self.root / "gallery-2026-12-05-invented-album-5.html").exists())
        self.assertNotIn("invented-album-5", self.read("gallery.html") + self.read("sitemap.xml"))
        self.assertIn("<span>1 match album • 3 photos</span>", self.read("gallery.html"))
        # None is left: the two files are the repository's again, to the byte; the pages of the repository are untouched.
        code, out, _ = self.run_main(*self.answer([BEFORE]))
        self.assertEqual((code, out.strip()), (0, "build_gallery_albums: 0 album(s) a photographer added, from a saved answer; the gallery is as it is written"))
        for name in ("gallery.html", "sitemap.xml", "gallery-album.html", "gallery-tiger.html"):
            self.assertEqual((self.root / name).read_bytes(), self.original[name], name)
        self.assertEqual(sorted(path.name for path in self.root.glob("gallery-*.html")), ["gallery-album.html", "gallery-tiger.html"])
        self.assertEqual(json.loads(self.read("data/gallery-albums.json"))["albums"], [])

    def test_without_a_usable_answer_the_list_published_last_is_built_again(self):
        self.assertEqual(self.run_main(*self.answer([FIRST, BEFORE]))[0], 0)
        previous = self.root / "previous.json"
        shutil.copyfile(self.root / "data" / "gallery-albums.json", previous)
        expected = (self.root / "gallery-2026-12-06-calblue-vs-invented-united.html").read_bytes()
        self.assertEqual(self.run_main(*self.answer([BEFORE]))[0], 0)   # the site as it is written again
        # An answer that is not the list.
        code, out, err = self.run_main(*self.answer([{**FIRST, "title": ""}]), "--previous", str(previous))
        self.assertEqual(code, 0)
        self.assertIn("the answer is not the list of published albums", err)
        self.assertIn("1 album(s) a photographer added, from the list that was published last", out)
        self.assertEqual((self.root / "gallery-2026-12-06-calblue-vs-invented-united.html").read_bytes(), expected)
        # No answer at all: the database cannot be reached.
        asked = BUILD.ask
        BUILD.ask = lambda root, timeout=20: (_ for _ in ()).throw(urllib.error.URLError("no route"))
        try:
            self.assertEqual(self.run_main(*self.answer([BEFORE]))[0], 0)
            code, out, err = self.run_main("--previous", str(previous))
            self.assertEqual(code, 0)
            self.assertIn("no answer (URLError", err)
            self.assertIn("from the list that was published last", out)
            self.assertTrue((self.root / "gallery-2026-12-06-calblue-vs-invented-united.html").exists())
            # Neither an answer nor a list: nothing is built, nothing is changed, and the step says so.
            self.assertEqual(self.run_main(*self.answer([BEFORE]))[0], 0)
            before = {path.name: path.read_bytes() for path in self.root.glob("*.*")}
            for arguments in ([], ["--previous", str(self.root / "no-such-file.json")]):
                code, out, _ = self.run_main(*arguments)
                self.assertEqual(code, 1)
                self.assertIn("nothing built: no answer from the database and no list published before", out)
                self.assertEqual({path.name: path.read_bytes() for path in self.root.glob("*.*")}, before)
            # A list that is not one.
            for wrong in ("not JSON", json.dumps({"schemaVersion": 2, "albums": []}), json.dumps({"schemaVersion": 1, "albums": [{**FIRST, "title": ""}]}),
                          json.dumps({"schemaVersion": 1}), json.dumps([FIRST])):
                previous.write_text(wrong, encoding="utf-8")
                self.assertEqual(self.run_main("--previous", str(previous))[0], 1, wrong[:40])
        finally:
            BUILD.ask = asked

    def test_a_page_that_no_longer_fits_stops_the_build_before_anything_is_written(self):
        template = self.root / "gallery-album.html"
        template.write_text(template.read_text(encoding="utf-8").replace("<h2 data-album-count>Photos.</h2>", "<h2>Photos.</h2>"), encoding="utf-8")
        before = {path.name: path.read_bytes() for path in self.root.glob("*.*")}
        code, _, err = self.run_main(*self.answer([FIRST, BEFORE]))
        self.assertEqual(code, 1)
        self.assertIn("gallery-album.html: expected the count once, found it 0 times", err)
        after = {path.name: path.read_bytes() for path in self.root.glob("*.*") if path.name != "answer.json"}
        self.assertEqual(after, {name: data for name, data in before.items() if name != "answer.json"})
        self.assertFalse((self.root / "data").exists())

    def test_the_database_is_asked_as_a_visitor_with_the_apps_public_address_and_key(self):
        url, key = BUILD.api(ROOT)
        config = (ROOT / "app" / "config.js").read_text(encoding="utf-8")
        self.assertIn(f'export const SUPABASE_URL = "{url}";', config)
        self.assertIn(f'export const SUPABASE_ANON_KEY = "{key}";', config)
        source = (ROOT / "scripts" / "build_gallery_albums.py").read_text(encoding="utf-8")
        self.assertIn('f"{url}/rest/v1/rpc/list_gallery_albums"', source)
        self.assertEqual(len(re.findall(r"urllib\.request\.urlopen\(", source)), 1)
        for word in ("service_role", "SUPABASE_SERVICE", "secrets.", "os.environ"):
            self.assertNotIn(word, source, word)
        self.assertEqual(BUILD.media_base(ROOT), MEDIA)

    def test_the_news_feed_gets_a_card_for_each_added_album_and_links_a_result_to_it(self):
        self.assertEqual(self.run_main(*self.answer([FIRST, SECOND, BEFORE]))[0], 0)
        manifest = json.loads(self.read("data/gallery-albums.json"))
        albums = NEWS.added_albums(manifest)
        self.assertEqual([(album["href"], album["date"], album["title"], album["count"], album["competition"], album["note"], album["opponent"], album["slug"])
                          for album in albums], [
            ("gallery-2026-12-06-calblue-vs-invented-united.html", "2026-12-06", "CalBlue vs Invented United", "3 photos", "Invented Cup",
             "Photos by Pat Example, Sam Example", "Invented United", "album-2026-12-06-calblue-vs-invented-united"),
            ("gallery-2026-12-05-invented-album-5.html", "2026-12-05", "Invented Album 5", "1 photo", "", "", "", "album-2026-12-05-invented-album-5")])
        cards = NEWS.gallery_items(albums)
        self.assertEqual([(card["slug"], card["category"], card["date"], card["title"], card["summary"], card["href"], card["cta"]) for card in cards], [
            ("album-2026-12-06-calblue-vs-invented-united", "Gallery", "2026-12-06", "Photos: CalBlue vs Invented United",
             "3 photos · Invented Cup · Photos by Pat Example, Sam Example", "gallery-2026-12-06-calblue-vs-invented-united.html", "Open the album"),
            ("album-2026-12-05-invented-album-5", "Gallery", "2026-12-05", "Photos: Invented Album 5", "1 photo", "gallery-2026-12-05-invented-album-5.html", "Open the album")])
        self.assertEqual(cards[0]["image"], f"{MEDIA}/gallery/2026-12-06-calblue-vs-invented-united/thumb/002.jpg")
        # A result of that day against that opponent leads to the album.
        feeds = {"swpl": {"results": [{"date": "2026-12-06", "home": {"name": "CalBlue FC"}, "away": {"name": "Invented United FC"},
                                       "score": {"home": 2, "away": 1}, "venue": {"name": "Invented Park"}}]}, "nccsf": None}
        result = NEWS.result_items(feeds, albums)[0]
        self.assertEqual((result["href"], result["cta"]), ("gallery-2026-12-06-calblue-vs-invented-united.html", "See the photos"))
        # Two albums of one day against one opponent are two cards with two names: the feed's builder stops at a name that is there twice.
        twin = {**FIRST, "slug": "2026-12-06-calblue-vs-invented-united-2"}
        self.assertEqual(self.run_main(*self.answer([FIRST, twin, BEFORE]))[0], 0)
        names = [card["slug"] for card in NEWS.gallery_items(NEWS.added_albums(json.loads(self.read("data/gallery-albums.json"))))]
        self.assertEqual(names, ["album-2026-12-06-calblue-vs-invented-united", "album-2026-12-06-calblue-vs-invented-united-2"])
        # A list that is not one gives no album, and does not stop the feed.
        for wrong in (None, [], {"schemaVersion": 2, "albums": [manifest["albums"][0]]}, {"schemaVersion": 1, "albums": "none"},
                      {"schemaVersion": 1, "albums": [7, {"slug": "x"}, {**manifest["albums"][0], "page": "index.html"}, {**manifest["albums"][0], "played_on": "soon"},
                                                      {**manifest["albums"][0], "photos": "3"}, {**manifest["albums"][0], "slug": "../x"}]}):
            self.assertEqual(NEWS.added_albums(wrong), [], str(wrong)[:60])
        self.assertEqual(len(NEWS.added_albums({"schemaVersion": 1, "albums": [manifest["albums"][0], manifest["albums"][0]]})), 1, "an album twice is one card")

    def test_the_whole_feed_is_built_with_the_list_and_without_it(self):
        root = self.root
        (root / "data").mkdir(exist_ok=True)
        for name in ("swpl.json", "nccsf.json"):
            (root / "data" / name).write_text(json.dumps({"fixtures": [], "results": []}), encoding="utf-8")
        import datetime
        day = datetime.date(2026, 12, 10)
        before = NEWS.build(root, day)
        self.assertEqual(self.run_main(*self.answer([FIRST, SECOND, BEFORE]))[0], 0)
        after = NEWS.build(root, day)
        new = [item for item in after["items"] if item not in before["items"]]
        self.assertEqual([item["slug"] for item in new], ["album-2026-12-06-calblue-vs-invented-united", "album-2026-12-05-invented-album-5"])
        self.assertEqual(len(after["items"]), len(before["items"]) + 2)
        # A list that cannot be read at all does not stop the feed.
        (root / "data" / "gallery-albums.json").write_text("not JSON", encoding="utf-8")
        self.assertEqual(NEWS.build(root, day)["items"], before["items"])

    def test_the_deploy_builds_the_pages_before_the_news_feed_and_cannot_fail_on_them(self):
        workflow = (ROOT / ".github" / "workflows" / "deploy.yml").read_text(encoding="utf-8")
        names = re.findall(r"(?m)^      - name: (.+)$", workflow)
        mine = "Build the pages of the albums photographers added"
        self.assertEqual(names.count(mine), 1)
        self.assertEqual(names[names.index(mine) + 1], "Build club news feed")
        self.assertLess(names.index(mine), names.index("Validate site"))
        self.assertLess(names.index("Test schedule importers"), names.index(mine), "the repository's tests run on the repository's own pages")
        step = workflow[workflow.index(f"- name: {mine}"):workflow.index("- name: Build club news feed")]
        self.assertIn("python3 scripts/build_gallery_albums.py --previous \"$albums_dir/previous.json\" \\\n            || echo \"::warning::", step)
        self.assertIn("'https://calbluefc.com/data/gallery-albums.json' || rm -f \"$albums_dir/previous.json\"", step)
        self.assertNotIn("secrets.", step)
        self.assertNotIn("git ", step, "nothing is committed")


if __name__ == "__main__":
    unittest.main()
