# Migration 0006: session sign-up, teams, attendance and finishing

A session is a training session, a pickup or a game (a weekend fixture with a plain sign-up
list, stored as type `friendly`). Migration 0006 adds what the session screens need: the list,
sign-up with an account or by name, teams inside a session, the waitlist, organisers adding and
moving players, check-in, finishing with charges and the attendance report. It also lets the
management functions of 0005 handle training sessions and games.

It creates no role, no account and no data. It changes no released rule about how a fee is
worked out or who may mark attendance. Migrations 0001–0005 stay byte-for-byte unchanged.
Source: section 13 of `docs/design/schema.sql`; generated output:
[0006_sessions.sql](migrations/0006_sessions.sql). The design is in
[docs/design/sessions.md](../docs/design/sessions.md).

**Order:** 0006 needs 0005. Apply 0005 first (its own guide: [0005-pickup-games.md](0005-pickup-games.md)).

## What it installs

**Two tables that no client can reach** (row level security on, no policy, no grant):

- `session_teams`: the teams of a session, each with a name and a limit.
- `session_guests`: for a name added without an account, a hash of the secret of the phone that
  added it. The secret itself is never stored.

**One column:** `game_registrations.session_team_id`, the team of a sign-up. A guard trigger
(`greg_team_guard`) lets only the functions below set it.

**Functions a client can call:**

| Function | Who may call it | What it does |
|---|---|---|
| `list_sessions(offset, device)` | Anyone, signed in or not | Sessions that have not started (the published ones, and a cancelled one somebody is still signed up for), with their teams, places taken, number waiting and the fee. The caller also gets their own sign-ups: those of their account, and those of the names added from the phone whose secret is `device` |
| `session_detail(session, device)` | Anyone, signed in or not | One session with who is coming and who is waiting, by name. The check-in roster goes to captains and admins only |
| `sign_up_by_name(session, device, player, name, team)` | Anyone, signed in or not | Adds a name to the list without an account: a place, or a waitlist spot when full. Sending the same call again returns the same sign-up |
| `cancel_sign_up_by_name(session, device, player)` | Anyone holding that phone's secret | Takes a name that phone added off the list |
| `sign_up_for_session(session, player, team)` | A signed-in account, for a player it owns | A place, or a waitlist spot when full, in one step. In a session with teams, `team` is the team to join; called again with another team, it changes team |
| `cancel_session_sign_up(session, player)` | The same account; an admin for anyone | Gives the place back until kick-off. After the sign-up deadline it is recorded as late |
| `add_session_player(session, player, team, present)` | Admins | Puts anyone on the list, in a team or not, marked present or not. A full session, and a full team that is named, grow by one |
| `move_session_player(session, player, team)` | Admins and the session's captains | Moves a signed-up or waiting player into a team. A full team grows by one; the place the player left goes to the longest waiter |
| `mark_session_attendance(session, players, attendance)` | Admins and the session's captains | Marks signed-up players present, absent, excused or not marked. The list is the attendance: once a session has started, not marked counts as having played |
| `list_sessions_to_finish()` | Any signed-in account | Sessions past kick-off that the caller may finish. Empty for everyone else |
| `preview_session_charges(session)` | Admins and the session's captains | Who played, and who would be charged, how much and why. Each line says whether it rests on a mark or on the rule. Writes nothing |
| `finalise_session(session, expected_players, expected_total)` | Admins and the session's captains | Records everyone left unmarked as present, marks the session played, writes the charges through the released writer (none when no fee is set) and locks it. Refused before kick-off, and when attendance changed after the preview |
| `attendance_report(from, to)` | Admins | Attendance per session and per player between two dates, counted by the same rule (who played, who was absent or excused), and whether each player has an account |
| `list_managed_sessions(offset)` | Admins and team organisers | The management list of 0005, with every type of session and each row's teams |

Fifteen private helpers are callable by no API role: `session_game`, `session_summary`,
`session_my_sign_ups`, `session_my_players`, `session_sign_up_result`,
`session_attendance_counts`, `session_charge_lines`, `session_teams_json`,
`session_fill_teams`, `session_sync_limits`, `session_team_details`, `session_device_hash`,
`session_sign_up_open`, `session_seat`, `session_unseat`, and the trigger function
`guard_session_team`.

Four functions of 0005 get new bodies and keep their privileges: `guard_pickup_game_write`,
`validate_pickup_game_details`, `save_pickup_game` and `transition_pickup_game`. A pickup with
no teams behaves as before. What changes:

- A session may be created as `training` or `friendly`. The type is chosen at creation and
  cannot change. These sessions can be written only through these functions, like pickups.
- The form may carry teams. With teams, the session's limit is the sum of the team limits. A
  team with signed-up players cannot be removed or made smaller than its players.
- Raising a limit moves waiting players in, longest wait first. Removing the limit seats
  everyone waiting.

One policy is added: `games_session_staff_read` lets a team's organisers read that team's
training and game drafts, as `games_pickup_staff_read` does for pickups.

