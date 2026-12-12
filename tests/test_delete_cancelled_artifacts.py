"""Offline contracts for migration 0016 (a cancelled session can be deleted).

These tests read text. They do not run PostgreSQL: what the function does is proved by
supabase/tests/0016_delete_cancelled_smoke.sql and scripts/run_db_tests.py against a throwaway
database in CI.
"""

import hashlib
from pathlib import Path
import re
import unittest

from scripts import build_migrations, check_sql


ROOT = Path(__file__).resolve().parents[1]
NAME = "0016_delete_cancelled.sql"
SESSIONS = "0006_sessions.sql"   # where the released cancelling (transition_pickup_game) was last replaced
SIGNATURE = "delete_cancelled_session(uuid,timestamptz)"
STATE = ("  if previous.status <> 'cancelled'\n"
         "     or previous.updated_at is distinct from p_expected_updated_at\n"
         "     or previous.attendance_locked_at is not null\n"
         "     or exists (select 1 from public.charges c where c.game_id = p_game_id) then\n"
         "    raise exception 'pickup_conflict' using errcode = 'P0001';\n"
         "  end if;\n")
AUDIT = ("  insert into public.audit_log (actor_id, action, table_name, row_id, before, after)\n"
         "  values (auth.uid(), 'delete', 'games', previous.id::text, to_jsonb(previous), null);\n")
SIGN_UPS = "  delete from public.game_registrations r where r.game_id = p_game_id;\n"
TEAMS = "  delete from public.session_teams t where t.game_id = p_game_id;\n"
SESSION = ("  delete from public.games g\n"
           "   where g.id = p_game_id and g.status = 'cancelled' and g.updated_at = p_expected_updated_at;\n")


def function_body(sql, name):
    """The body of one function in a migration, as written; the last one of that name."""
    scan = check_sql.scan_sql(sql)
    found = None
    for start, end, statement in check_sql.statements(scan):
        function = check_sql.matches(check_sql.FUNCTION, statement)
        if function and function[1] == name:
            found = next(body for position, _, body in scan.bodies if start <= position < end)
    if found is None:
        raise AssertionError(f"no {name}() in the migration")
    return found


class DeleteCancelledArtifactTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.all = {path.name: path.read_text(encoding="utf-8")
                   for path in (ROOT / "supabase/migrations").glob("*.sql")}
        cls.sql = cls.all[NAME]
        cls.body = function_body(cls.sql, "delete_cancelled_session")

    def problems(self, old, new, count=1):
        """Structural findings for 0016 after one textual change to it."""
        self.assertIn(old, self.sql, "the text this test changes is no longer in the migration")
        changed = dict(self.all)
        changed[NAME] = self.sql.replace(old, new, count)
        return [problem for problem in check_sql.check_migrations(changed) if problem.startswith(NAME)]

    def test_earlier_migrations_are_byte_identical(self):
        earlier = {
            "0001_core.sql": "140466986aa886b33767c951fbe5f265884d4bde6e44484e94a77599badb2668",
            "0005_pickup_games.sql": "cf5cc65ef493368ace8e452644f454dead6b832db9305c67f2cc450c30ee79c8",
            "0006_sessions.sql": "e6ccbfd17d70ee431af65bbc55a00c5bec47f337c4aa140645bfc8547ee80db2",
            "0015_league_template.sql": "d6936f1d73a58df4a7190a812b8a01ecc97fba7dcbf7963b23435b730df9076d",
        }
        for name, digest in earlier.items():
            with self.subTest(name=name):
                self.assertEqual(hashlib.sha256((ROOT / "supabase/migrations" / name).read_bytes()).hexdigest(), digest)

    def test_generator_and_linter_agree_on_twenty_three_migrations(self):
        generated = build_migrations.build()
        self.assertEqual(tuple(generated), check_sql.LANDED_TARGETS)
        self.assertEqual(len(generated), 23)
        self.assertEqual(generated[NAME], self.sql)
        self.assertEqual(build_migrations.PLAN[NAME][1], [23])
        self.assertEqual(check_sql.check_migrations(generated), [])

    def test_the_migration_holds_one_new_function_its_privileges_and_nothing_else(self):
        scan = check_sql.scan_sql(self.sql)
        statements = [re.sub(r"\s+", " ", statement.strip()) for _, _, statement in check_sql.statements(scan)]
        self.assertEqual([statement.split("(")[0].strip().lower() for statement in statements],
                         ["begin", "create function public.delete_cancelled_session",
                          "revoke all on function public.delete_cancelled_session",
                          "grant execute on function public.delete_cancelled_session", "commit"])
        self.assertEqual(statements[2], "revoke all on function public.delete_cancelled_session(uuid, timestamptz) from public, anon, authenticated")
        self.assertEqual(statements[3], "grant execute on function public.delete_cancelled_session(uuid, timestamptz) to authenticated")
        self.assertEqual(check_sql.DELETE_CONTRACT["calls"], {SIGNATURE})
        self.assertEqual(check_sql.DELETE_CONTRACT["replaced"], {})
        outside = scan.comments_removed.lower().replace(self.body.lower(), "")
        for word in ("create table", "alter table", "create policy", "create trigger", "create index", "create or replace", "drop ",
                     "security invoker", "insert into", "delete from", "update public.", " to anon", " to public"):
            self.assertNotIn(word, outside, word)

    def test_who_may_delete_is_who_may_cancel_word_for_word(self):
        cancel = function_body(self.all[SESSIONS], "transition_pickup_game")
        for same in (
            "  if auth.uid() is null or not (public.is_admin() or exists (\n"
            "      select 1 from public.teams t where public.can_manage_pickup_team(t.id))) then\n"
            "    raise exception 'pickup_forbidden' using errcode = '42501';\n  end if;\n",
            "  perform public.lock_billing();\n"
            "  if not exists (select 1 from public.profiles p where p.id = auth.uid()) then\n"
            "    raise exception 'pickup_forbidden' using errcode = '42501';\n  end if;\n"
            "  select g.* into previous from public.games g where g.id = p_game_id for update;\n"
            "  if not found or previous.game_type not in ('pickup','training','friendly') then\n"
            "    raise exception 'pickup_conflict' using errcode = 'P0001';\n  end if;\n"
            "  if public.can_manage_pickup_team(previous.team_id) is not true then\n"
            "    raise exception 'pickup_forbidden' using errcode = '42501';\n  end if;\n",
        ):
            self.assertEqual(cancel.count(same), 1, same[:60])
            self.assertEqual(self.body.count(same), 1, same[:60])

    def test_only_a_cancelled_session_is_deleted_and_only_its_own_rows(self):
        for piece in (STATE, AUDIT, SIGN_UPS, TEAMS, SESSION):
            self.assertEqual(self.body.count(piece), 1, piece[:60])
        # The state is checked first; then the record, the sign-ups, the teams and the session, in that order.
        places = [self.body.index(piece) for piece in (STATE, AUDIT, SIGN_UPS, TEAMS, SESSION)]
        self.assertEqual(places, sorted(places))
        # Three deletes, each bound to the one session; one insert, into the audit log; no update.
        self.assertEqual(re.findall(r"delete from public\.(\w+) (\w)\s+where \2\.(\w+) = p_game_id", self.body),
                         [("game_registrations", "r", "game_id"), ("session_teams", "t", "game_id"), ("games", "g", "id")])
        self.assertEqual(len(re.findall(r"\bdelete\s+from\b", self.body)), 3)
        self.assertEqual(re.findall(r"\binsert\s+into\s+public\.(\w+)", self.body), ["audit_log"])
        self.assertNotRegex(self.body, r"\bupdate\s+public\.|\btruncate\b")
        # Nothing in it names a player, an account's profile row to change, a name's phone or a payment.
        for table in ("public.players", "public.session_guests", "public.payments", "auth.users"):
            self.assertNotIn(table, self.body, table)
        self.assertIn("  if affected <> 1 then raise exception 'pickup_conflict' using errcode = 'P0001'; end if;\n  return p_game_id;\n", self.body)

    def test_the_linter_refuses_a_delete_that_goes_too_far_or_opens_up(self):
        cases = {
            "any session, not only a cancelled one": ("  if previous.status <> 'cancelled'\n     or previous.updated_at", "  if previous.updated_at"),
            "a published session too": ("  if previous.status <> 'cancelled'\n", "  if previous.status not in ('cancelled','published')\n"),
            "whatever the caller last saw": ("     or previous.updated_at is distinct from p_expected_updated_at\n", ""),
            "a session with a charge": ("     or exists (select 1 from public.charges c where c.game_id = p_game_id) then\n", "     or false then\n"),
            "a session whose attendance was locked": ("     or previous.attendance_locked_at is not null\n", ""),
            "any type of game": ("  if not found or previous.game_type not in ('pickup','training','friendly') then\n", "  if not found then\n"),
            "anyone signed in": (
                "  if auth.uid() is null or not (public.is_admin() or exists (\n"
                "      select 1 from public.teams t where public.can_manage_pickup_team(t.id))) then\n", "  if auth.uid() is null then\n"),
            "another team's organiser": (
                "  if public.can_manage_pickup_team(previous.team_id) is not true then\n"
                "    raise exception 'pickup_forbidden' using errcode = '42501';\n  end if;\n", ""),
            "without the billing lock": ("  perform public.lock_billing();\n", ""),
            "without locking the session": ("where g.id = p_game_id for update;", "where g.id = p_game_id;"),
            "every session's sign-ups": (SIGN_UPS, "  delete from public.game_registrations r;\n"),
            "every session's teams": (TEAMS, "  delete from public.session_teams t;\n"),
            "every cancelled session": (SESSION, "  delete from public.games g\n   where g.status = 'cancelled';\n"),
            "the session whatever it has become": (SESSION, "  delete from public.games g\n   where g.id = p_game_id;\n"),
            "no record of the deletion": (AUDIT, ""),
            "the players of its list too": (SIGN_UPS, SIGN_UPS + "  delete from public.players pl where pl.account_id is null;\n"),
            "the session before its sign-ups": (SIGN_UPS + TEAMS + SESSION, SESSION + SIGN_UPS + TEAMS),
            "the deletes before the state is checked": (STATE + AUDIT + SIGN_UPS, SIGN_UPS + STATE + AUDIT),
            "a delete that runs as its caller": ("returns uuid\nlanguage plpgsql security definer set search_path = '' as $$",
                                                 "returns uuid\nlanguage plpgsql security invoker set search_path = '' as $$"),
            "a delete with a search path": ("returns uuid\nlanguage plpgsql security definer set search_path = '' as $$",
                                           "returns uuid\nlanguage plpgsql security definer set search_path = public as $$"),
            "a delete that says nothing when it deleted nothing": (
                "  if affected <> 1 then raise exception 'pickup_conflict' using errcode = 'P0001'; end if;\n", ""),
        }
        for label, (old, new) in cases.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems(old, new), [], label)

    def test_the_linter_refuses_anything_beside_the_contract(self):
        grant = "grant execute on function public.delete_cancelled_session(uuid, timestamptz) to authenticated;"
        for label, (old, new) in {
            "a second function": ("\nCOMMIT;", "\ncreate function public.extra() returns void language sql security definer set search_path = '' as $$ select $$;\nCOMMIT;"),
            "a released function replaced": ("\nCOMMIT;",
                "\ncreate or replace function public.session_sign_up_open(p_session uuid) returns boolean\n"
                "language sql stable security definer set search_path = '' as $$ select true $$;\nCOMMIT;"),
            "a delete policy on the table": ("\nCOMMIT;", "\ncreate policy games_delete on public.games for delete to authenticated using (true);\nCOMMIT;"),
            "a column": ("\nCOMMIT;", "\nalter table public.games add column deleted_at timestamptz;\nCOMMIT;"),
            "open to visitors": (grant, grant.replace("to authenticated", "to authenticated, anon")),
            "open to everyone": (grant, grant.replace("to authenticated", "to public")),
            "not revoked first": ("revoke all on function public.delete_cancelled_session(uuid, timestamptz) from public, anon, authenticated;\n", ""),
            "no grant at all": (grant, ""),
            "rows deleted while installing": ("\nCOMMIT;", "\ndelete from public.games where status = 'cancelled';\nCOMMIT;"),
        }.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems(old, new), [], label)

    def test_the_check_script_proves_the_behaviour_and_rolls_back(self):
        script = (ROOT / "supabase/tests/0016_delete_cancelled_smoke.sql").read_text(encoding="utf-8")
        self.assertTrue(script.rstrip().endswith("ROLLBACK;"))
        # The only COMMIT in it belongs to a temporary table that goes when the transaction ends.
        self.assertEqual(re.findall(r"(?i)\S+ \bcommit\b \S+", check_sql.scan_sql(script).comments_removed), ["ON COMMIT DROP;"])
        self.assertIn("rolling back", script)
        for word in ("delete_cancelled_session", "transition_pickup_game", "sign_up_for_session", "sign_up_by_name", "list_managed_sessions",
                     "session_detail", "SET LOCAL ROLE anon", "pickup_forbidden", "pickup_invalid", "pickup_conflict", "session_not_found",
                     "signed-in accounts only",
                     "nothing was deleted by a refused call",
                     "cancelling keeps the list and the teams",
                     "a version from before the cancellation deletes nothing",
                     "a session with a charge stays, with its list",
                     "the organiser deletes the cancelled session",
                     "its sign-ups and its teams are gone",
                     "every other session holds what it held",
                     "no player, no name and no account was deleted",
                     "the audit log holds the deleted session and who deleted it",
                     "another team''s organiser deletes their own",
                     "an admin deletes a draft that was called off",
                     "four deletions, four audit entries"):
            self.assertIn(word, script)
        # Every name and address in it is invented.
        self.assertNotRegex(script, r"@(?!example\.invalid)[a-z0-9.-]+\.[a-z]{2,}")
        self.assertNotIn("https://", script)

    def test_the_guide_and_the_index_name_the_migration(self):
        guide = (ROOT / "supabase/0016-delete-cancelled.md").read_text(encoding="utf-8")
        index = (ROOT / "supabase/README.md").read_text(encoding="utf-8")
        self.assertIn("0016_delete_cancelled.sql", guide)
        self.assertIn("0016_delete_cancelled_smoke.sql", guide)
        self.assertEqual(len(re.findall(r"```sql\n", guide)), 2, "the guide gives a preflight and a check, and no other SQL")
        self.assertIn("(migrations/0016_delete_cancelled.sql)", index)
        self.assertIn("0016-delete-cancelled.md", index)
        self.assertTrue(re.search(r"\*\*0001 through 0023\*\*", index))


if __name__ == "__main__":
    unittest.main()
