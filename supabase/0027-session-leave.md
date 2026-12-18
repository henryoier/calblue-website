# Migration 0027: personal leave from a session

Source: section 34 of `docs/design/schema.sql`. Apply [0027_session_leave.sql](migrations/0027_session_leave.sql)
**once after 0001–0026 and before the app**. No earlier migration changes, and no earlier cancellation
is backfilled. The app must not fall back to a reasonless cancellation if a call fails.

## Contract

- `leave_session(p_session uuid, p_player uuid, p_reason text, p_device text default null)`
  works on pickup, training and friendly sessions, from a place or the waitlist. Null device:
  the account must be allowed to register the player (including a guardian acting for a child).
  Otherwise the device must match that particular guest. An invalid device never falls back to
  account authority. Neither staff status nor knowledge of a player id is proof of ownership.
- Pass plain text, not markup. The server trims Unicode whitespace, BOM and zero-width space
  at the edges and requires 1–120 Unicode code points. Joiners alone are not a reason. Interior
  spacing and legitimate Unicode text are preserved. Invalid input: `session_invalid_reason`
  (22023). The existing `session_invalid`, `session_forbidden`, `session_conflict`, `session_closed`
  and `session_not_found` errors still apply.
- After the billing, session and registration locks, a new leave stores a snapshot of the team
  name (including a requested team) and the withdrawal time. `session_unseat` still controls the
  window, attendance checks, late flag, promotion and response. A refusal rolls back the whole
  operation. A valid retry returns the same cancellation result, without changing the reason or
  time. A missing registration, staff removal or old cancellation cannot be turned into leave.
  Rejoining either list, including an admin addition, deletes the current leave. A later leave is
  a new one. The RPC has no registration version: do not replay an old request after rejoining.
- The old `cancel_sign_up_by_name` is removed. `cancel_session_sign_up` is only for an authenticated
  admin removing another player's registration, never their own or a player they own as guardian.
  A device-only guest has no account relationship; this two-argument admin call has no device proof.
  The app must use `leave_session` for the user's own device names. Cancelling the whole event still
  uses `transition_pickup_game` and the event's separate, public cancellation reason. Neither action
  creates a personal leave. Direct API writes cannot create or change session membership; the
  released paths for other fixture kinds and session attendance are unchanged.

`session_detail` adds `can_view_leave_reasons` (boolean) and `leaves` (array, newest first, empty
when there are none). Each entry has `display_name`, `chinese_name` and `photo_url` as on the
attendance list, plus these **always present** keys:

| Fields | Who gets a value instead of JSON null |
|---|---|
| `reason`, `cancelled_at` (ISO timestamp) | Session staff (`is_admin` or `manages_game`), or someone with a player on this session's list, waitlist or current personal leave, including a matching device |
| `player_id`, `team_name` (when known) | Session staff or the account, guardian or device for that specific player |

A shared URL, unrelated sign-up, old cancellation, staff removal or cancelled event does not grant
access. Reasons are not in `game_registrations`, the audit log, a view, the session feed or a
Realtime publication. `session_leaves` has RLS, no policies and no API grants. Keep it out of
publications, request logs and generic audit triggers. Do not cache personalized responses across
viewers. Anyone allowed to join can become a participant; reasons should not contain sensitive
medical or contact details.

## 1. Preflight (read-only)

Use the same Supabase database owner as for prior migrations. Confirm the ledger through 0026,
no additional cancellation overloads or custom publications, and **three true values** below.
Stop on unexpected schema, ownership or privileges. A non-Supabase test fixture also needs the
standard `service_role` role so its default grants can be revoked.

```sql
select
  current_user = 'postgres' and exists (select from pg_catalog.pg_roles where rolname='service_role')
    and (select pg_catalog.pg_get_userbyid(relowner) = current_user from pg_catalog.pg_class where oid='public.game_registrations'::regclass)
    as owner_session,
  to_regprocedure('public.update_session_preset(uuid,timestamptz,text,jsonb)') is not null
    and to_regprocedure('public.session_unseat(uuid,uuid)') is not null
    and to_regprocedure('public.session_detail(uuid,text)') is not null
    and to_regprocedure('public.cancel_session_sign_up(uuid,uuid)') is not null
    and to_regprocedure('public.cancel_sign_up_by_name(uuid,text,uuid)') is not null
    and not exists (select from pg_catalog.pg_publication where puballtables)
    and not exists (select from pg_catalog.pg_publication_namespace where pnnspid='public'::regnamespace)
    as released_0026_ready,
  to_regclass('public.session_leaves') is null
    and to_regprocedure('public.leave_session(uuid,uuid,text,text)') is null as migration_0027_not_installed;
```

## 2. Apply and verify

Run the **whole** generated file as one transaction, not individual statements. The trigger,
withdrawal call, access changes and old-path restrictions take effect together. Do not reapply
previous files or reinstate the old calls. Verify **five true values**:

```sql
select
  (select relrowsecurity from pg_catalog.pg_class where oid='public.session_leaves'::regclass)
    and not exists (select from pg_catalog.pg_policy where polrelid='public.session_leaves'::regclass)
    and not exists (select from pg_catalog.pg_publication_tables where schemaname='public' and tablename='session_leaves')
    and not exists (select from pg_catalog.pg_trigger where tgrelid='public.session_leaves'::regclass and not tgisinternal)
    as private_storage,
  not exists (select from unnest(array['anon','authenticated','service_role']) api(role_name)
    where has_table_privilege(api.role_name,'public.session_leaves','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       or has_any_column_privilege(api.role_name,'public.session_leaves','SELECT,INSERT,UPDATE,REFERENCES')) as no_direct_access,
  has_function_privilege('anon','public.leave_session(uuid,uuid,text,text)','EXECUTE')
    and has_function_privilege('authenticated','public.leave_session(uuid,uuid,text,text)','EXECUTE')
    and not has_function_privilege('public','public.leave_session(uuid,uuid,text,text)','EXECUTE') as new_call,
  to_regprocedure('public.cancel_sign_up_by_name(uuid,text,uuid)') is null
    and not has_function_privilege('anon','public.cancel_session_sign_up(uuid,uuid)','EXECUTE')
    and has_function_privilege('authenticated','public.cancel_session_sign_up(uuid,uuid)','EXECUTE')
    and position('public.owns_player(p_player)' in pg_catalog.pg_get_functiondef('public.cancel_session_sign_up(uuid,uuid)'::regprocedure)) > 0
    as old_paths_closed,
  (select count(*)=2 from pg_catalog.pg_trigger where tgrelid='public.game_registrations'::regclass
    and tgname in ('greg_session_membership','greg_session_leave') and tgenabled='O')
    and position('can_view_leave_reasons' in pg_catalog.pg_get_functiondef('public.session_detail(uuid,text)'::regprocedure)) > 0
    as guards_and_detail;
```

## 3. Disposable database only

On an idle, empty scratch Supabase database with no accounts, run the complete
[0027_session_leave_smoke.sql](tests/0027_session_leave_smoke.sql) after 0027. Expected notice:
`0027 session leave smoke passed; rolling back.` Never run the smoke on production or member data.
It uses real API roles with synthetic claims, not real Auth logins or an HTTP schema cache. Earlier
smokes belong immediately after their own migrations, before the old interfaces are retired.

## 4. Rollout

Verify the database first, then refresh the API schema cache if needed and release the new app.
Stale personal calls fail closed; prompt users to refresh. If app rollout fails, keep the SQL
protections and fix forward. Do not restore reasonless cancellation or copy leave data elsewhere.
