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
    # The 0009 guide, where the tree has it: its preflight with 0001-0008 installed, 0009, its check, its preflight again.
    guide9 = ROOT / "supabase" / "0009-date-of-birth.md"
    if guide9.is_file() and len(migrations) >= 9:
        blocks9 = re.findall(r"```sql\n(.*?)```", guide9.read_text(encoding="utf-8"), re.S)
        if len(blocks9) != 2:
            results.append((f"the 0009 guide has {len(blocks9)} SQL blocks, expected two", 1, "", "", False))
        else:
            code, before9, errors = psql("-c", blocks9[0])
            results.append(("0009 preflight with 0001-0008 installed", code, before9, errors, before9.split("|") == ["t"] * 3))
            code, _, errors = psql("-f", str(migrations[8]))
            results.append(("0009 applied", code, "", errors, code == 0))
            code, after9, errors = psql("-c", blocks9[1])
            results.append(("the 0009 check after applying", code, after9, errors, after9.split("|") == ["t"] * 4))
            code, again9, errors = psql("-c", blocks9[0])
            results.append(("0009 preflight again says it is installed", code, again9, errors, again9.split("|") == ["t", "t", "f"]))
    # The 0010 guide, where the tree has it: its preflight with 0001-0009 installed, 0010, its check, its preflight again.
    guide10 = ROOT / "supabase" / "0010-player-details.md"
    if guide10.is_file() and len(migrations) >= 10:
        blocks10 = re.findall(r"```sql\n(.*?)```", guide10.read_text(encoding="utf-8"), re.S)
        if len(blocks10) != 2:
            results.append((f"the 0010 guide has {len(blocks10)} SQL blocks, expected two", 1, "", "", False))
        else:
            code, before10, errors = psql("-c", blocks10[0])
            results.append(("0010 preflight with 0001-0009 installed", code, before10, errors, before10.split("|") == ["t"] * 3))
            code, _, errors = psql("-f", str(migrations[9]))
            results.append(("0010 applied", code, "", errors, code == 0))
            code, after10, errors = psql("-c", blocks10[1])
            results.append(("the 0010 check after applying", code, after10, errors, after10.split("|") == ["t"] * 5))
            code, again10, errors = psql("-c", blocks10[0])
            results.append(("0010 preflight again says it is installed", code, again10, errors, again10.split("|") == ["t", "t", "f"]))
    # The 0011 guide, where the tree has it: its preflight with 0001-0010 installed, 0011, its check, its preflight again.
    guide11 = ROOT / "supabase" / "0011-outside-teams.md"
    if guide11.is_file() and len(migrations) >= 11:
        blocks11 = re.findall(r"```sql\n(.*?)```", guide11.read_text(encoding="utf-8"), re.S)
        if len(blocks11) != 2:
            results.append((f"the 0011 guide has {len(blocks11)} SQL blocks, expected two", 1, "", "", False))
        else:
            code, before11, errors = psql("-c", blocks11[0])
            results.append(("0011 preflight with 0001-0010 installed", code, before11, errors, before11.split("|") == ["t"] * 3))
            code, _, errors = psql("-f", str(migrations[10]))
            results.append(("0011 applied", code, "", errors, code == 0))
            code, after11, errors = psql("-c", blocks11[1])
            results.append(("the 0011 check after applying", code, after11, errors, after11.split("|") == ["t"] * 5))
            code, again11, errors = psql("-c", blocks11[0])
            results.append(("0011 preflight again says it is installed", code, again11, errors, again11.split("|") == ["t", "t", "f"]))
    # The 0012 guide, where the tree has it: its preflight with 0001-0011 installed, 0012, its check, its preflight again.
    guide12 = ROOT / "supabase" / "0012-opponent-address.md"
    if guide12.is_file() and len(migrations) >= 12:
        blocks12 = re.findall(r"```sql\n(.*?)```", guide12.read_text(encoding="utf-8"), re.S)
        if len(blocks12) != 2:
            results.append((f"the 0012 guide has {len(blocks12)} SQL blocks, expected two", 1, "", "", False))
        else:
            code, before12, errors = psql("-c", blocks12[0])
            results.append(("0012 preflight with 0001-0011 installed", code, before12, errors, before12.split("|") == ["t"] * 3))
            code, _, errors = psql("-f", str(migrations[11]))
            results.append(("0012 applied", code, "", errors, code == 0))
            code, after12, errors = psql("-c", blocks12[1])
            results.append(("the 0012 check after applying", code, after12, errors, after12.split("|") == ["t"] * 5))
            code, again12, errors = psql("-c", blocks12[0])
            results.append(("0012 preflight again says it is installed", code, again12, errors, again12.split("|") == ["t", "t", "f"]))
    # The 0013 guide, where the tree has it: its preflight with 0001-0012 installed, 0013, its check, its preflight again.
    guide13 = ROOT / "supabase" / "0013-names-outside.md"
    if guide13.is_file() and len(migrations) >= 13:
        blocks13 = re.findall(r"```sql\n(.*?)```", guide13.read_text(encoding="utf-8"), re.S)
        if len(blocks13) != 2:
            results.append((f"the 0013 guide has {len(blocks13)} SQL blocks, expected two", 1, "", "", False))
        else:
            code, before13, errors = psql("-c", blocks13[0])
            results.append(("0013 preflight with 0001-0012 installed", code, before13, errors, before13.split("|") == ["t"] * 3))
            code, _, errors = psql("-f", str(migrations[12]))
            results.append(("0013 applied", code, "", errors, code == 0))
            code, after13, errors = psql("-c", blocks13[1])
            results.append(("the 0013 check after applying", code, after13, errors, after13.split("|") == ["t"] * 5))
            code, again13, errors = psql("-c", blocks13[0])
            results.append(("0013 preflight again says it is installed", code, again13, errors, again13.split("|") == ["t", "t", "f"]))
    # The 0014 guide, where the tree has it: its preflight with 0001-0013 installed, 0014, its check, its preflight again.
    guide14 = ROOT / "supabase" / "0014-report-outside.md"
    if guide14.is_file() and len(migrations) >= 14:
        blocks14 = re.findall(r"```sql\n(.*?)```", guide14.read_text(encoding="utf-8"), re.S)
        if len(blocks14) != 2:
            results.append((f"the 0014 guide has {len(blocks14)} SQL blocks, expected two", 1, "", "", False))
        else:
            code, before14, errors = psql("-c", blocks14[0])
            results.append(("0014 preflight with 0001-0013 installed", code, before14, errors, before14.split("|") == ["t"] * 3))
            code, _, errors = psql("-f", str(migrations[13]))
            results.append(("0014 applied", code, "", errors, code == 0))
            code, after14, errors = psql("-c", blocks14[1])
            results.append(("the 0014 check after applying", code, after14, errors, after14.split("|") == ["t"] * 4))
            code, again14, errors = psql("-c", blocks14[0])
            results.append(("0014 preflight again says it is installed", code, again14, errors, again14.split("|") == ["t", "t", "f"]))
    # The 0015 guide, where the tree has it: its preflight with 0001-0014 installed, 0015, its check, its preflight again.
    guide15 = ROOT / "supabase" / "0015-league-template.md"
    if guide15.is_file() and len(migrations) >= 15:
        blocks15 = re.findall(r"```sql\n(.*?)```", guide15.read_text(encoding="utf-8"), re.S)
        if len(blocks15) != 2:
            results.append((f"the 0015 guide has {len(blocks15)} SQL blocks, expected two", 1, "", "", False))
        else:
            code, before15, errors = psql("-c", blocks15[0])
            results.append(("0015 preflight with 0001-0014 installed", code, before15, errors, before15.split("|") == ["t"] * 3))
            code, _, errors = psql("-f", str(migrations[14]))
            results.append(("0015 applied", code, "", errors, code == 0))
            code, after15, errors = psql("-c", blocks15[1])
            results.append(("the 0015 check after applying", code, after15, errors, after15.split("|") == ["t"] * 5))
            code, again15, errors = psql("-c", blocks15[0])
            results.append(("0015 preflight again says it is installed", code, again15, errors, again15.split("|") == ["t", "t", "f"]))
    # The 0016 guide, where the tree has it: its preflight with 0001-0015 installed, 0016, its check, its preflight again.
    guide16 = ROOT / "supabase" / "0016-delete-cancelled.md"
    if guide16.is_file() and len(migrations) >= 16:
        blocks16 = re.findall(r"```sql\n(.*?)```", guide16.read_text(encoding="utf-8"), re.S)
        if len(blocks16) != 2:
            results.append((f"the 0016 guide has {len(blocks16)} SQL blocks, expected two", 1, "", "", False))
        else:
            code, before16, errors = psql("-c", blocks16[0])
            results.append(("0016 preflight with 0001-0015 installed", code, before16, errors, before16.split("|") == ["t"] * 3))
            code, _, errors = psql("-f", str(migrations[15]))
            results.append(("0016 applied", code, "", errors, code == 0))
            code, after16, errors = psql("-c", blocks16[1])
            results.append(("the 0016 check after applying", code, after16, errors, after16.split("|") == ["t"] * 5))
            code, again16, errors = psql("-c", blocks16[0])
            results.append(("0016 preflight again says it is installed", code, again16, errors, again16.split("|") == ["t", "t", "f"]))
    # The 0017 guide, where the tree has it: its preflight with 0001-0016 installed, 0017, its check, its preflight again.
    guide17 = ROOT / "supabase" / "0017-archived-sessions.md"
    if guide17.is_file() and len(migrations) >= 17:
        blocks17 = re.findall(r"```sql\n(.*?)```", guide17.read_text(encoding="utf-8"), re.S)
        if len(blocks17) != 2:
            results.append((f"the 0017 guide has {len(blocks17)} SQL blocks, expected two", 1, "", "", False))
        else:
            code, before17, errors = psql("-c", blocks17[0])
            results.append(("0017 preflight with 0001-0016 installed", code, before17, errors, before17.split("|") == ["t"] * 3))
            code, _, errors = psql("-f", str(migrations[16]))
            results.append(("0017 applied", code, "", errors, code == 0))
            code, after17, errors = psql("-c", blocks17[1])
            results.append(("the 0017 check after applying", code, after17, errors, after17.split("|") == ["t"] * 5))
            code, again17, errors = psql("-c", blocks17[0])
            results.append(("0017 preflight again says it is installed", code, again17, errors, again17.split("|") == ["t", "t", "f"]))
    # The 0018 guide, where the tree has it: its preflight with 0001-0017 installed, 0018, its check, its preflight again.
    guide18 = ROOT / "supabase" / "0018-photographers.md"
    if guide18.is_file() and len(migrations) >= 18:
        blocks18 = re.findall(r"```sql\n(.*?)```", guide18.read_text(encoding="utf-8"), re.S)
        if len(blocks18) != 2:
            results.append((f"the 0018 guide has {len(blocks18)} SQL blocks, expected two", 1, "", "", False))
        else:
            code, before18, errors = psql("-c", blocks18[0])
            results.append(("0018 preflight with 0001-0017 installed", code, before18, errors, before18.split("|") == ["t"] * 3))
            code, _, errors = psql("-f", str(migrations[17]))
            results.append(("0018 applied", code, "", errors, code == 0))
            code, after18, errors = psql("-c", blocks18[1])
            results.append(("the 0018 check after applying", code, after18, errors, after18.split("|") == ["t"] * 5))
            code, again18, errors = psql("-c", blocks18[0])
            results.append(("0018 preflight again says it is installed", code, again18, errors, again18.split("|") == ["t", "t", "f"]))
    # The 0019 guide, where the tree has it: its preflight with 0001-0018 installed, 0019, its check, its preflight again.
    guide19 = ROOT / "supabase" / "0019-gallery-albums.md"
    if guide19.is_file() and len(migrations) >= 19:
        blocks19 = re.findall(r"```sql\n(.*?)```", guide19.read_text(encoding="utf-8"), re.S)
        if len(blocks19) != 2:
            results.append((f"the 0019 guide has {len(blocks19)} SQL blocks, expected two", 1, "", "", False))
        else:
            code, before19, errors = psql("-c", blocks19[0])
            results.append(("0019 preflight with 0001-0018 installed", code, before19, errors, before19.split("|") == ["t"] * 3))
            code, _, errors = psql("-f", str(migrations[18]))
            results.append(("0019 applied", code, "", errors, code == 0))
            code, after19, errors = psql("-c", blocks19[1])
            results.append(("the 0019 check after applying", code, after19, errors, after19.split("|") == ["t"] * 5))
            code, again19, errors = psql("-c", blocks19[0])
            results.append(("0019 preflight again says it is installed", code, again19, errors, again19.split("|") == ["t", "t", "f"]))
    # The 0020 guide, where the tree has it: its preflight with 0001-0019 installed, 0020, its check, its preflight again.
    guide20 = ROOT / "supabase" / "0020-gallery-uploads.md"
    if guide20.is_file() and len(migrations) >= 20:
        blocks20 = re.findall(r"```sql\n(.*?)```", guide20.read_text(encoding="utf-8"), re.S)
        if len(blocks20) != 2:
            results.append((f"the 0020 guide has {len(blocks20)} SQL blocks, expected two", 1, "", "", False))
        else:
            code, before20, errors = psql("-c", blocks20[0])
            results.append(("0020 preflight with 0001-0019 installed", code, before20, errors, before20.split("|") == ["t"] * 3))
            code, _, errors = psql("-f", str(migrations[19]))
            results.append(("0020 applied", code, "", errors, code == 0))
            code, after20, errors = psql("-c", blocks20[1])
            results.append(("the 0020 check after applying", code, after20, errors, after20.split("|") == ["t"] * 5))
            code, again20, errors = psql("-c", blocks20[0])
            results.append(("0020 preflight again says it is installed", code, again20, errors, again20.split("|") == ["t", "t", "f"]))
    # The 0021 guide, where the tree has it: its preflight with 0001-0020 installed, 0021, its check, its preflight again.
    guide21 = ROOT / "supabase" / "0021-gallery-removal.md"
    if guide21.is_file() and len(migrations) >= 21:
        blocks21 = re.findall(r"```sql\n(.*?)```", guide21.read_text(encoding="utf-8"), re.S)
        if len(blocks21) != 2:
            results.append((f"the 0021 guide has {len(blocks21)} SQL blocks, expected two", 1, "", "", False))
        else:
            code, before21, errors = psql("-c", blocks21[0])
            results.append(("0021 preflight with 0001-0020 installed", code, before21, errors, before21.split("|") == ["t"] * 3))
            code, _, errors = psql("-f", str(migrations[20]))
            results.append(("0021 applied", code, "", errors, code == 0))
            code, after21, errors = psql("-c", blocks21[1])
            results.append(("the 0021 check after applying", code, after21, errors, after21.split("|") == ["t"] * 5))
            code, again21, errors = psql("-c", blocks21[0])
            results.append(("0021 preflight again says it is installed", code, again21, errors, again21.split("|") == ["t", "t", "f"]))
    # The 0022 guide, where the tree has it: its preflight with 0001-0021 installed, 0022, its check, its preflight again.
    guide22 = ROOT / "supabase" / "0022-gallery-imports.md"
    if guide22.is_file() and len(migrations) >= 22:
        blocks22 = re.findall(r"```sql\n(.*?)```", guide22.read_text(encoding="utf-8"), re.S)
        if len(blocks22) != 2:
            results.append((f"the 0022 guide has {len(blocks22)} SQL blocks, expected two", 1, "", "", False))
        else:
            code, before22, errors = psql("-c", blocks22[0])
            results.append(("0022 preflight with 0001-0021 installed", code, before22, errors, before22.split("|") == ["t"] * 3))
            code, _, errors = psql("-f", str(migrations[21]))
            results.append(("0022 applied", code, "", errors, code == 0))
            code, after22, errors = psql("-c", blocks22[1])
            results.append(("the 0022 check after applying", code, after22, errors, after22.split("|") == ["t"] * 5))
            code, again22, errors = psql("-c", blocks22[0])
            results.append(("0022 preflight again says it is installed", code, again22, errors, again22.split("|") == ["t", "t", "f"]))
    # The 0023 guide, where the tree has it: its preflight with 0001-0022 installed, 0023, its check, its preflight again.
    guide23 = ROOT / "supabase" / "0023-gallery-import-trigger.md"
    if guide23.is_file() and len(migrations) >= 23:
        blocks23 = re.findall(r"```sql\n(.*?)```", guide23.read_text(encoding="utf-8"), re.S)
        if len(blocks23) != 2:
            results.append((f"the 0023 guide has {len(blocks23)} SQL blocks, expected two", 1, "", "", False))
        else:
            code, before23, errors = psql("-c", blocks23[0])
            results.append(("0023 preflight with 0001-0022 installed", code, before23, errors, before23.split("|") == ["t"] * 4))
            code, _, errors = psql("-f", str(migrations[22]))
            results.append(("0023 applied", code, "", errors, code == 0))
            code, after23, errors = psql("-c", blocks23[1])
            results.append(("the 0023 check after applying", code, after23, errors, after23.split("|") == ["t"] * 5))
            code, again23, errors = psql("-c", blocks23[0])
            results.append(("0023 preflight again says it is installed", code, again23, errors, again23.split("|") == ["t", "t", "f", "t"]))
    # The 0024 guide, where the tree has it: its preflight with 0001-0023 installed, 0024, its check, its preflight again.
    guide24 = ROOT / "supabase" / "0024-team-waiting.md"
    if guide24.is_file() and len(migrations) >= 24:
        blocks24 = re.findall(r"```sql\n(.*?)```", guide24.read_text(encoding="utf-8"), re.S)
        if len(blocks24) != 2:
            results.append((f"the 0024 guide has {len(blocks24)} SQL blocks, expected two", 1, "", "", False))
        else:
            code, before24, errors = psql("-c", blocks24[0])
            results.append(("0024 preflight with 0001-0023 installed", code, before24, errors, before24.split("|") == ["t"] * 3))
            code, _, errors = psql("-f", str(migrations[23]))
            results.append(("0024 applied", code, "", errors, code == 0))
            code, after24, errors = psql("-c", blocks24[1])
            results.append(("the 0024 check after applying", code, after24, errors, after24.split("|") == ["t"] * 5))
            code, again24, errors = psql("-c", blocks24[0])
            results.append(("0024 preflight again says it is installed", code, again24, errors, again24.split("|") == ["t", "t", "f"]))
    # The 0025 guide, where the tree has it: its preflight with 0001-0024 installed, 0025, its check, its preflight again.
    guide25 = ROOT / "supabase" / "0025-gallery-site-build.md"
    if guide25.is_file() and len(migrations) >= 25:
        blocks25 = re.findall(r"```sql\n(.*?)```", guide25.read_text(encoding="utf-8"), re.S)
        if len(blocks25) != 2:
            results.append((f"the 0025 guide has {len(blocks25)} SQL blocks, expected two", 1, "", "", False))
        else:
            code, before25, errors = psql("-c", blocks25[0])
            results.append(("0025 preflight with 0001-0024 installed", code, before25, errors, before25.split("|") == ["t"] * 4))
            code, _, errors = psql("-f", str(migrations[24]))
            results.append(("0025 applied", code, "", errors, code == 0))
            code, after25, errors = psql("-c", blocks25[1])
            results.append(("the 0025 check after applying", code, after25, errors, after25.split("|") == ["t"] * 5))
            code, again25, errors = psql("-c", blocks25[0])
            results.append(("0025 preflight again says it is installed", code, again25, errors, again25.split("|") == ["t", "t", "t", "f"]))
    # The 0026 guide, where the tree has it: its preflight with 0001-0025 installed, 0026, its check, its preflight again.
    guide26 = ROOT / "supabase" / "0026-preset-edit.md"
    if guide26.is_file() and len(migrations) >= 26:
        blocks26 = re.findall(r"```sql\n(.*?)```", guide26.read_text(encoding="utf-8"), re.S)
        if len(blocks26) != 2:
            results.append((f"the 0026 guide has {len(blocks26)} SQL blocks, expected two", 1, "", "", False))
        else:
            code, before26, errors = psql("-c", blocks26[0])
            results.append(("0026 preflight with 0001-0025 installed", code, before26, errors, before26.split("|") == ["t"] * 3))
            code, _, errors = psql("-f", str(migrations[25]))
            results.append(("0026 applied", code, "", errors, code == 0))
            code, after26, errors = psql("-c", blocks26[1])
            results.append(("the 0026 check after applying", code, after26, errors, after26.split("|") == ["t"] * 5))
            code, again26, errors = psql("-c", blocks26[0])
            results.append(("0026 preflight again says it is installed", code, again26, errors, again26.split("|") == ["t", "t", "f"]))
    for label, code, output, errors, fine in results:
        print(f"GUIDE {label}: {'ok' if fine else 'NOT AS THE GUIDE SAYS'} | psql exit {code} | {output or errors}")
    print("VERDICT db-guide " + (f"PASS the guides' queries answer as the guides say ({len(results)} checks)" if all(item[4] for item in results) else "FAIL"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
