# Migration 0012: a session's opponent and address

A session's page lists what there is to know, one thing on a line. Two of the things the admins
asked for on 2026-12-08 had no place in the database's session functions: who a game is against,
and the address to go to when the session is not at a saved venue.

It adds one column to `games` and one to `session_presets`, replaces the bodies of five released
functions, and makes the organisers' list again with two more columns. It creates no table,
policy, trigger, role, account or data. Migrations 0001–0011 stay byte-for-byte unchanged.
Source: section 19 of `docs/design/schema.sql`; generated output:
[0012_opponent_address.sql](migrations/0012_opponent_address.sql).

**It changes nobody's rights.** Who may save a session, read the organisers' list or keep a preset
is as it was.

**Order:** 0012 needs 0011, whose bodies of `save_pickup_game` and `save_session_preset` it
replaces.

## What it adds

| | |
|---|---|
| `games.opponent` | There since 0001 as free text; no function wrote it. Now part of a session's details: one line, at most 100 characters |
| `games.address` | New. An address typed for this one session: one line, at most 200 characters. Shown in the place of the saved venue's address |
| `session_presets.address` | New. A preset remembers the address, and not the opponent |

| Function | What differs from the released body |
|---|---|
| `validate_pickup_game_details` (private) | The details may carry `"opponent"` and `"address"`: text or null, trimmed, one line, within their limits |
| `save_pickup_game` | Writes the two. **An update that does not send a key keeps what the session has** |
| `session_summary` (private; inside `session_detail` and `list_sessions`) | Returns the two |
| `list_managed_sessions` | Returns the two, after the columns it had. A function's columns cannot be changed in place, so it is dropped and created again in the same transaction, with the body and the privileges it had |
| `session_preset_json` (private), `save_session_preset` | A preset carries the session's address |

## Who sees what

Everyone who can read a session reads its opponent and its address. Only an organiser of the
session's team, or an admin, can set them, with the rest of the session's form.

## 1. Preflight, read-only

Applying a migration is the owner's action. Use the project's `postgres` owner session. Run this
with 0001–0011 installed. All three values must be `true`.

```sql
select
  current_user = 'postgres' as owner_session,
  to_regprocedure('public.list_managed_sessions(integer)') is not null
    and to_regprocedure('public.session_summary(uuid)') is not null
    and to_regprocedure('public.session_preset_json(uuid)') is not null
    and exists (select 1 from information_schema.columns c
      where c.table_schema = 'public' and c.table_name = 'session_teams'
        and c.column_name = 'outside') as released_0011_ready,
  not exists (select 1 from information_schema.columns c
    where c.table_schema = 'public' and c.table_name in ('games', 'session_presets')
      and c.column_name = 'address') as migration_0012_not_installed;
```

## 2. Apply once, then check what was installed

Run the **whole** unchanged `0012_opponent_address.sql` once. Its BEGIN/COMMIT makes the
installation atomic: an error leaves nothing behind, and the organisers' list is never missing.
Do not rerun 0001–0011.

Then run this. All five values must be `true`.

```sql
select
  (select count(*) = 2 and bool_and(c.data_type = 'text' and c.is_nullable = 'YES')
     from information_schema.columns c
    where c.table_schema = 'public' and c.table_name in ('games', 'session_presets')
      and c.column_name = 'address') as two_address_columns,
  position('''opponent'',''address'''
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.validate_pickup_game_details(jsonb)'))) > 0
    and position('address=case when p_details ? ''address'''
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.save_pickup_game(uuid,timestamptz,jsonb)'))) > 0
    and position('''opponent'', g.opponent, ''address'', g.address'
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.session_summary(uuid)'))) > 0
    and position('''address'', p.address'
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.session_preset_json(uuid)'))) > 0
    and position('game.address'
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.save_session_preset(uuid,text,boolean)'))) > 0
    as the_five_functions_know_them,
  (select count(*) = 1 from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'list_managed_sessions')
    and position('opponent text, address text'
      in pg_catalog.pg_get_function_result(to_regprocedure('public.list_managed_sessions(integer)'))) > 0
    as the_organisers_list_returns_them,
  not has_function_privilege('anon', 'public.list_managed_sessions(integer)', 'EXECUTE')
    and has_function_privilege('authenticated', 'public.list_managed_sessions(integer)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.save_pickup_game(uuid,timestamptz,jsonb)', 'EXECUTE')
    and has_function_privilege('authenticated', 'public.save_pickup_game(uuid,timestamptz,jsonb)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.session_summary(uuid)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.session_summary(uuid)', 'EXECUTE')
    as privileges_are_as_they_were,
  not exists (select 1 from public.games g where g.address is not null)
    and not exists (select 1 from public.session_presets p where p.address is not null)
    as no_session_has_an_address_yet;
```

## 3. Check behaviour on the scratch project

CI already runs the script below on every pull request, against a throwaway database inside the
runner (workflow "Check database migrations"). Running it on the scratch project as well proves
the hosted project behaves the same.

The scratch project must be idle, with every business table empty and at most one bootstrap admin
account. Presets it already holds may stay. The script rolls everything back.

Run the complete [0012_opponent_address_smoke.sql](tests/0012_opponent_address_smoke.sql). Expected
last notice: `0012 opponent and address smoke passed; rolling back.`

Never run it on the production project: it inserts and rolls back synthetic accounts.

## 4. Production comes before the app

The session form that follows sends the two with every session. **Apply 0012 to the production
project before that app is deployed**: a database without 0012 refuses details that carry a key
it does not know, so no session could be saved. The other order is safe: the app from before 0012
sends neither key, so each session keeps what it has; it ignores the two extra columns of the
organisers' list and the two extra facts of a session.

## Boundaries

- Nothing checks that an address exists, and it is not a link: the page shows it as text.
- An opponent can be set on any session; the form offers it and the page shows it wherever it is
  set. A game's title usually names the opponent already.
- A preset saved before 0012 has no address. A draft started from it has none until the preset is
  saved again.
- A session's saved venue keeps its own address. The typed address is shown instead of it, not
  beside it.
