"""No public page loads a script from another site.

The members app is used at https://calbluefc.com/app/, on the public site's own origin. A
signed-in browser keeps its session in that origin's storage, where any script a public page
runs could read it. So the public pages may run the site's own scripts and nothing else.
See app/sign-in.md, "The app at calbluefc.com/app/".
"""

from pathlib import Path
import re
import unittest


ROOT = Path(__file__).resolve().parents[1]
SCRIPT = re.compile(r"<script\b([^>]*)>(.*?)</script\s*>", re.I | re.S)
SOURCE = re.compile(r"""\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))""", re.I)
KIND = re.compile(r"""\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))""", re.I)
ELSEWHERE = re.compile(r"""(?:\b[a-z][a-z0-9+.-]*:)?//[a-z0-9.-]+""", re.I)
RUNS = ("", "module", "text/javascript", "application/javascript")


def public_pages():
    """Every page the site serves from its root. The app's own page is app/index.html."""
    return sorted(ROOT.glob("*.html"))


def own(address):
    """True for a path inside this site: no scheme, no host, not protocol-relative."""
    address = (address or "").strip()
    return bool(address) and not re.match(r"^(?:[a-z][a-z0-9+.-]*:|//|\\)", address, re.I)


def value(match):
    return next((part for part in match.groups() if part is not None), "") if match else None


def scripts(text):
    """(src or None, type, body) for each script element of a page."""
    for attributes, body in SCRIPT.findall(text):
        kind = (value(KIND.search(attributes)) or "").strip().lower()
        yield value(SOURCE.search(attributes)), kind, body


class PublicPageScriptsTest(unittest.TestCase):
    def test_the_rule_tells_the_sites_own_paths_from_everything_else(self):
        for address in ("script.js", "i18n/lang.js?v=20261201a", "designs/switcher.js", "../i18n/lang.js", "/album.js"):
            self.assertTrue(own(address), address)
        for address in ("https://cdn.example/x.js", "http://cdn.example/x.js", "//cdn.example/x.js", " HTTPS://cdn.example/x.js",
                        "data:text/javascript,alert(1)", "javascript:alert(1)", "blob:https://calbluefc.com/1", "\\\\cdn.example\\x.js",
                        "", None):
            self.assertFalse(own(address), address)

    def test_the_reader_finds_scripts_however_they_are_written(self):
        found = list(scripts('<script src="a.js"></script><SCRIPT SRC=\'https://x.example/b.js\' defer></SCRIPT>'
                             '<script type="application/ld+json">{"url":"https://calbluefc.com"}</script>'
                             '<script>\nload("//x.example/c.js")\n</script><script type=module src=d.js></script>'))
        self.assertEqual([(source, kind) for source, kind, _ in found],
                         [("a.js", ""), ("https://x.example/b.js", ""), (None, "application/ld+json"), (None, ""), ("d.js", "module")])

    def test_there_are_public_pages_to_check(self):
        self.assertGreaterEqual(len(public_pages()), 20)
        self.assertIn(ROOT / "index.html", public_pages())

    def test_every_script_file_a_public_page_loads_is_the_sites_own(self):
        seen = 0
        for page in public_pages():
            for source, _, _ in scripts(page.read_text(encoding="utf-8")):
                if source is None:
                    continue
                seen += 1
                with self.subTest(page=page.name, script=source):
                    self.assertTrue(own(source), f"{page.name} loads a script from another site: {source}. "
                                                 "Move the members app to its own origin first (app/sign-in.md).")
                    self.assertTrue((ROOT / source.split("?")[0].split("#")[0].lstrip("/")).is_file(),
                                    f"{page.name} loads {source}, which is not a file of this site")
        self.assertGreater(seen, 100)

    def test_no_script_written_into_a_public_page_names_another_site(self):
        for page in public_pages():
            for source, kind, body in scripts(page.read_text(encoding="utf-8")):
                # Data blocks (JSON-LD) are not run. Everything a browser runs is checked.
                if source is not None or kind not in RUNS:
                    continue
                with self.subTest(page=page.name):
                    self.assertIsNone(ELSEWHERE.search(body), f"a script written into {page.name} names another site")

    def test_what_the_design_switcher_loads_is_the_sites_own(self):
        # designs/switcher.js adds the stylesheets and the one script a design names in the registry.
        registry = (ROOT / "designs/registry.js").read_text(encoding="utf-8")
        named = re.findall(r"""['"]([^'"\s]+\.(?:js|css)(?:\?[^'"]*)?)['"]""", registry)
        self.assertGreaterEqual(len(named), 4)
        for address in named:
            with self.subTest(asset=address):
                self.assertTrue(own(address), address)
        switcher = (ROOT / "designs/switcher.js").read_text(encoding="utf-8")
        self.assertIn("script.src = active.script;", switcher)
        self.assertIsNone(ELSEWHERE.search(re.sub(r"//[^\n]*", "", switcher).replace("new URL(window.location.href)", "")),
                          "designs/switcher.js names another site")

    def test_no_script_file_of_the_public_site_names_a_script_on_another_site(self):
        files = sorted({ROOT / source.split("?")[0].lstrip("/") for page in public_pages()
                        for source, _, _ in scripts(page.read_text(encoding="utf-8")) if source and own(source)})
        self.assertGreaterEqual(len(files), 10)
        for file in files:
            text = file.read_text(encoding="utf-8")
            with self.subTest(file=file.name):
                self.assertIsNone(re.search(r"""https?://[^\s'"`<>]+?\.m?js\b|\+esm\b|\bimportScripts\s*\(""", text),
                                  f"{file.name} names a script on another site")
                self.assertIsNone(re.search(r"""\bimport\s*\(\s*['"`](?:[a-z][a-z0-9+.-]*:)?//""", text, re.I),
                                  f"{file.name} imports a module from another site")


if __name__ == "__main__":
    unittest.main()
