#!/usr/bin/env python3
"""TEMPORARY (development only): runs the app's browser test page and saves every piece of text its
screens showed, with the suites that showed it. Usage: dev_collect.py OUT_DIR"""
import collections
import json
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.parse

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import run_browser_tests as browser_tests  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parent.parent
REPORT = '      await report(document.getElementById("out"));'
DUMP = """
      {
        const { recordedText } = await import("./zh.recorder.js");
        const dump = document.createElement("script");
        dump.type = "application/json"; dump.id = "zh-strings";
        dump.textContent = encodeURIComponent(JSON.stringify([...recordedText()].map(([text, suites]) => [text, [...suites]])));
        document.body.append(dump);
      }"""


def main():
    out = pathlib.Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    browser = browser_tests.find_browser()
    profile = tempfile.mkdtemp(prefix="calblue-collect-")
    # A copy of the test page that also writes what the screens showed into itself.
    page = (ROOT / "app" / "tests" / "index.html").read_text(encoding="utf-8")
    assert page.count(REPORT) == 1
    copy = ROOT / "app" / "tests" / "collect.html"
    copy.write_text(page.replace(REPORT, REPORT + DUMP), encoding="utf-8")
    try:
        with browser_tests.serve(ROOT) as (server, base):
            command = browser_tests.browser_command(browser, base + "app/tests/collect.html", profile, no_sandbox=True)
            done = subprocess.run(command, capture_output=True, timeout=300)
    finally:
        shutil.rmtree(profile, ignore_errors=True)
        copy.unlink()
    dom = done.stdout.decode("utf-8", errors="replace")
    title = re.search(r"<title[^>]*>(.*?)</title>", dom, re.S)
    print("page:", title.group(1).strip() if title else "no title")
    match = re.search(r'<script type="application/json" id="zh-strings">(.*?)</script>', dom, re.S)
    if not match:
        print("VERDICT collect FAIL: the page carries no recorded text")
        return 0
    strings = json.loads(urllib.parse.unquote(match.group(1)))
    (out / "corpus.json").write_text(json.dumps(strings, ensure_ascii=False, indent=0), encoding="utf-8")
    suites = collections.Counter(suite for _, where in strings for suite in where)
    print("by suite:", ", ".join(f"{name} {count}" for name, count in suites.most_common()))
    print(f"VERDICT collect PASS {len(strings)} pieces of text, {sum(len(text) for text, _ in strings)} characters")
    return 0


if __name__ == "__main__":
    sys.exit(main())
