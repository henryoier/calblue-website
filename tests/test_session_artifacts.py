"""Offline contracts for migration 0006 (session sign-up, attendance and finishing).

These tests read text. They do not run PostgreSQL: what the functions do is proved by
supabase/tests/0006_*.sql and scripts/run_db_tests.py against a throwaway database in CI.
"""

import difflib
import hashlib
from pathlib import Path
import re
import unittest

from scripts import build_migrations, check_sql


ROOT = Path(__file__).resolve().parents[1]
NAME = "0006_sessions.sql"
# Calls that need an account, and the two that add or remove a name from a phone without one.
ACCOUNT_WRITERS = ("sign_up_for_session", "cancel_session_sign_up", "mark_session_attendance",
                   "add_session_player", "move_session_player", "finalise_session")
NAME_WRITERS = ("sign_up_by_name", "cancel_sign_up_by_name")
WRITERS = ACCOUNT_WRITERS + NAME_WRITERS
# Helpers that write for them, under the locks their callers took.
WRITING_HELPERS = ("session_seat", "session_unseat", "session_fill_teams", "session_sync_limits", "guard_session_team")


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


class SessionArtifactTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sql = (ROOT / "supabase/migrations" / NAME).read_text(encoding="utf-8")
        cls.functions = function_bodies(cls.sql)
        cls.pickup = function_bodies((ROOT / "supabase/migrations/0005_pickup_games.sql").read_text(encoding="utf-8"))
        cls.all = {path.name: path.read_text(encoding="utf-8")
                   for path in (ROOT / "supabase/migrations").glob("*.sql")}

    def problems(self, old, new):
        """Structural findings for 0006 after one textual change to it."""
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
        }
        for name, digest in earlier.items():
            with self.subTest(name=name):
                self.assertEqual(hashlib.sha256((ROOT / "supabase/migrations" / name).read_bytes()).hexdigest(), digest)

    def test_generator_and_linter_agree_on_twenty_three_migrations(self):
        generated = build_migrations.build()
        self.assertEqual(tuple(generated), check_sql.LANDED_TARGETS)
        self.assertEqual(generated[NAME], self.sql)
        self.assertEqual(build_migrations.PLAN[NAME][1], [13])
        self.assertEqual(check_sql.check_migrations(generated), [])

    def test_exactly_the_planned_functions_are_created_or_replaced(self):
        created = {signature.split("(")[0] for signature in
                   check_sql.SESSION_HELPERS | check_sql.SESSION_PUBLIC_READS | check_sql.SESSION_PUBLIC_WRITES
                   | check_sql.SESSION_SIGNED_IN_CALLS}
        replaced = {signature.split("(")[0] for signature in check_sql.SESSION_REPLACED}
        self.assertEqual(set(self.functions), created | replaced)
        self.assertEqual(len(created), 30)
        self.assertEqual(replaced, {"guard_pickup_game_write", "validate_pickup_game_details",
                                    "save_pickup_game", "transition_pickup_game"})
        for name in replaced:
            self.assertIn(name, self.pickup)

    def test_the_structural_check_rejects_each_widening(self):
        cases = {
            "a helper granted to the API": (
                "\nCOMMIT;", "\ngrant execute on function public.session_summary(uuid) to anon, authenticated;\nCOMMIT;"),
            "an account call granted to signed-out callers": (
                "public.cancel_sign_up_by_name(uuid, text, uuid) to anon, authenticated;",
                "public.cancel_sign_up_by_name(uuid, text, uuid),\n"
                "  public.sign_up_for_session(uuid, uuid, uuid) to anon, authenticated;"),
            "an organiser call granted to signed-out callers": (
                "public.cancel_sign_up_by_name(uuid, text, uuid) to anon, authenticated;",
                "public.cancel_sign_up_by_name(uuid, text, uuid),\n"
                "  public.move_session_player(uuid, uuid, uuid) to anon, authenticated;"),
            "a private table opened to the API": (
                "revoke all on table public.session_guests from public, anon, authenticated;",
                "grant select on table public.session_guests to anon;"),
            "a private table without row level security": (
                "alter table public.session_teams enable row level security;\n", ""),
            "a policy on a private table": (
                "\nCOMMIT;", "\ncreate policy session_teams_read on public.session_teams for select using (true);\nCOMMIT;"),
            "the team guard left out": (
                "create trigger greg_team_guard before insert or update on public.game_registrations\n"
                "  for each row execute function public.guard_session_team();\n", ""),
            "a second column on a released table": (
                "\nCOMMIT;", "\nalter table public.game_registrations add column extra text;\nCOMMIT;"),
            "a missing revoke": (
                "revoke all on function public.session_charge_lines(uuid) from public, anon, authenticated;\n", ""),
            "a function that runs as its caller": (
                "create function public.sign_up_for_session(p_session uuid, p_player uuid, p_team uuid default null)\n"
                "returns jsonb\nlanguage plpgsql security definer",
                "create function public.sign_up_for_session(p_session uuid, p_player uuid, p_team uuid default null)\n"
                "returns jsonb\nlanguage plpgsql security invoker"),
            "a row guard that runs as the table owner": (
                "create function public.guard_session_team() returns trigger\nlanguage plpgsql security invoker",
                "create function public.guard_session_team() returns trigger\nlanguage plpgsql security definer"),
            "a search path that is not empty": (
                "returns jsonb\nlanguage plpgsql security definer set search_path = '' as $$\n"
                "declare game public.games; expected_count integer;",
                "returns jsonb\nlanguage plpgsql security definer set search_path = public as $$\n"
                "declare game public.games; expected_count integer;"),
            "a new table": ("\nCOMMIT;", "\ncreate table public.session_notes(id uuid);\nCOMMIT;"),
            "a released function replaced": (
                "\nCOMMIT;", "\ncreate or replace function public.is_admin() returns boolean language sql "
                             "security definer set search_path = '' as $$ select true $$;\nCOMMIT;"),
            "a replaced function created instead": (
                "create or replace function public.guard_pickup_game_write()",
                "create function public.guard_pickup_game_write()"),
            "a policy for everyone": (
                "using (game_type in ('training','friendly') and public.can_manage_pickup_team(team_id));", "using (true);"),
            "a function that trusts its owner": (
                "  if auth.uid() is null or public.is_admin() is not true then\n"
                "    raise exception 'session_forbidden' using errcode = '42501';\n  end if;\n"
                "  if p_session is null or p_player is null or p_present is null then",
                "  if current_user = 'postgres' then return null; end if;\n"
                "  if auth.uid() is null or public.is_admin() is not true then\n"
                "    raise exception 'session_forbidden' using errcode = '42501';\n  end if;\n"
                "  if p_session is null or p_player is null or p_present is null then"),
            "a planned function missing": (
                "create function public.list_sessions_to_finish() returns jsonb",
                "create function public.list_sessions_to_finish_later() returns jsonb"),
            "a second transaction": ("\nCOMMIT;", "\nCOMMIT;\nBEGIN;\nCOMMIT;"),
        }
        self.assertEqual(self.problems("\nCOMMIT;", "\nCOMMIT;"), [])
        for label, (old, new) in cases.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems(old, new), [])

    def test_every_writer_checks_the_caller_then_locks_billing_then_the_session(self):
        for name in WRITERS:
            with self.subTest(name=name):
                body = code(self.functions[name][1])
                # An account call refuses a signed-out caller first; a name call refuses a missing
                # or malformed phone secret first.
                caller = body.index("auth.uid() is null" if name in ACCOUNT_WRITERS else "phone_hash is null")
                billing = body.index("perform public.lock_billing()")
                session = body.index("perform pg_advisory_xact_lock(hashtextextended(p_session::text, 0))")
                self.assertLess(caller, billing)
                self.assertLess(billing, session)
                for later in ("from public.game_registrations", "update public.game", "insert into public.game",
                              "public.session_seat(", "public.session_unseat(", "from public.session_guests",
                              "insert into public.players", "from public.session_teams"):
                    if later in body:
                        self.assertLess(session, body.index(later), later)

    def test_reads_are_stable_and_writers_are_not(self):
        for name, (declaration, _) in self.functions.items():
            with self.subTest(name=name):
                stable = bool(re.search(r"\bstable\b", declaration, re.I))
                self.assertEqual(stable, name not in WRITERS + WRITING_HELPERS + (
                    "guard_pickup_game_write", "validate_pickup_game_details", "save_pickup_game",
                    "transition_pickup_game"))

    def test_helpers_that_write_take_no_lock_and_are_reached_only_through_a_locked_call(self):
        for name in ("session_seat", "session_unseat", "session_fill_teams", "session_sync_limits"):
            with self.subTest(name=name):
                self.assertIn(f"revoke all on function public.{name}(", self.sql)
                self.assertNotIn(f"public.{name}(uuid", self.sql.split("grant execute", 1)[1])
        callers = {"session_seat": {"sign_up_for_session", "sign_up_by_name"},
                   "session_unseat": {"cancel_session_sign_up", "cancel_sign_up_by_name"}}
        for helper, expected in callers.items():
            found = {name for name, (_, body) in self.functions.items()
                     if f"public.{helper}(" in code(body) and name != helper}
            self.assertEqual(found, expected, helper)

    def test_a_name_without_an_account_belongs_to_the_phone_that_added_it(self):
        add, cancel = code(self.functions["sign_up_by_name"][1]), code(self.functions["cancel_sign_up_by_name"][1])
        self.assertIn("if known <> phone_hash then", add)
        # An id that is already a player, but not this phone's name, is refused: no account can be signed up by name.
        self.assertIn("if exists (select 1 from public.players pl where pl.id = p_player) then", add)
        self.assertIn("sg.player_id = p_player and sg.device_hash = phone_hash", cancel)
        self.assertLess(cancel.index("sg.device_hash = phone_hash"), cancel.index("public.session_unseat("))
        for brake in ("where sg.device_hash = phone_hash) >=", "interval", "where r.game_id = p_session and r.status in"):
            self.assertIn(brake, add)
        self.assertLess(add.index("public.session_sign_up_open(p_session) is not true"), add.index("insert into public.players"))
        hashed = code(self.functions["session_device_hash"][1])
        self.assertIn("sha256(", hashed)
        # The secret itself is never stored: the only column for it holds the hash.
        self.assertIn("device_hash  text not null check (device_hash ~ '^[0-9a-f]{64}$')", self.sql)
        self.assertNotIn("p_device)", self.sql.split("create table public.session_guests", 1)[1].split(");", 1)[0])

    def test_team_places_are_written_only_by_the_checked_functions(self):
        guard = code(self.functions["guard_session_team"][1])
        self.assertIn("current_user is distinct from pg_catalog.pg_get_userbyid(", guard)
        self.assertIn("new.session_team_id is distinct from old.session_team_id", guard)
        self.assertIn("new.session_team_id := null;", guard)
        writers = {name for name, (_, body) in self.functions.items() if "session_team_id =" in code(body)
                   and re.search(r"set [^;]*session_team_id =", code(body))}
        self.assertEqual(writers, {"session_fill_teams", "session_seat", "session_unseat", "add_session_player",
                                   "move_session_player"})
        self.assertIn("references public.session_teams(game_id, id) on delete set null (session_team_id)", self.sql)

    def test_finishing_uses_the_released_writer_and_one_definition_of_who_is_charged(self):
        finalise, preview = code(self.functions["finalise_session"][1]), code(self.functions["preview_session_charges"][1])
        self.assertIn("from public.session_charge_lines(p_session)", finalise)
        self.assertIn("from public.session_charge_lines(p_session)", preview)
        self.assertIn("perform public.finalise_game_attendance_internal(p_session)", finalise)
        self.assertNotIn("insert into public.charges", self.sql.lower())
        self.assertLess(finalise.index("from public.session_charge_lines(p_session)"),
                        finalise.index("perform public.finalise_game_attendance_internal(p_session)"))
        self.assertLess(finalise.index("game.start_time > now()"),
                        finalise.index("perform public.finalise_game_attendance_internal(p_session)"))
        lines = code(self.functions["session_charge_lines"][1])
        for condition in ("r.status =", "r.participation in", "public.resolve_game_fee(p_session)",
                          "public.resolve_no_show_fee(p_session)"):
            self.assertIn(condition, lines)

    def test_sign_up_reuses_the_released_ownership_rule_window_and_queue(self):
        account = code(self.functions["sign_up_for_session"][1])
        self.assertIn("public.can_register_player(p_player) is not true", account)
        self.assertLess(account.index("public.can_register_player(p_player) is not true"),
                        account.index("public.session_seat(p_session, p_player, p_team)"))
        seat = code(self.functions["session_seat"][1])
        self.assertEqual(seat.count("public.session_sign_up_open(p_session) is not true"), 2)
        self.assertLess(seat.index("while public.promote_from_waitlist(p_session) is not null loop"),
                        seat.index("select count(*) into taken"))
        self.assertIn("clock_timestamp()", seat)
        # The window is the released one: published, not started, opened, not closed.
        window = code(self.functions["session_sign_up_open"][1])
        for condition in ("g.status =", "g.start_time > now()", "g.registration_opens_at is null or g.registration_opens_at <= now()",
                          "g.registration_closes_at is null or g.registration_closes_at > now()"):
            self.assertIn(condition, window)

    def test_replaced_pickup_functions_differ_from_0005_only_as_documented(self):
        expected = {
            "guard_pickup_game_write": (
                ["if (tg_op <> 'INSERT' and old.game_type = 'pickup')",
                 "or (tg_op <> 'DELETE' and new.game_type = 'pickup') then"],
                ["if (tg_op <> 'INSERT' and old.game_type in ('pickup','training','friendly'))",
                 "or (tg_op <> 'DELETE' and new.game_type in ('pickup','training','friendly')) then"]),
            "validate_pickup_game_details": (
                ["if key not in ('capacity','fee_override')",
                 "if not (key = any(required_keys || array['fee_override'])) then"],
                ["-- New in 0006: an optional session type. Absent means pickup, as before.",
                 "-- New in 0006: optional teams, checked by their own parser.",
                 "and (p_details ->> 'game_type') is distinct from 'friendly' then",
                 "and (p_details ->> 'game_type') is distinct from 'pickup'",
                 "and (p_details ->> 'game_type') is distinct from 'training'",
                 "end if;",
                 "if key not in ('capacity','fee_override','teams')",
                 "if not (key = any(required_keys || array['fee_override','game_type','teams'])) then",
                 "if p_details ? 'game_type'",
                 "perform 1 from public.session_team_details(p_details -> 'teams');",
                 "raise exception 'pickup_invalid' using errcode = '22023';",
                 "result.game_type := coalesce(result.game_type, 'pickup');"]),
            "save_pickup_game": (
                ["if not found or previous.game_type <> 'pickup' then",
                 "values(details.team_id,details.venue_id,'pickup',details.title,details.field_label,details.timezone,"],
                ["-- New in 0006: more room moves waiting players in, longest wait first. The",
                 "-- New in 0006: teams. The form sends every team it wants to keep; a team",
                 "-- The type is fixed at creation: an edit may repeat it but not change it.",
                 "-- With teams, the session's limit is the sum of the team limits.",
                 "-- released trigger does this only when somebody cancels.",
                 "-- with signed-up players cannot be removed or made smaller than its players.",
                 "and exists (select 1 from public.game_registrations r",
                 "and not exists (select 1 from public.session_team_details(p_details -> 'teams') d",
                 "and not exists (select 1 from public.session_team_details(p_details -> 'teams') d",
                 "and r.participation in ('player','keeper'))) then",
                 "and r.participation in ('player','keeper');",
                 "delete from public.session_teams t where t.game_id = saved_id",
                 "else",
                 "end if;",
                 "end if;",
                 "end if;",
                 "end if;",
                 "end if;",
                 "end if;",
                 "end if;",
                 "end if;",
                 "end loop;",
                 "from public.game_registrations r",
                 "from public.session_team_details(p_details -> 'teams') d where d.id is null;",
                 "from public.session_team_details(p_details -> 'teams') d where t.id = d.id;",
                 "from public.session_team_details(p_details -> 'teams') d) then",
                 "if exists (select 1 from public.session_team_details(p_details -> 'teams') d",
                 "if exists (select 1 from public.session_teams t",
                 "if final_capacity is null then",
                 "if not found or previous.game_type not in ('pickup','training','friendly') then",
                 "if p_details ? 'game_type' and details.game_type <> previous.game_type then",
                 "if p_details ? 'teams' then",
                 "if p_game_id is not null and previous.status in ('published','reg_closed') then",
                 "if team_total < (select count(*) from public.game_registrations r",
                 "if team_total is not null then",
                 "insert into public.session_teams(game_id, slot, name, capacity)",
                 "null;",
                 "or (select count(d.id) <> count(distinct d.id) or count(*) <> count(distinct lower(d.name))",
                 "or exists (select 1 from public.session_team_details(p_details -> 'teams') d",
                 "perform public.session_fill_teams(saved_id);",
                 "raise exception 'pickup_capacity_conflict' using errcode = '22023';",
                 "raise exception 'pickup_capacity_conflict' using errcode = '22023';",
                 "raise exception 'pickup_invalid' using errcode = '22023';",
                 "raise exception 'pickup_invalid' using errcode = '22023';",
                 "select g.capacity into final_capacity from public.games g where g.id = saved_id;",
                 "select saved_id, d.slot, d.name, d.capacity",
                 "select sum(t.capacity) into team_total from public.session_teams t where t.game_id = saved_id;",
                 "team_total integer; final_capacity integer;",
                 "update public.game_registrations r set status = 'registered'",
                 "update public.games g set capacity = team_total",
                 "update public.session_teams t set slot = d.slot, name = d.name, capacity = d.capacity",
                 "values(details.team_id,details.venue_id,details.game_type,details.title,details.field_label,details.timezone,",
                 "where d.id = t.id)",
                 "where d.id = t.id);",
                 "where d.id is not null and d.capacity < (select count(*)",
                 "where d.id is not null and not exists (select 1 from public.session_teams t",
                 "where g.id = saved_id and g.capacity is distinct from team_total;",
                 "where r.game_id = p_game_id and r.status = 'waitlisted'",
                 "where r.game_id = saved_id and r.status = 'registered' and r.participation in ('player','keeper')) then",
                 "where r.session_team_id = d.id and r.status = 'registered'",
                 "where r.session_team_id = t.id and r.status = 'registered'))",
                 "where t.game_id = saved_id",
                 "where t.id = d.id and t.game_id = saved_id))",
                 "while public.promote_from_waitlist(p_game_id) is not null loop"]),
            "transition_pickup_game": (
                ["'notes',previous.notes,'fee_override',previous.fee_override));",
                 "if not found or previous.game_type <> 'pickup' then"],
                ["'notes',previous.notes,'fee_override',previous.fee_override,'game_type',previous.game_type));",
                 "if not found or previous.game_type not in ('pickup','training','friendly') then"]),
        }
        for name, (removed, added) in expected.items():
            with self.subTest(name=name):
                old = [line.strip() for line in self.pickup[name][1].splitlines()]
                new = [line.strip() for line in self.functions[name][1].splitlines()]
                diff = list(difflib.ndiff(old, new))
                # Which of two identical lines a diff calls "new" is arbitrary; their number is not.
                self.assertEqual(sorted(line[2:] for line in diff if line.startswith("- ")), sorted(removed))
                self.assertEqual(sorted(line[2:] for line in diff if line.startswith("+ ")), sorted(added))
                # The declaration is untouched, apart from two new local variables in save_pickup_game.
                self.assertEqual(
                    " ".join(self.pickup[name][0].replace("create function", "create or replace function").split()),
                    " ".join(self.functions[name][0].split()))

    def test_check_scripts_are_single_rollback_transactions(self):
        for filename, isolation in (("0006_sessions_smoke.sql", "read committed"),
                                    ("0006_sessions_isolation_smoke.sql", "repeatable read")):
            with self.subTest(filename=filename):
                sql = (ROOT / "supabase/tests" / filename).read_text(encoding="utf-8")
                scan = check_sql.scan_sql(sql)
                self.assertEqual(scan.problems, [])
                statements = [part.strip().lower() for _, _, part in check_sql.statements(scan)]
                self.assertEqual(statements[0], "begin isolation level " + isolation)
                self.assertEqual(statements[-1], "rollback")
                self.assertFalse(any(re.match(r"(?:begin|commit|rollback|start\s+transaction)\b", part)
                                     for part in statements[1:-1]))
                self.assertNotIn("SECURITY DEFINER", sql)
                self.assertRegex(sql, r"RAISE NOTICE '0006 sessions [a-z ]*smoke passed; rolling back\.'")
                for _, _, body in scan.bodies:
                    nested = check_sql.scan_sql(body)
                    self.assertEqual(nested.problems, [])
                    findings = []
                    check_sql.check_parens(filename, nested.clean, findings)
                    self.assertEqual(findings, [])

    def test_main_check_script_starts_from_an_empty_project_and_names_its_coverage(self):
        sql = (ROOT / "supabase/tests/0006_sessions_smoke.sql").read_text(encoding="utf-8")
        before_accounts = sql[:sql.index("INSERT INTO auth.users")]
        self.assertIn("zero or one scratch Auth account", before_accounts)
        for table in (check_sql.CORE_TABLES | check_sql.MONEY_TABLES) - {"profiles", "audit_log"}:
            self.assertIn("'" + table + "'", before_accounts)
        for name in WRITERS + ("list_sessions", "session_detail", "list_sessions_to_finish",
                               "preview_session_charges", "attendance_report", "list_managed_sessions"):
            self.assertIn("public." + name + "(", sql)
        for error in ("session_forbidden", "session_invalid", "session_not_found", "session_closed", "session_full",
                      "session_conflict", "session_not_started", "session_changed", "pickup_rpc_required",
                      "pickup_capacity_conflict", "session_team_full", "session_team_forbidden", "session_busy",
                      "profile_roles_forbidden"):
            self.assertIn("'" + error + "'", sql)
        for label in ("signed-out detail has the list and the notes but no roster", "a repeat returns the same sign-up",
                      "a player joins the team they chose", "with no team named, the emptiest team is chosen",
                      "a name is added without an account, into a team",
                      "sending the same name again returns the same sign-up",
                      "when every team is full a name joins the waitlist", "another phone gets none of them",
                      "the longest waiter takes the place in the team that was left",
                      "an organiser moves a player into a full team: it grows by one, and the place left goes to the longest waiter",
                      "an organiser moves a waiting player into a team of a full session: that team grows by one",
                      "an admin adds a name before kick-off: not marked present, and the team grows by one",
                      "a player who is not verified signs up for a game", "the phone takes its own name off the list",
                      "an admin makes another account an admin",
                      "a parent puts a child on the waitlist of a full session",
                      "a child with a login cannot sign up alone", "signing up again joins the back of the queue",
                      "raising the limit promotes in order", "removing the limit seats everyone waiting",
                      "late cancellation", "a captain marks two players present",
                      "a guest is added to a full session and the limit rises by one",
                      "finishing twice changes nothing", "a session with no fee charges nobody, and its unmarked player played",
                      "finishing a session with no fee records the attendance: the unmarked player is present",
                      "once a session has started an unmarked player counts as having played; before kick-off nobody has",
                      "an unmarked player is previewed as having played",
                      "a cancelled session people had signed up for stays on the list, so that they see it is off",
                      "a cancelled session keeps its sign-ups", "a newcomer waits behind the queue",
                      "a no-show fee is written", "the fee list changed and the written charges did not",
                      "one charge per player who played, on the right account; the unmarked player is recorded as present "
                      "with no organiser''s stamp; the session is locked"):
            self.assertIn(label, sql)

    def test_isolation_script_tries_every_writer(self):
        sql = (ROOT / "supabase/tests/0006_sessions_isolation_smoke.sql").read_text(encoding="utf-8")
        for name in WRITERS:
            self.assertIn("public." + name + "(", sql)
        self.assertIn("billing_requires_read_committed", sql)


if __name__ == "__main__":
    unittest.main()
