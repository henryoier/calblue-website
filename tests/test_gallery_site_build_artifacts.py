"""Offline contracts for migration 0025 (the database starts the site's build for a published album).

These tests read text. They do not run PostgreSQL: what the functions and the triggers do is proved by
supabase/tests/0025_gallery_site_build_smoke.sql and scripts/run_db_tests.py against a
throwaway database in CI.
"""

import hashlib
from pathlib import Path
import re
import unittest

from scripts import build_migrations, check_sql


ROOT = Path(__file__).resolve().parents[1]
NAME = "0025_gallery_site_build.sql"
TOKEN_NAME = "calblue_gallery_import_trigger_token"
START = "  perform public.gallery_site_build_start();\n"
MINUTE = ("  if target.answered between 200 and 299 and target.asked_at > now() - interval '60 seconds' then\n"
          "    return null;\n  end if;\n")
CHANGED = ("create trigger gallery_albums_site_build after update on public.gallery_albums\n"
           "  for each row when (not new.legacy and (old.published_at is not null or new.published_at is not null)\n"
           "                     and (old.slug, old.title, old.competition, old.played_on, old.cover_number, old.credit, old.published_at is null)\n"
           "                         is distinct from (new.slug, new.title, new.competition, new.played_on, new.cover_number, new.credit, new.published_at is null))\n"
           "  execute function public.gallery_album_site_build();\n")
DELETED = ("create trigger gallery_albums_site_build_deleted after delete on public.gallery_albums\n"
           "  for each row when (not old.legacy and old.published_at is not null)\n"
           "  execute function public.gallery_album_site_build();\n")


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


class GallerySiteBuildArtifactTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.all = {path.name: path.read_text(encoding="utf-8")
                   for path in (ROOT / "supabase/migrations").glob("*.sql")}
        cls.sql = cls.all[NAME]
        cls.script = (ROOT / "supabase/tests/0025_gallery_site_build_smoke.sql").read_text(encoding="utf-8")
        cls.guide = (ROOT / "supabase/0025-gallery-site-build.md").read_text(encoding="utf-8")

    def problems(self, old, new, count=1):
        """Structural findings for 0025 after one textual change to it."""
        self.assertEqual(self.sql.count(old), count, "the text this test changes is not in the migration as often as expected: " + old[:70])
        changed = dict(self.all)
        changed[NAME] = self.sql.replace(old, new)
        return [problem for problem in check_sql.check_migrations(changed) if problem.startswith(NAME)]

    def test_earlier_migrations_are_byte_identical(self):
        earlier = {
            "0001_core.sql": "140466986aa886b33767c951fbe5f265884d4bde6e44484e94a77599badb2668",
            "0019_gallery_albums.sql": "c559c34bff9a47110ff5476948d6b85f230783bbe203fc692ff44ffe115b4a4d",
            "0021_gallery_removal.sql": "39d1bfaeef9a2f4f1f1c1dc37fba5f26a8626a2361e26cd9d58e32ce63a3489d",
            "0023_gallery_import_trigger.sql": "aa7ea1f8173f12e20442af93e7fe8a8686c45a1b06dd77f86246ae21fda5b54d",
            "0024_team_waiting.sql": "1e36c07f9f3c96deefd710df99edcf45806abe93b65e91b9ef64c76e290f8353",
        }
        for name, digest in earlier.items():
            with self.subTest(name=name):
                self.assertEqual(hashlib.sha256((ROOT / "supabase/migrations" / name).read_bytes()).hexdigest(), digest)

    def test_generator_and_linter_agree_on_twenty_seven_migrations(self):
        generated = build_migrations.build()
        self.assertEqual(tuple(generated), check_sql.LANDED_TARGETS)
        self.assertEqual(len(generated), 27)
        self.assertEqual(generated[NAME], self.sql)
        self.assertEqual(build_migrations.PLAN[NAME][1], [32])
        self.assertEqual(check_sql.check_migrations(generated), [])

    def test_the_migration_holds_one_table_two_functions_and_two_triggers(self):
        self.assertEqual(re.findall(r"^create function public\.(\w+)\(", self.sql, re.M), ["gallery_site_build_start", "gallery_album_site_build"])
        self.assertEqual(re.findall(r"^create table public\.(\w+) \(", self.sql, re.M), ["gallery_site_build"])
        self.assertEqual(re.findall(r"^create trigger (\w+) ", self.sql, re.M), ["gallery_albums_site_build", "gallery_albums_site_build_deleted"])
        for statement in ("alter table public.gallery_site_build enable row level security;",
                          "revoke all on table public.gallery_site_build from public, anon, authenticated;",
                          "revoke all on function public.gallery_site_build_start() from public, anon, authenticated;",
                          "revoke all on function public.gallery_album_site_build() from public, anon, authenticated;",
                          CHANGED, DELETED):
            self.assertEqual(self.sql.count(statement), 1, statement)
        # Nothing is granted, no released function is replaced, and no released table is changed.
        for word in ("grant ", "create or replace", "alter table public.gallery_albums", "alter table public.gallery_photos", "drop ", "create policy",
                     "create index", "create schema", "create extension", "before update", "before delete", "instead of", "for each statement"):
            self.assertNotIn(word, self.sql, word)
        self.assertEqual(self.sql.count("security definer set search_path = '' as $$"), 2)
        # The row holds one address of the web without a space, a branch's name and an HTTP status: as the row of 0023 does.
        for line in ("  only_row   boolean primary key default true check (only_row),\n",
                     "  url        text not null check (url ~ '^https?://[!-~]+$' and char_length(url) <= 300),\n",
                     "  ref        text not null default 'main' check (ref ~ '^[A-Za-z0-9._/-]{1,100}$'),\n",
                     "  answered   integer check (answered between 0 and 999),\n"):
            self.assertEqual(self.sql.count(line), 1, line)
            self.assertEqual(self.all["0023_gallery_import_trigger.sql"].count(line), 1, line)
        # No address and no token are in the file.
        for word in ("https://", "http://", "api.github.com", "insert into public.gallery_site_build", "vault.create_secret", "github_pat_", "ghp_"):
            self.assertNotIn(word, self.sql, word)
        for count in re.findall(r"\{(\d+)(?:,(\d*))?\}", self.sql):
            for number in count:
                self.assertLessEqual(int(number or 0), 255, count)
        scan = check_sql.scan_sql(self.sql)
        self.assertEqual([statement.strip().lower() for _, _, statement in check_sql.statements(scan)][0], "begin")

    def test_the_triggers_watch_what_the_site_writes_of_an_album_and_nothing_else(self):
        # What the site writes of an album: scripts/build_gallery_albums.py reads these of each published album.
        build = (ROOT / "scripts/build_gallery_albums.py").read_text(encoding="utf-8")
        self.assertIn('return {"slug": source["slug"], "title": source["title"], "competition": competition, "played_on": source["played_on"],\n'
                      '            "photos": source["photos"], "cover": source["cover"], "legacy": source["legacy"], "credit": credit}', build)
        watched = re.search(r"\(old\.slug, ([^)]*), old\.published_at is null\)", CHANGED)[1]
        self.assertEqual(watched, "old.title, old.competition, old.played_on, old.cover_number, old.credit")
        # Every column the albums have is either watched, or not written by the site. The photos are not in this (the guide says so).
        columns = re.search(r"create table public\.gallery_albums \((.*?)\n\);", self.all["0019_gallery_albums.sql"], re.S)[1]
        names = re.findall(r"^  (\w+) ", columns, re.M) + ["credit"]   # the credit came with 0021
        self.assertIn("alter table public.gallery_albums add column credit text", self.all["0021_gallery_removal.sql"])
        not_written = {"id", "legacy", "next_number", "created_by", "created_at", "updated_at"}
        self.assertEqual(set(names) - not_written, {"slug", "title", "competition", "played_on", "cover_number", "published_at", "credit"})
        for name in set(names) - not_written:
            self.assertIn(f"old.{name}", CHANGED, name)
            self.assertIn(f"new.{name}", CHANGED, name)
        # Both run after the change, for each row, and only for an album a photographer added that is or was public.
        for trigger in (CHANGED, DELETED):
            self.assertEqual(len(re.findall(r" after (?:update|delete) on public\.gallery_albums\n  for each row when \(not (?:new|old)\.legacy and ", trigger)), 1)
            self.assertTrue(trigger.endswith("  execute function public.gallery_album_site_build();\n"))
        self.assertIn("(old.published_at is not null or new.published_at is not null)", CHANGED)
        self.assertIn("when (not old.legacy and old.published_at is not null)", DELETED)

    def test_the_build_is_started_with_the_vaults_token_and_the_token_goes_nowhere_else(self):
        start = function_body(self.sql, "gallery_site_build_start")
        self.assertTrue(re.match(r"\s*declare target public\.gallery_site_build; secret text; answer integer;\nbegin\n"
                                 r"  select t\.\* into target from public\.gallery_site_build t for update skip locked;\n  if not found then\n    return null;\n  end if;\n"
                                 + re.escape(MINUTE), start))
        self.assertIn(f"  select v.decrypted_secret into secret from vault.decrypted_secrets v where v.name = '{TOKEN_NAME}';\n"
                      "  if secret is null or secret = '' then\n    return null;\n  end if;\n", start)
        # The token is the one that starts the importer: one secret, kept once.
        self.assertIn(f"where v.name = '{TOKEN_NAME}'", function_body(self.all["0023_gallery_import_trigger.sql"], "gallery_import_start"))
        self.assertEqual(len(re.findall(r"\bsecret\b", start)), 5)
        self.assertEqual(start.count("gallery_http.http_header('Authorization', 'Bearer ' || secret)"), 1)
        # One request, to the row's address, naming the row's branch and nothing else: the request of 0023, under its own name.
        self.assertEqual(start.count("gallery_http.http("), 1)
        self.assertIn("      from gallery_http.http(('POST', target.url,\n", start)
        self.assertIn("'application/json', jsonb_build_object('ref', target.ref)::text)::gallery_http.http_request) h;", start)
        self.assertIn("    perform gallery_http.http_set_curlopt('CURLOPT_TIMEOUT_MS', '4000');\n", start)
        self.assertIn("gallery_http.http_header('User-Agent', 'calblue-gallery-site-build')", start)
        importer = function_body(self.all["0023_gallery_import_trigger.sql"], "gallery_import_start")
        request = lambda body: body[body.index("  begin\n    perform gallery_http"):body.index("  answer := coalesce(answer, 0);\n")]
        self.assertEqual(request(start).replace("calblue-gallery-site-build", "calblue-gallery-import"), request(importer))
        # It answers with nothing but null, the status, or 0; it raises nothing; it reads no caller.
        self.assertEqual(re.findall(r"\breturn ([^;]+);", start), ["null", "null", "null", "answer", "0"])
        self.assertEqual(start.count("exception when others then"), 2)
        self.assertNotIn("raise", start)
        self.assertNotIn("auth.uid()", start)
        self.assertEqual(re.findall(r"\b(?:insert into|update|delete from) ((?:public|vault|auth)\.\S+)", start), ["public.gallery_site_build"])
        self.assertIn("  update public.gallery_site_build t set asked_at = now(), answered = answer where t.only_row;\n", start)
        # What the triggers run: the helper, once, and the change stands whatever comes of it.
        run = function_body(self.sql, "gallery_album_site_build")
        self.assertEqual(run.strip(), "begin\n" + START + "  return null;\nexception when others then\n  return null;\nend")
        self.assertEqual(self.sql.count("create function public.gallery_album_site_build() returns trigger\nlanguage plpgsql security definer set search_path = '' as $$"), 1)

    def test_the_linter_refuses_a_rule_dropped_or_a_door_left_open(self):
        declared = "create function public.gallery_site_build_start() returns integer\nlanguage plpgsql security definer set search_path = '' as $$"
        cases = [
            # Starting the build.
            (" for update skip locked;\n  if not found then\n    return null;\n  end if;\n", " for update skip locked;\n", "must send nothing while no address is set, or while another change is asking"),
            (" for update skip locked;", ";", "must send nothing while no address is set, or while another change is asking"),
            (" for update skip locked;", " for update;", "must send nothing while no address is set, or while another change is asking"),
            (MINUTE, "", "must not start a build again within a minute of one that was started"),
            ("interval '60 seconds'", "interval '60 minutes'", "must not start a build again within a minute of one that was started"),
            ("target.answered between 200 and 299 and ", "", "must not start a build again within a minute of one that was started"),
            ("  if secret is null or secret = '' then\n    return null;\n  end if;\n", "", "must read the token from the Vault, and send nothing without one"),
            (f"where v.name = '{TOKEN_NAME}'", "where v.name = 'calblue_gallery_storage_secret'", "must read the token from the Vault"),
            ("    perform gallery_http.http_set_curlopt('CURLOPT_TIMEOUT_MS', '4000');\n", "", "must wait four seconds at most"),
            ("'CURLOPT_TIMEOUT_MS', '4000'", "'CURLOPT_TIMEOUT_MS', '400000'", "must wait four seconds at most"),
            ("gallery_http.http(('POST', target.url,", "gallery_http.http(('POST', 'https://example.invalid/start',", "to the address the database holds"),
            ("jsonb_build_object('ref', target.ref)::text", "jsonb_build_object('ref', secret)::text", "must name the branch and nothing else"),
            ("jsonb_build_object('ref', target.ref)::text", "jsonb_build_object('ref', secret)::text", "for the one request's header and for nothing else"),
            ("  exception when others then\n    answer := 0;\n  end;\n", "  end;\n", "take a request that fails for one that was not answered"),
            ("  return answer;\nexception when others then\n  return 0;\nend $$;", "  return answer;\nend $$;", "must write the answer down, and raise nothing"),
            ("  update public.gallery_site_build t set asked_at = now(), answered = answer where t.only_row;\n", "", "must write the answer down, and raise nothing"),
            ("  return answer;\n", "  return length(secret);\n", "must answer with nothing but null, the HTTP status, or 0"),
            ("    answer := 0;\n  end;\n", "    raise warning 'the build was not started';\n    answer := 0;\n  end;\n", "must raise nothing and write nothing to the log"),
            ("  answer := coalesce(answer, 0);\n", "  answer := coalesce(answer, 0);\n  update public.gallery_albums set credit = left(secret, 40);\n", "writes in a way its contract does not name"),
            (MINUTE, MINUTE + "  if auth.uid() is null then\n    return null;\n  end if;\n", "must not ask who changed the album"),
            (declared, declared.replace("security definer", "security invoker"), "must be SECURITY DEFINER"),
            (declared, declared.replace("search_path = ''", "search_path = public"), "needs fixed empty search_path"),
            # What the triggers run.
            (START + "  return null;\nexception when others then\n  return null;\nend $$;", START + "  return null;\nend $$;",
             "must start the build and let the album's change stand"),
            (START + "  return null;\n", "  return null;\n", "must start the build and let the album's change stand"),
            (START + "  return null;\n", START + START + "  return null;\n", "must start the build once, through the helper"),
            (START + "  return null;\n", "  perform (select count(*) from vault.decrypted_secrets);\n" + START + "  return null;\n", "read neither the token nor the address itself"),
            (START + "  return null;\n", "  update public.gallery_site_build set ref = 'main';\n" + START + "  return null;\n", "read neither the token nor the address itself"),
            (START + "  return null;\n", "  raise exception 'no build';\n" + START + "  return null;\n", "must raise nothing and write nothing to the log"),
            # The triggers: after the change, for each row, and only for what the site writes.
            ("create trigger gallery_albums_site_build after update on", "create trigger gallery_albums_site_build before update on", "expected exactly one statement like"),
            ("create trigger gallery_albums_site_build after update on", "create trigger gallery_albums_site_build after insert or update on", "expected exactly one statement like"),
            ("  for each row when (not new.legacy and (old.published_at is not null or new.published_at is not null)\n", "  for each row when (not new.legacy\n", "expected exactly one statement like"),
            ("  for each row when (not new.legacy and ", "  for each row when (", "expected exactly one statement like"),
            ("old.cover_number, old.credit, old.published_at is null)", "old.cover_number, old.published_at is null)", "expected exactly one statement like"),
            ("  for each row when (not old.legacy and old.published_at is not null)\n", "  for each row\n", "expected exactly one statement like"),
            (DELETED, "", "expected exactly one statement like"),
            (CHANGED, "", "expected exactly one statement like"),
        ]
        for old, new, finding in cases:
            with self.subTest(finding=finding, old=old[:50], new=new[:40]):
                found = self.problems(old, new)
                self.assertTrue(any(finding in problem for problem in found), found[:3] or "no finding")

    def test_the_linter_refuses_anything_beside_the_contract(self):
        revoke = "revoke all on function public.gallery_site_build_start() from public, anon, authenticated;\n"
        cases = [
            # A privilege the contract does not give.
            (revoke, revoke + "grant execute on function public.gallery_site_build_start() to authenticated;\n", "privileges may let signed-in accounts execute"),
            (revoke, revoke + "grant execute on function public.gallery_album_site_build() to anon;\n", "privileges may let signed-in accounts execute"),
            (revoke, "", "gallery_site_build_start() must revoke"),
            ("revoke all on function public.gallery_album_site_build() from public, anon, authenticated;\n", "", "gallery_album_site_build() must revoke"),
            ("revoke all on table public.gallery_site_build from public, anon, authenticated;\n", "", "expected exactly one statement like"),
            ("alter table public.gallery_site_build enable row level security;\n", "", "expected exactly one statement like"),
            # An address or a token set while installing; a released function replaced; anything else.
            ("COMMIT;\n", "insert into public.gallery_site_build (url) values ('https://example.invalid/start');\nCOMMIT;\n", "installing must set no address and no token"),
            ("COMMIT;\n", f"select vault.create_secret('invented', '{TOKEN_NAME}');\nCOMMIT;\n", "installing must set no address and no token"),
            ("COMMIT;\n", "drop trigger audit_gallery_albums on public.gallery_albums;\nCOMMIT;\n", "installing must replace no function, drop nothing"),
            ("COMMIT;\n", "alter table public.gallery_albums add column built_at timestamptz;\nCOMMIT;\n", "leave the albums' table as it is"),
            ("COMMIT;\n", "create or replace function public.gallery_import_start() returns integer\nlanguage sql security definer set search_path = '' as $$ select 1 $$;\nCOMMIT;\n",
             "is not a function this migration may replace"),
            ("COMMIT;\n", "create table public.gallery_other (id integer);\nCOMMIT;\n", "statement is outside the additive contract"),
            ("COMMIT;\n", "create trigger gallery_photos_site_build after insert on public.gallery_photos for each row execute function public.gallery_album_site_build();\nCOMMIT;\n",
             "statement is outside the additive contract"),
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
        self.assertNotIn(token, (ROOT / "supabase/tests/0023_gallery_import_trigger_smoke.sql").read_text(encoding="utf-8"))
        self.assertEqual(script.count(f"SELECT vault.create_secret(pg_temp.token(),'{TOKEN_NAME}') IS NOT NULL;"), 1)
        # Every address the script sets is on the database's own machine, at the port where nothing listens. No request leaves it.
        addresses = re.findall(r"INSERT INTO public\.gallery_site_build\([^)]*\) VALUES \((?:false,)?(NULL|'[^']*')", script)
        self.assertGreaterEqual(len(addresses), 14)
        for address in addresses:
            self.assertTrue(address == "NULL" or address == "'http://'" or "127.0.0.1" in address, address)
        self.assertEqual({address for address in addresses if address.startswith("'http://127.0.0.1:9/invented")}, {"'http://127.0.0.1:9/invented/build'"})
        for word in ("api.github.com", "github.com", "calbluefc", "supabase.co"):
            self.assertNotIn(word, script, word)
        for label in (
            "no API role calls either function",
            "no API role touches gallery_site_build",
            "two row triggers on the albums: after an update, and after a delete",
            "installed, no address is set and nothing is sent",
            "without an address the album is published, and nothing is asked",
            "an address without a token sends nothing",
            "a change with an address and no token asks nothing",
            "a token without an address sends nothing",
            "an address that does not answer is written down as 0",
            "a change to an album of before asks nothing",
            "a published album that is saved as it is asks nothing",
            "' stands though the build could not be started'",
            "' asks for the build'",
            "the answer holds nothing of the token or of the address",
            "ten seconds after a build was started, a change asks for no other",
            "nor after fifty-nine seconds",
            "after a minute a change asks for the build again",
            "' a change asks again'",
            "taking the album down asks for the build",
            "a draft''s changes ask nothing",
            "publishing it again asks for the build",
            "an album that is published already asks nothing when it is published again",
            "a change that is refused asks nothing",
            "deleting a draft asks nothing",
            "who may not change the album asks nothing",
            "an admin''s change of a published album asks for the build",
            "deleting a published album asks for the build",
            "the token is in the Vault, and in no row of the gallery",
            "starting the build is not in the audit log",
            "without the token nothing is sent again",
        ):
            self.assertEqual(script.count(label), 1, label)
        # Each thing the site writes of an album is changed by itself, and the answers that hold nothing back are each tried.
        for changed in ("'its title'", "'its competition'", "'no competition'", "'its day'", "'its cover'", "'its credit'"):
            self.assertEqual(script.count(changed), 1, changed)
        self.assertIn("(VALUES (0,'Studio A'),(401,'Studio B'),(500,'Studio C'),(199,'Studio D'),(300,'Studio E'))", script)
        for answered in ("pg_temp.asked_ago(10,204)", "pg_temp.asked_ago(59,201)", "pg_temp.asked_ago(61,204)"):
            self.assertEqual(script.count(answered), 1, answered)
        # The albums are changed through the app's own calls, as their photographer, another photographer and an admin.
        for name in ("save_gallery_album", "set_gallery_album_published", "delete_gallery_album", "gallery_site_build_start", "gallery_album_site_build"):
            self.assertIn(f"public.{name}(", script, name)
        for refusal in ("gallery_forbidden", "gallery_invalid", "gallery_conflict"):
            self.assertIn(f"'{refusal}')", script, refusal)
        self.assertGreaterEqual(script.count("PERFORM pg_temp.fails("), 20)
        self.assertGreaterEqual(script.count("PERFORM pg_temp.ok("), 40)

    def test_the_guide_and_the_index_name_the_migration(self):
        index = (ROOT / "supabase/README.md").read_text(encoding="utf-8")
        self.assertIn("25. [0025_gallery_site_build.sql](migrations/0025_gallery_site_build.sql)", index)
        self.assertIn("[gallery site build migration and test guide](0025-gallery-site-build.md)", index)
        self.assertTrue(re.search(r"\*\*0001 through 0027\*\*", index))
        blocks = re.findall(r"```sql\n(.*?)```", self.guide, re.S)
        self.assertEqual(len(blocks), 2, "the guide holds the preflight and the check, and no other SQL to run")
        self.assertEqual(len(re.findall(r"\bas (\w+)[,;]", blocks[0])), 4)
        self.assertEqual(len(re.findall(r"\bas (\w+)[,;]", blocks[1])), 5)
        for block in blocks:
            self.assertTrue(block.lstrip().startswith("select"), block[:40])
            for word in ("insert", "update", "delete", "create", "alter", "drop", "grant", "revoke"):
                self.assertIsNone(re.search(rf"\b{word}\b", block), word)
        # Everything the migration adds is in the guide.
        for name in ("gallery_site_build", "gallery_site_build_start", "gallery_album_site_build", "gallery_albums_site_build", "gallery_albums_site_build_deleted", TOKEN_NAME):
            self.assertIn(f"`{name}`", self.guide, name)
        # The address is set by hand, later. The guide shows the shape and no value, and says what each answer means.
        self.assertIn("insert into public.gallery_site_build (url)", self.guide)
        self.assertIn("/actions/workflows/deploy.yml/dispatches", self.guide)
        self.assertNotIn("vault.create_secret", self.guide)
        self.assertIsNone(re.search(r"github_pat_|ghp_[A-Za-z0-9]", self.guide))
        for answer in ("`204`", "`401`", "`403`", "`404`", "`422`", "`0`", "`null`"):
            self.assertIn(f"| {answer} |", self.guide, answer)

    def test_the_build_the_database_starts_reads_the_albums_after_the_sites_tests(self):
        workflow = (ROOT / ".github/workflows/deploy.yml").read_text(encoding="utf-8")
        # It can be started by hand, and takes nothing from whoever starts it: the same steps as on its schedule.
        self.assertEqual(workflow.count("\n  workflow_dispatch:\n"), 1)
        self.assertNotIn("inputs:", workflow)
        self.assertNotIn("github.event.inputs", workflow)
        # The database does not start a build again within a minute of one it started: that build has not read the
        # albums yet, because the site's tests run before the step that reads them. This holds the workflow to that order.
        steps = re.findall(r"^      - name: (.+)$", workflow, re.M)
        tests, albums = steps.index("Test schedule importers"), steps.index("Build the pages of the albums photographers added")
        self.assertLess(tests, albums)
        self.assertIn("      - name: Test schedule importers\n        run: python3 -m unittest discover -s tests -v\n", workflow)
        self.assertEqual(workflow.count("python3 scripts/build_gallery_albums.py"), 1)
        self.assertIn("more than a minute", workflow[workflow.index("      - name: Build the pages of the albums photographers added"):])
        # A build that is started while another runs takes its place, as a push's does.
        self.assertIn("concurrency:\n  group: pages\n  cancel-in-progress: true\n", workflow)


if __name__ == "__main__":
    unittest.main()
