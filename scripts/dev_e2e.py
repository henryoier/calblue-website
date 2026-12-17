#!/usr/bin/env python3
"""TEMPORARY (development only; in no pull request): use the app the way people will.

A real Chrome, driven through chromedriver with real clicks and key presses, at a phone's width,
against a real local Supabase stack: Postgres with every migration, the Auth service, the API
gateway and a mail catcher. The app's code is served unchanged; only app/config.js is pointed at
the local stack.

    dev_e2e.py configure STACK              before `supabase start`: sign-in address, email templates
    dev_e2e.py run --stack STACK --out OUT  after it: migrations, the app, the journeys

Dates and drop-downs are set by script (typing into a date field depends on the browser's
locale); everything else is a real click or key press. It never exits non-zero for a failed
step: it prints STEP and VERDICT lines and writes a report with a picture per step.
"""
import argparse
import base64
import datetime
import functools
import hashlib
import hmac
import html
import http.client
import io
import json
import os
import pathlib
import re
import shutil
import socket
import ssl
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import run_browser_tests as browser_tests  # noqa: E402
try:
    import sync_league  # noqa: E402
except ImportError:   # a tree without the league's lists: the league journey is then not run
    sync_league = None

APP = "http://localhost:8080/app/"          # one of the three addresses sign-in is allowed from
APP_ON = "http://localhost:8091/app/"       # a second copy, with the sessions switched on for everyone
APP_LISTS = APP                             # the first copy, with the lists' rule as shipped while the Lists journey runs
PROXY_PORT = 54399
PROXY = f"https://127.0.0.1:{PROXY_PORT}"   # app/config.js accepts https only
ZONE = "America/Los_Angeles"
OTP_LENGTH = 8   # what the club's test project (calblue-verification-test) is set to; Supabase's default is 6
# The line the owner has to add to the project's two email templates (app/sign-in.md).
CODE_LINE = '<p>Or type this code on the sign-in page instead of opening the link: <strong>{{ .Token }}</strong></p>'
TEMPLATES = {
    "magic_link": ("Your Magic Link", '<h2>Magic Link</h2>\n\n<p>Follow this link to login:</p>\n'
                   '<p><a href="{{ .ConfirmationURL }}">Log In</a></p>\n' + CODE_LINE + "\n"),
    "confirmation": ("Confirm Your Signup", '<h2>Confirm your signup</h2>\n\n<p>Follow this link to confirm your user:</p>\n'
                     '<p><a href="{{ .ConfirmationURL }}">Confirm your mail</a></p>\n' + CODE_LINE + "\n"),
}
ORGANISER, MEMBER, WENDY = "organiser@example.com", "member@example.com", "wendy@example.com"
NEWCOMER, CASEY, DEVON = "newcomer@example.com", "casey@example.com", "devon@example.com"
JORDAN = "jordan@example.com"   # an invented address: the account that creates its identity from the league on My identity
CASEY_TWO = "casey.two@example.com"   # an invented address: an account that picks a league player another account was made from
NEXT_PICKUP = "Thursday pickup, next week"


def _has(path, text=None):
    file = ROOT / path
    return file.is_file() and (text is None or text in file.read_text(encoding="utf-8"))


def _import_waits():
    """The sentence an album's page shows while an import waits, as this tree's page has it. (Its words are held by the app's own tests.)"""
    page = ROOT / "app" / "views" / "album.js"
    found = re.search(r'if \(one\.status === "queued"\) return \["([^"]+)"\];', page.read_text(encoding="utf-8")) if page.is_file() else None
    return found[1] if found else ""


IMPORT_WAITS = _import_waits()

# What the tree this harness runs on carries. The same harness serves each pull request's own tree:
# a journey, or a check inside one, runs only where its feature is.
FEATURES = {
    "site_menu": _has("script.js", "nav-sessions"),
    "front_door": _has("index.html", "data-match-strip"),
    "archive_search": _has("gallery.html", "data-archive-search"),
    "account_heading": _has("app/views/sign-in.js", "class=\"app-sign-in-toggle\""),
    "dues_cards": _has("app/views/session-admin.js", "data-report-estimate"),
    "first_name": _has("app/views/sessions.js", "data-session-first-time"),      # a first sign-up asks for the name once
    "avatars": _has("app/js/sessions.js", "export function sessionAvatar"),      # round avatars on the lists
    "league": _has("app/views/league-picker.js") and sync_league is not None,    # finding yourself in the league
    "league_admin": _has("app/views/league-admin.js"),                           # the admins' list of links
    "passwords": _has("app/config.js", "PASSWORD_SIGN_IN_ENABLED"),              # sign-in with a password
    "tabs": _has("app/views/sign-in.js", "data-sign-in-tab"),                    # the sign-in page shows one way at a time
    "code_send": _has("app/views/sign-in.js", "app-sign-in-code-send"),         # the Email code tab sends the email itself
    "site_sign_in": _has("index.html", 'href="app/#/sign-in"'),                 # the public pages link to the app's sign-in page
    "site_pill": _has("i18n/lang.css", ".signin-bar") or _has("styles.css", ".signin-bar"),   # ... and show that link beside the menu button on a phone
    "admin_by_player": _has("app/js/admins.js", "ADMIN_PLAYER_COLUMNS"),        # the Admins page finds an account by its player's name
    "design_rules": _has("designs/codex-pro.css", "nav-signin"),                # the other designs leave Sign in out where it has no room
    "designs": _has("designs/registry.js"),                                     # the site still has its three other designs and their picker
    "nav_button": _has("index.html", 'class="button button-small" href="app/#/sign-in"'),   # Sign in is the button that ends the public menu
    "shipped_on": _has("app/config.js", "export const SESSIONS_ENABLED = true;"),             # the session screens ship switched on for everyone
    "league_shipped": _has("app/config.js", "export const LEAGUE_LINK_ENABLED = true;"),       # ... and so does finding yourself in the league
    "identity_from_league": _has("app/views/identity-league.js", "createIdentity") or _has("app/views/identity.js", "data-identity-template"),   # My identity creates an identity from the league's record
    "birth_editable": _has("supabase/migrations/0009_date_of_birth.sql"),                      # whoever manages an identity may correct its date of birth
    "manage_menu": _has("app/views/manage.js") or _has("app/views/pickup.js", "data-manage-links"),                                                # the menu has four entries, and Manage is one page
    "share": _has("app/views/session-share.js"),                                               # a session's page has Share: the text for a chat
    "share_picture": _has("app/views/session-poster.js"),                                      # Share makes a picture with a code to scan
    "identity_details": _has("supabase/migrations/0010_player_details.sql"),                   # an identity has its own picture, a Chinese name and contact
    "presets": _has("app/views/presets.js"),                                     # presets on Manage sessions
    "preset_edit": _has("app/views/presets.js", 'data-presets="edit"'),          # a preset is changed where it stands (migration 0026)
    "link_button": _has("app/js/auth.js", "token_hash"),                         # the email's link opens a page with one button, in any browser
    "typed_search": _has("app/views/typed-search.js"),                           # the search fields search while the person types
    "cn_search": _has("app/js/sessions.js", "SESSION_ONE_IS_ENOUGH"),            # Admins and the roster look in the Chinese name too, from one character
    "slim_top": _has("app/js/layout.js", "app-header-tools"),                    # one top row, the list is the first page, the account is at the foot
    "site_link": _has("app/js/layout.js", 'class="app-site-link"'),              # that row has a link to the public site's home page: the crest and "Main site"
    "sessions_first": _has("app/views/sessions.js", "data-session-another"),     # the list has no introduction; a session's page starts with its button and its list
    "desk_groups": _has("app/views/pickup.js", "data-pickup-group="),              # one mounted status group per page
    "desk_quick": _has("app/views/presets.js", 'data-presets="quick"'),           # dated drafts outside the preset manager
    "desk_roster": _has("app/views/session-run.js", "data-checkin-queue"),        # queue, current roster and walk-ins are separate
    "manage_rows": _has("app/views/pickup.js", "data-pickup-more"),              # Manage sessions: cards by date, one first button each, the rest under More
    "manage_one": _has("app/views/pickup.js", "data-manage-links"),              # Manage opens on the sessions; Attendance, Fees and Admins are links there
    "attendance_due": _has("app/views/session-admin.js", "data-report-amount"),  # Attendance works out what each player owes
    "short_form": _has("app/views/pickup.js", "data-pickup-options"),            # a session's form starts with five fields; the rest is under More options
    "game_kit": _has("app/views/pickup.js", "data-pickup-publish-kit"),          # a game's kit colour: with the first fields, asked at publication, said on its page
    "finish_off": _has("app/config.js", "export const SESSION_FINISH_ENABLED = false;"),   # sessions are not finished one by one: attendance is counted by the quarter
    "due_off": _has("app/views/sessions.js", "finishing !== true"),              # then the list does not say how many sessions wait to be finished
    "share_gap": _has("app/js/share.js", '.join("\\n\\n")'),                     # the text for a chat has an empty line before its "Sign up:" line
    "share_marks": _has("app/js/share.js", "SHARE_TYPE_MARKS"),                  # each line of the text for a chat begins with a mark (an emoji)
    "player_list": _has("app/views/sessions.js", "data-sessions-filter"),        # 04: calendar and list actions
    "player_layout": _has("app/views/sessions.js", "data-session-jump"),        # 05: facts, bar, team jumps and faces
    "player_choices": _has("app/views/sessions.js", "data-session-queue-count"), # 06: sheet eligibility and confirmation
    "compact_page": _has("app/views/sessions.js", "data-session-count"),         # a session's page: a few rows, the count under them, six faces to a row
    "session_bar": _has("app/views/sessions.js", "data-session-sheet-open"),     # a session's page has one button, in a bar at the bottom; the sign-up is a sheet
    "info_list": _has("app/views/sessions.js", "data-session-facts"),            # a session's page lists what there is to know, one thing on a line
    "same_name": _has("app/views/sessions.js", "data-session-same-name"),        # a typed name that is on the list already is asked about
    "two_tabs": _has("app/views/sign-in.js", "data-sign-in-by-code"),            # the sign-in page has two tabs, Sign in and Register
    "profile_five": _has("app/config.js", "PROFILE_REQUIRED_ENABLED"),           # My identity asks every registered player for five things
    "league_template": _has("app/views/identity.js", "data-identity-template"),  # the league's record is a template for a new identity, not a link
    "profile_gate": _has("app/views/sessions.js", "data-session-profile-needed"),  # signing up asks for a finished player profile
    "outside_teams": _has("app/views/pickup.js", "data-team-outside"),  # a team of a session can be marked as another club's
    "account_lists": _has("app/config.js", "ACCOUNT_LISTS_ENABLED"),  # the club's own lists are for registered players
    "opponent_address": _has("app/views/pickup.js", "PICKUP_SESSION_INPUTS"),  # a session's opponent and address
    "gather_first": _has("app/views/pickup.js", 'const PICKUP_FIRST_INPUTS = ["title", "field_label", "gather_time"'),  # when to be there stands with the kick-off
    "names_db": _has("supabase/migrations/0013_names_outside.sql"),              # the database refuses a name without an account on the club's own lists
    "report_outside": _has("app/views/session-admin.js", "data-report-outside"),  # Attendance counts the sessions played in other clubs' teams apart
    "league_shared": _has("supabase/migrations/0015_league_template.sql"),        # a league player can be picked by any number of accounts
    "text_links": _has("app/js/sessions.js", "sessionTextParts"),                 # a web address typed as the address or in the notes is a link
    "delete_cancelled": _has("app/views/pickup.js", 'act("delete", "Delete game")'),   # a cancelled session can be deleted
    "archive_deleted": _has("app/views/pickup.js", "kept as archived"),              # ... and deleting archives it (0017): kept, shown to nobody
    "photographers": _has("app/config.js", "PHOTOGRAPHERS_ENABLED"),                 # the photographer role (0018): asked for, approved or given
    "albums": _has("app/js/gallery.js", "createGalleryService"),                     # the albums on the Photos page (0019): created, changed, published
    "uploads": _has("app/views/album.js"),                                         # an album has a page of its own, where photos are uploaded
    "removal": _has("app/js/photo-upload.js", "export async function removeAlbumPhotos"),   # photos are removed, a cover chosen, a credit written
    "public_albums": _has("gallery-albums.js"),                                    # the public gallery reads the albums photographers added
    "static_albums": _has("scripts/build_gallery_albums.py"),                      # the deploy builds a page for each such album
    "album_sections": _has("gallery-albums.js", "function sectionOf"),             # ... and an album stands in its competition's section of the gallery page
    "own_sections": _has("gallery-albums.js", "function showFresh"),               # ... and a competition the page has no section for gets one
    "photos_on": _has("app/config.js", "export const PHOTOGRAPHERS_ENABLED = true;"),   # the tree ships the photographers' pages switched on
    "album_games": _has("app/js/gallery.js", "export function galleryGames"),             # the form of a new album offers the club's games
    "album_games_fold": _has("app/views/albums.js", "data-album-game-summary"),          # a chosen game folds the form's three fields into one line
    "imports_db": _has("supabase/migrations/0022_gallery_imports.sql"),                   # the database keeps imports from a shared Drive folder (0022)
    "importer": _has("scripts/import_gallery_photos.py"),                                 # ... and the importer puts such a folder's photos into the album
    "importer_waits": _has("scripts/import_gallery_photos.py", "BUSY_PAUSES"),          # ... and waits for a file Drive does not hand over
    "importer_signs_in": _has("scripts/import_gallery_photos.py", "GOOGLE_DRIVE_SERVICE_ACCOUNT"),   # ... and signs in to Drive as a service account
    "import_trigger": _has("supabase/migrations/0023_gallery_import_trigger.sql"),     # ... and the database starts the importer when an import is asked for
    "site_build_trigger": _has("supabase/migrations/0025_gallery_site_build.sql"),     # the database starts the site's build when a published album changes
    "imports_page": _has("app/views/album.js", "data-album-drive-form"),               # ... and the album's page takes a folder's link
    "imports_new_album": _has("app/views/albums.js", "data-album-drive"),               # ... and so does the form of a new album
    "team_waiting": _has("app/config.js", "export const TEAM_WAITING_ENABLED = true;")
                    and _has("supabase/migrations/0024_team_waiting.sql"),              # a full team has its own waitlist (0024), and the pages offer it
}
# The words of the list's link for someone with no name yet, in Chinese.
GO_ZH = "选择队伍" if FEATURES["player_list"] else "报名" if FEATURES["sessions_first"] else "填上你的名字"
if FEATURES["link_button"]:
    # The two templates as the club's project has them from December 2026 (app/sign-in.md, "The email's link"):
    # the code first, then a link that comes straight to the app with the hash of the email's key, once for each language.
    _CODE = '<p style="font-size:34px;line-height:1.3;font-weight:700;letter-spacing:5px;margin:16px 0">{{ .Token }}</p>'
    _LINK = '{{ .SiteURL }}?token_hash={{ .TokenHash }}&amp;type=email&amp;lang='
    _LINKS = ("<hr>\n"
              f'<p>也可以用链接：<a href="{_LINK}zh">打开登录页面</a>，再点页面上的“在这里登录”。链接登录的是打开它的那个浏览器；'
              "想在微信里登录，请回到微信填上面的验证码。验证码和链接只能用其中一个。</p>\n"
              f'<p>Or use the link: <a href="{_LINK}en">open the sign-in page</a> and press “Sign in here”. The link signs in the browser it opens in; '
              "to be signed in inside WeChat, go back there and type the code above. Use the code or the link, not both.</p>\n"
              '<p style="color:#667085;font-size:13px">不是你本人操作的话，忽略这封邮件即可。 If you did not ask for this email, you can ignore it.</p>\n')
    # Where the code goes, as the emails say it. With the sign-in page of two tabs there is no "Email code" tab
    # to name: the code's field is where the email was asked for (the wording proposed with #208).
    if FEATURES["two_tabs"]:
        _SIGN_IN_WHERE = ("<p>回到刚才的登录页面，填上这串数字。它只能用一次，一小时内有效。</p>\n"
                          "<p>Go back to the sign-in page and type this code. It works once, for one hour.</p>\n")
        _CONFIRM_WHERE = ("<p>回到刚才的页面，填上这串数字，就完成验证并登录了。它只能用一次，一小时内有效。</p>\n"
                          "<p>Go back to the page you came from and type this code. "
                          "That confirms the address and signs you in. It works once, for one hour.</p>\n")
    else:
        _SIGN_IN_WHERE = ("<p>回到刚才的登录页面，在“邮件验证码”一栏填上这串数字。它只能用一次，一小时内有效。</p>\n"
                          "<p>Go back to the sign-in page and type this code on the “Email code” tab. It works once, for one hour.</p>\n")
        _CONFIRM_WHERE = ("<p>回到刚才的页面，在“邮件验证码”一栏填邮箱和这串数字，就完成验证并登录了。它只能用一次，一小时内有效。</p>\n"
                          "<p>Go back to the page you came from, open the “Email code” tab, and type your email address and this code. "
                          "That confirms the address and signs you in. It works once, for one hour.</p>\n")
    TEMPLATES = {
        "magic_link": ("CalBlue 登录验证码 · Your sign-in code", "<h2>CalBlue 登录验证码 · Your sign-in code</h2>\n" + _CODE + "\n"
                       + _SIGN_IN_WHERE + _LINKS),
        "confirmation": ("CalBlue 邮箱验证码 · Confirm your email address", "<h2>CalBlue 邮箱验证码 · Confirm your email address</h2>\n" + _CODE + "\n"
                         + _CONFIRM_WHERE + _LINKS),
    }
# Sign-in with a password: three invented addresses and invented passwords, on this machine's throwaway stack.
PAT, QUINN, LINA = "pat@example.com", "quinn@example.com", "lina@example.com"
PASSWORD_ONE, PASSWORD_TWO, PASSWORD_THREE = "blue-field-2026", "second-half-90", "corner-flag-11"

# An invented league. The site serves these teams as its league file, and a stand-in on this
# machine answers for the league's photo server: every browser here is told that nccsf.org lives
# at 127.0.0.1, so no request reaches the real site and no real player's name or photo is used.
PHOTO_PORT = 54398
LEAGUE_TEAMS = [
    (9001, "Invented Rovers", [(90101, "Casey Example", "jpg"), (90102, "Devon Example", "png"), (90103, "Jordan Example", "jpeg"),
                               (90104, "Morgan Example", "jpg"), (90105, "Riley Example", "jpg"), (90106, "Taylor Example", "png")]),
    (9002, "Invented United", [(90201, "Avery Example", "jpg"), (90202, "Blake Example", "jpg"), (90203, "Quinn Example", "jpeg"),
                               (90204, "Reese Example", "jpg")]),
]
LEAGUE_PHOTO = re.compile(r"^/en/img/player/photo/(\d+)/thumb-(\d+)\.(jpg|jpeg|png)$")
PHOTO_HITS = []


def league_file():
    """The invented league, in the format scripts/sync_league.py writes and checks."""
    stamp = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
    snapshot = {"schemaVersion": sync_league.SCHEMA_VERSION, "leagueId": sync_league.LEAGUE_ID, "updatedAt": stamp,
                "source": sync_league.TEAM_LIST_URL,
                "teams": [{"id": team, "name": name, "updatedAt": stamp, "players": sorted(
                    ({"id": str(player), "name": who, "photo": sync_league.PHOTO_URL.format(folder=player // 100, player=player, extension=kind)}
                     for player, who, kind in players), key=lambda entry: entry["name"])} for team, name, players in LEAGUE_TEAMS]}
    if not sync_league.valid_snapshot(snapshot):
        raise RuntimeError("the invented league is not a file the sync script would write")
    return snapshot


def invented_face(player):
    """A drawing, not a person: a head and shoulders whose colours follow from the player's number."""
    skin = ("#f2c7a5", "#e0a67e", "#c98a5e", "#a86b43", "#8a5330")[player % 5]
    back = ("#bfdbfe", "#bbf7d0", "#fde68a", "#fecaca", "#ddd6fe", "#fed7aa")[player % 6]
    hair = ("#1f2937", "#4b2e1a", "#6b4f2a", "#111827")[player % 4]
    shirt = ("#1d4ed8", "#0f766e", "#b45309", "#be123c")[player % 4]
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120">'
            f'<rect width="120" height="120" fill="{back}"/><path d="M16 120c4-27 22-37 44-37s40 10 44 37z" fill="{shirt}"/>'
            f'<circle cx="60" cy="54" r="27" fill="{skin}"/><path d="M33 51c0-21 12-31 27-31s27 10 27 31c-7-10-16-14-27-14s-20 4-27 14z" fill="{hair}"/>'
            f'<circle cx="50" cy="57" r="3" fill="#111827"/><circle cx="70" cy="57" r="3" fill="#111827"/>'
            f'<path d="M50 68q10 8 20 0" fill="none" stroke="#7c2d12" stroke-width="3" stroke-linecap="round"/></svg>')


class Photos(SimpleHTTPRequestHandler):
    """The stand-in for the league's photo server: a drawn face for a player's small photo, nothing else."""

    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path == '/test/rovers.svg':
            body = b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 64"><path fill="#932339" d="M2 2h56v31Q57 51 30 63Q3 51 2 33Z"/><path fill="#fff" d="M7 9h46v8H7ZM7 22h46v8H7Z"/><text x="30" y="50" font-size="20" font-weight="bold" text-anchor="middle" fill="#fff">R</text></svg>'
            self.send_response(200)
            self.send_header('Content-Type', 'image/svg+xml')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        PHOTO_HITS.append(self.path)
        match = LEAGUE_PHOTO.match(self.path)
        if not match or int(match[1]) != int(match[2]) // 100:
            self.send_error(404)
            return
        body = invented_face(int(match[2])).encode()
        self.send_response(200)
        self.send_header("Content-Type", "image/svg+xml")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)


def start_league_photos(work):
    """Over https, with the certificate the proxy made: the browsers here accept it for any name."""
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(str(work / "cert.pem"), str(work / "key.pem"))
    server = ThreadingHTTPServer(("127.0.0.1", PHOTO_PORT), Photos)
    server.daemon_threads = True
    server.socket = context.wrap_socket(server.socket, server_side=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    print(f"league: an invented league of {len(LEAGUE_TEAMS)} teams and {sum(len(team[2]) for team in LEAGUE_TEAMS)} players; "
          f"nccsf.org is answered on this machine, port {PHOTO_PORT}, with drawn faces")


def sh(args, cwd=None, check=True, timeout=300):
    done = subprocess.run(args, cwd=cwd, capture_output=True, text=True, timeout=timeout)
    if check and done.returncode != 0:
        raise RuntimeError(f"{args[0]} failed ({done.returncode}): {(done.stderr or done.stdout).strip()[-900:]}")
    return done.stdout


def fetch(url, method="GET", body=None, headers=None, timeout=20, insecure=False):
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(url, data=data, method=method,
                                     headers={"Content-Type": "application/json", **(headers or {})})
    context = ssl._create_unverified_context() if insecure else None
    try:
        with urllib.request.urlopen(request, timeout=timeout, context=context) as response:
            return response.status, response.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as error:
        return error.code, error.read().decode("utf-8", "replace")


# ---------------------------------------------------------------------------------------------
# Before the stack starts: where sign-in may return to, and the two emails with the code line.

def set_key(text, section, key, value):
    header = re.search(rf"(?m)^\[{re.escape(section)}\][ \t]*$", text)
    if not header:
        return text.rstrip("\n") + f"\n\n[{section}]\n{key} = {value}\n"
    start = header.end()
    following = re.search(r"(?m)^\[", text[start:])
    end = start + following.start() if following else len(text)
    body = text[start:end]
    line = re.search(rf"(?m)^{re.escape(key)}[ \t]*=.*$", body)
    body = body[:line.start()] + f"{key} = {value}" + body[line.end():] if line else f"\n{key} = {value}" + body
    return text[:start] + body + text[end:]


def strip_jsonc(text):
    """JSON with comments and trailing commas, as plain JSON."""
    out, i, n, in_string = [], 0, len(text), False
    while i < n:
        ch = text[i]
        if in_string:
            out.append(ch)
            if ch == "\\" and i + 1 < n:
                out.append(text[i + 1])
                i += 2
                continue
            if ch == '"':
                in_string = False
            i += 1
        elif ch == '"':
            in_string = True
            out.append(ch)
            i += 1
        elif text.startswith("//", i):
            end = text.find("\n", i)
            i = n if end == -1 else end
        elif text.startswith("/*", i):
            end = text.find("*/", i + 2)
            i = n if end == -1 else end + 2
        else:
            out.append(ch)
            i += 1
    return re.sub(r",(\s*[}\]])", r"\1", "".join(out))


def write_templates(folder):
    folder.mkdir(parents=True, exist_ok=True)
    paths = {}
    for name, (subject, content) in TEMPLATES.items():
        (folder / f"{name}.html").write_text(content)
        # An absolute path: CLI versions differ in what a relative one is relative to.
        paths[name] = {"subject": subject, "content_path": str((folder / f"{name}.html").resolve())}
    return paths


def configure_jsonc(config):
    """Supabase CLI 3: supabase/config.jsonc. Returns False when it is not shaped as expected."""
    try:
        data = json.loads(strip_jsonc(config.read_text()))
    except ValueError as error:
        print("  config.jsonc could not be read as JSON:", error)
        return False
    auth = data.get("auth")
    print("  config.jsonc: top level:", " ".join(data), "\n  auth:", " ".join(auth) if isinstance(auth, dict) else auth)
    if not isinstance(auth, dict) or "site_url" not in auth:
        return False
    email = auth.get("email") if isinstance(auth.get("email"), dict) else {}
    print("  auth.email:", " ".join(email), "\n  auth.rate_limit:", auth.get("rate_limit"),
          "\n  before: site_url", auth.get("site_url"), "· additional_redirect_urls", auth.get("additional_redirect_urls"),
          "· enable_confirmations", email.get("enable_confirmations"), "· max_frequency", email.get("max_frequency"),
          "· template", email.get("template"))
    auth["site_url"] = APP
    auth["additional_redirect_urls"] = [APP]
    auth["email"] = email
    # As on the hosted project: a first sign-in sends the "Confirm signup" email.
    email["enable_confirmations"] = True
    email["max_frequency"] = "1s"
    email["otp_length"] = OTP_LENGTH
    templates = email.get("template") if isinstance(email.get("template"), dict) else {}
    templates.update(write_templates(config.parent / "templates"))
    email["template"] = templates
    rate = auth.get("rate_limit") if isinstance(auth.get("rate_limit"), dict) else {}
    rate.update({"email_sent": 500, "sign_in_sign_ups": 500, "token_verifications": 500})
    auth["rate_limit"] = rate
    config.write_text(json.dumps(data, indent=2) + "\n")
    print("  after:", json.dumps({"site_url": auth["site_url"], "additional_redirect_urls": auth["additional_redirect_urls"],
                                  "email": {key: email[key] for key in ("enable_confirmations", "max_frequency", "template")},
                                  "rate_limit": rate}))
    return True


def configure_toml(config):
    text = config.read_text()
    for section, key, value in (
            ("auth", "site_url", f'"{APP}"'),
            ("auth", "additional_redirect_urls", f'["{APP}"]'),
            ("auth.email", "enable_confirmations", "true"),
            ("auth.email", "max_frequency", '"1s"'),
            ("auth.email", "otp_length", str(OTP_LENGTH)),
            ("auth.rate_limit", "email_sent", "500"),
            ("auth.rate_limit", "sign_in_sign_ups", "500"),
            ("auth.rate_limit", "token_verifications", "500")):
        text = set_key(text, section, key, value)
    for name, entry in write_templates(config.parent / "templates").items():
        if not re.search(rf"(?m)^\[auth\.email\.template\.{name}\]", text):
            text = text.rstrip("\n") + (f'\n\n[auth.email.template.{name}]\nsubject = "{entry["subject"]}"\n'
                                        f'content_path = "{entry["content_path"]}"\n')
    config.write_text(text)
    shown = False
    for line in text.splitlines():
        if line.startswith("["):
            shown = line.startswith(("[auth]", "[auth.email]", "[auth.rate_limit]", "[auth.email.template"))
        if shown and line.strip() and not line.lstrip().startswith("#"):
            print("  config:", line)


def configure(stack):
    for path in sorted(stack.rglob("*"))[:60]:
        print("  tree:", path.relative_to(stack), "(dir)" if path.is_dir() else f"({path.stat().st_size} bytes)")
    folder = stack / "supabase"
    jsonc, toml = folder / "config.jsonc", folder / "config.toml"
    if jsonc.is_file() and configure_jsonc(jsonc):
        print("  config file: supabase/config.jsonc")
    else:
        if jsonc.is_file():
            # The CLI reads one of the two; a file it cannot be told through is put aside.
            jsonc.rename(folder / "config.jsonc.unused")
            print("  config.jsonc was not shaped as expected: put aside, using config.toml")
        if not toml.is_file():
            folder.mkdir(parents=True, exist_ok=True)
            toml.write_text('project_id = "stack"\n')
        configure_toml(toml)
        print("  config file: supabase/config.toml")
    print("configured: sign-in returns to", APP, "and both emails carry the code line")


# ---------------------------------------------------------------------------------------------
# The stack, once it runs.

def stack_facts(stack):
    out = sh(["supabase", "status", "-o", "env"], cwd=stack, check=False)
    facts = dict(re.findall(r'(?m)^([A-Z0-9_]+)="?(.*?)"?$', out))
    print("stack: status names:", " ".join(sorted(facts)) or "(none)")
    api = facts.get("API_URL") or "http://127.0.0.1:54321"
    key = facts.get("PUBLISHABLE_KEY") or facts.get("ANON_KEY")
    mail = facts.get("MAILPIT_URL") or facts.get("INBUCKET_URL") or "http://127.0.0.1:54324"
    db = facts.get("DB_URL") or os.environ.get("SCRATCH_DB") or "postgresql://postgres:postgres@127.0.0.1:54322/postgres"
    if not key:
        raise RuntimeError("the stack reported no browser key (PUBLISHABLE_KEY or ANON_KEY)")
    print(f"stack: api {api}, mail {mail}, browser key from {'PUBLISHABLE_KEY' if facts.get('PUBLISHABLE_KEY') else 'ANON_KEY'}")
    return {"api": api.rstrip("/"), "key": key, "mail": mail.rstrip("/"), "db": db}


def psql(db, sql=None, file=None):
    args = ["psql", db, "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1"]
    args += ["-f", str(file)] if file else ["-c", sql]
    return sh(args).strip()


def install(facts):
    migrations = sorted((ROOT / "supabase" / "migrations").glob("0*.sql"))
    for migration in migrations:
        psql(facts["db"], file=migration)
    psql(facts["db"], "notify pgrst, 'reload schema'")
    print(f"database: {len(migrations)} migrations applied")
    headers = {"apikey": facts["key"], "Authorization": f"Bearer {facts['key']}"}
    deadline = time.time() + 40
    while True:
        status, body = fetch(facts["api"] + "/rest/v1/rpc/list_sessions", "POST", {"p_offset": 0, "p_device": None}, headers)
        if status == 200 or time.time() > deadline:
            break
        time.sleep(1)
    print(f"gateway: list_sessions as a signed-out visitor answers {status}: {body[:160]}")
    status, body = fetch(facts["api"] + "/auth/v1/settings", headers=headers)
    try:
        settings = json.loads(body)
        print("auth: sign-up open:", not settings.get("disable_signup"), "· confirmation needed:", not settings.get("mailer_autoconfirm"))
    except ValueError:
        print("auth: settings answered", status, body[:160])


class Mail:
    """The local mail catcher. Nothing leaves the machine."""

    def __init__(self, base):
        self.base, self.seen, self.kind = base, set(), None

    def _list(self, address):
        if self.kind in (None, "mailpit"):
            status, body = fetch(self.base + "/api/v1/messages?limit=100")
            try:
                found = json.loads(body).get("messages")
            except (ValueError, AttributeError):
                found = None
            if found is not None:
                self.kind = "mailpit"
                return [(m["ID"], f"/api/v1/message/{m['ID']}") for m in found
                        if address in [str(to.get("Address", "")).lower() for to in m.get("To") or []]]
            if self.kind == "mailpit":
                return []
        box = address.split("@")[0]
        status, body = fetch(f"{self.base}/api/v1/mailbox/{box}")
        try:
            found = json.loads(body)
        except ValueError:
            return []
        self.kind = "inbucket"
        return [(m["id"], f"/api/v1/mailbox/{box}/{m['id']}") for m in reversed(found)] if isinstance(found, list) else []

    def newest(self, address, timeout=40):
        deadline = time.time() + timeout
        while True:
            for key, path in self._list(address.lower()):
                if key in self.seen:
                    continue
                self.seen.add(key)
                full = json.loads(fetch(self.base + path)[1])
                body = full.get("body") or {}
                return {"subject": full.get("Subject") or full.get("subject") or "",
                        "html": full.get("HTML") or body.get("html") or "", "text": full.get("Text") or body.get("text") or ""}
            if time.time() >= deadline:
                raise RuntimeError(f"no email for {address} arrived within {timeout} s (mail catcher: {self.kind or 'not answering'})")
            time.sleep(0.5)


def mail_link(message, lang="en"):
    """The email's link: the one that comes straight to the app (in `lang` where the email has one for each language), else the older one."""
    direct = [html.unescape(link) for link in re.findall(r'href="([^"]*[?&]token_hash=[^"]*)"', message["html"])]
    if direct:
        return next((link for link in direct if f"lang={lang}" in link), direct[0])
    found = re.search(r'href="([^"]*/auth/v1/verify[^"]*)"', message["html"])
    return html.unescape(found.group(1)) if found else None


def mail_code(message):
    found = (re.search(r"opening the link:\s*<strong>\s*(\d{6,10})\s*</strong>", message["html"])
             or re.search(r"<p[^>]*>\s*(\d{6,10})\s*</p>", message["html"]))
    return found.group(1) if found else None


def mail_where(message):
    """What an email says about where its code goes: the paragraphs after the code, as text."""
    found = re.findall(r"<p>([^<]*(?:这串数字|this code)[^<]*)</p>", message["html"])
    return " / ".join(html.unescape(sentence).strip() for sentence in found[:2])


def masked(link):
    return re.sub(r"token(_hash)?=[^&]+", r"token\1=<token>", link) if link else "NONE"


def open_link(b, link, press=True):
    """Open an email's link. The newer link shows one button and uses nothing until it is pressed."""
    b.get(link)
    if FEATURES["link_button"]:
        b.find(".app-sign-in-confirm-submit")
        if press:
            b.click(".app-sign-in-confirm-submit")


PROXY_JS = r"""
const https = require("https"), http = require("http"), fs = require("fs");
const [, , listen, target, key, cert] = process.argv;
https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (request, response) => {
  const upstream = http.request({ host: "127.0.0.1", port: Number(target), method: request.method, path: request.url,
    headers: request.headers, agent: false }, (answer) => { response.writeHead(answer.statusCode, answer.headers); answer.pipe(response); });
  upstream.on("error", (error) => { response.writeHead(502); response.end(String(error)); });
  request.pipe(upstream);
}).listen(Number(listen), "127.0.0.1");
"""


def start_proxy(work, api):
    """The same gateway over https, because the app refuses a project address that is not https."""
    key, cert, script = work / "key.pem", work / "cert.pem", work / "proxy.js"
    sh(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", str(key), "-out", str(cert), "-days", "2",
        "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"])
    script.write_text(PROXY_JS)
    port = re.search(r":(\d+)$", api).group(1)
    process = subprocess.Popen(["node", str(script), str(PROXY_PORT), port, str(key), str(cert)],
                               stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
    deadline = time.time() + 15
    while True:
        try:
            status, _ = fetch(PROXY + "/auth/v1/health", insecure=True, timeout=5)
            break
        except OSError as error:
            if time.time() > deadline:
                raise RuntimeError(f"the https proxy did not start: {error}") from error
            time.sleep(0.3)
    print(f"proxy: {PROXY} -> {api} (auth health answers {status})")
    return process


def build_site(target, key, sessions_on, passwords_on=False):
    """The repository as committed; app/config.js alone is pointed at the local stack.
    Both copies start with the rule that the club's own lists are for registered players switched
    off: the older journeys add names without an account to every kind of list, as the app let them
    before the rule. The Lists journey switches it back to what the tree ships (lists_rule)."""
    for name in sh(["git", "ls-files", "-z"], cwd=ROOT).split("\0"):
        if name and (ROOT / name).is_file():
            (target / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, target / name)
    config = target / "app" / "config.js"
    text = config.read_text()
    changes = [(r'export const SUPABASE_URL = "[^"]*";', f'export const SUPABASE_URL = "{PROXY}";'),
               (r'export const SUPABASE_ANON_KEY = "[^"]*";', f'export const SUPABASE_ANON_KEY = "{key}";'),
               # Each switch is set to what this copy of the site needs, whatever the tree ships it as.
               (r"export const SIGN_IN_CODE_ENABLED = (?:false|true);", "export const SIGN_IN_CODE_ENABLED = true;")]
    if sessions_on:
        changes.append((r"export const SESSIONS_ENABLED = (?:false|true);", "export const SESSIONS_ENABLED = true;"))
    if FEATURES["passwords"]:
        changes.append((r"export const PASSWORD_SIGN_IN_ENABLED = (?:false|true);",
                        f"export const PASSWORD_SIGN_IN_ENABLED = {'true' if passwords_on else 'false'};"))
    if FEATURES["profile_five"] and sessions_on:
        changes.append((r"export const PROFILE_REQUIRED_ENABLED = (?:false|true);", "export const PROFILE_REQUIRED_ENABLED = false;"))
    if FEATURES["account_lists"]:
        changes.append((r"export const ACCOUNT_LISTS_ENABLED = (?:false|true);", "export const ACCOUNT_LISTS_ENABLED = false;"))
    if FEATURES["albums"]:
        # The photos come from this run's own store (or a folder of this copy), never from the club's bucket: no real photo is drawn, or kept in a picture.
        changes.append((r'export const MEDIA_BASE_URL = "[^"]*";', f'export const MEDIA_BASE_URL = "{media_base()}";'))
    for pattern, replacement in changes:
        text, count = re.subn(pattern, lambda _match, value=replacement: value, text)
        if count != 1:
            raise RuntimeError(f"app/config.js: expected one line matching {pattern}")
    config.write_text(text)
    if FEATURES["public_albums"]:
        # The public pages ask for photos where this run keeps them, never at the club's bucket: no real photo is drawn, or kept in a picture.
        real = re.search(r"baseUrl: '([^']+)'", (target / "media-config.js").read_text(encoding="utf-8"))
        if not real:
            raise RuntimeError("media-config.js: expected one baseUrl")
        changed = 0
        for path in sorted(target.rglob("*")):
            if path.is_file() and path.suffix in (".html", ".css", ".js", ".json") and "e2e-media" not in path.parts:
                text = path.read_text(encoding="utf-8", errors="surrogateescape")
                if real[1] in text:
                    path.write_text(text.replace(real[1], media_base()), encoding="utf-8", errors="surrogateescape")
                    changed += 1
        print(f"site: {target.name}: the club's bucket is named in {changed} files; each now names this run's own store")
    if _has('index.html', 'data-hero-photos'):
        # Use the club's bundled match scenes for real decode and failure recovery;
        # the proof masks whole images. Only the served test copy changes.
        home = target / 'index.html'
        page = home.read_text()
        hero = re.search(r'<div class="hero-photo"[\s\S]+?</section>', page)[0]
        scenes = iter(('match-ballwork', 'match-huddle', 'match-penalty', 'match-ballwork', 'match-huddle', 'champions'))
        def local_scene(match):
            return 'assets/hero/' + next(scenes) + '.jpg?test=' + match[0].split('/')[-1]
        local = re.sub(r'[^"\s]+/gallery/[^"\s]+/thumb/\d+.jpg', local_scene, hero)
        assert local.count('jpg?test=') == 6
        home.write_text(page.replace(hero, local))
    if FEATURES["album_games"]:
        # A game of the club that the form of a new album offers, a picture can show and the news can link: invented, five days ago.
        # It is written as the schedule's own results are; the two crests are the site's own.
        schedule = target / "data" / "swpl.json"
        held = json.loads(schedule.read_text(encoding="utf-8"))
        played = datetime.date.today() - datetime.timedelta(days=5)
        game = json.loads(json.dumps(held["results"][0])) if held.get("results") else {}
        game.update({"id": "e2e-invented-united", "date": str(played), "startsAt": f"{played}T19:30:00-08:00", "timeLabel": "7:30 pm PT",
                     "competition": "Invented Cup Group Stage", "status": "completed", "score": {"home": 2, "away": 1},
                     "home": {"name": "CalBlue FC", "url": "", "logo": "assets/calblue-logo-web.jpg"},
                     "away": {"name": "Invented United", "url": "", "logo": "assets/calblue-logo-web.jpg"},
                     "venue": {"name": "Invented Park", "mapUrl": ""}})
        held.setdefault("results", []).insert(0, game)
        schedule.write_text(json.dumps(held, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    # A coming game of the club, for the drafts the schedule suggests: invented, in four days. The season's own
    # fixtures end (the last was of 2026-12-12), and a run after them would be suggested no game.
    schedule = target / "data" / "swpl.json"
    if schedule.is_file():
        held = json.loads(schedule.read_text(encoding="utf-8"))
        coming = datetime.date.today() + datetime.timedelta(days=4)
        fixture = {"id": "e2e-invented-rovers", "date": str(coming), "startsAt": f"{coming}T19:30:00-08:00", "timeLabel": "7:30 pm PT",
                   "competition": "League", "conference": "", "status": "scheduled",
                   "home": {"name": "CalBlue FC", "url": "", "logo": "assets/calblue-logo-web.jpg"},
                   "away": {"name": "Invented Rovers", "url": "", "logo": "https://nccsf.org/test/rovers.svg" if _has('index.html','data-strip-crest') else "assets/calblue-logo-web.jpg"},
                   "venue": {"name": "Invented Park", "mapUrl": ""}, "sourceUrl": ""}
        held.setdefault("fixtures", []).append(fixture)
        schedule.write_text(json.dumps(held, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    if FEATURES["league"]:
        # Public fixtures may now load a team crest before the League journey (shorter home page).
        # Keep these local so the player-only server can still reject EVERY non-thumbnail request.
        for feed in ("nccsf.json", "news.json"):
            calendar = target / "data" / feed
            if calendar.is_file():
                calendar.write_text(re.sub(r'https://nccsf\.org/en/img/team/logo/\d+\.(?:png|jpe?g)',
                                           'assets/calblue-logo-web.jpg', calendar.read_text(encoding="utf-8")), encoding="utf-8")
        # The league's lists the site would publish: here, the invented league.
        (target / "data").mkdir(exist_ok=True)
        (target / "data" / "nccsf-league.json").write_text(json.dumps(league_file(), separators=(",", ":")) + "\n", encoding="utf-8")
    differing = [name for name in sh(["git", "ls-files", "-z", "app"], cwd=ROOT).split("\0")
                 if name and (ROOT / name).is_file() and (ROOT / name).read_bytes() != (target / name).read_bytes()]
    print(f"site: {target.name} differs from the repository's app in: {', '.join(differing)}")


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


def serve(site, port):
    started = []
    for family, host in ((socket.AF_INET, "127.0.0.1"), (socket.AF_INET6, "::1")):
        class Server(ThreadingHTTPServer):
            address_family = family
            daemon_threads = True
        try:
            server = Server((host, port), functools.partial(Quiet, directory=str(site)))
        except OSError:
            continue
        threading.Thread(target=server.serve_forever, daemon=True).start()
        started.append(host)
    print(f"site: {site.name} served on port {port} ({', '.join(started)})")


# ---------------------------------------------------------------------------------------------
# The media bucket.
#
# In production the photos are in a bucket with two addresses: its S3 address, to which a
# photographer's browser puts a photo through a link the database signed, and a public address,
# from which every page reads. Here an S3-compatible store runs in a container (the workflow
# starts two candidates), and two small servers stand in front of it:
#   port 9000  the S3 address. It answers a browser's preflight by the CORS rule the real bucket
#              has (PUT and DELETE, the header content-type, from the app's address), and passes
#              every other request to the store unchanged, its Host header included.
#   port 9001  the public address. It reads from the store with the key.
# The key is invented, and is this run's only.

STORE = {"access": "e2eaccesskey0001", "secret": "e2e/secret+key/0001", "bucket": "calblue-e2e", "region": "us-east-1",
         "host": "localhost:9000", "port": None, "name": None}
STORE_CANDIDATES = (("versitygw", 9101), ("seaweedfs", 9102))
STORE_RULE = {"origins": ("http://localhost:8080",), "methods": ("PUT", "DELETE"), "headers": ("content-type",)}
STORE_LOG = []   # what reached the S3 address: (method, object, status, origin, type or what was asked, bytes)
FOLDER_MEDIA = "http://localhost:8080/e2e-media"   # where the stand-in photos are when no store runs


def media_base():
    """Where the served app reads photos from: the bucket's public address, or a folder of the site."""
    return "http://localhost:9001" if STORE["port"] else FOLDER_MEDIA


def _store_quote(text):
    return urllib.parse.quote(text, safe="-_.~")


def _store_key(day, secret=None):
    step = lambda key, text: hmac.new(key, text.encode(), hashlib.sha256).digest()
    return step(step(step(step(("AWS4" + (secret or STORE["secret"])).encode(), day), STORE["region"]), "s3"), "aws4_request")


def store_link(method, name, headers=None, seconds=900, moment=None, secret=None):
    """A presigned request for the store (AWS Signature Version 4), signed here and not by the
    database: the path and query to ask for. `name` is the path after the host; `headers` are the
    signed headers beside the host, by their lower-case names."""
    moment = moment or datetime.datetime.now(datetime.timezone.utc)
    stamp = moment.strftime("%Y%m%dT%H%M%SZ")
    scope = f"{stamp[:8]}/{STORE['region']}/s3/aws4_request"
    signed = {"host": STORE["host"], **(headers or {})}
    names = ";".join(sorted(signed))
    query = {"X-Amz-Algorithm": "AWS4-HMAC-SHA256", "X-Amz-Credential": f"{STORE['access']}/{scope}", "X-Amz-Date": stamp,
             "X-Amz-Expires": str(seconds), "X-Amz-SignedHeaders": names}
    canonical_query = "&".join(f"{_store_quote(key)}={_store_quote(value)}" for key, value in sorted(query.items()))
    path = "/".join(_store_quote(part) for part in name.split("/"))
    canonical = "\n".join([method, path, canonical_query, "".join(f"{key}:{signed[key]}\n" for key in sorted(signed)), names, "UNSIGNED-PAYLOAD"])
    to_sign = "\n".join(["AWS4-HMAC-SHA256", stamp, scope, hashlib.sha256(canonical.encode()).hexdigest()])
    return f"{path}?{canonical_query}&X-Amz-Signature={hmac.new(_store_key(stamp[:8], secret), to_sign.encode(), hashlib.sha256).hexdigest()}"


def store_send(method, target, body=b"", headers=None, port=None, host=None, timeout=30):
    """One request to the store itself, under the S3 address's own Host header. Returns (status, headers, body)."""
    connection = http.client.HTTPConnection("127.0.0.1", port or STORE["port"], timeout=timeout)
    try:
        connection.request(method, target, body=body or None, headers={"Host": host or STORE["host"], **(headers or {})})
        response = connection.getresponse()
        return response.status, {name.lower(): value for name, value in response.getheaders()}, response.read()
    finally:
        connection.close()


def store_ask(method, name, body=b"", query=None, kind=None, port=None):
    """A request signed with the key in its Authorization header, as the bucket's own tooling
    signs: for what the harness itself does with the store (make the bucket, list, read, delete)."""
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    scope = f"{stamp[:8]}/{STORE['region']}/s3/aws4_request"
    digest = hashlib.sha256(body).hexdigest()
    signed = {"host": STORE["host"], "x-amz-content-sha256": digest, "x-amz-date": stamp}
    if kind:
        signed["content-type"] = kind
    names = ";".join(sorted(signed))
    canonical_query = "&".join(f"{_store_quote(key)}={_store_quote(value)}" for key, value in sorted((query or {}).items()))
    path = "/".join(_store_quote(part) for part in name.split("/"))
    canonical = "\n".join([method, path, canonical_query, "".join(f"{key}:{signed[key]}\n" for key in sorted(signed)), names, digest])
    to_sign = "\n".join(["AWS4-HMAC-SHA256", stamp, scope, hashlib.sha256(canonical.encode()).hexdigest()])
    signature = hmac.new(_store_key(stamp[:8]), to_sign.encode(), hashlib.sha256).hexdigest()
    headers = {"x-amz-content-sha256": digest, "x-amz-date": stamp,
               "Authorization": f"AWS4-HMAC-SHA256 Credential={STORE['access']}/{scope}, SignedHeaders={names}, Signature={signature}"}
    if kind:
        headers["Content-Type"] = kind
    if method in ("PUT", "POST"):
        headers["Content-Length"] = str(len(body))
    return store_send(method, path + ("?" + canonical_query if canonical_query else ""), body, headers, port=port)


def store_code(text):
    """The S3 error code in a refusal, where the store gave one."""
    found = re.search(rb"<Code>([^<]+)</Code>", text or b"")
    return found[1].decode("utf-8", "replace") if found else ""


def store_object(name):
    """An object of the bucket: (status, content type, bytes)."""
    status, headers, body = store_ask("GET", f"/{STORE['bucket']}/{name}")
    return status, headers.get("content-type", ""), body


def store_names(prefix):
    """The names of the bucket's objects under a prefix, in order."""
    status, _, body = store_ask("GET", "/" + STORE["bucket"], query={"list-type": "2", "prefix": prefix})
    if status != 200:
        raise RuntimeError(f"the bucket could not be listed: HTTP {status} {store_code(body)}")
    return sorted(name.decode() for name in re.findall(rb"<Key>([^<]+)</Key>", body))


def store_check(port):
    """Whether the store on this port takes a signed link the way a bucket's S3 interface does:
    what was signed for is accepted, and anything else is refused. Returns (fine, lines)."""
    bucket = "/" + STORE["bucket"]
    deadline = time.time() + 45
    while True:   # the store may still be starting: the bucket is asked for until it is there
        try:
            status, _, text = store_ask("PUT", bucket, port=port)
            if status == 200 or store_code(text) in ("BucketAlreadyOwnedByYou", "BucketAlreadyExists"):
                break
            problem = f"HTTP {status} {store_code(text) or text[:160]!r}"
        except OSError as error:
            problem = f"{type(error).__name__}: {error}"
        if time.time() > deadline:
            return False, ["the bucket could not be made: " + problem]
        time.sleep(2)
    lines = [f"the bucket: HTTP {status}"]
    body = b"\xff\xd8" + os.urandom(2046)
    name = bucket + "/gallery/self-check/full/001.jpg"
    signed = {"content-type": "image/jpeg", "content-length": str(len(body))}

    def put(target, data, kind):
        status, _, text = store_send("PUT", target, data, {"Content-Type": kind}, port=port)
        return status, store_code(text)

    link = store_link("PUT", name, signed)
    long_ago = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=2)
    fine = True
    for label, tried, expected in (
            ("one byte more than was signed for", lambda: put(link, body + b"0", "image/jpeg"), 403),
            ("another type than was signed for", lambda: put(link, body, "text/html"), 403),
            ("another object than was signed for", lambda: put(link.replace("/001.jpg?", "/002.jpg?"), body, "image/jpeg"), 403),
            ("a link that ran out two hours ago", lambda: put(store_link("PUT", name, signed, moment=long_ago), body, "image/jpeg"), 403),
            ("a link signed with another key", lambda: put(store_link("PUT", name, signed, secret="another/secret"), body, "image/jpeg"), 403),
            ("exactly what was signed for", lambda: put(link, body, "image/jpeg"), 200)):
        status, code = tried()
        lines.append(f"{label}: HTTP {status}{' ' + code if code else ''}")
        fine = fine and status == expected
    status, headers, held = store_ask("GET", name, port=port)
    lines.append(f"read back with the key: HTTP {status}, {len(held)} bytes, {headers.get('content-type')}"
                 + ("" if held == body else ", NOT the bytes that were put"))
    fine = fine and status == 200 and held == body and headers.get("content-type") == "image/jpeg"
    status, _, text = store_send("GET", name, port=port)
    lines.append(f"read without the key: HTTP {status}{' ' + store_code(text) if store_code(text) else ''}")
    fine = fine and status in (401, 403)
    # A link that deletes, the kind the database gives for removing a photo: taken for its own object and for no other.
    other = store_link("DELETE", name).replace("/001.jpg?", "/002.jpg?")
    status, _, text = store_send("DELETE", other, port=port)
    lines.append(f"a link that deletes, used for another object: HTTP {status}{' ' + store_code(text) if store_code(text) else ''}")
    links = status == 403
    status, _, text = store_send("DELETE", store_link("DELETE", name), port=port)
    lines.append(f"a link that deletes: HTTP {status}{' ' + store_code(text) if store_code(text) else ''}")
    links = links and status in (200, 204)
    status, _, _ = store_ask("GET", name, port=port)
    lines.append(f"read again with the key: HTTP {status}")
    links = links and status == 404
    if not links:
        store_ask("DELETE", name, port=port)
    return fine and (links or not FEATURES["removal"]), lines


class StoreFront(BaseHTTPRequestHandler):
    """The bucket's S3 address, as a browser and the tests reach it."""
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def allowed_origin(self):
        origin = self.headers.get("Origin")
        return origin if origin in STORE_RULE["origins"] and self.command in STORE_RULE["methods"] else None

    def answer(self, status, body=b"", headers=()):
        self.send_response(status)
        for name, value in headers:
            self.send_header(name, value)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if body and self.command != "HEAD":
            self.wfile.write(body)

    def do_OPTIONS(self):
        origin = self.headers.get("Origin")
        method = self.headers.get("Access-Control-Request-Method", "")
        asked = sorted(name.strip().lower() for name in self.headers.get("Access-Control-Request-Headers", "").split(",") if name.strip())
        fine = origin in STORE_RULE["origins"] and method in STORE_RULE["methods"] and all(name in STORE_RULE["headers"] for name in asked)
        STORE_LOG.append(("OPTIONS", self.path.split("?")[0], 204 if fine else 403, origin, method + " with " + (", ".join(asked) or "no headers"), 0))
        self.answer(204 if fine else 403, headers=[
            ("Access-Control-Allow-Origin", origin), ("Access-Control-Allow-Methods", ", ".join(STORE_RULE["methods"])),
            ("Access-Control-Allow-Headers", ", ".join(STORE_RULE["headers"])), ("Access-Control-Max-Age", "600"), ("Vary", "Origin")] if fine else [])

    def forward(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else b""
        passed = {name: self.headers[name] for name in ("Content-Type",) if self.headers.get(name)}
        try:
            status, headers, text = store_send(self.command, self.path, body, passed, host=self.headers.get("Host"))
        except OSError as error:
            status, headers, text = 502, {}, str(error).encode()
        STORE_LOG.append((self.command, self.path.split("?")[0], status, self.headers.get("Origin"), self.headers.get("Content-Type"), length))
        origin = self.allowed_origin()
        extra = [("Access-Control-Allow-Origin", origin), ("Vary", "Origin")] if origin else []
        extra += [(name.title(), headers[name]) for name in ("content-type", "etag") if name in headers]
        self.answer(status, text, extra)

    do_PUT = do_GET = do_DELETE = do_HEAD = do_POST = forward


class StorePublic(BaseHTTPRequestHandler):
    """The bucket's public address: reads, and nothing else."""
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def do_GET(self):
        try:
            status, kind, body = store_object(urllib.parse.unquote(self.path.split("?")[0]).lstrip("/"))
        except OSError:
            status, kind, body = 502, "", b""
        if status != 200:
            status, kind, body = 404, "text/plain", b"not found"
        self.send_response(status)
        self.send_header("Content-Type", kind or "application/octet-stream")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


DRIVE_KEY = "e2e-drive-key-0001"
DRIVE_FOLDERS = {}   # a folder's id -> its own entries: {"id", "name", "mimeType", and "bytes" for a file}
DRIVE_LOG = []       # what was asked of the stand-in: (what, which, status)
DRIVE_BUSY = {}      # a file's id -> the statuses with which it is not handed over, one for each time it is asked for, before it is
DRIVE_CLOSED = {"after": None, "status": 403, "handed": 0}   # after so many files were handed over, every file is refused with this status
# Signing in: the stand-in is Google's sign-in address too. `account` is what it knows of the invented service account: its address
# and the public half of its key. It gives out tokens, and takes them in place of the key.
DRIVE_SIGN_IN = {"account": None, "tokens": [], "asked": 0, "refuse": False, "reject_next": False, "problems": []}
DRIVE_AUTH = []      # how each request to the stand-in's Drive came: "token" or "key"
# What Drive sends a machine it limits (measured on 2026-12-11): HTTP 403 and a page for people, not its own JSON.
SORRY_PAGE = (b"<html><head><title>Sorry...</title></head><body><h1>We're sorry...</h1>"
              b"<p>... but your computer or network may be sending automated queries.</p></body></html>")


class DriveStandIn(BaseHTTPRequestHandler):
    """A stand-in for the Drive API as an API key reads it: what a folder is, its own entries (four
    at a time, so that there is a second page), and a file's bytes. It answers only to the
    invented key, and knows only the folders this run invents: any other is not found, as a folder
    that is not shared with everyone is not found."""
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def answer(self, status, body, kind="application/json"):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        """Google's sign-in address: a statement signed by the service account is exchanged for an access token."""
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0)).decode("ascii", "replace")
        sent = urllib.parse.parse_qs(body)
        DRIVE_SIGN_IN["asked"] += 1
        known = DRIVE_SIGN_IN["account"]
        if urllib.parse.urlsplit(self.path).path != "/token" or not known:
            return self.answer(404, {"error": "not_found"})
        if DRIVE_SIGN_IN["refuse"]:
            return self.answer(400, {"error": "invalid_grant", "error_description": "Invalid JWT Signature."})
        problem = ""
        try:
            head, claims, signature = (sent.get("assertion") or [""])[0].split(".")
            opened = lambda text: base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))
            digest = hashlib.sha256(f"{head}.{claims}".encode("ascii")).digest()
            padded = pow(int.from_bytes(opened(signature), "big"), known["e"], known["n"]).to_bytes(256, "big")
            said = json.loads(opened(claims))
            now = time.time()
            if sent.get("grant_type") != ["urn:ietf:params:oauth:grant-type:jwt-bearer"]:
                problem = "another grant type"
            elif json.loads(opened(head)) != {"alg": "RS256", "typ": "JWT"}:
                problem = "another header"
            elif padded != b"\x00\x01" + b"\xff" * 202 + b"\x00" + bytes.fromhex("3031300d060960864801650304020105000420") + digest:
                problem = "the signature is not the account's"
            elif said.get("iss") != known["email"] or said.get("scope") != "https://www.googleapis.com/auth/drive.readonly" or said.get("aud") != "https://oauth2.googleapis.com/token":
                problem = "who, what for or whom for is not as expected"
            elif not (now - 120 < said.get("iat", 0) <= now + 5 and said.get("exp") == said.get("iat") + 3600) or set(said) != {"iss", "scope", "aud", "iat", "exp"}:
                problem = "the times are not as expected"
        except Exception as error:   # noqa: BLE001
            problem = "not a signed statement: " + type(error).__name__
        if problem:
            DRIVE_SIGN_IN["problems"].append(problem)
            return self.answer(400, {"error": "invalid_grant"})
        token = f"ya29.e2e-access-token-{len(DRIVE_SIGN_IN['tokens']) + 1:04d}"
        DRIVE_SIGN_IN["tokens"].append(token)
        self.answer(200, {"access_token": token, "expires_in": 3599, "token_type": "Bearer"})

    def do_GET(self):
        url = urllib.parse.urlsplit(self.path)
        query = urllib.parse.parse_qs(url.query)
        bearer = self.headers.get("Authorization", "")
        if bearer:
            # Signed in: the newest token is the one that counts, and a key beside it is not wanted.
            if DRIVE_SIGN_IN["reject_next"] or bearer != "Bearer " + (DRIVE_SIGN_IN["tokens"] or [""])[-1] or "key" in query:
                rejected, DRIVE_SIGN_IN["reject_next"] = DRIVE_SIGN_IN["reject_next"], False
                DRIVE_LOG.append(("a token that is not taken" if rejected or "key" not in query else "a token and a key", url.path, 401))
                return self.answer(401, {"error": {"code": 401, "message": "Invalid Credentials"}})
            DRIVE_AUTH.append("token")
        elif query.get("key") != [DRIVE_KEY]:
            DRIVE_LOG.append(("without the key", url.path, 400))
            return self.answer(400, {"error": {"code": 400, "message": "API key not valid. Please pass a valid API key."}})
        else:
            DRIVE_AUTH.append("key")
        files = {entry["id"]: entry for entries in DRIVE_FOLDERS.values() for entry in entries}
        one = re.fullmatch(r"/drive/v3/files/([A-Za-z0-9_-]+)", url.path)
        if one and one[1] in DRIVE_FOLDERS and "alt" not in query:
            DRIVE_LOG.append(("what it is", one[1], 200))
            return self.answer(200, {"id": one[1], "mimeType": "application/vnd.google-apps.folder"})
        if one and "bytes" in files.get(one[1], {}) and query.get("alt") == ["media"]:
            refused = None
            if DRIVE_CLOSED["after"] is not None and DRIVE_CLOSED["handed"] >= DRIVE_CLOSED["after"]:
                refused = DRIVE_CLOSED["status"]
            elif DRIVE_BUSY.get(one[1]):
                refused = DRIVE_BUSY[one[1]].pop(0)
            if refused is not None:
                DRIVE_LOG.append(("bytes refused", one[1], refused))
                if refused == 403:
                    return self.answer(403, SORRY_PAGE, "text/html; charset=UTF-8")
                return self.answer(refused, {"error": {"code": refused, "message": "invented"}})
            DRIVE_CLOSED["handed"] += 1
            DRIVE_LOG.append(("bytes", one[1], 200))
            return self.answer(200, files[one[1]]["bytes"], files[one[1]]["mimeType"])
        if url.path == "/drive/v3/files":
            asked = re.fullmatch(r"'([A-Za-z0-9_-]+)' in parents and trashed = false", (query.get("q") or [""])[0])
            entries = DRIVE_FOLDERS.get(asked[1]) if asked else None
            if entries is not None:
                start = int((query.get("pageToken") or ["0"])[0])
                page = [{"id": entry["id"], "name": entry["name"], "mimeType": entry["mimeType"], **({"size": str(len(entry["bytes"]))} if "bytes" in entry else {})}
                        for entry in entries[start:start + 4]]
                DRIVE_LOG.append(("entries from " + str(start), asked[1], 200))
                return self.answer(200, {"files": page, **({"nextPageToken": str(start + 4)} if start + 4 < len(entries) else {})})
        DRIVE_LOG.append(("not found", url.path, 404))
        self.answer(404, {"error": {"code": 404, "message": "File not found."}})


# A stand-in for the address at GitHub that starts a workflow. The database asks it, from inside its container: so it listens on
# every address of the runner, and not on the loopback alone. It takes the invented token and answers 204 without a body, as GitHub does.
GITHUB_STARTS = []     # what it was asked: one dict a request
GITHUB_MODE = {"token": "e2e-trigger-token-0001", "answer": 204, "wait": 0.0}
GITHUB_STARTED = []


class GitHubStandIn(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def answer(self, status, body=None):
        data = b"" if body is None else json.dumps(body).encode()
        try:
            self.send_response(status)
            self.send_header("Content-Length", str(len(data)))
            if data:
                self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(data)
        except OSError:
            pass     # whoever asked has gone: it waits four seconds at most

    def do_GET(self):
        self.answer(200, {"reached": True}) if self.path == "/reached" else self.answer(404, {"message": "Not Found"})

    def do_POST(self):
        text = self.rfile.read(int(self.headers.get("Content-Length") or 0)).decode("utf-8", "replace")
        try:
            sent = json.loads(text)
        except ValueError:
            sent = text
        mode = dict(GITHUB_MODE)
        GITHUB_STARTS.append({"path": self.path, "authorization": self.headers.get("Authorization"), "accept": self.headers.get("Accept"),
                              "version": self.headers.get("X-GitHub-Api-Version"), "agent": self.headers.get("User-Agent"), "type": self.headers.get("Content-Type"), "body": sent})
        if mode["wait"]:
            time.sleep(mode["wait"])
        if self.headers.get("Authorization") != "Bearer " + mode["token"]:
            return self.answer(401, {"message": "Bad credentials"})
        if mode["answer"] != 204:
            return self.answer(mode["answer"], {"message": "invented"})
        self.answer(204)


def github_stand_in():
    """Start the stand-in once, on port 9003 of every address of the runner."""
    if not GITHUB_STARTED:
        class Server(ThreadingHTTPServer):
            daemon_threads = True
        try:
            server = Server(("0.0.0.0", 9003), GitHubStandIn)
            threading.Thread(target=server.serve_forever, daemon=True).start()
            GITHUB_STARTED.append("0.0.0.0")
        except OSError as error:
            GITHUB_STARTED.append("nowhere: " + type(error).__name__)
    return GITHUB_STARTED


def trigger_reach(c):
    """Where the database, inside its container, reaches the runner: (a host or None, what was tried with what came back)."""
    hosts = ["host.docker.internal"]
    try:
        names = subprocess.run(["docker", "ps", "-q"], capture_output=True, text=True, timeout=30).stdout.split()
        found = subprocess.run(["docker", "inspect", *names, "--format", "{{range .NetworkSettings.Networks}}{{.Gateway}} {{end}}"], capture_output=True, text=True, timeout=30).stdout.split() if names else []
        hosts += sorted({host for host in found if re.fullmatch(r"[0-9.]{7,15}", host)})
    except (OSError, subprocess.SubprocessError):
        pass
    hosts.append("172.17.0.1")
    hosts = list(dict.fromkeys(hosts))
    answered = c.sql("create function pg_temp.reach(p_url text) returns integer language plpgsql as $f$ declare got integer; begin"
                     " perform gallery_http.http_set_curlopt('CURLOPT_TIMEOUT_MS', '2000'); select h.status into got from gallery_http.http_get(p_url) h; return got;"
                     " exception when others then return -1; end $f$; select "
                     + " || ',' || ".join(f"pg_temp.reach('http://{host}:9003/reached')" for host in hosts)).split(",")
    tried = ", ".join(f"{host}: {status}" for host, status in zip(hosts, answered))
    return next((host for host, status in zip(hosts, answered) if status == "200"), None), tried


def serve_handler(handler, port):
    started = []
    for family, host in ((socket.AF_INET, "127.0.0.1"), (socket.AF_INET6, "::1")):
        class Server(ThreadingHTTPServer):
            address_family = family
            daemon_threads = True
        try:
            server = Server((host, port), handler)
        except OSError:
            continue
        threading.Thread(target=server.serve_forever, daemon=True).start()
        started.append(host)
    return started


DRIVE_STARTED = []


def drive_stand_in():
    """The stand-in for the Drive API, started once in a run: the addresses it listens on."""
    if not DRIVE_STARTED:
        DRIVE_STARTED.extend(serve_handler(DriveStandIn, 9002) or ["nowhere"])
    return DRIVE_STARTED


def run_importer(c, secret, *arguments, account=None):
    """The importer as its workflow runs it, pointed at this run's database and at the stand-in: (exit code, what it printed).
    With `account`, the text of a service account's key file, it also has that, and the stand-in as the place to sign in."""
    signing = ["--sign-in", "http://127.0.0.1:9002/token"] if account else []
    done = subprocess.run([sys.executable, "-B", "scripts/import_gallery_photos.py", "--database", c.facts["api"], "--database-key", c.facts["key"],
                           "--drive", "http://127.0.0.1:9002/drive/v3", *signing, *arguments], cwd=str(ROOT), capture_output=True, text=True, timeout=300,
                          env={**os.environ, "GALLERY_IMPORT_TOKEN": secret, "GOOGLE_DRIVE_API_KEY": DRIVE_KEY, **({"GOOGLE_DRIVE_SERVICE_ACCOUNT": account} if account else {})})
    return done.returncode, (done.stdout + done.stderr).strip()


def invented_account():
    """An invented service account: the text of its key file, with a key that openssl makes for this run. The stand-in learns its public half."""
    made = subprocess.run(["openssl", "genrsa", "2048"], capture_output=True, text=True)
    if made.returncode != 0 or "PRIVATE KEY" not in made.stdout:
        raise RuntimeError("openssl made no key: " + made.stderr[-200:])
    sys.path.insert(0, str(ROOT / "scripts"))
    import import_gallery_photos
    n, e, _ = import_gallery_photos.rsa_key(made.stdout)
    email = "calblue-e2e@invented-project.iam.gserviceaccount.com"
    DRIVE_SIGN_IN.update(account={"email": email, "n": n, "e": e}, tokens=[], asked=0, refuse=False, reject_next=False, problems=[])
    return json.dumps({"type": "service_account", "project_id": "invented-project", "client_email": email, "token_uri": "https://oauth2.googleapis.com/token",
                       "private_key": made.stdout})


def start_store(facts):
    """Find a store that takes signed links as S3 does, put the bucket's two addresses in front of
    it, and give the database the bucket and its key."""
    if not FEATURES["uploads"]:
        return
    for name, port in STORE_CANDIDATES:
        try:
            fine, lines = store_check(port)
        except Exception as error:  # noqa: BLE001
            fine, lines = False, [f"{type(error).__name__}: {str(error)[:200]}"]
        print(f"store: {name} on port {port}: " + ("takes signed links as S3 does" if fine else "NOT usable") + " | " + "; ".join(lines))
        if fine and STORE["port"] is None:
            STORE["port"], STORE["name"] = port, name
    if STORE["port"] is None:
        print("store: no store is usable, so uploading through the page cannot be tried in this run")
        return
    front, public = serve_handler(StoreFront, 9000), serve_handler(StorePublic, 9001)
    print(f"store: the journey uses {STORE['name']}; the bucket's S3 address is on port 9000 ({', '.join(front)}), its public address on port 9001 ({', '.join(public)})")
    psql(facts["db"], "insert into public.gallery_storage (endpoint, bucket, region, access_key_id)"
                      f" values ('http://{STORE['host']}', '{STORE['bucket']}', '{STORE['region']}', '{STORE['access']}');"
                      f" select vault.create_secret('{STORE['secret']}', 'calblue_gallery_storage_secret') is not null;")
    print("store: the database has the bucket's address and its key: " + psql(facts["db"], "select public.gallery_storage_ready()"))


def upload_files(folder):
    """Four files a photographer might choose, and what the gallery should keep of each: a phone's
    upright photo with the camera's notes and a clip appended; a plain photo; a PNG; and a text
    file. The pictures are invented: bands of colour with a white corner where the camera had its
    top left, so that a wrong turn or a wrong size shows."""
    from PIL import Image, ImageChops, ImageDraw
    folder.mkdir(parents=True, exist_ok=True)

    def picture(width, height, first, last):
        image = Image.new("RGB", (width, height), first)
        draw = ImageDraw.Draw(image)
        for band in range(12):
            shade = tuple(round(a + (b - a) * band / 11) for a, b in zip(first, last))
            draw.rectangle([0, band * height // 12, width, (band + 1) * height // 12], fill=shade)
        # Grain, so that the file is as heavy as a photo is.
        image = ImageChops.add(image, Image.effect_noise((width, height), 22).convert("RGB"), 1, -128)
        ImageDraw.Draw(image).rectangle([width // 16, height // 16, width // 4, height // 5], fill=(255, 255, 255))
        return image

    def saved(image, kind, **options):
        held = io.BytesIO()
        image.save(held, kind, **options)
        return held.getvalue()

    plain = saved(picture(3000, 2000, (11, 42, 91), (245, 197, 24)), "JPEG", quality=90)
    if plain[:4] != b"\xff\xd8\xff\xe0":
        raise RuntimeError("the invented JPEG does not start with a JFIF part")
    jfif_end = 4 + int.from_bytes(plain[4:6], "big")
    # Which way up (6: the camera was held upright), as the gallery writes it back: 36 bytes.
    which_way_up = b"\xff\xe1\x00\x22" + b"Exif\x00\x00MM\x00\x2a\x00\x00\x00\x08\x00\x01\x01\x12\x00\x03\x00\x00\x00\x01\x00\x06\x00\x00\x00\x00\x00\x00"
    notes = which_way_up[4:] + b"INVENTED-CAMERA GPS 37.0000 N 122.0000 W INVENTED-PLACE"
    camera = b"\xff\xe1" + (len(notes) + 2).to_bytes(2, "big") + notes
    clip = b"INVENTED-CLIP-APPENDED-AFTER-THE-PICTURE " * 400
    level = saved(picture(1600, 1200, (20, 90, 50), (230, 230, 240)), "JPEG", quality=88)
    # `white` and `colour` are points of the small copy, as it is shown: the first must be in the white corner, the second not.
    files = [
        {"name": "IMG_0001.JPG", "bytes": plain[:jfif_end] + camera + plain[jfif_end:] + clip, "kept": plain[:jfif_end] + which_way_up + plain[jfif_end:],
         "shown": (2000, 3000), "small": (800, 1200), "white": (700, 180), "colour": (100, 180),
         "what": "a phone's upright photo, with the camera's notes and a clip appended"},
        {"name": "game-0002.jpg", "bytes": level, "kept": level, "shown": (1600, 1200), "small": (1200, 900), "white": (180, 120), "colour": (1000, 120),
         "what": "a plain photo"},
        {"name": "poster.png", "bytes": saved(picture(800, 600, (120, 20, 40), (250, 240, 200)), "PNG"), "kept": None, "shown": (800, 600), "small": (800, 600),
         "white": (120, 80), "colour": (600, 80), "what": "a PNG"},
        {"name": "notes.jpg", "bytes": b"INVENTED NOTES, NOT A PICTURE\n" * 40, "kept": None, "shown": None, "small": None, "white": None, "colour": None,
         "what": "a text file named like a photo"},
    ]
    for file in files:
        file["path"] = folder / file["name"]
        file["path"].write_bytes(file["bytes"])
    return files


def jpeg_facts(data):
    """What a JPEG is, read with a second decoder: (width, height) as stored, and a way to read a point."""
    from PIL import Image
    image = Image.open(io.BytesIO(data))
    image.load()
    return image.format, image.size, image.convert("RGB")


# ---------------------------------------------------------------------------------------------
# The browser.

class DriverError(Exception):
    pass


def start_chromedriver(port):
    candidates = [os.path.join(os.environ.get("CHROMEWEBDRIVER", ""), "chromedriver"), shutil.which("chromedriver")]
    path = next((candidate for candidate in candidates if candidate and os.path.isfile(candidate)), None)
    if not path:
        raise RuntimeError("chromedriver is not on this machine")
    print("driver:", sh([path, "--version"], check=False).strip(), "at", path)
    process = subprocess.Popen([path, f"--port={port}"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    deadline = time.time() + 20
    while True:
        try:
            if fetch(f"http://127.0.0.1:{port}/status", timeout=3)[0] == 200:
                return process
        except OSError:
            pass
        if time.time() > deadline:
            raise RuntimeError("chromedriver did not start")
        time.sleep(0.3)


class Browser:
    """One person's phone: its own browser profile, 390 px wide."""
    ELEMENT = "element-6066-11e4-a52e-4f735466cecf"

    def __init__(self, base, name, chrome, width=390, height=844):
        self.base, self.name, self.sid, self.events = base, name, None, []
        self.last_tap = 0.0
        value = self._call("POST", "/session", {"capabilities": {"alwaysMatch": {
            "browserName": "chrome", "acceptInsecureCerts": True, "goog:loggingPrefs": {"browser": "ALL"},
            "goog:chromeOptions": {"binary": chrome, "args": [
                "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--hide-scrollbars",
                "--mute-audio", "--no-first-run", "--lang=en-US", "--ignore-certificate-errors",
                f"--host-resolver-rules=MAP nccsf.org 127.0.0.1:{PHOTO_PORT}",
                f"--window-size={width},{height}"],
                "mobileEmulation": {"deviceMetrics": {"width": width, "height": height, "pixelRatio": 2}}}}}}, session=False)
        self.sid = value["sessionId"]

    def _call(self, method, path, body=None, session=True, timeout=90):
        url = self.base + (f"/session/{self.sid}" if session else "") + path
        data = None if body is None else json.dumps(body).encode()
        request = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                return json.load(response).get("value")
        except urllib.error.HTTPError as error:
            try:
                value = json.load(error).get("value") or {}
            except ValueError:
                value = {}
            raise DriverError(f"{value.get('error', error.code)}: {str(value.get('message', '')).splitlines()[0][:400] if value.get('message') else ''}") from None

    def js(self, script, *args):
        return self._call("POST", "/execute/sync", {"script": script, "args": list(args)})

    def get(self, url):
        self._call("POST", "/url", {"url": url})

    def url(self):
        return self._call("GET", "/url")

    def reload(self):
        self._call("POST", "/refresh", {})

    def wait(self, script, timeout=15, what=None, args=()):
        deadline = time.time() + timeout
        while True:
            try:
                last = self.js(script, *args)
                if last:
                    return last
            except DriverError as error:
                last = f"error: {error}"
            if time.time() >= deadline:
                raise DriverError(f"waited {timeout} s for {what or script.strip()[:90]}; last: {str(last)[:240]}")
            time.sleep(0.2)

    def find(self, css, timeout=15):
        deadline = time.time() + timeout
        while True:
            try:
                return self._call("POST", "/element", {"using": "css selector", "value": css})
            except DriverError as error:
                if time.time() >= deadline:
                    raise DriverError(f"nothing on the page matches {css}: {error}") from None
            time.sleep(0.2)

    def exists(self, css):
        # Where a team is a row to tick, "is there a button for this team" asks for its row.
        row = team_row(css)
        if row and self.js("return Boolean(document.querySelector(arguments[0]))", row):
            return True
        return bool(self.js("return Boolean(document.querySelector(arguments[0]))", css))

    def text(self, css):
        return self.js("const e = document.querySelector(arguments[0]); return e ? e.innerText.trim() : null", css)

    def click(self, target, timeout=15):
        """A press, as a finger does it: wait for the control to be there and enabled, bring it to the
        middle of the screen, press it where it is. Something lying on top of it is an error."""
        deadline = time.time() + timeout
        last = "never found"
        # Where a session's page has one button, a press on a team is a tap on the team's row and then a press of the
        # button under the rows, which by then carries that team: the row is ticked first, as a person does.
        row = team_row(target)
        if row and self.js("const r = document.querySelector(arguments[0]); return Boolean(r && !r.querySelector('input').checked)", row):
            self.click(row, timeout)
        while True:
            try:
                element = target if isinstance(target, dict) else self._call("POST", "/element", {"using": "css selector", "value": target})
                # The sign-up of a session's page is a sheet. What is in it is reached by opening it with the page's one
                # button; what is beside it, by closing it first. (A message is shown clear of the sheet.)
                state = self.js("const e = arguments[0]; if (!e.isConnected) return 'gone';"
                                " const sheet = document.querySelector('[data-session-sheet]');"
                                " if (sheet && sheet.contains(e) && sheet.hidden) return 'in the closed sheet';"
                                " if (sheet && !sheet.hidden && !sheet.contains(e) && !e.closest('[data-sessions-status], [data-sessions-error]')) return 'beside the open sheet';"
                                " if (e.disabled) return 'disabled';"
                                " e.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); return 'ready';", element)
                if state in ("in the closed sheet", "beside the open sheet"):
                    self.click("[data-session-sheet-open]" if state == "in the closed sheet" else "[data-session-sheet-close]", timeout)
                    self.wait("const s = document.querySelector('[data-session-sheet]'); return Boolean(s) && s.hidden === arguments[0]", 10,
                              "the sign-up's sheet to open" if state == "in the closed sheet" else "the sign-up's sheet to close", args=(state != "in the closed sheet",))
                    continue
                if state == "ready":
                    # Two taps on the same spot of the screen within a third of a second are a double tap
                    # to a phone's browser (each control is brought to the middle of the screen first).
                    # People do not tap that fast; neither does this.
                    pause = 0.45 - (time.time() - self.last_tap)
                    if pause > 0:
                        time.sleep(pause)
                    self._call("POST", f"/element/{element[self.ELEMENT]}/click", {})
                    self.last_tap = time.time()
                    return
                last = state
                if state == "gone" and isinstance(target, dict):
                    raise DriverError("the control left the page before it could be pressed")
            except DriverError as error:
                last = str(error)
                if isinstance(target, dict) and ("stale" in last or "left the page" in last):
                    raise
            if time.time() >= deadline:
                raise DriverError(f"could not press {target if isinstance(target, str) else 'the control'}: {last}")
            time.sleep(0.25)

    def type(self, target, text, timeout=15):
        deadline = time.time() + timeout
        while True:
            try:
                element = target if isinstance(target, dict) else self.find(target, timeout)
                self.click(element, timeout)
                self._call("POST", f"/element/{element[self.ELEMENT]}/clear", {})
                self._call("POST", f"/element/{element[self.ELEMENT]}/value", {"text": text})
                held = self.js("return arguments[0].value", element)
                if held != text:
                    time.sleep(0.3)   # does the text arrive late?
                    late = self.js("return arguments[0].value", element)
                    if late == text:
                        self.events.append(f"{target if isinstance(target, str) else 'a field'}: the typed text showed 0.3 s after the keys were sent")
                        return
                    where = self.js("const e = arguments[0], a = document.activeElement;"
                                    " return (e.isConnected ? 'still on the page' : 'no longer on the page') + '; the cursor is in '"
                                    " + (a === e ? 'this field' : a ? (a.getAttribute('name') || a.id || a.tagName.toLowerCase()) : 'nothing')"
                                    " + '; fieldset off: ' + Boolean(e.closest('fieldset')?.disabled) + '; page scrolled to ' + Math.round(scrollY)", element)
                    raise DriverError(f"invalid element state: {target if isinstance(target, str) else 'the field'} holds “{held}” after “{text}” was typed ({where})")
                return
            except DriverError as error:
                if "invalid element state" not in str(error) and "not interactable" not in str(error):
                    raise
                if time.time() >= deadline:
                    raise
                self.events.append(f"typing had to be repeated ({str(error)[:330]})")
                time.sleep(0.4)

    def set_value(self, target, value):
        done = self.js("const e = typeof arguments[0] === 'string' ? document.querySelector(arguments[0]) : arguments[0];"
                       " if (!e) return 'missing'; e.value = arguments[1];"
                       " e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true }));"
                       " return e.value === arguments[1] ? 'ok' : 'refused: ' + e.value;", target, value)
        if done != "ok":
            raise DriverError(f"could not set {target if isinstance(target, str) else 'the field'} to {value}: {done}")

    def choose_file(self, css, path):
        """Give a file field the file a person would pick in the browser's own chooser. The field need
        not be on show: a page keeps it hidden behind a button of its own."""
        element = self.find(css)
        try:
            self._call("POST", f"/element/{element[self.ELEMENT]}/value", {"text": str(path)})
        except DriverError as error:
            if "not interactable" not in str(error):
                raise
            # A driver that insists the field is on show: show it for the moment the file is given.
            self.js("arguments[0].hidden = false", element)
            try:
                self._call("POST", f"/element/{element[self.ELEMENT]}/value", {"text": str(path)})
            finally:
                self.js("arguments[0].hidden = true", element)
            self.events.append(f"{css}: the file field had to be shown for the driver to take the file")

    def select(self, target, wanted):
        done = self.js("const s = typeof arguments[0] === 'string' ? document.querySelector(arguments[0]) : arguments[0];"
                       " if (!s) return 'missing';"
                       " const o = [...s.options].find((x) => x.value === arguments[1] || x.textContent.trim() === arguments[1]);"
                       " if (!o) return 'no such choice; it offers: ' + [...s.options].map((x) => x.textContent.trim()).join(' | ');"
                       " s.value = o.value; s.dispatchEvent(new Event('input', { bubbles: true }));"
                       " s.dispatchEvent(new Event('change', { bubbles: true })); return 'ok';", target, wanted)
        if done != "ok":
            raise DriverError(f"could not choose {wanted} in {target if isinstance(target, str) else 'the list'}: {done}")

    def shot(self, path, full=False):
        if full:
            # From the top of the page, so that bars fixed to the screen sit where the first screen has them. The bar
            # with a session's one button is always there, and would lie across the middle of the page's picture: it is
            # left out of a picture of the whole page (the picture of the screen shows it where the person has it).
            self.js("window.scrollTo({ top: 0, behavior: 'instant' });"
                    " const style = document.createElement('style'); style.id = 'e2e-whole';"
                    " style.textContent = '.app-sessions-bar { visibility: hidden !important; }'; document.head.append(style);")
            try:
                width, height = self.js("return [Math.max(document.documentElement.scrollWidth, innerWidth),"
                                        " Math.max(document.documentElement.scrollHeight, innerHeight)]")
                data = self._call("POST", "/goog/cdp/execute", {"cmd": "Page.captureScreenshot", "params": {
                    "format": "png", "captureBeyondViewport": True,
                    "clip": {"x": 0, "y": 0, "width": width, "height": min(height, 5000), "scale": 1}}})["data"]
            finally:
                self.js("document.getElementById('e2e-whole')?.remove()")
        else:
            data = self._call("GET", "/screenshot")
        path.write_bytes(base64.b64decode(data))

    def content_shot(self, path, limit=2600):
        """The page's own content, from where the main part begins, without the bars fixed to the screen
        (the picture of the screen shows those where the person has them)."""
        self.js("window.scrollTo({ top: 0, behavior: 'instant' });"
                " const style = document.createElement('style'); style.id = 'e2e-hide';"
                " style.textContent = '.app-sessions [data-sessions-status], .app-sessions [data-sessions-error], .app-sessions-bar, .skip-link { visibility: hidden !important; }';"
                " document.head.append(style);")
        try:
            top, width, height = self.js("const main = document.querySelector('#app');"
                                         " return [main ? Math.max(0, Math.round(main.getBoundingClientRect().top + scrollY)) : 0,"
                                         " Math.max(document.documentElement.scrollWidth, innerWidth), Math.max(document.documentElement.scrollHeight, innerHeight)]")
            data = self._call("POST", "/goog/cdp/execute", {"cmd": "Page.captureScreenshot", "params": {
                "format": "png", "captureBeyondViewport": True,
                "clip": {"x": 0, "y": top, "width": width, "height": max(100, min(height - top, limit)), "scale": 1}}})["data"]
            path.write_bytes(base64.b64decode(data))
        finally:
            self.js("document.getElementById('e2e-hide')?.remove()")

    def console(self):
        try:
            return [f"{entry.get('level')}: {entry.get('message')}" for entry in self._call("POST", "/se/log", {"type": "browser"}) or []]
        except DriverError:
            return []

    def quit(self):
        try:
            self._call("DELETE", "")
        except (DriverError, OSError):
            pass


# ---------------------------------------------------------------------------------------------
# The record of what happened.

class Stop(Exception):
    """A step failed: the rest of its journey cannot be judged."""


OBSERVE_JS = r"""
const text = document.body ? document.body.innerText : "";
const ids = [...document.querySelectorAll("[id]")].map((e) => e.id);
const twice = [...new Set(ids.filter((id, at) => ids.indexOf(id) !== at))];
// A field a person can see and use, that no label names (for a screen reader, and for tapping the label).
const unnamed = [...document.querySelectorAll("input, select, textarea")].filter((e) => {
  if (["hidden", "submit", "button"].includes(e.type) || e.disabled || !e.getClientRects().length) return false;
  if (e.getAttribute("aria-label") || e.getAttribute("aria-labelledby") || e.closest("label")) return false;
  return !(e.labels && e.labels.length);
}).map((e) => e.id || e.name || e.tagName.toLowerCase());
return { url: location.href, overflow: document.documentElement.scrollWidth - window.innerWidth,
  odd: (text.match(/\bundefined\b|\[object Object\]|\bNaN\b|\bnull\b/g) || []).slice(0, 3), text, twice, unnamed };
"""


def slug(text):
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:48]


class Report:
    def __init__(self, out):
        self.out, self.steps, self.journeys, self.journey, self.current = out, [], [], None, None
        self.unrun = {}   # journey -> why it did not run, or why it stopped outside a step
        self.told = set()

    def start(self, code, title):
        self.journey = code
        self.journeys.append((code, title))
        print(f"\nJOURNEY {code}: {title}", flush=True)

    def note(self, text):
        self.current["notes"].append(text)

    def problem(self, text):
        self.current["problems"].append(text)

    def check(self, condition, text):
        if not condition:
            self.problem(text)
        return bool(condition)

    def step(self, title, browser, action, full=False):
        entry = {"n": len(self.steps) + 1, "journey": self.journey, "title": title, "who": browser.name if browser else "",
                 "status": "PASS", "notes": [], "problems": [], "shot": None}
        self.current = entry
        started = time.time()
        try:
            action()
        except Exception as error:  # noqa: BLE001 - every failure is a finding to report
            entry["status"] = "FAIL"
            entry["failure"] = f"{type(error).__name__}: {error}"[:900]
        entry["seconds"] = round(time.time() - started, 1)
        if browser:
            entry["notes"] += browser.events
            browser.events = []
            try:
                seen = browser.js(OBSERVE_JS)
                entry["url"] = seen["url"]
                if seen["overflow"] > 2:
                    entry["problems"].append(f"the page is {seen['overflow']} px wider than the screen, so it slides sideways")
                if seen["odd"]:
                    entry["problems"].append("the page shows program words: " + ", ".join(seen["odd"]))
                for found, text in ((seen["twice"], "two things on the page share the id"), (seen["unnamed"], "a field has no label a screen reader can read:")):
                    for item in found:
                        if (text, item) not in self.told:   # said once, at the step where it first shows
                            self.told.add((text, item))
                            entry["problems"].append(f"{text} {item}")
                if entry["status"] == "FAIL":
                    entry["page"] = re.sub(r"\s+", " ", seen["text"])[:900]
                for line in browser.console():
                    if "favicon" in line:
                        continue
                    (entry["problems"] if "Uncaught" in line else entry["notes"]).append("browser console: " + line[:260])
                name = f"{entry['n']:02d}-{slug(entry['journey'])}-{slug(title)}"
                browser.shot(self.out / f"{name}.png")              # the screen, as the person has it after the step
                entry["shot"] = f"{name}.png"
                if full:
                    browser.shot(self.out / f"{name}-page.png", True)  # the whole page
                    browser.content_shot(self.out / f"{name}-content.png")
            except Exception as error:  # noqa: BLE001
                entry["notes"].append(f"(the page could not be looked at: {str(error)[:200]})")
        self.steps.append(entry)
        print(f"STEP {entry['n']:02d} {entry['status']} [{self.journey}] {entry['who']}: {title} ({entry['seconds']} s)", flush=True)
        for key, label in (("failure", "FAILED"), ("page", "PAGE")):
            if entry.get(key):
                print(f"     {label}: {entry[key]}")
        for text in entry["problems"]:
            print("     PROBLEM:", text)
        for text in entry["notes"]:
            print("     note:", text)
        if entry["status"] == "FAIL":
            raise Stop()

    def write(self):
        (self.out / "report.json").write_text(json.dumps({"journeys": self.journeys, "steps": self.steps}, indent=1))
        lines = ["# The app, used the way people will", ""]
        for code, title in self.journeys:
            steps = [step for step in self.steps if step["journey"] == code]
            failed = [step for step in steps if step["status"] == "FAIL"]
            problems = sum(len(step["problems"]) for step in steps)
            why = self.unrun.get(code)
            verdict = "FAIL" if failed else f"NOT RUN: {why}" if why and not steps else f"STOPPED: {why}" if why else "PASS"
            print(f"VERDICT e2e {code} {verdict} ({len(steps)} steps, {problems} problems noted)")
            lines += [f"## {code}: {title}: {verdict}", "", "| # | Who | Step | Result | What was seen | Picture |", "|---|---|---|---|---|---|"]
            for step in steps:
                seen = "; ".join(([step["failure"]] if step.get("failure") else []) + [f"PROBLEM: {text}" for text in step["problems"]] + step["notes"])
                lines.append(f"| {step['n']} | {step['who']} | {step['title']} | {step['status']} | {seen.replace('|', '/')[:700]} | {step['shot'] or ''} |")
            lines.append("")
        (self.out / "report.md").write_text("\n".join(lines))
        total = len(self.steps)
        failed = sum(1 for step in self.steps if step["status"] == "FAIL")
        problems = sum(len(step["problems"]) for step in self.steps)
        # No step at all means the journeys never started (the stack did not come up): that is not a pass.
        print(f"VERDICT e2e TOTAL {'FAIL' if failed or self.unrun or not total else 'PASS'}: {total} steps, {failed} failed, "
              f"{len(self.unrun)} journeys not run to the end, {problems} problems noted")


# ---------------------------------------------------------------------------------------------
# What a person does on the screens.

BAR_JS = r"""
const root = document.querySelector(".app-sessions"); if (!root) return "";
const failure = root.querySelector("[data-sessions-error]"); const status = root.querySelector("[data-sessions-status]");
if (failure && !failure.hidden && failure.textContent.trim()) return "E:" + failure.textContent.trim();
const said = status ? status.textContent.trim() : "";
return said && !said.endsWith("…") && !said.endsWith("...") ? "S:" + said : "";
"""
PICKUP_BAR_JS = r"""
const root = document.querySelector(".app-pickup"); if (!root) return "";
const failure = root.querySelector("[data-pickup-error]"); const status = root.querySelector("[data-pickup-status]");
const fields = [...root.querySelectorAll("[data-pickup-field-error]")].filter((e) => !e.hidden && e.textContent.trim())
  .map((e) => e.dataset.pickupFieldError + ": " + e.textContent.trim());
const said = status ? status.textContent.trim() : "";
if (failure && !failure.hidden && failure.textContent.trim()) return "E:" + failure.textContent.trim() + (fields.length ? " [" + fields.join("; ") + "]" : "");
if (fields.length) return "E:" + said + " [" + fields.join("; ") + "]";
return said && !said.endsWith("…") && !said.endsWith("...") ? "S:" + said : "";
"""


class Ctx:
    def __init__(self, report, facts, driver, chrome):
        self.report, self.facts, self.driver, self.chrome = report, facts, driver, chrome
        self.mail, self.browsers, self.ids = Mail(facts["mail"]), {}, {}
        self.done = set()   # what earlier journeys left behind, for the ones that build on it

    def phone(self, name):
        if name not in self.browsers:
            self.browsers[name] = Browser(self.driver, name, self.chrome)
        return self.browsers[name]

    def screen(self, name, width, height=800):
        """A browser of another width, for the public pages: a wide screen, a tablet held sideways."""
        if name not in self.browsers:
            self.browsers[name] = Browser(self.driver, name, self.chrome, width=width, height=height)
        return self.browsers[name]

    def sql(self, text):
        return psql(self.facts["db"], text)


def act(c, b, press, expect=None, timeout=25):
    """Do something on a session screen and read what the screen says about it."""
    before = b.js(BAR_JS)
    if before:
        # A tap takes a message away; the next one is then certainly new.
        try:
            b.click(".app-sessions [data-sessions-error]:not([hidden])" if before.startswith("E:") else ".app-sessions [data-sessions-status]", timeout=3)
            b.wait("return !(() => {" + BAR_JS + "})()", 4, "the message to go away after a tap")
            before = ""
        except DriverError:
            c.report.problem("tapping the message did not take it away")
    press()
    answer = b.wait("const now = (() => {" + BAR_JS + "})(); return now && now !== arguments[0] ? now : '';", timeout,
                    "the screen to say what happened", args=(before,))
    fine, text = answer.startswith("S:"), answer[2:]
    c.report.note(("the screen says: " if fine else "the screen refuses: ") + text)
    if expect is not None and (not fine or expect not in text):
        raise AssertionError(f"expected the screen to say “{expect}”; it {'said' if fine else 'refused with'}: {text}")
    return fine, text


def pickup_wait(c, b, expected, timeout=30):
    answer = b.wait("const now = (() => {" + PICKUP_BAR_JS + "})(); return now && (now.startsWith('E:') || now.includes(arguments[0])) ? now : '';",
                    timeout, f"the screen to say “{expected}”", args=(expected,))
    if answer.startswith("E:"):
        raise AssertionError("the screen refuses: " + answer[2:])
    c.report.note("the screen says: " + answer[2:])


def admin_places(b, there=True, label="what only an admin is offered"):
    """Wait until this browser shows, or no longer shows, what only an admin is offered: the admin
    entries of the menu, or, where the menu is short, its Manage entry and the admin places on
    the Manage page."""
    if FEATURES["manage_one"]:
        entry = "document.querySelector('#app-nav a[href=\"#/manage\"]')"
        if not there:
            b.wait(f"return !{entry}", 25, label)
            return
        b.wait(f"return Boolean({entry})", 25, label + ": the menu's Manage entry")
        if not b.exists("[data-manage-links]"):
            b.click('#app-nav a[href="#/manage"]')
        b.wait("return Boolean(document.querySelector('[data-manage-links] a[href=\"#/admin/fees\"]'))", 25, label + ": the links to the admin pages on Manage")
    elif FEATURES["manage_menu"]:
        entry = "document.querySelector('#app-nav a[href=\"#/manage\"]')"
        if not there:
            b.wait(f"return !{entry}", 25, label)
            return
        b.wait(f"return Boolean({entry})", 25, label + ": the menu's Manage entry")
        if not b.exists("[data-manage]"):
            b.click('#app-nav a[href="#/manage"]')
            b.wait("return Boolean(document.querySelector('[data-manage]'))", 20, "the Manage page")
        b.wait("return Boolean(document.querySelector('[data-manage] a[href=\"#/admin/fees\"]'))", 25, label + ": the admin places on the Manage page")
    else:
        found = "Boolean(document.querySelector('#app-nav a[href=\"#/admin/fees\"]'))"
        b.wait("return " + (found if there else "!" + found), 25, label)


TEAM_PRESS = re.compile(r'^(?:\[data-player-line\] )?\[data-session-action="join_team"\]\[data-team-id="([0-9a-f-]+)"\]$'
                        r'|^\[data-session-wait="([0-9a-f-]+)"\]$|^\[data-name-team="([0-9a-f-]+)"\]$|^\[data-name-wait="([0-9a-f-]+)"\]$')


def team_row(selector):
    """Where a session's page has one button, the teams are rows to choose from: the row a press on a team stands for
    (on a player's own line, or in the form for a typed name), or None for any other press."""
    if not FEATURES["session_bar"] or not isinstance(selector, str):
        return None
    found = TEAM_PRESS.match(selector)
    if not found:
        return None
    joined, waited, named, name_waited = found.groups()
    scope = "[data-player-line]" if (joined or waited) else "[data-session-name-form]"
    kind = '[data-session-choice="wait"]' if (waited or name_waited) else ""
    return f'{scope} label.app-sessions-choice:has(input{kind}[value="{joined or waited or named or name_waited}"])'


def offers_js(scope):
    """What a form or a player's lines offer, as a list of words. Where the teams are rows, each row is given by what the
    one button says once that row is chosen, in the page's language; then the buttons other than that one."""
    if not FEATURES["session_bar"]:
        return f"[...document.querySelectorAll('{scope} button')].map((x) => x.textContent.trim())"
    return ("((say) => [...document.querySelectorAll('" + scope + " input[data-session-choice]')].map((row) => say(row.dataset.sessionChoiceSays))"
            ".concat([...document.querySelectorAll('" + scope + " button')].filter((x) => !x.hasAttribute('data-session-confirm')).map((x) => x.textContent.trim())))"
            "((text) => (window.CalBlueLang && typeof window.CalBlueLang.t === 'function' ? window.CalBlueLang.t(text) : text))")


def spot_label(team, zh=False):
    if FEATURES["player_choices"]:
        return ("确认报名 · " if zh else "Confirm spot: ") + team
    return ("加入 " if zh else "Join ") + team


def queue_label(team, zh=False):
    if FEATURES["player_choices"]:
        return ("确认候补 · " if zh else "Confirm waitlist: ") + team
    return f"加入 {team} 的候补" if zh else f"Wait for {team}"


def player_list(r, phone, *, filter_pickup=False):
    """Observe real calendar cards. Only exercise filters/paging when those controls apply."""
    if not FEATURES["player_list"]:
        return
    phone.js("window.__e2eStable = null")
    phone.wait(LIST_SETTLED_JS, 25, "the calendar to settle")
    read = r"""
const q = s => document.querySelector(s), visible = e => !!e?.getClientRects().length;
const rows = [...document.querySelectorAll('[data-session-row]')];
const pager = (way) => visible(q(`[data-sessions-action="${way}"]`));
return { ids: rows.map(row => row.dataset.sessionRow),
  types: rows.map(row => row.querySelector('.app-sessions-type').textContent.trim()),
  days: rows.every(row => {
    const day = row.querySelector('.app-sessions-tile'), time = row.querySelector('.app-sessions-top time');
    return visible(day) && day.dateTime === time.dateTime && !!day.querySelector('.app-sessions-day')?.textContent.trim()
      && /^\d{1,2}$/.test(day.querySelector('b').textContent) && /^\d{2}:\d{2} \S+/.test(time.textContent.trim());
  }), reload: visible(q('.app-sessions-heading [data-sessions-action="reload"]')),
  filters: [...document.querySelectorAll('[data-sessions-type]')].filter(visible).map(e => e.dataset.sessionsType),
  scope: q('[data-sessions-filter] p')?.textContent.trim(),
  earlier: pager('previous'), later: pager('next'), nav: visible(q('.app-sessions-index nav')) };
"""
    first = phone.js(read)
    r.check(first["days"] and first["reload"], "each card needs a date, 24-hour time with zone, and Refresh above the list")
    r.check(not first["earlier"] and first["nav"] == first["later"], "dead pagination on the first page")
    r.check(bool(first["filters"]) == (len(set(first["types"])) > 1), "a type filter is useful only on a mixed page")
    if first["later"]:
        if first["filters"]:
            r.check(first.get("scope") in ("Filters apply to this page only.", "仅筛选本页活动。"), "a paginated filter does not state its scope")
        phone.js("window.__e2eStable = null")
        phone.click('[data-sessions-action="next"]')
        phone.wait(LIST_SETTLED_JS, 25, "later sessions")
        later = phone.js(read)
        r.check(later["earlier"] and later["days"] and not set(first["ids"]).intersection(later["ids"]), "Later did not advance a page")
        phone.js("window.__e2eStable = null")
        phone.click('[data-sessions-action="previous"]')
        phone.wait(LIST_SETTLED_JS, 25, "the earlier page again")
        r.check(phone.js(read)["ids"] == first["ids"], "Earlier did not restore the same sessions in order")
    if filter_pickup:
        r.check(first["filters"] == ["", "pickup", "training", "friendly"], "All/Pickup/Training/Game are missing from the three-session list")
        phone.click('[data-sessions-type="pickup"]')
        selected = phone.js(read)
        r.check(selected["types"] == ["Pickup"] and phone.exists('[data-sessions-type="pickup"][aria-pressed="true"]'),
                "the pickup filter must leave just Thursday pickup, and stay selected")
        phone.shot(r.out / "player-04-pickup-filter.png")
        phone.click('[data-sessions-type=""]')
        r.check(phone.js(read)["ids"] == first["ids"], "All did not restore the original list")
        phone.js("window.__e2eStable = null")
        phone.click('[data-sessions-action="reload"]')
        phone.wait(LIST_SETTLED_JS, 25, "Refresh to finish")
        r.check(phone.js(read)["ids"] == first["ids"], "Refresh changes the invented calendar")


def player_facts(r, phone, zh=False):
    """Only the member page changes to a 24-hour clock. The shared text and poster have their own checks."""
    if not FEATURES["player_layout"]:
        return
    actual = phone.js(r"""
const q = s => document.querySelector(s), text = s => q(s)?.textContent.trim();
const rows = [...document.querySelectorAll('[data-session-fact-row], .app-sessions-head .app-sessions-notes')];
return { day: text('[data-session-when]'), gather: text('[data-session-gather]'), start: text('[data-session-start]'),
  end: text('[data-session-end]'), kick: text('[data-session-fact="start"] dt'),
  marks: rows.every(e => {
    const mark = e.querySelector('svg.app-sessions-icon[aria-hidden="true"]');
    return mark && mark.getBoundingClientRect().width === 18 && mark.querySelector('path');
  }), map: q('[data-session-map]')?.getAttribute('href') || '',
  share: !!q('[data-session-bar] [data-share-action="toggle"]'),
  jumps: [...document.querySelectorAll('[data-session-jump]')].every(button => {
    const target = document.getElementById(button.getAttribute('aria-controls'));
    return button.tagName === 'BUTTON' && !button.closest('[aria-hidden="true"]') && button.getBoundingClientRect().height >= 44
      && target?.dataset.sessionTeam === button.dataset.sessionJump && target.getAttribute('tabindex') === '-1';
  }) };
""")
    r.check(actual["marks"] and actual["jumps"], "a fact needs a decorative line icon or a count has no accessible team destination")
    r.check(actual["day"] and actual["kick"] == ("开球" if zh else "Kick-off") and actual["gather"] == "19:40"
            and re.fullmatch(r"19:55 (?:P[SD]T|GMT-[78])", actual["start"] or "") and actual["end"] == "21:30",
            "the venue day, arrival, kick-off or end differs from the invented session: " + str(actual))
    if FEATURES["share"]:
        r.check(actual["share"], "Share is not in the bottom bar")


def player_choice(r, phone, scope, team_id, label, *, queued=None, shot=None):
    """Tap a real radio label without submitting. Check the live explanation and the actual button, not just the dataset."""
    selector = f'{scope} label.app-sessions-choice:has(input[value="{team_id}"])'
    phone.click(selector)
    picked = phone.wait(r"""
const row = document.querySelector(arguments[0]), radio = row?.querySelector('input');
const group = row?.closest('[data-player-line], [data-session-name-form]');
const confirm = group?.querySelector('[data-session-confirm]'), note = group?.querySelector('[data-session-choice-note]');
const sheet = row?.closest('[data-session-sheet]');
if (!radio?.checked || !confirm || confirm.disabled || confirm.textContent.trim() !== arguments[1] || !sheet || sheet.hidden) return null;
return { kind: radio.dataset.sessionChoice, team: confirm.dataset.nameTeam || confirm.dataset.teamId,
  wait: confirm.dataset.nameWait || confirm.dataset.sessionWait || '',
  count: row.querySelector('[data-session-queue-count]')?.textContent.trim() || '',
  note: note?.textContent.trim(), live: note?.getAttribute('role'), width: sheet.scrollWidth - sheet.clientWidth };
""", 10, f"the selected row to enable {label} without submitting", args=(selector, label))
    waits = queued is not None
    r.check(picked["kind"] == ("wait" if waits else "join") and picked["team"] == team_id
            and picked["wait"] == (team_id if waits else "") and picked["width"] <= 1,
            "wrong choice, team, queue or sheet width: " + str(picked))
    zh = label.startswith("确认")
    explanation = (("这是候补，不占正选名额。" if zh else "Waitlist only. You do not have a spot yet.") if waits
                   else ("当前有空位" if zh else "A spot is available."))
    r.check(picked["live"] == "status" and (picked.get("note") or "").startswith(explanation), "wrong live explanation: " + str(picked))
    if waits:
        r.check(picked["count"] == (f"{queued} 人候补" if zh else f"{queued} waiting"), "wrong wait count: " + str(picked))
    if shot:
        phone.js("document.querySelector(arguments[0]).closest('[data-player-line], [data-session-name-form]')"
                 ".querySelector('[data-session-confirm]').scrollIntoView({block:'nearest', behavior:'instant'})", selector)
        phone.shot(r.out / shot)


def player_faces(r, phone, team_id):
    """Follow the count into the invented roster and open a name, without changing routes or joining."""
    before = phone.url()
    phone.click(f'[data-session-jump="{team_id}"]')
    focused = phone.js("const h = document.activeElement; return h.dataset.sessionTeam === arguments[0]"
                       " && h.getBoundingClientRect().top >= 0 && h.getBoundingClientRect().bottom < document.querySelector('[data-session-bar]').getBoundingClientRect().top", team_id)
    r.check(focused and phone.url() == before, "the team count must scroll and focus its heading without changing the hash")
    target = f'[data-session-team-card="{team_id}"] [data-session-face]'
    phone.click(target)
    opened = phone.js("const face = document.querySelector(arguments[0]), label = face.querySelector('.app-sessions-face-name');"
                      " return face.getAttribute('aria-expanded') === 'true' && label.scrollHeight <= label.clientHeight + 1"
                      " && getComputedStyle(label).maxHeight === 'none' && !document.querySelector('[data-session-sheet]:not([hidden])')", target)
    r.check(opened, "a tap on a face should expand its name in place, not open sign-up")
    phone.click(target)
    r.check(phone.js("return document.querySelector(arguments[0]).getAttribute('aria-expanded') === 'false'", target),
            "a second tap should collapse the name")
    palette = phone.js(r"""
const circles = [...document.querySelectorAll('.app-sessions-faces .app-avatar')].filter(e => !e.querySelector('img'));
const shades = circles.map(e => getComputedStyle(e).backgroundColor);
const ratio = color => {
  const [r,g,b] = color.match(/\d+/g).slice(0,3).map(n => n / 255).map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4);
  return 1.05 / (.05 + .2126 * r + .7152 * g + .0722 * b);
};
return { count: circles.length, colors: [...new Set(shades)], minimum: Math.min(...shades.map(ratio)),
  white: circles.every(e => e.dataset.initials && getComputedStyle(e, '::before').color === 'rgb(255, 255, 255)') };
""")
    r.note("invented roster, default avatars: " + json.dumps(palette))
    r.check(palette["count"] >= 11 and len(palette["colors"]) >= 4 and palette["white"] and palette["minimum"] >= 4.5,
            "the initials should be white, readable and on varied colours, not a single team shade")
    phone.js("document.querySelector('#session-people-title').scrollIntoView({block:'start',behavior:'instant'})")
    scroll_settled(phone)
    phone.shot(r.out / "player-05-colour-avatars-zh.png")


def sheet_for(phone, selector=None):
    """Before a picture: the sign-up's sheet is opened when what the picture is of stands in it, and put away when not."""
    if not FEATURES["session_bar"]:
        return
    where = phone.js("const s = document.querySelector('[data-session-sheet]'); if (!s) return '';"
                     " const e = arguments[0] ? document.querySelector(arguments[0]) : null;"
                     " return e && s.contains(e) ? (s.hidden ? 'closed' : '') : (s.hidden ? '' : 'open');", selector)
    if where:
        phone.click("[data-session-sheet-open]" if where == "closed" else "[data-session-sheet-close]")
        phone.wait("const s = document.querySelector('[data-session-sheet]'); return Boolean(s) && s.hidden === arguments[0]", 10, "the sign-up's sheet", args=(where != "closed",))
        time.sleep(0.9)   # the mark a tap leaves on the screen fades before the picture is taken


def clear_bar(c, b):
    """Tap a message bar away, as a person does before reaching for something that lies under it."""
    shown = b.js(BAR_JS)
    if not shown:
        return
    try:
        b.click(".app-sessions [data-sessions-error]:not([hidden])" if shown.startswith("E:") else ".app-sessions [data-sessions-status]", timeout=3)
        b.wait("return !(() => {" + BAR_JS + "})()", 4, "the message to go away after a tap")
    except DriverError:
        c.report.problem("tapping the message did not take it away")


def refresh_access(c, b):
    """Press Refresh my access. Where the top of the page is one row, the button is at the foot of the page."""
    clear_bar(c, b)
    b.click("[data-refresh-access]")


LIST_DRAWN_JS = r"""
const list = document.querySelector('[data-sessions-list]');
if (!list || list.getAttribute('aria-busy') !== 'false') return false;
if (!list.hasAttribute('data-e2e-old')) return true;
// The list that was on the page before the tap is still there. If nothing replaces it, the tap led
// to the page that was already open.
window.__e2eOldSince = window.__e2eOldSince || Date.now();
return Date.now() - window.__e2eOldSince > 1500;
"""


# The list is settled when the same list, with the same number of rows, has been on the page for a
# moment. Right after signing in the app draws the list by itself, and a tap on the menu draws it
# again: what is read must not be the first of the two, which is taken away under the reader.
LIST_SETTLED_JS = r"""
const list = document.querySelector('[data-sessions-list]');
if (!list || list.getAttribute('aria-busy') !== 'false') { window.__e2eStable = null; return false; }
const rows = list.querySelectorAll('[data-session-row]').length;
const seen = window.__e2eStable;
if (!seen || seen.list !== list || seen.rows !== rows) { window.__e2eStable = { list, rows, since: Date.now() }; return false; }
return Date.now() - seen.since > 600;
"""


def nav(c, b, href):
    """Go somewhere through the menu, as a person does. Where the app opens on the list of sessions,
    a list may be on the page before the tap: what is read afterwards must be the list this tap drew."""
    to_list = FEATURES["slim_top"] and href in ("#/sessions", "#/")
    if to_list:
        b.js("window.__e2eOldSince = 0; const list = document.querySelector('[data-sessions-list]'); if (list) list.setAttribute('data-e2e-old', '1')")
    press_nav(c, b, href)
    if to_list:
        b.wait(LIST_DRAWN_JS, 30, "the list of sessions, drawn after the tap")
        b.js("window.__e2eStable = null")
        b.wait(LIST_SETTLED_JS, 30, "the list of sessions to stay as it is")


def press_nav(c, b, href):
    """Where the menu is short, what an organiser or an admin opens is one tap further: on the Manage page."""
    if b.exists(f'#app-nav a[href="{href}"]'):
        b.click(f'#app-nav a[href="{href}"]')
    elif FEATURES["slim_top"] and href in ("#/sessions", "#/"):
        # A visitor has one page and so no menu: the club's name leads to the list.
        b.click("#app-header .app-brand")
    elif FEATURES["manage_one"]:
        # Manage opens on the sessions themselves, and an admin has the other admin pages as links
        # there. What this version links to from nowhere is opened by its address, as a bookmark is.
        linked = ("#/admin/attendance", "#/admin/fees", "#/admin/admins")
        if href in ("#/manage", "#/manage/pickup") or href in linked:
            if b.exists('#app-nav a[href="#/manage"]'):
                b.click('#app-nav a[href="#/manage"]')
            else:
                b.js("location.hash = '#/manage'")
            b.wait("return Boolean(document.querySelector('.app-pickup-sessions'))", 20, "Manage sessions")
            if href in linked:
                if FEATURES["desk_groups"]:
                    # These links now follow the cards. Wait for their final position before tapping.
                    desk_ready(b)
                    b.wait("return document.querySelector('[data-manage-links]')?.getBoundingClientRect().top"
                           " >= document.querySelector('.app-pickup-listing').getBoundingClientRect().bottom - 1",
                           10, "the admin links below the session list")
                b.click(f'[data-manage-links] a[href="{href}"]')
        else:
            c.report.note(f"{href} is linked from nowhere in this version; it was opened by its address")
            b.js("location.hash = arguments[0]", href)
    elif FEATURES["manage_menu"]:
        # An admin has Manage in the menu. Anyone else who is signed in finds it on the home page,
        # or, where the app has no home page, opens it by its address.
        if b.exists('#app-nav a[href="#/manage"]'):
            b.click('#app-nav a[href="#/manage"]')
        elif FEATURES["slim_top"]:
            b.js("location.hash = '#/manage'")
        else:
            b.click('#app-nav a[href="#/"]')
            b.find('.app-home-links a[href="#/manage"]')
            b.click('.app-home-links a[href="#/manage"]')
        b.wait("return Boolean(document.querySelector('[data-manage]'))", 20, "the Manage page")
        if b.exists(f'[data-manage] a[href="{href}"]'):
            b.click(f'[data-manage] a[href="{href}"]')
        else:
            c.report.problem(f"neither the menu nor the Manage page has a link to {href}; the address was typed instead")
            b.get(APP + href)
    else:
        c.report.problem(f"the menu has no link to {href}; the address was typed instead")
        b.get(APP + href)


def warm_up(c):
    """Ask for emails for a throwaway address until one arrives with the template that carries the code."""
    headers = {"apikey": c.facts["key"], "Authorization": f"Bearer {c.facts['key']}"}
    for attempt in range(1, 9):
        status, body = fetch(c.facts["api"] + "/auth/v1/otp", "POST", {"email": "warm-up@example.com", "create_user": True}, headers)
        if status != 200:
            print(f"warm-up: the Auth service answered {status}: {body[:200]}")
            time.sleep(2)
            continue
        message = c.mail.newest("warm-up@example.com")
        print(f"warm-up: email {attempt} has the subject “{message['subject']}”, code: {'yes' if mail_code(message) else 'no'}"
              + (f" ({len(mail_code(message))} digits)" if mail_code(message) else ""))
        if mail_code(message):
            return
        time.sleep(2)
    print("warm-up: the Auth service never sent the template with the code")


def sign_in_ready(b):
    """The sign-in page is drawn: a tap on "Sign in" elsewhere takes a moment to get here."""
    b.find('.app-sign-in input[type="email"]')


def two_tabs(b):
    """Whether this page is the one with two tabs, Sign in and Register: passwords, new accounts and the
    emails' code all on. A copy of the site with passwords off shows the older page, on the same tree."""
    return b.exists("[data-sign-in-by-code]")


def way(b, name):
    """With tabs the sign-in page shows one way to sign in at a time: open the tab of the form about to be used.
    On a tree without tabs, or on a page with one way only, there is nothing to open.
    On the page with two tabs a password is typed on Sign in, a new account is made on Register, and the
    email's code is asked for and typed in the part folded under the password form."""
    sign_in_ready(b)
    if two_tabs(b):
        tab = "register" if name == "register" else "signin"
        b.js("const t = document.querySelector('[data-sign-in-tab=\"" + tab + "\"]');"
             " if (t && t.getAttribute('aria-selected') !== 'true') t.click(); return true;")
        if name in ("link", "code"):
            if b.exists("[data-sign-in-by-code]:not([open])"):
                b.click("[data-sign-in-by-code] > summary")
            b.wait("return document.querySelector('[data-sign-in-by-code]').open === true", 5, "the part that signs in with a code by email")
        return
    b.js("const t = document.querySelector('[data-sign-in-tab=\"" + name + "\"]');"
         " if (t && t.getAttribute('aria-selected') !== 'true') t.click(); return true;")


def request_email(c, b, email):
    way(b, "link")
    if two_tabs(b):
        # No form asks for a link alone: the email is asked for where its code is typed.
        field, button, said = "#app-sign-in-code-email", ".app-sign-in-code-send", ".app-sign-in-code-send-"
    else:
        field, button, said = "#app-sign-in-email", ".app-sign-in-submit", ".app-sign-in-"
    b.type(field, email)
    b.click(button)
    answer = b.wait(f"const e = document.querySelector('{said}error'); const s = document.querySelector('{said}status');"
                    " if (e && !e.hidden && e.textContent.trim()) return 'E:' + e.textContent.trim();"
                    " return s && s.textContent.includes('arrive shortly') ? 'S:' + s.textContent.trim() : '';", 25, "the sign-in request to be answered")
    if answer.startswith("E:"):
        raise AssertionError("the sign-in page refuses: " + answer[2:])
    message = c.mail.newest(email)
    link = mail_link(message)
    c.report.note(f"email “{message['subject']}” arrived; code: {'yes' if mail_code(message) else 'NO'}; link: " + masked(link))
    said, noted = mail_where(message), c.ids.setdefault("mail-where", [])
    if said and message["subject"] not in noted:
        noted.append(message["subject"])
        c.report.note("where the code goes, as that email says it: " + said)
        if two_tabs(b) and ("tab" in said or "一栏" in said):
            c.report.problem("the email names a tab that the sign-in page with two tabs does not have")
    return message


def signed_in(b, timeout=25):
    return b.wait("const u = document.querySelector('.app-user'); return u ? u.textContent.trim() : '';", timeout, "the page to show who is signed in")


def type_code(c, b, email, code):
    way(b, "code")
    filled = b.js("return document.querySelector('#app-sign-in-code-email')?.value")
    if filled != email:
        c.report.note(f"the code form's email field held “{filled}”; typed it")
        b.type("#app-sign-in-code-email", email)
    b.type("#app-sign-in-code", code)
    b.click(".app-sign-in-code-submit")
    return b.wait("const e = document.querySelector('.app-sign-in-code-error'); const u = document.querySelector('.app-user');"
                  " if (u) return 'IN:' + u.textContent.trim(); return e && !e.hidden && e.textContent.trim() ? 'E:' + e.textContent.trim() : '';",
                  25, "the code to be checked")


def asks_five(b):
    """Whether the open identity form asks for the five things every registered player is asked for."""
    return b.exists('#identity-phone[aria-required="true"]')


def set_birth_date(b, value):
    b.js("const f = document.querySelector('#identity-date_of_birth'); f.value = arguments[0];"
         " f.dispatchEvent(new Event('input', { bubbles: true })); f.dispatchEvent(new Event('change', { bubbles: true }));", value)


def fill_rest(b, birth, phone, number):
    """In an open form that asks for the five: the date of birth, the phone number and the shirt number,
    where they are empty. Says how many of them it gave (none where the form does not ask)."""
    if not asks_five(b):
        return 0
    given = 0
    if not b.js("return document.querySelector('#identity-date_of_birth').value"):
        set_birth_date(b, birth)
        given += 1
    if not b.js("return document.querySelector('#identity-phone').value"):
        b.type("#identity-phone", phone)
        given += 1
    if not b.js("return document.querySelector('#identity-preferred_number').value"):
        b.type("#identity-preferred_number", str(number))
        given += 1
    return given


MISSING_JS = ("const b = document.querySelector('[data-identity-missing]');"
              " return b && !b.hidden ? [...b.querySelectorAll('li')].map((i) => i.textContent.trim()) : []")
# Invented dates of birth, phone numbers (555-01xx is kept for fiction) and shirt numbers.
FIVE = {"Olive Organiser": ("1988-02-03", "+1 (650) 555-0101", 8), "Mason Member": ("1991-06-07", "+1 (650) 555-0102", 14)}


PROFILE_ASKED_JS = "return Boolean(document.querySelector('[data-session-profile-needed]'))"
PROFILE_BACK_JS = "return Boolean(document.querySelector('[data-identity-back]'))"


def profile_asked(b):
    """What a session's page says in the place of the sign-up button, where it asks for a finished profile."""
    b.wait(PROFILE_ASKED_JS, 20, "the page to ask for a player profile")
    return b.js("return [...document.querySelectorAll('[data-session-profile-needed] p, [data-session-profile-needed] li')]"
                ".map((e) => e.textContent.replace(/\\s+/g, ' ').trim()).join(' | ')")


def back_to_sign_up(c, b, title):
    """On My identity, once nothing is missing: note the way back, and take it to the session's page."""
    b.wait(PROFILE_BACK_JS, 30, "the way back to the sign-up")
    back = b.js("return document.querySelector('[data-identity-back]').getAttribute('href')")
    c.report.note("My identity says: " + re.sub(r"\s+", " ", b.text("[data-identity-done]") or "") + " · it leads to " + back)
    c.report.check(back == f"#/sessions/{c.ids[title]}", "the way back does not lead to the session the person came from")
    b.click("[data-identity-back]")
    b.wait("return document.querySelector('#session-title')?.textContent.trim() === arguments[0]", 20, "the session's page again", args=(title,))
    b.wait("return !(document.querySelector('[data-session-body]')?.getAttribute('aria-busy') === 'true')", 20, "the session to load")


def create_identity(c, b, name, there=False):
    """`there`: My identity is open already, with its address as it is (a sign-up sent the person here)."""
    if not there:
        nav(c, b, "#/identity")
    b.click('[data-identity-action="create-self"]')
    b.type("#identity-display_name", name)
    if asks_five(b):
        # This copy of the site asks every registered player for five things: the other four.
        choose_picture(c, b)
        fill_rest(b, *FIVE[name])
        c.report.note("the form asks for five things; a picture, a date of birth, a phone number and a shirt number were given with the name")
    b.click('[data-identity-action="save"]')
    said = b.wait("const s = document.querySelector('[data-identity-status]'); const t = s ? s.textContent.trim() : '';"
                  " return t && !t.endsWith('...') && !t.endsWith('…') ? t : '';", 25, "the identity to be saved")
    c.report.note("the screen says: " + said)
    if "was created" not in said:
        raise AssertionError("the identity was not created: " + said)


def local(day_offset, hour, minute):
    day = datetime.date.today() + datetime.timedelta(days=day_offset)
    return f"{day.isoformat()}T{hour:02d}:{minute:02d}"


def create_session(c, b, kind, title, day_offset, teams=(), field="Fair Oaks Park Field 2", kit=None, notes=None, opponent=None, address=None):
    b.click('[data-pickup-action="new"]')
    b.find("[data-pickup-form]")
    b.select('[data-pickup-form] [name="game_type"]', kind)
    if FEATURES["short_form"]:
        # The form starts with five fields. When to be there, the end and the kit are under "More options".
        shown = b.js("return [...document.querySelectorAll('[data-pickup-form] input[name], [data-pickup-form] select[name], [data-pickup-form] textarea[name]')]"
                     ".filter((e) => !e.closest('details:not([open])')).map((e) => e.name)")
        if not c.ids.get("form-noted"):
            c.ids["form-noted"] = "yes"
            c.report.note("a new session's form shows: " + ", ".join(shown) + "; the rest is under “More options”")
            first = ["game_type", "title", "field_label"] + (["gather_time"] if FEATURES["gather_first"] else []) + ["start_time", "capacity"]
            c.report.check(shown == first, "a new session's form does not start with its first fields (" + ", ".join(first) + ")")
            closed = b.js("return Math.round(document.querySelector('[data-pickup-editor]').getBoundingClientRect().height)")
            b.shot(c.report.out / "form-new-page.png", True)       # the form of a new session, as it opens
            b.click("[data-pickup-options] > summary")
            b.wait("return document.querySelector('[data-pickup-options]').open === true", 5, "More options to open")
            opened = b.js("return Math.round(document.querySelector('[data-pickup-editor]').getBoundingClientRect().height)")
            c.report.note(f"the form is {closed} px tall as it opens, and {opened} px with “More options” open (the screen is {b.js('return window.innerHeight')} px high)")
        if not b.js("return document.querySelector('[data-pickup-options]').open"):
            b.click("[data-pickup-options] > summary")
            b.wait("return document.querySelector('[data-pickup-options]').open === true", 5, "More options to open")
    elif not c.ids.get("form-noted"):
        c.ids["form-noted"] = "yes"
        b.shot(c.report.out / "form-new-page.png", True)           # the form of a new session, as it opens
        c.report.note("a new session's form is " + str(b.js("return Math.round(document.querySelector('[data-pickup-editor]').getBoundingClientRect().height)"))
                      + f" px tall (the screen is {b.js('return window.innerHeight')} px high)")
    if b.js("return document.querySelector('[data-pickup-form] [name=\"timezone\"]').value") != ZONE:
        b.type('[data-pickup-form] [name="timezone"]', ZONE)
    form = "[data-pickup-form] "
    b.type(form + '[name="title"]', title)
    b.type(form + '[name="field_label"]', field)
    b.set_value(form + '[name="gather_time"]', local(day_offset, 19, 40))
    b.set_value(form + '[name="start_time"]', local(day_offset, 19, 55))
    b.set_value(form + '[name="end_time"]', local(day_offset, 21, 30))
    # A team is (name, limit), or (name, limit, True) for another club's team.
    for name, limit, *whose in teams:
        b.click('[data-pickup-action="team-add"]')
        row_name = b.js("return [...document.querySelectorAll('[data-team-name]')].pop()")
        row_limit = b.js("return [...document.querySelectorAll('[data-team-capacity]')].pop()")
        b.type(row_name, name)
        b.type(row_limit, str(limit))
        if whose and whose[0]:
            b.click(b.js("return [...document.querySelectorAll('[data-team-outside]')].pop()"))
    if any(len(team) > 2 and team[2] for team in teams):
        c.report.note("the teams in the form: " + b.js(
            "return [...document.querySelectorAll('[data-pickup-team]')].map((row) => row.querySelector('[data-team-name]').value + ' ' + row.querySelector('[data-team-capacity]').value"
            " + (row.querySelector('[data-team-outside]').checked ? ', ticked “' + row.querySelector('[data-team-outside]').closest('label').textContent.trim() + '”' : '')).join(' | ')"))
        c.report.note("under the teams the form says: " + (b.text("[data-pickup-teams-outside-help]") or ""))
        b.js("document.querySelector('[data-pickup-teams]').scrollIntoView({ block: 'center', behavior: 'instant' })")
        b.shot(c.report.out / "outside-form.png")
    if kit:
        b.type(form + '[name="kit_color"]', kit)
    if notes:
        b.type(form + '[name="notes"]', notes)
    # Who the game is against, and an address for this one session: both under "More options".
    if opponent:
        b.type(form + '[name="opponent"]', opponent)
    if address:
        b.type(form + '[name="address"]', address)
    if opponent or address:
        b.shot(c.report.out / "opponent-form.png", True)       # the form with an opponent and an address typed, More options open
    b.click('[data-pickup-form] button[type="submit"]')
    pickup_wait(c, b, "Draft saved")


# A row's button on Manage sessions, by the session's title; by its id too when that is known, because
# next week's draft of a weekly session carries the same title.
ROW_BUTTON_JS = r"""
const rows = [...document.querySelectorAll(".app-pickup-row")].filter((r) => r.querySelector("h3")?.textContent.trim() === arguments[0]);
const wanted = arguments[2] ? `[data-pickup-action="${arguments[1]}"][data-pickup-id="${arguments[2]}"]` : `[data-pickup-action="${arguments[1]}"]`;
for (const row of rows) { const button = row.querySelector(wanted); if (button) return button; }
return null;
"""


def open_roster_fold(b, selector):
    """No synthetic open attribute: the summary and the controls must work on the phone."""
    if not FEATURES["desk_roster"]:
        return
    b.wait("return document.querySelector('[data-checkin-body]')?.getAttribute('aria-busy') === 'false'"
           " && document.querySelector(arguments[0])?.querySelector('summary')?.getClientRects().length", 20,
           f"the roster's {selector} summary", args=(selector,))
    if not b.exists(selector + "[open]"):
        b.click(selector + " > summary")
    b.wait("return document.querySelector(arguments[0])?.open === true", 5, f"{selector} to open", args=(selector,))


def open_player(b, player):
    """On a roster where a player is one line, tap the line: what can be done with the player opens under it."""
    summary = b.js("const d = document.querySelector(`[data-checkin-row=\"${arguments[0]}\"] details[data-checkin-manage]`);"
                   " return d && !d.open ? d.querySelector('summary') : null", player)
    if summary:
        b.click(summary)
        b.wait("return document.querySelector(`[data-checkin-row=\"${arguments[0]}\"] details[data-checkin-manage]`).open === true", 5,
               "the player's line to open", args=(player,))


# The folded parts a button stands in, the outermost first: "Past sessions", and a row's "More".
FOLDED_JS = ("const out = []; for (let d = arguments[0].closest('details'); d; d = d.parentElement ? d.parentElement.closest('details') : null)"
             " { if (!d.open) out.unshift(d.querySelector(':scope > summary')); } return out;")


def scroll_settled(b, timeout=4):
    """Wait until the page has stopped scrolling: the app moves smoothly to what it puts the keyboard in,
    and a picture taken meanwhile shows the page half-way. Returns where the page stands."""
    last, deadline = None, time.time() + timeout
    while time.time() < deadline:
        now = b.js("return Math.round(window.scrollY)")
        if now == last:
            return now
        last = now
        time.sleep(0.3)
    return last


def desk_ready(b):
    """The list and the presets load separately; neither a loading stub nor an error is an empty list."""
    b.wait("return document.querySelector('[data-pickup-list]')?.getAttribute('aria-busy') === 'false'"
           " && !document.querySelector('.app-presets[aria-busy=true]')"
           " && document.querySelector('[data-pickup-action=new]:enabled') !== null", 30, "Manage sessions ready for a tap")


def desk_groups(b, wanted=None):
    """Visit the nonempty groups through the UI, starting at page one. A tap replaces the cards.
    Yield with the requested cards mounted, so a caller can stop here and press one of them."""
    transitions = set()

    def page(direction):
        selector = f'[data-pickup-action="{direction}"]'
        if not b.exists(selector + ':enabled'):
            return False
        before = b.text('[data-pickup-page]')
        if (direction, before) in transitions:
            raise AssertionError(f"Manage sessions cycled at {before} going {direction}")
        transitions.add((direction, before))
        b.click(selector)
        b.wait("return document.querySelector('[data-pickup-list]')?.getAttribute('aria-busy') === 'false'"
               " && document.querySelector('[data-pickup-page]').innerText.trim() !== arguments[0]", 25,
               f"the {direction} management page", args=(before,))
        desk_ready(b)
        return True

    desk_ready(b)
    while page('previous'):
        pass
    while True:
        groups = b.js("return [...document.querySelectorAll('[data-pickup-group]')].map(e => [e.dataset.pickupGroup,"
                      " Number(e.lastElementChild.textContent), e.disabled])")
        if [key for key, _, _ in groups] != ['upcoming', 'drafts', 'past']:
            raise AssertionError(f"missing or unexpected session status filters: {groups}")
        for key, size, disabled in groups:
            if disabled != (size == 0):
                raise AssertionError(f"{key}: {size} sessions, disabled={disabled}")
            if not size or (wanted and wanted != key):
                continue
            selector = f'[data-pickup-group="{key}"]'
            if not b.exists(selector + '[aria-pressed="true"]'):
                b.click(selector)
            b.wait("return document.querySelector(arguments[0])?.getAttribute('aria-pressed') === 'true'"
                   " && document.querySelectorAll('[data-pickup-row]').length === arguments[1]", 10,
                   f"{size} cards under {key}", args=(selector, size))
            yield key
        if not page('next'):
            break


def desk_find(b, group, script, label, *args):
    for _ in desk_groups(b, group):
        found = b.js(script, *args)
        if found:
            return found
    raise AssertionError(f"{label} not found under {group} on any page")


def row_button(b, title, action, key=None, timeout=15, label="", group=None):
    """Find the card by status and id/title, then actually tap the folds containing its button."""
    label = label or f"“{title}” with its {action} button"
    if FEATURES["desk_groups"]:
        group = group or {"publish": "drafts", "delete": "past", "copy": "past"}.get(action, "upcoming")
        button = desk_find(b, group, ROW_BUTTON_JS, label, title, action, key)
        under_more = b.js("return !!arguments[0].closest('[data-pickup-more]')", button)
        if under_more != (action != "publish"):
            raise AssertionError(f"{label}: unexpected position, under More={under_more}")
    else:
        button = b.wait(ROW_BUTTON_JS, timeout, label, args=(title, action, key))
    for summary in b.js(FOLDED_JS, button):
        b.click(summary)
    if FEATURES["desk_groups"]:
        b.wait("return arguments[0].getClientRects().length && !arguments[0].disabled", timeout, label, args=(button,))
    return button


def publish(c, b, title):
    b.click(row_button(b, title, "publish", label=f"“{title}” with a Review publication button"))
    b.click('[data-pickup-transition] button[type="submit"]')
    pickup_wait(c, b, "Game published")


def open_session(c, b, title):
    """From the list, by tapping the session's title."""
    key = b.wait("const row = [...document.querySelectorAll('[data-session-row]')].find((r) => r.querySelector('h3')?.textContent.trim() === arguments[0]);"
                 " return row ? row.dataset.sessionRow : '';", 20, f"“{title}” on the list", args=(title,))
    c.ids[title] = key
    b.click(f'[data-session-row="{key}"] h3 a')
    b.wait("return document.querySelector('#session-title')?.textContent.trim() === arguments[0]", 20, "the session's page", args=(title,))
    b.wait("return !(document.querySelector('[data-session-body]')?.getAttribute('aria-busy') === 'true')", 20, "the session to load")
    return key


def teams_on_page(b):
    return b.js("return Object.fromEntries([...document.querySelectorAll('h3[data-session-team]')].filter((h) => h.dataset.sessionTeam)"
                ".map((h) => [h.textContent.replace(/\\s*\\(.*$/, '').trim(), h.dataset.sessionTeam]))")


def people_on_page(b):
    """{heading: [names]} as the page lists them."""
    return b.js(r"""
const out = {}; let heading = "List";
for (const node of document.querySelectorAll('[aria-labelledby="session-people-title"] h3, [aria-labelledby="session-people-title"] ol')) {
  if (node.tagName === "H3") { heading = node.textContent.trim(); out[heading] = out[heading] || []; }
  else out[heading] = (out[heading] || []).concat([...node.querySelectorAll("li")].map((li) => li.textContent.trim()));
}
return out;""")


def my_lines(b):
    return set(b.js("return [...document.querySelectorAll('[data-player-line]')].map((e) => e.dataset.playerLine)"))


def add_name(c, b, name, team=None, expect=None):
    """Type a name on a session's page and add it: into a team, onto the plain list, or onto the waitlist."""
    before = my_lines(b)
    if b.exists("details[data-session-another]:not([open])"):
        # This phone or account has a name here already: the form for another person is folded away.
        b.click("details[data-session-another] > summary")
    b.type("#session-name", name)
    if team:
        key = teams_on_page(b).get(team)
        if not key:
            raise AssertionError(f"the page shows no team called {team}")
        if not b.exists(f'[data-name-team="{key}"]'):
            raise AssertionError(f"there is no “Join {team}” button for a typed name; buttons: "
                                 + ", ".join(b.js("return " + offers_js('[data-session-name-form]'))))
        act(c, b, lambda: b.click(f'[data-name-team="{key}"]'), expect)
    else:
        act(c, b, lambda: b.click('[data-session-name-form] button[type="submit"]'), expect)
    new = my_lines(b) - before
    if len(new) == 1:
        c.ids[name] = new.pop()
    else:
        c.report.problem(f"after adding {name} this phone shows {len(new)} new lines of its own instead of 1")


# ---------------------------------------------------------------------------------------------
# The journeys.

WHERE_JS = ("const y = (e) => (e ? Math.round(e.getBoundingClientRect().top + window.scrollY) : null);"
            " const count = document.querySelector('[data-session-count]');"
            " const faces = [...document.querySelectorAll('.app-sessions-faces li')];"
            " const tops = faces.map((face) => Math.round(face.getBoundingClientRect().top));"
            " const bar = document.querySelector('[data-session-bar]');"
            " const main = bar ? (bar.querySelector('[data-session-bar-main]') || bar.querySelector('[data-session-sheet-open]')) : null;"
            " return { button: y(bar ? main : document.querySelector('[data-player-line] button, [data-session-name-form] button')),"
            " bar: bar ? [Math.round(bar.getBoundingClientRect().top), Math.round(bar.getBoundingClientRect().bottom), getComputedStyle(bar).position] : null,"
            " barSays: main ? main.innerText.replace(/\\s+/g, ' ').trim() : null,"
            " barDoes: main ? (main.hasAttribute('data-session-sheet-open') ? 'opens the sign-up' : 'signs up at once') : null,"
            " firstFace: y(document.querySelector('.app-sessions-faces li')),"
            " people: y(document.querySelector('#session-people-title')), title: y(document.querySelector('#session-title')), screen: window.innerHeight,"
            " count: y(count), countEnd: count ? Math.round(count.getBoundingClientRect().bottom + window.scrollY) : null,"
            " countSays: count ? [...count.querySelectorAll('[data-session-count-number], [data-session-count-of], [data-session-count-left], [data-session-count-waiting]')]"
            "   .map((e) => e.textContent.replace(/\\s+/g, ' ').trim()).join(' ') : null,"
            " countTeams: count ? [...count.querySelectorAll('[data-session-count-team]')].map((e) => e.textContent.replace(/\\s+/g, ' ').trim()) : [],"
            " said: (document.querySelector('[data-session-places]')?.textContent || '').trim(),"
            " faces: faces.length, firstRow: tops.filter((top) => top === tops[0]).length, wider: document.documentElement.scrollWidth - window.innerWidth }")


FACTS_JS = ("const list = document.querySelector('[data-session-facts]'); if (!list) return null;"
            " const names = [...list.querySelectorAll('dt')], values = [...list.querySelectorAll('dd')];"
            " const box = list.getBoundingClientRect();"
            " const drawn = (name) => getComputedStyle(name).position !== 'absolute';"
            " return { lines: names.map((name, i) => name.textContent.trim() + ': ' + values[i].textContent.replace(/\\s+/g, ' ').trim()),"
            "   height: Math.round(box.height), right: Math.round(box.right), width: window.innerWidth,"
            "   rows: [...list.querySelectorAll('[data-session-fact-row]')].map((row) => row.dataset.sessionFactRow + ' ' + (row.querySelector('svg.app-sessions-icon') ? 'svg' : getComputedStyle(row, '::before').content.replace(/\"/g, ''))"
            "     + ' ' + Math.round(row.getBoundingClientRect().height) + 'px'),"
            "   hidden: names.filter((name) => !drawn(name)).map((name) => name.textContent.trim()),"
            "   oneLineEach: names.every((name, i) => !drawn(name) || Math.abs(name.getBoundingClientRect().bottom - values[i].getBoundingClientRect().bottom) < 6) };")


def facts_note(r, b):
    """Where a session's page lists what there is to know, note the list and check that it is one."""
    if not FEATURES["info_list"]:
        return
    facts = b.js(FACTS_JS)
    if not r.check(facts is not None, "the session's page has no list of what there is to know"):
        return
    player_facts(r, b)
    r.note(f"what the page lists ({facts['height']} px tall): " + " | ".join(facts["lines"]))
    if FEATURES["compact_page"]:
        r.note("in rows, each with its mark: " + "; ".join(facts["rows"]) + "; names that are said and not drawn: " + ", ".join(facts["hidden"]))
        r.check(facts["rows"] and facts["rows"][0].startswith("when ") and all(len(row.split(" ")) == 3 and row.split(" ")[1] not in ("none", "") for row in facts["rows"]),
                "a row of what there is to know has no mark in front of it")
        r.check(len(facts["hidden"]) >= 2, "the rows' first names (when, where) should be said and not drawn")
    r.check(facts["oneLineEach"], "a name of the list and its value are not on one line")
    r.check(facts["right"] <= facts["width"], "the list is wider than the screen")
    r.check(facts["lines"][0].startswith("When: ") and any(line.startswith("Where: ") for line in facts["lines"]),
            "the list does not start with When, or has no Where")


def bar_check(r, where):
    """A session's page with one button: the button is in a bar fixed to the bottom of the screen, and above it the first
    screen has how many have signed up and the start of the names."""
    bar = where["bar"]
    r.note(f"the page's one button says “{where['barSays']}” ({where['barDoes']}) and stands in a bar {bar[0]} to {bar[1]} px down a screen of {where['screen']} px ({bar[2]}); "
           f"the names start {where['people']} px down" + (f", the first face {where['firstFace']} px" if where["firstFace"] else ""))
    r.check(bar[2] == "fixed" and bar[1] == where["screen"] and bar[0] >= where["screen"] - 110, "the page's one button is not in a bar at the bottom of the screen")
    r.check(where["count"] < where["people"] < bar[0], "how many have signed up and the start of the names are not on the first screen, above the bar")
    r.check(not where["firstFace"] or where["firstFace"] + 40 <= bar[0], "the first of the names is not on the first screen")


def where_note(r, b):
    """How far down a session's page its button and its list of names start, before anything is pressed."""
    where = b.js(WHERE_JS)
    r.note(f"on this page the session's name starts {where['title']} px down, the sign-up button {where['button']} px and “Who's coming” "
           f"{where['people']} px; the screen is {where['screen']} px high")
    if FEATURES["compact_page"]:
        r.note(f"how many have signed up stands {where['count']} to {where['countEnd']} px down and says: {where['countSays']}"
               + (" · " + ", ".join(where["countTeams"]) if where["countTeams"] else "") + f"; said to a screen reader: {where['said']}; "
               f"{where['faces']} face(s), {where['firstRow']} in the first row")
        r.check(where["count"] is not None and where["countEnd"] <= where["screen"], "how many have signed up is not on the first screen")
        r.check(where["count"] < (where["button"] or 10 ** 6) and where["count"] < where["people"], "the count should stand above the sign-up and the names")
        # The sentence begins with the number, unless it begins with "Full" (or its Chinese).
        leading = None if where["said"].startswith(("Full", "已满")) else re.match(r"\D{0,3}(\d+)", where["said"])
        r.check(bool(where["said"]) and (leading is None or leading[1] == where["countSays"].split(" ")[0]),
                "the number that is drawn is not the one the sentence says")
        r.check(where["wider"] <= 0, "the page runs past the screen")
    return where


TOP_JS = ("const h = document.querySelector('#app-header').getBoundingClientRect(), n = document.querySelector('#app-nav').getBoundingClientRect();"
          " return { header: Math.round(h.height), menu: Math.round(n.height),"
          " content: Math.round(document.querySelector('#app').getBoundingClientRect().top + window.scrollY) }")
FOOT_JS = "return (document.querySelector('#app-footer')?.innerText || '').replace(/\\s+/g, ' ').trim()"


TOP_ROW_JS = r"""
const q = (s) => document.querySelector(s);
const box = (e) => e.getBoundingClientRect();
const edges = (e) => [Math.round(box(e).left), Math.round(box(e).right)];
const brand = q('.app-brand'), link = q('.app-site-link'), words = q('.app-site-link-words');
const lang = q('#app-header [data-lang-switch]'), signIn = q('#app-header .app-link-primary');
const L = box(link), W = box(words), crest = getComputedStyle(link, '::before');
return { width: window.innerWidth,
  brand: [brand.textContent.replace(/\s+/g, ' ').trim(), brand.getAttribute('href'), ...edges(brand), Math.round(box(brand).height)],
  link: [link.textContent.trim(), link.getAttribute('href'), ...edges(link), Math.round(L.height)],
  wordsShown: W.top < L.top + 22 && W.right <= L.right + 0.5,
  crest: [parseFloat(crest.width), parseFloat(crest.height), (crest.backgroundImage.match(/url\("([^"]+)"\)/) || [])[1] || ''],
  lang: lang ? [lang.textContent.trim(), ...edges(lang)] : null,
  signIn: signIn ? [signIn.textContent.trim(), ...edges(signIn), Math.round(box(signIn).height)] : null,
  row: edges(q('.app-header-inner')), header: Math.round(box(q('#app-header')).height),
  sideways: document.documentElement.scrollWidth - window.innerWidth };
"""


CREST_SERVED = {}   # the crest's address -> what the server answers for it


def top_row(r, b, label, words=None, zh=False):
    """Measure the app's top row: the club's name, the link to the main site (its crest, and its words where there is
    room), the language switch and, for a visitor, Sign in. `words`: whether the words must show (None: not checked)."""
    seen = b.js(TOP_ROW_JS)
    width = seen["width"]
    r.note(f"{label} ({width} px): the club's name “{seen['brand'][0]}” {seen['brand'][2:4]}, the main-site link “{seen['link'][0]}” {seen['link'][2:4]}"
           f" with its words {'shown' if seen['wordsShown'] else 'cut off, the crest alone'}, the language {seen['lang']}, Sign in {seen['signIn']}; the row {seen['row']},"
           f" {seen['header']} px high")
    r.check(seen["brand"][:2] == ["CALBLUE 成员" if zh else "CALBLUE members", "#/"], f"at {width} px the club's name is not as it was: " + str(seen["brand"]))
    r.check(seen["brand"][4] < 40, f"at {width} px the club's name breaks onto two lines ({seen['brand'][4]} px high)")
    r.check(seen["link"][:2] == ["主网站" if zh else "Main site", "../"], f"at {width} px the link to the main site is not there as expected: " + str(seen["link"]))
    r.check(seen["link"][4] == 44 and seen["link"][3] - seen["link"][2] >= 36, f"at {width} px the link is smaller than its crest needs: " + str(seen["link"]))
    address = seen["crest"][2]
    if address and address not in CREST_SERVED:
        try:
            with urllib.request.urlopen(address, timeout=20) as answer:
                CREST_SERVED[address] = f"{answer.status} {answer.headers.get('Content-Type', '')} {len(answer.read())} bytes"
        except Exception as error:  # noqa: BLE001 - whatever goes wrong is what the check reports
            CREST_SERVED[address] = f"not served: {error}"
        r.note(f"the crest is the picture {address}: {CREST_SERVED[address]}")
    r.check(seen["crest"][:2] == [28, 28] and address.endswith("/assets/calblue-crest-180.png") and CREST_SERVED.get(address, "").startswith("200 image/png"),
            f"at {width} px the crest is not drawn whole, or its picture is not served: {seen['crest']} {CREST_SERVED.get(address)}")
    parts = [("the club's name", seen["brand"][2:4]), ("the main-site link", seen["link"][2:4])]
    if seen["lang"]:
        parts.append(("the language switch", seen["lang"][1:3]))
    if seen["signIn"]:
        parts.append(("Sign in", seen["signIn"][1:3]))
        r.check(seen["signIn"][3] <= 44, f"at {width} px Sign in breaks onto two lines")
    for (left_name, left), (right_name, right) in zip(parts, parts[1:]):
        r.check(right[0] >= left[1] - 1, f"at {width} px {right_name} overlaps {left_name}: {left} and {right}")
    r.check(seen["lang"] is not None, f"at {width} px the language switch is not in the row")
    r.check(parts[-1][1][1] <= seen["row"][1] + 1, f"at {width} px {parts[-1][0]} runs {parts[-1][1][1] - seen['row'][1]} px past the row's edge")
    r.check(seen["sideways"] <= 0, f"at {width} px the page slides sideways by {seen['sideways']} px")
    r.check(seen["header"] <= 60, f"at {width} px the top is more than one row ({seen['header']} px)")
    if words is not None:
        r.check(seen["wordsShown"] == words, f"at {width} px the words of the main-site link are {'shown' if seen['wordsShown'] else 'cut off'}")
    return seen


def organiser(c):
    r, b = c.report, c.phone("organiser")

    shipped_on = FEATURES["shipped_on"]

    def first_look():
        # Where the screens ship switched on, the old preview address opens the app as any other: no banner.
        b.get(APP + "?preview=sessions")
        b.wait("return document.querySelector('#app h1')?.textContent.trim()", 30, "the app to open")
        if shipped_on:
            r.check(not b.exists("[data-preview-banner]"), "a preview banner shows although the screens are on for everyone")
        else:
            r.check(b.exists("[data-preview-banner]"), "no preview banner although the address asked for the preview")
        if FEATURES["slim_top"]:
            # The app opens on the list. A visitor has that one page, and so no menu.
            r.check((b.text("#app h1") or "").strip() == "Sessions", "the app does not open on the list of sessions")
            r.check(not b.exists("#app-nav .app-nav-list a"), "a visitor is shown a menu")
            r.check(b.exists('#app-header a[href^="#/sign-in"]') and b.exists("#app-header [data-lang-switch]"),
                    "the top row does not have Sign in and the language switch")
            r.check(b.js(TOP_JS)["content"] <= 110, "the page's content starts more than 110 px down")
            r.check(not b.exists("#app-footer [data-account]"), "a visitor is shown an account at the foot of the page")
        else:
            r.check(b.exists('#app-nav a[href="#/sessions"]'), "the menu has no Sessions link")
        top = b.js(TOP_JS)
        r.note(f"the top of the page: the header is {top['header']} px tall, the menu {top['menu']} px, and the page's own content starts {top['content']} px down")
        r.note("first page heading: " + b.text("#app h1"))
        r.note("menu: " + " · ".join(b.js("return [...document.querySelectorAll('#app-nav .app-nav-list a')].map((a) => a.textContent.trim())")))
    r.step("Open the app" + (" (the screens are on for everyone; the old preview address is used)" if shipped_on else " with the preview address"), b, first_look, full=True)

    holder = {}

    def ask():
        b.click('#app-header a[href^="#/sign-in"]')
        holder["mail"] = request_email(c, b, ORGANISER)
    r.step("Ask for a sign-in email", b, ask)

    def follow():
        link = mail_link(holder["mail"])
        if not link:
            raise AssertionError("the email has no sign-in link")
        r.check(mail_code(holder["mail"]), "the email has no code although its template carries the code line")
        open_link(b, link)
        r.note("signed in as: " + signed_in(b))
        if FEATURES["link_button"]:
            r.note("address after the button: " + b.js("return location.pathname + location.search + location.hash"))
            r.check("token_hash" not in b.js("return location.href"), "the key stayed in the address")
        if shipped_on:
            r.check(b.exists('#app-nav a[href="#/sessions"]') and not b.exists("[data-preview-banner]"), "the session screens are not there after signing in")
        else:
            r.check(b.exists("[data-preview-banner]"), "the preview was forgotten after signing in")
        if FEATURES["site_link"]:
            # Signed in there is no Sign in in the row, and the words of the main-site link have their room.
            settle(b)
            top_row(r, b, "signed in, the top row", words=True)
            b.js("window.scrollTo({ top: 0, behavior: 'instant' })")
            scroll_settled(b)
            b.shot(r.out / "site-link-member.png")
    r.step("Tap the link in the email, in the same browser" + (", and press the button on the page it opens" if FEATURES["link_button"] else ""), b, follow)

    def admin():
        c.sql(f"update public.profiles set roles = array_append(roles, 'admin') where email = '{ORGANISER}' and not ('admin' = any(roles))")
        r.note("the owner's one-time step, done in SQL: this account was made the first admin")
        top = b.js(TOP_JS)
        r.note(f"signed in, the top of the page: the header is {top['header']} px tall, the menu {top['menu']} px, and the content starts {top['content']} px down")
        if FEATURES["slim_top"]:
            r.check(top["content"] <= 110, "signed in, the page's content starts more than 110 px down")
            r.check(not b.exists("#app-header a[href='#/sign-out']") and not b.exists("#app-nav button"), "Sign out or a button still stands at the top of the page")
            r.note("the foot of the page: " + b.js(FOOT_JS))
        refresh_access(c, b)
        admin_places(b, True, "the admin pages after Refresh my access")
        top = b.js(TOP_JS)
        r.note(f"an admin, after Refresh my access: the header is {top['header']} px tall, the menu {top['menu']} px, and the content starts {top['content']} px down")
        r.note("menu: " + " · ".join(b.js("return [...document.querySelectorAll('#app-nav .app-nav-list a')].map((a) => a.textContent.trim())")))
        if FEATURES["manage_one"]:
            places = b.js("return [...document.querySelectorAll('[data-manage-links] a')].map((a) => a.textContent.trim())")
            r.note("Manage opens on: " + (b.text("#app h1") or "") + " · its links for an admin: " + " · ".join(places))
            # With the photographers' pages on, an admin also has Photographers among the links and Photos in the menu.
            links = ["Attendance", "Fees", "Admins"] + (["Photographers"] if FEATURES["photos_on"] else [])
            entries = 4 if FEATURES["photos_on"] else 3
            r.check((b.text("#app h1") or "").strip() == "Manage sessions" and places == links,
                    "Manage does not open on the sessions with links to " + ", ".join(links))
            r.check(b.js("return document.querySelectorAll('#app-nav .app-nav-list a[href^=\"#/\"]').length") == entries, f"the menu does not have {entries} entries")
        elif FEATURES["manage_menu"]:
            places = b.js("return [...document.querySelectorAll('[data-manage] .app-manage-list li')].map((li) => li.innerText.replace(/\\s+/g, ' ').trim())")
            r.note("the Manage page: " + " / ".join(places))
            r.check(len(places) == 6, "an admin's Manage page does not have its six places")
            entries = 3 if FEATURES["slim_top"] else 4
            r.check(b.js("return document.querySelectorAll('#app-nav .app-nav-list a[href^=\"#/\"]').length") == entries, f"the menu does not have {entries} entries")
    r.step("Become the first admin, then tap Refresh my access", b, admin, full=True)

    r.step("Create my player profile", b, lambda: create_identity(c, b, "Olive Organiser"))

    def fees():
        nav(c, b, "#/admin/fees")
        week_ago = (datetime.date.today() - datetime.timedelta(days=7)).isoformat()
        b.find('[data-fee-form="training"]')
        offered = b.js("return document.querySelector('#fee-training-from').value")
        r.note(f"the From date the page offers: {offered} (today in California: {datetime.date.today().isoformat()})")
        r.check(offered == datetime.date.today().isoformat(), "the From date the page offers is not today's date in California")
        for kind, amount in (("training", "5"), ("pickup", "8")):
            b.find(f'[data-fee-form="{kind}"]')
            b.type(f"#fee-{kind}-amount", amount)
            b.set_value(f"#fee-{kind}-from", week_ago)
            act(c, b, lambda kind=kind: b.click(f'[data-fee-form="{kind}"] button[type="submit"]'))
            r.note(f"{kind}: " + (b.text(f'[data-fee-type="{kind}"] [data-fee-current]') or "(nothing shown)"))
        r.note("game: " + (b.text('[data-fee-type="friendly"] [data-fee-current]') or "(nothing shown)"))
    r.step("Set the training and pickup fees", b, fees, full=True)

    def training():
        nav(c, b, "#/manage/pickup")
        create_session(c, b, "training", "Tuesday training", 1, notes="Bring both shirts.")
        publish(c, b, "Tuesday training")
    r.step("Create a training session and publish it", b, training, full=True)

    def pickup():
        if FEATURES["names_db"]:
            r.note("the database holds a name without an account to other clubs' teams: both teams of this pickup are ticked as another club's, "
                   "so that the journeys about names run on it")
        whose = (True,) if FEATURES["names_db"] else ()
        create_session(c, b, "pickup", "Thursday pickup", 1, teams=(("Black", 2) + whose, ("White", 2) + whose), kit="Black or white")
        publish(c, b, "Thursday pickup")
    r.step("Create a pickup with two teams of two and publish it", b, pickup, full=True)

    def drafts():
        b.click("[data-pickup-drafts]")
        b.wait("return Boolean(document.querySelector('[data-draft], [data-drafts-none]'))", 30, "the suggestions")
        suggested = b.js("return [...document.querySelectorAll('[data-draft]')].map((li) => li.querySelector('.app-sessions-type').textContent.trim()"
                         " + ': ' + li.querySelector('strong').textContent.trim() + ' — ' + li.querySelector('[data-draft-when]').textContent.trim())")
        r.note(f"{len(suggested)} suggested: " + " / ".join(suggested))
        for text in b.js("return [...document.querySelectorAll('[data-drafts-unread]')].map((e) => e.textContent.trim())"):
            r.problem(text)
        if not suggested:
            return
        b.click("[data-drafts-create]")
        b.wait("return Boolean(document.querySelector('[data-drafts-results]'))", 60, "the drafts to be created")
        done = b.js("return [...document.querySelectorAll('[data-drafts-results] li')].map((li) => li.textContent.trim())")
        r.note("result: " + " / ".join(done))
        r.check(all(line.startswith("Created as a draft") for line in done), "not every suggestion became a draft")
        c.ids["drafts"] = [re.sub(r"^Created as a draft:\s*", "", line) for line in done]
    r.step("Open Drafts from the schedule and create what it suggests", b, drafts, full=True)

    def game():
        if b.exists("[data-drafts-review]"):
            b.click("[data-drafts-review]")
        else:
            nav(c, b, "#/manage/pickup")
        game_draft = ("const row = [...document.querySelectorAll('.app-pickup-row')].find((x) => x.querySelector('[data-pickup-type]')?.textContent.trim() === 'Game'"
                      " && x.querySelector('[data-pickup-action=\"publish\"]')); return row ? row.querySelector('h3').textContent.trim() : '';")
        title = (desk_find(b, "drafts", game_draft, "a game draft from the schedule") if FEATURES["desk_groups"]
                 else b.wait(game_draft, 20, "a game draft on Manage sessions"))
        c.ids["game"] = title
        publish(c, b, title)
        r.note("published: " + title)
    r.step("Publish one of the game drafts", b, game, full=True)

    def one_tap():
        nav(c, b, "#/sessions")
        key = b.wait("const row = [...document.querySelectorAll('[data-session-row]')].find((x) => x.querySelector('h3')?.textContent.trim() === 'Tuesday training');"
                     " return row ? row.dataset.sessionRow : '';", 20, "the training on the list")
        act(c, b, lambda: b.click(f'[data-session-row="{key}"] [data-session-action="sign_up"]'), "You're in")
        if FEATURES["player_list"]:
            row = f'[data-session-row="{key}"]'
            r.check(b.exists(row + ' [data-session-action="cancel"]') and not b.exists(row + " [data-session-leave]"),
                    "the one-tap sign-up should not arm cancellation")
    r.step("Sign up for training with one tap on the list", b, one_tap, full=True)


def member(c):
    r, b = c.report, c.phone("member")

    def look():
        b.get(APP + "?preview=sessions#/sessions")
        b.wait("return document.querySelectorAll('[data-session-row]').length", 30, "the list")
        titles = b.js("return [...document.querySelectorAll('[data-session-row] h3')].map((h) => h.textContent.trim())")
        r.note("on the list: " + " / ".join(titles))
        for wanted in ("Tuesday training", "Thursday pickup", c.ids.get("game")):
            r.check(wanted in titles, f"“{wanted}” is published but not on the list")
        r.check(len(titles) == 3, f"the list shows {len(titles)} sessions; 3 are published (drafts must stay hidden)")
        player_list(r, b, filter_pickup=True)
    r.step("Open the list without signing in", b, look, full=True)

    def page():
        open_session(c, b, "Tuesday training")
        r.note("who's coming: " + json.dumps(people_on_page(b)))
        r.check(b.exists("[data-session-name-form]"), "no form to add a name without an account")
        r.check(b.exists("[data-session-sign-in]"), "no offer to sign in")
    r.step("Open the training's page without signing in", b, page, full=True)

    def code():
        b.click("[data-session-sign-in] a")
        message = request_email(c, b, MEMBER)
        answer = type_code(c, b, MEMBER, mail_code(message) or "")
        if not answer.startswith("IN:"):
            raise AssertionError("the code was refused: " + answer[2:])
        r.note("signed in as: " + answer[3:])
        r.check(f"/sessions/{c.ids['Tuesday training']}" in b.url(), "after signing in the phone is not back on the session it came from: " + b.url())
    r.step("Sign in from that page with the code in the email (first time for this address)", b, code)

    def profile():
        if FEATURES["profile_gate"]:
            said = profile_asked(b)
            r.note("in the place of the sign-up button the page says: " + said)
            r.check(said == "To sign up, create your player profile first. | Create my profile", "a new account is not sent to create its player profile")
            r.check(not b.exists('[data-session-action="sign_up"]') and not b.exists('[data-session-name-form="member"]'),
                    "the page still has a sign-up button, or makes the profile from a name alone")
            b.js("document.querySelector('[data-session-profile-needed]').scrollIntoView({ block: 'center' })")
            if FEATURES["player_layout"]:
                sheet_for(b, "[data-session-profile-needed]")
            b.shot(r.out / "gate-session.png")       # the session's page, asking for a player profile
            b.click("[data-session-profile-go]")
            b.find('[data-identity-action="create-self"]')
            r.note("the link leads to: " + b.js("return location.hash"))
            create_identity(c, b, "Mason Member", there=True)
            b.wait(PROFILE_BACK_JS, 30, "the way back to the sign-up")
            b.js("document.querySelector('[data-identity-done]').scrollIntoView({ block: 'center' })")
            b.shot(r.out / "gate-done.png")          # My identity, with the way back
            back_to_sign_up(c, b, "Tuesday training")
            r.check(b.exists('[data-session-action="sign_up"]') and not b.exists("[data-session-profile-needed]"),
                    "back on the session's page the sign-up button is not there")
            return
        b.wait("return Boolean(document.querySelector('a[href=\"#/identity\"]'))", 15, "the hint to add a player profile")
        r.note("the page says: " + (b.js("return [...document.querySelectorAll('[aria-labelledby=\"session-sign-up-title\"] p')].map((p) => p.textContent.trim()).join(' / ')") or ""))
        create_identity(c, b, "Mason Member")
    r.step("The page asks for a player profile: create it on My identity with the five things, and go back to the sign-up" if FEATURES["profile_gate"]
           else "Add a player profile, as the page asks", b, profile, full=FEATURES["profile_gate"])

    def training():
        nav(c, b, "#/sessions")
        open_session(c, b, "Tuesday training")
        facts_note(r, b)
        where = where_note(r, b)
        if FEATURES["session_bar"]:
            bar_check(r, where)
        elif FEATURES["compact_page"]:
            # How many have signed up stands above the sign-up, so the button is lower than it was. It is still on the first screen, whole, and so is the start of the list.
            r.check(where["button"] < where["people"] <= where["screen"] and where["button"] + 44 <= where["screen"],
                    "the sign-up button and the start of the list are not on the first screen")
        elif FEATURES["sessions_first"]:
            r.check(where["button"] < where["people"] <= where["screen"] and where["button"] <= where["screen"] * 0.6,
                    "the sign-up button and the start of the list are not on the first screen, the button within its first 60%")
        act(c, b, lambda: b.click('[data-session-action="sign_up"]'), "You're in")
        people = people_on_page(b)
        r.note("who's coming: " + json.dumps(people))
        r.check(any("Mason Member" in name for names in people.values() for name in names), "Mason Member is not on the list after signing up")
    r.step("Sign up for training with one tap", b, training, full=True)

    def join():
        nav(c, b, "#/sessions")
        open_session(c, b, "Thursday pickup")
        where = where_note(r, b)
        if FEATURES["session_bar"]:
            bar_check(r, where)
        elif FEATURES["compact_page"]:
            r.check(where["button"] < where["people"] <= where["screen"] and where["button"] + 44 <= where["screen"],
                    "the team buttons and the start of the list are not on the first screen")
        elif FEATURES["sessions_first"]:
            r.check(where["button"] < where["people"] <= where["screen"] and where["button"] <= where["screen"] * 0.6,
                    "the team buttons and the start of the list are not on the first screen, the buttons within its first 60%")
        black = teams_on_page(b)["Black"]
        act(c, b, lambda: b.click(f'[data-session-action="join_team"][data-team-id="{black}"]'), "You're in")
        r.note("teams: " + json.dumps(people_on_page(b)))
    r.step("Join team Black in the pickup", b, join, full=True)

    if FEATURES["share"]:
        pickup = c.ids["Thursday pickup"]
        SHARED_JS = "const a = document.querySelector('[data-share-text]'); return a ? a.value : ''"
        # The text's lines, by what this tree gives:
        #   with marks:          mark + title / clock + when / pin + where / (empty) / clipboard + "Sign up:" + address
        #   with the empty line: title / when · where / (empty) / "Sign up:" + address
        #   before that:         title / when · where / "Sign up:" + address
        MARKS = FEATURES["share_marks"]
        BALL, ARM, GROUND, CLOCK, PIN, LIST = "\u26BD\uFE0F", "\U0001F4AA", "\U0001F3DF\uFE0F", "\u23F0", "\U0001F4CD", "\U0001F4CB"
        SHARE_LINES = 5 if MARKS else 4 if FEATURES["share_gap"] else 3
        SIGN_LINE = SHARE_LINES - 1
        GAP_LINE = SIGN_LINE - 1 if MARKS or FEATURES["share_gap"] else None
        SIGN_UP = (LIST + " ") if MARKS else ""   # what stands before "Sign up:" on the last line
        HEAD = (BALL + " ") if MARKS else ""      # what stands before the pickup's title on the first line

        def shared_address(text):
            """The address on the text's last line: its last word."""
            return text.split("\n")[-1].rsplit(" ", 1)[-1]
        # The field that shows the text: is all of it in sight, with nothing to scroll inside the field?
        SHARE_FIELD_JS = ("const a = document.querySelector('[data-share-text]'); const box = a.getBoundingClientRect();"
                          " return { rows: a.rows, text: a.scrollHeight, field: a.clientHeight, width: Math.round(box.width),"
                          " page: document.documentElement.scrollWidth - document.documentElement.clientWidth }")

        def share_shape(lines, what):
            """The text's shape: its lines, and with the empty line, that it is the one before the address and the only one."""
            if GAP_LINE is None:
                return
            r.check(len(lines) == SHARE_LINES and lines[GAP_LINE] == "" and all(line.strip() for index, line in enumerate(lines) if index != GAP_LINE),
                    f"{what}: the one empty line should be the one before the line that says where to sign up: " + json.dumps(lines, ensure_ascii=False))
            field = b.js(SHARE_FIELD_JS)
            r.note(f"{what}: the field has {field['rows']} rows; its text is {field['text']} px tall in a field of {field['field']} px, "
                   f"{field['width']} px wide; the page runs {field['page']} px past the screen")
            r.check(field["text"] <= field["field"] + 2, f"{what}: part of the text is scrolled out of sight inside its field")
            r.check(field["page"] <= 0, f"{what}: the page runs past the screen")
        COPY_SAID_JS = "const s = document.querySelector('[data-share-status]'); return s && s.textContent.trim() ? s.textContent.trim() : ''"

        def card():
            # What a chat app's server or a phone's share menu is given: the page as it is served, with no script run.
            status, body = fetch(APP)
            text = body if isinstance(body, str) else body.decode("utf-8", "replace")
            tags = dict(re.findall(r'<meta property="(og:[a-z_:]+)" content="([^"]*)">', text))
            r.note("the page as served says: " + json.dumps(tags, ensure_ascii=False))
            r.check(status == 200 and tags.get("og:title") and tags.get("og:description"), "the served page has no card title or description")
            image = tags.get("og:image", "")
            r.check(image.startswith("https://calbluefc.com/"), "the card's picture is not a whole address of the site: " + image)
            local = SITE + image[len("https://calbluefc.com/"):]
            got, picture = fetch(local)
            size = len(picture) if picture is not None else 0
            r.note(f"the same file from this run's own server ({local}): HTTP {got}, {size} bytes")
            r.check(got == 200 and size > 10000, "the card's picture is not served")
            title = b.js("return document.title")
            r.note("the page's title once the session is loaded: " + title)
            r.check(title.startswith("Thursday pickup · ") and title.endswith(" — CalBlue members"),
                    "the page's title does not name the session and the app")
        r.step("What a chat app is given for a link to the app: a name, a line and the crest", b, card)

        def share():
            r.check(b.exists('[data-session-share] [data-share-action="toggle"]'), "the session's page has no Share button")
            b.click('[data-session-share] [data-share-action="toggle"]')
            b.find("[data-share-text]")
            text = b.js(SHARED_JS)
            r.note("the text for a chat: " + json.dumps(text.split("\n"), ensure_ascii=False))
            lines = text.split("\n")
            r.check(len(lines) == SHARE_LINES and lines[0] == HEAD + "Thursday pickup", f"the text is not {SHARE_LINES} lines that begin with the session's title")
            share_shape(lines, "in English")
            WHEN = r"(Mon|Tue|Wed|Thu|Fri|Sat|Sun), [A-Z][a-z]{2} \d{1,2}(, \d{4})?, \d{1,2}:\d{2} (AM|PM) P[SD]T"
            if MARKS:
                r.check(len(lines) > 2 and re.fullmatch(CLOCK + " " + WHEN, lines[1]) and lines[2] == PIN + " Fair Oaks Park Field 2",
                        "the second and third lines are not when and where, each with its mark: " + json.dumps(lines[1:3], ensure_ascii=False))
            else:
                r.check(re.fullmatch(WHEN + " · Fair Oaks Park Field 2", lines[1] if len(lines) > 1 else ""),
                        "the second line is not when and where: " + (lines[1] if len(lines) > 1 else ""))
            r.check(len(lines) == SHARE_LINES and lines[SIGN_LINE] == f"{SIGN_UP}Sign up: {APP}?lang=en#/sessions/{pickup}",
                    "the last line is not the address that opens this session: " + (lines[SIGN_LINE] if len(lines) > SIGN_LINE else ""))
            if MARKS:
                # Does this machine draw the six emoji, as a phone does, or boxes for characters it has no picture of? Each is drawn
                # in the field's font on a canvas and compared with a character no font has; all but the ball are in colour.
                drawn = b.js("const marks = arguments[0]; const c = document.createElement('canvas'); c.width = 64; c.height = 64;"
                             " const x = c.getContext('2d', { willReadFrequently: true });"
                             " const font = getComputedStyle(document.querySelector('[data-share-text]')).fontFamily;"
                             " const draw = (mark) => { x.clearRect(0, 0, 64, 64); x.font = `40px ${font}`; x.textBaseline = 'top'; x.fillStyle = '#000';"
                             " x.fillText(mark, 4, 8); return x.getImageData(0, 0, 64, 64).data; };"
                             " const none = Array.from(draw('\\uE000')).join(',');"
                             " return marks.map((mark) => { const d = draw(mark); let inked = 0, coloured = 0;"
                             " for (let i = 0; i < d.length; i += 4) { if (d[i + 3] > 40) { inked += 1;"
                             " if (Math.abs(d[i] - d[i + 1]) + Math.abs(d[i + 1] - d[i + 2]) > 50) coloured += 1; } }"
                             " return { inked, coloured, box: Array.from(d).join(',') === none }; })", [BALL, ARM, GROUND, CLOCK, PIN, LIST])
                r.note("the six emoji as this browser draws them, in the field's font at 40 px (pixels with ink / of them in colour): "
                       + ", ".join(f"{name} {d['inked']}/{d['coloured']}" for name, d in zip(("ball", "arm", "ground", "clock", "pin", "clipboard"), drawn)))
                r.check(not any(d["box"] for d in drawn) and all(d["inked"] > 100 for d in drawn),
                        "this machine has no picture for an emoji of the text: the screenshots would show boxes, not what a phone shows")
                r.check(all(d["coloured"] > 30 for d in drawn[1:]), "an emoji of the text is drawn without colour on this machine")
            r.check(not b.exists('[data-share-action="send"]') or b.js("return typeof navigator.share") == "function",
                    "Share the link… is offered although this browser has no share menu")
            r.note("this browser has a share menu of its own: " + str(b.js("return typeof navigator.share === 'function'")))
            b.click('[data-share-action="copy"]')
            said = b.wait("return (() => {" + COPY_SAID_JS + "})()", 20, "what Copy answered")
            r.note("Copy the text answered: " + said)
            r.check(said in ("Copied. Paste it into the chat.", "This browser did not copy it. Press and hold the text, then choose Copy."),
                    "Copy answered neither that it copied nor how to copy by hand")
            b.js("document.querySelector('[data-session-share]').scrollIntoView({ block: 'center' })")
            if GAP_LINE is not None:
                scroll_settled(b)
                b.shot(r.out / ("share-marks.png" if MARKS else "share-gap.png"))
        r.step("Share the pickup: the text for a chat, and Copy", b, share, full=True)

        if FEATURES["share_picture"]:
            def card_of_session():
                tags = b.js("return Object.fromEntries(['og:title', 'og:description'].map((name) => "
                            "[name, document.querySelector(`meta[property=\"${name}\"]`)?.getAttribute('content') || '']))")
                r.note("the open page's card now says: " + json.dumps(tags, ensure_ascii=False))
                r.check(tags.get("og:title") == "Thursday pickup", "the open page's card title is not the session's title")
                r.check(re.fullmatch(r"(Mon|Tue|Wed|Thu|Fri|Sat|Sun), [A-Z][a-z]{2} \d{1,2}(, \d{4})?, \d{1,2}:\d{2} (AM|PM) P[SD]T · Fair Oaks Park Field 2",
                                     tags.get("og:description", "")), "the card's line is not when and where: " + tags.get("og:description", ""))
            r.step("The open page's card says which session it is, for a phone's share menu", b, card_of_session)

            def picture():
                address = shared_address(b.js(SHARED_JS))
                r.check(b.exists('[data-share-action="picture"]'), "Share has no Make a picture button")
                b.click('[data-share-action="picture"]')
                src = b.wait("return document.querySelector('[data-share-picture]')?.getAttribute('src') || ''", 30, "the picture")
                r.check(src.startswith("data:image/png;base64,"), "the picture is not a PNG made on the page")
                png = base64.b64decode(src.split(",", 1)[1])
                (r.out / "session-picture.png").write_bytes(png)
                shown = b.js("const i = document.querySelector('[data-share-picture]'); const b2 = i.getBoundingClientRect();"
                             " return { natural: [i.naturalWidth, i.naturalHeight], shown: [Math.round(b2.width), Math.round(b2.height)],"
                             " hint: document.querySelector('[data-share-picture-hint]').textContent.trim(),"
                             " save: document.querySelector('[data-share-download]')?.getAttribute('download') || null }")
                r.note(f"the picture: {len(png)} bytes, {shown['natural'][0]}x{shown['natural'][1]} pixels, shown at {shown['shown'][0]}x{shown['shown'][1]}; "
                       f"under it: “{shown['hint']}”; the save link's file name: {shown['save']}")
                r.check(shown["natural"][0] == 1500 and shown["natural"][1] > 1500, "the picture is not 1500 pixels wide and taller than wide")
                r.check(shown["shown"][0] <= 330, "the picture is wider than a phone's panel")
                read = None
                try:
                    import zxingcpp
                    from PIL import Image
                    found = zxingcpp.read_barcodes(Image.open(r.out / "session-picture.png"))
                    read = [code.text for code in found]
                    r.note("a QR reader (zxing-cpp) reads the picture as: " + json.dumps(read))
                    # As a chat app shows it: a third of the size, recompressed.
                    small = Image.open(r.out / "session-picture.png").convert("RGB")
                    small = small.resize((500, round(small.height * 500 / small.width)))
                    small.save(r.out / "session-picture-small.jpg", "JPEG", quality=50)
                    again = [code.text for code in zxingcpp.read_barcodes(Image.open(r.out / "session-picture-small.jpg"))]
                    r.note("and at 500 pixels wide, as a JPEG of quality 50: " + json.dumps(again))
                    r.check(again == [address], "the small JPEG of the picture does not read as the session's address")
                except ImportError as error:
                    r.note("no QR reader on this machine (" + str(error) + "); the picture is kept as session-picture.png for a reader elsewhere")
                if read is not None:
                    r.check(read == [address], "the picture's code does not read as the session's address: " + json.dumps(read))
                b.js("document.querySelector('[data-share-picture]').scrollIntoView({ block: 'center' })")
            r.step("Make a picture: the session with a code to scan, read back by a QR reader", b, picture, full=True)

            def scanned():
                # What scanning does: open the address the code holds, in a browser that is not signed in.
                other = c.phone("friend")
                address = shared_address(b.js(SHARED_JS))
                other.get("about:blank")
                other.get(address)
                other.wait("return (document.querySelector('#session-title')?.textContent || '').trim() === 'Thursday pickup'", 30, "the scanned session to open")
                r.note("the address in the code opens: " + other.text("#session-title"))
            r.step("The address in the code opens the session", b, scanned)

        def opens():
            # The shared address, opened by somebody who is not signed in, in a browser of their own.
            other = c.phone("friend")
            other.get(shared_address(b.js(SHARED_JS)))
            other.wait("return (document.querySelector('#session-title')?.textContent || '').trim() === 'Thursday pickup'", 30, "the shared session to open")
            r.note("opened in another browser: " + other.text("#session-title") + " · language " + other.js("return document.documentElement.lang")
                   + " · " + re.sub(r"\s+", " ", other.text("[data-session-places]") or ""))
            r.check(other.exists("#session-name"), "somebody who opens the shared address cannot add their name")
        r.step("The shared address opens the session for somebody who is not signed in", b, opens)

        def share_zh():
            b.get(APP + f"?lang=zh#/sessions/{pickup}")
            b.wait("return Boolean(document.querySelector('[data-session-share] [data-share-action=\"toggle\"]'))", 30, "the session's page in Chinese")
            b.click('[data-session-share] [data-share-action="toggle"]')
            b.find("[data-share-text]")
            text = b.js(SHARED_JS)
            lines = text.split("\n")
            r.note("the text for a chat, in Chinese: " + json.dumps(lines, ensure_ascii=False))
            r.check(len(lines) == SHARE_LINES and lines[0] == HEAD + "Thursday pickup", "what the organiser typed did not stay as written")
            WHEN_ZH = r"\d{1,2}月\d{1,2}日 周[一二三四五六日] [上下]午 \d{1,2}:\d{2} P[SD]T"
            if MARKS:
                r.check(len(lines) == SHARE_LINES and re.fullmatch(CLOCK + " " + WHEN_ZH, lines[1]) and lines[2] == PIN + " Fair Oaks Park Field 2",
                        "when and where are not a line each, the date in Chinese: " + json.dumps(lines[1:3], ensure_ascii=False))
            else:
                r.check(len(lines) == SHARE_LINES and re.search(WHEN_ZH + " · Fair Oaks Park Field 2", lines[1]), "the date is not in Chinese: " + (lines[1] if len(lines) > 1 else ""))
            r.check(len(lines) == SHARE_LINES and lines[SIGN_LINE] == f"{SIGN_UP}报名： {APP}?lang=zh#/sessions/{pickup}",
                    "the address does not carry the Chinese page: " + (lines[SIGN_LINE] if len(lines) > SIGN_LINE else ""))
            share_shape(lines, "in Chinese")
            if GAP_LINE is not None:
                b.js("document.querySelector('[data-session-share]').scrollIntoView({ block: 'center' })")
                scroll_settled(b)
                b.shot(r.out / ("share-marks-zh.png" if MARKS else "share-gap-zh.png"))
            buttons = b.js("return [...document.querySelectorAll('[data-session-share] button')].map((x) => x.textContent.trim())")
            r.note("buttons: " + " · ".join(buttons) + " · title of the page: " + b.js("return document.title"))
            r.check("复制文字" in buttons and "收起" in buttons, "the Share buttons are not in Chinese")
            if FEATURES["share_picture"]:
                b.click('[data-share-action="picture"]')
                src = b.wait("return document.querySelector('[data-share-picture]')?.getAttribute('src') || ''", 30, "the picture in Chinese")
                (r.out / "session-picture-zh.png").write_bytes(base64.b64decode(src.split(",", 1)[1]))
                hint = b.js("return document.querySelector('[data-share-picture-hint]').textContent.trim()")
                card = b.js("return document.querySelector('meta[property=\"og:description\"]').getAttribute('content')")
                r.note("under the picture: " + hint + " · the open page's card line: " + card)
                r.check(hint == "长按图片，可以发送给朋友或保存。", "the line under the picture is not in Chinese")
                r.check(re.search(r"\d{1,2}月\d{1,2}日 周[一二三四五六日]", card), "the card's line is not in Chinese: " + card)
                try:
                    import zxingcpp
                    from PIL import Image
                    read = [code.text for code in zxingcpp.read_barcodes(Image.open(r.out / "session-picture-zh.png"))]
                    r.note("a QR reader reads the Chinese picture as: " + json.dumps(read))
                    r.check(read == [f"{APP}?lang=zh#/sessions/{pickup}"], "the Chinese picture's code does not open the Chinese page")
                except ImportError:
                    pass
                b.js("document.querySelector('[data-share-picture]').scrollIntoView({ block: 'center' })")
            else:
                b.js("document.querySelector('[data-session-share]').scrollIntoView({ block: 'center' })")
        r.step("Share in Chinese: the date and the address are for Chinese readers", b, share_zh, full=True)

        def back():
            b.get(APP + f"?lang=en#/sessions/{pickup}")
            b.wait("return (document.querySelector('#session-title')?.textContent || '').trim() === 'Thursday pickup'", 30, "the session's page in English again")
        r.step("Back to English", b, back)

        if MARKS:
            def share_kinds():
                # The pickup's text begins with a ball. A training's begins with an arm, a game's with a ground.
                seen = {}
                for kind, title, mark in (("training", "Tuesday training", ARM), ("game", c.ids.get("game"), GROUND)):
                    if not title:
                        continue
                    nav(c, b, "#/sessions")
                    open_session(c, b, title)
                    b.click('[data-session-share] [data-share-action="toggle"]')
                    b.find("[data-share-text]")
                    lines = b.js(SHARED_JS).split("\n")
                    seen[kind] = lines
                    r.note(f"the text for a chat of the {kind}: " + json.dumps(lines, ensure_ascii=False))
                    r.check(len(lines) == SHARE_LINES and lines[0] == f"{mark} {title}", f"the {kind}'s text does not begin with its mark and its title")
                    r.check(len(lines) == SHARE_LINES and lines[1].startswith(CLOCK + " ") and lines[2].startswith(PIN + " ") and lines[3] == ""
                            and lines[4] == f"{LIST} Sign up: {APP}?lang=en#/sessions/{c.ids[title]}",
                            f"the {kind}'s other lines are not when, where, an empty line and its own address")
                    share_shape(lines, f"the {kind}")
                    b.js("document.querySelector('[data-session-share]').scrollIntoView({ block: 'center' })")
                    scroll_settled(b)
                    b.shot(r.out / f"share-marks-{kind}.png")
                r.check(sorted(seen) == ["game", "training"], "a training and a game were not both there to share: " + ", ".join(sorted(seen)))
                # Back on the pickup's page, where the journey goes on.
                b.get(APP + f"?lang=en#/sessions/{pickup}")
                b.wait("return (document.querySelector('#session-title')?.textContent || '').trim() === 'Thursday pickup'", 30, "the pickup's page again")
                b.wait("return !(document.querySelector('[data-session-body]')?.getAttribute('aria-busy') === 'true')", 20, "the pickup to load")
            r.step("Share a training and a game: the first mark of the text says what kind of session it is", b, share_kinds, full=True)

    def move():
        white = teams_on_page(b)["White"]
        act(c, b, lambda: b.click(f'[data-session-action="join_team"][data-team-id="{white}"]'))
        people = people_on_page(b)
        r.note("teams: " + json.dumps(people))
        r.check(any(key.startswith("White") and any("Mason" in name for name in names) for key, names in people.items()), "Mason is not in White after Move to White")
    r.step("Change to team White", b, move)

    def cancel_and_back():
        act(c, b, lambda: b.click('[data-session-action="cancel"]'), "cancelled")
        black = teams_on_page(b)["Black"]
        act(c, b, lambda: b.click(f'[data-session-action="join_team"][data-team-id="{black}"]'), "You're in")
        r.note("teams: " + json.dumps(people_on_page(b)))
    r.step("Cancel, then join Black again", b, cancel_and_back, full=True)


def guests(c):
    r, one, two = c.report, c.phone("phone 1"), c.phone("phone 2")

    def alpha():
        one.get(APP + "?preview=sessions#/sessions")
        key = one.wait("const row = [...document.querySelectorAll('[data-session-row]')].find((x) => x.querySelector('h3')?.textContent.trim() === 'Thursday pickup');"
                       " return row ? row.dataset.sessionRow : '';", 30, "the pickup on the list")
        if FEATURES["sessions_first"]:
            link = one.js("return document.querySelector(`[data-session-row=\"${arguments[0]}\"] a[data-session-go]`)", key)
            expected = "Choose a team" if FEATURES["player_list"] else "Sign up"
            r.check(link and one.js("return arguments[0].textContent.trim()", link) == expected, f"the visitor's pickup row should offer {expected}")
            r.note("the top of the list: " + re.sub(r"\s+", " ", one.js("return document.querySelector('#app header')?.innerText || ''")).strip()
                   + " · the list starts " + str(one.js("return Math.round(document.querySelector('[data-sessions-list]').getBoundingClientRect().top + window.scrollY)")) + " px down")
        else:
            link = one.js("return [...document.querySelectorAll(`[data-session-row=\"${arguments[0]}\"] a`)].find((a) => a.textContent.trim() === 'Add your name') || null", key)
            r.check(link, "the list row has no “Add your name” link for a phone with no name yet")
        one.click(link or f'[data-session-row="{key}"] h3 a')
        one.find("#session-name")
        add_name(c, one, "Guest Alpha", "Black", "Guest Alpha is in")
        r.note("teams: " + json.dumps(people_on_page(one)))
    r.step("A phone with no account adds “Guest Alpha” to Black", one, alpha, full=True)

    def remembered():
        one.reload()
        one.find("#session-name")
        mine = my_lines(one)
        r.check(c.ids.get("Guest Alpha") in mine, "after reloading, the phone no longer shows Guest Alpha as its own")
        r.note("this phone's own lines: " + (one.js("return [...document.querySelectorAll('[data-player-line]')].map((e) => e.innerText.replace(/\\n/g, ' ')).join(' / ')") or ""))
        buttons = one.js("return " + offers_js('[data-session-name-form]'))
        r.note("buttons for another name: " + ", ".join(buttons))
        r.check(spot_label("Black") not in buttons, "Black is full (2 of 2) but a typed name is still offered a place")
        add_name(c, one, "Guest Beta", "White", "Guest Beta is in")
    r.step("The phone remembers its name after a reload, and adds “Guest Beta” to White", one, remembered, full=True)

    def gamma():
        two.get(APP + f"?preview=sessions#/sessions/{c.ids['Thursday pickup']}")
        two.find("#session-name")
        facts_note(r, two)
        if FEATURES["same_name"]:
            before = c.sql(f"select count(*) from public.game_registrations where game_id = '{c.ids['Thursday pickup']}'")
            two.type("#session-name", "  guest   ALPHA ")
            white = teams_on_page(two).get("White")
            two.click(f'[data-name-team="{white}"]')
            asked = two.wait("return document.querySelector('[data-session-same-question]')?.textContent.trim() || ''", 15, "the question about a name that is on the list")
            buttons = two.js("return [...document.querySelectorAll('[data-session-same-name] button')].map((x) => x.textContent.trim())")
            r.note("typed “  guest   ALPHA ” and tapped " + spot_label("White") + "; the page asks: " + asked + " · buttons: " + " / ".join(buttons))
            r.check(asked == "Guest Alpha is already on this list. Add another person with the same name?" and buttons == ["Add anyway", "Go back"],
                    "the question about a name that is on the list is not as expected")
            two.shot(c.report.out / "same-name.png")
            two.click('[data-session-same="back"]')
            two.wait("return document.querySelector('[data-session-same-name]').hidden === true", 10, "the question to close")
            after = c.sql(f"select count(*) from public.game_registrations where game_id = '{c.ids['Thursday pickup']}'")
            r.note(f"after “Go back”: sign-ups for the pickup in the database {before} → {after}")
            r.check(before == after, "“Go back” added a sign-up")
        add_name(c, two, "Guest Gamma", "White", "Guest Gamma is in")
        r.note("teams: " + json.dumps(people_on_page(two)))
    r.step("A second phone opens the session's address and adds “Guest Gamma”: the session is now full", two, gamma, full=True)

    def delta():
        buttons = two.js("return " + offers_js('[data-session-name-form]'))
        r.note("buttons when full: " + ", ".join(buttons))
        if FEATURES["team_waiting"]:
            # A full team has its own waitlist: with every team full, the form offers each team's line.
            r.check(buttons == [queue_label("Black"), queue_label("White")], "with both teams full, a typed name should be offered each team's line")
            add_name(c, two, "Guest Delta", "White", "waitlist")
        else:
            r.check(buttons == ["Join the waitlist"], "a full session should offer exactly “Join the waitlist”")
            add_name(c, two, "Guest Delta", None, "waitlist")
        people = people_on_page(two)
        r.note("teams: " + json.dumps(people))
        r.check(any(key.startswith("Waiting") and "Guest Delta" in names for key, names in people.items()), "Guest Delta is not under Waiting")
        theirs = two.js("return " + offers_js('[data-player-line]'))
        r.note("what the second phone can press for its names: " + ", ".join(theirs))
        r.check(not any("Alpha" in text or "Beta" in text for text in theirs), "the second phone is offered a button for a name another phone added")
    r.step("The second phone adds “Guest Delta”, who goes on the waitlist", two, delta, full=True)

    def beta_leaves():
        one.reload()
        one.find("#session-name")
        key = c.ids.get("Guest Beta")
        act(c, one, lambda: one.click(f'button[data-session-action="cancel"][data-player-id="{key}"]'), "cancelled")
        people = people_on_page(one)
        r.note("teams: " + json.dumps(people))
        r.check(any(key.startswith("White") and "Guest Delta" in names for key, names in people.items()),
                "Guest Delta, the longest waiter, did not get the freed place in White")
        r.check(not any(key.startswith("Waiting") for key in people), "somebody is still waiting although a place was freed")
    r.step("The first phone takes “Guest Beta” off; the waiting player gets that place", one, beta_leaves, full=True)

    def game():
        # A visitor has no menu where the top is one row: the session's page links back to the list.
        one.click('#app-nav a[href="#/sessions"]' if one.exists('#app-nav a[href="#/sessions"]') else '#app a[href="#/sessions"]')
        open_session(c, one, c.ids["game"])
        lines = one.js("return [...document.querySelectorAll('[data-player-line]')].map((e) => e.innerText.replace(/\\n/g, ' ').trim())")
        r.note("this phone's names on the game's page: " + " / ".join(lines))
        r.note("buttons for a new name: " + ", ".join(one.js("return " + offers_js('[data-session-name-form]'))))
        alpha = c.ids.get("Guest Alpha")
        if FEATURES["names_db"]:
            # This copy of the app has the pages' rule switched off, so the page still offers the name a button.
            # The database is asked, and refuses: a game is the club's own list.
            before = people_on_page(one)
            if r.check(one.exists(f'[data-session-action="sign_up"][data-player-id="{alpha}"]'),
                       "with the pages' rule off, the phone does not offer its remembered name a sign-up button"):
                fine, text = act(c, one, lambda: one.click(f'[data-session-action="sign_up"][data-player-id="{alpha}"]'))
                r.check(not fine and text == "This list is for registered players. Sign in to sign up.",
                        "the database did not refuse a name without an account on the game's list: " + text)
                one.shot(r.out / "names-refused.png", True)      # the database's refusal, as the page says it
            one.reload()
            one.wait("return !(document.querySelector('[data-session-body]')?.getAttribute('aria-busy') === 'true') && Boolean(document.querySelector('#session-title'))", 20, "the game's page again")
            after = people_on_page(one)
            r.note("who's coming, before and after the refusal: " + json.dumps(before) + " / " + json.dumps(after))
            r.check(before == after and not any("Guest Alpha" in name for names in after.values() for name in names), "the refused name is on the game's list")
            # The member, who has an account, signs up for the game: its list is not empty in what follows.
            member_phone = c.phone("member")
            member_phone.get(APP + "?preview=sessions#/sessions")
            member_phone.wait("return document.querySelectorAll('[data-session-row]').length", 30, "the list, for the member")
            open_session(c, member_phone, c.ids["game"])
            act(c, member_phone, lambda: member_phone.click('[data-session-action="sign_up"]'), "You're in")
            r.note("who's coming, after the member signed up: " + json.dumps(people_on_page(member_phone)))
        elif r.check(one.exists(f'[data-session-action="sign_up"][data-player-id="{alpha}"]'),
                     "the phone does not offer its remembered name “Guest Alpha” a sign-up button on another session"):
            act(c, one, lambda: one.click(f'[data-session-action="sign_up"][data-player-id="{alpha}"]'), "Guest Alpha is in")
        else:
            add_name(c, one, "Guest Alpha", None, "Guest Alpha is in")
        if not FEATURES["names_db"]:
            r.note("who's coming: " + json.dumps(people_on_page(one)))
        r.note("fee line: " + (one.js("return [...document.querySelectorAll('#app header p')].map((p) => p.textContent.trim()).find((t) => /fee/i.test(t)) || ''") or ""))
    r.step("The weekend game is the club's own list: the database refuses the phone's remembered name, and the member signs up" if FEATURES["names_db"]
           else "The first phone signs up for the weekend game: a plain list", one, game, full=True)


CHECKIN_ID_JS = ("const row = [...document.querySelectorAll('[data-checkin-row]')].find((x) => x.querySelector('[data-checkin-line], p').textContent.includes(arguments[0]));"
                 " return row ? row.dataset.checkinRow : '';")


def run_session(c):
    r, b, two = c.report, c.phone("organiser"), c.phone("phone 2")
    pickup = c.ids["Thursday pickup"]

    def open_run():
        nav(c, b, "#/sessions")
        open_session(c, b, "Thursday pickup")
        b.click("[data-session-check-in]")
        b.wait("return document.querySelectorAll('[data-checkin-row]').length", 25, "the roster")
        r.note("roster: " + " / ".join(b.js("return [...document.querySelectorAll('[data-checkin-row]')].map((x) => x.querySelector('[data-checkin-line], p').innerText.replace(/\\s+/g, ' ').trim()"
                                            " + ' [' + (x.querySelector('[data-checkin-team]')?.selectedOptions[0]?.textContent.trim() || '') + ']')")))
    r.step("Open the pickup's roster from its page", b, open_run, full=True)

    def move():
        mason = b.wait(CHECKIN_ID_JS, 10, "Mason on the roster", args=("Mason Member",))
        white = b.js("return [...document.querySelector(`[data-checkin-team=\"${arguments[0]}\"]`).options].find((o) => o.textContent.trim().startsWith('White'))?.value", mason)
        open_player(b, mason)
        if b.exists("details[data-checkin-manage][open]"):
            if FEATURES["desk_roster"]:
                b.js("document.querySelector(arguments[0]).scrollIntoView({block:'center', behavior:'instant'})", f'[data-checkin-row="{mason}"]')
            else:
                b.js("document.querySelector('#checkin-list-title').scrollIntoView({ block: 'start' })")
            b.shot(c.report.out / "roster-open.png")              # a player's line, opened
        if FEATURES["desk_roster"]:
            b.select(f'[data-checkin-team="{mason}"]', white)
            button = f'[data-checkin-move="{mason}"]'
            preview = b.text(f'[data-checkin-row="{mason}"] [data-checkin-impact]')
            r.check(preview == "White limit: 2 → 3 · Session limit: 4 → 5", f"wrong move preview: {preview}")
            r.check(b.text(button) == "Confirm move" and b.text(f'[data-checkin-row="{mason}"] [data-checkin-team-name]') == "Black",
                    "choosing White should leave Mason in Black until confirmation")
            b.shot(r.out / "roster-move-preview.png")
            act(c, b, lambda: b.click(button), "Mason Member is in White")
            r.check(b.text(f'[data-checkin-row="{mason}"] [data-checkin-team-name]') == "White", "Mason did not move after confirmation")
        else:
            act(c, b, lambda: b.select(f'[data-checkin-team="{mason}"]', white), "Mason Member is in White")
    r.step("Move Mason from Black to White, although White is full", b, move)

    if FEATURES["typed_search"]:
        def typed_walk_in():
            open_roster_fold(b, "[data-walkin-fold]")
            b.type("#walkin-q", "mas")
            found = b.wait("const l = document.querySelector('[data-walkin-found] [data-walkin-results]'); return l ? l.innerText.replace(/\\s+/g, ' ').trim() : ''", 20,
                           "the players found, with no button pressed")
            r.note("found: " + found)
            r.check("Mason Member" in found and "already signed up" in found, "typing did not find Mason, who is on the list")
            typed_field(r, b, "#walkin-q", "mas")
        r.step("The roster: type part of a name, press nothing: the players appear", b, typed_walk_in, full=True)

        def one_letter():
            b.type("#walkin-q", "m")
            b.wait("return document.querySelector('[data-walkin-found]').children.length === 0 ? 'yes' : ''", 10, "the results to go when one letter is left")
            typed_field(r, b, "#walkin-q", "m")
        r.step("The roster: with one letter left the results go, and nothing is complained about", b, one_letter, full=True)

    def walk_in():
        open_roster_fold(b, "[data-walkin-fold]")
        if FEATURES["desk_roster"]:
            b.select("#walkin-team", b.js("return [...document.querySelector('#walkin-team').options].find(o => o.textContent.trim().startsWith('White'))?.value"))
            r.check(b.text("#guest-impact") == "White limit: 3 → 4 · Session limit: 5 → 6",
                    "adding to full White should preview both increases even though Black has space")
        b.select("#walkin-team", b.js("return [...document.querySelector('#walkin-team').options].find((o) => o.textContent.trim().startsWith('Black'))?.value"))
        if FEATURES["desk_roster"]:
            r.check(b.text("#guest-impact") == "", "switching to Black did not clear the warning")
        r.check(not b.exists("#walkin-present"), "the roster still offers to mark a person present: the club does not take roll")
        b.type("#walkin-guest", "Walker Zed")
        act(c, b, lambda: b.click('[data-walkin-guest] button[type="submit"]'), "Walker Zed is added")
    r.step("Add a guest by name to Black", b, walk_in, full=True)

    def echo():
        two.reload()
        two.find("#session-name")
        r.note("the second phone sees: " + json.dumps(people_on_page(two)))
        # Where a full team has its own waitlist, the name waits for White; the organiser then seats it in Black.
        add_name(c, two, "Guest Echo", "White" if FEATURES["team_waiting"] else None, "waitlist")
    r.step("Meanwhile the second phone adds “Guest Echo”: full again, so the waitlist", two, echo, full=True)

    def seat():
        b.click('[data-checkin-action="reload"]')
        key = b.wait("const button = [...document.querySelectorAll('[data-checkin-seat]')].find((x) => x.textContent.includes('Guest Echo')); return button ? button.dataset.checkinSeat : '';",
                     20, "Guest Echo under Waiting on the roster")
        open_roster_fold(b, "[data-checkin-queue]")
        black = b.js("return [...document.querySelector(`[data-waiting-team=\"${arguments[0]}\"]`).options].find((o) => o.textContent.trim().startsWith('Black'))?.value", key)
        b.select(f'[data-waiting-team="{key}"]', black)
        if FEATURES["desk_roster"]:
            preview = b.text(f'#seat-{key}')
            r.check(preview == "Black limit: 2 → 3 · Session limit: 5 → 6", f"wrong seat preview for Guest Echo: {preview}")
        act(c, b, lambda: b.click(f'[data-checkin-seat="{key}"]'), "Guest Echo has a place")
        if FEATURES["desk_roster"]:
            r.check(not b.exists("[data-checkin-queue]"), "the queue remained when its last player got a place")
    r.step("Give the waiting player a place in Black, although Black is full", b, seat)

    def remove():
        gamma = b.wait(CHECKIN_ID_JS, 10, "Guest Gamma on the roster", args=("Guest Gamma",))
        open_player(b, gamma)
        act(c, b, lambda: b.click(f'[data-checkin-remove="{gamma}"]'), "Guest Gamma is off the list")
        two.reload()
        two.find("#session-name")
        people = people_on_page(two)
        r.note("the second phone now sees: " + json.dumps(people))
        r.check(not any("Guest Gamma" in names for names in people.values()), "Guest Gamma is still on the public list after an organiser took the name off")
    r.step("Take “Guest Gamma” off the list", b, remove, full=True)

    def time_passes():
        c.sql(f"""update public.games g set gather_time = g.gather_time - d.shift, start_time = g.start_time - d.shift, end_time = g.end_time - d.shift,
                    registration_opens_at = g.registration_opens_at - d.shift, registration_closes_at = g.registration_closes_at - d.shift
                  from (select id, (start_time - now()) + interval '50 minutes' as shift from public.games where id = '{pickup}') d where g.id = d.id""")
        r.note("time was moved in SQL: the pickup's kick-off is now 50 minutes ago")
        b.click('[data-checkin-action="reload"]')
        b.wait("return (document.querySelector('[data-checkin-rule]')?.textContent || '').startsWith('The list was locked at kick-off')", 25,
               "the roster after kick-off: the list is locked")
        r.note("the page says: " + re.sub(r"\s+", " ", b.text("[data-checkin-rule]") or "(no rule shown)"))
        r.check(not b.exists("[data-checkin-mark-as]") and not b.exists('[data-checkin-action="all-present"]'),
                "the roster still has attendance buttons: the club does not take roll")
        r.check(not b.exists("[data-checkin-remove]"), "after kick-off a name can still be taken off the list")
        r.note("roster: " + " / ".join(b.js("return [...document.querySelectorAll('[data-checkin-row]')].map((x) => x.querySelector('[data-checkin-line], p').innerText.replace(/\\s+/g, ' ').trim())")))
        counts = b.text("[data-checkin-counts]") or ""
        r.note("counts: " + counts)
        r.check(counts.strip() == "On the list 5 · Played 5", "after kick-off all five on the list should count as played: " + counts)
        two.reload()
        two.wait("return Boolean(document.querySelector('#session-title'))", 20, "the session on the second phone")
        r.check(not two.exists("[data-session-name-form]"), "after kick-off the public page still offers to add a name")
        mine = two.js("return [...document.querySelectorAll('[data-player-line]')].map((e) => e.innerText.replace(/\\s+/g, ' ').trim())")
        r.note("the second phone's own names after kick-off: " + " / ".join(mine))
        on_list = [line for line in mine if " is in" in line or "You're in" in line]
        r.check(bool(on_list) and all("The list is locked." in line for line in on_list), "after kick-off the phone's names that are on the list should say the list is locked")
        r.check(not two.exists('[data-player-line] button'), "after kick-off the phone can still press something for its names")
    r.step("After kick-off the list is locked: nobody is ticked off, nobody can leave", b, time_passes, full=True)

    def finish():
        b.click('[data-checkin-action="preview"]')
        played = b.wait("return document.querySelector('[data-finish-played]')?.textContent.trim()", 25, "the list of who played")
        total = b.text("[data-finish-total]") or ""
        r.note("preview: " + played + " · " + (b.text("[data-finish-not-played]") or "") + " · " + total)
        lines = b.js("return [...document.querySelectorAll('[aria-labelledby=\"finish-title\"] li')].map((li) => li.textContent.replace(/\\s+/g, ' ').trim())")
        r.note("lines: " + " / ".join(lines))
        r.check("(5)" in played and "5 charges" in total and "$40.00" in total, "expected 5 players who played, $8.00 each, $40.00 in total")
        r.check(len(lines) == 5 and not any("not marked" in line or "absent" in line for line in lines), "the preview should list the five on the list, and nobody as absent")
        b.click('[data-checkin-action="finish"]')
        b.wait("return Boolean(document.querySelector('[data-checkin-finished]'))", 30, "the session to be finished")
        rows = json.loads(c.sql(f"""select coalesce(jsonb_agg(jsonb_build_object('who', p.display_name, 'amount', c.amount, 'kind', c.kind,
              'on_an_account', c.account_id is not null) order by p.display_name), '[]')::text
            from public.charges c join public.players p on p.id = c.player_id where c.game_id = '{pickup}' and c.voided_at is null"""))
        r.note("charges in the database: " + json.dumps(rows))
        r.check(len(rows) == 5 and all(float(row["amount"]) == 8 for row in rows), "the database does not hold five charges of 8.00 for this session")
        r.check([row["who"] for row in rows if row["on_an_account"]] == ["Mason Member"], "only Mason Member's charge should be on an account")
        r.note("session status in the database: " + c.sql(f"select status from public.games where id = '{pickup}'"))
        marks = c.sql(f"""select string_agg(t.attendance || ' ' || t.n, ', ' order by t.attendance) from (select attendance, count(*) as n
            from public.game_registrations where game_id = '{pickup}' and status = 'registered' group by attendance) t""")
        r.note("attendance in the database: " + marks)
        r.check(marks == "present 5", "finishing should record everyone on the list as present")
    def nothing_to_finish():
        r.check(not b.exists('[data-checkin-action="preview"]') and not b.exists("#finish-title"),
                "the roster has a Finish section although finishing is switched off")
        r.check(not b.exists('a[href="#/sessions/run"]'), "the roster links to the sessions to finish although finishing is switched off")
        r.note("the roster's links: " + " · ".join(b.js("return [...document.querySelectorAll('.app-sessions-checkin .app-sessions-back a')].map((a) => a.textContent.trim())")))
        r.note("the roster's sections: " + " · ".join(b.js("return [...document.querySelectorAll('.app-sessions-checkin h2')].map((h) => h.textContent.trim())")))
        facts = c.sql(f"select status || ' | charges ' || (select count(*) from public.charges where game_id = '{pickup}') from public.games where id = '{pickup}'")
        r.note("in the database: " + facts)
        r.check(facts.endswith("| charges 0") and not facts.startswith("locked"), "the pickup should be neither finished nor charged for: " + facts)
        here = b.js("return location.hash")
        b.js("location.hash = '#/sessions/run'")
        b.wait("return (document.querySelector('#app h1')?.textContent || '').trim() === 'Page not found'", 15, "the page of sessions to finish to be gone")
        r.note("the address of the sessions to finish now shows: " + (b.text("#app h1") or ""))
        b.js("location.hash = arguments[0]", here)
        b.wait("return document.querySelectorAll('[data-checkin-row]').length > 0", 20, "the roster again")
    if FEATURES["finish_off"]:
        r.step("After kick-off there is nothing to finish: no Finish section, no page of sessions to finish, no charge", b, nothing_to_finish, full=True)
    else:
        r.step("Finish the session: see who played and who is charged, then write it", b, finish, full=True)

    def attendance():
        # Where the database holds names to other clubs' teams, both teams of this pickup were ticked as other
        # clubs', and everybody on it would owe nothing. For the report one of them, White, is the club's own
        # again, as if the organiser had unticked it: the report follows whose a team is now, so the page has
        # players who owe for the session and players who do not. It is put back when the report has been read.
        mixed = FEATURES["report_outside"] and FEATURES["names_db"]
        if mixed:
            c.sql(f"update public.session_teams set outside = false where game_id = '{pickup}' and name = 'White'")
            r.note("in SQL, for this step: White is the club's own team again, Black stays another club's; the teams now: "
                   + c.sql(f"select string_agg(name || case when outside then ' (another club''s)' else ' (the club''s own)' end, ', ' order by slot) "
                           f"from public.session_teams where game_id = '{pickup}'"))
        nav(c, b, "#/admin/attendance")
        if FEATURES["dues_cards"]:
            b.wait("return document.querySelector('[data-report-body]')?.getAttribute('aria-busy') === 'false'", 25, "the quarter")
            b.click("[data-report-dates] > summary")
        b.click('[data-report-form] button[type="submit"]')
        b.wait("return Boolean(document.querySelector('[data-report-players] tbody tr')) && document.querySelector('[data-report-body]').getAttribute('aria-busy') === 'false'", 25, "the attendance tables")
        text = b.js("return document.querySelector('.app-sessions').innerText")
        r.check("Mason Member" in text and "Walker Zed" in text, "the report does not list the people who played")
        r.note("by player: " + " / ".join(b.js("return [...document.querySelectorAll('[data-report-players] tbody tr')].map((tr) => [...tr.children].map((td) => td.textContent.trim()).join(' | '))")))
        if FEATURES["attendance_due"]:
            read = ("return { prices: Object.fromEntries([...document.querySelectorAll('[data-report-price]')].map((i) => [i.dataset.reportPrice, i.value])),"
                    " total: (document.querySelector('[data-report-amount-total]')?.textContent || '').trim(),"
                    " rows: [...document.querySelectorAll('[data-report-players] tbody tr')].map((tr) => tr.querySelector('th').textContent.trim() + ' ' + tr.querySelector('[data-report-amount]').textContent.trim()),"
                    " second: document.querySelector('[data-report-players] tbody tr')?.children[1]?.hasAttribute('data-report-amount') === true,"
                    " fits: (() => { const cell = document.querySelector('[data-report-card-amount]') || document.querySelector('[data-report-amount]'); return cell && cell.offsetWidth > 0 && cell.getBoundingClientRect().right <= window.innerWidth; })() }")
            seen = b.js(read)
            r.note("the prices the page starts from: " + json.dumps(seen["prices"]) + " · amount due in total: " + seen["total"] + " · " + " / ".join(seen["rows"]))
            r.check(seen["prices"].get("pickup") == "8.00" and seen["prices"].get("training") == "5.00", "the prices do not start from the fee list (pickup 8.00, training 5.00)")
            r.check(seen["total"].startswith("$"), "the total of what is owed is not an amount")
            r.check(seen["second"] and seen["fits"], "what is owed is not on the phone's screen beside the name: the table has to be scrolled sideways to see it")
            apart = FEATURES["report_outside"]
            owed = json.loads(c.sql("""select coalesce(jsonb_object_agg(t.who, jsonb_build_array(t.own, t.away)), '{}')::text from (
                select p.display_name as who, count(*) filter (where not coalesce(st.outside, false)) as own,
                       count(*) filter (where coalesce(st.outside, false)) as away
                from public.game_registrations g join public.games s on s.id = g.game_id join public.players p on p.id = g.player_id
                left join public.session_teams st on st.id = g.session_team_id
                where g.status = 'registered' and s.game_type = 'pickup' and s.start_time <= now() and s.status <> 'cancelled' group by p.display_name) t"""))
            r.note("pickups played, from the database, as [on the club's own lists, in another club's team]: " + json.dumps(owed))
            for who, (own, away) in owed.items():
                line = next((row for row in seen["rows"] if row.startswith(who + " ")), "")
                due = own * 8 if apart else (own + away) * 8
                r.check(line.endswith("$" + format(due, ".2f")),
                        f"{who} played {own} pickup(s) on the club's own lists and {away} in another club's team, at $8"
                        + (", and only the club's own are owed for" if apart else "") + f", but the page says: {line}")
            if apart:
                columns = b.js("return [...document.querySelectorAll('[data-report-players] thead th')].map((x) => x.textContent.trim())")
                away_total = sum(away for _, away in owed.values())
                shown = b.js("return [...document.querySelectorAll('[data-report-players] tbody tr')].map((tr) => [tr.querySelector('th').textContent.trim(),"
                             " (tr.querySelector('[data-report-outside]')?.textContent || '').trim(), (tr.querySelector('[data-report-total]')?.textContent || '').trim()])")
                r.note("the table's columns: " + ", ".join(columns) + " · each player's sessions in other clubs' teams and total played: "
                       + " / ".join(f"{name}: {away or '-'} of {total}" for name, away, total in shown))
                r.check(("Other clubs' teams" in columns) == (away_total > 0), "the column for other clubs' teams should be there exactly when somebody played in one")
                if mixed:
                    r.check(any(own for own, _ in owed.values()) and any(away for _, away in owed.values()),
                            "the report should have players on the club's own list and players in another club's team: " + json.dumps(owed))
                if away_total:
                    note = b.text("[data-report-outside-note]") or ""
                    r.note("the page says: " + note)
                    r.check((f"{away_total} outside, collected by other clubs" if FEATURES["dues_cards"] else "in no amount due") in note, "the page does not say that sessions in another club's team are in no amount due")
                    for who, (own, away) in owed.items():
                        row = next((item for item in shown if item[0].startswith(who)), None)
                        r.check(row is not None and row[1] == str(away), f"{who}'s sessions in another club's team should read {away}: {row}")
                    b.shot(r.out / "report-outside.png", True)
            if FEATURES["dues_cards"]:
                r.check(b.text("[data-report-estimate]") == seen["total"], "the estimate must agree with the full table")
                b.shot(r.out / "dues-players.png")
                b.click("[data-report-player] > summary")
                b.shot(r.out / "dues-player-open.png")
                b.click('[data-report-view="sessions"]')
                b.click("[data-report-session] > summary")
                b.shot(r.out / "dues-session-open.png")
                r.check(b.exists('[data-report-download="sessions"]'), "session CSV did not follow the view")
                b.click('[data-report-view="players"]')
                b.click("[data-report-pricing] > summary")
            b.type('[data-report-price="pickup"]', "10")
            after = b.js(read)
            r.note("with pickup at 10: amount due in total: " + after["total"] + " · " + " / ".join(after["rows"]))
            r.check(after["total"] != seen["total"] and after["prices"].get("pickup") == "10", "typing another price did not change what is owed")
            still = c.sql("select string_agg(game_type || ' ' || amount::text, ', ' order by game_type) from public.fee_schedules where effective_to is null")
            r.note("the fee list in the database after typing: " + still)
            r.check("pickup 8" in still, "a price typed on the Attendance page changed the fee list")
        act(c, b, lambda: b.click('[data-report-download="players"]'), "downloaded")
        if mixed:
            c.sql(f"update public.session_teams set outside = true where game_id = '{pickup}' and name = 'White'")
    r.step("Read the attendance report" + (": what each player owes, at the fee list's prices and at a typed price" if FEATURES["attendance_due"] else "") + " and download it", b, attendance, full=True)

    def to_finish():
        nav(c, b, "#/sessions/run")
        b.wait("return document.querySelector('[data-sessions-list], .app-sessions-rows, .app-sessions p') && !document.querySelector('[aria-busy=\"true\"]')", 20, "the list of sessions to finish")
        r.note("sessions to finish: " + (b.js("return [...document.querySelectorAll('[data-run-row] h2')].map((h) => h.textContent.trim()).join(' / ')") or "none"))
        r.check(not b.exists(f'[data-run-row="{pickup}"]'), "the finished pickup is still listed as waiting to be finished")
    if not FEATURES["finish_off"]:
        r.step("Run sessions: the finished pickup is no longer waiting", b, to_finish, full=True)

    def finish_game():
        game = c.ids[c.ids["game"]]
        fee = float(c.sql(f"select public.resolve_game_fee('{game}')") or 0)
        c.sql(f"""update public.games g set gather_time = g.gather_time - d.shift, start_time = g.start_time - d.shift, end_time = g.end_time - d.shift,
                    registration_opens_at = g.registration_opens_at - d.shift, registration_closes_at = g.registration_closes_at - d.shift
                  from (select id, (start_time - now()) + interval '50 minutes' as shift from public.games where id = '{game}') d where g.id = d.id""")
        r.note(f"time was moved in SQL: the game's kick-off is now 50 minutes ago; the fee for this game is {fee:.2f}")
        nav(c, b, "#/sessions/run")
        # The organiser is already on this page (the step before): the list is read again with its Reload button.
        b.click('[data-sessions-action="reload"]')
        b.wait(f"return Boolean(document.querySelector('[data-run-row=\"{game}\"]'))", 25, "the game among the sessions to finish")
        r.note("its row says: " + re.sub(r"\s+", " ", b.text(f'[data-run-row="{game}"]') or ""))
        b.click(f'[data-run-row="{game}"] a')
        b.wait("return document.querySelectorAll('[data-checkin-row]').length", 25, "the game's roster")
        marks = b.js("return [...document.querySelectorAll('[data-checkin-row]')].map((x) => x.querySelector('[data-checkin-line], p').innerText.replace(/\\s+/g, ' ').trim())")
        r.note("on the list: " + ", ".join(marks) + " · " + (b.text("[data-checkin-counts]") or ""))
        r.check(bool(marks) and (b.text("[data-checkin-counts]") or "").strip() == f"On the list {len(marks)} · Played {len(marks)}",
                "after kick-off everyone on the list should count as having played")
        b.click('[data-checkin-action="preview"]')
        played = b.wait("return document.querySelector('[data-finish-played]')?.textContent.trim()", 25, "the list of who played")
        r.note("preview: " + played + " · " + (b.text("[data-finish-fee]") or "") + " · button: " + (b.text('[data-checkin-action="finish"]') or ""))
        r.check(f"({len(marks)})" in played, "everyone on the list should be among those who played")
        if fee == 0:
            r.check(not b.exists("[data-finish-total]"), "a session with no fee set should show no charge")
            r.check((b.text('[data-checkin-action="finish"]') or "").strip() == "Finalise attendance",
                    "with no fee set the button should read “Finalise attendance”")
        b.click('[data-checkin-action="finish"]')
        b.wait("return Boolean(document.querySelector('[data-checkin-finished]'))", 30, "the game to be finished")
        facts = c.sql(f"""select (select status from public.games where id = '{game}') || ' | charges ' ||
              (select count(*) from public.charges where game_id = '{game}') || ' | ' || coalesce((select string_agg(t.attendance || ' ' || t.n, ', ' order by t.attendance)
              from (select attendance, count(*) as n from public.game_registrations where game_id = '{game}' and status = 'registered' group by attendance) t), 'nobody')""")
        r.note("in the database: " + facts)
        if fee == 0:
            r.check(facts == f"locked | charges 0 | present {len(marks)}",
                    "finishing a session with no fee should lock it, write no charge and record everyone on its list as present")
        nav(c, b, "#/admin/attendance")
        if FEATURES["dues_cards"]:
            b.wait("return document.querySelector('[data-report-body]')?.getAttribute('aria-busy') === 'false'", 25, "the quarter")
            b.click("[data-report-dates] > summary")
        b.click('[data-report-form] button[type="submit"]')
        b.wait("return Boolean(document.querySelector('[data-report-sessions] tbody tr'))", 25, "the attendance tables")
        heads = b.js("return [...document.querySelectorAll('[data-report-players] thead th')].map((x) => x.textContent.trim())")
        wanted = ["Player", "Amount due", "Total played"] if FEATURES["attendance_due"] else ["Player", "Total played"]
        r.check(heads[:len(wanted)] == wanted, "the report by player should start with " + ", ".join(wanted) + ": " + ", ".join(heads))
        r.note("by player: " + " / ".join(b.js("return [...document.querySelectorAll('[data-report-players] tbody tr')].map((tr) => [...tr.children].map((td) => td.textContent.replace(/\\s+/g, ' ').trim()).join(' | '))")))
        r.note("by session: " + " / ".join(b.js("return [...document.querySelectorAll('[data-report-sessions] tbody tr')].map((tr) => [...tr.children].map((td) => td.textContent.replace(/\\s+/g, ' ').trim()).join(' | '))")))
    def game_counts():
        game = c.ids[c.ids["game"]]
        title = c.ids["game"]
        c.sql(f"""update public.games g set gather_time = g.gather_time - d.shift, start_time = g.start_time - d.shift, end_time = g.end_time - d.shift,
                    registration_opens_at = g.registration_opens_at - d.shift, registration_closes_at = g.registration_closes_at - d.shift
                  from (select id, (start_time - now()) + interval '50 minutes' as shift from public.games where id = '{game}') d where g.id = d.id""")
        r.note("time was moved in SQL: the game's kick-off is now 50 minutes ago; nobody finishes it")
        nav(c, b, "#/admin/attendance")
        if FEATURES["dues_cards"]:
            b.wait("return document.querySelector('[data-report-body]')?.getAttribute('aria-busy') === 'false'", 25, "the quarter")
            b.click("[data-report-dates] > summary")
        b.click('[data-report-form] button[type="submit"]')
        b.wait("return Boolean(document.querySelector('[data-report-sessions] tbody tr')) && document.querySelector('[data-report-body]').getAttribute('aria-busy') === 'false'",
               25, "the attendance tables")
        summary = (b.text("[data-report-summary]") or "").strip()
        r.note("the page says: " + summary)
        r.check("finished" not in summary, "the Attendance page still speaks of finishing: " + summary)
        rows = b.js("return [...document.querySelectorAll('[data-report-sessions] tbody tr')].map((tr) => [...tr.children].map((td) => td.textContent.replace(/\\s+/g, ' ').trim()))")
        r.note("by session: " + " / ".join(" | ".join(row) for row in rows))
        mine = next((row for row in rows if row[1].startswith(title)), None)
        r.check(mine is not None and int(mine[2]) > 0 and mine[2] == mine[3] and ", not " not in mine[1],
                "the game that kicked off should count everyone on its list as having played, and not be called unfinished: " + str(mine))
        facts = c.sql(f"select status || ' | charges ' || (select count(*) from public.charges where game_id = '{game}') from public.games where id = '{game}'")
        r.note("in the database: " + facts)
        r.check(facts.endswith("| charges 0") and not facts.startswith("locked"), "the game should be neither finished nor charged for: " + facts)
        if FEATURES["due_off"]:
            # The list of sessions, for this admin. The database would list the game as waiting to be finished; nobody
            # finishes sessions, so the list must not say so, nor lead to the page that is not there.
            started = c.sql("select count(*) from public.games where start_time < now() and status in ('published','reg_closed') and attendance_locked_at is null")
            nav(c, b, "#/sessions")
            time.sleep(1.5)   # what the list would say above itself is asked for after the list is drawn
            due = b.js("return { text: (document.querySelector('[data-sessions-due]')?.textContent || '').replace(/\\s+/g, ' ').trim(),"
                       " link: Boolean(document.querySelector('#app a[href=\"#/sessions/run\"]')), heading: document.querySelector('#app h1')?.textContent.trim() }")
            r.note(f"the list of sessions for this admin, with {started} session(s) that kicked off and that nobody finished: above the list it says “{due['text']}”;"
                   f" a link to the page of sessions to finish: {due['link']}")
            r.check(int(started) >= 1 and due["heading"] == "Sessions", "the list of sessions was not opened with a session that has kicked off")
            r.check(due["text"] == "" and not due["link"], "the list says that sessions are waiting to be finished, though nobody finishes sessions")
            b.get(APP + "#/sessions/run")
            gone = b.wait("return document.querySelector('#app h1')?.textContent.trim() || ''", 20, "the page of sessions to finish")
            r.note("the address of the page of sessions to finish answers: " + gone)
            r.check(gone == "Page not found", "the page of sessions to finish is there although sessions are not finished one by one")
            nav(c, b, "#/sessions")
            b.js("window.scrollTo({ top: 0, behavior: 'instant' })")
            scroll_settled(b)
            b.shot(r.out / "due-off.png")
    if FEATURES["finish_off"]:
        r.step("A game with no fee set: the list is the attendance, nobody finishes it, the report counts it", b, game_counts, full=True)
    else:
        r.step("A game with no fee set: the list is the attendance, finishing writes no charge, the report counts it", b, finish_game, full=True)


def admins(c):
    r, b, m = c.report, c.phone("organiser"), c.phone("member")
    holder = {}

    by_player = FEATURES["admin_by_player"]
    MENU_JS = "return [...document.querySelectorAll('#app-nav .app-nav-list a[href^=\"#/\"]')].map((a) => a.textContent.trim())"
    MEMBER_MENU = ["Sessions", "My identity"] if FEATURES["slim_top"] else ["Home", "Sessions", "My identity"]

    if FEATURES["manage_menu"]:
        def member_manage():
            if FEATURES["manage_one"]:
                menu = m.js(MENU_JS)
                r.note("a member's menu: " + " · ".join(menu))
                r.check(menu == MEMBER_MENU, "a member who is not an admin does not have exactly Sessions and My identity in the menu")
                m.js("location.hash = '#/manage'")
                said = m.wait("const e = document.querySelector('[data-pickup-error]'); return e && !e.hidden ? e.textContent.trim() : ''", 20,
                              "the page to say that this account manages nothing")
                r.note("Manage, opened by its address by a member who manages nothing, says: " + said)
                r.check(not m.exists("[data-manage-links]"), "a member who is not an admin is shown the links to the admin pages")
                r.check(not m.exists(".app-pickup-row"), "a member who manages nothing is shown sessions to manage")
                return
            if FEATURES["slim_top"]:
                menu = m.js(MENU_JS)
                r.note("a member's menu: " + " · ".join(menu))
                r.check(menu == MEMBER_MENU, "a member who is not an admin does not have exactly Sessions and My identity in the menu")
                m.js("location.hash = '#/manage'")
            else:
                m.click('#app-nav a[href="#/"]')
                m.find('.app-home-links a[href="#/manage"]')
                menu = m.js(MENU_JS)
                r.note("a member's menu: " + " · ".join(menu))
                r.check(menu == MEMBER_MENU, "a member who is not an admin does not have exactly three entries in the menu")
                r.note("the home page's line: " + re.sub(r"\s+", " ", m.js("return document.querySelector('.app-home-links a[href=\"#/manage\"]').closest('li').innerText")))
                m.click('.app-home-links a[href="#/manage"]')
            m.wait("return Boolean(document.querySelector('[data-manage]'))", 20, "the Manage page")
            places = m.js("return [...document.querySelectorAll('[data-manage] .app-manage-list a')].map((a) => a.textContent.trim())")
            r.note("the member's Manage page: " + " · ".join(places) + " · " + (m.text("[data-manage-note]") or "(no note)"))
            r.check(places == ["Manage sessions", "Run sessions"], "a member who is not an admin does not have exactly the two places on Manage")
            r.check(m.exists("[data-manage-note]"), "the page does not say whom these places are for")
        r.step("A member who is not an admin: two entries in the menu; Manage, opened by its address, has nothing for them" if FEATURES["manage_one"]
               else "A member who is not an admin: two entries in the menu; Manage, opened by its address, has two places" if FEATURES["slim_top"]
               else "A member who is not an admin: three entries in the menu; the home page leads to Manage, with two places", m, member_manage, full=True)

    def find():
        nav(c, b, "#/admin/admins")
        b.wait("return Boolean(document.querySelector('[data-admins-list] li, [data-admins-list] p'))", 20, "the list of admins")
        r.note("current admins: " + " / ".join(b.js("return [...document.querySelectorAll('[data-admins-list] li')].map((li) => li.innerText.replace(/\\s+/g, ' ').trim())")))
        r.check(b.exists("[data-admin-self]") and not b.exists("[data-admin-remove]"), "the only admin should be marked “you”, with no Remove button")
        if by_player:
            r.check("Olive Organiser" in (b.text("[data-admins-list]") or ""), "the admin is not listed by the name on the sign-up lists")
        # Where the tree finds accounts that way: by the name on the sign-up lists. The member's email does not hold it.
        typed = "mason" if by_player else "member"
        b.type("#admins-q", typed)
        if FEATURES["typed_search"]:
            # No button is pressed: the results come a moment after the last key.
            holder["id"] = b.wait("return document.querySelector('[data-admin-add]')?.dataset.adminAdd", 20, "the account in the results, with no button pressed")
            typed_field(r, b, "#admins-q", typed)
        else:
            b.click('[data-admins-search] button[type="submit"]')
            holder["id"] = b.wait("return document.querySelector('[data-admin-add]')?.dataset.adminAdd", 20, "the account in the search results")
        r.note(f"typed “{typed}”; search result: " + b.text("[data-admins-results]").replace("\n", " "))
        if by_player:
            r.check(b.js("return document.querySelectorAll('[data-admins-results] [data-admin-account]').length") == 1, "the name did not find exactly one account")
            r.check(b.text(f'[data-admin-add="{holder["id"]}"]') == "Make Mason Member an admin", "the account is not offered by its player's name")
    r.step("Admins: find the member's account" + (" by the name on the sign-up lists" if by_player else " (by email: the tree finds no account by a player's name)")
           + (", by typing alone: no button is pressed" if FEATURES["typed_search"] else ""), b, find, full=True)

    def make():
        fine, said = act(c, b, lambda: b.click(f'[data-admin-add="{holder["id"]}"]'))
        if by_player:
            r.check(fine and said == "Mason Member is now an admin.", "the page did not name the new admin by the player's name: " + str(said))
        b.wait("return document.querySelectorAll('[data-admins-list] li').length === 2", 20, "two admins on the list")
        r.note("admins now: " + " / ".join(b.js("return [...document.querySelectorAll('[data-admins-list] li')].map((li) => li.innerText.replace(/\\s+/g, ' ').trim())")))
    r.step("Make that account an admin", b, make, full=True)

    def refreshed():
        if FEATURES["manage_menu"]:
            menu = m.js("return [...document.querySelectorAll('#app-nav .app-nav-list a[href^=\"#/\"]')].map((a) => a.textContent.trim())")
            r.note("before refreshing, the member's menu: " + " · ".join(menu))
            r.check(menu == MEMBER_MENU, "a member who is not an admin does not have exactly the member's entries in the menu")
        refresh_access(c, m)
        admin_places(m, True, "the admin pages on the member's phone")
        if FEATURES["manage_menu"]:
            r.note("after refreshing, the menu: " + " · ".join(m.js("return [...document.querySelectorAll('#app-nav .app-nav-list a[href^=\"#/\"]')].map((a) => a.textContent.trim())"))
                   + " · the Manage page: " + " · ".join(m.js("return [...document.querySelectorAll('[data-manage-links] a, [data-manage] .app-manage-list a')].map((a) => a.textContent.trim())")))
        nav(c, m, "#/admin/admins")
        m.wait("return document.querySelectorAll('[data-admins-list] li').length === 2", 20, "two admins on the list")
        r.note("the member sees: " + " / ".join(m.js("return [...document.querySelectorAll('[data-admins-list] li')].map((li) => li.innerText.replace(/\\s+/g, ' ').trim())")))
        own = m.js("return document.querySelector('[data-admin-self]')?.closest('li').dataset.adminAccount")
        r.check(own == holder["id"] and not m.exists(f'[data-admin-remove="{own}"]'), "an admin must not be offered to remove their own admin role")
    r.step("The member taps Refresh my access and now has the admin pages", m, refreshed, full=True)

    def remove():
        act(c, b, lambda: b.click(f'[data-admin-remove="{holder["id"]}"]'))
        b.wait("return document.querySelectorAll('[data-admins-list] li').length === 1", 20, "one admin on the list")
        refresh_access(c, m)
        if FEATURES["manage_menu"]:
            # The member is on the Admins page: it is taken away, and Manage is back to its two places.
            m.wait("return (document.querySelector('#app h1')?.textContent || '').trim() === 'You do not have access'", 25, "the Admins page to be taken away")
            r.note("the member's page now: " + (m.text("#app h1") or ""))
            admin_places(m, False, "Manage to leave the member's menu")
            r.note("the member's menu now: " + " · ".join(m.js("return [...document.querySelectorAll('#app-nav .app-nav-list a[href^=\"#/\"]')].map((a) => a.textContent.trim())")))
        else:
            m.wait("return !document.querySelector('#app-nav a[href=\"#/admin/admins\"]')", 25, "the admin links to leave the member's menu")
            r.note("the member's page now: " + (m.text("#app h1") or ""))
    r.step("Remove the role again; the member's admin pages go away", b, remove, full=True)

    if FEATURES["typed_search"]:
        def verify():
            nav(c, b, "#/admin/verify")
            b.wait("return document.querySelector('[data-verification-list]')?.getAttribute('aria-busy') === 'false'", 25, "the queue of identities")
            r.note("the page opens with: " + (b.text("#verification-results-title") or ""))
            b.type("#verification-search", "mason")
            title = b.wait("const t = document.querySelector('#verification-results-title').textContent.trim(); return t.startsWith('Name results') ? t : '';", 20,
                           "the names found, with no button pressed")
            rows = b.js("return [...document.querySelectorAll('.app-verification-row h3')].map((h) => h.textContent.trim())")
            r.note(f"the list is now “{title}”: " + (" / ".join(rows) or "(nobody)"))
            r.check("Mason Member" in rows, "typing “mason” did not find Mason Member")
            typed_field(r, b, "#verification-search", "mason")
        r.step("Verify players: type part of a name, press nothing: the names appear", b, verify, full=True)


def weekly(c):
    """What an organiser does every week: copy last week's session, and call one off."""
    r, b, m = c.report, c.phone("organiser"), c.phone("member")
    title = "Thursday pickup, next week"

    def copy():
        nav(c, b, "#/manage/pickup")
        b.click(row_button(b, "Thursday pickup", "copy", c.ids["Thursday pickup"], 20, "“Thursday pickup” with a Copy button"))
        b.find("[data-pickup-copy-note]")
        r.note("the page says: " + b.text("[data-pickup-copy-note]"))
        form = "[data-pickup-form] "
        seen = b.js("const f = document.querySelector('[data-pickup-form]');"
                    " return { type: f.elements.namedItem('game_type').value, title: f.elements.namedItem('title').value,"
                    " start: f.elements.namedItem('start_time').value, field: f.elements.namedItem('field_label').value, kit: f.elements.namedItem('kit_color').value,"
                    " teams: [...f.querySelectorAll('[data-team-name]')].map((n, at) => n.value + ' ' + f.querySelectorAll('[data-team-capacity]')[at].value) }")
        r.note("the form is filled with: " + json.dumps(seen))
        r.check(seen["type"] == "pickup" and seen["title"] == "Thursday pickup" and seen["field"] == "Fair Oaks Park Field 2" and seen["kit"] == "Black or white",
                "the copy does not carry the type, title, field and kit of the session it was copied from")
        r.check(len(seen["teams"]) == 2 and seen["teams"][0].startswith("Black") and seen["teams"][1].startswith("White"), "the copy does not carry the two teams")
        if seen["teams"] != ["Black 2", "White 2"]:
            r.note("to know: the copy carries the limits as they are now (raised when the organiser added players to full teams), not the 2 and 2 the session was created with")
            r.check("check the limits" in (b.text("[data-pickup-copy-note]") or ""), "the copy note does not tell the organiser to check the team limits")
        was = c.sql(f"select to_char(start_time at time zone '{ZONE}' + interval '7 days', 'YYYY-MM-DD\"T\"HH24:MI') from public.games where id = '{c.ids['Thursday pickup']}'")
        r.check(seen["start"][:16] == was, f"the copy's kick-off is {seen['start']}; one week after the original is {was}")
        b.type(form + '[name="title"]', title)
        b.click('[data-pickup-form] button[type="submit"]')
        pickup_wait(c, b, "Draft saved")
        publish(c, b, title)
    r.step("Copy last week's pickup to a new date, with its teams, and publish it", b, copy, full=True)

    def sees_copy():
        nav(c, m, "#/sessions")
        open_session(c, m, title)
        people = people_on_page(m)
        r.note("the member sees: " + (m.text("[data-session-places]") or "") + " · " + json.dumps(people))
        r.check(len(teams_on_page(m)) == 2, "the copied pickup does not show two teams")
        m.reload()
        r.note("after reloading the page the member is still signed in as: " + signed_in(m))
    r.step("The member finds next week's pickup with empty teams; a reload keeps them signed in", m, sees_copy, full=True)

    def call_off():
        nav(c, b, "#/manage/pickup")
        b.click(row_button(b, "Tuesday training", "cancel", c.ids["Tuesday training"], 20, "“Tuesday training” with a Cancel button"))
        b.type('[data-pickup-transition] [name="reason"]', "Field closed after the rain")
        b.click('[data-pickup-transition] button[type="submit"]')
        pickup_wait(c, b, "Game cancelled")
        # What can be done with a cancelled session: its card, with "More" opened.
        if FEATURES["desk_groups"]:
            # The transition should return to the changed card, not merely hide it in another filter.
            desk_ready(b)
            r.check(b.exists('[data-pickup-group="past"][aria-pressed="true"]'), "cancellation did not select Past & cancelled")
            card = f'[data-pickup-row="{c.ids["Tuesday training"]}"]'
            b.click(card + " [data-pickup-more] > summary")
            more = b.wait("const d = document.querySelector(arguments[0] + ' [data-pickup-more][open]');"
                          " return d && [...d.querySelectorAll('button')].map(x => x.textContent.trim())", 5,
                          "More on the cancelled training", args=(card,))
        else:
            more = b.js("const row = document.querySelector(`[data-pickup-row=\"${arguments[0]}\"]`); const d = row ? row.querySelector('[data-pickup-more]') : null;"
                        " if (!d) return null; for (let x = d; x; x = x.parentElement ? x.parentElement.closest('details') : null) x.open = true;"
                        " row.scrollIntoView({ block: 'center', behavior: 'instant' }); return [...d.querySelectorAll('button')].map((x) => x.textContent.trim())", c.ids["Tuesday training"])
        scroll_settled(b)
        r.note("under More on the cancelled session's card: " + (" / ".join(more) if more else "the card has no More"))
        if FEATURES["delete_cancelled"]:
            r.check(bool(more) and more[-1] == "Delete game", "a cancelled session's card does not end its More with Delete game")
        b.shot(r.out / "cancelled-more.png")
    r.step("Call the training off, with a reason", b, call_off, full=True)

    def sees_cancelled():
        nav(c, m, "#/sessions")
        m.wait("return document.querySelector('[data-sessions-list]')?.getAttribute('aria-busy') === 'false'", 20, "the list")
        rows = m.js("return [...document.querySelectorAll('[data-session-row]')].map((x) => x.innerText.replace(/\\s+/g, ' ').trim())")
        on_list = next((row for row in rows if "Tuesday training" in row), None)
        r.note("the list now: " + (on_list if on_list else "the training is no longer listed"))
        r.check(bool(on_list) and "Cancelled: Field closed after the rain" in on_list and "had a place" in on_list,
                "a cancelled session the member had signed up for should stay on the list, marked as cancelled, until its kick-off")
        m.get(APP + f"#/sessions/{c.ids['Tuesday training']}")
        said = m.wait("return document.querySelector('[data-session-cancelled]')?.textContent.trim()", 20, "the page to say the session is cancelled")
        r.note("the session's page says: " + said)
        r.check("Field closed after the rain" in said, "the reason is not shown")
        # (The sign-up's sheet has a button that closes it: that one is not a way to sign up or to cancel.)
        buttons = m.js("return [...document.querySelectorAll('[aria-labelledby=\"session-sign-up-title\"] button:not([data-session-sheet-close])')].map((x) => x.textContent.trim())")
        r.note("buttons in the sign-up part: " + (", ".join(buttons) or "none"))
        if FEATURES["session_bar"]:
            r.note("the page's one button says: " + re.sub(r"\s+", " ", m.text("[data-session-bar-main], [data-session-sheet-open]") or "nothing"))
        r.check(not buttons and not m.exists("[data-session-name-form]"), "a cancelled session still offers a sign-up or cancel button")
        part = re.sub(r"\s+", " ", m.text('[aria-labelledby="session-sign-up-title"]') or "")
        r.note("sign-up part: " + part)
        r.check("You're in" not in part and "had a place" in part, "the page of a cancelled session still tells a signed-up member “You're in”")
    r.step("The member sees the training is cancelled, with the reason, and nothing to press", m, sees_cancelled, full=True)

    if FEATURES["delete_cancelled"]:
        training = c.ids["Tuesday training"]
        state_sql = ("select (select count(*) from public.games where id = '{0}') || ' session | ' || "
                     "(select count(*) from public.game_registrations where game_id = '{0}') || ' sign-ups | ' || "
                     "(select count(*) from public.session_teams where game_id = '{0}') || ' teams | ' || "
                     "(select count(*) from public.players) || ' players in all'").format(training)
        if FEATURES["archive_deleted"]:
            state_sql += " || ' | archived: ' || coalesce((select (archived_at is not null)::text from public.games where id = '{0}'), 'no such session')".format(training)
        sentence = ("After this nobody sees the game: it is on no list and its page does not open. The game and its sign-up list are kept as archived. No screen brings it back."
                    if FEATURES["archive_deleted"] else
                    "This removes the game and its sign-up list for good. It cannot be undone. Players and their accounts are not touched.")

        def delete_cancelled():
            nav(c, b, "#/manage/pickup")
            before = c.sql(state_sql)
            b.click(row_button(b, "Tuesday training", "delete", training, 20, "the cancelled “Tuesday training” with a Delete button"))
            b.find("[data-pickup-transition]")
            # The step opens above the list, and the button that was pressed is further down. The app puts the keyboard
            # in the step, which brings it on the screen: a person who pressed the button must see the question.
            scroll_settled(b)
            where = b.js("const p = document.querySelector('[data-pickup-editor]').getBoundingClientRect();"
                         " const f = document.querySelector('[data-pickup-transition] button[type=\"submit\"]').getBoundingClientRect();"
                         " return { top: Math.round(p.top), confirm: Math.round(f.bottom), screen: innerHeight }")
            r.note(f"after pressing Delete game the step's top is {where['top']} px down the screen and its Confirm button ends at {where['confirm']} px, of {where['screen']}")
            r.check(0 <= where["top"] < where["screen"] and 0 < where["confirm"] <= where["screen"],
                    "pressing Delete game opened the step, but its heading and its Confirm button are not both on the screen")
            step = b.js("const p = document.querySelector('[data-pickup-editor]'); return { heading: (p.querySelector('h2')?.textContent || '').trim(),"
                        " text: p.innerText.replace(/\\s+/g, ' ').trim(),"
                        " buttons: [...p.querySelectorAll('form fieldset button')].map((x) => x.textContent.trim()),"
                        " reason: Boolean(p.querySelector('[name=\"reason\"]')) }")
            r.note("before, in the database: " + before + " · the step: " + step["heading"] + " · its buttons: " + " / ".join(step["buttons"]))
            r.check(before.startswith("1 session | ") and int(before.split(" | ")[1].split()[0]) >= 1,
                    "the cancelled training should still be there with the member's sign-up before it is deleted")
            r.check(step["heading"] == "Delete game: Tuesday training", "the step does not name the session it deletes")
            r.check(sentence in step["text"], "the step does not say what deleting does: " + step["text"][:200])
            r.check(step["buttons"] == ["Confirm deletion", "Go back without changing the game"] and not step["reason"],
                    "the step should have Confirm deletion and Go back, and ask for no reason")
            r.check(c.sql(state_sql) == before, "opening the step changed something in the database")
            b.shot(r.out / "delete-step.png")
            b.click('[data-pickup-transition] button[type="submit"]')
            pickup_wait(c, b, "Game deleted")
            b.wait("return !document.querySelector(`[data-pickup-row=\"${arguments[0]}\"]`)", 20, "the cancelled session's card to be gone", args=(training,))
            after = c.sql(state_sql)
            r.note("after, in the database: " + after)
            if FEATURES["archive_deleted"]:
                # Deleting archives: the session, its sign-ups and its teams are all there, and the session is marked.
                r.check(before.endswith(" | archived: false") and after == before.replace(" | archived: false", " | archived: true"),
                        "the session should be kept with its sign-ups and its teams, marked archived, and nothing else changed")
                logged = c.sql("select count(*) || ' | by the organiser: ' || coalesce(bool_and(a.actor_id = (select u.id from auth.users u where u.email = '" + ORGANISER + "'))::text, 'nobody')"
                               " || ' | ' || coalesce(max(a.before ->> 'title'), '-') || ' | ' || coalesce(max(a.after ->> 'status'), '-')"
                               " || ' | archived before: ' || coalesce(bool_or(a.before ->> 'archived_at' is not null)::text, '-')"
                               " || ' | archived after: ' || coalesce(bool_and(a.after ->> 'archived_at' is not null)::text, '-')"
                               " from public.audit_log a where a.table_name = 'games' and a.action = 'update' and a.row_id = '" + training + "'")
                r.note("the audit log, for that session: " + logged)
                r.check(logged == "1 | by the organiser: true | Tuesday training | cancelled | archived before: false | archived after: true",
                        "the audit log should hold one entry: who archived the session, and the session before and after")
                removed = c.sql("select count(*) from public.audit_log a where a.action = 'delete' and a.table_name = 'games'")
                r.check(removed == "0", "the audit log says a session was removed")
            else:
                r.check(after.startswith("0 session | 0 sign-ups | 0 teams | ") and after.split(" | ")[-1] == before.split(" | ")[-1],
                        "the session, its sign-ups and its teams should be gone, and every player still there")
                logged = c.sql("select count(*) || ' | by the organiser: ' || coalesce(bool_and(a.actor_id = (select u.id from auth.users u where u.email = '" + ORGANISER + "'))::text, 'nobody')"
                               " || ' | ' || coalesce(max(a.before ->> 'title'), '-') || ' | ' || coalesce(max(a.before ->> 'status'), '-')"
                               " from public.audit_log a where a.table_name = 'games' and a.action = 'delete' and a.row_id = '" + training + "'")
                r.note("the audit log, for that session: " + logged)
                r.check(logged == "1 | by the organiser: true | Tuesday training | cancelled", "the audit log should hold one entry: who deleted the session, and what it was")
            scroll_settled(b)
            b.shot(r.out / "delete-done.png")
        r.step("Delete the cancelled training: the step says nobody will see it and that it is kept; its card is gone, and the database keeps it, archived, with its sign-ups"
               if FEATURES["archive_deleted"] else
               "Delete the cancelled training: the step says what goes and what stays; the card, its sign-ups and its teams are gone, the players are not",
               b, delete_cancelled, full=True)

        def member_after_delete():
            nav(c, m, "#/sessions")
            m.wait("return document.querySelector('[data-sessions-list]')?.getAttribute('aria-busy') === 'false'", 20, "the list")
            rows = m.js("return [...document.querySelectorAll('[data-session-row]')].map((x) => x.innerText.replace(/\\s+/g, ' ').trim())")
            r.note("the member's list now has: " + (" / ".join(row[:60] for row in rows) or "no session"))
            r.check(not any("Tuesday training" in row for row in rows), "the deleted training is still on the member's list")
            m.get(APP + f"#/sessions/{training}")
            said = m.wait("const e = document.querySelector('.app-sessions [data-sessions-error]:not([hidden])'); return e ? e.textContent.trim() : ''", 20,
                          "the page to say that the session is not there")
            r.note("the deleted session's page says: " + said)
            r.check(said == "This session is not available. It may have been removed.", "the page of a deleted session does not say that it is not available")
            r.check(not m.exists("[data-session-facts]") and not m.exists('[aria-labelledby="session-sign-up-title"] button'),
                    "the page of a deleted session still shows the session or a button")
        r.step("The member no longer finds the training: it is off their list, and its page says it is not available", m, member_after_delete, full=True)

        if FEATURES["archive_deleted"]:
            def organiser_after_delete():
                b.get(APP + "#/manage/pickup")
                b.reload()
                b.wait("return Boolean(document.querySelector('[data-pickup-list] .app-pickup-row'))", 30, "Manage sessions after a reload")
                titles, listed = [], []
                # An absent card in the default filter proves nothing. Read every nonempty
                # group on every page, keeping the old all-in-one list on older trees.
                for _ in (desk_groups(b) if FEATURES["desk_groups"] else [None]):
                    titles.extend(b.js("return [...document.querySelectorAll('.app-pickup-row h3')].map((x) => x.textContent.trim())"))
                    listed.extend(b.js("return [...document.querySelectorAll('.app-pickup-row[data-pickup-row]')].map((x) => x.getAttribute('data-pickup-row'))"))
                if FEATURES["desk_groups"]:
                    r.check(len(set(listed)) == len(listed) and c.ids["Thursday pickup"] in listed and NEXT_PICKUP in titles,
                            "the status filters lost or repeated a session across groups or pages")
                r.note("Manage sessions after a reload: " + " / ".join(titles))
                # By its id, not by its title. Late in the evening the app suggests next week's training (a weekly
                # session is suggested from eight days before it starts), and the Organiser journey creates what is
                # suggested: a draft of the same title, which is not the training that was deleted.
                r.check(training not in listed and len(listed) == len(titles), "the deleted training is back on Manage sessions after a reload")
                b.get(APP + f"#/sessions/{training}")
                said = b.wait("const e = document.querySelector('.app-sessions [data-sessions-error]:not([hidden])'); return e ? e.textContent.trim() : ''", 20,
                              "the page to say that the session is not there")
                r.note("the deleted session's page, for the organiser who is an admin: " + said)
                r.check(said == "This session is not available. It may have been removed.", "an admin still opens the page of a deleted session")
                kept = c.sql(state_sql)
                r.note("in the database, still: " + kept)
                r.check(kept.endswith(" | archived: true") and kept.startswith("1 session | "), "the archived session should still be in the database")
            r.step("After a reload the organiser, who is an admin, does not find it either: not on Manage sessions, not by its address; the database still has it",
                   b, organiser_after_delete, full=True)


FIELD_JS = ("const f = document.querySelector(arguments[0]); return { keyboard: document.activeElement === f, text: f.value, off: f.disabled,"
            " bar: (document.querySelector('[data-sessions-status]')?.textContent || '').trim(),"
            " problem: [...document.querySelectorAll('[data-sessions-error]:not([hidden]), [data-verification-error]:not([hidden])')].map((e) => e.textContent.trim()).join(' ') };")


def typed_field(r, b, css, text):
    """After a search that typing ran: the field still has the keyboard and its text, and no message came up."""
    state = b.js(FIELD_JS, css)
    r.note(f"typed “{text}” and pressed nothing; the field afterwards: " + json.dumps(state))
    r.check(state["keyboard"] and state["text"] == text and not state["off"], "after the results came the field lost the keyboard or its text")
    r.check(state["bar"] == "" and state["problem"] == "", "a message came up while typing: " + (state["bar"] or state["problem"]))


CONFIRM_JS = ("const s = document.querySelector('[data-sign-in-confirm]'); if (!s) return null;"
              " return { heading: s.querySelector('#app-sign-in-confirm-title')?.textContent.trim(),"
              " buttons: [...s.querySelectorAll('button')].map((b) => b.textContent.trim() + (b.disabled ? ' (off)' : '')),"
              " forms: document.querySelectorAll('#app form').length, text: s.textContent.replace(/\\s+/g, ' ').trim(),"
              " address: location.pathname + location.search + location.hash };")


def link_anywhere(c, x, y, holder):
    """The email's link in a browser that did not ask for it: one button, and nothing is used until it is pressed."""
    r = c.report

    def opens():
        link = mail_link(holder["mail"])
        r.check(bool(link) and "token_hash=" in link, "the email's link does not carry the key's hash: " + masked(link))
        open_link(y, link, press=False)
        page = y.js(CONFIRM_JS)
        r.note(f"the other browser shows “{page['heading']}” · buttons: {' / '.join(page['buttons'])} · forms on the page: {page['forms']}")
        r.note("its address is now: " + page["address"])
        r.check(page["heading"] == "Finish signing in" and page["buttons"] == ["Sign in here", "Sign in another way"] and page["forms"] == 0,
                "the page the link opens is not the one button")
        r.check("token_hash" not in page["address"] and page["address"].endswith("#/sign-in"), "the key stayed in the address")
        r.check("go back to it and type the code from the same email" in page["text"], "the page does not say where the code goes")
        r.check(not y.exists(".app-user"), "the other browser is signed in before the button was pressed")
    r.step("The mail app opens the link in another browser: one button, and nothing is used yet", y, opens, full=True)

    def chinese():
        open_link(y, mail_link(holder["mail"], "zh"), press=False)
        page = y.js(CONFIRM_JS)
        r.note(f"the email's Chinese link shows “{page['heading']}” · buttons: {' / '.join(page['buttons'])}")
        r.check(page["heading"] == "完成登录" and page["buttons"] == ["在这里登录", "换一种方式登录"], "the page is not in Chinese after the email's Chinese link")
        r.check(not re.search(r"[A-Za-z]{4,}", page["text"].replace("CalBlue", "")), "English words are left on the Chinese page: " + page["text"][:200])
    r.step("The same email's Chinese link: the same page in Chinese (opening the link again is fine: nothing was used)", y, chinese, full=True)

    def code_still_works():
        answer = type_code(c, x, WENDY, mail_code(holder["mail"]) or "")
        r.note("typing the code from that same email, after its link was opened elsewhere twice and never pressed: "
               + ("signed in as " + answer[3:] if answer.startswith("IN:") else "refused: " + answer[2:]))
        r.check(answer.startswith("IN:"), "the code was refused although the link's button was never pressed")
    r.step("Back in the chat app's browser: the code from that same email still signs in", x, code_still_works, full=True)

    def spent():
        open_link(y, mail_link(holder["mail"]))   # the English link again, and this time the button
        said = y.wait("if (document.querySelector('[data-sign-in-confirm]')) return '';"
                      " const u = document.querySelector('.app-user'); if (u) return 'IN:' + u.textContent.trim();"
                      " const e = document.querySelector('.app-sign-in [role=\"alert\"]:not([hidden])');"
                      " return e && e.textContent.trim() ? 'E:' + e.textContent.replace(/\\s+/g, ' ').trim() : '';", 30, "the button to be answered")
        r.note("the other browser, pressing the button after the code was used: " + (said[2:] if said.startswith("E:") else "SIGNED IN as " + said[3:]))
        r.check(said.startswith("E:That sign-in link has been used already or has expired."), "a link whose code was used was expected to be refused, with the reason")
        r.check(y.exists('[data-sign-in-tab="code"], [data-sign-in-by-code]'), "after a refused link the ordinary sign-in page was expected")
        r.check(not y.exists(".app-user"), "the other browser is signed in by a link whose code was used")
    r.step("In the other browser, the button of that email now: its key was used by the code, and the ordinary page says so", y, spent, full=True)

    def other_signs_in():
        sign_out(c, x)
        x.get(APP + "?preview=sessions#/sign-in")
        sign_in_ready(x)
        holder["second"] = request_email(c, x, WENDY)
        r.check(holder["second"]["subject"] == TEMPLATES["magic_link"][0], f"a returning address was expected to get “{TEMPLATES['magic_link'][0]}”, got “{holder['second']['subject']}”")
        open_link(y, mail_link(holder["second"]))
        r.note("the other browser, after the button: signed in as " + signed_in(y))
        r.note("it lands on: " + y.js("return location.pathname + location.search + location.hash"))
        r.check(y.js("return location.hash") in ("#/", ""), "a browser that did not ask was expected to land on the home page")
    r.step("A new email for the same address; its button is pressed in the browser that never asked: that browser is signed in", y, other_signs_in, full=True)

    def code_refused():
        answer = type_code(c, x, WENDY, mail_code(holder["second"]) or "")
        r.note("typing that email's code after its link signed in elsewhere: " + ("SIGNED IN as " + answer[3:] if answer.startswith("IN:") else "refused: " + answer[2:]))
        r.check(answer.startswith("E:That code did not work."), "the code of an email whose link signed in was expected to be refused")
    r.step("Back in the chat app's browser: that email's code is used up, and the page says why", x, code_refused, full=True)

    def already():
        # The browser that is signed in opens a link: its account stays, and the page says the link was not used.
        y.get(mail_link(holder["second"]))
        note = y.wait("return document.querySelector('[data-sign-in-link-unused]')?.textContent.trim() || ''", 30, "the signed-in page to answer")
        r.note("a signed-in browser that opens a link is told: " + note)
        r.check(not y.exists(".app-sign-in-confirm-submit"), "a signed-in browser was offered the button")
        r.check(bool(signed_in(y)), "the account was signed out by opening a link")
    r.step("A browser that is signed in opens a link: nothing changes, and the page says the link was not used", y, already, full=True)


def wrong_browser(c):
    r, x, y, z = c.report, c.phone("chat app browser"), c.phone("other browser"), c.phone("second phone")
    holder = {}

    def ask():
        x.get(APP + "?preview=sessions#/sign-in")
        sign_in_ready(x)
        holder["mail"] = request_email(c, x, WENDY)
    r.step("Inside the chat app's browser: ask for a sign-in email", x, ask, full=True)

    if FEATURES["link_button"]:
        link_anywhere(c, x, y, holder)

    def other():
        y.get(mail_link(holder["mail"]))
        said = y.wait("const e = document.querySelector('.app-sign-in .app-error'); const u = document.querySelector('.app-user');"
                      " return u ? 'IN:' + u.textContent.trim() : e && e.textContent.trim() ? 'E:' + e.textContent.trim() : '';", 30, "the other browser to answer")
        r.note("the other browser says: " + said[2:] if said.startswith("E:") else "the other browser signed in: " + said)
        r.check(said.startswith("E:"), "a link opened in another browser was expected to be refused")
    if not FEATURES["link_button"]:
        r.step("The mail app opens the link in another browser: it cannot finish the sign-in", y, other, full=True)

    def same_code():
        answer = type_code(c, x, WENDY, mail_code(holder["mail"]) or "")
        holder["first"] = answer
        r.note("typing the code from that same email, after its link was opened elsewhere: "
               + ("signed in as " + answer[3:] if answer.startswith("IN:") else "refused: " + answer[2:]))
    if not FEATURES["link_button"]:
        r.step("Back in the chat app's browser: type the code from that same email", x, same_code, full=True)

    def new_code():
        if holder["first"].startswith("IN:"):
            r.note("not needed: the first code worked")
            return
        r.note("waiting 62 seconds: the page asks for a minute between two emails")
        time.sleep(62)
        way(x, "link")
        x.click(".app-sign-in-retry")
        message = request_email(c, x, WENDY)
        answer = type_code(c, x, WENDY, mail_code(message) or "")
        if not answer.startswith("IN:"):
            raise AssertionError("the code of the new email was refused: " + answer[2:])
        r.note("signed in as: " + answer[3:])
    if not FEATURES["link_button"]:
        r.step("If that code was used up by the link: ask again after a minute and type the new code", x, new_code, full=True)

    def returning():
        z.get(APP + "?preview=sessions#/sign-in")
        sign_in_ready(z)
        message = request_email(c, z, ORGANISER)
        r.check(message["subject"] == TEMPLATES["magic_link"][0], f"a returning address was expected to get “{TEMPLATES['magic_link'][0]}”, got “{message['subject']}”")
        answer = type_code(c, z, ORGANISER, mail_code(message) or "")
        if not answer.startswith("IN:"):
            raise AssertionError("the code was refused: " + answer[2:])
        if "sessions" in c.done:
            admin_places(z, True, "the admin pages on the new phone")
            r.note("signed in as: " + answer[3:] + ", with the admin pages")
        else:
            r.note("signed in as: " + answer[3:])
    r.step("An address that signed in before, on a new phone: the code alone signs in", z, returning, full=True)

    def wrong():
        w = c.phone("fourth phone")
        w.get(APP + "?preview=sessions#/sign-in")
        sign_in_ready(w)
        request_email(c, w, MEMBER)
        answer = type_code(c, w, MEMBER, "000000")
        r.note("a wrong code: " + ("SIGNED IN" if answer.startswith("IN:") else "refused: " + answer[2:]))
        r.check(answer.startswith("E:"), "a wrong code signed in")
    r.step("A wrong code is refused", c.phone("fourth phone"), wrong, full=True)


def switched_on(c):
    r, b = c.report, c.phone("visitor")

    def look():
        b.get(APP_ON)
        b.wait("return document.querySelector('#app h1')?.textContent.trim()", 30, "the app to open")
        r.check(not b.exists("[data-preview-banner]"), "the preview banner shows although the switch is on for everyone")
        r.note("menu: " + " · ".join(b.js("return [...document.querySelectorAll('#app-nav .app-nav-list a')].map((a) => a.textContent.trim())")))
        r.note("first page: " + re.sub(r"\s+", " ", b.text("#app") or "")[:600])
        home = b.text("#app") or ""
        r.check("placeholder" not in home.lower(), "the home page still calls Games a placeholder although the session screens are on")
        r.check("still being built" not in home, "the home page still says registration and check-in are being built")
        if FEATURES["slim_top"]:
            r.check((b.text("#app h1") or "").strip() == "Sessions", "the app does not open on the list of sessions")
    r.step("Switched on for everyone: " + ("the app opens on the list, without signing in" if FEATURES["slim_top"] else "the home page, without signing in"), b, look, full=True)

    def listing():
        if b.exists('#app-nav a[href="#/sessions"]'):
            b.click('#app-nav a[href="#/sessions"]')
        b.wait("return document.querySelector('[data-sessions-list]')?.getAttribute('aria-busy') === 'false'"
               " && document.querySelector('[data-sessions-list]').textContent.trim().length > 0", 30, "the list")
        rows = b.js("return [...document.querySelectorAll('[data-session-row]')].map((x) => x.innerText.replace(/\\s+/g, ' ').trim())")
        r.note("on the list: " + (" / ".join(rows) or b.text("[data-sessions-list]")))
        r.note("the first session of the list starts " + str(b.js("const e = document.querySelector('[data-session-row]');"
               " return e ? Math.round(e.getBoundingClientRect().top + window.scrollY) : null")) + " px down")
        if "sessions" in c.done:
            # The list had two sessions here: next week's pickup, and the training that was called off. Where a
            # cancelled session can be deleted, the Weekly journey deleted that training, and one is left.
            deleted = FEATURES["delete_cancelled"] and "weekly" in c.done
            r.check(len(rows) >= (1 if deleted else 2), "sessions are published but the list does not show them")
            if deleted:
                r.check(not any("Tuesday training" in row for row in rows), "the training that was deleted is still on a visitor's list")
            fielded = [row for row in rows if "Fair Oaks Park Field 2" in row]
            r.check(fielded and not any("to be confirmed" in row for row in fielded),
                    "a session with a field label does not show it as the place: " + " / ".join(rows))
    r.step("Switched on for everyone: the list" + ("" if FEATURES["slim_top"] else ", from the menu"), b, listing, full=True)

    if FEATURES["site_link"]:
        site_on = APP_ON[:-len("app/")]
        PILL_JS = ("const a = document.querySelector('.signin-bar');"
                   " return a && getComputedStyle(a).display !== 'none' ? [a.textContent.trim(), a.getAttribute('href')] : null")
        ON_SITE_JS = "return location.pathname === '/' && Boolean(document.querySelector('.site-header .brand'))"
        LIST_JS = "return location.pathname === '/app/' && document.querySelector('#app h1')?.textContent.trim() === '%s'"

        def link_leads_out():
            b.get(APP_ON)
            b.wait(LIST_JS % "Sessions", 30, "the list of sessions")
            settle(b)
            seen = top_row(r, b, "a visitor's phone", words=False)
            b.js("window.scrollTo({ top: 0, behavior: 'instant' })")
            scroll_settled(b)
            b.shot(r.out / "site-link-visitor.png")
            before = b.js("return history.length")
            b.click("#app-header .app-site-link")
            b.wait(ON_SITE_JS, 30, "the public site's home page")
            settle(b)
            there = b.js("return [location.href, document.title, document.documentElement.dataset.lang || '', history.length]")
            pill = b.js(PILL_JS)
            r.note(f"tapped, it opens {there[0]} (“{there[1]}”, language: {there[2]}) in the same tab; that page's top bar offers {pill}")
            r.check(there[0] == site_on and there[2] == "en", "the link should open the public site's first page, in English: " + str(there))
            r.check(there[3] in (before + 1, 50), f"the site should open in the same tab, one step on in its history ({before} before, {there[3]} after)")
            r.check(pill is None or pill[1] == "app/#/sign-in", "the site's Sign in should lead back into the app: " + str(pill))
            b.shot(r.out / "site-link-site.png")
            b.js("history.back()")
            b.wait(LIST_JS % "Sessions", 30, "the app's list again, after Back")
            # The club's name is as it was: from another page of the app it leads to the app's first page.
            b.get(APP_ON + "#/sign-in")
            b.wait("return document.querySelector('#app h1')?.textContent.trim() === 'Sign in'", 30, "the sign-in page")
            r.check(not b.exists("#app [data-sign-in-list]"), "the sign-in page has a line back to the list, which the club's name makes needless")
            b.click("#app-header .app-brand")
            b.wait("return location.hash === '#/' && document.querySelector('#app h1')?.textContent.trim() === 'Sessions'", 20, "the app's first page, after the club's name")
            r.note("the club's name, tapped on the sign-in page, opens the app's first page (" + b.js("return location.pathname + location.hash") + "), as before")
        r.step("The top row has a link to the main site, the club's crest, beside the language switch: it opens the main site's home page in the same tab, "
               "and Back returns to the app. The club's name still leads to the app's first page", b, link_leads_out, full=True)

        z = c.phone("visitor zh")

        def link_in_chinese():
            z.get(APP_ON + "?lang=zh")
            z.wait(LIST_JS % "活动" + " && document.querySelector('.app-site-link')?.textContent.trim() === '主网站'", 30, "the list of sessions in Chinese")
            settle(z)
            top_row(r, z, "the same phone in Chinese", words=True, zh=True)
            z.js("window.scrollTo({ top: 0, behavior: 'instant' })")
            scroll_settled(z)
            z.shot(r.out / "site-link-visitor-zh.png")
            z.click("#app-header .app-site-link")
            z.wait(ON_SITE_JS + " && document.documentElement.dataset.lang === 'zh'", 30, "the public site's home page, in Chinese")
            settle(z)
            there = z.js("return [location.href, document.documentElement.lang]")
            pill = z.js(PILL_JS)
            r.note(f"tapped, it opens {there[0]} in Chinese (page language {there[1]}); its top bar offers {pill}")
            r.check(there[0] == site_on and there[1].startswith("zh"), "the public site should open in the language the app was read in: " + str(there))
            z.shot(r.out / "site-link-site-zh.png")
            if pill:
                r.check(pill[1] == "app/#/sign-in", "the site's Sign in should lead back into the app: " + str(pill))
                z.click(".signin-bar")
            else:
                z.js("history.back()")
            z.wait("return location.pathname === '/app/' && ['登录', '活动'].includes(document.querySelector('#app h1')?.textContent.trim())", 30, "the app again, in Chinese")
        r.step("In Chinese the link reads 主网站 beside the crest, and the main site opens in Chinese; its Sign in leads back into the app", z, link_in_chinese, full=True)

        def other_widths():
            for width in (320, 360, 375, 412):
                s = c.screen(f"app at {width} px", width, 740)
                for zh in (False, True):
                    s.get(APP_ON + ("?lang=zh" if zh else "?lang=en"))
                    s.wait(LIST_JS % ("活动" if zh else "Sessions")
                           + " && document.querySelector('.app-site-link')?.textContent.trim() === '%s'" % ("主网站" if zh else "Main site"), 30,
                           f"the list at {width} px" + (" in Chinese" if zh else ""))
                    settle(s)
                    top_row(r, s, f"{width} px" + (" in Chinese" if zh else ""), zh=zh)
                    s.js("window.scrollTo({ top: 0, behavior: 'instant' })")
                    scroll_settled(s)
                    s.shot(r.out / f"site-link-{width}{'-zh' if zh else ''}.png")
        r.step("On narrower and wider phones (320, 360, 375 and 412 px), in English and in Chinese: the row holds, with the crest whole and nothing past the edge",
               None, other_widths)


# What a Chinese reader is shown: text on the page that still reads as an English sentence.
LEFT_ENGLISH_JS = r"""
const words = /\b(sign|signed|session|sessions|loading|reload|places?|taken|waiting|waitlist|your|name|add|join|cancel|kick-off|there|ends|fee|charged|list|locked|team|account|phone|remembers)\b/i;
const out = [];
for (const root of document.querySelectorAll('#app-header, #app-nav, #app, #app-footer')) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.data.replace(/\s+/g, ' ').trim();
    if (text && !/[\u3400-\u9fff]/.test(text) && words.test(text) && !node.parentElement.closest('[translate="no"]')) out.push(text);
  }
}
return out;
"""


def chinese(c):
    r, b = c.report, c.phone("phone zh")
    lang = lambda: b.js("return document.documentElement.lang")
    switch = lambda: b.js("const a = document.querySelector('#app-header [data-lang-switch], #app-nav [data-lang-switch]'); return a ? a.textContent.trim() : ''")
    menu = lambda: b.js("return [...document.querySelectorAll('#app-nav .app-nav-list a')].map((a) => a.textContent.trim())")

    def sign_in_page():
        b.get(APP + "?preview=sessions&lang=zh#/sign-in")
        b.wait("return document.querySelector('#app h1')?.textContent.trim() === '登录'", 30, "the sign-in page in Chinese")
        r.note("page language: " + lang() + " · menu: " + " · ".join(menu()))
        r.check(lang() == "zh-Hans", "the page does not say it is in Chinese")
        r.check(switch() == "English", "the menu's last item should be the link back to English; it reads: " + switch())
        button = b.js("return [...document.querySelectorAll('#app button')].map((x) => x.textContent.trim())")
        r.note("buttons: " + ", ".join(button))
        if two_tabs(b):
            r.check(all(word in button for word in ("登录", "注册", "发送验证码", "创建账号")), "the sign-in page's buttons are not in Chinese")
        else:
            r.check("发送登录链接" in button, "the sign-in button is not in Chinese")
        left = b.js(LEFT_ENGLISH_JS)
        r.check(not left, "English left on the sign-in page: " + " | ".join(left[:6]))
    r.step("A phone asks for Chinese: the sign-in page", b, sign_in_page, full=True)

    def listing():
        b.get(APP + "?preview=sessions&lang=zh#/sessions")
        b.wait("return document.querySelectorAll('[data-session-row]').length > 0", 30, "the list of sessions")
        r.check(b.text("#app h1") == "活动", "the list's heading is not in Chinese: " + (b.text("#app h1") or ""))
        rows = b.js("return [...document.querySelectorAll('[data-session-row]')].map((x) => x.innerText.replace(/\\s+/g, ' ').trim())")
        for row in rows:
            r.note("row: " + row)
        left = b.js(LEFT_ENGLISH_JS)
        r.check(not left, "English left on the list: " + " | ".join(left[:6]))
        r.check(any("野球" in row for row in rows), "no row is labelled 野球 (pickup)")
    r.step("The list of sessions in Chinese", b, listing, full=True)

    def add():
        key = b.wait("const row = [...document.querySelectorAll('[data-session-row]')].find((x) => x.querySelector('h3')?.textContent.trim().startsWith('Thursday pickup')"
                     " && [...x.querySelectorAll('a')].some((a) => a.textContent.trim() === '" + GO_ZH + "'));"
                     " return row ? row.dataset.sessionRow : '';", 30, "a pickup that is open for names, with its link in Chinese")
        b.click(b.js("return [...document.querySelectorAll(`[data-session-row=\"${arguments[0]}\"] a`)].find((a) => a.textContent.trim() === '" + GO_ZH + "')", key))
        b.find("#session-name")
        b.wait("return !(document.querySelector('[data-session-body]')?.getAttribute('aria-busy') === 'true')", 20, "the session to load")
        head = b.js("return [...document.querySelectorAll('#app header p, #app [data-session-rule]')].map((x) => x.textContent.replace(/\\s+/g, ' ').trim())")
        for line in head:
            r.note("the page says: " + line)
        if FEATURES["info_list"]:
            # What there is to know is a list of names and values: read it as a person does.
            facts = b.js(FACTS_JS)
            r.note("what the page lists, in Chinese: " + " | ".join(facts["lines"]))
            names = [line.split(": ", 1)[0] for line in facts["lines"]]
            r.check(names[0] == "时间" and "场地" in names and "周" in facts["lines"][0],
                    "the list of a session's facts is not in Chinese: " + " | ".join(facts["lines"]))
            r.check(not any(word in names for word in ("When", "Be there", "Kick-off", "Ends", "Where", "Address", "Kit", "Fee")),
                    "a name of the list is still in English: " + ", ".join(names))
            r.check(any(line.endswith("Fair Oaks Park Field 2") for line in facts["lines"]), "the place that was typed did not stay as written")
        else:
            r.check(any(("前到场" in line or "周" in line) if FEATURES["sessions_first"] else "开球" in line for line in head), "the day and times are not in Chinese")
        buttons = b.js("return " + offers_js('[data-session-name-form]'))
        r.note("buttons for a name: " + ", ".join(buttons))
        r.check(buttons and all(text.startswith("确认报名 · " if FEATURES["player_choices"] else "加入 ") for text in buttons), "the buttons for a typed name are not in Chinese")
        team = b.js("const h = [...document.querySelectorAll('h3[data-session-team]')].find((x) => x.dataset.sessionTeam && x.textContent.trim().startsWith('Black')); return h ? h.dataset.sessionTeam : ''")
        b.type("#session-name", "张三")
        fine, text = act(c, b, lambda: b.click(f'[data-name-team="{team}"]'), "已报名")
        people = people_on_page(b)
        r.note("the names, as the page lists them: " + json.dumps(people, ensure_ascii=False))
        r.check(any(re.match(r"Black\s*[（(]1/", key) and "张三" in names for key, names in people.items()), "张三 is not listed under Black")
        left = b.js(LEFT_ENGLISH_JS)
        r.check(not left, "English left on the session's page: " + " | ".join(left[:6]))
    r.step("Add “张三” to Black: every word on the way is Chinese", b, add, full=True)

    def remembered():
        b.get(APP + "?preview=sessions#/sessions")
        b.wait("return document.querySelector('#app h1')?.textContent.trim() === '活动'", 30, "the list in Chinese although the address no longer asks for it")
        player_list(r, b)
        mine = b.js("return [...document.querySelectorAll('[data-player-line]')].map((e) => e.innerText.replace(/\\s+/g, ' ').trim())")
        r.note("this phone's names on the list: " + " / ".join(mine))
        r.check(any("张三 已报名：Black。" in line for line in mine), "the list does not say in Chinese that 张三 is in Black")
        button = b.js("const x = [...document.querySelectorAll('[data-player-line] button')].find((e) => e.textContent.trim() === '取消 张三 的报名'); return x || null")
        r.check(button, "there is no “取消 张三 的报名” button")
        if FEATURES["player_list"]:
            # The first press must not remove a registration. Keep it, check the same name still has its spot,
            # then exercise the real confirmation branch and let the existing status check verify the write.
            b.click(button)
            b.wait("return document.querySelector('[data-session-keep]')?.textContent.trim() === '保留报名'"
                   " && document.querySelector('[data-session-leave]')?.textContent.trim() === '确认取消'", 10, "the two choices before cancelling")
            r.check(b.js("return document.activeElement.matches('[data-session-keep]') && arguments[0].hidden", button),
                    "the safe action should receive focus and the old cancellation control should disappear")
            b.shot(r.out / "player-04-confirm-leave-zh.png")
            b.click("[data-session-keep]")
            r.check(b.js("return !arguments[0].hidden && arguments[0].closest('[data-player-line]').textContent.includes('张三 已报名：Black。')", button),
                    "keeping the sign-up must not remove the name or its team")
            b.click(button)
            button = "[data-session-leave]"
        fine, text = act(c, b, lambda: b.click(button), "的报名已取消")
    r.step("The choice of language is remembered; the phone takes its name off again", b, remembered, full=True)

    def back():
        b.click("#app-header [data-lang-switch], #app-nav [data-lang-switch]")
        b.wait("return document.querySelector('#app h1')?.textContent.trim() === 'Sessions'", 30, "the list in English after the link in the menu")
        r.note("page language: " + lang() + " · the menu's last item: " + switch() + " · address: " + b.js("return location.search + location.hash"))
        r.check(lang() == "en" and switch() == "中文", "after switching back the page should be in English with a link to Chinese")
    r.step("Back to English with the link in the menu", b, back, full=True)


# ---------------------------------------------------------------------------------------------
# A first sign-up with one field, and finding yourself in the league.

# Each name on a session's list: its avatar's initials, and its photo when it has one.
# A player with a shirt number has it before the name ("#5 Casey Example"): the name is read without it,
# and the number beside it.
FACES_JS = r"""
return [...document.querySelectorAll('[aria-labelledby="session-people-title"] .app-sessions-faces li')].map((li) => {
  const avatar = li.querySelector('.app-avatar'); const image = avatar ? avatar.querySelector('img') : null;
  const copy = li.cloneNode(true); for (const n of copy.querySelectorAll('.app-sessions-number')) n.remove();
  const face = { name: copy.textContent.replace(/\s+/g, ' ').trim(), initials: avatar ? avatar.dataset.initials : null,
    photo: image ? image.getAttribute('src') : null, loaded: image ? image.complete && image.naturalWidth > 0 : false };
  const number = li.querySelector('.app-sessions-number'); if (number) face.number = number.textContent.trim();
  return face;
});
"""
# Each player the league picker shows for the chosen team.
PICKER_JS = r"""
return [...document.querySelectorAll('.app-league-faces li')].map((li) => {
  const image = li.querySelector('.app-avatar img');
  return { name: li.querySelector('[translate="no"]').textContent.trim(), canPick: Boolean(li.querySelector('button')),
    note: li.querySelector('.app-league-taken')?.textContent.trim() || '',
    loaded: image ? image.complete && image.naturalWidth > 0 : false };
});
"""


def sign_in_with_code(c, b, email, app=APP):
    b.get(app + ("?preview=sessions" if app == APP else "") + "#/sign-in")
    sign_in_ready(b)
    message = request_email(c, b, email)
    answer = type_code(c, b, email, mail_code(message) or "")
    if not answer.startswith("IN:"):
        raise AssertionError("the code was refused: " + answer[2:])
    c.report.note("signed in as: " + answer[3:])


def photos_settled(b, scope):
    """Bring a part of the page onto the screen and wait until each of its photos has loaded or been given up."""
    b.js("document.querySelector(arguments[0])?.scrollIntoView({ block: 'center', behavior: 'instant' })", scope)
    b.wait("return [...document.querySelectorAll(arguments[0] + ' .app-avatar img')].every((image) => image.complete) ? 'yes' : ''",
           20, "the photos to finish loading", args=(scope,))


def name_form(b):
    return b.js("const f = document.querySelector('[data-session-name-form]'); return f ? { kind: f.dataset.sessionNameForm,"
                " label: f.querySelector('label').textContent.trim(),"
                " note: (f.querySelector('[data-session-first-time]')?.textContent || '').replace(/\\s+/g, ' ').trim(),"
                " buttons: [...f.querySelectorAll('button')].map((x) => x.textContent.trim()) } : null")

# ---- An identity's own picture, Chinese name and contact (migration 0010) -------------------------

def chosen_photo(r):
    """A photo to choose, made here so that it shows nobody: 600 by 400, a red, a green and a blue third."""
    path = r.out / "chosen-photo.png"
    if not path.exists():
        from PIL import Image
        image = Image.new("RGB", (600, 400))
        for index, colour in enumerate([(220, 40, 40), (40, 170, 70), (40, 80, 220)]):
            image.paste(colour, (index * 200, 0, (index + 1) * 200, 400))
        image.save(path)
    return path


def choose_picture(c, b):
    """In the open identity form: choose the photo and wait until the page has made its small picture. Returns it."""
    r = c.report
    b.choose_file("#identity-avatar", chosen_photo(r))
    said = b.wait("const s = document.querySelector('[data-identity-picture-status]'), e = document.querySelector('[data-field-error=\"avatar\"]');"
                  " const t = s ? s.textContent.trim() : '';"
                  " return e && !e.hidden && e.textContent.trim() ? 'E:' + e.textContent.trim() : t && !t.endsWith('…') ? 'S:' + t : ''",
                  30, "the picture to be made")
    made = b.js("return document.querySelector('[data-identity-picture-preview] .app-avatar img')?.getAttribute('src') || ''")
    r.note(f"the page says: {said[2:]} · the picture it made: {len(made)} characters, beginning {made[:23]}")
    r.check(said == "S:The picture is ready. Save to keep it.", "choosing a photo did not make a picture: " + said[2:])
    r.check(made.startswith("data:image/jpeg;base64,") and len(made) <= 12000, "the picture is not a small JPEG as a data address")
    return made


def picture_facts(r, picture, name):
    """What the picture holds, read with an image library: its kind, its size, and the colours across its middle."""
    data = base64.b64decode(picture.split(",", 1)[1])
    (r.out / name).write_bytes(data)
    try:
        import io
        from PIL import Image
        image = Image.open(io.BytesIO(data))
        kind, (width, height) = image.format, image.size
        pixels = image.convert("RGB")
        left, middle, right = (pixels.getpixel((round(width * at), height // 2)) for at in (0.06, 0.5, 0.94))
        r.note(f"the picture, read with an image library: {kind}, {width} by {height} pixels, {len(data)} bytes; "
               f"across its middle: {left} · {middle} · {right}")
        r.check(kind == "JPEG" and (width, height) == (128, 128), "the picture is not a JPEG of 128 by 128 pixels")
        red = left[0] > 150 and left[1] < 110 and left[2] < 110
        green = middle[1] > 120 and middle[0] < 110 and middle[2] < 130
        blue = right[2] > 150 and right[0] < 110 and right[1] < 140
        r.check(red and green and blue, "the picture is not the middle square of the photo: red at its left, green in its middle, blue at its right")
    except ImportError as error:
        r.note("no image library on this machine (" + str(error) + "); the picture is kept as " + name)


# Each name on a session's list, with its Chinese name apart from it.
FACES_ALIAS_JS = r"""
return [...document.querySelectorAll('[aria-labelledby="session-people-title"] .app-sessions-faces li')].map((li) => {
  const avatar = li.querySelector('.app-avatar'); const image = avatar ? avatar.querySelector('img') : null;
  const copy = li.querySelector('.app-sessions-face-name')?.cloneNode(true) || null;
  if (copy) for (const n of copy.querySelectorAll('.app-sessions-number')) n.remove();
  const face = { name: (copy?.textContent || '').replace(/\s+/g, ' ').trim(),
    alias: (li.querySelector('[data-session-alias]')?.textContent || '').trim(), initials: avatar ? avatar.dataset.initials : null,
    photo: image ? image.getAttribute('src') : null, loaded: image ? image.complete && image.naturalWidth > 0 : false };
  const number = li.querySelector('.app-sessions-number'); if (number) face.number = number.textContent.trim();
  return face;
});
"""


def brief_faces(listed):
    """The list for the report: a picture of one's own is named, not printed."""
    return json.dumps([{**face, "photo": f"own picture, {len(face['photo'])} characters" if (face["photo"] or "").startswith("data:") else face["photo"]}
                       for face in listed], ensure_ascii=False)


IDENTITY_CARD_JS = ("const c = document.querySelector('[data-identity-own] .app-identity-card'); const i = c?.querySelector('.app-avatar img');"
                    " return c ? { picture: i ? i.getAttribute('src') : '', loaded: Boolean(i && i.complete && i.naturalWidth > 0), width: i ? i.naturalWidth : 0,"
                    " initials: c.querySelector('.app-avatar')?.dataset.initials || '',"
                    " alias: (c.querySelector('[data-identity-alias]')?.textContent || '').trim() } : null")
NEW_FIELD_LABELS_JS = ("return ['chinese_name', 'avatar', 'wechat_id', 'phone'].map((name) =>"
                       " (document.querySelector('label[for=\"identity-' + name + '\"]')?.textContent || '(none)').trim())")


def newcomer(c):
    """On the copy of the site that is switched on for everyone, where finding yourself in the league is off, as shipped."""
    r, b = c.report, c.phone("newcomer")
    people = '[aria-labelledby="session-people-title"]'

    def sign_in():
        b.get(APP_ON + "#/sign-in")
        sign_in_ready(b)
        r.check(not b.exists(".app-sign-in-password"), "the sign-in page offers a password although that is switched off, as shipped")
        sign_in_with_code(c, b, NEWCOMER, APP_ON)
        nav(c, b, "#/sessions")
        b.wait("return document.querySelectorAll('[data-session-row]').length > 0", 30, "the list")
        if FEATURES["sessions_first"]:
            # The app opened on a list too; wait for the one the menu opened, drawn for this account.
            try:
                b.wait("return document.querySelectorAll('[data-session-row] a[data-session-go]').length > 0", 15, "a row with a Sign up button for an account with no name yet")
            except DriverError:
                pass
            go = b.js("return [...document.querySelectorAll('[data-session-row] a[data-session-go]')].map((a) => a.textContent.trim())")
            r.note("the rows' buttons for an account with no name yet: " + ", ".join(go))
            if FEATURES["player_list"]:
                pickup_go = b.js("const row = [...document.querySelectorAll('[data-session-row]')].find(row => row.querySelector('h3')?.textContent.trim() === arguments[0]);"
                                 " return row?.querySelector('[data-session-go]')?.textContent.trim()", NEXT_PICKUP)
                r.check(pickup_go == "Choose a team" and all(text in ("Sign up", "Choose a team") for text in go),
                        "the first-time account should choose a team on the pickup and sign up directly on plain lists")
            else:
                r.check(go and all(text == "Sign up" for text in go), "the list's rows have no Sign up button for a member with no profile")
            r.check(not (b.text("[data-sessions-hint]") or "").strip(), "the list still has a hint above it")
        else:
            # The list is also the page the app opened on after signing in: wait for the one the menu
            # opened, drawn for the account, before reading what it says.
            try:
                hint = b.wait("return (document.querySelector('[data-sessions-first-time]')?.textContent || '').trim()", 15, "the list's note for an account's first time")
            except DriverError:
                hint = ""
            r.note("the list says: " + hint)
            r.check("asked once for the name" in hint, "the list does not tell a member with no profile that the name is asked once")
    r.step("A new account signs in with the code; " + ("each open row offers the next sign-up action" if FEATURES["sessions_first"]
           else "the list says the name is asked once"), b, sign_in, full=True)

    def one_field():
        open_session(c, b, NEXT_PICKUP)
        form = name_form(b)
        r.note("the sign-up part: " + json.dumps(form))
        r.check(form and form["kind"] == "member" and form["label"] == "Your name on the list", "a member with no profile is not asked for the name on the list")
        r.check(form and "You are asked this once." in form["note"], "the page does not say that the name is asked once")
        part = re.sub(r"\s+", " ", b.text('[aria-labelledby="session-sign-up-title"]') or "")
        r.check("first add your player profile" not in part, "the page still sends the member to My identity before signing up")
        if FEATURES["league_shipped"]:
            r.check(b.exists('[data-session-league] [data-league-action="open"]'), "finding yourself in the league is not offered although it ships switched on")
        else:
            r.check(not b.exists("[data-session-league]"), "finding yourself in the league is offered although it is switched off")
    r.step("The pickup's page asks for one thing: the name on the list", b, one_field, full=True)

    def join():
        black = teams_on_page(b)["Black"]
        b.type("#session-name", "Robin Newcomer")
        act(c, b, lambda: b.click(f'[data-name-team="{black}"]'), "You're in")
        lines = b.js("return [...document.querySelectorAll('[data-player-line]')].map((e) => e.innerText.replace(/\\s+/g, ' ').trim())")
        r.note("this account's line: " + " / ".join(lines))
        r.check(any("You're in" in line and "Cancel my place" in line for line in lines), "after the first sign-up the member has no line of their own with a cancel button")
        form = name_form(b)
        r.note("the form under it: " + json.dumps(form))
        r.check(form and form["kind"] == "name" and form["label"] == ("Name" if FEATURES["sessions_first"] else "Add another name"),
                "after the first sign-up the form is not the one for other names")
        if FEATURES["sessions_first"]:
            r.check(b.exists("details[data-session-another]:not([open]) [data-session-name-form]"), "the form for other names is not folded away")
        if FEATURES["avatars"]:
            photos_settled(b, people)
            faces = b.js(FACES_JS)
            r.note("the list: " + json.dumps(faces))
            r.check(any(face["name"] == "Robin Newcomer" and face["initials"] == "RN" and not face["photo"] for face in faces),
                    "Robin Newcomer is not on the list with an avatar that reads RN")
        else:
            listed = people_on_page(b)
            r.note("the list: " + json.dumps(listed))
            r.check(any("Robin Newcomer" in name for names in listed.values() for name in names), "Robin Newcomer is not on the list")
    r.step("Type the name once and join Black: signed up as a member", b, join, full=True)

    def one_tap():
        act(c, b, lambda: b.click('[data-session-action="cancel"]'), "cancelled")
        r.check(name_form(b)["kind"] == "name", "after cancelling the member is asked for the name again")
        white = teams_on_page(b)["White"]
        act(c, b, lambda: b.click(f'[data-session-action="join_team"][data-team-id="{white}"]'), "You're in")
        r.note("teams: " + json.dumps(people_on_page(b)))
        saved = c.sql("select display_name || ' / account: ' || (account_id is not null) from public.players where display_name = 'Robin Newcomer'")
        r.note("in the database: " + saved)
        r.check(saved == "Robin Newcomer / account: true", "the typed name was not saved as one identity with the account")
    r.step("Cancel, then choose and confirm White without typing the name again" if FEATURES["player_choices"]
           else "Cancel, then sign up again with one tap: the name is not asked a second time", b, one_tap, full=True)

    def identity():
        nav(c, b, "#/identity")
        name = b.wait("return (document.querySelector('.app-identity-card h3')?.textContent || '').trim()", 25, "the identity that was saved")
        r.note("My identity shows: " + name)
        r.check(name == "Robin Newcomer", "the name typed at sign-up is not the member's identity")
        there = b.exists('[data-identity-league] [data-league], [data-identity-league="unlink"], [data-identity-league] h2')
        if FEATURES["league_template"]:
            # The league's record is a template for a new identity: an account that has one is not shown the league.
            time.sleep(1.5)   # give a block that should not come the time to come
            there = b.exists('[data-identity-league] [data-league], [data-identity-league="unlink"], [data-identity-league] h2')
            r.note("the league on My identity, for an account that has an identity: " + ("SHOWN" if there else "not shown"))
            r.check(not there, "an account that has an identity is still offered the league on My identity")
        elif FEATURES["league_shipped"]:
            b.wait("return Boolean(document.querySelector('[data-identity-league] [data-league]'))", 20, "the offer to link the identity to the league")
            r.note("the league part of My identity: " + re.sub(r"\s+", " ", b.text("[data-identity-league]") or ""))
        else:
            r.check(not there, "the league block shows although finding yourself in the league is switched off")
    r.step("My identity has the name that was typed", b, identity, full=True)

    if not FEATURES["birth_editable"]:
        # Before migration 0009: the form shows the date of birth as text. Kept for the "before" picture.
        def read_only():
            b.click('[data-identity-action="open"]')
            b.find("[data-identity-form]")
            part = b.js("const d = document.querySelector('[data-identity-dob]');"
                        " return d ? d.closest('.app-identity-field').innerText.replace(/\\s+/g, ' ').trim() : ''")
            r.note("the date of birth in the form: " + (part or "(no read-only text)"))
            r.check(not b.exists("#identity-date_of_birth"), "the form has a date of birth field although this tree has no migration 0009")
        r.step("Open the identity: the date of birth is text that cannot be changed", b, read_only, full=True)
        r.step("Close the form", b, lambda: b.click('[data-identity-action="cancel"]'))

    if FEATURES["birth_editable"]:
        birth_field = "#identity-date_of_birth"
        saved_birth = "select coalesce(date_of_birth::text, '(none)') from public.players where display_name = 'Robin Newcomer'"

        def open_editor():
            b.click('[data-identity-action="open"]')
            b.find(birth_field)
            # On the short page the date of birth is one of the fields under "More details".
            if b.exists("details[data-identity-more]:not([open])"):
                b.click("details[data-identity-more] > summary")
                b.wait("return document.querySelector('details[data-identity-more]').open === true", 5, "More details to open")
            return b.js(f"return document.querySelector('{birth_field}').value")

        def set_birth(value):
            b.js(f"const f = document.querySelector('{birth_field}'); f.value = '{value}';"
                 " f.dispatchEvent(new Event('input', { bubbles: true })); f.dispatchEvent(new Event('change', { bubbles: true }));")

        def answered():
            return b.wait("const s = document.querySelector('[data-identity-status]'), e = document.querySelector('[data-identity-error]');"
                          " return s && s.textContent.trim() && s.textContent.trim() !== 'Saving your identity...' ? 'S:' + s.textContent.trim()"
                          " : e && !e.hidden && e.textContent.trim() ? 'E:' + e.textContent.trim() : ''", 30, "the form to be answered")

        def the_field():
            held = open_editor()
            r.note("the date of birth field holds: " + (held or "(nothing)") + " · it is a field, not read-only text: "
                   + str(b.js(f"const f = document.querySelector('{birth_field}'); return f.type === 'date' && !f.readOnly && !f.disabled")))
            r.check(held == "", "a member who never gave a date of birth has one in the form")
            r.check(not re.search(r"read-only|only an administrator can correct", b.text("[data-identity-form]") or "", re.I),
                    "the form still says the date of birth cannot be corrected")
            r.note("under the field: " + (b.text("#identity-date_of_birth-help") or ""))
            set_birth("1994-05-06")
            b.js(f"document.querySelector('{birth_field}').scrollIntoView({{ block: 'center' }})")
        r.step("Open the identity: the date of birth is a field, and a date is typed in", b, the_field, full=True)

        def fill_in():
            b.click('[data-identity-action="save"]')
            said = answered()
            r.note("the page says: " + said[2:])
            r.check(said == "S:Your changes were saved.", "filling in a date of birth was not saved")
            stored = c.sql(saved_birth)
            r.note("in the database: " + stored)
            r.check(stored == "1994-05-06", "the database does not hold the date of birth that was filled in")
        r.step("Save: the date of birth is filled in after the identity was created", b, fill_in, full=True)

        def under_age():
            held = open_editor()
            r.note("opened again, the field holds: " + held)
            r.check(held == "1994-05-06", "the saved date of birth is not in the form when it is opened again")
            today = b.js("return new Date().toISOString().slice(0, 10)")
            set_birth(today)
            b.click('[data-identity-action="save"]')
            refused = b.wait("const o = document.querySelector('[data-field-error=\"date_of_birth\"]');"
                             " return o && !o.hidden && o.textContent.trim() ? o.textContent.trim() : ''", 20, "the date under 18 to be refused")
            r.note(f"a date under 18 ({today}) is refused on the field: " + refused)
            r.check(refused.startswith("A guardian must manage a minor's identity."), "a date under 18 was not refused with the guardian sentence")
            r.check(c.sql(saved_birth) == "1994-05-06", "a refused date of birth changed what the database holds")
            b.js(f"document.querySelector('{birth_field}').scrollIntoView({{ block: 'center' }})")
        r.step("Open it again: the saved date is there; a date under 18 is refused on the field", b, under_age, full=True)

        def correct():
            set_birth("1993-04-05")
            b.click('[data-identity-action="save"]')
            b.wait("return !document.querySelector('[data-identity-form]')", 30, "the form to close after saving")
            said = answered()
            r.note("the page says: " + said[2:])
            stored = c.sql(saved_birth)
            r.note("in the database: " + stored)
            r.check(said == "S:Your changes were saved." and stored == "1993-04-05", "correcting the date of birth was not saved")
        r.step("Another adult's date is saved", b, correct, full=True)

        def chinese():
            b.get(APP_ON + "?lang=zh#/identity")
            b.wait("return Boolean(document.querySelector('[data-identity-action=\"open\"]'))", 30, "My identity in Chinese")
            held = open_editor()
            form = re.sub(r"\s+", " ", b.text(".app-identity-fields") or "")
            r.note("the form in Chinese, its first fields: " + form[:260])
            r.check(held == "1993-04-05", "the corrected date is not in the form")
            r.check(not re.search(r"Correct it here|You can correct it later|read-only", form), "the date of birth's hint is not in Chinese")
            b.js(f"document.querySelector('{birth_field}').scrollIntoView({{ block: 'center' }})")
        r.step("The form in Chinese, with the corrected date", b, chinese, full=True)

        def leave_chinese():
            b.click('[data-identity-action="cancel"]')
            b.get(APP_ON + "?lang=en#/identity")
            b.wait("return Boolean(document.querySelector('[data-identity-action=\"open\"]'))", 30, "My identity in English again")
        r.step("Back to English", b, leave_chinese)

    if FEATURES["identity_details"]:
        # The Chinese name is compared inside the database, so that what psql prints is plain ASCII.
        details_sql = ("select coalesce((chinese_name = U&'\\7F57\\5BBE')::text, 'no Chinese name') || ' | ' || coalesce(wechat_id, '-') || ' | ' "
                       "|| coalesce(phone, '-') || ' | ' || coalesce(length(avatar)::text, 'no picture') "
                       "from public.players where display_name = 'Robin Newcomer'")
        kept = {}

        def fill():
            b.get(APP_ON + "?lang=en#/identity")
            b.wait("return Boolean(document.querySelector('[data-identity-action=\"open\"]')) && document.documentElement.lang === 'en'", 30, "My identity")
            before = b.js(IDENTITY_CARD_JS)
            r.note("the card before: " + json.dumps(before, ensure_ascii=False))
            r.check(before and not before["picture"] and not before["alias"] and before["initials"] == "RN", "before anything is chosen the card should show RN and no Chinese name")
            b.click('[data-identity-action="open"]')
            b.find("#identity-avatar")
            labels = b.js(NEW_FIELD_LABELS_JS)
            r.note("the new fields: " + " · ".join(labels))
            r.check(labels == ["Chinese name (optional)", "Picture (optional)", "WeChat ID (optional)", "Phone number (optional)"],
                    "the form does not have the four new fields")
            r.note("under the picture: " + (b.text("#identity-avatar-help") or "") + " · under the WeChat ID: " + (b.text("#identity-wechat_id-help") or ""))
            r.check(not b.exists("[data-identity-picture-preview] .app-avatar img"), "a member who never chose a picture has one in the form")
            kept["picture"] = choose_picture(c, b)
            b.type("#identity-chinese_name", "罗宾")
            b.type("#identity-wechat_id", "robin_newcomer")
            b.type("#identity-phone", "+1 (650) 555-0142")
            # The picture is in the picture of the whole form; what the screen shows at the end is the contact.
            b.js("document.querySelector('#identity-wechat_id').scrollIntoView({ block: 'center' })")
        r.step("Open the identity: choose a picture, type a Chinese name, a WeChat ID and a phone number", b, fill, full=True)

        def save_details():
            b.click('[data-identity-action="save"]')
            b.wait("return !document.querySelector('[data-identity-form]')", 30, "the form to close after saving")
            said = b.text("[data-identity-status]") or ""
            photos_settled(b, "[data-identity-own]")
            card = b.js(IDENTITY_CARD_JS)
            r.note(f"the page says: {said} · the card: " + ("the picture that was made" if card and card["picture"] == kept["picture"] else "another picture or none")
                   + (f", {card['width']} pixels wide, Chinese name {card['alias']}" if card else ""))
            r.check(said == "Your changes were saved.", "saving the new fields was not confirmed")
            r.check(card and card["picture"] == kept["picture"] and card["loaded"] and card["width"] == 128, "the card does not show the saved picture")
            r.check(card and card["alias"] == "罗宾", "the card does not show the Chinese name")
            stored = c.sql(details_sql)
            r.note("in the database (the Chinese name is the one typed | WeChat ID | phone | characters of the picture): " + stored)
            r.check(stored == f"true | robin_newcomer | +1 (650) 555-0142 | {len(kept['picture'])}", "the database does not hold what was saved")
            picture_facts(r, kept["picture"], "identity-picture.jpg")
        r.step("Save: the card shows the picture and the Chinese name, and the database holds all four", b, save_details, full=True)

        def on_the_list():
            nav(c, b, "#/sessions")
            open_session(c, b, NEXT_PICKUP)
            photos_settled(b, people)
            listed = b.js(FACES_ALIAS_JS)
            r.note("the list: " + brief_faces(listed))
            mine = next((face for face in listed if face["name"] == "Robin Newcomer"), None)
            r.check(mine and mine["photo"] == kept["picture"] and mine["loaded"], "Robin Newcomer is not on the list with the picture that was saved")
            r.check(mine and mine["alias"] == "罗宾", "the Chinese name does not stand under the name on the list")
            r.check(mine and mine["initials"] == "RN", "the characters should stay under the picture")
            others = [face for face in listed if face["name"] != "Robin Newcomer"]
            r.check(all(not face["alias"] and not (face["photo"] or "").startswith("data:") for face in others), "somebody else on the list has a picture or a Chinese name they did not choose")
            b.js("document.querySelector(arguments[0]).scrollIntoView({ block: 'center' })", people)
        r.step("The pickup's list: the picture is the avatar, and the Chinese name stands under the name", b, on_the_list, full=True)

        def visitor_sees():
            other = c.phone("friend")
            other.get(APP_ON + f"?lang=en#/sessions/{c.ids[NEXT_PICKUP]}")
            other.wait("return (document.querySelector('#session-title')?.textContent || '').trim() === arguments[0]"
                       " && document.querySelector('[data-session-body]')?.getAttribute('aria-busy') !== 'true'", 30, "the session for a visitor", args=(NEXT_PICKUP,))
            photos_settled(other, people)
            listed = other.js(FACES_ALIAS_JS)
            r.note("a visitor who is not signed in sees: " + brief_faces(listed))
            mine = next((face for face in listed if face["name"] == "Robin Newcomer"), None)
            r.check(mine and mine["photo"] == kept["picture"] and mine["loaded"] and mine["alias"] == "罗宾",
                    "a visitor does not see the picture and the Chinese name on the list")
            # What the database hands a visitor for this session, asked as the app asks it.
            key = c.facts["key"]
            headers = {"apikey": key, "Authorization": "Bearer " + key}
            status, answer = fetch(c.facts["api"] + "/rest/v1/rpc/session_detail", "POST", {"p_session": c.ids[NEXT_PICKUP], "p_device": None}, headers)
            try:
                answer = json.dumps(json.loads(answer), ensure_ascii=False)
            except ValueError:
                pass
            r.note(f"the database's answer to a visitor for this session: HTTP {status}, {len(answer)} characters; it holds the Chinese name: {'罗宾' in answer};"
                   f" the WeChat ID: {'robin_newcomer' in answer}; the phone number: {'555-0142' in answer}")
            r.check(status == 200 and "罗宾" in answer, "the visitor's answer does not carry the Chinese name")
            r.check("robin_newcomer" not in answer and "555-0142" not in answer and "wechat" not in answer, "the visitor's answer carries contact details")
            status, table = fetch(c.facts["api"] + "/rest/v1/players?select=display_name,wechat_id,phone", "GET", None, headers)
            r.note(f"the players table, asked for contact details by a visitor: HTTP {status}, {table[:160]}")
            r.check(status in (401, 403) or table.strip() == "[]", "a visitor can read the players table")
            r.check("robin_newcomer" not in table and "555-0142" not in table, "a visitor can read contact details from the table")
            other.js("document.querySelector(arguments[0]).scrollIntoView({ block: 'center' })", people)
        r.step("A visitor who is not signed in sees the picture and the Chinese name, and nothing of the contact", c.phone("friend"), visitor_sees, full=True)

        if FEATURES["cn_search"]:
            boss = c.phone("organiser")

            def admins_by_chinese():
                nav(c, boss, "#/admin/admins")
                boss.wait("return Boolean(document.querySelector('[data-admins-list] li, [data-admins-list] p'))", 20, "the list of admins")
                boss.type("#admins-q", "罗")
                alias = boss.wait("return (document.querySelector('[data-admins-results] [data-admin-alias]')?.textContent || '').trim()", 20,
                                  "an account found by one Chinese character, with no button pressed")
                rows = boss.js("return [...document.querySelectorAll('[data-admins-results] [data-admin-account]')].map((li) => li.innerText.replace(/\\s+/g, ' ').trim())")
                r.note("typed “罗” and pressed nothing; found: " + " / ".join(rows))
                r.check(len(rows) == 1 and alias == "罗宾" and rows[0].startswith("Robin Newcomer 罗宾"),
                        "one Chinese character did not find exactly Robin Newcomer, with the Chinese name beside the name")
                typed_field(r, boss, "#admins-q", "罗")
            r.step("Admins: one Chinese character finds the account by its player's Chinese name", boss, admins_by_chinese, full=True)

            def one_latin_letter():
                boss.type("#admins-q", "r")
                boss.wait("return document.querySelector('[data-admins-found]').children.length === 0 ? 'yes' : ''", 10, "the results to go when one Latin letter is left")
                typed_field(r, boss, "#admins-q", "r")
            r.step("Admins: one Latin letter is still too little: the results go, and nothing is complained about", boss, one_latin_letter, full=True)

            def roster_by_chinese():
                nav(c, boss, "#/sessions")
                open_session(c, boss, NEXT_PICKUP)
                boss.click("[data-session-check-in]")
                boss.wait("return document.querySelectorAll('[data-checkin-row]').length", 25, "the roster")
                open_roster_fold(boss, "[data-walkin-fold]")
                boss.type("#walkin-q", "罗")
                found = boss.wait("const l = document.querySelector('[data-walkin-found] [data-walkin-results]'); return l ? l.innerText.replace(/\\s+/g, ' ').trim() : ''", 20,
                                  "a player found by one Chinese character, with no button pressed")
                r.note("typed “罗” and pressed nothing; found: " + found)
                r.check(found.startswith("Robin Newcomer 罗宾"), "one Chinese character did not find Robin Newcomer, with the Chinese name beside the name")
                typed_field(r, boss, "#walkin-q", "罗")
            r.step("The roster of next week's pickup: one Chinese character finds the player by the Chinese name", boss, roster_by_chinese, full=True)

        def chinese_form():
            b.get(APP_ON + "?lang=zh#/identity")
            b.wait("return Boolean(document.querySelector('[data-identity-action=\"open\"]')) && document.documentElement.lang !== 'en'", 30, "My identity in Chinese")
            b.click('[data-identity-action="open"]')
            b.find("#identity-avatar")
            b.wait("return /[\\u3400-\\u9fff]/.test(document.querySelector('label[for=\"identity-avatar\"]')?.textContent || '')", 15, "the form in Chinese")
            labels = b.js(NEW_FIELD_LABELS_JS)
            buttons = b.js("return [...document.querySelectorAll('[data-identity-picture] button')].filter((x) => !x.hidden).map((x) => x.textContent.trim())")
            r.note("the new fields in Chinese: " + " · ".join(labels) + " · the picture's buttons: " + " / ".join(buttons)
                   + " · under the WeChat ID: " + (b.text("#identity-wechat_id-help") or ""))
            r.check(labels == ["中文名（可选）", "头像（可选）", "微信号（可选）", "手机号（可选）"], "the four new fields are not in Chinese")
            r.check(buttons == ["选择图片", "去掉头像"], "the picture's buttons are not in Chinese")
            held = b.js("return ['chinese_name', 'wechat_id', 'phone'].map((name) => document.querySelector('#identity-' + name).value)")
            r.note("opened again, the fields hold: " + json.dumps(held, ensure_ascii=False))
            r.check(held == ["罗宾", "robin_newcomer", "+1 (650) 555-0142"], "the saved values are not in the form when it is opened again")
            shown = b.js("return document.querySelector('[data-identity-picture-preview] .app-avatar img')?.getAttribute('src') || ''")
            r.check(shown == kept["picture"], "the saved picture is not in the form when it is opened again")
            b.js("document.querySelector('[data-identity-picture]').scrollIntoView({ block: 'center' })")
        r.step("The form in Chinese, opened again: the saved picture, Chinese name and contact", b, chinese_form, full=True)

        def take_away():
            b.click('[data-identity-action="remove-picture"]')
            said = b.wait("const t = (document.querySelector('[data-identity-picture-status]')?.textContent || '').trim();"
                          " return /[\\u3400-\\u9fff]/.test(t) ? t : ''", 15, "the form to say that the picture will be removed")
            r.note("after 去掉头像 the form says: " + said)
            r.check(said == "保存后头像会被去掉。", "removing the picture is not announced")
            b.set_value("#identity-chinese_name", "")
            b.click('[data-identity-action="save"]')
            b.wait("return !document.querySelector('[data-identity-form]')", 30, "the form to close after saving")
            card = b.js(IDENTITY_CARD_JS)
            r.note("the card now: " + json.dumps(card, ensure_ascii=False))
            r.check(card and not card["picture"] and not card["alias"] and card["initials"] == "RN", "the card still shows the picture or the Chinese name")
            stored = c.sql(details_sql)
            r.note("in the database: " + stored)
            r.check(stored == "no Chinese name | robin_newcomer | +1 (650) 555-0142 | no picture", "the database still holds the picture or the Chinese name, or lost the contact")
        r.step("Remove the picture and the Chinese name: the characters are back, the contact stays", b, take_away, full=True)

        def details_english():
            b.get(APP_ON + "?lang=en#/identity")
            b.wait("return Boolean(document.querySelector('[data-identity-action=\"open\"]')) && document.documentElement.lang === 'en'", 30, "My identity in English again")
        r.step("Back to English", b, details_english)


def league(c):
    r, one, two = c.report, c.phone("league 1"), c.phone("league 2")
    people = '[aria-labelledby="session-people-title"]'
    # The league's record of a player is a template for a new identity and nothing more (the owner's rule of 2026-12-09):
    # My identity then shows no link, and the steps from there on are about an identity that is the member's own.
    TEMPLATE = FEATURES["league_template"]
    # A league player can be picked by any number of accounts (migration 0015): nobody is marked as taken, and the Admins
    # page has no list of who holds which league player.
    SHARED = FEATURES["league_shared"]
    # Signing up asks for a finished profile: a new account is sent to My identity, finds itself in the league there,
    # adds the rest, and goes back to the session to join a team.
    GATE = FEATURES["profile_gate"]
    league_offered_js = "return Boolean(document.querySelector('[data-identity-league] [data-league-action=\"open\"]'))"
    form_face_js = ("const i = document.querySelector('[data-identity-picture-preview] .app-avatar img');"
                    " return i ? { src: i.getAttribute('src'), loaded: i.complete && i.naturalWidth > 0 } : null")
    join_js = ("return !!document.querySelector('[data-player-line] input[data-session-choice=join]')" if FEATURES["player_choices"]
               else "return document.querySelectorAll('[data-session-action=\"join_team\"]').length > 0")
    own_card = '.app-identity-card [data-identity-action="open"]'
    card_face_js = ("const i = document.querySelector('.app-identity-card .app-avatar img');"
                    " return i ? { src: i.getAttribute('src'), loaded: i.complete && i.naturalWidth > 0 } : null")
    made_sql = ("select coalesce(string_agg(display_name || ' ' || league_ref, ', ' order by display_name), 'nobody') "
                "from public.players where league_ref is not null")
    needs_js = "const b = document.querySelector('[data-identity-missing]'); return Boolean(b && !b.hidden)"
    casey, devon = sync_league.PHOTO_URL.format(folder=901, player=90101, extension="jpg"), sync_league.PHOTO_URL.format(folder=901, player=90102, extension="png")

    def open_picker(b):
        b.click('[data-league-action="open"]')
        b.find("[data-league-team]")
        offered = b.js("return [...document.querySelectorAll('[data-league-team] option')].map((o) => o.textContent.trim())")
        b.select("[data-league-team]", "Invented Rovers")
        b.wait("return document.querySelectorAll('.app-league-faces li').length", 15, "the team's players")
        photos_settled(b, ".app-league-faces")
        return offered, b.js(PICKER_JS)

    def offer():
        if GATE:
            sign_in_with_code(c, one, CASEY)
            nav(c, one, "#/sessions")
            open_session(c, one, NEXT_PICKUP)
            said = profile_asked(one)
            r.note("in the place of the teams to join the page says: " + said)
            r.check(said == "To sign up, create your player profile first. | Create my profile", "a new account is not sent to create its player profile")
            r.check(not one.exists('[data-session-action="join_team"]') and not one.exists('[data-session-name-form="member"]')
                    and not one.exists("[data-session-league]"), "the page still offers a team to join, a profile from a name alone, or the league")
            one.click("[data-session-profile-go]")
            one.wait(league_offered_js, 25, "My identity, offering to find yourself in the league")
            r.note("My identity says: " + re.sub(r"\s+", " ", one.text("[data-identity-own]") or ""))
            return
        sign_in_with_code(c, one, CASEY)
        nav(c, one, "#/sessions")
        open_session(c, one, NEXT_PICKUP)
        form = name_form(one)
        r.note("the sign-up part: " + json.dumps(form))
        r.check(form and form["kind"] == "member", "a member with no profile is not asked for the name on the list")
        r.note("under it: " + re.sub(r"\s+", " ", one.text("[data-session-league]") or "(nothing)"))
        r.check(one.exists('[data-session-league] [data-league-action="open"]'), "the page does not offer to find yourself in the league")
    r.step("A new account opens the pickup: the page asks for a player profile, and My identity offers to find yourself in the league" if GATE
           else "A new account opens the pickup: the page offers to find yourself in the league", one, offer, full=True)

    def faces():
        offered, seen = open_picker(one)
        r.note("teams offered: " + " / ".join(offered))
        r.check(offered == ["Choose a team", "Invented Rovers", "Invented United"], "the picker does not offer the league's teams in name order")
        r.note("players shown: " + json.dumps(seen))
        r.check(len(seen) == 6 and all(player["canPick"] for player in seen), "the team's six players are not all there to pick")
        r.check(all(player["loaded"] for player in seen), "a player's photo did not load")
    r.step("Choose a team: its players, each with a photo", one, faces, full=True)

    def pick():
        if GATE:
            one.click('[data-league-player="nccsf:90101"]')
            one.find("#identity-display_name")
            photos_settled(one, "[data-identity-picture-preview]")
            held = one.js("return document.querySelector('#identity-display_name').value")
            preview = one.js(form_face_js)
            r.note(f"the form opened with the name “{held}” · " + re.sub(r"\s+", " ", one.text("[data-identity-template]") or ""))
            r.check(held == "Casey Example" and preview and preview["src"] == casey and preview["loaded"],
                    "the form was not filled in with the league's name and photo")
            r.check(c.sql("select count(*) from public.players where display_name = 'Casey Example'") == "0", "tapping yourself saved an identity before the form was saved")
            return
        one.click('[data-league-player="nccsf:90101"]')
        one.wait("return document.querySelector('[data-session-league] [data-league]')?.dataset.league === 'picked'", 10, "the pick to show")
        held = one.js("return document.querySelector('#session-name').value")
        r.note("the name field now holds: " + held + " · the pick: " + re.sub(r"\s+", " ", one.text("[data-session-league]") or ""))
        r.check(held == "Casey Example", "the league's name was not put into the name field")
    r.step("Tap yourself: the form opens with the league's name and photo" if GATE else "Tap yourself: the name is filled in", one, pick, full=True)

    def join():
        if GATE:
            given = fill_rest(one, "1989-03-04", "+1 (650) 555-0105", 5)
            r.note(f"{given} more things were given: a date of birth, a phone number and a shirt number; the league's photo is the picture")
            one.click('[data-identity-action="save"]')
            back_to_sign_up(c, one, NEXT_PICKUP)
            one.wait(join_js, 25, "the teams to join")
            white = teams_on_page(one)["White"]
            if FEATURES["player_choices"]:
                player_choice(r, one, "[data-player-line]", white, spot_label("White"), shot="player-06-league-spot.png")
            act(c, one, lambda: one.click(f'[data-session-action="join_team"][data-team-id="{white}"]'), "You're in")
            photos_settled(one, people)
            listed = one.js(FACES_JS)
            r.note("the list: " + json.dumps(listed))
            mine = next((face for face in listed if face["name"] == "Casey Example"), None)
            r.check(mine and mine["photo"] == casey and mine["loaded"], "Casey Example is not on the list with the league photo")
            r.check(any(face["name"] == "Robin Newcomer" and not face["photo"] for face in listed) or "newcomer" not in c.done,
                    "a member with no league photo should have initials, not a photo")
            return
        white = teams_on_page(one)["White"]
        act(c, one, lambda: one.click(f'[data-name-team="{white}"]'), "You're in")
        r.check(not one.exists("[data-session-league-note]"), "the page says the league photo was not added: " + (one.text("[data-session-league-note]") or ""))
        photos_settled(one, people)
        listed = one.js(FACES_JS)
        r.note("the list: " + json.dumps(listed))
        mine = next((face for face in listed if face["name"] == "Casey Example"), None)
        r.check(mine and mine["photo"] == casey and mine["loaded"], "Casey Example is not on the list with the league photo")
        r.check(any(face["name"] == "Robin Newcomer" and not face["photo"] for face in listed) or "newcomer" not in c.done,
                "a member who is not linked should have initials, not a photo")
    r.step("Add the rest and save; My identity leads back to the pickup; join White: the league's name and photo are on the list" if GATE
           else "Join White: signed up with the league's name, and the photo is on the list", one, join, full=True)

    def taken():
        sign_in_with_code(c, two, DEVON)
        nav(c, two, "#/sessions")
        open_session(c, two, NEXT_PICKUP)
        if GATE:
            profile_asked(two)
            two.click("[data-session-profile-go]")
            two.wait(league_offered_js, 25, "My identity, offering to find yourself in the league")
        _, seen = open_picker(two)
        r.note("players shown to the second account: " + json.dumps(seen))
        held = next((player for player in seen if player["name"] == "Casey Example"), None)
        if SHARED:
            r.check(held and held["canPick"] and not held["note"], "the player the first account picked is not there to pick, or is marked")
            r.check(len(seen) == 6 and all(player["canPick"] and not player["note"] for player in seen), "all six players should be there to pick, none of them marked")
            r.check("Linked to" not in (two.text("[data-identity-league], [data-session-league]") or ""), "the picker still says that somebody is linked")
            return
        r.check(held and not held["canPick"] and held["note"] == "Linked to another account", "the player the first account linked can still be picked")
        r.check(sum(1 for player in seen if player["canPick"]) == 5, "the other five players should be there to pick")
    r.step("Another new account sees every player there to pick, the one the first account picked too" if SHARED
           else "Another new account sees that player as linked to another account", two, taken, full=True)

    def second():
        if GATE:
            two.click('[data-league-player="nccsf:90102"]')
            two.wait("return document.querySelector('#identity-display_name')?.value === 'Devon Example'", 15, "the form with the league's name")
            fill_rest(two, "1990-09-10", "+1 (650) 555-0104", 17)
            two.click('[data-identity-action="save"]')
            back_to_sign_up(c, two, NEXT_PICKUP)
            two.wait(join_js, 25, "the teams to join")
            black = teams_on_page(two)["Black"]
            act(c, two, lambda: two.click(f'[data-session-action="join_team"][data-team-id="{black}"]'), "You're in")
            photos_settled(two, people)
            listed = two.js(FACES_JS)
            r.note("the list: " + json.dumps(listed))
            r.check(sum(1 for face in listed if face["photo"] and face["loaded"]) == 2, "the list should show two league photos")
            if FEATURES["player_layout"]:
                clear_bar(c, two)
                two.shot(r.out / "player-05-league-photos.png", True)
            r.check(any(face["name"] == "Devon Example" and face["photo"] == devon for face in listed), "Devon Example is not on the list with their own league photo")
            return
        two.click('[data-league-player="nccsf:90102"]')
        two.wait("return document.querySelector('#session-name').value === 'Devon Example'", 10, "the name to be filled in")
        black = teams_on_page(two)["Black"]
        act(c, two, lambda: two.click(f'[data-name-team="{black}"]'), "You're in")
        photos_settled(two, people)
        listed = two.js(FACES_JS)
        r.note("the list: " + json.dumps(listed))
        r.check(sum(1 for face in listed if face["photo"] and face["loaded"]) == 2, "the list should show two league photos")
        r.check(any(face["name"] == "Devon Example" and face["photo"] == devon for face in listed), "Devon Example is not on the list with their own league photo")
    r.step("The second account picks its own record, adds the rest, goes back and joins Black" if GATE
           else "The second account picks its own record and joins Black", two, second, full=True)

    def linked():
        if TEMPLATE:
            nav(c, one, "#/identity")
            one.wait("return Boolean(document.querySelector('.app-identity-card .app-avatar img'))", 25, "the identity's card with the league's photo")
            photos_settled(one, "[data-identity-own]")
            said = re.sub(r"\s+", " ", one.text("[data-identity-own]") or "")
            r.note("Your player identity says: " + said)
            image = one.js(card_face_js)
            r.check(image and image["src"] == casey and image["loaded"], "the member's card does not show the league's photo")
            r.check(not one.exists("[data-identity-league] [data-league]") and not one.exists('[data-identity-league="unlink"]')
                    and not re.search(r"Linked to|Remove the link|Find yourself in the league", said),
                    "an account that has an identity is still shown the league")
            if GATE:
                time.sleep(1.5)   # give a list that should not come the time to come
                r.check(one.js(MISSING_JS) == [], "a profile that was finished before signing up is told that something is missing")
                r.note("nothing is listed as missing: the rest was given when the identity was made")
            elif FEATURES["profile_five"]:
                one.wait(needs_js, 20, "the list of what the profile still needs")
                lacking = one.js(MISSING_JS)
                r.note("the page lists what this profile still needs: " + " / ".join(lacking))
                r.check(lacking == ["Your date of birth", "A phone number", "Your shirt number"],
                        "an identity made from the league's record should lack a date of birth, a phone number and a shirt number, and no picture")
            return
        nav(c, one, "#/identity")
        one.wait("return Boolean(document.querySelector('[data-identity-league=\"unlink\"]'))", 25, "the league block with its Remove the link button")
        photos_settled(one, "[data-identity-league]")
        r.note("My identity says: " + re.sub(r"\s+", " ", one.text("[data-identity-league]") or ""))
        image = one.js("const i = document.querySelector('[data-identity-league] .app-avatar img');"
                       " return i ? { src: i.getAttribute('src'), loaded: i.complete && i.naturalWidth > 0 } : null")
        r.check(image and image["src"] == casey and image["loaded"], "My identity does not show the member's league photo")
    r.step("My identity shows the identity with the league's photo, and nothing about a link" if TEMPLATE
           else "My identity shows the link and the photo", one, linked, full=True)

    def unlink():
        if TEMPLATE:
            # The identity is the member's own: its name is changed, and the photo it was made with stays.
            one.click(own_card)
            one.find("#identity-display_name")
            held = one.js("return document.querySelector('#identity-display_name').value")
            under = one.text("[data-identity-picture-status]") or ""
            r.note(f"the form holds the name “{held}”; under the picture: {under}")
            r.check(held == "Casey Example" and under == "This is your photo from the league. Choose a picture to use your own instead.",
                    "the form does not hold the league's name and say that its picture is the league's photo")
            one.type("#identity-display_name", "KC Example")
            if fill_rest(one, "1989-03-04", "+1 (650) 555-0105", 5):
                r.note("the form asks for five things: a date of birth, a phone number and a shirt number were given too")
            one.click('[data-identity-action="save"]')
            one.wait("return !document.querySelector('[data-identity-form]')", 30, "the form to close after saving")
            r.note("the page says: " + (one.text("[data-identity-status]") or ""))
            nav(c, one, "#/sessions")
            open_session(c, one, NEXT_PICKUP)
            photos_settled(one, people)
            listed = one.js(FACES_JS)
            r.note("the list: " + json.dumps(listed))
            r.check(any(face["name"] == "KC Example" and face["photo"] == casey and face["loaded"] for face in listed),
                    "the list should show the member under the new name, with the league's photo")
            r.check(not any(face["name"] == "Casey Example" for face in listed), "the league's name is still on the list")
            r.check(any(face["name"] == "Devon Example" and face["photo"] == devon and face["loaded"] for face in listed), "the second account's photo should stay on the list")
            kept = c.sql(made_sql)
            r.note("in the database, the identities made from a league record: " + kept)
            r.check(kept == "Devon Example nccsf:90102, KC Example nccsf:90101", "the database should hold both identities, each with the league record it was made from")
            return
        one.click('[data-identity-league="unlink"]')
        said = one.wait("const s = document.querySelector('[data-identity-league-status]'); return s && s.textContent.trim() ? s.textContent.trim() : ''", 25, "the result")
        r.note("the screen says: " + said)
        r.check(said == "The link is removed.", "removing the link was not confirmed")
        _, seen = open_picker(one)
        r.note("the picker, opened again: " + json.dumps(seen))
        r.check(any(player["name"] == "Casey Example" and player["canPick"] for player in seen), "the player whose link was removed cannot be picked again")
        r.check(any(player["name"] == "Devon Example" and not player["canPick"] for player in seen), "the second account's player should stay linked")
        nav(c, one, "#/sessions")
        open_session(c, one, NEXT_PICKUP)
        photos_settled(one, people)
        listed = one.js(FACES_JS)
        r.note("the list: " + json.dumps(listed))
        r.check(any(face["name"] == "Casey Example" and not face["photo"] and face["initials"] == "CE" for face in listed), "after removing the link the list should show CE, not a photo")
        r.check(any(face["name"] == "Devon Example" and face["photo"] == devon and face["loaded"] for face in listed), "the second account's photo should stay on the list")
        kept = c.sql("select coalesce(string_agg(display_name || ' ' || league_ref, ', ' order by display_name), 'nobody') from public.players where league_ref is not null")
        r.note("in the database, linked: " + kept)
        r.check(kept == "Devon Example nccsf:90102", "the database should hold the second account's link and no other")
    r.step("The identity is the member's own: the name is changed and saved, and the list shows it with the same photo" if TEMPLATE
           else "Remove the link: the photo leaves the list, and the other member's stays", one, unlink, full=True)

    def zh():
        if TEMPLATE:
            two.get(APP + "?preview=sessions&lang=zh#/identity")
            two.wait("return Boolean(document.querySelector('.app-identity-card .app-avatar img'))", 30, "the card with the league's photo")
            photos_settled(two, "[data-identity-own]")
            block = re.sub(r"\s+", " ", two.text("[data-identity-own]") or "")
            r.note("Your player identity, in Chinese: " + block)
            r.check("Devon Example" in block, "the league's name is not shown as written")
            r.check(not two.exists("[data-identity-league] [data-league]") and not re.search(r"解除关联|Linked to|Remove the link", block),
                    "the page still shows a link to the league")
            left = two.js(LEFT_ENGLISH_JS)
            r.check(not left, "English left on My identity: " + " | ".join(left[:6]))
            outside = [path for path in PHOTO_HITS if not LEAGUE_PHOTO.match(path)]
            r.note(f"the stand-in for the league's photo server answered {len(PHOTO_HITS)} requests, all for players' small photos: {not outside}")
            r.check(PHOTO_HITS and not outside, "the browsers asked the league's server for something other than a player's small photo: " + ", ".join(outside[:4]))
            return
        two.get(APP + "?preview=sessions&lang=zh#/identity")
        two.wait("return Boolean(document.querySelector('[data-identity-league=\"unlink\"]'))", 30, "the league block")
        photos_settled(two, "[data-identity-league]")
        block = re.sub(r"\s+", " ", two.text("[data-identity-league]") or "")
        r.note("the league block in Chinese: " + block)
        r.check("联赛头像" in block and "解除关联" in block, "the league block is not in Chinese")
        left = two.js(LEFT_ENGLISH_JS)
        r.check(not left, "English left on My identity: " + " | ".join(left[:6]))
        outside = [path for path in PHOTO_HITS if not LEAGUE_PHOTO.match(path)]
        r.note(f"the stand-in for the league's photo server answered {len(PHOTO_HITS)} requests, all for players' small photos: {not outside}")
        r.check(PHOTO_HITS and not outside, "the browsers asked the league's server for something other than a player's small photo: " + ", ".join(outside[:4]))
    r.step("The second account's identity in Chinese: the league's photo, and no link" if TEMPLATE
           else "The second account reads its link in Chinese", two, zh, full=True)

    if FEATURES["identity_details"]:
        own = {}

        def own_picture():
            if TEMPLATE:
                two.get(APP + "?preview=sessions&lang=en#/identity")
                two.wait("return Boolean(document.querySelector('.app-identity-card')) && document.documentElement.lang === 'en'", 30, "My identity in English")
                if FEATURES["profile_five"] and not GATE:
                    two.wait(needs_js, 20, "the list of what the profile still needs")
                    lacking = two.js(MISSING_JS)
                    r.note("the page lists what this profile still needs: " + " / ".join(lacking))
                    r.check(lacking == ["Your date of birth", "A phone number", "Your shirt number"],
                            "an identity made from the league's record should lack a date of birth, a phone number and a shirt number, and no picture")
                two.click(own_card)
                two.find("#identity-avatar")
                own["picture"] = choose_picture(c, two)
                if fill_rest(two, "1990-09-10", "+1 (650) 555-0104", 17):
                    r.note("the form asks for five things: a date of birth, a phone number and a shirt number were given too")
                two.click('[data-identity-action="save"]')
                two.wait("return !document.querySelector('[data-identity-form]')", 30, "the form to close after saving")
                two.wait("return (document.querySelector('.app-identity-card .app-avatar img')?.getAttribute('src') || '').startsWith('data:image/jpeg')", 20,
                         "the card with the member's own picture")
                photos_settled(two, "[data-identity-own]")
                shown = two.js("return [...document.querySelectorAll('[data-identity-own] .app-avatar img')].map((i) => i.getAttribute('src'))")
                r.note(f"pictures in Your player identity: {len(shown)}, the member's own: {all(src == own['picture'] for src in shown)}")
                r.check(len(shown) == 1 and shown[0] == own["picture"], "the card should show the member's own picture, in place of the league's photo")
                r.check(not two.exists("[data-identity-league] [data-league]"), "the league is shown to an account that has an identity")
                linked = c.sql("select league_ref || ' | league photo kept: ' || (photo_url is not null) || ' | own picture: ' || (avatar is not null) "
                               "from public.players where display_name = 'Devon Example'")
                r.note("in the database: " + linked)
                r.check(linked == "nccsf:90102 | league photo kept: true | own picture: true", "the league photo's address should stay on record beside the member's own picture")
                return
            two.get(APP + "?preview=sessions&lang=en#/identity")
            two.wait("return Boolean(document.querySelector('[data-identity-league=\"unlink\"]')) && document.documentElement.lang === 'en'", 30, "My identity in English")
            if FEATURES["profile_five"]:
                # Made from the league's record, the identity has a name and the league's photo, which stands in for a picture.
                two.wait("const b = document.querySelector('[data-identity-missing]'); return Boolean(b && !b.hidden)", 20, "the list of what the profile still needs")
                lacking = two.js(MISSING_JS)
                r.note("the page lists what this profile still needs: " + " / ".join(lacking))
                r.check(lacking == ["Your date of birth", "A phone number", "Your shirt number"],
                        "an identity linked to the league should lack a date of birth, a phone number and a shirt number, and no picture")
            two.click('[data-identity-action="open"]')
            two.find("#identity-avatar")
            own["picture"] = choose_picture(c, two)
            if fill_rest(two, "1990-09-10", "+1 (650) 555-0104", 17):
                r.note("the form asks for five things: a date of birth, a phone number and a shirt number were given too")
            two.click('[data-identity-action="save"]')
            two.wait("return !document.querySelector('[data-identity-form]')", 30, "the form to close after saving")
            two.wait("return Boolean(document.querySelector('[data-identity-league=\"unlink\"]'))", 25, "the league block again")
            photos_settled(two, "[data-identity-own]")
            block = re.sub(r"\s+", " ", two.text("[data-identity-league]") or "")
            shown = two.js("return [...document.querySelectorAll('[data-identity-own] .app-avatar img')].map((i) => i.getAttribute('src'))")
            r.note("My identity now says: " + block + f" · pictures in this part of the page: {len(shown)}, all the member's own: {all(src == own['picture'] for src in shown)}")
            r.check("Your own picture shows beside your name on the session lists." in block, "the league block does not say that the member's own picture shows")
            r.check(len(shown) == 2 and all(src == own["picture"] for src in shown), "the card and the league block should both show the member's own picture")
            linked = c.sql("select league_ref || ' | league photo kept: ' || (photo_url is not null) || ' | own picture: ' || (avatar is not null) "
                           "from public.players where display_name = 'Devon Example'")
            r.note("in the database: " + linked)
            r.check(linked == "nccsf:90102 | league photo kept: true | own picture: true", "the link to the league should stay beside the member's own picture")
        r.step("A member whose picture is the league's photo chooses one of their own: My identity shows it" if TEMPLATE
               else "A linked member chooses a picture of their own: My identity shows it and says so", two, own_picture, full=True)

        def own_on_list():
            nav(c, two, "#/sessions")
            open_session(c, two, NEXT_PICKUP)
            photos_settled(two, people)
            listed = two.js(FACES_ALIAS_JS)
            r.note("the list: " + brief_faces(listed))
            mine = next((face for face in listed if face["name"] == "Devon Example"), None)
            r.check(mine and mine["photo"] == own["picture"] and mine["loaded"], "the list should show Devon Example's own picture, not the league photo")
            two.js("document.querySelector(arguments[0]).scrollIntoView({ block: 'center' })", people)
        r.step("On the list the member's own picture stands in place of the league photo", two, own_on_list, full=True)

        def league_again():
            if TEMPLATE:
                nav(c, two, "#/identity")
                two.wait("return Boolean(document.querySelector('.app-identity-card'))", 25, "My identity")
                two.click(own_card)
                two.find("#identity-avatar")
                two.click('[data-identity-action="remove-picture"]')
                photos_settled(two, "[data-identity-picture-preview]")
                preview = two.js("const i = document.querySelector('[data-identity-picture-preview] .app-avatar img'); return i ? i.getAttribute('src') : ''")
                r.note("with the member's own picture taken away, the form shows: " + ("the league's photo" if preview == devon else (preview[:40] or "no picture"))
                       + " · " + (two.text("[data-identity-picture-status]") or ""))
                r.check(preview == devon, "the form should show the league's photo again when the member's own picture is taken away")
                two.click('[data-identity-action="save"]')
                two.wait("return !document.querySelector('[data-identity-form]')", 30, "the form to close after saving")
                two.wait("return document.querySelector('.app-identity-card .app-avatar img')?.getAttribute('src') === arguments[0]", 20,
                         "the league's photo on the card again", args=(devon,))
                photos_settled(two, "[data-identity-own]")
                shown = two.js("return [...document.querySelectorAll('[data-identity-own] .app-avatar img')].map((i) => ({ src: i.getAttribute('src'), loaded: i.complete && i.naturalWidth > 0 }))")
                r.note("with the picture removed, pictures in Your player identity: " + json.dumps(shown))
                r.check(len(shown) == 1 and shown[0]["src"] == devon and shown[0]["loaded"], "the card should show the league's photo again")
                nav(c, two, "#/sessions")
                open_session(c, two, NEXT_PICKUP)
                photos_settled(two, people)
                listed = two.js(FACES_ALIAS_JS)
                r.note("the list: " + brief_faces(listed))
                r.check(any(face["name"] == "Devon Example" and face["photo"] == devon and face["loaded"] for face in listed),
                        "with the picture removed the list should show the league photo again")
                stored = c.sql("select league_ref || ' | league photo kept: ' || (photo_url is not null) || ' | own picture: ' || (avatar is not null) "
                               "from public.players where display_name = 'Devon Example'")
                r.note("in the database: " + stored)
                r.check(stored == "nccsf:90102 | league photo kept: true | own picture: false", "removing the picture should leave the league photo's address as it was")
                return
            nav(c, two, "#/identity")
            two.wait("return Boolean(document.querySelector('[data-identity-league=\"unlink\"]'))", 25, "My identity")
            two.click('[data-identity-action="open"]')
            two.find("#identity-avatar")
            two.click('[data-identity-action="remove-picture"]')
            two.click('[data-identity-action="save"]')
            two.wait("return !document.querySelector('[data-identity-form]')", 30, "the form to close after saving")
            two.wait("return Boolean(document.querySelector('[data-identity-league=\"unlink\"]'))", 25, "the league block again")
            photos_settled(two, "[data-identity-own]")
            block = re.sub(r"\s+", " ", two.text("[data-identity-league]") or "")
            shown = two.js("return [...document.querySelectorAll('[data-identity-own] .app-avatar img')].map((i) => ({ src: i.getAttribute('src'), loaded: i.complete && i.naturalWidth > 0 }))")
            r.note("with the picture removed, My identity says: " + block + " · pictures in this part of the page: " + json.dumps(shown))
            r.check("Your league photo shows beside your name on the session lists." in block, "without a picture of their own the league block should speak of the league photo again")
            r.check(len(shown) == 1 and shown[0]["src"] == devon and shown[0]["loaded"], "the league photo should show again in the league block, and the card its characters")
            nav(c, two, "#/sessions")
            open_session(c, two, NEXT_PICKUP)
            photos_settled(two, people)
            listed = two.js(FACES_ALIAS_JS)
            r.note("the list: " + brief_faces(listed))
            r.check(any(face["name"] == "Devon Example" and face["photo"] == devon and face["loaded"] for face in listed),
                    "with the picture removed the list should show the league photo again")
            stored = c.sql("select league_ref || ' | league photo kept: ' || (photo_url is not null) || ' | own picture: ' || (avatar is not null) "
                           "from public.players where display_name = 'Devon Example'")
            r.note("in the database: " + stored)
            r.check(stored == "nccsf:90102 | league photo kept: true | own picture: false", "removing the picture should leave the league link as it was")
        r.step("Remove the picture: the league photo is back, on My identity and on the list", two, league_again, full=True)

    if SHARED:
        four = c.phone("league 4")

        def same_player():
            before = c.sql(made_sql)
            sign_in_with_code(c, four, CASEY_TWO)
            nav(c, four, "#/identity")
            four.wait(league_offered_js, 25, "My identity, offering to find yourself in the league")
            open_picker(four)
            four.click('[data-league-player="nccsf:90101"]')
            four.find("#identity-display_name")
            photos_settled(four, "[data-identity-picture-preview]")
            held = four.js("return document.querySelector('#identity-display_name').value")
            preview = four.js(form_face_js)
            r.note(f"before, the identities made from a league player: {before} · the form opened with the name “{held}”")
            r.check(held == "Casey Example" and preview and preview["src"] == casey and preview["loaded"],
                    "the form was not filled in with the name and photo of the league player the first account picked")
            fill_rest(four, "1992-04-05", "+1 (650) 555-0107", 23)
            four.click('[data-identity-action="save"]')
            name = four.wait("return (document.querySelector('.app-identity-card h3')?.textContent || '').trim()", 30, "the identity to be created")
            said = four.wait("const s = document.querySelector('[data-identity-status]'), e = document.querySelector('[data-identity-error]');"
                             " const t = ((e && !e.hidden ? e.textContent : '') || (s ? s.textContent : '')).trim(); return t && !t.endsWith('...') ? t : ''",
                             15, "the page to say what happened")
            four.wait("return Boolean(document.querySelector('.app-identity-card .app-avatar img'))", 20, "the league's photo on the card")
            photos_settled(four, "[data-identity-own]")
            card = four.js(card_face_js)
            r.note(f"the identity now shown: {name} · the page says: {said}")
            r.check(name == "Casey Example" and said.startswith("The player identity was created."),
                    "the identity was not created, or the page says that the league's photo could not be added: " + said)
            r.check(card and card["src"] == casey and card["loaded"], "the new identity's card does not show the league's photo")
            after = c.sql("select coalesce(string_agg(display_name || ' ' || league_ref || ' photo:' || (photo_url is not null), ', ' order by display_name), 'nobody') "
                          "from public.players where league_ref = 'nccsf:90101'")
            r.note("in the database, made from league player 90101: " + after)
            r.check(after == "Casey Example nccsf:90101 photo:true, KC Example nccsf:90101 photo:true",
                    "the database should hold two identities made from the one league player, each with the league's photo")
        r.step("Another account picks the league player the first account was made from: its own identity is made, and the first keeps the photo",
               four, same_player, full=True)

    if FEATURES["league_admin"] or SHARED:
        boss = c.phone("organiser")

        def admin_plain_zh():
            boss.get(APP + "?preview=sessions&lang=zh#/admin/admins")
            boss.wait("return (document.querySelector('#app h1')?.textContent || '').trim() === '管理员'"
                      " && Boolean(document.querySelector('[data-admins-list] li, [data-admins-list] p'))", 30, "the Admins page in Chinese, with its list")
            parts = boss.js("return [...document.querySelectorAll('#app h2')].map((h) => h.textContent.trim())")
            r.note("the page's parts: " + " / ".join(parts))
            r.check(parts == ["现任管理员", "任命管理员"], "the Admins page in Chinese should have its two parts and no other")
            r.check(not boss.exists("[data-admins-league]") and "联赛" not in (boss.text("#app") or ""), "the Admins page still has something about the league")

        def admin_plain():
            boss.get(APP + "?preview=sessions&lang=en#/admin/admins")
            boss.wait("return document.documentElement.lang === 'en' && (document.querySelector('#app h1')?.textContent || '').trim() === 'Admins'"
                      " && Boolean(document.querySelector('[data-admins-list] li, [data-admins-list] p'))", 30, "the Admins page in English, with its list")
            parts = boss.js("return [...document.querySelectorAll('#app h2')].map((h) => h.textContent.trim())")
            r.note("the page's parts: " + " / ".join(parts))
            r.check(parts == ["Current admins", "Make someone an admin"], "the Admins page should have its two parts and no other")
            r.check(not boss.exists("[data-admins-league]") and "League" not in (boss.text("#app") or ""), "the Admins page still has something about the league")
            r.note("in the database, the identities made from a league player: " + c.sql(made_sql))

        def admin_links_zh():
            boss.get(APP + "?preview=sessions&lang=zh#/admin/admins")
            boss.wait("return Boolean(document.querySelector('[data-league-link]'))", 30, "the league links on the Admins page")
            photos_settled(boss, "[data-admins-league]")
            block = re.sub(r"\s+", " ", boss.text("[data-admins-league]") or "")
            r.note("the block in Chinese: " + block)
            r.check("联赛关联" in block and "解除关联" in block, "the league links are not in Chinese")
            r.check("Devon Example" in block and "Invented Rovers" in block, "the league's names should stay as the league writes them")
        if FEATURES["league_admin"]:
            r.step("The Admins page in Chinese: the league links, with the league's names as written", boss, admin_links_zh, full=True)
        else:
            r.step("The Admins page in Chinese: its two parts, and nothing about the league", boss, admin_plain_zh, full=True)

        if FEATURES["manage_menu"]:
            def manage_zh():
                menu = boss.js("return [...document.querySelectorAll('#app-nav .app-nav-list a[href^=\"#/\"]')].map((a) => a.textContent.trim()"
                               " + (a.getAttribute('aria-current') ? '=' + a.getAttribute('aria-current') : ''))")
                r.note("on the Admins page the menu reads: " + " · ".join(menu))
                wanted = (["活动", "我的资料", "管理=true"] if FEATURES["slim_top"] else ["首页", "活动", "我的资料", "管理=true"])
                if FEATURES["photos_on"]:
                    wanted.insert(len(wanted) - 1, "照片")   # an admin does what photographers do
                r.check(menu == wanted, "the Chinese menu is not " + " · ".join(wanted) + ", with 管理 marked for the Admins page")
                boss.click('#app-nav a[href="#/manage"]')
                if FEATURES["manage_one"]:
                    boss.wait("return Boolean(document.querySelector('[data-manage-links]')) && document.querySelector('[data-pickup-list]')?.getAttribute('aria-busy') === 'false'",
                              20, "Manage sessions, with its links and its list")
                    places = boss.js("return [...document.querySelectorAll('[data-manage-links] a')].map((a) => a.textContent.trim())")
                    r.note("Manage in Chinese: " + (boss.text("#app h1") or "") + " · " + " · ".join(places))
                    links_zh = ["出勤", "费用", "管理员"] + (["摄影师"] if FEATURES["photos_on"] else [])
                    r.check(places == links_zh and (boss.text("#app h1") or "") == "管理活动", "Manage in Chinese does not open on 管理活动 with " + " · ".join(links_zh))
                else:
                    boss.wait("return Boolean(document.querySelector('[data-manage]'))", 20, "the Manage page")
                    places = boss.js("return [...document.querySelectorAll('[data-manage] .app-manage-list li')].map((li) => li.innerText.replace(/\\s+/g, ' ').trim())")
                    r.note("the Manage page in Chinese: " + (boss.text("#app h1") or "") + " · " + " / ".join(places))
                    r.check(len(places) == 6 and (boss.text("#app h1") or "") == "管理", "the Manage page in Chinese does not have its heading and six places")
                english = [place for place in places if not re.search(r"[\u3400-\u9fff]", place)]
                r.check(not english, "a place on the Manage page is not in Chinese: " + " | ".join(english))
                left = boss.js(LEFT_ENGLISH_JS)
                r.check(not left, "English left on the Manage page: " + " | ".join(left[:6]))
            r.step("The Manage page in Chinese, from the menu", boss, manage_zh, full=True)

        def admin_links():
            if TEMPLATE:
                boss.get(APP + "?preview=sessions&lang=en#/admin/admins")
                boss.wait("return Boolean(document.querySelector('[data-league-link]')) && document.documentElement.lang === 'en'", 30,
                          "the league links in English")
                photos_settled(boss, "[data-admins-league]")
                rows = boss.js("return [...document.querySelectorAll('[data-league-link]')].map((li) => ({ text: li.innerText.replace(/\\s+/g, ' ').trim(),"
                               " loaded: (() => { const i = li.querySelector('.app-avatar img'); return i ? i.complete && i.naturalWidth > 0 : false; })() }))")
                r.note("the list: " + json.dumps(rows))
                r.check(len(rows) == 2 and any("Devon Example" in row["text"] and "Linked to Devon Example, Invented Rovers" in row["text"] for row in rows)
                        and any("KC Example" in row["text"] and "Linked to Casey Example, Invented Rovers" in row["text"] for row in rows),
                        "the Admins page should list both identities made from a league record, each with the league player's name and team")
                r.check(all(row["loaded"] for row in rows), "a league player's photo did not load on the Admins page")
                return
            boss.get(APP + "?preview=sessions&lang=en#/admin/admins")
            boss.wait("return Boolean(document.querySelector('[data-league-link]')) && document.documentElement.lang === 'en'", 30,
                      "the league links in English")
            photos_settled(boss, "[data-admins-league]")
            rows = boss.js("return [...document.querySelectorAll('[data-league-link]')].map((li) => ({ text: li.innerText.replace(/\\s+/g, ' ').trim(),"
                           " loaded: (() => { const i = li.querySelector('.app-avatar img'); return i ? i.complete && i.naturalWidth > 0 : false; })() }))")
            r.note("the links: " + json.dumps(rows))
            r.check(len(rows) == 1 and "Devon Example" in rows[0]["text"] and "Linked to Devon Example, Invented Rovers" in rows[0]["text"],
                    "the Admins page should list the one link that is left, with the league player's name and team")
            r.check(bool(rows) and rows[0]["loaded"], "the linked player's photo did not load on the Admins page")
        if FEATURES["league_admin"]:
            r.step("An admin sees which identity was made from which league player" if TEMPLATE
                   else "An admin sees who is linked to which league player", boss, admin_links, full=True)
        else:
            # The organiser's phone goes back to English here, as it did when the admin's list was read.
            r.step("The Admins page in English: the same two parts, and no list of who holds which league player", boss, admin_plain, full=True)

        def admin_asks():
            if TEMPLATE:
                # Two identities are on the list: the question is asked for the second account's.
                found = boss.js("for (const li of document.querySelectorAll('[data-league-link]')) {"
                                " if (li.innerText.includes('Devon Example')) { li.setAttribute('data-e2e-row', 'devon'); return true; } } return false;")
                r.check(found, "the second account's identity is not on the admins' list")
                boss.click('[data-e2e-row="devon"] [data-league-links="ask"]')
                asked = boss.wait("return document.querySelector('[data-league-links-ask]')?.textContent.trim() || ''", 15, "the question before removing")
                row = boss.js("const li = document.querySelector('[data-league-links-ask]')?.closest('[data-league-link]');"
                              " return li ? { devon: li.innerText.includes('Devon Example'), buttons: [...li.querySelectorAll('button')].map((x) => x.textContent.trim()) } : null")
                r.note("the page asks: " + asked + " · in that row: " + json.dumps(row))
                r.check(asked == "Remove this link?" and row and row["devon"] and row["buttons"] == ["Yes, remove", "Keep"],
                        "removing should ask first, in the row of the identity it is about, with Yes, remove and Keep")
                r.check(c.sql("select count(*) from public.players where league_ref is not null") == "2", "asking must not remove anything")
                return
            boss.click('[data-league-links="ask"]')
            asked = boss.wait("return document.querySelector('[data-league-links-ask]')?.textContent.trim() || ''", 15, "the question before removing")
            buttons = boss.js("return [...document.querySelectorAll('[data-league-link] button')].map((x) => x.textContent.trim())")
            r.note("the page asks: " + asked + " · buttons: " + " / ".join(buttons))
            r.check(asked == "Remove this link?" and buttons == ["Yes, remove", "Keep"], "removing a link should ask first, with Yes, remove and Keep")
            r.check(c.sql("select count(*) from public.players where league_ref is not null") == "1", "asking must not remove anything")
        if FEATURES["league_admin"]:
            r.step("“Remove the link” asks first", boss, admin_asks, full=True)

        def admin_removes():
            if TEMPLATE:
                boss.click('[data-league-links="confirm"]')
                said = boss.wait("const s = document.querySelector('[data-league-links-status]'); const t = s ? s.textContent.trim() : '';"
                                 " return t && document.querySelectorAll('[data-league-link]').length === 1 ? t : '';", 25, "the league record to be taken off")
                r.note("the page says: " + said + " · left on the list: " + re.sub(r"\s+", " ", boss.text("[data-league-link]") or ""))
                r.check(said == "The link is removed.", "removing did not say that it is removed")
                left = c.sql(made_sql)
                r.note("in the database, still made from a league record: " + left)
                r.check(left == "KC Example nccsf:90101", "the database should hold the first account's league record and no other")
                two.get(APP + "?preview=sessions&lang=en#/identity")
                two.wait("return Boolean(document.querySelector('.app-identity-card')) && document.documentElement.lang === 'en'", 30, "the member's My identity")
                if FEATURES["profile_five"]:
                    two.wait(needs_js, 20, "the list of what the profile still needs")
                    lacking = two.js(MISSING_JS)
                    r.note("the member's My identity now lists what the profile needs: " + " / ".join(lacking))
                    r.check(lacking == ["A picture"], "without the league's photo the member's profile should need a picture, and nothing else")
                face = two.js("const a = document.querySelector('.app-identity-card .app-avatar');"
                              " return a ? { initials: a.dataset.initials, photo: a.querySelector('img')?.getAttribute('src') || '' } : null")
                r.note("the member's card: " + json.dumps(face))
                r.check(face and not face["photo"] and face["initials"] == "DE", "the member's card should show DE, and no photo")
                r.check(not two.exists("[data-identity-league] [data-league]"), "the league is shown to an account that has an identity")
                outside = [path for path in PHOTO_HITS if not LEAGUE_PHOTO.match(path)]
                r.check(not outside, "the browsers asked the league's server for something other than a player's small photo: " + ", ".join(outside[:4]))
                return
            boss.click('[data-league-links="confirm"]')
            said = boss.wait("const s = document.querySelector('[data-league-links-status]'); const t = s ? s.textContent.trim() : '';"
                             " return t && document.querySelector('[data-league-links-none]') ? t : '';", 25, "the link to be removed")
            r.note("the page says: " + said + " · " + (boss.text("[data-league-links-none]") or ""))
            r.check(said == "The link is removed.", "removing a link did not say that it is removed")
            left = c.sql("select count(*) from public.players where league_ref is not null")
            r.note("in the database, identities still linked: " + left)
            r.check(left == "0", "the database still holds a link")
            two.get(APP + "?preview=sessions&lang=en#/identity")
            two.wait("return Boolean(document.querySelector('[data-identity-league] [data-league]'))", 30, "the member's league block, offering the picker again")
            r.check(not two.exists('[data-identity-league="unlink"]'), "the member whose link an admin removed still has it on My identity")
            r.note("the member's My identity now says: " + re.sub(r"\s+", " ", two.text("[data-identity-league]") or ""))
            outside = [path for path in PHOTO_HITS if not LEAGUE_PHOTO.match(path)]
            r.check(not outside, "the browsers asked the league's server for something other than a player's small photo: " + ", ".join(outside[:4]))
        if FEATURES["league_admin"]:
            r.step("The admin removes it: the member's card shows the name's characters, and the profile asks for a picture" if TEMPLATE
                   else "The admin removes the link; the member can link again", boss, admin_removes, full=True)

    if FEATURES["identity_from_league"]:
        three = c.phone("league 3")

        def league_offer():
            sign_in_with_code(c, three, JORDAN)
            nav(c, three, "#/identity")
            three.wait("return Boolean(document.querySelector('[data-identity-league] [data-league-action=\"open\"]'))", 25, "the offer to find yourself in the league")
            r.note("Your player identity says: " + re.sub(r"\s+", " ", three.text("[data-identity-own]") or ""))
            r.check(three.exists('[data-identity-action="create-self"]'), "typing the identity by hand is no longer offered")
            first = three.js("const a = document.querySelector('[data-identity-league] [data-league-action=\"open\"]'), b = document.querySelector('[data-identity-action=\"create-self\"]');"
                             " return Boolean(a && b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING))")
            r.check(first, "Find yourself in the league does not come before Create my identity")
            r.check("League photo" not in (three.text("#app") or ""), "the page still has a League photo section")
        r.step("A new account with no identity opens My identity: the league first, typing by hand second", three, league_offer, full=True)

        def league_faces():
            _, seen = open_picker(three)
            r.note("players shown: " + json.dumps(seen))
            jordan = next((player for player in seen if player["name"] == "Jordan Example"), None)
            r.check(jordan and jordan["canPick"], "Jordan Example cannot be picked")
        r.step("Find yourself in the league, on My identity: choose a team, its players", three, league_faces, full=True)

        def from_league():
            if TEMPLATE:
                three.click('[data-league-player="nccsf:90103"]')
                three.find("#identity-display_name")
                photos_settled(three, "[data-identity-picture-preview]")
                held = three.js("return document.querySelector('#identity-display_name').value")
                preview = three.js("const i = document.querySelector('[data-identity-picture-preview] .app-avatar img');"
                                   " return i ? { src: i.getAttribute('src'), loaded: i.complete && i.naturalWidth > 0 } : null")
                r.note("the form opened: " + re.sub(r"\s+", " ", three.text("[data-identity-template]") or "") + f" · the name field holds “{held}” · under the picture: "
                       + (three.text("[data-identity-picture-status]") or ""))
                r.check(held == "Jordan Example", "the form was not filled in with the league's name")
                r.check(preview and "/thumb-90103." in preview["src"] and preview["loaded"], "the form does not show the league's photo of the player")
                r.check(c.sql("select count(*) from public.players where display_name = 'Jordan Example'") == "0", "tapping yourself saved an identity before the form was saved")
                three.js("document.querySelector('[data-identity-detail]').scrollIntoView({ block: 'start' })")
                three.shot(r.out / "league-form.png")       # the form, filled in from the league's record
                if fill_rest(three, "1993-11-12", "+1 (650) 555-0106", 21):
                    r.note("the form asks for five things: a date of birth, a phone number and a shirt number were given; the league's photo is the picture")
                three.click('[data-identity-action="save"]')
                name = three.wait("return (document.querySelector('.app-identity-card h3')?.textContent || '').trim()", 30, "the identity to be created")
                said = three.wait("const s = document.querySelector('[data-identity-status]'); const t = s ? s.textContent.trim() : '';"
                                  " return t && !t.endsWith('...') ? t : ''", 15, "the page to say what happened")
                three.wait("return Boolean(document.querySelector('.app-identity-card .app-avatar img'))", 20, "the league's photo on the card")
                photos_settled(three, "[data-identity-own]")
                card = three.js(card_face_js)
                r.note(f"the identity now shown: {name} · the page says: {said}")
                r.check(name == "Jordan Example" and said.startswith("The player identity was created."), "the identity was not created with the league's name")
                r.check(card and "/thumb-90103." in card["src"] and card["loaded"], "the card does not show the league's photo")
                r.check(not three.exists('[data-identity-action="create-self"]') and not three.exists("[data-identity-league] [data-league]"),
                        "the league or Create my identity is still offered although the identity exists")
                saved = c.sql("select display_name || ' ' || coalesce(league_ref, '(no league record)') || ' photo:' || (photo_url is not null) || ' account:' || (account_id is not null)"
                              " || ' own picture:' || (avatar is not null) from public.players where display_name = 'Jordan Example'")
                r.note("in the database: " + saved)
                r.check(saved == "Jordan Example nccsf:90103 photo:true account:true own picture:false",
                        "the database does not hold one identity with the league's name and the league photo's address")
                return
            three.click('[data-league-player="nccsf:90103"]')
            name = three.wait("return (document.querySelector('.app-identity-card h3')?.textContent || '').trim()", 30, "the identity to be created")
            said = three.wait("const s = document.querySelector('[data-identity-status]'); return s && s.textContent.trim() ? s.textContent.trim() : ''", 15,
                              "the page to say what happened")
            r.note(f"the identity now shown: {name} · the page says: {said}")
            r.check(name == "Jordan Example", "the identity was not created with the league's name")
            r.check(said.startswith("Your identity was created from your league record."), "the page did not say that the identity was created from the league record")
            three.wait("return Boolean(document.querySelector('[data-identity-league=\"unlink\"]'))", 25, "the link to show under the identity")
            photos_settled(three, "[data-identity-league]")
            r.check(not three.exists('[data-identity-action="create-self"]'), "Create my identity is still offered although the identity exists")
            saved = c.sql("select display_name || ' ' || coalesce(league_ref, '(no link)') || ' photo:' || (photo_url is not null) || ' account:' || (account_id is not null)"
                          " from public.players where display_name = 'Jordan Example'")
            r.note("in the database: " + saved)
            r.check(saved == "Jordan Example nccsf:90103 photo:true account:true", "the database does not hold one identity with the league's name, link and photo")
        r.step("Tap yourself: the form opens filled in from the league's record; with the rest added and saved, the identity is created" if TEMPLATE
               else "Tap yourself: the identity is created from the league's record, with its name and photo", three, from_league, full=True)

        def from_league_chinese():
            if TEMPLATE:
                three.get(APP + "?preview=sessions&lang=zh#/identity")
                three.wait("return Boolean(document.querySelector('.app-identity-card .app-avatar img'))", 30, "the card with the league's photo")
                photos_settled(three, "[data-identity-own]")
                block = re.sub(r"\s+", " ", three.text("[data-identity-own]") or "")
                r.note("Your player identity, in Chinese: " + block)
                r.check("Jordan Example" in block, "the league's name is not shown as written")
                three.click(own_card)
                three.find("#identity-avatar")
                three.wait("return /[\\u3400-\\u9fff]/.test(document.querySelector('[data-identity-picture-status]')?.textContent || '')", 15, "the form in Chinese")
                under = three.text("[data-identity-picture-status]") or ""
                r.note("in the form, under the picture: " + under)
                r.check(under == "这是你在联赛的照片。想用自己的头像，请点“选择图片”。", "the sentence under the league's photo is not in Chinese")
                left = three.js(LEFT_ENGLISH_JS)
                r.check(not left, "English left on My identity: " + " | ".join(left[:6]))
                three.js("document.querySelector('[data-identity-picture]').scrollIntoView({ block: 'center' })")
                return
            three.get(APP + "?preview=sessions&lang=zh#/identity")
            three.wait("return Boolean(document.querySelector('[data-identity-league=\"unlink\"]'))", 30, "the link under the identity")
            photos_settled(three, "[data-identity-league]")
            block = re.sub(r"\s+", " ", three.text("[data-identity-own]") or "")
            r.note("Your player identity, in Chinese: " + block)
            r.check("Jordan Example" in block, "the league's name is not shown as written")
            r.check(not re.search(r"Linked to|Remove the link|League photo", block), "a sentence of the league link is not in Chinese: " + block)
        r.step("The identity made from the league's record, in Chinese" if TEMPLATE
               else "The identity created from the league, in Chinese", three, from_league_chinese, full=True)


# ---------------------------------------------------------------------------------------------
# Sign-in with a password.

TABBY = "tabby@example.com"   # an invented address for the Email code tab's own steps

PASSWORD_ANSWER_JS = r"""
const e = document.querySelector('.app-sign-in-password-error'); const s = document.querySelector('.app-sign-in-password-status');
const u = document.querySelector('.app-user');
if (u) return 'IN:' + u.textContent.trim();
if (e && !e.hidden && e.textContent.trim()) return 'E:' + e.textContent.trim();
const said = s ? s.textContent.trim() : '';
return said && !said.endsWith('...') ? 'S:' + said : '';
"""


def use_password(c, b, email, password, create=False):
    """Fill the password form and press its button. Returns what the page answers: IN:, S: or E:."""
    b.find("#app-sign-in-password")
    if two_tabs(b):
        # Sign in and Register are two tabs, each with its own form.
        kind = "register" if create else "password"
        way(b, kind)
        b.type(f"#app-sign-in-{kind}-email", email)
        b.type("#app-sign-in-register-password" if create else "#app-sign-in-password", password)
        b.click(f".app-sign-in-{kind}-submit")
        answer = b.wait(PASSWORD_ANSWER_JS.replace("app-sign-in-password-", f"app-sign-in-{kind}-"), 30, "the form to be answered")
        left = b.js("return [...document.querySelectorAll('.app-sign-in input[type=\"password\"]')].map((f) => f.value).join('')")
        if left:
            c.report.problem("a password is still in its field after the answer")
        return answer
    way(b, "password")
    making = b.js("return document.querySelector('.app-sign-in-password-submit').textContent.trim() === 'Create account'")
    if making != create:
        b.click(".app-sign-in-password-mode")
    b.type("#app-sign-in-password-email", email)
    b.type("#app-sign-in-password", password)
    b.click(".app-sign-in-password-submit")
    answer = b.wait(PASSWORD_ANSWER_JS, 30, "the password form to be answered")
    left = b.js("const f = document.querySelector('#app-sign-in-password'); return f ? f.value : ''")
    if left:
        c.report.problem("the password is still in its field after the answer")
    return answer


def sign_out(c, b):
    if FEATURES["slim_top"]:
        # Sign out stands at the foot of the page, beside the account's name.
        clear_bar(c, b)
        b.click('#app-footer a[href="#/sign-out"]')
    else:
        b.click('.app-session a[href="#/sign-out"]')
    said = b.wait("const n = document.querySelector('.app-sign-in .app-success'); return n ? n.textContent.trim() : ''", 25, "the sign-in page after signing out")
    c.report.note("after signing out the page says: " + said)


def password(c):
    r = c.report
    a, b, d, e = c.phone("password 1"), c.phone("password 2"), c.phone("password 3"), c.phone("password 4")
    holder = {}

    CODE_SENT_JS = ("const e = document.querySelector('.app-sign-in-code-send-error'); const s = document.querySelector('.app-sign-in-code-send-status');"
                    " if (e && !e.hidden && e.textContent.trim()) return 'E:' + e.textContent.trim();"
                    " return s && s.textContent.includes('arrive shortly') ? 'S:' + s.textContent.trim() : '';")
    CODE_CHECKED_JS = ("const e = document.querySelector(arguments[0]); const u = document.querySelector('.app-user');"
                       " if (u) return 'IN:' + u.textContent.trim(); return e && !e.hidden && e.textContent.trim() ? 'E:' + e.textContent.trim() : '';")

    if FEATURES["two_tabs"]:
        t = c.phone("tabs")
        tabs_js = ("return [...document.querySelectorAll('.app-sign-in [role=\"tab\"]')]"
                   ".map((x) => x.textContent.trim() + (x.getAttribute('aria-selected') === 'true' ? '*' : ''))")
        shown_js = ("return [...document.querySelectorAll('.app-sign-in [role=\"tabpanel\"]')]"
                    ".filter((p) => !p.hidden && p.offsetParent !== null).map((p) => p.dataset.signInPanel).join(',')")
        forms_js = ("return [...document.querySelectorAll('.app-sign-in form')]"
                    ".filter((f) => f.offsetParent !== null && !f.closest('details:not([open])')).length")
        height_js = "return document.documentElement.scrollHeight"
        by_code = "[data-sign-in-by-code]"

        def opens():
            t.get(APP + "?preview=sessions#/sign-in")
            t.find("#app-sign-in-password")
            tabs = t.js(tabs_js)
            r.note("the tabs: " + " / ".join(tabs))
            r.check(tabs == ["Sign in*", "Register"], "the sign-in page does not open on Sign in, with Register beside it")
            r.check(t.js(shown_js) == "signin" and t.js(forms_js) == 1, "the password form is not the one form on the screen")
            r.check(not t.exists('[data-sign-in-tab="link"]') and not t.exists("#app-sign-in-email"),
                    "the page still has a tab or a form that asks for a link alone")
            r.note(f"the page is {t.js(height_js)} px high on a phone 844 px high")
        r.step("The sign-in page opens on Sign in, with one form on the screen, and Register beside it", t, opens, full=True)

        def register_tab():
            t.click('[data-sign-in-tab="register"]')
            r.check(t.js(shown_js) == "register" and t.js(forms_js) == 1, "pressing Register did not show its form alone")
            said = re.sub(r"\s+", " ", t.text("[data-sign-in-guest]") or "")
            r.note("the Register tab: " + (t.text("#app-sign-in-title" if FEATURES["account_heading"] else "#app-sign-in-register-title") or "") + " · for people who need no account: " + said)
            r.check(("No account needed" if FEATURES["account_heading"] else "You do not need an account") in said, "the Register tab does not say who needs no account")
            r.note(f"the page is {t.js(height_js)} px high")
        r.step("The Register tab", t, register_tab, full=True)

        def by_code_part():
            t.click('[data-sign-in-tab="signin"]')
            r.note("under the password form, folded: " + (t.text(by_code + " > summary") or ""))
            r.check(t.js("return document.querySelector(arguments[0]).open", by_code) is False, "the code part is open before it is asked for")
            t.click(by_code + " > summary")
            t.wait("return document.querySelector(arguments[0]).open === true", 5, "the code part to open", args=(by_code,))
            r.check(t.js(shown_js) == "signin" and t.js(forms_js) == 2, "the code's form did not open under the password form")
            r.note(f"the page is {t.js(height_js)} px high")
        r.step("Sign in with a code by email is folded under the password form, and opens there", t, by_code_part, full=True)

        def send_code_here():
            t.type("#app-sign-in-code-email", TABBY)
            t.click(".app-sign-in-code-send")
            said = t.wait(CODE_SENT_JS, 25, "the request for the code to be answered")
            r.note("the page says: " + said[2:])
            r.check(said.startswith("S:"), "asking for the code was refused")
            r.check(t.js("return document.activeElement?.id") == "app-sign-in-code", "the code field did not take the keyboard")
            r.check(t.js("return document.querySelector('.app-sign-in-code-send').textContent.trim()") == "Send the code again", "the button does not offer to send again")
            message = c.mail.newest(TABBY)
            r.note(f"email “{message['subject']}” arrived; code: {'yes' if mail_code(message) else 'NO'}")
            t.type("#app-sign-in-code", mail_code(message) or "")
            r.check(t.js(shown_js) == "signin", "the page left the Sign in tab")
        r.step("Send me the code and the code's field are in one place: the email's code typed in", t, send_code_here, full=True)

        def code_signs_in():
            t.click(".app-sign-in-code-submit")
            answer = t.wait(CODE_CHECKED_JS, 25, "the code to be checked", args=(".app-sign-in-code-error",))
            if not answer.startswith("IN:"):
                raise AssertionError("the code was refused: " + answer[2:])
            r.note("signed in as: " + answer[3:] + ", without changing tabs")
            sign_out(c, t)
        r.step("That code signs in, without changing tabs", t, code_signs_in, full=True)

        def zh_tabs():
            t.get(APP + "?preview=sessions&lang=zh#/sign-in")
            t.wait("return document.querySelector('[data-sign-in-tab=\"register\"]')?.textContent.trim() === '注册'", 30, "the tabs in Chinese")
            names = t.js(tabs_js)
            r.note("the tabs in Chinese: " + " / ".join(names))
            r.check(names == ["登录*", "注册"], "the tabs are not in Chinese")
            t.click(by_code + " > summary")
            t.wait("return document.querySelector(arguments[0]).open === true", 5, "the code part to open", args=(by_code,))
            left = t.js(LEFT_ENGLISH_JS)
            r.check(not left, "English left on the Sign in tab: " + " | ".join(left[:6]))
            words = t.js("const f = document.querySelector('.app-sign-in-code'); return [...f.querySelectorAll('button')].map((b) => b.textContent.trim())")
            r.note("the code part's buttons in Chinese: " + " / ".join(words))
            r.check(words == ["发送验证码", "用验证码登录"], "the code part's buttons are not in Chinese")
            # Register comes last, so that the step's picture is of it.
            t.click('[data-sign-in-tab="register"]')
            left = t.js(LEFT_ENGLISH_JS)
            r.check(not left, "English left on the Register tab: " + " | ".join(left[:6]))
            r.note("the Register tab in Chinese: " + re.sub(r"\s+", " ", t.text('[data-sign-in-panel="register"]') or ""))
        r.step("The two tabs in Chinese", t, zh_tabs, full=True)

    elif FEATURES["tabs"]:
        t = c.phone("tabs")
        tabs_js = ("return [...document.querySelectorAll('.app-sign-in [role=\"tab\"]')]"
                   ".map((x) => x.textContent.trim() + (x.getAttribute('aria-selected') === 'true' ? '*' : ''))")
        shown_js = ("return [...document.querySelectorAll('.app-sign-in [role=\"tabpanel\"]')]"
                    ".filter((p) => !p.hidden && p.offsetParent !== null).map((p) => p.dataset.signInPanel).join(',')")
        forms_js = "return [...document.querySelectorAll('.app-sign-in form')].filter((f) => f.offsetParent !== null).length"

        def opens():
            t.get(APP + "?preview=sessions#/sign-in")
            t.find("#app-sign-in-password")
            tabs = t.js(tabs_js)
            r.note("the tabs: " + " / ".join(tabs))
            r.check(tabs == ["Password*", "Email link", "Email code"], "the sign-in page does not open on the Password tab of three")
            r.check(t.js(shown_js) == "password" and t.js(forms_js) == 1, "the password form is not the one form on the screen")
            r.note(f"the page is {t.js('return document.documentElement.scrollHeight')} px high on a phone 844 px high")
        r.step("The sign-in page opens on the Password tab, with one form on the screen", t, opens, full=True)

        def link_tab():
            t.click('[data-sign-in-tab="link"]')
            r.check(t.js(shown_js) == "link" and t.js(forms_js) == 1, "pressing Email link did not show its form alone")
            r.note(f"the page is {t.js('return document.documentElement.scrollHeight')} px high")
        r.step("The Email link tab", t, link_tab, full=True)

        def code_tab():
            t.click('[data-sign-in-tab="code"]')
            r.check(t.js(shown_js) == "code" and t.js(forms_js) == 1, "pressing Email code did not show its form alone")
            r.note(f"the page is {t.js('return document.documentElement.scrollHeight')} px high")
        r.step("The Email code tab", t, code_tab, full=True)

        if FEATURES["code_send"]:
            def send_from_code_tab():
                t.type("#app-sign-in-code-email", TABBY)
                t.click(".app-sign-in-code-send")
                said = t.wait("const e = document.querySelector('.app-sign-in-code-send-error'); const s = document.querySelector('.app-sign-in-code-send-status');"
                              " if (e && !e.hidden && e.textContent.trim()) return 'E:' + e.textContent.trim();"
                              " return s && s.textContent.includes('arrive shortly') ? 'S:' + s.textContent.trim() : '';", 25, "the request from the Email code tab to be answered")
                r.note("the page says: " + said[2:])
                r.check(said.startswith("S:"), "asking for the email from the Email code tab was refused")
                r.check(t.js("return document.activeElement?.id") == "app-sign-in-code", "the code field did not take the keyboard")
                r.check(t.js("return document.querySelector('.app-sign-in-code-send').textContent.trim()") == "Send the code again", "the button does not offer to send again")
                message = c.mail.newest(TABBY)
                r.note(f"email “{message['subject']}” arrived; code: {'yes' if mail_code(message) else 'NO'}")
                t.type("#app-sign-in-code", mail_code(message) or "")
                r.check(t.js(shown_js) == "code", "the page left the Email code tab")
            r.step("On the Email code tab: Send me the code, and the email's code typed in", t, send_from_code_tab, full=True)

            def code_signs_in():
                t.click(".app-sign-in-code-submit")
                answer = t.wait("const e = document.querySelector('.app-sign-in-code-error'); const u = document.querySelector('.app-user');"
                                " if (u) return 'IN:' + u.textContent.trim(); return e && !e.hidden && e.textContent.trim() ? 'E:' + e.textContent.trim() : '';",
                                25, "the code to be checked")
                if not answer.startswith("IN:"):
                    raise AssertionError("the code asked for from the Email code tab was refused: " + answer[2:])
                r.note("signed in as: " + answer[3:] + ", without ever opening the Email link tab")
                sign_out(c, t)
            r.step("That code signs in, without leaving the tab", t, code_signs_in, full=True)

        def zh_tabs():
            t.get(APP + "?preview=sessions&lang=zh#/sign-in")
            t.wait("return document.querySelector('[data-sign-in-tab=\"code\"]')?.textContent.trim() === '邮件验证码'", 30, "the tabs in Chinese")
            names = t.js(tabs_js)
            r.note("the tabs in Chinese: " + " / ".join(names))
            r.check(names == ["密码*", "邮件链接", "邮件验证码"], "the tabs are not in Chinese")
            # The Email code tab comes last, so that the step's picture is of it.
            for name in ("link", "password", "code"):
                t.click(f'[data-sign-in-tab="{name}"]')
                left = t.js(LEFT_ENGLISH_JS)
                r.check(not left, f"English left on the {name} tab: " + " | ".join(left[:6]))
            if FEATURES["code_send"]:
                words = t.js("const f = document.querySelector('.app-sign-in-code'); return [...f.querySelectorAll('button')].map((b) => b.textContent.trim())")
                r.note("the Email code tab's buttons in Chinese: " + " / ".join(words))
                r.check(words == ["发送验证码", "用验证码登录"], "the Email code tab's buttons are not in Chinese")
        r.step("The tabs in Chinese", t, zh_tabs, full=True)

    def create():
        a.get(APP + "?preview=sessions#/sign-in")
        a.find("#app-sign-in-password")
        heads = a.js("return [...document.querySelectorAll('.app-sign-in h2')].map((h) => h.textContent.trim())")
        r.note("the sign-in page's parts: " + " / ".join(heads))
        if FEATURES["account_heading"]:
            r.check(a.text("#app-sign-in-title") == "Sign in" and a.js("return document.querySelector('.app-sign-in-password').getBoundingClientRect().height > 0"),
                    "the sign-in heading or its password form is absent")
        elif FEATURES["tabs"]:
            r.check(heads[0] == "Sign in with your password", "the password form is not first on the sign-in page")
        else:
            r.check(heads[:2] == ["Sign in with your password", "Or sign in with an email link"], "the password form is not first on the sign-in page")
        answer = use_password(c, a, PAT, PASSWORD_ONE, create=True)
        r.note("the page says: " + answer[2:])
        r.check(answer.startswith("S:Almost done."), "a new account was not told to confirm its address")
        holder["pat"] = c.mail.newest(PAT)
        link = mail_link(holder["pat"])
        r.note(f"email “{holder['pat']['subject']}” arrived; code: {'yes' if mail_code(holder['pat']) else 'NO'}; link: " + masked(link))
        r.check(holder["pat"]["subject"] == TEMPLATES["confirmation"][0], "a new account should get the confirmation email")
    r.step("Create an account with an email address and a password", a, create, full=True)

    def unconfirmed():
        answer = use_password(c, a, PAT, PASSWORD_ONE)
        r.note("signing in before the address is confirmed: " + ("SIGNED IN" if answer.startswith("IN:") else answer[2:]))
        r.check(answer.startswith("E:This email address is not confirmed yet."), "before confirming, the page should say the address is not confirmed")
    r.step("Before the address is confirmed the password does not sign in, and the page says why", a, unconfirmed, full=True)

    def link():
        open_link(a, mail_link(holder["pat"]))
        r.note("after opening the confirmation link in this browser" + (" and pressing its button" if FEATURES["link_button"] else "") + ", signed in as: " + signed_in(a))
        r.note("address: " + a.js("return location.pathname + location.hash"))
    r.step("Open the confirmation link in the same browser: signed in", a, link, full=True)

    def again():
        sign_out(c, a)
        answer = use_password(c, a, PAT, PASSWORD_ONE)
        if not answer.startswith("IN:"):
            raise AssertionError("the password was refused: " + answer[2:])
        r.note("signed in with the password as: " + answer[3:])
    r.step("Sign out, then sign in with the email address and the password: no email needed", a, again, full=True)

    def wrong():
        d.get(APP + "?preview=sessions#/sign-in")
        first = use_password(c, d, PAT, "not-the-password")
        r.note("a wrong password: " + ("SIGNED IN" if first.startswith("IN:") else first[2:]))
        second = use_password(c, d, "nobody@example.com", PASSWORD_ONE)
        r.note("an address with no account: " + ("SIGNED IN" if second.startswith("IN:") else second[2:]))
        r.check(first.startswith("E:The email or password is not right."), "a wrong password was not refused with the fixed sentence")
        r.check(first == second, "the page tells a wrong password from an unknown address")
    r.step("A wrong password and an unknown address are refused with the same words", d, wrong, full=True)

    def code():
        b.get(APP + "?preview=sessions#/sign-in")
        answer = use_password(c, b, QUINN, PASSWORD_TWO, create=True)
        where = ("Type the code below" if FEATURES["two_tabs"] else "type its code on the Email code tab" if FEATURES["tabs"]
                 else "type its code below")
        r.note("the page says: " + answer[2:])
        r.check(answer.startswith("S:Almost done.") and where in answer, "with the code form on the page the new account should be told about the code")
        message = c.mail.newest(QUINN)
        if FEATURES["two_tabs"]:
            # The code's field appeared under the form that made the account, and has the keyboard.
            r.check(b.js("return document.querySelector('[data-sign-in-register-code]').hidden") is False
                    and b.js("return document.activeElement?.id") == "app-sign-in-register-code",
                    "the field for the new account's code did not appear with the keyboard in it")
            b.js("document.querySelector('.app-sign-in-register-status').scrollIntoView({ block: 'start' })")
            b.shot(c.report.out / "register-code.png")       # the Register tab, waiting for the email's code
            b.type("#app-sign-in-register-code", mail_code(message) or "")
            b.click(".app-sign-in-register-code-submit")
            result = b.wait(CODE_CHECKED_JS, 25, "the code to be checked", args=(".app-sign-in-register-code-error",))
        else:
            filled = b.js("return document.querySelector('#app-sign-in-code-email')?.value")
            r.check(filled == QUINN, f"the code form was not filled with the new account's address; it holds “{filled}”")
            result = type_code(c, b, QUINN, mail_code(message) or "")
        if not result.startswith("IN:"):
            raise AssertionError("the code of the confirmation email was refused: " + result[2:])
        r.note("confirmed with the code and signed in as: " + result[3:])
        sign_out(c, b)
        back = use_password(c, b, QUINN, PASSWORD_TWO)
        r.check(back.startswith("IN:"), "after confirming with the code the password does not sign in: " + back[2:])
    r.step("Another new account confirms with the code from the email instead of the link, then uses its password", b, code, full=True)

    def taken():
        before = len(c.mail._list(PAT))
        answer = use_password(c, d, PAT, "another-password-1", create=True)
        r.note("creating an account for an address that has one: " + answer[2:])
        r.check(not answer.startswith("IN:"), "creating an account for an address that has one signed in")
        time.sleep(3)
        after = len(c.mail._list(PAT))
        r.note(f"emails to that address: {before} before, {after} after")
        refused = use_password(c, d, PAT, "another-password-1")
        r.check(refused.startswith("E:The email or password is not right."), "the second password signs in to the existing account")
        kept = use_password(c, d, PAT, PASSWORD_ONE)
        r.check(kept.startswith("IN:"), "the existing account's own password stopped working: " + kept[2:])
        r.note("the existing account still signs in with its own password, and not with the other one")
    r.step("Creating an account for an address that already has one changes nothing about it", d, taken, full=True)

    def link_only():
        sign_in_with_code(c, e, LINA)
        nav(c, e, "#/identity")
        e.find("#account-password")
        r.note("My identity says: " + re.sub(r"\s+", " ", e.text("[data-identity-password]") or ""))
        e.type("#account-password", PASSWORD_THREE)
        e.click("[data-password-save]")
        said = e.wait("const s = document.querySelector('[data-password-status]'); const x = document.querySelector('[data-password-error]');"
                      " if (x && !x.hidden && x.textContent.trim()) return 'E:' + x.textContent.trim();"
                      " const t = s ? s.textContent.trim() : ''; return t && !t.endsWith('...') ? 'S:' + t : '';", 25, "the password to be saved")
        r.note("the screen says: " + said[2:])
        r.check(said.startswith("S:Password saved."), "the password was not saved")
        r.check(e.js("return document.querySelector('#account-password').value") == "", "the password is still in its field after saving")
        e.js("document.querySelector('[data-identity-password]')?.scrollIntoView({ block: 'center', behavior: 'instant' })")
    r.step("An account that only ever used the email sets a password in My identity", e, link_only, full=True)

    def link_only_signs_in():
        sign_out(c, e)
        answer = use_password(c, e, LINA, PASSWORD_THREE)
        r.check(answer.startswith("IN:"), "the password set in My identity does not sign in: " + answer[2:])
        r.note("signed in with the new password as: " + answer[3:])
    r.step("That account signs out and signs in with the password it set", e, link_only_signs_in, full=True)

    if FEATURES["profile_five"]:
        five_sql = ("select coalesce(date_of_birth::text, '-') || ' | ' || coalesce(phone, '-') || ' | ' || coalesce(preferred_number::text, '-') || ' | ' "
                    "|| case when avatar is null then 'no picture' else 'a picture' end from public.players where display_name = 'Lina Example'")
        front_js = ("return [...document.querySelectorAll('[data-identity-form] label[for^=\"identity-\"]')]"
                    ".filter((l) => !l.closest('details')).map((l) => l.textContent.trim())")
        errors_js = ("return [...document.querySelectorAll('[data-identity-form] [data-field-error]')].filter((o) => !o.hidden)"
                     ".map((o) => o.dataset.fieldError + ': ' + o.textContent.trim())")

        def five_asked():
            nav(c, e, "#/identity")
            e.click('[data-identity-action="create-self"]')
            e.find("#identity-display_name")
            front = e.js(front_js)
            r.note("the form starts with: " + " · ".join(front))
            r.check(front == ["Display name (required)", "Picture (required)", "Date of birth (required)", "Phone number (required)",
                              "Preferred shirt number (required)", "Chinese name (optional)", "WeChat ID (optional)"],
                    "the form does not start with the five things, then the Chinese name and the WeChat ID")
            e.type("#identity-display_name", "Lina Example")
            e.click('[data-identity-action="save"]')
            e.wait("return document.querySelectorAll('[data-identity-form] [data-field-error]:not([hidden])').length", 15, "the form to say what is missing")
            said = e.js(errors_js)
            r.note("saved with the name alone, the form says: " + " / ".join(said))
            r.check(said == ["avatar: Add a picture: the club asks every player for one.", "date_of_birth: Enter your date of birth.",
                             "phone: Enter a phone number.", "preferred_number: Enter your shirt number, from 0 to 99."],
                    "saving with the name alone was not refused under each of the four fields")
            r.check(c.sql("select count(*) from public.players where display_name = 'Lina Example'") == "0", "an identity was saved without the five things")
            e.js("document.querySelector('[data-identity-form]').scrollIntoView({ block: 'start' })")
            e.shot(c.report.out / "five-refused.png")       # the form, with a sentence under each field that is missing
        r.step("My identity asks a new player for five things: the name alone is refused, under each field", e, five_asked, full=True)

        def five_given():
            choose_picture(c, e)
            fill_rest(e, "1992-08-09", "+1 (650) 555-0103", 0)
            e.click('[data-identity-action="save"]')
            said = e.wait("const s = document.querySelector('[data-identity-status]'); const t = s ? s.textContent.trim() : '';"
                          " return t && !t.endsWith('...') && !t.endsWith('…') ? t : '';", 25, "the identity to be saved")
            stored = c.sql(five_sql)
            r.note(f"the screen says: {said} · in the database: {stored}")
            r.check("was created" in said and stored == "1992-08-09 | +1 (650) 555-0103 | 0 | a picture", "the identity was not created with the five things (0 is a shirt number)")
            time.sleep(1.5)   # what the profile lacks is read again after a save: give the answer time to arrive
            r.check(e.js(MISSING_JS) == [], "a profile with all five is told that something is missing")
        r.step("With a picture, a date of birth, a phone number and a shirt number the identity is created", e, five_given, full=True)

        def five_listed():
            c.sql("update public.players set phone = null, preferred_number = null where display_name = 'Lina Example'")
            r.note("done in SQL, to stand for an identity saved before the club asked for these: the phone number and the shirt number were taken away")
            e.get(APP + "?preview=sessions&lang=en#/identity")
            e.wait("const b = document.querySelector('[data-identity-missing]'); return Boolean(b && !b.hidden)", 30, "the list of what the profile needs")
            lacking = e.js(MISSING_JS)
            said = re.sub(r"\s+", " ", e.text("[data-identity-missing]") or "")
            r.note("My identity says: " + said)
            r.check(lacking == ["A phone number", "Your shirt number"], "the page does not list the two things the identity lacks")
            r.check(said.endswith("Complete my profile"), "the list has no Complete my profile button")
            e.shot(c.report.out / "five-missing.png")       # the list of what the profile still needs
        r.step("An identity saved before this lacks two of them: My identity lists what the profile still needs", e, five_listed, full=True)

        def five_chinese():
            e.get(APP + "?preview=sessions&lang=zh#/identity")
            e.wait("const b = document.querySelector('[data-identity-missing]'); return Boolean(b && !b.hidden && /[\\u3400-\\u9fff]/.test(b.textContent))", 30,
                   "the list in Chinese")
            lacking = e.js(MISSING_JS)
            r.note("in Chinese: " + re.sub(r"\s+", " ", e.text("[data-identity-missing]") or ""))
            r.check(lacking == ["手机号", "球衣号码"], "the list of what is missing is not in Chinese")
            e.click("[data-identity-missing] button")
            e.find("#identity-phone")
            e.wait("return /[\\u3400-\\u9fff]/.test(document.querySelector('label[for=\"identity-phone\"]')?.textContent || '')", 15, "the form in Chinese")
            front = e.js(front_js)
            r.note("the form starts with: " + " · ".join(front))
            r.check(front == ["显示名称（必填）", "头像（必填）", "出生日期（必填）", "手机号（必填）", "希望的球衣号码（必填）", "中文名（可选）", "微信号（可选）"],
                    "the form's first fields are not in Chinese")
            e.click('[data-identity-action="save"]')
            e.wait("const o = document.querySelector('[data-field-error=\"phone\"]'); return Boolean(o && !o.hidden && /[\\u3400-\\u9fff]/.test(o.textContent))", 15,
                   "the refusal in Chinese")
            said = e.js(errors_js)
            r.note("saved as it is, the form says: " + " / ".join(said))
            r.check(said == ["phone: 请填手机号。", "preferred_number: 请填球衣号码，0 到 99。"], "the refusal under the two fields is not in Chinese")
            left = e.js(LEFT_ENGLISH_JS)
            r.check(not left, "English left on My identity: " + " | ".join(left[:6]))
            e.js("document.querySelector('#identity-phone').scrollIntoView({ block: 'center' })")
        r.step("The list and the form in Chinese", e, five_chinese, full=True)

        def five_completed():
            e.get(APP + "?preview=sessions&lang=en#/identity")
            e.wait("const b = document.querySelector('[data-identity-missing]'); return Boolean(b && !b.hidden) && document.documentElement.lang === 'en'", 30,
                   "My identity in English again")
            e.click("[data-identity-missing] button")
            e.find("#identity-phone")
            r.check(e.js("return document.querySelector('#identity-date_of_birth').value") == "1992-08-09", "the form opened by Complete my profile does not hold what was saved")
            e.type("#identity-phone", "+1 (650) 555-0103")
            e.type("#identity-preferred_number", "23")
            e.click('[data-identity-action="save"]')
            e.wait("return !document.querySelector('[data-identity-form]')", 30, "the form to close after saving")
            time.sleep(1.5)   # what the profile lacks is read again after a save: give the answer time to arrive
            r.check(e.js(MISSING_JS) == [], "after completing the profile the page still lists something")
            stored = c.sql(five_sql)
            r.note("the page says: " + (e.text("[data-identity-status]") or "") + " · in the database: " + stored + " · nothing is listed any more")
            r.check(stored == "1992-08-09 | +1 (650) 555-0103 | 23 | a picture", "completing the profile was not saved")
        r.step("Complete my profile opens the form; the two are given and saved, and nothing is listed any more", e, five_completed, full=True)

    def zh():
        z = c.phone("password zh")
        z.get(APP + "?preview=sessions&lang=zh#/sign-in")
        if FEATURES["account_heading"]:
            z.wait("return document.querySelector('#app-sign-in-title')?.textContent.trim() === '登录'", 30, "the sign-in heading in Chinese")
            z.shot(r.out / "account-signin-zh.png")
        else:
            z.wait("return document.querySelector('#app-sign-in-password-title')?.textContent.trim() === '用密码登录'", 30, "the password form in Chinese")
        if FEATURES["two_tabs"]:
            z.click('[data-sign-in-tab="register"]')
            form, title = ".app-sign-in-register", "创建球员账号"
        else:
            z.click(".app-sign-in-password-mode")
            form, title = ".app-sign-in-password", "创建账号"
        words = z.js("const f = document.querySelector(arguments[0]); return [(f.querySelector('h2') || document.querySelector('#app-sign-in-title')).textContent.trim(),"
                     " ...[...f.querySelectorAll('label, button')].map((x) => x.textContent.trim()), f.querySelector('.app-sign-in-help').textContent.trim()]", form)
        r.note("creating an account, in Chinese: " + " / ".join(words))
        r.check(words[0] == title and "密码" in words, "the form for a new account is not in Chinese")
        left = z.js(LEFT_ENGLISH_JS)
        r.check(not left, "English left on the sign-in page: " + " | ".join(left[:6]))
        a.get(APP + "?preview=sessions&lang=zh#/identity")
        a.wait("return Boolean(document.querySelector('#account-password'))", 30, "the password block")
        block = re.sub(r"\s+", " ", a.text("[data-identity-password]") or "")
        r.note("the password block in Chinese: " + block)
        r.check("保存密码" in block and "新密码" in block, "the password block is not in Chinese")
        left = a.js(LEFT_ENGLISH_JS)
        r.check(not left, "English left on My identity: " + " | ".join(left[:6]))
    r.step("The password form and the password block in Chinese", c.phone("password zh"), zh, full=True)


# ---------------------------------------------------------------------------------------------
# Presets on Manage sessions.

PRESET_ROWS_JS = r"""
return [...document.querySelectorAll('[data-preset]')].map((li) => ({ id: li.dataset.preset,
  text: li.querySelector('.app-presets-about').innerText.replace(/\s+/g, ' ').trim(),
  buttons: [...li.querySelectorAll('button')].map((x) => x.textContent.trim()) }));
"""
def open_presets(b):
    """Where the presets are one line until they are opened, open them, as an admin does before using one."""
    if b.exists("details[data-presets-fold]:not([open])"):
        b.click("details[data-presets-fold] > summary")
        b.wait("return document.querySelector('details[data-presets-fold]').open === true", 5, "the presets to open")


PRESET_SAID_JS = "const s = document.querySelector('[data-presets-status]'); return s ? s.textContent.trim() : '';"


def preset_wait(c, b, expected, timeout=25):
    said = b.wait("const s = document.querySelector('[data-presets-status]'); const t = s ? s.textContent.trim() : '';"
                  " return t && document.querySelector('.app-presets')?.getAttribute('aria-busy') === 'false' ? t : '';", timeout,
                  "the presets block to say what happened")
    c.report.note("the presets block says: " + said)
    c.report.check(expected in said, f"the presets block should say “{expected}”")
    return said


def presets_journey(c):
    r, b, m = c.report, c.phone("organiser"), c.phone("member")
    source = "Thursday pickup, next week"
    holder = {}

    def empty():
        b.get(APP + "?preview=sessions&lang=en#/manage/pickup")
        b.wait("return document.querySelector('.app-presets')?.getAttribute('aria-busy') === 'false'", 30, "the presets block")
        if FEATURES["desk_groups"]:
            desk_ready(b)
        if FEATURES["desk_quick"]:
            r.check(not b.exists("[data-presets-quick], #quick-title"), "no preset should mean no quick panel")
            r.check(b.text("#presets-title") == "Manage presets" and b.exists('a[data-pickup-drafts][href="#/manage/drafts"]'),
                    "empty presets hid management or the schedule")
            b.shot(r.out / "desk-no-presets.png")
        if b.exists("details[data-presets-fold]"):
            closed = b.js("return { open: document.querySelector('details[data-presets-fold]').open,"
                          " height: Math.round(document.querySelector('.app-presets').getBoundingClientRect().height) }")
            r.note(f"the presets as the page opens: one line, {closed['height']} px tall, reading: " + re.sub(r"\s+", " ", b.text("[data-pickup-presets]") or ""))
            r.check(closed["open"] is False and closed["height"] <= 80, "the presets are not one closed line as the page opens")
            open_presets(b)
        r.note("the block says: " + re.sub(r"\s+", " ", b.text("[data-pickup-presets]") or ""))
        r.check(b.exists("[data-presets-none]"), "with no preset the block should say that there is none yet")
        buttons = rows = 0
        for _ in (desk_groups(b) if FEATURES["desk_groups"] else [None]):
            buttons += b.js("return document.querySelectorAll('[data-pickup-action=\"preset\"]').length")
            rows += b.js("return document.querySelectorAll('.app-pickup-row').length")
            if FEATURES["desk_groups"]:
                r.check(b.js("return [...document.querySelectorAll('[data-pickup-row]')].every(row =>"
                             " row.querySelectorAll(':scope > .app-pickup-actions > .app-button').length === 1"
                             " && row.querySelector('[data-pickup-more] [data-pickup-action=preset]')"
                             " && row.querySelector('[data-pickup-more] [data-pickup-action=copy]'))"),
                        "every card should have one main action and both preset and copy under More")
        r.note(f"sessions on the list: {rows}; with a “Save as a preset” button: {buttons}")
        r.check(rows > 0 and buttons == rows, "every session of the list should have a “Save as a preset” button")
    r.step("An admin opens Manage sessions: the presets, none yet", b, empty, full=True)

    def ask_name():
        b.click(row_button(b, source, "preset", None, 20, f"“{source}” with a Save as a preset button"))
        b.find("#preset-name")
        offered = b.js("return document.querySelector('#preset-name').value")
        r.note("the form: " + re.sub(r"\s+", " ", b.text("[data-presets-save]") or "") + " · the name offered: " + offered)
        r.check(offered == source, "the session's title should be offered as the preset's name")
        r.check(b.js("return document.activeElement === document.querySelector('#preset-name')"), "the name field should have the focus")
    r.step("“Save as a preset” on next week's pickup asks for a name, and offers the session's title", b, ask_name, full=True)

    def save():
        b.type("#preset-name", "Thursday pickup")
        b.click('[data-presets-save] button[type="submit"]')
        preset_wait(c, b, 'Preset "Thursday pickup" saved.')
        listed = b.js(PRESET_ROWS_JS)
        r.note("the presets: " + json.dumps(listed, ensure_ascii=False))
        r.check(len(listed) == 1 and listed[0]["text"].startswith("Thursday pickup Pickup Every ") and "Teams: Black" in listed[0]["text"]
                and "White" in listed[0]["text"], "the preset should show its type, weekday, time and the two teams")
        holder["preset"] = listed[0]["id"]
        kept = c.sql("select p.name || ' | ' || p.game_type || ' | ' || p.weekday || ' | ' || to_char(p.start_clock, 'HH24:MI') || ' | ' || p.teams::text"
                     " || ' | ' || (p.weekday = extract(isodow from g.start_time at time zone g.timezone)"
                     " and p.start_clock = date_trunc('minute', g.start_time at time zone g.timezone)::time)"
                     f" from public.session_presets p, public.games g where g.title = '{source}'")
        r.note("in the database: " + kept)
        r.check(kept.endswith("| true") or kept.endswith("| t"), "the preset's weekday and clock time are not those of the session it was saved from")
    r.step("Keep next week's pickup under a name", b, save, full=True)

    def replace():
        b.click(row_button(b, source, "preset", None, 20, f"“{source}” with a Save as a preset button"))
        b.find("#preset-name")
        b.type("#preset-name", "thursday PICKUP")
        b.click('[data-presets-save] button[type="submit"]')
        preset_wait(c, b, 'A preset named "thursday PICKUP" exists.')
        label = b.js("return document.querySelector('[data-presets-save] button[type=\"submit\"]').textContent.trim()")
        r.note("the button now reads: " + label)
        r.check(label == "Replace the preset", "after the refusal the button should offer to replace the preset")
        r.check(c.sql("select count(*) || ' ' || min(name) from public.session_presets") == "1 Thursday pickup", "the refusal changed the presets")
        b.click('[data-presets-save] button[type="submit"]')
        preset_wait(c, b, 'Preset "thursday PICKUP" saved.')
        r.check(c.sql("select count(*) || ' ' || min(name) from public.session_presets") == "1 thursday PICKUP", "replacing should leave one preset, under the new spelling")
        holder["preset"] = b.js(PRESET_ROWS_JS)[0]["id"]
    r.step("The same name again is refused until “Replace the preset” is pressed", b, replace, full=True)

    def start():
        holder["before"] = int(c.sql("select count(*) from public.games"))
        if FEATURES["desk_quick"]:
            # Also exercise the original path, then discard and start from the shortcut on a fresh page.
            open_presets(b)
            b.click(f'[data-presets="start"][data-preset-id="{holder["preset"]}"]')
            b.find("[data-pickup-preset-note]")
            r.check(b.js("return document.querySelector('[data-pickup-form] [name=title]').value") == source,
                    "the full preset manager did not open the original session details")
            b.click('[data-pickup-form] [data-pickup-action="discard"]')
            b.reload()
            desk_ready(b)
            quick = f'[data-presets="quick"][data-preset-id="{holder["preset"]}"]'
            b.wait("return !!document.querySelector(arguments[0])?.getClientRects().length", 15, "the saved preset outside the fold", args=(quick,))
            r.check(not b.exists('[data-presets-fold][open]') and b.text(quick) == "thursday PICKUP"
                    and b.text('#quick-title') == "Quick draft" and b.exists("[data-presets-quick] [data-pickup-drafts]"),
                    "quick choices must show the actual replacement name and the schedule, with management closed")
            b.shot(r.out / "desk-quick-draft.png")
            b.click(quick)
        else:
            open_presets(b)
            b.click(f'[data-presets="start"][data-preset-id="{holder["preset"]}"]')
        b.find("[data-pickup-preset-note]")
        if FEATURES["desk_quick"]:
            r.check(b.exists('[data-presets="quick"]:disabled') and not b.exists('[data-presets-fold][open]')
                    and int(c.sql("select count(*) from public.games")) == holder["before"],
                    "one tap should only open the dated form, not create or publish a session")
        r.note("the form's heading: " + (b.text("[data-pickup-editor] h2") or "") + " · " + (b.text("[data-pickup-preset-note]") or ""))
        seen = b.js("const f = document.querySelector('[data-pickup-form]');"
                    " return { type: f.elements.namedItem('game_type').value, title: f.elements.namedItem('title').value,"
                    " start: f.elements.namedItem('start_time').value, gather: f.elements.namedItem('gather_time').value,"
                    " field: f.elements.namedItem('field_label').value, kit: f.elements.namedItem('kit_color').value,"
                    " capacity: f.elements.namedItem('capacity').value,"
                    " teams: [...f.querySelectorAll('[data-team-name]')].map((n, at) => n.value + ' ' + f.querySelectorAll('[data-team-capacity]')[at].value) }")
        r.note("the form is filled with: " + json.dumps(seen))
        was = c.sql("select to_char(g.start_time at time zone g.timezone, 'HH24:MI') || '|' || extract(isodow from g.start_time at time zone g.timezone)"
                    " || '|' || coalesce(g.field_label, '') || '|' || coalesce(g.kit_color, '') || '|' || g.capacity"
                    " || '|' || (select string_agg(t.name || ' ' || t.capacity, ',' order by t.slot) from public.session_teams t where t.game_id = g.id)"
                    f" from public.games g where g.title = '{source}'").split("|")
        day = datetime.date.fromisoformat(seen["start"][:10])
        r.check(seen["start"][11:16] == was[0] and str(day.isoweekday()) == was[1],
                f"the draft's kick-off is {seen['start']}; the preset's session kicks off at {was[0]} on weekday {was[1]}")
        r.check(day >= datetime.date.today() - datetime.timedelta(days=1), "the draft's date is in the past")
        r.check(seen["type"] == "pickup" and seen["title"] == source and seen["field"] == was[2] and seen["kit"] == was[3] and seen["capacity"] == was[4],
                "the draft does not carry the type, title, field, kit and limit of the preset")
        r.check(",".join(seen["teams"]) == was[5], f"the draft's teams are {seen['teams']}; the preset's session has {was[5]}")
        b.js("document.querySelector('[data-pickup-editor]').scrollIntoView({ block: 'start', behavior: 'instant' })")
    r.step("A new draft from the preset: everything is filled in, and the kick-off is on the next such weekday", b, start, full=True)

    def save_draft():
        b.type('[data-pickup-form] [name="title"]', "Thursday pickup, from the preset")
        b.click('[data-pickup-form] button[type="submit"]')
        pickup_wait(c, b, "Draft saved")
        made = c.sql("select g.status || '|' || g.game_type || '|' || (select count(*) from public.session_teams t where t.game_id = g.id)"
                     " || '|' || (select count(*) from public.games) from public.games g where g.title = 'Thursday pickup, from the preset'")
        r.note("in the database, the new session: " + made)
        r.check(made == f"draft|pickup|2|{holder['before'] + 1}", "one new draft with two teams was expected")
        if FEATURES["desk_groups"]:
            desk_ready(b)
            r.check(b.exists('[data-pickup-group="drafts"][aria-pressed="true"]')
                    and b.js(ROW_BUTTON_JS, "Thursday pickup, from the preset", "publish", None),
                    "the new draft is not shown with Review publication after saving")
    r.step("Saving it makes one more draft, like any other", b, save_draft, full=True)

    if FEATURES["preset_edit"]:
        form = "[data-pickup-form] "
        form_js = ("const f = document.querySelector('[data-pickup-form]');"
                   " const v = (n) => f.elements.namedItem(n)?.value ?? null;"
                   " return { heading: document.querySelector('[data-pickup-editor] h2').textContent.trim(),"
                   " name: v('preset_name'), type: v('game_type'), title: v('title'), start: v('start_time'), gather: v('gather_time'),"
                   " kit: v('kit_color'), capacity: v('capacity'),"
                   " fee: Boolean(f.elements.namedItem('fee_override')), opponent: Boolean(f.elements.namedItem('opponent')),"
                   " address: Boolean(f.elements.namedItem('address')),"
                   " button: f.querySelector('button[type=\"submit\"]').textContent.trim(),"
                   " teams: [...f.querySelectorAll('[data-team-name]')].map((n, at) => n.value + ' ' + f.querySelectorAll('[data-team-capacity]')[at].value) }")
        # id | name | weekday | clock | limit | kit | teams | notes
        stored_sql = ("select p.id || '|' || p.name || '|' || p.weekday || '|' || to_char(p.start_clock, 'HH24:MI') || '|' || coalesce(p.capacity::text, '')"
                      " || '|' || coalesce(p.kit_color, '') || '|' || coalesce((select string_agg((listed.team ->> 'name') || ' ' || (listed.team ->> 'capacity'), ','"
                      " order by listed.place) from jsonb_array_elements(p.teams) with ordinality as listed(team, place)), '')"
                      " || '|' || coalesce(p.notes, '') from public.session_presets p")
        to_top = "document.querySelector(arguments[0]).scrollIntoView({ block: 'start', behavior: 'instant' })"

        def open_edit():
            holder["stored"] = c.sql(stored_sql).split("|", 7)
            holder["games"] = c.sql("select count(*) from public.games")
            open_presets(b)
            buttons = b.js(PRESET_ROWS_JS)[0]["buttons"]
            r.note("each preset has: " + " / ".join(buttons))
            r.check(buttons == ["New draft from this preset", "Edit preset", "Delete preset"], "a preset should have Edit preset between its two other buttons")
            b.js(to_top, "[data-pickup-presets]")
            scroll_settled(b)
            b.shot(r.out / "preset-edit-button.png")
            b.click(f'[data-presets="edit"][data-preset-id="{holder["preset"]}"]')
            b.find("[data-pickup-preset-edit-note]")
            seen = b.js(form_js)
            r.note("the form: " + json.dumps(seen, ensure_ascii=False))
            r.note("it says: " + re.sub(r"\s+", " ", (b.text("[data-pickup-editor] h2 + p") or "") + " " + (b.text("[data-pickup-preset-edit-note]") or "")))
            was = holder["stored"]
            day = datetime.date.fromisoformat(seen["start"][:10])
            r.check(seen["heading"] == "Edit preset" and seen["button"] == "Save preset", "the form should be headed Edit preset, with a Save preset button")
            r.check(seen["name"] == was[1], f"the form should start with the preset's name ({was[1]}), not {seen['name']}")
            r.check(seen["start"][11:16] == was[3] and str(day.isoweekday()) == was[2],
                    f"the form's kick-off is {seen['start']}; the preset is for weekday {was[2]} at {was[3]}")
            r.check(",".join(seen["teams"]) == was[6] and seen["capacity"] == was[4] and seen["kit"] == was[5],
                    "the form does not carry the preset's teams, limit and kit")
            r.check(not seen["fee"] and not seen["opponent"] and seen["address"], "the form should ask for no fee and no opponent, and for the address")
            r.check(not b.exists("[data-pickup-preset-note]"), "the form says it is a draft from a preset")
            b.js(to_top, "[data-pickup-editor]")
            scroll_settled(b)
            b.shot(r.out / "preset-edit-form.png")
        r.step("“Edit preset” opens the form with the preset's name and its details on its next day; no fee and no opponent are asked for", b, open_edit, full=True)

        def change_preset():
            was = holder["stored"]
            b.type(form + '[name="preset_name"]', "Friday pickup")
            # Every time that is set moves one day on: the preset is then for the next weekday, at the same clock times.
            moved = b.js("const f = document.querySelector('[data-pickup-form]'); const out = [];"
                         " for (const name of ['gather_time', 'start_time', 'end_time', 'registration_opens_at', 'registration_closes_at']) {"
                         "   const input = f.elements.namedItem(name); if (!input.value) continue;"
                         "   const [d, t] = input.value.split('T'); const [y, m, day] = d.split('-').map(Number);"
                         "   out.push([name, new Date(Date.UTC(y, m - 1, day + 1)).toISOString().slice(0, 10) + 'T' + t]); }"
                         " return out;")
            for name, value in moved:
                b.set_value(form + f'[name="{name}"]', value)
            b.set_value(b.js("const all = document.querySelectorAll('[data-pickup-form] [data-team-capacity]'); return all[all.length - 1]"), "4")
            b.set_value(form + '[name="kit_color"]', "Blue or yellow")
            r.note("moved one day on: " + ", ".join(f"{name} to {value}" for name, value in moved) + "; the last team's limit to 4; the kit to Blue or yellow")
            b.click(form + 'button[type="submit"]')
            preset_wait(c, b, 'Preset "Friday pickup" saved.')
            now = c.sql(stored_sql).split("|", 7)
            listed = b.js(PRESET_ROWS_JS)
            r.note("in the database: " + " | ".join(now[1:7]) + f" | the same preset as before: {now[0] == was[0]}")
            r.note("the presets: " + json.dumps(listed, ensure_ascii=False))
            teams = was[6].split(",")
            teams[-1] = teams[-1].rsplit(" ", 1)[0] + " 4"
            total = sum(int(team.rsplit(" ", 1)[1]) for team in teams)
            r.check(now[0] == was[0], "the preset should keep its id: it was replaced, not changed")
            r.check(now[1] == "Friday pickup" and now[2] == str(int(was[2]) % 7 + 1) and now[3] == was[3],
                    f"the preset should be named Friday pickup, for the day after weekday {was[2]}, at {was[3]}: " + " | ".join(now[1:4]))
            r.check(now[6] == ",".join(teams) and now[4] == str(total) and now[5] == "Blue or yellow",
                    "the teams, their sum as the limit, and the kit were not saved as typed: " + " | ".join(now[4:7]))
            r.check(c.sql("select count(*) from public.games") == holder["games"], "changing a preset made or removed a session")
            r.check(not b.exists("[data-pickup-form]"), "the form is still open after the preset was saved")
            r.check(len(listed) == 1 and listed[0]["id"] == was[0] and listed[0]["text"].startswith("Friday pickup Pickup Every "),
                    "the list does not show the changed preset")
            holder["name"] = "Friday pickup"
            b.js(to_top, "[data-pickup-presets]")
            scroll_settled(b)
            b.shot(r.out / "preset-edit-saved.png")
        r.step("Another name, the next weekday, one more place in a team and another kit: saving changes the preset where it stands, and makes no session",
               b, change_preset, full=True)

        def changed_elsewhere():
            open_presets(b)
            b.click(f'[data-presets="edit"][data-preset-id="{holder["preset"]}"]')
            b.find("[data-pickup-preset-edit-note]")
            # Another admin changes the preset while this form is open. (In SQL here: the table keeps when a preset was last changed.)
            c.sql("update public.session_presets set notes = 'Changed elsewhere'")
            b.set_value(form + '[name="kit_color"]', "Red")
            b.click(form + 'button[type="submit"]')
            preset_wait(c, b, "That preset was changed by someone else meanwhile.")
            kept = c.sql("select name || '|' || coalesce(kit_color, '') || '|' || coalesce(notes, '') from public.session_presets")
            r.note("in the database: " + kept)
            r.check(kept == "Friday pickup|Blue or yellow|Changed elsewhere", "a preset that someone else changed meanwhile was overwritten")
            r.check(not b.exists("[data-pickup-form]"), "the form should be closed once the preset on show is no longer the one there is")
        r.step("A preset that someone else changed while the form was open is not overwritten: the form closes and the list is read again",
               b, changed_elsewhere, full=True)

    def in_chinese():
        b.get(APP + "?preview=sessions&lang=zh#/manage/pickup")
        heading = "管理预设" if FEATURES["desk_quick"] else "预设"
        b.wait("return document.querySelector('#presets-title')?.textContent.trim() === arguments[0]", 30, "the presets block in Chinese", args=(heading,))
        b.wait("return document.querySelector('.app-presets')?.getAttribute('aria-busy') === 'false' && document.querySelectorAll('[data-preset]').length === 1", 30, "the preset")
        if FEATURES["desk_quick"]:
            desk_ready(b)
            r.check(b.text("#quick-title") == "快速建草稿" and b.text('[data-presets="quick"]') == holder.get("name", "thursday PICKUP"),
                    "the Chinese quick panel should keep the changed preset's name")
            b.shot(r.out / "desk-quick-zh.png")
        open_presets(b)
        block = re.sub(r"\s+", " ", b.text("[data-pickup-presets]") or "")
        r.note("the block in Chinese: " + block)
        r.check("用这个预设新建草稿" in block and "删除预设" in block and "分队：" in block and "每周" in block, "the presets block is not in Chinese")
        r.check(holder.get("name", "thursday PICKUP") in block and "Black" in block, "the names that were typed should stay as written")
        if FEATURES["preset_edit"]:
            r.check("修改预设" in block, "the Edit preset button is not in Chinese")
            b.click(f'[data-presets="edit"][data-preset-id="{holder["preset"]}"]')
            b.wait("return document.querySelector('[data-pickup-editor] h2')?.textContent.trim() === '修改预设'", 20, "the form's heading in Chinese")
            said = b.js("const f = document.querySelector('[data-pickup-form]'); return [document.querySelector('[data-pickup-editor] h2 + p').textContent.trim(),"
                        " document.querySelector('[data-pickup-preset-edit-note]').textContent.trim(),"
                        " document.querySelector('label[for=\"pickup-preset_name\"]').textContent.trim(), f.querySelector('button[type=\"submit\"]').textContent.trim(),"
                        " f.elements.namedItem('preset_name').value]")
            r.note("the form in Chinese: " + " · ".join(said))
            r.check(said[2] == "预设名称" and said[3] == "保存预设" and said[0].startswith("保存后预设就改了") and said[1].startswith("预设只保存星期几和时间"),
                    "the form that changes a preset is not in Chinese")
            r.check(said[4] == holder.get("name", "thursday PICKUP"), "the preset's name should stay as it was typed")
            b.js("document.querySelector('[data-pickup-editor]').scrollIntoView({ block: 'start', behavior: 'instant' })")
            scroll_settled(b)
            b.shot(r.out / "preset-edit-zh.png")
            b.click('[data-pickup-form] [data-pickup-action="discard"]')
            closed = b.wait("const s = document.querySelector('[data-pickup-status]'); return document.querySelector('[data-pickup-form]') ? '' : (s?.textContent.trim() || '')",
                            15, "the form to close")
            r.note("closed without saving, the page says: " + closed)
            r.check(closed == "已关闭，预设没有改动。", "closing the form should say that the preset was not changed")
    r.step("The presets in Chinese; what was typed stays as written", b, in_chinese, full=True)

    def member_sees_none():
        m.get(APP + "?preview=sessions&lang=en#/manage/pickup")
        m.wait("return Boolean(document.querySelector('#pickup-heading, #app h1'))", 30, "the page")
        time.sleep(2)
        r.note("signed in as: " + signed_in(m) + " · the page's headings: "
               + " / ".join(m.js("return [...document.querySelectorAll('#app h1, #app h2')].map((h) => h.textContent.trim())")))
        r.check(not m.exists("#presets-title"), "an account that is not an admin is shown the presets")
        r.check(not m.exists('[data-pickup-action="preset"]'), "an account that is not an admin is offered “Save as a preset”")
    r.step("An account that is not an admin has no presets", m, member_sees_none, full=True)

    def delete():
        b.get(APP + "?preview=sessions&lang=en#/manage/pickup")
        b.wait("return document.documentElement.lang === 'en' && document.querySelectorAll('[data-preset]').length === 1", 30, "the presets block in English")
        open_presets(b)
        b.click(f'[data-presets="ask"][data-preset-id="{holder["preset"]}"]')
        asked = b.wait("return document.querySelector('[data-presets-ask]')?.textContent.trim() || ''", 15, "the question before deleting")
        buttons = b.js(PRESET_ROWS_JS)[0]["buttons"]
        r.note("the block asks: " + asked + " · buttons: " + " / ".join(buttons))
        r.check(asked == "Delete this preset?" and buttons == ["New draft from this preset"] + (["Edit preset"] if FEATURES["preset_edit"] else []) + ["Yes, delete", "Keep"],
                "deleting should ask first, with Yes, delete and Keep")
        r.check(c.sql("select count(*) from public.session_presets") == "1", "asking must not delete anything")
    r.step("“Delete preset” asks first", b, delete, full=True)

    def confirm_delete():
        b.click('[data-presets="confirm"]')
        preset_wait(c, b, f'Preset "{holder.get("name", "thursday PICKUP")}" deleted.')
        left = c.sql("select (select count(*) from public.session_presets) || '|' || (select count(*) from public.games where title = 'Thursday pickup, from the preset')")
        r.note("in the database: presets and the draft made from one: " + left)
        r.check(left == "0|1", "deleting the preset should leave no preset, and leave the draft that was made from it")
        if FEATURES["desk_quick"]:
            r.check(not b.exists('[data-presets-quick], [data-presets="quick"]') and b.exists('[data-pickup-drafts]'),
                    "deleting the last preset should clear the shortcuts without hiding the schedule")
    r.step("Delete the preset: the draft made from it stays", b, confirm_delete, full=True)

    if FEATURES["outside_teams"]:
        visiting = "Pickup with visitors"
        # Each team's heading on a session's page, with the note that stands under it.
        teams_js = ("return [...document.querySelectorAll('h3[data-session-team]')].map((h) => h.textContent.trim()"
                    " + (h.nextElementSibling?.matches('[data-session-team-outside]') ? ' | ' + h.nextElementSibling.textContent.trim() : ''))")

        def visiting_team():
            b.get(APP + "?preview=sessions&lang=en#/manage/pickup")
            b.wait("return document.querySelector('.app-presets')?.getAttribute('aria-busy') === 'false'", 30, "Manage sessions")
            typed = FEATURES["opponent_address"]
            # A map link pasted as the address and into the notes, as an organiser does. (Invented: the name ends in
            # ".invalid", which no browser can reach.)
            map_link = "https://maps.example.invalid/abc123"
            create_session(c, b, "pickup", visiting, 12, teams=(("Blue", 2), ("Visitors", 2, True)),
                           opponent="Invented Rovers" if typed else None, address=map_link if typed else None,
                           notes=("Bring both shirts. Map: " + map_link) if typed else None)
            if FEATURES["desk_groups"]:
                edit = row_button(b, visiting, "open", group="drafts")
                line = b.js("return arguments[0].closest('[data-pickup-more][open]').querySelector('[data-pickup-teams-line]').innerText.trim()", edit)
            else:
                line = b.js("const row = [...document.querySelectorAll('.app-pickup-row')].find((r) => r.querySelector('h3')?.textContent.trim() === arguments[0]);"
                            " return row?.querySelector('[data-pickup-teams-line]')?.textContent.trim() || ''", visiting)
                edit = row_button(b, visiting, "open", label=f"“{visiting}” with an Open button")
            r.note("on Manage sessions the draft says: " + line)
            r.check(line == "Teams: Blue 0/2 · Visitors 0/2", "the draft does not list its two teams")
            # Opened again, the form shows the teams as they were saved.
            b.click(edit)
            b.find("[data-pickup-team]")
            kept = b.js("return [...document.querySelectorAll('[data-pickup-team]')].map((row) => row.querySelector('[data-team-name]').value + ':' + row.querySelector('[data-team-outside]').checked).join()")
            r.note("opened again, the form's teams and their ticks: " + kept)
            r.check(kept == "Blue:false,Visitors:true", "the tick was not kept by the database")
            b.click('[data-pickup-action="discard"]')
            publish(c, b, visiting)
            nav(c, b, "#/sessions")
            open_session(c, b, visiting)
            seen = b.js(teams_js)
            r.note("the session's page lists its teams: " + "; ".join(seen))
            r.check(seen == ["Blue (0 of 2)", "Visitors (0 of 2) | Another club's team"], "the page does not say which team is another club's")
            if FEATURES["opponent_address"]:
                # As pairs: an object's keys do not keep the page's order on the way here.
                pairs = b.js("return [...document.querySelectorAll('[data-session-facts] dt')]"
                             ".map((name) => [name.textContent.trim(), (name.nextElementSibling?.textContent || '').replace(/\\s+/g, ' ').trim()])")
                listed = dict(pairs)
                r.note("what the page lists: " + " | ".join(f"{name}: {value}" for name, value in pairs))
                r.check(listed.get("Opponent") == "Invented Rovers", "the session's page does not list the opponent that was typed")
                r.check(listed.get("Address") == map_link, "the session's page does not list the address that was typed")
                said = re.sub(r"\s+", " ", b.text(".app-sessions-notes") or "")
                r.check(said == "Bring both shirts. Map: " + map_link, "the session's page does not show the notes as they were typed: " + said)
                links = b.js("return [...document.querySelectorAll('[data-session-address] a, .app-sessions-notes a')]"
                             ".map((a) => [a.closest('[data-session-address]') ? 'address' : 'notes', a.getAttribute('href'), a.href, a.textContent.trim(), a.getAttribute('rel') || ''].join(' | '))")
                r.note("web addresses on the page that can be tapped: " + ("; ".join(links) or "none"))
                if FEATURES["text_links"]:
                    r.check(links == [f"{place} | {map_link} | {map_link} | {map_link} | noopener noreferrer" for place in ("address", "notes")],
                            "the map link typed as the address and in the notes is not a link in both places")
                else:
                    r.note("in this version a web address typed as the address or in the notes is plain text")
                order = [name for name, _ in pairs]
                r.check(order.index("Opponent") < order.index("Where") < order.index("Address"), "the opponent, the place and the address are not in that order: " + ", ".join(order))
                if FEATURES["player_layout"]:
                    r.check(b.js("const map = document.querySelector('[data-session-map]'); return map?.getAttribute('href') === arguments[0]"
                                 " && map.rel === 'noopener noreferrer' && map.getBoundingClientRect().height >= 44", map_link),
                            "the Map action should use the pasted address and be a full touch target")
            b.shot(r.out / "outside-session.png", True)
            key = c.ids[visiting]
            b.get(APP + f"?preview=sessions&lang=zh#/sessions/{key}")
            b.wait("return document.querySelector('[data-session-team-outside]')?.textContent.trim() === '外队'", 20, "the note in Chinese")
            r.note("in Chinese the page lists its teams: " + "; ".join(b.js(teams_js)))
            b.get(APP + f"?preview=sessions&lang=en#/sessions/{key}")
            b.wait("return document.querySelector('#session-title')?.textContent.trim() === arguments[0]", 20, "the session's page in English", args=(visiting,))
        r.step("A pickup with a visiting team: the form has a tick for it, and the session's page says which team is another club's", b, visiting_team, full=True)


# (code, title, what it does, what it needs from earlier journeys, what it leaves behind)
# ---------------------------------------------------------------------------------------------
# The public site's menu, and its way into the app.

SITE = APP[:-len("app/")]   # the public pages, served by the same server as the app
# Where an album of a competition the gallery page has no section for stands: in a section made for that competition, or under Latest albums.
ADDED = "[data-gallery-added]" if FEATURES["own_sections"] else "[data-gallery-latest]"

HEADER_JS = r"""
const nav = document.querySelector('.site-nav'), inner = document.querySelector('.header-inner'), brand = document.querySelector('.site-header .brand');
const shown = [...nav.children].filter((e) => getComputedStyle(e).display !== 'none');
const box = (e) => e.getBoundingClientRect();
return { width: window.innerWidth, labels: shown.map((e) => e.textContent.trim()),
  brandRight: Math.round(box(brand).right), navLeft: Math.round(box(nav).left),
  rightmost: Math.round(Math.max(...shown.map((e) => box(e).right))), innerRight: Math.round(box(inner).right),
  broken: shown.map((e) => (e.tagName === 'A' ? e : e.querySelector(':scope > a, :scope > button'))).filter((label) => {
    if (!label) return false;
    const range = document.createRange(); range.selectNodeContents(label);
    return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1;   // its text stands on more than one line
  }).map((label) => label.textContent.trim()),
  sideways: document.documentElement.scrollWidth - window.innerWidth };
"""


def settle(b):
    """A design's stylesheet is put in after the page starts, and the folded menu then slides out of sight
    (a transition of about 0.3 s); its fonts follow. Measure and photograph the page at rest."""
    time.sleep(0.9)
    b.wait("return document.fonts.status === 'loaded'", 15, "the design's fonts")


def header(c, b, page, wait=None, link=None):
    """Open a public page and measure its menu row: does it fit between the crest and the page's edge, each label on one line?
    `link` says whether Sign in must be one of the menu's links (None: not checked)."""
    b.get(SITE + page)
    b.wait(wait or "return Boolean(document.querySelector('.site-nav [data-lang-switch]')) && document.fonts.status === 'loaded'", 30, "the page's menu and fonts")
    settle(b)
    seen, r = b.js(HEADER_JS), c.report
    width = seen["width"]
    r.note(f"{page} at {width} px: " + " · ".join(seen["labels"]) + f" | the row ends at {seen['rightmost']} of {seen['innerRight']} px;"
           f" the crest ends at {seen['brandRight']}, the menu begins at {seen['navLeft']}")
    r.check(not seen["broken"], f"at {width} px a label breaks onto two lines: " + ", ".join(seen["broken"]))
    r.check(seen["rightmost"] <= seen["innerRight"] + 1, f"at {width} px the menu runs {seen['rightmost'] - seen['innerRight']} px past the page's edge")
    r.check(seen["brandRight"] + 8 <= seen["navLeft"], f"at {width} px the menu runs into the crest ({seen['brandRight']} and {seen['navLeft']})")
    r.check(seen["sideways"] <= 0, f"at {width} px the page slides sideways by {seen['sideways']} px")
    if link is not None:
        r.check(("Sign in" in seen["labels"]) == link, f"at {width} px Sign in is {'in' if 'Sign in' in seen['labels'] else 'not in'} the menu")
    return seen


PHONE_HEADER_JS = r"""
const q = (s) => document.querySelector(s);
const shown = (e) => e && getComputedStyle(e).display !== 'none' ? e.getBoundingClientRect() : null;
const edges = (b) => b ? [Math.round(b.left), Math.round(b.right)] : null;
const brand = q('.site-header .brand'), pill = q('.signin-bar');
return { width: window.innerWidth, brand: edges(brand.getBoundingClientRect()), pill: edges(shown(pill)), pillText: shown(pill) ? pill.textContent.trim() : '',
  lang: edges(shown(q('.lang-switch-bar'))), toggle: edges(q('[data-menu-toggle]').getBoundingClientRect()),
  inner: edges(q('.header-inner').getBoundingClientRect()),
  brandWraps: brand.getClientRects().length > 1 || brand.getBoundingClientRect().height > 60,
  sideways: document.documentElement.scrollWidth - window.innerWidth };
"""


def phone_header(c, b, address, pill, ready=None):
    """Open a public page at a phone's width and measure its top bar: the crest, Sign in, the language, the menu button."""
    b.get(SITE + address)
    b.wait(ready or "return Boolean(document.querySelector('.lang-switch-bar'))", 30, "the page's top bar")
    settle(b)
    seen, r = b.js(PHONE_HEADER_JS), c.report
    width = seen["width"]
    r.note(f"{address} at {width} px: the crest {seen['brand']}, Sign in {seen['pill']} “{seen['pillText']}”, the language {seen['lang']},"
           f" the menu button {seen['toggle']}, the bar {seen['inner']}")
    r.check((seen["pill"] is not None) == pill, f"at {width} px Sign in is {'shown' if seen['pill'] else 'not shown'} beside the menu button")
    parts = [(name, seen[name]) for name in ("brand", "pill", "lang", "toggle") if seen[name]]
    for (left_name, left), (right_name, right) in zip(parts, parts[1:]):
        gap = right[0] - left[1]
        r.check(gap >= (6 if left_name == "brand" else 2), f"at {width} px {right_name} is {gap} px from {left_name}: they touch or overlap")
    # Beside the menu button: the classic design leaves 8 px between the two, two other designs 32 px.
    r.check(seen["lang"] is not None and seen["toggle"][0] - seen["lang"][1] <= 40, f"at {width} px the language switch is not beside the menu button")
    r.check(seen["toggle"][1] <= seen["inner"][1] + 1, f"at {width} px the menu button runs past the bar's edge")
    r.check(not seen["brandWraps"], f"at {width} px the club's name breaks onto two lines")
    r.check(seen["sideways"] <= 0, f"at {width} px the page slides sideways by {seen['sideways']} px")
    return seen


def invented_game_day():
    """The day of the invented game that the form of a new album offers, read from this copy of the site, where the
    site's preparation wrote it as "five days ago". Worked out again here it is another day when a run crosses
    midnight in California between the two: the form then offers the game under the day before, and is right."""
    try:
        with urllib.request.urlopen(SITE + "data/swpl.json", timeout=20) as answer:
            held = json.loads(answer.read().decode("utf-8"))
        return datetime.date.fromisoformat(next(game["date"] for game in held.get("results", []) if game.get("id") == "e2e-invented-united"))
    except Exception:  # noqa: BLE001 - a copy without the game: the day it would have, which the step then reports as missing
        return datetime.date.today() - datetime.timedelta(days=5)


def b_has(browser, css):
    return bool(browser.exists(css))


def menu_end(chinese=False):
    """The last three things in the public menu, as a visitor reads them."""
    if FEATURES["site_menu"]:
        return ["English", "登录", "活动报名"] if chinese else ["中文", "Sign in", "Find a session"]
    if FEATURES["nav_button"]:   # the pages, Join CalBlue, the language, and Sign in as the button
        return ["加入 CalBlue", "English", "登录"] if chinese else ["Join CalBlue", "中文", "Sign in"]
    return ["登录", "English", "加入 CalBlue"] if chinese else ["Sign in", "中文", "Join CalBlue"]


def site(c):
    r = c.report
    wide, tablet, narrow, p = c.screen("wide screen", 1280), c.screen("tablet", 1024, 768), c.screen("narrow screen", 920, 700), c.phone("site phone")
    linked = FEATURES["site_sign_in"]

    def on_wide():
        seen = header(c, wide, "index.html")
        if linked:
            r.check(seen["labels"][-3:] == menu_end(), "the menu does not end as expected: " + " · ".join(seen["labels"]))
            if FEATURES["nav_button"]:
                last = wide.js("const a = document.querySelector('.site-nav').lastElementChild; return [a.textContent.trim(), a.classList.contains('button'), a.getAttribute('href')]")
                wanted = ["Find a session", True, "app/#/sessions"] if FEATURES["site_menu"] else ["Sign in", True, "app/#/sign-in"]
                r.check(last == wanted, "the menu's main action is wrong: " + json.dumps(last))
            foot = wide.js("return [...document.querySelectorAll('footer a')].filter((a) => a.getAttribute('href') === 'app/#/sign-in').map((a) => a.textContent.trim())")
            r.check(foot == ["Sign in"], "the footer has no Sign in link: " + json.dumps(foot))
    r.step("The homepage on a wide screen (1280 px): the menu", wide, on_wide)

    r.step("The homepage on a tablet held sideways (1024 px): the menu fits on one line", tablet, lambda: header(c, tablet, "index.html", link=linked))
    r.step("The homepage just above the width where the menu folds (920 px)", narrow, lambda: header(c, narrow, "index.html", link=linked))
    r.step("Another page on the tablet: the gallery", tablet, lambda: header(c, tablet, "gallery.html", link=linked))

    pill = FEATURES["site_pill"]
    r.step("On a phone (390 px): the top bar", p, lambda: phone_header(c, p, "index.html", pill))
    small, tiny = c.screen("small phone", 360, 740), c.screen("narrowest phone", 320, 640)
    r.step("On a smaller phone (360 px): the top bar", small, lambda: phone_header(c, small, "index.html", pill))
    r.step("On the narrowest phones (320 px): the top bar", tiny, lambda: phone_header(c, tiny, "index.html", False))
    r.step("Another page on the phone: a gallery album", p, lambda: phone_header(c, p, "gallery-btg.html", pill))

    def folded():
        p.get(SITE + "index.html")
        p.wait("return Boolean(document.querySelector('[data-menu-toggle]'))", 30, "the page")
        p.click("[data-menu-toggle]")
        p.wait("return document.querySelector('.site-nav').classList.contains('open')", 10, "the menu to open")
        time.sleep(0.6)   # the menu slides in
        labels = p.js("return [...document.querySelectorAll('.site-nav > a')].filter((a) => getComputedStyle(a).display !== 'none').map((a) => a.textContent.trim())")
        r.note("the folded menu: " + " · ".join(labels))
        if FEATURES["site_menu"]:
            items = p.js("return [...document.querySelectorAll('.nav-actions a, .nav-member a')].map(a=>a.getAttribute('href'))")
            r.check(items == ['app/#/sessions', '#join', 'app/#/sign-in'], 'menu targets: ' + str(items))
            r.check(not p.exists('.nav-group [aria-expanded=true]'), 'the groups should start folded')
        elif linked and FEATURES["nav_button"]:
            r.check(labels[-2:] == ["Join CalBlue", "Sign in"], "the folded menu does not end with Join CalBlue and the Sign in button: " + " · ".join(labels))
        elif linked:
            r.check("Sign in" in labels and labels[-1] == "Join CalBlue", "the folded menu has no Sign in above its button")
    r.step("On a phone: the folded menu, opened", p, folded)

    def folded_end():
        if FEATURES["site_menu"]:
            p.click('.nav-club > button')
            p.click('.nav-gallery > button')
            r.check(p.js("return document.querySelectorAll('.nav-group [aria-expanded=true]').length === 1 && !document.querySelector('#site-nav-gallery').hidden && document.querySelector('#site-nav-club').hidden"), 'one group at a time')
            r.check(p.exists('#site-nav-gallery a[href="gallery.html#nccsf-fall-2026"]'), 'the fall league shortcut')
            p.shot(r.out / 'phone-gallery-menu.png')
            p.click('.nav-gallery > button')
            r.check(p.js("const a = document.querySelector('.nav-member a'); a.scrollIntoView({block:'center',behavior:'instant'});const b=a.getBoundingClientRect();return b.height>=40 && b.bottom<=innerHeight && b.top>=0"), 'the last sign-in target must be reachable')
            return
        # The menu is longer than the screen: scroll it to its end, where its last link and its button are.
        p.js("const nav = document.querySelector('.site-nav'); nav.scrollTop = nav.scrollHeight;")
        time.sleep(0.4)
        seen = p.js("const nav = document.querySelector('.site-nav'), box = (e) => e.getBoundingClientRect();"
                    " const last = [...nav.querySelectorAll(':scope > a')].filter((a) => getComputedStyle(a).display !== 'none').slice(-2);"
                    " return { scrolled: Math.round(nav.scrollTop), labels: last.map((a) => a.textContent.trim()),"
                    " onScreen: last.every((a) => box(a).top >= 0 && box(a).bottom <= window.innerHeight),"
                    " button: last[1].classList.contains('button'), buttonHeight: Math.round(box(last[1]).height) }")
        r.note(f"the menu's end, after scrolling {seen['scrolled']} px: " + " · ".join(seen["labels"]) + f"; the last is the button: {seen['button']}, {seen['buttonHeight']} px high")
        r.check(seen["onScreen"], "the menu's last link and its button are not both on the screen at the menu's end")
        r.check(seen["button"], "the menu does not end with a button")
    r.step("The folded menu's end: its last link and its button", p, folded_end)

    if linked:
        def into_the_app():
            if pill:
                p.get(SITE + "index.html")
                p.wait("return Boolean(document.querySelector('.lang-switch-bar'))", 30, "the page's top bar")
                p.click(".signin-bar")
            else:
                p.click('.site-nav a[href="app/#/sign-in"]')
            p.wait("return Boolean(document.querySelector('.app-sign-in h1'))", 30, "the app's sign-in page")
            r.note("arrived at " + p.url().replace(SITE, "/") + ": “" + (p.text(".app-sign-in h1") or "") + "”")
            r.check(p.url() == APP + "#/sign-in", "the link did not lead to the app's sign-in page: " + p.url())
            r.check(not p.exists("[data-preview-banner]"), "the public link switched the preview on")
        r.step("Tap Sign in: the app's sign-in page", p, into_the_app, full=True)

    def chinese():
        ready = ("return document.querySelector('.site-nav a[href=\"app/#/sign-in\"]')?.textContent.trim() === '登录' && document.fonts.status === 'loaded'" if linked
                 else "return document.querySelector('.site-nav a')?.textContent.trim() === '新闻' && document.fonts.status === 'loaded'")
        seen = header(c, wide, "index.html?lang=zh", wait=ready)
        if linked:
            r.check(seen["labels"][-3:] == menu_end(True), "the menu in Chinese is not as expected: " + " · ".join(seen["labels"]))
    r.step("The menu in Chinese (1280 px)", wide, chinese)

    if pill:
        zh_ready = "return document.querySelector('.signin-bar')?.textContent.trim() === '登录' && Boolean(document.querySelector('.lang-switch-bar'))"
        z = c.phone("site phone zh")
        def phone_chinese():
            seen = phone_header(c, z, "index.html?lang=zh", True, ready=zh_ready)
            r.check(seen["pillText"] == "登录", "Sign in beside the menu button is not in Chinese")
        r.step("The phone's top bar in Chinese", z, phone_chinese)
        r.step("The smaller phone's top bar in Chinese (360 px)", small, lambda: phone_header(c, small, "index.html?lang=zh", True, ready=zh_ready))
        r.step("Back to English on the smaller phone", small, lambda: phone_header(c, small, "index.html?lang=en", True))

    upright = c.screen("tablet upright", 768, 1024)
    r.step("A tablet held upright (768 px): the top bar", upright, lambda: phone_header(c, upright, "index.html", pill))

    if FEATURES["front_door"]:
        def doors():
            for screen in (z, wide):
                screen.get(SITE + "index.html?lang=zh")
                screen.wait("return document.querySelector('.hero-register')?.textContent.includes('活动报名') && document.fonts.status === 'loaded'", 25, 'the two actions')
                facts = screen.js("const one=s=>document.querySelector(s),bar=one('[data-match-strip]');return { links:[...document.querySelectorAll('.hero-actions a')].map(a=>a.getAttribute('href')), mode:bar.dataset.matchStrip, y: Math.round(bar.getBoundingClientRect().top), width: innerWidth, overflow: document.documentElement.scrollWidth-innerWidth, contact: !!one('#join a[href^=mailto]') }")
                r.note('public homepage ' + str(facts))
                r.check(facts['links'] == ['app/#/sessions','#join'] and facts['contact'], 'signup and contact are different actions')
                r.check(facts['mode'] in ['next','result','pending'] and facts['overflow'] <= 0 and facts['y'] < screen.js('return innerHeight'), 'match strip must be in view')
                screen.wait("return document.querySelector('.hero-photo img').naturalWidth > 0", 20, 'a loaded photo or its local fallback')
                # Preserve the real page and measured geometry. Blur the photo only in review images.
                screen.js("document.querySelector('.hero-photo').style.overflow='hidden';for(const img of document.querySelectorAll('.hero-photo img')){img.style.filter='blur(18px)';img.style.transform='scale(1.09)'}")
                screen.shot(r.out / f"front-{facts['width']}-zh.png")
                if FEATURES["site_menu"] and facts['width'] > 1000:
                    screen.click('.nav-gallery > button')
                    screen.wait("return !document.querySelector('#site-nav-gallery').hidden", 10, 'open desktop directory')
                    screen.shot(r.out / 'menu-wide-zh.png')
                elif FEATURES["site_menu"]:
                    screen.click('[data-menu-toggle]')
                    screen.wait("return document.querySelector('.site-nav').classList.contains('open')", 10, 'open Chinese menu')
                    screen.js("document.querySelectorAll('.site-nav, .site-nav *').forEach(el=>el.getAnimations().forEach(a=>a.finish()))")
                    screen.shot(r.out / 'menu-small-zh.png')
                    screen.click('[data-menu-toggle]')
                    screen.wait("return !document.querySelector('.site-nav').classList.contains('open')", 10,'close menu')
            # Use a fresh, stable viewport without the review-only photo mask or an in-flight
            # menu transition. Require a real hit on the link, not a scripted navigation.
            z.get(SITE + 'index.html?lang=zh')
            z.wait("return document.querySelector('.hero-register')?.textContent.includes('活动报名') && document.querySelector('.hero-photo img').naturalWidth > 0 && document.fonts.status==='loaded'", 20, 'stable home page')
            z.js("document.documentElement.style.scrollBehavior='auto'; window.scrollTo(0,0)")
            settle(z)
            z.wait("const a=document.querySelector('.hero-register'),b=a.getBoundingClientRect();return a.contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2))", 10, 'unobstructed primary target')
            z.click('.hero-register')
            z.wait("return Boolean(document.querySelector('#sessions-title'))",25,'guest sessions')
            r.check(z.url().endswith('#/sessions'), 'visitor should land in sessions')
        r.step('Home: find a session without an account, contact the club separately', z, doors)
    if _has('index.html', 'data-hero-photos'):
        def slideshow():
            for screen, lang in ((wide,'en'), (tiny,'zh'), (small,'en'), (z,'zh')):
                screen.get(SITE + 'index.html?lang=' + lang)
                screen.wait("return !document.querySelector('.hero-controls').hidden && document.querySelector('.hero-photo img').naturalWidth && document.fonts.status==='loaded'", 18, 'opening photo and controls')
                screen.js("document.documentElement.style.scrollBehavior='auto';window.scrollTo(0,0);const style=document.createElement('style');style.textContent='.hero-photo img{filter:blur(20px)}';document.head.append(style)")
                size = screen.js('return innerWidth')
                def wait_for(n):
                    screen.wait("return document.querySelector('.hero-position').textContent.startsWith('0'+arguments[0]) && document.querySelectorAll('.hero-photo img:not([hidden])').length===1 && document.querySelector('.hero-photo img:not([hidden])').naturalWidth>0", 17, f'photo {n}', args=(n,))
                def layout():
                    return screen.js("""const rect=s=>document.querySelector(s).getBoundingClientRect();
                    const buttons=[...document.querySelectorAll('.hero-controls button,.hero-actions a')];
                    return {targets:buttons.every(el=>{const b=el.getBoundingClientRect();return b.width>=44 && b.height>=44 && el.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2))}),
                    overflow:document.documentElement.scrollWidth-innerWidth,wordmark:rect('.hero h1').y,signup:rect('.hero-register').y,strip:rect('[data-match-strip]').y,
                    controls:rect('.hero-controls').top,credit:rect('.hero-credit').top,photoScroll:document.querySelector('[data-hero-photos]').scrollTop};""")
                first = layout()
                r.note(f'hero {size} actual controls and geometry: ' + str(first))
                r.check(first['targets'] and first['overflow']<=0, 'usable buttons on photo and two live calls to action')
                wait_for(1)
                screen.shot(r.out / f'hero-{size}-start.png')
                if screen is wide:
                    wait_for(2)
                    r.check(screen.js("return !document.querySelector('[data-rotate]').classList.contains('paused')"), 'automatic transition')
                    screen.click('[data-rotate]')
                    screen.wait("return document.querySelector('[data-rotate]').classList.contains('paused')", 5, 'pause')
                    screen.click('[data-next]')
                elif screen is z:
                    def point(kind, x):
                        screen._call('POST','/goog/cdp/execute',{'cmd':'Input.dispatchTouchEvent','params':{'type':kind,'touchPoints':[] if kind=='touchEnd' else [{'x':x,'y':150}]}})
                    point('touchStart',280);point('touchMove',210);point('touchMove',75);point('touchEnd',0)
                    wait_for(2)
                    screen.click('[data-next]')
                else:
                    screen.click('[data-previous]');wait_for(6)
                    screen.click('[data-next]');wait_for(1)
                    screen.click('[data-next]');wait_for(2)
                    screen.click('[data-next]')
                wait_for(3)
                screen.js("window.scrollTo({top:0,behavior:'instant'})")
                r.check(layout()==first and screen.js("return document.querySelector('[data-rotate]').classList.contains('paused') && document.querySelector('.hero-credit').textContent.includes('13 SEP')"), 'fixed links and heading, manual control pauses and changes the caption')
                screen.shot(r.out / f'hero-{size}-manual.png')
                screen.click('[data-rotate]')
                screen.wait("return !document.querySelector('[data-rotate]').classList.contains('paused')", 5, 'resume')
                screen.click('[data-rotate]')
                screen.wait("return document.querySelector('[data-rotate]').classList.contains('paused')", 5, 'pause again')
                screen.get(SITE + 'index.html?lang=en')
        r.step('Homepage photos: automatic change, phone swipe, wrap, pause, resume and fixed signup', z, slideshow)
    if _has('index.html', 'data-strip-crest'):
        def badges():
            for screen, lang in ((tiny,'en'), (small,'zh'), (z,'zh'), (narrow,'en'), (tablet,'zh'), (wide,'en')):
                screen.get(SITE + 'index.html?lang=' + lang)
                screen.wait("return document.querySelector('[data-strip-away]')?.textContent.trim()==='Invented Rovers' && [...document.querySelectorAll('[data-strip-crest] img')].every(im=>im.naturalWidth>0) && document.fonts.status==='loaded'", 18, 'fixture and both team crests')
                facts = screen.js("""const a=document.querySelector('[data-match-strip]'), score=a.querySelector('[data-strip-score]').getBoundingClientRect();
const logos=[...a.querySelectorAll('[data-strip-crest] img')], boxes=logos.map(i=>i.getBoundingClientRect());
return {width:innerWidth, top:a.getBoundingClientRect().top, overflow:document.documentElement.scrollWidth-innerWidth,
 size:boxes.map(b=>Math.round(b.width)), display:boxes.every((b,i)=>b.width>=32 && b.height>=32 && b.left>0 && b.right<innerWidth && getComputedStyle(logos[i]).objectFit==='contain'),
 order:boxes[0].right<=score.left && boxes[1].left>=score.right && logos[0].src.endsWith('calblue-logo-web.jpg') && logos[1].src.endsWith('/test/rovers.svg')};""")
                r.note('fixture badges ' + str(facts))
                r.check(facts['display'] and facts['order'] and facts['overflow']<=0,'full crests in home, score, away order')
                screen.js("const a=document.querySelector('[data-match-strip]');a.scrollIntoView({block:'center',behavior:'instant'});const style=document.createElement('style');style.textContent='.hero-photo img,.news-grid img{filter:blur(16px)}';document.head.append(style)")
                screen.shot(r.out / f"badges-{facts['width']}.png")
                if screen is z:
                    screen.js("document.querySelector('[data-strip-crest=away] img').src='data:image/png;base64,AAAA'")
                    screen.wait("return document.querySelector('[data-strip-crest=away] img').hidden", 10, 'missing crest hidden')
                    r.check(screen.js("const b=document.querySelector('[data-strip-crest=away]');return b.dataset.initial==='I' && b.offsetWidth>30 && !document.querySelector('[data-strip-crest=home] img').hidden"), 'the other badge is intact')
                    screen.shot(r.out / 'badges-fallback.png')
        r.step('Fixture strip: home and away crests, score and fallback at six widths', z, badges)
    if _has('index.html', 'id="captain-wechat"'):
        def captain():
            for screen, lang in ((p, 'zh'), (wide, 'en')):
                screen.get(SITE + 'index.html?lang=' + lang + '#join')
                screen.wait("return document.querySelector('.captain-card summary')?.textContent.trim() === arguments[0] && document.fonts.status === 'loaded'", 15, 'captain summary', args=('现任队长的微信' if lang == 'zh' else 'Current captain’s WeChat',))
                screen.js("document.documentElement.style.scrollBehavior='auto';document.querySelector('#join').scrollIntoView({block:'start',behavior:'instant'})")
                r.check(screen.js("return !document.querySelector('.captain-card').open && !!document.querySelector('#join a[href^=mailto]') && !!document.querySelector('#contact a[href^=mailto]')"), 'closed by default with email in both sections')
                screen.shot(r.out / f'contact-{lang}-closed.png')
                if lang == 'zh':
                    screen.click('.captain-card summary')
                else:
                    screen.click('#contact a[href="#captain-wechat"]')
                screen.wait("return document.querySelector('.captain-card').open && document.querySelector('#captain-wechat img').naturalWidth===744", 15, 'expanded card and loaded local image')
                facts = screen.js("const e=document.querySelector('#captain-wechat img'),b=e.getBoundingClientRect();return [e.closest('a').href===e.currentSrc,b.width,b.height,document.documentElement.scrollWidth-innerWidth]")
                r.note('contact card dimensions and full-size link ' + str(facts))
                r.check(facts[0] and facts[1]==facts[2] and facts[1]>=224 and facts[3]<=0, 'square image, full-size source and no overflow')
                screen.js("const i=document.querySelector('#captain-wechat img'); i.style.visibility='hidden';const a=i.closest('a');a.style.position='relative';const label=document.createElement('b');label.textContent='QR hidden for review';label.style.cssText='position:absolute;top:0;left:0;width:100%;aspect-ratio:1;display:grid;place-items:center;background:#e7edf5;color:#536581';a.append(label);document.querySelector('.captain-card').scrollIntoView({behavior:'instant',block:'center'})")
                screen.shot(r.out / f'contact-{lang}-open.png')
                screen.click('.captain-card summary')
                r.check(screen.js("return !document.querySelector('.captain-card').open"),'card can be closed')
                screen.get(SITE + 'index.html?lang=en')
        r.step('Open the captain card from Join and Contact; keep email and the original image link', p, captain)
    if FEATURES["archive_search"]:
        def gallery_filters():
            for screen in (p, tablet):
                screen.get(SITE + 'gallery.html?lang=zh')
                screen.wait("return Boolean(document.querySelector('.archive-ready')) && document.fonts.status === 'loaded'", 30,'the album search')
                facts = screen.js("const box=[...document.querySelectorAll('.album-card:not([hidden]) img')].map(i=>i.getBoundingClientRect()).filter(b=>b.height>0).sort((a,b)=>a.y-b.y)[0]; return {width:innerWidth, overflow:document.documentElement.scrollWidth-innerWidth, y:Math.round(box.y), h:Math.round(box.height)}")
                r.note('archive screen ' + str(facts))
                r.check(facts['overflow']<=0 and facts['y']<500, 'a phone should see a cover before scrolling')
                screen.shot(r.out / f"archive-{facts['width']}-zh.png")
            p.type('[data-archive-search]', 'Dallas')
            p.wait("return document.querySelectorAll('.album-card:not([hidden])').length===2",10,'two rounds')
            p.shot(r.out / 'archive-search-zh.png')
            p.click('[data-archive-filter="swpl"]')
            r.check(p.js("return !document.querySelector('[data-archive-empty]').hidden"),'empty intersection')
            p.click('[data-archive-reset]')
            r.check(p.js("return document.querySelectorAll('.album-card:not([hidden])').length>=19"),'restore all the cards')
            p.get(SITE + 'gallery.html?lang=en#nccsf-fall-2026')
            p.wait("return document.querySelector('.archive-single') && !document.querySelector('#nccsf-fall-2026').hidden",15,'deep link to fall league')
            p.shot(r.out / 'archive-fall.png')
            tablet.get(SITE + 'gallery.html?lang=en')
        r.step('Gallery: competition, opponent, reset and a bookmarked category', p, gallery_filters)
    # The site's other three designs (the "Design" button). "switcher=off" shows a design without remembering it;
    # "lang=en" because the wide screen was just read in Chinese, and Chinese labels are shorter.
    rules = FEATURES["design_rules"]
    if not FEATURES["designs"]:
        # One design: an address someone kept from the days of the picker shows the same page as any other.
        def old_address():
            seen = header(c, wide, "index.html?design=floodlight&lang=en", link=linked)
            plain = wide.js("return { marked: document.documentElement.hasAttribute('data-design'), picker: Boolean(document.querySelector('.design-switcher')),"
                            " sheets: [...document.querySelectorAll('link[rel=stylesheet]')].map((l) => l.getAttribute('href').split('?')[0]) }")
            r.note("stylesheets: " + ", ".join(plain["sheets"]))
            r.check(not plain["marked"] and not plain["picker"], "the page still marks a design or shows the Design button")
            r.check(not any("designs/" in sheet for sheet in plain["sheets"]), "the page still loads a design's stylesheet")
            r.check(seen["labels"][-3:] == menu_end(), "the menu is not the one design's: " + " · ".join(seen["labels"]))
        r.step("An address kept from the design picker (?design=floodlight) shows the site's one design", wide, old_address)

        def no_picker_on_phone():
            phone_header(c, p, "index.html?lang=en", pill)
            r.check(not p.exists(".design-switcher"), "the Design button is still on the page")
            r.note("buttons fixed to the screen: " + json.dumps(p.js("return [...document.querySelectorAll('body *')].filter((e) => getComputedStyle(e).position === 'fixed'"
                                                                    " && e.getBoundingClientRect().width > 0).map((e) => e.className || e.tagName).slice(0, 8)")))
        r.step("On a phone: no Design button in the corner", p, no_picker_on_phone)

    if FEATURES["nav_button"]:
        def button():
            header(c, wide, "index.html?lang=en", link=True)
            if FEATURES["site_menu"]:
                wide.click(".site-nav a.nav-sessions")
                wide.wait("return Boolean(document.querySelector('#sessions-title'))", 25, 'the sessions list')
                r.check(wide.url().endswith('#/sessions') and not wide.exists('[data-preview-banner]'), 'sessions must open without signing in or entering preview')
                header(c, wide, 'index.html?lang=en', link=True)
                wide.click('.site-nav a.nav-account')
            else:
                wide.click(".site-nav a.button")
            wide.wait("return Boolean(document.querySelector('.app-sign-in h1'))", 30, "the app's sign-in page")
            r.note("arrived at " + wide.url().replace(SITE, "/"))
            r.check(wide.url().split("?")[0].split("#")[0] == APP and wide.url().endswith("#/sign-in"), "the menu's button did not lead to the app's sign-in page: " + wide.url())
        r.step("Press the menu's Sign in button on a wide screen: the app's sign-in page", wide, button)

    # The app as a visitor from the public site finds it. The session screens are off for them: this
    # browser never opened the preview's address.
    UNFINISHED = r"placeholder|still being built|issue #|Not available yet|占位|建设中"

    def opened_by_address():
        wide.get(APP + "?lang=zh#/sign-in")
        wide.wait("return document.querySelector('#app h1')?.textContent.trim() === '登录'", 30, "the sign-in page in Chinese")
        time.sleep(0.5)
        seen = wide.js("const main = document.querySelector('#app'), look = getComputedStyle(main);"
                       " return { focused: document.activeElement === main, style: look.outlineStyle, width: look.outlineWidth,"
                       " hint: (document.querySelector('#app-nav .app-nav-hint')?.textContent || '').replace(/\\s+/g, ' ').trim() }")
        r.note(f"the content region: holds the keyboard's place: {seen['focused']}; its outline: {seen['style']} {seen['width']}")
        r.note("under the menu: " + seen["hint"])
        r.check(seen["style"] == "none" or seen["width"] == "0px", f"a frame is drawn around the whole content ({seen['width']} {seen['style']})")
        r.check(not re.search(UNFINISHED, seen["hint"]), "the note under the menu calls pages placeholders: " + seen["hint"])
    r.step("The app's sign-in page opened by its address, in Chinese, on a wide screen", wide, opened_by_address)

    def visitor_home():
        p.get(APP + "?lang=en#/")
        p.wait("return document.querySelector('#app h1')?.textContent.trim() === arguments[0]", 30, "the app's first page",
               args=("Sessions" if FEATURES["slim_top"] else "Members home",))
        r.check(not p.exists("[data-preview-banner]"), "this browser has the preview on")
        home, menu = re.sub(r"\s+", " ", p.text("#app") or "").strip(), re.sub(r"\s+", " ", p.text("#app-nav") or "").strip()
        r.note("home page: " + home)
        r.note("menu: " + menu)
        r.check(not re.search(UNFINISHED, home), "the home page describes something as unfinished")
        r.check(not re.search(UNFINISHED, menu), "the menu's note describes something as unfinished")
    r.step("The app's home page as a visitor from the site finds it", p, visitor_home, full=True)

    def visitor_games():
        p.click('#app-nav a[href="#/games"]')
        p.wait("return document.querySelector('#app h1')?.textContent.trim() === 'Games'", 20, "the Games page")
        page = re.sub(r"\s+", " ", p.text("#app") or "").strip()
        r.note("the Games page: " + page)
        r.check(not re.search(UNFINISHED, page), "the Games page calls itself a placeholder")

    def visitor_sessions():
        # As shipped: a visitor who never had an invite link gets the Sessions page from the menu.
        if FEATURES["slim_top"]:
            # The app opened on the list; a visitor has no menu.
            r.check(not b_has(p, "#app-nav .app-nav-list a"), "a visitor is shown a menu")
        else:
            r.check(b_has(p, '#app-nav a[href="#/sessions"]') and not b_has(p, '#app-nav a[href="#/games"]'), "the visitor's menu has no Sessions link")
            r.check(b_has(p, "[data-home-sessions]"), "the home page does not send the visitor to the sessions")
            p.click('#app-nav a[href="#/sessions"]')
        p.wait("return document.querySelector('[data-sessions-list]')?.getAttribute('aria-busy') === 'false'"
               " && document.querySelector('[data-sessions-list]').textContent.trim().length > 0", 30, "the list of sessions")
        rows = p.js("return [...document.querySelectorAll('[data-session-row]')].map((x) => x.innerText.replace(/\\s+/g, ' ').trim())")
        r.note(f"the visitor sees {len(rows)} session(s): " + (" / ".join(rows)[:500] or p.text("[data-sessions-list]")))
        r.check(not p.exists("[data-preview-banner]"), "a preview banner shows for a plain visitor")
        if "sessions" in c.done:
            r.check(len(rows) >= 1, "sessions are published but a visitor without the preview sees none")
    if FEATURES["shipped_on"]:
        r.step("The Sessions page, from the menu, for a visitor who never had an invite link", p, visitor_sessions, full=True)
    else:
        r.step("The Games page, from the menu", p, visitor_games, full=True)

    def visitor_home_chinese():
        z = c.phone("site phone zh")
        z.get(APP + "?lang=zh#/")
        z.wait("return document.documentElement.lang.startsWith('zh') && Boolean(document.querySelector('#app h1'))", 30, "the app's home page in Chinese")
        time.sleep(0.4)
        home, menu = re.sub(r"\s+", " ", z.text("#app") or "").strip(), re.sub(r"\s+", " ", z.text("#app-nav") or "").strip()
        r.note("home page: " + home)
        r.note("menu: " + menu)
        r.check(not re.search(UNFINISHED, home + " " + menu), "the page in Chinese describes something as unfinished")
        if FEATURES["slim_top"]:
            # The first page is the list: what an organiser typed stays as written, the page's own words are Chinese.
            r.check((z.text("#app h1") or "").strip() == "活动", "the first page's heading is not 活动")
            left = z.js(LEFT_ENGLISH_JS)
            r.check(not left, "text of the page is still English for a Chinese reader: " + " / ".join(left[:6]))
        else:
            r.check(not re.search(r"[A-Za-z]{4,} [a-z]{3,} [a-z]{3,}", home.replace("CalBlue", "")), "a sentence of the home page is not in Chinese: " + home)
    r.step("The same home page in Chinese", c.phone("site phone zh"), visitor_home_chinese, full=True)
    for design, pill_from in ((("codex-pro", 380), ("musecode-pro", 601), ("floodlight", 601)) if FEATURES["designs"] else ()):
        address = f"index.html?design={design}&switcher=off&lang=en"
        for browser, width in ((wide, 1280), (tablet, 1024), (narrow, 920)):
            # Where the tree has the designs' own rules, the menu carries the link on a wide screen only.
            expect = (linked and (width >= 1280 or not rules)) if linked else False
            r.step(f"The {design} design at {width} px: the menu", browser,
                   lambda browser=browser, address=address, expect=expect: header(c, browser, address, link=expect))
        for browser, width in ((upright, 768), (p, 390), (small, 360)):
            expect = pill and (width >= pill_from or not rules)
            r.step(f"The {design} design at {width} px: the top bar", browser,
                   lambda browser=browser, address=address, expect=expect: phone_header(c, browser, address, expect))


# What a session's page offers someone, read from the page: the form for a typed name, its buttons,
# the sentence about who the list is for, and this phone's own lines.
LISTS_JS = r"""
const q = (s) => document.querySelector(s);
const words = (e) => e ? e.innerText.replace(/\s+/g, ' ').trim() : '';
const form = q('[data-session-name-form]');
return { form: Boolean(form), folded: Boolean(form && form.closest('details[data-session-another]')),
  buttons: form ? FORM_OFFERS : [],
  note: words(q('[data-session-names-note]')), needed: words(q('[data-session-account-needed]')),
  own: words(q('[data-session-sign-in]')), full: words(q('[data-session-names-full]')),
  links: [...document.querySelectorAll('[data-session-account-needed] a, [data-session-sign-in] a')].map((a) => a.textContent.trim() + ' -> ' + a.getAttribute('href')),
  lines: [...document.querySelectorAll('[data-player-line]')].map((e) => e.innerText.replace(/\s+/g, ' ').trim()),
  mine: LINE_OFFERS };
""".replace("FORM_OFFERS", offers_js("[data-session-name-form]")).replace("LINE_OFFERS", offers_js("[data-player-line]"))


def lists_rule(c, shipped):
    """Set the first copy's rule about the club's own lists: as the tree ships it, or off. The copy
    is served from disk and never cached, so a page that is opened afterwards reads the new value."""
    config = c.report.out.parent / "e2e-work" / "site" / "app" / "config.js"
    as_shipped = re.search(r"export const ACCOUNT_LISTS_ENABLED = (false|true);", (ROOT / "app" / "config.js").read_text())[1]
    value = as_shipped if shipped else "false"
    text, count = re.subn(r"export const ACCOUNT_LISTS_ENABLED = (?:false|true);", f"export const ACCOUNT_LISTS_ENABLED = {value};", config.read_text())
    if count != 1:
        raise RuntimeError("the first copy's app/config.js has no ACCOUNT_LISTS_ENABLED line")
    config.write_text(text)
    return value


def lists_journey(c):
    """The app as shipped: a game, a training and the club's own teams are for registered players;
    a name without an account is for another club's team."""
    r = c.report
    own, visiting = NEXT_PICKUP, "Pickup with visitors"
    if FEATURES["names_db"]:
        # Next week's pickup was copied from the pickup whose teams are both ticked as other clubs'. For this
        # journey it is a pickup of the club's own teams again; the names on it stay where they are.
        c.sql("update public.session_teams t set outside = false from public.games g where g.id = t.game_id and g.status = 'published' and g.title = '" + own + "'")
    rule = lists_rule(c, True)
    print("     (for this journey the first copy of the app has ACCOUNT_LISTS_ENABLED = " + rule + ", as the tree ships it)")
    # Two phones that open the app for the first time, after the switch: they read the shipped value.
    v, a = c.phone("lists visitor"), c.phone("lists account")

    def to_page(b, title, lang="en"):
        b.get(APP_LISTS + f"?lang={lang}#/sessions")
        b.wait("return document.querySelector('[data-sessions-list]')?.getAttribute('aria-busy') === 'false'", 30, "the list of sessions")
        if FEATURES["player_list"] and b is v and lang == "en":
            player_list(r, b)
            card = b.js("const row = [...document.querySelectorAll('[data-session-row]')].find(el => el.querySelector('h3')?.textContent.trim() === arguments[0]);"
                        " return ['[data-session-access]', '[data-session-go]', '[data-session-outside]'].map(sel => row?.querySelector(sel)?.textContent.trim() || '')", title)
            expected = (["Sign in required", "View details", ""] if title == own
                        else ["Outside teams: no login needed", "Choose a team", "2 outside spots left"])
            r.check(card == expected, f"wrong visitor action or outside availability for {title}: {card}")
        return open_session(c, b, title)

    def own_list():
        r.note("for this journey the first copy of the app has ACCOUNT_LISTS_ENABLED = " + rule + ", as the tree ships it")
        key = to_page(v, own)
        seen = v.js(LISTS_JS)
        r.note("a visitor on a pickup of the club's own teams: " + json.dumps(seen, ensure_ascii=False))
        r.check(not seen["form"], "a visitor is offered a form for a typed name on a list of the club's own")
        r.check(seen["needed"] == "This list is for registered players. Sign in or create an account to sign up.",
                "the page does not say that the list is for registered players, with the two ways to an account")
        r.check(not seen["own"], "the page says who the list is for twice")
        if FEATURES["player_layout"]:
            r.check(v.text("[data-session-bar-says]") == "Sign in to join", "a visitor was offered a team before signing in")
            sheet_for(v, "[data-session-account-needed]")
            v.shot(r.out / "player-06-account-needed.png")
        v.shot(r.out / "lists-own.png", True)
        # "create an account" opens the sign-in page on its Register tab, which leads back here.
        v.click("[data-session-account-needed] [data-session-register]")
        v.wait("return location.hash.startsWith('#/sign-in')", 15, "the sign-in page")
        sign_in_ready(v)
        tab = v.js("return document.querySelector('[data-sign-in-tab][aria-selected=\"true\"]')?.dataset.signInTab || ''")
        back = v.js("return new URLSearchParams(location.hash.split('?')[1] || '').get('returnTo') || ''")
        r.note(f"“create an account” opens the sign-in page on the tab “{tab}”, which leads back to {back}")
        r.check(tab == "register", "“create an account” does not open the Register tab")
        r.check(back == f"#/sessions/{key}", "the Register tab does not lead back to the session")
    r.step("A visitor on a pickup of the club's own teams: no name field; the list is for registered players, with the ways to an account", v, own_list, full=True)

    def visitors_team():
        to_page(v, visiting)
        seen = v.js(LISTS_JS)
        r.note("a visitor on a pickup with another club's team: " + json.dumps(seen, ensure_ascii=False))
        r.check(seen["form"] and seen["buttons"] == [spot_label("Visitors")], "the name form does not offer another club's team alone: " + ", ".join(seen["buttons"]))
        if FEATURES["player_choices"]:
            sheet_for(v, "#session-name")
            r.check(v.js("const intro = document.querySelector('[data-session-eligibility]'), field = document.querySelector('#session-name');"
                         " return intro?.querySelector('strong')?.textContent === 'Outside teams: no login needed'"
                         " && intro.querySelector('[data-session-outside]')?.textContent === '2 outside spots left'"
                         " && intro.querySelectorAll('a').length === 2 && intro.getBoundingClientRect().bottom <= field.getBoundingClientRect().top"),
                    "eligibility, two outside places and both account links must come before the guest input")
            r.check("this browser on this device" in seen["note"], "the guest cannot tell how to manage this name")
            v.shot(r.out / "player-06-guest-access.png")
        else:
            r.check(seen["note"].startswith("No account needed for another club's team."), "the form does not say a name is enough for another club's team")
        r.check(seen["own"] == "CalBlue's own teams are for registered players. Sign in or create an account to join one.",
                "the page does not say that the club's own teams are for registered players")
        v.shot(r.out / "lists-visitors.png", True)
        add_name(c, v, "Guest Visitor", "Visitors", "Guest Visitor is in")
        after = v.js(LISTS_JS)
        people = people_on_page(v)
        r.note("after adding the name: " + json.dumps(people, ensure_ascii=False) + " · this phone's lines: " + " / ".join(after["lines"]) + " · its buttons: " + ", ".join(after["mine"]))
        r.check(any(heading.startswith("Visitors (1 of") and "Guest Visitor" in " ".join(names) for heading, names in people.items()),
                "the name is not listed under the other club's team")
        r.check(after["mine"] == ["Cancel Guest Visitor's place"], "the name's own line offers more than taking it off: " + ", ".join(after["mine"]))
    r.step("On a pickup with another club's team, the name field offers that team only; a name joins it", v, visitors_team, full=True)

    def remembered():
        # The phone remembers the name. On the club's own list it is offered nothing; where another
        # club has a team it stands where it is.
        to_page(v, own)
        seen = v.js(LISTS_JS)
        r.note("the same phone on the club's own pickup: " + json.dumps(seen, ensure_ascii=False))
        r.check(not seen["form"] and not seen["mine"], "a remembered name is offered a sign-up on a list of the club's own")
        v.get(APP_LISTS + "?lang=en#/sessions")
        v.wait("return document.querySelector('[data-sessions-list]')?.getAttribute('aria-busy') === 'false'", 30, "the list of sessions")
        rows = v.js("return [...document.querySelectorAll('[data-session-row]')].map((row) => row.querySelector('h3').textContent.trim() + ': '"
                    " + ([...row.querySelectorAll('[data-player-line]')].map((e) => e.innerText.replace(/\\s+/g, ' ').trim()).join(' / ') || 'nothing for this phone’s name'))")
        r.note("the list, for this phone: " + " | ".join(rows))
        r.check(any(row.startswith(own + ": nothing") for row in rows), "the list offers the remembered name something on the club's own pickup")
        r.check(any(row.startswith(visiting + ": Guest Visitor is in") for row in rows), "the list does not say where the remembered name stands")
    r.step("The phone's remembered name: nothing to press on the club's own list, and its place where another club has a team", v, remembered, full=True)

    def account():
        sign_in_with_code(c, a, MEMBER, APP_LISTS)
        to_page(a, visiting)
        seen = a.js(LISTS_JS)
        r.note("an account on the pickup with another club's team: " + json.dumps(seen, ensure_ascii=False))
        r.check(sorted(seen["mine"]) == [spot_label("Blue"), spot_label("Visitors")], "an account is not offered both teams: " + ", ".join(seen["mine"]))
        r.check(seen["folded"] and seen["buttons"] == [spot_label("Visitors")], "the account's form for another name does not offer the other club's team alone")
        r.check(not seen["needed"] and not seen["own"], "a signed-in account is told to sign in")
        blue = teams_on_page(a).get("Blue")
        act(c, a, lambda: a.click(f'[data-session-action="join_team"][data-team-id="{blue}"]'), "You're in")
        r.note("teams: " + json.dumps(people_on_page(a), ensure_ascii=False))
        to_page(a, own)
        there = a.js(LISTS_JS)
        r.note("the account on the club's own pickup: " + json.dumps(there, ensure_ascii=False))
        r.check(not there["form"], "on a list of the club's own an account is offered a form for another name")
    r.step("An account joins the club's own team, and is offered another club's team for a name it adds", a, account, full=True)

    def in_chinese():
        to_page(v, own, "zh")
        v.wait("return document.documentElement.lang.startsWith('zh')", 15, "the page in Chinese")
        needed = re.sub(r"\s+", " ", v.text("[data-session-account-needed]") or "")
        r.note("the club's own pickup in Chinese says: " + needed)
        r.check(needed.replace(" ", "") == "这个名单只对注册球员开放。请先登录或创建账号再报名。", "the sentence about registered players is not in Chinese")
        to_page(v, visiting, "zh")
        seen = v.js(LISTS_JS)
        r.note("the pickup with another club's team in Chinese: " + json.dumps(seen, ensure_ascii=False))
        r.check("CalBlue 自己的队只对注册球员开放" in seen["own"], "the sentence about the club's own teams is not in Chinese")
        left = v.js(LEFT_ENGLISH_JS)
        r.check(not left, "text of the page is still English for a Chinese reader: " + " / ".join(left[:6]))
        v.get(APP_LISTS + "?lang=en#/sessions")
    r.step("The two sentences in Chinese", v, in_chinese, full=True)

    def asked_directly():
        # Past the pages: the database's own answer to a visitor who asks it for a place by name.
        key = c.facts["key"]
        headers = {"apikey": key, "Authorization": "Bearer " + key}
        device = "e" * 43
        ids = dict(row.split("|") for row in c.sql(
            "select g.title || ':' || coalesce(t.name, '') || '|' || coalesce(t.id::text, g.id::text) from public.games g"
            " left join public.session_teams t on t.game_id = g.id where g.status = 'published' and g.title in ('" + own + "', '" + visiting + "')").splitlines())
        sessions = dict(row.split("|") for row in c.sql(
            "select title || '|' || id from public.games where status = 'published' and title in ('" + own + "', '" + visiting + "')").splitlines())
        r.note("the sessions asked about: " + ", ".join(sorted(sessions)) + "; their teams: " + ", ".join(sorted(name for name in ids if not name.endswith(":"))))
        count = lambda: c.sql("select count(*) from public.game_registrations r join public.session_guests g on g.player_id = r.player_id"
                              " where r.status in ('registered','waitlisted')") + " | players " + c.sql("select count(*) from public.players")
        before = count()

        def ask(title, team, name):
            player = c.sql("select gen_random_uuid()")
            body = {"p_session": sessions[title], "p_device": device, "p_player": player, "p_name": name,
                    "p_team": ids.get(f"{title}:{team}") if team else None}
            status, answer = fetch(c.facts["api"] + "/rest/v1/rpc/sign_up_by_name", "POST", body, headers)
            try:
                answer = json.loads(answer)
            except ValueError:
                answer = {"text": str(answer)[:120]}
            said = answer.get("message") or answer.get("status") or str(answer)[:120]
            r.note(f"asked for “{name}” on “{title}”" + (f", team {team}" if team else ", no team named") + f": HTTP {status}, {said}")
            return status, answer

        for title, team in ((own, None), (own, "Black"), (visiting, "Blue")):
            status, answer = ask(title, team, "Guest Direct")
            r.check(status in (401, 403) and answer.get("message") == "session_account_required" and answer.get("code") == "42501",
                    f"the database did not refuse a name on “{title}”" + (f", team {team}" if team else "") + ": " + str(answer)[:160])
        r.check(count() == before, "a refused name left something behind: " + before + " -> " + count())
        # Another club's team takes a name asked for this way too, and the name can be taken off again.
        status, answer = ask(visiting, "Visitors", "Guest Direct")
        r.check(status == 200 and answer.get("status") == "registered" and answer.get("team_id") == ids.get(f"{visiting}:Visitors"),
                "the database did not give a name a place in another club's team: " + str(answer)[:160])
        if status == 200:
            status, answer = fetch(c.facts["api"] + "/rest/v1/rpc/cancel_sign_up_by_name", "POST",
                                   {"p_session": sessions[visiting], "p_device": device, "p_player": answer.get("player_id")}, headers)
            r.note(f"the name is taken off again: HTTP {status}")
    if FEATURES["names_db"]:
        r.step("Asked directly, past the pages, the database refuses a name on the club's own lists and takes it in another club's team", v, asked_directly, full=True)
    lists_rule(c, False)


# A small picture that stands for every photo: a blue field with a ring. 96 by 64, as an album's cover is drawn.
E2E_PHOTO = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCABAAGADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDiVqRajWpFr0jlQ8VItRipFplD1qQVGtSCqKQ8VItRipFpjQ8VIKjFSCqKHinrTBT1plI5lakWo1qRawOZDxUi1GKkWmUXtK0661W9S0s03SNySeiDuSewrpTp/hjRAqapPLqF5jbLDbt8qNk56Y6YxgnPfHo3TGGieCJtTRF+2X8hgilXO5F5HXjH3WPHfbnpxyoqNZt66FrQ66OHwhqjeVbvcaZKAdrSt8rHHckkcY9VzmsfVtIvNHuVhu1X5hlJEOVb1wfb/PaswV11iw1nwbdW8qK1zpg3xSvnhOuM/RWGOn3fTh6w1voUtTmBUgqMVIK3AeKetMFPWmUjmVqRajWpFrA5kPFSLUYqRaZR2Nuh1b4dtBCVEumTGRk3All5JPbHDt652H8OVFXdB1efRdRW7gVXGNkiN/GpxkZ7dBz7fhW+bPwxrYWW1vV0m5YbpYZOYxyc4zgdSMYPQdBziE+Ru+xe5ywrrdGQ6b4N1O/lK4vh5MSFgM9VyP8AvpuMfw02PSfDOmN5uoaut/wSkVuOuB0O0n1GORWZretSaxLDiBLe3gXbDCnIUcZ5wPQfTApt+00WxS0M4VIKjFSCtwHinrTBT1plI5lakWo1qRawOZDxUi1GKkWmUPWpBUa1IKopDxUi1GKkWmNDxUgqMVIKooeKetMFPWmUj//Z"


def e2e_photo(c, slug, number):
    """Put the stand-in picture where the app looks for a photo's small copy."""
    if STORE["port"]:
        status, _, text = store_ask("PUT", f"/{STORE['bucket']}/gallery/{slug}/thumb/{int(number):03d}.jpg", base64.b64decode(E2E_PHOTO), kind="image/jpeg")
        if status != 200:
            raise RuntimeError(f"the stand-in picture could not be put into the bucket: HTTP {status} {store_code(text)}")
        return
    target = c.report.out.parent / "e2e-work" / "site" / "e2e-media" / "gallery" / slug / "thumb" / f"{int(number):03d}.jpg"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(base64.b64decode(E2E_PHOTO))


def photographers_rule(c, on):
    """Switch the photographers' pages of the first copy on or off. The tree ships them off until a
    photographer has something to do. The copy is served from disk and never cached, so a page that
    is opened afterwards reads the new value."""
    config = c.report.out.parent / "e2e-work" / "site" / "app" / "config.js"
    value = "true" if on else "false"
    text, count = re.subn(r"export const PHOTOGRAPHERS_ENABLED = (?:false|true);", f"export const PHOTOGRAPHERS_ENABLED = {value};", config.read_text())
    if count != 1:
        raise RuntimeError("the first copy's app/config.js has no PHOTOGRAPHERS_ENABLED line")
    config.write_text(text)
    return value


def tutorial_journey(c):
    """The pictures of the photographers' tutorial, in Chinese: what a photographer does, from asking for the role to the
    album on the public site. It checks little: the Photographers journey has checked these screens in English.
    Every name, album and picture in it is invented."""
    r, b, m, v = c.report, c.phone("organiser"), c.phone("member"), c.phone("gallery visitor")
    if not (FEATURES["uploads"] and FEATURES["removal"] and FEATURES["public_albums"] and STORE["port"]):
        r.step("The tutorial's pictures: NOT TAKEN, this tree or this run lacks what they show", None, lambda: r.note("uploads, removal, the public gallery or a store is missing"))
        return
    day = invented_game_day()
    title = "CalBlue vs Invented United"
    slug = f"{day}-calblue-vs-invented-united"
    own = "[data-albums-own] [data-album]"
    ready = ("return document.querySelector('[data-album-body]')?.getAttribute('aria-busy') === 'false' && Boolean(document.querySelector('[data-album-add]'))")
    state = lambda phone: phone.wait("return document.querySelector('[data-photos-state]')?.dataset.photosState || ''", 25, "the Photos page to say where the account stands")

    def picture(phone, name, top=None):
        """One picture for the tutorial: the screen as it stands, or from an element down."""
        if top:
            phone.js("const e = document.querySelector(arguments[0]); if (e) { e.scrollIntoView({ block: 'start', behavior: 'instant' }); window.scrollBy({ top: -84, behavior: 'instant' }); }", top)
        phone.js("const a = document.activeElement; if (a && a !== document.body && !a.matches('input, textarea, select')) a.blur();")
        scroll_settled(phone)
        phone.shot(r.out / f"tutorial-{name}.png")

    def chinese(phone, text):
        left = re.findall(r"[A-Za-z]{4,}", re.sub("CalBlue vs Invented United|Invented Cup Group Stage|Invented [A-Za-z]+|Mason Member|Olivia Organiser|CalBlue|CALBLUE|JPEG|PNG|SWPL|NCCSF|Kylin|Abronzino|"
                                                 "Beyond the Game|UPSL|Tiger|Hunters|Legends|Glens|Albion|United|Athletico|Aurora|Dallas Dragon|Kirin|Real Santa Clara|"
                                                 "San Ramon|South San Francisco|Bay Area|Silicon Valley|member@example.com|organiser@example.com|example|Hehe", "", text, flags=re.I))
        if left:
            r.note("English on this Chinese screen: " + ", ".join(sorted(set(left))[:12]))

    photographers_rule(c, True)
    # Importing from a Drive folder is switched on for the whole tutorial, as it is on the club's site: its pictures then show
    # the field for a folder's link wherever the site shows it.
    importing = FEATURES["imports_new_album"] and FEATURES["importer"]
    tutorial_secret = "e2e-importer-token-" + os.urandom(18).hex()
    if importing:
        c.sql("delete from public.gallery_importer; insert into public.gallery_importer (token_hash) "
              f"values (encode(sha256(convert_to('{tutorial_secret}', 'UTF8')), 'hex'))")

    def asks():
        m.get(APP + "?lang=zh#/identity")
        m.wait("return Boolean(document.querySelector('[data-identity-photos] a'))", 30, "the line about Photos at the end of My identity")
        picture(m, "01-identity", "[data-identity-photos]")
        m.click("[data-identity-photos] a")
        r.check(state(m) == "none", "the member should start without the role and without a request")
        chinese(m, m.js("return document.querySelector('#app').innerText"))
        picture(m, "02-ask")
        m.type("#photos-note", "周六的比赛我都会带相机去拍")
        fine, said = act(c, m, lambda: m.click('[data-photos-ask] button[type="submit"]'))
        r.check(fine, "the request should be sent: " + str(said))
        m.wait("return document.querySelector('[data-photos-state]')?.dataset.photosState === 'pending'", 20, "the request to wait")
        clear_bar(c, m)
        picture(m, "03-waiting")
    r.step("In Chinese: a member finds Photos at the end of My identity, and asks to be a photographer", m, asks, full=True)

    def approves():
        b.get(APP + "?lang=zh#/admin/photographers")
        b.wait("return Boolean(document.querySelector('[data-photographer-request]'))", 30, "the request on the Photographers page")
        chinese(b, b.js("return document.querySelector('#app').innerText"))
        picture(b, "04-request")
        fine, said = act(c, b, lambda: b.click("[data-photographer-approve]"))
        r.check(fine, "the request should be approved: " + str(said))
        b.wait("return document.querySelectorAll('[data-photographer-holder]').length === 1", 20, "one photographer on the list")
        picture(b, "05-approved")
    r.step("In Chinese: an admin reads the request on the Photographers page and approves it", b, approves, full=True)

    def photos_page():
        m.reload()
        r.check(state(m) == "photographer", "the member should be a photographer")
        refresh_access(c, m)
        m.wait("return Boolean(document.querySelector('#app-nav a[href=\"#/photos\"]'))", 25, "Photos in the member's menu")
        m.get(APP + "?lang=zh#/photos")
        m.wait("return document.querySelector('[data-albums-body]')?.getAttribute('aria-busy') === 'false' && Boolean(document.querySelector('[data-albums-others]'))", 30,
               "the albums on the Photos page")
        m.wait("const i = document.querySelector('[data-albums-others] img.app-albums-cover'); return Boolean(i && i.complete && i.naturalWidth > 0)", 20, "a cover to be drawn")
        chinese(m, m.js("return document.querySelector('#app').innerText"))
        picture(m, "06-photos")
        m.click('[data-album-action="new"]')
        m.find("[data-album-form]")
        if FEATURES["album_games_fold"]:
            # As a photographer does it: the game is chosen, and nothing is typed.
            GAME = '[data-album-form] select[name="game"]'
            m.wait("const s = document.querySelector(arguments[0]); return Boolean(s && s.options.length > 1)", 15, "the list of the club's games", args=(GAME,))
            m.select(GAME, f"{day} · {title}")
            m.wait("return document.querySelector('[data-album-form] [data-album-game-summary]')?.hidden === false", 10, "the line of the chosen game")
        else:
            m.type("#album-title", title)
            m.js("const f = document.querySelector('#album-day'); f.value = arguments[0]; f.dispatchEvent(new Event('input', { bubbles: true })); f.dispatchEvent(new Event('change', { bubbles: true }))", str(day))
            m.type("#album-competition", "Invented winter league")
        picture(m, "07-new-album", "[data-album-form]")
        fine, said = act(c, m, lambda: m.click('[data-album-form] button[type="submit"]'))
        r.check(fine, "the album should be created: " + str(said))
        m.wait("return document.querySelector(arguments[0])?.dataset.albumState === 'draft'", 20, "the new draft", args=(own,))
        clear_bar(c, m)
        picture(m, "08-draft", "[data-albums]")
    r.step("In Chinese: the photographer's Photos page, the form for a new album, and the new draft", m, photos_page, full=True)

    def uploads():
        m.click(own + " [data-album-open]")
        m.wait(ready, 30, "the album's own page")
        picture(m, "09-album-empty")
        files = upload_files(r.out.parent / "e2e-work" / "upload-tutorial")[:3]
        slow = lambda rate: m._call("POST", "/goog/cdp/execute", {"cmd": "Network.emulateNetworkConditions", "params": {
            "offline": False, "latency": 0, "downloadThroughput": -1, "uploadThroughput": rate}})
        try:
            slow(500_000)
        except DriverError:
            r.note("(this driver cannot slow the connection down)")
        m.choose_file("[data-album-files]", "\n".join(str(file["path"]) for file in files))
        try:
            m.wait("return [...document.querySelectorAll('[data-upload-progress]')].some((bar) => bar.value > 0 && bar.value < 100)", 25, "an upload under way")
            picture(m, "10-uploading", "[data-album-queue-host]")
        except DriverError:
            r.note("(the upload was over before a picture could be taken in the middle)")
        finally:
            try:
                slow(-1)
            except DriverError:
                pass
        m.wait("const rows = [...document.querySelectorAll('[data-upload]')]; return rows.length === 3 && rows.every((row) => row.dataset.uploadState === 'done')", 150,
               "the three photos to be added")
        m.wait("const all = [...document.querySelectorAll('[data-album-photos] img')]; return all.length === 3 && all.every((i) => i.complete && i.naturalWidth > 0)", 30,
               "the three photos to be drawn")
        clear_bar(c, m)
        picture(m, "11-uploaded", "#album-queue-title")
        chinese(m, m.js("return document.querySelector('#app').innerText"))
    r.step("In Chinese: the album's page, an upload under way, and the photos added", m, uploads, full=True)

    def cover_and_removal():
        m.click('[data-photo="3"] [data-album-action="pick"]')
        m.wait("return Boolean(document.querySelector('[data-album-action=\"cover\"]'))", 10, "what can be done with the selected photo")
        picture(m, "12-selected", "#album-photos-title")
        fine, said = act(c, m, lambda: m.click('[data-album-action="cover"]'))
        r.check(fine, "the cover should be changed: " + str(said))
        m.wait("return Boolean(document.querySelector('[data-photo=\"3\"] [data-photo-cover]'))", 10, "photo 3 marked as the cover")
        clear_bar(c, m)
        picture(m, "13-cover", "#album-photos-title")
        m.click('[data-photo="2"] [data-album-action="pick"]')
        m.click('[data-album-action="take-out"]')
        m.wait("return Boolean(document.querySelector('[data-album-confirm=\"remove\"]'))", 10, "the question before removing")
        picture(m, "14-remove-question", "#album-photos-title")
        m.click('[data-album-action="take-out-no"]')
        m.click('[data-album-action="unpick"]')
    r.step("In Chinese: a photo is selected and made the cover; removing asks first", m, cover_and_removal, full=True)

    def publishes():
        m.click("[data-album-back]")
        m.wait("return Boolean(document.querySelector(arguments[0] + ' [data-album-action=\"publish\"]'))", 30, "the album on the Photos page, ready to publish", args=(own,))
        m.click(own + ' [data-album-action="edit"]')
        m.find('[data-album-form="edit"]')
        m.type("#album-credit", "Invented Studio")
        picture(m, "15-credit", "[data-album-form]")
        fine, said = act(c, m, lambda: m.click('[data-album-form] button[type="submit"]'))
        r.check(fine, "the credit should be saved: " + str(said))
        clear_bar(c, m)
        m.click(own + ' [data-album-action="publish"]')
        m.wait("return Boolean(document.querySelector('[data-album-confirm=\"publish\"]'))", 10, "the question before publishing")
        picture(m, "16-publish-question", "[data-albums]")
        fine, said = act(c, m, lambda: m.click('[data-album-action="confirm"]'))
        r.check(fine, "the album should be published: " + str(said))
        m.wait("return document.querySelector(arguments[0])?.dataset.albumState === 'published'", 20, "the published album", args=(own,))
        picture(m, "17-published", "[data-albums]")
    r.step("In Chinese: a photo credit is written, and the album is published after a question", m, publishes, full=True)

    def on_the_site():
        v.get(SITE + "gallery.html?lang=zh")
        v.wait("return document.documentElement.dataset.galleryAlbums === 'shown' && Boolean(document.querySelector(arguments[0] + ' .album-card'))", 30,
               "the album on the public gallery", args=(ADDED,))
        v.wait("const i = document.querySelector(arguments[0] + ' .album-card img'); i.scrollIntoView({ block: 'center', behavior: 'instant' }); return i.complete && i.naturalWidth > 0", 20,
               "the album's cover on the gallery page", args=(ADDED,))
        time.sleep(0.4)
        picture(v, "18-gallery", ADDED)
        chinese(v, v.js("return document.querySelector(arguments[0]).innerText", ADDED))
        v.click(ADDED + " .album-card")
        v.wait("return document.querySelector('main')?.dataset.albumState === 'shown' && [...document.querySelectorAll('[data-album-grid] img')].length === 3"
               " && [...document.querySelectorAll('[data-album-grid] img')].every((i) => i.complete && i.naturalWidth > 0)", 30, "the album's page with its photos")
        time.sleep(0.4)
        picture(v, "19-album")
        picture(v, "20-album-photos", "[data-album-grid]")
        r.note("the album's address: " + v.js("return location.pathname + location.search"))
    r.step("In Chinese: the album on the public gallery, and its own page", v, on_the_site, full=True)

    if FEATURES["imports_new_album"] and FEATURES["importer"]:
        def from_drive():
            # A second album, from a folder's link in the form of a new album. Its details are typed: the game of the
            # tutorial's first album has its album already. The folder holds three invented photos.
            files = upload_files(r.out.parent / "e2e-work" / "upload-tutorial")[:3]
            folder, played = "E2EFOLDER_tutorial_0007", day + datetime.timedelta(days=1)
            DRIVE_FOLDERS[folder] = [{"id": f"E2EFILE_t_photo_{index:05d}", "name": file["name"], "mimeType": "image/png" if file["name"].endswith(".png") else "image/jpeg",
                                      "bytes": file["bytes"]} for index, file in enumerate(files, 1)]
            drive_stand_in()
            secret = tutorial_secret
            m.get(APP + "?lang=zh#/photos")
            m.reload()
            m.wait("return Boolean(document.querySelector('[data-album-action=\"new\"]')) && document.querySelector('[data-albums-body]')?.getAttribute('aria-busy') === 'false'", 30,
                   "the Photos page with its albums")
            time.sleep(1)
            m.click('[data-album-action="new"]')
            m.wait("return Boolean(document.querySelector('[data-album-form=\"new\"] [name=\"drive\"]'))", 20, "the form of a new album, with the field for a Drive folder")
            m.type("#album-title", "CalBlue vs Invented Rovers")
            m.set_value("#album-day", str(played))
            m.type('[data-album-form] [name="drive"]', f"https://drive.google.com/drive/folders/{folder}?usp=sharing")
            chinese(m, m.js("return document.querySelector('[data-album-form]').innerText"))
            picture(m, "21-drive-form", "[data-album-details]")
            m.click('[data-album-form] button[type="submit"]')
            where = m.wait("return /^#\\/photos\\/[0-9a-f-]{36}$/.test(location.hash) && document.querySelector('[data-album-drive-state]')?.dataset.albumDriveState === 'queued'"
                           " ? location.hash : ''", 30, "the new album's own page, saying that its photos are waiting to start")
            second = where.rsplit("/", 1)[1]
            chinese(m, m.js("return document.querySelector('#app').innerText"))
            picture(m, "22-drive-waiting")
            code, said = run_importer(c, secret)
            r.check(code == 0, "the importer should end without an error: " + said[-200:])
            m.js("document.querySelector('[data-album-action=\"drive-refresh\"]')?.click()")
            m.wait("return document.querySelector('[data-album-drive-state]')?.dataset.albumDriveState === 'done'"
                   " && [...document.querySelectorAll('[data-album-photos] img')].length === 3 && [...document.querySelectorAll('[data-album-photos] img')].every((i) => i.complete && i.naturalWidth > 0)",
                   40, "the album with the folder's three photos")
            said = m.js("return [...document.querySelectorAll('[data-album-drive-line]')].map((p) => p.textContent).join(' / ')")
            r.note("the album's page says: " + said)
            r.check(said == "从 Google Drive 导入：完成，已添加 3 张照片。", "the Chinese page should say that the three photos were added")
            chinese(m, m.js("return document.querySelector('#app').innerText"))
            clear_bar(c, m)
            picture(m, "23-drive-done", "[data-album-add]")
            # The second album goes again, with its photos, and importing is switched off as it was.
            folder_of = c.sql(f"select slug from public.gallery_albums where id = '{second}'")
            for name in store_names(f"gallery/{folder_of}/"):
                store_ask("DELETE", f"/{STORE['bucket']}/{name}")
            c.sql(f"delete from public.gallery_photos where album_id = '{second}'; delete from public.gallery_albums where id = '{second}'; delete from public.gallery_importer;")
            left = c.sql("select (select count(*) from public.gallery_imports) || ' imports, ' || (select count(*) from public.gallery_importer) || ' token'")
            r.check(left == "0 imports, 0 token" and not store_names(f"gallery/{folder_of}/"), "the second album should leave nothing behind: " + left)
            m.get(APP + "?lang=zh#/photos")
        r.step("In Chinese: a new album from a Google Drive folder's link; its page says the photos are coming, and then has them", m, from_drive, full=True)

    def as_before():
        # The tutorial leaves nothing behind: the album, its photos and files, the role and the request go, and the phones read English again.
        for name in store_names(f"gallery/{slug}/"):
            store_ask("DELETE", f"/{STORE['bucket']}/{name}")
        c.sql("delete from public.gallery_photos p using public.gallery_albums a where a.id = p.album_id and a.slug = '" + slug + "'")
        c.sql("delete from public.gallery_albums where slug = '" + slug + "'")
        if importing:
            c.sql("delete from public.gallery_importer")
        c.sql("delete from public.photographer_requests where account_id = (select id from public.profiles where email = '" + MEMBER + "')")
        c.sql("update public.profiles set roles = array_remove(roles, 'photographer') where email = '" + MEMBER + "'")
        left = c.sql("select (select count(*) from public.gallery_albums where not legacy) || ' albums | ' || (select count(*) from public.profiles where 'photographer' = any(roles))"
                     " || ' photographers | ' || (select count(*) from public.photographer_requests) || ' requests'")
        r.note("left behind: " + left + "; in the bucket under the album's folder: " + str(len(store_names(f"gallery/{slug}/"))) + " objects")
        r.check(left == "0 albums | 0 photographers | 0 requests", "the tutorial should leave nothing behind")
        for phone, address in ((m, APP + "?lang=en#/"), (b, APP + "?lang=en#/"), (v, SITE + "gallery.html?lang=en")):
            phone.get(address)
        m.wait("return Boolean(document.querySelector('[data-sessions-list]'))", 30, "the member's app in English again")
        b.wait("return Boolean(document.querySelector('[data-sessions-list]'))", 30, "the admin's app in English again")
        refresh_access(c, m)
    r.step("The tutorial's album, role and request are taken away again; the phones read English", None, as_before)


def photographers_journey(c):
    """The photographer role: a member asks and an admin approves; the role is taken away; a second
    request is turned down; and the admin gives the role directly."""
    r, b, m = c.report, c.phone("organiser"), c.phone("member")
    as_shipped = re.search(r"export const PHOTOGRAPHERS_ENABLED = (false|true);", (ROOT / "app" / "config.js").read_text())[1]
    MENU_JS = "return [...document.querySelectorAll('#app-nav .app-nav-list a[href^=\"#/\"]')].map((a) => a.textContent.trim())"
    PAGE_JS = "return (document.querySelector('[data-photos-standing]')?.innerText || '').replace(/\\s+/g, ' ').trim()"
    # What the database holds for the member: whether the role is in the account's row, and what became of the request.
    state_sql = ("select ('photographer' = any(p.roles))::text || ' | ' || coalesce((select q.status from public.photographer_requests q where q.account_id = p.id), 'no request')"
                 " from public.profiles p where p.email = '" + MEMBER + "'")

    def standing():
        return m.wait("return document.querySelector('[data-photos-state]')?.dataset.photosState || ''", 25, "the Photos page to say where the account stands")

    def as_shipped_step():
        r.note("the tree ships PHOTOGRAPHERS_ENABLED = " + as_shipped)
        for phone, who in ((m, "the member"), (b, "the admin")):
            phone.js("location.hash = '#/photos'")
            heading = phone.wait("return (document.querySelector('#app h1')?.textContent || '').trim()", 20, "a page at the address of Photos")
            menu = phone.js(MENU_JS)
            r.note(f"{who}: the address of Photos shows “{heading}”; the menu: " + " · ".join(menu))
            if as_shipped == "false":
                r.check(heading == "Page not found" and "Photos" not in menu, f"{who} is shown the photographers' pages although they ship switched off")
            else:
                r.check(heading == "Photos", f"{who} should be shown the Photos page: the pages ship switched on")
        b.js("location.hash = '#/manage'")
        b.wait("return Boolean(document.querySelector('[data-manage-links]'))", 20, "Manage sessions, with the admin's links")
        links = b.js("return [...document.querySelectorAll('[data-manage-links] a')].map((a) => a.textContent.trim())")
        r.note("the admin's links on Manage sessions: " + " · ".join(links))
        if as_shipped == "false":
            r.check("Photographers" not in links, "Manage sessions links to Photographers although the pages ship switched off")
        else:
            # Switched on: the page is there for everyone who is signed in; the menu and the admins' link follow who the account is.
            r.check("Photographers" in links, "with the pages switched on, Manage sessions should link to Photographers")
    r.step("As shipped: the photographers' pages are switched off. No page at their address, no entry in the menu, no link" if as_shipped == "false"
           else "As shipped: the photographers' pages are switched on. A member finds the Photos page, and an admin the link to Photographers", b, as_shipped_step, full=True)

    photographers_rule(c, True)
    print("     (for the rest of this journey the first copy of the app has PHOTOGRAPHERS_ENABLED = true)")
    for phone in (b, m):
        phone.js("location.hash = '#/'")
        phone.reload()
        phone.wait("return Boolean(document.querySelector('[data-sessions-list]'))", 30, "the app, opened again")

    def asks():
        nav(c, m, "#/identity")
        m.wait("return Boolean(document.querySelector('[data-identity-photos] a'))", 25, "the line about Photos at the end of My identity")
        r.note("My identity ends with: " + re.sub(r"\s+", " ", m.text("[data-identity-photos]") or ""))
        menu = m.js(MENU_JS)
        r.note("the member's menu: " + " · ".join(menu))
        r.check("Photos" not in menu, "a member who is not a photographer has Photos in the menu")
        m.click("[data-identity-photos] a")
        r.check(standing() == "none", "a member who never asked is not offered to ask")
        r.note("the page says: " + m.js(PAGE_JS))
        r.check(c.sql(state_sql) == "false | no request", "the member should start as no photographer, with no request")
        drawn = m.js("const f = document.querySelector('#photos-note'); const box = f.getBoundingClientRect(); const card = f.closest('.app-state').getBoundingClientRect();"
                     " return { width: Math.round(box.width), height: Math.round(box.height), card: Math.round(card.width),"
                     " label: getComputedStyle(document.querySelector('label[for=\"photos-note\"]')).fontWeight }")
        r.note(f"the field for the line is {drawn['width']} px wide and {drawn['height']} px high in a card of {drawn['card']} px; its label's weight is {drawn['label']}")
        r.check(drawn["width"] >= drawn["card"] - 80 and drawn["height"] >= 36 and drawn["label"] == "700",
                "the field for the line is not drawn like the app's other fields: across the card, a finger high, with a bold label")
        scroll_settled(m)
        m.shot(r.out / "photos-ask.png")
        m.type("#photos-note", "I take photos at the Saturday games")
        fine, said = act(c, m, lambda: m.click('[data-photos-ask] button[type="submit"]'))
        r.check(fine and said == "Your request was sent.", "the page did not confirm the request: " + str(said))
        m.wait("return document.querySelector('[data-photos-state]')?.dataset.photosState === 'pending'", 20, "the page to say that the request waits")
        r.note("the page now says: " + m.js(PAGE_JS))
        r.check(not m.exists("[data-photos-ask]"), "a waiting request can be asked again")
        r.check(c.sql(state_sql) == "false | pending", "the database should hold the waiting request, and no role")
    r.step("A member finds Photos at the end of My identity, reads what photographers do, and asks with a line for the admins", m, asks, full=True)

    def approves():
        nav(c, b, "#/manage")
        b.wait("return Boolean(document.querySelector('[data-manage-links] a[href=\"#/admin/photographers\"]'))", 20, "the link to Photographers on Manage sessions")
        r.note("the admin's links on Manage sessions: " + " · ".join(b.js("return [...document.querySelectorAll('[data-manage-links] a')].map((a) => a.textContent.trim())")))
        r.note("the admin's menu: " + " · ".join(b.js(MENU_JS)))
        clear_bar(c, b)
        b.click('[data-manage-links] a[href="#/admin/photographers"]')
        b.wait("return Boolean(document.querySelector('[data-photographer-request]'))", 25, "the request on the Photographers page")
        rows = b.js("return [...document.querySelectorAll('[data-photographer-request]')].map((li) => li.innerText.replace(/\\s+/g, ' ').trim())")
        r.note("requests: " + " / ".join(rows))
        r.check(len(rows) == 1 and "Mason Member" in rows[0] and "I take photos at the Saturday games" in rows[0] and "Asked on " in rows[0],
                "the request should name the member as the sign-up lists do, with the line they wrote and the day they asked")
        r.check(b.exists("[data-photographers-nobody]"), "somebody is listed as a photographer before anyone was made one")
        scroll_settled(b)
        b.shot(r.out / "photographers-request.png")
        fine, said = act(c, b, lambda: b.click("[data-photographer-approve]"))
        r.check(fine and said == "Mason Member is now a photographer.", "the page did not name the new photographer: " + str(said))
        b.wait("return document.querySelectorAll('[data-photographer-holder]').length === 1 && !document.querySelector('[data-photographer-request]')", 20,
               "one photographer on the list, and no request left")
        r.note("photographers now: " + " / ".join(b.js("return [...document.querySelectorAll('[data-photographer-holder]')].map((li) => li.innerText.replace(/\\s+/g, ' ').trim())")))
        r.check(c.sql(state_sql) == "true | approved", "the database should hold the role in the account's row, and the request as approved")
        logged = c.sql("select count(*) from public.audit_log a where a.table_name = 'profiles' and a.action = 'update'"
                       " and a.after -> 'roles' @> '[\"photographer\"]'::jsonb and not (a.before -> 'roles' @> '[\"photographer\"]'::jsonb)"
                       " and a.actor_id = (select id from public.profiles where email = '" + ORGANISER + "')"
                       " and a.row_id = (select id::text from public.profiles where email = '" + MEMBER + "')")
        r.note("audit entries for the role given, by the admin: " + logged)
        r.check(logged == "1", "the audit log should hold the change of roles, and who made it")
    r.step("The admin finds Photographers among the links on Manage sessions, reads the request and approves it", b, approves, full=True)

    def holder():
        m.reload()   # the page is opened again; the account's token is the one it had
        r.check(standing() == "photographer", "the member should be a photographer as soon as the admin approved, without signing in again")
        r.note("the page says: " + m.js(PAGE_JS))
        menu = m.js(MENU_JS)
        r.note("before refreshing access, the menu: " + " · ".join(menu))
        r.check("Photos" not in menu, "the menu follows the token: it should not change before the token is refreshed")
        refresh_access(c, m)
        m.wait("return Boolean(document.querySelector('#app-nav a[href=\"#/photos\"]'))", 25, "Photos in the member's menu after Refresh my access")
        r.note("after Refresh my access, the menu: " + " · ".join(m.js(MENU_JS)))
        r.check(standing() == "photographer", "after refreshing access the page should still say photographer")
    r.step("The member opens Photos again: a photographer at once; Refresh my access puts Photos into the menu", m, holder, full=True)

    if FEATURES["albums"]:
        day = invented_game_day()
        slug = f"{day}-saturday-game-invented-united"
        own = "[data-albums-own] [data-album]"
        key = c.facts["key"]
        headers = {"apikey": key, "Authorization": "Bearer " + key}
        # What the database holds beside the albums of before: "folder | title | competition | day | state | photos | whose".
        album_sql = ("select coalesce(string_agg(a.slug || ' | ' || a.title || ' | ' || coalesce(a.competition, 'no competition') || ' | ' || a.played_on"
                     " || ' | ' || case when a.published_at is null then 'draft' else 'published' end"
                     " || ' | ' || (select count(*) from public.gallery_photos p where p.album_id = a.id) || ' photos | by '"
                     " || coalesce((select email from public.profiles where id = a.created_by), 'nobody'), ' ;; '), 'none')"
                     " from public.gallery_albums a where not a.legacy")
        logged_sql = "select coalesce(string_agg(action, ',' order by id), 'nothing') from public.audit_log where table_name = 'gallery_albums'"

        def public_list():
            status, text = fetch(c.facts["api"] + "/rest/v1/rpc/list_gallery_albums", "POST", {}, headers)
            albums = json.loads(text) if isinstance(text, str) else text
            return status, albums if isinstance(albums, list) else []
        card_words = lambda phone: phone.js("return [...document.querySelectorAll(arguments[0])].map((li) => li.innerText.replace(/\\s+/g, ' ').trim())", own)

        def albums_listed():
            for row in c.sql("select slug || '|' || cover_number from public.gallery_albums where legacy").splitlines():
                e2e_photo(c, *row.split("|"))
            m.reload()
            m.wait("return document.querySelector('[data-albums-body]')?.getAttribute('aria-busy') === 'false' && Boolean(document.querySelector('[data-albums-others]'))", 30,
                   "the albums on the Photos page")
            r.note("the page says: " + m.js(PAGE_JS))
            r.check(("To add photos, open an album below." if FEATURES["uploads"] else "Uploading photos is not on this page yet.") in m.js(PAGE_JS),
                    "the page should say how photos are added")
            r.note("under “Yours to change”: " + (m.text("[data-albums-none]") or "(albums)"))
            r.check(m.text("[data-albums-none]") == 'You have no album yet. "New album" starts one.', "a photographer without an album should read how to start one")
            others = m.js("return [...document.querySelectorAll('[data-albums-others] [data-album]')].map((li) => li.querySelector('h4').textContent + ' / ' + li.querySelector('[data-album-count]').textContent)")
            r.note(f"“On the site”: {len(others)} albums; the first three: " + " · ".join(others[:3]))
            r.check(len(others) == 19 and not m.exists("[data-albums-others] button"), "the nineteen albums of before should be listed, with nothing to press")
            drawn = m.wait("const i = document.querySelector('[data-albums-others] img.app-albums-cover'); return i && i.complete && i.naturalWidth > 0 ? i.getAttribute('src') : ''", 20,
                           "the first album's cover to be drawn")
            r.note("the first cover comes from " + drawn)
            r.check(drawn.startswith(media_base() + "/gallery/") and "/thumb/" in drawn, "the cover should be the chosen photo's small copy")
            status, albums = public_list()
            r.note(f"asked directly as a visitor, the public list: HTTP {status}, {len(albums)} albums, {sum(a.get('photos', 0) for a in albums)} photos")
            r.check(status == 200 and len(albums) == 19 and sum(a.get("photos", 0) for a in albums) == 1951, "a visitor should be given the nineteen albums and their 1,951 photos")
            scroll_settled(m)
            m.shot(r.out / "albums-list.png")
        r.step("The photographer's Photos page holds the albums: none of their own yet, and the nineteen of the site", m, albums_listed, full=True)

        def album_created():
            m.click('[data-album-action="new"]')
            m.find("[data-album-form]")
            if FEATURES["album_games"]:
                # The games come from the schedules of this copy of the site: the repository's own files, and one invented game
                # of five days ago that the harness added. Only the invented game is named here.
                GAME = '[data-album-form] select[name="game"]'
                wanted = f"{day} · CalBlue vs Invented United"
                lines = m.wait("const s = document.querySelector(arguments[0]); return s && s.options.length > 1 ? [...s.options].slice(1).map((o) => o.textContent) : null", 15,
                               "the list of the club's games", args=(GAME,))
                days = [line[:10] for line in lines]
                r.note(f"the form's first field is “{m.text('label[for=album-game]')}”: “{m.js('return document.querySelector(arguments[0]).options[0].textContent', GAME)}” "
                       f"and {len(lines)} games of the club, from {days[-1]} to {days[0]}; among them the invented “{wanted}”")
                r.check(days == sorted(days, reverse=True) and wanted in lines and len(lines) <= 60, "the games should be offered the latest first, the invented one among them")
                m.select(GAME, wanted)
                filled = m.js("const f = document.querySelector('[data-album-form]').elements;"
                              " return [f.namedItem('title').value, f.namedItem('played_on').value, f.namedItem('competition').value].join(' | ')")
                r.note("choosing it fills in: " + filled)
                r.check(filled == f"CalBlue vs Invented United | {day} | Invented Cup Group Stage", "choosing a game should fill in its title, day and competition")
                if FEATURES["album_games_fold"]:
                    shown = m.js("const q = (s) => document.querySelector('[data-album-form] ' + s); const g = q('[data-album-game-summary]');"
                                 " return { fields: Math.round(q('[data-album-details]').getBoundingClientRect().height), line: g.hidden ? '' : g.innerText.replace(/\\s+/g, ' ').trim(),"
                                 " buttons: [...document.querySelectorAll('[data-album-form] button')].filter((b) => b.getBoundingClientRect().height > 0)"
                                 ".map((b) => b.textContent.trim()).join(' · ') }")
                    r.note(f"the three fields now take {shown['fields']} px; in their place stands: {shown['line']}; the form's buttons: {shown['buttons']}")
                    r.check(shown["fields"] == 0 and shown["line"].startswith("CalBlue vs Invented United") and "Invented Cup Group Stage" in shown["line"]
                            and shown["buttons"] == "Change the details · Create album · Cancel", "a chosen game should fold the three fields into one line, with Create album next")
                    m.js("document.querySelector('[data-album-form]').scrollIntoView({ block: 'start', behavior: 'instant' }); window.scrollBy({ top: -84, behavior: 'instant' })")
                    scroll_settled(m)
                    m.shot(r.out / "albums-form-game.png")
                # The journey's own album is typed: "Type the details yourself" shows the fields again, and they are emptied.
                m.select(GAME, "Type the details yourself")
                m.js("const f = document.querySelector('[data-album-form]').elements; for (const name of ['title', 'played_on', 'competition']) { const e = f.namedItem(name);"
                     " e.value = ''; e.dispatchEvent(new Event('input', { bubbles: true })); }")
                r.check(m.js("return Math.round(document.querySelector('[data-album-form] #album-title').getBoundingClientRect().height)") > 0,
                        "“Type the details yourself” should show the three fields again")
            fine, said = act(c, m, lambda: m.click('[data-album-form] button[type="submit"]'))
            r.check(not fine and said == "Give the album a title of up to 120 characters.", "an album without a title should be refused at its field: " + str(said))
            r.check(c.sql(album_sql) == "none", "a refused form should create nothing")
            marked = m.js("return [...document.querySelectorAll('[data-album-form] [aria-invalid=\"true\"]')].map((f) => f.name).join(',')")
            r.check(marked == "title", "the field that is wrong should be marked, and no other: " + marked)
            clear_bar(c, m)
            m.type("#album-title", "Saturday game, Invented United")
            m.js("const f = document.querySelector('#album-day'); f.value = arguments[0]; f.dispatchEvent(new Event('input', { bubbles: true }));"
                 " f.dispatchEvent(new Event('change', { bubbles: true }));", str(day))
            m.type("#album-competition", "Invented winter league")
            still = m.js("return document.querySelectorAll('[data-album-form] [aria-invalid=\"true\"]').length")
            r.check(still == 0, "a field that was put right should no longer be marked as wrong")
            gap = m.js("const label = document.querySelector('label[for=\"album-title\"]').getBoundingClientRect();"
                       " const field = document.querySelector('#album-title').getBoundingClientRect(); return Math.round(field.top - label.bottom)")
            r.note(f"the title's field starts {gap} px under its label, with its hint between them")
            r.check(gap <= 48, "the hint under the title's label leaves too much room")
            limits = m.js("const f = document.querySelector('#album-day'); return f.getAttribute('min') + ' to ' + f.getAttribute('max') + ', holds ' + f.value")
            r.note("the day can be " + limits)
            scroll_settled(m)
            m.shot(r.out / "albums-form.png")
            fine, said = act(c, m, lambda: m.click('[data-album-form] button[type="submit"]'))
            r.check(fine and said == "The album was created. It is a draft.", "the page did not confirm the new album: " + str(said))
            m.wait("return document.querySelectorAll(arguments[0]).length === 1 && !document.querySelector('[data-album-form]')", 20, "the new album's card, and the form closed", args=(own,))
            r.note("the card: " + " / ".join(card_words(m)))
            held = c.sql(album_sql)
            r.note("in the database: " + held)
            r.check(held == f"{slug} | Saturday game, Invented United | Invented winter league | {day} | draft | 0 photos | by {MEMBER}",
                    "the album should be a draft of the photographer's own, in a folder named by its day and title")
            r.check(m.text(own + " [data-album-empty]") == "It can be published once it has a photo." and not m.exists(own + ' [data-album-action="publish"]'),
                    "an album without a photo should not be offered for publishing")
            status, albums = public_list()
            r.check(len(albums) == 19, "a draft should not be in the public list")
        r.step("New album: a form without a title is refused at its field; then the album is created, as a draft", m, album_created, full=True)

        def album_changed():
            clear_bar(c, m)
            m.click(own + ' [data-album-action="edit"]')
            m.find('[data-album-form="edit"]')
            r.note("the form holds: " + m.js("const f = document.querySelector('[data-album-form]'); return ['title', 'played_on', 'competition'].map((n) => f.elements.namedItem(n).value).join(' | ')"))
            m.type("#album-title", "Saturday game: CalBlue vs Invented United")
            fine, said = act(c, m, lambda: m.click('[data-album-form] button[type="submit"]'))
            r.check(fine and said == "The album was saved.", "the page did not confirm the change: " + str(said))
            held = c.sql(album_sql)
            r.note("in the database: " + held + "; in the audit log: " + c.sql(logged_sql))
            r.check(held.startswith(f"{slug} | Saturday game: CalBlue vs Invented United | "), "the title should change and the folder stay")
            r.check(c.sql(logged_sql) == "update", "the audit log should hold the change, and not the creation")
        r.step("Edit: the title changes; the album's folder stays", m, album_changed, full=True)

        uploaded = {}   # what the upload steps leave for the ones after them
        uploading = FEATURES["uploads"] and bool(STORE["port"])
        photos = 3 if uploading else 2
        removing = uploading and FEATURES["removal"]   # photos are removed, a cover chosen and a credit written through the pages
        cover = 3 if removing else 1
        public = removing and FEATURES["public_albums"]   # a visitor finds the album on the public site
        if public:
            v = c.phone("gallery visitor")   # a phone that never signed in
            album_page = SITE + "gallery-album.html?album=" + slug
            read_is = lambda state: f"return document.documentElement.dataset.galleryAlbums === '{state}'"
            day_long = f"{day.strftime('%B')} {day.day}, {day.year}"   # "December 6, 2026"
            SHOWN_JS = ("return document.querySelector('main')?.dataset.albumState === 'shown' && [...document.querySelectorAll('[data-album-grid] img')].length === arguments[0]"
                        " && [...document.querySelectorAll('[data-album-grid] img')].every((i) => i.complete && i.naturalWidth > 0)")
            ALBUM_FACTS_JS = ("const q = (s) => (document.querySelector(s)?.textContent || '').replace(/\\s+/g, ' ').trim();"
                              " return { eyebrow: q('[data-album-eyebrow]'), title: q('h1'), credit: q('[data-album-credit]'), count: q('[data-album-count]'), note: q('[data-album-note]'),"
                              " photos: [...document.querySelectorAll('[data-album-grid] .album-photo')].map((b) => b.dataset.galleryPhoto + ' ' + b.querySelector('span').textContent).join(', '),"
                              " hero: getComputedStyle(document.querySelector('.album-hero')).backgroundImage, tab: document.title }")
        if FEATURES["uploads"] and not uploading:
            def no_store():
                r.problem("no S3-compatible store was usable in this run, so uploading through the page was not tried")
            r.step("Uploading through the page: NOT TRIED, no store", None, no_store)

        if uploading:
            ALBUM_JS = "return (document.querySelector('.app-album')?.innerText || '').replace(/\\s+/g, ' ').trim()"
            ALBUM_READY_JS = ("return document.querySelector('[data-album-body]')?.getAttribute('aria-busy') === 'false'"
                              " && Boolean(document.querySelector('[data-album-add]'))")
            ROWS_JS = ("return [...document.querySelectorAll('[data-upload]')].map((li) => li.querySelector('.app-album-file-name').textContent"
                       " + ': ' + li.querySelector('[data-upload-status]').textContent)")
            # What the database holds of the album's photos: "number state by whom, ... | next number N".
            photo_sql = ("select coalesce(string_agg(p.number || ' ' || p.status || ' by ' || coalesce((select email from public.profiles where id = p.uploaded_by), 'nobody'),"
                         " ', ' order by p.number), 'no photos') || ' | next number ' || (select next_number from public.gallery_albums where slug = '" + slug + "')"
                         " from public.gallery_photos p where p.album_id = (select id from public.gallery_albums where slug = '" + slug + "')")
            mine_all = f"1 ready by {MEMBER}, 2 ready by {MEMBER}, 3 ready by {MEMBER}"

            def album_opened():
                clear_bar(c, m)
                m.click(own + " [data-album-open]")
                m.wait(ALBUM_READY_JS, 30, "the album's own page")
                uploaded["id"] = c.sql("select id from public.gallery_albums where slug = '" + slug + "'")
                r.note("the page: " + m.js(ALBUM_JS))
                r.check(m.js("return location.hash") == "#/photos/" + uploaded["id"], "the album's page should be at the album's own address")
                r.check(m.text("#app h1") == "Saturday game: CalBlue vs Invented United", "the page should carry the album's title")
                r.check(m.text("[data-album-status]") == "Draft" and m.text("[data-album-count]") == "No photos yet" and m.exists("[data-album-none]"),
                        "a new album should be a draft without photos")
                r.check(m.exists('[data-album-action="choose"]') and not m.exists("[data-album-not-set-up]"),
                        "Add photos should be offered: the database has the bucket and its key")
                current = m.js("return document.querySelector('#app-nav a[href=\"#/photos\"]')?.getAttribute('aria-current') || ''")
                r.check(current == "true", "the album's page should belong to Photos in the menu: " + current)
                r.note("the file chooser takes: " + m.js("const f = document.querySelector('[data-album-files]');"
                                                        " return f ? f.getAttribute('accept') + (f.multiple ? ', several at once' : ', one at a time') : 'nothing'"))
                scroll_settled(m)
                m.shot(r.out / "album-empty.png")
            r.step("Open album: the album has a page of its own, with Add photos", m, album_opened, full=True)

            def photos_uploaded():
                files = upload_files(r.out.parent / "e2e-work" / "upload")
                uploaded["files"] = files
                for file in files:
                    r.note(f"chosen: {file['name']}, {len(file['bytes']):,} bytes: {file['what']}")
                del STORE_LOG[:]
                # A slow connection, so that the page can be looked at in the middle: about 500 KB a second upstream.
                slow = lambda rate: m._call("POST", "/goog/cdp/execute", {"cmd": "Network.emulateNetworkConditions", "params": {
                    "offline": False, "latency": 0, "downloadThroughput": -1, "uploadThroughput": rate}})
                try:
                    m._call("POST", "/goog/cdp/execute", {"cmd": "Network.enable", "params": {}})
                    slow(500000)
                except DriverError as error:
                    r.note("(the connection could not be slowed: " + str(error)[:120] + ")")
                m.choose_file("[data-album-files]", "\n".join(str(file["path"]) for file in files))
                try:
                    seen = m.wait("const bars = [...document.querySelectorAll('[data-upload-progress]')];"
                                  " return bars.some((bar) => bar.value > 0 && bar.value < 100) ? (() => {" + ROWS_JS + "})().join(' / ') : ''", 25, "an upload under way")
                    r.note("in the middle: " + seen)
                    told = m.text("[data-album-queue-summary]") or ""
                    r.note("meanwhile the page says: " + told)
                    r.check("Keep this page open" in told, "while uploading the page should ask to be kept open")
                    m.js("document.querySelector('[data-album-queue-host]').scrollIntoView({ block: 'start' })")
                    m.shot(r.out / "album-uploading.png")
                except DriverError:
                    r.note("(the upload was over before the page could be looked at in the middle)")
                finally:
                    try:
                        slow(-1)
                    except DriverError:
                        pass
                rows = m.wait("const rows = [...document.querySelectorAll('[data-upload]')];"
                              " return rows.length === 4 && rows.every((row) => ['done', 'failed'].includes(row.dataset.uploadState))"
                              " && !document.querySelector('[data-album-queue-summary] strong') ? (() => {" + ROWS_JS + "})() : ''", 150, "the four files to be added or refused")
                for line in rows:
                    r.note("the list: " + line)
                r.check(rows == ["IMG_0001.JPG: Added as photo 1", "game-0002.jpg: Added as photo 2", "poster.png: Added as photo 3",
                                 "notes.jpg: This is not a photo this browser can read. Use a JPEG or a PNG."],
                        "three photos should be added in the order chosen, and the text file refused")
                said = m.js(BAR_JS) or ""
                r.note("the page says: " + said[2:])
                r.check(said == "E:Photos added: 3. Not added: 1, see the list.", "the page should say how many were added and how many were not")
                r.check(m.text("[data-album-queue-summary]") == "3 added, 1 not added." and m.text("[data-album-count]") == "3 photos",
                        "the list's summary and the album's count should follow")
                m.js("document.querySelector('[data-album-photos]').scrollIntoView({ block: 'center' })")
                drawn = m.wait("const images = [...document.querySelectorAll('[data-album-photos] img')];"
                               " return images.length === 3 && images.every((i) => i.complete && i.naturalWidth > 0)"
                               " ? images.map((i) => i.getAttribute('src').replace(arguments[0], '') + ' ' + i.naturalWidth + 'x' + i.naturalHeight) : ''", 30,
                               "the three photos, drawn from the bucket's public address", args=(media_base(),))
                r.note("the photos on the page: " + " · ".join(drawn))
                r.check(drawn == [f"/gallery/{slug}/thumb/001.jpg 800x1200", f"/gallery/{slug}/thumb/002.jpg 1200x900", f"/gallery/{slug}/thumb/003.jpg 800x600"],
                        "the page should draw the three small copies from the bucket, the upright photo upright")
                held = c.sql(photo_sql)
                r.note("in the database: " + held)
                r.check(held == mine_all + " | next number 4", "the database should hold three photos that arrived, as the photographer's")
                # What the browser asked of the bucket: for each copy a preflight, and the copy itself.
                flights = [entry for entry in STORE_LOG if entry[0] == "OPTIONS"]
                puts = [entry for entry in STORE_LOG if entry[0] == "PUT"]
                asked = sorted({entry[4] for entry in flights})
                r.note(f"the bucket's S3 address saw {len(flights)} preflights (each asking: {'; '.join(asked)}) and {len(puts)} PUTs: "
                       + ", ".join(f"{'/'.join(entry[1].rsplit('/', 2)[-2:])} {entry[5]:,} bytes HTTP {entry[2]}" for entry in puts))
                r.check(asked == ["PUT with content-type"] and all(entry[2] == 204 for entry in flights),
                        "the browser should need nothing beyond the bucket's rule: PUT, with the header content-type")
                r.check(len(puts) == 6 and all(entry[2] == 200 and entry[3] == "http://localhost:8080" and entry[4] == "image/jpeg" for entry in puts),
                        "six copies should be put, each as a JPEG from the app's address")
                m.js("document.querySelector('[data-album-queue-host]').scrollIntoView({ block: 'start' })")
                scroll_settled(m)
                m.shot(r.out / "album-uploaded.png")
            r.step("Add photos: three photos and a text file are chosen. The photos go straight to the bucket and join the page; the text file is refused", m, photos_uploaded, full=True)

            def photos_kept():
                files = uploaded["files"]
                names = store_names(f"gallery/{slug}/")
                r.note("in the bucket, under the album's folder: " + ", ".join(name.split(f"gallery/{slug}/", 1)[1] for name in names))
                r.check(names == sorted(f"gallery/{slug}/{kind}/00{number}.jpg" for kind in ("full", "thumb") for number in (1, 2, 3)),
                        "the bucket should hold the two copies of each of the three photos, and nothing else")
                for number, file in enumerate(files[:3], start=1):
                    status, kind, full = store_object(f"gallery/{slug}/full/00{number}.jpg")
                    small_status, small_kind, small = store_object(f"gallery/{slug}/thumb/00{number}.jpg")
                    r.check(status == 200 and small_status == 200 and kind == "image/jpeg" and small_kind == "image/jpeg", f"photo {number}: both copies should be kept as image/jpeg")
                    form, size, _ = jpeg_facts(full)
                    small_form, small_size, pixels = jpeg_facts(small)
                    white, colour = pixels.getpixel(file["white"]), pixels.getpixel(file["colour"])
                    same = file["kept"] is not None and full == file["kept"]
                    r.note(f"photo {number} ({file['name']}, {len(file['bytes']):,} bytes as chosen): full-size copy {len(full):,} bytes, {form} {size[0]}x{size[1]}"
                           + (f", byte for byte the file's own picture ({len(file['bytes']) - len(full):,} bytes beside it left out)" if same else "")
                           + f"; small copy {len(small):,} bytes, {small_form} {small_size[0]}x{small_size[1]}, its corner {white}, across from it {colour}")
                    if file["kept"] is not None:
                        r.check(same, f"photo {number}: the full-size copy should be the file's own picture data, byte for byte, with nothing else beside it")
                    else:
                        r.check(form == "JPEG" and size == file["shown"], f"photo {number}: a PNG should be kept as a JPEG of the same size")
                    r.check(b"INVENTED" not in full and b"INVENTED" not in small, f"photo {number}: the camera's notes and the appended clip should not reach the bucket")
                    r.check(small_form == "JPEG" and small_size == file["small"] and b"Exif" not in small, f"photo {number}: the small copy should be a JPEG of {file['small']}, with nothing beside the picture")
                    r.check(min(white) > 215 and min(colour) < 200, f"photo {number}: the small copy should be the right way up, its white corner where the photo has it")
                first = files[0]
                r.note(f"{first['name']} as chosen held the camera's notes ({first['bytes'].count(b'INVENTED-CAMERA')} time) and the words of the appended clip"
                       f" ({first['bytes'].count(b'INVENTED-CLIP')} times)")
            r.step("What reached the bucket: each photo's own picture data byte for byte, none of the camera's notes, small copies the right way up", None, photos_kept)

            def links_refused():
                token = m.js("for (const key of Object.keys(localStorage)) { if (/auth-token$/.test(key)) { try { return JSON.parse(localStorage.getItem(key)).access_token || ''; }"
                             " catch (error) { return ''; } } } return '';")
                if not token:
                    raise RuntimeError("the photographer's session was not found in the browser's storage")
                mine = {"apikey": key, "Authorization": "Bearer " + token}
                api = c.facts["api"] + "/rest/v1/rpc/"
                wanted = {"p_album": uploaded["id"], "p_photos": [{"full": 2048, "thumb": 1024}]}
                status, text = fetch(api + "reserve_gallery_photos", "POST", wanted, mine)
                given = json.loads(text) if status == 200 else {}
                photo = (given.get("photos") or [{}])[0]
                r.note(f"asked directly as the photographer for one photo of 2,048 and 1,024 bytes: HTTP {status}, number {photo.get('number')}, links good for {given.get('seconds')} s")
                if status != 200 or photo.get("number") != 4:
                    raise RuntimeError("the database did not give number 4 and its links: " + str(text)[:300])
                at = lambda link: link.split("http://" + STORE["host"], 1)[1]
                r.note("the link names " + at(photo["full"]).split("?")[0] + " and signs " + urllib.parse.unquote(re.search(r"X-Amz-SignedHeaders=([^&]+)", photo["full"])[1]))
                body = b"\xff\xd8" + os.urandom(2046)
                for label, where, data, kind, expected in (
                        ("with one byte more", at(photo["full"]), body + b"0", "image/jpeg", 403),
                        ("with one byte less", at(photo["full"]), body[:-1], "image/jpeg", 403),
                        ("as a web page", at(photo["full"]), body, "text/html", 403),
                        ("under photo 1's name", at(photo["full"]).replace("/full/004.jpg?", "/full/001.jpg?"), body, "image/jpeg", 403),
                        ("for the small copy, with the full-size copy's bytes", at(photo["thumb"]), body, "image/jpeg", 403),
                        ("exactly as it was given", at(photo["full"]), body, "image/jpeg", 200)):
                    status, _, answer = store_send("PUT", where, data, {"Content-Type": kind})
                    r.note(f"the database's link, used {label}: HTTP {status} {store_code(answer)}".rstrip())
                    r.check(status == expected, f"the bucket should {'take' if expected == 200 else 'refuse'} the database's link used {label}")
                status, _, held = store_object(f"gallery/{slug}/full/001.jpg")
                r.check(held == uploaded["files"][0]["kept"], "photo 1 should still be the photographer's photo")
                status, _, held = store_object(f"gallery/{slug}/full/004.jpg")
                r.check(status == 200 and held == body, "what was put through the link should be what the bucket holds")
                # The number is given up, as the page does for a photo that did not arrive, and the test's object is removed.
                status, text = fetch(api + "confirm_gallery_photos", "POST", {"p_album": uploaded["id"], "p_arrived": [], "p_failed": [4]}, mine)
                r.check(status == 200, "giving the number up should be accepted: " + str(text)[:200])
                store_ask("DELETE", f"/{STORE['bucket']}/gallery/{slug}/full/004.jpg")
                r.note("afterwards, in the database: " + c.sql(photo_sql) + "; in the bucket: " + str(len(store_names(f"gallery/{slug}/"))) + " objects")
                r.check(c.sql(photo_sql) == mine_all + " | next number 5", "the album should hold its three photos, and number 4 should not be given again")
                status, text = fetch(api + "reserve_gallery_photos", "POST", wanted, headers)
                r.note(f"a visitor asking for a link: HTTP {status}")
                r.check(status in (401, 403), "a visitor should not be given a link")
            r.step("The database's own link is taken by the bucket only for what it was given for: another size, type or photo is refused", None, links_refused)

            if FEATURES["importer"]:
                kit = {}

                def import_kit():
                    """What the steps about importing share: the photographer's own token, a stand-in for Drive, and the importer's token."""
                    if kit:
                        return kit
                    token = m.js("for (const key of Object.keys(localStorage)) { if (/auth-token$/.test(key)) { try { return JSON.parse(localStorage.getItem(key)).access_token || ''; }"
                                 " catch (error) { return ''; } } } return '';")
                    if not token:
                        raise RuntimeError("the photographer's session was not found in the browser's storage")
                    kit.update(mine={"apikey": key, "Authorization": "Bearer " + token}, api=c.facts["api"] + "/rest/v1/rpc/", files=uploaded["files"],
                               secret="e2e-importer-token-" + os.urandom(18).hex(), outputs=[], started=drive_stand_in())
                    return kit

                def drive_folder(folder, tag):
                    """A folder of the stand-in: the four files a photographer might choose, a clip, and a folder inside."""
                    files = import_kit()["files"]
                    DRIVE_FOLDERS[folder] = [
                        {"id": f"E2EFILE_{tag}_poster_0001", "name": files[2]["name"], "mimeType": "image/png", "bytes": files[2]["bytes"]},
                        {"id": f"E2EFILE_{tag}_raw_folder1", "name": "Raw", "mimeType": "application/vnd.google-apps.folder"},
                        {"id": f"E2EFILE_{tag}_upright_001", "name": files[0]["name"], "mimeType": "image/jpeg", "bytes": files[0]["bytes"]},
                        {"id": f"E2EFILE_{tag}_clip_000001", "name": "clip.MOV", "mimeType": "video/quicktime", "bytes": b"INVENTED VIDEO " * 200},
                        {"id": f"E2EFILE_{tag}_notes_00001", "name": files[3]["name"], "mimeType": "image/jpeg", "bytes": files[3]["bytes"]},
                        {"id": f"E2EFILE_{tag}_level_00001", "name": files[1]["name"], "mimeType": "image/jpeg", "bytes": files[1]["bytes"]},
                    ]
                    return DRIVE_FOLDERS[folder]

                def importer(*arguments, account=None):
                    """The importer as its workflow runs it, pointed at this run's database and at the stand-in."""
                    k = import_kit()
                    code, said = run_importer(c, k["secret"], *arguments, account=account)
                    k["outputs"].append(said)
                    return code, said

                def ask(name, body, who=None):
                    k = import_kit()
                    status, text = fetch(k["api"] + name, "POST", body, who or k["mine"])
                    try:
                        return status, json.loads(text)
                    except ValueError:
                        return status, text

                def imports(album):
                    status, answer = ask("list_gallery_imports", {"p_album": album})
                    if status != 200:
                        raise RuntimeError("the album's imports could not be read: " + str(answer)[:200])
                    return answer

                def line(one):
                    return (f"{one['status']}: found {one['found']}, already {one['already']}, added {one['added']}, skipped {one['skipped']}"
                            + (f", problem {one['problem']}" if one["problem"] else "")
                            + ("; not added: " + ", ".join(f"{note['name']} ({note['reason']})" for note in one["notes"]) if one["notes"] else ""))

                def second_album(title):
                    """A second album, a draft of the photographer's, made as the page makes one: (id, folder)."""
                    status, album = ask("save_gallery_album", {"p_album": None, "p_expected_updated_at": None, "p_details": {"title": title, "played_on": str(day)}})
                    if status != 200:
                        raise RuntimeError("the second album could not be made: " + str(album)[:200])
                    r.note(f"the photographer has a second draft, “{album['title']}”, in the folder {album['slug']}")
                    return album["id"], album["slug"]

                def token_set():
                    """The importer's token, as the owner sets it: the database gets its SHA-256."""
                    c.sql(f"insert into public.gallery_importer (token_hash) values (encode(sha256(convert_to('{import_kit()['secret']}', 'UTF8')), 'hex'))")

                def tidy(second, folder_of):
                    """The second album goes again, with what the importer put: the journey goes on with the first."""
                    nonlocal logged_sql
                    for name in store_names(f"gallery/{folder_of}/"):
                        store_ask("DELETE", f"/{STORE['bucket']}/{name}")
                    c.sql(f"delete from public.gallery_photos where album_id = '{second}'; delete from public.gallery_albums where id = '{second}'; delete from public.gallery_importer;")
                    # The audit log keeps that deletion, which the journey did not make through a page: the later steps read the log without it.
                    logged_sql += f" and row_id is distinct from '{second}'"
                    left = c.sql("select (select count(*) from public.gallery_imports) || ' imports, ' || (select count(*) from public.gallery_import_files) || ' remembered files, '"
                                 " || (select count(*) from public.gallery_importer) || ' token'")
                    r.note("afterwards the second album is deleted, with its photos; the database holds: " + left + "; the bucket holds " + str(len(store_names(f"gallery/{folder_of}/"))) + " objects of it")
                    r.check(left == "0 imports, 0 remembered files, 0 token", "the second album's imports should go with it")

                def quiet_output():
                    """The importer's output is public (a workflow's log): no name, no folder, no link, and neither secret."""
                    k = import_kit()
                    printed = "\n".join(k["outputs"])
                    told = [word for word in (k["secret"], DRIVE_KEY, "E2EFILE", "E2EFOLDER", "IMG_0", "poster", "clip", "Raw", "X-Amz", "localhost:9000", "invented-") if word in printed]
                    r.note(f"the importer's output over its {len(k['outputs'])} runs so far: {len(printed.splitlines())} lines; names, folders, links or secrets in it: " + (", ".join(told) or "none"))
                    r.check(not told, "the importer's output should name no file, no folder, no link and no secret")
                    r.check(not [entry for entry in DRIVE_LOG if entry[0] == "without the key"], "every request to Drive should carry the key")

                def folder_imported():
                    k = import_kit()
                    files, headers_of_a_visitor = k["files"], headers
                    folder, unshared = "E2EFOLDER_invented_0001", "E2EFOLDER_not_shared_02"
                    entries = drive_folder(folder, "a")
                    r.note(f"a stand-in for the Drive API listens on port 9002 ({', '.join(k['started'])}); its folder holds, in the order Drive gives them: "
                           + ", ".join(entry["name"] for entry in entries))
                    second, folder_of = second_album("Invented import")
                    # Before the importer's token is set, nobody can ask, and nothing waits.
                    status, answer = ask("request_gallery_import", {"p_album": second, "p_folder": folder, "p_resource_key": None})
                    code, said = importer("--waiting")
                    r.note(f"before the importer's token is set: asking for an import is HTTP {status} {answer.get('message') if isinstance(answer, dict) else ''}; the importer's question: {said}")
                    r.check(status == 400 and isinstance(answer, dict) and answer.get("message") == "gallery_storage_missing", "without the importer's token an import should be refused")
                    r.check(code == 0 and said == "waiting=false", "the importer should say that nothing waits")
                    token_set()
                    status, answer = ask("request_gallery_import", {"p_album": second, "p_folder": folder, "p_resource_key": None})
                    r.check(status == 200 and answer["importing"] is True and [one["status"] for one in answer["imports"]] == ["queued"],
                            "with the token set, the photographer's import should wait: " + str(answer)[:200])
                    status, answer = ask("claim_gallery_import", {"p_token": "not-the-importers-token-" + "x" * 20}, headers_of_a_visitor)
                    r.note(f"a visitor who tries to take the import with another token: HTTP {status} {answer.get('message') if isinstance(answer, dict) else ''}")
                    r.check(status in (401, 403), "another token should not take an import")
                    code, said = importer("--waiting")
                    r.check(code == 0 and said == "waiting=true", "the importer should say that an import waits: " + said)
                    # The importer runs.
                    before = len(DRIVE_LOG)
                    code, said = importer()
                    r.note("the importer's whole output: " + said.replace("\n", " / "))
                    r.check(code == 0, "the importer should end without an error")
                    one = imports(second)["imports"][0]
                    r.note("the album's page would read: " + line(one))
                    r.check((one["status"], one["found"], one["already"], one["added"], one["skipped"], one["problem"]) == ("done", 6, 0, 3, 3, None),
                            "the import should be done: six entries, three photos added, three not")
                    r.check(sorted((note["name"], note["reason"]) for note in one["notes"])
                            == sorted([("Raw", "a_folder"), ("clip.MOV", "not_a_photo"), (files[3]["name"], "not_a_photo")]),
                            "the folder inside, the clip and the text file should be named as not added")
                    asked = DRIVE_LOG[before:]
                    r.note("what the importer asked of Drive: " + ", ".join(f"{what} {which.replace('E2EFILE_a_', '').replace('E2EFOLDER_', 'folder ')}" for what, which, _ in asked))
                    r.check(all(status == 200 for _, _, status in asked) and [which for what, which, _ in asked if what == "bytes"]
                            == ["E2EFILE_a_level_00001", "E2EFILE_a_upright_001", "E2EFILE_a_notes_00001", "E2EFILE_a_poster_0001"],
                            "the importer should read the four files that look like photos, in the order of their names, and neither the clip nor the folder")
                    # What reached the bucket: the same as when the photographer's browser uploads the same files.
                    names = store_names(f"gallery/{folder_of}/")
                    r.note("in the bucket, under the second album's folder: " + ", ".join(name.split(f"gallery/{folder_of}/", 1)[1] for name in names))
                    r.check(names == sorted(f"gallery/{folder_of}/{kind}/00{number}.jpg" for kind in ("full", "thumb") for number in (1, 2, 3)),
                            "the bucket should hold the two copies of each of the three photos, and nothing else")
                    for number, file in ((1, files[1]), (2, files[0]), (3, files[2])):     # in the order of their names: game-0002.jpg, IMG_0001.JPG, poster.png
                        status, kind, full = store_object(f"gallery/{folder_of}/full/00{number}.jpg")
                        small_status, small_kind, small = store_object(f"gallery/{folder_of}/thumb/00{number}.jpg")
                        r.check(status == 200 and small_status == 200 and kind == "image/jpeg" and small_kind == "image/jpeg", f"imported photo {number}: both copies should be kept as image/jpeg")
                        form, size, _ = jpeg_facts(full)
                        small_form, small_size, pixels = jpeg_facts(small)
                        white, colour = pixels.getpixel(file["white"]), pixels.getpixel(file["colour"])
                        same = file["kept"] is not None and full == file["kept"]
                        r.note(f"imported photo {number} ({file['name']}): full-size copy {len(full):,} bytes, {form} {size[0]}x{size[1]}"
                               + (", byte for byte the file's own picture" if same else "")
                               + f"; small copy {len(small):,} bytes, {small_form} {small_size[0]}x{small_size[1]}, its corner {white}, across from it {colour}")
                        if file["kept"] is not None:
                            r.check(same, f"imported photo {number}: the full-size copy should be the file's own picture data, byte for byte")
                        else:
                            r.check(form == "JPEG" and size == file["shown"], f"imported photo {number}: a PNG should be kept as a JPEG of the same size")
                        r.check(b"INVENTED" not in full and b"INVENTED" not in small, f"imported photo {number}: the camera's notes and the appended clip should not reach the bucket")
                        r.check(small_form == "JPEG" and small_size == file["small"] and b"Exif" not in small, f"imported photo {number}: the small copy should be a JPEG of {file['small']}")
                        r.check(min(white) > 215 and min(colour) < 200, f"imported photo {number}: the small copy should be the right way up")
                    by_browser, by_importer = store_object(f"gallery/{slug}/full/001.jpg")[2], store_object(f"gallery/{folder_of}/full/002.jpg")[2]
                    r.note(f"{files[0]['name']} as the photographer's browser put it ({len(by_browser):,} bytes) and as the importer put it ({len(by_importer):,} bytes): "
                           + ("the same bytes" if by_browser == by_importer else "DIFFERENT"))
                    r.check(by_browser == by_importer, "the importer should keep exactly the bytes the browser keeps of the same file")
                    status, listed = ask("list_gallery_photos", {"p_album": second})
                    status_first, first = ask("list_gallery_photos", {"p_album": uploaded["id"]})
                    r.note(f"the second album: {len(listed['photos'])} photos, all the photographer's own: {all(photo['mine'] for photo in listed['photos'])}; "
                           f"who they are by: {listed['album'].get('credit')}")
                    r.check(status == 200 and [photo["number"] for photo in listed["photos"]] == [1, 2, 3] and all(photo["mine"] for photo in listed["photos"]),
                            "the imported photos should be the photographer's own, numbered 1 to 3")
                    r.check(listed["album"].get("credit") and listed["album"].get("credit") == first["album"].get("credit"),
                            "the imported photos should be credited as the photos the photographer uploaded are")
                    # The folder gains a photo and is imported again: only the new photo is added.
                    entries.append({"id": "E2EFILE_a_later_00001", "name": "IMG_0003.jpg", "mimeType": "image/jpeg", "bytes": files[1]["bytes"]})
                    status, answer = ask("request_gallery_import", {"p_album": second, "p_folder": folder, "p_resource_key": None})
                    before = len(DRIVE_LOG)
                    code, said = importer()
                    one = imports(second)["imports"][0]
                    r.note("the folder gains IMG_0003.jpg and is imported again: " + line(one)
                           + "; read from Drive this time: " + ", ".join(which.replace("E2EFILE_a_", "") for what, which, _ in DRIVE_LOG[before:] if what == "bytes"))
                    r.check(status == 200 and code == 0 and (one["status"], one["found"], one["already"], one["added"], one["skipped"]) == ("done", 7, 3, 1, 3),
                            "imported again, the folder should add its one new photo and nothing twice")
                    names = store_names(f"gallery/{folder_of}/")
                    r.check(len(names) == 8 and store_object(f"gallery/{folder_of}/full/004.jpg")[2] == files[1]["kept"], "the new photo should be photo 4, and the bucket should hold eight objects")
                    # A folder that cannot be read without signing in.
                    status, answer = ask("request_gallery_import", {"p_album": second, "p_folder": unshared, "p_resource_key": None})
                    code, said = importer()
                    one = imports(second)["imports"][0]
                    r.note("a folder that is not shared with everyone: " + line(one))
                    r.check(status == 200 and code == 0 and (one["status"], one["problem"], one["added"]) == ("failed", "folder_not_shared", 0),
                            "an import of a folder that is not shared should fail and say why")
                    r.check(len(store_names(f"gallery/{folder_of}/")) == 8, "a failed import should leave the album as it was")
                    code, said = importer("--waiting")
                    r.check(said == "waiting=false", "nothing should wait any more")
                    quiet_output()
                    tidy(second, folder_of)
                r.step("The importer: a shared Drive folder's photos are put into an album as the browser puts them; importing again adds only what is new; a folder that is not shared fails with the reason",
                       None, folder_imported)

                if FEATURES["importer_waits"]:
                    def drive_turns_away():
                        k = import_kit()
                        files = k["files"]
                        folder = "E2EFOLDER_invented_0009"
                        photo = lambda number: {"id": f"E2EFILE_w_photo_{number:05d}", "name": f"IMG_{number:04d}.jpg", "mimeType": "image/jpeg", "bytes": files[number % 2]["bytes"]}
                        DRIVE_FOLDERS[folder] = [photo(number) for number in range(1, 7)]
                        second, folder_of = second_album("Invented wait")
                        token_set()
                        order = lambda: c.sql("select coalesce(string_agg(right(f.file_id, 1), '' order by f.number), 'none') from public.gallery_import_files f"
                                              f" where f.album_id = '{second}'")
                        stands = lambda: c.sql("select status || ', found ' || coalesce(found::text, '?') || ', already ' || already || ', added ' || added || ', skipped ' || skipped"
                                               f" || coalesce(', problem ' || problem, '') from public.gallery_imports where album_id = '{second}' order by created_at desc limit 1")
                        waits = ("--pauses", "0.2,0.2,0.2")
                        want = {"p_album": second, "p_folder": folder, "p_resource_key": None}
                        # 1. The second file is refused twice before it is handed over. After four files Drive turns the machine away, as it does.
                        ask("request_gallery_import", want)
                        DRIVE_BUSY["E2EFILE_w_photo_00002"] = [429, 503]
                        DRIVE_CLOSED.update(after=4, status=403, handed=0)
                        before = len(DRIVE_LOG)
                        code, said = importer(*waits)
                        asked = [(which[-1], status) for what, which, status in DRIVE_LOG[before:] if what.startswith("bytes")]
                        r.note("Drive refuses the second file twice, and after four files turns the machine away (HTTP 403 and a page for people). The importer's output: "
                               + said.replace("\n", " / "))
                        r.note("what it asked of Drive, file by file: " + ", ".join(f"{which}:{status}" for which, status in asked) + "; in the database: " + stands()
                               + "; the photos' files in the order of their numbers: " + order())
                        r.check(code == 0 and asked == [("1", 200), ("2", 429), ("2", 503), ("2", 200), ("3", 200), ("4", 200)] + [("5", 403)] * 4,
                                "the second file should be asked for three times, the fifth four times, and no other file after it")
                        r.check(stands() == "running, found 6, already 0, added 4, skipped 0" and order() == "1234",
                                "four photos should be added in the order of their names, none passed over, and the import left at work")
                        r.check("import: Drive is closed to this run for now (HTTP 403); a later run goes on" in said and "passed over" not in said and "takes no further import" in said,
                                "the importer should say that Drive is closed to this run, and take no further import")
                        code, waiting = importer("--waiting")
                        r.check(waiting == "waiting=false", "an import that was heard of a moment ago should not be taken by another run")
                        # 2. Ten minutes later, as the database sees it, another run takes the import up, and Drive is open to it.
                        c.sql(f"update public.gallery_imports set seen_at = now() - interval '11 minutes' where album_id = '{second}' and status = 'running'")
                        DRIVE_CLOSED.update(after=None, handed=0)
                        before = len(DRIVE_LOG)
                        code, said = importer(*waits)
                        read = [which[-1] for what, which, status in DRIVE_LOG[before:] if what == "bytes"]
                        r.note("eleven minutes later, as the database sees it, a run takes the import up: " + said.replace("\n", " / "))
                        r.note("it read files " + ", ".join(read) + "; in the database: " + stands() + "; the photos' files in the order of their numbers: " + order())
                        r.check(code == 0 and read == ["5", "6"] and stands() == "done, found 6, already 0, added 6, skipped 0" and order() == "123456",
                                "the later run should read the two files that were left, and the album should hold the six photos in the order of their names")
                        r.check(len(store_names(f"gallery/{folder_of}/")) == 12 and store_object(f"gallery/{folder_of}/full/005.jpg")[2] == files[1]["kept"]
                                and store_object(f"gallery/{folder_of}/full/006.jpg")[2] == files[0]["kept"],
                                "the bucket should hold the six photos' twelve objects, the fifth and the sixth being the folder's fifth and sixth files")
                        # 3. A run that Drive hands nothing: the import fails and says why. Asked for again, it goes on.
                        DRIVE_FOLDERS[folder].append(photo(7))
                        ask("request_gallery_import", want)
                        DRIVE_CLOSED.update(after=0, status=403, handed=0)
                        code, said = importer(*waits)
                        r.note("the folder gains a file, and Drive turns the next run away from its first file: " + said.replace("\n", " / ") + "; in the database: " + stands())
                        r.check(code == 0 and stands() == "failed, found 7, already 6, added 0, skipped 0, problem drive_unreachable" and len(store_names(f"gallery/{folder_of}/")) == 12,
                                "an import that Drive hands nothing should fail with the reason, and leave the album as it was")
                        DRIVE_CLOSED.update(after=None, handed=0)
                        ask("request_gallery_import", want)
                        code, said = importer(*waits)
                        r.note("asked for again, with Drive open: " + stands() + "; the photos' files in the order of their numbers: " + order())
                        r.check(code == 0 and stands() == "done, found 7, already 6, added 1, skipped 0" and order() == "1234567",
                                "asked for again, the import should add the one file that was left")
                        quiet_output()
                        tidy(second, folder_of)
                    r.step("The importer and a Drive that turns it away: a file that is refused at first keeps its place; when Drive closes, the import is left and a later run goes on "
                           "in order; a run that is handed nothing fails with the reason", None, drive_turns_away)

                if FEATURES["importer_signs_in"]:
                    def signs_in():
                        k = import_kit()
                        files = k["files"]
                        folder = "E2EFOLDER_invented_0011"
                        photo = lambda number: {"id": f"E2EFILE_s_photo_{number:05d}", "name": f"IMG_{number:04d}.jpg", "mimeType": "image/jpeg", "bytes": files[number % 2]["bytes"]}
                        DRIVE_FOLDERS[folder] = [photo(number) for number in range(1, 4)]
                        second, folder_of = second_album("Invented sign-in")
                        token_set()
                        account = invented_account()
                        want = {"p_album": second, "p_folder": folder, "p_resource_key": None}
                        stands = lambda: c.sql("select status || ', found ' || coalesce(found::text, '?') || ', already ' || already || ', added ' || added || ', skipped ' || skipped"
                                               f" || coalesce(', problem ' || problem, '') from public.gallery_imports where album_id = '{second}' order by created_at desc limit 1")

                        def run(label):
                            ask("request_gallery_import", want)
                            came, signed, logged = len(DRIVE_AUTH), DRIVE_SIGN_IN["asked"], len(DRIVE_LOG)
                            code, said = importer(account=account)
                            how = DRIVE_AUTH[came:]
                            refused = [what for what, _, status in DRIVE_LOG[logged:] if status == 401]
                            r.note(f"{label}: asked to sign in {DRIVE_SIGN_IN['asked'] - signed} time(s); {len(how)} requests to Drive, {how.count('token')} with the token, {how.count('key')} with the key"
                                   + (f"; refused once: {', '.join(refused)}" if refused else "") + "; in the database: " + stands())
                            return code, said, how, DRIVE_SIGN_IN["asked"] - signed, refused

                        # 1. Signed in: one statement, signed with the account's key; every request to Drive carries the token, none the key.
                        code, said, how, signed, refused = run("with a service account")
                        r.note("the importer's output: " + said.replace("\n", " / "))
                        r.check(code == 0 and signed == 1 and how and set(how) == {"token"} and not refused and not DRIVE_SIGN_IN["problems"],
                                "the importer should sign in once, with a statement the stand-in takes, and send every request with the token: " + ", ".join(DRIVE_SIGN_IN["problems"]))
                        r.check("import_gallery_photos: signed in to Drive as the service account" in said and stands() == "done, found 3, already 0, added 3, skipped 0",
                                "signed in, the three photos should be imported, and the importer should say that it signed in")
                        # 2. Drive does not take the token once: the importer signs in again, and goes on.
                        DRIVE_FOLDERS[folder].append(photo(4))
                        DRIVE_SIGN_IN["reject_next"] = True
                        code, said, how, signed, refused = run("Drive does not take the token at the first request")
                        r.check(code == 0 and signed == 2 and refused == ["a token that is not taken"] and set(how) == {"token"} and stands() == "done, found 4, already 3, added 1, skipped 0",
                                "a token that is not taken should be asked for anew, once, and the import should go on signed in")
                        # 3. Signing in is refused: the key is used, and the importer says so.
                        DRIVE_FOLDERS[folder].append(photo(5))
                        DRIVE_SIGN_IN["refuse"] = True
                        code, said, how, signed, refused = run("signing in is refused")
                        DRIVE_SIGN_IN["refuse"] = False
                        r.note("the importer's output: " + said.replace("\n", " / "))
                        r.check(code == 0 and set(how) == {"key"} and stands() == "done, found 5, already 4, added 1, skipped 0",
                                "when signing in fails the folder should be read with the key, and the import should be done")
                        r.check("import_gallery_photos: signing in to Drive failed (invalid_grant); it is read with the key" in said
                                and f"import_gallery_photos: {len(how)} request(s) to Drive went with the key, because signing in failed (invalid_grant)" in said,
                                "the importer should say that signing in failed, why, and how many requests went with the key")
                        printed = "\n".join(k["outputs"])
                        told = [word for word in ("ya29", "calblue-e2e", "invented-project", "PRIVATE KEY", "MII", "eyJ") if word in printed]
                        r.note("of the account, its key or a token in the importer's output: " + (", ".join(told) or "nothing"))
                        r.check(not told, "the importer's output should hold nothing of the service account, its key or a token")
                        r.check(len(store_names(f"gallery/{folder_of}/")) == 10, "the bucket should hold the five photos' ten objects")
                        quiet_output()
                        tidy(second, folder_of)
                    r.step("The importer signs in to Drive: with a service account every request carries its token and none the key; a token that is not taken is asked for anew; "
                           "when signing in fails the key is used, and the importer says so", None, signs_in)

                if FEATURES["import_trigger"]:
                    def database_starts_the_importer():
                        k = import_kit()
                        files = k["files"]
                        listening = github_stand_in()
                        host, tried = trigger_reach(c)
                        r.note(f"a stand-in for GitHub's address that starts a workflow listens on port 9003 ({', '.join(listening)}); from its container the database reaches it at "
                               f"{host or 'NO ADDRESS'} (tried: {tried})")
                        r.check(bool(host), "the database should reach the stand-in on the runner")
                        if not host:
                            return
                        path = "/repos/invented/invented/actions/workflows/import-gallery-photos.yml/dispatches"
                        token = GITHUB_MODE["token"]
                        folder = "E2EFOLDER_invented_0013"
                        photo = lambda number: {"id": f"E2EFILE_t_photo_{number:05d}", "name": f"IMG_{number:04d}.jpg", "mimeType": "image/jpeg", "bytes": files[number % 2]["bytes"]}
                        DRIVE_FOLDERS[folder] = [photo(1), photo(2)]
                        second, folder_of = second_album("Invented start")
                        token_set()
                        want = {"p_album": second, "p_folder": folder, "p_resource_key": None}
                        row = lambda: c.sql("select coalesce((select case when t.asked_at is null then 'never asked' else 'asked, answered ' || t.answered end"
                                            " from public.gallery_import_trigger t), 'no address')")
                        stands = lambda: c.sql("select status || ', found ' || coalesce(found::text, '?') || ', already ' || already || ', added ' || added || ', skipped ' || skipped"
                                               f" from public.gallery_imports where album_id = '{second}' order by created_at desc limit 1")
                        kept = lambda status, answer: status == 200 and isinstance(answer, dict) and answer["imports"][0]["status"] == "queued" and answer["imports"][0]["mine"] is True

                        # 1. Neither an address nor a token: asking is as it was, and nothing is sent.
                        before = len(GITHUB_STARTS)
                        status, answer = ask("request_gallery_import", want)
                        r.note(f"with no address and no token set, asking for an import: HTTP {status}; the import is kept and waits: {kept(status, answer)}; "
                               f"requests that reached the stand-in: {len(GITHUB_STARTS) - before}; the database says: {row()}")
                        r.check(kept(status, answer) and len(GITHUB_STARTS) == before and row() == "no address", "without an address asking should be as it was, and send nothing")
                        ask("stop_gallery_import", {"p_import": answer["imports"][0]["id"]})

                        # 2. The owner sets the token and the address. No API role starts the importer, and a request that is refused sends nothing.
                        c.sql(f"select vault.create_secret('{token}', 'calblue_gallery_import_trigger_token') is not null; "
                              f"insert into public.gallery_import_trigger (url) values ('http://{host}:9003{path}')")
                        direct = [ask("gallery_import_start", {})[0], fetch(k["api"] + "gallery_import_start", "POST", {}, headers)[0]]
                        refused = [ask("request_gallery_import", {**want, "p_folder": "short"})[0],
                                   ask("request_gallery_import", {**want, "p_folder": f"https://drive.google.com/drive/folders/{folder}"})[0],
                                   ask("request_gallery_import", {**want, "p_album": "00000000-0000-4000-8000-000000000001"})[0],
                                   fetch(k["api"] + "request_gallery_import", "POST", want, headers)[0]]
                        r.note(f"the helper that starts the importer, called through the API by the photographer and by a visitor: HTTP {direct[0]} and {direct[1]}; "
                               f"asking with a folder that is no id, with a link, for an album that is not there, and as a visitor: HTTP {', '.join(map(str, refused))}; "
                               f"requests that reached the stand-in: {len(GITHUB_STARTS) - before}; the database says: {row()}")
                        r.check(all(status in (401, 403, 404) for status in direct), "no API role should start the importer")
                        r.check(all(status >= 400 for status in refused) and len(GITHUB_STARTS) == before and row() == "never asked",
                                "a request that is refused should send nothing")

                        # 3. An import is asked for: one request goes out, as GitHub takes it.
                        began = time.time()
                        status, answer = ask("request_gallery_import", want)
                        took = time.time() - began
                        sent = GITHUB_STARTS[before:]
                        one = sent[0] if sent else {}
                        r.note(f"asking for an import: HTTP {status} in {took:.1f} s; the import is kept and waits: {kept(status, answer)}; the stand-in was asked {len(sent)} time(s): "
                               f"POST {one.get('path')} | Authorization: {'Bearer, and the token the owner set' if one.get('authorization') == 'Bearer ' + token else 'NOT THE TOKEN'}"
                               f" | Accept: {one.get('accept')} | X-GitHub-Api-Version: {one.get('version')} | User-Agent: {one.get('agent')} | Content-Type: {one.get('type')}"
                               f" | body: {json.dumps(one.get('body'))}; the database says: {row()}")
                        r.check(kept(status, answer) and len(sent) == 1, "asking for an import should send one request")
                        r.check(one.get("path") == path and one.get("authorization") == "Bearer " + token and one.get("accept") == "application/vnd.github+json"
                                and one.get("version") == "2022-11-28" and one.get("agent") == "calblue-gallery-import" and (one.get("type") or "").startswith("application/json")
                                and one.get("body") == {"ref": "main"}, "the request should be the one GitHub takes: the token in its header, and the branch as its body")
                        r.check(row() == "asked, answered 204", "the database should write down that the importer was started")
                        r.check(token not in json.dumps(answer) and host not in json.dumps(answer) and "9003" not in json.dumps(answer),
                                "the answer to the photographer should hold nothing of the token or the address")
                        # What GitHub does then: it runs the workflow. Here the importer is run as that workflow runs it.
                        code, said = importer()
                        r.note("the importer, run as the workflow that was started runs it: " + stands() + "; the bucket holds " + str(len(store_names(f"gallery/{folder_of}/"))) + " objects of the album")
                        r.check(code == 0 and stands() == "done, found 2, already 0, added 2, skipped 0" and len(store_names(f"gallery/{folder_of}/")) == 4,
                                "the import that was asked for should be done by the importer")

                        # 4. GitHub refuses the token, GitHub fails, GitHub does not answer: the import is kept each time, and the answer is written down.
                        for label, change, expected, least, most in (("GitHub refuses the token", {"token": "another-invented-token"}, "asked, answered 401", 0, 3),
                                                                     ("GitHub answers 500", {"answer": 500}, "asked, answered 500", 0, 3),
                                                                     ("GitHub does not answer for six seconds", {"wait": 6.0}, "asked, answered 0", 3.5, 7)):
                            DRIVE_FOLDERS[folder].append(photo(len(DRIVE_FOLDERS[folder]) + 1))
                            c.sql("update public.gallery_import_trigger set asked_at = null, answered = null")
                            usual = dict(GITHUB_MODE)
                            GITHUB_MODE.update(change)
                            asked = len(GITHUB_STARTS)
                            began = time.time()
                            status, answer = ask("request_gallery_import", want)
                            took = time.time() - began
                            GITHUB_MODE.update(usual)
                            r.note(f"{label}: asking answered HTTP {status} in {took:.1f} s; the import is kept and waits: {kept(status, answer)}; requests that reached the stand-in: "
                                   f"{len(GITHUB_STARTS) - asked}; the database says: {row()}")
                            r.check(kept(status, answer) and row() == expected and len(GITHUB_STARTS) == asked + 1 and least <= took < most,
                                    f"{label}: the import should be kept, the answer written down, and asking should take between {least} and {most} seconds")
                            if kept(status, answer):
                                ask("stop_gallery_import", {"p_import": answer["imports"][0]["id"]})
                        time.sleep(2.5)     # the stand-in's last answer, which nobody waits for

                        # 5. What a signed-in account can see of all this through GraphQL: nothing.
                        status, text = fetch(c.facts["api"] + "/graphql/v1", "POST", {"query": "{ __schema { queryType { fields { name } } mutationType { fields { name } } } }"}, k["mine"])
                        names = sorted(set(re.findall(r'"name"\s*:\s*"([^"]+)"', text))) if status == 200 else []
                        about = [name for name in names if re.search(r"http|importstart|importtrigger|curl", name, re.I)]
                        r.note(f"GraphQL, asked by the photographer for every query and mutation it offers: HTTP {status}, {len(names)} names; about requests, the importer's start or its address: "
                               + (", ".join(about) or "none"))
                        r.check(status != 200 or not about, "GraphQL should offer nothing that sends a request, starts the importer or reads its address")

                        # The owner takes the address and the token away again.
                        c.sql("delete from public.gallery_import_trigger; delete from vault.secrets where name = 'calblue_gallery_import_trigger_token'")
                        left = c.sql("select (select count(*) from public.gallery_import_trigger) || ' address, ' || (select count(*) from vault.secrets where name = 'calblue_gallery_import_trigger_token') || ' token'")
                        r.check(left == "0 address, 0 token", "the address and the token should be gone again")
                        quiet_output()
                        tidy(second, folder_of)
                    r.step("The database starts the importer: asking for an import sends GitHub one request, with the token in its header; a request that is refused sends nothing; "
                           "when GitHub refuses, fails or does not answer, the import is kept all the same", None, database_starts_the_importer)

                if FEATURES["site_build_trigger"]:
                    def database_starts_the_site_build():
                        k = import_kit()
                        listening = github_stand_in()
                        host, tried = trigger_reach(c)
                        r.note(f"a stand-in for GitHub's address that starts a workflow listens on port 9003 ({', '.join(listening)}); from its container the database reaches it at "
                               f"{host or 'NO ADDRESS'} (tried: {tried})")
                        r.check(bool(host), "the database should reach the stand-in on the runner")
                        if not host:
                            return
                        path = "/repos/invented/invented/actions/workflows/deploy.yml/dispatches"
                        token = GITHUB_MODE["token"]
                        row = lambda: c.sql("select coalesce((select case when t.asked_at is null then 'never asked' else 'asked, answered ' || t.answered end"
                                            " from public.gallery_site_build t), 'no address')")
                        forget = lambda: c.sql("update public.gallery_site_build set asked_at = null, answered = null")
                        earlier = lambda seconds: c.sql(f"update public.gallery_site_build set asked_at = now() - interval '{seconds} seconds'")
                        second, folder_of = second_album("Invented build")
                        # Two photos arrive, written by the test as an upload leaves them: an album is published with a photo in it.
                        c.sql("insert into public.gallery_photos (album_id, number, status, uploaded_by) select a.id, n, 'ready', a.created_by"
                              f" from public.gallery_albums a, generate_series(1, 2) n where a.id = '{second}'")
                        stamp = lambda: c.sql(f"select updated_at from public.gallery_albums where id = '{second}'")
                        publish = lambda published: ask("set_gallery_album_published", {"p_album": second, "p_expected_updated_at": stamp(), "p_published": published})
                        change = lambda **details: ask("save_gallery_album", {"p_album": second, "p_expected_updated_at": stamp(),
                                                                              "p_details": {"title": "Invented build", "played_on": str(day), **details}})
                        stands = lambda status, answer, **facts: status == 200 and isinstance(answer, dict) and all(answer.get(name) == value for name, value in facts.items())

                        # 1. No address: the album is published as before, and nothing is sent.
                        before = len(GITHUB_STARTS)
                        status, answer = publish(True)
                        r.note(f"with no address set, publishing the album: HTTP {status}; published: {stands(status, answer, published=True)}; "
                               f"requests that reached the stand-in: {len(GITHUB_STARTS) - before}; the database says: {row()}")
                        r.check(stands(status, answer, published=True) and len(GITHUB_STARTS) == before and row() == "no address", "without an address publishing should be as it was, and send nothing")

                        # 2. The owner sets the token and the address. No API role starts the build.
                        c.sql(f"select vault.create_secret('{token}', 'calblue_gallery_import_trigger_token') is not null; "
                              f"insert into public.gallery_site_build (url) values ('http://{host}:9003{path}')")
                        direct = [ask("gallery_site_build_start", {})[0], fetch(k["api"] + "gallery_site_build_start", "POST", {}, headers)[0],
                                  ask("gallery_album_site_build", {})[0], fetch(k["api"] + "gallery_album_site_build", "POST", {}, headers)[0]]
                        r.note("the function that starts the build and the one the triggers run, called through the API by the photographer and by a visitor: HTTP "
                               + ", ".join(map(str, direct)) + f"; requests that reached the stand-in: {len(GITHUB_STARTS) - before}; the database says: {row()}")
                        r.check(all(code in (401, 403, 404) for code in direct) and len(GITHUB_STARTS) == before and row() == "never asked", "no API role should start the build")

                        # 3. The published album's credit changes: one request goes out, as GitHub takes it.
                        began = time.time()
                        status, answer = change(credit="Invented Studio")
                        took = time.time() - began
                        sent = GITHUB_STARTS[before:]
                        one = sent[0] if sent else {}
                        r.note(f"the published album's credit is changed: HTTP {status} in {took:.1f} s; the change stands: {stands(status, answer, credit_written='Invented Studio')}; "
                               f"the stand-in was asked {len(sent)} time(s): "
                               f"POST {one.get('path')} | Authorization: {'Bearer, and the token the owner set' if one.get('authorization') == 'Bearer ' + token else 'NOT THE TOKEN'}"
                               f" | Accept: {one.get('accept')} | X-GitHub-Api-Version: {one.get('version')} | User-Agent: {one.get('agent')} | Content-Type: {one.get('type')}"
                               f" | body: {json.dumps(one.get('body'))}; the database says: {row()}")
                        r.check(stands(status, answer, credit_written="Invented Studio") and len(sent) == 1, "a published album's change should send one request")
                        r.check(one.get("path") == path and one.get("authorization") == "Bearer " + token and one.get("accept") == "application/vnd.github+json"
                                and one.get("version") == "2022-11-28" and one.get("agent") == "calblue-gallery-site-build" and (one.get("type") or "").startswith("application/json")
                                and one.get("body") == {"ref": "main"}, "the request should be the one GitHub takes: the token in its header, and the branch as its body")
                        r.check(row() == "asked, answered 204", "the database should write down that the build was started")
                        r.check(token not in json.dumps(answer) and host not in json.dumps(answer) and "9003" not in json.dumps(answer),
                                "the answer to the photographer should hold nothing of the token or the address")

                        # 4. Within the minute a change asks for no other build; after it, it does. A save that changes nothing asks nothing.
                        asked = len(GITHUB_STARTS)
                        status, answer = change(credit="Invented Studio", cover=2)
                        soon = len(GITHUB_STARTS) - asked
                        earlier(61)
                        status_late, answer_late = change(credit="Invented Studio", cover=2, competition="Invented Cup")
                        late = len(GITHUB_STARTS) - asked - soon
                        earlier(61)
                        status_same, answer_same = change(credit="Invented Studio", cover=2, competition="Invented Cup")
                        same = len(GITHUB_STARTS) - asked - soon - late
                        r.note(f"the cover is changed seconds after the build was started: HTTP {status}, the change stands: {stands(status, answer, cover=2)}, requests: {soon}; "
                               f"the competition is changed when the build was started 61 seconds ago: HTTP {status_late}, requests: {late}; "
                               f"the album is saved as it is: HTTP {status_same}, requests: {same}; the database says: {row()}")
                        r.check(stands(status, answer, cover=2) and soon == 0, "within a minute of a build that was started, a change should stand and ask for no other")
                        r.check(stands(status_late, answer_late, competition="Invented Cup") and late == 1, "after a minute a change should ask for the build again")
                        r.check(stands(status_same, answer_same, competition="Invented Cup") and same == 0, "a save that changes nothing should ask nothing")

                        # 5. While another change is asking (here: another connection holds the row for three seconds), a change stands at once and asks nothing.
                        earlier(61)
                        asked = len(GITHUB_STARTS)
                        holder = threading.Thread(target=lambda: c.sql("begin; select 1 from public.gallery_site_build for update; select pg_sleep(3); commit;"), daemon=True)
                        holder.start()
                        time.sleep(0.8)
                        began = time.time()
                        status, answer = change(credit="Other Studio", cover=2, competition="Invented Cup")
                        took = time.time() - began
                        during = len(GITHUB_STARTS) - asked
                        holder.join(15)
                        r.note(f"while another connection holds the build's row, the credit is changed: HTTP {status} in {took:.1f} s; the change stands: "
                               f"{stands(status, answer, credit_written='Other Studio')}; requests: {during}")
                        r.check(stands(status, answer, credit_written="Other Studio") and during == 0 and took < 2.5,
                                "while another change is asking, a change should stand at once and ask nothing")

                        # 6. GitHub refuses the token, fails, does not answer: the change stands each time, the answer is written down, and the next change asks again at once.
                        for label, mode, expected, least, most in (("GitHub refuses the token", {"token": "another-invented-token"}, "asked, answered 401", 0, 3),
                                                                   ("GitHub answers 500", {"answer": 500}, "asked, answered 500", 0, 3),
                                                                   ("GitHub does not answer for six seconds", {"wait": 6.0}, "asked, answered 0", 3.5, 7)):
                            forget()
                            usual = dict(GITHUB_MODE)
                            GITHUB_MODE.update(mode)
                            asked = len(GITHUB_STARTS)
                            began = time.time()
                            status, answer = change(credit=label, cover=2, competition="Invented Cup")
                            took = time.time() - began
                            said = row()
                            GITHUB_MODE.update(usual)
                            status_next, answer_next = change(credit=label + ", again", cover=2, competition="Invented Cup")
                            r.note(f"{label}: the change answered HTTP {status} in {took:.1f} s and stands: {stands(status, answer, credit_written=label)}; the database says: {said}; "
                                   f"the next change, seconds later: HTTP {status_next}, requests in all: {len(GITHUB_STARTS) - asked}; the database says: {row()}")
                            r.check(stands(status, answer, credit_written=label) and said == expected and least <= took < most,
                                    f"{label}: the change should stand, the answer be written down, and the change take between {least} and {most} seconds")
                            r.check(stands(status_next, answer_next) and len(GITHUB_STARTS) == asked + 2 and row() == "asked, answered 204",
                                    f"{label}: the next change should ask again at once")
                        time.sleep(2.5)     # the stand-in's last answer, which nobody waits for

                        # 7. Taken down: one request. A draft's change: none.
                        earlier(61)
                        asked = len(GITHUB_STARTS)
                        status, answer = publish(False)
                        down = len(GITHUB_STARTS) - asked
                        earlier(61)
                        status_draft, answer_draft = change(credit="A draft's credit")
                        draft = len(GITHUB_STARTS) - asked - down
                        r.note(f"the album is taken down: HTTP {status}, requests: {down}; then, as a draft, its credit is changed: HTTP {status_draft}, requests: {draft}")
                        r.check(stands(status, answer, published=False) and down == 1, "taking a published album down should ask for the build")
                        r.check(stands(status_draft, answer_draft, credit_written="A draft's credit") and draft == 0, "a draft's change should ask nothing")

                        # The owner takes the address and the token away again.
                        c.sql("delete from public.gallery_site_build; delete from vault.secrets where name = 'calblue_gallery_import_trigger_token'")
                        left = c.sql("select (select count(*) from public.gallery_site_build) || ' address, ' || (select count(*) from vault.secrets where name = 'calblue_gallery_import_trigger_token') || ' token'")
                        r.check(left == "0 address, 0 token", "the address and the token should be gone again")
                        tidy(second, folder_of)
                    r.step("The database starts the site's build: a published album's change sends GitHub one request, with the token in its header; within a minute, or while another "
                           "change is asking, none; when GitHub refuses, fails or does not answer, the change stands all the same", None, database_starts_the_site_build)

                if FEATURES["imports_page"]:
                    def folder_pasted():
                        k = import_kit()
                        files = k["files"]
                        folder, unshared = "E2EFOLDER_invented_0003", "E2EFOLDER_not_shared_04"
                        entries = drive_folder(folder, "b")
                        second, folder_of = second_album("Invented folder")
                        CARD_JS = ("const card = document.querySelector('[data-album-drive-state]'); return card ? card.dataset.albumDriveState + ': '"
                                   " + [...card.querySelectorAll('[data-album-drive-line]')].map((p) => p.textContent).join(' / ') : ''")
                        TILES_JS = "document.querySelectorAll('[data-album-photos] [data-photo]').length"
                        BUTTONS_JS = ("return [...document.querySelectorAll('[data-album-drive-state] button, [data-album-drive-form] button')]"
                                      ".map((b) => b.textContent.trim()).join(' | ')")

                        def card_when(state, photos, timeout, what):
                            return m.wait("const text = (() => {" + CARD_JS + "})(); return text.startsWith(arguments[0]) && " + TILES_JS + " === arguments[1] ? text : ''",
                                          timeout, what, args=(state + ":", photos))

                        def paste(link):
                            m.wait("return Boolean(document.querySelector('[data-album-drive-link]')) && !document.querySelector('[data-album-action=\"drive\"]').disabled", 20,
                                   "the field for a folder's link, with Import to press")
                            m.type("[data-album-drive-link]", link)

                        # Importing is not switched on yet: the album's page offers Add photos, and no field for a link.
                        m.get(APP + "?lang=en#/photos/" + second)
                        m.wait(ALBUM_READY_JS, 30, "the second album's page")
                        time.sleep(1)
                        r.note("before importing is switched on, the page offers a field for a link: " + str(m.exists("[data-album-drive-form]")))
                        r.check(not m.exists("[data-album-drive-form]"), "without the importer's token the page should offer no import")
                        token_set()
                        m.reload()
                        m.wait(ALBUM_READY_JS + " && Boolean(document.querySelector('[data-album-drive-form]'))", 30, "the album's page, with the field for a folder's link")
                        offered = m.js("return document.querySelector('[data-album-add]').innerText.replace(/\\s+/g, ' ').trim()")
                        r.note("with importing switched on, the page offers under Add photos: " + offered)
                        r.check("Or add photos from a Google Drive folder" in offered and "Anyone with the link" in offered and m.js(BUTTONS_JS) == "Import",
                                "the page should offer the field for a folder's link, with what to do in Drive first")
                        m.js("document.querySelector('[data-album-add]').scrollIntoView({ block: 'start', behavior: 'instant' })")
                        scroll_settled(m)
                        m.shot(r.out / "album-import-form.png")
                        # A link to one file is refused at the field.
                        paste("https://drive.google.com/file/d/E2EFILE_b_upright_001_invented_0000/view?usp=sharing")
                        m.click('[data-album-action="drive"]')
                        wrong = m.wait("return document.querySelector('[data-album-drive-error]')?.textContent || ''", 10, "what is wrong with the link")
                        r.note("a link to one file is pasted: the field says “" + wrong + "”; in the database: " + c.sql("select count(*) from public.gallery_imports") + " imports")
                        r.check(wrong == "That is a link to one file. Paste the link of the folder that holds the photos." and c.sql("select count(*) from public.gallery_imports") == "0",
                                "a link to one file should be refused at the field, and nothing asked of the database")
                        # The folder's link, as Drive's Share gives it.
                        paste(f"https://drive.google.com/drive/folders/{folder}?usp=sharing")
                        fine, said = act(c, m, lambda: m.click('[data-album-action="drive"]'))
                        r.check(fine and said == "The import was asked for. The photos arrive in the background.", "the page did not confirm that the import was asked for: " + str(said))
                        card = m.wait("return (() => {" + CARD_JS + "})()", 10, "how the import stands")
                        held = c.sql(f"select folder || ' | ' || coalesce(resource_key, 'no key') || ' | ' || status from public.gallery_imports where album_id = '{second}'")
                        r.note("the page says of the import: " + card + "; its buttons: " + m.js(BUTTONS_JS) + "; in the database: " + held.replace(folder, "(the folder's id)"))
                        r.check(IMPORT_WAITS.startswith("Import from Google Drive: waiting to start.") and card == "queued: " + IMPORT_WAITS and m.js(BUTTONS_JS) == "Refresh | Stop the import",
                                "the page should say that the import waits, and offer Refresh and Stop")
                        r.check(held == f"{folder} | no key | queued" and not m.exists("[data-album-drive-form]"), "the database should hold the folder's id and nothing else of the link; the field should be away")
                        m.js("document.querySelector('[data-album-add]').scrollIntoView({ block: 'start', behavior: 'instant' })")
                        scroll_settled(m)
                        m.shot(r.out / "album-import-waiting.png")
                        # The importer runs. The page is left alone: it looks every fifteen seconds, and finds out by itself.
                        code, said = importer()
                        r.check(code == 0, "the importer should end without an error: " + said[-200:])
                        waited = time.time()
                        card = card_when("done", 3, 45, "the page to find out by itself that the import is done, and to show its three photos")
                        r.note(f"left alone, the page said after {time.time() - waited:.0f} s: " + card + "; photos on the page: " + str(m.js("return " + TILES_JS))
                               + "; " + m.js("return document.querySelector('[data-album-count]').textContent"))
                        r.check(card == "done: Import from Google Drive: done. Photos added: 3. / Not added: 3.", "the page should say what the import added and what it did not")
                        bar = m.js(BAR_JS)
                        r.note("and at the foot of the screen: " + bar[2:])
                        r.check(bar == "S:Import from Google Drive: done. Photos added: 3.", "the page should say at the foot of the screen that the import it watched has ended")
                        notes = m.js("return [...document.querySelectorAll('[data-album-drive-notes] li')].map((li) => [...li.children].map((x) => x.textContent).join(' — ')).join('; ')")
                        r.note("not added, as the page lists them: " + notes)
                        r.check(sorted(notes.split("; ")) == sorted(["clip.MOV — not a photo", files[3]["name"] + " — not a photo", "Raw — a folder: what is inside a folder is not imported"]),
                                "the page should name the clip, the text file and the folder inside, each with why")
                        r.check(m.js(BUTTONS_JS) == "Import" and m.js("return document.querySelector('[data-album-drive-link]').value") == "",
                                "with the import over, the field should be back, and empty")
                        credit = m.js("return (document.querySelector('[data-album-credit]')?.innerText || '').replace(/\\s+/g, ' ').trim()")
                        r.note("who the photos are by, on the page: " + credit)
                        r.check(credit == "Photos by Mason Member", "the imported photos should be credited to whoever pasted the link")
                        m.wait("return [...document.querySelectorAll('[data-album-photos] img')].every((i) => i.complete && i.naturalWidth > 0)", 30, "the three photos drawn from the bucket")
                        m.js("document.querySelector('[data-album-add]').scrollIntoView({ block: 'start', behavior: 'instant' })")
                        scroll_settled(m)
                        m.shot(r.out / "album-import-done.png")
                        # The same page in Chinese.
                        m.get(APP + "?lang=zh#/photos/" + second)
                        m.wait(ALBUM_READY_JS + " && Boolean(document.querySelector('[data-album-drive-state]'))", 30, "the album's page in Chinese")
                        text = m.js(ALBUM_JS)
                        r.note("the page in Chinese: " + text[:520])
                        left = re.findall(r"Import from|Or add photos|Anyone with the link|Not added|not a photo|a folder:|Import\b", text)
                        r.check(not left, "English is left on the Chinese page: " + ", ".join(left))
                        r.check("或者从 Google Drive 文件夹导入" in text and "从 Google Drive 导入：完成，已添加 3 张照片。" in text and "未添加：3 个文件。" in text and "不是照片" in text,
                                "the Chinese page should offer the import and say how it ended")
                        m.js("document.querySelector('[data-album-add]').scrollIntoView({ block: 'start', behavior: 'instant' })")
                        scroll_settled(m)
                        m.shot(r.out / "album-import-zh.png")
                        m.get(APP + "?lang=en#/photos/" + second)
                        m.wait(ALBUM_READY_JS + " && Boolean(document.querySelector('[data-album-drive-form]'))", 30, "the album's page in English again")
                        # The folder gains a photo and its link is pasted again: Refresh reads at once what the importer did.
                        entries.append({"id": "E2EFILE_b_later_00001", "name": "IMG_0003.jpg", "mimeType": "image/jpeg", "bytes": files[1]["bytes"]})
                        paste(f"https://drive.google.com/drive/u/0/folders/{folder}")
                        fine, said = act(c, m, lambda: m.click('[data-album-action="drive"]'))
                        code, _ = importer()
                        m.js("document.querySelector('[data-album-action=\"drive-refresh\"]')?.click()")
                        card = card_when("done", 4, 30, "the page to show the fourth photo after Refresh")
                        r.note("the folder gains a photo and its link is pasted again; after Refresh the page says: " + card)
                        r.check(fine and code == 0 and card == "done: Import from Google Drive: done. Photos added: 1. / Already in the album: 3. / Not added: 3.",
                                "pasted again, the folder should add its one new photo, and the page should say that three were there already")
                        # A folder that is not shared with everyone.
                        paste(f"https://drive.google.com/drive/folders/{unshared}?usp=drive_link")
                        fine, said = act(c, m, lambda: m.click('[data-album-action="drive"]'))
                        code, _ = importer()
                        m.js("document.querySelector('[data-album-action=\"drive-refresh\"]')?.click()")
                        card = card_when("failed", 4, 30, "the page to say that the import failed")
                        r.note("a folder that is not shared with everyone: " + card + "; at the foot of the screen, as a problem: " + str(m.js(BAR_JS).startswith("E:Import from Google Drive: the folder could not be opened.")))
                        r.check(fine and code == 0 and card == "failed: Import from Google Drive: the folder could not be opened. In Google Drive, share it with “Anyone with the link”, then import again.",
                                "the page should say that the folder could not be opened, and what to do in Drive")
                        m.js("document.querySelector('[data-album-add]').scrollIntoView({ block: 'start', behavior: 'instant' })")
                        scroll_settled(m)
                        m.shot(r.out / "album-import-failed.png")
                        # An import is stopped before the importer comes: the importer then finds nothing to do.
                        paste(f"https://drive.google.com/drive/folders/{folder}")
                        fine, said = act(c, m, lambda: m.click('[data-album-action="drive"]'))
                        fine, said = act(c, m, lambda: m.click('[data-album-action="drive-stop"]'))
                        card = m.wait("const text = (() => {" + CARD_JS + "})(); return text.startsWith('stopped:') ? text : ''", 15, "the page to say that the import was stopped")
                        code, waits = importer("--waiting")
                        r.note(f"an import is asked for and stopped at once: the page says “{said}”, and: " + card + "; the importer's question afterwards: " + waits)
                        r.check(fine and said == "The import was stopped." and card == "stopped: Import from Google Drive: stopped." and waits == "waiting=false",
                                "a stopped import should be said to be stopped, and the importer should find nothing waiting")
                        r.check(m.js("return " + TILES_JS) == 4 and len(store_names(f"gallery/{folder_of}/")) == 8, "the album should keep its four photos, and the bucket their eight objects")
                        quiet_output()
                        tidy(second, folder_of)
                        m.get(APP + "?lang=en#/photos")
                        m.wait("return document.querySelector(arguments[0] + ' [data-album-count]')?.textContent === '3 photos'", 30,
                               "the Photos page again, with the first album and its three photos", args=(own,))
                    r.step("The album's page: a Drive folder's link is pasted, the page says how the import stands and shows the photos it adds; pasted again; a folder that is not shared; and stopping",
                           m, folder_pasted, full=True)

                if FEATURES["imports_new_album"]:
                    def album_from_folder():
                        k = import_kit()
                        folder = "E2EFOLDER_invented_0005"
                        drive_folder(folder, "c")
                        token_set()
                        # The Photos page asks once whether photos can come from a folder: it is loaded anew now that they can.
                        m.get(APP + "?lang=en#/photos")
                        m.reload()
                        m.wait("return Boolean(document.querySelector('[data-album-action=\"new\"]')) && document.querySelector('[data-albums-body]')?.getAttribute('aria-busy') === 'false'", 30,
                               "the Photos page with its albums")
                        time.sleep(1)
                        m.click('[data-album-action="new"]')
                        m.wait("return Boolean(document.querySelector('[data-album-form=\"new\"] [name=\"drive\"]'))", 20, "the form of a new album, with the field for a Drive folder")
                        labels = m.js("return [...document.querySelectorAll('[data-album-form] label')].map((l) => l.textContent.trim()).join(' | ')")
                        r.note("the form of a new album has: " + labels)
                        r.check(labels.endswith("Photo credit (optional) | Google Drive folder (optional)"), "the form of a new album should end with the field for a Drive folder")
                        m.type('[data-album-form] [name="title"]', "Invented from a folder")
                        m.set_value('[data-album-form] [name="played_on"]', str(day))
                        m.type('[data-album-form] [name="drive"]', f"https://drive.google.com/drive/folders/{folder}?usp=sharing")
                        m.js("document.querySelector('[data-album-form]').scrollIntoView({ block: 'start', behavior: 'instant' })")
                        scroll_settled(m)
                        m.shot(r.out / "albums-form-drive.png")
                        m.click('[data-album-form] button[type="submit"]')
                        where = m.wait("return /^#\\/photos\\/[0-9a-f-]{36}$/.test(location.hash) && Boolean(document.querySelector('[data-album-drive-state]')) ? location.hash : ''", 30,
                                       "the new album's own page, saying how its photos are coming")
                        second = where.rsplit("/", 1)[1]
                        folder_of = c.sql(f"select slug from public.gallery_albums where id = '{second}'")
                        CARD_JS = ("const card = document.querySelector('[data-album-drive-state]'); return card ? card.dataset.albumDriveState + ': '"
                                   " + [...card.querySelectorAll('[data-album-drive-line]')].map((p) => p.textContent).join(' / ') : ''")
                        card = m.js("return (() => {" + CARD_JS + "})()")
                        title = m.js("return document.querySelector('[data-album-title]').textContent")
                        held = c.sql(f"select count(*) || ' import, ' || min(status) from public.gallery_imports where album_id = '{second}'")
                        r.note(f"Create album opens the page of “{title}” (folder {folder_of}), which says: {card}; in the database: {held}")
                        r.check(title == "Invented from a folder" and card == "queued: " + IMPORT_WAITS and held == "1 import, queued",
                                "creating an album with a folder's link should create it, ask for the folder's photos, and open the album's page")
                        code, _ = importer()
                        m.js("document.querySelector('[data-album-action=\"drive-refresh\"]')?.click()")
                        card = m.wait("const text = (() => {" + CARD_JS + "})(); return text.startsWith('done:') && document.querySelectorAll('[data-album-photos] [data-photo]').length === 3 ? text : ''",
                                      30, "the new album with its three photos")
                        r.note("the importer runs; after Refresh the page says: " + card + "; photos on the page: 3")
                        r.check(code == 0 and card == "done: Import from Google Drive: done. Photos added: 3. / Not added: 3.", "the new album should have the folder's three photos")
                        m.wait("return [...document.querySelectorAll('[data-album-photos] img')].every((i) => i.complete && i.naturalWidth > 0)", 30, "the three photos drawn from the bucket")
                        m.js("window.scrollTo({ top: 0, behavior: 'instant' })")
                        scroll_settled(m)
                        m.shot(r.out / "album-from-drive.png")
                        quiet_output()
                        tidy(second, folder_of)
                        m.get(APP + "?lang=en#/photos")
                        m.wait("return document.querySelector(arguments[0] + ' [data-album-count]')?.textContent === '3 photos'", 30,
                               "the Photos page again, with the first album and its three photos", args=(own,))
                    r.step("New album with a Drive folder's link: the album is created, its page opens and says the photos are coming, and the importer brings them",
                           m, album_from_folder, full=True)

            def album_in_chinese():
                m.get(APP + "?lang=zh#/photos/" + uploaded["id"])
                m.wait(ALBUM_READY_JS + " && document.querySelectorAll('[data-album-photos] [data-photo]').length === 3", 30, "the album's page in Chinese")
                text = m.js(ALBUM_JS)
                r.note("the page in Chinese: " + text[:420])
                left = re.findall(r"Add photos|Back to Photos|Draft|Published|\bphotos\b|Photos\b|JPEG or PNG, up|Only its photographer", text)
                r.check(not left, "English is left on the Chinese page: " + ", ".join(left))
                r.check("添加照片" in text and "返回照片" in text and "3 张照片" in text, "the Chinese page should offer 添加照片 and say 3 张照片")
                r.check(not removing or ("摄影：" in text and "封面" in text and "点一下照片可以选中" in text),
                        "the Chinese page should say who the photos are by, mark the cover and say how to select a photo")
                scroll_settled(m)
                m.shot(r.out / "album-zh.png")
                m.get(APP + "?lang=en#/photos")
                m.wait("return document.querySelector(arguments[0] + ' [data-album-count]')?.textContent === '3 photos'", 30,
                       "the Photos page in English again, the album with its three photos", args=(own,))
            r.step("The album's page in Chinese; then back to the Photos page, where the album has its three photos", m, album_in_chinese, full=True)

            if removing:
                PHOTOS_JS = ("return [...document.querySelectorAll('[data-album-photos] [data-photo]')].map((li) => li.dataset.photo"
                             " + (li.querySelector('[data-photo-cover]') ? ' cover' : '') + (li.dataset.photoPicked === 'yes' ? ' selected' : '')).join(', ')")
                OFFERED_JS = "return [...document.querySelectorAll('[data-album-selection] button')].map((b) => b.textContent.trim()).join(' | ')"
                credit_sql = ("select coalesce(public.gallery_album_credit(a.id), 'nobody') || ' | written: ' || coalesce(a.credit, 'nothing')"
                              " from public.gallery_albums a where a.slug = '" + slug + "'")
                cover_sql = "select coalesce(cover_number::text, 'not chosen') from public.gallery_albums where slug = '" + slug + "'"

                def cover_and_credit():
                    # Who the photos are by: whoever uploaded them, by the name they have on the club's lists.
                    said = m.text(own + " [data-album-credit]")
                    held = c.sql(credit_sql)
                    r.note("the album's card says: " + str(said) + "; in the database: " + held)
                    name = held.split(" | ")[0]
                    r.check(name not in ("", "nobody") and said == "Photos by " + name and held.endswith("| written: nothing"),
                            "the card should name whoever uploaded the photos, and no credit should be written")
                    clear_bar(c, m)
                    m.click(own + " [data-album-open]")
                    m.wait(ALBUM_READY_JS + " && document.querySelectorAll('[data-album-photos] [data-photo]').length === 3", 30, "the album's page with its three photos")
                    r.note("the album's page says: " + str(m.text("[data-album-credit]")) + "; its photos: " + m.js(PHOTOS_JS)
                           + "; and: " + str(m.text("[data-album-pick-note]")))
                    r.check(m.text("[data-album-credit]") == "Photos by " + name and m.js(PHOTOS_JS) == "1 cover, 2, 3",
                            "the album's page should name the uploader and mark the first photo as the cover")
                    m.click('[data-photo="3"] [data-album-action="pick"]')
                    m.wait("return document.querySelector('[data-album-selected]')?.textContent === 'Selected: 1'", 10, "one photo selected")
                    r.note("photo 3 is tapped: " + m.js(PHOTOS_JS) + "; offered: " + m.js(OFFERED_JS))
                    r.check(m.js(PHOTOS_JS) == "1 cover, 2, 3 selected" and m.js(OFFERED_JS) == "Use as cover | Remove | Clear selection",
                            "a photographer's own photo in their own album can be made the cover or removed")
                    scroll_settled(m)
                    m.shot(r.out / "album-selected.png")
                    fine, said = act(c, m, lambda: m.click('[data-album-action="cover"]'))
                    r.check(fine and said == "The cover was changed.", "the page did not confirm the new cover: " + str(said))
                    r.note("the photos now: " + m.js(PHOTOS_JS) + "; in the database: cover " + c.sql(cover_sql))
                    r.check(m.js(PHOTOS_JS) == "1, 2, 3 cover" and c.sql(cover_sql) == "3", "photo 3 should be the album's cover")
                    m.click("[data-album-back]")
                    drawn = m.wait("const i = document.querySelector(arguments[0] + ' img.app-albums-cover');"
                                   " return i && i.complete && i.naturalWidth > 0 && i.getAttribute('src').endsWith('/003.jpg') ? i.getAttribute('src') : ''", 30,
                                   "the album's new cover on the Photos page", args=(own,))
                    r.note("back on the Photos page the card's cover comes from " + drawn)
                    # The credit, written by hand: for photos somebody else took.
                    clear_bar(c, m)
                    m.click(own + ' [data-album-action="edit"]')
                    m.find('[data-album-form="edit"]')
                    field = m.js("return document.querySelector('#album-credit').value")
                    r.note("the form's credit field holds: “" + field + "”")
                    r.check(field == "", "a credit that comes from the uploaders should not be in the field")
                    m.type("#album-credit", "Invented Studio")
                    scroll_settled(m)
                    m.shot(r.out / "albums-credit-form.png")
                    fine, said = act(c, m, lambda: m.click('[data-album-form] button[type="submit"]'))
                    r.check(fine and said == "The album was saved.", "the page did not confirm the credit: " + str(said))
                    r.note("the card now says: " + str(m.text(own + " [data-album-credit]")) + "; in the database: " + c.sql(credit_sql))
                    r.check(m.text(own + " [data-album-credit]") == "Photos by Invented Studio" and c.sql(credit_sql) == "Invented Studio | written: Invented Studio",
                            "the written credit should be the album's credit")
                r.step("Who the photos are by: the uploader, until a credit is written. The photographer makes photo 3 the cover, and writes a credit", m, cover_and_credit, full=True)

        def album_published():
            if not uploading:
                # Where uploading through the page cannot be tried, the test writes what it would write: two photos that arrived.
                c.sql("insert into public.gallery_photos (album_id, number, status, uploaded_by) select a.id, n, 'ready', a.created_by"
                      " from public.gallery_albums a, generate_series(1, 2) n where a.slug = '" + slug + "'")
                c.sql("update public.gallery_albums set next_number = 3 where slug = '" + slug + "'")
                for number in (1, 2):
                    e2e_photo(c, slug, number)
                m.reload()
            m.wait("return document.querySelector(arguments[0] + ' [data-album-count]')?.textContent === arguments[1]", 30, "the album with its photos",
                   args=(own, f"{photos} photos"))
            drawn = m.wait("const i = document.querySelector(arguments[0] + ' img.app-albums-cover'); return i && i.complete && i.naturalWidth > 0 ? i.getAttribute('src') : ''", 20,
                           "the album's cover to be drawn", args=(own,))
            r.note("the card: " + " / ".join(card_words(m)) + "; its cover comes from " + drawn)
            r.check(drawn == f"{media_base()}/gallery/{slug}/thumb/{cover:03d}.jpg", "the cover should be the album's " + ("chosen" if removing else "first") + " photo")
            m.click(own + ' [data-album-action="publish"]')
            asked = m.wait("return document.querySelector('[data-album-confirm=\"publish\"] p')?.textContent || ''", 10, "the question before publishing")
            r.note("the page asks: " + asked)
            r.check(c.sql(album_sql).count("| draft |") == 1, "asking should publish nothing yet")
            scroll_settled(m)
            m.shot(r.out / "albums-question.png")
            fine, said = act(c, m, lambda: m.click('[data-album-action="confirm"]'))
            r.check(fine and said == "The album is published.", "the page did not confirm the publication: " + str(said))
            r.note("the card now: " + " / ".join(card_words(m)) + "; in the database: " + c.sql(album_sql))
            r.check(c.sql(album_sql).count(f"| published | {photos} photos |") == 1, "the database should hold the album as published")
            status, albums = public_list()
            first = albums[0] if albums else {}
            r.note(f"asked directly as a visitor: HTTP {status}, {len(albums)} albums; the first: {first.get('slug')} / {first.get('title')} / {first.get('photos')} photos / cover {first.get('cover')}"
                   + (f" / photos by {first.get('credit')}" if removing else ""))
            r.check(len(albums) == 20 and first.get("slug") == slug and first.get("photos") == photos and first.get("cover") == cover and first.get("legacy") is False,
                    "a visitor should now be given the album, first in the list")
            r.check(not removing or first.get("credit") == "Invented Studio", "a visitor should be told who the photos are by")
            status, text = fetch(c.facts["api"] + "/rest/v1/rpc/gallery_album", "POST", {"p_slug": slug}, headers)
            one = json.loads(text) if isinstance(text, str) else text
            r.note(f"and the album itself: HTTP {status}, photo numbers {one.get('numbers') if isinstance(one, dict) else one}")
            r.check(status == 200 and isinstance(one, dict) and one.get("numbers") == list(range(1, photos + 1)), "a visitor should be given the numbers of the album's photos")
            status, text = fetch(c.facts["api"] + "/rest/v1/rpc/list_gallery_albums_to_manage", "POST", {}, headers)
            r.note(f"a visitor asking for the photographers' list: HTTP {status}")
            r.check(status in (401, 403), "a visitor should not be given the photographers' list")
        r.step(("The photographer publishes the album with its three photos, after a question; a visitor's list has it first" if uploading
                else "Two photos arrive (written by the test); the photographer publishes the album, after a question; a visitor's list has it first"), m, album_published, full=True)

        if public:
            def visitor_finds_album():
                v.get(SITE + "gallery.html")
                v.wait(read_is("shown"), 30, "the gallery page to have read the database")
                card = v.js("const s = document.querySelector(arguments[0]); const a = s?.querySelector('.album-card'); if (!a) return null;"
                            " const i = a.querySelector('img'); const q = (e) => e.textContent.replace(/\\s+/g, ' ').trim();"
                            " return { first: document.querySelector('.gallery-category') === s, heading: q(s.querySelector('h3')), count: q(s.querySelector('.gallery-category-meta span')),"
                            " cards: s.querySelectorAll('.album-card').length, href: a.getAttribute('href'), line: q(a.querySelector('.album-card-copy > span')), title: q(a.querySelector('h3')),"
                            " meta: [...a.querySelectorAll('.album-card-meta > span')].map(q), cover: i.getAttribute('src'),"
                            " label: q(s.querySelector('.gallery-category-heading p')),"
                            " menu: q(document.querySelector('.gallery-category-nav a')), sections: document.querySelectorAll('.gallery-category').length }", ADDED)
                r.check(card is not None, "the gallery page should have the album in a first section")
                r.note(f"the gallery page: {card['heading']} ({card['count']}), above {card['sections'] - 1} sections of before; the menu of sections begins with: {card['menu']}")
                r.note(f"the card: {card['title']} / {card['line']} / {' / '.join(card['meta'])}; it leads to {card['href']}; its cover comes from {card['cover']}")
                if FEATURES["own_sections"]:
                    # The page has no section for the album's competition: one is made for it, named after it, and its card does not name it again.
                    r.check(card["first"] and card["label"] == "Competition" and card["heading"] == "Invented winter league" and card["count"] == "1 match album • 3 photos"
                            and card["cards"] == 1 and card["menu"].startswith("Competition") and card["menu"].endswith("Invented winter league"),
                            "the album should stand alone in a first section, named after its competition, which the menu of sections names first")
                    r.check(card["title"] == "Saturday game: CalBlue vs Invented United" and card["line"] == day_long
                            and card["meta"] == ["3 photos", "Photos by Invented Studio"], "the card should carry the album's title, day, photos and credit")
                else:
                    r.check(card["first"] and card["heading"] == "Latest albums" and card["count"] == "1 album • 3 photos" and card["cards"] == 1,
                            "the album should stand alone in a first section, Latest albums")
                    r.check(card["title"] == "Saturday game: CalBlue vs Invented United" and card["line"] == f"{day_long} • Invented winter league"
                            and card["meta"] == ["3 photos", "Photos by Invented Studio"], "the card should carry the album's title, day, competition, photos and credit")
                r.check(card["href"] == "gallery-album.html?album=" + slug and card["cover"] == f"{media_base()}/gallery/{slug}/thumb/003.jpg",
                        "the card should lead to the album's page and show the chosen cover")
                v.wait("const i = document.querySelector(arguments[0] + ' .album-card img'); i.scrollIntoView({ block: 'center' }); return i.complete && i.naturalWidth > 0", 20,
                       "the album's cover to be drawn on the gallery page", args=(ADDED,))
                v.js("document.querySelector(arguments[0]).scrollIntoView({ block: 'start', behavior: 'instant' }); window.scrollBy({ top: -96, behavior: 'instant' })", ADDED)
                scroll_settled(v)
                v.shot(r.out / "gallery-latest.png")
                # The card leads to the album's own page.
                v.click(ADDED + " .album-card")
                v.wait(SHOWN_JS, 30, "the album's page with its three photos drawn", args=(3,))
                facts = v.js(ALBUM_FACTS_JS)
                r.note(f"the album's page ({v.js('return location.pathname + location.search')}): {facts['eyebrow']} / {facts['title']} / {facts['credit']} / {facts['count']} / photos {facts['photos']}")
                r.note(f"its footer: {facts['note']}; the browser's tab: {facts['tab']}; behind the title: {facts['hero']}")
                r.check(v.js("return location.href") == album_page, "the card should lead to the page that shows the album")
                r.check(facts["eyebrow"] == f"Invented winter league • {day_long}" and facts["title"] == "Saturday game: CalBlue vs Invented United"
                        and facts["credit"] == "Photos by Invented Studio" and facts["count"] == "3 photos.", "the page should carry the album's facts and who its photos are by")
                r.check(facts["photos"] == "001 1 / 3, 002 2 / 3, 003 3 / 3" and facts["hero"] == f'url("{media_base()}/gallery/{slug}/full/003.jpg")',
                        "the page should draw the album's three photos, and its cover behind the title")
                scroll_settled(v)
                v.shot(r.out / "gallery-album.png")
                v.js("document.querySelector('[data-album-grid]').scrollIntoView({ block: 'center', behavior: 'instant' })")
                scroll_settled(v)
                v.shot(r.out / "gallery-album-photos.png")
                # A photo opens larger: the full-size copy, straight from the store.
                v.click('[data-album-grid] .album-photo:nth-child(2)')
                opened = v.wait("const d = document.querySelector('[data-lightbox]'); const i = d.querySelector('img');"
                                " return d.open && i.complete && i.naturalWidth > 0 ? i.getAttribute('src') + ' | ' + i.naturalWidth + 'x' + i.naturalHeight + ' | '"
                                " + d.querySelector('[data-lightbox-caption]').textContent : ''", 30, "the photo to open larger")
                r.note("photo 2 opened larger: " + opened)
                r.check(opened == f"{media_base()}/gallery/{slug}/full/002.jpg | 1600x1200 | Saturday game: CalBlue vs Invented United • {day_long} • Photo 2 of 3",
                        "the full-size copy should open, as it was uploaded")
                v.click("[data-lightbox-next]")
                moved = v.wait("const d = document.querySelector('[data-lightbox]'); return d.querySelector('[data-lightbox-caption]').textContent.endsWith('Photo 3 of 3')"
                               " ? d.querySelector('img').getAttribute('src') : ''", 10, "the next photo")
                r.check(moved.endswith("/full/003.jpg"), "the arrow should move to the next photo: " + moved)
                v.click("[data-lightbox-close]")
                # In Chinese: what the page itself says is in Chinese; what the photographer typed stays.
                v.get(album_page + "&lang=zh")
                v.wait(SHOWN_JS, 30, "the album's page in Chinese", args=(3,))
                time.sleep(0.4)
                zh = v.js("return document.querySelector('main').innerText.replace(/\\s+/g, ' ').trim()")
                r.note("the album's page in Chinese: " + zh[:300])
                # What the photographer typed stays as typed (the page's style writes some of it in capitals).
                typed = re.sub("Saturday game: CalBlue vs Invented United|Invented winter league|Invented Studio", "", zh, flags=re.I)
                left = re.findall(r"[A-Za-z]{3,}", typed)
                r.check(not left, "English is left on the Chinese page: " + ", ".join(left))
                r.check("摄影：" in zh and "3 张照片。" in zh and f"{day.year}年{day.month}月{day.day}日" in zh, "the Chinese page should say 摄影：, 3 张照片。 and the day in Chinese")
                scroll_settled(v)
                v.shot(r.out / "gallery-album-zh.png")
                v.get(SITE + "gallery.html?lang=en")
                v.wait(read_is("shown"), 30, "the gallery page in English again")
            r.step("A visitor opens the public gallery: the album stands first, " + ("in a section named after its competition" if FEATURES["own_sections"] else "under Latest albums")
                   + ", with its cover and who its photos are by; its page draws the photos from the bucket", v, visitor_finds_album, full=True)

        if public and FEATURES["static_albums"]:
            site_copy = r.out.parent / "e2e-work" / "site"
            built_page = f"gallery-{slug}.html"

            def build_pages(label):
                # The deploy asks the database itself. Here the harness asks, as a visitor, and hands the answer over:
                # this run's database has a certificate of its own, which the build would not take.
                status, text = fetch(c.facts["api"] + "/rest/v1/rpc/list_gallery_albums", "POST", {}, headers)
                r.check(status == 200, "the list of published albums should be given to a visitor")
                answer = r.out.parent / "e2e-work" / "albums-answer.json"
                answer.write_text(text if isinstance(text, str) else json.dumps(text), encoding="utf-8")
                said = sh([sys.executable, "scripts/build_gallery_albums.py", "--root", str(site_copy), "--source-file", str(answer)], cwd=str(ROOT)).strip()
                r.note(f"{label}: {said}")
                news = sh([sys.executable, "scripts/build_news.py", "--root", str(site_copy)], cwd=str(ROOT)).strip()
                r.note("and the news feed: " + news)
                return said

            def pages_built():
                said = build_pages("the deploy's build, run on this copy of the site")
                r.check(said.endswith(": " + built_page) and "1 album(s) a photographer added" in said, "the build should write one page, for the journey's album")
                # What a chat app reads to draw a link's preview: the page as it is served, without running a script.
                status, raw = fetch(SITE + built_page)
                find = lambda pattern: (re.search(pattern, raw) or [None, None])[1]
                facts = {"tab": find(r"<title>([^<]*)</title>"), "og:title": find(r'<meta property="og:title" content="([^"]*)"'),
                         "og:description": find(r'<meta property="og:description" content="([^"]*)"'), "og:image": find(r'<meta property="og:image" content="([^"]*)"'),
                         "og:url": find(r'<meta property="og:url" content="([^"]*)"'), "heading": find(r"<h1[^>]*>([^<]*)</h1>")}
                r.note(f"the page as it is served, before any script runs (HTTP {status}): " + "; ".join(f"{name}: {value}" for name, value in facts.items()))
                r.check(status == 200 and facts["tab"] == "Saturday game: CalBlue vs Invented United | CalBlue" and facts["og:title"] == facts["tab"]
                        and facts["heading"] == "Saturday game: CalBlue vs Invented United", "the page itself should carry the album's title")
                r.check(facts["og:description"] == f"3 photos from Saturday game: CalBlue vs Invented United, {day_long}. Photos by Invented Studio."
                        and facts["og:image"] == f"{media_base()}/gallery/{slug}/thumb/003.jpg" and facts["og:url"] == "https://calbluefc.com/" + built_page,
                        "the page itself should carry the album's description, its cover's small copy and its own address")
                r.check("noindex" not in raw, "a built page may be listed by searches")
                status, picture = fetch(facts["og:image"] or SITE)
                r.check(status == 200, "the picture a preview would show should be served")
                sitemap = (site_copy / "sitemap.xml").read_text(encoding="utf-8")
                r.check(f"<loc>https://calbluefc.com/{built_page}</loc>" in sitemap, "the sitemap should name the page")
                feed = json.loads((site_copy / "data" / "news.json").read_text(encoding="utf-8"))
                card = next((item for item in feed["items"] if item["slug"] == "album-" + slug), None)
                r.check(card is not None, "the news feed should have a card for the album")
                r.note(f"the news feed's card: {card['category']} / {card['date']} / {card['title']} / {card['summary']} / leads to {card['href']}")
                r.check(card["title"] == "Photos: Saturday game: CalBlue vs Invented United" and card["href"] == built_page and card["date"] == str(day)
                        and card["summary"] == "3 photos · Invented winter league · Photos by Invented Studio", "the card should carry the album's facts")
                if FEATURES["album_games"]:
                    # This copy's schedule holds a result of that day against the team the album's title names.
                    result = next((item for item in feed["items"] if item["category"] == "Result" and item["date"] == str(day) and "Invented United" in item["title"]), None)
                    r.check(result is not None, "the news feed should have the result of the invented game")
                    r.note(f"the result of the album's game in the feed: {result['title']} / “{result['cta']}” / leads to {result['href']}")
                    r.check(result["href"] == built_page and result["cta"] == "See the photos", "the result of the album's game should lead to the album")
                # The gallery's card now leads to the page that was built.
                v.get(SITE + "gallery.html")
                v.wait(read_is("shown"), 30, "the gallery page to have read the database")
                href = v.js("return document.querySelector(arguments[0] + ' .album-card')?.getAttribute('href')", ADDED)
                r.check(href == built_page and v.js("return document.querySelectorAll(arguments[0]).length", ADDED) == 1,
                        "the card should lead to the album's own page, in one section: " + str(href))
                v.click(ADDED + " .album-card")
                v.wait(SHOWN_JS, 30, "the album's own page with its three photos drawn", args=(3,))
                facts = v.js(ALBUM_FACTS_JS)
                r.note(f"the album's own page ({v.js('return location.pathname')}): {facts['eyebrow']} / {facts['title']} / {facts['credit']} / {facts['count']} / photos {facts['photos']}")
                r.check(v.js("return location.pathname") == "/" + built_page and facts["photos"] == "001 1 / 3, 002 2 / 3, 003 3 / 3"
                        and facts["credit"] == "Photos by Invented Studio", "the built page should draw the album's photos when it is opened")
                scroll_settled(v)
                v.shot(r.out / "gallery-built.png")
                # And the news page has the album's card.
                v.get(SITE + "news.html")
                # Two cards may lead to the album's page: the album's own, and the result of its game. The album's own is meant here.
                news_card = v.wait("const a = [...document.querySelectorAll('.news-card a')].find((x) => x.getAttribute('href') === arguments[0] && /photos:/i.test(x.innerText));"
                                   " if (!a) return ''; a.scrollIntoView({ block: 'center', behavior: 'instant' });"
                                   " const i = a.querySelector('img'); return i && i.complete && i.naturalWidth > 0 ? a.innerText.replace(/\\s+/g, ' ').trim() : ''", 30,
                                   "the album's card on the news page, with its picture drawn", args=(built_page,))
                r.note("the news page's card: " + news_card)
                # The page's style writes a card's title in capitals.
                r.check("photos: saturday game: calblue vs invented united" in news_card.lower() and "open the album" in news_card.lower(), "the news page should show the album's card")
                scroll_settled(v)
                v.shot(r.out / "news-album.png")
                if FEATURES["album_games"]:
                    # The result of the album's game, on the same page, leads to the album too.
                    result_card = v.js("const a = [...document.querySelectorAll('.news-card a')].find((x) => x.getAttribute('href') === arguments[0] && !/photos:/i.test(x.innerText));"
                                       " return a ? a.innerText.replace(/\\s+/g, ' ').trim() : ''", built_page)
                    r.note("the news page's card of that game's result: " + (result_card or "(none)"))
                    r.check("invented united" in result_card.lower() and "see the photos" in result_card.lower(), "the result's card on the news page should lead to the album")
            r.step("The deploy's build: the album gets a page of its own that says its title and cover without a script; the gallery's card leads to it; the news page has its card", v, pages_built, full=True)

            if FEATURES["album_sections"]:
                def album_in_its_league():
                    league, there = "2026 NCCSF Fall League", "#nccsf-fall-2026"
                    # The album's competition becomes one that has a section on the gallery page. Written by the test, as the album's
                    # form saves it; the row's time of change stays, so the photographer's open page is still current, and no trigger
                    # runs, so the audit log holds only what the journey did through the pages.
                    c.sql(f"set session_replication_role = replica; update public.gallery_albums set competition = '{league}' where slug = '{slug}'")
                    SECTION_JS = ("const s = document.querySelector(arguments[0]); const q = (e) => (e ? e.textContent.replace(/\\s+/g, ' ').trim() : '');"
                                  " const a = s.querySelector('.album-card');"
                                  " return { count: q(s.querySelector('.gallery-category-meta span')), cards: [...s.querySelectorAll('.album-card')].map((x) => x.getAttribute('href')),"
                                  " line: q(a.querySelector('.album-card-copy > span')), title: q(a.querySelector('h3')), meta: [...a.querySelectorAll('.album-card-meta > span')].map(q),"
                                  " cover: a.querySelector('img').getAttribute('src'),"
                                  " latest: document.querySelectorAll('[data-gallery-latest], [data-gallery-latest-link], [data-gallery-added], [data-gallery-added-link]').length,"
                                  " once: document.querySelectorAll('.album-card[data-album-slug]').length, sections: document.querySelectorAll('.gallery-category').length }")

                    def look(browser, address, name):
                        browser.get(address)
                        browser.wait(read_is("shown"), 30, "the gallery page to have read the database")
                        browser.wait("const i = document.querySelector(arguments[0] + ' .album-card img'); i.scrollIntoView({ block: 'center', behavior: 'instant' });"
                                     " return i.complete && i.naturalWidth > 0", 20, "the album's cover in its league's section", args=(there,))
                        time.sleep(0.4)
                        facts = browser.js(SECTION_JS, there)
                        browser.js("document.querySelector(arguments[0]).scrollIntoView({ block: 'start', behavior: 'instant' }); window.scrollBy({ top: -96, behavior: 'instant' })", there)
                        scroll_settled(browser)
                        browser.shot(r.out / name)
                        return facts

                    # The page that was built before the change still has the card in the section of the album's competition of before: opened, it follows the database.
                    was = 'data-gallery-added data-gallery-competitions="Invented winter league"' if FEATURES["own_sections"] else 'id="latest-albums"'
                    r.check(was in (site_copy / "gallery.html").read_text(encoding="utf-8"), "the page as it was built should still have the album where its competition of before put it")
                    facts = look(v, SITE + "gallery.html?lang=en", "gallery-league.png")
                    r.note(f"the league's section on a phone: {facts['count']}; its cards lead to {', '.join(facts['cards'])}")
                    r.note(f"the album's card there: {facts['title']} / {facts['line']} / {' / '.join(facts['meta'])}; other sections for such albums, and their links in the menu: {facts['latest']} on the page")
                    r.check(facts["count"] == "2 match albums • 72 photos" and facts["cards"] == [built_page, "gallery-nccsf-hunters.html"],
                            "the album should stand first in its league's section, which should count it")
                    r.check(facts["latest"] == 0 and facts["once"] == 1 and facts["sections"] == 6, "the album should stand once on the page, and there should be no other section for it")
                    r.check(facts["title"] == "Saturday game: CalBlue vs Invented United" and facts["line"] == (day_long if FEATURES["own_sections"] else f"{day_long} • {league}")
                            and facts["meta"] == ["3 photos", "Photos by Invented Studio"] and facts["cover"] == f"{media_base()}/gallery/{slug}/thumb/003.jpg",
                            "the card should carry the album's title, day, competition, photos, credit and cover")
                    # The deploy's build writes the card into the section, with the section's count: read as it is served, without a script.
                    build_pages("the deploy's build, with the album in a league")
                    status, raw = fetch(SITE + "gallery.html")
                    block = (re.search(r'<section class="gallery-category" id="nccsf-fall-2026".*?</section>', raw, re.S) or [""])[0]
                    r.note(f"the gallery page as it is served, before any script runs (HTTP {status}): the league's section says "
                           + ((re.search(r'<div class="gallery-category-meta"><span>([^<]*)</span>', block) or [None, "nothing"])[1]))
                    mine, other = block.find(f'href="{built_page}" data-album-slug="{slug}"'), block.find('href="gallery-nccsf-hunters.html"')
                    r.check(status == 200 and "<span>2 match albums • 72 photos</span>" in block and 0 <= mine < other, "the built page should have the card first in the league's section, counted")
                    r.check('id="latest-albums"' not in raw and "data-gallery-added" not in raw and raw.count(f'data-album-slug="{slug}"') == 1,
                            "the built page should have no other section for the album, and the card once")
                    # On a wide screen, and in Chinese.
                    wide = c.screen("gallery wide screen", 1280)
                    on_wide = look(wide, SITE + "gallery.html?lang=en", "gallery-league-wide.png")
                    r.check(on_wide == facts, "a wide screen should show the same section: " + str(on_wide))
                    zh = look(v, SITE + "gallery.html?lang=zh", "gallery-league-zh.png")
                    r.note(f"in Chinese: {zh['count']}; the card: {zh['line']} / {' / '.join(zh['meta'])}")
                    r.check(zh["count"] == "2 本比赛相册 • 72 张照片" and zh["line"] == f"{day.year}年{day.month}月{day.day}日" + ("" if FEATURES["own_sections"] else " • 2026 NCCSF 秋季联赛")
                            and zh["meta"] == ["3 张照片", "摄影： Invented Studio"] and zh["title"] == "Saturday game: CalBlue vs Invented United",
                            "in Chinese the section's count and the card's line should be in Chinese, and the title as typed")
                    # The competition as it was: the album stands where it stood, and the league's section is as it is written.
                    c.sql(f"set session_replication_role = replica; update public.gallery_albums set competition = 'Invented winter league' where slug = '{slug}'")
                    build_pages("the deploy's build, with the album's competition as it was")
                    v.get(SITE + "gallery.html?lang=en")
                    v.wait(read_is("shown"), 30, "the gallery page to have read the database")
                    back = v.js("const q = (e) => (e ? e.textContent.replace(/\\s+/g, ' ').trim() : ''); return { latest: document.querySelector(arguments[0] + ' .album-card')?.getAttribute('href'),"
                                " count: q(document.querySelector('#nccsf-fall-2026 .gallery-category-meta span')), cards: document.querySelectorAll('#nccsf-fall-2026 .album-card').length }", ADDED)
                    r.note(f"with the competition as it was: the card in the first section leads to {back['latest']}; the league's section says {back['count']}")
                    r.check(back == {"latest": built_page, "count": "1 match album • 69 photos", "cards": 1}, "the album should be back where it stood: " + str(back))
                r.step("The album's competition is a league's: the album stands first in that league's section, which counts it; the build writes it there; then back", v, album_in_its_league, full=True)

        if removing:
            two_left = f"1 ready by {MEMBER}, 3 ready by {MEMBER} | next number 5"

            def photo_removed():
                clear_bar(c, m)
                m.click(own + " [data-album-open]")
                m.wait(ALBUM_READY_JS + " && document.querySelectorAll('[data-album-photos] [data-photo]').length === 3", 30, "the published album's page")
                before = store_names(f"gallery/{slug}/")
                del STORE_LOG[:]
                m.click('[data-photo="2"] [data-album-action="pick"]')
                m.wait("return document.querySelector('[data-album-selected]')?.textContent === 'Selected: 1'", 10, "one photo selected")
                m.click('[data-album-action="take-out"]')
                asked = m.wait("return document.querySelector('[data-album-confirm=\"remove\"] p')?.textContent || ''", 10, "the question before removing")
                r.note("photo 2 is selected; the page asks: " + asked)
                r.check(c.sql(photo_sql) == mine_all + " | next number 5" and len(store_names(f"gallery/{slug}/")) == 6, "asking should remove nothing yet")
                scroll_settled(m)
                m.shot(r.out / "album-remove-question.png")
                fine, said = act(c, m, lambda: m.click('[data-album-action="take-out-yes"]'))
                r.check(fine and said == "Photos removed: 1.", "the page did not confirm the removal: " + str(said))
                r.note("the photos on the page: " + m.js(PHOTOS_JS) + "; " + str(m.text("[data-album-count]")))
                r.check(m.js(PHOTOS_JS) == "1, 3 cover" and m.text("[data-album-count]") == "2 photos", "the page should show the two photos that are left")
                after = store_names(f"gallery/{slug}/")
                r.note("in the bucket, under the album's folder: " + ", ".join(name.split(slug + "/")[1] for name in after))
                r.check(sorted(set(before) - set(after)) == [f"gallery/{slug}/full/002.jpg", f"gallery/{slug}/thumb/002.jpg"] and len(after) == 4,
                        "the photo's two files, and no other, should be gone from the bucket")
                r.note("in the database: " + c.sql(photo_sql))
                r.check(c.sql(photo_sql) == two_left, "the photo's row should be gone, and its number not given again")
                asked_first = [entry for entry in STORE_LOG if entry[0] == "OPTIONS"]
                deletes = [entry for entry in STORE_LOG if entry[0] == "DELETE"]
                r.note(f"the bucket's S3 address saw {len(asked_first)} preflights (each asking: " + ", ".join(sorted({entry[4] for entry in asked_first}))
                       + f") and {len(deletes)} DELETEs: " + ", ".join(f"{entry[1].split(slug + '/')[1]} HTTP {entry[2]}" for entry in deletes))
                r.check(len(deletes) == 2 and all(entry[2] in (200, 204) for entry in deletes) and len(asked_first) >= 1
                        and all(entry[2] == 204 and entry[4] == "DELETE with no headers" for entry in asked_first),
                        "the browser should have deleted the two files itself, after asking the bucket whether it may")
                audit = c.sql("select coalesce(string_agg(l.action || ' photo ' || split_part(l.row_id, '/', 2) || ' by ' || (select email from public.profiles where id = l.actor_id),"
                              " '; ' order by l.id), 'nothing') from public.audit_log l where l.table_name = 'gallery_photos'")
                r.note("in the audit log: " + audit)
                r.check(audit == f"delete photo 2 by {MEMBER}", "the audit log should say who removed which photo")
                status, text = fetch(c.facts["api"] + "/rest/v1/rpc/gallery_album", "POST", {"p_slug": slug}, headers)
                one = json.loads(text) if isinstance(text, str) else text
                one = one if isinstance(one, dict) else {}
                r.note(f"asked directly as a visitor: HTTP {status}, photo numbers {one.get('numbers')}, cover {one.get('cover')}, photos by {one.get('credit')}")
                r.check(status == 200 and one.get("numbers") == [1, 3] and one.get("cover") == 3 and one.get("credit") == "Invented Studio",
                        "a visitor should be given the two photos that are left, the chosen cover and the written credit")
                status, _ = fetch(f"{media_base()}/gallery/{slug}/thumb/002.jpg")
                r.note(f"the removed photo's small copy, asked at the bucket's public address: HTTP {status}")
                r.check(status == 404, "the removed photo should not be served any more")
                # A published album keeps a photo: both that are left are selected, and the page refuses.
                for number in (1, 3):
                    m.click(f'[data-photo="{number}"] [data-album-action="pick"]')
                m.wait("return document.querySelector('[data-album-selected]')?.textContent === 'Selected: 2'", 10, "two photos selected")
                m.click('[data-album-action="take-out"]')
                m.wait("return Boolean(document.querySelector('[data-album-confirm=\"remove\"]'))", 10, "the question before removing")
                fine, said = act(c, m, lambda: m.click('[data-album-action="take-out-yes"]'))
                r.check(not fine and said == "A published album keeps at least one photo. Take the album down first, on the Photos page.",
                        "removing the last photos of a published album should be refused: " + str(said))
                r.check(c.sql(photo_sql) == two_left and len(store_names(f"gallery/{slug}/")) == 4, "a refused removal should remove nothing")
                scroll_settled(m)
                m.shot(r.out / "album-last-photo.png")
                clear_bar(c, m)
                m.click('[data-album-action="unpick"]')
                m.click("[data-album-back]")
                m.wait("return document.querySelector(arguments[0] + ' [data-album-count]')?.textContent === '2 photos'", 30, "the Photos page, the album with its two photos", args=(own,))
            r.step("The photographer removes a photo of the published album, after a question: gone from the page, from a visitor's album and from the bucket. The last photos stay", m, photo_removed, full=True)

        if public:
            def visitor_after_removal():
                v.get(album_page)
                v.wait(SHOWN_JS, 30, "the album's page with the two photos that are left", args=(2,))
                facts = v.js(ALBUM_FACTS_JS)
                r.note(f"the album's page now: {facts['count']} / photos {facts['photos']} / {facts['credit']}")
                r.check(facts["photos"] == "001 1 / 2, 003 2 / 2" and facts["count"] == "2 photos.", "the page should draw the two photos that are left, counted 1 to 2")
                v.get(SITE + "gallery.html")
                v.wait(read_is("shown"), 30, "the gallery page to have read the database")
                count = v.text(ADDED + " .gallery-category-meta span")
                r.note("the gallery page says: " + str(count))
                r.check(count == ("1 match album • 2 photos" if FEATURES["own_sections"] else "1 album • 2 photos"), "the gallery page should count the two photos")
            r.step("The visitor opens the album again: the removed photo is gone, the others are counted anew", v, visitor_after_removal, full=True)

        def album_taken_down():
            nav(c, b, "#/photos")
            b.wait("return document.querySelector(arguments[0])?.dataset.albumState === 'published'", 30, "the photographer's album on the admin's Photos page", args=(own,))
            r.note("the admin's page says: " + b.js(PAGE_JS))
            r.note("the admin's card: " + " / ".join(card_words(b)))
            r.check(b.exists(own + ' [data-album-action="takedown"]') and b.exists(own + ' [data-album-action="edit"]'), "an admin should be able to change and take down a photographer's album")
            b.click(own + ' [data-album-action="takedown"]')
            asked = b.wait("return document.querySelector('[data-album-confirm=\"takedown\"] p')?.textContent || ''", 10, "the question before taking down")
            r.note("the page asks: " + asked)
            fine, said = act(c, b, lambda: b.click('[data-album-action="confirm"]'))
            r.check(fine and said == "The album was taken down. It is a draft again.", "the page did not confirm that the album was taken down: " + str(said))
            r.check(c.sql(album_sql).count(f"| draft | {photos - 1 if removing else photos} photos |") == 1, "the database should hold the album as a draft again, with its photos")
            status, albums = public_list()
            r.note(f"asked directly as a visitor: {len(albums)} albums; in the audit log: " + c.sql(logged_sql))
            r.check(len(albums) == 19, "a visitor should not be given an album that was taken down")
            clear_bar(c, b)
            b.click("[data-photos-admin]")
            b.wait("return Boolean(document.querySelector('[data-photographer-holder]'))", 25, "the Photographers page, back from the admin's Photos page")
        r.step("The admin finds the album on their own Photos page and takes it down: a draft again, gone from a visitor's list, its photos kept", b, album_taken_down, full=True)

        if public:
            def visitor_after_takedown():
                v.get(SITE + "gallery.html")
                v.wait(read_is("shown"), 30, "the gallery page to have read the database")
                r.check(not v.exists("[data-gallery-latest], [data-gallery-latest-link], [data-gallery-added], [data-gallery-added-link]"),
                        "the gallery page should have no section for the album any more")
                r.note("the gallery page has no section for the album any more; its sections: " + str(v.js("return document.querySelectorAll('.gallery-category').length")))
                v.get(album_page)
                v.wait(read_is("missing"), 30, "the album's page to say that the album is not there")
                said = v.text("[data-album-message]")
                r.note("the album's address now says: " + str(said))
                r.check(said == "This album is not in the gallery. It may have been taken down." and not v.exists(".album-photo"),
                        "the page of an album that was taken down should say so and draw nothing")
                scroll_settled(v)
                v.shot(r.out / "gallery-album-gone.png")
            r.step("Taken down, the album is gone from the public gallery, and its address says so", v, visitor_after_takedown, full=True)

            if FEATURES["static_albums"]:
                def pages_gone():
                    said = build_pages("the deploy's next build")
                    r.check("0 album(s) a photographer added" in said, "the next build should find no album a photographer added")
                    status, _ = fetch(SITE + built_page)
                    r.note(f"the album's own page after that build: HTTP {status}")
                    r.check(status == 404 and not (site_copy / built_page).exists(), "the page of an album that was taken down should be gone after the next build")
                    same = [name for name in ("gallery.html", "sitemap.xml") if (site_copy / name).read_text(encoding="utf-8").count("latest-albums") == 0]
                    r.check(same == ["gallery.html", "sitemap.xml"], "the gallery page and the sitemap should name no added album any more")
                    feed = json.loads((site_copy / "data" / "news.json").read_text(encoding="utf-8"))
                    r.check(not [item for item in feed["items"] if item["slug"].startswith("album-")], "the news feed should have no card for the album any more")
                    if FEATURES["album_games"]:
                        result = next((item for item in feed["items"] if item["category"] == "Result" and item["date"] == str(day) and "Invented United" in item["title"]), None)
                        r.note(f"the result of that game now leads to {result['href']} (“{result['cta']}”)")
                        r.check(result["href"] == "competition-swpl.html" and result["cta"] == "Full results and table", "without the album the result should lead to the competition's page")
                r.step("The deploy's next build: the album's own page is gone, and its card in the news feed", None, pages_gone)

        def album_deleted():
            m.reload()
            m.wait("return document.querySelector(arguments[0])?.dataset.albumState === 'draft'", 30, "the album as a draft on the photographer's page", args=(own,))
            r.check(not m.exists(own + ' [data-album-action="delete"]'), "an album with photos should not be offered for deleting")
            if removing:
                # The photographer removes the photos that are left, through the album's page: a draft gives up its last photo.
                clear_bar(c, m)
                m.click(own + " [data-album-open]")
                m.wait(ALBUM_READY_JS + " && document.querySelectorAll('[data-album-photos] [data-photo]').length === 2", 30, "the draft's page with its two photos")
                for number in (1, 3):
                    m.click(f'[data-photo="{number}"] [data-album-action="pick"]')
                m.wait("return document.querySelector('[data-album-selected]')?.textContent === 'Selected: 2'", 10, "two photos selected")
                m.click('[data-album-action="take-out"]')
                m.wait("return Boolean(document.querySelector('[data-album-confirm=\"remove\"]'))", 10, "the question before removing")
                fine, said = act(c, m, lambda: m.click('[data-album-action="take-out-yes"]'))
                r.check(fine and said == "Photos removed: 2.", "the page did not confirm the removal of the last photos: " + str(said))
                held = store_names(f"gallery/{slug}/")
                r.note("the album's page now says: " + str(m.text("[data-album-count]")) + "; in the bucket under the album's folder: " + (", ".join(held) or "nothing")
                       + "; in the database: " + c.sql(photo_sql) + ", cover " + c.sql(cover_sql))
                r.check(not held, "the bucket should hold nothing of the album any more")
                r.check(c.sql(photo_sql) == "no photos | next number 5" and c.sql(cover_sql) == "not chosen", "the database should hold no photo of the album, and no cover")
                m.click("[data-album-back]")
            else:
                # Where photos cannot be removed through the page, the test removes the rows.
                c.sql("delete from public.gallery_photos p using public.gallery_albums a where a.id = p.album_id and a.slug = '" + slug + "'")
                m.reload()
            m.wait("return document.querySelector(arguments[0] + ' [data-album-count]')?.textContent === 'No photos yet'", 30, "the album without photos", args=(own,))
            clear_bar(c, m)
            m.click(own + ' [data-album-action="delete"]')
            asked = m.wait("return document.querySelector('[data-album-confirm=\"delete\"] p')?.textContent || ''", 10, "the question before deleting")
            r.note("the page asks: " + asked)
            fine, said = act(c, m, lambda: m.click('[data-album-action="confirm"]'))
            r.check(fine and said == "The album was deleted.", "the page did not confirm that the album was deleted: " + str(said))
            m.wait("return Boolean(document.querySelector('[data-albums-none]'))", 20, "no album of the photographer's own")
            left = c.sql(album_sql) + "; albums of before: " + c.sql("select count(*) || ' with ' || (select count(*) from public.gallery_photos) || ' photos' from public.gallery_albums where legacy")
            r.note("in the database: " + left + "; in the audit log: " + c.sql(logged_sql))
            r.check(left == "none; albums of before: 19 with 1951 photos", "the gallery should be as it was before the journey")
            if removing:
                r.check(c.sql(logged_sql) == "update,update,update,update,update,update,delete",
                        "the audit log should hold the change, the cover, the credit, the publication, the taking down, the cover going with its photo, and the deletion")
            else:
                r.check(c.sql(logged_sql) == "update,update,update,delete", "the audit log should hold the change, the publication, the taking down and the deletion")
        r.step(("The photographer removes the photos that are left, through the page: the bucket holds nothing of the album. Then the album is deleted, after a question: the gallery is as it was"
                if removing else "Without its photos the album can be deleted; the photographer deletes it, after a question: the gallery is as it was"), m, album_deleted, full=True)

    def removes():
        fine, said = act(c, b, lambda: b.click("[data-photographer-remove]"))
        r.check(fine and said == "Mason Member is no longer a photographer.", "the page did not confirm the removal: " + str(said))
        b.wait("return Boolean(document.querySelector('[data-photographers-nobody]'))", 20, "nobody on the list of photographers")
        r.check(c.sql(state_sql) == "false | no request", "the role should be gone from the account's row, and the request forgotten")
    r.step("The admin removes the photographer", b, removes, full=True)

    def asks_again():
        m.reload()
        r.check(standing() == "none", "once the role is taken away the member should be able to ask again, at once")
        refresh_access(c, m)
        m.wait("return !document.querySelector('#app-nav a[href=\"#/photos\"]')", 25, "Photos to leave the member's menu after Refresh my access")
        r.note("after Refresh my access, the menu: " + " · ".join(m.js(MENU_JS)))
        # Refreshing access draws the page again: wait for that drawing before typing into its field.
        m.wait("return (document.querySelector('[data-access-status]')?.textContent || '').startsWith('Access refreshed')", 25, "the access to be refreshed")
        time.sleep(0.6)
        r.check(standing() == "none", "after refreshing access the member should still be offered to ask")
        m.type("#photos-note", "Back for the spring season")
        fine, said = act(c, m, lambda: m.click('[data-photos-ask] button[type="submit"]'))
        r.check(fine and said == "Your request was sent.", "the page did not confirm the second request: " + str(said))
        r.check(c.sql(state_sql) == "false | pending", "the database should hold the second request")
    r.step("The member is no photographer any more, at once, and asks again", m, asks_again, full=True)

    def declines():
        b.reload()
        b.wait("return Boolean(document.querySelector('[data-photographer-request]'))", 25, "the second request on the Photographers page")
        r.note("requests: " + " / ".join(b.js("return [...document.querySelectorAll('[data-photographer-request]')].map((li) => li.innerText.replace(/\\s+/g, ' ').trim())")))
        fine, said = act(c, b, lambda: b.click("[data-photographer-decline]"))
        r.check(fine and said == "The request of Mason Member was declined.", "the page did not confirm that the request was declined: " + str(said))
        b.wait("return Boolean(document.querySelector('[data-photographers-no-requests]'))", 20, "no request left")
        r.check(c.sql(state_sql) == "false | declined", "the database should hold the request as declined, and no role")
    r.step("The admin turns the second request down", b, declines, full=True)

    def declined():
        m.reload()
        r.check(standing() == "declined", "the member should read that the request was not approved")
        r.note("the page says: " + m.js(PAGE_JS))
        r.check(not m.exists("[data-photos-ask]") and not m.exists("[data-photos-standing] button"), "a request that was turned down can be asked again on the page")
    r.step("The member reads that the request was not approved, and has nothing to press", m, declined, full=True)

    def direct():
        b.type("#photographers-q", "mason")
        offered = b.wait("return document.querySelector('[data-photographer-add]')?.textContent.trim() || ''", 20, "the account in the results, with no button pressed")
        r.note("typed “mason”; the result: " + re.sub(r"\s+", " ", b.text("[data-photographers-results]") or ""))
        r.check(offered == "Make Mason Member a photographer", "the account is not offered by the name on the sign-up lists: " + offered)
        r.check(b.js("return document.querySelectorAll('[data-photographers-results] [data-photographer-account]').length") == 1, "the name did not find exactly one account")
        typed_field(r, b, "#photographers-q", "mason")
        scroll_settled(b)
        b.shot(r.out / "photographers-search.png")
        fine, said = act(c, b, lambda: b.click("[data-photographer-add]"))
        r.check(fine and said == "Mason Member is now a photographer.", "the page did not name the new photographer: " + str(said))
        r.check(c.sql(state_sql) == "true | approved", "giving the role directly should put it into the account's row and answer the request")
        m.reload()
        r.check(standing() == "photographer", "the member should be a photographer again")
    r.step("The admin makes the member a photographer directly: the account is found by typing a name, whatever became of its request", b, direct, full=True)

    def back():
        fine, said = act(c, b, lambda: b.click("[data-photographer-remove]"))
        r.check(fine and said == "Mason Member is no longer a photographer.", "the page did not confirm the removal: " + str(said))
        r.check(c.sql(state_sql) == "false | no request", "at the end the member should be as they were: no role, no request")
        left = c.sql("select (select count(*) from public.profiles where 'photographer' = any(roles)) || ' photographers | ' || (select count(*) from public.photographer_requests) || ' requests'")
        r.note("in the database at the end: " + left)
        r.check(left == "0 photographers | 0 requests", "the journey should leave no photographer and no request behind")
    r.step("The admin removes the role again: the database is as it was before the journey", b, back, full=True)

    photographers_rule(c, as_shipped == "true")
    for phone in (b, m):
        phone.js("location.hash = '#/'")
        phone.reload()
        phone.wait("return Boolean(document.querySelector('[data-sessions-list]'))", 30, "the app, opened again as the tree ships it")


RUN_INTRO = False    # the pictures of the captains' introduction: on for the run that takes them, off again afterwards


def intro_journey(c):
    """The pictures of the introduction that goes to the other clubs' captains: a Thursday pickup on the site, in Chinese.
    CalBlue's two teams and two other clubs' teams, eleven each. Names without an account join the other clubs' teams; the
    waitlist; sharing; what an organiser does on the roster; the attendance report. It checks little: the journeys before it
    have checked these screens. Every name in it is invented."""
    r, b, v, w = c.report, c.phone("organiser"), c.phone("intro visitor"), c.phone("intro visitor 2")
    title = "周四野球 Thursday Pickup"
    days = (3 - datetime.date.today().weekday()) % 7
    days += 7 if days < 2 else 0                       # the next Thursday that is two days away at least
    teams = (("CalBlue 1", 11), ("CalBlue 2", 11), ("友队 A", 11, True), ("友队 B", 11, True))
    people = {"CalBlue 1": ["小明", "阿强", "大伟", "老张", "小李", "阿杰", "小陈", "大刘", "老王", "小赵", "阿斌"],
              "CalBlue 2": ["小周", "阿豪", "大鹏", "老吴", "小郑", "阿辉", "小孙", "大军", "老徐", "小胡", "阿亮"],
              "友队 A": ["小马", "阿峰", "大龙", "老高", "小林", "阿伟", "小何", "大勇", "老罗"],
              "友队 B": ["小郭", "阿东", "大海", "老梁", "小宋", "阿飞", "小唐", "大山", "老许", "小韩", "阿坤"]}
    kept = {}
    lists_rule(c, True)

    def picture(phone, name, top=None, lift=0):
        """One picture: the screen from the top of the page, or with an element near the top. Where the element lies is noted, for cutting the picture."""
        sheet_for(phone, top)
        if top:
            phone.js("const e = document.querySelector(arguments[0]); if (e) { e.scrollIntoView({ block: 'start', behavior: 'instant' });"
                     " window.scrollBy({ top: -(84 + arguments[1]), behavior: 'instant' }); }", top, lift)
        else:
            phone.js("window.scrollTo({ top: 0, behavior: 'instant' })")
        phone.js("const a = document.activeElement; if (a && a !== document.body && !a.matches('input, textarea, select')) a.blur();")
        scroll_settled(phone)
        phone.shot(r.out / f"intro-{name}.png")
        if top:
            box = phone.js("const e = document.querySelector(arguments[0]); if (!e) return null; const b = e.getBoundingClientRect(); return [Math.round(b.top), Math.round(b.height)]", top)
            r.note(f"picture intro-{name}: {top} starts {box[0]} px down the screen and is {box[1]} px high" if box else f"picture intro-{name}: {top} is not on the page")

    def whole(phone, name, part):
        """The whole page as one picture, with where a part of it lies."""
        sheet_for(phone)
        phone.js("const a = document.activeElement; if (a && a !== document.body && !a.matches('input, textarea, select')) a.blur();")
        phone.shot(r.out / f"intro-{name}.png", True)
        box = phone.js("const e = document.querySelector(arguments[0]); if (!e) return null; const s = e.closest('section') || e; const b = s.getBoundingClientRect();"
                       " return [Math.round(b.top + window.scrollY), Math.round(b.height)]", part)
        r.note(f"picture intro-{name} (the whole page): the part around {part} starts {box[0]} px down and is {box[1]} px high" if box else f"picture intro-{name}: {part} is not on the page")

    def fill(team, names):
        """An organiser adds people to a team, as the roster's “Add someone to the list” does: a player, then the place."""
        for name in names:
            status, text = fetch(c.facts["api"] + "/rest/v1/players?select=id", "POST", {"display_name": name}, {**kept["auth"], "Prefer": "return=representation"})
            if status not in (200, 201):
                raise RuntimeError(f"the player was not added: HTTP {status} {text[:160]}")
            player = json.loads(text)[0]["id"]
            kept.setdefault("players", {})[name] = player
            status, text = fetch(c.facts["api"] + "/rest/v1/rpc/add_session_player", "POST",
                                 {"p_session": kept["game"], "p_player": player, "p_team": kept["teams"][team], "p_present": False}, kept["auth"])
            if status != 200:
                raise RuntimeError(f"the place was not given: HTTP {status} {text[:160]}")

    counts = lambda: c.sql("select string_agg(t.name || ' ' || (select count(*) from public.game_registrations g where g.session_team_id = t.id and g.status = 'registered') || '/' || t.capacity,"
                           f" ', ' order by t.slot) from public.session_teams t where t.game_id = '{kept['game']}'")

    def creates():
        b.get(APP + "?preview=sessions&lang=en#/manage/pickup")
        b.wait("return document.querySelector('.app-presets')?.getAttribute('aria-busy') === 'false'", 30, "Manage sessions")
        create_session(c, b, "pickup", title, days, teams=teams, field="示例公园 2 号场", kit="CalBlue 1 蓝 · CalBlue 2 白 · 友队自带",
                       notes="7:40 到场热身，7:55 开球。", address="100 Example Ave, San Jose, CA")
        try:
            # The draft's form in Chinese, for a picture of its teams. What goes wrong here is noted, and the journey goes on.
            b.get(APP + "?preview=sessions&lang=zh#/manage/pickup")
            b.wait("return document.querySelector('.app-presets')?.getAttribute('aria-busy') === 'false'", 30, "Manage sessions in Chinese")
            b.click(row_button(b, title, "open", label="the draft with its button to open the details", group="drafts"))
            b.wait("return document.querySelectorAll('[data-pickup-team]').length === 4", 20, "the form with its four teams")
            picture(b, "25-form-teams", "[data-pickup-teams]", 10)
            b.click('[data-pickup-action="discard"]')
        except Exception as error:  # noqa: BLE001
            if FEATURES["desk_groups"]:
                raise  # On the redesigned tree this exercises Drafts → More → Edit, not just a picture.
            r.note("the picture of the form's teams in Chinese was not taken: " + f"{type(error).__name__}: {str(error)[:160]}")
        b.get(APP + "?preview=sessions&lang=en#/manage/pickup")
        b.wait("return document.querySelector('.app-presets')?.getAttribute('aria-busy') === 'false'", 30, "Manage sessions")
        publish(c, b, title)
        kept["game"] = c.sql(f"select id from public.games where title = '{title}' limit 1")
        kept["teams"] = dict(pair.split("=", 1) for pair in c.sql(f"select string_agg(name || '=' || id::text, '|' order by slot) from public.session_teams where game_id = '{kept['game']}'").split("|"))
        token = b.js("for (const key of Object.keys(localStorage)) { if (/auth-token$/.test(key)) { try { return JSON.parse(localStorage.getItem(key)).access_token || ''; }"
                     " catch (error) { return ''; } } } return '';")
        if not token:
            raise RuntimeError("the organiser's session was not found in the browser's storage")
        kept["auth"] = {"apikey": c.facts["key"], "Authorization": "Bearer " + token}
        fill("CalBlue 1", people["CalBlue 1"][:9])
        fill("CalBlue 2", people["CalBlue 2"][:7])
        fill("友队 A", people["友队 A"][:8])
        fill("友队 B", people["友队 B"])
        # In the club's own teams the players have accounts. Here they were added by name: for the pictures they count as players with an account.
        try:
            own = ", ".join(f"'{kept['players'][name]}'" for name in people["CalBlue 1"][:9] + people["CalBlue 2"][:7])
            c.sql(f"update public.players set guardian_account_id = (select id from public.profiles where 'admin' = any(roles) order by created_at limit 1) where id in ({own})")
        except Exception as error:  # noqa: BLE001
            r.note("the club's own players could not be given an account for the pictures: " + str(error)[:160])
        r.note(f"the pickup is on a Thursday, {days} days from today; its teams: " + counts())
    r.step("Intro: an organiser makes the Thursday pickup with CalBlue's two teams and two other clubs' teams, publishes it, and the lists fill", b, creates, full=True)

    def visitor():
        v.get(APP + "?lang=zh#/sessions")
        v.wait("return document.querySelector('[data-sessions-list]')?.getAttribute('aria-busy') === 'false'", 30, "the list of sessions")
        key = v.wait("const row = [...document.querySelectorAll('[data-session-row]')].find((x) => x.querySelector('h3')?.textContent.trim() === arguments[0]);"
                     " return row ? row.dataset.sessionRow : '';", 30, "the pickup on the list", args=(title,))
        if FEATURES["player_list"]:
            player_list(r, v)
            row = f'[data-session-row="{key}"]'
            r.check(v.text(row + " [data-session-access]") == "外队可免登录" and v.text(row + " [data-session-outside]") == "外队剩 3 席"
                    and v.text(row + " [data-session-go]") == "选择队伍", "the pickup must distinguish the three outside places from all nine vacancies")
            v.shot(r.out / "player-04-calendar-zh.png")
        picture(v, "01-list", f'[data-session-row="{key}"]', 12)
        v.click(f'[data-session-row="{key}"] h3 a')
        v.find("#session-name")
        v.wait("return !(document.querySelector('[data-session-body]')?.getAttribute('aria-busy') === 'true')", 20, "the session to load")
        picture(v, "02-session")
        if FEATURES["player_layout"]:
            player_facts(r, v, zh=True)
            r.check(v.text("[data-session-count-number]") == "35" and v.text("[data-session-count-left]") == "共剩 9 席"
                    and v.text("[data-session-count] [data-session-outside]") == "外队剩 3 席", "the hero must separate total and outside vacancies")
            r.check(v.js("const map = document.querySelector('[data-session-map]'); return map?.textContent === '地图'"
                         " && new URL(map.href).searchParams.get('query') === '100 Example Ave, San Jose, CA'"),
                    "the map button should point at the invented street address")
            player_faces(r, v, kept["teams"]["友队 B"])
            v.js("window.scrollTo({top:0,behavior:'instant'})")
        buttons = v.js("return " + offers_js('[data-session-name-form]'))
        said = v.js("return [...document.querySelectorAll('[data-session-names-note], [data-session-sign-in], [data-session-names-full]')].map((x) => x.innerText.replace(/\\s+/g, ' ').trim())")
        r.note("a phone without an account is offered: " + ", ".join(buttons) + " · the page says: " + " | ".join(said))
        if FEATURES["team_waiting"]:
            r.check(buttons == [spot_label("友队 A", True), queue_label("友队 B", True)],
                    "a name without an account should be offered the other club's team that has room, and the line of the one that is full")
        else:
            r.check(buttons == [spot_label("友队 A", True)], "a name without an account should be offered the one other club's team that has room")
        picture(v, "03-form", "[data-session-name-form]", 70)
        if FEATURES["player_choices"]:
            r.check(v.js("const sheet = document.querySelector('[data-session-sheet]');"
                         " return sheet.getAttribute('role') === 'dialog' && sheet.getAttribute('aria-modal') === 'true'"
                         " && sheet.querySelector('[data-session-sign-in]').getBoundingClientRect().bottom <= sheet.querySelector('#session-name').getBoundingClientRect().top"
                         " && sheet.querySelector('[data-session-sign-in] [data-session-register]') !== null"
                         " && sheet.querySelectorAll('[data-session-choice]').length === 2 && sheet.querySelector('[data-session-confirm]').disabled"),
                    "both guest choices should start unselected under the account paths")
        v.type("#session-name", "阿凯")
        if FEATURES["player_choices"]:
            player_choice(r, v, "[data-session-name-form]", kept["teams"]["友队 A"], spot_label("友队 A", True), shot="player-06-spot-zh.png")
        fine, text = act(c, v, lambda: v.click(f'[data-name-team="{kept["teams"]["友队 A"]}"]'))
        r.check(fine, "the name should be added: " + text)
        clear_bar(c, v)
        picture(v, "04-signed", "[data-player-line]", 70)
        # A friend's name, from the same phone.
        if v.exists("details[data-session-another]:not([open])"):
            v.click("details[data-session-another] > summary")
        v.type("#session-name", "小宇")
        picture(v, "05-another", "[data-player-line]", 70)
        fine, text = act(c, v, lambda: v.click(f'[data-name-team="{kept["teams"]["友队 A"]}"]'))
        r.check(fine, "the second name should be added: " + text)
        clear_bar(c, v)
        picture(v, "06-two", "[data-player-line]", 70)
        whole(v, "07-page", "[data-session-places]")
        picture(v, "08-names", "#session-people-title" if FEATURES["compact_page"] else "[data-session-places]", 20 if FEATURES["compact_page"] else 90)
        r.note("the teams now: " + counts())
        if FEATURES["compact_page"]:
            v.js("window.scrollTo({ top: 0, behavior: 'instant' })")
            page = v.js("const y = (e) => Math.round(e.getBoundingClientRect().top + window.scrollY);"
                        " const count = document.querySelector('[data-session-count]');"
                        " const cards = [...document.querySelectorAll('[data-session-team-card]')].map((card) => {"
                        "   const tops = [...card.querySelectorAll('.app-sessions-faces li')].map((face) => Math.round(face.getBoundingClientRect().top));"
                        "   const rows = [...new Set(tops)].map((top) => tops.filter((other) => other === top).length);"
                        "   return { name: card.querySelector('h3').textContent.replace(/\\s+/g, ' ').trim(), faces: tops.length, rows }; });"
                        " const faces = [...document.querySelectorAll('.app-sessions-faces li')];"
                        " return { screen: [window.innerWidth, window.innerHeight], page: document.documentElement.scrollHeight,"
                        "   count: [y(count), Math.round(count.getBoundingClientRect().height)],"
                        "   says: [...count.querySelectorAll('[data-session-count-number], [data-session-count-of], [data-session-count-left], [data-session-count-waiting]')]"
                        "     .map((e) => e.textContent.replace(/\\s+/g, ' ').trim()).join(' '),"
                        "   teams: [...count.querySelectorAll('[data-session-count-team]')].map((e) => e.textContent.replace(/\\s+/g, ' ').trim()),"
                        "   names: y(document.querySelector('#session-people-title')), firstFace: faces.length ? y(faces[0]) : null, cards,"
                        "   wider: document.documentElement.scrollWidth - window.innerWidth }")
            r.note(f"the pickup's page on a phone {page['screen'][0]} by {page['screen'][1]} px, {page['page']} px long: how many have signed up stands {page['count'][0]} px down "
                   f"({page['count'][1]} px high) and says “{page['says']}” · " + ", ".join(page["teams"]))
            r.note(f"the names start {page['names']} px down, the first face {page['firstFace']} px; by team: "
                   + "; ".join(f"{card['name']}: {card['faces']} faces in rows of {'+'.join(str(n) for n in card['rows'])}" for card in page["cards"]))
            r.check(page["count"][0] + page["count"][1] <= page["screen"][1], "how many have signed up is not on the first screen")
            r.check(all(card["rows"][0] == 6 for card in page["cards"] if card["faces"] >= 6), "a team's faces are not six to a row on this phone")
            r.check(all(card["rows"] == [6, 5] for card in page["cards"] if card["faces"] == 11), "a team of eleven is not two rows, of six and of five")
            r.check(len(page["teams"]) == 4 and page["wider"] <= 0, "the count does not name the four teams, or the page runs past the screen")
    r.step("Intro: a phone without an account finds the pickup, adds a name to another club's team, and a friend's name", v, visitor, full=True)

    def shares():
        v.click('[data-session-share] [data-share-action="toggle"]')
        v.find("[data-share-text]")
        r.note("the text for the chat: " + (v.js("return document.querySelector('[data-share-text]').value") or "").replace("\n", " / "))
        if v.exists('[data-share-action="picture"]'):
            v.click('[data-share-action="picture"]')
            v.wait("return document.querySelector('[data-share-picture]')?.getAttribute('src') || ''", 30, "the picture")
            v.wait("const i = document.querySelector('[data-share-picture]'); return Boolean(i && i.complete && i.naturalWidth > 0)", 20, "the picture to be drawn")
        picture(v, "09-share", "[data-session-share]", 8)
        if v.exists("[data-share-picture-box]"):
            picture(v, "10-share-picture", "[data-share-picture-box]", 8)
        v.click('[data-session-share] [data-share-action="toggle"]')
    r.step("Intro: Share: the text for the chat, and the picture with the code", v, shares, full=True)

    def full_then_waiting():
        fill("友队 A", people["友队 A"][8:])
        fill("CalBlue 1", people["CalBlue 1"][9:])
        fill("CalBlue 2", people["CalBlue 2"][7:])
        try:
            own = ", ".join(f"'{kept['players'][name]}'" for name in people["CalBlue 1"][9:] + people["CalBlue 2"][7:])
            c.sql(f"update public.players set guardian_account_id = (select id from public.profiles where 'admin' = any(roles) order by created_at limit 1) where id in ({own})")
        except Exception as error:  # noqa: BLE001
            r.note("the club's own players could not be given an account for the pictures: " + str(error)[:160])
        r.note("every place is taken: " + counts())
        w.get(APP + f"?lang=zh#/sessions/{kept['game']}")
        w.find("#session-name")
        w.wait("return !(document.querySelector('[data-session-body]')?.getAttribute('aria-busy') === 'true')", 20, "the session to load")
        buttons = w.js("return " + offers_js('[data-session-name-form]'))
        r.note("with every place taken a second phone is offered: " + ", ".join(buttons))
        r.check(buttons == ["加入候补"], "a full session should offer the waitlist and nothing else")
        picture(w, "11-full", "[data-session-name-form]", 70)
        w.type("#session-name", "小冯")
        fine, text = act(c, w, lambda: w.click('[data-session-name-form] button[type="submit"]'))
        r.check(fine, "the name should go on the waitlist: " + text)
        clear_bar(c, w)
        picture(w, "12-waiting-mine", "[data-player-line]", 70)
        picture(w, "13-waiting-list", "[data-session-waiting]", 110)
        whole(w, "14-page-full", "[data-session-places]")
    def waits_for_team():
        """友队 B is full and the other teams are not: two names from a second phone wait for 友队 B. Then the other lists fill."""
        r.note("友队 B is full, the other teams are not: " + counts())
        w.get(APP + f"?lang=zh#/sessions/{kept['game']}")
        w.find("#session-name")
        w.wait("return !(document.querySelector('[data-session-body]')?.getAttribute('aria-busy') === 'true')", 20, "the session to load")
        buttons = w.js("return " + offers_js('[data-session-name-form]'))
        said = w.text("[data-session-wait-note]") or ""
        r.note("a second phone is offered: " + ", ".join(buttons) + " · under the sign-up: " + said)
        r.check(buttons == [spot_label("友队 A", True), queue_label("友队 B", True)], "a full team should be offered as a line, beside the team that has a place")
        picture(w, "11-full", "[data-session-name-form]", 70)
        w.type("#session-name", "小冯")
        fine, text = act(c, w, lambda: w.click(f'[data-name-wait="{kept["teams"]["友队 B"]}"]'))
        r.check(fine, "the name should wait for 友队 B: " + text)
        clear_bar(c, w)
        picture(w, "12-waiting-mine", "[data-player-line]", 70)
        # A friend's name from the same phone waits behind.
        if w.exists("details[data-session-another]:not([open])"):
            w.click("details[data-session-another] > summary")
        w.type("#session-name", "小方")
        if FEATURES["player_choices"]:
            player_choice(r, w, "[data-session-name-form]", kept["teams"]["友队 B"], queue_label("友队 B", True),
                          queued=1, shot="player-06-wait-zh.png")
        fine, text = act(c, w, lambda: w.click(f'[data-name-wait="{kept["teams"]["友队 B"]}"]'))
        r.check(fine, "the second name should wait behind the first: " + text)
        clear_bar(c, w)
        picture(w, "13-waiting-list", "[data-session-waiting-head]", 110)
        w.js("const a = document.activeElement; if (a && a !== document.body && !a.matches('input, textarea, select')) a.blur();")
        w.shot(r.out / "intro-14-page-full.png", True)
        box = w.js("const h = document.querySelector('[data-session-waiting-head]'); const l = [...document.querySelectorAll('[data-session-waiting]')].pop();"
                   " if (!h || !l) return null; return [Math.round(h.getBoundingClientRect().top + window.scrollY), Math.round(l.getBoundingClientRect().bottom + window.scrollY)]")
        r.note(f"picture intro-14-page-full (the whole page): the waiting lists start {box[0]} px down and end {box[1]} px down" if box
               else "picture intro-14-page-full: no waiting list is on the page")
        r.note("who waits: " + c.sql("select coalesce(string_agg(pl.display_name || ':' || coalesce(t.name, 'no team'), ', ' order by g.registered_at, g.id), 'nobody')"
                                      " from public.game_registrations g join public.players pl on pl.id = g.player_id left join public.session_teams t on t.id = g.session_team_id"
                                      f" where g.game_id = '{kept['game']}' and g.status = 'waitlisted'"))
        # The other lists fill, as they do on a Thursday: the roster and the report that follow show a whole pickup.
        fill("友队 A", people["友队 A"][8:])
        fill("CalBlue 1", people["CalBlue 1"][9:])
        fill("CalBlue 2", people["CalBlue 2"][7:])
        try:
            own = ", ".join(f"'{kept['players'][name]}'" for name in people["CalBlue 1"][9:] + people["CalBlue 2"][7:])
            c.sql(f"update public.players set guardian_account_id = (select id from public.profiles where 'admin' = any(roles) order by created_at limit 1) where id in ({own})")
        except Exception as error:  # noqa: BLE001
            r.note("the club's own players could not be given an account for the pictures: " + str(error)[:160])
        r.note("every place is taken now: " + counts())
    if FEATURES["team_waiting"]:
        r.step("Intro: 友队 B is full while the other teams have places; a second phone's two names wait for 友队 B", w, waits_for_team, full=True)
    else:
        r.step("Intro: with every place taken, a second phone's name goes on the waitlist", w, full_then_waiting, full=True)

    def roster():
        if FEATURES["desk_groups"]:
            b.get(APP + "?preview=sessions&lang=zh#/manage")
            card = f'[data-pickup-row="{kept["game"]}"]'
            link = desk_find(b, "upcoming", "return document.querySelector(arguments[0] + ' [data-pickup-roster]')",
                             "the published pickup's roster", card)
            r.check(b.js("return arguments[0].getAttribute('href') === arguments[1] && !arguments[0].closest('details')",
                         link, f'#/sessions/{kept["game"]}/check-in'), "the main action should lead straight to this roster")
            picture(b, "15a-pickup-card", card, 10)
            b.click(link)
        else:
            b.get(APP + f"?lang=zh#/sessions/{kept['game']}/check-in")
        b.wait("return document.querySelectorAll('[data-checkin-row]').length > 40", 30, "the roster")
        picture(b, "15-roster")
        if FEATURES["desk_roster"]:
            r.check(b.js("const q = document.querySelector('[data-checkin-queue]');"
                         " return !q.open && q.dataset.full === 'true' && q.getBoundingClientRect().bottom <= innerHeight"
                         " && q.getBoundingClientRect().bottom <= document.querySelector('[data-checkin-row]').getBoundingClientRect().top"),
                    "the full pickup's queue should be visible above the long roster before a tap")
            r.check("44" in b.text("[data-checkin-queue] summary") and "45" in b.text("[data-checkin-queue] summary"),
                    "the Chinese queue summary should show 44 becoming 45")
            open_roster_fold(b, "[data-checkin-queue]")
        waiting = b.wait("const x = document.querySelector('[data-checkin-seat]'); return x ? x.dataset.checkinSeat : ''", 20, "the waiting player on the roster")
        picture(b, "16-roster-waiting", "[data-checkin-waiting]", 110)
        player = b.wait(CHECKIN_ID_JS, 10, "阿凯 on the roster", args=("阿凯",))
        open_player(b, player)
        picture(b, "17-roster-player", f'[data-checkin-row="{player}"]', 80)
        if FEATURES["team_waiting"]:
            # The team to seat a waiter in starts at the team they wait for: 友队 B, which is full. The organiser gives the place there.
            r.note("the roster's waiting players: " + " | ".join(b.js(
                "return [...document.querySelectorAll('[data-checkin-waiting] li')].map((li) => li.querySelector('span').textContent.trim() + ' — '"
                " + (li.querySelector('[data-checkin-waiting-for]')?.textContent.trim() || 'no team') + ' — '"
                " + (li.querySelector('[data-waiting-team]')?.selectedOptions[0]?.textContent.trim() || 'nothing to choose'))")))
        else:
            b.select(f'[data-waiting-team="{waiting}"]', kept["teams"]["友队 A"])
        if FEATURES["desk_roster"] and FEATURES["team_waiting"]:
            queue = b.js("return [...document.querySelectorAll('[data-checkin-waiting] li')].map(li => li.querySelector('span').textContent.trim())")
            r.check(queue == ["小冯", "小方"], "the Chinese queue is not in registration order: " + str(queue))
            preview = b.text(f"#seat-{waiting}")
            r.check(preview == "友队 B 人数上限：11 → 12 · 活动人数上限：44 → 45", "wrong Chinese seat preview: " + str(preview))
        picture(b, "18-roster-seat", "[data-checkin-waiting]", 110)
        fine, text = act(c, b, lambda: b.click(f'[data-checkin-seat="{waiting}"]'))
        r.check(fine, "the waiting player should be given a place: " + text)
        clear_bar(c, b)
        r.note("after the organiser gave the waiting player a place: " + counts())
        whole(b, "19-roster-page", "[data-checkin-row]")
    r.step("Intro: the organiser's roster in Chinese: the waiting player, a player's line, and a place given", b, roster, full=True)

    def report():
        weeks = 1 if days <= 6 else 2
        c.sql(f"""update public.games g set gather_time = g.gather_time - d.shift, start_time = g.start_time - d.shift, end_time = g.end_time - d.shift,
                    registration_opens_at = g.registration_opens_at - d.shift, registration_closes_at = g.registration_closes_at - d.shift,
                    game_date = g.game_date - {weeks * 7}
                  from (select id, interval '{weeks * 7} days' as shift from public.games where id = '{kept['game']}') d where g.id = d.id""")
        day = c.sql(f"select game_date from public.games where id = '{kept['game']}'")
        others = c.sql(f"select count(*) from public.games where game_date = '{day}' and id <> '{kept['game']}'")
        r.note(f"time was moved in SQL: the pickup was {weeks} week(s) ago, on {day}, a Thursday, and is over; other sessions on that day: {others}; the report is read for that day alone")
        v.reload()
        v.wait("return !(document.querySelector('[data-session-body]')?.getAttribute('aria-busy') === 'true') && Boolean(document.querySelector('[data-session-places]'))", 30, "the session after kick-off")
        picture(v, "20-locked")
        b.get(APP + "?lang=zh#/admin/attendance")
        b.find("[data-report-form]")
        if FEATURES["dues_cards"]:
            b.wait("return document.querySelector('[data-report-body]')?.getAttribute('aria-busy') === 'false'", 25, "initial range")
            b.click("[data-report-dates] > summary")
        b.set_value("#report-from", day)
        b.set_value("#report-to", day)
        b.click('[data-report-form] button[type="submit"]')
        b.wait("return document.querySelectorAll('[data-report-players] tbody tr').length > 40 && document.querySelector('[data-report-body]').getAttribute('aria-busy') === 'false'", 30, "the attendance table")
        clear_bar(c, b)
        picture(b, "21-report")
        if FEATURES["dues_cards"]:
            r.note("the day's estimate: " + b.text("[data-report-summary]"))
            r.check(b.text("[data-report-estimate]") == b.js("return document.querySelector('[data-report-amount-total]').textContent"), "estimate differs from desktop total")
            b.click("[data-report-player] > summary")
        picture(b, "22-report-players", "[data-report-player]" if FEATURES["dues_cards"] else "[data-report-players]", 150)
        whole(b, "23-report-page", "[data-report-players]")
        rows = b.js("return [...document.querySelectorAll('[data-report-players] tbody tr')].slice(0, 6).map((tr) => [...tr.children].map((x) => x.textContent.replace(/\\s+/g, ' ').trim()).join(' | '))")
        r.note("the report's columns: " + " | ".join(b.js("return [...document.querySelectorAll('[data-report-players] thead th')].map((x) => x.textContent.trim())"))
               + " · its first rows: " + " / ".join(rows) + " · it says: " + re.sub(r"\s+", " ", b.text("[data-report-outside-note]") or ""))
        if FEATURES["dues_cards"]:
            b.click('[data-report-view="sessions"]')
            b.click('[data-report-session] > summary')
            picture(b, "24-report-sessions", "[data-report-by-session]", 20)
            b.click('[data-report-view="players"]')
        elif b.exists("[data-report-by-session] > summary"):
            b.click("[data-report-by-session] > summary")
            picture(b, "24-report-sessions", "[data-report-by-session]", 20)
            b.click("[data-report-by-session] > summary")
        try:
            # The same page as a wider screen shows it: the table with all its columns. The phone's size is set again afterwards.
            b._call("POST", "/goog/cdp/execute", {"cmd": "Emulation.setDeviceMetricsOverride", "params": {"width": 1000, "height": 1300, "deviceScaleFactor": 2, "mobile": False}})
            time.sleep(1.0)
            b.shot(r.out / "intro-26-report-wide.png", True)
            box = b.js("const e = document.querySelector('[data-report-players]'); const x = e.getBoundingClientRect(); return [Math.round(x.top + window.scrollY), Math.round(x.height), Math.round(x.left), Math.round(x.width),"
                       " e.scrollWidth <= e.parentElement.clientWidth]")
            r.note(f"picture intro-26-report-wide (the whole page at 1000 px): the table starts {box[0]} px down, is {box[1]} px high, starts {box[2]} px from the left and is {box[3]} px wide; all its columns are on the page: {box[4]}")
        except Exception as error:  # noqa: BLE001
            r.note("the wide picture of the report was not taken: " + f"{type(error).__name__}: {str(error)[:160]}")
        finally:
            b._call("POST", "/goog/cdp/execute", {"cmd": "Emulation.setDeviceMetricsOverride", "params": {"width": 390, "height": 844, "deviceScaleFactor": 2, "mobile": True}})
    r.step("Intro: after kick-off the list is locked, and the attendance report for the day counts the other clubs' teams apart", b, report, full=True)


def kit_journey(c):
    """A game's kit colour: the form asks for it with the first fields; Review publication asks a game that has none and
    saves what is typed; a game's page says what to wear, or that it is still to be confirmed. Every name is invented."""
    r, b, v = c.report, c.phone("organiser"), c.phone("kit visitor")
    first, second = "CalBlue vs Invented Rovers", "Invented United vs CalBlue"
    kept = {}

    def picture(phone, name, top=None, lift=0):
        if top:
            phone.js("const e = document.querySelector(arguments[0]); if (e) { e.scrollIntoView({ block: 'start', behavior: 'instant' });"
                     " window.scrollBy({ top: -(84 + arguments[1]), behavior: 'instant' }); }", top, lift)
        else:
            phone.js("window.scrollTo({ top: 0, behavior: 'instant' })")
        phone.js("const a = document.activeElement; if (a && a !== document.body && !a.matches('input, textarea, select')) a.blur();")
        scroll_settled(phone)
        phone.shot(r.out / f"kit-{name}.png")
        if top:
            box = phone.js("const e = document.querySelector(arguments[0]); if (!e) return null; const b = e.getBoundingClientRect(); return [Math.round(b.top), Math.round(b.height)]", top)
            r.note(f"picture kit-{name}: {top} starts {box[0]} px down the screen and is {box[1]} px high" if box else f"picture kit-{name}: {top} is not on the page")

    def manage():
        b.get(APP + "?preview=sessions&lang=en#/manage/pickup")
        b.wait("return document.querySelector('.app-presets')?.getAttribute('aria-busy') === 'false'", 30, "Manage sessions")

    shown = lambda: b.js("return [...document.querySelectorAll('[data-pickup-form] input[name], [data-pickup-form] select[name], [data-pickup-form] textarea[name]')]"
                         ".filter((e) => !e.closest('details:not([open])')).map((e) => e.name)")

    def page(phone, key, title, lang="en"):
        """Opens the game's page and answers what it lists: "name: value | name: value"."""
        phone.get(APP + f"?lang={lang}#/sessions/{key}")
        phone.wait("return document.querySelector('#session-title')?.textContent.trim() === arguments[0]", 30, "the game's page", args=(title,))
        phone.wait("return !(document.querySelector('[data-session-body]')?.getAttribute('aria-busy') === 'true')", 20, "the game to load")
        if lang == "zh":
            phone.wait("return !/When|Where/.test(document.querySelector('[data-session-facts]')?.textContent || 'When')", 20, "the page in Chinese")
        player_facts(r, phone, zh=lang == "zh")
        return phone.js("return [...document.querySelectorAll('[data-session-facts] dt')].map((dt) => dt.textContent.trim() + ': '"
                        " + dt.nextElementSibling.textContent.replace(/\\s+/g, ' ').trim()).join(' | ')")

    def form():
        manage()
        b.click('[data-pickup-action="new"]')
        b.find("[data-pickup-form]")
        b.select('[data-pickup-form] [name="game_type"]', "friendly")
        game = shown()
        r.note("a new game's form shows: " + ", ".join(game))
        r.check(game == ["game_type", "title", "field_label", "gather_time", "start_time", "capacity", "kit_color"],
                "a game's form should ask for the kit colour with the first fields")
        r.check(b.js("return document.querySelector('[data-pickup-options]').open") is False, "More options should stay folded")
        picture(b, "01-form", "[data-pickup-form]", 10)
        b.select('[data-pickup-form] [name="game_type"]', "pickup")
        pickup = shown()
        r.note("chosen as a pickup, the form shows: " + ", ".join(pickup))
        r.check("kit_color" not in pickup, "a pickup's kit colour should stay under More options")
        b.click('[data-pickup-action="discard"]')
    r.step("Kit: a game's form asks for the kit colour with the first fields; a pickup's keeps it under More options", b, form)

    def asked():
        manage()
        create_session(c, b, "friendly", first, 9, field="Invented Park, Field 1", opponent="Invented Rovers")
        pickup_wait(c, b, "Draft saved")
        b.click(row_button(b, first, "publish", label="the game's draft with a Review publication button"))
        b.wait("return Boolean(document.querySelector('[data-pickup-transition] [data-pickup-publish-kit]'))", 20, "Review publication with a field for the kit colour")
        r.note("Review publication of a game without a kit colour asks: " + b.js(
            "return document.querySelector('label[for=\"pickup-publish-kit\"]').textContent.trim() + ' / ' + document.querySelector('#pickup-publish-kit-help').textContent.trim()"))
        b.type("[data-pickup-publish-kit]", "Blue")
        picture(b, "02-publish-asks", "[data-pickup-editor]", 10)
        b.click('[data-pickup-transition] button[type="submit"]')
        pickup_wait(c, b, "Game published. Its kit color was saved.")
        row = c.sql(f"select id || '|' || status || '|' || coalesce(kit_color, '(none)') || '|' || coalesce(opponent, '(none)') from public.games where title = '{first}' and archived_at is null").split("|")
        kept["first"] = row[0]
        r.note("in the database: " + " | ".join(row[1:]))
        r.check(row[1:] == ["published", "Blue", "Invented Rovers"], "the game should be published with its kit colour, and keep its opponent")
    r.step("Kit: Review publication of a game that has no kit colour asks for it, and saves it with the publication", b, asked)

    def worn():
        seen = page(v, kept["first"], first)
        r.note("the game's page lists: " + seen)
        r.check("Kit: Blue" in seen, "the game's page should say what to wear")
        picture(v, "03-page")
    r.step("Kit: the game's page says what to wear", v, worn)

    def open_kit():
        manage()
        create_session(c, b, "friendly", second, 10, field="Invented Park, Field 1")
        pickup_wait(c, b, "Draft saved")
        b.click(row_button(b, second, "publish", label="the second game's draft with a Review publication button"))
        b.wait("return Boolean(document.querySelector('[data-pickup-transition] [data-pickup-publish-kit]'))", 20, "Review publication with a field for the kit colour")
        b.click('[data-pickup-transition] button[type="submit"]')
        pickup_wait(c, b, "Game published.")
        row = c.sql(f"select id || '|' || status || '|' || coalesce(kit_color, '(none)') from public.games where title = '{second}' and archived_at is null").split("|")
        kept["second"] = row[0]
        r.check(row[1:] == ["published", "(none)"], "left empty, the game should be published without a kit colour: " + " | ".join(row[1:]))
        seen = page(v, kept["second"], second)
        r.note("published without a kit colour, the game's page lists: " + seen)
        r.check("Kit: To be confirmed" in seen, "the page of a game without a kit colour should say that it is to be confirmed")
        picture(v, "04-page-open")
        seen = page(v, kept["second"], second, "zh")
        r.note("the same page in Chinese lists: " + seen)
        r.check("球衣: 待定" in seen, "in Chinese the page should say that the kit is to be confirmed")
        picture(v, "05-page-open-zh")
        v.get(APP + "?lang=en#/")
    r.step("Kit: a game published without a kit colour says that its kit is to be confirmed, in English and in Chinese", b, open_kit)

    def later():
        manage()
        b.click(row_button(b, second, "open", label="the second game with its button to edit the details"))
        b.wait("return Boolean(document.querySelector('[data-pickup-form] [name=\"kit_color\"]'))", 20, "the game's form")
        r.check("kit_color" in shown(), "the kit colour should be among the fields on show")
        b.type('[data-pickup-form] [name="kit_color"]', "White")
        b.click('[data-pickup-form] button[type="submit"]')
        pickup_wait(c, b, "Game details saved")
        seen = page(v, kept["second"], second)
        r.note("after the organiser typed it in the form, the page lists: " + seen)
        r.check("Kit: White" in seen, "the page should say the kit colour typed in the form")
    r.step("Kit: the organiser adds the kit colour later in the form, where it stands with the first fields", b, later)


def waiting_journey(c):
    """A full team has its own waitlist (migration 0024). A pickup with two of the club's teams and two other clubs' teams,
    two places each. A name without an account waits for another club's team; an account waits for the club's own teams, which
    share one line; a place that opens goes to the first of its line, and to nobody of another line. Every name is invented."""
    r, b = c.report, c.phone("organiser")
    v, w, a = c.phone("waiting visitor"), c.phone("waiting visitor 2"), c.phone("waiting account")
    title = "Pickup with lines"
    kept = {}
    rule = lists_rule(c, True)

    def picture(phone, name, top=None, lift=0):
        sheet_for(phone, top)
        if top:
            phone.js("const e = document.querySelector(arguments[0]); if (e) { e.scrollIntoView({ block: 'start', behavior: 'instant' });"
                     " window.scrollBy({ top: -(84 + arguments[1]), behavior: 'instant' }); }", top, lift)
        else:
            phone.js("window.scrollTo({ top: 0, behavior: 'instant' })")
        phone.js("const a = document.activeElement; if (a && a !== document.body && !a.matches('input, textarea, select')) a.blur();")
        scroll_settled(phone)
        phone.shot(r.out / f"waiting-{name}.png")

    def page(phone, lang="en"):
        """The pickup's page, read afresh: a phone that has the address open already loads it again."""
        target = APP_LISTS + f"?lang={lang}#/sessions/{kept['game']}"
        if phone.url() == target:
            phone.reload()
        else:
            phone.get(target)
        phone.wait("return document.querySelector('#session-title')?.textContent.trim() === arguments[0]", 30, "the pickup's page", args=(title,))
        phone.wait("return !(document.querySelector('[data-session-body]')?.getAttribute('aria-busy') === 'true')", 20, "the pickup to load")
        if lang == "zh":
            phone.wait("return document.documentElement.lang.startsWith('zh')", 15, "the page in Chinese")
        return phone.js(LISTS_JS)

    def fill(team, names):
        """An organiser adds people to a team, as the roster's “Add someone to the list” does: a player, then the place."""
        for name in names:
            status, said = fetch(c.facts["api"] + "/rest/v1/players?select=id", "POST", {"display_name": name}, {**kept["auth"], "Prefer": "return=representation"})
            if status not in (200, 201):
                raise RuntimeError(f"the player was not added: HTTP {status} {said[:160]}")
            player = json.loads(said)[0]["id"]
            status, said = fetch(c.facts["api"] + "/rest/v1/rpc/add_session_player", "POST",
                                 {"p_session": kept["game"], "p_player": player, "p_team": kept["teams"][team], "p_present": False}, kept["auth"])
            if status != 200:
                raise RuntimeError(f"the place was not given: HTTP {status} {said[:160]}")

    counts = lambda: c.sql("select string_agg(t.name || ' ' || (select count(*) from public.game_registrations g where g.session_team_id = t.id and g.status = 'registered') || '/' || t.capacity,"
                           f" ', ' order by t.slot) from public.session_teams t where t.game_id = '{kept['game']}'")
    # Who waits, in the order they came: "name:the team they wait for".
    lines = lambda: c.sql("select coalesce(string_agg(pl.display_name || ':' || coalesce(t.name, 'no team'), ', ' order by g.registered_at, g.id), 'nobody')"
                          " from public.game_registrations g join public.players pl on pl.id = g.player_id left join public.session_teams t on t.id = g.session_team_id"
                          f" where g.game_id = '{kept['game']}' and g.status = 'waitlisted'")
    waiting_heads = lambda people: {head: names for head, names in people.items() if head.startswith("Waiting")}

    def roster():
        """The pickup's roster, read afresh."""
        target = APP + f"?preview=sessions&lang=en#/sessions/{kept['game']}/check-in"
        if b.url() == target:
            b.reload()
        else:
            b.get(target)
        b.wait("return document.querySelectorAll('[data-checkin-row]').length > 0"
               " && document.querySelector('[data-checkin-body]')?.getAttribute('aria-busy') === 'false'", 25, "the roster")

    def take_off(name):
        """The organiser takes a seated player off the list, on the roster."""
        player = b.wait(CHECKIN_ID_JS, 15, f"{name} on the roster", args=(name,))
        open_player(b, player)
        act(c, b, lambda: b.click(f'[data-checkin-remove="{player}"]'), f"{name} is off the list")

    def creates():
        r.note("for this journey the first copy of the app has ACCOUNT_LISTS_ENABLED = " + rule + ", as the tree ships it")
        b.get(APP + "?preview=sessions&lang=en#/manage/pickup")
        b.wait("return document.querySelector('.app-presets')?.getAttribute('aria-busy') === 'false'", 30, "Manage sessions")
        create_session(c, b, "pickup", title, 6, teams=(("Blue", 2), ("White", 2), ("Visitors", 2, True), ("Rovers", 2, True)))
        publish(c, b, title)
        kept["game"] = c.sql(f"select id from public.games where title = '{title}' limit 1")
        kept["teams"] = dict(pair.split("=", 1) for pair in c.sql(
            f"select string_agg(name || '=' || id::text, '|' order by slot) from public.session_teams where game_id = '{kept['game']}'").split("|"))
        token = b.js("for (const key of Object.keys(localStorage)) { if (/auth-token$/.test(key)) { try { return JSON.parse(localStorage.getItem(key)).access_token || ''; }"
                     " catch (error) { return ''; } } } return '';")
        if not token:
            raise RuntimeError("the organiser's session was not found in the browser's storage")
        kept["auth"] = {"apikey": c.facts["key"], "Authorization": "Bearer " + token}
        fill("Blue", ["Invented Ben", "Invented Cal"])
        fill("White", ["Invented Dan"])
        fill("Visitors", ["Invented Eli", "Invented Finn"])
        fill("Rovers", ["Invented Gus"])
        r.note("the pickup's teams (Blue and White are the club's own; Visitors and Rovers are other clubs'): " + counts())
        r.check(counts() == "Blue 2/2, White 1/2, Visitors 2/2, Rovers 1/2", "the teams are not filled as this journey needs them")
    r.step("Waiting: an organiser makes a pickup with two of the club's teams and two other clubs' teams, two places each; two teams are full", b, creates, full=True)

    def visitor():
        seen = page(v)
        note = v.text("[data-session-wait-note]") or ""
        r.note("a phone without an account is offered: " + ", ".join(seen["buttons"]) + " · under the sign-up the page says: " + note)
        r.check(seen["buttons"] == [spot_label("Rovers"), queue_label("Visitors")],
                "a typed name should be offered the other club's team that has a place, and the line of the one that is full")
        if FEATURES["player_layout"]:
            r.check(v.text("[data-session-bar-says]") == "Choose a team", "a pickup with a guest vacancy should offer a team choice")
        r.check(note == "A team that is full has its own waitlist. CalBlue's own teams share one.", "the page should say that a full team has its own waitlist")
        picture(v, "01-offers", "[data-session-name-form]", 70)
        v.type("#session-name", "Guest Wait")
        if FEATURES["player_choices"]:
            r.check(v.text("[data-session-eligibility] [data-session-outside]") == "1 outside spot left",
                    "there are two vacancies but only one on an outside team")
            player_choice(r, v, "[data-session-name-form]", kept["teams"]["Rovers"], spot_label("Rovers"))
            player_choice(r, v, "[data-session-name-form]", kept["teams"]["Visitors"], queue_label("Visitors"),
                          queued=0, shot="player-06-wait.png")
            r.check(lines() == "nobody" and counts() == "Blue 2/2, White 1/2, Visitors 2/2, Rovers 1/2",
                    "choosing or changing the radio option submitted a sign-up")
        fine, said = act(c, v, lambda: v.click(f'[data-name-wait="{kept["teams"]["Visitors"]}"]'))
        r.check(fine and said == "No place in Visitors right now. Guest Wait is number 1 on the waitlist, and moves in automatically if a place opens there.",
                "the page should say that the name waits for Visitors, first in the line")
        clear_bar(c, v)
        after, people = v.js(LISTS_JS), people_on_page(v)
        r.note("this phone's line: " + " / ".join(after["lines"]) + " · its buttons: " + ", ".join(after["mine"])
               + " · who waits, on the page: " + json.dumps(waiting_heads(people)) + " · in the database: " + lines() + " · teams: " + counts())
        r.check(any(line.startswith("Guest Wait is number 1 on the waitlist for Visitors. If a place opens they move in automatically.") for line in after["lines"]),
                "the phone's own line should say which line the name stands in")
        r.check(after["mine"] == ["Take Guest Wait off the waitlist", "Add Guest Wait to Rovers"],
                "a waiter should be offered to leave the line, and the team that has a place")
        r.check(waiting_heads(people) == {"Waiting for Visitors (1)": ["Guest Wait"]}, "the page should list the waiter under the line of Visitors")
        r.check(lines() == "Guest Wait:Visitors" and counts() == "Blue 2/2, White 1/2, Visitors 2/2, Rovers 1/2",
                "in the database the name should wait for Visitors, and nobody's place should have changed")
        picture(v, "02-in-line")
    r.step("Waiting: Visitors is full and the session is not; a name without an account waits for Visitors, though Rovers and the club's teams have places", v, visitor, full=True)

    def second():
        page(w)
        w.type("#session-name", "Guest Second")
        if FEATURES["player_choices"]:
            player_choice(r, w, "[data-session-name-form]", kept["teams"]["Visitors"], queue_label("Visitors"), queued=1)
        fine, said = act(c, w, lambda: w.click(f'[data-name-wait="{kept["teams"]["Visitors"]}"]'))
        r.check(fine and said == "No place in Visitors right now. Guest Second is number 2 on the waitlist, and moves in automatically if a place opens there.",
                "the second name should be second in the line of Visitors")
        people = people_on_page(w)
        r.note("who waits, on the page: " + json.dumps(waiting_heads(people)) + " · in the database: " + lines())
        r.check(waiting_heads(people) == {"Waiting for Visitors (2)": ["Guest Wait", "Guest Second"]}, "the line of Visitors should hold the two names in the order they came")
    r.step("Waiting: a second phone's name is second in the same line", w, second, full=True)

    def account():
        sign_in_with_code(c, a, MEMBER, APP_LISTS)
        seen = page(a)
        r.note("an account, while White has a place: " + ", ".join(seen["mine"]))
        r.check(seen["mine"] == [spot_label("White"), spot_label("Rovers"), queue_label("Visitors")],
                "while one of the club's own teams has a place, an account should be offered that team and no line for the club's teams")
        fill("White", ["Invented Hal"])
        seen = page(a)
        r.note("the same account once both of the club's teams are full (" + counts() + "): " + ", ".join(seen["mine"]))
        r.check(seen["mine"] == [spot_label("Rovers"), queue_label("Blue / White"), queue_label("Visitors")],
                "with both of the club's teams full, an account should be offered their one line, named by both")
        picture(a, "03-own-line")
        if FEATURES["player_choices"]:
            player_choice(r, a, "[data-player-line]", kept["teams"]["Blue"], queue_label("Blue / White"),
                          queued=0, shot="player-06-shared-line.png")
            r.check(a.js("return [...document.querySelectorAll('[data-player-line] [data-session-queue-count]')].map(e => e.textContent.trim())")
                    == ["0 waiting", "2 waiting"], "the two CalBlue teams must share one count; the outside line must stay separate")
        fine, said = act(c, a, lambda: a.click(f'[data-session-wait="{kept["teams"]["Blue"]}"]'))
        r.check(fine and said == "No place in Blue / White right now. You're number 1 on the waitlist, and you move in automatically if a place opens there.",
                "the page should say that the account waits for the club's teams, first in that line")
        clear_bar(c, a)
        after, people = a.js(LISTS_JS), people_on_page(a)
        r.note("the account's line: " + " / ".join(after["lines"]) + " · its buttons: " + ", ".join(after["mine"])
               + " · who waits, on the page: " + json.dumps(waiting_heads(people)) + " · in the database: " + lines())
        r.check(any(line.startswith("You're number 1 on the waitlist for Blue / White. If a place opens you move in automatically.") for line in after["lines"]),
                "the account's line should say that it is first in the line of the club's teams, although two names wait already")
        r.check(after["mine"] == ["Leave the waitlist", "Join Rovers"], "a waiting account should be offered to leave the line, and the team that has a place")
        heads = waiting_heads(people)
        r.check(list(heads) == ["Waiting for Blue / White (1)", "Waiting for Visitors (2)"] and heads["Waiting for Visitors (2)"] == ["Guest Wait", "Guest Second"],
                "the page should list the club's line first, then the line of Visitors")
        picture(a, "04-lines", "[data-session-waiting-head]", 60)
        if FEATURES["player_choices"]:
            # Observe independently through the second form, not by summing the two team headings.
            seen_again = page(v)
            r.check(seen_again["form"] and v.js("return [...document.querySelectorAll('[data-session-name-form] [data-session-queue-count]')].map(e => e.textContent.trim())")
                    == ["2 waiting"], "the shared club waiter must not enter the outside count")
    r.step("Waiting: an account is offered a line for the club's own teams only when both are full; it waits there, first in its line", a, account, full=True)

    def on_roster():
        roster()
        if FEATURES["desk_roster"]:
            r.check(b.exists('[data-checkin-queue][data-full="false"]:not([open])'),
                    "a partial pickup with full teams should have a queue, not a full-session warning")
            order_js = "return [...document.querySelectorAll('[data-checkin-seat]')].map(e => e.dataset.checkinSeat)"
            visible_js = ("return [...document.querySelectorAll('[data-checkin-row]')].filter(e => e.getClientRects().length)"
                          ".map(e => e.querySelector('.app-checkin-name [translate=no]').textContent.trim())")
            before = b.js(order_js)
            b.click('[data-roster-team="outside"]')
            r.check(b.js(visible_js) == ["Invented Eli", "Invented Finn", "Invented Gus"], "Outside teams did not show just Visitors and Rovers")
            b.type("#roster-q", "gUs")
            typed_field(r, b, "#roster-q", "gUs")
            r.check(b.js(visible_js) == ["Invented Gus"] and not b.exists('[data-walkin-fold][open]')
                    and b.js("return document.querySelector('#walkin-q').value === '' && !document.querySelector('[data-walkin-results]')"),
                    "searching the roster should narrow it live, not search for someone to add")
            picture(b, "05a-filter", "#roster-q", 70)
            b.click(f'[data-roster-team="{kept["teams"]["Visitors"]}"]')
            r.check(b.js(visible_js) == [] and b.text('[data-roster-result]') == 'No matches on this roster.',
                    "the team and name should filter together")
            b.click('[data-roster-team="all"]')
            field = b.find("#roster-q")
            b.click(field)
            b._call("POST", f"/element/{field[b.ELEMENT]}/value", {"text": "\ue010" + "\ue003" * 3})  # End, Backspace × 3: real input events
            b.wait("return document.querySelector('#roster-q').value === '' && document.querySelectorAll('[data-checkin-row]:not([hidden])').length === 7",
                   5, "all seven signed-up players after clearing the search")
            r.check(b.js(order_js) == before, "filtering the roster reordered the waitlist")
            open_roster_fold(b, "[data-checkin-queue]")
            first_team = f'[data-waiting-team="{before[0]}"]'
            warning = f'#seat-{before[0]}'
            r.check(b.text(warning) == "Visitors limit: 2 → 3 · Session limit: 8 → 9",
                    "the full team grows even while Rovers has room")
            b.select(first_team, kept["teams"]["Rovers"])
            r.check(b.text(warning) == "", "a team with room should not show a limit increase")
            b.select(first_team, kept["teams"]["Visitors"])
            r.check(b.js(order_js) == before and counts() == "Blue 2/2, White 2/2, Visitors 2/2, Rovers 1/2",
                    "previewing a seat must not move anybody or change capacity")
        listed = b.js("return [...document.querySelectorAll('[data-checkin-waiting] li')].map((li) => li.querySelector('span').textContent.trim() + ' — '"
                      " + (li.querySelector('[data-checkin-waiting-for]')?.textContent.trim() || 'no team') + ' — seat in: '"
                      " + (li.querySelector('[data-waiting-team]')?.selectedOptions[0]?.textContent.trim() || 'nothing to choose'))")
        r.note("the roster's waiting players: " + " | ".join(listed))
        r.check(len(listed) == 3 and all(" — waiting for Visitors — seat in: Visitors" in line for line in listed[:2])
                and listed[0].startswith("Guest Wait") and listed[1].startswith("Guest Second")
                and " — waiting for Blue / White — seat in: Blue" in listed[2],
                "the roster should say which team each waiter waits for, and offer to seat them there first")
        picture(b, "05-roster", "[data-checkin-waiting]", 70)
        # A place opens in White, one of the club's own: it goes to the account, which asked for Blue. The names came first, and wait on.
        take_off("Invented Dan")
        seen, people = page(a), people_on_page(a)
        r.note("after Invented Dan was taken off White: teams " + counts() + " · waiting: " + lines() + " · the account's line: " + " / ".join(seen["lines"]))
        r.check(any(line.startswith("You're in: White.") for line in seen["lines"]),
                "the place that opened in White should go to the account that waits for the club's teams")
        r.check(lines() == "Guest Wait:Visitors, Guest Second:Visitors" and waiting_heads(people) == {"Waiting for Visitors (2)": ["Guest Wait", "Guest Second"]},
                "the two names, who came first, should still wait for Visitors")
    r.step("Waiting: the roster says which team each waiter waits for; a place that opens in White goes to the account, not to the names who came first", b, on_roster, full=True)

    def visitors_place():
        roster()
        take_off("Invented Eli")
        first, last = page(v), page(w)
        r.note("after Invented Eli was taken off Visitors: teams " + counts() + " · waiting: " + lines()
               + " · the first phone's line: " + " / ".join(first["lines"]) + " · the second phone's line: " + " / ".join(last["lines"]) + " · its buttons: " + ", ".join(last["mine"]))
        r.check(any(line.startswith("Guest Wait is in: Visitors.") for line in first["lines"]), "the place that opened in Visitors should go to the first of its line")
        r.check(any(line.startswith("Guest Second is number 1 on the waitlist for Visitors.") for line in last["lines"]), "the second name should now be first in the line")
        r.check(lines() == "Guest Second:Visitors" and counts() == "Blue 2/2, White 2/2, Visitors 2/2, Rovers 1/2", "the database should hold one waiter, for Visitors")
        picture(w, "06-moved-up")
        # The waiter is offered the team that has a place, and takes it.
        rovers = kept["teams"]["Rovers"]
        fine, said = act(c, w, lambda: w.click(f'[data-player-line] [data-session-action="join_team"][data-team-id="{rovers}"]'))
        r.check(fine and said == "Guest Second is in.", "a waiter who joins a team with a place should be seated: " + said)
        clear_bar(c, w)
        after = w.js(LISTS_JS)
        r.note("after the waiter joined Rovers: teams " + counts() + " · waiting: " + lines() + " · the phone's line: " + " / ".join(after["lines"]))
        r.check(any(line.startswith("Guest Second is in: Rovers.") for line in after["lines"]) and lines() == "nobody"
                and counts() == "Blue 2/2, White 2/2, Visitors 2/2, Rovers 2/2", "the waiter should be in Rovers, and nobody should wait")
    r.step("Waiting: a place that opens in Visitors goes to the first of its line; the next waiter joins the team that still has a place", b, visitors_place, full=True)

    def in_chinese():
        seen = page(w, "zh")
        note = w.text("[data-session-wait-note]") or ""
        r.note("every team is full now. In Chinese the form for another name offers: " + ", ".join(seen["buttons"]) + " · under the sign-up: " + note)
        r.check(seen["buttons"] == [queue_label("Visitors", True), queue_label("Rovers", True)], "in Chinese, a typed name should be offered the two lines")
        r.check(note.replace(" ", "") == "满了的队有自己的候补名单。CalBlue自己的队共用一个候补名单。", "the sentence about a full team's waitlist is not in Chinese")
        # One more name waits, so that the page lists a line in Chinese too.
        if w.exists("details[data-session-another]:not([open])"):
            w.click("details[data-session-another] > summary")
        w.type("#session-name", "Guest Third")
        if FEATURES["player_choices"]:
            r.check(w.text("[data-session-eligibility] [data-session-outside]") == "外队仅可候补", "full teams were advertised as available places")
            player_choice(r, w, "[data-session-name-form]", kept["teams"]["Rovers"], queue_label("Rovers", True), queued=0)
        fine, said = act(c, w, lambda: w.click(f'[data-name-wait="{kept["teams"]["Rovers"]}"]'))
        r.check(fine and said.replace(" ", "") == "Rovers暂时没有空位。GuestThird在候补第1位，有空位时会自动补上。", "what the page says about the wait is not in Chinese: " + said)
        clear_bar(c, w)
        after, people = w.js(LISTS_JS), people_on_page(w)
        r.note("in Chinese, this phone's lines: " + " / ".join(after["lines"]) + " · who waits: " + json.dumps(waiting_heads(people), ensure_ascii=False)
               + " · headings: " + ", ".join(head for head in people if "候补" in head))
        r.check(any(line.replace(" ", "").startswith("GuestThird在Rovers的候补第1位。") for line in after["lines"]), "the waiter's own line is not in Chinese")
        r.check(any(head.replace(" ", "") == "Rovers的候补（1）" for head in people), "the heading of the line is not in Chinese")
        left = w.js(LEFT_ENGLISH_JS)
        r.check(not left, "text of the page is still English for a Chinese reader: " + " / ".join(left[:6]))
        picture(w, "07-zh")
        w.get(APP_LISTS + "?lang=en#/sessions")
    r.step("Waiting: the lines, the sentence about them and a waiter's own line in Chinese", w, in_chinese, full=True)
    lists_rule(c, False)


JOURNEYS = [("Organiser", "An organiser signs in with the email link and sets the club up", organiser, (), "sessions"),
            ("Member", "A member signs in with the code and signs up", member, ("sessions",), "member"),
            ("Guests", "Two phones without accounts add names; the waitlist moves", guests, ("sessions", "member"), "guests"),
            ("Run", "The organiser runs the pickup: moves, adds, check-in, finish, report", run_session, ("member", "guests"), "run"),
            ("Admins", "An admin gives and takes away the admin role", admins, ("sessions", "member"), "admins"),
            ("Weekly", "Next week's pickup from a copy; a session called off", weekly, ("run",), "weekly"),
            ("Code", "The link opens in the wrong browser; the code signs in", wrong_browser, (), "code"),
            ("On", "The screens switched on for everyone", switched_on, (), "on"),
            ("Chinese", "A phone reads the app in Chinese and signs up by name", chinese, ("weekly",), "chinese"),
            ("Newcomer", "A new member signs up with one field, as shipped", newcomer, ("weekly",), "newcomer"),
            ("League", "Two new members find themselves in the league; photos on the list", league, ("weekly",), "league"),
            ("Password", "Accounts with a password: create, confirm, sign in, set one later", password, (), "password"),
            ("Presets", "An admin keeps a session as a preset and starts a draft from it", presets_journey, ("weekly",), "presets"),
            ("Lists", "The club's own lists are for registered players; a name is for another club's team", lists_journey, ("presets",), "lists"),
            ("Photographers", "A member asks to be a photographer; an admin approves, removes, declines and gives the role", photographers_journey, ("admins",), "photographers"),
            ("Tutorial", "The photographers' tutorial, in Chinese: the pictures it shows", tutorial_journey, ("photographers",), "tutorial"),
            ("Site", "The public site's menu at four widths, and its way into the app", site, (), "site")]
# Only the journeys whose feature this tree carries.
JOURNEYS = [journey for journey in JOURNEYS
            if FEATURES.get({"Newcomer": "first_name", "League": "league", "Password": "passwords",
                             "Presets": "presets", "Lists": "account_lists", "Photographers": "photographers",
                             "Tutorial": "public_albums"}.get(journey[0], ""), True)]
if FEATURES["game_kit"]:
    JOURNEYS.append(("Kit", "A game's kit colour: asked in the form and at publication, and said on the game's page", kit_journey, ("sessions",), "kit"))
if FEATURES["team_waiting"]:
    JOURNEYS.append(("Waiting", "A full team has its own waitlist: names wait for another club's team, an account for the club's own", waiting_journey, ("sessions", "member"), "waiting"))
if RUN_INTRO and FEATURES["report_outside"] and FEATURES["names_db"]:
    JOURNEYS.append(("Intro", "The pictures of the introduction for the other clubs' captains, in Chinese", intro_journey, ("sessions",), "intro"))


def run(stack, out):
    out.mkdir(parents=True, exist_ok=True)
    work = out.parent / "e2e-work"
    shutil.rmtree(work, ignore_errors=True)
    work.mkdir(parents=True)
    report = Report(out)
    children, c = [], None
    try:
        print("machine:", sh(["node", "--version"], check=False).strip(), "·", time.strftime("%Y-%m-%d %H:%M %Z"), "· TZ", os.environ.get("TZ"))
        chrome = browser_tests.find_browser()
        print("browser:", browser_tests.browser_version(chrome), "at", chrome)
        facts = stack_facts(stack)
        install(facts)
        start_store(facts)
        children.append(start_proxy(work, facts["api"]))
        print("features of this tree:", ", ".join(f"{name} {'yes' if on else 'no'}" for name, on in FEATURES.items()))
        if FEATURES["league"]:
            start_league_photos(work)
        for name, port, on in (("site", 8080, False), ("site-on", 8091, True)):
            (work / name).mkdir()
            # The first copy has sign-in with a password on; the second is as shipped, with the sessions on.
            build_site(work / name, facts["key"], on, passwords_on=not on)
            serve(work / name, port)
        children.append(start_chromedriver(9515))
        c = Ctx(report, facts, "http://127.0.0.1:9515", chrome)
        warm_up(c)
        for code, title, journey, needs, leaves in JOURNEYS:
            report.start(code, title)
            missing = [need for need in needs if need not in c.done]
            if missing:
                report.unrun[code] = "it builds on what an earlier journey did not finish (" + ", ".join(missing) + ")"
                print(f"     (not run: {report.unrun[code]})")
                continue
            try:
                journey(c)
                c.done.add(leaves)
            except Stop:
                print(f"     (the rest of “{code}” was not run)")
            except Exception as error:  # noqa: BLE001
                report.unrun[code] = f"{type(error).__name__}: {str(error)[:300]}"
                print(f"     JOURNEY {code} stopped outside a step: {report.unrun[code]}")
    except Exception as error:  # noqa: BLE001
        print(f"VERDICT e2e-setup FAIL {type(error).__name__}: {str(error)[:900]}")
    finally:
        try:
            report.write()
            print((out / "report.md").read_text())
        except Exception as error:  # noqa: BLE001
            print("the report could not be written:", error)
        for browser in (c.browsers.values() if c else []):
            browser.quit()
        for child in children:
            child.terminate()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("configure").add_argument("stack", type=pathlib.Path)
    runner = commands.add_parser("run")
    runner.add_argument("--stack", type=pathlib.Path, required=True)
    runner.add_argument("--out", type=pathlib.Path, required=True)
    args = parser.parse_args()
    if args.command == "configure":
        configure(args.stack)
    else:
        run(args.stack, args.out)


if __name__ == "__main__":
    main()
