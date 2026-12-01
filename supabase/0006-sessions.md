# Migration 0006: session sign-up, attendance and finishing

A session is a pickup or training game. Migration 0006 adds the database functions behind the
member screens (session list, sign-up, waitlist, cancel), check-in, finishing and the attendance
report, and lets the management functions of 0005 handle training sessions.

It creates no table, no role, no account and no data. It changes no released rule about who may
sign up, who may mark attendance or how a fee is worked out: the new functions call the released
checks. Migrations 0001–0005 stay byte-for-byte unchanged. Source: section 13 of
`docs/design/schema.sql`; generated output: [0006_sessions.sql](migrations/0006_sessions.sql).
The design is in [docs/design/sessions.md](../docs/design/sessions.md).

**Order:** 0006 needs 0005. Apply 0005 first (its own guide: [0005-pickup-games.md](0005-pickup-games.md)).

## What it installs

| Function | Who may call it | What it does |
|---|---|---|
| `list_sessions(offset)` | Anyone, signed in or not | Published sessions that have not started, with places taken, number waiting and the fee. A signed-in caller also gets their own and their children's sign-ups |
| `session_detail(session)` | Anyone, signed in or not | One session. Names go to verified members, the session's organisers, captains and admins. The check-in roster goes to captains and admins |
| `sign_up_for_session(session, player)` | A signed-in account, for itself or its child | A place, or a waitlist spot when full, in one step. Repeating it returns the same sign-up |
| `cancel_session_sign_up(session, player)` | The same account, or an admin | Gives the place back until kick-off. After the sign-up deadline it is recorded as late |
| `mark_session_attendance(session, players, attendance)` | Admins and the session's captains | Marks signed-up players present, absent, excused or not marked |
| `add_walk_in(session, player)` | Admins | Gives a place to someone who turned up and marks them present. A full session's limit rises by one |
| `list_sessions_to_finish()` | Any signed-in account | Sessions past kick-off that the caller may finish. Empty for everyone else |
| `preview_session_charges(session)` | Admins and the session's captains | Who would be charged, how much and why. Writes nothing |
| `finalise_session(session, expected_players, expected_total)` | Admins and the session's captains | Marks the session played, writes the charges through the released writer and locks it. Refused before kick-off, and when attendance changed after the preview |
| `attendance_report(from, to)` | Admins | Attendance per session and per player between two dates |
| `list_managed_sessions(offset)` | Admins and team organisers | The management list of 0005, with training sessions and the type of each row |

Seven private helpers (`session_game`, `session_summary`, `session_my_sign_ups`,
`session_my_players`, `session_sign_up_result`, `session_attendance_counts`,
`session_charge_lines`) are callable by no API role.

Four functions of 0005 get new bodies and keep their privileges: `guard_pickup_game_write`,
`validate_pickup_game_details`, `save_pickup_game` and `transition_pickup_game`. A pickup behaves
as before. What changes:

- A session may be created as `training`. The type is chosen at creation and cannot change.
- Training sessions can be written only through these functions, like pickups.
- Raising a session's limit moves waiting players in, longest wait first. Removing the limit
  seats everyone waiting.

One policy is added: `games_training_staff_read` lets a team's organisers read that team's
training drafts, as `games_pickup_staff_read` does for pickups.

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
       'session_attendance_counts','session_charge_lines','list_sessions','session_detail',
       'sign_up_for_session','cancel_session_sign_up','mark_session_attendance','add_walk_in',
       'list_sessions_to_finish','preview_session_charges','finalise_session',
       'attendance_report','list_managed_sessions'))
    and not exists (select 1 from pg_catalog.pg_policy
     where polrelid = to_regclass('public.games') and polname = 'games_training_staff_read')
    as migration_0006_not_installed,
  (select count(*) from public.games g where g.game_type = 'training') as training_sessions_today;
```

`training_sessions_today` is for information. Training sessions that already exist stay as they
are; after 0006 they can be changed only through the management functions.

## 2. Apply once, then check what was installed

Run the **whole** unchanged `0006_sessions.sql` once. Its BEGIN/COMMIT makes the installation
atomic: an error leaves nothing behind. It is not safe to run twice. Do not rerun 0001–0005.

Then run this. All five values must be `true`.

```sql
with expected(signature, api) as (values
  ('public.session_game(uuid)', 'none'), ('public.session_summary(uuid)', 'none'),
  ('public.session_my_sign_ups(uuid)', 'none'), ('public.session_my_players()', 'none'),
  ('public.session_sign_up_result(uuid)', 'none'), ('public.session_attendance_counts(uuid)', 'none'),
  ('public.session_charge_lines(uuid)', 'none'),
  ('public.list_sessions(integer)', 'anyone'), ('public.session_detail(uuid)', 'anyone'),
  ('public.sign_up_for_session(uuid,uuid)', 'signed_in'),
  ('public.cancel_session_sign_up(uuid,uuid)', 'signed_in'),
  ('public.mark_session_attendance(uuid,uuid[],text)', 'signed_in'),
  ('public.add_walk_in(uuid,uuid)', 'signed_in'), ('public.list_sessions_to_finish()', 'signed_in'),
  ('public.preview_session_charges(uuid)', 'signed_in'),
  ('public.finalise_session(uuid,integer,numeric)', 'signed_in'),
  ('public.attendance_report(date,date)', 'signed_in'),
  ('public.list_managed_sessions(integer)', 'signed_in')
), routines as (
  select e.*, p.oid, p.prosecdef, p.proowner, p.proconfig
    from expected e left join pg_catalog.pg_proc p on p.oid = to_regprocedure(e.signature)
)
select
  count(oid) = 18 and bool_and(prosecdef
    and pg_catalog.pg_get_userbyid(proowner) = current_user) as functions_ready,
  count(oid) = 18 and bool_and(coalesce(proconfig @> array['search_path=""'], false)) as paths_fixed,
  count(oid) = 18 and bool_and(coalesce(
    has_function_privilege('anon', oid, 'EXECUTE') = (api = 'anyone')
    and has_function_privilege('authenticated', oid, 'EXECUTE') = (api <> 'none'), false))
    as execution_acl_ready,
  exists (select 1 from pg_catalog.pg_policy where polrelid = to_regclass('public.games')
    and polname = 'games_training_staff_read' and polcmd = 'r') as training_policy_ready,
  pg_catalog.pg_get_functiondef(to_regprocedure('public.guard_pickup_game_write()'))
    like '%(''pickup'',''training'')%' as guard_covers_training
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

1. Open the app with the preview, sign in as an admin, and set the two fees on the Fees page (0
   means no fee). Until a fee is set, finishing a session charges nobody.
2. One pass by hand with three accounts, each with the preview on: sign up, fill the session,
   join the waitlist, cancel, check in, finish, and read the result. Give the test session a fee
   of 0 on the Manage sessions form unless you want a real charge: a written charge cannot be
   voided from a screen yet.
3. Set `SESSIONS_ENABLED` to `true` in `app/config.js` (a one-line pull request).

The switch and the preview link only show or hide screens. They are not access control. Once 0006
is applied, the database answers these functions for any account that calls them, within the
rules above.

## Boundaries

- No email or push is sent. A player who moves in from the waitlist sees it in the app.
- No-shows and late cancellations are recorded, not charged. A no-show fee applies only when one
  is set on the session itself, and no screen sets it.
- League and cup fixtures are not served by these functions. They keep the released rules:
  a verified player on that competition's season roster.
- A guest with no account can be added at check-in. Their fee is recorded under their name and
  reaches nobody's bill.
- A quarter cannot be closed while a session in it is unfinished: the released database refuses.
