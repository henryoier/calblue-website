#!/usr/bin/env python3
"""Put the photos of shared Google Drive folders into gallery albums.

This is the importer of migration 0022 (supabase/0022-gallery-imports.md). A photographer hands
over the link of a Drive folder on an album's page in the members app. This script, run by
.github/workflows/import-gallery-photos.yml (which the database starts when an import is asked
for: migration 0023), takes each import that waits and does for the folder's photos what the
photographer's browser does for files that are chosen:

  * it lists the folder and takes the files the album does not hold yet, in the order of
    their names;
  * a JPEG keeps its picture data byte for byte. Only what is beside the picture is left out
    (where and when it was taken, the camera, comments, a preview, anything appended), exactly
    as app/js/photo-files.js does it. A picture of another kind is saved as a JPEG of its size;
  * a small copy is made for the pages that show many;
  * both copies are put into the media bucket through links the database signs, and the
    database is told which arrived.

It holds its secrets in the environment and never prints them:

    GALLERY_IMPORT_TOKEN          lets it take imports from the database, which keeps its SHA-256
    GOOGLE_DRIVE_SERVICE_ACCOUNT  the key file (JSON) of a service account of the club's Google
                                  Cloud project. The importer signs in to Drive with it. The
                                  account has no role and is given no file: signed in, it reads
                                  what is shared with "Anyone with the link", and nothing else
    GOOGLE_DRIVE_API_KEY          a Google API key that may use the Drive API. It reads the same
                                  folders without signing in. It is used when there is no
                                  service account, or when signing in fails

One of the two for Drive is enough. Signed in is the way that works for a large folder: read with
a key alone, Drive turns a machine away after about three minutes (see below); signed in, three
runners read for ten minutes each and were refused nothing (measured 2026-12-11).

It holds no account of the club's site and not the bucket's key. Its output is public (the log of
a workflow run): it prints counts and reasons, and no folder, no file name, no link.

Drive does not always hand a file over. Read with an API key alone, a machine that has read
files for about three minutes is turned away for longer than six (measured 2026-12-11: seven
runs of seven, HTTP 403 with a page for people). A file that is not handed over for a reason
that passes is asked for again, and is not passed over as unreadable. When Drive stays closed to
a run, what is ready is put and the import is left as it is: a later run goes on where this one
stopped, so the photos keep the order of their names. A run that Drive hands nothing at all ends
the import as failed, with the reason; asking for the folder again goes on where it stopped.

    python3 scripts/import_gallery_photos.py             take every import that waits
    python3 scripts/import_gallery_photos.py --waiting   print waiting=true or waiting=false

Pictures need Pillow (and pillow-heif for HEIC, where it is installed). Listing, the cleaning
of a JPEG and --waiting need nothing but Python.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import io
import json
import math
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
AGENT = "CalBlueGalleryImport/1.0 (+https://calbluefc.com/)"
DRIVE = "https://www.googleapis.com/drive/v3"
FOLDER = "application/vnd.google-apps.folder"
# As app/js/photo-files.js: the two copies' largest sizes in bytes, the small copy's longer side,
# and the JPEG qualities of the small copy and of a picture that is saved as a JPEG.
LIMITS = {"full": 41943040, "thumb": 2097152, "side": 1200, "quality": 86, "converted": 92}
BATCH = 4            # photos made ready before numbers are asked for
MOST_FILES = 5000    # of one folder
MOST_NOTES = 50      # files named to the photographer as not added
WORD_EVERY = 90      # seconds: the database hears of an import at work at least this often
BUSY_PAUSES = (5, 30, 90)   # seconds before a file that Drive did not hand over is asked for again
DOWNLOAD_SECONDS = 240      # one file's bytes are waited for this long, and no longer
SIGN_IN = "https://oauth2.googleapis.com/token"                    # where a service account signs in
SCOPE = "https://www.googleapis.com/auth/drive.readonly"           # what it asks for: to read, and nothing else
PHOTO_NAMES = (".jpg", ".jpeg", ".png", ".heic", ".heif", ".webp")
IDENTIFIER = re.compile(r"^[A-Za-z0-9_-]{10,100}$")
RESOURCE_KEY = re.compile(r"^[A-Za-z0-9_-]{1,100}$")
REFUSAL = re.compile(r"^gallery_[a-z_]{1,40}$")
# Why an import cannot go on, by what the database refused.
PROBLEMS = {"gallery_import_not_allowed": "not_allowed", "gallery_full": "album_full",
            "gallery_too_many_uploads": "too_many_uploads", "gallery_storage_missing": "storage_missing"}


class Problem(Exception):
    """An import that cannot go on, with the reason the album's page reads."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


class Skip(Exception):
    """A file that is not added, with the reason the album's page reads."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


class Busy(Exception):
    """Drive did not hand a file over, for a reason that passes: it was not reached, was busy, or
    limits how much is read. `status` is the HTTP status, or 0 when no whole answer came in time."""

    def __init__(self, status: int):
        super().__init__(str(status))
        self.status = status


class Refused(Exception):
    """The database refused a call. `code` is the refusal's name (gallery_conflict, ...), or http_<status>."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


# ---- A JPEG's bytes: the same reading as photoJpeg in app/js/photo-files.js -------------------

