"""The public site's way into the members app: "Sign in" in every page's menu, beside the menu button on a phone, and in the footer.

Without it the app can only be reached by someone who was sent its address."""
import pathlib
import re
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
LINK = '<a href="app/#/sign-in">Sign in</a>'                       # in the menu, and in the footer
PILL = '<a class="signin-bar" href="app/#/sign-in">Sign in</a>'    # beside the menu button, where the menu is folded
NAV = re.compile(r'<nav class="site-nav".*?</nav>', re.S)
CONNECT = re.compile(r"<div><span>Connect</span>.*?</div>", re.S)


def pages_with_a_menu():
    return [page for page in sorted(ROOT.glob("*.html")) if 'class="site-nav"' in page.read_text(encoding="utf-8")]


class SiteSignInLinkTest(unittest.TestCase):
    def test_the_site_has_pages_with_a_menu(self):
        self.assertGreaterEqual(len(pages_with_a_menu()), 20)
        self.assertIn(ROOT / "index.html", pages_with_a_menu())

    def test_every_menu_has_the_link_once_just_before_its_button(self):
        for page in pages_with_a_menu():
            with self.subTest(page=page.name):
                menus = NAV.findall(page.read_text(encoding="utf-8"))
                self.assertEqual(len(menus), 1)
                menu = menus[0]
                self.assertEqual(menu.count(LINK), 1)
                self.assertEqual(menu.count("app/#/sign-in"), 1)
                # The menu ends with its call-to-action button; the language switch is put before that button by a
                # script, so the order a visitor sees is: the pages, Sign in, the language, Join CalBlue.
                tail = menu[menu.index(LINK) + len(LINK):]
                self.assertRegex(tail, r'^\s*<a class="button button-small" href="[^"]*#join">Join CalBlue</a>\s*</nav>$')

    def test_every_header_has_the_link_beside_the_menu_button(self):
        # Where the menu is folded away this one is shown. It stands just before the menu button; the language
        # switch is put between the two by a script (i18n/lang.js).
        for page in pages_with_a_menu():
            with self.subTest(page=page.name):
                source = page.read_text(encoding="utf-8")
                self.assertEqual(source.count(PILL), 1)
                self.assertRegex(source[source.index(PILL) + len(PILL):], r'^\s*<button\s+class="menu-toggle"')
                self.assertLess(source.index(PILL), source.index('<nav class="site-nav"'))

    def test_every_footer_has_the_link_once_under_connect(self):
        for page in pages_with_a_menu():
            with self.subTest(page=page.name):
                columns = CONNECT.findall(page.read_text(encoding="utf-8"))
                self.assertEqual(len(columns), 1)
                self.assertEqual(columns[0].count(LINK), 1)
                self.assertTrue(columns[0].endswith(LINK + "</div>"), "the link is the column's last")

    def test_no_page_reaches_the_app_any_other_way(self):
        # One address, written one way: relative, so it works wherever the site is served from.
        for page in sorted(ROOT.glob("*.html")):
            with self.subTest(page=page.name):
                source = page.read_text(encoding="utf-8")
                targets = re.findall(r'href="([^"]*)"', source)
                into_the_app = [target for target in targets if re.match(r"(\./|/|https?://[^/]*calbluefc\.com/)?app(/|$|#)", target)]
                self.assertEqual(set(into_the_app) - {"app/#/sign-in"}, set())
                self.assertEqual(len(into_the_app), 3 if page in pages_with_a_menu() else 0)

    def test_the_link_leads_somewhere(self):
        self.assertTrue((ROOT / "app" / "index.html").is_file())
        routes = (ROOT / "app" / "js" / "app.js").read_text(encoding="utf-8")
        self.assertIn('"/sign-in"', routes)

    def test_the_link_has_chinese(self):
        dictionary = (ROOT / "i18n" / "zh.js").read_text(encoding="utf-8")
        self.assertRegex(dictionary, r'"Sign in":\s*"登录"')

    def test_the_menu_stands_closer_together_on_a_tablet(self):
        # Between the folded phone menu and a wide screen the whole row has to fit beside the crest.
        styles = (ROOT / "styles.css").read_text(encoding="utf-8")
        self.assertRegex(styles, r"@media \(min-width: 901px\) and \(max-width: 1180px\) \{\n  \.site-nav \{ gap: 20px; \}")
        self.assertRegex(styles, r"@media \(min-width: 901px\) and \(max-width: 1000px\) \{\n  \.site-nav \{ gap: 13px; font-size: 13px; \}")

    def test_the_header_link_is_styled_with_the_language_switch(self):
        # The link beside the menu button and the language switch beside it are one row of two pills:
        # their rules are together, in i18n/lang.css, which every page loads.
        rules = (ROOT / "i18n" / "lang.css").read_text(encoding="utf-8")
        self.assertNotIn("signin-bar", (ROOT / "styles.css").read_text(encoding="utf-8"))
        # Hidden on a wide screen, shown where the menu folds, hidden again on the narrowest phones.
        wide = rules.index(".lang-switch-bar, .signin-bar { display: none; }")
        folded = rules.index("@media (max-width: 900px) {")
        shown = rules.index(".lang-switch-bar, .signin-bar {\n    display: inline-flex;")
        narrowest = rules.index("@media (max-width: 359px) {")
        self.assertLess(wide, folded)
        self.assertLess(folded, shown)
        self.assertLess(shown, narrowest)
        self.assertIn(".signin-bar { display: none; }", rules[narrowest:narrowest + 120])
        for page in pages_with_a_menu():
            with self.subTest(page=page.name):
                self.assertRegex(page.read_text(encoding="utf-8"), r'<link rel="stylesheet" href="i18n/lang\.css\?v=[0-9a-z]+"')

    def test_every_page_asks_for_the_same_stylesheet(self):
        asked = set()
        for page in sorted(ROOT.glob("*.html")):
            asked.update(re.findall(r"""(?<![\w/.-])styles\.css\?v=([0-9a-z]+)""", page.read_text(encoding="utf-8")))
        self.assertEqual(len(asked), 1, sorted(asked))


if __name__ == "__main__":
    unittest.main()
