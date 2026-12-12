"""Offline contracts for migration 0023 (the database starts the importer).

These tests read text. They do not run PostgreSQL: what the functions do is proved by
supabase/tests/0023_gallery_import_trigger_smoke.sql and scripts/run_db_tests.py against a
throwaway database in CI.
"""

import hashlib
from pathlib import Path
import re
import unittest

from scripts import build_migrations, check_sql


ROOT = Path(__file__).resolve().parents[1]
NAME = "0023_gallery_import_trigger.sql"
RELEASED = "0022_gallery_imports.sql"
FORBIDDEN = "    raise exception 'gallery_forbidden' using errcode = '42501';\n  end if;\n"
CALLER = "  if auth.uid() is null or public.is_photographer() is not true then\n" + FORBIDDEN
START = "  perform public.gallery_import_start();\n"
COMMENT = ("  -- The import is kept first. Then the importer is started for it; whether\n"
           "  -- that works changes nothing of the import.\n")
TOKEN_NAME = "calblue_gallery_import_trigger_token"


def function_body(sql, name):
    """The body of one function of a migration, comments and all."""
    scan = check_sql.scan_sql(sql)
    found = None
    for start, end, statement in check_sql.statements(scan):
        function = check_sql.matches(check_sql.FUNCTION, statement)
        if function and function[1] == name:
            found = next(body for position, _, body in scan.bodies if start <= position < end)
    if found is None:
        raise AssertionError(f"no {name}() in the migration")
    return found


class GalleryImportTriggerArtifactTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.all = {path.name: path.read_text(encoding="utf-8")
                   for path in (ROOT / "supabase/migrations").glob("*.sql")}
        cls.sql = cls.all[NAME]
        cls.script = (ROOT / "supabase/tests/0023_gallery_import_trigger_smoke.sql").read_text(encoding="utf-8")
        cls.guide = (ROOT / "supabase/0023-gallery-import-trigger.md").read_text(encoding="utf-8")

    def problems(self, old, new, count=1):
        """Structural findings for 0023 after one textual change to it."""
        self.assertEqual(self.sql.count(old), count, "the text this test changes is not in the migration as often as expected: " + old[:70])
        changed = dict(self.all)
        changed[NAME] = self.sql.replace(old, new)
        return [problem for problem in check_sql.check_migrations(changed) if problem.startswith(NAME)]

    def test_earlier_migrations_are_byte_identical(self):
        earlier = {
            "0001_core.sql": "140466986aa886b33767c951fbe5f265884d4bde6e44484e94a77599badb2668",
            "0021_gallery_removal.sql": "39d1bfaeef9a2f4f1f1c1dc37fba5f26a8626a2361e26cd9d58e32ce63a3489d",
            "0022_gallery_imports.sql": "48136db5b884b9668cb18ee656d8fed27fcff171947bb83a6499f01649f08d90",
        }
        for name, digest in earlier.items():
            with self.subTest(name=name):
                self.assertEqual(hashlib.sha256((ROOT / "supabase/migrations" / name).read_bytes()).hexdigest(), digest)

    def test_generator_and_linter_agree_on_twenty_three_migrations(self):
        generated = build_migrations.build()
        self.assertEqual(tuple(generated), check_sql.LANDED_TARGETS)
        self.assertEqual(len(generated), 23)
        self.assertEqual(generated[NAME], self.sql)
        self.assertEqual(build_migrations.PLAN[NAME][1], [30])
        self.assertEqual(check_sql.check_migrations(generated), [])

    def test_the_migration_holds_one_table_one_helper_one_extension_and_one_replaced_function(self):
        self.assertEqual(re.findall(r"^create function public\.(\w+)\(", self.sql, re.M), ["gallery_import_start"])
        self.assertEqual(re.findall(r"^create or replace function public\.(\w+)\(", self.sql, re.M), ["request_gallery_import"])
        self.assertEqual(re.findall(r"^create table public\.(\w+) \(", self.sql, re.M), ["gallery_import_trigger"])
        for statement in ("alter table public.gallery_import_trigger enable row level security;",
                          "revoke all on table public.gallery_import_trigger from public, anon, authenticated;",
                          # The extension that sends requests is in a schema of its own, which no API role may use.
                          "create schema gallery_http;", "revoke all on schema gallery_http from public, anon, authenticated;",
                          "create extension http with schema gallery_http;",
                          "revoke all on function public.gallery_import_start() from public, anon, authenticated;"):
            self.assertEqual(self.sql.count(statement), 1, statement)
        self.assertEqual(len(re.findall(r"^create (?:schema|extension) ", self.sql, re.M)), 2)
        # Nothing is granted: the helper is for the database's owner, and asking keeps the privileges it has.
        for word in ("grant ", "revoke all on function public.request_gallery_import", "alter table public.gallery_albums", "alter table public.gallery_imports",
                     "alter table public.profiles", "drop ", "create trigger", "create policy", "create index", "schema extensions", "schema public"):
            self.assertNotIn(word, self.sql, word)
        self.assertEqual(self.sql.count("security definer set search_path = '' as $$"), 2)
        # The row holds one address of the web without a space, a branch's name and an HTTP status.
        for line in ("  only_row   boolean primary key default true check (only_row),\n",
                     "  url        text not null check (url ~ '^https?://[!-~]+$' and char_length(url) <= 300),\n",
                     "  ref        text not null default 'main' check (ref ~ '^[A-Za-z0-9._/-]{1,100}$'),\n",
                     "  answered   integer check (answered between 0 and 999),\n"):
            self.assertEqual(self.sql.count(line), 1, line)
        # No address and no token are in the file.
        for word in ("https://", "http://", "api.github.com", "insert into public.gallery_import_trigger", "vault.create_secret", "github_pat_", "ghp_"):
            self.assertNotIn(word, self.sql, word)
        # A count in a pattern may not be above 255: PostgreSQL takes the table and refuses its first row.
        for count in re.findall(r"\{(\d+)(?:,(\d*))?\}", self.sql):
            for number in count:
                self.assertLessEqual(int(number or 0), 255, count)
        scan = check_sql.scan_sql(self.sql)
        self.assertEqual([statement.strip().lower() for _, _, statement in check_sql.statements(scan)][0], "begin")

    def test_asking_is_the_released_function_with_one_statement_more(self):
        released = function_body(self.all[RELEASED], "request_gallery_import")
        now = function_body(self.sql, "request_gallery_import")
        self.assertEqual(now.count(START), 1)
        self.assertEqual(now.count(COMMENT), 1)
        self.assertEqual(now.replace(COMMENT, "").replace(START, ""), released, "every released line is there, in its place")
        # Once the import is kept, and before the answer.
        self.assertEqual(now.count("  values (p_album, auth.uid(), p_folder, p_resource_key);\n" + START + "  return public.gallery_imports_json(p_album);\n"), 1)
        self.assertTrue(re.match(r"\s*declare [^\n]*\nbegin\n" + re.escape(CALLER), now))
        # Its declaration is the released one.
        declared = "function public.request_gallery_import(p_album uuid, p_folder text, p_resource_key text) returns jsonb\nlanguage plpgsql security definer set search_path = '' as $$"
        self.assertEqual(self.sql.count("create or replace " + declared), 1)
        self.assertEqual(self.all[RELEASED].count("create " + declared), 1)
        # Asking knows nothing of how the importer is started.
        for word in ("vault.", "decrypted_secret", "gallery_http", "gallery_import_trigger", "http"):
            self.assertNotIn(word, now.replace("gallery_import_start", ""), word)

    def test_the_importer_is_started_with_the_vaults_token_and_the_token_goes_nowhere_else(self):
        start = function_body(self.sql, "gallery_import_start")
        self.assertTrue(re.match(r"\s*declare target public\.gallery_import_trigger; secret text; answer integer;\nbegin\n"
                                 r"  select t\.\* into target from public\.gallery_import_trigger t;\n  if not found then\n    return null;\n  end if;\n", start))
        self.assertIn(f"  select v.decrypted_secret into secret from vault.decrypted_secrets v where v.name = '{TOKEN_NAME}';\n"
                      "  if secret is null or secret = '' then\n    return null;\n  end if;\n", start)
        # The token is declared, read, looked at twice, and put into one header.
        self.assertEqual(len(re.findall(r"\bsecret\b", start)), 5)
        self.assertEqual(start.count("gallery_http.http_header('Authorization', 'Bearer ' || secret)"), 1)
        # One request, to the row's address, naming the row's branch and nothing else.
        self.assertEqual(start.count("gallery_http.http("), 1)
        self.assertIn("      from gallery_http.http(('POST', target.url,\n", start)
        self.assertIn("'application/json', jsonb_build_object('ref', target.ref)::text)::gallery_http.http_request) h;", start)
        self.assertIn("    perform gallery_http.http_set_curlopt('CURLOPT_TIMEOUT_MS', '4000');\n", start)
        # It answers with nothing but null, the status, or 0; it raises nothing; it reads no caller.
        self.assertEqual(re.findall(r"\breturn ([^;]+);", start), ["null", "null", "answer", "0"])
        self.assertEqual(start.count("exception when others then"), 2)
        self.assertNotIn("raise", start)
        self.assertNotIn("auth.uid()", start)
        self.assertEqual(re.findall(r"\b(?:insert into|update|delete from) (\S+)", start), ["public.gallery_import_trigger"])
        self.assertIn("  update public.gallery_import_trigger t set asked_at = now(), answered = answer where t.only_row;\n", start)

    def test_the_linter_refuses_a_rule_dropped_or_a_door_left_open(self):
        busy = ("  if exists (select 1 from public.gallery_imports i where i.album_id = p_album and i.status in ('queued','running')) then\n"
                "    raise exception 'gallery_import_busy' using errcode = 'P0001';\n  end if;\n")
        cases = [
            # Asking for an import.
            (START, "", "must keep the import in the caller's name, then start the importer, then answer as before"),
            ("begin\n" + CALLER, "begin\n" + START + CALLER, "must be for photographers and admins, and ask that first"),
            ("begin\n" + CALLER, "begin\n" + START + CALLER, "must start the importer once, through the helper"),
            (CALLER + "  if p_album is null or p_folder is null", "  if p_album is null or p_folder is null", "must be for photographers and admins, and ask that first"),
            ("p_folder !~ '^[A-Za-z0-9_-]{10,100}$'", "char_length(p_folder) > 300", "must take a folder's id and a resource key"),
            ("  if public.gallery_import_ready() is not true then\n    raise exception 'gallery_storage_missing' using errcode = 'P0001';\n  end if;\n", "", "must refuse while importing is not set up"),
            ("  select a.* into album from public.gallery_albums a where a.id = p_album for update;", "  select a.* into album from public.gallery_albums a where a.id = p_album;", "must lock the album it asks for"),
            ("(album.published_at is null and public.gallery_editor(album.created_by) is not true)", "false", "must not import into somebody else's draft"),
            (busy, "", "must hold an album to one import at a time"),
            ("i.status in ('queued','running')) >= 3 then", "i.status in ('queued','running')) >= 300 then", "must hold an account to three imports at a time"),
            ("  values (p_album, auth.uid(), p_folder, p_resource_key);", "  values (p_album, album.created_by, p_folder, p_resource_key);", "must keep the import in the caller's name"),
            (START, "  perform (select count(*) from vault.decrypted_secrets);\n" + START, "read neither the token nor the address itself"),
            (START, "  update public.gallery_import_trigger set ref = p_folder;\n" + START, "writes in a way its contract does not name"),
            # Starting the importer.
            ("  if not found then\n    return null;\n  end if;\n  select v.decrypted_secret", "  select v.decrypted_secret", "must send nothing while no address is set"),
            ("  if secret is null or secret = '' then\n    return null;\n  end if;\n", "", "must read the token from the Vault, and send nothing without one"),
            (f"where v.name = '{TOKEN_NAME}'", "where v.name = 'calblue_gallery_storage_secret'", "must read the token from the Vault"),
            ("    perform gallery_http.http_set_curlopt('CURLOPT_TIMEOUT_MS', '4000');\n", "", "must wait four seconds at most"),
            ("'CURLOPT_TIMEOUT_MS', '4000'", "'CURLOPT_TIMEOUT_MS', '400000'", "must wait four seconds at most"),
            ("gallery_http.http(('POST', target.url,", "gallery_http.http(('POST', 'https://example.invalid/start',", "to the address the database holds"),
            ("jsonb_build_object('ref', target.ref)::text", "jsonb_build_object('ref', secret)::text", "must name the branch and nothing else"),
            ("jsonb_build_object('ref', target.ref)::text", "jsonb_build_object('ref', secret)::text", "for the one request's header and for nothing else"),
            ("  exception when others then\n    answer := 0;\n  end;\n", "  end;\n", "take a request that fails for one that was not answered"),
            ("  return answer;\nexception when others then\n  return 0;\nend $$;", "  return answer;\nend $$;", "must write the answer down, and raise nothing"),
            ("  update public.gallery_import_trigger t set asked_at = now(), answered = answer where t.only_row;\n", "", "must write the answer down, and raise nothing"),
            ("  return answer;\n", "  return length(secret);\n", "must answer with nothing but null, the HTTP status, or 0"),
            ("    answer := 0;\n  end;\n", "    raise warning 'the importer was not started';\n    answer := 0;\n  end;\n", "must raise nothing and write nothing to the log"),
            ("  answer := coalesce(answer, 0);\n", "  answer := coalesce(answer, 0);\n  update public.gallery_imports set problem = left(secret, 40);\n", "writes in a way its contract does not name"),
            ("create function public.gallery_import_start() returns integer\nlanguage plpgsql security definer set search_path = '' as $$",
             "create function public.gallery_import_start() returns integer\nlanguage plpgsql security invoker set search_path = '' as $$", "must be SECURITY DEFINER"),
            ("create function public.gallery_import_start() returns integer\nlanguage plpgsql security definer set search_path = '' as $$",
             "create function public.gallery_import_start() returns integer\nlanguage plpgsql security definer set search_path = public as $$", "needs fixed empty search_path"),
        ]
        for old, new, finding in cases:
            with self.subTest(finding=finding, old=old[:50]):
                found = self.problems(old, new)
                self.assertTrue(any(finding in problem for problem in found), found[:3] or "no finding")

    def test_the_linter_refuses_anything_beside_the_contract(self):
        revoke = "revoke all on function public.gallery_import_start() from public, anon, authenticated;\n"
        cases = [
            # A privilege the contract does not give.
            (revoke, revoke + "grant execute on function public.gallery_import_start() to authenticated;\n", "privileges may let signed-in accounts execute"),
            (revoke, revoke + "grant execute on function public.request_gallery_import(uuid, text, text) to anon;\n", "privileges may let signed-in accounts execute"),
            (revoke, "", "gallery_import_start() must revoke"),
            ("revoke all on table public.gallery_import_trigger from public, anon, authenticated;\n", "", "expected exactly one statement like"),
            ("alter table public.gallery_import_trigger enable row level security;\n", "", "expected exactly one statement like"),
            # The extension outside its own schema, or its schema open.
            ("revoke all on schema gallery_http from public, anon, authenticated;\n", "", "expected exactly one statement like"),
            ("revoke all on schema gallery_http from public, anon, authenticated;\n",
             "revoke all on schema gallery_http from public, anon, authenticated;\ngrant usage on schema gallery_http to authenticated;\n", "unsupported privilege change"),
            ("create extension http with schema gallery_http;", "create extension http with schema extensions;", "statement is outside the additive contract"),
            ("create extension http with schema gallery_http;", "create extension http;", "statement is outside the additive contract"),
            # An address or a token set while installing; anything else.
            ("COMMIT;\n", "insert into public.gallery_import_trigger (url) values ('https://example.invalid/start');\nCOMMIT;\n", "installing must set no address and no token"),
            ("COMMIT;\n", f"select vault.create_secret('invented', '{TOKEN_NAME}');\nCOMMIT;\n", "installing must set no address and no token"),
            ("COMMIT;\n", "create table public.gallery_other (id integer);\nCOMMIT;\n", "statement is outside the additive contract"),
            ("COMMIT;\n", "create function public.gallery_other() returns integer\nlanguage sql security definer set search_path = '' as $$ select 1 $$;\nCOMMIT;\n",
             "is not a function this migration may create"),
        ]
        for old, new, finding in cases:
            with self.subTest(finding=finding, old=old[:50], new=new[-60:]):
                found = self.problems(old, new)
                self.assertTrue(any(finding in problem for problem in found), found[:3] or "no finding")

    def test_the_check_script_proves_the_behaviour_and_rolls_back(self):
        script = self.script
        self.assertTrue(script.splitlines()[9].startswith("BEGIN ISOLATION LEVEL READ COMMITTED;"), script.splitlines()[9])
        self.assertEqual(script.rstrip().splitlines()[-1], "ROLLBACK;")
        self.assertIsNone(re.search(r"\bCOMMIT\b", script))
        self.assertIn("Never run on a member-data project.", script)
        # The invented token is in the script and in no other place.
        token = re.search(r"SELECT '(invented-trigger-token[^']+)'::text", script)[1]
        self.assertNotIn(token, self.sql)
        self.assertNotIn(token, self.guide)
        self.assertEqual(script.count(f"SELECT vault.create_secret(pg_temp.token(),'{TOKEN_NAME}') IS NOT NULL;"), 2)
        # Every address the script sets is on the database's own machine, at the port where nothing listens. No request leaves it.
        addresses = re.findall(r"INSERT INTO public\.gallery_import_trigger\([^)]*\) VALUES \((?:false,)?(NULL|'[^']*')", script)
        self.assertGreaterEqual(len(addresses), 14)
        for address in addresses:
            self.assertTrue(address == "NULL" or address == "'http://'" or "127.0.0.1" in address, address)
        self.assertEqual({address for address in addresses if address.startswith("'http://127.0.0.1:9/invented")}, {"'http://127.0.0.1:9/invented/start'"})
        for word in ("api.github.com", "github.com", "calbluefc", "supabase.co"):
            self.assertNotIn(word, script, word)
        for label in (
            "the http extension is in its own schema",
            "no API role may use that schema",
            "no API role calls the helper",
            "asking for an import is for signed-in accounts only, as before",
            "no API role touches gallery_import_trigger",
            "installed, no address is set and nothing is sent",
            "while importing is not set up no import is kept, and nothing is asked",
            "without an address an import is kept and waits, as before",
            "an address without a token sends nothing",
            "a token without an address sends nothing",
            "an address that does not answer is written down as 0",
            "a request that is refused keeps no import and asks nothing",
            "the import is kept though the importer could not be started",
            "asking for an import asks for the importer, once the import is kept",
            "the answer holds nothing of the token or of the address",
            "and so does the next import, into a draft",
            "a fourth import of one account is refused, and asks nothing",
            "who may not ask keeps no import and asks nothing",
            "an admin''s import is kept, and the importer is asked for",
            "the token is in the Vault, and in no row of the gallery",
            "starting the importer is not in the audit log",
            "without the token nothing is sent again",
        ):
            self.assertEqual(script.count(label), 1, label)
        # Each refusal of asking is provoked through the replaced function.
        for refusal in ("gallery_forbidden", "gallery_invalid", "gallery_conflict", "gallery_storage_missing", "gallery_import_busy", "gallery_too_many_imports"):
            self.assertIn(f"'{refusal}')", script, refusal)
            self.assertIn(f"'{refusal}'", self.sql, refusal)
        for name in ("gallery_import_start", "request_gallery_import"):
            self.assertIn(f"public.{name}(", script, name)
        self.assertGreaterEqual(script.count("PERFORM pg_temp.fails("), 30)
        self.assertGreaterEqual(script.count("PERFORM pg_temp.ok("), 30)

    def test_the_guide_and_the_index_name_the_migration(self):
        index = (ROOT / "supabase/README.md").read_text(encoding="utf-8")
        self.assertIn("23. [0023_gallery_import_trigger.sql](migrations/0023_gallery_import_trigger.sql)", index)
        self.assertIn("[gallery import trigger migration and test guide](0023-gallery-import-trigger.md)", index)
        self.assertTrue(re.search(r"\*\*0001 through 0023\*\*", index))
        blocks = re.findall(r"```sql\n(.*?)```", self.guide, re.S)
        self.assertEqual(len(blocks), 2, "the guide holds the preflight and the check, and no other SQL to run")
        self.assertEqual(len(re.findall(r"\bas (\w+)[,;]", blocks[0])), 4)
        self.assertEqual(len(re.findall(r"\bas (\w+)[,;]", blocks[1])), 5)
        for block in blocks:
            self.assertTrue(block.lstrip().startswith("select"), block[:40])
            for word in ("insert", "update", "delete", "create", "alter", "drop", "grant", "revoke"):
                self.assertIsNone(re.search(rf"\b{word}\b", block), word)
        # Everything the migration adds is in the guide.
        for name in ("gallery_import_trigger", "gallery_import_start", "request_gallery_import", "gallery_http", TOKEN_NAME):
            self.assertIn(f"`{name}`", self.guide, name)
        # The address and the token are set by hand, later. The guide shows the shape and no value, and says what each answer means.
        self.assertIn(f"select vault.create_secret('<the token>', '{TOKEN_NAME}');", self.guide)
        self.assertIn("insert into public.gallery_import_trigger (url)", self.guide)
        self.assertIn("/actions/workflows/import-gallery-photos.yml/dispatches", self.guide)
        self.assertIsNone(re.search(r"github_pat_|ghp_[A-Za-z0-9]", self.guide))
        for answer in ("`204`", "`401`", "`403`", "`404`", "`422`", "`0`", "`null`"):
            self.assertIn(f"| {answer} |", self.guide, answer)

    def test_the_workflow_the_database_starts_can_be_started_by_hand(self):
        workflow = (ROOT / ".github/workflows/import-gallery-photos.yml").read_text(encoding="utf-8")
        self.assertEqual(workflow.count("\n  workflow_dispatch:\n"), 1)
        # It takes nothing from whoever starts it: no inputs, and the same steps as on its schedule.
        self.assertNotIn("inputs:", workflow)
        self.assertNotIn("github.event.inputs", workflow)


if __name__ == "__main__":
    unittest.main()
