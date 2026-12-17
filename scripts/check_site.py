#!/usr/bin/env python3
"""Small dependency-free validation for the CalBlue static site."""

from __future__ import annotations

from html.parser import HTMLParser
import json
from pathlib import Path
import re
import sys

from check_secrets import check_repository
from check_app_shell import check_app_shell


ROOT = Path(__file__).resolve().parent.parent
PAGES = tuple(ROOT.glob("*.html"))
ALBUMS = {
    "swpl-sf-glens": 99,
    "swpl-bay-area-united": 341,
    "swpl-albion-sc-silicon-valley": 301,
    "swpl-south-san-francisco-ac": 301,
    "swpl-legends-sc": 159,
    "abronzino-south-san-francisco-ac": 126,
    "nccsf-hunters": 69,
    "tiger": 135,
    "nbh": 58,
    "sfu": 24,
    "hehe": 66,
    "btg": 28,
    "upsl-athletico": 34,
    "upsl-bay-area": 32,
    "upsl-san-ramon": 51,
    "kylin-aurora": 44,
    "kylin-dallas-group": 41,
    "kylin-kirin": 28,
    "kylin-dallas-third": 14,
}
# Every page but the redirect is drawn with the site's one stylesheet.
STYLED_PAGES = tuple(page for page in PAGES if page.name != "roster.html")


class PageParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.ids: set[str] = set()
        self.gallery_sections: list[str] = []
        self.references: list[str] = []
        self.has_title = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        values = dict(attrs)
        if tag == "title":
            self.has_title = True
        if values.get("id"):
            self.ids.add(values["id"] or "")
        # A deploy may add temporary categories and a Latest albums section.
        # Only the permanent competition sections belong in the global menu.
        if (tag == "section" and "gallery-category" in (values.get("class") or "").split()
                and "data-gallery-added" not in values and "data-gallery-latest" not in values):
            self.gallery_sections.append(values.get("id") or "")
        for key in ("href", "src"):
            value = values.get(key)
            if value:
                self.references.append(value)


def check_page(path: Path) -> list[str]:
    parser = PageParser()
    parser.feed(path.read_text(encoding="utf-8"))
    errors: list[str] = []

    if not parser.has_title:
        errors.append(f"{path.name}: missing title")

    for reference in parser.references:
        if reference.startswith("#"):
            anchor = reference[1:]
            if anchor and anchor not in parser.ids:
                errors.append(f"{path.name}: missing anchor {reference}")
            continue
        if reference.startswith(("http://", "https://", "mailto:")):
            continue
        if reference == "./":
            continue
        local_reference = reference.split("#", 1)[0].split("?", 1)[0]
        local_path = (path.parent / local_reference).resolve()
        if not local_path.exists():
            errors.append(f"{path.name}: missing local file {reference}")

    return errors


