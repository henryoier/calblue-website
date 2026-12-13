#!/usr/bin/env python3
"""Build the static pages of the albums photographers added.

The gallery reads those albums from the club's database when a page is opened
(gallery-albums.js). That serves a visitor. It does not serve whoever reads a page without
running its scripts: a chat app that draws a link's preview, a search engine, the builder of the
news feed. For them the deploy writes, for each published album a photographer added:

  gallery-<folder>.html      the album's own page: its title, description and cover are in the
                             page itself; its photos are still read when the page is opened
  gallery.html               each album's card in the section of its competition, with the section's
                             count; a competition the page has no section for gets a section of its
                             own, named after it; an album that names no competition stands in a
                             first section, "Latest albums"
  sitemap.xml                the albums' pages
  data/gallery-albums.json   what was read: for the news feed, and for the next deploy if the
                             database cannot be reached then

Nothing is committed: the deploy builds these into the copy it publishes, as it builds
data/news.json. The albums of before are written into the repository and are left alone.

    python3 scripts/build_gallery_albums.py                      ask the database (address and public key: app/config.js)
    python3 scripts/build_gallery_albums.py --previous FILE      and fall back on the list that was published last
    python3 scripts/build_gallery_albums.py --source-file FILE   build from a saved answer of list_gallery_albums
"""

from __future__ import annotations

import argparse
from datetime import date, datetime, timezone
import html
import json
from pathlib import Path
import re
import sys
import urllib.error
import urllib.request


ROOT = Path(__file__).resolve().parent.parent
SITE = "https://calbluefc.com"
SLUG = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f]")
MONTHS = ("January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December")
MOST_PHOTOS = 9999
MOST_ALBUMS = 2000
TEMPLATE = "gallery-album.html"
START, END = "<!-- latest-albums:start -->", "<!-- latest-albums:end -->"
LINK_START, LINK_END = "<!-- latest-albums-link:start -->", "<!-- latest-albums-link:end -->"
SITEMAP_START, SITEMAP_END = "  <!-- latest-albums:start -->\n", "  <!-- latest-albums:end -->\n"


def line(value, most: int) -> bool:
    return isinstance(value, str) and 1 <= len(value) <= most and not CONTROL.search(value)


def whole(value, most: int) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and 1 <= value <= most


