#!/usr/bin/env python3
"""Check that the Chinese version (i18n/zh.js) covers the text of the public pages.

    python3 scripts/check_i18n.py            every page; exit 1 and list what has no Chinese
    python3 scripts/check_i18n.py --list     the same list, ready to paste into i18n/zh.js

The pages are written in English; i18n/lang.js swaps each piece of text for its entry in
i18n/zh.js when the visitor reads Chinese. This check reads the pages the way that script does
(pieces of text, the same skipped elements, the same blocks and patterns) and fails when a piece
of English text has neither a Chinese entry nor a place on the dictionary's "keep" list (names and
terms left in English on purpose).

It reads the HTML as committed. Text that scripts render later (schedules, news cards) and the
blocks the deploy workflow regenerates on the home page are not text of the page: they are covered
by the dictionary's entries and patterns, and checked in a browser.
"""
import argparse
import json
import pathlib
import re
import sys
from html.parser import HTMLParser

ROOT = pathlib.Path(__file__).resolve().parent.parent
DICTIONARY = "i18n/zh.js"
# The members app has its own dictionary. What its screens draw is checked in a browser
# (app/tests/zh.guard.js); here the dictionary is read, and the app's page is checked.
APP_DICTIONARY = "i18n/zh-app.js"
APP_PAGE = "app/index.html"
# Not part of the public site: the design review tool and a redirect.
SKIPPED_PAGES = {"design-preview.html", "roster.html"}
# Pages whose own text is translated in a later step. Their header and footer are checked now.
# Remove a page from this set when its text is in the dictionary.
NOT_YET = set()
NOT_YET_PREFIXES = ()

# Keep these in step with i18n/lang.js.
SKIPPED_TAGS = {"script", "style", "svg", "noscript", "template", "textarea", "code", "pre"}
ATTRIBUTES = ("aria-label", "alt", "title", "placeholder")
BLOCK_DEPTH = 4
BLOCK_PIECES = 24
SEPARATOR = "\u241e"
LIST_SEPARATORS = (" · ", " • ", " | ")

VOID_TAGS = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source",
             "track", "wbr"}
# The deploy workflow rewrites what stands between these comments on the home page.
GENERATED = re.compile(r"^\s*homepage-(?:poster|schedule):(start|end)\s*$")
LETTERS = re.compile(r"[A-Za-z]")


def squash(value):
    return re.sub(r"\s+", " ", value).strip()


class Node:
    """An element (tag set) or a piece of text (text set) of a page."""

    def __init__(self, tag=None, attrs=None, parent=None, text=None, generated=False):
        self.tag, self.attrs, self.parent, self.text = tag, attrs or {}, parent, text
        self.children, self.generated = [], generated

    def skipped_here(self):
        return self.tag in SKIPPED_TAGS or self.attrs.get("translate") == "no"

    def skipped(self):
        node = self
        while node is not None and node.tag is not None:
            if node.skipped_here():
                return True
            node = node.parent
        return False

    def inside(self, tags):
        node = self.parent
        while node is not None:
            if node.tag in tags:
                return True
            node = node.parent
        return False

    def pieces(self):
        """The pieces of text inside this element, in order; None when there are too many."""
        found = []

        def visit(parent):
            for child in parent.children:
                if child.tag is None:
                    if squash(child.text):
                        found.append(child)
                    if len(found) > BLOCK_PIECES:
                        return False
                elif not child.skipped_here() and not visit(child):
                    return False
            return True

        return found if visit(self) else None


