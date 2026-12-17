"""Public app entry points: retain sign-in and separate sessions from joining by email."""
import pathlib
import re
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
LINK = '<a href="app/#/sign-in">Sign in</a>'                                   # in the footer
BUTTON = '<a class="button button-small" href="app/#/sign-in">Sign in</a>'     # the button that ends the menu
PILL = '<a class="signin-bar" href="app/#/sign-in">Sign in</a>'                # beside the menu button, where the menu is folded
JOIN = re.compile(r'<a href="(?:index\.html)?#join">Join CalBlue</a>')
NAV = re.compile(r'<nav class="site-nav".*?</nav>', re.S)
CONNECT = re.compile(r"<div><span>Connect</span>.*?</div>", re.S)


def pages_with_a_menu():
    return [page for page in sorted(ROOT.glob("*.html")) if 'class="site-nav"' in page.read_text(encoding="utf-8")]


class SiteSignInLinkTest(unittest.TestCase):
    def test_the_site_has_pages_with_a_menu(self):
        self.assertGreaterEqual(len(pages_with_a_menu()), 20)
        self.assertIn(ROOT / "index.html", pages_with_a_menu())

    def test_every_menu_ends_with_join_calblue_and_then_the_sign_in_button(self):
        for page in pages_with_a_menu():
            with self.subTest(page=page.name):
                menus = NAV.findall(page.read_text(encoding="utf-8"))
                self.assertEqual(len(menus), 1)
                menu = menus[0]
                self.assertEqual(menu.count(BUTTON), 1)
                self.assertEqual(menu.count("app/#/sign-in"), 1)
                self.assertEqual(menu.count('class="button'), 1, "the menu has one button")
                # Sign in is the button, last. Join CalBlue is the link written just before it. A script puts
                # the language switch before the menu's button (i18n/lang.js), so the order a visitor sees is:
                # the pages, Join CalBlue, the language, Sign in.
                self.assertRegex(menu[menu.index(BUTTON) + len(BUTTON):], r"^\s*</nav>$")
                joins = JOIN.findall(menu)
                self.assertEqual(len(joins), 1)
                self.assertRegex(menu[menu.index(joins[0]) + len(joins[0]):menu.index(BUTTON)], r"^\s*$")
                self.assertNotIn("data-lang-switch", menu, "the page itself does not place the language switch")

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

    def test_the_only_public_app_entries_are_sign_in_and_the_session_list(self):
        # Only the home page adds a static sessions CTA.
        for page in sorted(ROOT.glob("*.html")):
            with self.subTest(page=page.name):
                source = page.read_text(encoding="utf-8")
                targets = re.findall(r'href="([^"]*)"', source)
                into_the_app = [target for target in targets if re.match(r"(\./|/|https?://[^/]*calbluefc\.com/)?app(/|$|#)", target)]
                expected = ["app/#/sign-in"] * (3 if page in pages_with_a_menu() else 0)
                if page.name == "index.html":
                    expected.append("app/#/sessions")
                self.assertCountEqual(into_the_app, expected)

    def test_session_signup_and_email_have_distinct_destinations(self):
        home = (ROOT / "index.html").read_text(encoding="utf-8")
        actions = home.split('class="hero-actions">')[1].split('</div>')[0]
        self.assertEqual(re.findall(r'href="(.*?)"', actions), ["app/#/sessions", "#join"])
        self.assertIn('href="mailto:calblue1996@gmail.com?', home.split('id="join"')[1].split('</section>')[0])
        self.assertLess(home.index('data-match-strip='), home.index('id="news"'))
        ids = re.findall(r'\sid="([^"]+)"', home)
        self.assertEqual(len(ids), len(set(ids)))

    def test_the_link_leads_somewhere(self):
        self.assertTrue((ROOT / "app" / "index.html").is_file())
        routes = (ROOT / "app" / "js" / "app.js").read_text(encoding="utf-8")
        self.assertIn('"/sign-in"', routes)
        self.assertIn('{ pattern: "/sessions", title: "Sessions", view: renderSessions }', routes)
        self.assertIn('export const SESSIONS_ENABLED = true;', (ROOT / 'app/config.js').read_text())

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