def day_text(day: str) -> str:
    """"2026-12-06" as the site writes a day: "December 6, 2026". "" when it is not a day."""
    try:
        real = date.fromisoformat(day) if isinstance(day, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", day) else None
    except ValueError:
        real = None
    return f"{MONTHS[real.month - 1]} {real.day}, {real.year}" if real else ""


def count_text(photos: int) -> str:
    return "1 photo" if photos == 1 else f"{photos:,} photos"


def clean_album(source) -> dict | None:
    """One published album as the database gives it to everyone, read as strictly as gallery-albums.js reads it."""
    if not isinstance(source, dict):
        return None
    competition, credit = source.get("competition"), source.get("credit")
    if (not line(source.get("slug"), 80) or not SLUG.fullmatch(source["slug"]) or not line(source.get("title"), 120)
            or not day_text(source.get("played_on")) or not (competition is None or line(competition, 120))
            or not isinstance(source.get("legacy"), bool) or not whole(source.get("photos"), MOST_PHOTOS)
            or not whole(source.get("cover"), MOST_PHOTOS) or not (credit is None or line(credit, 2000))):
        return None
    return {"slug": source["slug"], "title": source["title"], "competition": competition, "played_on": source["played_on"],
            "photos": source["photos"], "cover": source["cover"], "legacy": source["legacy"], "credit": credit}


def clean_list(data) -> list[dict] | None:
    """The published albums in the database's order. None when the answer is not that."""
    if not isinstance(data, list) or len(data) > MOST_ALBUMS:
        return None
    albums = [clean_album(item) for item in data]
    if any(album is None for album in albums) or len({album["slug"] for album in albums}) != len(albums):
        return None
    return albums


def api(root: Path) -> tuple[str, str]:
    """The database's address and the key every visitor uses, as the members app has them."""
    config = (root / "app" / "config.js").read_text(encoding="utf-8")
    url = re.search(r'export const SUPABASE_URL = "(https://[a-z0-9.-]+)";', config)
    key = re.search(r'export const SUPABASE_ANON_KEY = "([^"]+)";', config)
    if not url or not key:
        raise ValueError("app/config.js does not name the database's address and public key")
    return url[1], key[1]


def ask(root: Path, timeout: int = 20):
    """What the database answers a visitor who asks for the published albums."""
    url, key = api(root)
    request = urllib.request.Request(f"{url}/rest/v1/rpc/list_gallery_albums", data=b"{}", method="POST",
                                     headers={"apikey": key, "Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.loads(response.read().decode("utf-8"))


def media_base(root: Path) -> str:
    found = re.search(r"baseUrl:\s*'(https?://[^']+)'", (root / "media-config.js").read_text(encoding="utf-8"))
    if not found:
        raise ValueError("media-config.js does not name where the photos are served from")
    return found[1].rstrip("/")


def photo(base: str, slug: str, number: int, kind: str) -> str:
    return f"{base}/gallery/{slug}/{kind}/{number:03d}.jpg"


def page_name(slug: str) -> str:
    return f"gallery-{slug}.html"


def swap(text: str, old: str, new: str, what: str) -> str:
    if text.count(old) != 1:
        raise ValueError(f"{TEMPLATE}: expected {what} once, found it {text.count(old)} times")
    return text.replace(old, new)


def credit_markup(credit: str) -> str:
    """Who the photos are by, as gallery-albums.js writes it: the names are the people's own and stay as written."""
    return f'<span>Photos by</span> <span translate="no">{html.escape(credit)}</span>'


def album_page(template: str, album: dict, base: str) -> str:
    """The page of one album: the page for any album, with this album written into it."""
    title, slug = html.escape(album["title"]), album["slug"]
    day, count = day_text(album["played_on"]), count_text(album["photos"])
    about = f"{count} from {album['title']}, {day}." + (f" Photos by {album['credit']}." if album["credit"] else "")
    page = template
    page = swap(page, '<meta name="description" content="A CalBlue match album: the photos of one match day." />\n    <meta name="robots" content="noindex" />',
                f'<meta name="description" content="{html.escape(about)}" />', "the description and the line that keeps the page out of searches")
    page = swap(page, '<meta property="og:title" content="Match album | CalBlue" />', f'<meta property="og:title" content="{title} | CalBlue" />', "og:title")
    page = swap(page, '<meta property="og:description" content="The photos of one CalBlue match day." />',
                f'<meta property="og:description" content="{html.escape(about)}" />', "og:description")
    page = swap(page, f'<meta property="og:url" content="{SITE}/gallery.html" />', f'<meta property="og:url" content="{SITE}/{page_name(slug)}" />', "og:url")
    # The small copy: a chat app that draws a preview must not have to fetch a photo of twenty megabytes.
    old_image = re.search(r'<meta property="og:image" content="[^"]+" />', page)
    if not old_image:
        raise ValueError(f"{TEMPLATE}: no og:image")
    page = swap(page, old_image[0], f'<meta property="og:image" content="{photo(base, slug, album["cover"], "thumb")}" />\n'
                                    f'    <link rel="canonical" href="{SITE}/{page_name(slug)}" />', "og:image")
    page = swap(page, "<title>Match album | CalBlue</title>", f"<title>{title} | CalBlue</title>", "the title")
    page = swap(page, '<main id="main" data-album-page="" data-album-source="database" data-album-state="loading">',
                f'<main id="main" data-album-page="{slug}" data-album-source="database" data-album-state="loading">', "the main element")
    page = swap(page, '<section class="subpage-hero album-hero album-hero-any">',
                f'<section class="subpage-hero album-hero album-hero-any" style="background-image: url(&quot;{photo(base, slug, album["cover"], "full")}&quot;)">', "the hero")
    eyebrow = " • ".join(part for part in (album["competition"], day) if part)
    page = swap(page, '<p class="eyebrow" data-album-eyebrow>Match album</p>', f'<p class="eyebrow" data-album-eyebrow>{html.escape(eyebrow)}</p>', "the eyebrow")
    page = swap(page, '<h1 translate="no" data-album-title></h1>', f'<h1 translate="no" data-album-title>{title}</h1>', "the heading")
    if album["credit"]:
        page = swap(page, '<p class="album-credit" data-album-credit hidden></p>',
                    f'<p class="album-credit" data-album-credit><span>{credit_markup(album["credit"])}</span></p>', "the credit")
    page = swap(page, "<h2 data-album-count>Photos.</h2>", f"<h2 data-album-count>{count}.</h2>", "the count")
    page = swap(page, "<span data-album-note></span>", f"<span data-album-note>{html.escape(' • '.join((album['title'], day, count)))}</span>", "the footer note")
    return page


def card(album: dict, base: str, own: str = "") -> str:
    """An album's card for the gallery page, as gallery-albums.js builds it. `own` is the competition the card's
    section is named after, as section_names gives it: a card there does not name it again."""
    competition = "" if own and plain(album["competition"] or "") == own else album["competition"]
    first = " • ".join(part for part in (day_text(album["played_on"]), competition) if part)
    last = (f'<span class="album-card-credit">{credit_markup(album["credit"])}</span>' if album["credit"] else "<span>Complete album →</span>")
    return (f'              <a class="album-card" href="{page_name(album["slug"])}" data-album-slug="{album["slug"]}">\n'
            f'                <img src="{photo(base, album["slug"], album["cover"], "thumb")}" alt="{html.escape(album["title"])}" loading="lazy" />\n'
            f'                <div class="album-card-copy"><span>{html.escape(first)}</span><h3 translate="no">{html.escape(album["title"])}</h3>'
            f'<span class="album-card-meta"><span>{count_text(album["photos"])}</span>{last}</span></div>\n'
            f'              </a>\n')


def plain(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip().lower()


def section_names(opening: str) -> list[str]:
    """The competitions a section of gallery.html holds, as its opening tag names them:
    data-gallery-competitions="2026 SWPL Pacific Premier League|Abronzino Cup*". The first is the section's own."""
    found = re.search(r'data-gallery-competitions="([^"]*)"', opening)
    return [plain(html.unescape(name)) for name in found[1].split("|") if plain(name)] if found else []


def holds(names: list[str], competition: str | None) -> bool:
    """Whether a section that names these competitions holds this one, as gallery-albums.js decides it: a name
    that ends with * holds every competition that begins so; capitals and spacing make no difference."""
    wanted = plain(competition or "")
    if not wanted:
        return False
    for name in names:
        if name.endswith("*"):
            beginning = name[:-1].strip()
            if beginning and wanted.startswith(beginning):
                return True
        elif wanted == name:
            return True
    return False


SECTION = re.compile(r'(<section class="gallery-category"[^>]*>)(.*?)(</section>)', re.S)
CARD = re.compile(r'[ ]*<a class="album-card" href="[^"]*"(?: data-album-slug="[^"]*")?>.*?</a>\n', re.S)
BUILT_CARD = re.compile(r'[ ]*<a class="album-card" href="[^"]*" data-album-slug="[^"]*">.*?</a>\n', re.S)
LIST_START = '<div class="album-list">\n'


def own_day(markup: str) -> str:
    """The day of a card that is written into gallery.html, "2026-11-22"; "" when the card names none."""
    found = re.search(r'<div class="album-card-copy"><span>([^<•]*)', markup)
    try:
        return datetime.strptime(found[1].strip(), "%B %d, %Y").date().isoformat() if found else ""
    except ValueError:
        return ""


def own_photos(markup: str) -> int:
    found = re.search(r'<span class="album-card-meta"><span>([\d,]+) photos?</span>', markup)
    return int(found[1].replace(",", "")) if found else 0


def section_with(block: str, albums: list[dict], base: str, named: str = "") -> str:
    """The inside of one section of gallery.html with these albums among its own: each by its day, the latest
    first, and the section's count. With no album the section is as it is written. `named` is the competition
    the section is named after, which its cards do not name again."""
    start = block.find(LIST_START)
    if start < 0 or block.count(LIST_START) != 1:
        raise ValueError("gallery.html: a section of albums has not one list of albums")
    start += len(LIST_START)
    cards = []
    while True:
        found = CARD.match(block, cards[-1].end() if cards else start)
        if not found:
            break
        cards.append(found)
    end = cards[-1].end() if cards else start
    if CARD.search(block, end):
        raise ValueError("gallery.html: a section's albums are not written one after another")
    own = [(own_day(found[0]), found[0]) for found in cards]
    merged = list(own)
    # The latest first; two albums of one day stay in the database's order.
    for album in sorted(albums, key=lambda album: album["played_on"], reverse=True):
        at = next((index for index, (day, _) in enumerate(merged) if day < album["played_on"]), len(merged))
        merged.insert(at, (album["played_on"], card(album, base, named)))
    total = len(own) + len(albums)
    photos = sum(own_photos(markup) for _, markup in own) + sum(album["photos"] for album in albums)
    count = ("1 match album" if total == 1 else f"{total} match albums") + " • " + count_text(photos)
    block = block[:start] + "".join(markup for _, markup in merged) + block[end:]
    block, done = re.subn(r'(<div class="gallery-category-meta"><span>)[^<]*(</span>)', lambda found: found[1] + count + found[2], block, count=1)
    if done != 1:
        raise ValueError("gallery.html: a section of albums does not say how many it holds")
    return block


def section_id(name: str, used: set[str]) -> str:
    """The id of the section made for a competition, as gallery-albums.js makes it: "added-" and the name's
    letters and digits, and nothing else of what was typed. `used` are the ids that are taken."""
    word = re.sub(r"[^a-z0-9]+", "-", plain(name)).strip("-") or "competition"
    candidate, more = f"added-{word}", 2
    while candidate in used:
        candidate, more = f"added-{word}-{more}", more + 1
    used.add(candidate)
    return candidate


def fresh_section(name: str, identity: str, albums: list[dict], base: str) -> str:
    """The section of a competition the page has none for, as gallery-albums.js draws it: named after the
    competition, as it was typed, with its albums, the latest first."""
    total = sum(album["photos"] for album in albums)
    count = ("1 match album" if len(albums) == 1 else f"{len(albums)} match albums") + " • " + count_text(total)
    ordered = sorted(albums, key=lambda album: album["played_on"], reverse=True)   # two albums of one day stay in the database's order
    return (f'          <section class="gallery-category" id="{identity}" data-gallery-added data-gallery-competitions="{html.escape(name)}" '
            f'aria-labelledby="{identity}-heading">\n'
            f'            <div class="gallery-category-heading">\n'
            f'              <div><p>Competition</p><h3 id="{identity}-heading">{html.escape(name)}</h3></div>\n'
            f'              <div class="gallery-category-meta"><span>{count}</span></div>\n'
            f'            </div>\n'
            f'            <div class="album-list">\n' + "".join(card(album, base, plain(name)) for album in ordered) +
            f'            </div>\n'
            f'          </section>\n\n')


def latest_section(albums: list[dict], base: str) -> str:
    total = sum(album["photos"] for album in albums)
    count = ("1 album" if len(albums) == 1 else f"{len(albums)} albums") + " • " + count_text(total)
    return (f'          <section class="gallery-category" id="latest-albums" data-gallery-latest aria-labelledby="latest-albums-heading">\n'
            f'            <div class="gallery-category-heading">\n'
            f'              <div><p>New</p><h3 id="latest-albums-heading">Latest albums</h3></div>\n'
            f'              <div class="gallery-category-meta"><span>{count}</span></div>\n'
            f'            </div>\n'
            f'            <div class="album-list">\n' + "".join(card(album, base) for album in albums) +
            f'            </div>\n'
            f'          </section>\n\n')


def gallery_page(text: str, albums: list[dict], base: str) -> str:
    """gallery.html with the albums: each in the section of its competition. A competition the page has no
    section for gets one, named after it, above the page's own; an album that names no competition stands in a
    first section, "Latest albums". What a build before wrote is taken away first."""
    text = re.sub(re.escape(START) + r".*?" + re.escape(END) + r"\n[ ]*", "", text, flags=re.S)
    text = re.sub(r"[ ]*" + re.escape(LINK_START) + r".*?" + re.escape(LINK_END) + r"\n", "", text, flags=re.S)
    text = BUILT_CARD.sub("", text)
    sections = list(SECTION.finditer(text))
    held: dict[int, list[dict]] = {}
    fresh: dict[str, dict] = {}   # a competition the page has no section for: its name, plainly -> its name as typed, and its albums
    loose = []
    for album in albums:
        index = next((index for index, found in enumerate(sections) if holds(section_names(found[1]), album["competition"])), None)
        key = plain(album["competition"] or "")
        if index is not None:
            held.setdefault(index, []).append(album)
        elif not key:
            loose.append(album)
        else:
            fresh.setdefault(key, {"name": album["competition"], "albums": []})["albums"].append(album)
    parts, last = [], 0
    for index, found in enumerate(sections):
        parts += [text[last:found.start(2)], section_with(found[2], held.get(index, []), base, (section_names(found[1]) or [""])[0])]
        last = found.end(2)
    text = "".join(parts) + text[last:]
    if not loose and not fresh:
        return text
    first = re.search(r'^([ ]*)<section class="gallery-category" ', text, re.M)
    nav = re.search(r'^([ ]*)<nav class="gallery-category-nav"[^>]*>\n', text, re.M)
    if not first or not nav:
        raise ValueError("gallery.html: no section of albums, or no menu of sections, to put the latest albums before")
    used = set(re.findall(r'\bid="([^"]+)"', text))
    made = [(group["name"], section_id(group["name"], used), group["albums"]) for group in fresh.values()]
    built = (latest_section(loose, base) if loose else "") + "".join(fresh_section(name, identity, held_there, base) for name, identity, held_there in made)
    text = text[:first.start()] + first[1] + f"{START}\n{built}          {END}\n" + text[first.start():]
    links = ['<a href="#latest-albums" data-gallery-latest-link><span>New</span><strong>Latest albums</strong></a>'] if loose else []
    links += [f'<a href="#{identity}" data-gallery-added-link><span>Competition</span><strong>{html.escape(name)}</strong></a>' for name, identity, _ in made]
    link = f'{nav[1]}  {LINK_START}{"".join(links)}{LINK_END}\n'
    nav = re.search(r'^([ ]*)<nav class="gallery-category-nav"[^>]*>\n', text, re.M)
    return text[:nav.end()] + link + text[nav.end():]


def sitemap(text: str, albums: list[dict]) -> str:
    text = re.sub(re.escape(SITEMAP_START) + r".*?" + re.escape(SITEMAP_END), "", text, flags=re.S)
    if not albums:
        return text
    entries = "".join(f"  <url>\n    <loc>{SITE}/{page_name(album['slug'])}</loc>\n    <lastmod>{album['played_on']}</lastmod>\n"
                      f"    <changefreq>monthly</changefreq>\n    <priority>0.6</priority>\n  </url>\n" for album in albums)
    if text.count("</urlset>") != 1:
        raise ValueError("sitemap.xml: expected one </urlset>")
    return text.replace("</urlset>", SITEMAP_START + entries + SITEMAP_END + "</urlset>")


def build(root: Path, albums: list[dict], source: str, now: datetime | None = None) -> dict:
    """Write everything for these albums (as clean_list gives them). Returns what was done."""
    added = [album for album in albums if not album["legacy"]]
    base = media_base(root)
    template = (root / TEMPLATE).read_text(encoding="utf-8")
    # A page of the repository is never written over or removed: the page of an album a photographer added
    # begins with the album's day ("gallery-2026-12-06-..."), and no page of the repository does.
    built = re.compile(r"gallery-\d{4}-\d{2}-\d{2}-[a-z0-9-]+\.html")
    pages = {}
    for album in added:
        name = page_name(album["slug"])
        if not built.fullmatch(name):
            raise ValueError(f"{name}: an album a photographer added has a folder that begins with its day")
        pages[name] = album_page(template, album, base)
    gallery = gallery_page((root / "gallery.html").read_text(encoding="utf-8"), added, base)
    site_map = sitemap((root / "sitemap.xml").read_text(encoding="utf-8"), added)
    # Everything was made without an error: now it is written.
    for path in root.glob("gallery-*.html"):
        if built.fullmatch(path.name) and path.name not in pages:
            path.unlink()   # the page of an album that is no longer published, from a build before
    for name, text in pages.items():
        (root / name).write_text(text, encoding="utf-8")
    (root / "gallery.html").write_text(gallery, encoding="utf-8")
    (root / "sitemap.xml").write_text(site_map, encoding="utf-8")
    (root / "data").mkdir(exist_ok=True)
    manifest = {"schemaVersion": 1, "builtAt": (now or datetime.now(timezone.utc)).strftime("%Y-%m-%dT%H:%M:%SZ"), "source": source,
                "albums": [{**album, "page": page_name(album["slug"]), "image": photo(base, album["slug"], album["cover"], "thumb")} for album in added]}
    (root / "data" / "gallery-albums.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return {"albums": len(added), "pages": sorted(pages), "source": source}


def previous_albums(path: Path | None) -> list[dict] | None:
    """The albums of the list that was published last, read as strictly as a fresh answer."""
    if not path or not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict) or data.get("schemaVersion") != 1:
        return None
    return clean_list([{key: value for key, value in album.items() if key not in ("page", "image")} if isinstance(album, dict) else album
                       for album in data.get("albums", [])] if isinstance(data.get("albums"), list) else None)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Build the static pages of the albums photographers added.")
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--source-file", type=Path, help="a saved answer of list_gallery_albums, instead of asking the database")
    parser.add_argument("--previous", type=Path, help="data/gallery-albums.json as it was published last: used when the database gives no usable answer")
    args = parser.parse_args(argv)
    albums, source = None, ""
    try:
        if args.source_file:
            answer, source = json.loads(args.source_file.read_text(encoding="utf-8")), "a saved answer"
        else:
            answer, source = ask(args.root), "the database"
        albums = clean_list(answer)
        if albums is None:
            print("build_gallery_albums: the answer is not the list of published albums", file=sys.stderr)
    except (OSError, ValueError, urllib.error.URLError) as error:
        print(f"build_gallery_albums: no answer ({type(error).__name__}: {error})", file=sys.stderr)
    if albums is None:
        albums, source = previous_albums(args.previous), "the list that was published last"
        if albums is None:
            print("build_gallery_albums: nothing built: no answer from the database and no list published before. "
                  "The gallery still reads the albums from the database when it is opened.")
            return 1
    try:
        done = build(args.root, albums, source)
    except (OSError, ValueError) as error:
        print(f"build_gallery_albums: nothing built: {error}", file=sys.stderr)
        return 1
    print(f"build_gallery_albums: {done['albums']} album(s) a photographer added, from {done['source']}"
          + (": " + ", ".join(done["pages"]) if done["pages"] else "; the gallery is as it is written"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
