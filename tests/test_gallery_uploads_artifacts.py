"""Offline contracts for migration 0020 (links for putting photos into the media bucket).

These tests read text and compute signatures. They do not run PostgreSQL: what the functions do
is proved by supabase/tests/0020_gallery_uploads_smoke.sql and scripts/run_db_tests.py against a
throwaway database in CI. That script holds three links signed outside the database; here a
second implementation of the signature recomputes them, after it is held against the example in
the AWS documentation.
"""

import datetime
import hashlib
import hmac
from pathlib import Path
import re
import unittest
import urllib.parse

from scripts import build_migrations, check_sql


ROOT = Path(__file__).resolve().parents[1]
NAME = "0020_gallery_uploads.sql"
FORBIDDEN = "    raise exception 'gallery_forbidden' using errcode = '42501';\n  end if;\n"
CALLER = "  if auth.uid() is null or public.is_photographer() is not true then\n" + FORBIDDEN
SIGNED_IN = "  if auth.uid() is null then\n" + FORBIDDEN
DRAFT = "  if album.published_at is null and public.gallery_editor(album.created_by) is not true then\n" + FORBIDDEN
RESERVE_START = "  if p_album is null or p_photos is null or jsonb_typeof(p_photos) <> 'array'"
CONFIRM_START = "  if p_album is null or p_arrived is null or p_failed is null"
LIST_START = "  if p_album is null then"
SECRET = "  select v.decrypted_secret into secret from vault.decrypted_secrets v where v.name = 'calblue_gallery_storage_secret';\n"
COUNTER = "  update public.gallery_albums a set next_number = first_number + wanted where a.id = p_album;\n"
LOCKED = "  select a.* into album from public.gallery_albums a where a.id = p_album for update;\n"
ARRIVED = "   where p.album_id = p_album and p.number = any(p_arrived) and p.status = 'pending' and p.uploaded_by = auth.uid();\n"
FAILED = "   where p.album_id = p_album and p.number = any(p_failed) and p.status = 'pending' and public.gallery_editor(p.uploaded_by);\n"
READY = ("  select exists (select 1 from public.gallery_storage)\n"
         "     and exists (select 1 from vault.decrypted_secrets v\n"
         "                  where v.name = 'calblue_gallery_storage_secret' and char_length(v.decrypted_secret) > 0)")
NUMBERED = "|| case when p_number < 1000 then lpad(p_number::text, 3, '0') else p_number::text end || '.jpg'"
HELPERS = ("gallery_hmac(bytea, bytea)", "gallery_object(text, integer, text)", "gallery_storage_ready()",
           "gallery_signed_url(text, bigint, integer, timestamptz)")
CALLS = ("reserve_gallery_photos(uuid, jsonb)", "confirm_gallery_photos(uuid, integer[], integer[])", "list_gallery_photos(uuid)")
# The invented bucket and key of the check script.
HOST = "0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com"
ACCESS, KEY = "INVENTEDACCESSKEY0001", "invented/secret+key/for/tests/only0000001"
MOMENT = datetime.datetime(2026, 12, 11, 8, 30, 0)


def presign(method, host, path, access_key, secret, region, moment, seconds, headers=None, scheme="https"):
    """A presigned URL by AWS Signature Version 4, for the service "s3": the second implementation.
    `headers` are the signed headers beside the host, by their lower-case names."""
    stamp = moment.strftime("%Y%m%dT%H%M%SZ")
    day = stamp[:8]
    scope = f"{day}/{region}/s3/aws4_request"
    signed = {"host": host, **(headers or {})}
    names = ";".join(sorted(signed))
    quote = lambda text: urllib.parse.quote(text, safe="-_.~")
    query = {"X-Amz-Algorithm": "AWS4-HMAC-SHA256", "X-Amz-Credential": f"{access_key}/{scope}", "X-Amz-Date": stamp,
             "X-Amz-Expires": str(seconds), "X-Amz-SignedHeaders": names}
    canonical_query = "&".join(f"{quote(name)}={quote(value)}" for name, value in sorted(query.items()))
    canonical_path = "/".join(quote(part) for part in path.split("/"))
    canonical = "\n".join([method, canonical_path, canonical_query, "".join(f"{name}:{signed[name]}\n" for name in sorted(signed)),
                           names, "UNSIGNED-PAYLOAD"])
    to_sign = "\n".join(["AWS4-HMAC-SHA256", stamp, scope, hashlib.sha256(canonical.encode()).hexdigest()])
    step = lambda key, text: hmac.new(key, text.encode(), hashlib.sha256).digest()
    signing = step(step(step(step(("AWS4" + secret).encode(), day), region), "s3"), "aws4_request")
    signature = hmac.new(signing, to_sign.encode(), hashlib.sha256).hexdigest()
    return f"{scheme}://{host}{canonical_path}?{canonical_query}&X-Amz-Signature={signature}"


