"""The public site has one design.

Three alternative designs, a picker on every page ("Design") and a preview page were removed in
December 2026: the club uses the original design. These tests keep them from coming back by parts."""
import pathlib
import re
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
PAGES = sorted(ROOT.glob("*.html"))


class OneDesignTest(unittest.TestCase):
    def test_the_alternative_designs_and_their_tools_are_gone(self):
        self.assertFalse((ROOT / "designs").exists())
        self.assertFalse((ROOT / "design-preview.html").exists())

    def test_no_page_loads_a_design_or_marks_a_stylesheet_for_swapping(self):
        self.assertGreaterEqual(len(PAGES), 20)
        for page in PAGES:
            with self.subTest(page=page.name):
                source = page.read_text(encoding="utf-8")
                for gone in ("designs/", "data-site-stylesheet", "data-design", "design-preview", "CALBLUE_DESIGNS"):
                    self.assertNotIn(gone, source)

    def test_every_page_with_a_stylesheet_names_the_sites_own_once(self):
        for page in PAGES:
            source = page.read_text(encoding="utf-8")
            if "styles.css" not in source:
                continue    # the redirect page
            with self.subTest(page=page.name):
                self.assertEqual(len(re.findall(r'<link rel="stylesheet" href="styles\.css\?v=[0-9a-z]+" />', source)), 1)

    def test_no_stylesheet_or_script_of_the_site_waits_for_a_design(self):
        for file in [ROOT / "styles.css", ROOT / "script.js", *sorted((ROOT / "i18n").glob("*.css")), ROOT / "i18n" / "lang.js"]:
            with self.subTest(file=file.name):
                text = file.read_text(encoding="utf-8")
                self.assertNotIn("data-design", text)
                self.assertNotIn("nav-signin", text)

    def test_the_dictionary_has_no_words_of_the_picker(self):
        dictionary = (ROOT / "i18n" / "zh.js").read_text(encoding="utf-8")
        for words in ("Choose website design", "Design lab", "Classic Blue", "Codex Stadium", "Muse Pro Stadium", "Floodlight"):
            self.assertNotIn(words, dictionary)

    def test_the_readme_does_not_describe_them(self):
        readme = (ROOT / "README.md").read_text(encoding="utf-8")
        for words in ("design-preview.html", "?design=", "designs/", "Codex Stadium", "Floodlight"):
            self.assertNotIn(words, readme)


if __name__ == "__main__":
    unittest.main()
