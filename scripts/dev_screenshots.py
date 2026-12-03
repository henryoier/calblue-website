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
LANG = sys.argv[2] if len(sys.argv) > 2 else "zh"
SHOTS = [("list-signed-out", PHONE), ("list", PHONE), ("list-phone", PHONE), ("session-signed-out", PHONE), ("session", PHONE),
         ("session-parent", PHONE), ("game", PHONE), ("run", PHONE), ("check-in", PHONE), ("check-in-teams", PHONE),
         ("finish", PHONE), ("finished", PHONE), ("fees", PHONE), ("attendance", PHONE), ("attendance", DESKTOP),
         ("manage", PHONE), ("manage-new", PHONE), ("manage-copy", PHONE), ("admins", PHONE)]


def chrome(browser, url, profile, *extra):
    command = [browser, "--headless=new", "--no-sandbox", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
               "--disable-extensions", "--disable-background-networking", "--disable-sync", "--mute-audio",
               "--hide-scrollbars", f"--user-data-dir={profile}", "--virtual-time-budget=20000", *extra, url]
    return subprocess.run(command, capture_output=True, text=True, timeout=120)


SHEETS = [
    ("sheet-1-signing-up", "Signing up", [("list-signed-out", "The list: no sign-in needed"),
                                          ("session-signed-out", "A plain list: add your name"),
                                          ("game", "A session with teams, names added without an account"),
                                          ("session", "Signed in: one tap, with your own identity")]),
    ("sheet-2-running", "Running a session (admins and captains)", [("check-in-teams", "Before kick-off: move players, add or remove names"),
                                                                    ("check-in", "At the field: check-in"),
                                                                    ("finish", "Finish: who will be charged"),
                                                                    ("finished", "After finishing")]),
    ("sheet-3-creating", "Creating sessions (admins and team organisers)", [("manage", "Manage sessions"),
                                                                            ("manage-new", "A new session"),
                                                                            ("manage-copy", "A copy of last week's game, with its teams")]),
    ("sheet-4-admin", "Admin screens", [("fees", "Fees"), ("attendance", "Attendance"), ("admins", "Admins")]),
]


def sheets(browser, out, heights, profile):
    """One wide picture per group: four phone screens side by side, each with a caption."""
    for name, title, screens in SHEETS:
        tallest = max(heights.get(shot, 0) for shot, _ in screens)
        cells = "".join(f'<figure><figcaption>{caption}</figcaption><img src="{shot}-{PHONE}.png" width="{PHONE}"></figure>'
                        for shot, caption in screens)
        page = out / f"{name}.html"
        page.write_text(f"""<!doctype html><meta charset="utf-8"><title>{title}</title>
<style>body{{margin:0;padding:20px 24px;background:#e8ecf3;font:600 20px/1.3 -apple-system,'Helvetica Neue',Arial,sans-serif;color:#0b1730}}
h1{{font-size:28px;margin:0 0 16px}}main{{display:flex;gap:24px;align-items:flex-start}}
figure{{margin:0}}figcaption{{margin:0 0 8px}}img{{display:block;border:1px solid #94a3b8;border-radius:10px}}</style>
<h1>{title}</h1><main>{cells}</main>""", encoding="utf-8")
        width, height = len(screens) * PHONE + (len(screens) + 1) * 24, tallest + 130
        path = out / f"{name}.png"
        chrome(browser, page.resolve().as_uri(), profile, f"--window-size={width},{height}", f"--screenshot={path}")
        print(f"SHEET {name} {'saved' if path.is_file() else 'NOT SAVED'} {width}x{height}")


def main():
    out = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "shots")
    out.mkdir(parents=True, exist_ok=True)
    heights = {}
    browser = browser_tests.find_browser()
    if not browser:
        print("dev_screenshots: no Chrome found")
        return 1
    failed = 0
    with browser_tests.serve(ROOT) as (server, base), tempfile.TemporaryDirectory() as profile:
        for shot, width in SHOTS:
            url = f"{base}app/tests/gallery.html?shot={shot}&w={width}&lang={LANG}"
            dom = chrome(browser, url, profile, f"--window-size={width},900", "--dump-dom").stdout
            title = re.search(r"<title>(.*?)</title>", dom or "", re.S)
            state = title.group(1).strip() if title else "no page"
            ready = re.match(r"READY (\d+) (OK|ERROR.*?)(?: (doc=\S+))?$", state)
            if not ready:
                failed += 1
                print(f"SHOT {shot}@{width} FAILED: {state[:200]}")
                continue
            height = min(int(ready.group(1)) + 40, 6000)
            path = out / f"{shot}-{width}.png"
            chrome(browser, url, profile, f"--window-size={width},{height}", f"--screenshot={path}")
            ok = path.is_file() and path.stat().st_size > 2000
            if width == PHONE:
                heights[shot] = height
            failed += 0 if ok and ready.group(2) == "OK" else 1
            print(f"SHOT {shot}@{width} {'saved' if ok else 'NOT SAVED'} height={height} page={ready.group(2)} {ready.group(3) or ''}")
        if server.misses:
            print("missing files:", sorted(set(server.misses))[:10])
        sheets(browser, out, heights, profile)
    print(f"dev_screenshots: {len(SHOTS) - failed}/{len(SHOTS)} screens photographed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