**What anyone can do once 0006 is applied, without signing in:** read the published sessions with
the names on their lists and the organiser's notes, and add or remove names from their own phone.
Names added this way are limited to ten per phone, 300 in ten minutes overall and 200 on one
session. Nothing else is open: no account data, no roster, no money.

## 1. Preflight, read-only

Applying a migration is the owner's action. Use the project's `postgres` owner session. Run this
with 0001–0005 installed. The first four values must be `true`.

```sql
select
  current_user = 'postgres' as owner_session,
  to_regprocedure('public.save_pickup_game(uuid,timestamptz,jsonb)') is not null
    and to_regprocedure('public.transition_pickup_game(uuid,timestamptz,text,text)') is not null
    and to_regprocedure('public.validate_pickup_game_details(jsonb)') is not null
    and to_regprocedure('public.guard_pickup_game_write()') is not null
    and to_regprocedure('public.can_manage_pickup_team(uuid)') is not null as migration_0005_installed,
  to_regprocedure('public.promote_from_waitlist(uuid)') is not null
    and to_regprocedure('public.finalise_game_attendance_internal(uuid)') is not null
    and to_regprocedure('public.resolve_game_fee(uuid)') is not null
    and to_regprocedure('public.resolve_no_show_fee(uuid)') is not null
    and to_regprocedure('public.can_register_for_game(uuid,uuid)') is not null
    and to_regprocedure('public.can_register_player(uuid)') is not null
    and to_regprocedure('public.manages_game(uuid)') is not null
    and to_regprocedure('public.lock_billing()') is not null as released_helpers_ready,
  not exists (select 1 from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in ('session_game','session_summary',
       'session_my_sign_ups','session_my_players','session_sign_up_result',
       'session_attendance_counts','session_charge_lines','session_teams_json','session_fill_teams',
       'session_sync_limits','session_team_details','session_device_hash','session_sign_up_open','session_seat',
       'session_unseat','guard_session_team','list_sessions','session_detail','sign_up_by_name',
       'cancel_sign_up_by_name','sign_up_for_session','cancel_session_sign_up',
       'mark_session_attendance','add_session_player','move_session_player',
       'list_sessions_to_finish','preview_session_charges','finalise_session',
       'attendance_report','list_managed_sessions'))
    and not exists (select 1 from pg_catalog.pg_policy
     where polrelid = to_regclass('public.games') and polname = 'games_session_staff_read')
    and to_regclass('public.session_teams') is null
    and to_regclass('public.session_guests') is null
    and not exists (select 1 from pg_catalog.pg_attribute a
     where a.attrelid = to_regclass('public.game_registrations') and a.attname = 'session_team_id'
       and not a.attisdropped)
    as migration_0006_not_installed,
  (select count(*) from public.games g where g.game_type = 'training') as training_sessions_today;
```

`training_sessions_today` is for information. Training sessions that already exist stay as they
are; after 0006 they can be changed only through the management functions.

## 2. Apply once, then check what was installed

Run the **whole** unchanged `0006_sessions.sql` once. Its BEGIN/COMMIT makes the installation
atomic: an error leaves nothing behind. It is not safe to run twice. Do not rerun 0001–0005.

Then run this. All seven values must be `true`.

