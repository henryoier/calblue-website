"""The database runner, tested without a database: a stand-in executable plays psql."""

import io
import json
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path

import datetime
import re

from scripts.run_db_tests import (CONTRACT_FIXTURES, CONTRACT_FUNCTIONS, CONTRACT_MARK, CONTRACT_SOURCES, GATE,
                                  contract_draft,
                                  OPT_IN_OFF, OPT_IN_ON,
                                  RACE_FIXTURES, Failure, as_api, as_caller, check_local, contract_calls,
                                  contract_facts, contract_preset, main, migrations, race_id, scripts_for)


ROOT = Path(__file__).resolve().parents[1]
LOCAL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres"

# Behaves like psql for the handful of things the runner asks. Its state lives in a JSON file:
# which files were run (in order), how many accounts exist, and which faults to inject.
STAND_IN = r'''
import json, pathlib, sys
args = sys.argv[1:]
if any("pg_advisory" in argument for argument in args):
    # The gate holder or one of the simultaneous callers of the race command. Many of these run
    # at the same moment, so they read the fault list (written once) and never the state file.
    faults = json.loads(pathlib.Path(__file__).with_name("faults.json").read_text())
    caller = any("pg_advisory_lock_shared" in argument for argument in args)
    if caller and "race callers fail" in faults:
        sys.stderr.write("ERROR:  deadlock detected\n")
        sys.exit(3)
    if not caller and "race gate fails" in faults:
        sys.stderr.write("ERROR:  only 3 of 20 callers reached the gate\n")
        sys.exit(3)
    sys.exit(0)
state_path = pathlib.Path(__file__).with_name("state.json")
state = json.loads(state_path.read_text())
faults = state["faults"]
code, out, err = 0, "", ""
if "-c" in args:
    sql = args[args.index("-c") + 1]
    if "to_regclass('auth.users') is not null" in sql:
        out = "false" if "not_supabase" in faults else "true"
    elif "to_regclass('public.profiles') is null" in sql:
        out = "true" if not state["applied"] and not state["accounts"] and "not_empty" not in faults else "false"
    elif "count(*) from auth.users" in sql:
        out = str(state["accounts"])
    elif "from pg_locks" in sql:
        out = "0" if "race gate never held" in faults else "1"
    elif "current_date::text" in sql:
        out = "2026-12-01"
    elif "from public.session_guests where player_id" in sql:
        import hashlib
        out = "c" * 64 if "contract secret stored raw" in faults else hashlib.sha256(b"c" * 64).hexdigest()
    elif "p.proargnames" in sql:
        names = [name for name in sql.split("array[")[1].split("]")[0].replace("'", "").split(",")]
        if "contract function missing" in faults:
            names.remove("finalise_session")
        out = json.dumps({name: ["p_session"] for name in names})
    elif "'contract-'" in sql:
        state["log"].append("contract fixtures")
        if "contract fixtures fail" in faults:
            code, err = 3, "ERROR:  null value in column violates not-null constraint"
    elif "CONTRACT:" in sql:
        state["log"].append("contract call")
        if "contract call fails" in faults:
            code, err = 3, "ERROR:  session_forbidden"
        elif "contract silent" in faults:
            out = '{"role": "anon"}'
        elif "contract not json" in faults:
            out = '{"role": "anon"}\nCONTRACT:not json'
        else:
            out = '{"role": "anon"}\nCONTRACT:{"answered": true}'
    elif "insert into auth.users" in sql:
        state["log"].append("race fixtures")
        if "race fixtures fail" in faults:
            code, err = 3, "ERROR:  duplicate key value violates unique constraint"
    elif "count(distinct r.registered_at)" in sql:
        out = "3|18|18" if "race double seat" in faults else "2|19|19"
    elif "from public.charges c" in sql:
        out = "locked|6|30.00" if "race double charge" in faults else "locked|3|15.00"
    else:
        code, err = 3, "ERROR:  unexpected query"
else:
    path = pathlib.Path(args[args.index("-f") + 1])
    name, text = path.name, path.read_text()
    if path.parent.name == "migrations":
        state["log"].append("apply " + name)
        if "break " + name in faults:
            code, err = 3, "psql:" + name + ":7: ERROR:  relation already exists"
        else:
            state["applied"].append(name)
    elif name == "seed.sql":
        opted_in = any(line.startswith("SET LOCAL calblue.seed_confirmation = 'disposable") for line in text.splitlines())
        if opted_in or "seed_guard_off" in faults:
            state["log"].append("seed with opt-in" if opted_in else "seed unguarded")
            if not state["accounts"]:
                state["accounts"] = 6
        else:
            state["log"].append("seed refused")
            code, err = 3, "psql:seed.sql:60: ERROR:  seed_disposable_confirmation_required"
    elif name == "seed_verify.sql":
        state["log"].append("verify")
        state["verified"] += 1
        value = "b" * 32 if "seed_rewrites" in faults and state["verified"] > 1 else "a" * 32
        out = "{}\n\n\n" + value + "|Fixture and read-access assertions passed; compare this fingerprint across the seed rerun."
    else:
        state["log"].append("check " + name)
        if "error " + name in faults:
            code, err = 3, "psql:" + name + ":41: ERROR:  core smoke assertion failed: capacity is enforced"
        elif "silent " + name not in faults:
            err = "psql:" + name + ":9: NOTICE:  Synthetic assertions passed; rolling back all test changes."
        if "leak " + name in faults:
            state["accounts"] += 1
state_path.write_text(json.dumps(state))
sys.stdout.write(out + ("\n" if out else ""))
sys.stderr.write(err + ("\n" if err else ""))
sys.exit(code)
'''


