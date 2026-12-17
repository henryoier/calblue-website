"""The check that the Chinese version covers the public pages, and the committed pages against it."""

import pathlib
import re
import unittest

from scripts import check_i18n

ROOT = pathlib.Path(__file__).resolve().parents[1]


def dictionary(**parts):
    return check_i18n.Dictionary({"text": {}, "blocks": [], "patterns": [], "tables": {}, "keep": [], **parts})


def missing(source, whole_page=True, **parts):
    return check_i18n.missing_in_page(check_i18n.parse(source), dictionary(**parts), whole_page)


class ReadDictionaryTest(unittest.TestCase):
    def test_reads_json_with_comments_and_trailing_commas(self):
        source = '''/* header with { braces } and "quotes" */
window.CALBLUE_ZH = {
  // a comment
  "text": { "A // not a comment": "甲", "Say \\"hi\\"": "说“嗨”", },
  "keep": ["B", /* inline */ "C",],
};
'''
        data = check_i18n.read_dictionary(source)
        self.assertEqual(data["text"], {"A // not a comment": "甲", 'Say "hi"': "说“嗨”"})
        self.assertEqual(data["keep"], ["B", "C"])

    def test_the_same_english_twice_is_a_problem(self):
        source = 'window.CALBLUE_ZH = { "text": { "News": "新闻", "News": "消息" } };'
        self.assertIn('"News" is written twice', " ".join(check_i18n.read_dictionary(source)["problems"]))

    def test_problems_in_entries_are_named(self):
        broken = dictionary(
            text={" Padded ": "甲", "Kept": "乙", "Empty": {}},
            blocks=[{"en": ["one"], "zh": ["一"]}, {"en": ["a", "b"], "zh": ["甲"]}],
            patterns=[{"match": "(", "zh": "x"}, {"match": "^a$", "zh": "{nowhere:$1}"}],
            keep=["Kept"])
        text = " | ".join(broken.problems)
        for expected in ("stray whitespace", "both translated and on the keep list", "every place needs its Chinese",
                         "same number of pieces", "no table named 'nowhere'"):
            self.assertIn(expected, text)
        self.assertEqual(len(broken.problems), 7, broken.problems)


class PageTest(unittest.TestCase):
    def test_text_is_split_where_the_browser_splits_it(self):
        root = check_i18n.parse("<p>one<br>two<!-- c -->three &amp; four<img alt='x'>five</p>")
        pieces = [piece.text for piece in root.children[0].pieces()]
        self.assertEqual(pieces, ["one", "two", "three & four", "five"])

    def test_text_a_visitor_never_reads_is_not_text_of_the_page(self):
        source = ("<html><head><title>T</title><style>.a{}</style><script>var a = 'Script';</script></head>"
                  "<body><svg><text>Drawn</text></svg><pre>Code</pre><p translate='no'>Name <b>Bold</b></p>"
                  "<p>Read</p></body></html>")
        self.assertEqual(missing(source), [("text", "T"), ("text", "Read")])

    def test_what_the_deploy_regenerates_is_not_text_of_the_page(self):
        source = ("<p>Before</p><!-- homepage-schedule:start --><p aria-label='Made'>Saturday</p>"
                  "<!-- homepage-schedule:end --><p>After</p><!-- homepage-poster:start --><b>Poster</b>"
                  "<!-- homepage-poster:end -->")
        self.assertEqual(missing(source), [("text", "Before"), ("text", "After")])


