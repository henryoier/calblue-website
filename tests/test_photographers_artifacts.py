"""Offline contracts for migration 0018 (the photographer role).

These tests read text. They do not run PostgreSQL: what the functions do is proved by
supabase/tests/0018_photographers_smoke.sql and scripts/run_db_tests.py against a throwaway
database in CI.
"""

import hashlib
from pathlib import Path
import re
import unittest

from scripts import build_migrations, check_sql


ROOT = Path(__file__).resolve().parents[1]
NAME = "0018_photographers.sql"
DROP = "alter table public.profiles drop constraint profiles_roles_check;"
ROLES = ("alter table public.profiles add constraint profiles_roles_check\n"
         "  check (roles <@ array['player','coach','referee','treasurer','admin','developer','photographer']);")
ADMIN = ("  if auth.uid() is null or public.is_admin() is not true\n"
         "     or not exists (select 1 from public.profiles p where p.id = auth.uid()) then\n"
         "    raise exception 'photographer_forbidden' using errcode = '42501';\n"
         "  end if;\n")
SIGNED_IN = "  if auth.uid() is null then\n    raise exception 'photographer_forbidden' using errcode = '42501';\n  end if;\n"
GIVE = "      update public.profiles p set roles = array_append(p.roles, 'photographer') where p.id = p_account;\n"
TAKE = "      update public.profiles p set roles = array_remove(p.roles, 'photographer') where p.id = p_account;\n"
CALLS = ("photographer_status()", "request_photographer(text)", "list_photographers()", "set_photographer(uuid, boolean)",
         "decline_photographer_request(uuid)")
HELPERS = ("is_photographer()", "photographer_person(uuid)")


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


class PhotographersArtifactTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.all = {path.name: path.read_text(encoding="utf-8")
                   for path in (ROOT / "supabase/migrations").glob("*.sql")}
        cls.sql = cls.all[NAME]

    def problems(self, old, new):
        """Structural findings for 0018 after one textual change to it."""
        self.assertEqual(self.sql.count(old), 1, "the text this test changes is not in the migration exactly once: " + old[:70])
        changed = dict(self.all)
        changed[NAME] = self.sql.replace(old, new)
        return [problem for problem in check_sql.check_migrations(changed) if problem.startswith(NAME)]

    def test_earlier_migrations_are_byte_identical(self):
        earlier = {
            "0001_core.sql": "140466986aa886b33767c951fbe5f265884d4bde6e44484e94a77599badb2668",
            "0003_rls.sql": "f20c2464f946f6c7209142120a8618330a65d3dc4ba4efc0af622088c3b9946b",
            "0017_archived_sessions.sql": "37bf35766e8257f551974058b0207ba6a0ab2bf4da1aa9959732984b6fd744e6",
        }
        for name, digest in earlier.items():
            with self.subTest(name=name):
                self.assertEqual(hashlib.sha256((ROOT / "supabase/migrations" / name).read_bytes()).hexdigest(), digest)

    def test_generator_and_linter_agree_on_twenty_three_migrations(self):
        generated = build_migrations.build()
        self.assertEqual(tuple(generated), check_sql.LANDED_TARGETS)
        self.assertEqual(len(generated), 23)
        self.assertEqual(generated[NAME], self.sql)
        self.assertEqual(build_migrations.PLAN[NAME][1], [25])
        self.assertEqual(check_sql.check_migrations(generated), [])

    def test_the_migration_holds_the_role_one_table_and_seven_functions(self):
        scan = check_sql.scan_sql(self.sql)
        statements = [re.sub(r"\s+", " ", statement.strip()) for _, _, statement in check_sql.statements(scan)]
        kinds = [re.split(r"[(]| returns | from | to ", statement)[0].strip().lower() for statement in statements]
        self.assertEqual(kinds, [
            "begin", "alter table public.profiles drop constraint profiles_roles_check",
            "alter table public.profiles add constraint profiles_roles_check check",
            "create table public.photographer_requests", "alter table public.photographer_requests enable row level security",
            "revoke all on table public.photographer_requests",
            "create function public.is_photographer", "create function public.photographer_person",
            "create function public.photographer_status", "create function public.request_photographer",
            "create function public.list_photographers", "create function public.set_photographer",
            "create function public.decline_photographer_request",
            *["revoke all on function public." + name.split("(")[0] for name in (*HELPERS, *CALLS)],
            *["grant execute on function public." + name.split("(")[0] for name in CALLS],
            "commit"])
        self.assertEqual(self.sql.count(DROP), 1)
        self.assertEqual(self.sql.count(ROLES), 1)
        for name in (*HELPERS, *CALLS):
            self.assertEqual(self.sql.count(f"revoke all on function public.{name} from public, anon, authenticated;"), 1, name)
        for name in CALLS:
            self.assertEqual(self.sql.count(f"grant execute on function public.{name} to authenticated;"), 1, name)
        self.assertEqual(check_sql.PHOTOGRAPHER_CONTRACT["replaced"], {})
        # It replaces nothing released, creates no policy, trigger or index, and gives nothing to a visitor.
        code = scan.comments_removed.lower()
        for word in ("create or replace", "create policy", "create trigger", "create index", "drop function", "drop table",
                     "security invoker", " to anon", " to public", "truncate"):
            self.assertNotIn(word, code, word)

    def test_the_new_check_keeps_every_role_that_was_allowed_and_adds_one(self):
        before = re.search(r"roles\s+text\[\] not null default '\{\}'\s+check \(roles <@ array\[(.*?)\]\)", self.all["0001_core.sql"], re.S)
        self.assertIsNotNone(before, "0001 no longer declares the roles an account may hold")
        released = re.findall(r"'(\w+)'", before[1])
        now = re.findall(r"'(\w+)'", re.search(r"check \(roles <@ array\[(.*?)\]\)", ROLES)[1])
        self.assertEqual(released, ["player", "coach", "referee", "treasurer", "admin", "developer"])
        self.assertEqual(now, released + ["photographer"])

    def test_only_an_admin_gives_takes_or_refuses_and_an_account_asks_only_for_itself(self):
        for name in ("list_photographers", "set_photographer", "decline_photographer_request"):
            self.assertEqual(function_body(self.sql, name).count(ADMIN), 1, name)
        for name in ("photographer_status", "request_photographer"):
            body = function_body(self.sql, name)
            self.assertNotIn("p_account", body, name)
            self.assertNotIn("is_admin", body, name)
            self.assertIn("where p.id = auth.uid()", body, name)
        give_take = function_body(self.sql, "set_photographer")
        self.assertEqual(give_take.count(GIVE), 1)
        self.assertEqual(give_take.count(TAKE), 1)
        # The role is written by that one function; no other writes an account's row.
        for name in ("is_photographer", "photographer_person", "photographer_status", "request_photographer", "list_photographers",
                     "decline_photographer_request"):
            self.assertNotRegex(function_body(self.sql, name), r"update\s+public\.profiles|insert\s+into\s+public\.profiles", name)
        # The helper later migrations ask reads the account's row: a photographer, or an admin.
        self.assertIn("where p.id = auth.uid() and p.roles && array['photographer','admin'])", function_body(self.sql, "is_photographer"))

    def test_the_linter_refuses_a_role_anyone_could_take(self):
        cases = {
            "anyone signed in lists who asked": (ADMIN + "  return jsonb_build_object(\n    'requests'",
                                                 SIGNED_IN + "  return jsonb_build_object(\n    'requests'"),
            "anyone signed in gives the role": (ADMIN + "  if p_account is null or p_photographer is null then",
                                                SIGNED_IN + "  if p_account is null or p_photographer is null then"),
            "anyone signed in turns a request down": (ADMIN + "  if p_account is null then", SIGNED_IN + "  if p_account is null then"),
            "asking gives the role": ("  return public.photographer_status();\nend $$;",
                "  update public.profiles p set roles = array_append(p.roles, 'photographer') where p.id = auth.uid();\n"
                "  return public.photographer_status();\nend $$;"),
            "the role given to every account": (GIVE, "      update public.profiles p set roles = array_append(p.roles, 'photographer');\n"),
            "the admin role given instead": (GIVE, "      update public.profiles p set roles = array_append(p.roles, 'admin') where p.id = p_account;\n"),
            "every role taken away": (TAKE, "      update public.profiles p set roles = '{}' where p.id = p_account;\n"),
            "every request forgotten": ("    delete from public.photographer_requests r where r.account_id = p_account;\n",
                                        "    delete from public.photographer_requests r;\n"),
            "a request turned down whatever its state": ("   where r.account_id = p_account and r.status = 'pending';\n",
                                                         "   where r.account_id = p_account;\n"),
            "every request turned down": ("   where r.account_id = p_account and r.status = 'pending';\n", "   where r.status = 'pending';\n"),
            "a request for somebody else": ("    insert into public.photographer_requests (account_id, note) values (auth.uid(), line)\n",
                                            "    insert into public.photographer_requests (account_id, note) values (coalesce(line::uuid, auth.uid()), line)\n"),
            "a turned-down request asked again": ("  if 'photographer' = any(own.roles) or asked.status = 'declined' then\n",
                                                  "  if 'photographer' = any(own.roles) then\n"),
            "a note of any length": ("  if char_length(line) > 300 or line ~ '[[:cntrl:]]' then\n", "  if line ~ '[[:cntrl:]]' then\n"),
            "the helper trusts the token": ("     where p.id = auth.uid() and p.roles && array['photographer','admin'])",
                                            "     where p.id = auth.uid() and (p.roles && array['photographer','admin'] or public.has_role('photographer')))"),
            "the helper says yes to everyone": ("     where p.id = auth.uid() and p.roles && array['photographer','admin'])", "     where p.id = auth.uid())"),
            "a function that runs as its caller": (
                "create function public.set_photographer(p_account uuid, p_photographer boolean) returns jsonb\nlanguage plpgsql security definer",
                "create function public.set_photographer(p_account uuid, p_photographer boolean) returns jsonb\nlanguage plpgsql security invoker"),
            "a list that is not declared read-only": ("create function public.list_photographers() returns jsonb\nlanguage plpgsql stable security definer",
                                                      "create function public.list_photographers() returns jsonb\nlanguage plpgsql security definer"),
        }
        for label, (old, new) in cases.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems(old, new), [], label)

    def test_the_linter_refuses_anything_beside_the_contract(self):
        grant = "grant execute on function public.set_photographer(uuid, boolean) to authenticated;"
        table_revoke = "revoke all on table public.photographer_requests from public, anon, authenticated;"
        for label, (old, new) in {
            "the helper opened to clients": ("\nCOMMIT;", "\ngrant execute on function public.is_photographer() to authenticated;\nCOMMIT;"),
            "the person lookup opened to clients": ("\nCOMMIT;", "\ngrant execute on function public.photographer_person(uuid) to authenticated;\nCOMMIT;"),
            "giving the role opened to visitors": (grant, grant.replace("to authenticated", "to authenticated, anon")),
            "a call not revoked first": ("revoke all on function public.set_photographer(uuid, boolean) from public, anon, authenticated;\n", ""),
            "a call nobody may make": (grant + "\n", ""),
            "the table left to the API roles": (table_revoke + "\n", ""),
            "the table without row-level security": ("alter table public.photographer_requests enable row level security;\n", ""),
            "the table readable by signed-in accounts": (table_revoke, table_revoke + "\ngrant select on table public.photographer_requests to authenticated;"),
            "a policy on the table": ("\nCOMMIT;", "\ncreate policy photographer_requests_read on public.photographer_requests for select to authenticated using (true);\nCOMMIT;"),
            "a role nobody asked for": (ROLES, ROLES.replace("'photographer'", "'photographer','editor'")),
            "a role taken off the list": (ROLES, ROLES.replace("'developer',", "")),
            "the check dropped and not put back": (ROLES + "\n", ""),
            "a second function": ("\nCOMMIT;", "\ncreate function public.extra() returns void language sql security definer set search_path = '' as $$ select $$;\nCOMMIT;"),
            "a released function replaced": ("\nCOMMIT;",
                "\ncreate or replace function public.is_admin() returns boolean\nlanguage sql stable set search_path = '' as $$ select true $$;\nCOMMIT;"),
            "somebody made a photographer while installing": ("\nCOMMIT;", "\nupdate public.profiles set roles = array_append(roles, 'photographer');\nCOMMIT;"),
        }.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems(old, new), [], label)

    def test_the_check_script_proves_the_behaviour_and_rolls_back(self):
        script = (ROOT / "supabase/tests/0018_photographers_smoke.sql").read_text(encoding="utf-8")
        self.assertTrue(script.rstrip().endswith("ROLLBACK;"))
        self.assertNotRegex(check_sql.scan_sql(script).comments_removed, r"(?i)\bcommit\b")
        self.assertIn("rolling back", script)
        for word in ("photographer_status", "request_photographer", "list_photographers", "set_photographer", "decline_photographer_request",
                     "is_photographer", "SET LOCAL ROLE anon", "photographer_forbidden", "photographer_invalid", "photographer_conflict",
                     "profile_roles_forbidden",
                     "no API role calls the helper",
                     "no API role touches the table of requests",
                     "a member starts as no photographer, with no request",
                     "a refused call changed nothing",
                     "the member asks: the request waits",
                     "asking again changes nothing",
                     "three requests wait; the first note is kept, on one line",
                     "each request names the account as the admins know it",
                     "the role is in the row and in the token, and the request is answered by that admin",
                     "the audit log holds the change of roles and who made it",
                     "the member is a photographer at once, with the same token",
                     "the helper: an admin may",
                     "the helper: a visitor may not",
                     "the admin turns a request down",
                     "the member reads that the request was turned down",
                     "the admin gives the role to an account that never asked; its other role stays",
                     "giving the role twice changes nothing",
                     "an admin can be made a photographer",
                     "and unmade: still an admin",
                     "the admin takes the role away: row, token and request",
                     "the member is no photographer any more, at once",
                     "and may ask again",
                     "a deleted account takes its request with it"):
            self.assertIn(word, script)
        # Every name and address in it is invented.
        self.assertNotRegex(script, r"@(?!example\.invalid)[a-z0-9.-]+\.[a-z]{2,}")
        self.assertNotIn("https://", script)

    def test_the_guide_and_the_index_name_the_migration(self):
        guide = (ROOT / "supabase/0018-photographers.md").read_text(encoding="utf-8")
        index = (ROOT / "supabase/README.md").read_text(encoding="utf-8")
        self.assertIn("0018_photographers.sql", guide)
        self.assertIn("0018_photographers_smoke.sql", guide)
        self.assertEqual(len(re.findall(r"```sql\n", guide)), 2, "the guide gives a preflight and a check, and no other SQL")
        self.assertIn("(migrations/0018_photographers.sql)", index)
        self.assertIn("0018-photographers.md", index)
        self.assertTrue(re.search(r"\*\*0001 through 0023\*\*", index))


if __name__ == "__main__":
    unittest.main()
