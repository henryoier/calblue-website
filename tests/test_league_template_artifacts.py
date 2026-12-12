"""Offline contracts for migration 0015 (a league player is a template any account may use).

These tests read text. They do not run PostgreSQL: what the functions do is proved by
supabase/tests/0015_league_template_smoke.sql and scripts/run_db_tests.py against a throwaway
database in CI.
"""

import hashlib
from pathlib import Path
import re
import unittest

from scripts import build_migrations, check_sql


ROOT = Path(__file__).resolve().parents[1]
NAME = "0015_league_template.sql"
LEAGUE = "0007_league_link.sql"
REFUSAL = ("  if exists (select 1 from public.players pl where pl.league_ref = p_ref and pl.id <> mine.id) then\n"
           "    raise exception 'league_player_taken' using errcode = 'P0001';\n"
           "  end if;\n")
TAKEN = ("    'taken', (select coalesce(jsonb_agg(pl.league_ref order by pl.league_ref), '[]'::jsonb)\n"
         "                from public.players pl where pl.league_ref is not null),\n")
NONE_TAKEN = ("    -- New in 0015: no league player is taken. The key stays, empty, for pages that read it.\n"
              "    'taken', '[]'::jsonb,\n")
SIGNED_IN = ("  if auth.uid() is null then\n"
             "    raise exception 'authentication_required' using errcode = '42501';\n"
             "  end if;\n")


def function_body(sql, name):
    """The body of one function in a migration, as written."""
    scan = check_sql.scan_sql(sql)
    for start, end, statement in check_sql.statements(scan):
        function = check_sql.matches(check_sql.FUNCTION, statement)
        if function and function[1] == name:
            return next(body for position, _, body in scan.bodies if start <= position < end)
    raise AssertionError(f"no {name}() in the migration")


def declaration(sql, name):
    """How one function is declared, from its name to the start of its body."""
    found = re.search(rf"create (?:or replace )?function (public\.{name}\(.*?\).*? as \$\$)", sql, re.S)
    if not found:
        raise AssertionError(f"no {name}() in the migration")
    return found[1]


class LeagueTemplateArtifactTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.all = {path.name: path.read_text(encoding="utf-8")
                   for path in (ROOT / "supabase/migrations").glob("*.sql")}
        cls.sql = cls.all[NAME]

    def problems(self, old, new, count=1):
        """Structural findings for 0015 after one textual change to it."""
        self.assertIn(old, self.sql, "the text this test changes is no longer in the migration")
        changed = dict(self.all)
        changed[NAME] = self.sql.replace(old, new, count)
        return [problem for problem in check_sql.check_migrations(changed) if problem.startswith(NAME)]

    def test_earlier_migrations_are_byte_identical(self):
        earlier = {
            "0001_core.sql": "140466986aa886b33767c951fbe5f265884d4bde6e44484e94a77599badb2668",
            "0007_league_link.sql": "1b2b3eff1a5f3e0e8a18015e539de0b30c18d4c64d8054e2b40f179d1d592803",
            "0013_names_outside.sql": "ed992f0c1e3cd151646bc9943c55f9e5acd9ed935cc3acd115c8e8114d2dff26",
            "0014_report_outside.sql": "cef4f82adb47d0c36e26b7101b9085bc92b31f4e5ed5bdedbb2e07c1f1a85ca1",
        }
        for name, digest in earlier.items():
            with self.subTest(name=name):
                self.assertEqual(hashlib.sha256((ROOT / "supabase/migrations" / name).read_bytes()).hexdigest(), digest)

    def test_generator_and_linter_agree_on_twenty_three_migrations(self):
        generated = build_migrations.build()
        self.assertEqual(tuple(generated), check_sql.LANDED_TARGETS)
        self.assertEqual(len(generated), 23)
        self.assertEqual(generated[NAME], self.sql)
        self.assertEqual(build_migrations.PLAN[NAME][1], [22])
        self.assertEqual(check_sql.check_migrations(generated), [])

    def test_the_migration_drops_one_index_replaces_two_functions_and_holds_nothing_else(self):
        scan = check_sql.scan_sql(self.sql)
        statements = [re.sub(r"\s+", " ", statement.strip()) for _, _, statement in check_sql.statements(scan)]
        self.assertEqual([statement.split("(")[0].strip().lower() for statement in statements],
                         ["begin", "drop index public.players_league_ref",
                          "create or replace function public.link_league_player",
                          "create or replace function public.league_links", "commit"])
        text = scan.comments_removed.lower()
        self.assertEqual(text.count("drop "), 1)
        for word in ("create table", "alter table", "create policy", "create trigger", "create index", "create function", "grant ", "revoke ",
                     "security invoker", "insert into", "delete from", "unlink_league_player", "guard_player_league_link"):
            self.assertNotIn(word, text, word)

    def test_both_functions_are_declared_as_the_released_ones_word_for_word(self):
        for name in ("link_league_player", "league_links"):
            with self.subTest(name=name):
                self.assertEqual(declaration(self.all[LEAGUE], name), declaration(self.sql, name))
        self.assertIn("language plpgsql security definer set search_path = ''", declaration(self.sql, "link_league_player"))
        self.assertIn("language plpgsql stable security definer set search_path = ''", declaration(self.sql, "league_links"))

    def test_picking_differs_from_the_released_body_by_the_refusal_alone(self):
        body = function_body(self.all[LEAGUE], "link_league_player")
        self.assertEqual(body.count(REFUSAL), 1)
        self.assertEqual(function_body(self.sql, "link_league_player"), body.replace(REFUSAL, ""))

    def test_the_answer_about_links_differs_from_the_released_body_by_what_is_taken_alone(self):
        body = function_body(self.all[LEAGUE], "league_links")
        self.assertEqual(body.count(TAKEN), 1)
        self.assertEqual(function_body(self.sql, "league_links"), body.replace(TAKEN, NONE_TAKEN))

    def test_nothing_in_it_says_that_a_league_player_is_taken(self):
        text = check_sql.scan_sql(self.sql).comments_removed
        self.assertNotIn("league_player_taken", text)
        self.assertNotIn("pl.league_ref = p_ref", text)
        self.assertEqual(text.count("'taken', '[]'::jsonb,"), 1)

    def test_the_linter_refuses_the_old_rule_and_anything_that_opens_the_functions_up(self):
        cases = {
            "the refusal is back": ("  photo := public.league_photo_url(p_ref, p_extension);\n",
                                    REFUSAL + "  photo := public.league_photo_url(p_ref, p_extension);\n"),
            "the index is kept": ("drop index public.players_league_ref;\n", ""),
            "the taken players are worked out again": (NONE_TAKEN, TAKEN),
            "picking for someone signed out": (
                SIGNED_IN + "  if p_ref is null", "  if p_ref is null"),
            "anything accepted as a league player": (
                "    raise exception 'league_player_invalid' using errcode = '22023';\n", "    null;\n"),
            "somebody else's identity taken": ("where pl.account_id = auth.uid() for update;", "where pl.league_ref is null for update;"),
            "no identity asked for": ("  if mine.id is null then\n    raise exception 'identity_required' using errcode = 'P0001';\n  end if;\n", ""),
            "every identity written": ("  update public.players pl set league_ref = p_ref, photo_url = photo where pl.id = mine.id;\n",
                                       "  update public.players pl set league_ref = p_ref, photo_url = photo;\n"),
            "a photo from anywhere": ("  photo := public.league_photo_url(p_ref, p_extension);\n", "  photo := p_extension;\n"),
            "who holds what, for everyone": ("    'links', case when public.is_admin() then\n", "    'links', case when true then\n"),
            "the answer for someone signed out": (
                "language plpgsql stable security definer set search_path = '' as $$\nbegin\n" + SIGNED_IN,
                "language plpgsql stable security definer set search_path = '' as $$\nbegin\n"),
            "the answer runs as its caller": ("returns jsonb\nlanguage plpgsql stable security definer set search_path = '' as $$\nbegin\n",
                                             "returns jsonb\nlanguage plpgsql stable security invoker set search_path = '' as $$\nbegin\n"),
            "the answer writes": ("  return jsonb_build_object(\n    'mine',",
                                  "  update public.players set league_ref = null where false;\n  return jsonb_build_object(\n    'mine',"),
            "the answer is no longer only a read": ("returns jsonb\nlanguage plpgsql stable security definer set search_path = '' as $$\nbegin\n",
                                                   "returns jsonb\nlanguage plpgsql security definer set search_path = '' as $$\nbegin\n"),
        }
        for label, (old, new) in cases.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems(old, new), [], label)

    def test_the_linter_refuses_anything_beside_the_contract(self):
        for label, (old, new) in {
            "a new function": ("\nCOMMIT;", "\ncreate function public.extra() returns void language sql security definer set search_path = '' as $$ select $$;\nCOMMIT;"),
            "another released function replaced": ("\nCOMMIT;",
                "\ncreate or replace function public.unlink_league_player(p_player uuid default null) returns jsonb\n"
                "language plpgsql security definer set search_path = '' as $$ begin return null; end $$;\nCOMMIT;"),
            "the guard taken off": ("\nCOMMIT;", "\ndrop trigger players_league_link_guard on public.players;\nCOMMIT;"),
            "the format no longer checked": ("\nCOMMIT;", "\nalter table public.players drop constraint players_league_ref_format;\nCOMMIT;"),
            "the column dropped": ("\nCOMMIT;", "\nalter table public.players drop column league_ref;\nCOMMIT;"),
            "another index dropped": ("\nCOMMIT;", "\ndrop index public.players_account;\nCOMMIT;"),
            "the index dropped twice": ("drop index public.players_league_ref;\n", "drop index public.players_league_ref;\ndrop index public.players_league_ref;\n"),
            "a grant": ("\nCOMMIT;", "\ngrant execute on function public.league_links() to anon;\nCOMMIT;"),
            "records cleared": ("\nCOMMIT;", "\nupdate public.players set league_ref = null;\nCOMMIT;"),
        }.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems(old, new), [], label)

    def test_the_check_script_proves_the_behaviour_and_rolls_back(self):
        script = (ROOT / "supabase/tests/0015_league_template_smoke.sql").read_text(encoding="utf-8")
        self.assertTrue(script.rstrip().endswith("ROLLBACK;"))
        self.assertNotRegex(check_sql.scan_sql(script).comments_removed, r"(?i)\bcommit\b")
        self.assertIn("rolling back", script)
        for word in ("link_league_player", "league_links", "unlink_league_player", "SET LOCAL ROLE anon",
                     "league_player_invalid", "identity_required", "player_league_link_forbidden",
                     "0015 installed: the unique index is gone", "no other unique index holds the column",
                     "the format of a league record is still checked", "a client''s own write is still guarded",
                     "no league player is taken, although one has been picked",
                     "a second member takes the same league player",
                     "both identities carry the record and its photo",
                     "a member reads their own, nothing taken, and not who else",
                     "picking another changes one''s own alone",
                     "an admin reads the three identities made from the one league player",
                     "and the two others keep theirs",
                     "a member removes their own, and nobody else''s"):
            self.assertIn(word, script)
        # The refusal the migration takes away is expected nowhere.
        self.assertNotIn("league_player_taken", script)
        self.assertNotIn("23505", script)
        # Every name and address in it is invented; the only real site named is the league's, in a photo's address.
        self.assertNotRegex(script, r"@(?!example\.invalid)[a-z0-9.-]+\.[a-z]{2,}")
        self.assertLessEqual(set(re.findall(r"https://[^/'\s]+", script)), {"https://nccsf.org", "https://photos.example.invalid"})

    def test_the_guide_and_the_index_name_the_migration(self):
        guide = (ROOT / "supabase/0015-league-template.md").read_text(encoding="utf-8")
        index = (ROOT / "supabase/README.md").read_text(encoding="utf-8")
        self.assertIn("0015_league_template.sql", guide)
        self.assertIn("0015_league_template_smoke.sql", guide)
        self.assertEqual(len(re.findall(r"```sql\n", guide)), 2, "the guide gives a preflight and a check, and no other SQL")
        self.assertIn("(migrations/0015_league_template.sql)", index)
        self.assertIn("0015-league-template.md", index)
        self.assertTrue(re.search(r"\*\*0001 through 0023\*\*", index))
        # The guide of 0007 says where its rule ended.
        self.assertIn("0015-league-template.md", (ROOT / "supabase/0007-league-link.md").read_text(encoding="utf-8"))

    def test_the_app_no_longer_asks_or_says_who_holds_a_league_player(self):
        self.assertFalse((ROOT / "app/views/league-admin.js").exists())
        self.assertFalse((ROOT / "app/tests/league-admin.test.js").exists())
        sources = sorted((ROOT / "app/js").glob("*.js")) + sorted((ROOT / "app/views").glob("*.js"))
        for path in sources + [ROOT / "i18n/zh-app.js", ROOT / "app/css/app.css", ROOT / "app/tests/index.html"]:
            text = path.read_text(encoding="utf-8")
            for word in ("league_links", "unlink_league_player", "league_player_taken", "Linked to another account", "League links",
                         "league-admin", "app-league-taken", "app-league-links"):
                with self.subTest(path=path.name, word=word):
                    self.assertNotIn(word, text)
        # The one call that is left puts the league's photo on record for the caller's own identity.
        league = (ROOT / "app/js/league.js").read_text(encoding="utf-8")
        self.assertEqual(re.findall(r'(?:call|change)\("([a-z_]+)"', league), ["link_league_player"])


if __name__ == "__main__":
    unittest.main()