class CoverageTest(unittest.TestCase):
    def test_entries_patterns_and_kept_names_cover_text_and_attributes(self):
        source = ('<p>News</p><p>In 5 days</p><p>SF Glens</p><p>1996 · ∞ →</p><p>Missing</p>'
                  '<img alt="A crest"><button aria-label="Open" title="Hover"></button><input placeholder="Find">')
        found = missing(source, text={"News": "新闻", "A crest": "队徽", "Open": "打开"},
                        patterns=[{"match": "^In (\\d+) days$", "zh": "$1 天后"}], keep=["SF Glens"])
        self.assertEqual(found, [("text", "Missing"), ("title", "Hover"), ("placeholder", "Find")])

    def test_the_reader_leaves_text_alone_where_it_looks_like_a_trailing_comma_or_a_comment(self):
        source = """window.CALBLUE_ZH = {
          // a comment
          "text": { "a, ]": "甲", "b // c": "乙", },
          "patterns": [ { "match": "^([\\\\d,]+) photos$", "zh": "$1 张" }, ],
        };"""
        data = check_i18n.read_dictionary(source)
        self.assertEqual(data["text"], {"a, ]": "甲", "b // c": "乙"})
        self.assertEqual(data["patterns"][0]["match"], "^([\\d,]+) photos$")
        self.assertEqual(missing("<p>1,201 photos</p>", patterns=data["patterns"]), [])

    def test_a_list_is_covered_item_by_item(self):
        parts = dict(text={"Win": "胜", "Home": "主场"}, keep=["Abronzino Cup"])
        self.assertEqual(missing("<p>Win · Home · Abronzino Cup</p><p>Win • Home</p><p>Home | Abronzino Cup</p>", **parts), [])
        # One item with neither Chinese nor a place on the keep list leaves the whole list uncovered.
        self.assertEqual(missing("<p>Win · Home · Fair Oaks Park</p>", **parts), [("text", "Win · Home · Fair Oaks Park")])

    def test_a_pattern_covers_text_only_when_what_it_translates_is_covered(self):
        patterns = [{"match": "^(.+) (→|↗)$", "zh": "{t:$1} $2"}, {"match": "^In (\\d+) days$", "zh": "$1 天后"}]
        self.assertEqual(missing("<a>View schedule →</a><a>Kylin Cup ↗</a><p>In 5 days →</p>", patterns=patterns,
                                 text={"View schedule": "查看赛程"}, keep=["Kylin Cup"]), [])
        self.assertEqual(missing("<a>Buy tickets →</a>", patterns=patterns), [("text", "Buy tickets →")])
        # A part the pattern copies ($1, not {t:$1}) is a name or a number and needs no entry.
        self.assertEqual(missing("<p>Photos of Sam</p>", patterns=[{"match": "^Photos of (.+)$", "zh": "$1 的照片"}]), [])

    def test_a_block_covers_its_pieces_only_together(self):
        block = [{"en": ["Read the", "league table", "today."], "zh": ["今天就看", "积分榜", "。"]}]
        self.assertEqual(missing('<p>Read the <a href="#">league table</a> today.</p>', blocks=block), [])
        self.assertEqual(missing("<div><p>Read the <a>league <b>table</b></a> today.</p></div>", blocks=block),
                         [("text", "Read the"), ("text", "league"), ("text", "table"), ("text", "today.")])
        self.assertEqual(missing("<p>Read the</p><p>today.</p>", blocks=block),
                         [("text", "Read the"), ("text", "today.")])
        # The block may start a few elements above the text, as in the browser.
        self.assertEqual(missing("<p><span><b>Read the</b></span> <a>league table</a> today.</p>", blocks=block), [])

    def test_header_and_footer_only_until_a_page_is_translated(self):
        source = ('<a class="skip-link">Skip</a><header><nav aria-label="Menu"><a>News</a></nav></header>'
                  '<main><p>Body</p><img alt="Picture"></main><footer><p>Foot</p></footer>')
        self.assertEqual(missing(source, whole_page=False), [("aria-label", "Menu"), ("text", "News"), ("text", "Foot")])
        self.assertEqual(len(missing(source)), 6)


