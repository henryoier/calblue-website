# Migration 0009: a date of birth its manager can correct

A date of birth was set when an identity was created. After that only an admin could change it,
and no screen let an admin do so, so a wrong or missing date stayed wrong. Migration 0009 lets
whoever manages an identity correct its date of birth: the account itself for its own identity,
the guardian for a child's.

It creates no table, column, function, role, account or data. It replaces the body of one
released function, the row guard `guard_verification()` on `players`, and changes one branch of
it. Migrations 0001–0008 stay byte-for-byte unchanged. Source: section 16 of
`docs/design/schema.sql`; generated output: [0009_date_of_birth.sql](migrations/0009_date_of_birth.sql).
The app's side is in [app/identity.md](../app/identity.md).

**Order:** 0009 needs 0003, which created the guard. It is written to follow 0008.

## What it changes

| | Before | After |
|---|---|---|
| The account changes the date of birth of its own identity | Refused (`player_verification_forbidden`) | Accepted, unless the new date makes the identity a minor's (`minor_requires_guardian`) |
| A guardian changes a child's date of birth | Refused | Accepted, a minor's date or an adult's |
| A date of birth is taken away, or one is filled in where there was none | Refused | Accepted |
| Anyone else | No such row (row-level security) | The same |
| An admin | Any date | The same |

What stays as it was:

- An identity an account holds for itself is an adult's. Eighteen today counts as an adult.
- The verification decision and its note are the admins' alone.
- The ownership columns (`account_id`, `guardian_account_id`, the claim code, `created_at`) cannot change.
- Creating an identity follows the same rules as before.
- The guard runs as its caller, no API role may call it, and the trigger `players_auth_guard` calls it.

A verified identity stays verified when its date of birth is corrected, and nothing records who
corrected it or what it was before. If eligibility for an age group ever depends on the date,
that needs its own change.

## 1. Preflight, read-only

Applying a migration is the owner's action. Use the project's `postgres` owner session. Run this
with 0001–0008 installed. All three values must be `true`.

```sql
select
  current_user = 'postgres' as owner_session,
  to_regprocedure('public.guard_verification()') is not null
    and exists (select 1 from pg_catalog.pg_trigger t
     where t.tgrelid = to_regclass('public.players') and t.tgname = 'players_auth_guard'
       and t.tgfoid = to_regprocedure('public.guard_verification()')) as released_guard_ready,
  position('new.date_of_birth is distinct from old.date_of_birth'
    in pg_catalog.pg_get_functiondef(to_regprocedure('public.guard_verification()'))) = 0 as migration_0009_not_installed;
```

## 2. Apply once, then check what was installed

Run the **whole** unchanged `0009_date_of_birth.sql` once. Its BEGIN/COMMIT makes the
installation atomic: an error leaves nothing behind. Do not rerun 0001–0008.

Then run this. All four values must be `true`.

```sql
select
  position('new.date_of_birth is distinct from old.date_of_birth'
    in pg_catalog.pg_get_functiondef(to_regprocedure('public.guard_verification()'))) > 0 as migration_0009_installed,
  not (select p.prosecdef from pg_catalog.pg_proc p where p.oid = to_regprocedure('public.guard_verification()'))
    as guard_runs_as_its_caller,
  not has_function_privilege('anon', 'public.guard_verification()', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.guard_verification()', 'EXECUTE') as no_api_role_may_call_it,
  (select count(*) from pg_catalog.pg_trigger t
    where t.tgrelid = to_regclass('public.players') and not t.tgisinternal and t.tgenabled <> 'D'
      and t.tgname = 'players_auth_guard' and t.tgfoid = to_regprocedure('public.guard_verification()')) = 1
    as trigger_still_calls_it;
```

## 3. Check behaviour on the scratch project

CI already runs the script below on every pull request, against a throwaway database inside the
runner (workflow "Check database migrations"). Running it on the scratch project as well proves
the hosted project behaves the same.

The scratch project must be idle, with every business table empty and at most one bootstrap admin
account. The script rolls everything back.

Run the complete [0009_date_of_birth_smoke.sql](tests/0009_date_of_birth_smoke.sql). Expected
last notice: `0009 date of birth smoke passed; rolling back.`

Never run it on the production project: it inserts and rolls back synthetic accounts.

## 4. After production

The app's form sends a date of birth only when the member changed it. Until 0009 is applied to
the production project, a changed date is refused there, and the form answers as it does for an
identity the account cannot reach ("This identity is unavailable or you no longer have access").
Every other field saves as before.

## Boundaries

- No screen lets an admin correct somebody else's date of birth. The database lets an admin do
  it, as before.
- The age of 18 is the database's `current_date`, in UTC. The form checks with the same date.