def _exif_orientation(data: bytes, start: int, end: int) -> int:
    """Which way up the picture is (1 to 8), from the Exif part that starts at `start`. 1 when it does not say."""
    tiff = start + 10   # marker (2), length (2), "Exif\0\0" (6)
    if end - tiff < 14:
        return 1
    if data[tiff:tiff + 2] == b"II":
        order = "little"
    elif data[tiff:tiff + 2] == b"MM":
        order = "big"
    else:
        return 1

    def u16(at: int) -> int:
        return int.from_bytes(data[at:at + 2], order)

    def u32(at: int) -> int:
        return int.from_bytes(data[at:at + 4], order)

    if u16(tiff + 2) != 42:
        return 1
    offset = u32(tiff + 4)
    if offset < 8 or tiff + offset + 2 > end:
        return 1
    directory = tiff + offset
    for index in range(u16(directory)):
        entry = directory + 2 + index * 12
        if entry + 12 > end:
            return 1
        if u16(entry) != 0x0112:
            continue
        value = u16(entry + 8)
        return value if u16(entry + 2) == 3 and u32(entry + 4) == 1 and 1 <= value <= 8 else 1
    return 1


def _orientation_part(orientation: int) -> bytes:
    """The one fact beside the picture that is written back: which way up it is."""
    return bytes([0xFF, 0xE1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00,     # APP1, 34 bytes, "Exif\0\0"
                  0x4D, 0x4D, 0x00, 0x2A, 0x00, 0x00, 0x00, 0x08,                 # big-endian TIFF; the directory is at 8
                  0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00,   # Orientation, a short
                  0x00, 0x00, 0x00, 0x00])                                        # no further directory


def _kept(data: bytes, marker: int, start: int, end: int) -> bool:
    """Whether a part before the picture data is kept: everything the picture is decoded with;
    of what describes it, only the colour profile and Adobe's colour note."""
    if marker == 0xE0:
        return data[start + 4:start + 9] == b"JFIF\0"            # not JFXX: that is a preview
    if marker == 0xE2:
        return data[start + 4:start + 16] == b"ICC_PROFILE\0"    # not MPF: that lists appended pictures
    if marker == 0xEE:
        return data[start + 4:start + 9] == b"Adobe"
    if 0xE1 <= marker <= 0xEF or marker == 0xFE:
        return False                                             # Exif, XMP, IPTC, maker's parts, comments
    return end > start


def jpeg_clean(data) -> dict | None:
    """What the gallery keeps of a JPEG: {"width", "height", "orientation", "bytes", "dropped"}.

    `width` and `height` are as the picture is shown (turned by its orientation). `bytes` is the
    cleaned file; `dropped` is how many bytes shorter it is than the file. None when the bytes are
    not a whole JPEG. The cleaned file is, byte for byte, what photoJpeg's parts are together.
    """
    if not isinstance(data, (bytes, bytearray)):
        return None
    data = bytes(data)
    total = len(data)
    if total < 4 or data[0] != 0xFF or data[1] != 0xD8:
        return None
    head = []            # (start, end, the JFIF part or not)
    at, frame, orientation, scan = 2, None, 1, -1
    while at + 1 < total:
        if data[at] != 0xFF:
            return None
        marker = data[at + 1]
        while marker == 0xFF and at + 2 < total:     # fill bytes before a marker
            at += 1
            marker = data[at + 1]
        if marker in (0xD8, 0xD9, 0x00, 0xFF):
            return None
        if 0xD0 <= marker <= 0xD7 or marker == 0x01:  # markers that stand alone
            at += 2
            continue
        if at + 4 > total:
            return None
        length = (data[at + 2] << 8) | data[at + 3]
        end = at + 2 + length
        if length < 2 or end > total:
            return None
        if marker == 0xDA:                            # the picture data starts here
            scan, at = at, end
            break
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
            if frame or length < 8:
                return None
            frame = ((data[at + 7] << 8) | data[at + 8], (data[at + 5] << 8) | data[at + 6])   # width, height
        if marker == 0xE1 and orientation == 1 and data[at + 4:at + 10] == b"Exif\0\0":
            orientation = _exif_orientation(data, at, end)
        if _kept(data, marker, at, end):
            head.append((at, end, marker == 0xE0))
        at = end
    if scan < 0 or not frame or frame[0] < 1 or frame[1] < 1:
        return None
    # The picture data: bytes in which 0xFF is followed by 0x00 or a restart marker. Other parts
    # may stand between two scans. It ends at the end-of-image marker; what follows is left out.
    finish = -1
    while at < total:
        at = data.find(b"\xff", at)
        if at < 0 or at + 1 >= total:
            return None
        following = data[at + 1]
        if following == 0x00 or 0xD0 <= following <= 0xD7:
            at += 2
            continue
        if following == 0xFF:
            at += 1
            continue
        if following == 0xD9:
            finish = at + 2
            break
        if following == 0xD8 or at + 4 > total:
            return None
        length = (data[at + 2] << 8) | data[at + 3]
        if length < 2 or at + 2 + length > total:
            return None
        at += 2 + length
    if finish < 0:
        return None     # cut off before its end
    # SOI; the JFIF part where there is one; which way up; the other kept parts; the picture data.
    parts = [data[0:2]]
    parts += [data[start:end] for start, end, first in head if first]
    if orientation != 1:
        parts.append(_orientation_part(orientation))
    parts += [data[start:end] for start, end, first in head if not first]
    parts.append(data[scan:finish])
    cleaned = b"".join(parts)
    width, height = frame
    turned = orientation >= 5
    return {"width": height if turned else width, "height": width if turned else height, "orientation": orientation,
            "bytes": cleaned, "dropped": total - len(cleaned)}


