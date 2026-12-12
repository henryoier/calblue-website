"""Offline contracts for migration 0021 (removing a photo, and an album's photo credit).

These tests read text and compute signatures. They do not run PostgreSQL: what the functions do
is proved by supabase/tests/0021_gallery_removal_smoke.sql and scripts/run_db_tests.py against a
throwaway database in CI. That script holds three links that delete, signed outside the
database; here a second implementation of the signature recomputes them, after it is held
against the example in the AWS documentation.
"""

import datetime
import difflib
import hashlib
import hmac
from pathlib import Path
import re
import unittest
import urllib.parse

from scripts import build_migrations, check_sql


ROOT = Path(__file__).resolve().parents[1]
NAME = "0021_gallery_removal.sql"
FORBIDDEN = "    raise exception 'gallery_forbidden' using errcode = '42501';\n  end if;\n"
CONFLICT = "    raise exception 'gallery_conflict' using errcode = 'P0001';\n  end if;\n"
CALLER = "  if auth.uid() is null or public.is_photographer() is not true then\n" + FORBIDDEN
SIGNED_IN = "  if auth.uid() is null then\n" + FORBIDDEN
DRAFT = "  if not found or (album.published_at is null and public.gallery_editor(album.created_by) is not true) then\n" + CONFLICT
ANY_ALBUM = "  if not found then\n" + CONFLICT
REMOVE_START = "  if p_album is null or p_numbers is null or coalesce(array_ndims(p_numbers), 1) <> 1\n     or cardinality(p_numbers) not between 1 and 20\n"
SECRET = "  select v.decrypted_secret into secret from vault.decrypted_secrets v where v.name = 'calblue_gallery_storage_secret';\n"
OWN = ("  if exists (select 1 from public.gallery_photos p\n"
       "              where p.album_id = p_album and p.number = any(p_numbers) and public.gallery_editor(p.uploaded_by) is not true) then\n" + FORBIDDEN)
SHOWN = ("  if (select count(*) from public.gallery_photos p\n"
         "       where p.album_id = p_album and p.number = any(p_numbers) and p.status in ('ready','removed')) <> cardinality(p_numbers) then\n" + CONFLICT)
LAST = ("  if album.published_at is not null and not exists (select 1 from public.gallery_photos p\n"
        "      where p.album_id = p_album and p.status = 'ready' and p.number <> all(p_numbers)) then\n"
        "    raise exception 'gallery_last_photo' using errcode = 'P0001';\n  end if;\n")
WRITTEN = ("  insert into public.audit_log (actor_id, action, table_name, row_id, before)\n"
           "  select auth.uid(), 'delete', 'gallery_photos', p.album_id::text || '/' || p.number, to_jsonb(p) || jsonb_build_object('slug', album.slug)\n"
           "    from public.gallery_photos p\n"
           "   where p.album_id = p_album and p.number = any(p_numbers) and p.status = 'ready';\n")
HIDDEN = ("  update public.gallery_photos p set status = 'removed'\n"
          "   where p.album_id = p_album and p.number = any(p_numbers) and p.status = 'ready';\n")
STARTED = ("       where p.album_id = p_album and p.number = any(p_numbers) and p.status = 'removed'\n"
           "         and public.gallery_editor(p.uploaded_by)) <> cardinality(p_numbers) then\n")
DROPPED = ("  delete from public.gallery_photos p\n"
           "   where p.album_id = p_album and p.number = any(p_numbers) and p.status = 'removed' and public.gallery_editor(p.uploaded_by);\n")
HELPERS = ("gallery_album_credit(uuid)", "gallery_delete_url(text, integer, timestamptz)")
CALLS = ("remove_gallery_photos(uuid, integer[])", "forget_gallery_photos(uuid, integer[])")
REPLACED = ("gallery_album_json", "gallery_album_managed", "save_gallery_album", "list_gallery_photos")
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


def function_text(sql, name):
    """One function of a migration as written, from its `create` line to the end of its body; the last one of that name."""
    found = re.findall(r"^create (?:or replace )?function public\." + re.escape(name) + r"\(.*?\$\$;\n", sql, re.S | re.M)
    if not found:
        raise AssertionError(f"no {name}() in the migration")
    return found[-1]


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


class GalleryRemovalArtifactTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.all = {path.name: path.read_text(encoding="utf-8")
                   for path in (ROOT / "supabase/migrations").glob("*.sql")}
        cls.sql = cls.all[NAME]
        cls.script = (ROOT / "supabase/tests/0021_gallery_removal_smoke.sql").read_text(encoding="utf-8")

    def problems(self, old, new):
        """Structural findings for 0021 after one textual change to it."""
        self.assertEqual(self.sql.count(old), 1, "the text this test changes is not in the migration exactly once: " + old[:70])
        changed = dict(self.all)
        changed[NAME] = self.sql.replace(old, new)
        return [problem for problem in check_sql.check_migrations(changed) if problem.startswith(NAME)]

    def test_earlier_migrations_are_byte_identical(self):
        earlier = {
            "0001_core.sql": "140466986aa886b33767c951fbe5f265884d4bde6e44484e94a77599badb2668",
            "0019_gallery_albums.sql": "c559c34bff9a47110ff5476948d6b85f230783bbe203fc692ff44ffe115b4a4d",
            "0020_gallery_uploads.sql": "c043976cda9de3e8dc88fad90a9387b1f42a3207f625c2cf0bf7b2624fb95a95",
        }
        for name, digest in earlier.items():
            with self.subTest(name=name):
                self.assertEqual(hashlib.sha256((ROOT / "supabase/migrations" / name).read_bytes()).hexdigest(), digest)

    def test_generator_and_linter_agree_on_twenty_three_migrations(self):
        generated = build_migrations.build()
        self.assertEqual(tuple(generated), check_sql.LANDED_TARGETS)
        self.assertEqual(len(generated), 23)
        self.assertEqual(generated[NAME], self.sql)
        self.assertEqual(build_migrations.PLAN[NAME][1], [28])
        self.assertEqual(check_sql.check_migrations(generated), [])

    def test_the_migration_holds_what_its_contract_names_and_nothing_else(self):
        scan = check_sql.scan_sql(self.sql)
        statements = [re.sub(r"\s+", " ", statement.strip()) for _, _, statement in check_sql.statements(scan)]
        kinds = [re.split(r"[(]| returns | from | to | check | after ", statement)[0].strip().lower() for statement in statements]
        self.assertEqual(kinds, [
            "begin",
            "alter table public.gallery_photos drop constraint gallery_photos_status_check",
            "alter table public.gallery_photos add constraint gallery_photos_status_check",
            "alter table public.gallery_albums add column credit text",
            "create function public.gallery_album_credit", "create function public.gallery_delete_url",
            *["create or replace function public." + name for name in REPLACED],
            "create function public.remove_gallery_photos", "create function public.forget_gallery_photos",
            *["revoke all on function public." + name.split("(")[0] for name in (*HELPERS, *CALLS)],
            *["grant execute on function public." + name.split("(")[0] for name in CALLS],
            "drop trigger audit_gallery_albums on public.gallery_albums", "create trigger audit_gallery_albums",
            "commit"])
        for name in (*HELPERS, *CALLS):
            self.assertEqual(self.sql.count(f"revoke all on function public.{name} from public, anon, authenticated;"), 1, name)
        for name in CALLS:
            self.assertEqual(self.sql.count(f"grant execute on function public.{name} to authenticated;"), 1, name)
        self.assertEqual(set(check_sql.REMOVAL_CONTRACT["replaced"]), {"gallery_album_json(uuid)", "gallery_album_managed(uuid)",
                                                                      "save_gallery_album(uuid,timestamptz,jsonb)", "list_gallery_photos(uuid)"})
        # It creates no policy, table or index, gives a visitor nothing new, touches no privilege of what was released,
        # removes no photo, writes no credit, and sets no bucket and no key.
        code = scan.comments_removed.lower()
        for word in ("create policy", "create table", "create index", "drop function", "drop table", "alter function", "security invoker",
                     " to anon", " to public", "truncate", "create extension", "insert into public.gallery_storage", "create_secret", "update_secret",
                     "raise notice", "raise log", "raise warning", "pg_net", "http_"):
            self.assertNotIn(word, code, word)
        for name in REPLACED:
            self.assertNotRegex(self.sql, r"(?:grant|revoke)[^;]*public\." + name + r"\(", name)
        self.assertNotRegex(self.sql, r"https?://")
        self.assertNotRegex(self.sql, r"r2\.cloudflarestorage|r2\.dev|amazonaws")

    def test_the_four_replaced_functions_are_the_released_ones_with_only_the_named_lines_changed(self):
        expected = {
            "gallery_album_json": (
                ["      'played_on', a.played_on, 'legacy', a.legacy,"],
                ["      'played_on', a.played_on, 'legacy', a.legacy, 'credit', public.gallery_album_credit(a.id),"]),
            "gallery_album_managed": (
                ["      'can_edit', not a.legacy and public.gallery_editor(a.created_by))"],
                ["      'can_edit', not a.legacy and public.gallery_editor(a.created_by), 'credit_written', a.credit)"]),
            "save_gallery_album": (
                ["  day_text text; new_day date; new_cover integer; base text; candidate text; attempt integer := 1;",
                 "                 where given.name not in ('title','competition','played_on','cover'))",
                 "    insert into public.gallery_albums (slug, title, competition, played_on, created_by)",
                 "    values (candidate, new_title, new_competition, new_day, auth.uid())"],
                ["  day_text text; new_day date; new_cover integer; new_credit text; base text; candidate text; attempt integer := 1;",
                 "                 where given.name not in ('title','competition','played_on','cover','credit'))",
                 "     or (p_details ? 'credit' and jsonb_typeof(p_details -> 'credit') not in ('string','null'))",
                 "  new_credit := nullif(btrim(regexp_replace(coalesce(p_details ->> 'credit', ''), '[[:space:]]+', ' ', 'g')), '');",
                 "     or char_length(new_credit) > 120 or new_credit ~ '[[:cntrl:]]'",
                 "    insert into public.gallery_albums (slug, title, competition, played_on, credit, created_by)",
                 "    values (candidate, new_title, new_competition, new_day, new_credit, auth.uid())",
                 "         credit = case when p_details ? 'credit' then new_credit else a.credit end,"]),
            "list_gallery_photos": (
                ["          'mine', coalesce(p.uploaded_by = auth.uid(), false)) order by p.number)",
                 "         and public.gallery_editor(p.uploaded_by)), '[]'::jsonb));"],
                ["          'mine', coalesce(p.uploaded_by = auth.uid(), false),",
                 "          'removable', public.gallery_editor(p.uploaded_by)) order by p.number)",
                 "         and public.gallery_editor(p.uploaded_by)), '[]'::jsonb),",
                 "    'removing', coalesce((select jsonb_agg(p.number order by p.number)",
                 "        from public.gallery_photos p",
                 "       where p.album_id = p_album and p.status = 'removed' and public.gallery_editor(p.uploaded_by)), '[]'::jsonb));"]),
        }
        released_in = {"gallery_album_json": "0019_gallery_albums.sql", "gallery_album_managed": "0019_gallery_albums.sql",
                       "save_gallery_album": "0019_gallery_albums.sql", "list_gallery_photos": "0020_gallery_uploads.sql"}
        for name, (gone, come) in expected.items():
            with self.subTest(name=name):
                before = function_text(self.all[released_in[name]], name).replace("create function public.", "create or replace function public.", 1)
                after = function_text(self.sql, name)
                self.assertTrue(after.startswith("create or replace function public." + name + "("))
                difference = [line for line in difflib.ndiff(before.splitlines(), after.splitlines()) if line[:2] in ("- ", "+ ")]
                self.assertEqual([line[2:] for line in difference if line.startswith("- ")], gone)
                self.assertEqual([line[2:] for line in difference if line.startswith("+ ")], come)

    def test_the_buckets_key_is_read_in_one_place_and_handed_out_by_none(self):
        names = ("gallery_album_credit", "gallery_delete_url", *REPLACED, "remove_gallery_photos", "forget_gallery_photos")
        readers = [name for name in names
                   if "vault." in function_body(self.sql, name) or re.search(r"public\.gallery_storage\b(?!_)", function_body(self.sql, name))]
        self.assertEqual(readers, ["gallery_delete_url"])
        signer = function_body(self.sql, "gallery_delete_url")
        self.assertEqual(signer.count(SECRET), 1)
        # The secret goes into the signing key and nowhere else: it is not returned, raised or stored.
        uses = re.findall(r"[^\n]*\bsecret\b[^\n]*", signer)
        self.assertEqual([line.strip() for line in uses], [
            "declare settings public.gallery_storage; secret text; stamp text; day text; scope text; path text; query text;",
            SECRET.strip(),
            "if settings.endpoint is null or secret is null or secret = '' then",
            "signing := public.gallery_hmac(convert_to('AWS4' || secret, 'UTF8'), convert_to(day, 'UTF8'));"])
        # It is the released signer for putting, with the method and the signed headers of a deletion: nothing else differs.
        put = function_body(self.all["0020_gallery_uploads.sql"], "gallery_signed_url")
        difference = [line for line in difflib.ndiff(put.splitlines(), signer.splitlines()) if line[:2] in ("- ", "+ ")]
        self.assertEqual([line[2:].strip() for line in difference if line.startswith("- ")], [
            "or p_bytes is null or p_bytes not between 1 and 41943040",
            "|| '&X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost';",
            "canonical := 'PUT' || line || path || line || query || line",
            "|| 'content-length:' || p_bytes || line",
            "|| 'content-type:image/jpeg' || line",
            "|| line || 'content-length;content-type;host' || line || 'UNSIGNED-PAYLOAD';"])
        self.assertEqual([line[2:].strip() for line in difference if line.startswith("+ ")], [
            "|| '&X-Amz-SignedHeaders=host';",
            "canonical := 'DELETE' || line || path || line || query || line",
            "|| line || 'host' || line || 'UNSIGNED-PAYLOAD';"])
        self.assertEqual(function_body(self.sql, "remove_gallery_photos").count("public.gallery_delete_url("), 2)
        self.assertNotIn("gallery_delete_url", function_body(self.sql, "forget_gallery_photos"))
        self.assertNotIn("gallery_signed_url", self.sql)

    def test_who_may_remove_is_asked_of_the_accounts_row_before_anything_is_written(self):
        for name in ("remove_gallery_photos", "forget_gallery_photos"):
            body = function_body(self.sql, name)
            self.assertEqual(body.count(CALLER), 1, name)
            self.assertEqual(body.count(DRAFT), 1, name)
            # No function trusts the roles in the caller's token.
            self.assertNotRegex(body, r"has_role|is_admin\(|jwt|app_metadata", name)
            # Nothing is written before the caller and the album are known.
            self.assertNotRegex(body[:body.index(DRAFT)], r"\b(insert\s+into|update\s+public|delete\s+from)\b", name)
        remove = function_body(self.sql, "remove_gallery_photos")
        for needle in (SHOWN, OWN, LAST, WRITTEN, HIDDEN):
            self.assertEqual(remove.count(needle), 1, needle[:60])
        # The right to each photo, then the last photo, then the audit entry, then hiding, then the links.
        order = [remove.index(needle) for needle in (SHOWN, OWN, LAST, WRITTEN, HIDDEN, "public.gallery_delete_url(")]
        self.assertEqual(order, sorted(order))
        forget = function_body(self.sql, "forget_gallery_photos")
        self.assertEqual(forget.count(STARTED), 1)
        self.assertEqual(forget.count(DROPPED), 1)
        self.assertLess(forget.index(STARTED), forget.index(DROPPED))

    def test_the_second_implementation_gives_the_documentations_example(self):
        # "Authenticating Requests: Using Query Parameters (AWS Signature Version 4)", the example
        # of the S3 documentation. Its key is the documentation's own, written here in pieces.
        example_id = "AKIA" + "IOSFODNN7" + "EXAMPLE"
        example_key = "wJalrXUtnFEMI/K7MDENG/" + "bPxRfiCY" + "EXAMPLEKEY"
        url = presign("GET", "examplebucket.s3.amazonaws.com", "/test.txt", example_id, example_key, "us-east-1",
                      datetime.datetime(2013, 5, 24, 0, 0, 0), 86400)
        self.assertTrue(url.endswith("&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404"), url)

    def test_the_check_scripts_three_links_are_what_the_second_implementation_signs(self):
        links = [
            presign("DELETE", HOST, "/invented-bucket/gallery/2026-12-05-invented-album/full/007.jpg", ACCESS, KEY, "auto", MOMENT, 900),
            presign("DELETE", HOST, "/invented-bucket/gallery/tiger/thumb/1000.jpg", ACCESS, KEY, "auto", MOMENT, 900),
            presign("DELETE", "localhost:9000", "/calblue-e2e/gallery/tiger/full/136.jpg", "minioadmin", "minioadmin", "us-east-1", MOMENT, 900, scheme="http"),
        ]
        for link in links:
            with self.subTest(link=link[:90]):
                self.assertEqual(self.script.count("='" + link + "',"), 1, "the check script does not hold this link")
                self.assertRegex(link, r"&X-Amz-Expires=900&X-Amz-SignedHeaders=host&X-Amz-Signature=[0-9a-f]{64}$")
        self.assertEqual(len({link.rsplit("=", 1)[1] for link in links}), 3)
        # The script sets exactly the bucket, key and moment those three were signed for.
        for needle in (f"VALUES ('https://{HOST}','invented-bucket','{ACCESS}');", f"vault.create_secret('{KEY}','calblue_gallery_storage_secret')",
                       "endpoint='http://localhost:9000',bucket='calblue-e2e',region='us-east-1',access_key_id='minioadmin'",
                       "'gallery/2026-12-05-invented-album/full/007.jpg',900,'2026-12-11 08:30:00+00')",
                       "'gallery/tiger/thumb/1000.jpg',900,'2026-12-11 08:30:00+00')", "'gallery/tiger/full/136.jpg',900,'2026-12-11 08:30:00+00')"):
            self.assertIn(needle, self.script, needle)
        # Another object, moment or duration is another signature; and a deletion is not signed as a put of the same object.
        first = links[1]
        others = [presign("DELETE", HOST, "/invented-bucket/gallery/tiger/thumb/1001.jpg", ACCESS, KEY, "auto", MOMENT, 900),
                  presign("DELETE", HOST, "/invented-bucket/gallery/tiger/thumb/1000.jpg", ACCESS, KEY, "auto", MOMENT + datetime.timedelta(seconds=1), 900),
                  presign("DELETE", HOST, "/invented-bucket/gallery/tiger/thumb/1000.jpg", ACCESS, KEY, "auto", MOMENT, 899),
                  presign("PUT", HOST, "/invented-bucket/gallery/tiger/thumb/1000.jpg", ACCESS, KEY, "auto", MOMENT, 900),
                  presign("PUT", HOST, "/invented-bucket/gallery/tiger/thumb/1000.jpg", ACCESS, KEY, "auto", MOMENT, 900,
                          {"content-type": "image/jpeg", "content-length": "98765"})]
        self.assertEqual(len({link.rsplit("=", 1)[1] for link in [first, *others]}), 6)

    def test_the_linter_refuses_a_removal_by_the_wrong_account_or_a_key_that_leaves(self):
        credit_line = "      select string_agg(named.name, ', ' order by named.first_number)\n"
        cases = {
            "anyone signed in removes photos": (CALLER + REMOVE_START.replace("p_numbers is null", "p_numbers is null", 1) + "     or exists (select 1 from unnest(p_numbers) as given(number) where given.number is null or given.number not between 1 and 9999)\n     or (select count(distinct given.number) from unnest(p_numbers) as given(number)) <> cardinality(p_numbers) then\n    raise exception 'gallery_invalid' using errcode = '22023';\n  end if;\n  select a.* into album from public.gallery_albums a where a.id = p_album for update;\n  -- Somebody else's draft is, for the caller, no album at all.\n",
                                                SIGNED_IN + REMOVE_START + "     or exists (select 1 from unnest(p_numbers) as given(number) where given.number is null or given.number not between 1 and 9999)\n     or (select count(distinct given.number) from unnest(p_numbers) as given(number)) <> cardinality(p_numbers) then\n    raise exception 'gallery_invalid' using errcode = '22023';\n  end if;\n  select a.* into album from public.gallery_albums a where a.id = p_album for update;\n  -- Somebody else's draft is, for the caller, no album at all.\n"),
            "somebody else's photo is removed": (OWN, ""),
            "a photo is removed for whoever created the album": (OWN, OWN.replace("public.gallery_editor(p.uploaded_by) is not true", "public.gallery_editor(album.created_by) is not true")),
            "a photo that is on its way is removed": (SHOWN, SHOWN.replace("p.status in ('ready','removed')", "p.status in ('pending','ready','removed')")),
            "the last photo of a published album is removed": (LAST, ""),
            "a removal that is not written down": (WRITTEN, ""),
            "a removal written down as somebody else's": (WRITTEN, WRITTEN.replace("select auth.uid(), 'delete'", "select album.created_by, 'delete'")),
            "a photo that is removed and stays shown": (HIDDEN, ""),
            "every photo of the album is hidden": (HIDDEN, HIDDEN.replace(" and p.number = any(p_numbers)", "")),
            "the photo is hidden before the right to it is asked": (SHOWN + OWN, HIDDEN + SHOWN + OWN),
            "a removed cover that stays chosen": ("  if album.cover_number = any(p_numbers) then\n", "  if false then\n"),
            "links good for a day": ("'full', public.gallery_delete_url(public.gallery_object(album.slug, given.number, 'full'), 900, moment),",
                                     "'full', public.gallery_delete_url(public.gallery_object(album.slug, given.number, 'full'), 86400, moment),"),
            "a link for another photo's small copy": ("'thumb', public.gallery_delete_url(public.gallery_object(album.slug, given.number, 'thumb'), 900, moment)) order by given.number)",
                                                       "'thumb', public.gallery_delete_url(public.gallery_object(album.slug, given.number + 1, 'thumb'), 900, moment)) order by given.number)"),
            "a removal in somebody else's draft": (DRAFT + SHOWN, ANY_ALBUM + SHOWN),
            "a removal finished in somebody else's draft": (DRAFT + "  if (select count(*) from public.gallery_photos p\n" + STARTED,
                                                            ANY_ALBUM + "  if (select count(*) from public.gallery_photos p\n" + STARTED),
            "a photo that is shown is dropped": (DROPPED, DROPPED.replace(" and p.status = 'removed'", "")),
            "somebody else's removal is finished": (DROPPED, DROPPED.replace(" and public.gallery_editor(p.uploaded_by)", "")),
            "any number is taken as a removal that was started": (STARTED, STARTED.replace("<> cardinality(p_numbers)", "< 0")),
            "a hundred photos at once": ("     or cardinality(p_numbers) not between 1 and 20\n     or exists (select 1 from unnest(p_numbers) as given(number) where given.number is null or given.number not between 1 and 9999)\n     or (select count(distinct given.number) from unnest(p_numbers) as given(number)) <> cardinality(p_numbers) then\n    raise exception 'gallery_invalid' using errcode = '22023';\n  end if;\n  select a.* into album from public.gallery_albums a where a.id = p_album for update;\n  -- Somebody",
                                         "     or cardinality(p_numbers) not between 1 and 200\n     or exists (select 1 from unnest(p_numbers) as given(number) where given.number is null or given.number not between 1 and 9999)\n     or (select count(distinct given.number) from unnest(p_numbers) as given(number)) <> cardinality(p_numbers) then\n    raise exception 'gallery_invalid' using errcode = '22023';\n  end if;\n  select a.* into album from public.gallery_albums a where a.id = p_album for update;\n  -- Somebody"),
            "the key is handed out with the links": (
                "  return jsonb_build_object('album', public.gallery_album_managed(p_album), 'seconds', 900,\n",
                "  return jsonb_build_object('album', public.gallery_album_managed(p_album), 'seconds', 900,\n"
                "    'key', (select v.decrypted_secret from vault.decrypted_secrets v limit 1),\n"),
            "the signer writes the key to the log": ("  stamp := to_char(p_at at time zone 'UTC',", "  raise notice '%', secret;\n  stamp := to_char(p_at at time zone 'UTC',"),
            "the first secret of the Vault is used": (SECRET, "  select v.decrypted_secret into secret from vault.decrypted_secrets v limit 1;\n"),
            "a link that deletes any object of the bucket": (
                "  if p_object is null or p_object !~ '^gallery/[a-z0-9]+(-[a-z0-9]+)*/(thumb|full)/[0-9]{3,4}[.]jpg$'\n     or p_seconds is null",
                "  if p_object is null\n     or p_seconds is null"),
            "a link that deletes a whole album's folder": (
                "  if p_object is null or p_object !~ '^gallery/[a-z0-9]+(-[a-z0-9]+)*/(thumb|full)/[0-9]{3,4}[.]jpg$'\n     or p_seconds is null",
                "  if p_object is null or p_object !~ '^gallery/[a-z0-9]+(-[a-z0-9]+)*/'\n     or p_seconds is null"),
            "a link that is signed as a put": ("  canonical := 'DELETE' || line || path", "  canonical := 'PUT' || line || path"),
            "a link good for ten hours": ("or p_seconds is null or p_seconds not between 1 and 3600 or p_at is null",
                                          "or p_seconds is null or p_seconds not between 1 and 36000 or p_at is null"),
            "the signing key is not derived as Signature Version 4 says": ("convert_to('AWS4' || secret, 'UTF8')", "convert_to(secret, 'UTF8')"),
            "the credit names whoever has a photo on its way": (
                "               where p.album_id = a.id and p.status = 'ready'\n               group by 1) named",
                "               where p.album_id = a.id\n               group by 1) named"),
            "the uploaders are named although a credit is written": ("  select coalesce(a.credit, (\n" + credit_line, "  select coalesce((\n" + credit_line),
            "an album that does not say its credit": (", 'credit', public.gallery_album_credit(a.id),\n", ",\n"),
            "an album of before is offered for a change": ("'can_edit', not a.legacy and public.gallery_editor(a.created_by), 'credit_written', a.credit)",
                                                           "'can_edit', public.gallery_editor(a.created_by), 'credit_written', a.credit)"),
            "a credit of any length": ("     or char_length(new_credit) > 120 or new_credit ~ '[[:cntrl:]]'\n", ""),
            "a credit that is wiped by every save": ("         credit = case when p_details ? 'credit' then new_credit else a.credit end,\n", "         credit = new_credit,\n"),
            "saving an album of before": ("  if previous.legacy or public.gallery_editor(previous.created_by) is not true then\n",
                                          "  if public.gallery_editor(previous.created_by) is not true then\n"),
            "saving an album that changed meanwhile": ("  if previous.updated_at is distinct from p_expected_updated_at then\n", "  if false then\n"),
            "a hidden photo as cover": ("      where p.album_id = p_album and p.number = new_cover and p.status = 'ready') then\n",
                                        "      where p.album_id = p_album and p.number = new_cover) then\n"),
            "hidden photos are listed": (
                "          'removable', public.gallery_editor(p.uploaded_by)) order by p.number)\n        from public.gallery_photos p where p.album_id = p_album and p.status = 'ready'), '[]'::jsonb),",
                "          'removable', public.gallery_editor(p.uploaded_by)) order by p.number)\n        from public.gallery_photos p where p.album_id = p_album and p.status <> 'pending'), '[]'::jsonb),"),
            "every photo is offered for removal": ("          'removable', public.gallery_editor(p.uploaded_by)) order by p.number)\n", "          'removable', true) order by p.number)\n"),
            "everybody is told about a removal to finish": (
                "       where p.album_id = p_album and p.status = 'removed' and public.gallery_editor(p.uploaded_by)), '[]'::jsonb));",
                "       where p.album_id = p_album and p.status = 'removed'), '[]'::jsonb));"),
            "a function that runs as its caller": (
                "create function public.remove_gallery_photos(p_album uuid, p_numbers integer[]) returns jsonb\nlanguage plpgsql security definer",
                "create function public.remove_gallery_photos(p_album uuid, p_numbers integer[]) returns jsonb\nlanguage plpgsql security invoker"),
            "a signer that is not declared read-only": (
                "create function public.gallery_delete_url(p_object text, p_seconds integer, p_at timestamptz) returns text\nlanguage plpgsql stable security definer",
                "create function public.gallery_delete_url(p_object text, p_seconds integer, p_at timestamptz) returns text\nlanguage plpgsql security definer"),
        }
        for label, (old, new) in cases.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems(old, new), [], label)

    def test_the_linter_refuses_anything_beside_the_contract(self):
        remove = "grant execute on function public.remove_gallery_photos(uuid, integer[]) to authenticated;"
        for label, (old, new) in {
            "the signer opened to clients": ("\nCOMMIT;",
                "\ngrant execute on function public.gallery_delete_url(text, integer, timestamptz) to authenticated;\nCOMMIT;"),
            "the credit helper opened to visitors": ("\nCOMMIT;", "\ngrant execute on function public.gallery_album_credit(uuid) to anon, authenticated;\nCOMMIT;"),
            "removal opened to visitors": (remove, remove.replace("to authenticated", "to anon, authenticated")),
            "a call not revoked first": ("revoke all on function public.remove_gallery_photos(uuid, integer[]) from public, anon, authenticated;\n", ""),
            "a call nobody may make": ("grant execute on function public.forget_gallery_photos(uuid, integer[]) to authenticated;\n", ""),
            "a released call opened to visitors": ("\nCOMMIT;", "\ngrant execute on function public.list_gallery_photos(uuid) to anon;\nCOMMIT;"),
            "a released helper opened to clients": ("\nCOMMIT;", "\ngrant execute on function public.gallery_album_json(uuid) to authenticated;\nCOMMIT;"),
            "a fourth state for a photo": ("check (status in ('pending','ready','removed'));", "check (status in ('pending','ready','removed','kept'));"),
            "a photo's state left without a rule": ("alter table public.gallery_photos add constraint gallery_photos_status_check\n  check (status in ('pending','ready','removed'));\n", ""),
            "a credit of any length in the table": ("alter table public.gallery_albums add column credit text\n  check (char_length(credit) between 1 and 120);",
                                                    "alter table public.gallery_albums add column credit text;"),
            "the audit trigger dropped and not drawn again": (self.sql[self.sql.index("create trigger audit_gallery_albums after update"):self.sql.index("\nCOMMIT;")], ""),
            "the audit trigger without the credit": ("old.published_at, old.credit)", "old.published_at)"),
            "the trigger for deleted albums dropped": ("\nCOMMIT;", "\ndrop trigger audit_gallery_albums_deleted on public.gallery_albums;\nCOMMIT;"),
            "a second new function": ("\nCOMMIT;", "\ncreate function public.extra() returns void language sql security definer set search_path = '' as $$ select $$;\nCOMMIT;"),
            "another released function replaced": ("\nCOMMIT;",
                "\ncreate or replace function public.gallery_editor(p_created_by uuid) returns boolean\nlanguage sql stable security definer set search_path = '' as $$ select true $$;\nCOMMIT;"),
            "a replaced function created anew": ("create or replace function public.gallery_album_json(", "create function public.gallery_album_json("),
            "a photo removed while installing": ("\nCOMMIT;", "\nupdate public.gallery_photos set status = 'removed' where number = 1;\nCOMMIT;"),
            "a credit written while installing": ("\nCOMMIT;", "\nupdate public.gallery_albums set credit = 'Somebody';\nCOMMIT;"),
            "a policy on photos": ("\nCOMMIT;", "\ncreate policy gallery_photos_read on public.gallery_photos for select to authenticated using (true);\nCOMMIT;"),
        }.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems(old, new), [], label)

    def test_the_check_script_proves_the_behaviour_and_rolls_back(self):
        script = self.script
        self.assertTrue(script.rstrip().endswith("ROLLBACK;"))
        self.assertNotRegex(check_sql.scan_sql(script).comments_removed, r"(?i)\bcommit\b")
        self.assertIn("rolling back", script)
        for word in ("remove_gallery_photos", "forget_gallery_photos", "gallery_delete_url", "gallery_album_credit", "list_gallery_photos", "save_gallery_album",
                     "SET LOCAL ROLE anon", "gallery_forbidden", "gallery_invalid", "gallery_conflict", "gallery_storage_missing", "gallery_last_photo",
                     "gallery_empty", "gallery_not_empty",
                     "no key is set",
                     "signed-in accounts only: ",
                     "no API role calls the helper ",
                     "still for everyone: ",
                     "the audit trigger watches the credit",
                     "a removal that cannot be signed hides nothing",
                     "the link that deletes a full-size photo is signed as the bucket''s own tooling signs it",
                     "the link that deletes a small copy is signed as the bucket''s own tooling signs it",
                     "another object, moment or duration is another signature",
                     "a link that deletes cannot put, and a link that puts cannot delete",
                     "a store with a port and its own region is signed for as well",
                     "a visitor reads the albums of before, each without a credit",
                     "a forged token hides nothing",
                     "a new album without photos has no credit yet",
                     "the album''s credit is its photographer''s name on the club''s lists",
                     "a visitor reads who the photos are by: whoever uploaded first is named first, and who has no name is not named",
                     "a photographer may remove their own photos, and no other",
                     "an admin may remove every photo, their own or not",
                     "and every photo of an album of before",
                     "a refused call hid nothing",
                     "the answer names the photo, and how long its links are good",
                     "each link is the signer''s, for deleting that one object, for fifteen minutes",
                     "and for no other object",
                     "a link carries the key''s id and a signature, and not the key",
                     "the links are signed at the moment they are asked for",
                     "the photo is hidden at once: the album has six photos",
                     "the audit log says who removed which photo, and whose it was",
                     "removing a photo that is not the cover is no change of the album''s details",
                     "the photographer''s list no longer shows it, and names it as a removal to finish",
                     "another photographer is not told about a removal that is not theirs to finish",
                     "an admin is told",
                     "a visitor no longer gets the photo",
                     "a removal that was started is given its links again, and is written down once",
                     "two at once come back in order; only the one that was shown is written down",
                     "finishing answers with the numbers and the album",
                     "the rows are gone, and finishing writes nothing more down",
                     "the next photo is number 8: a number that went is not given again",
                     "nothing is left to finish",
                     "an album whose cover is removed shows its first photo, and has a new version",
                     "the removal and the change of cover are both written down",
                     "an admin removes a former photographer''s photo and a deleted account''s photo; the credit follows the photos that are left",
                     "the last photo of a published album is not removed",
                     "taken down, the album gives up its last photo: no photo, no cover, no credit",
                     "once the removal is finished the album can be deleted",
                     "a credit that is written is the album''s credit, tidied, and the change is written down",
                     "details sent without a credit leave the credit alone",
                     "120 characters are the most",
                     "an empty credit gives the uploaders'' names again",
                     "and so does no credit",
                     "a new album can be made with a credit",
                     "an admin removes a photo of an album of before",
                     "it is gone, and its number is not given again",
                     "a visitor reads the album of before without the photo that was removed",
                     "at the end the other albums of before are as they were, and one photo was removed from one"):
            self.assertIn(word, script)
        # Every name, address and key in it is invented, and nothing in it reaches out of the database.
        self.assertNotRegex(script, r"@(?!example\.invalid)[a-z0-9.-]+\.[a-z]{2,}")
        hosts = set(re.findall(r"https?://([a-z0-9.:-]+)", script))
        self.assertEqual(hosts, {HOST, "localhost:9000"})
        self.assertNotRegex(script, r"(?i)\bhttp_(get|post|put|delete)\b|\bnet\.http|pg_net|dblink|copy\s+.*\bprogram\b")

    def test_the_guide_and_the_index_name_the_migration(self):
        guide = (ROOT / "supabase/0021-gallery-removal.md").read_text(encoding="utf-8")
        index = (ROOT / "supabase/README.md").read_text(encoding="utf-8")
        self.assertIn("0021_gallery_removal.sql", guide)
        self.assertIn("0021_gallery_removal_smoke.sql", guide)
        self.assertIn("0021 gallery removal smoke passed; rolling back.", guide)
        self.assertEqual(len(re.findall(r"```sql\n", guide)), 2, "the guide gives a preflight and a check, and no other SQL")
        self.assertIn("(migrations/0021_gallery_removal.sql)", index)
        self.assertIn("0021-gallery-removal.md", index)
        self.assertTrue(re.search(r"\*\*0001 through 0023\*\*", index))


if __name__ == "__main__":
    unittest.main()
