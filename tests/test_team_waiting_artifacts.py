"""Offline contracts for migration 0024 (a full team has its own waitlist; the club's own teams share one).

These tests read text. They do not run PostgreSQL: what the functions do is proved by
supabase/tests/0024_team_waiting_smoke.sql and scripts/run_db_tests.py against a throwaway
database in CI.
"""

import hashlib
from pathlib import Path
import re
import unittest

from scripts import build_migrations, check_sql


ROOT = Path(__file__).resolve().parents[1]
NAME = "0024_team_waiting.sql"
SESSIONS = "0006_sessions.sql"
DETAILS = "0010_player_details.sql"
NAMES = "0013_names_outside.sql"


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


class TeamWaitingArtifactTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.all = {path.name: path.read_text(encoding="utf-8")
                   for path in (ROOT / "supabase/migrations").glob("*.sql")}
        cls.sql = cls.all[NAME]

    def problems(self, old, new, count=1):
        """Structural findings for 0024 after one textual change to it."""
        self.assertIn(old, self.sql, "the text this test changes is no longer in the migration")
        changed = dict(self.all)
        changed[NAME] = self.sql.replace(old, new, count)
        return [problem for problem in check_sql.check_migrations(changed) if problem.startswith(NAME)]

    def changed_body(self, released_file, name, pairs):
        """The released body of a function with the given pieces of text replaced, each found once.
        The pieces are given from the end of the body to its start: a piece that is added may
        repeat lines that stand further down in the released body."""
        body = function_body(self.all[released_file], name)
        for old, new in pairs:
            self.assertEqual(body.count(old), 1, f"{name}: {old[:50]!r}")
            body = body.replace(old, new)
        return body

    def test_earlier_migrations_are_byte_identical(self):
        earlier = {
            "0006_sessions.sql": "e6ccbfd17d70ee431af65bbc55a00c5bec47f337c4aa140645bfc8547ee80db2",
            "0010_player_details.sql": "5fb683e1f065c5cb6a3ce15987e8914b8a99f95db4dc1f605e9f0d655a79360f",
            "0013_names_outside.sql": "ed992f0c1e3cd151646bc9943c55f9e5acd9ed935cc3acd115c8e8114d2dff26",
            "0023_gallery_import_trigger.sql": "aa7ea1f8173f12e20442af93e7fe8a8686c45a1b06dd77f86246ae21fda5b54d",
        }
        for name, digest in earlier.items():
            with self.subTest(name=name):
                self.assertEqual(hashlib.sha256((ROOT / "supabase/migrations" / name).read_bytes()).hexdigest(), digest)

    def test_generator_and_linter_agree_on_twenty_seven_migrations(self):
        generated = build_migrations.build()
        self.assertEqual(tuple(generated), check_sql.LANDED_TARGETS)
        self.assertEqual(len(generated), 27)
        self.assertEqual(generated[NAME], self.sql)
        self.assertEqual(build_migrations.PLAN[NAME][1], [31])
        self.assertEqual(check_sql.check_migrations(generated), [])

    def test_the_migration_holds_two_helpers_and_five_replaced_functions(self):
        scan = check_sql.scan_sql(self.sql)
        statements = [re.sub(r"\s+", " ", statement.strip()) for _, _, statement in check_sql.statements(scan)]
        self.assertEqual([statement.split("(")[0].strip().lower() for statement in statements], [
            "begin",
            "create function public.session_wait_seat",
            "revoke all on function public.session_wait_seat",
            "create function public.session_wait_position",
            "revoke all on function public.session_wait_position",
            "create or replace function public.promote_from_waitlist",
            "create or replace function public.session_seat",
            "create or replace function public.session_sign_up_result",
            "create or replace function public.session_my_sign_ups",
            "create or replace function public.session_detail",
            "commit",
        ])
        self.assertEqual(statements[2], "revoke all on function public.session_wait_seat(uuid, uuid, boolean) from public, anon, authenticated")
        self.assertEqual(statements[4], "revoke all on function public.session_wait_position(uuid) from public, anon, authenticated")
        text = scan.comments_removed.lower()
        for word in ("create table", "alter table", "create policy", "create trigger", "create index", "drop ", "grant ",
                     "security invoker"):
            self.assertNotIn(word, text, word)

    def test_each_replaced_function_is_declared_as_the_released_one_word_for_word(self):
        for name, released in (("promote_from_waitlist", NAMES), ("session_seat", SESSIONS), ("session_sign_up_result", SESSIONS),
                               ("session_my_sign_ups", SESSIONS), ("session_detail", DETAILS)):
            with self.subTest(name=name):
                self.assertEqual(declaration(self.all[released], name), declaration(self.sql, name))

    def test_the_two_helpers_are_private_and_read_only(self):
        self.assertEqual(declaration(self.sql, "session_wait_seat"),
                         "public.session_wait_seat(p_session uuid, p_team uuid, p_named boolean) returns uuid\n"
                         "language sql volatile security definer set search_path = '' as $$")
        self.assertEqual(declaration(self.sql, "session_wait_position"),
                         "public.session_wait_position(p_registration uuid) returns integer\n"
                         "language sql stable security definer set search_path = '' as $$")
        for name in ("session_wait_seat", "session_wait_position", "session_sign_up_result", "session_my_sign_ups", "session_detail"):
            with self.subTest(name=name):
                self.assertNotRegex(function_body(self.sql, name), r"\b(insert|update|delete)\b")

    def test_the_line_keeps_every_released_line_but_the_choice_of_the_waiter(self):
        self.assertEqual(function_body(self.sql, "promote_from_waitlist"), self.changed_body(NAMES, "promote_from_waitlist",
        [
            ('    own_team := public.session_team_for(p_game, false);\n'
             '    name_team := public.session_team_for(p_game, true);\n'
             '    select r.id, exists (select 1 from public.session_guests sg where sg.player_id = r.player_id)\n'
             '      into promoted, is_named\n'
             '      from public.game_registrations r\n'
             "     where r.game_id = p_game and r.status = 'waitlisted'\n"
             "       and r.participation in ('player','keeper')\n"
             '       and case when exists (select 1 from public.session_guests sg where sg.player_id = r.player_id)\n'
             '                then name_team is not null else own_team is not null end\n'
             '     order by r.registered_at, r.id\n'
             '     limit 1 for update of r skip locked;\n'
             '    if promoted is not null then\n'
             '      update public.game_registrations\n'
             "         set status = 'registered',\n"
             '             session_team_id = case when is_named then name_team else own_team end\n'
             "       where id = promoted and game_id = p_game and status = 'waitlisted'\n"
             "         and participation in ('player','keeper')\n"
             '      returning id into promoted;\n'
             '    end if;\n'
             '    return promoted;\n',
             '    for waiter in\n'
             '      select r.id, r.session_team_id,\n'
             '             exists (select 1 from public.session_guests sg where sg.player_id = r.player_id) as named\n'
             '        from public.game_registrations r\n'
             "       where r.game_id = p_game and r.status = 'waitlisted'\n"
             "         and r.participation in ('player','keeper')\n"
             '       order by r.registered_at, r.id\n'
             '       for update of r skip locked\n'
             '    loop\n'
             '      target := public.session_wait_seat(p_game, waiter.session_team_id, waiter.named);\n'
             '      if target is not null then\n'
             '        update public.game_registrations\n'
             "           set status = 'registered', session_team_id = target\n"
             "         where id = waiter.id and game_id = p_game and status = 'waitlisted'\n"
             "           and participation in ('player','keeper')\n"
             '        returning id into promoted;\n'
             '        return promoted;\n'
             '      end if;\n'
             '    end loop;\n'
             '    return null;\n'),
            ('  -- New in 0013. In a session with teams a free place is a place in a team, and whose the team\n'
             '  -- is decides who may take it: the earliest waiter who may is moved in, and is given the\n'
             '  -- team in the same step. Anyone signed up who has no team yet is placed first.\n',
             '  -- In a session with teams a free place is a place in a team (0013). New in 0024: a waiter\n'
             '  -- waits for a team, and is moved in when there is a place where they wait.\n'),
            ('  own_team uuid; name_team uuid; is_named boolean;\n',
             '  waiter record; target uuid;\n'),
        ]))

    def test_a_seat_is_the_released_body_with_the_three_parts_for_waiting(self):
        self.assertEqual(function_body(self.sql, "session_seat"), self.changed_body(SESSIONS, "session_seat",
        [
            ('    chosen := p_team;\n',
             ''),
            ("  if next_status = 'registered' and p_team is not null then\n"
             '    select count(*) into team_taken from public.game_registrations r\n'
             "     where r.session_team_id = p_team and r.status = 'registered'\n"
             "       and r.participation in ('player','keeper') and r.player_id <> p_player;\n"
             '    if team_taken >= team.capacity then\n',
             '  -- New in 0024: a sign-up that names a team is seated where a waiter for that team would be\n'
             "  -- seated now. With no place there it joins the team's line, though the session may have\n"
             '  -- room elsewhere; where the session keeps no waitlist it is refused as before.\n'
             '  if p_team is not null then\n'
             "    seat_team := case when next_status = 'registered'\n"
             '                      then public.session_wait_seat(p_session, p_team, named) end;\n'
             '    if seat_team is not null then\n'
             '      chosen := seat_team;\n'
             '    elsif game.waitlist_enabled then\n'
             "      next_status := 'waitlisted';\n"
             '      chosen := p_team;\n'
             '    else\n'),
            ('      update public.game_registrations r set session_team_id = p_team where r.id = existing.id;\n',
             '      update public.game_registrations r set session_team_id = p_team where r.id = existing.id;\n'
             '      -- New in 0024: the place that was left may be one that somebody waits for.\n'
             '      while public.promote_from_waitlist(p_session) is not null loop\n'
             '        null;\n'
             '      end loop;\n'),
            ('   where r.game_id = p_session and r.player_id = p_player for update;\n',
             '   where r.game_id = p_session and r.player_id = p_player for update;\n'
             '  -- New in 0024: a waiter who asks for another team. Whoever waits already comes first; the\n'
             '  -- waiter is then read again, since the line may just have moved them in.\n'
             "  if existing.id is not null and existing.status = 'waitlisted' and p_team is not null\n"
             '     and existing.session_team_id is distinct from p_team then\n'
             '    if public.session_sign_up_open(p_session) is not true then\n'
             "      raise exception 'session_closed' using errcode = 'P0001';\n"
             '    end if;\n'
             '    while public.promote_from_waitlist(p_session) is not null loop\n'
             '      null;\n'
             '    end loop;\n'
             '    select r.* into existing from public.game_registrations r where r.id = existing.id for update;\n'
             "    if existing.status = 'waitlisted' then\n"
             '      -- Seated only while the session itself has room, as a newcomer is.\n'
             '      select count(*) into taken from public.game_registrations r\n'
             "       where r.game_id = p_session and r.status = 'registered'\n"
             "         and r.participation in ('player','keeper');\n"
             '      seat_team := case when game.capacity is null or taken < game.capacity\n'
             '                        then public.session_wait_seat(p_session, p_team, named) end;\n'
             '      if seat_team is not null then\n'
             "        update public.game_registrations r set status = 'registered', session_team_id = seat_team\n"
             '         where r.id = existing.id;\n'
             '      else\n'
             '        -- Another line. The place in it is kept where the old wait was for these places too\n'
             "        -- (no team, or both teams the club's own); otherwise the waiter joins at its end.\n"
             '        select t.outside into was_outside from public.session_teams t where t.id = existing.session_team_id;\n'
             '        update public.game_registrations r set session_team_id = p_team,\n'
             '            registered_at = case when existing.session_team_id is null\n'
             '                                   or (was_outside is false and team.outside is false)\n'
             '                                 then r.registered_at else clock_timestamp() end\n'
             '         where r.id = existing.id;\n'
             '      end if;\n'
             '      return existing.id;\n'
             '    end if;\n'
             '  end if;\n'),
            ("      raise exception 'session_invalid' using errcode = '22023';\n"
             '    end if;\n'
             '  end if;\n',
             "      raise exception 'session_invalid' using errcode = '22023';\n"
             '    end if;\n'
             '  end if;\n'
             '  named := exists (select 1 from public.session_guests sg where sg.player_id = p_player);\n'),
            ('  next_status text; chosen uuid; has_teams boolean;\n',
             '  next_status text; chosen uuid; has_teams boolean; named boolean; seat_team uuid; was_outside boolean;\n'),
        ]))
        # What is new raises nothing the released body did not raise.
        self.assertEqual(sorted(set(re.findall(r"raise exception '(\w+)'", function_body(self.sql, "session_seat")))),
                         sorted(set(re.findall(r"raise exception '(\w+)'", function_body(self.all[SESSIONS], "session_seat")))))

    def test_what_a_sign_up_answers_differs_by_the_number_and_the_team_waited_for(self):
        self.assertEqual(function_body(self.sql, "session_sign_up_result"), self.changed_body(SESSIONS, "session_sign_up_result",
        [
            ("    'team_id', case when r.status = 'registered' then r.session_team_id end,\n",
             "    'team_id', case when r.status = 'registered' then r.session_team_id end,\n"
             "    'waiting_team_id', case when r.status = 'waitlisted' then r.session_team_id end,\n"),
            ("    'waitlist_position', case when r.status = 'waitlisted' then (\n"
             '      select count(*) + 1 from public.game_registrations w\n'
             "       where w.game_id = r.game_id and w.status = 'waitlisted'\n"
             "         and w.participation in ('player','keeper')\n"
             '         and (w.registered_at, w.id) < (r.registered_at, r.id)) end,\n',
             "    'waitlist_position', public.session_wait_position(r.id),\n"),
        ]))
        self.assertEqual(function_body(self.sql, "session_my_sign_ups"), self.changed_body(SESSIONS, "session_my_sign_ups",
        [
            ("      'team_id', case when r.status = 'registered' then r.session_team_id end,\n",
             "      'team_id', case when r.status = 'registered' then r.session_team_id end,\n"
             "      'waiting_team_id', case when r.status = 'waitlisted' then r.session_team_id end,\n"),
            ("      'waitlist_position', case when r.status = 'waitlisted' then (\n"
             '        select count(*) + 1 from public.game_registrations w\n'
             "         where w.game_id = r.game_id and w.status = 'waitlisted'\n"
             "           and w.participation in ('player','keeper')\n"
             '           and (w.registered_at, w.id) < (r.registered_at, r.id)) end,\n',
             "      'waitlist_position', public.session_wait_position(r.id),\n"),
        ]))

    def test_a_sessions_page_differs_by_the_team_of_each_waiter(self):
        self.assertEqual(function_body(self.sql, "session_detail"), self.changed_body(DETAILS, "session_detail",
        [
            ("        'team_id', case when r.status = 'registered' then r.session_team_id end, 'photo_url', public.list_photo_url(pl.photo_url))\n",
             "        'team_id', case when r.status = 'registered' then r.session_team_id end,\n"
             "        'waiting_team_id', case when r.status = 'waitlisted' then r.session_team_id end,\n"
             "        'photo_url', public.list_photo_url(pl.photo_url))\n"),
            ("  select coalesce(jsonb_agg(jsonb_build_object('display_name', pl.display_name, 'photo_url', public.list_player_photo(pl.avatar, pl.photo_url),\n"
             "      'chinese_name', pl.chinese_name)\n",
             "  select coalesce(jsonb_agg(jsonb_build_object('display_name', pl.display_name, 'photo_url', public.list_player_photo(pl.avatar, pl.photo_url),\n"
             "      'chinese_name', pl.chinese_name, 'team_id', r.session_team_id)\n"),
        ]))

    def test_nothing_about_names_admins_or_money_is_in_the_migration(self):
        text = check_sql.scan_sql(self.sql).comments_removed
        for name in ("sign_up_by_name", "sign_up_for_session", "session_unseat", "cancel_session_sign_up", "cancel_sign_up_by_name",
                     "add_session_player", "move_session_player", "session_sync_limits", "save_pickup_game", "attendance_report",
                     "finalise_session", "list_sessions", "session_summary", "session_team_for", "session_fill_teams"):
            with self.subTest(name=name):
                self.assertNotRegex(text, rf"function public\.{name}\(")
        self.assertNotRegex(text, r"public\.(charges|payments|fee_schedules|billing_periods)\b")

    def test_the_linter_refuses_a_migration_that_seats_a_waiter_where_they_do_not_wait(self):
        cases = {
            "a name is seated in the club's own team": ("    when p_named then null\n", ""),
            "a waiter of another club's team is seated in a full team": (
                "                 and r.participation in ('player','keeper')) < t.capacity)\n    when p_named then null\n",
                "                 and r.participation in ('player','keeper')) <= t.capacity)\n    when p_named then null\n"),
            "the club's own waiter is seated in another club's team": ("where t.game_id = p_session and not t.outside and held.taken < t.capacity", "where t.game_id = p_session and held.taken < t.capacity"),
            "the team asked for is not the first choice": ("order by (t.id <> asked.id), t.capacity - held.taken desc", "order by t.capacity - held.taken desc"),
            "a team of another session counts": ("on asked.id = given.team and asked.game_id = p_session", "on asked.id = given.team"),
            "a helper runs as its caller": ("returns uuid\nlanguage sql volatile security definer", "returns uuid\nlanguage sql volatile security invoker"),
            "a helper is left open": ("revoke all on function public.session_wait_seat(uuid, uuid, boolean) from public, anon, authenticated;\n", ""),
            "a helper is granted": ("\nCOMMIT;", "\ngrant execute on function public.session_wait_position(uuid) to authenticated;\nCOMMIT;"),
            "every waiter is counted in every line": ("             when mine.outside then theirs.id is null or theirs.id = mine.id\n", "             when mine.outside then true\n"),
            "the number counts the waiters behind": ("and (w.registered_at, w.id) < (r.registered_at, r.id)\n       and case", "and (w.registered_at, w.id) > (r.registered_at, r.id)\n       and case"),
            "the line for teams for every game": ("  if exists (select 1 from public.session_teams t where t.game_id = p_game) then\n", "  if true then\n"),
            "the line moves in whoever is first": ("      target := public.session_wait_seat(p_game, waiter.session_team_id, waiter.named);\n",
                                                   "      target := public.session_team_for(p_game, false);\n"),
            "the line asks the latest waiter first": ("       order by r.registered_at, r.id\n       for update of r skip locked\n", "       order by r.registered_at desc, r.id\n       for update of r skip locked\n"),
            "a full session takes one more": ("  if taken >= cap then\n    return null;\n  end if;\n", ""),
            "a waiter who changes jumps the line": (
                "    while public.promote_from_waitlist(p_session) is not null loop\n      null;\n    end loop;\n    select r.* into existing", "    select r.* into existing"),
            "a waiter who changes keeps the place in any line": ("then r.registered_at else clock_timestamp() end", "then r.registered_at else r.registered_at end"),
            "a waiter who changes is seated past the session's limit": (
                "      seat_team := case when game.capacity is null or taken < game.capacity\n                        then public.session_wait_seat(p_session, p_team, named) end;\n",
                "      seat_team := public.session_wait_seat(p_session, p_team, named);\n"),
            "the place a seated player leaves is offered to nobody": (
                "      -- New in 0024: the place that was left may be one that somebody waits for.\n"
                "      while public.promote_from_waitlist(p_session) is not null loop\n        null;\n      end loop;\n", ""),
            "a full team takes one more": ("    if seat_team is not null then\n      chosen := seat_team;\n", "    if true then\n      chosen := p_team;\n"),
            "a session without a waitlist takes waiters": ("    elsif game.waitlist_enabled then\n      next_status := 'waitlisted';\n      chosen := p_team;\n",
                                                           "    elsif true then\n      next_status := 'waitlisted';\n      chosen := p_team;\n"),
            "a waiter is answered with the team of a seat": ("    'team_id', case when r.status = 'registered' then r.session_team_id end,\n    'waiting_team_id'",
                                                           "    'team_id', r.session_team_id,\n    'waiting_team_id'"),
            "the page does not say which team is waited for": ("      'chinese_name', pl.chinese_name, 'team_id', r.session_team_id)\n", "      'chinese_name', pl.chinese_name)\n"),
            "anyone is handed the roster": ("  if staff then\n", "  if true then\n"),
            "a waiter is taken off a list": ("        return promoted;\n      end if;\n",
                                             "        update public.game_registrations set status = 'cancelled' where false;\n        return promoted;\n      end if;\n"),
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
            "adding a name replaced": ("\nCOMMIT;",
                "\ncreate or replace function public.session_fill_teams(p_session uuid) returns integer\n"
                "language plpgsql security definer set search_path = '' as $$ begin return 0; end $$;\nCOMMIT;"),
            "a column": ("\nCOMMIT;", "\nalter table public.game_registrations add column waiting_team_id uuid;\nCOMMIT;"),
            "a grant on a table": ("\nCOMMIT;", "\ngrant select on table public.game_registrations to anon;\nCOMMIT;"),
            "a drop": ("\nCOMMIT;", "\ndrop function public.session_team_for(uuid, boolean);\nCOMMIT;"),
        }.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems(old, new), [], label)

    def test_the_check_script_proves_the_behaviour_and_rolls_back(self):
        script = (ROOT / "supabase/tests/0024_team_waiting_smoke.sql").read_text(encoding="utf-8")
        self.assertTrue(script.rstrip().endswith("ROLLBACK;"))
        # The only COMMIT in it belongs to a temporary table that goes when the transaction ends.
        self.assertEqual(re.findall(r"(?i)\S+ \bcommit\b \S+", check_sql.scan_sql(script).comments_removed), ["ON COMMIT DROP;"])
        self.assertIn("rolling back", script)
        for word in ("session_account_required", "session_team_full", "session_full", "sign_up_by_name", "sign_up_for_session",
                     "cancel_sign_up_by_name", "cancel_session_sign_up", "move_session_player", "session_detail",
                     "session_wait_seat", "session_wait_position", "SET LOCAL ROLE anon", "waiting_team_id",
                     "the next name waits for that team, though three places of the session are free",
                     "asked for a full team of the club''s own, an account is seated in the club''s other team",
                     "the club''s teams share one line: who asks for the other team is second",
                     "the place goes to the first who waits for that team, and nobody else moves",
                     "who asked for White is seated in Blue: the club''s teams share their waiting",
                     "a free place in the Greens does not take the Reds'' waiter",
                     "changing to another club''s line means joining it at its end",
                     "asking for the club''s other team keeps the place in the club''s line",
                     "without a waitlist a full team takes nobody",
                     "the place a seated player leaves goes to whoever waits for it",
                     "a waiter who asks for a team is not seated past the session''s own limit",
                     "on a plain list the longest waiter moves in, as before",
                     "no name sits in, or waits for, a team of the club''s own"):
            self.assertIn(word, script)
        # Every name and address in it is invented.
        self.assertNotRegex(script, r"@(?!example\.invalid)[a-z0-9.-]+\.[a-z]{2,}")
        self.assertNotIn("https://", script)

    def test_the_guide_and_the_index_name_the_migration(self):
        guide = (ROOT / "supabase/0024-team-waiting.md").read_text(encoding="utf-8")
        index = (ROOT / "supabase/README.md").read_text(encoding="utf-8")
        self.assertIn("0024_team_waiting.sql", guide)
        self.assertIn("0024_team_waiting_smoke.sql", guide)
        self.assertEqual(len(re.findall(r"```sql\n", guide)), 2, "the guide gives a preflight and a check, and no other SQL")
        self.assertIn("(migrations/0024_team_waiting.sql)", index)
        self.assertIn("0024-team-waiting.md", index)
        self.assertTrue(re.search(r"\*\*0001 through 0027\*\*", index))


if __name__ == "__main__":
    unittest.main()
