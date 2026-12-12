"""Offline contracts for migration 0008 (session presets for admins).

These tests read text. They do not run PostgreSQL: what the functions do is proved by
supabase/tests/0008_session_presets_smoke.sql and scripts/run_db_tests.py against a throwaway
database in CI.
"""

import hashlib
from pathlib import Path
import re
import unittest

from scripts import build_migrations, check_sql


ROOT = Path(__file__).resolve().parents[1]
NAME = "0008_session_presets.sql"
CALLS = ("list_session_presets", "save_session_preset", "delete_session_preset")
ADMIN_ONLY = "if auth.uid() is null or public.is_admin() is not true then raise exception"


def function_bodies(sql):
    """{name: (declaration, body)} for every function in a migration."""
    scan = check_sql.scan_sql(sql)
    found = {}
    for start, end, statement in check_sql.statements(scan):
        function = check_sql.matches(check_sql.FUNCTION, statement)
        if function:
            position, _, body = next(item for item in scan.bodies if start <= item[0] < end)
            found[function[1]] = (scan.comments_removed[start:position], body)
    return found


def code(body):
    """A body with comments and string contents blanked, on one line."""
    return re.sub(r"\s+", " ", check_sql.scan_sql(body).clean).lower()


class SessionPresetArtifactTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sql = (ROOT / "supabase/migrations" / NAME).read_text(encoding="utf-8")
        cls.functions = function_bodies(cls.sql)
        cls.all = {path.name: path.read_text(encoding="utf-8")
                   for path in (ROOT / "supabase/migrations").glob("*.sql")}

    def problems(self, old, new):
        """Structural findings for 0008 after one textual change to it."""
        self.assertIn(old, self.sql, "the text this test changes is no longer in the migration")
        changed = dict(self.all)
        changed[NAME] = self.sql.replace(old, new, 1)
        return [problem for problem in check_sql.check_migrations(changed) if problem.startswith(NAME)]

    def test_earlier_migrations_are_byte_identical(self):
        earlier = {
            "0001_core.sql": "140466986aa886b33767c951fbe5f265884d4bde6e44484e94a77599badb2668",
            "0002_money.sql": "a9faa4f25bfda89c5bf616cfe4b72008d9b994e219c2501db7362868bec4bad3",
            "0003_rls.sql": "f20c2464f946f6c7209142120a8618330a65d3dc4ba4efc0af622088c3b9946b",
            "0004_player_verification.sql": "43d226a01ba88a1731d5c673273e426f29217453f533272a503925aec5339d4b",
            "0005_pickup_games.sql": "cf5cc65ef493368ace8e452644f454dead6b832db9305c67f2cc450c30ee79c8",
            "0006_sessions.sql": "e6ccbfd17d70ee431af65bbc55a00c5bec47f337c4aa140645bfc8547ee80db2",
            "0007_league_link.sql": "1b2b3eff1a5f3e0e8a18015e539de0b30c18d4c64d8054e2b40f179d1d592803",
        }
        for name, digest in earlier.items():
            with self.subTest(name=name):
                self.assertEqual(hashlib.sha256((ROOT / "supabase/migrations" / name).read_bytes()).hexdigest(), digest)

    def test_generator_and_linter_agree_on_twenty_three_migrations(self):
        generated = build_migrations.build()
        self.assertEqual(tuple(generated), check_sql.LANDED_TARGETS)
        self.assertEqual(len(generated), 23)
        self.assertEqual(generated[NAME], self.sql)
        self.assertEqual(build_migrations.PLAN[NAME][1], [15])
        self.assertEqual(check_sql.check_migrations(generated), [])

    def test_the_migration_holds_one_table_one_helper_and_three_calls(self):
        self.assertEqual(sorted(self.functions), sorted(CALLS + ("session_preset_json",)))
        self.assertEqual(len(re.findall(r"(?im)^create table ", self.sql)), 1)
        self.assertIn("create table public.session_presets (", self.sql)
        for other in ("alter table public.games", "alter table public.session_teams", "create policy", "drop "):
            self.assertNotIn(other, self.sql.lower())

    def test_every_call_refuses_everyone_but_an_admin_before_it_reads_anything(self):
        for name in CALLS:
            with self.subTest(name=name):
                declaration, body = self.functions[name]
                text = code(body)
                self.assertIn("security definer", declaration.lower())
                gate = text.index(ADMIN_ONLY)
                first_read = min(index for index in (text.find(" from public."), text.find("delete from public."),
                                                     text.find("insert into public.")) if index >= 0)
                self.assertLess(gate, first_read, "the admin check comes first")
                self.assertEqual(text.count(ADMIN_ONLY), 1)

    def test_a_preset_gives_no_way_to_write_a_session(self):
        for name, (_, body) in self.functions.items():
            with self.subTest(name=name):
                text = code(body)
                for write in ("insert into public.games", "update public.games", "delete from public.games",
                              "insert into public.session_teams", "update public.session_teams",
                              "delete from public.session_teams", "insert into public.game_registrations",
                              "save_pickup_game", "fee_override"):
                    self.assertNotIn(write, text)
        # The one function that reads a session reads it and its teams, and nothing about people.
        save = code(self.functions["save_session_preset"][1])
        self.assertIn("from public.games g where g.id = p_session", save)
        self.assertIn("from public.session_teams t where t.game_id = game.id", save)
        for people in ("public.players", "public.profiles", "public.game_registrations", "auth.users"):
            self.assertNotIn(people, save)

    def test_the_table_is_reached_through_the_functions_only(self):
        self.assertIn("alter table public.session_presets enable row level security;", self.sql)
        self.assertIn("revoke all on table public.session_presets from public, anon, authenticated;", self.sql)
        self.assertNotRegex(self.sql.lower(), r"grant\s+(select|insert|update|delete|all)\b")
        self.assertEqual(self.problems("revoke all on table public.session_presets from public, anon, authenticated;", ""),
                         [f"{NAME}: expected exactly one statement like "
                          + repr(check_sql.PRESET_CONTRACT["ddl"][4][:60]) + ", found 0"])
        self.assertTrue(self.problems("alter table public.session_presets enable row level security;", ""))

    def test_the_linter_holds_the_privileges(self):
        grant = ("grant execute on function public.list_session_presets(),\n"
                 "  public.save_session_preset(uuid, text, boolean), public.delete_session_preset(uuid) to authenticated;")
        self.assertIn(grant, self.sql)
        self.assertTrue(self.problems(grant, grant.replace("to authenticated;", "to authenticated, anon;")),
                        "a signed-out visitor may not call them")
        self.assertTrue(self.problems(grant, grant.replace("public.list_session_presets(),",
                                                           "public.list_session_presets(), public.session_preset_json(uuid),")),
                        "the helper may not be granted")
        self.assertTrue(self.problems(grant, ""), "the calls must be granted")
        revoke = "revoke all on function public.session_preset_json(uuid) from public, anon, authenticated;"
        self.assertTrue(self.problems(revoke, ""), "the helper must be revoked")
        self.assertTrue(self.problems(revoke, revoke + "\ngrant select on public.games to authenticated;"),
                        "nothing outside the migration's own functions may be granted")
        self.assertTrue(self.problems(revoke, revoke + "\nupdate public.games set title = title;"),
                        "no statement outside the contract")

    def test_the_linter_holds_each_function_to_a_fixed_empty_search_path(self):
        for name in CALLS + ("session_preset_json",):
            with self.subTest(name=name):
                declaration, _ = self.functions[name]
                self.assertRegex(declaration.lower(), r"security definer set search_path = ''")
        self.assertTrue(self.problems("create function public.delete_session_preset(p_preset uuid) returns jsonb\n"
                                      "language plpgsql security definer set search_path = '' as",
                                      "create function public.delete_session_preset(p_preset uuid) returns jsonb\n"
                                      "language plpgsql security definer as"))

    def test_check_script_is_a_single_rollback_transaction(self):
        sql = (ROOT / "supabase/tests/0008_session_presets_smoke.sql").read_text(encoding="utf-8")
        scan = check_sql.scan_sql(sql)
        self.assertEqual(scan.problems, [])
        statements = [part.strip().lower() for _, _, part in check_sql.statements(scan)]
        self.assertEqual(statements[0], "begin isolation level read committed")
        self.assertEqual(statements[-1], "rollback")
        self.assertFalse(any(re.match(r"(?:begin|commit|rollback|start\s+transaction)\b", part) for part in statements[1:-1]))
        self.assertNotIn("SECURITY DEFINER", sql)
        self.assertIn("RAISE NOTICE '0008 session presets smoke passed; rolling back.'", sql)
        for _, _, body in scan.bodies:
            nested = check_sql.scan_sql(body)
            self.assertEqual(nested.problems, [])
            findings = []
            check_sql.check_parens("0008_session_presets_smoke.sql", nested.clean, findings)
            self.assertEqual(findings, [])

    def test_check_script_starts_from_an_empty_project_and_names_its_coverage(self):
        sql = (ROOT / "supabase/tests/0008_session_presets_smoke.sql").read_text(encoding="utf-8")
        self.assertIn("'empty scratch ' || relation_name", sql)
        self.assertIn("'zero or one scratch Auth account'", sql)
        for label in ("signed-in calls only", "the helper stays private", "no API role reaches the table",
                      "row-level security is on",
                      "a preset keeps the type, the place, the clock times, the limit, the kit, the notes and the teams",
                      "a preset holds no date, no fee and not who made it", "the list answers with the same preset",
                      "a refusal saves nothing",
                      "replacing takes the other session''s details; what it has not set is null, and no teams is an empty list",
                      "one preset under the name", "the list is in the order of the names",
                      "a preset outlives its session''s cancellation", "deleting answers with the preset''s id",
                      "deleting a preset touches no session", "the organiser manages the team''s sessions",
                      "forty presets", "a full list still lets a preset be replaced"):
            with self.subTest(label=label):
                self.assertIn(f"'{label}'", sql)
        for refusal in ("preset_forbidden", "preset_invalid", "preset_exists", "preset_limit", "preset_missing"):
            self.assertIn(f"'{refusal}'", sql)
        # Every call a client can make is tried signed out too.
        signed_out = sql[sql.index("-- Signed out: none of the three calls."):]
        for call in ("public.list_session_presets()", "public.save_session_preset(", "public.delete_session_preset("):
            self.assertIn(call, signed_out[:700])


if __name__ == "__main__":
    unittest.main()
