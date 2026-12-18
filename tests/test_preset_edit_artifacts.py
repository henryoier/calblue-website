"""Offline contracts for migration 0026 (an admin changes a preset where it stands).

These tests read text. They do not run PostgreSQL: what the function does is proved by
supabase/tests/0026_preset_edit_smoke.sql and scripts/run_db_tests.py against a throwaway
database in CI.
"""

import hashlib
from pathlib import Path
import re
import unittest

from scripts import build_migrations, check_sql


ROOT = Path(__file__).resolve().parents[1]
NAME = "0026_preset_edit.sql"
CALL = "update_session_preset(uuid,timestamptz,text,jsonb)"
REVOKE = "revoke all on function public.update_session_preset(uuid, timestamptz, text, jsonb) from public, anon, authenticated;\n"
GRANT = "grant execute on function public.update_session_preset(uuid, timestamptz, text, jsonb) to authenticated;\n"
RETURN = "  return public.session_preset_json(p_preset);\n"


class PresetEditArtifactTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.all = {path.name: path.read_text(encoding="utf-8")
                   for path in (ROOT / "supabase/migrations").glob("*.sql")}
        cls.sql = cls.all[NAME]
        cls.script = (ROOT / "supabase/tests/0026_preset_edit_smoke.sql").read_text(encoding="utf-8")
        cls.guide = (ROOT / "supabase/0026-preset-edit.md").read_text(encoding="utf-8")

    def problems(self, old, new, count=1):
        """Structural findings for 0026 after one textual change to it."""
        self.assertEqual(self.sql.count(old), count, "the text this test changes is not in the migration as often as expected: " + old[:70])
        changed = dict(self.all)
        changed[NAME] = self.sql.replace(old, new)
        return [problem for problem in check_sql.check_migrations(changed) if problem.startswith(NAME)]

    def test_earlier_migrations_are_byte_identical(self):
        earlier = {
            "0001_core.sql": "140466986aa886b33767c951fbe5f265884d4bde6e44484e94a77599badb2668",
            "0008_session_presets.sql": "3bbf637da63b79c488c7d1043889594268fbadb6fa600c6e4a13786041864ada",
            "0012_opponent_address.sql": "d88b97d2fbd38e776597336fc1213ef5ebb12e17fed597f400d999f889fe2b42",
            "0025_gallery_site_build.sql": "6eb97f43516b9c458d86268d82b91cb66be55bab317f49cf93a6843a6c3d2fc6",
        }
        for name, digest in earlier.items():
            with self.subTest(name=name):
                self.assertEqual(hashlib.sha256((ROOT / "supabase/migrations" / name).read_bytes()).hexdigest(), digest)

    def test_generator_and_linter_agree_on_twenty_seven_migrations(self):
        generated = build_migrations.build()
        self.assertEqual(tuple(generated), check_sql.LANDED_TARGETS)
        self.assertEqual(len(generated), 27)
        self.assertEqual(generated[NAME], self.sql)
        self.assertEqual(build_migrations.PLAN[NAME][1], [33])
        self.assertEqual(check_sql.check_migrations(generated), [])

    def test_the_migration_holds_one_call_and_nothing_else(self):
        scan = check_sql.scan_sql(self.sql)
        plain = [re.sub(r"\s+", " ", scan.comments_removed[start:end]).strip().lower()
                 for start, end, _ in check_sql.statements(scan)]
        self.assertEqual(len(plain), 5, [text[:50] for text in plain])
        self.assertEqual((plain[0], plain[-1]), ("begin", "commit"))
        self.assertTrue(plain[1].startswith("create function public.update_session_preset(p_preset uuid, p_expected_updated_at timestamptz, "
                                            "p_name text, p_details jsonb) returns jsonb language plpgsql security definer set search_path = '' as"))
        self.assertEqual(plain[2] + ";\n", REVOKE)
        self.assertEqual(plain[3] + ";\n", GRANT)
        for word in ("create or replace", "create table", "alter table", "create trigger", "create policy", "drop ", "create index"):
            self.assertNotIn(word, " ".join(plain), word)
        # The body: an admin, as last seen, a session's two parsers, one update, the app's own reading of the preset.
        body = next(source for _, _, source in scan.bodies)
        self.assertEqual(len(scan.bodies), 1)
        for needle in ("auth.uid() is null or public.is_admin() is not true",
                       "details := public.validate_pickup_game_details(p_details);",
                       "from public.session_team_details(p_details -> 'teams') d",
                       "where p.id = p_preset and p.updated_at = p_expected_updated_at;",
                       "return public.session_preset_json(p_preset);"):
            self.assertIn(needle, body, needle)
        self.assertEqual(len(re.findall(r"\bupdate\s+public\.\w+", body)), 1)
        self.assertIsNone(re.search(r"\b(insert\s+into|delete\s+from)\b", body))
        # It keeps what a preset has, and sets neither who made it nor when.
        columns = re.search(r"update public\.session_presets p\s+set (.*?)\s+where p\.id = p_preset", body, re.S)[1]
        self.assertEqual(sorted(re.findall(r"(\w+) = ", columns)),
                         sorted(["name", "game_type", "team_id", "venue_id", "title", "field_label", "timezone", "weekday", "start_clock",
                                 "gather_minutes", "duration_minutes", "opens_minutes", "closes_minutes", "capacity", "kit_color",
                                 "notes", "teams", "address"]))
        # Every column of the table but its id and its record of who and when: nothing a preset holds is left as it was by oversight.
        schema = (ROOT / "docs/design/schema.sql").read_text(encoding="utf-8")
        table = re.search(r"create table public\.session_presets \((.*?)\n\);", schema, re.S)[1]
        held = set(re.findall(r"^\s{2}(\w+)\s", table, re.M)) | {"address"}
        self.assertEqual(held - {"id", "created_by", "created_at", "updated_at"}, set(re.findall(r"(\w+) = ", columns)))

    def test_the_linter_refuses_a_rule_dropped_or_a_door_left_open(self):
        cases = [
            ("if auth.uid() is null or public.is_admin() is not true then", "if auth.uid() is null then", "must be for signed-in admins"),
            ("if auth.uid() is null or public.is_admin() is not true then", "if public.is_admin() is not true then", "must be for signed-in admins"),
            ("and p.updated_at = p_expected_updated_at;", ";", "only as the caller last saw it"),
            ("     or p_details ? 'fee_override'\n", "", "one that carries a fee or an opponent"),
            ("     or (p_details ? 'opponent' and jsonb_typeof(p_details -> 'opponent') <> 'null') then", " then", "one that carries a fee or an opponent"),
            ("     or not (p_details ?& array['game_type','teams'])\n", "", "the type and the teams"),
            ("     or char_length(label) not between 1 and 60 or label ~ '[[:cntrl:]]'\n", "", "a name of 1 to 60 characters"),
            ("p_expected_updated_at is null or not isfinite(p_expected_updated_at)", "p_expected_updated_at is null", "the moment it was read"),
            ("  details := public.validate_pickup_game_details(p_details);\n",
             "  select * into details from jsonb_populate_record(null::public.games, p_details);\n", "must have a session's parser check the details"),
            ("where t.id = details.team_id and c.is_us) then", "where t.id = details.team_id) then", "an organising team that is not the club's own"),
            ("d where d.id is not null)\n", "d where false)\n", "a team with an id and two teams of one name"),
            ("     or (select count(*) <> count(distinct lower(d.name))\n           from public.session_team_details(p_details -> 'teams') d) then",
             " then", "a team with an id and two teams of one name"),
            ("> 5000000 then", "> 50000000000 then", "a time the app could not read back"),
            ("kick_off := details.start_time at time zone details.timezone;", "kick_off := details.start_time at time zone 'UTC';",
             "in the details' time zone"),
            ("weekday = extract(isodow from kick_off)::smallint,", "weekday = p.weekday,", "the weekday and the clock of the kick-off"),
            ("capacity = coalesce(team_total, details.capacity),", "capacity = details.capacity,", "the sum of the teams' limits"),
            ("  exception when unique_violation then\n    raise exception 'preset_exists' using errcode = 'P0001';\n  end;", "  end;",
             "must refuse a name another preset has"),
            ("      raise exception 'preset_conflict' using errcode = 'P0001';", "      raise exception 'preset_missing' using errcode = 'P0001';",
             "whether the preset was changed meanwhile or is gone"),
            (RETURN, "  return to_jsonb(details);\n", "must answer with the preset as the app reads it"),
            # A write or a read beside the one preset.
            (RETURN, "  delete from public.session_presets p where p.id <> p_preset;\n" + RETURN, "must write nothing but the one preset"),
            (RETURN, "  update public.games g set title = details.title where g.id = p_preset;\n" + RETURN, "must write nothing but the one preset"),
            (RETURN, "  insert into public.audit_log (action) values ('preset');\n" + RETURN, "must write nothing but the one preset"),
            (RETURN, "  perform 1 from public.games g where g.id = p_preset;\n" + RETURN, "must read no session, sign-up, charge or account"),
            (RETURN, "  perform 1 from public.profiles a where a.id = auth.uid();\n" + RETURN, "must read no session, sign-up, charge or account"),
            # The write before a check.
            ("  details := public.validate_pickup_game_details(p_details);\n", "", "must have a session's parser check the details"),
            ("language plpgsql security definer set search_path = '' as $$", "language plpgsql security invoker set search_path = '' as $$",
             "must be SECURITY DEFINER"),
            ("language plpgsql security definer set search_path = '' as $$", "language plpgsql security definer set search_path = public as $$",
             "needs fixed empty search_path"),
        ]
        self.assertEqual(check_sql.check_migrations(self.all), [])
        for old, new, finding in cases:
            with self.subTest(finding=finding, old=old[:50], new=new[-60:]):
                found = self.problems(old, new)
                self.assertTrue(any(finding in problem for problem in found), found[:3] or "no finding")

    def test_the_linter_refuses_anything_beside_the_contract(self):
        cases = [
            (GRANT, GRANT.replace("to authenticated", "to anon"), "privileges may let signed-in accounts execute"),
            (GRANT, GRANT.replace("to authenticated", "to anon, authenticated"), "privileges may let signed-in accounts execute"),
            (GRANT, "", "signed-in accounts must be able to execute exactly this migration's calls"),
            (REVOKE, "", "must revoke PUBLIC/anon/authenticated"),
            (REVOKE, REVOKE.replace("public, anon, authenticated", "anon"), "must revoke PUBLIC/anon/authenticated"),
            ("COMMIT;\n", "grant execute on function public.session_preset_json(uuid) to authenticated;\nCOMMIT;\n", "privileges may let signed-in accounts execute"),
            ("COMMIT;\n", "grant select on table public.session_presets to authenticated;\nCOMMIT;\n", "privileges may let signed-in accounts execute"),
            ("COMMIT;\n", "alter table public.session_presets add column edited_by uuid;\nCOMMIT;\n", "statement is outside the additive contract"),
            ("COMMIT;\n", "create table public.preset_history (id integer);\nCOMMIT;\n", "statement is outside the additive contract"),
            ("COMMIT;\n", "drop function public.save_session_preset(uuid, text, boolean);\nCOMMIT;\n", "statement is outside the additive contract"),
            ("COMMIT;\n", "create or replace function public.delete_session_preset(p_preset uuid) returns jsonb\n"
                          "language sql security definer set search_path = '' as $$ select '{}'::jsonb $$;\nCOMMIT;\n", "is not a function this migration may replace"),
            ("COMMIT;\n", "create function public.preset_other() returns integer\nlanguage sql security definer set search_path = '' as $$ select 1 $$;\nCOMMIT;\n",
             "is not a function this migration may create"),
            ("create function public.update_session_preset(", "create or replace function public.update_session_preset(", "is not a function this migration may replace"),
        ]
        for old, new, finding in cases:
            with self.subTest(finding=finding, old=old[:50], new=new[-60:]):
                found = self.problems(old, new)
                self.assertTrue(any(finding in problem for problem in found), found[:3] or "no finding")

    def test_the_check_script_proves_the_behaviour_and_rolls_back(self):
        script = self.script
        self.assertTrue(script.startswith("-- Owner-run ONLY on an idle disposable project with 0001–0026 installed"))
        self.assertEqual(script.count("BEGIN ISOLATION LEVEL READ COMMITTED;"), 1)
        self.assertTrue(script.rstrip().endswith("ROLLBACK;"))
        self.assertIsNone(re.search(r"^\s*COMMIT\s*;", script, re.M | re.I), "the script must commit nothing")
        self.assertIn("RAISE NOTICE '0026 preset edit smoke passed; rolling back.'", script)
        # What it proves, by the labels of its checks.
        for label in ("the preset is what the details say", "the list answers with the changed preset, and no other",
                      "the session the preset came from is untouched", "another type, no teams and nothing optional",
                      "a refusal changes nothing, and adds no preset", "a preset may take its own name in other capitals",
                      "with a saved venue the preset is on the venue''s clock", "the weekday follows the venue''s clock",
                      "any admin changes any preset", "the preset keeps who made it", "two presets, one session with its two teams"):
            self.assertIn(label, script, label)
        # Each way the call is refused, by the error the app reads.
        refusals = re.findall(r"'(22023|42501|P0001)'(?:,'(\w+)')?", script)
        counts = {}
        for state, message in refusals:
            counts[message or state] = counts.get(message or state, 0) + 1
        self.assertGreaterEqual(counts.get("preset_invalid", 0), 20, counts)
        self.assertGreaterEqual(counts.get("pickup_invalid", 0), 11, counts)
        self.assertEqual((counts.get("preset_conflict"), counts.get("preset_missing"), counts.get("preset_exists")), (1, 1, 1), counts)
        self.assertGreaterEqual(counts.get("preset_forbidden", 0), 3, counts)
        # Everyone who is not an admin: an organiser, a member, a token without an account, and a visitor.
        for who in ("SELECT pg_temp.as_user(102);", "SELECT pg_temp.as_user(104);", "SET LOCAL ROLE anon;",
                    '{"role":"authenticated","app_metadata":{"roles":["admin"]}}'):
            self.assertIn(who, script, who)
        # Every address and account in it is invented.
        self.assertTrue(all(address.endswith("@example.invalid") for address in re.findall(r"[\w.+-]+@[\w.-]+", script)))
        self.assertIn("'preset-edit-' || account_number || '@example.invalid'", script)

    def test_the_guide_and_the_index_name_the_migration(self):
        index = (ROOT / "supabase/README.md").read_text(encoding="utf-8")
        self.assertIn("26. [0026_preset_edit.sql](migrations/0026_preset_edit.sql)", index)
        self.assertIn("[preset edit migration and test guide](0026-preset-edit.md)", index)
        self.assertTrue(re.search(r"\*\*0001 through 0027\*\*", index))
        blocks = re.findall(r"```sql\n(.*?)```", self.guide, re.S)
        self.assertEqual(len(blocks), 2, "the guide holds the preflight and the check, and no other SQL to run")
        self.assertEqual(len(re.findall(r"\bas (\w+)[,;]", blocks[0])), 3)
        self.assertEqual(len(re.findall(r"\bas (\w+)[,;]", blocks[1])), 5)
        for block in blocks:
            self.assertTrue(block.lstrip().startswith("select"), block[:40])
            for word in ("insert", "update", "delete", "create", "alter", "drop", "grant", "revoke"):
                self.assertIsNone(re.search(rf"\b{word}\b", block.replace("'INSERT', 'UPDATE', 'DELETE'", "").replace("update_session_preset", "")), word)
        # What the check reads is in the migration, word for word.
        for needle in ("public.is_admin() is not true", "p.updated_at = p_expected_updated_at"):
            self.assertIn(f"position('{needle}'", blocks[1])
            self.assertIn(needle, self.sql)
        for name in ("update_session_preset", "preset_forbidden", "preset_invalid", "pickup_invalid", "preset_conflict", "preset_missing", "preset_exists"):
            self.assertIn(f"`{name}`", self.guide, name)
        self.assertIn("[0026_preset_edit_smoke.sql](tests/0026_preset_edit_smoke.sql)", self.guide)
        self.assertIn("`0026 preset edit smoke passed; rolling back.`", self.guide)


if __name__ == "__main__":
    unittest.main()
