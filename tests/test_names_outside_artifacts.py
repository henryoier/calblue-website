"""Offline contracts for migration 0013 (a name without an account is for another club's team).

These tests read text. They do not run PostgreSQL: what the functions do is proved by
supabase/tests/0013_names_outside_smoke.sql and scripts/run_db_tests.py against a throwaway
database in CI.
"""

import hashlib
from pathlib import Path
import re
import unittest

from scripts import build_migrations, check_sql


ROOT = Path(__file__).resolve().parents[1]
NAME = "0013_names_outside.sql"
CORE = "0001_core.sql"
SESSIONS = "0006_sessions.sql"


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


class NamesOutsideArtifactTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.all = {path.name: path.read_text(encoding="utf-8")
                   for path in (ROOT / "supabase/migrations").glob("*.sql")}
        cls.sql = cls.all[NAME]

    def problems(self, old, new, count=1):
        """Structural findings for 0013 after one textual change to it."""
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
            "0006_sessions.sql": "e6ccbfd17d70ee431af65bbc55a00c5bec47f337c4aa140645bfc8547ee80db2",
            "0011_outside_teams.sql": "4e8613cd7d4700e5c10ace6ad7491687cd7e4f801d2a513c67dcb2de3e15ddaf",
            "0012_opponent_address.sql": "d88b97d2fbd38e776597336fc1213ef5ebb12e17fed597f400d999f889fe2b42",
        }
        for name, digest in earlier.items():
            with self.subTest(name=name):
                self.assertEqual(hashlib.sha256((ROOT / "supabase/migrations" / name).read_bytes()).hexdigest(), digest)

    def test_generator_and_linter_agree_on_twenty_three_migrations(self):
        generated = build_migrations.build()
        self.assertEqual(tuple(generated), check_sql.LANDED_TARGETS)
        self.assertEqual(len(generated), 23)
        self.assertEqual(generated[NAME], self.sql)
        self.assertEqual(build_migrations.PLAN[NAME][1], [20])
        self.assertEqual(check_sql.check_migrations(generated), [])

    def test_the_migration_holds_one_helper_and_three_replaced_functions(self):
        scan = check_sql.scan_sql(self.sql)
        statements = [re.sub(r"\s+", " ", statement.strip()) for _, _, statement in check_sql.statements(scan)]
        self.assertEqual([statement.split("(")[0].strip().lower() for statement in statements], [
            "begin",
            "create function public.session_team_for",
            "revoke all on function public.session_team_for",
            "create or replace function public.session_fill_teams",
            "create or replace function public.promote_from_waitlist",
            "create or replace function public.sign_up_by_name",
            "commit",
        ])
        self.assertEqual(statements[2], "revoke all on function public.session_team_for(uuid, boolean) from public, anon, authenticated")
        text = scan.comments_removed.lower()
        for word in ("create table", "alter table", "create policy", "create trigger", "create index", "drop ", "grant ",
                     "security invoker"):
            self.assertNotIn(word, text, word)

    def test_each_replaced_function_is_declared_as_the_released_one_word_for_word(self):
        for name, released in (("session_fill_teams", SESSIONS), ("promote_from_waitlist", CORE), ("sign_up_by_name", SESSIONS)):
            with self.subTest(name=name):
                self.assertEqual(declaration(self.all[released], name), declaration(self.sql, name))

    def test_the_helper_chooses_a_team_as_the_released_code_did_and_by_whose_it_is(self):
        self.assertEqual(declaration(self.sql, "session_team_for"),
                         "public.session_team_for(p_session uuid, p_named boolean) returns uuid\n"
                         "language sql volatile security definer set search_path = '' as $$")
        self.assertEqual(function_body(self.sql, "session_team_for"), "\n"
            "  select t.id\n"
            "    from public.session_teams t\n"
            "   cross join lateral (select count(*) as taken from public.game_registrations r\n"
            "                        where r.session_team_id = t.id and r.status = 'registered'\n"
            "                          and r.participation in ('player','keeper')) held\n"
            "   where t.game_id = p_session and held.taken < t.capacity\n"
            "     and (t.outside or not p_named)\n"
            "   order by (t.outside and not p_named), t.capacity - held.taken desc, t.slot, t.created_at, t.id\n"
            "   limit 1\n")

    def test_giving_a_team_differs_from_the_released_body_by_who_chooses(self):
        self.assertEqual(function_body(self.sql, "session_fill_teams"), self.changed_body(SESSIONS, "session_fill_teams", [
            ("    select r.id from public.game_registrations r\n",
             "    select r.id, exists (select 1 from public.session_guests sg where sg.player_id = r.player_id) as named\n"
             "      from public.game_registrations r\n"),
            ("    select t.id into target\n"
             "      from public.session_teams t\n"
             "     cross join lateral (select count(*) as taken from public.game_registrations r\n"
             "                          where r.session_team_id = t.id and r.status = 'registered'\n"
             "                            and r.participation in ('player','keeper')) held\n"
             "     where t.game_id = p_session and held.taken < t.capacity\n"
             "     order by t.capacity - held.taken desc, t.slot, t.created_at, t.id\n"
             "     limit 1;\n",
             "    -- New in 0013: whose the team is counts. A name that already holds a place and finds no\n"
             "    -- room in another club's team is placed as before, so that nobody on a list is left out.\n"
             "    target := public.session_team_for(p_session, pending.named);\n"
             "    if target is null and pending.named then\n"
             "      target := public.session_team_for(p_session, false);\n"
             "    end if;\n"),
        ]))

    def test_the_queue_keeps_every_released_line_and_adds_the_part_for_sessions_with_teams(self):
        self.assertEqual(function_body(self.sql, "promote_from_waitlist"), self.changed_body(CORE, "promote_from_waitlist", [
            ("declare cap int; taken int; promoted uuid; game_status text; queue_enabled boolean;\n",
             "declare cap int; taken int; promoted uuid; game_status text; queue_enabled boolean;\n"
             "  own_team uuid; name_team uuid; is_named boolean;\n"),
            ("  if taken >= cap then\n    return null;\n  end if;\n\n  select id into promoted from public.game_registrations\n",
             "  if taken >= cap then\n    return null;\n  end if;\n\n"
             "  -- New in 0013. In a session with teams a free place is a place in a team, and whose the team\n"
             "  -- is decides who may take it: the earliest waiter who may is moved in, and is given the\n"
             "  -- team in the same step. Anyone signed up who has no team yet is placed first.\n"
             "  if exists (select 1 from public.session_teams t where t.game_id = p_game) then\n"
             "    perform public.session_fill_teams(p_game);\n"
             "    own_team := public.session_team_for(p_game, false);\n"
             "    name_team := public.session_team_for(p_game, true);\n"
             "    select r.id, exists (select 1 from public.session_guests sg where sg.player_id = r.player_id)\n"
             "      into promoted, is_named\n"
             "      from public.game_registrations r\n"
             "     where r.game_id = p_game and r.status = 'waitlisted'\n"
             "       and r.participation in ('player','keeper')\n"
             "       and case when exists (select 1 from public.session_guests sg where sg.player_id = r.player_id)\n"
             "                then name_team is not null else own_team is not null end\n"
             "     order by r.registered_at, r.id\n"
             "     limit 1 for update of r skip locked;\n"
             "    if promoted is not null then\n"
             "      update public.game_registrations\n"
             "         set status = 'registered',\n"
             "             session_team_id = case when is_named then name_team else own_team end\n"
             "       where id = promoted and game_id = p_game and status = 'waitlisted'\n"
             "         and participation in ('player','keeper')\n"
             "      returning id into promoted;\n"
             "    end if;\n"
             "    return promoted;\n"
             "  end if;\n\n"
             "  select id into promoted from public.game_registrations\n"),
        ]))

    def test_adding_a_name_is_the_released_body_up_to_the_seat(self):
        released = function_body(self.all[SESSIONS], "sign_up_by_name")
        now = function_body(self.sql, "sign_up_by_name")
        seat = ("  -- Two statements: the answer is read after the seat is written, not from the same snapshot.\n"
                "  seat := public.session_seat(p_session, p_player, p_team);\n")
        self.assertEqual(released.count(seat), 1)
        before, after = released.split(seat)
        declared = "declare phone_hash text := public.session_device_hash(p_device); cleaned text; known text; seat uuid;\n"
        self.assertEqual(before.count(declared), 1)
        before = before.replace(declared, declared
            + "  existing public.game_registrations; team_outside boolean; seat_team uuid; session_capacity integer;\n"
            + "  taken integer;\n")
        # Everything up to the seat is the released text; so is everything after it.
        self.assertTrue(now.startswith(before), "the part before the seat is not the released one")
        self.assertTrue(now.endswith(after), "the part after the seat is not the released one")
        added = now[len(before):len(now) - len(after)]
        self.assertTrue(added.startswith("  -- New in 0013: a name without an account takes a place only in another club's team.\n"))
        self.assertTrue(added.endswith(
            "  -- Two statements: the answer is read after the seat is written, not from the same snapshot.\n"
            "  seat := public.session_seat(p_session, p_player, case when existing.id is not null\n"
            "      and existing.status in ('registered','waitlisted') then p_team else seat_team end);\n"))
        # What is new raises three things, and writes nothing itself.
        self.assertEqual(re.findall(r"raise exception '(\w+)'", added),
                         ["session_invalid", "session_account_required", "session_account_required", "session_closed", "session_team_full"])
        self.assertNotRegex(added, r"\b(insert|update|delete)\b")

    def test_nothing_about_admins_accounts_or_money_is_in_the_migration(self):
        text = check_sql.scan_sql(self.sql).comments_removed
        for name in ("sign_up_for_session", "session_seat", "session_unseat", "cancel_session_sign_up", "cancel_sign_up_by_name",
                     "add_session_player", "move_session_player", "session_sync_limits", "save_pickup_game", "attendance_report",
                     "finalise_session", "session_detail", "list_sessions"):
            with self.subTest(name=name):
                self.assertNotRegex(text, rf"function public\.{name}\(")
        self.assertNotRegex(text, r"public\.(charges|payments|fee_schedules|billing_periods)\b")

    def test_the_linter_refuses_a_migration_that_lets_a_name_onto_the_clubs_lists(self):
        cases = {
            "the helper offers a name any team": ("     and (t.outside or not p_named)\n", ""),
            "the helper does not put the club's own teams first for an account": ("order by (t.outside and not p_named), ", "order by "),
            "the helper offers a full team": ("where t.game_id = p_session and held.taken < t.capacity", "where t.game_id = p_session"),
            "the helper runs as its caller": ("returns uuid\nlanguage sql volatile security definer", "returns uuid\nlanguage sql volatile security invoker"),
            "the helper is left open": ("revoke all on function public.session_team_for(uuid, boolean) from public, anon, authenticated;\n", ""),
            "the helper is granted": ("\nCOMMIT;", "\ngrant execute on function public.session_team_for(uuid, boolean) to authenticated;\nCOMMIT;"),
            "a name that holds a place is left without a team": (
                "    if target is null and pending.named then\n      target := public.session_team_for(p_session, false);\n    end if;\n", ""),
            "the new queue for every game": ("  if exists (select 1 from public.session_teams t where t.game_id = p_game) then\n", "  if true then\n"),
            "the queue moves in whoever is first": ("then name_team is not null else own_team is not null end", "then true else true end"),
            "the queue gives a name the club's team": ("session_team_id = case when is_named then name_team else own_team end", "session_team_id = own_team"),
            "a full session takes one more": ("  if taken >= cap then\n    return null;\n  end if;\n", ""),
            "a name in a team of the club's own": ("\n       or (p_team is not null and team_outside is not true) then\n", " then\n"),
            "a name on a list with no team of another club": (
                "    if not exists (select 1 from public.session_teams t where t.game_id = p_session and t.outside)\n       or ", "    if "),
            "a name is given any team": ("seat_team := public.session_team_for(p_session, true);", "seat_team := public.session_team_for(p_session, false);"),
            "a repeated sign-up is refused": (
                "    if p_team is null or p_team is not distinct from existing.session_team_id then\n      return public.session_sign_up_result(existing.id);\n    end if;\n", ""),
            "no brakes against a flood of names": ("      raise exception 'session_busy' using errcode = 'P0001';\n", "      null;\n"),
            "a name for any phone": ("    if known <> phone_hash then\n      raise exception 'session_forbidden' using errcode = '42501';\n    end if;\n", ""),
            "a name is taken off a list": ("    return promoted;\n  end if;\n",
                                           "    update public.game_registrations set status = 'cancelled' where false;\n    return promoted;\n  end if;\n"),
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
            "a grant on a table": ("\nCOMMIT;", "\ngrant select on table public.session_guests to anon;\nCOMMIT;"),
            "a drop": ("\nCOMMIT;", "\ndrop function public.session_fill_teams(uuid);\nCOMMIT;"),
        }.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems(old, new), [], label)

    def test_the_check_script_proves_the_behaviour_and_rolls_back(self):
        script = (ROOT / "supabase/tests/0013_names_outside_smoke.sql").read_text(encoding="utf-8")
        self.assertTrue(script.rstrip().endswith("ROLLBACK;"))
        # The only COMMIT in it belongs to a temporary table that goes when the transaction ends.
        self.assertEqual(re.findall(r"(?i)\S+ \bcommit\b \S+", check_sql.scan_sql(script).comments_removed), ["ON COMMIT DROP;"])
        self.assertIn("rolling back", script)
        for word in ("session_account_required", "session_team_full", "session_forbidden", "session_invalid", "sign_up_by_name",
                     "sign_up_for_session", "cancel_sign_up_by_name", "cancel_session_sign_up", "session_fill_teams",
                     "SET LOCAL ROLE anon", "a refused name is not kept",
                     "the club''s own place goes to the first account waiting, not to the name ahead of it",
                     "the waiting name gets the place in the other club''s team",
                     "a name that holds a place is never left without a team",
                     "a name moves between other clubs'' teams",
                     "the waiting name takes the place that was left",
                     "a name that was on the club''s list stays on it",
                     "on a plain list the longest waiter moves in, as before"):
            self.assertIn(word, script)
        # Every name and address in it is invented.
        self.assertNotRegex(script, r"@(?!example\.invalid)[a-z0-9.-]+\.[a-z]{2,}")
        self.assertNotIn("https://", script)

    def test_the_guide_and_the_index_name_the_migration(self):
        guide = (ROOT / "supabase/0013-names-outside.md").read_text(encoding="utf-8")
        index = (ROOT / "supabase/README.md").read_text(encoding="utf-8")
        self.assertIn("0013_names_outside.sql", guide)
        self.assertIn("0013_names_outside_smoke.sql", guide)
        self.assertEqual(len(re.findall(r"```sql\n", guide)), 2, "the guide gives a preflight and a check, and no other SQL")
        self.assertIn("(migrations/0013_names_outside.sql)", index)
        self.assertIn("0013-names-outside.md", index)
        self.assertTrue(re.search(r"\*\*0001 through 0023\*\*", index))


if __name__ == "__main__":
    unittest.main()