def small_size(width, height, side: int = LIMITS["side"]):
    """The size of the small copy: its longer side at most 1200, never larger than the picture."""
    if not (isinstance(width, (int, float)) and isinstance(height, (int, float)) and math.isfinite(width) and math.isfinite(height)
            and width >= 1 and height >= 1):
        return None
    scale = min(1, side / max(width, height))
    # Rounded as the browser rounds: a half goes up.
    return max(1, math.floor(width * scale + 0.5)), max(1, math.floor(height * scale + 0.5))


# ---- Names and files --------------------------------------------------------------------------

def name_order(name: str) -> list:
    """A key that puts names in the order people read them: IMG_2 before IMG_10, whatever the case."""
    return [int(piece) if index % 2 else piece.casefold() for index, piece in enumerate(re.split(r"(\d+)", name))]


def shown_name(name) -> str:
    """A file's name as the album's page may show it: one line, at most 200 characters."""
    text = re.sub(r"[\x00-\x1f\x7f-\x9f]+", " ", name if isinstance(name, str) else "").strip()[:200].strip()
    return text or "(no name)"


def looks_like_photo(item: dict) -> bool:
    mime = item.get("mime") or ""
    return mime.startswith("image/") or (item.get("name") or "").lower().endswith(PHOTO_NAMES)


def api(root: Path) -> tuple[str, str]:
    """The database's address and the key every visitor uses, as the members app has them."""
    config = (root / "app" / "config.js").read_text(encoding="utf-8")
    url = re.search(r'export const SUPABASE_URL = "(https://[a-z0-9.-]+)";', config)
    key = re.search(r'export const SUPABASE_ANON_KEY = "([^"]+)";', config)
    if not url or not key:
        raise ValueError("app/config.js does not name the database's address and public key")
    return url[1], key[1]


# ---- Requests ---------------------------------------------------------------------------------

def fetch(method: str, url: str, headers: dict | None = None, body: bytes | None = None, timeout: int = 60, most: int | None = None,
          clock=time.monotonic):
    """One request: (status, body). Status 0 when the other side was not reached, or its answer
    was not whole within `timeout` seconds. It never raises and never prints. With `most`, at
    most one byte more than that is read."""
    request = urllib.request.Request(url, data=body, method=method, headers={"User-Agent": AGENT, **(headers or {})})
    late = clock() + timeout
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            # Read piece by piece: an answer that only trickles in is given up when the time is over.
            pieces, size, limit = [], 0, (most + 1 if most else None)
            while limit is None or size < limit:
                if clock() > late:
                    return 0, b""
                piece = response.read(1048576 if limit is None else min(1048576, limit - size))
                if not piece:
                    break
                pieces.append(piece)
                size += len(piece)
            return response.status, b"".join(pieces)
    except urllib.error.HTTPError as error:
        try:
            return error.code, error.read(65536)
        except Exception:
            return error.code, b""
    except Exception:
        return 0, b""


def patient(call, sleep=time.sleep, pauses=(2, 6)):
    """A request made again, twice at most, when the other side was not reached, was busy, or failed."""
    answer = call()
    for pause in pauses:
        if answer[0] not in (0, 429, 500, 502, 503, 504):
            break
        sleep(pause)
        answer = call()
    return answer


def read_json(body: bytes):
    try:
        return json.loads(body.decode("utf-8"))
    except Exception:
        return None


class Database:
    """The club's database, asked as any visitor asks it. The importer's calls carry its token."""

    def __init__(self, url: str, key: str, token: str | None = None, fetch=fetch, sleep=time.sleep):
        self.url, self.key, self.token, self.fetch, self.sleep = url.rstrip("/"), key, token, fetch, sleep

    def call(self, name: str, **arguments):
        if self.token is not None and name != "gallery_import_waiting":
            arguments = {"p_token": self.token, **arguments}
        body = json.dumps(arguments).encode("utf-8")
        headers = {"apikey": self.key, "Authorization": f"Bearer {self.key}", "Content-Type": "application/json", "Accept": "application/json"}
        status, answer = patient(lambda: self.fetch("POST", f"{self.url}/rest/v1/rpc/{name}", headers, body, 60), self.sleep)
        if status == 200:
            return read_json(answer)
        said = read_json(answer)
        message = said.get("message") if isinstance(said, dict) else None
        raise Refused(message if isinstance(message, str) and REFUSAL.match(message) else f"http_{status}")


# ---- Signing in to Google as a service account, with nothing but Python -----------------------
# A service account signs a short statement (who it is, what it asks for, until when) with its
# private key, RS256, and Google gives an access token for it. The key file holds an RSA key as
# PEM; its numbers are read from the DER inside, and the signature is one modular power.

_SHA256_INFO = bytes.fromhex("3031300d060960864801650304020105000420")   # DigestInfo of SHA-256 (RFC 8017, 9.2)
_RSA = bytes.fromhex("2a864886f70d010101")                                # the object identifier of an RSA key


def _element(data: bytes, at: int) -> tuple[int, int, int]:
    """One DER element: (its tag, where its content starts, where it ends)."""
    if at + 2 > len(data):
        raise ValueError("cut off")
    tag, length, start = data[at], data[at + 1], at + 2
    if length & 0x80:
        count = length & 0x7F
        if not 1 <= count <= 4 or start + count > len(data):
            raise ValueError("a length that cannot be read")
        length, start = int.from_bytes(data[start:start + count], "big"), start + count
    if start + length > len(data):
        raise ValueError("cut off")
    return tag, start, start + length


def _inside(data: bytes, start: int, end: int) -> list[tuple[int, int, int]]:
    found, at = [], start
    while at < end:
        tag, begins, ends = _element(data, at)
        found.append((tag, begins, ends))
        at = ends
    return found


