# Migration 0016: a cancelled session can be deleted

> **Since [migration 0017](0017-archived-sessions.md) a deleted session is archived, not removed.**
> This page describes what 0016 installed. On a database that has 0017, the function keeps its
> name and its answer, removes nothing, and the check script below no longer passes.

The owner's ask of 2026-12-10, while trying the app out: a cancelled session must be deletable.
Until now a cancelled session stayed on Manage sessions for ever, so the sessions made to try
the app would have stood there beside the real ones.

0016 adds one function, `delete_cancelled_session`. It creates no table, column, policy, trigger,
role, account or data, and replaces nothing that was released. Migrations 0001–0015 stay
byte-for-byte unchanged. Source: section 23 of `docs/design/schema.sql`; generated output:
[0016_delete_cancelled.sql](migrations/0016_delete_cancelled.sql).

**Order:** 0016 needs 0006 (sessions and their teams) and follows 0015.

## What the function does

`delete_cancelled_session(p_game_id, p_expected_updated_at)` deletes one session and answers with
its id.

| | |
|---|---|
| Which session | A pickup, a training or a game whose state is **cancelled**. A draft or a published session is refused: cancel it first |
| Who | Whoever may cancel it: an admin, or the organiser of the session's team |
| As last seen | Its `updated_at` must be the one the caller read, as for every other change to a session |
| Never | A session that has a charge, or whose attendance was locked. The released guards also refuse one inside a closed billing period |
| What goes with it | Its sign-ups and its teams (and, by the released cascade, a role granted for that one session) |
| What stays | Every player, account and name. Someone who was on its list is no longer on it, and that is all |
| The record | One row in `audit_log`: who deleted it, and the session as it was |

Errors: `pickup_forbidden` (42501), `pickup_invalid` (22023), `pickup_conflict` (P0001), the same
three the other session changes raise.

## 1. Preflight, read-only

Applying a migration is the owner's action. Use the project's `postgres` owner session. Run this
with 0001–0015 installed. All three values must be `true`.

```sql
select
  current_user = 'postgres' as owner_session,
  to_regprocedure('public.transition_pickup_game(uuid,timestamptz,text,text)') is not null
    and to_regclass('public.session_teams') is not null
    and to_regprocedure('public.league_links()') is not null
    and to_regclass('public.players_league_ref') is null as released_0015_ready,
  to_regprocedure('public.delete_cancelled_session(uuid,timestamptz)') is null
    as migration_0016_not_installed;
```

## 2. Apply once, then check what was installed

Run the **whole** unchanged `0016_delete_cancelled.sql` once. Its BEGIN/COMMIT makes the
installation atomic: an error leaves nothing behind. Do not rerun 0001–0015.

Then run this. All five values must be `true`.

```sql
select
  (select p.prosecdef and p.prorettype = 'uuid'::regtype from pg_catalog.pg_proc p
    where p.oid = to_regprocedure('public.delete_cancelled_session(uuid,timestamptz)'))
    as the_function_is_installed,
  has_function_privilege('authenticated', 'public.delete_cancelled_session(uuid,timestamptz)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.delete_cancelled_session(uuid,timestamptz)', 'EXECUTE')
    and not has_function_privilege('public', 'public.delete_cancelled_session(uuid,timestamptz)', 'EXECUTE')
    as only_signed_in_accounts_may_call_it,
  position('previous.status <> ''cancelled'''
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.delete_cancelled_session(uuid,timestamptz)'))) > 0
    as it_deletes_only_a_cancelled_session,
  position('from public.charges c where c.game_id = p_game_id'
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.delete_cancelled_session(uuid,timestamptz)'))) > 0
    as it_never_deletes_one_with_a_charge,
  not exists (select 1 from pg_catalog.pg_policies p
      where p.schemaname = 'public' and p.tablename = 'games' and p.cmd in ('DELETE', 'ALL'))
    as clients_still_cannot_delete_from_the_table;
```

## 3. Check behaviour on the scratch project

CI already runs the script below on every pull request, against a throwaway database inside the
runner (workflow "Check database migrations"). Running it on the scratch project as well proves
the hosted project behaves the same.

The scratch project must be idle, with every business table empty and at most one bootstrap admin
account. Presets it already holds may stay. The script rolls everything back.

Run the complete [0016_delete_cancelled_smoke.sql](tests/0016_delete_cancelled_smoke.sql).
Expected last notice: `0016 delete smoke passed; rolling back.`

Never run it on the production project: it inserts and rolls back synthetic accounts.

## 4. Production and the app

Apply 0016 **before** the app that follows it: that app's "Delete game" calls this function. An
app from before 0016 never calls it, so applying the migration first changes nothing for anyone.

## Boundaries

- A deleted session cannot be brought back. The audit log keeps the session's own row as it was,
  not its list of sign-ups.
- Only a cancelled session can be deleted, on purpose: cancelling asks for a reason and is the
  step that tells people the session is off. Deleting is the clean-up after it.
- The attendance report never counted a cancelled session, so deleting one changes no count and
  no amount due.
- A name without an account that was only on the deleted session's list stays in the database as
  a player with no sign-up, as it does when it is taken off a list.
