"""Offline contracts for migration 0009 (a date of birth its manager can correct).

These tests read text. They do not run PostgreSQL: what the guard does is proved by
supabase/tests/0009_date_of_birth_smoke.sql and scripts/run_db_tests.py against a throwaway
database in CI.
"""

import hashlib
from pathlib import Path
import re
import unittest

from scripts import build_migrations, check_sql


ROOT = Path(__file__).resolve().parents[1]
NAME = "0009_date_of_birth.sql"
RELEASED = "0003_rls.sql"


def guard(sql):
    """The body of guard_verification() in a migration, as written."""
    scan = check_sql.scan_sql(sql)
    for start, end, statement in check_sql.statements(scan):
        function = check_sql.matches(check_sql.FUNCTION, statement)
        if function and function[1] == "guard_verification":
            return next(body for position, _, body in scan.bodies if start <= position < end)
    raise AssertionError("no guard_verification() in the migration")


class DateOfBirthArtifactTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.all = {path.name: path.read_text(encoding="utf-8")
                   for path in (ROOT / "supabase/migrations").glob("*.sql")}
        cls.sql = cls.all[NAME]

    def problems(self, old, new):
        """Structural findings for 0009 after one textual change to it."""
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
            "0007_league_link.sql": "1b2b3eff1a5f3e0e8a18015e539de0b30c18d4c64d8054e2b40f179d1d592803",
            "0008_session_presets.sql": "3bbf637da63b79c488c7d1043889594268fbadb6fa600c6e4a13786041864ada",
        }
        for name, digest in earlier.items():
            with self.subTest(name=name):
                self.assertEqual(hashlib.sha256((ROOT / "supabase/migrations" / name).read_bytes()).hexdigest(), digest)

    def test_generator_and_linter_agree_on_twenty_three_migrations(self):
        generated = build_migrations.build()
        self.assertEqual(tuple(generated), check_sql.LANDED_TARGETS)
        self.assertEqual(len(generated), 23)
        self.assertEqual(generated[NAME], self.sql)
        self.assertEqual(build_migrations.PLAN[NAME][1], [16])
        self.assertEqual(check_sql.check_migrations(generated), [])

    def test_the_migration_holds_one_statement_between_begin_and_commit(self):
        scan = check_sql.scan_sql(self.sql)
        statements = [statement.strip() for _, _, statement in check_sql.statements(scan)]
        self.assertEqual([statement.split("(")[0].lower() for statement in statements],
                         ["begin", "create or replace function public.guard_verification", "commit"])
        # No table, column, policy, trigger or privilege is touched.
        for word in ("create table", "alter table", "create policy", "create trigger", "drop ", "grant ", "revoke "):
            self.assertNotIn(word, scan.comments_removed.lower(), word)

    def test_the_guard_differs_from_the_released_one_only_in_the_update_branch(self):
        released = guard(self.all[RELEASED]).splitlines()
        now = guard(self.sql).splitlines()
        old_branch = [
            "    if (new.verification_status, new.verification_note, new.date_of_birth)",
            "       is distinct from (old.verification_status, old.verification_note, old.date_of_birth) then",
            "      raise exception 'player_verification_forbidden' using errcode = '42501';",
            "    end if;",
        ]
        new_branch = [
            "    if (new.verification_status, new.verification_note)",
            "       is distinct from (old.verification_status, old.verification_note) then",
            "      raise exception 'player_verification_forbidden' using errcode = '42501';",
            "    end if;",
            "    -- The date of birth can be corrected by whoever manages the identity.",
            "    -- An identity an account holds for itself stays an adult's.",
            "    if new.date_of_birth is distinct from old.date_of_birth",
            "       and new.date_of_birth > (current_date - interval '18 years')::date",
            "       and new.guardian_account_id is null then",
            "      raise exception 'minor_requires_guardian' using errcode = '42501';",
            "    end if;",
        ]
        at = next(index for index in range(len(released)) if released[index:index + len(old_branch)] == old_branch)
        self.assertEqual(released[:at] + new_branch + released[at + len(old_branch):], now)

    def test_the_linter_refuses_a_guard_that_drops_a_rule(self):
        cases = {
            "the age rule on a correction": (
                "    if new.date_of_birth is distinct from old.date_of_birth\n"
                "       and new.date_of_birth > (current_date - interval '18 years')::date\n"
                "       and new.guardian_account_id is null then\n"
                "      raise exception 'minor_requires_guardian' using errcode = '42501';\n"
                "    end if;\n  end if;\n  return new;", "  end if;\n  return new;"),
            "another age": ("       and new.date_of_birth > (current_date - interval '18 years')::date\n       and new.guardian_account_id is null then\n"
                            "      raise exception 'minor_requires_guardian' using errcode = '42501';\n    end if;\n  end if;",
                            "       and new.date_of_birth > (current_date - interval '16 years')::date\n       and new.guardian_account_id is null then\n"
                            "      raise exception 'minor_requires_guardian' using errcode = '42501';\n    end if;\n  end if;"),
            "the verification decision": (
                "    if (new.verification_status, new.verification_note)\n"
                "       is distinct from (old.verification_status, old.verification_note) then\n"
                "      raise exception 'player_verification_forbidden' using errcode = '42501';\n    end if;\n", ""),
            "the ownership columns": ("      raise exception 'player_identity_immutable' using errcode = '42501';", "      null;"),
            "the caller's account": ("  if auth.uid() is null then\n    raise exception 'authentication_required' using errcode = '42501';\n  end if;\n", ""),
            "the date of birth as the admins' alone": (
                "    if (new.verification_status, new.verification_note)\n"
                "       is distinct from (old.verification_status, old.verification_note) then",
                "    if (new.verification_status, new.verification_note, new.date_of_birth)\n"
                "       is distinct from (old.verification_status, old.verification_note, old.date_of_birth) then"),
            "security definer": ("language plpgsql security invoker set search_path = '' as $$", "language plpgsql security definer set search_path = '' as $$"),
        }
        for label, (old, new) in cases.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems(old, new), [], label)

    def test_the_linter_refuses_anything_beside_the_guard(self):
        for label, extra in {
            "a grant": "grant execute on function public.guard_verification() to authenticated;\n",
            "a new function": "create function public.extra() returns void language sql security definer set search_path = '' as $$ select $$;\n",
            "a table change": "alter table public.players add column extra text;\n",
        }.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems("\nCOMMIT;", "\n" + extra + "COMMIT;"), [], label)

    def test_the_check_script_proves_the_behaviour_and_rolls_back(self):
        script = (ROOT / "supabase/tests/0009_date_of_birth_smoke.sql").read_text(encoding="utf-8")
        self.assertTrue(script.rstrip().endswith("ROLLBACK;"))
        self.assertNotRegex(check_sql.scan_sql(script).comments_removed, r"(?i)\bcommit\b")
        self.assertIn("rolling back", script)
        for refusal in ("minor_requires_guardian", "player_verification_forbidden", "player_identity_immutable"):
            self.assertIn(refusal, script)
        # Every name and address in it is invented.
        self.assertNotRegex(script, r"@(?!example\.invalid)[a-z0-9.-]+\.[a-z]{2,}")

    def test_the_guide_and_the_index_name_the_migration(self):
        guide = (ROOT / "supabase/0009-date-of-birth.md").read_text(encoding="utf-8")
        index = (ROOT / "supabase/README.md").read_text(encoding="utf-8")
        self.assertIn("0009_date_of_birth.sql", guide)
        self.assertIn("0009_date_of_birth_smoke.sql", guide)
        self.assertIn("(migrations/0009_date_of_birth.sql)", index)
        self.assertIn("0009-date-of-birth.md", index)
        self.assertTrue(re.search(r"\*\*0001 through 0023\*\*", index))


if __name__ == "__main__":
    unittest.main()
