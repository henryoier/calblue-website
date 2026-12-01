#!/usr/bin/env python3
"""TEMPORARY (development only): photograph each session screen in headless Chrome.

Serves the repository, opens app/tests/gallery.html once per screen to learn the page height, then
again to take the picture. Writes PNG files and prints one line per screen.
"""
import pathlib
import re
import subprocess
import sys
import tempfile

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import run_browser_tests as browser_tests  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parent.parent
PHONE, DESKTOP = 390, 1100
SHOTS = [("list", PHONE), ("list", DESKTOP), ("list-signed-out", PHONE), ("session", PHONE), ("session-parent", PHONE),
         ("session-signed-out", PHONE), ("run", PHONE), ("check-in", PHONE), ("finish", PHONE), ("finished", PHONE),
         ("fees", PHONE), ("attendance", PHONE), ("attendance", DESKTOP), ("manage", PHONE), ("manage", DESKTOP),
         ("manage-new", PHONE), ("manage-copy", PHONE)]


def chrome(browser, url, profile, *extra):
    command = [browser, "--headless=new", "--no-sandbox", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
               "--disable-extensions", "--disable-background-networking", "--disable-sync", "--mute-audio",
               "--hide-scrollbars", f"--user-data-dir={profile}", "--virtual-time-budget=20000", *extra, url]
    return subprocess.run(command, capture_output=True, text=True, timeout=120)


def main():
    out = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "shots")
    out.mkdir(parents=True, exist_ok=True)
    browser = browser_tests.find_browser()
    if not browser:
        print("dev_screenshots: no Chrome found")
        return 1
    failed = 0
    with browser_tests.serve(ROOT) as (server, base), tempfile.TemporaryDirectory() as profile:
        for shot, width in SHOTS:
            url = f"{base}app/tests/gallery.html?shot={shot}"
            dom = chrome(browser, url, profile, f"--window-size={width},900", "--dump-dom").stdout
            title = re.search(r"<title>(.*?)</title>", dom or "", re.S)
            state = title.group(1).strip() if title else "no page"
            ready = re.match(r"READY (\d+) (.*)", state)
            if not ready:
                failed += 1
                print(f"SHOT {shot}@{width} FAILED: {state[:200]}")
                continue
            height = min(int(ready.group(1)) + 8, 6000)
            path = out / f"{shot}-{width}.png"
            chrome(browser, url, profile, f"--window-size={width},{height}", f"--screenshot={path}")
            ok = path.is_file() and path.stat().st_size > 2000
            failed += 0 if ok and ready.group(2) == "OK" else 1
            print(f"SHOT {shot}@{width} {'saved' if ok else 'NOT SAVED'} height={height} page={ready.group(2)}")
        if server.misses:
            print("missing files:", sorted(set(server.misses))[:10])
    print(f"dev_screenshots: {len(SHOTS) - failed}/{len(SHOTS)} screens photographed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