# Behaves like Node for the contract command: reads the script from standard input and reports on
# every answer it was handed, the way scripts/contract_harness.js does.
STAND_IN_NODE = r'''
import json, pathlib, re, sys
faults = json.loads(pathlib.Path(__file__).with_name("faults.json").read_text())
script = sys.stdin.read()
if "contract harness crashes" in faults:
    sys.stderr.write("ReferenceError: createSessionService is not defined\n")
    sys.exit(1)
samples = json.loads(re.search(r"^const SAMPLES = (.*);$", script, re.M).group(1))
names = [name for name in samples if name != "options"]
if "contract unread" in faults:
    names.remove("guest")
records = [{"sample": name, "problems": []} for name in names]
if "contract screen refuses" in faults:
    records[0]["problems"] = ["the screen code refused the answer (load_failed)"]
if "contract misread" in faults:
    records[1]["problems"] = ["read wrongly: no names for a signed-out visitor"]
sys.stdout.write(json.dumps(records))
'''


class Scratch:
    """A repository with four migrations, their checks and a seed, plus the stand-in psql."""

    def __init__(self, directory, faults=()):
        self.root = Path(directory)
        tests = self.root / "supabase" / "tests"
        (self.root / "supabase" / "migrations").mkdir(parents=True)
        tests.mkdir()
        for name in ("0001_core.sql", "0002_money.sql", "0003_rls.sql", "0004_player_verification.sql"):
            (self.root / "supabase" / "migrations" / name).write_text("select 1;\n", encoding="utf-8")
        for name in ("0001_core_smoke.sql", "0001_core_isolation_smoke.sql", "0002_money_smoke.sql",
                     "0003_rls_smoke.sql", "0004_player_verification_smoke.sql", "seed_verify.sql"):
            (tests / name).write_text("select 1;\n", encoding="utf-8")
        self.seed = self.root / "supabase" / "seed.sql"
        self.seed.write_text(f"BEGIN;\nSET LOCAL calblue.seed_confirmation = '';\n{OPT_IN_OFF}\nCOMMIT;\n",
                             encoding="utf-8")
        tools = self.root / "tools"
        tools.mkdir()
        (tools / "stand_in_psql.py").write_text(textwrap.dedent(STAND_IN), encoding="utf-8")
        (tools / "faults.json").write_text(json.dumps(list(faults)), encoding="utf-8")
        self.state = tools / "state.json"
        self.state.write_text(json.dumps(
            {"applied": [], "accounts": 0, "verified": 0, "log": [], "faults": list(faults)}), encoding="utf-8")
        self.psql = tools / "psql"
        self.psql.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{tools / "stand_in_psql.py"}" "$@"\n',
                             encoding="utf-8")
        self.psql.chmod(0o755)
        # The contract command also runs the app's own modules through Node.
        (tools / "stand_in_node.py").write_text(textwrap.dedent(STAND_IN_NODE), encoding="utf-8")
        self.node = tools / "node"
        self.node.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{tools / "stand_in_node.py"}" "$@"\n',
                             encoding="utf-8")
        self.node.chmod(0o755)
        for name in (*CONTRACT_SOURCES, "scripts/contract_harness.js"):
            (self.root / name).parent.mkdir(parents=True, exist_ok=True)
            (self.root / name).write_text("export const placeholder = 1;\n", encoding="utf-8")

    def run(self, command, url=LOCAL, node=None):
        out = io.StringIO()
        code = main([command, "--db-url", url, "--psql", str(self.psql), "--root", str(self.root),
                     "--node", str(node or self.node)], out=out)
        return code, out.getvalue()

    @property
    def log(self):
        return json.loads(self.state.read_text())["log"]


