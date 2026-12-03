#!/usr/bin/env python3
"""TEMPORARY (development only; in no pull request): run the SQL that supabase/0007-league-link.md
gives the owner, against an empty scratch database, at the moments the guide says to run it."""
import pathlib
import re
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent


def main():
    database = sys.argv[1]
    blocks = re.findall(r"```sql\n(.*?)```", (ROOT / "supabase" / "0007-league-link.md").read_text(encoding="utf-8"), re.S)
    if len(blocks) != 2:
        print(f"VERDICT db-guide FAIL the guide has {len(blocks)} SQL blocks, expected the preflight and the check")
        return 0

    def psql(*args):
        done = subprocess.run(["psql", database, "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", *args], capture_output=True, text=True)
        return done.returncode, done.stdout.strip(), done.stderr.strip()[-600:]

    migrations = sorted((ROOT / "supabase" / "migrations").glob("0*.sql"))
    for migration in migrations[:6]:
        code, _, errors = psql("-f", str(migration))
        if code:
            print(f"VERDICT db-guide FAIL {migration.name} did not apply: {errors}")
            return 0
    results = []
    code, before, errors = psql("-c", blocks[0])
    results.append(("preflight with 0001-0006 installed", code, before, errors, before.split("|")[:4] == ["t"] * 4))
    code, _, errors = psql("-f", str(migrations[6]))
    results.append(("0007 applied", code, "", errors, code == 0))
    code, after, errors = psql("-c", blocks[1])
    results.append(("the check after applying", code, after, errors, after.split("|") == ["t"] * 8))
    code, again, errors = psql("-c", blocks[0])
    results.append(("preflight again, with 0007 installed, says it is installed", code, again, errors,
                    again.split("|")[:4] == ["t", "t", "t", "f"]))
    # The 0008 guide, where the tree has it: its preflight with 0001-0007 installed, 0008, its check, its preflight again.
    guide8 = ROOT / "supabase" / "0008-session-presets.md"
    if guide8.is_file() and len(migrations) >= 8:
        blocks8 = re.findall(r"```sql\n(.*?)```", guide8.read_text(encoding="utf-8"), re.S)
        if len(blocks8) != 2:
            results.append((f"the 0008 guide has {len(blocks8)} SQL blocks, expected two", 1, "", "", False))
        else:
            code, before8, errors = psql("-c", blocks8[0])
            results.append(("0008 preflight with 0001-0007 installed", code, before8, errors, before8.split("|") == ["t"] * 4))
            code, _, errors = psql("-f", str(migrations[7]))
            results.append(("0008 applied", code, "", errors, code == 0))
            code, after8, errors = psql("-c", blocks8[1])
            results.append(("the 0008 check after applying", code, after8, errors, after8.split("|") == ["t"] * 7))
            code, again8, errors = psql("-c", blocks8[0])
            results.append(("0008 preflight again says it is installed", code, again8, errors, again8.split("|") == ["t", "t", "t", "f"]))
    for label, code, output, errors, fine in results:
        print(f"GUIDE {label}: {'ok' if fine else 'NOT AS THE GUIDE SAYS'} | psql exit {code} | {output or errors}")
    print("VERDICT db-guide " + (f"PASS the guides' queries answer as the guides say ({len(results)} checks)" if all(item[4] for item in results) else "FAIL"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
