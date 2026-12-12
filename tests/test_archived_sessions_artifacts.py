"""Offline contracts for migration 0017 (a deleted session is archived, not removed).

These tests read text. They do not run PostgreSQL: what the functions do is proved by
supabase/tests/0017_archived_sessions_smoke.sql and scripts/run_db_tests.py against a throwaway
database in CI.
"""

import hashlib
from pathlib import Path
import re
import unittest

from scripts import build_migrations, check_sql


ROOT = Path(__file__).resolve().parents[1]
NAME = "0017_archived_sessions.sql"
COLUMN = "alter table public.games add column archived_at timestamptz;"
POLICY = ("alter policy games_public_read on public.games\n"
          "  using (status <> 'draft' and archived_at is null);")
STATE = ("  if previous.status <> 'cancelled'\n"
         "     or previous.archived_at is not null\n"
         "     or previous.updated_at is distinct from p_expected_updated_at\n"
         "     or previous.attendance_locked_at is not null\n"
         "     or exists (select 1 from public.charges c where c.game_id = p_game_id) then\n"
         "    raise exception 'pickup_conflict' using errcode = 'P0001';\n"
         "  end if;\n")
ARCHIVE = ("  update public.games g set archived_at = statement_timestamp()\n"
           "   where g.id = p_game_id and g.status = 'cancelled' and g.archived_at is null\n"
           "     and g.updated_at = p_expected_updated_at\n"
           "  returning g.* into archived;\n"
           "  if archived.id is null then raise exception 'pickup_conflict' using errcode = 'P0001'; end if;\n")
AUDIT = ("  insert into public.audit_log (actor_id, action, table_name, row_id, before, after)\n"
         "  values (auth.uid(), 'update', 'games', previous.id::text, to_jsonb(previous), to_jsonb(archived));\n")

# Each function 0017 replaces: the migration that released the body it replaces, and the one
# change, as (released text, text now). Everything else in the function must be word for word
# what was released.
REPLACED = {
    "session_game": ("0006_sessions.sql", [(
        "  if not found or game.game_type not in ('pickup','training','friendly') or game.status = 'draft' then\n",
        "  if not found or game.game_type not in ('pickup','training','friendly') or game.status = 'draft'\n"
        "     or game.archived_at is not null then\n")]),
    "list_sessions": ("0006_sessions.sql", [(
        "             and g.start_time > now()\n",
        "             and g.start_time > now()\n"
        "             and g.archived_at is null\n")]),
    "list_pickup_games": ("0005_pickup_games.sql", [(
        "    from public.games g where g.game_type = 'pickup' and public.can_manage_pickup_team(g.team_id)\n",
        "    from public.games g where g.game_type = 'pickup' and g.archived_at is null\n"
        "      and public.can_manage_pickup_team(g.team_id)\n")]),
    "list_managed_sessions": ("0012_opponent_address.sql", [(
        "    where g.game_type in ('pickup','training','friendly') and public.can_manage_pickup_team(g.team_id)\n",
        "    where g.game_type in ('pickup','training','friendly') and g.archived_at is null\n"
        "      and public.can_manage_pickup_team(g.team_id)\n")]),
    "delete_cancelled_session": ("0016_delete_cancelled.sql", [
        ("declare previous public.games; affected integer;\n", "declare previous public.games; archived public.games;\n"),
        ("  if previous.status <> 'cancelled'\n"
         "     or previous.updated_at is distinct from p_expected_updated_at\n",
         "  if previous.status <> 'cancelled'\n"
         "     or previous.archived_at is not null\n"
         "     or previous.updated_at is distinct from p_expected_updated_at\n"),
        ("  insert into public.audit_log (actor_id, action, table_name, row_id, before, after)\n"
         "  values (auth.uid(), 'delete', 'games', previous.id::text, to_jsonb(previous), null);\n"
         "  delete from public.game_registrations r where r.game_id = p_game_id;\n"
         "  delete from public.session_teams t where t.game_id = p_game_id;\n"
         "  delete from public.games g\n"
         "   where g.id = p_game_id and g.status = 'cancelled' and g.updated_at = p_expected_updated_at;\n"
         "  get diagnostics affected = row_count;\n"
         "  if affected <> 1 then raise exception 'pickup_conflict' using errcode = 'P0001'; end if;\n",
         ARCHIVE + AUDIT)]),
}


