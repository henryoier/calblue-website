# Migration 0014: the attendance report counts other clubs' teams apart

The admins' rule of 2026-12-09: whoever collects the money keeps the list. A player in a team
that another club brings (`session_teams.outside`, migration 0011) is on that club's list. The
session is counted as played, and the club asks nothing for it.

The attendance report is what the season's amounts are worked out from. With 0014 it says which
sessions were played on the club's own lists and which in another club's team.

It replaces the body of one released function. It creates no table, column, policy, trigger,
role, account or data, and changes no privilege. Migrations 0001–0013 stay byte-for-byte
unchanged. Source: section 21 of `docs/design/schema.sql`; generated output:
[0014_report_outside.sql](migrations/0014_report_outside.sql).

**Order:** 0014 needs 0011 (the flag on a team) and follows 0013.

## What changes in `attendance_report`

| | Before | With 0014 |
|---|---|---|
| A player's `pickup`, `training`, `games` | Every session of that type the player played | The sessions of that type played **on the club's own lists** |
| A player's `outside` (new) | | The sessions played in another club's team, of any type |
| A session's `played` | Everyone who played | The same |
| A session's `outside` (new) | | How many of those who played were in another club's team |
| Who is listed | Anyone who played, was absent, was excused or cancelled late | The same; someone who only played in another club's team is listed too |

A session a player played is in exactly one of the four counts. "Played" is as it was: on the
list once the session has started, unless marked absent or excused.

Who may read the report (admins), its dates and its limits are unchanged. The report reads; it
writes nothing. The per-session charges of 0006 are not touched.

## 1. Preflight, read-only

Applying a migration is the owner's action. Use the project's `postgres` owner session. Run this
with 0001–0013 installed. All three values must be `true`.

```sql
select
  current_user = 'postgres' as owner_session,
  to_regprocedure('public.attendance_report(date,date)') is not null
    and to_regprocedure('public.session_team_for(uuid,boolean)') is not null
    and exists (select 1 from information_schema.columns c
      where c.table_schema = 'public' and c.table_name = 'session_teams'
        and c.column_name = 'outside') as released_0013_ready,
  position('t.outside'
    in pg_catalog.pg_get_functiondef(to_regprocedure('public.attendance_report(date,date)'))) = 0
    as migration_0014_not_installed;
```

## 2. Apply once, then check what was installed

Run the **whole** unchanged `0014_report_outside.sql` once. Its BEGIN/COMMIT makes the
installation atomic: an error leaves nothing behind. Do not rerun 0001–0013.

Then run this. All four values must be `true`.

```sql
select
  position('''outside'', t.outside'
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.attendance_report(date,date)'))) > 0
    and position('''outside'', s.outside'
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.attendance_report(date,date)'))) > 0
    as the_report_counts_other_clubs_teams,
  position('public.is_admin() is not true'
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.attendance_report(date,date)'))) > 0
    as the_report_is_for_admins,
  (select p.provolatile = 's' and p.prosecdef from pg_catalog.pg_proc p
    where p.oid = to_regprocedure('public.attendance_report(date,date)')) as the_report_only_reads,
  has_function_privilege('authenticated', 'public.attendance_report(date,date)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.attendance_report(date,date)', 'EXECUTE')
    as privileges_are_as_they_were;
```

## 3. Check behaviour on the scratch project

CI already runs the script below on every pull request, against a throwaway database inside the
runner (workflow "Check database migrations"). Running it on the scratch project as well proves
the hosted project behaves the same.

The scratch project must be idle, with every business table empty and at most one bootstrap admin
account. Presets it already holds may stay. The script rolls everything back.

Run the complete [0014_report_outside_smoke.sql](tests/0014_report_outside_smoke.sql). Expected
last notice: `0014 report smoke passed; rolling back.`

Never run it on the production project: it inserts and rolls back synthetic accounts.

## 4. Production and the app

Either order is safe. An app from before 0014 reads the new report: the sessions played in other
clubs' teams are then missing from its totals and from its amounts due, which is the amount the
club asks. The app that follows shows them in a column of their own; on a database without 0014
that column is empty, and such sessions are still counted with the club's own.

## Boundaries

- The report follows where a player is **now**: an admin who moves a player from another club's
  team into one of the club's own makes that session the club's to charge for, and the other way
  round.
- A session without teams has nobody in another club's team.
- Finishing a session one by one (0006, switched off in the app) still charges everyone on the
  list. The season's settlement is worked out from this report, not from those charges.