def rsa_key(pem: str) -> tuple[int, int, int]:
    """(n, e, d) of an RSA private key as Google hands it out: PEM, PKCS#8 ("BEGIN PRIVATE KEY")
    or PKCS#1 ("BEGIN RSA PRIVATE KEY"). Raises ValueError for anything else. What it raises
    names nothing of the key."""
    found = re.search(r"-----BEGIN (RSA )?PRIVATE KEY-----(.+?)-----END (RSA )?PRIVATE KEY-----", pem if isinstance(pem, str) else "", re.S)
    if not found:
        raise ValueError("no private key")
    try:
        der = base64.b64decode(re.sub(r"\s+", "", found[2]), validate=True)
    except ValueError:
        raise ValueError("not a key") from None
    tag, start, end = _element(der, 0)
    if tag != 0x30:
        raise ValueError("not a key")
    parts = _inside(der, start, end)
    if not found[1]:
        # PKCS#8: a version, what kind of key it is, and the key itself inside an octet string.
        if len(parts) < 3 or parts[2][0] != 0x04 or _RSA not in der[parts[1][1]:parts[1][2]]:
            raise ValueError("not an RSA key")
        der = der[parts[2][1]:parts[2][2]]
        tag, start, end = _element(der, 0)
        if tag != 0x30:
            raise ValueError("not a key")
        parts = _inside(der, start, end)
    numbers = [int.from_bytes(der[begins:ends], "big") for tag, begins, ends in parts if tag == 0x02]
    if len(numbers) < 4 or numbers[0] != 0:
        raise ValueError("not an RSA key")
    n, e, d = numbers[1:4]
    if n.bit_length() < 2040 or e < 3 or d < 3:
        raise ValueError("a key that is too short")
    return n, e, d


def rs256(message: bytes, key: tuple[int, int, int]) -> bytes:
    """The signature of `message`: RSASSA-PKCS1-v1_5 with SHA-256. It is checked with the public
    half before it is given out."""
    n, e, d = key
    size = (n.bit_length() + 7) // 8
    digest = hashlib.sha256(message).digest()
    padded = b"\x00\x01" + b"\xff" * (size - len(_SHA256_INFO) - len(digest) - 3) + b"\x00" + _SHA256_INFO + digest
    wanted = int.from_bytes(padded, "big")
    signed = pow(wanted, d, n)
    if pow(signed, e, n) != wanted:
        raise ValueError("the signature does not verify")
    return signed.to_bytes(size, "big")


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


class Account:
    """The club's service account. `bearer()` gives an access token for reading Drive, signing in
    when there is none or the one there is runs out. Raises ValueError when `text` is not the key
    file of a service account."""

    def __init__(self, text: str, address: str = SIGN_IN, fetch=fetch, sleep=time.sleep, clock=time.time):
        details = read_json(text.encode("utf-8")) if isinstance(text, str) else None
        if not isinstance(details, dict) or details.get("type") != "service_account":
            raise ValueError("not the key file of a service account")
        email = details.get("client_email")
        if not isinstance(email, str) or not re.fullmatch(r"[a-z0-9-]{1,64}@[a-z0-9.-]{1,128}\.gserviceaccount\.com", email):
            raise ValueError("no service account's address")
        # The statement is signed for Google's own address and sent nowhere else, whatever the file names.
        if details.get("token_uri") not in (None, SIGN_IN):
            raise ValueError("another place to sign in than Google's")
        self.email, self.key = email, rsa_key(details.get("private_key"))
        self.address, self.fetch, self.sleep, self.clock = address, fetch, sleep, clock
        self.token, self.until, self.failed, self.problem, self.signed_in = "", 0.0, None, "", 0

    def forget(self) -> None:
        """The token was not taken: the next request signs in again."""
        self.token, self.until = "", 0.0

    def bearer(self) -> str:
        """An access token that is good for five minutes more at least. "" when signing in failed:
        `problem` then says why, and it is not tried again for a minute."""
        now = self.clock()
        if self.token and now < self.until - 300:
            return self.token
        if self.failed is not None and now < self.failed + 60:
            return ""
        head = _b64url(json.dumps({"alg": "RS256", "typ": "JWT"}, separators=(",", ":")).encode("utf-8"))
        issued = int(now) - 10      # a clock that is a little ahead of Google's
        claims = _b64url(json.dumps({"iss": self.email, "scope": SCOPE, "aud": SIGN_IN, "iat": issued, "exp": issued + 3600},
                                    separators=(",", ":")).encode("utf-8"))
        signature = _b64url(rs256(f"{head}.{claims}".encode("ascii"), self.key))
        body = urllib.parse.urlencode({"grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
                                       "assertion": f"{head}.{claims}.{signature}"}).encode("ascii")
        status, answer = patient(lambda: self.fetch("POST", self.address, {"Content-Type": "application/x-www-form-urlencoded"}, body, 60), self.sleep)
        said = read_json(answer)
        said = said if isinstance(said, dict) else {}
        token, lasts = said.get("access_token"), said.get("expires_in")
        if status == 200 and isinstance(token, str) and re.fullmatch(r"[A-Za-z0-9._~+/=-]{20,4096}", token):
            self.token = token
            self.until = now + (lasts if isinstance(lasts, int) and not isinstance(lasts, bool) and 60 <= lasts <= 86400 else 3600)
            self.failed, self.problem, self.signed_in = None, "", self.signed_in + 1
            return token
        why = said.get("error")
        self.token, self.until, self.failed = "", 0.0, now
        self.problem = why if isinstance(why, str) and re.fullmatch(r"[a-z_]{1,40}", why) else f"http_{status}"
        return ""


