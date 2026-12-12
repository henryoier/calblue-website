"""Offline contracts for migration 0014 (the attendance report counts other clubs' teams apart).

These tests read text. They do not run PostgreSQL: what the function does is proved by
supabase/tests/0014_report_outside_smoke.sql and scripts/run_db_tests.py against a throwaway
database in CI.
"""

import hashlib
from pathlib import Path
import re
import unittest

from scripts import build_migrations, check_sql


ROOT = Path(__file__).resolve().parents[1]
NAME = "0014_report_outside.sql"
SESSIONS = "0006_sessions.sql"
PLAYED = ("r.status = 'registered' and (r.attendance = 'present'\n"
          "                           or (r.attendance = 'unknown' and g.start_time <= now()))\n")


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


class ReportOutsideArtifactTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.all = {path.name: path.read_text(encoding="utf-8")
                   for path in (ROOT / "supabase/migrations").glob("*.sql")}
        cls.sql = cls.all[NAME]

    def problems(self, old, new, count=1):
        """Structural findings for 0014 after one textual change to it."""
        self.assertIn(old, self.sql, "the text this test changes is no longer in the migration")
        changed = dict(self.all)
        changed[NAME] = self.sql.replace(old, new, count)
        return [problem for problem in check_sql.check_migrations(changed) if problem.startswith(NAME)]

    def test_earlier_migrations_are_byte_identical(self):
        earlier = {
            "0001_core.sql": "140466986aa886b33767c951fbe5f265884d4bde6e44484e94a77599badb2668",
            "0006_sessions.sql": "e6ccbfd17d70ee431af65bbc55a00c5bec47f337c4aa140645bfc8547ee80db2",
            "0011_outside_teams.sql": "4e8613cd7d4700e5c10ace6ad7491687cd7e4f801d2a513c67dcb2de3e15ddaf",
            "0012_opponent_address.sql": "d88b97d2fbd38e776597336fc1213ef5ebb12e17fed597f400d999f889fe2b42",
            "0013_names_outside.sql": "ed992f0c1e3cd151646bc9943c55f9e5acd9ed935cc3acd115c8e8114d2dff26",
        }
        for name, digest in earlier.items():
            with self.subTest(name=name):
                self.assertEqual(hashlib.sha256((ROOT / "supabase/migrations" / name).read_bytes()).hexdigest(), digest)

    def test_generator_and_linter_agree_on_twenty_three_migrations(self):
        generated = build_migrations.build()
        self.assertEqual(tuple(generated), check_sql.LANDED_TARGETS)
        self.assertEqual(len(generated), 23)
        self.assertEqual(generated[NAME], self.sql)
        self.assertEqual(build_migrations.PLAN[NAME][1], [21])
        self.assertEqual(check_sql.check_migrations(generated), [])

    def test_the_migration_holds_one_replaced_function_and_nothing_else(self):
        scan = check_sql.scan_sql(self.sql)
        statements = [re.sub(r"\s+", " ", statement.strip()) for _, _, statement in check_sql.statements(scan)]
        self.assertEqual([statement.split("(")[0].strip().lower() for statement in statements],
                         ["begin", "create or replace function public.attendance_report", "commit"])
        text = scan.comments_removed.lower()
        for word in ("create table", "alter table", "create policy", "create trigger", "create index", "drop ", "grant ", "revoke ",
                     "security invoker", "insert into", "delete from", "update public."):
            self.assertNotIn(word, text, word)

    def test_the_report_is_declared_as_the_released_one_word_for_word(self):
        self.assertEqual(declaration(self.all[SESSIONS], "attendance_report"), declaration(self.sql, "attendance_report"))
        self.assertIn("language plpgsql stable security definer set search_path = ''", declaration(self.sql, "attendance_report"))

    def test_the_report_differs_from_the_released_body_by_the_counts_alone(self):
        body = function_body(self.all[SESSIONS], "attendance_report")
        pairs = [
            ("      'excused', s.excused, 'unmarked', s.unmarked, 'late_cancels', s.late_cancels)\n",
             "      'excused', s.excused, 'unmarked', s.unmarked, 'late_cancels', s.late_cancels,\n"
             "      'outside', s.outside)\n"),
            ("             count(*) filter (where r.status = 'cancelled' and r.late_cancel) as late_cancels\n"
             "        from public.game_registrations r\n"
             "       where r.game_id = g.id and r.participation in ('player','keeper')) s\n",
             "             count(*) filter (where r.status = 'cancelled' and r.late_cancel) as late_cancels,\n"
             "             -- New in 0014: of those who played, how many were in another club's team.\n"
             "             count(*) filter (where r.status = 'registered' and (r.attendance = 'present'\n"
             "               or (r.attendance = 'unknown' and g.start_time <= now()))\n"
             "               and coalesce(st.outside, false)) as outside\n"
             "        from public.game_registrations r\n"
             "        left join public.session_teams st on st.id = r.session_team_id\n"
             "       where r.game_id = g.id and r.participation in ('player','keeper')) s\n"),
            ("      'absent', t.absent, 'excused', t.excused, 'late_cancels', t.late_cancels)\n",
             "      'absent', t.absent, 'excused', t.excused, 'late_cancels', t.late_cancels,\n"
             "      'outside', t.outside)\n"),
            ("                           and g.game_type = 'pickup') as pickup,\n",
             "                           and g.game_type = 'pickup' and not coalesce(st.outside, false)) as pickup,\n"),
            ("                           and g.game_type = 'training') as training,\n",
             "                           and g.game_type = 'training' and not coalesce(st.outside, false)) as training,\n"),
            ("                           and g.game_type = 'friendly') as games,\n",
             "                           and g.game_type = 'friendly' and not coalesce(st.outside, false)) as games,\n"
             "        -- New in 0014: played in another club's team, of any type. Counted here, and in none of the three above.\n"
             "        count(*) filter (where " + PLAYED
             + "                           and coalesce(st.outside, false)) as outside,\n"),
            ("        join public.players pl on pl.id = r.player_id\n",
             "        join public.players pl on pl.id = r.player_id\n"
             "        left join public.session_teams st on st.id = r.session_team_id\n"),
            ("   where t.pickup + t.training + t.games + t.absent + t.excused + t.late_cancels > 0;\n",
             "   where t.pickup + t.training + t.games + t.outside + t.absent + t.excused + t.late_cancels > 0;\n"),
        ]
        for old, new in pairs:
            self.assertEqual(body.count(old), 1, old[:60])
            body = body.replace(old, new)
        self.assertEqual(function_body(self.sql, "attendance_report"), body)

    def test_a_session_played_is_in_exactly_one_of_a_player_s_four_counts(self):
        body = function_body(self.sql, "attendance_report")
        # The three of the club's own each exclude another club's team; the fourth takes exactly those.
        own = re.findall(r"and g\.game_type = '(\w+)' and not coalesce\(st\.outside, false\)\) as (\w+),", body)
        self.assertEqual(own, [("pickup", "pickup"), ("training", "training"), ("friendly", "games")])
        self.assertEqual(body.count("and coalesce(st.outside, false)) as outside"), 2)
        self.assertEqual(body.count("not coalesce(st.outside, false)"), 3)
        # Whose a team is comes from the registration's own team, and a player with no team is kept.
        self.assertEqual(body.count("left join public.session_teams st on st.id = r.session_team_id"), 2)
        self.assertNotRegex(body, r"(?<!left )join public\.session_teams")

    def test_the_linter_refuses_a_report_that_counts_wrongly_or_opens_up(self):
        cases = {
            "a pickup in another club's team counted as the club's": (
                "and g.game_type = 'pickup' and not coalesce(st.outside, false)) as pickup,", "and g.game_type = 'pickup') as pickup,"),
            "a training in another club's team counted as the club's": (
                "and g.game_type = 'training' and not coalesce(st.outside, false)) as training,", "and g.game_type = 'training') as training,"),
            "a game in another club's team counted as the club's": (
                "and g.game_type = 'friendly' and not coalesce(st.outside, false)) as games,", "and g.game_type = 'friendly') as games,"),
            "the other clubs' count counts everyone": ("                           and coalesce(st.outside, false)) as outside,", "                           ) as outside,"),
            "a player without a team is dropped": (
                "        join public.players pl on pl.id = r.player_id\n        left join public.session_teams st on st.id = r.session_team_id\n",
                "        join public.players pl on pl.id = r.player_id\n        join public.session_teams st on st.id = r.session_team_id\n"),
            "a player's count is not returned": ("      'absent', t.absent, 'excused', t.excused, 'late_cancels', t.late_cancels,\n      'outside', t.outside)\n",
                                               "      'absent', t.absent, 'excused', t.excused, 'late_cancels', t.late_cancels)\n"),
            "a session's count is not returned": ("      'excused', s.excused, 'unmarked', s.unmarked, 'late_cancels', s.late_cancels,\n      'outside', s.outside)\n",
                                                 "      'excused', s.excused, 'unmarked', s.unmarked, 'late_cancels', s.late_cancels)\n"),
            "someone who only played in another club's team is left out": (
                "where t.pickup + t.training + t.games + t.outside + t.absent", "where t.pickup + t.training + t.games + t.absent"),
            "the report for everyone signed in": (
                "  if auth.uid() is null or public.is_admin() is not true then\n    raise exception 'session_forbidden' using errcode = '42501';\n  end if;\n", ""),
            "a report of any length": ("     or p_to < p_from or p_to - p_from > 366 then", "     or p_to < p_from then"),
            "a report of any size": ("  if jsonb_array_length(sessions_json) > 2000 or jsonb_array_length(players_json) > 5000 then", "  if false then"),
            "a report that runs as its caller": ("language plpgsql stable security definer set search_path = '' as $$\ndeclare sessions_json jsonb;",
                                                 "language plpgsql stable security invoker set search_path = '' as $$\ndeclare sessions_json jsonb;"),
            "a report that writes": ("  return jsonb_build_object('from', p_from, 'to', p_to,",
                                     "  update public.games set notes = notes where false;\n  return jsonb_build_object('from', p_from, 'to', p_to,"),
        }
        for label, (old, new) in cases.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems(old, new), [], label)

    def test_the_linter_refuses_anything_beside_the_contract(self):
        for label, (old, new) in {
            "a new function": ("\nCOMMIT;", "\ncreate function public.extra() returns void language sql security definer set search_path = '' as $$ select $$;\nCOMMIT;"),
            "another released function replaced": ("\nCOMMIT;",
                "\ncreate or replace function public.session_sign_up_open(p_session uuid) returns boolean\n"
                "language sql stable security definer set search_path = '' as $$ select true $$;\nCOMMIT;"),
            "a column": ("\nCOMMIT;", "\nalter table public.games add column extra text;\nCOMMIT;"),
            "a grant": ("\nCOMMIT;", "\ngrant execute on function public.attendance_report(date, date) to anon;\nCOMMIT;"),
            "a drop": ("\nCOMMIT;", "\ndrop function public.attendance_report(date, date);\nCOMMIT;"),
        }.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems(old, new), [], label)

    def test_the_check_script_proves_the_behaviour_and_rolls_back(self):
        script = (ROOT / "supabase/tests/0014_report_outside_smoke.sql").read_text(encoding="utf-8")
        self.assertTrue(script.rstrip().endswith("ROLLBACK;"))
        # The only COMMIT in it belongs to a temporary table that goes when the transaction ends.
        self.assertEqual(re.findall(r"(?i)\S+ \bcommit\b \S+", check_sql.scan_sql(script).comments_removed), ["ON COMMIT DROP;"])
        self.assertIn("rolling back", script)
        for word in ("attendance_report", "session_forbidden", "session_invalid", "sign_up_by_name", "add_session_player",
                     "move_session_player", "mark_session_attendance", "SET LOCAL ROLE anon",
                     "before kick-off nobody has played, in any team",
                     "an account that played twice in other clubs'' teams: two there, none of the club''s",
                     "a name in another club''s team: one there, and no account",
                     "absent in another club''s team: not played, so not counted there",
                     "what the players played adds up to what the sessions say",
                     "moved to the club''s own team, the session counts as the club''s",
                     "reading the report wrote no charge"):
            self.assertIn(word, script)
        # Every name and address in it is invented.
        self.assertNotRegex(script, r"@(?!example\.invalid)[a-z0-9.-]+\.[a-z]{2,}")
        self.assertNotIn("https://", script)

    def test_the_guide_and_the_index_name_the_migration(self):
        guide = (ROOT / "supabase/0014-report-outside.md").read_text(encoding="utf-8")
        index = (ROOT / "supabase/README.md").read_text(encoding="utf-8")
        self.assertIn("0014_report_outside.sql", guide)
        self.assertIn("0014_report_outside_smoke.sql", guide)
        self.assertEqual(len(re.findall(r"```sql\n", guide)), 2, "the guide gives a preflight and a check, and no other SQL")
        self.assertIn("(migrations/0014_report_outside.sql)", index)
        self.assertIn("0014-report-outside.md", index)
        self.assertTrue(re.search(r"\*\*0001 through 0023\*\*", index))


if __name__ == "__main__":
    unittest.main()
