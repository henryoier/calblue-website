"""Offline contracts for migration 0010 (a player's own picture, Chinese name and contact).

These tests read text. They do not run PostgreSQL: what the table's rules and the lists do is
proved by supabase/tests/0010_player_details_smoke.sql and scripts/run_db_tests.py against a
throwaway database in CI.
"""

import hashlib
from pathlib import Path
import re
import unittest

from scripts import build_migrations, check_sql


ROOT = Path(__file__).resolve().parents[1]
NAME = "0010_player_details.sql"
RELEASED = "0007_league_link.sql"


def function_body(sql, name):
    """The body of one function in a migration, as written."""
    scan = check_sql.scan_sql(sql)
    for start, end, statement in check_sql.statements(scan):
        function = check_sql.matches(check_sql.FUNCTION, statement)
        if function and function[1] == name:
            return next(body for position, _, body in scan.bodies if start <= position < end)
    raise AssertionError(f"no {name}() in the migration")


class PlayerDetailsArtifactTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.all = {path.name: path.read_text(encoding="utf-8")
                   for path in (ROOT / "supabase/migrations").glob("*.sql")}
        cls.sql = cls.all[NAME]

    def problems(self, old, new, count=1):
        """Structural findings for 0010 after one textual change to it."""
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
        }
        for name, digest in earlier.items():
            with self.subTest(name=name):
                self.assertEqual(hashlib.sha256((ROOT / "supabase/migrations" / name).read_bytes()).hexdigest(), digest)

    def test_generator_and_linter_agree_on_twenty_three_migrations(self):
        generated = build_migrations.build()
        self.assertEqual(tuple(generated), check_sql.LANDED_TARGETS)
        self.assertEqual(len(generated), 23)
        self.assertEqual(generated[NAME], self.sql)
        self.assertEqual(build_migrations.PLAN[NAME][1], [17])
        self.assertEqual(check_sql.check_migrations(generated), [])

    def test_the_migration_holds_four_statements_between_begin_and_commit(self):
        scan = check_sql.scan_sql(self.sql)
        statements = [re.sub(r"\s+", " ", statement.strip()) for _, _, statement in check_sql.statements(scan)]
        self.assertEqual([statement.split("(")[0].strip().lower() for statement in statements], [
            "begin",
            "alter table public.players add column avatar text, add column chinese_name text, add column wechat_id text, "
            "add column phone text, add constraint players_avatar_format check",
            "create function public.list_player_photo",
            "create or replace function public.session_detail",
            "revoke all on function public.list_player_photo",
            "commit",
        ])
        # No table, policy or trigger is created, nothing is dropped, and nothing is granted.
        for word in ("create table", "create policy", "create trigger", "create index", "drop ", "grant ", "security invoker"):
            self.assertNotIn(word, scan.comments_removed.lower(), word)

    def test_the_new_columns_may_be_empty_and_have_no_default(self):
        scan = check_sql.scan_sql(self.sql)
        table = next(statement for _, _, statement in check_sql.statements(scan) if statement.strip().lower().startswith("alter table"))
        self.assertEqual(re.findall(r"add column (\w+) (\w+)([^,]*),", table),
                         [("avatar", "text", ""), ("chinese_name", "text", ""), ("wechat_id", "text", ""), ("phone", "text", "")])
        self.assertNotRegex(table.lower(), r"not null|default|references|unique")

    def test_session_detail_differs_from_the_released_one_only_in_what_each_name_carries(self):
        released = function_body(self.all[RELEASED], "session_detail")
        now = function_body(self.sql, "session_detail")
        old = "'photo_url', public.list_photo_url(pl.photo_url))"
        new = "'photo_url', public.list_player_photo(pl.avatar, pl.photo_url),\n      'chinese_name', pl.chinese_name)"
        self.assertEqual(released.count(old), 3)
        # The list and the waitlist, which stand first. The third is the check-in roster, left as it was.
        self.assertEqual(released.replace(old, new, 2), now)
        self.assertEqual(now.count(old), 1)
        self.assertIn("then r.session_team_id end, " + old, now)
        # And its declaration is the released one, word for word.
        declared = lambda sql: re.search(r"create or replace function public\.session_detail\(.*?\) returns jsonb\n.*? as \$\$", sql, re.S)[0]
        self.assertEqual(declared(self.all[RELEASED]), declared(self.sql))

    def test_the_linter_refuses_a_picture_rule_that_is_not_the_one_form(self):
        cases = {
            "a longer picture in the table": ("check (avatar is null or (char_length(avatar) <= 12000", "check (avatar is null or (char_length(avatar) <= 120000"),
            "a longer picture on a list": ("select case when char_length(p_avatar) <= 12000", "select case when char_length(p_avatar) <= 120000"),
            "another kind of picture in the table": ("and avatar ~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+={0,2}$'", "and avatar ~ '^data:image/(jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$'"),
            "another kind of picture on a list": ("and p_avatar ~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+={0,2}$'", "and p_avatar ~ '^data:image/.*'"),
            "no rule for the picture": ("check (avatar is null or (char_length(avatar) <= 12000\n           and avatar ~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+={0,2}$'))", "check (true)"),
            "a longer Chinese name": ("char_length(chinese_name) between 1 and 40", "char_length(chinese_name) between 1 and 400"),
            "a WeChat ID with line breaks": (" and wechat_id !~ '[[:cntrl:]]'", ""),
            "any text as a phone number": ("check (phone is null or phone ~ '^[0-9+() .-]{5,40}$')", "check (phone is null or char_length(phone) <= 40)"),
            "no fall back to the league's photo": ("then p_avatar else public.list_photo_url(p_url) end", "then p_avatar end"),
        }
        for label, (old, new) in cases.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems(old, new), [], label)

    def test_the_linter_refuses_a_list_that_carries_more_or_less(self):
        each = "'photo_url', public.list_player_photo(pl.avatar, pl.photo_url),\n      'chinese_name', pl.chinese_name)"
        cases = {
            "a WeChat ID on a list": (each, each[:-1] + ", 'wechat_id', pl.wechat_id)", 1),
            "a phone number on a list": (each, each[:-1] + ", 'phone', pl.phone)", 1),
            "a list without the Chinese name": (each, "'photo_url', public.list_player_photo(pl.avatar, pl.photo_url))", 1),
            "a picture that is not checked": (each, "'photo_url', coalesce(pl.avatar, public.list_photo_url(pl.photo_url)),\n      'chinese_name', pl.chinese_name)", 1),
            "the league's photo only": (each, "'photo_url', public.list_photo_url(pl.photo_url),\n      'chinese_name', pl.chinese_name)", 2),
            "the picture on the check-in roster as well": (
                "then r.session_team_id end, 'photo_url', public.list_photo_url(pl.photo_url))", "then r.session_team_id end, " + each, 1),
            "the Chinese name on the check-in roster": (
                "then r.session_team_id end, 'photo_url', public.list_photo_url(pl.photo_url))",
                "then r.session_team_id end, 'photo_url', public.list_photo_url(pl.photo_url), 'chinese_name', pl.chinese_name)", 1),
            "security invoker": ("language plpgsql stable security definer set search_path = '' as $$", "language plpgsql stable security invoker set search_path = '' as $$", 1),
        }
        for label, (old, new, count) in cases.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems(old, new, count), [], label)

    def test_the_linter_refuses_anything_beside_the_contract(self):
        for label, (old, new) in {
            "a grant on the helper": ("\nCOMMIT;", "\ngrant execute on function public.list_player_photo(text, text) to authenticated;\nCOMMIT;"),
            "a helper anybody may call": ("revoke all on function public.list_player_photo(text, text) from public, anon, authenticated;\n", ""),
            "a new function": ("\nCOMMIT;", "\ncreate function public.extra() returns void language sql security definer set search_path = '' as $$ select $$;\nCOMMIT;"),
            "another column": ("\nCOMMIT;", "\nalter table public.players add column extra text;\nCOMMIT;"),
            "a function that reads contact details": ("\nCOMMIT;",
                "\ncreate function public.list_player_photo(p_avatar text, p_url text) returns text\n"
                "language sql immutable security definer set search_path = '' as $$\n"
                "  select (select pl.phone from public.players pl limit 1)\n$$;\nCOMMIT;"),
            "a grant on the table": ("\nCOMMIT;", "\ngrant select (wechat_id, phone) on table public.players to anon;\nCOMMIT;"),
        }.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems(old, new), [], label)

    def test_the_check_script_proves_the_behaviour_and_rolls_back(self):
        script = (ROOT / "supabase/tests/0010_player_details_smoke.sql").read_text(encoding="utf-8")
        self.assertTrue(script.rstrip().endswith("ROLLBACK;"))
        # The only COMMIT in it belongs to a temporary table that goes when the transaction ends.
        self.assertEqual(re.findall(r"(?i)\S+ \bcommit\b \S+", check_sql.scan_sql(script).comments_removed), ["ON COMMIT DROP;"])
        self.assertIn("rolling back", script)
        for word in ("23514", "player_verification_forbidden", "player_league_link_forbidden", "list_player_photo",
                     "session_detail", "SET LOCAL ROLE anon", "wechat_id", "chinese_name"):
            self.assertIn(word, script)
        # Every name and address in it is invented.
        self.assertNotRegex(script, r"@(?!example\.invalid)[a-z0-9.-]+\.[a-z]{2,}")
        self.assertNotRegex(script, r"https://(?!nccsf\.org/en/img/player/photo/|photos\.example\.invalid/)")

    def test_the_guide_and_the_index_name_the_migration(self):
        guide = (ROOT / "supabase/0010-player-details.md").read_text(encoding="utf-8")
        index = (ROOT / "supabase/README.md").read_text(encoding="utf-8")
        self.assertIn("0010_player_details.sql", guide)
        self.assertIn("0010_player_details_smoke.sql", guide)
        self.assertIn("(migrations/0010_player_details.sql)", index)
        self.assertIn("0010-player-details.md", index)
        self.assertTrue(re.search(r"\*\*0001 through 0023\*\*", index))


if __name__ == "__main__":
    unittest.main()