def main() -> int:
    errors = [error for page in PAGES for error in check_page(page)]

    for path, finding in check_repository(ROOT):
        errors.append(f"{path.relative_to(ROOT)}: {finding}")

    try:
        swpl = json.loads((ROOT / "data" / "swpl.json").read_text(encoding="utf-8"))
        if swpl.get("schemaVersion") != 1:
            errors.append("data/swpl.json: unsupported schemaVersion")
        if swpl.get("team", {}).get("name") != "CalBlue FC":
            errors.append("data/swpl.json: expected the CalBlue FC team")
        if not isinstance(swpl.get("fixtures"), list):
            errors.append("data/swpl.json: fixtures must be a list")
    except (OSError, json.JSONDecodeError) as error:
        errors.append(f"data/swpl.json: {error}")

    try:
        swpl_overrides = json.loads((ROOT / "data" / "swpl-overrides.json").read_text(encoding="utf-8"))
        override_fixtures = swpl_overrides.get("fixtures")
        if not isinstance(override_fixtures, list):
            errors.append("data/swpl-overrides.json: fixtures must be a list (empty when no overrides are needed)")
            override_fixtures = []
        for fixture in override_fixtures:
            if not isinstance(fixture, dict):
                errors.append("data/swpl-overrides.json: each fixture must be an object")
                continue
            if "abronzino" in str(fixture.get("competition", "")).lower() and fixture.get("eventOnly"):
                errors.append("data/swpl-overrides.json: Cup fixtures must have named opponents, not date placeholders")
            for side in ("home", "away"):
                team = fixture.get(side)
                logo = team.get("logo") if isinstance(team, dict) else None
                if not isinstance(logo, str) or not logo.startswith("https://nisa.sportzstudio.com/team_images/"):
                    errors.append(f"data/swpl-overrides.json: {side} team is missing its official crest")
    except (OSError, json.JSONDecodeError) as error:
        errors.append(f"data/swpl-overrides.json: {error}")

    try:
        nccsf = json.loads((ROOT / "data" / "nccsf.json").read_text(encoding="utf-8"))
        if nccsf.get("schemaVersion") != 1:
            errors.append("data/nccsf.json: unsupported schemaVersion")
        if nccsf.get("team", {}).get("name") != "CalBlue":
            errors.append("data/nccsf.json: expected the CalBlue team")
        if nccsf.get("season", {}).get("leagueId") != 36:
            errors.append("data/nccsf.json: expected the 2026 NCCSF Fall League")
        if not isinstance(nccsf.get("fixtures"), list):
            errors.append("data/nccsf.json: fixtures must be a list")
        else:
            for fixture in nccsf["fixtures"]:
                for side in ("home", "away"):
                    logo = fixture.get(side, {}).get("logo", "")
                    if not logo.startswith("https://nccsf.org/en/img/team/logo/"):
                        errors.append(f"data/nccsf.json: {side} team is missing its official crest")
    except (OSError, json.JSONDecodeError) as error:
        errors.append(f"data/nccsf.json: {error}")

    homepage = (ROOT / "index.html").read_text(encoding="utf-8")
    if "data-swpl-schedule" not in homepage or "swpl-schedule.js" not in homepage:
        errors.append("index.html: missing SWPL schedule integration")
    if "data-nccsf-source" not in homepage:
        errors.append("index.html: missing NCCSF schedule integration")
    if "data-fixture-toggle" not in homepage or "fixture-row-crest" not in (ROOT / "swpl-schedule.js").read_text(encoding="utf-8"):
        errors.append("index.html: missing expandable fixture list with opponent crests")
    for page_name, feed in (
        ("competition-swpl.html", "data/swpl.json"),
        ("competition-nccsf.html", "data/nccsf.json"),
    ):
        competition_page = (ROOT / page_name).read_text(encoding="utf-8")
        if feed not in competition_page or "competition-schedule.js" not in competition_page:
            errors.append(f"{page_name}: missing competition schedule integration")
    if "data-matchday-poster" not in homepage:
        errors.append("index.html: missing match-day poster section")
    if "data-news-feed" not in homepage or "news.js" not in homepage:
        errors.append("index.html: missing club news feed")
    news_page = (ROOT / "news.html").read_text(encoding="utf-8")
    if "data-news-feed" not in news_page or "data-news-article" not in news_page or "news.js" not in news_page:
        errors.append("news.html: missing club news feed integration")
    try:
        news = json.loads((ROOT / "data" / "news.json").read_text(encoding="utf-8"))
        if news.get("schemaVersion") != 1 or not isinstance(news.get("items"), list):
            errors.append("data/news.json: expected schemaVersion 1 with an items list")
        for item in news.get("items", []):
            for key in ("slug", "category", "date", "title", "href"):
                if not item.get(key):
                    errors.append(f"data/news.json: item missing {key}: {item.get('slug') or item}")
                    break
            if not item.get("image") and not item.get("scoreline") and not item.get("players") and item.get("category") not in {"Club", "Instagram"}:
                errors.append(f"data/news.json: {item.get('slug')} has neither an image nor a generated tile")
            for key in ("image", "href"):
                value = str(item.get(key, ""))
                local = value.split("#", 1)[0].split("?", 1)[0]
                if value and not value.startswith("https://") and local and not (ROOT / local).exists():
                    errors.append(f"data/news.json: {item.get('slug')} points at missing {value}")
    except (OSError, json.JSONDecodeError) as error:
        errors.append(f"data/news.json: {error}")
    if not (ROOT / "assets" / "matchday" / "calblue-vs-sf-glens-2026-09-13.webp").exists():
        errors.append("assets/matchday: missing the CalBlue vs SF Glens poster")

    # The site has one design. The three alternatives, their picker and the preview page were
    # removed in December 2026; a page that named one of them again would ask for a missing file.
    for page in STYLED_PAGES:
        source = page.read_text(encoding="utf-8")
        if not re.search(r'<link rel="stylesheet" href="styles\.css\?v=[0-9a-z]+" />', source):
            errors.append(f"{page.name}: missing the site stylesheet")
        if "site-nav" in source and "competitions.html" not in source:
            errors.append(f"{page.name}: missing competitions navigation")
        for gone in ("designs/", "data-site-stylesheet", "design-preview.html"):
            if gone in source:
                errors.append(f"{page.name}: names {gone}, which the site no longer has")
    if (ROOT / "designs").exists() or (ROOT / "design-preview.html").exists():
        errors.append("designs/ and design-preview.html were removed: the site has one design")

    media_config = (ROOT / "media-config.js").read_text(encoding="utf-8")
    if not re.search(r"baseUrl:\s*'https://[^']+'", media_config):
        errors.append("media-config.js: missing HTTPS R2 base URL")

    album_script = (ROOT / "album.js").read_text(encoding="utf-8")
    configured_albums = {
        (match.group("quoted_slug") or match.group("slug")): int(match.group("count"))
        for match in re.finditer(
            r"(?:'(?P<quoted_slug>[\w-]+)'|(?P<slug>\w+)):\s*\{[^}]*count:\s*(?P<count>\d+)",
            album_script,
        )
    }
    for album, expected_count in ALBUMS.items():
        if configured_albums.get(album) != expected_count:
            errors.append(f"album.js: {album} should contain {expected_count} photos")

    site_script = (ROOT / "script.js").read_text(encoding="utf-8")
    # Keep the menu in lockstep with the gallery's own competition links, not
    # an independent, truncated list of the competitions we expected to see.
    gallery = PageParser()
    gallery.feed((ROOT / "gallery.html").read_text(encoding="utf-8"))
    sections = gallery.gallery_sections
    shortcuts = re.findall(r'gallery\.html#([\w-]+)', site_script)
    if not sections or sorted(sections) != sorted(shortcuts) or "View all galleries" not in site_script:
        errors.append("script.js: gallery shortcuts must match gallery.html sections exactly once: "
                      + ", ".join(sorted(sections)))

    if (ROOT / "assets" / "gallery").exists():
        errors.append("assets/gallery: local gallery copies should not be committed")

    for pattern in ("*.html", "*.css", "*.js"):
        for source_path in ROOT.glob(pattern):
            if "assets/gallery" in source_path.read_text(encoding="utf-8"):
                errors.append(f"{source_path.name}: contains a removed local gallery reference")

    # Local module/reference checks, not JavaScript or browser execution.
    errors.extend(check_app_shell(ROOT))

    if errors:
        print("\n".join(errors), file=sys.stderr)
        return 1
    print(f"Validated {len(PAGES)} pages, local references, and R2 gallery configuration.")
    print("Validated app shell: router, session, supabase client, layout, and views.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