class RunnerTests(unittest.TestCase):
    def scratch(self, *faults):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        return Scratch(directory.name, faults)

    # ---- smoke

    def test_each_migration_is_followed_by_its_own_checks(self):
        scratch = self.scratch()
        code, text = scratch.run("smoke")
        self.assertEqual(code, 0, text)
        self.assertEqual(scratch.log, [
            "apply 0001_core.sql", "check 0001_core_isolation_smoke.sql", "check 0001_core_smoke.sql",
            "apply 0002_money.sql", "check 0002_money_smoke.sql",
            "apply 0003_rls.sql", "check 0003_rls_smoke.sql",
            "apply 0004_player_verification.sql", "check 0004_player_verification_smoke.sql"])
        self.assertIn("ok    check 0003_rls_smoke.sql: Synthetic assertions passed; rolling back all test changes.", text)
        self.assertIn("run_db_tests: ok — smoke: 4 migrations applied to an empty database, 5 check scripts passed", text)

    def test_a_failing_check_stops_the_run_and_shows_the_database_error(self):
        scratch = self.scratch("error 0002_money_smoke.sql")
        code, text = scratch.run("smoke")
        self.assertEqual(code, 1)
        self.assertIn("run_db_tests: FAILED — 0002_money_smoke.sql failed (psql exit 3)", text)
        self.assertIn("core smoke assertion failed: capacity is enforced", text)
        self.assertNotIn("apply 0003_rls.sql", scratch.log)

    def test_a_check_must_announce_that_it_passed_and_rolls_back(self):
        scratch = self.scratch("silent 0001_core_smoke.sql")
        code, text = scratch.run("smoke")
        self.assertEqual(code, 1)
        self.assertIn("0001_core_smoke.sql ended without saying that its checks passed", text)

    def test_a_check_that_leaves_an_account_behind_fails(self):
        scratch = self.scratch("leak 0003_rls_smoke.sql")
        code, text = scratch.run("smoke")
        self.assertEqual(code, 1)
        self.assertIn("0003_rls_smoke.sql left 1 account(s) behind", text)

    def test_a_migration_that_does_not_apply_fails(self):
        scratch = self.scratch("break 0002_money.sql")
        code, text = scratch.run("smoke")
        self.assertEqual(code, 1)
        self.assertIn("0002_money.sql did not apply (psql exit 3)", text)
        self.assertIn("relation already exists", text)

    def test_a_migration_without_a_check_fails_before_anything_is_applied(self):
        scratch = self.scratch()
        (scratch.root / "supabase" / "migrations" / "0005_pickup_games.sql").write_text("select 1;\n")
        code, text = scratch.run("smoke")
        self.assertEqual(code, 1)
        self.assertIn("0005_pickup_games.sql has no check in supabase/tests/0005_*.sql", text)
        self.assertEqual(scratch.log, [])

    def test_only_an_empty_supabase_database_is_accepted(self):
        for fault, message in (("not_empty", "the database is not empty"),
                               ("not_supabase", "does not look like a Supabase project")):
            for command in ("smoke", "seed", "race"):
                scratch = self.scratch(fault)
                code, text = scratch.run(command)
                self.assertEqual(code, 1)
                self.assertIn(message, text)
                self.assertEqual(scratch.log, [], f"{command} with {fault} must not run any file")

    # ---- where it may run

    def test_only_a_database_on_this_machine_is_touched(self):
        for url in ("postgresql://postgres:x@db.abcdefghijklmnop.supabase.co:5432/postgres",
                    "postgresql://postgres:x@10.0.0.5:5432/postgres",
                    "postgresql://postgres:x@127.0.0.1:5432/postgres?host=db.example.org",
                    "postgresql://postgres:x@localhost/postgres?hostaddr=10.0.0.5",
                    "postgresql:///postgres?service=production",
                    "mysql://root@127.0.0.1/app"):
            scratch = self.scratch()
            code, text = scratch.run("seed", url)
            self.assertEqual(code, 1, url)
            self.assertIn("run_db_tests: FAILED", text)
            self.assertEqual(scratch.log, [], f"{url} must be refused before psql starts")
        for url in (LOCAL, "postgres://postgres:x@localhost:5432/postgres", "postgresql://postgres:x@[::1]:5432/postgres"):
            check_local(url)
        with self.assertRaises(Failure):
            check_local("postgresql://postgres:x@127.0.0.1.example.org/postgres")

    def test_a_missing_psql_is_reported(self):
        scratch = self.scratch()
        out = io.StringIO()
        code = main(["smoke", "--db-url", LOCAL, "--psql", str(scratch.root / "no-psql"), "--root", str(scratch.root)], out=out)
        self.assertEqual(code, 1)
        self.assertIn("was not found", out.getvalue())

    # ---- seed

    def test_seed_is_refused_then_installed_once_then_left_alone(self):
        scratch = self.scratch()
        code, text = scratch.run("seed")
        self.assertEqual(code, 0, text)
        self.assertEqual(scratch.log, [
            "apply 0001_core.sql", "apply 0002_money.sql", "apply 0003_rls.sql",
            "seed refused", "seed with opt-in", "verify", "seed with opt-in", "verify",
            "apply 0004_player_verification.sql"])
        self.assertIn("seed.sql as committed is refused and writes nothing", text)
        self.assertIn("seed.sql with the opt-in line enabled: 6 demo accounts", text)
        self.assertIn("apply 0004_player_verification.sql over the seeded data", text)
        self.assertEqual(scratch.seed.read_text().count(OPT_IN_ON), 1, "the repository's seed stays opted out")
        self.assertIn(OPT_IN_OFF, scratch.seed.read_text())

    def test_a_second_seed_run_that_changes_data_fails(self):
        scratch = self.scratch("seed_rewrites")
        code, text = scratch.run("seed")
        self.assertEqual(code, 1)
        self.assertIn("the second seed run changed the data: fingerprint " + "a" * 32 + " became " + "b" * 32, text)

    def test_a_seed_that_runs_without_its_opt_in_fails(self):
        scratch = self.scratch("seed_guard_off")
        code, text = scratch.run("seed")
        self.assertEqual(code, 1)
        self.assertIn("the seed must refuse to run without its opt-in line", text)

    def test_the_opt_in_line_must_be_there_exactly_once_and_commented_out(self):
        for change in (lambda text: text.replace(OPT_IN_OFF, ""),
                       lambda text: text.replace(OPT_IN_OFF, OPT_IN_ON),
                       lambda text: text + OPT_IN_OFF + "\n"):
            scratch = self.scratch()
            scratch.seed.write_text(change(scratch.seed.read_text()), encoding="utf-8")
            code, text = scratch.run("seed")
            self.assertEqual(code, 1)
            self.assertIn("must hold its opt-in line exactly once, commented out", text)
            self.assertEqual(scratch.log, [])

    def test_a_later_migration_that_fails_over_data_is_reported(self):
        scratch = self.scratch("break 0004_player_verification.sql")
        code, text = scratch.run("seed")
        self.assertEqual(code, 1)
        self.assertIn("0004_player_verification.sql did not apply over the seeded data", text)

    # ---- race

    def test_race_applies_every_migration_then_makes_both_sets_of_simultaneous_calls(self):
        scratch = self.scratch()
        code, text = scratch.run("race")
        self.assertEqual(code, 0, text)
        self.assertEqual(scratch.log, ["apply 0001_core.sql", "apply 0002_money.sql", "apply 0003_rls.sql",
                                       "apply 0004_player_verification.sql", "race fixtures"])
        self.assertIn("ok    20 simultaneous sign-ups for the last place: 1 seated, 19 queued, "
                      "each in a position of their own", text)
        self.assertIn("ok    5 simultaneous finishes of one session: 3 charges of $5.00, written once", text)
        self.assertIn("run_db_tests: ok — race: 4 migrations applied; 20 simultaneous sign-ups filled exactly "
                      "the one free place; 5 simultaneous finishes charged once", text)

    def test_race_fails_when_a_second_player_gets_the_last_place(self):
        code, text = self.scratch("race double seat").run("race")
        self.assertEqual(code, 1)
        self.assertIn("sign-up race: expected 2|19|19 (places taken | waiting | distinct queue positions), "
                      "found 3|18|18", text)
        self.assertNotIn("simultaneous finishes", text)

    def test_race_fails_when_the_charges_are_written_twice(self):
        code, text = self.scratch("race double charge").run("race")
        self.assertEqual(code, 1)
        self.assertIn("finish race: expected locked|3|15.00 (status | charges | total), found locked|6|30.00", text)

    def test_race_fails_when_a_simultaneous_call_errors(self):
        code, text = self.scratch("race callers fail").run("race")
        self.assertEqual(code, 1)
        self.assertIn("sign-up race: 20 of 20 simultaneous calls failed", text)
        self.assertIn("deadlock detected", text)

    def test_race_fails_when_the_callers_did_not_start_together(self):
        code, text = self.scratch("race gate fails").run("race")
        self.assertEqual(code, 1)
        self.assertIn("sign-up race: the 20 callers did not all start together", text)
        self.assertIn("only 3 of 20 callers reached the gate", text)

    def test_race_fails_when_the_gate_is_never_held(self):
        code, text = self.scratch("race gate never held").run("race")
        self.assertEqual(code, 1)
        self.assertIn("sign-up race: the gate that starts the callers together was never held", text)

    def test_race_fails_when_its_fixtures_do_not_install(self):
        code, text = self.scratch("race fixtures fail").run("race")
        self.assertEqual(code, 1)
        self.assertIn("the race fixtures did not install (psql exit 3)", text)
        self.assertIn("duplicate key value", text)

    def test_contract_asks_every_call_and_runs_the_screens_code_over_each_answer(self):
        scratch = self.scratch()
        code, text = scratch.run("contract")
        self.assertEqual(code, 0, text)
        self.assertEqual(scratch.log[:5], ["apply 0001_core.sql", "apply 0002_money.sql", "apply 0003_rls.sql",
                                           "apply 0004_player_verification.sql", "contract fixtures"])
        self.assertEqual(scratch.log[5:], ["contract call"] * 99)
        self.assertIn("ok    99 calls answered by the database, as signed out, a member, a parent and an admin", text)
        self.assertIn("ok    98 answers accepted and read correctly by the code the screens use, "
                      "each call sent with the parameter names the database function has", text)
        self.assertIn("run_db_tests: ok — contract: 4 migrations applied; 99 database answers, "
                      "each accepted by the screens' own code", text)

    def test_contract_can_save_the_answers_it_was_given(self):
        scratch = self.scratch()
        saved = scratch.root / "answers.json"
        out = io.StringIO()
        code = main(["contract", "--db-url", LOCAL, "--psql", str(scratch.psql), "--root", str(scratch.root),
                     "--node", str(scratch.node), "--save", str(saved)], out=out)
        self.assertEqual(code, 0, out.getvalue())
        written = json.loads(saved.read_text(encoding="utf-8"))
        self.assertEqual(len(written["samples"]), 99)
        self.assertEqual(written["samples"]["list.signed_out"], {"answered": True})
        self.assertEqual(written["facts"]["today"], "2026-12-01")
        self.assertEqual(written["facts"]["open"], race_id(3001))

    def test_contract_fails_when_the_database_refuses_a_call(self):
        code, text = self.scratch("contract call fails").run("contract")
        self.assertEqual(code, 1)
        self.assertIn("contract call list.signed_out failed in the database (psql exit 3)", text)
        self.assertIn("session_forbidden", text)

    def test_contract_fails_when_a_call_gives_no_answer_or_not_json(self):
        code, text = self.scratch("contract silent").run("contract")
        self.assertEqual(code, 1)
        self.assertIn("contract call list.signed_out returned 0 answers, expected one", text)
        code, text = self.scratch("contract not json").run("contract")
        self.assertEqual(code, 1)
        self.assertIn("contract call list.signed_out did not return JSON", text)

    def test_contract_fails_when_the_screens_refuse_or_misread_an_answer(self):
        code, text = self.scratch("contract screen refuses", "contract misread").run("contract")
        self.assertEqual(code, 1)
        self.assertIn("2 of 98 database answers are not what the screens accept", text)
        self.assertIn("    list.signed_out: the screen code refused the answer (load_failed)", text)
        self.assertIn("    detail.signed_out: read wrongly: no names for a signed-out visitor", text)

    def test_contract_fails_when_an_answer_is_never_read_by_screen_code(self):
        code, text = self.scratch("contract unread").run("contract")
        self.assertEqual(code, 1)
        self.assertIn("no screen code read these answers: guest", text)

    def test_contract_fails_when_the_harness_stops_or_node_is_missing(self):
        code, text = self.scratch("contract harness crashes").run("contract")
        self.assertEqual(code, 1)
        self.assertIn("the contract harness stopped (exit 1)", text)
        self.assertIn("createSessionService is not defined", text)
        scratch = self.scratch()
        code, text = scratch.run("contract", node=scratch.root / "tools" / "no-such-node")
        self.assertEqual(code, 1)
        self.assertIn("was not found; the contract check runs the app's own JavaScript and needs Node", text)

    def test_contract_fails_when_a_function_the_screens_call_is_not_in_the_database(self):
        code, text = self.scratch("contract function missing").run("contract")
        self.assertEqual(code, 1)
        self.assertIn("the database has no function named finalise_session", text)

    def test_contract_fails_when_a_phones_secret_is_stored_as_it_was_sent(self):
        code, text = self.scratch("contract secret stored raw").run("contract")
        self.assertEqual(code, 1)
        self.assertIn("the phone's secret is not stored as its SHA-256 hash", text)

    def test_contract_fails_when_its_fixtures_do_not_install(self):
        scratch = self.scratch("contract fixtures fail")
        code, text = scratch.run("contract")
        self.assertEqual(code, 1)
        self.assertIn("the contract fixtures did not install (psql exit 3)", text)
        self.assertNotIn("contract call", scratch.log)

    def test_a_contract_call_runs_signed_out_or_as_one_account_and_prints_one_marked_line(self):
        signed_out = as_api(None, [], "select 1")
        self.assertIn("set local role anon;", signed_out)
        self.assertNotIn('"sub"', signed_out)
        admin = as_api(31, ["admin"], "select 1")
        self.assertIn(f'"sub": "{race_id(31)}"', admin)
        self.assertIn('"roles": ["admin"]', admin)
        self.assertIn("set local role authenticated;", admin)
        for call in (signed_out, admin):
            self.assertTrue(call.startswith("begin; ") and call.endswith(" commit;"), call)
        calls = contract_calls(datetime.date(2026, 12, 1))
        self.assertEqual(len(calls), 99)
        self.assertEqual(len({name for name, *_ in calls}), 99)
        for name, account, roles, statement in calls:
            self.assertEqual(statement.count(f"'{CONTRACT_MARK}' ||"), 1, name)
            # One line per answer: raw line breaks are removed from the JSON text.
            self.assertIn("E'\\n', '')", statement, name)
            self.assertIn(roles, ([], ["admin"]), name)
        facts = contract_facts(datetime.date(2026, 12, 1))
        self.assertEqual((facts["from"], facts["to"]), ("2026-10-22", "2027-01-10"))
        report = next(statement for name, _, _, statement in calls if name == "report")
        self.assertIn("date '2026-10-22', date '2027-01-10'", report)

    def test_the_contract_covers_every_database_function_and_table_the_screens_use(self):
        statements = " ".join(statement for _, _, _, statement in contract_calls(datetime.date(2026, 12, 1)))
        sessions = (ROOT / "app/js/sessions.js").read_text(encoding="utf-8")
        called = set(re.findall(r'(?:call|staffChange|change)\("([a-z_]+)"', sessions))
        self.assertEqual(called, {"list_sessions", "session_detail", "sign_up_for_session", "cancel_session_sign_up",
                                  "sign_up_by_name", "cancel_sign_up_by_name", "list_sessions_to_finish",
                                  "attendance_report", "mark_session_attendance", "add_session_player",
                                  "move_session_player", "preview_session_charges", "finalise_session"})
        managing = {"list_managed_sessions", "pickup_game_options", "save_pickup_game"}
        league = set(re.findall(r'(?:call|change)\("([a-z_]+)"', (ROOT / "app/js/league.js").read_text(encoding="utf-8")))
        self.assertEqual(league, {"link_league_player"})
        presets = set(re.findall(r'call\("([a-z_]+)"', (ROOT / "app/js/presets.js").read_text(encoding="utf-8")))
        self.assertEqual(presets, {"list_session_presets", "save_session_preset", "delete_session_preset", "update_session_preset"})
        photographers = set(re.findall(r'call\("([a-z_]+)"', (ROOT / "app/js/photographers.js").read_text(encoding="utf-8")))
        self.assertEqual(photographers, {"photographer_status", "request_photographer", "list_photographers", "set_photographer",
                                         "decline_photographer_request"})
        gallery = set(re.findall(r'call\("([a-z_]+)"', (ROOT / "app/js/gallery.js").read_text(encoding="utf-8")))
        self.assertEqual(gallery, {"list_gallery_albums_to_manage", "save_gallery_album", "set_gallery_album_published", "delete_gallery_album",
                                   "list_gallery_photos", "reserve_gallery_photos", "confirm_gallery_photos",
                                   "remove_gallery_photos", "forget_gallery_photos",
                                   "list_gallery_imports", "request_gallery_import", "stop_gallery_import"})
        for name in sorted(called | managing | league | presets | photographers | gallery):
            self.assertIn(f"public.{name}(", statements, name)
        self.assertEqual(set(CONTRACT_FUNCTIONS), called | managing | league | presets | photographers | gallery)
        tables = set(re.findall(r'client\.from\("([a-z_]+)"\)', sessions + (ROOT / "app/js/fees.js").read_text(encoding="utf-8")))
        tables |= set(re.findall(r'client\.from\("([a-z_]+)"\)', (ROOT / "app/js/admins.js").read_text(encoding="utf-8")))
        self.assertEqual(tables, {"players", "fee_schedules", "profiles"})
        for table in sorted(tables):
            self.assertIn(f"from public.{table} ", statements, table)
            self.assertIn(f"update public.{table} set" if table == "profiles" else f"insert into public.{table}(", statements, table)
        harness = (ROOT / "scripts/contract_harness.js").read_text(encoding="utf-8")
        for name, *_ in contract_calls(datetime.date(2026, 12, 1)):
            self.assertIn(f'"{name}"' if name != "options" else "SAMPLES.options", harness, name)

    def test_the_contract_saves_the_draft_of_a_league_fixture_twelve_days_ahead(self):
        fixture, details = contract_draft(datetime.date(2026, 12, 1))
        self.assertEqual(fixture["startsAt"], "2026-12-13T01:00:00Z")
        self.assertEqual((details["gather_time"], details["start_time"]), ("2026-12-13T00:30:00Z", "2026-12-13T01:00:00Z"))
        self.assertEqual(details["title"], f'{fixture["home"]["name"]} vs {fixture["away"]["name"]}')
        self.assertEqual(details["game_type"], "friendly")
        self.assertEqual(set(details), {"team_id", "venue_id", "title", "field_label", "timezone", "gather_time", "start_time",
                                        "end_time", "capacity", "registration_opens_at", "registration_closes_at", "kit_color",
                                        "notes", "game_type", "teams"})
        facts = contract_facts(datetime.date(2026, 12, 1))
        self.assertEqual(facts["draft_details"], details)
        self.assertEqual(facts["now_ms"], 1796126400000)
        calls = {name: statement for name, _, _, statement in contract_calls(datetime.date(2026, 12, 1))}
        self.assertIn("public.save_pickup_game(null, null, '" + json.dumps(details) + "'::jsonb)", calls["draft.save"])
        # The game with two teams in the fixtures kicks off two hours after this one, so they are two games.
        self.assertIn("interval '2 days'", CONTRACT_FIXTURES)
        self.assertEqual(list(calls)[-2:], ["draft.save", "draft.listed"])

    def test_the_contract_changes_a_preset_with_the_details_the_app_sends(self):
        form, sent = contract_preset(datetime.date(2026, 12, 1))
        # What the form hands over: a session's details as they were typed, the type, and the teams without an id.
        self.assertEqual((form["type"], form["details"]["capacity"], form["details"]["opponent"]), ("friendly", 5, "Example FC"))
        self.assertEqual(form["teams"], [{"id": None, "name": "Black", "capacity": 3, "outside": False},
                                         {"id": None, "name": "Visitors", "capacity": 4, "outside": True}])
        # What the database is sent: a session's details with the type and the teams; no fee, no opponent, no team id; the teams' sum.
        self.assertEqual(set(sent), {"team_id", "venue_id", "title", "field_label", "timezone", "gather_time", "start_time",
                                     "end_time", "capacity", "registration_opens_at", "registration_closes_at", "kit_color",
                                     "notes", "address", "game_type", "teams"})
        self.assertEqual((sent["capacity"], sent["game_type"]), (7, "friendly"))
        self.assertEqual(sent["teams"], [{"name": "Black", "capacity": 3, "outside": False}, {"name": "Visitors", "capacity": 4, "outside": True}])
        self.assertEqual((sent["gather_time"], sent["start_time"], sent["end_time"], sent["registration_closes_at"]),
                         ("2026-12-10T03:30:00Z", "2026-12-10T04:00:00Z", "2026-12-10T05:40:00Z", "2026-12-10T03:00:00Z"))
        for key in set(sent) - {"capacity", "game_type", "teams"}:
            self.assertEqual(sent[key], form["details"][key], key)
        facts = contract_facts(datetime.date(2026, 12, 1))
        self.assertEqual((facts["preset_form"], facts["preset_details"]), (form, sent))
        calls = {name: statement for name, _, _, statement in contract_calls(datetime.date(2026, 12, 1))}
        self.assertIn("public.update_session_preset((listed.preset ->> 'id')::uuid, (listed.preset ->> 'updated_at')::timestamptz, "
                      "'Friday game', '" + json.dumps(sent) + "'::jsonb)", calls["preset.update"])
        # It is changed after the list was read, and before it is deleted: the list still holds the preset under its first name.
        names = list(calls)
        self.assertEqual(names[names.index("preset.list"):names.index("preset.delete") + 1], ["preset.list", "preset.update", "preset.delete"])
        harness = (ROOT / "scripts/contract_harness.js").read_text(encoding="utf-8")
        self.assertIn("canonical(sent.p_details) === canonical(FACTS.preset_details)", harness)
        self.assertIn("pickupPresetDetails(FACTS.preset_form.details, { type: FACTS.preset_form.type, teams: FACTS.preset_form.teams, options })", harness)

    def test_contract_fixtures_hold_an_open_a_played_and_a_cancelled_session(self):
        self.assertIn("generate_series(31,36)", CONTRACT_FIXTURES)
        for wanted in ("'pickup','Evening pickup'", "'training','Team training'", "'cancelled','Field closed'",
                       "interval '7 days 19 hours'",
                       "'Guest Example'", "'Lee Example',current_date - 3000", "'Contract pickup fee','pickup',5",
                       "'friendly','League game vs Example FC'", "1,'Black',2", "2,'White',2"):
            self.assertIn(wanted, CONTRACT_FIXTURES, wanted)

    def test_a_simultaneous_caller_acts_as_one_signed_in_account_in_one_transaction(self):
        call = as_caller(7, ["admin"], "select 1")
        self.assertTrue(call.startswith("begin; select set_config('request.jwt.claims', '"))
        self.assertTrue(call.endswith("', true); set local role authenticated; select 1; commit;"))
        claims = json.loads(call.split("'request.jwt.claims', '")[1].split("', true)")[0])
        self.assertEqual(claims, {"sub": race_id(7), "role": "authenticated", "app_metadata": {"roles": ["admin"]}})
        self.assertNotIn("'", json.dumps(claims))
        self.assertRegex(race_id(7), r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$")

    def test_race_fixtures_leave_one_place_and_three_present_players(self):
        self.assertIn("generate_series(1,24)", RACE_FIXTURES)
        self.assertIn("'published',2)", RACE_FIXTURES)
        self.assertEqual(RACE_FIXTURES.count("insert into public.game_registrations"), 2)
        self.assertIn("generate_series(22,24)", RACE_FIXTURES)
        self.assertIn("'present'", RACE_FIXTURES)
        self.assertEqual(GATE, 4242)

    # ---- the real repository

    def test_every_real_migration_has_a_check_and_the_real_seed_is_opted_out(self):
        ordered = migrations(ROOT)
        self.assertEqual([path.name for _, path in ordered][:3], ["0001_core.sql", "0002_money.sql", "0003_rls.sql"])
        self.assertEqual([number for number, _ in ordered], [f"{index:04d}" for index in range(1, len(ordered) + 1)])
        for number, path in ordered:
            self.assertTrue(scripts_for(ROOT, number), f"{path.name} has no check in supabase/tests")
        seed = (ROOT / "supabase" / "seed.sql").read_text(encoding="utf-8")
        self.assertEqual(seed.count(OPT_IN_OFF), 1)
        self.assertEqual(seed.count(OPT_IN_ON), 1)
        verify = (ROOT / "supabase" / "tests" / "seed_verify.sql").read_text(encoding="utf-8")
        # The runner finds the fingerprint by this column and this sentence; keep them in step.
        self.assertIn("AS dataset_fingerprint", verify)
        self.assertIn("'Fixture and read-access assertions passed", verify)

if __name__ == "__main__":
    unittest.main()