def limited(body: bytes) -> bool:
    """Whether a refusal (HTTP 403) is about how much is asked, and not about the file: Drive
    names a limit, a quota or a rate, or the answer is not Drive's own (a page for people)."""
    said = read_json(body)
    error = said.get("error") if isinstance(said, dict) else None
    if not isinstance(error, dict):
        return True
    reasons = [str(entry.get("reason", "")) for entry in error.get("errors") or [] if isinstance(entry, dict)]
    return any(re.search(r"limit|quota|rate", reason, re.I) for reason in reasons)


class Drive:
    """Google Drive: what is shared with "Anyone with the link". Read signed in as `account`,
    a service account, where there is one; else, or when signing in fails, with the API key."""

    def __init__(self, key: str, base: str = DRIVE, fetch=fetch, sleep=time.sleep, account=None):
        self.key, self.base, self.fetch, self.sleep, self.account = key, base.rstrip("/"), fetch, sleep, account
        self.closed = False     # set when it stopped handing files over to this run
        self.with_key = 0       # requests that went with the key though there is an account

    def _ask(self, path: str, query: dict, headers: dict, timeout: int, most: int | None = None):
        """One request: (status, body). Signed in, it carries the account's token and not the key."""
        token = self.account.bearer() if self.account else ""
        if token:
            url = f"{self.base}{path}?{urllib.parse.urlencode(query)}"
            status, body = self.fetch("GET", url, {**headers, "Authorization": f"Bearer {token}"}, None, timeout, most)
            if status != 401:
                return status, body
            # The token was not taken: sign in again, once.
            self.account.forget()
            token = self.account.bearer()
            if token:
                return self.fetch("GET", url, {**headers, "Authorization": f"Bearer {token}"}, None, timeout, most)
        if not self.key:
            return 401, b""
        if self.account:
            self.with_key += 1
        return self.fetch("GET", f"{self.base}{path}?{urllib.parse.urlencode({**query, 'key': self.key})}", headers, None, timeout, most)

    def _get(self, path: str, query: dict, resource_keys=None, timeout: int = 60, most: int | None = None):
        headers = {}
        if resource_keys:
            headers["X-Goog-Drive-Resource-Keys"] = ",".join(f"{identifier}/{key}" for identifier, key in resource_keys)
        return patient(lambda: self._ask(path, query, headers, timeout, most), self.sleep)

    def files(self, folder: str, resource_key: str | None = None) -> list[dict]:
        """A folder's own entries: [{"id", "name", "mime", "size", "resource_key"}]. Raises Problem:
        folder_not_shared (it cannot be read without signing in, or is not there), not_a_folder,
        drive_refused (the key, or a quota), drive_unreachable."""
        keys = [(folder, resource_key)] if resource_key else None
        status, body = self._get(f"/files/{folder}", {"fields": "id,mimeType", "supportsAllDrives": "true"}, keys)
        if status == 404:
            raise Problem("folder_not_shared")
        if status in (400, 401, 403, 429):
            raise Problem("drive_refused")
        described = read_json(body) if status == 200 else None
        if not isinstance(described, dict):
            raise Problem("drive_unreachable")
        if described.get("mimeType") != FOLDER:
            raise Problem("not_a_folder")
        found, page = [], None
        while len(found) < MOST_FILES:
            query = {"q": f"'{folder}' in parents and trashed = false", "fields": "nextPageToken,files(id,name,mimeType,size,resourceKey)",
                     "pageSize": "1000", "orderBy": "name", "supportsAllDrives": "true", "includeItemsFromAllDrives": "true"}
            if page:
                query["pageToken"] = page
            status, body = self._get("/files", query, keys)
            if status in (400, 401, 403, 404, 429):
                raise Problem("drive_refused")
            listed = read_json(body) if status == 200 else None
            if not isinstance(listed, dict) or not isinstance(listed.get("files", []), list):
                raise Problem("drive_unreachable")
            for entry in listed.get("files", []):
                if not isinstance(entry, dict) or not isinstance(entry.get("id"), str) or not IDENTIFIER.match(entry["id"]):
                    continue
                size = entry.get("size")
                key = entry.get("resourceKey")
                found.append({"id": entry["id"], "name": entry.get("name") if isinstance(entry.get("name"), str) else "",
                              "mime": entry.get("mimeType") if isinstance(entry.get("mimeType"), str) else "",
                              "size": int(size) if isinstance(size, (str, int)) and str(size).isdigit() else None,
                              "resource_key": key if isinstance(key, str) and RESOURCE_KEY.match(key) else None})
            page = listed.get("nextPageToken")
            if not isinstance(page, str) or not page:
                break
        return found[:MOST_FILES]

    def download(self, item: dict, most: int) -> bytes | None:
        """A file's bytes. None when the file cannot be read as it is: it is gone, it may not be
        downloaded, it is empty or longer than `most`. Raises Busy when Drive did not hand it
        over for a reason that passes. It asks once: whoever calls decides about asking again."""
        headers = {"X-Goog-Drive-Resource-Keys": f"{item['id']}/{item['resource_key']}"} if item.get("resource_key") else {}
        status, body = self._ask(f"/files/{item['id']}", {"alt": "media", "supportsAllDrives": "true"}, headers, DOWNLOAD_SECONDS, most)
        if status == 200:
            if isinstance(item.get("size"), int) and item["size"] <= most and len(body) != item["size"]:
                raise Busy(0)      # not the whole file: the answer broke off
            return body if 0 < len(body) <= most else None
        if status in (0, 408, 429) or status >= 500 or (status == 403 and limited(body)):
            raise Busy(status)
        return None