class Page(HTMLParser):
    """The page as a tree, with text split into pieces where the browser splits it."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = Node(tag="#document")
        self.current = self.root
        self.generated = False
        self.buffer = None

    def flush(self):
        if self.buffer is not None:
            self.current.children.append(Node(parent=self.current, text=self.buffer, generated=self.generated))
            self.buffer = None

    def handle_starttag(self, tag, attrs):
        self.flush()
        node = Node(tag=tag, attrs={key: (value or "") for key, value in attrs}, parent=self.current,
                    generated=self.generated)
        self.current.children.append(node)
        if tag not in VOID_TAGS:
            self.current = node

    def handle_startendtag(self, tag, attrs):
        self.flush()
        self.current.children.append(Node(tag=tag, attrs={key: (value or "") for key, value in attrs},
                                          parent=self.current, generated=self.generated))

    def handle_endtag(self, tag):
        self.flush()
        node = self.current
        while node is not None and node.tag != tag:
            node = node.parent
        if node is not None and node.parent is not None:
            self.current = node.parent

    def handle_data(self, data):
        self.buffer = data if self.buffer is None else self.buffer + data

    def handle_comment(self, data):
        self.flush()   # a comment separates two pieces of text, as in the browser
        marker = GENERATED.match(data)
        if marker:
            self.generated = marker.group(1) == "start"

    def close(self):
        super().close()
        self.flush()


def parse(source):
    page = Page()
    page.feed(source)
    page.close()
    return page.root


def read_dictionary(source):
    """The object i18n/zh.js assigns to window.CALBLUE_ZH: JSON with // comments and trailing commas."""
    start = source.index("{", source.index("window.CALBLUE_ZH"))
    end = source.rindex("}")
    out, strings, index, body = [], [], 0, source[start:end + 1]
    while index < len(body):
        char = body[index]
        if char == '"':
            close = index + 1
            while body[close] != '"':
                close += 2 if body[close] == "\\" else 1
            # Set aside, so that a comma before a bracket inside a string is not taken for a trailing one.
            out.append(f"\x00{len(strings)}\x00")
            strings.append(body[index:close + 1])
            index = close + 1
        elif body.startswith("//", index):
            index = body.index("\n", index) if "\n" in body[index:] else len(body)
        elif body.startswith("/*", index):
            index = body.index("*/", index) + 2
        else:
            out.append(char)
            index += 1
    cleaned = re.sub(r",(\s*[}\]])", r"\1", "".join(out))
    cleaned = re.sub(r"\x00(\d+)\x00", lambda match: strings[int(match.group(1))], cleaned)
    twice = []

    def pairs(items):
        seen = set()
        for key, _ in items:
            if key in seen:
                twice.append(f"{json.dumps(key, ensure_ascii=False)} is written twice")
            seen.add(key)
        return dict(items)

    data = json.loads(cleaned, object_pairs_hook=pairs)
    data["problems"] = twice
    return data


class Dictionary:
    def __init__(self, data):
        self.text = data.get("text", {})
        self.keep = set(data.get("keep", []))
        self.names = []
        self.tables = data.get("tables", {})
        self.blocks = {}
        self.block_pieces = set()
        self.problems = list(data.get("problems", []))
        for block in data.get("blocks", []):
            english, chinese = block.get("en"), block.get("zh")
            if not isinstance(english, list) or not isinstance(chinese, list) or len(english) < 2 \
                    or len(english) != len(chinese):
                self.problems.append(f"block {english!r}: needs the same number of pieces, two or more, in en and zh")
                continue
            pieces = [squash(piece) for piece in english]
            self.blocks[SEPARATOR.join(pieces)] = chinese
            self.block_pieces.update(pieces)
        self.patterns = []
        for pattern in data.get("patterns", []):
            try:
                self.patterns.append((re.compile(pattern["match"]), str(pattern.get("zh", ""))))
            except (re.error, KeyError, TypeError) as error:
                self.problems.append(f"pattern {pattern!r}: {error}")
            else:
                for table in re.findall(r"\{(\w+):\$\d\}", str(pattern.get("zh", ""))):
                    if table != "t" and table not in self.tables:
                        self.problems.append(f"pattern {pattern['match']!r}: no table named {table!r}")
        for name in data.get("names", []):
            try:
                self.names.append(re.compile(name))
            except (re.error, TypeError) as error:
                self.problems.append(f"name {name!r}: {error}")
        for english, chinese in self.text.items():
            if english != squash(english):
                self.problems.append(f"text {english!r}: the key has stray whitespace")
            if isinstance(chinese, dict):
                if not chinese or not all(isinstance(value, str) for value in chinese.values()):
                    self.problems.append(f"text {english!r}: every place needs its Chinese")
            elif not isinstance(chinese, str):
                self.problems.append(f"text {english!r}: the Chinese must be text, or text by place")
        for english in self.keep:
            if english in self.text:
                self.problems.append(f"{english!r} is both translated and on the keep list")

    def covers(self, text, depth=0):
        """True when a piece of text standing alone is in Chinese for a reader of Chinese, or kept in
        English on purpose: an entry, a list whose every item is covered, or a pattern whose
        translated parts ({t:$n}) are covered."""
        if not LETTERS.search(text) or text in self.text or text in self.keep:
            return True
        if any(name.search(text) for name in self.names):
            return True
        if depth > 3:
            return False
        for separator in LIST_SEPARATORS:
            if separator in text and all(self.covers(item, depth + 1) for item in text.split(separator)):
                return True
        for pattern, chinese in self.patterns:
            match = pattern.search(text)
            if match and all(self.covers(squash(match.group(int(index)) or ""), depth + 1)
                             for index in re.findall(r"\{t:\$(\d)\}", chinese)):
                return True
        return False

    def block_for(self, node):
        """The Chinese pieces of the block this piece of text belongs to, if any."""
        element = node.parent
        for _ in range(BLOCK_DEPTH):
            if element is None or element.tag is None or element.tag == "#document":
                return None
            pieces = element.pieces()
            if pieces is None:
                return None
            if len(pieces) > 1 and SEPARATOR.join(squash(piece.text) for piece in pieces) in self.blocks:
                return pieces
            element = element.parent
        return None


