"""Offline contracts for migration 0011 (which teams of a session are other clubs').

These tests read text. They do not run PostgreSQL: what the functions do is proved by
supabase/tests/0011_outside_teams_smoke.sql and scripts/run_db_tests.py against a throwaway
database in CI.
"""

import hashlib
from pathlib import Path
import re
import unittest

from scripts import build_migrations, check_sql


ROOT = Path(__file__).resolve().parents[1]
NAME = "0011_outside_teams.sql"
SESSIONS = "0006_sessions.sql"
PRESETS = "0008_session_presets.sql"

# The one statement 0011 adds to save_pickup_game, after the teams are written.
WRITES_THE_FLAG = """    -- New in 0011: which of the teams are other clubs'. Every team now stands
    -- at the place in the list it was sent at, so its flag is read by place.
    -- A team sent without the flag keeps the one it has: a page that does not
    -- know the flag yet can save a session without clearing it.
    update public.session_teams t
       set outside = (listed.item ->> 'outside')::boolean
      from jsonb_array_elements(case when jsonb_typeof(p_details -> 'teams') = 'array'
                                     then p_details -> 'teams' else '[]'::jsonb end)
           with ordinality as listed(item, place)
     where t.game_id = saved_id and t.slot = listed.place and listed.item ? 'outside'
       and t.outside is distinct from (listed.item ->> 'outside')::boolean;
"""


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


class OutsideTeamsArtifactTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.all = {path.name: path.read_text(encoding="utf-8")
                   for path in (ROOT / "supabase/migrations").glob("*.sql")}
        cls.sql = cls.all[NAME]

    def problems(self, old, new, count=1):
        """Structural findings for 0011 after one textual change to it."""
        self.assertIn(old, self.sql, "the text this test changes is no longer in the migration")
        changed = dict(self.all)
        changed[NAME] = self.sql.replace(old, new, count)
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
            "0008_session_presets.sql": "3bbf637da63b79c488c7d1043889594268fbadb6fa600c6e4a13786041864ada",
            "0009_date_of_birth.sql": "f1f0f126fcb846dc3157bb2c00468a7f59810968069b67b7031f5e36a2fe279b",
            "0010_player_details.sql": "5fb683e1f065c5cb6a3ce15987e8914b8a99f95db4dc1f605e9f0d655a79360f",
        }
        for name, digest in earlier.items():
            with self.subTest(name=name):
                self.assertEqual(hashlib.sha256((ROOT / "supabase/migrations" / name).read_bytes()).hexdigest(), digest)

    def test_generator_and_linter_agree_on_twenty_three_migrations(self):
        generated = build_migrations.build()
        self.assertEqual(tuple(generated), check_sql.LANDED_TARGETS)
        self.assertEqual(len(generated), 23)
        self.assertEqual(generated[NAME], self.sql)
        self.assertEqual(build_migrations.PLAN[NAME][1], [18])
        self.assertEqual(check_sql.check_migrations(generated), [])

    def test_the_migration_holds_one_column_and_four_replaced_functions(self):
        scan = check_sql.scan_sql(self.sql)
        statements = [re.sub(r"\s+", " ", statement.strip()) for _, _, statement in check_sql.statements(scan)]
        self.assertEqual([statement.split("(")[0].strip().lower() for statement in statements], [
            "begin",
            "alter table public.session_teams add column outside boolean not null default false",
            "create or replace function public.session_teams_json",
            "create or replace function public.session_team_details",
            "create or replace function public.save_pickup_game",
            "create or replace function public.save_session_preset",
            "commit",
        ])
        # Nothing is created beside the column, nothing is dropped, and no privilege is touched.
        for word in ("create table", "create policy", "create trigger", "create index", "create function", "drop ",
                     "grant ", "revoke ", "security invoker"):
            self.assertNotIn(word, scan.comments_removed.lower(), word)

    def test_each_function_is_declared_as_the_released_one_word_for_word(self):
        for name, released in (("session_teams_json", SESSIONS), ("session_team_details", SESSIONS),
                               ("save_pickup_game", SESSIONS), ("save_session_preset", PRESETS)):
            with self.subTest(name=name):
                self.assertEqual(declaration(self.all[released], name), declaration(self.sql, name))

    def test_what_is_read_of_a_team_differs_from_the_released_body_by_the_flag_alone(self):
        released = function_body(self.all[SESSIONS], "session_teams_json")
        old = "'capacity', t.capacity,\n"
        self.assertEqual(released.count(old), 1)
        self.assertEqual(released.replace(old, old + "      'outside', t.outside,\n"), function_body(self.sql, "session_teams_json"))

    def test_the_form_accepts_one_more_key_and_only_as_true_or_false(self):
        released = function_body(self.all[SESSIONS], "session_team_details")
        keys = "where given.key not in ('id','name','capacity'))"
        before_id = "       or (item ? 'id' and jsonb_typeof(item -> 'id') not in ('string','null'))\n"
        self.assertEqual((released.count(keys), released.count(before_id)), (1, 1))
        expected = released.replace(keys, "where given.key not in ('id','name','capacity','outside'))").replace(
            before_id, "       or (item ? 'outside' and jsonb_typeof(item -> 'outside') is distinct from 'boolean')\n" + before_id)
        self.assertEqual(expected, function_body(self.sql, "session_team_details"))

    def test_saving_a_session_differs_from_the_released_body_by_one_statement(self):
        released = function_body(self.all[SESSIONS], "save_pickup_game")
        now = function_body(self.sql, "save_pickup_game")
        self.assertEqual(now.count(WRITES_THE_FLAG), 1)
        self.assertEqual(now.replace(WRITES_THE_FLAG, ""), released)
        # It stands after the teams are written and before the session's limit is worked out, inside
        # the part that runs only when the form sent teams.
        after = "      from public.session_team_details(p_details -> 'teams') d where d.id is null;\n"
        self.assertIn(after + WRITES_THE_FLAG + "  end if;\n  -- With teams, the session's limit is the sum of the team limits.\n", now)

    def test_a_preset_differs_from_the_released_body_by_the_flag_alone(self):
        released = function_body(self.all[PRESETS], "save_session_preset")
        old = "jsonb_build_object('name', t.name, 'capacity', t.capacity)"
        self.assertEqual(released.count(old), 1)
        self.assertEqual(released.replace(old, "jsonb_build_object('name', t.name, 'capacity', t.capacity, 'outside', t.outside)"),
                         function_body(self.sql, "save_session_preset"))

    def test_nothing_that_decides_who_signs_up_or_what_is_owed_is_in_the_migration(self):
        text = check_sql.scan_sql(self.sql).comments_removed
        for name in ("sign_up_for_session", "sign_up_by_name", "session_seat", "session_unseat", "session_fill_teams",
                     "promote_from_waitlist", "add_session_player", "move_session_player", "attendance_report",
                     "finalise_session", "session_charge_lines"):
            with self.subTest(name=name):
                self.assertNotRegex(text, rf"function public\.{name}\(")

    def test_the_linter_refuses_a_flag_that_is_read_or_written_another_way(self):
        cases = {
            "a flag that may be empty": ("add column outside boolean not null default false", "add column outside boolean", 1),
            "a team that is another club's unless said otherwise": ("add column outside boolean not null default false",
                                                                   "add column outside boolean not null default true", 1),
            "teams read without the flag": ("      'outside', t.outside,\n", "", 1),
            "another new key in the form": ("where given.key not in ('id','name','capacity','outside'))",
                                            "where given.key not in ('id','name','capacity','outside','colour'))", 1),
            "a flag of any type": ("       or (item ? 'outside' and jsonb_typeof(item -> 'outside') is distinct from 'boolean')\n", "", 1),
            "a flag cleared when it is left out": (" and listed.item ? 'outside'\n", "\n", 1),
            "a flag written on other sessions' teams": ("where t.game_id = saved_id and t.slot = listed.place", "where t.slot = listed.place", 1),
            "a flag that is never written": (WRITES_THE_FLAG, "", 1),
            "a preset without the flag": ("jsonb_build_object('name', t.name, 'capacity', t.capacity, 'outside', t.outside)",
                                          "jsonb_build_object('name', t.name, 'capacity', t.capacity)", 1),
            "security invoker": ("language sql stable security definer set search_path = '' as $$",
                                 "language sql stable security invoker set search_path = '' as $$", 1),
            "a session saved by anyone": ("public.can_manage_pickup_team(", "public.can_manage_any_team(", 99),
            "a preset saved by anyone": ("if auth.uid() is null or public.is_admin() is not true then", "if auth.uid() is null then", 1),
        }
        for label, (old, new, count) in cases.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems(old, new, count), [], label)

    def test_the_linter_refuses_anything_beside_the_contract(self):
        for label, (old, new) in {
            "a grant": ("\nCOMMIT;", "\ngrant execute on function public.session_teams_json(uuid) to anon;\nCOMMIT;"),
            "a new function": ("\nCOMMIT;", "\ncreate function public.extra() returns void language sql security definer set search_path = '' as $$ select $$;\nCOMMIT;"),
            "another column": ("\nCOMMIT;", "\nalter table public.session_teams add column extra text;\nCOMMIT;"),
            "a table": ("\nCOMMIT;", "\ncreate table public.extra (id uuid primary key);\nCOMMIT;"),
            "another released function replaced": ("\nCOMMIT;",
                "\ncreate or replace function public.session_sign_up_open(p_session uuid) returns boolean\n"
                "language sql stable security definer set search_path = '' as $$ select true $$;\nCOMMIT;"),
            "a grant on the table": ("\nCOMMIT;", "\ngrant select on table public.session_teams to anon;\nCOMMIT;"),
        }.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems(old, new), [], label)

    def test_the_check_script_proves_the_behaviour_and_rolls_back(self):
        script = (ROOT / "supabase/tests/0011_outside_teams_smoke.sql").read_text(encoding="utf-8")
        self.assertTrue(script.rstrip().endswith("ROLLBACK;"))
        # The only COMMIT in it belongs to a temporary table that goes when the transaction ends.
        self.assertEqual(re.findall(r"(?i)\S+ \bcommit\b \S+", check_sql.scan_sql(script).comments_removed), ["ON COMMIT DROP;"])
        self.assertIn("rolling back", script)
        for word in ("pickup_invalid", "pickup_forbidden", "23502", "save_pickup_game", "save_session_preset", "list_session_presets",
                     "list_managed_sessions", "session_detail", "list_sessions", "sign_up_by_name", "SET LOCAL ROLE anon",
                     "a flag that is sent is written, and one that is left out is kept",
                     "this migration changes nobody''s rights"):
            self.assertIn(word, script)
        # Every name and address in it is invented.
        self.assertNotRegex(script, r"@(?!example\.invalid)[a-z0-9.-]+\.[a-z]{2,}")
        self.assertNotIn("https://", script)

    def test_the_guide_and_the_index_name_the_migration(self):
        guide = (ROOT / "supabase/0011-outside-teams.md").read_text(encoding="utf-8")
        index = (ROOT / "supabase/README.md").read_text(encoding="utf-8")
        self.assertIn("0011_outside_teams.sql", guide)
        self.assertIn("0011_outside_teams_smoke.sql", guide)
        self.assertEqual(len(re.findall(r"```sql\n", guide)), 2, "the guide gives a preflight and a check, and no other SQL")
        self.assertIn("(migrations/0011_outside_teams.sql)", index)
        self.assertIn("0011-outside-teams.md", index)
        self.assertTrue(re.search(r"\*\*0001 through 0023\*\*", index))


if __name__ == "__main__":
    unittest.main()