def put(link: str, data: bytes, fetch=fetch, sleep=time.sleep) -> bool:
    """Put one copy of a photo through its signed link. The link is signed for exactly this size, as a JPEG."""
    status, _ = patient(lambda: fetch("PUT", link, {"Content-Type": "image/jpeg"}, data, 300), sleep)
    return status in (200, 201, 204)


# ---- Pictures: from here on Pillow is needed ---------------------------------------------------

def _jpeg(image, quality: int, subsampling: int) -> bytes:
    out = io.BytesIO()
    image.save(out, "JPEG", quality=quality, optimize=True, subsampling=subsampling)
    return out.getvalue()


def _plain(image, profile):
    """The picture in plain RGB with the web's own colours, on white where it was clear."""
    from PIL import Image
    if image.mode in ("RGBA", "LA", "PA") or (image.mode == "P" and "transparency" in image.info):
        clear = image.convert("RGBA")
        image = Image.alpha_composite(Image.new("RGBA", clear.size, (255, 255, 255, 255)), clear).convert("RGB")
    if profile:
        try:
            from PIL import ImageCms
            if image.mode not in ("RGB", "CMYK", "L"):
                image = image.convert("RGB")
            converted = ImageCms.profileToProfile(image, ImageCms.ImageCmsProfile(io.BytesIO(profile)), ImageCms.createProfile("sRGB"),
                                                  outputMode="RGB")
            if converted is not None:
                return converted
        except Exception:
            pass     # a profile that cannot be read: the picture is taken as it is
    return image.convert("RGB")


def prepare(data: bytes, name: str = "", mime: str = "") -> tuple[bytes, bytes]:
    """Make one file ready: (full, small), both JPEG bytes. A JPEG's full-size copy is its own
    picture data; another kind of picture is saved as a JPEG of its size. Raises Skip:
    not_a_photo, too_large (over 40 MB), too_many_pixels, cannot_convert."""
    from PIL import Image, ImageOps
    if len(data) > LIMITS["full"] * 2:
        raise Skip("too_large")
    cleaned = jpeg_clean(data)
    full = cleaned["bytes"] if cleaned else None
    if full is not None and len(full) > LIMITS["full"]:
        raise Skip("too_large")
    try:
        # A JPEG is read from its cleaned file, so a file that cannot be shown is not put anywhere.
        image = Image.open(io.BytesIO(full if full is not None else data))
        image.load()
    except Image.DecompressionBombError:
        raise Skip("too_many_pixels") from None
    except Exception:
        raise Skip("not_a_photo") from None
    try:
        profile = image.info.get("icc_profile")
        image = _plain(ImageOps.exif_transpose(image), profile)
        if full is None:
            full = _jpeg(image, LIMITS["converted"], 0)
        size = small_size(*image.size)
        small = _jpeg(image if size == image.size else image.resize(size, Image.Resampling.LANCZOS), LIMITS["quality"], 1)
    except Exception:
        raise Skip("cannot_convert") from None
    if len(full) > LIMITS["full"]:
        raise Skip("too_large")
    if len(small) > LIMITS["thumb"]:
        raise Skip("cannot_convert")
    return full, small


def heic() -> bool:
    """Let Pillow read HEIC where pillow-heif is installed. Whether it is."""
    try:
        from pillow_heif import register_heif_opener
        register_heif_opener()
        return True
    except Exception:
        return False


# ---- One import -------------------------------------------------------------------------------