```sql
with expected(signature, api) as (values
  ('public.session_game(uuid)', 'none'), ('public.session_summary(uuid)', 'none'),
  ('public.session_my_sign_ups(uuid,text)', 'none'), ('public.session_my_players(text)', 'none'),
  ('public.session_sign_up_result(uuid)', 'none'), ('public.session_attendance_counts(uuid)', 'none'),
  ('public.session_charge_lines(uuid)', 'none'), ('public.session_teams_json(uuid)', 'none'),
  ('public.session_fill_teams(uuid)', 'none'), ('public.session_sync_limits(uuid)', 'none'),
  ('public.session_team_details(jsonb)', 'none'),
  ('public.session_device_hash(text)', 'none'), ('public.session_sign_up_open(uuid)', 'none'),
  ('public.session_seat(uuid,uuid,uuid)', 'none'), ('public.session_unseat(uuid,uuid)', 'none'),
  ('public.list_sessions(integer,text)', 'anyone'), ('public.session_detail(uuid,text)', 'anyone'),
  ('public.sign_up_by_name(uuid,text,uuid,text,uuid)', 'anyone'),
  ('public.cancel_sign_up_by_name(uuid,text,uuid)', 'anyone'),
  ('public.sign_up_for_session(uuid,uuid,uuid)', 'signed_in'),
  ('public.cancel_session_sign_up(uuid,uuid)', 'signed_in'),
  ('public.mark_session_attendance(uuid,uuid[],text)', 'signed_in'),
  ('public.add_session_player(uuid,uuid,uuid,boolean)', 'signed_in'),
  ('public.move_session_player(uuid,uuid,uuid)', 'signed_in'),
  ('public.list_sessions_to_finish()', 'signed_in'),
  ('public.preview_session_charges(uuid)', 'signed_in'),
  ('public.finalise_session(uuid,integer,numeric)', 'signed_in'),
  ('public.attendance_report(date,date)', 'signed_in'),
  ('public.list_managed_sessions(integer)', 'signed_in')
), routines as (
  select e.*, p.oid, p.prosecdef, p.proowner, p.proconfig
    from expected e left join pg_catalog.pg_proc p on p.oid = to_regprocedure(e.signature)
)
select
  count(oid) = 29 and bool_and(prosecdef
    and pg_catalog.pg_get_userbyid(proowner) = current_user) as functions_ready,
  count(oid) = 29 and bool_and(coalesce(proconfig @> array['search_path=""'], false)) as paths_fixed,
  count(oid) = 29 and bool_and(coalesce(
    has_function_privilege('anon', oid, 'EXECUTE') = (api = 'anyone')
    and has_function_privilege('authenticated', oid, 'EXECUTE') = (api <> 'none'), false))
    as execution_acl_ready,
  exists (select 1 from pg_catalog.pg_policy where polrelid = to_regclass('public.games')
    and polname = 'games_session_staff_read' and polcmd = 'r') as session_policy_ready,
  pg_catalog.pg_get_functiondef(to_regprocedure('public.guard_pickup_game_write()'))
    like '%(''pickup'',''training'',''friendly'')%' as guard_covers_sessions,
  (select count(*) = 2 and bool_and(c.relrowsecurity
      and not has_table_privilege('anon', c.oid, 'SELECT')
      and not has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE'))
     from pg_catalog.pg_class c
    where c.oid in (to_regclass('public.session_teams'), to_regclass('public.session_guests')))
    as private_tables_ready,
  exists (select 1 from pg_catalog.pg_trigger t
    where t.tgrelid = to_regclass('public.game_registrations') and t.tgname = 'greg_team_guard'
      and not t.tgisinternal and t.tgenabled = 'O'
      and t.tgfoid = to_regprocedure('public.guard_session_team()')) as team_guard_ready
from routines;
```

## 3. Check behaviour on the scratch project

CI already runs everything below on every pull request, against a throwaway database inside the
runner (workflow "Check database migrations"). Running it on the scratch project as well proves
the hosted project behaves the same.

The scratch project must be idle, with every business table empty and at most one bootstrap admin
account. Both scripts roll everything back.

1. Run the complete [0006_sessions_smoke.sql](tests/0006_sessions_smoke.sql). Expected last
   notice: `0006 sessions smoke passed; rolling back.`
2. Run the complete [0006_sessions_isolation_smoke.sql](tests/0006_sessions_isolation_smoke.sql).
   Expected last notice: `0006 sessions isolation smoke passed; rolling back.`

Never run either on the production project: they insert and roll back synthetic accounts.

Two more checks run in CI only. Both commit fixtures and need a database on the same machine:

- `scripts/run_db_tests.py race` makes real simultaneous calls from many connections.
- `scripts/run_db_tests.py contract` makes every call a screen makes and hands each real answer
  to the app's own code, which must accept it.

## 4. After production

The screens stay hidden until `SESSIONS_ENABLED` in `app/config.js` is `true`. To use them before
that, open the app once with `?preview=sessions` added to its address, for example
`http://localhost:8080/app/?preview=sessions`. It turns the screens on in that browser only, and
a banner at the top turns them off again.

1. Open the app with the preview, sign in as an admin, make the other organisers admins on the
   Admins page (they have to sign in once first), and set the fees on the Fees page (0 means no
   fee). Until a fee is set, finishing a session charges nobody.
2. One pass by hand with three phones, each with the preview on: sign up with an account and by
   name, join a team, fill it, join the waitlist, cancel, move a player, check in, finish, and
   read the result. Give the test session a fee of 0 on the Manage sessions form unless you want
   a real charge: a written charge cannot be voided from a screen yet.
3. Set `SESSIONS_ENABLED` to `true` in `app/config.js` (a one-line pull request).

**Done on December 3, 2026**, with the league link and the presets. Step 1 was done in part (one
admin, no fees set); step 2 was not: the owner switched the screens on to start the try-out, and
the try-out is the pass by hand.

The switch and the preview link only show or hide screens. They are not access control. Once 0006
is applied, the database answers these functions for any account that calls them, within the
rules above.

## Boundaries

- No email or push is sent. A player who moves in from the waitlist sees it in the app.
- No-shows and late cancellations are recorded, not charged. A no-show fee applies only when one
  is set on the session itself, and no screen sets it.
- League and cup fixtures that belong to a competition are not served by these functions. They
  keep the released rules: a verified player on that competition's season roster.
- A name added without an account has no account to bill. Its fee is recorded under the name and
  reaches nobody's bill.
- A quarter cannot be closed while a session in it is unfinished: the released database refuses.
- Making someone an admin (the Admins page), setting fees (the Fees page) and finding a player by
  name at check-in use table rules released in 0003, not functions of 0006. The check script
  pins those rules for an admin and for a member.
