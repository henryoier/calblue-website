"""Offline contracts for migration 0012 (a session's opponent and address).

These tests read text. They do not run PostgreSQL: what the functions do is proved by
supabase/tests/0012_opponent_address_smoke.sql and scripts/run_db_tests.py against a throwaway
database in CI.
"""

import hashlib
from pathlib import Path
import re
import unittest

from scripts import build_migrations, check_sql


ROOT = Path(__file__).resolve().parents[1]
NAME = "0012_opponent_address.sql"
SESSIONS = "0006_sessions.sql"
PRESETS = "0008_session_presets.sql"
OUTSIDE = "0011_outside_teams.sql"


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


class OpponentAddressArtifactTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.all = {path.name: path.read_text(encoding="utf-8")
                   for path in (ROOT / "supabase/migrations").glob("*.sql")}
        cls.sql = cls.all[NAME]

    def problems(self, old, new, count=1):
        """Structural findings for 0012 after one textual change to it."""
        self.assertIn(old, self.sql, "the text this test changes is no longer in the migration")
        changed = dict(self.all)
        changed[NAME] = self.sql.replace(old, new, count)
        return [problem for problem in check_sql.check_migrations(changed) if problem.startswith(NAME)]

    def changed_body(self, released_file, name, pairs):
        """The released body of a function with the given pieces of text replaced, each found once."""
        body = function_body(self.all[released_file], name)
        for old, new in pairs:
            self.assertEqual(body.count(old), 1, f"{name}: {old[:50]!r}")
            body = body.replace(old, new)
        return body

    def test_earlier_migrations_are_byte_identical(self):
        earlier = {
            "0001_core.sql": "140466986aa886b33767c951fbe5f265884d4bde6e44484e94a77599badb2668",
            "0005_pickup_games.sql": "cf5cc65ef493368ace8e452644f454dead6b832db9305c67f2cc450c30ee79c8",
            "0006_sessions.sql": "e6ccbfd17d70ee431af65bbc55a00c5bec47f337c4aa140645bfc8547ee80db2",
            "0008_session_presets.sql": "3bbf637da63b79c488c7d1043889594268fbadb6fa600c6e4a13786041864ada",
            "0010_player_details.sql": "5fb683e1f065c5cb6a3ce15987e8914b8a99f95db4dc1f605e9f0d655a79360f",
            "0011_outside_teams.sql": "4e8613cd7d4700e5c10ace6ad7491687cd7e4f801d2a513c67dcb2de3e15ddaf",
        }
        for name, digest in earlier.items():
            with self.subTest(name=name):
                self.assertEqual(hashlib.sha256((ROOT / "supabase/migrations" / name).read_bytes()).hexdigest(), digest)

    def test_generator_and_linter_agree_on_twenty_three_migrations(self):
        generated = build_migrations.build()
        self.assertEqual(tuple(generated), check_sql.LANDED_TARGETS)
        self.assertEqual(len(generated), 23)
        self.assertEqual(generated[NAME], self.sql)
        self.assertEqual(build_migrations.PLAN[NAME][1], [19])
        self.assertEqual(check_sql.check_migrations(generated), [])

    def test_the_migration_holds_two_columns_six_functions_and_the_list_s_privileges(self):
        scan = check_sql.scan_sql(self.sql)
        statements = [re.sub(r"\s+", " ", statement.strip()) for _, _, statement in check_sql.statements(scan)]
        self.assertEqual([statement.split("(")[0].strip().lower() for statement in statements], [
            "begin",
            "alter table public.games add column address text check",
            "alter table public.session_presets add column address text check",
            "create or replace function public.validate_pickup_game_details",
            "create or replace function public.save_pickup_game",
            "create or replace function public.session_summary",
            "drop function public.list_managed_sessions",
            "create function public.list_managed_sessions",
            "revoke all on function public.list_managed_sessions",
            "grant execute on function public.list_managed_sessions",
            "create or replace function public.session_preset_json",
            "create or replace function public.save_session_preset",
            "commit",
        ])
        # One thing is dropped, and it is made again two statements later, before the commit.
        text = scan.comments_removed.lower()
        self.assertEqual(text.count("drop "), 1)
        for word in ("create table", "create policy", "create trigger", "create index", "security invoker", "to anon"):
            self.assertNotIn(word, text, word)
        self.assertEqual(statements[8], "revoke all on function public.list_managed_sessions(integer) from public, anon, authenticated")
        self.assertEqual(statements[9], "grant execute on function public.list_managed_sessions(integer) to authenticated")

    def test_each_replaced_function_is_declared_as_the_released_one_word_for_word(self):
        for name, released in (("validate_pickup_game_details", SESSIONS), ("save_pickup_game", OUTSIDE),
                               ("session_summary", SESSIONS), ("session_preset_json", PRESETS), ("save_session_preset", OUTSIDE)):
            with self.subTest(name=name):
                self.assertEqual(declaration(self.all[released], name), declaration(self.sql, name))

    def test_the_organisers_list_is_the_released_one_with_two_more_columns(self):
        released, now = declaration(self.all[SESSIONS], "list_managed_sessions"), declaration(self.sql, "list_managed_sessions")
        columns = "updated_at timestamptz, created_at timestamptz, game_type text, teams jsonb)\n"
        self.assertEqual(released.count(columns), 1)
        self.assertEqual(released.replace(columns, columns[:-2] + ",\n  opponent text, address text)\n"), now)
        self.assertEqual(function_body(self.sql, "list_managed_sessions"), self.changed_body(SESSIONS, "list_managed_sessions", [
            ("    g.game_type, public.session_teams_json(g.id)\n", "    g.game_type, public.session_teams_json(g.id), g.opponent, g.address\n")]))

    def test_the_details_accept_the_two_keys_and_hold_them_to_one_line(self):
        self.assertEqual(function_body(self.sql, "validate_pickup_game_details"), self.changed_body(SESSIONS, "validate_pickup_game_details", [
            ("array['fee_override','game_type','teams']", "array['fee_override','game_type','teams','opponent','address']"),
            ("  result.notes := nullif(regexp_replace(result.notes, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');\n",
             "  result.notes := nullif(regexp_replace(result.notes, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');\n"
             "  -- New in 0012: who the game is against, and an address typed for this session.\n"
             "  result.opponent := nullif(regexp_replace(result.opponent, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');\n"
             "  result.address := nullif(regexp_replace(result.address, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');\n"),
            ("     or char_length(result.timezone) > 100 then\n",
             "     or char_length(result.timezone) > 100\n"
             "     or char_length(result.opponent) > 100 or result.opponent ~ '[[:cntrl:]]'\n"
             "     or char_length(result.address) > 200 or result.address ~ '[[:cntrl:]]' then\n"),
        ]))

    def test_saving_a_session_differs_from_the_body_of_0011_by_the_two_columns(self):
        self.assertEqual(function_body(self.sql, "save_pickup_game"), self.changed_body(OUTSIDE, "save_pickup_game", [
            ("      fee_override,status,created_by)\n", "      fee_override,status,created_by,opponent,address)\n"),
            ("details.fee_override,'draft',auth.uid())\n", "details.fee_override,'draft',auth.uid(),\n      details.opponent,details.address)\n"),
            ("      fee_override=case when p_details ? 'fee_override' then details.fee_override else g.fee_override end\n",
             "      fee_override=case when p_details ? 'fee_override' then details.fee_override else g.fee_override end,\n"
             "      -- New in 0012. Left out, each keeps what it has: a page that does not know them cannot clear them.\n"
             "      opponent=case when p_details ? 'opponent' then details.opponent else g.opponent end,\n"
             "      address=case when p_details ? 'address' then details.address else g.address end\n"),
        ]))

    def test_what_is_read_of_a_session_and_of_a_preset_differs_by_the_new_facts_alone(self):
        self.assertEqual(function_body(self.sql, "session_summary"), self.changed_body(SESSIONS, "session_summary", [
            ("    'notes', g.notes,\n", "    'notes', g.notes,\n    'opponent', g.opponent, 'address', g.address,\n")]))
        self.assertEqual(function_body(self.sql, "session_preset_json"), self.changed_body(PRESETS, "session_preset_json", [
            ("'kit_color', p.kit_color, 'notes', p.notes, 'teams', p.teams,", "'kit_color', p.kit_color, 'notes', p.notes, 'teams', p.teams,\n    'address', p.address,")]))
        self.assertEqual(function_body(self.sql, "save_session_preset"), self.changed_body(OUTSIDE, "save_session_preset", [
            ("        capacity, kit_color, notes, teams, created_by)\n", "        capacity, kit_color, notes, teams, created_by, address)\n"),
            ("        game.capacity, game.kit_color, game.notes, squads, auth.uid())\n", "        game.capacity, game.kit_color, game.notes, squads, auth.uid(), game.address)\n")]))

    def test_nothing_that_decides_who_signs_up_or_what_is_owed_is_in_the_migration(self):
        text = check_sql.scan_sql(self.sql).comments_removed
        for name in ("sign_up_for_session", "sign_up_by_name", "session_seat", "session_fill_teams", "promote_from_waitlist",
                     "add_session_player", "move_session_player", "attendance_report", "transition_pickup_game", "session_detail"):
            with self.subTest(name=name):
                self.assertNotRegex(text, rf"function public\.{name}\(")

    def test_the_linter_refuses_the_two_when_they_are_not_checked_kept_or_returned(self):
        cases = {
            "another new key in the details": ("array['fee_override','game_type','teams','opponent','address']",
                                               "array['fee_override','game_type','teams','opponent','address','colour']"),
            "an opponent of any length": ("     or char_length(result.opponent) > 100 or result.opponent ~ '[[:cntrl:]]'\n", ""),
            "an address of several lines": ("char_length(result.address) > 200 or result.address ~ '[[:cntrl:]]' then", "char_length(result.address) > 200 then"),
            "an opponent cleared when it is left out": ("opponent=case when p_details ? 'opponent' then details.opponent else g.opponent end", "opponent=details.opponent"),
            "an address cleared when it is left out": ("address=case when p_details ? 'address' then details.address else g.address end", "address=details.address"),
            "a session read without the two": ("    'opponent', g.opponent, 'address', g.address,\n", ""),
            "an organisers' list without the two": ("g.game_type, public.session_teams_json(g.id), g.opponent, g.address", "g.game_type, public.session_teams_json(g.id), null::text, null::text"),
            "a preset read without its address": ("\n    'address', p.address,", ""),
            "a preset that keeps the opponent": ("squads, auth.uid(), game.address)", "squads, auth.uid(), game.opponent)"),
            "a column of any length": ("alter table public.games add column address text check (char_length(address) between 1 and 200);",
                                       "alter table public.games add column address text;"),
            "the organisers' list for anyone": ("grant execute on function public.list_managed_sessions(integer) to authenticated;",
                                                "grant execute on function public.list_managed_sessions(integer) to anon, authenticated;"),
            "the organisers' list left open to PUBLIC": ("revoke all on function public.list_managed_sessions(integer) from public, anon, authenticated;\n", ""),
            "the organisers' list not made again": ("grant execute on function public.list_managed_sessions(integer) to authenticated;\n", ""),
        }
        for label, (old, new) in cases.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems(old, new), [], label)

    def test_the_linter_refuses_anything_beside_the_contract(self):
        for label, (old, new) in {
            "another drop": ("\nCOMMIT;", "\ndrop function public.session_summary(uuid);\nCOMMIT;"),
            "a new function": ("\nCOMMIT;", "\ncreate function public.extra() returns void language sql security definer set search_path = '' as $$ select $$;\nCOMMIT;"),
            "another column": ("\nCOMMIT;", "\nalter table public.games add column extra text;\nCOMMIT;"),
            "another released function replaced": ("\nCOMMIT;",
                "\ncreate or replace function public.session_sign_up_open(p_session uuid) returns boolean\n"
                "language sql stable security definer set search_path = '' as $$ select true $$;\nCOMMIT;"),
            "a grant on a table": ("\nCOMMIT;", "\ngrant select on table public.games to anon;\nCOMMIT;"),
        }.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems(old, new), [], label)

    def test_the_check_script_proves_the_behaviour_and_rolls_back(self):
        script = (ROOT / "supabase/tests/0012_opponent_address_smoke.sql").read_text(encoding="utf-8")
        self.assertTrue(script.rstrip().endswith("ROLLBACK;"))
        # The only COMMIT in it belongs to a temporary table that goes when the transaction ends.
        self.assertEqual(re.findall(r"(?i)\S+ \bcommit\b \S+", check_sql.scan_sql(script).comments_removed), ["ON COMMIT DROP;"])
        self.assertIn("rolling back", script)
        for word in ("pickup_invalid", "pickup_forbidden", "23514", "save_pickup_game", "list_managed_sessions", "save_session_preset",
                     "list_session_presets", "session_detail", "list_sessions", "SET LOCAL ROLE anon",
                     "an update that sends neither keeps both", "one organisers'' list, not two"):
            self.assertIn(word, script)
        # Every name and address in it is invented.
        self.assertNotRegex(script, r"@(?!example\.invalid)[a-z0-9.-]+\.[a-z]{2,}")
        self.assertNotIn("https://", script)

    def test_the_guide_and_the_index_name_the_migration(self):
        guide = (ROOT / "supabase/0012-opponent-address.md").read_text(encoding="utf-8")
        index = (ROOT / "supabase/README.md").read_text(encoding="utf-8")
        self.assertIn("0012_opponent_address.sql", guide)
        self.assertIn("0012_opponent_address_smoke.sql", guide)
        self.assertEqual(len(re.findall(r"```sql\n", guide)), 2, "the guide gives a preflight and a check, and no other SQL")
        self.assertIn("(migrations/0012_opponent_address.sql)", index)
        self.assertIn("0012-opponent-address.md", index)
        self.assertTrue(re.search(r"\*\*0001 through 0023\*\*", index))


if __name__ == "__main__":
    unittest.main()