def put_link(host, bucket, name, size, access_key, secret, region, scheme="https"):
    """The link the gallery asks for: put one JPEG of one stated size, for fifteen minutes."""
    return presign("PUT", host, f"/{bucket}/{name}", access_key, secret, region, MOMENT, 900,
                   {"content-type": "image/jpeg", "content-length": str(size)}, scheme)


def function_body(sql, name):
    """The body of one function in a migration, as written; the last one of that name."""
    scan = check_sql.scan_sql(sql)
    found = None
    for start, end, statement in check_sql.statements(scan):
        function = check_sql.matches(check_sql.FUNCTION, statement)
        if function and function[1] == name:
            found = next(body for position, _, body in scan.bodies if start <= position < end)
    if found is None:
        raise AssertionError(f"no {name}() in the migration")
    return found


class GalleryUploadsArtifactTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.all = {path.name: path.read_text(encoding="utf-8")
                   for path in (ROOT / "supabase/migrations").glob("*.sql")}
        cls.sql = cls.all[NAME]
        cls.script = (ROOT / "supabase/tests/0020_gallery_uploads_smoke.sql").read_text(encoding="utf-8")

    def problems(self, old, new):
        """Structural findings for 0020 after one textual change to it."""
        self.assertEqual(self.sql.count(old), 1, "the text this test changes is not in the migration exactly once: " + old[:70])
        changed = dict(self.all)
        changed[NAME] = self.sql.replace(old, new)
        return [problem for problem in check_sql.check_migrations(changed) if problem.startswith(NAME)]

    def test_earlier_migrations_are_byte_identical(self):
        earlier = {
            "0001_core.sql": "140466986aa886b33767c951fbe5f265884d4bde6e44484e94a77599badb2668",
            "0018_photographers.sql": "c906f7876ef6b58fc7a15a9691913f62dd121bfaea4580a21ad42a5daf4c4450",
            "0019_gallery_albums.sql": "c559c34bff9a47110ff5476948d6b85f230783bbe203fc692ff44ffe115b4a4d",
        }
        for name, digest in earlier.items():
            with self.subTest(name=name):
                self.assertEqual(hashlib.sha256((ROOT / "supabase/migrations" / name).read_bytes()).hexdigest(), digest)

    def test_generator_and_linter_agree_on_twenty_three_migrations(self):
        generated = build_migrations.build()
        self.assertEqual(tuple(generated), check_sql.LANDED_TARGETS)
        self.assertEqual(len(generated), 23)
        self.assertEqual(generated[NAME], self.sql)
        self.assertEqual(build_migrations.PLAN[NAME][1], [27])
        self.assertEqual(check_sql.check_migrations(generated), [])

    def test_the_migration_holds_one_table_of_settings_and_seven_functions(self):
        scan = check_sql.scan_sql(self.sql)
        statements = [re.sub(r"\s+", " ", statement.strip()) for _, _, statement in check_sql.statements(scan)]
        kinds = [re.split(r"[(]| returns | from | to ", statement)[0].strip().lower() for statement in statements]
        self.assertEqual(kinds, [
            "begin",
            "create table public.gallery_storage", "alter table public.gallery_storage enable row level security",
            "revoke all on table public.gallery_storage",
            "create function public.gallery_hmac", "create function public.gallery_object",
            "create function public.gallery_storage_ready", "create function public.gallery_signed_url",
            "create function public.reserve_gallery_photos", "create function public.confirm_gallery_photos",
            "create function public.list_gallery_photos",
            *["revoke all on function public." + name.split("(")[0] for name in (*HELPERS, *CALLS)],
            *["grant execute on function public." + name.split("(")[0] for name in CALLS],
            "commit"])
        for name in (*HELPERS, *CALLS):
            self.assertEqual(self.sql.count(f"revoke all on function public.{name} from public, anon, authenticated;"), 1, name)
        for name in CALLS:
            self.assertEqual(self.sql.count(f"grant execute on function public.{name} to authenticated;"), 1, name)
        self.assertEqual(check_sql.UPLOAD_CONTRACT["replaced"], {})
        # It replaces nothing released, creates no policy, trigger or index, gives a visitor nothing, and sets no bucket and no key.
        code = scan.comments_removed.lower()
        for word in ("create or replace", "create policy", "create trigger", "create index", "drop function", "drop table", "alter function",
                     "security invoker", " to anon", " to public", "truncate", "create extension", "insert into public.gallery_storage",
                     "create_secret", "update_secret", "raise notice", "raise log", "raise warning", "pg_net", "http_"):
            self.assertNotIn(word, code, word)
        # No key, no bucket and no address are written into the file.
        self.assertNotRegex(self.sql, r"https?://")
        self.assertNotRegex(self.sql, r"r2\.cloudflarestorage|r2\.dev|amazonaws")

    def test_the_buckets_key_is_read_in_two_places_and_handed_out_by_none(self):
        readers = [name for name in ("gallery_hmac", "gallery_object", "gallery_storage_ready", "gallery_signed_url", "reserve_gallery_photos",
                                     "confirm_gallery_photos", "list_gallery_photos") if "vault." in function_body(self.sql, name)]
        self.assertEqual(readers, ["gallery_storage_ready", "gallery_signed_url"])
        signer = function_body(self.sql, "gallery_signed_url")
        self.assertEqual(signer.count(SECRET), 1)
        # The secret goes into the signing key and nowhere else: it is not returned, raised or stored.
        uses = re.findall(r"[^\n]*\bsecret\b[^\n]*", signer)
        self.assertEqual([line.strip() for line in uses], [
            "declare settings public.gallery_storage; secret text; stamp text; day text; scope text; path text; query text;",
            SECRET.strip(),
            "if settings.endpoint is null or secret is null or secret = '' then",
            "signing := public.gallery_hmac(convert_to('AWS4' || secret, 'UTF8'), convert_to(day, 'UTF8'));"])
        self.assertIn(READY, function_body(self.sql, "gallery_storage_ready"))
        # What a client can call names no helper that reads the key, except through the signer.
        for name in ("confirm_gallery_photos",):
            self.assertNotIn("gallery_signed_url", function_body(self.sql, name), name)
        self.assertEqual(function_body(self.sql, "reserve_gallery_photos").count("public.gallery_signed_url("), 2)
        self.assertEqual(function_body(self.sql, "list_gallery_photos").count("public.gallery_storage_ready()"), 1)

    def test_who_may_do_what_is_asked_of_the_accounts_row(self):
        for name in ("reserve_gallery_photos", "confirm_gallery_photos", "list_gallery_photos"):
            body = function_body(self.sql, name)
            self.assertEqual(body.count(CALLER), 1, name)
            # No function trusts the roles in the caller's token.
            self.assertNotRegex(body, r"has_role|is_admin\(|jwt|app_metadata", name)
            # Nothing is written before the caller is known.
            self.assertNotRegex(body[:body.index(CALLER)], r"\b(insert\s+into|update|delete\s+from)\b", name)
        reserve = function_body(self.sql, "reserve_gallery_photos")
        self.assertEqual(reserve.count(DRAFT), 1)
        self.assertEqual(reserve.count(LOCKED), 1)
        self.assertEqual(reserve.count(COUNTER), 1)
        # The album is locked, and the right to it is asked, before a number is given out.
        self.assertLess(reserve.index(LOCKED), reserve.index(DRAFT))
        self.assertLess(reserve.index(DRAFT), reserve.index(COUNTER))
        self.assertLess(reserve.index(COUNTER), reserve.index("public.gallery_signed_url("))
        confirm = function_body(self.sql, "confirm_gallery_photos")
        self.assertEqual(confirm.count(ARRIVED), 1)
        self.assertEqual(confirm.count(FAILED), 1)

    def test_the_second_implementation_gives_the_documentations_example(self):
        # "Authenticating Requests: Using Query Parameters (AWS Signature Version 4)", the example
        # of the S3 documentation. Its key is the documentation's own, written here in pieces.
        example_id = "AKIA" + "IOSFODNN7" + "EXAMPLE"
        example_key = "wJalrXUtnFEMI/K7MDENG/" + "bPxRfiCY" + "EXAMPLEKEY"
        url = presign("GET", "examplebucket.s3.amazonaws.com", "/test.txt", example_id, example_key, "us-east-1",
                      datetime.datetime(2013, 5, 24, 0, 0, 0), 86400)
        self.assertTrue(url.endswith("&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404"), url)
        self.assertIn("X-Amz-Credential=" + example_id + "%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z"
                      "&X-Amz-Expires=86400&X-Amz-SignedHeaders=host", url)

    def test_the_check_scripts_three_links_are_what_the_second_implementation_signs(self):
        links = [
            put_link(HOST, "invented-bucket", "gallery/2026-12-05-invented-album/full/007.jpg", 4567890, ACCESS, KEY, "auto"),
            put_link(HOST, "invented-bucket", "gallery/tiger/thumb/1000.jpg", 98765, ACCESS, KEY, "auto"),
            put_link("localhost:9000", "calblue-e2e", "gallery/tiger/full/136.jpg", 1134, "minioadmin", "minioadmin", "us-east-1", scheme="http"),
        ]
        for link in links:
            with self.subTest(link=link[:90]):
                self.assertEqual(self.script.count("='" + link + "',"), 1, "the check script does not hold this link")
                self.assertRegex(link, r"&X-Amz-Expires=900&X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost&X-Amz-Signature=[0-9a-f]{64}$")
        self.assertEqual(len({link.rsplit("=", 1)[1] for link in links}), 3)
        # The script sets exactly the bucket, key and moment those three were signed for.
        for needle in (f"VALUES ('https://{HOST}','invented-bucket','{ACCESS}');", f"vault.create_secret('{KEY}','calblue_gallery_storage_secret')",
                       "endpoint='http://localhost:9000',bucket='calblue-e2e',region='us-east-1',access_key_id='minioadmin'",
                       "'gallery/2026-12-05-invented-album/full/007.jpg',4567890,900,'2026-12-11 08:30:00+00')",
                       "'gallery/tiger/thumb/1000.jpg',98765,900,'2026-12-11 08:30:00+00')",
                       "'gallery/tiger/full/136.jpg',1134,900,'2026-12-11 08:30:00+00')"):
            self.assertIn(needle, self.script, needle)
        # One byte more, one second later, another object or another duration is another signature.
        first = links[1]
        others = [put_link(HOST, "invented-bucket", "gallery/tiger/thumb/1000.jpg", 98766, ACCESS, KEY, "auto"),
                  put_link(HOST, "invented-bucket", "gallery/tiger/thumb/1001.jpg", 98765, ACCESS, KEY, "auto"),
                  presign("PUT", HOST, "/invented-bucket/gallery/tiger/thumb/1000.jpg", ACCESS, KEY, "auto", MOMENT + datetime.timedelta(seconds=1), 900,
                          {"content-type": "image/jpeg", "content-length": "98765"}),
                  presign("PUT", HOST, "/invented-bucket/gallery/tiger/thumb/1000.jpg", ACCESS, KEY, "auto", MOMENT, 899,
                          {"content-type": "image/jpeg", "content-length": "98765"})]
        self.assertEqual(len({link.rsplit("=", 1)[1] for link in [first, *others]}), 5)

    def test_the_hash_examples_in_the_check_script_and_the_guide_are_right(self):
        cases = [(b"\x0b" * 20, b"Hi There"), (b"Jefe", b"what do ya want for nothing?"),
                 (b"\xaa" * 131, b"Test Using Larger Than Block-Size Key - Hash Key First"),
                 (b"\xaa" * 131, b"This is a test using a larger than block-size key and a larger than block-size data. "
                                 b"The key needs to be hashed before being used by the HMAC algorithm."),
                 (b"\xaa" * 64, b"a key of exactly one block"), (b"", b"")]
        for key, message in cases:
            with self.subTest(key=len(key)):
                self.assertEqual(self.script.count("='" + hmac.new(key, message, hashlib.sha256).hexdigest() + "'"), 1)
        guide = (ROOT / "supabase/0020-gallery-uploads.md").read_text(encoding="utf-8")
        self.assertIn("= '" + hmac.new(b"Jefe", b"what do ya want for nothing?", hashlib.sha256).hexdigest() + "'", guide)

    def test_the_linter_refuses_a_link_anyone_could_get_or_a_key_that_leaves(self):
        cases = {
            "anyone signed in is given links": (CALLER + RESERVE_START, SIGNED_IN + RESERVE_START),
            "anyone signed in confirms photos": (CALLER + CONFIRM_START, SIGNED_IN + CONFIRM_START),
            "anyone signed in lists an album's photos": (CALLER + LIST_START, SIGNED_IN + LIST_START),
            "links for somebody else's draft": (DRAFT, ""),
            "somebody else's draft is listed": ("  if not found or (album.published_at is null and public.gallery_editor(album.created_by) is not true) then",
                                                "  if not found then"),
            "the key is handed out with the links": (
                "  return jsonb_build_object('album', public.gallery_album_managed(p_album), 'seconds', 900,\n",
                "  return jsonb_build_object('album', public.gallery_album_managed(p_album), 'seconds', 900,\n"
                "    'key', (select v.decrypted_secret from vault.decrypted_secrets v limit 1),\n"),
            "the signer writes the key to the log": ("  stamp := to_char(p_at at time zone 'UTC',", "  raise notice '%', secret;\n  stamp := to_char(p_at at time zone 'UTC',"),
            "the first secret of the Vault is used": (SECRET, "  select v.decrypted_secret into secret from vault.decrypted_secrets v limit 1;\n"),
            "uploading is always set up": (READY, "  select true"),
            "a link for any object of the bucket": (
                "  if p_object is null or p_object !~ '^gallery/[a-z0-9]+(-[a-z0-9]+)*/(thumb|full)/[0-9]{3,4}[.]jpg$'\n     or p_bytes is null",
                "  if p_object is null\n     or p_bytes is null"),
            "a link whose size is not signed": ("        || '&X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost';",
                                                "        || '&X-Amz-SignedHeaders=content-type%3Bhost';"),
            "a link for another type of file": ("        || 'content-type:image/jpeg' || line\n", "        || 'content-type:text/html' || line\n"),
            "a link good for a day": ("or p_seconds is null or p_seconds not between 1 and 3600 or p_at is null",
                                      "or p_seconds is null or p_seconds not between 1 and 86400 or p_at is null"),
            "a link good for ten hours": ("or p_seconds is null or p_seconds not between 1 and 3600 or p_at is null",
                                          "or p_seconds is null or p_seconds not between 1 and 36000 or p_at is null"),
            "a link for a file of any size": ("or p_bytes is null or p_bytes not between 1 and 41943040\n",
                                              "or p_bytes is null or p_bytes not between 1 and 4194304000\n"),
            "sizes that nobody checks": ("                    or (photo.item ->> 'full')::bigint > 41943040 or (photo.item ->> 'thumb')::bigint > 2097152) then",
                                         "                    or false) then"),
            "any number of photos at once": ("     or jsonb_array_length(p_photos) not between 1 and 20\n",
                                             "     or jsonb_array_length(p_photos) not between 1 and 2000\n"),
            "any number of photos on their way": ("and p.status = 'pending') + wanted > 60 then", "and p.status = 'pending') + wanted > 60000 then"),
            "a number given twice": (COUNTER, ""),
            "photo 1000 written over photo 100": (NUMBERED, "|| lpad(p_number::text, 3, '0') || '.jpg'"),
            "the album is not locked while numbers are given": (LOCKED, LOCKED.replace(" for update;", ";")),
            "somebody else's photo is confirmed": (ARRIVED, ARRIVED.replace(" and p.uploaded_by = auth.uid()", "")),
            "a photo that arrived is given up": (FAILED, FAILED.replace(" and p.status = 'pending'", "")),
            "any number is taken as on its way": ("           or (p.number = any(p_failed) and public.gallery_editor(p.uploaded_by)))) <> cardinality(named) then",
                                                  "           or (p.number = any(p_failed) and public.gallery_editor(p.uploaded_by)))) < 0 then"),
            "photos on their way are listed": (
                "        from public.gallery_photos p where p.album_id = p_album and p.status = 'ready'), '[]'::jsonb),\n    'unfinished'",
                "        from public.gallery_photos p where p.album_id = p_album), '[]'::jsonb),\n    'unfinished'"),
            "the signing key is not derived as Signature Version 4 says": ("convert_to('AWS4' || secret, 'UTF8')", "convert_to(secret, 'UTF8')"),
            "a function that runs as its caller": (
                "create function public.reserve_gallery_photos(p_album uuid, p_photos jsonb) returns jsonb\nlanguage plpgsql security definer",
                "create function public.reserve_gallery_photos(p_album uuid, p_photos jsonb) returns jsonb\nlanguage plpgsql security invoker"),
            "a signer that is not declared read-only": (
                "create function public.gallery_signed_url(p_object text, p_bytes bigint, p_seconds integer, p_at timestamptz)\nreturns text\n"
                "language plpgsql stable security definer",
                "create function public.gallery_signed_url(p_object text, p_bytes bigint, p_seconds integer, p_at timestamptz)\nreturns text\n"
                "language plpgsql security definer"),
        }
        for label, (old, new) in cases.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems(old, new), [], label)

    def test_the_linter_refuses_anything_beside_the_contract(self):
        reserve = "grant execute on function public.reserve_gallery_photos(uuid, jsonb) to authenticated;"
        closed = "revoke all on table public.gallery_storage from public, anon, authenticated;"
        for label, (old, new) in {
            "the signer opened to clients": ("\nCOMMIT;",
                "\ngrant execute on function public.gallery_signed_url(text, bigint, integer, timestamptz) to authenticated;\nCOMMIT;"),
            "the hash opened to visitors": ("\nCOMMIT;", "\ngrant execute on function public.gallery_hmac(bytea, bytea) to anon, authenticated;\nCOMMIT;"),
            "links opened to visitors": (reserve, reserve.replace("to authenticated", "to anon, authenticated")),
            "a call not revoked first": ("revoke all on function public.reserve_gallery_photos(uuid, jsonb) from public, anon, authenticated;\n", ""),
            "a call nobody may make": ("grant execute on function public.confirm_gallery_photos(uuid, integer[], integer[]) to authenticated;\n", ""),
            "the settings left to the API roles": (closed + "\n", ""),
            "the settings without row-level security": ("alter table public.gallery_storage enable row level security;\n", ""),
            "the settings readable by signed-in accounts": (closed, closed + "\ngrant select on table public.gallery_storage to authenticated;"),
            "a policy on the settings": ("\nCOMMIT;", "\ncreate policy gallery_storage_read on public.gallery_storage for select to authenticated using (true);\nCOMMIT;"),
            "a bucket set while installing": ("\nCOMMIT;",
                "\ninsert into public.gallery_storage (endpoint, bucket, access_key_id) values ('https://store.example.invalid', 'a-bucket', 'ACCESSKEY0001');\nCOMMIT;"),
            "a key stored while installing": ("\nCOMMIT;", "\nselect vault.create_secret('a secret', 'calblue_gallery_storage_secret');\nCOMMIT;"),
            "a second function": ("\nCOMMIT;", "\ncreate function public.extra() returns void language sql security definer set search_path = '' as $$ select $$;\nCOMMIT;"),
            "a released function replaced": ("\nCOMMIT;",
                "\ncreate or replace function public.gallery_editor(p_created_by uuid) returns boolean\nlanguage sql stable security definer set search_path = '' as $$ select true $$;\nCOMMIT;"),
            "a photo marked as arrived while installing": ("\nCOMMIT;", "\nupdate public.gallery_photos set status = 'ready';\nCOMMIT;"),
            "a trigger": ("\nCOMMIT;", "\ncreate trigger audit_gallery_storage after update on public.gallery_storage for each row execute function public.audit_row();\nCOMMIT;"),
        }.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems(old, new), [], label)

    def test_the_check_script_proves_the_behaviour_and_rolls_back(self):
        script = self.script
        self.assertTrue(script.rstrip().endswith("ROLLBACK;"))
        self.assertNotRegex(check_sql.scan_sql(script).comments_removed, r"(?i)\bcommit\b")
        self.assertIn("rolling back", script)
        for word in ("reserve_gallery_photos", "confirm_gallery_photos", "list_gallery_photos", "gallery_signed_url", "gallery_storage_ready", "gallery_hmac",
                     "gallery_object", "SET LOCAL ROLE anon", "gallery_forbidden", "gallery_invalid", "gallery_conflict", "gallery_storage_missing",
                     "gallery_full", "gallery_too_many_uploads", "gallery_not_empty",
                     "no key is set",
                     "signed-in accounts only: ",
                     "no API role calls the helper ",
                     "no API role touches the bucket''s settings",
                     "no API role reads the Vault",
                     "HMAC-SHA256: RFC 4231, case 1",
                     "HMAC-SHA256: a key of exactly one block",
                     "a photo''s place in the bucket",
                     "uploading is not set up",
                     "asking for a link while uploading is not set up gives out no number",
                     "a bucket without its key is not enough",
                     "a key without its bucket is not enough",
                     "with a bucket and its key, uploading is set up",
                     "the link for a full-size photo is signed as the bucket''s own tooling signs it",
                     "the link for a small copy is signed as the bucket''s own tooling signs it",
                     "another size, moment, object or duration is another signature",
                     "40 MB and one hour are the most",
                     "a store with a port and its own region is signed for as well",
                     "two numbers are given, in the order asked",
                     "each link is the signer''s, for that object and that size, for fifteen minutes",
                     "and for no other size or object",
                     "a link carries the key''s id and a signature, and not the key",
                     "the links are signed at the moment they are asked for",
                     "the two numbers are kept as on their way, for the photographer",
                     "giving out numbers is no change of the album''s details and no entry in the audit log",
                     "a photo on its way is not listed, and is not unfinished yet",
                     "a refused call gave out no number",
                     "the first photo arrived: the album has a photo, and a cover",
                     "the second number is given up",
                     "the next photo is number 3: a number that was given up is not given again",
                     "an album with a photo that arrived can be published",
                     "a visitor is given the photos that arrived: 1 and 3",
                     "another photographer is given a number in a published album, which stays somebody else''s",
                     "each photographer sees which photos are their own",
                     "an album of before takes a photo: the next number after its last",
                     "an admin gives up a number that was given to a photographer",
                     "an admin adds a photo to a draft that is not their own",
                     "after twenty minutes they are named as unfinished to the photographer who was given them",
                     "after an hour the next request gives the old number up by itself; the younger one stays",
                     "a photographer is not told about numbers that are not theirs to give up",
                     "sixty numbers, twenty at a time",
                     "photo 9999 is given, under four digits",
                     "an album whose numbers were all given up can be deleted",
                     "at the end the photos of before are as they were, and one was added to them"):
            self.assertIn(word, script)
        # Every name, address and key in it is invented, and nothing in it reaches out of the database.
        self.assertNotRegex(script, r"@(?!example\.invalid)[a-z0-9.-]+\.[a-z]{2,}")
        hosts = set(re.findall(r"https?://([a-z0-9.:-]+)", script))
        self.assertEqual(hosts, {HOST, "localhost:9000", "second.example.invalid", "store.example.invalid"})
        self.assertNotRegex(script, r"(?i)\bhttp_(get|post|put)\b|\bnet\.http|pg_net|dblink|copy\s+.*\bprogram\b")

    def test_the_guide_and_the_index_name_the_migration(self):
        guide = (ROOT / "supabase/0020-gallery-uploads.md").read_text(encoding="utf-8")
        index = (ROOT / "supabase/README.md").read_text(encoding="utf-8")
        self.assertIn("0020_gallery_uploads.sql", guide)
        self.assertIn("0020_gallery_uploads_smoke.sql", guide)
        self.assertIn("0020 gallery upload smoke passed; rolling back.", guide)
        self.assertEqual(len(re.findall(r"```sql\n", guide)), 2, "the guide gives a preflight and a check, and no other SQL")
        # How the bucket and its key are set is shown as a shape, with no value in it.
        self.assertIn("vault.create_secret('<secret access key>', 'calblue_gallery_storage_secret');", guide)
        self.assertNotRegex(guide, r"[0-9a-f]{32}\.r2\.cloudflarestorage\.com")
        self.assertIn("(migrations/0020_gallery_uploads.sql)", index)
        self.assertIn("0020-gallery-uploads.md", index)
        self.assertTrue(re.search(r"\*\*0001 through 0023\*\*", index))


if __name__ == "__main__":
    unittest.main()