def run_import(job: dict, database, drive, prepare=prepare, put=put, log=print, clock=time.monotonic, until=None,
               batch: int = BATCH, sleep=time.sleep, pauses=BUSY_PAUSES) -> str:
    """Work one import that was taken. How it ended: "done", "failed", "stopped" (or another state
    the database names); "left": the time ran out, or another run has it; or "closed": Drive
    stopped handing files over to this run, and a later run goes on."""
    number = job["import"]
    held = set(job.get("files") or [])

    def finish(status: str, found: int, already: int, skipped: int, problem, notes: list) -> str:
        answer = database.call("finish_gallery_import", p_import=number,
                               p_result={"status": status, "found": found, "already": already, "skipped": skipped, "problem": problem,
                                         "notes": notes[:MOST_NOTES]})
        return answer.get("status", status) if isinstance(answer, dict) else status

    try:
        files = drive.files(job["folder"], job.get("resource_key"))
    except Problem as problem:
        log(f"import: the folder was not read ({problem.code})")
        return finish("failed", 0, 0, 0, problem.code, [])
    files.sort(key=lambda item: (name_order(item["name"]), item["id"]))
    found = len(files)
    waiting = [item for item in files if item["id"] not in held]
    # What the album held before this import began: an import that an earlier run left has added some of the folder's files itself.
    before = job.get("added")
    already = max(0, found - len(waiting) - (before if isinstance(before, int) and before > 0 else 0))
    skipped, notes, ready = 0, [], []
    last_word = clock()

    def skip(item: dict, reason: str) -> None:
        nonlocal skipped
        skipped += 1
        if len(notes) < MOST_NOTES:
            notes.append({"name": shown_name(item["name"]), "reason": reason})

    def word() -> str:
        """Tell the database the import is at work. How the import stands."""
        nonlocal last_word
        answer = database.call("progress_gallery_import", p_import=number, p_found=found, p_already=already)
        last_word = clock()
        return answer.get("status", "") if isinstance(answer, dict) else ""

    def store() -> str:
        """Put what is ready into the album. How the import stands afterwards: "running", or how it ended."""
        nonlocal ready, last_word
        if not ready:
            return "running"
        photos, ready = ready, []
        given = None
        for attempt in range(4):
            try:
                given = database.call("reserve_gallery_import_photos", p_import=number,
                                      p_photos=[{"file": item["id"], "full": len(full), "thumb": len(small)} for item, full, small in photos])
                break
            except Refused as refusal:
                if refusal.code == "gallery_too_many_uploads" and attempt < 3:
                    sleep(20)       # the photographer's own browser is uploading: wait for it
                    continue
                if refusal.code == "gallery_conflict":
                    # The import is over, or another run of the importer has put these files.
                    stands = word()
                    return "left" if stands == "running" else stands
                if refusal.code in PROBLEMS:
                    return finish("failed", found, already, skipped, PROBLEMS[refusal.code], notes)
                raise
        links = {photo["file"]: photo for photo in given["photos"]}
        arrived, failed = [], []
        for item, full, small in photos:
            photo = links[item["id"]]
            if put(photo["full"], full) and put(photo["thumb"], small):
                arrived.append({"number": photo["number"], "file": item["id"]})
            else:
                failed.append(photo["number"])
                skip(item, "cannot_store")
        try:
            answer = database.call("confirm_gallery_import_photos", p_import=number, p_arrived=arrived, p_failed=failed)
        except Refused as refusal:
            if refusal.code != "gallery_conflict":
                raise
            stands = word()
            return "left" if stands == "running" else stands
        last_word = clock()
        stands = answer.get("status", "running") if isinstance(answer, dict) else "running"
        if stands == "running":
            log(f"import: {answer.get('added') if isinstance(answer, dict) else '?'} added so far")
        return stands

    def wanted(item: dict) -> bool:
        """Whether a file is one the importer would read."""
        return item["mime"] != FOLDER and looks_like_photo(item) and not (item["size"] is not None and item["size"] > LIMITS["full"] * 2)

    stands = word()
    if stands != "running":
        return stands
    log(f"import: {found} entries in the folder, {already} already in the album")
    most = LIMITS["full"] * 2
    handed = 0      # answers Drive gave this run about a file: its bytes, or that it cannot be read as it is
    ahead = {}      # a file that was read before its turn, to see whether Drive hands files over at all
    for position, item in enumerate(waiting):
        if until is not None and clock() > until:
            stands = store()
            log("import: out of time; a later run takes it up again")
            return stands if stands != "running" else "left"
        if clock() - last_word > WORD_EVERY:
            stands = word()
            if stands != "running":
                return stands
        if item["mime"] == FOLDER:
            skip(item, "a_folder")
            continue
        if not looks_like_photo(item):
            skip(item, "not_a_photo")
            continue
        if item["size"] is not None and item["size"] > most:
            skip(item, "too_large")
            continue
        closed = None       # the status with which Drive did not hand this file over
        if item["id"] in ahead:
            data = ahead.pop(item["id"])
        else:
            # A file that is not handed over for a passing reason is asked for again. The database hears of the import meanwhile.
            for pause in (*pauses, None):
                try:
                    data, closed = drive.download(item, most), None
                    handed += 1
                    break
                except Busy as busy:
                    closed = busy.status
                    if pause is None:
                        break
                    log(f"import: Drive did not hand a file over (HTTP {closed}); it is asked again in {pause:g} s")
                    stands = word()
                    if stands != "running":
                        return stands
                    sleep(pause)
        if closed is not None:
            # Drive limits how much this machine reads (403, 429): it then refuses most files and now and then lets one
            # through, so no file tells anything about another. The run is over.
            # Otherwise: is it this file, or all of Drive? Another file tells: the next one that waits, or else one the album holds.
            limits = closed in (403, 429)
            later = None if limits else next((other for other in waiting[position + 1:] if wanted(other) and other["id"] not in ahead), None)
            other = None if limits else later or next((other for other in files if other["id"] != item["id"] and wanted(other)), None)
            answers = False
            if other is not None:
                try:
                    read = drive.download(other, most)
                    answers = True
                    handed += 1
                    if later is not None:
                        ahead[other["id"]] = read      # it is not read again when its turn comes
                except Busy as busy:
                    closed = busy.status
            if answers:
                # Drive hands files over: this one is asked for a last time.
                try:
                    data, closed = drive.download(item, most), None
                    handed += 1
                except Busy as busy:
                    log(f"import: one file is not handed over while another is (HTTP {busy.status}); it is passed over")
                    skip(item, "cannot_read")
                    continue
            else:
                drive.closed = True     # to this run: no further import is taken by it
                stands = store()
                if stands != "running":
                    return stands
                if handed:
                    log(f"import: Drive is closed to this run for now (HTTP {closed}); a later run goes on")
                    return "closed"
                # Nothing at all: the import ends, and says why. Asking for the folder again goes on where it stopped.
                log(f"import: Drive handed nothing over to this run (HTTP {closed})")
                return finish("failed", found, already, skipped, "drive_unreachable", notes)
        if data is None:
            skip(item, "cannot_read")
            continue
        try:
            full, small = prepare(data, item["name"], item["mime"])
        except Skip as reason:
            skip(item, reason.code)
            continue
        ready.append((item, full, small))
        if len(ready) >= batch:
            stands = store()
            if stands != "running":
                return stands
    stands = store()
    if stands != "running":
        return stands
    ended = finish("done", found, already, skipped, None, notes)
    log(f"import: {ended}; {skipped} not added")
    return ended


