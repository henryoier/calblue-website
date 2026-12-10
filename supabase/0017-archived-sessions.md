# Migration 0017: a deleted session is archived, not removed

The owner, on 2026-12-10, hours after 0016 went live: a deleted session should only stop being
shown to people. It is basically never needed again, but it is kept, as archived.

0016 removed a deleted session and its sign-up list for good. From 0017 on, deleting sets
`games.archived_at`, and nothing is removed. Migrations 0001–0016 stay byte-for-byte unchanged.
Source: section 24 of `docs/design/schema.sql`; generated output:
[0017_archived_sessions.sql](migrations/0017_archived_sessions.sql).

**Order:** 0017 needs 0016 (the function it replaces) and follows it.

## What changes

| | |
|---|---|
| One column | `games.archived_at`, empty for every session there is |
| Deleting a cancelled session | `delete_cancelled_session` keeps its name and its answer. It sets `archived_at`, and removes nothing: the session keeps its state (cancelled), its sign-ups and its teams |
| Who, and when | As in 0016: whoever may cancel the session; only a cancelled one; only as last seen; never one with a charge or with locked attendance. Deleting twice is refused |
| The record | One row in `audit_log`: who archived it, and the session before and after |
| The list of sessions | `list_sessions` leaves archived sessions out |
| A session's page, and everything done on it | `session_game` does not find an archived session, as it does not find a draft: the page, signing up, cancelling a place and the rest answer "not found" |
| Manage sessions | `list_managed_sessions` and the old `list_pickup_games` leave archived sessions out, for organisers and for admins |
| Reading the table itself | The public read of `games` (anyone, any session that is not a draft) leaves archived sessions out. Admins and the session's organisers still read the row through the staff policies |
| Money | Untouched. To the money rules an archived session is the cancelled session it was: it is in no attendance report and has no charge |

It creates no function, no table, no policy, no trigger, no role, no account and no data. It
changes no privilege: the five functions are replaced in place.

## 1. Preflight, read-only

Applying a migration is the owner's action. Use the project's `postgres` owner session. Run this
with 0001–0016 installed. All three values must be `true`.

```sql
select
  current_user = 'postgres' as owner_session,
  to_regprocedure('public.delete_cancelled_session(uuid,timestamptz)') is not null
    and to_regprocedure('public.list_managed_sessions(integer)') is not null
    and to_regprocedure('public.session_game(uuid)') is not null
    and exists (select 1 from pg_catalog.pg_policies p
      where p.schemaname = 'public' and p.tablename = 'games' and p.policyname = 'games_public_read')
    as released_0016_ready,
  not exists (select 1 from information_schema.columns c
      where c.table_schema = 'public' and c.table_name = 'games' and c.column_name = 'archived_at')
    as migration_0017_not_installed;
```

## 2. Apply once, then check what was installed

Run the **whole** unchanged `0017_archived_sessions.sql` once. Its BEGIN/COMMIT makes the
installation atomic: an error leaves nothing behind. Do not rerun 0001–0016.

Then run this. All five values must be `true`.

```sql
select
  exists (select 1 from information_schema.columns c
      where c.table_schema = 'public' and c.table_name = 'games' and c.column_name = 'archived_at'
        and c.data_type = 'timestamp with time zone' and c.is_nullable = 'YES')
    as the_column_is_there,
  position('set archived_at = statement_timestamp()'
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.delete_cancelled_session(uuid,timestamptz)'))) > 0
    and position('delete from'
      in lower(pg_catalog.pg_get_functiondef(to_regprocedure('public.delete_cancelled_session(uuid,timestamptz)')))) = 0
    as deleting_archives_and_removes_nothing,
  position('g.archived_at is null' in pg_catalog.pg_get_functiondef(to_regprocedure('public.list_sessions(integer,text)'))) > 0
    and position('g.archived_at is null' in pg_catalog.pg_get_functiondef(to_regprocedure('public.list_managed_sessions(integer)'))) > 0
    and position('g.archived_at is null' in pg_catalog.pg_get_functiondef(to_regprocedure('public.list_pickup_games(integer)'))) > 0
    and position('game.archived_at is not null' in pg_catalog.pg_get_functiondef(to_regprocedure('public.session_game(uuid)'))) > 0
    as no_list_and_no_page_shows_an_archived_session,
  (select p.qual ~ 'archived_at IS NULL' from pg_catalog.pg_policies p
    where p.schemaname = 'public' and p.tablename = 'games' and p.policyname = 'games_public_read')
    as the_public_read_leaves_archived_sessions_out,
  has_function_privilege('authenticated', 'public.delete_cancelled_session(uuid,timestamptz)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.delete_cancelled_session(uuid,timestamptz)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.session_game(uuid)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.session_game(uuid)', 'EXECUTE')
    and not has_column_privilege('anon', 'public.games', 'archived_at', 'SELECT')
    as privileges_are_as_they_were;
```

## 3. Check behaviour on the scratch project

CI already runs the script below on every pull request, against a throwaway database inside the
runner (workflow "Check database migrations"). Running it on the scratch project as well proves
the hosted project behaves the same.

The scratch project must be idle, with every business table empty and at most one bootstrap admin
account. Presets it already holds may stay. The script rolls everything back.

Run the complete [0017_archived_sessions_smoke.sql](tests/0017_archived_sessions_smoke.sql).
Expected last notice: `0017 archive smoke passed; rolling back.`

Never run it on the production project: it inserts and rolls back synthetic accounts.

The check script of 0016 expects the removal 0016 did. It passes on a database that stops at
0016, which is where CI runs it, and no longer on one that has 0017.

## 4. Production and the app

0017 can be applied at any time: the app that is live calls `delete_cancelled_session` and reads
its answer, and both are unchanged. From the moment 0017 is installed, Delete game archives. The
app that follows only changes the words of the confirmation step, which until then still say that
the game is removed for good.

## Bringing an archived session back

No screen does it. The table's owner can, in the SQL editor, by setting `archived_at` back to
null for that session's row. The session is then the cancelled session it was, with its sign-up
list, on its organiser's Manage sessions again. The check script proves this.

## Boundaries

- A session that was deleted while 0016 was the newest migration is gone: 0017 brings nothing
  back. The audit log holds that session's own row as it was, and not its sign-ups.
- Admins and a session's organisers can still read an archived session's row in the table itself
  (the released staff policies). No list and no page of the app shows it to them.
- There is no list of archived sessions in the app, and no button to restore one.
- A name without an account that was on an archived session's list keeps that sign-up.
