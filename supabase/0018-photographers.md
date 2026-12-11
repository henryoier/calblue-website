# Migration 0018: the photographer role

The owner's ask of 2026-12-10: some people should be able to put photos into the galleries
themselves, instead of the owner being sent a shared folder and having each album added by a
pull request. Who may upload is a new club-wide role, **photographer**. A member asks for it and
an admin approves, or an admin gives it to an account directly.

0018 adds the role and the asking, and nothing a photographer can do yet: albums and uploading
come in later migrations. Migrations 0001–0017 stay byte-for-byte unchanged. Source: section 25
of `docs/design/schema.sql`; generated output:
[0018_photographers.sql](migrations/0018_photographers.sql).

**Order:** 0018 follows 0017. It needs 0001 (accounts and their roles) and 0003 (who is an admin).

## What it adds

| | |
|---|---|
| The role | `photographer` is one more value `profiles.roles` may hold. It is mirrored into the account's token and its changes are logged, as for every role (0001, 0003) |
| The requests | A table, `photographer_requests`: one row for each account that asked or was given the role. No API role can read or write it |
| `photographer_status()` | For the caller: whether they are a photographer, whether they are an admin, and what became of their request (`none`, `pending`, `declined`) |
| `request_photographer(note)` | The caller asks. The note is optional, one line, 300 characters. Asking while a request waits changes nothing. A request that was turned down cannot be asked again |
| `list_photographers()` | For admins: who is waiting, the longest first, and who is a photographer |
| `set_photographer(account, yes or no)` | For admins: give the role or take it away. Giving it answers the account's request; taking it away forgets the request, so the person may ask again |
| `decline_photographer_request(account)` | For admins: turn a waiting request down |
| `is_photographer()` | A helper for later migrations, not callable by clients: the caller is a photographer or an admin. It reads the account's row and not its token, so an approval and a removal count at once |

Errors: `photographer_forbidden` (42501), `photographer_invalid` (22023), `photographer_conflict`
(P0001).

Nobody becomes a photographer by this migration, and nobody's rights change.

## 1. Preflight, read-only

Applying a migration is the owner's action. Use the project's `postgres` owner session. Run this
with 0001–0017 installed. All three values must be `true`.

```sql
select
  current_user = 'postgres' as owner_session,
  exists (select 1 from pg_catalog.pg_constraint c
      where c.conrelid = 'public.profiles'::regclass and c.conname = 'profiles_roles_check')
    and to_regprocedure('public.is_admin()') is not null
    and exists (select 1 from information_schema.columns c
      where c.table_schema = 'public' and c.table_name = 'games' and c.column_name = 'archived_at')
    as released_0017_ready,
  to_regclass('public.photographer_requests') is null
    and to_regprocedure('public.set_photographer(uuid,boolean)') is null
    as migration_0018_not_installed;
```

## 2. Apply once, then check what was installed

Run the **whole** unchanged `0018_photographers.sql` once. Its BEGIN/COMMIT makes the
installation atomic: an error leaves nothing behind. Do not rerun 0001–0017.

Then run this, straight after applying. All five values must be `true`.

```sql
select
  (select pg_catalog.pg_get_constraintdef(c.oid) ~ '''photographer''' from pg_catalog.pg_constraint c
    where c.conrelid = 'public.profiles'::regclass and c.conname = 'profiles_roles_check')
    as the_role_can_be_held,
  (select c.relrowsecurity from pg_catalog.pg_class c where c.oid = 'public.photographer_requests'::regclass)
    and not has_table_privilege('anon', 'public.photographer_requests', 'SELECT')
    and not has_table_privilege('authenticated', 'public.photographer_requests', 'SELECT')
    and not has_table_privilege('authenticated', 'public.photographer_requests', 'INSERT')
    as no_api_role_touches_the_requests,
  (select count(*) = 5 from unnest(array['public.photographer_status()', 'public.request_photographer(text)',
      'public.list_photographers()', 'public.set_photographer(uuid,boolean)',
      'public.decline_photographer_request(uuid)']) as listed(signature)
    where has_function_privilege('authenticated', listed.signature, 'EXECUTE')
      and not has_function_privilege('anon', listed.signature, 'EXECUTE'))
    as signed_in_accounts_call_the_five,
  not has_function_privilege('authenticated', 'public.is_photographer()', 'EXECUTE')
    and not has_function_privilege('anon', 'public.is_photographer()', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.photographer_person(uuid)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.photographer_person(uuid)', 'EXECUTE')
    as no_api_role_calls_the_helpers,
  not exists (select 1 from public.profiles p where 'photographer' = any(p.roles))
    and not exists (select 1 from public.photographer_requests)
    as nobody_is_a_photographer_yet;
```

## 3. Check behaviour on the scratch project

CI already runs the script below on every pull request, against a throwaway database inside the
runner (workflow "Check database migrations"). Running it on the scratch project as well proves
the hosted project behaves the same.

The scratch project must be idle, with every business table empty and at most one bootstrap admin
account. Presets it already holds may stay. The script rolls everything back.

Run the complete [0018_photographers_smoke.sql](tests/0018_photographers_smoke.sql).
Expected last notice: `0018 photographer smoke passed; rolling back.`

Never run it on the production project: it inserts and rolls back synthetic accounts.

## 4. Production and the app

Apply 0018 **before** the app that follows it. That app knows the role; an app from before 0018
does not, and its Admins page refuses to list an account whose roles it does not know. Nobody can
be given the role until the new app is live, because only its Photographers page does it.

## Boundaries

- The token of an account that was just made a photographer does not name the role until it is
  refreshed (within the hour, or by "Refresh my access" at the bottom of any page). The menu
  follows the token. What a photographer may do follows the account's row, at once.
- A request that was turned down is not asked again by the member. An admin gives the role
  directly; taking the role away afterwards clears the record, and the member may ask again.
- An admin may do what photographers do without holding the role.
- This migration gives a photographer nothing to do. Albums and uploading are later migrations.
