# Migration 0011: which teams of a session are other clubs'

A pickup has several teams, and not all of them are the club's own: other clubs bring a team and
collect their own fees. The admins' rules of 2026-12-09 treat the two kinds differently, so a team
has to say which it is. Migration 0011 records that, and nothing more.

It adds one column to `session_teams` and replaces the bodies of four released functions that read
or write a session's teams. It creates no table, function, policy, trigger, role, account or data,
and grants nothing. Migrations 0001–0010 stay byte-for-byte unchanged. Source: section 18 of
`docs/design/schema.sql`; generated output: [0011_outside_teams.sql](migrations/0011_outside_teams.sql).

**It changes nobody's rights.** Who may sign up, how the waitlist moves, and what the attendance
report counts are as they were. They read the flag in later migrations.

**Order:** 0011 needs 0006, which created `session_teams` and three of the functions, and 0008,
which created `save_session_preset`. It is written to follow 0010.

## What it adds

| | |
|---|---|
| `session_teams.outside` | `false`: a team of the club's own, which is what every team was until now. `true`: another club's team. Never empty |

| Function | What differs from the released body |
|---|---|
| `session_teams_json` (private; inside `session_detail`, `list_sessions`, `list_managed_sessions`) | Each team carries `outside` |
| `session_team_details` (private; the teams part of the session form) | A team may carry `"outside": true` or `false`. Anything else there is refused, as any other key still is |
| `save_pickup_game` | One statement more, after the teams are written: each team that was sent with the flag takes it. **A team sent without the flag keeps the one it has**, and a new team sent without it is the club's own |
| `save_session_preset` | What a preset keeps of each team includes the flag |

Each of the four keeps its name, arguments, return type, security mode and privileges.

## Who sees what

Everyone who can read a session reads its teams, and with them the flag: a visitor through
`session_detail` and `list_sessions`, an organiser through `list_managed_sessions`. Only an
organiser of the session's team, or an admin, can set it, with the rest of the session's form.

## 1. Preflight, read-only

Applying a migration is the owner's action. Use the project's `postgres` owner session. Run this
with 0001–0010 installed. All three values must be `true`.

```sql
select
  current_user = 'postgres' as owner_session,
  to_regclass('public.session_teams') is not null
    and to_regprocedure('public.session_teams_json(uuid)') is not null
    and to_regprocedure('public.session_team_details(jsonb)') is not null
    and to_regprocedure('public.save_pickup_game(uuid,timestamptz,jsonb)') is not null
    and to_regprocedure('public.save_session_preset(uuid,text,boolean)') is not null
    and to_regprocedure('public.list_player_photo(text,text)') is not null as released_0010_ready,
  not exists (select 1 from information_schema.columns c
    where c.table_schema = 'public' and c.table_name = 'session_teams'
      and c.column_name = 'outside') as migration_0011_not_installed;
```

## 2. Apply once, then check what was installed

Run the **whole** unchanged `0011_outside_teams.sql` once. Its BEGIN/COMMIT makes the installation
atomic: an error leaves nothing behind. Do not rerun 0001–0010.

Then run this. All five values must be `true`.

```sql
select
  (select c.data_type = 'boolean' and c.is_nullable = 'NO' and c.column_default = 'false'
     from information_schema.columns c
    where c.table_schema = 'public' and c.table_name = 'session_teams'
      and c.column_name = 'outside') as the_flag_is_true_or_false,
  not exists (select 1 from public.session_teams t where t.outside) as every_existing_team_is_the_clubs_own,
  position('''outside'', t.outside'
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.session_teams_json(uuid)'))) > 0
    and position('''id'',''name'',''capacity'',''outside'''
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.session_team_details(jsonb)'))) > 0
    and position('set outside = (listed.item ->> ''outside'')::boolean'
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.save_pickup_game(uuid,timestamptz,jsonb)'))) > 0
    and position('''outside'', t.outside'
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.save_session_preset(uuid,text,boolean)'))) > 0
    as the_four_functions_know_the_flag,
  not has_function_privilege('anon', 'public.session_teams_json(uuid)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.session_teams_json(uuid)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.session_team_details(jsonb)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.session_team_details(jsonb)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.save_pickup_game(uuid,timestamptz,jsonb)', 'EXECUTE')
    and has_function_privilege('authenticated', 'public.save_pickup_game(uuid,timestamptz,jsonb)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.save_session_preset(uuid,text,boolean)', 'EXECUTE')
    and has_function_privilege('authenticated', 'public.save_session_preset(uuid,text,boolean)', 'EXECUTE')
    as their_privileges_are_as_they_were,
  not has_table_privilege('anon', 'public.session_teams', 'SELECT')
    and not has_table_privilege('authenticated', 'public.session_teams', 'SELECT')
    and not has_table_privilege('authenticated', 'public.session_teams', 'UPDATE') as no_api_role_reaches_the_table;
```

## 3. Check behaviour on the scratch project

CI already runs the script below on every pull request, against a throwaway database inside the
runner (workflow "Check database migrations"). Running it on the scratch project as well proves
the hosted project behaves the same.

The scratch project must be idle, with every business table empty and at most one bootstrap admin
account. Presets it already holds may stay. The script rolls everything back.

Run the complete [0011_outside_teams_smoke.sql](tests/0011_outside_teams_smoke.sql). Expected
last notice: `0011 outside teams smoke passed; rolling back.`

Never run it on the production project: it inserts and rolls back synthetic accounts.

## 4. Production comes before the app

The session form that follows sends the flag with every team. **Apply 0011 to the production
project before that app is deployed**: a database without 0011 refuses a team that carries a key
it does not know, so no session with teams could be saved. The other order is safe: the app from
before 0011 sends no flag, so every team keeps the one it has, and it ignores the flag it reads.

## Boundaries

- The flag is recorded and shown, and nothing acts on it yet. A name without an account still
  joins any team, and the attendance report counts everyone alike.
- After applying, every existing team is the club's own. An organiser marks another club's team by
  saving the session with the app that follows.
- A preset saved before 0011 holds no flag for its teams. A draft started from it treats them as
  the club's own until the preset is saved again.
- A team's flag can be changed while people are signed up for it. Nothing moves them.