def page_strings(root, whole_page=True):
    """Every piece of text and attribute value of a page that a visitor meets, as (kind, text, node)."""
    found = []

    def visit(element):
        for name in ATTRIBUTES:
            value = squash(element.attrs.get(name, ""))
            if value and not element.generated and (whole_page or element.inside({"header", "footer"})
                                                    or element.tag in {"header", "footer"}):
                found.append((name, value, element))
        for child in element.children:
            if child.tag is None:
                text = squash(child.text)
                if text and not child.generated and (whole_page or child.inside({"header", "footer"})):
                    found.append(("text", text, child))
            elif not child.skipped_here():
                visit(child)

    visit(root)
    return found


def missing_in_page(root, dictionary, whole_page=True):
    """What a page says in English that the dictionary does not cover: [(kind, text or block pieces)]."""
    missing, in_block = [], set()
    strings = page_strings(root, whole_page)
    for kind, text, node in strings:
        if kind == "text" and text in dictionary.block_pieces and id(node) not in in_block:
            pieces = dictionary.block_for(node)
            if pieces:
                in_block.update(id(piece) for piece in pieces)
    for kind, text, node in strings:
        if id(node) in in_block and kind == "text":
            continue
        if not dictionary.covers(text):
            missing.append((kind, text))
    return missing


def is_not_yet(name):
    return name in NOT_YET or name.startswith(NOT_YET_PREFIXES)


def check(root=ROOT):
    """Returns (problems with the dictionary, {page: missing strings}, pages checked)."""
    dictionary = Dictionary(read_dictionary((root / DICTIONARY).read_text(encoding="utf-8")))
    missing, pages = {}, 0
    for path in sorted(root.glob("*.html")):
        if path.name in SKIPPED_PAGES:
            continue
        pages += 1
        source = path.read_text(encoding="utf-8")
        problems = []
        for asset in ("i18n/lang.css", "i18n/zh.js", "i18n/lang.js"):
            if asset not in source:
                problems.append(("page", f"does not load {asset}"))
        problems.extend(missing_in_page(parse(source), dictionary, whole_page=not is_not_yet(path.name)))
        if problems:
            missing[path.name] = problems
    problems = list(dictionary.problems)
    if (root / APP_DICTIONARY).is_file():
        app = Dictionary(read_dictionary((root / APP_DICTIONARY).read_text(encoding="utf-8")))
        problems.extend(f"({APP_DICTIONARY}) {problem}" for problem in app.problems)
        source = (root / APP_PAGE).read_text(encoding="utf-8")
        missed = [("page", f"does not load {asset}") for asset in ("i18n/lang.css", APP_DICTIONARY, "i18n/lang.js")
                  if asset not in source]
        missed.extend(missing_in_page(parse(source), app))
        if missed:
            missing[APP_PAGE] = missed
    return problems, missing, pages


def main(argv=None):
    parser = argparse.ArgumentParser(description="Check that i18n/zh.js covers the public pages.")
    parser.add_argument("--list", action="store_true", help="print what is missing as dictionary lines")
    args = parser.parse_args(argv)
    problems, missing, pages = check()
    if args.list:
        seen = set()
        for name, strings in missing.items():
            for kind, text in strings:
                if kind != "page" and text not in seen:
                    seen.add(text)
                    print(f"    {json.dumps(text, ensure_ascii=False)}: \"\",")
        return 1 if problems or missing else 0
    for problem in problems:
        print(f"{DICTIONARY}: {problem}", file=sys.stderr)
    for name, strings in missing.items():
        for kind, text in strings:
            where = "" if kind in ("text", "page") else f" ({kind})"
            print(f"{name}: no Chinese for{where}: {text}" if kind != "page" else f"{name}: {text}", file=sys.stderr)
    if problems or missing:
        count = sum(len(strings) for strings in missing.values())
        print(f"check_i18n: {len(problems)} problem(s) in the dictionary, {count} piece(s) of text without Chinese. "
              f"Add each to \"text\" in {DICTIONARY}, or to \"keep\" when it stays in English.", file=sys.stderr)
        return 1
    later = sum(1 for path in ROOT.glob("*.html") if path.name not in SKIPPED_PAGES and is_not_yet(path.name))
    print(f"check_i18n: ok ({pages} pages and the members app's page; the Chinese covers every piece of text"
          + (f"; {later} page(s) are checked for their header and footer only until their text is translated)"
             if later else ")"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