def _where(error: BaseException) -> int:
    """The line of this file where an error came up: enough to find it, and it names nothing."""
    line, step = 0, error.__traceback__
    while step is not None:
        if Path(step.tb_frame.f_code.co_filename).name == Path(__file__).name:
            line = step.tb_lineno
        step = step.tb_next
    return line


def say(line: str) -> None:
    """A line of output, written at once: a run's log shows where a long import is."""
    print(line, flush=True)


def main(argv=None, environ=None, log=say) -> int:
    parser = argparse.ArgumentParser(description="Put the photos of shared Google Drive folders into gallery albums.")
    parser.add_argument("--waiting", action="store_true", help="print waiting=true or waiting=false, and do nothing else")
    parser.add_argument("--root", type=Path, default=ROOT, help="the site's files (the database's address is read from app/config.js)")
    parser.add_argument("--database", help="another database's address, with --database-key (a database on this machine, in tests)")
    parser.add_argument("--database-key", help="that database's public key")
    parser.add_argument("--drive", default=DRIVE, help="another address for the Drive API (a stand-in, in tests)")
    parser.add_argument("--sign-in", default=SIGN_IN, help="another address to sign in at (a stand-in, in tests)")
    parser.add_argument("--minutes", type=float, default=240, help="stop taking photos after this long; a later run goes on")
    parser.add_argument("--pauses", default=",".join(str(pause) for pause in BUSY_PAUSES),
                        help="seconds before a file that Drive did not hand over is asked for again, one after another (shorter in tests)")
    arguments = parser.parse_args(argv)
    environ = os.environ if environ is None else environ
    try:
        pauses = tuple(float(pause) for pause in arguments.pauses.split(",") if pause.strip())
        if len(pauses) > 6 or any(not 0 <= pause <= 600 for pause in pauses):
            raise ValueError("--pauses takes up to six numbers of seconds, each at most 600")
        url, key = (arguments.database, arguments.database_key) if arguments.database and arguments.database_key else api(arguments.root)
    except (OSError, ValueError) as error:
        log(f"import_gallery_photos: {error}")
        return 1
    if arguments.waiting:
        try:
            log("waiting=true" if Database(url, key).call("gallery_import_waiting") is True else "waiting=false")
        except Refused:
            log("waiting=false")
        return 0
    token, drive_key = environ.get("GALLERY_IMPORT_TOKEN", ""), environ.get("GOOGLE_DRIVE_API_KEY", "")
    account_text = environ.get("GOOGLE_DRIVE_SERVICE_ACCOUNT", "")
    if not token or not (drive_key or account_text):
        log("import_gallery_photos: GALLERY_IMPORT_TOKEN is not set, or neither GOOGLE_DRIVE_SERVICE_ACCOUNT nor GOOGLE_DRIVE_API_KEY is; nothing is imported")
        return 0
    account = None
    if account_text:
        try:
            account = Account(account_text, arguments.sign_in)
        except ValueError as error:
            # What is wrong with the key file, in the words of this file: nothing of the key.
            log(f"import_gallery_photos: GOOGLE_DRIVE_SERVICE_ACCOUNT cannot be used ({error})")
            if not drive_key:
                return 1
    try:
        import PIL   # noqa: F401
    except Exception:
        log("import_gallery_photos: Pillow is not installed; nothing is imported")
        return 1
    log(f"import_gallery_photos: HEIC is {'read' if heic() else 'not read (pillow-heif is not installed)'}")
    database, drive = Database(url, key, token), Drive(drive_key, arguments.drive, account=account)
    if account is None:
        log("import_gallery_photos: Drive is read with the key alone, without signing in")
    elif account.bearer():
        log("import_gallery_photos: signed in to Drive as the service account")
    else:
        log(f"import_gallery_photos: signing in to Drive failed ({account.problem}); " + ("it is read with the key" if drive_key else "nothing is imported"))
        if not drive_key:
            return 1
    until = time.monotonic() + arguments.minutes * 60
    taken = 0
    try:
        while time.monotonic() < until:
            job = database.call("claim_gallery_import")
            if not isinstance(job, dict):
                break
            taken += 1
            log(f"import_gallery_photos: import {taken} taken")
            try:
                ended = run_import(job, database, drive, log=log, until=until, pauses=pauses)
            except Refused as refusal:
                # Left as it is: it is taken up again when the database has not heard of it for ten minutes.
                log(f"import_gallery_photos: the database refused a call ({refusal.code}); the import is left for a later run")
                return 1
            log(f"import_gallery_photos: import {taken} ended as {ended}")
            if getattr(drive, "closed", False):
                # Drive is closed to this machine: another import would fare no better. A later run takes them.
                log("import_gallery_photos: Drive is closed to this run; it takes no further import")
                break
    except Refused as refusal:
        log(f"import_gallery_photos: the database refused a call ({refusal.code})")
        return 1
    except Exception as error:   # noqa: BLE001
        # What an error says may hold a file's name or id, and this output is public: only its kind
        # and the line it came up at are printed. The import is left for a later run.
        log(f"import_gallery_photos: stopped by an unexpected {type(error).__name__} at line {_where(error)}; an import that was taken is left for a later run")
        return 1
    if account is not None and drive.with_key:
        log(f"import_gallery_photos: {drive.with_key} request(s) to Drive went with the key, because signing in failed ({account.problem or 'earlier'})")
    log(f"import_gallery_photos: {taken} import(s) taken")
    return 0


if __name__ == "__main__":
    sys.exit(main())