def function_parts(sql, name):
    """One function in a migration, the last of that name: its declaration on one line, with
    "create or replace" read as "create", and its body as written."""
    scan = check_sql.scan_sql(sql)
    found = None
    for start, end, statement in check_sql.statements(scan):
        function = check_sql.matches(check_sql.FUNCTION, statement)
        if function and function[1] == name:
            position, body = next((position, body) for position, _, body in scan.bodies if start <= position < end)
            declaration = re.sub(r"\s+", " ", scan.comments_removed[start:position]).strip()
            found = (re.sub(r"^create or replace function\b", "create function", declaration, flags=re.I), body)
    if found is None:
        raise AssertionError(f"no {name}() in the migration")
    return found


class ArchivedSessionsArtifactTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.all = {path.name: path.read_text(encoding="utf-8")
                   for path in (ROOT / "supabase/migrations").glob("*.sql")}
        cls.sql = cls.all[NAME]
        cls.delete = function_parts(cls.sql, "delete_cancelled_session")[1]

    def problems(self, old, new, count=1):
        """Structural findings for 0017 after one textual change to it."""
        self.assertIn(old, self.sql, "the text this test changes is no longer in the migration")
        changed = dict(self.all)
        changed[NAME] = self.sql.replace(old, new, count)
        return [problem for problem in check_sql.check_migrations(changed) if problem.startswith(NAME)]

    def test_earlier_migrations_are_byte_identical(self):
        earlier = {
            "0001_core.sql": "140466986aa886b33767c951fbe5f265884d4bde6e44484e94a77599badb2668",
            "0003_rls.sql": "f20c2464f946f6c7209142120a8618330a65d3dc4ba4efc0af622088c3b9946b",
            "0005_pickup_games.sql": "cf5cc65ef493368ace8e452644f454dead6b832db9305c67f2cc450c30ee79c8",
            "0006_sessions.sql": "e6ccbfd17d70ee431af65bbc55a00c5bec47f337c4aa140645bfc8547ee80db2",
            "0012_opponent_address.sql": "d88b97d2fbd38e776597336fc1213ef5ebb12e17fed597f400d999f889fe2b42",
            "0016_delete_cancelled.sql": "491f02331218fccb74bea03e1d1b3a5cec79d30234a5467f2c29443d5ab2d61d",
        }
        for name, digest in earlier.items():
            with self.subTest(name=name):
                self.assertEqual(hashlib.sha256((ROOT / "supabase/migrations" / name).read_bytes()).hexdigest(), digest)

    def test_generator_and_linter_agree_on_twenty_three_migrations(self):
        generated = build_migrations.build()
        self.assertEqual(tuple(generated), check_sql.LANDED_TARGETS)
        self.assertEqual(len(generated), 23)
        self.assertEqual(generated[NAME], self.sql)
        self.assertEqual(build_migrations.PLAN[NAME][1], [24])
        self.assertEqual(check_sql.check_migrations(generated), [])

    def test_the_migration_holds_one_column_the_public_read_and_five_replaced_functions(self):
        scan = check_sql.scan_sql(self.sql)
        statements = [re.sub(r"\s+", " ", statement.strip()) for _, _, statement in check_sql.statements(scan)]
        self.assertEqual([re.split(r"[(]| returns ", statement)[0].strip().lower() for statement in statements],
                         ["begin", "alter table public.games add column archived_at timestamptz",
                          "alter policy games_public_read on public.games using",
                          "create or replace function public.session_game",
                          "create or replace function public.list_pickup_games",
                          "create or replace function public.list_sessions",
                          "create or replace function public.list_managed_sessions",
                          "create or replace function public.delete_cancelled_session", "commit"])
        self.assertEqual(self.sql.count(COLUMN), 1)
        self.assertEqual(self.sql.count(POLICY), 1)
        self.assertEqual(check_sql.ARCHIVE_CONTRACT["calls"], set())
        self.assertEqual(set(check_sql.ARCHIVE_CONTRACT["replaced"]),
                         {"session_game(uuid)", "list_pickup_games(integer)", "list_sessions(integer,text)",
                          "list_managed_sessions(integer)", "delete_cancelled_session(uuid,timestamptz)"})
        # No privilege is given or taken, nothing is created beside the column, and nothing is removed.
        code = scan.comments_removed.lower()
        for word in ("grant ", "revoke ", "create table", "create policy", "drop ", "create trigger", "create index", "create function",
                     "security invoker", "delete from", "truncate", " to anon", " to public"):
            self.assertNotIn(word, code, word)

    def test_each_replaced_function_is_the_released_one_with_its_one_change(self):
        for name, (released_in, changes) in REPLACED.items():
            with self.subTest(function=name):
                declaration, body = function_parts(self.all[released_in], name)
                expected = body
                for old, new in changes:
                    self.assertEqual(expected.count(old), 1, f"{name}: the released text to change is not there once: {old[:60]}")
                    expected = expected.replace(old, new)
                now_declaration, now_body = function_parts(self.sql, name)
                self.assertEqual(now_body, expected)
                # The same arguments, the same answer, the same security mode and search path.
                self.assertEqual(now_declaration, declaration)

    def test_deleting_archives_one_session_after_checking_it_and_removes_nothing(self):
        for piece in (STATE, ARCHIVE, AUDIT):
            self.assertEqual(self.delete.count(piece), 1, piece[:60])
        places = [self.delete.index(piece) for piece in (STATE, ARCHIVE, AUDIT)]
        self.assertEqual(places, sorted(places))
        self.assertEqual(re.findall(r"\bupdate\s+public\.(\w+) (\w) set (\w+) =", self.delete), [("games", "g", "archived_at")])
        self.assertEqual(re.findall(r"\binsert\s+into\s+public\.(\w+)", self.delete), ["audit_log"])
        self.assertNotRegex(self.delete, r"\bdelete\s+from\b|\btruncate\b")
        for table in ("public.players", "public.session_guests", "public.payments", "public.game_registrations", "public.session_teams", "auth.users"):
            self.assertNotIn(table, self.delete, table)
        self.assertTrue(self.delete.rstrip().endswith("return p_game_id;\nend"))

    def test_the_linter_refuses_a_delete_that_removes_or_archives_too_much(self):
        cases = {
            "the session removed after all": (AUDIT, AUDIT + "  delete from public.games g where g.id = p_game_id;\n"),
            "its sign-ups removed": (AUDIT, AUDIT + "  delete from public.game_registrations r where r.game_id = p_game_id;\n"),
            "any session, not only a cancelled one": ("  if previous.status <> 'cancelled'\n     or previous.archived_at is not null\n", "  if previous.archived_at is not null\n"),
            "a session that is archived already": ("     or previous.archived_at is not null\n     or previous.updated_at", "     or previous.updated_at"),
            "whatever the caller last saw": ("     or previous.updated_at is distinct from p_expected_updated_at\n", ""),
            "a session with a charge": ("     or exists (select 1 from public.charges c where c.game_id = p_game_id) then\n", "     or false then\n"),
            "a session whose attendance was locked": ("     or previous.attendance_locked_at is not null\n", ""),
            "any type of game": ("  if not found or previous.game_type not in ('pickup','training','friendly') then\n    raise exception 'pickup_conflict'",
                                 "  if not found then\n    raise exception 'pickup_conflict'"),
            "anyone signed in": (
                "  if auth.uid() is null or not (public.is_admin() or exists (\n"
                "      select 1 from public.teams t where public.can_manage_pickup_team(t.id))) then\n"
                "    raise exception 'pickup_forbidden' using errcode = '42501';\n  end if;\n"
                "  if p_game_id is null", "  if auth.uid() is null then\n    raise exception 'pickup_forbidden' using errcode = '42501';\n  end if;\n  if p_game_id is null"),
            "another team's organiser": (
                "  if public.can_manage_pickup_team(previous.team_id) is not true then\n"
                "    raise exception 'pickup_forbidden' using errcode = '42501';\n  end if;\n", ""),
            "without the billing lock": ("  perform public.lock_billing();\n  if not exists (select 1 from public.profiles p where p.id = auth.uid()) then\n    raise exception 'pickup_forbidden'",
                                         "  if not exists (select 1 from public.profiles p where p.id = auth.uid()) then\n    raise exception 'pickup_forbidden'"),
            "without locking the session": ("select g.* into previous from public.games g where g.id = p_game_id for update;",
                                            "select g.* into previous from public.games g where g.id = p_game_id;"),
            "every cancelled session": ("   where g.id = p_game_id and g.status = 'cancelled' and g.archived_at is null\n", "   where g.status = 'cancelled' and g.archived_at is null\n"),
            "the session whatever it has become": ("   where g.id = p_game_id and g.status = 'cancelled' and g.archived_at is null\n     and g.updated_at = p_expected_updated_at\n",
                                                   "   where g.id = p_game_id\n"),
            "its state changed as well": ("  update public.games g set archived_at = statement_timestamp()\n",
                                          "  update public.games g set archived_at = statement_timestamp(), status = 'draft'\n"),
            "no record of who archived it": (AUDIT, ""),
            "a record that keeps nothing of the session": (AUDIT, AUDIT.replace("to_jsonb(previous), to_jsonb(archived)", "null, null")),
            "silence when it archived nothing": ("  if archived.id is null then raise exception 'pickup_conflict' using errcode = 'P0001'; end if;\n", ""),
            "the record before the state is checked": (STATE + ARCHIVE + AUDIT, AUDIT + STATE + ARCHIVE),
            "a delete that runs as its caller": (
                "create or replace function public.delete_cancelled_session(p_game_id uuid, p_expected_updated_at timestamptz)\nreturns uuid\nlanguage plpgsql security definer",
                "create or replace function public.delete_cancelled_session(p_game_id uuid, p_expected_updated_at timestamptz)\nreturns uuid\nlanguage plpgsql security invoker"),
        }
        for label, (old, new) in cases.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems(old, new), [], label)

    def test_the_linter_refuses_an_archived_session_that_is_still_shown(self):
        cases = {
            "its page": ("  if not found or game.game_type not in ('pickup','training','friendly') or game.status = 'draft'\n     or game.archived_at is not null then\n",
                         "  if not found or game.game_type not in ('pickup','training','friendly') or game.status = 'draft' then\n"),
            "on the list of sessions": ("             and g.start_time > now()\n             and g.archived_at is null\n", "             and g.start_time > now()\n"),
            "on Manage sessions": ("    where g.game_type in ('pickup','training','friendly') and g.archived_at is null\n      and public.can_manage_pickup_team(g.team_id)\n",
                                   "    where g.game_type in ('pickup','training','friendly') and public.can_manage_pickup_team(g.team_id)\n"),
            "on the old list of pickup games": ("    from public.games g where g.game_type = 'pickup' and g.archived_at is null\n      and public.can_manage_pickup_team(g.team_id)\n",
                                                "    from public.games g where g.game_type = 'pickup' and public.can_manage_pickup_team(g.team_id)\n"),
            "only archived ones on the list": ("             and g.archived_at is null\n", "             and g.archived_at is not null\n"),
            "to anyone who reads the table": (POLICY, "alter policy games_public_read on public.games\n  using (status <> 'draft');"),
            "the public read left as it was": (POLICY + "\n", ""),
            "drafts opened to everyone": (POLICY, "alter policy games_public_read on public.games\n  using (archived_at is null);"),
        }
        for label, (old, new) in cases.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems(old, new), [], label)

    def test_the_linter_refuses_anything_beside_the_contract(self):
        for label, (old, new) in {
            "a second column": (COLUMN, COLUMN + "\nalter table public.games add column archived_by uuid;"),
            "a column that must be filled": (COLUMN, "alter table public.games add column archived_at timestamptz not null default now();"),
            "no column": (COLUMN + "\n", ""),
            "a new function": ("\nCOMMIT;", "\ncreate function public.extra() returns void language sql security definer set search_path = '' as $$ select $$;\nCOMMIT;"),
            "another released function replaced": ("\nCOMMIT;",
                "\ncreate or replace function public.session_sign_up_open(p_session uuid) returns boolean\n"
                "language sql stable security definer set search_path = '' as $$ select true $$;\nCOMMIT;"),
            "the new column opened to visitors": ("\nCOMMIT;", "\ngrant select (archived_at) on table public.games to anon;\nCOMMIT;"),
            "the page's lookup opened to clients": ("\nCOMMIT;", "\ngrant execute on function public.session_game(uuid) to authenticated;\nCOMMIT;"),
            "sessions archived while installing": ("\nCOMMIT;", "\nupdate public.games set archived_at = now() where status = 'cancelled';\nCOMMIT;"),
            "rows deleted while installing": ("\nCOMMIT;", "\ndelete from public.games where status = 'cancelled';\nCOMMIT;"),
            "a delete policy on the table": ("\nCOMMIT;", "\ncreate policy games_delete on public.games for delete to authenticated using (true);\nCOMMIT;"),
            "a list that writes": ("             and g.archived_at is null\n",
                                   "             and g.archived_at is null\n             and (select true from (update public.games set archived_at = null returning 1) u)\n"),
        }.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems(old, new), [], label)

    def test_the_check_script_proves_the_behaviour_and_rolls_back(self):
        script = (ROOT / "supabase/tests/0017_archived_sessions_smoke.sql").read_text(encoding="utf-8")
        self.assertTrue(script.rstrip().endswith("ROLLBACK;"))
        # The only COMMIT in it belongs to a temporary table that goes when the transaction ends.
        self.assertEqual(re.findall(r"(?i)\S+ \bcommit\b \S+", check_sql.scan_sql(script).comments_removed), ["ON COMMIT DROP;"])
        self.assertIn("rolling back", script)
        for word in ("delete_cancelled_session", "transition_pickup_game", "sign_up_for_session", "sign_up_by_name", "cancel_session_sign_up",
                     "list_managed_sessions", "list_pickup_games", "list_sessions", "session_detail", "SET LOCAL ROLE anon",
                     "pickup_forbidden", "pickup_invalid", "pickup_conflict", "session_not_found",
                     "the replaced functions kept their privileges",
                     "a visitor has no right to the new column",
                     "nothing was archived by a refused call",
                     "before it is deleted, a cancelled session is on the list of who has a place on it",
                     "a session with a charge is not archived",
                     "the session is kept with its sign-ups and its teams, and it is archived",
                     "Manage sessions lists the five that are left for this team",
                     "the old list of pickup games no longer has it",
                     "its organiser still reads the row itself",
                     "who had a place no longer finds it on the list; a session that is only cancelled is still there",
                     "a member who reads the table itself no longer finds it",
                     "a visitor who reads the table itself finds what is public and not archived",
                     "an admin''s Manage sessions lists the six that are left",
                     "no sign-up and no team was removed",
                     "no player, no name and no account was touched",
                     "the audit log holds who archived the session, and the session before and after",
                     "the audit log has no deletion",
                     "the seven sessions are all there: four archived, three not",
                     "the table''s owner can bring one back"):
            self.assertIn(word, script)
        # Every name and address in it is invented.
        self.assertNotRegex(script, r"@(?!example\.invalid)[a-z0-9.-]+\.[a-z]{2,}")
        self.assertNotIn("https://", script)

    def test_the_guides_and_the_index_name_the_migration(self):
        guide = (ROOT / "supabase/0017-archived-sessions.md").read_text(encoding="utf-8")
        index = (ROOT / "supabase/README.md").read_text(encoding="utf-8")
        before = (ROOT / "supabase/0016-delete-cancelled.md").read_text(encoding="utf-8")
        self.assertIn("0017_archived_sessions.sql", guide)
        self.assertIn("0017_archived_sessions_smoke.sql", guide)
        self.assertEqual(len(re.findall(r"```sql\n", guide)), 2, "the guide gives a preflight and a check, and no other SQL")
        self.assertIn("(migrations/0017_archived_sessions.sql)", index)
        self.assertIn("0017-archived-sessions.md", index)
        self.assertTrue(re.search(r"\*\*0001 through 0023\*\*", index))
        # The guide of 0016 says that what it describes was replaced.
        self.assertIn("(0017-archived-sessions.md)", before)
        self.assertEqual(len(re.findall(r"```sql\n", before)), 2)


if __name__ == "__main__":
    unittest.main()
