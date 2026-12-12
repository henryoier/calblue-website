"""Offline contracts for migration 0022 (photos imported from a shared Drive folder).

These tests read text. They do not run PostgreSQL: what the functions do is proved by
supabase/tests/0022_gallery_imports_smoke.sql and scripts/run_db_tests.py against a throwaway
database in CI.
"""

import hashlib
from pathlib import Path
import re
import unittest

from scripts import build_migrations, check_sql


ROOT = Path(__file__).resolve().parents[1]
NAME = "0022_gallery_imports.sql"
FORBIDDEN = "    raise exception 'gallery_forbidden' using errcode = '42501';\n  end if;\n"
CALLER = "  if auth.uid() is null or public.is_photographer() is not true then\n" + FORBIDDEN
TOKEN = "  if public.gallery_importer_ok(p_token) is not true then\n" + FORBIDDEN
HELPERS = ("gallery_importer_ok(text)", "gallery_import_ready()", "gallery_import_allowed(uuid, uuid)", "gallery_imports_json(uuid)")
CALLS = ("request_gallery_import(uuid, text, text)", "list_gallery_imports(uuid)", "stop_gallery_import(uuid)")
IMPORTER = ("claim_gallery_import(text)", "progress_gallery_import(text, uuid, integer, integer)",
            "reserve_gallery_import_photos(text, uuid, jsonb)", "confirm_gallery_import_photos(text, uuid, jsonb, integer[])",
            "finish_gallery_import(text, uuid, jsonb)")
OPEN = ("gallery_import_waiting()",) + IMPORTER
TABLES = ("gallery_importer", "gallery_imports", "gallery_import_files")


def function_body(sql, name):
    """The body of one function of the migration, comments and all."""
    scan = check_sql.scan_sql(sql)
    found = None
    for start, end, statement in check_sql.statements(scan):
        function = check_sql.matches(check_sql.FUNCTION, statement)
        if function and function[1] == name:
            found = next(body for position, _, body in scan.bodies if start <= position < end)
    if found is None:
        raise AssertionError(f"no {name}() in the migration")
    return found


class GalleryImportsArtifactTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.all = {path.name: path.read_text(encoding="utf-8")
                   for path in (ROOT / "supabase/migrations").glob("*.sql")}
        cls.sql = cls.all[NAME]
        cls.script = (ROOT / "supabase/tests/0022_gallery_imports_smoke.sql").read_text(encoding="utf-8")
        cls.guide = (ROOT / "supabase/0022-gallery-imports.md").read_text(encoding="utf-8")

    def problems(self, old, new, count=1):
        """Structural findings for 0022 after one textual change to it."""
        self.assertEqual(self.sql.count(old), count, "the text this test changes is not in the migration as often as expected: " + old[:70])
        changed = dict(self.all)
        changed[NAME] = self.sql.replace(old, new)
        return [problem for problem in check_sql.check_migrations(changed) if problem.startswith(NAME)]

    def test_earlier_migrations_are_byte_identical(self):
        earlier = {
            "0001_core.sql": "140466986aa886b33767c951fbe5f265884d4bde6e44484e94a77599badb2668",
            "0020_gallery_uploads.sql": "c043976cda9de3e8dc88fad90a9387b1f42a3207f625c2cf0bf7b2624fb95a95",
            "0021_gallery_removal.sql": "39d1bfaeef9a2f4f1f1c1dc37fba5f26a8626a2361e26cd9d58e32ce63a3489d",
        }
        for name, digest in earlier.items():
            with self.subTest(name=name):
                self.assertEqual(hashlib.sha256((ROOT / "supabase/migrations" / name).read_bytes()).hexdigest(), digest)

    def test_generator_and_linter_agree_on_twenty_three_migrations(self):
        generated = build_migrations.build()
        self.assertEqual(tuple(generated), check_sql.LANDED_TARGETS)
        self.assertEqual(len(generated), 23)
        self.assertEqual(generated[NAME], self.sql)
        self.assertEqual(build_migrations.PLAN[NAME][1], [29])
        self.assertEqual(check_sql.check_migrations(generated), [])

    def test_the_migration_holds_three_tables_and_thirteen_functions_and_nothing_else(self):
        scan = check_sql.scan_sql(self.sql)
        created = re.findall(r"^create function public\.(\w+)\(", self.sql, re.M)
        self.assertEqual(len(created), 13)
        self.assertEqual(len(set(created)), 13)
        self.assertEqual(sorted(created), sorted(signature.split("(")[0] for signature in HELPERS + CALLS + OPEN))
        self.assertNotIn("create or replace", self.sql, "it replaces nothing that was released")
        self.assertEqual(re.findall(r"^create table public\.(\w+) \(", self.sql, re.M), list(TABLES))
        for table in TABLES:
            self.assertEqual(self.sql.count(f"alter table public.{table} enable row level security;"), 1, table)
            self.assertEqual(self.sql.count(f"revoke all on table public.{table} from public, anon, authenticated;"), 1, table)
        self.assertEqual(len(re.findall(r"^create (?:unique )?index ", self.sql, re.M)), 2)
        for word in ("alter table public.gallery_albums", "alter table public.gallery_photos", "alter table public.profiles", "drop ",
                     "create trigger", "create policy", "create extension", "grant select", "grant insert", "grant all"):
            self.assertNotIn(word, self.sql, word)
        # Every function runs as its owner with an empty search path.
        self.assertEqual(self.sql.count("security definer set search_path = '' as $$"), 13)
        # Who may call what: nobody the helpers, signed-in accounts the three, and the importer's six without an account.
        for signature in HELPERS + CALLS + OPEN:
            self.assertEqual(self.sql.count(f"revoke all on function public.{signature} from public, anon, authenticated;"), 1, signature)
        for signature in HELPERS:
            self.assertNotIn(f"grant execute on function public.{signature}", self.sql)
        for signature in CALLS:
            self.assertEqual(self.sql.count(f"grant execute on function public.{signature} to authenticated;"), 1, signature)
        for signature in OPEN:
            self.assertEqual(self.sql.count(f"grant execute on function public.{signature} to anon, authenticated;"), 1, signature)
        self.assertEqual(self.sql.count("grant execute on function"), 9)
        self.assertEqual([statement.strip().lower() for _, _, statement in check_sql.statements(scan)][0], "begin")

    def test_the_token_is_kept_as_a_hash_and_checked_before_anything_else(self):
        ok = function_body(self.sql, "gallery_importer_ok")
        self.assertIn("select p_token is not null and char_length(p_token) between 32 and 200", ok)
        self.assertIn("where g.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex'))", ok)
        # The row holds a SHA-256 in lower-case hexadecimal and nothing else; no token is in the file.
        self.assertIn("token_hash text not null check (token_hash ~ '^[0-9a-f]{64}$'),", self.sql)
        self.assertNotIn("insert into public.gallery_importer", self.sql)
        self.assertNotIn("update public.gallery_importer", self.sql)
        self.assertIsNone(re.search(r"'[0-9a-f]{64}'", self.sql), "no hash is written into the migration")
        # Each of the importer's five calls holds the token it is given against the hash first.
        for signature in IMPORTER:
            body = function_body(self.sql, signature.split("(")[0])
            self.assertTrue(re.match(r"\s*declare [^\n]*\nbegin\n" + re.escape(TOKEN), body) or re.match(r"\s*begin\n" + re.escape(TOKEN), body), signature)
            self.assertEqual(body.count("gallery_importer_ok(p_token)"), 1, signature)
            self.assertNotIn("auth.uid()", body, signature + ": the importer has no account")
        # The call anyone may make says yes or no, and reads nothing but whether an import waits.
        waiting = function_body(self.sql, "gallery_import_waiting")
        self.assertNotIn("p_token", waiting)
        self.assertNotIn("auth.uid()", waiting)
        self.assertEqual(re.findall(r"\bfrom public\.(\w+)", waiting), ["gallery_imports"])
        # The token's row is read by the two helpers and by nothing else; the bucket's key by nothing here.
        for name in re.findall(r"^create function public\.(\w+)\(", self.sql, re.M):
            body = function_body(self.sql, name)
            self.assertEqual("public.gallery_importer" in re.sub(r"public\.gallery_importer_ok", "", body), name in ("gallery_importer_ok", "gallery_import_ready"), name)
            self.assertNotIn("vault.", body, name)
            self.assertNotIn("decrypted_secret", body, name)

    def test_photographers_calls_ask_the_accounts_row_and_keep_the_rules_of_uploading(self):
        for signature in CALLS:
            body = function_body(self.sql, signature.split("(")[0])
            self.assertTrue(re.match(r"\s*declare [^\n]*\nbegin\n" + re.escape(CALLER), body), signature)
        request = function_body(self.sql, "request_gallery_import")
        # A folder is an id: nothing that could be an address reaches the importer.
        self.assertIn("p_folder !~ '^[A-Za-z0-9_-]{10,100}$'", request)
        self.assertIn("p_resource_key !~ '^[A-Za-z0-9_-]{1,100}$'", request)
        self.assertNotIn("http", request)
        self.assertIn("values (p_album, auth.uid(), p_folder, p_resource_key);", request)
        # The importer acts for the asker, by the rule a photographer's browser is held to.
        allowed = function_body(self.sql, "gallery_import_allowed")
        self.assertIn("where p.id = p_account and p.roles && array['photographer','admin']", allowed)
        self.assertIn("and (a.published_at is not null or 'admin' = any(p.roles) or a.created_by = p.id))", allowed)
        reserve = function_body(self.sql, "reserve_gallery_import_photos")
        released = function_body(self.all["0020_gallery_uploads.sql"], "reserve_gallery_photos")
        # The limits are the released ones, word for word.
        for line in ("     or jsonb_array_length(p_photos) not between 1 and 20\n",
                     "                    or (photo.item ->> 'full') !~ '^[1-9][0-9]{0,8}$' or (photo.item ->> 'thumb') !~ '^[1-9][0-9]{0,8}$'\n",
                     "  if album.next_number + wanted - 1 > 9999 then\n    raise exception 'gallery_full' using errcode = 'P0001';\n",
                     "                  (photo.item ->> 'full')::bigint, 900, moment),\n", "                  (photo.item ->> 'thumb')::bigint, 900, moment)) order by photo.place)\n"):
            self.assertEqual(reserve.count(line), 1, line)
            self.assertEqual(released.count(line), 1, line)
        self.assertIn("(photo.item ->> 'full')::bigint > 41943040 or (photo.item ->> 'thumb')::bigint > 2097152)", reserve)
        self.assertIn("(photo.item ->> 'full')::bigint > 41943040 or (photo.item ->> 'thumb')::bigint > 2097152)", released)
        self.assertIn("where p.uploaded_by = job.requested_by and p.status = 'pending') + wanted > 60 then", reserve)
        self.assertIn("where p.uploaded_by = auth.uid() and p.status = 'pending') + wanted > 60 then", released)
        self.assertIn("select job.album_id, first_number + photo.place::integer - 1, 'pending', job.requested_by\n", reserve)

    def test_the_linter_refuses_a_door_left_open_or_a_rule_dropped(self):
        cases = [
            # The token.
            ("char_length(p_token) between 32 and 200", "char_length(p_token) between 1 and 200", "gallery_importer_ok(text) must hold a token against the hash"),
            ("where g.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex'))", "where g.token_hash = p_token)", "gallery_importer_ok(text) must hold a token against the hash"),
            ("  select exists (select 1 from public.gallery_importer) and public.gallery_storage_ready()\n", "  select public.gallery_storage_ready()\n", "gallery_import_ready() must say whether"),
            # A photographers' call without its question, or for the wrong people.
            ("  if auth.uid() is null or public.is_photographer() is not true then\n" + FORBIDDEN + "  if p_album is null or p_folder is null",
             "  if p_album is null or p_folder is null", "request_gallery_import(uuid,text,text) must be for photographers and admins"),
            ("p_folder !~ '^[A-Za-z0-9_-]{10,100}$'", "char_length(p_folder) > 300", "must take a folder's id and a resource key"),
            ("  if public.gallery_import_ready() is not true then\n    raise exception 'gallery_storage_missing' using errcode = 'P0001';\n  end if;\n", "", "must refuse while importing is not set up"),
            ("  if exists (select 1 from public.gallery_imports i where i.album_id = p_album and i.status in ('queued','running')) then\n"
             "    raise exception 'gallery_import_busy' using errcode = 'P0001';\n  end if;\n", "", "must hold an album to one import at a time"),
            ("i.status in ('queued','running')) >= 3 then", "i.status in ('queued','running')) >= 300 then", "must hold an account to three imports at a time"),
            ("  values (p_album, auth.uid(), p_folder, p_resource_key);", "  values (p_album, album.created_by, p_folder, p_resource_key);", "must keep the import in the caller's name"),
            ("  if public.gallery_editor(job.requested_by) is not true then\n" + FORBIDDEN, "", "stop_gallery_import(uuid) must be for whoever asked"),
            ("    update public.gallery_imports i set status = 'stopped', finished_at = now() where i.id = p_import;",
             "    update public.gallery_imports i set status = 'stopped', finished_at = now() where i.album_id = job.album_id;", "must stop an import that waits or is at work"),
            # The importer's calls.
            ("     order by i.created_at limit 1 for update skip locked;", "     order by i.created_at desc limit 1 for update skip locked;", "must take the import that has waited longest"),
            ("      update public.gallery_imports i set status = 'failed', problem = 'not_allowed', finished_at = now() where i.id = job.id;\n      continue;\n",
             "      null;\n", "must fail an import whose asker may no longer add photos"),
            ("  if public.gallery_import_allowed(job.requested_by, job.album_id) is not true then\n    raise exception 'gallery_import_not_allowed' using errcode = 'P0001';\n  end if;\n",
             "", "must give numbers only while the asker may add photos"),
            ("     or jsonb_array_length(p_photos) not between 1 and 20\n", "     or jsonb_array_length(p_photos) not between 1 and 2000\n", "must give out twenty numbers at most"),
            ("(photo.item ->> 'full')::bigint > 41943040 or", "(photo.item ->> 'full')::bigint > 419430400 or", "must hold a photo to 40 MB"),
            ("p.status = 'pending') + wanted > 60 then", "p.status = 'pending') + wanted > 6000 then", "must hold the asker to sixty photos"),
            ("  select job.album_id, first_number + photo.place::integer - 1, 'pending', job.requested_by\n",
             "  select job.album_id, first_number + photo.place::integer - 1, 'ready', job.requested_by\n", "must keep each number as on its way, in the asker's name"),
            ("               join public.gallery_import_files f on f.album_id = job.album_id and f.file_id = photo.item ->> 'file') then\n"
             "    raise exception 'gallery_conflict' using errcode = 'P0001';\n  end if;\n", "               join public.gallery_import_files f on f.album_id = job.album_id and f.file_id = photo.item ->> 'file') then\n    null;\n  end if;\n",
             "must not put a file into an album that holds it"),
            ("   where p.album_id = job.album_id and p.number = any(arrived) and p.number <> all(twice) and p.status = 'pending' and p.uploaded_by = job.requested_by;",
             "   where p.album_id = job.album_id and p.number = any(arrived) and p.number <> all(twice);", "must show only the asker's photos that were on their way"),
            ("   where p.album_id = job.album_id and p.number = any(arrived) and p.number <> all(twice) and p.status = 'pending' and p.uploaded_by = job.requested_by;",
             "   where p.album_id = job.album_id and p.number = any(arrived) and p.status = 'pending' and p.uploaded_by = job.requested_by;", "and no file twice"),
            ("i.added + cardinality(arrived) - cardinality(twice), seen_at = now()", "i.added + cardinality(arrived), seen_at = now()", "must count a photo once"),
            ("  if job.status <> 'running' then\n    return jsonb_build_object('status', job.status);\n  end if;\n", "", "must leave an import that was stopped as it is"),
            ("    return jsonb_build_object('status', job.status, 'added', job.added);\n  end if;\n  -- Only numbers that this import's asker was given",
             "    null;\n  end if;\n  -- Only numbers that this import's asker was given", "must show nothing more for an import that is no longer at work"),
            ("     where p.album_id = job.album_id and p.number = any(named) and p.status = 'pending' and p.uploaded_by = job.requested_by;\n    return jsonb_build_object('status', job.status, 'added', job.added);",
             "     where p.album_id = job.album_id and p.number = any(named);\n    return jsonb_build_object('status', job.status, 'added', job.added);", "must show nothing more for an import that is no longer at work"),
            ("jsonb_array_length(p_result -> 'notes') > 50", "jsonb_array_length(p_result -> 'notes') > 5000", "must keep fifty notes at most"),
        ]
        for old, new, finding in cases:
            with self.subTest(finding=finding, old=old[:50]):
                found = self.problems(old, new)
                self.assertTrue(any(finding in problem for problem in found), found[:3] or "no finding")
        # The token's check is missing from one of the importer's calls, or comes second.
        for signature in IMPORTER:
            name = signature.split("(")[0]
            body = function_body(self.sql, name)
            with self.subTest(without_token=name):
                changed = dict(self.all)
                changed[NAME] = self.sql.replace(body, body.replace(TOKEN, "", 1))
                found = [problem for problem in check_sql.check_migrations(changed) if problem.startswith(NAME)]
                self.assertTrue(any("must check the importer's token before anything else" in problem for problem in found), found[:3])

    def test_the_linter_refuses_anything_beside_the_contract(self):
        cases = [
            # A privilege the contract does not give.
            ("grant execute on function public.request_gallery_import(uuid, text, text) to authenticated;",
             "grant execute on function public.request_gallery_import(uuid, text, text) to anon, authenticated;", "privileges may let signed-in accounts execute"),
            ("revoke all on function public.gallery_importer_ok(text) from public, anon, authenticated;\n", "", "gallery_importer_ok(text) must revoke"),
            ("revoke all on table public.gallery_importer from public, anon, authenticated;", "", "expected exactly one statement like"),
            ("alter table public.gallery_imports enable row level security;", "", "expected exactly one statement like"),
            # A function that does not run as its owner with an empty search path, or that writes where it must not.
            ("create function public.gallery_import_waiting() returns boolean\nlanguage sql stable security definer set search_path = '' as $$",
             "create function public.gallery_import_waiting() returns boolean\nlanguage sql stable security invoker set search_path = '' as $$", "must be SECURITY DEFINER"),
            ("create function public.gallery_imports_json(p_album uuid) returns jsonb\nlanguage sql stable security definer set search_path = '' as $$",
             "create function public.gallery_imports_json(p_album uuid) returns jsonb\nlanguage sql security definer set search_path = '' as $$", "reads; it must be STABLE"),
            ("  update public.gallery_imports i set seen_at = now() where i.id = p_import;\n  return jsonb_build_object('seconds', 900,",
             "  update public.gallery_albums a set cover_number = 1 where a.id = job.album_id;\n  return jsonb_build_object('seconds', 900,", "writes in a way its contract does not name"),
            ("commit;\n", "insert into public.gallery_importer (token_hash) values (repeat('ab', 32));\ncommit;\n", "installing must set no token"),
            ("commit;\n", "create table public.gallery_other (id integer);\ncommit;\n", "statement is outside the additive contract"),
        ]
        lower = self.sql.lower()
        for old, new, finding in cases:
            with self.subTest(finding=finding, old=old[:50]):
                source = self.sql if old in self.sql else lower
                self.assertEqual(source.count(old), 1, old[:60])
                changed = dict(self.all)
                changed[NAME] = source.replace(old, new)
                found = [problem for problem in check_sql.check_migrations(changed) if problem.startswith(NAME)]
                self.assertTrue(any(finding in problem for problem in found), found[:3] or "no finding")

    def test_the_check_script_proves_the_behaviour_and_rolls_back(self):
        script = self.script
        self.assertTrue(script.splitlines()[8].startswith("BEGIN ISOLATION LEVEL READ COMMITTED;"), script.splitlines()[8])
        self.assertEqual(script.rstrip().splitlines()[-1], "ROLLBACK;")
        self.assertIsNone(re.search(r"\bCOMMIT\b", script))
        self.assertIn("Never run on a member-data project.", script)
        # The invented token is long enough to be one, and is nowhere else in the repository's SQL.
        token = re.search(r"SELECT '([^']+)'::text", script)[1]
        self.assertGreaterEqual(len(token), 32)
        self.assertNotIn(token, self.sql)
        self.assertNotIn(token, self.guide)
        self.assertIn("INSERT INTO public.gallery_importer(token_hash) VALUES (encode(sha256(convert_to(pg_temp.token(),'UTF8')),'hex'));", script)
        for label in (
            "installed, importing is not set up and no token is the importer''s",
            "the bucket alone does not set importing up",
            "another token, none, a short or long one, and the hash itself are not",
            "a new import waits, and is the caller''s to stop",
            "another photographer sees it, and may not stop it",
            "an admin may stop a photographer''s import",
            "the importer takes the import that has waited longest",
            "then the next one: an import that is at work is not taken twice",
            "each photo gets the album''s next number, and its file is named with it",
            "the links are the signer''s: this object, this size, fifteen minutes",
            "the numbers are on their way in the asker''s name",
            "a visitor gets the photo, and reads who it is by: whoever asked for the import",
            "a file that is held gives no number",
            "whoever asked stops the import; what it added is counted",
            "a photo that arrives after the stop is not shown, and its number is given up",
            "a photo the import added before it was stopped stays",
            "a file that two runs of the importer both put is shown once",
            "the word of an import that is not at work shows nothing, and says how the import stands",
            "an import that was stopped stays stopped",
            "an import that is over stays as it ended",
            "an import that has not been heard of for eleven minutes waits again",
            "one that was heard of nine minutes ago is left to whoever has it",
            "an import whose asker may no longer add photos is not taken",
            "sixty of the asker''s photos are on their way, and no more",
            "the folder is imported again: the importer is told which of its files the album holds",
            "a deleted album''s imports go with it",
        ):
            self.assertEqual(script.count(label), 1, label)
        # Each refusal the migration names is provoked at least once.
        for refusal in ("gallery_forbidden", "gallery_invalid", "gallery_conflict", "gallery_storage_missing", "gallery_import_busy",
                        "gallery_too_many_imports", "gallery_import_not_allowed", "gallery_full", "gallery_too_many_uploads"):
            self.assertIn(f"'{refusal}')", script, refusal)
            self.assertIn(f"'{refusal}'", self.sql, refusal)
        # Every function of the migration is named in the script.
        for name in re.findall(r"^create function public\.(\w+)\(", self.sql, re.M):
            self.assertIn(f"public.{name}(", script, name)
        self.assertGreaterEqual(script.count("PERFORM pg_temp.fails("), 100)
        self.assertGreaterEqual(script.count("PERFORM pg_temp.ok("), 60)

    def test_the_guide_and_the_index_name_the_migration(self):
        index = (ROOT / "supabase/README.md").read_text(encoding="utf-8")
        self.assertIn("22. [0022_gallery_imports.sql](migrations/0022_gallery_imports.sql)", index)
        self.assertIn("[gallery imports migration and test guide](0022-gallery-imports.md)", index)
        self.assertTrue(re.search(r"\*\*0001 through 0023\*\*", index))
        blocks = re.findall(r"```sql\n(.*?)```", self.guide, re.S)
        self.assertEqual(len(blocks), 2, "the guide holds the preflight and the check, and no other SQL to run")
        self.assertEqual(len(re.findall(r"\bas (\w+)[,;]", blocks[0])), 3)
        self.assertEqual(len(re.findall(r"\bas (\w+)[,;]", blocks[1])), 5)
        for block in blocks:
            self.assertTrue(block.lstrip().startswith("select"), block[:40])
            for word in ("insert", "update", "delete", "create", "alter", "drop", "grant", "revoke"):
                self.assertIsNone(re.search(rf"\b{word}\b", block), word)
        # Every function and table of the migration is in the guide, and every refusal it adds.
        for name in re.findall(r"^create function public\.(\w+)\(", self.sql, re.M):
            self.assertTrue(f"`{name}`" in self.guide or f"`{name}(" in self.guide, name)
        for table in TABLES:
            self.assertIn(f"`{table}`", self.guide, table)
        for refusal in ("gallery_import_busy", "gallery_too_many_imports", "gallery_import_not_allowed", "gallery_storage_missing"):
            self.assertIn(f"`{refusal}`", self.guide, refusal)
        # The token is set by hand, later; the guide shows the shape, and no value.
        self.assertIn("insert into public.gallery_importer (token_hash)", self.guide)
        self.assertIn("`GALLERY_IMPORT_TOKEN`", self.guide)
        self.assertIn("`GOOGLE_DRIVE_API_KEY`", self.guide)
        self.assertIsNone(re.search(r"[0-9a-f]{64}", self.guide))


if __name__ == "__main__":
    unittest.main()