class RepositoryTest(unittest.TestCase):
    def test_the_dictionary_covers_the_pages(self):
        problems, missing_strings, pages = check_i18n.check(ROOT)
        self.assertEqual(problems, [])
        self.assertEqual(missing_strings, {})
        self.assertGreaterEqual(pages, 26)

    def test_every_page_but_the_review_tool_and_the_redirect_loads_the_language_switch(self):
        for path in ROOT.glob("*.html"):
            source = path.read_text(encoding="utf-8")
            loads = "i18n/lang.js" in source
            self.assertEqual(loads, path.name not in check_i18n.SKIPPED_PAGES, path.name)
            if loads:
                # The dictionary first, then the script that reads it; both before the page's own scripts run.
                self.assertLess(source.index("i18n/zh.js"), source.index("i18n/lang.js"), path.name)
                self.assertLess(source.index("i18n/lang.js"), source.index("</head>"), path.name)
                self.assertNotRegex(source, r'<script[^>]*(?:defer|async)[^>]*src="i18n/', path.name)

    def test_the_chinese_is_chinese(self):
        data = check_i18n.read_dictionary((ROOT / check_i18n.DICTIONARY).read_text(encoding="utf-8"))
        chinese = re.compile(r"[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]")   # a character or a full-width mark
        for english, entry in data["text"].items():
            for value in (entry.values() if isinstance(entry, dict) else [entry]):
                self.assertTrue(value.strip(), english)
                self.assertRegex(value, chinese, english)
                self.assertNotEqual(value.strip(), english, english)
        for block in data["blocks"]:
            self.assertRegex("".join(block["zh"]), chinese, block["en"])
        for pattern in data["patterns"]:
            groups = re.compile(pattern["match"]).groups
            for index in re.findall(r"\$(\d)", pattern["zh"]):
                self.assertLessEqual(int(index), groups, pattern["match"])
            self.assertTrue(pattern["match"].startswith("^") and pattern["match"].endswith("$"), pattern["match"])

    def test_this_check_reads_pages_the_way_the_browser_script_does(self):
        script = (ROOT / "i18n" / "lang.js").read_text(encoding="utf-8")
        tags = set(re.search(r"SKIPPED_TAGS = new Set\(\[([^\]]*)\]\)", script).group(1).replace("'", "").replace(" ", "").split(","))
        self.assertEqual({tag.lower() for tag in tags}, check_i18n.SKIPPED_TAGS)
        attributes = re.search(r"const ATTRIBUTES = \[([^\]]*)\]", script).group(1).replace("'", "").replace(" ", "").split(",")
        self.assertEqual(tuple(attributes), check_i18n.ATTRIBUTES)
        separators = re.search(r"const LIST_SEPARATORS = \[([^\]]*)\]", script).group(1)
        self.assertEqual(tuple(re.findall(r"'([^']*)'", separators)), check_i18n.LIST_SEPARATORS)
        self.assertEqual(int(re.search(r"const BLOCK_DEPTH = (\d+)", script).group(1)), check_i18n.BLOCK_DEPTH)
        self.assertEqual(int(re.search(r"const BLOCK_PIECES = (\d+)", script).group(1)), check_i18n.BLOCK_PIECES)
        # The browser tests name the same skipped elements and attributes.
        test = (ROOT / "i18n" / "tests" / "lang.test.js").read_text(encoding="utf-8")
        listed = set(re.search(r"const SKIPPED = new Set\(\[([^\]]*)\]\)", test).group(1).replace('"', "").replace(" ", "").split(","))
        self.assertEqual({tag.lower() for tag in listed}, check_i18n.SKIPPED_TAGS)

    def test_the_samples_of_script_drawn_text_are_in_step_with_the_dictionary(self):
        import json
        samples = json.loads((ROOT / "i18n" / "tests" / "samples.json").read_text(encoding="utf-8"))
        dictionary = check_i18n.Dictionary(check_i18n.read_dictionary(
            (ROOT / check_i18n.DICTIONARY).read_text(encoding="utf-8")))
        chinese = re.compile(r"[\u3400-\u9fff]")
        for english, expected in samples["text"] + samples["attributes"]:
            self.assertRegex(expected, chinese, english)
        # An unscoped sample may only have a scoped translation, never a default.
        for english in samples["unchanged"]:
            entry = dictionary.text.get(english, {})
            self.assertIsInstance(entry, dict, english)
            self.assertNotIn("", entry, english)

    def test_a_name_by_its_shape_is_covered_alone_and_inside_a_list(self):
        self.assertEqual(missing("<h3>CalBlue vs Legends SC</h3><p>CalBlue vs Hunters • 69 photos</p>",
                                 names=["^CalBlue vs .+$"], patterns=[{"match": "^(\\d+) photos$", "zh": "$1 张照片"}]), [])
        self.assertEqual(missing("<h3>Legends SC vs CalBlue</h3>", names=["^CalBlue vs .+$"]), [("text", "Legends SC vs CalBlue")])

    def test_the_members_app_has_its_own_dictionary_and_its_page_loads_the_switch(self):
        source = (ROOT / check_i18n.APP_PAGE).read_text(encoding="utf-8")
        for asset in ("i18n/lang.css", check_i18n.APP_DICTIONARY, "i18n/lang.js"):
            self.assertIn(asset, source)
        self.assertNotIn("i18n/zh.js", source, "a page loads one dictionary")
        app = check_i18n.Dictionary(check_i18n.read_dictionary(
            (ROOT / check_i18n.APP_DICTIONARY).read_text(encoding="utf-8")))
        self.assertEqual(app.problems, [])
        # The page's own words, shown before the app starts, are covered by the app's dictionary.
        self.assertEqual(check_i18n.missing_in_page(check_i18n.parse(source), app), [])
        chinese = re.compile(r"[\u3400-\u9fff]")
        for english, entry in app.text.items():
            for value in (entry.values() if isinstance(entry, dict) else [entry]):
                self.assertRegex(value, chinese, english)

    def test_the_samples_of_the_app_are_in_step_with_its_dictionary(self):
        import json
        samples = json.loads((ROOT / "i18n" / "tests" / "app-samples.json").read_text(encoding="utf-8"))
        app = check_i18n.Dictionary(check_i18n.read_dictionary(
            (ROOT / check_i18n.APP_DICTIONARY).read_text(encoding="utf-8")))
        chinese = re.compile(r"[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]")   # also a team's name in full-width brackets
        self.assertGreaterEqual(len(samples["text"]), 80)
        for english, expected in samples["text"]:
            self.assertRegex(expected, chinese, english)
        # A sample that must stay as written has no entry of its own.
        for english in samples["unchanged"]:
            self.assertNotIn(english, app.text, english)

    def test_the_app_recorder_reads_text_the_way_the_browser_script_does(self):
        script = (ROOT / "i18n" / "lang.js").read_text(encoding="utf-8")
        recorder = (ROOT / "app" / "tests" / "zh.recorder.js").read_text(encoding="utf-8")
        guard = (ROOT / "app" / "tests" / "zh.guard.js").read_text(encoding="utf-8")
        tags = lambda source, name: set(re.findall(r"['\"]([A-Z]+)['\"]", re.search(name + r" = new Set\(\[([^\]]*)\]\)", source).group(1)))
        self.assertEqual(tags(recorder, "SKIPPED"), tags(script, "SKIPPED_TAGS"))
        attributes = lambda source: re.findall(r"['\"]([a-z-]+)['\"]", re.search(r"const ATTRIBUTES = \[([^\]]*)\]", source).group(1))
        self.assertEqual(attributes(recorder), attributes(script))
        separators = lambda source: re.findall(r"['\"]( [^'\"] )['\"]", re.search(r"const LIST_SEPARATORS = \[([^\]]*)\]", source).group(1))
        self.assertEqual(separators(guard), separators(script))

    def test_pages_named_as_not_yet_translated_exist(self):
        for name in check_i18n.NOT_YET:
            self.assertTrue((ROOT / name).is_file(), name)


if __name__ == "__main__":
    unittest.main()
