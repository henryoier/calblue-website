"""Offline contracts for migration 0007 (linking an identity to a league player).

These tests read text. They do not run PostgreSQL: what the functions do is proved by
supabase/tests/0007_*.sql and scripts/run_db_tests.py against a throwaway database in CI.
"""

import hashlib
from pathlib import Path
import re
import unittest

from scripts import build_migrations, check_sql, sync_league


ROOT = Path(__file__).resolve().parents[1]
NAME = "0007_league_link.sql"
WRITERS = ("link_league_player", "unlink_league_player")
PHOTO_FIELD = ", 'photo_url', public.list_photo_url(pl.photo_url))"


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


class LeagueLinkArtifactTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sql = (ROOT / "supabase/migrations" / NAME).read_text(encoding="utf-8")
        cls.functions = function_bodies(cls.sql)
        cls.sessions = function_bodies((ROOT / "supabase/migrations/0006_sessions.sql").read_text(encoding="utf-8"))
        cls.all = {path.name: path.read_text(encoding="utf-8")
                   for path in (ROOT / "supabase/migrations").glob("*.sql")}

    def problems(self, old, new):
        """Structural findings for 0007 after one textual change to it."""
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
        }
        for name, digest in earlier.items():
            with self.subTest(name=name):
                self.assertEqual(hashlib.sha256((ROOT / "supabase/migrations" / name).read_bytes()).hexdigest(), digest)

    def test_generator_and_linter_agree_on_twenty_three_migrations(self):
        generated = build_migrations.build()
        self.assertEqual(tuple(generated), check_sql.LANDED_TARGETS)
        self.assertEqual(len(generated), 23)
        self.assertEqual(generated[NAME], self.sql)
        self.assertEqual(build_migrations.PLAN[NAME][1], [14])
        self.assertEqual(check_sql.check_migrations(generated), [])

    def test_exactly_the_planned_functions_are_created_or_replaced(self):
        contract = check_sql.LEAGUE_CONTRACT
        created = {signature.split("(")[0] for signature in contract["helpers"] | contract["calls"]}
        replaced = {signature.split("(")[0] for signature in contract["replaced"]}
        self.assertEqual(set(self.functions), created | replaced)
        self.assertEqual(created, {"league_photo_url", "list_photo_url", "guard_player_league_link",
                                   "link_league_player", "unlink_league_player", "league_links"})
        self.assertEqual(replaced, {"session_detail"})
        self.assertLessEqual(contract["invoker"], contract["helpers"])

    def test_the_structural_check_rejects_each_widening(self):
        grant = ("grant execute on function public.link_league_player(text, text),\n"
                 "  public.unlink_league_player(uuid), public.league_links() to authenticated;")
        cases = {
            "the calls opened to signed-out visitors": (
                grant, grant.replace("to authenticated;", "to anon, authenticated;"), "privileges may let signed-in accounts"),
            "a helper opened to members": (
                grant, grant + "\ngrant execute on function public.list_photo_url(text) to authenticated;",
                "privileges may let signed-in accounts"),
            "a call left open by default": (
                "revoke all on function public.league_links() from public, anon, authenticated;\n", "",
                "must revoke PUBLIC/anon/authenticated"),
            "a call never granted": (
                grant, grant.replace(", public.league_links()", ""), "must be able to execute exactly"),
            "a call that runs as its caller": (
                "create function public.league_links() returns jsonb\nlanguage plpgsql stable security definer",
                "create function public.league_links() returns jsonb\nlanguage plpgsql stable security invoker",
                "league_links() must be SECURITY DEFINER"),
            "the row guard as the table's owner": (
                "create function public.guard_player_league_link() returns trigger\nlanguage plpgsql security invoker",
                "create function public.guard_player_league_link() returns trigger\nlanguage plpgsql security definer",
                "guard_player_league_link() must be SECURITY INVOKER"),
            "a search path a caller can set": (
                "create function public.list_photo_url(p_url text) returns text\n"
                "language sql immutable security definer set search_path = ''",
                "create function public.list_photo_url(p_url text) returns text\n"
                "language sql immutable security definer set search_path = public",
                "list_photo_url(text) needs fixed empty search_path"),
            "a second released function replaced": (
                grant, grant + "\ncreate or replace function public.list_sessions(p_offset integer, p_device text) "
                               "returns jsonb language sql security definer set search_path = '' as $$ select null::jsonb $$;",
                "is not a function this migration may replace"),
            "the released read created anew": (
                "create or replace function public.session_detail(", "create function public.session_detail(",
                "is not a function this migration may create"),
            "a table": (grant, grant + "\ncreate table public.league_players (id text primary key);",
                        "outside the additive contract"),
            "a policy": (grant, grant + "\ncreate policy players_league_read on public.players for select to anon using (true);",
                         "outside the additive contract"),
            "a table grant": (grant, grant + "\ngrant select on table public.players to anon;",
                              "privileges may let signed-in accounts"),
            "no rule of one identity per league player": (
                "create unique index players_league_ref on public.players(league_ref)\n  where league_ref is not null;", "",
                "expected exactly one statement like"),
            "a link in any format": (
                "  check (league_ref is null or league_ref ~ '^nccsf:[1-9][0-9]{0,8}$');", "  check (true);",
                "expected exactly one statement like"),
            "no guard on the table": (
                "create trigger players_league_link_guard before insert or update on public.players\n"
                "  for each row execute function public.guard_player_league_link();", "",
                "expected exactly one statement like"),
            "a guard that misses updates": (
                "create trigger players_league_link_guard before insert or update on public.players",
                "create trigger players_league_link_guard before insert on public.players",
                "expected exactly one statement like"),
        }
        for label, (old, new, expected) in cases.items():
            with self.subTest(label=label):
                found = "\n".join(self.problems(old, new))
                self.assertIn(expected, found)

    def test_a_call_that_does_not_read_its_caller_is_rejected(self):
        _, body = self.functions["league_links"]
        found = "\n".join(self.problems(body, body.replace("auth.uid()", "null::uuid")))
        self.assertIn("league_links() must read the caller with auth.uid()", found)
        _, body = self.functions["link_league_player"]
        found = "\n".join(self.problems(body, body.replace("perform public.lock_billing();",
                                                           "perform public.lock_billing(); perform current_user;")))
        self.assertIn("link_league_player(text,text) must not authorize its SECURITY DEFINER owner", found)

    def test_the_replaced_read_differs_from_0006_only_by_the_photo_field(self):
        released_declaration, released_body = self.sessions["session_detail"]
        declaration, body = self.functions["session_detail"]
        self.assertEqual(" ".join(released_declaration.replace("create function", "create or replace function").split()),
                         " ".join(declaration.split()))
        before, after = released_body.splitlines(), body.splitlines()
        self.assertEqual(len(before), len(after))
        changed = [(old, new) for old, new in zip(before, after) if old != new]
        self.assertEqual(len(changed), 3, "the list of who is coming, the waitlist and the roster")
        for old, new in changed:
            self.assertTrue(old.endswith(")"), old)
            self.assertEqual(new, old[:-1] + PHOTO_FIELD)
        # The column itself never leaves the database: only what list_photo_url lets through.
        self.assertEqual(body.count("pl.photo_url"), 3)
        self.assertEqual(body.count("public.list_photo_url(pl.photo_url)"), 3)

    def test_every_writer_checks_the_caller_then_takes_the_billing_lock(self):
        for name in WRITERS:
            with self.subTest(name=name):
                declaration, body = self.functions[name]
                text = code(body)
                caller, lock = text.index("auth.uid() is null"), text.index("perform public.lock_billing()")
                self.assertLess(caller, lock)
                self.assertLess(lock, text.index("from public.players"), "no row is read before the lock")
                self.assertEqual(text.count("perform public.lock_billing()"), 1)
                self.assertIn("for update", text)
                self.assertNotRegex(" ".join(declaration.lower().split()), r"\b(stable|immutable)\b")

    def test_reads_are_stable_and_helpers_are_immutable(self):
        self.assertRegex(" ".join(self.functions["league_links"][0].lower().split()), r"\bstable\b")
        for name in ("league_photo_url", "list_photo_url"):
            with self.subTest(name=name):
                declaration, body = self.functions[name]
                self.assertRegex(" ".join(declaration.lower().split()), r"\bimmutable\b")
                # No table is read and nobody is asked who they are: the answer depends on the arguments alone.
                self.assertNotRegex(code(body), r"\bfrom\s+public\.|\b(insert|update|delete)\b|auth\.uid")

    def test_the_link_is_for_the_callers_own_identity_and_first_come_first_served(self):
        text = code(self.functions["link_league_player"][1])
        self.assertIn("where pl.account_id = auth.uid() for update", text)
        self.assertNotIn("guardian_account_id", text, "never a child's identity")
        taken, write = text.index("pl.league_ref = p_ref and pl.id <> mine.id"), text.index("update public.players")
        self.assertLess(taken, write)
        self.assertEqual(text.count("update public.players"), 1)
        self.assertIn("photo := public.league_photo_url(p_ref, p_extension)", text)
        self.assertIn("set league_ref = p_ref, photo_url = photo where pl.id = mine.id", text)

    def test_only_an_admin_removes_somebody_elses_link(self):
        text = code(self.functions["unlink_league_player"][1])
        own = text.index("if p_player is null then")
        admin = text.index("elsif public.is_admin() then")
        other = text.index("where pl.id = p_player and pl.account_id = auth.uid() for update")
        self.assertLess(own, admin)
        self.assertLess(admin, other)
        self.assertEqual(text.count("public.is_admin()"), 1)
        self.assertIn("set league_ref = null", text)
        # A photo that is not one of the league's is not this function's to remove.
        self.assertIn("photo_url = case when public.list_photo_url(pl.photo_url) is null then pl.photo_url end", text)

    def test_a_member_sees_which_league_players_are_taken_and_only_an_admin_sees_by_whom(self):
        text = code(self.functions["league_links"][1])
        self.assertIn("case when public.is_admin() then", text)
        names = text.index("pl.display_name")
        self.assertGreater(names, text.index("case when public.is_admin() then"), "names only inside the admin's part")
        self.assertEqual(text.count("pl.display_name"), 2)   # the field, and the order
        self.assertNotRegex(text, r"\b(account_id|email|legal_name|date_of_birth)\b(?! = auth\.uid\(\))")

    def test_the_guard_holds_both_columns_for_every_client_but_an_admin(self):
        text = code(self.functions["guard_player_league_link"][1])
        owner, admin = text.index("current_user = pg_catalog.pg_get_userbyid"), text.index("if public.is_admin() then")
        insert, update = text.index("if tg_op = "), text.index("elsif (new.league_ref, new.photo_url) is distinct from")
        self.assertLess(owner, admin)
        self.assertLess(admin, insert)
        self.assertLess(insert, update)
        self.assertIn("if new.league_ref is not null or new.photo_url is not null then", text)
        self.assertIn("(old.league_ref, old.photo_url)", text)
        self.assertEqual(text.count("raise exception"), 2)

    def test_the_database_and_the_sync_script_agree_on_a_league_photos_address(self):
        _, body = self.functions["list_photo_url"]
        pattern = re.search(r"p_url ~ '(\^https://[^']+\$)'", body)[1]
        self.assertEqual(pattern, r"^https://nccsf\.org/en/img/player/photo/[0-9]{1,7}/thumb-[1-9][0-9]{0,8}\.(jpg|jpeg|png)$")
        allowed = re.compile(pattern)
        for source in ("../img/player/photo//11/thumb-1122.jpg", "../img/player/photo/0/thumb-7.jpeg",
                       "../img/player/photo//123/thumb-12345.png", "../img/player/photo/9999999/thumb-999999999.jpg"):
            player, published = sync_league.photo_of(source)
            with self.subTest(published=published):
                self.assertRegex(published, allowed)
                self.assertTrue(sync_league.PUBLISHED_PHOTO.fullmatch(published))
                # What link_league_player builds from the id and the extension is the published address.
                folder, extension = int(player) // 100, published.rsplit(".", 1)[1]
                self.assertEqual(published, f"https://nccsf.org/en/img/player/photo/{folder}/thumb-{player}.{extension}")
        builder = self.functions["league_photo_url"][1]
        self.assertIn("'https://nccsf.org/en/img/player/photo/'", builder)
        self.assertIn("(substring(p_ref from 7)::integer / 100)::text", builder)
        self.assertIn("'/thumb-' || substring(p_ref from 7) || '.' || p_extension", builder)
        self.assertIn("p_extension in ('jpg','jpeg','png')", builder)
        for other in ("http://nccsf.org/en/img/player/photo/11/thumb-1122.jpg",
                      "https://nccsf.org.example.com/en/img/player/photo/11/thumb-1122.jpg",
                      "https://nccsf.org/en/img/player/photo/11/thumb-1122.jpg?next=x",
                      "https://nccsf.org/en/img/player/photo/11/1122_AbCdEf.jpg",
                      "https://nccsf.org/en/img/player/photo/11/thumb-1122.gif", "javascript:alert(1)"):
            self.assertIsNone(allowed.match(other), other)

    def test_check_scripts_are_single_rollback_transactions(self):
        for filename, isolation in (("0007_league_link_smoke.sql", "read committed"),
                                    ("0007_league_link_isolation_smoke.sql", "repeatable read")):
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
                self.assertRegex(sql, r"RAISE NOTICE '0007 league link [a-z ]*smoke passed; rolling back\.'")
                for _, _, body in scan.bodies:
                    nested = check_sql.scan_sql(body)
                    self.assertEqual(nested.problems, [])
                    findings = []
                    check_sql.check_parens(filename, nested.clean, findings)
                    self.assertEqual(findings, [])

    def test_main_check_script_starts_from_an_empty_project_and_names_its_coverage(self):
        sql = (ROOT / "supabase/tests/0007_league_link_smoke.sql").read_text(encoding="utf-8")
        self.assertIn("'empty scratch ' || relation_name", sql)
        self.assertIn("'zero or one scratch Auth account'", sql)
        for label in ("signed-in calls only", "helpers stay private", "the replaced session_detail keeps its privileges",
                      "linking answers with the link and the photo", "linking again replaces the earlier link",
                      "an ordinary edit of the identity keeps the link",
                      "a member sees which league players are taken, not by whom",
                      "the parent''s own identity is linked, the child''s is not",
                      "a member removes their own link, and the league photo goes with it",
                      "the list: a league photo is shown, any other photo is not",
                      "the waitlist carries the photo too", "the roster carries the photo too",
                      "an admin sees who holds each link",
                      "an admin removes a link; a photo that is not the league''s stays in the column",
                      "signed out: the list and its photos, no roster"):
            with self.subTest(label=label):
                self.assertIn(f"'{label}'", sql)
        for refusal in ("league_player_taken", "league_player_invalid", "identity_required", "player_league_link_forbidden"):
            self.assertIn(f"'{refusal}'", sql)
        # Every call a client can make is tried signed out too.
        signed_out = sql[sql.index("-- Signed out: none of the three calls."):]
        for call in ("public.league_links()", "public.link_league_player(", "public.unlink_league_player()"):
            self.assertIn(call, signed_out[:600])

    def test_isolation_script_tries_every_writer(self):
        sql = (ROOT / "supabase/tests/0007_league_link_isolation_smoke.sql").read_text(encoding="utf-8")
        for name in WRITERS:
            self.assertIn(f"public.{name}(", sql)
        self.assertIn("billing_requires_read_committed", sql)


if __name__ == "__main__":
    unittest.main()
