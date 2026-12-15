# Migration 0026: an admin changes a preset where it stands

The owner's ask of 2026-12-14: a preset can be changed. Until now a preset could be kept from a
session, replaced by another session under its name, and deleted. To change one thing in it (a
limit, a team, the time) an admin started a draft from it, saved the draft, and kept that draft
as the preset again.

0026 adds one function, `update_session_preset`. It creates no table, column, policy, trigger,
role, account or data, and replaces nothing that was released. Migrations 0001–0025 stay
byte-for-byte unchanged. Source: section 33 of `docs/design/schema.sql`; generated output:
[0026_preset_edit.sql](migrations/0026_preset_edit.sql).

**Order:** 0026 needs 0012 (a preset's address) and follows 0025.

## What the function does

`update_session_preset(p_preset, p_expected_updated_at, p_name, p_details)` changes one preset and
answers with it, as `list_session_presets` shows it.

| | |
|---|---|
| Who | An admin, as for every call on presets |
| As last seen | The preset's `updated_at` must be the one the caller read. Changed meanwhile: `preset_conflict` |
| The details | A session's details, as `save_pickup_game` takes them, checked by the same two parsers (`validate_pickup_game_details`, `session_team_details`). The type and the teams must be given: the preset becomes what the details say, whole |
| What the preset keeps of them | The weekday and the clock of the kick-off, in the details' time zone (a saved venue's, where one is chosen); the other times as minutes from the kick-off; the type, the organising team, the place, the kit, the notes and the address; each team's name, limit and whether another club brings it. With teams the limit is the sum of theirs |
| What it does not keep | A date, a fee, an opponent. Details that carry a fee or an opponent are refused, not dropped |
| The name | May change with the rest: 1 to 60 characters on one line. A name another preset has is refused, whatever its capitals: `preset_exists` |
| What stays | The preset's id, who made it and when. No session is read or written |

Errors: `preset_forbidden` (42501); `preset_invalid` (22023), and `pickup_invalid` (22023) from the
two parsers; `preset_conflict`, `preset_missing` and `preset_exists` (P0001).

## 1. Preflight, read-only

Applying a migration is the owner's action. Use the project's `postgres` owner session. Run this
with 0001–0025 installed. All three values must be `true`.

```sql
select
  current_user = 'postgres' as owner_session,
  to_regprocedure('public.save_session_preset(uuid,text,boolean)') is not null
    and to_regprocedure('public.session_preset_json(uuid)') is not null
    and exists (select 1 from information_schema.columns c
                 where c.table_schema = 'public' and c.table_name = 'session_presets' and c.column_name = 'address')
    and to_regprocedure('public.gallery_site_build_start()') is not null as released_0025_ready,
  to_regprocedure('public.update_session_preset(uuid,timestamptz,text,jsonb)') is null
    as migration_0026_not_installed;
```

## 2. Apply once, then check what was installed

Run the **whole** unchanged `0026_preset_edit.sql` once. Its BEGIN/COMMIT makes the installation
atomic: an error leaves nothing behind. Do not rerun 0001–0025.

Then run this. All five values must be `true`.

```sql
select
  (select p.prosecdef and p.prorettype = 'jsonb'::regtype from pg_catalog.pg_proc p
    where p.oid = to_regprocedure('public.update_session_preset(uuid,timestamptz,text,jsonb)'))
    as the_function_is_installed,
  has_function_privilege('authenticated', 'public.update_session_preset(uuid,timestamptz,text,jsonb)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.update_session_preset(uuid,timestamptz,text,jsonb)', 'EXECUTE')
    and not has_function_privilege('public', 'public.update_session_preset(uuid,timestamptz,text,jsonb)', 'EXECUTE')
    as only_signed_in_accounts_may_call_it,
  position('public.is_admin() is not true'
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.update_session_preset(uuid,timestamptz,text,jsonb)'))) > 0
    as it_is_for_admins,
  position('p.updated_at = p_expected_updated_at'
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.update_session_preset(uuid,timestamptz,text,jsonb)'))) > 0
    as it_changes_a_preset_only_as_last_seen,
  not exists (select 1 from unnest(array['anon', 'authenticated']) as api(role_name),
        unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) as privilege(kind)
      where has_table_privilege(api.role_name, 'public.session_presets', privilege.kind))
    as clients_still_cannot_reach_the_table;
```

## 3. Check behaviour on the scratch project

CI already runs the script below on every pull request, against a throwaway database inside the
runner (workflow "Check database migrations"). Running it on the scratch project as well proves
the hosted project behaves the same.

The scratch project must be idle, with every business table empty, no preset, and at most one
bootstrap admin account. The script rolls everything back.

Run the complete [0026_preset_edit_smoke.sql](tests/0026_preset_edit_smoke.sql).
Expected last notice: `0026 preset edit smoke passed; rolling back.`

Never run it on the production project: it inserts and rolls back synthetic accounts.

## 4. Production and the app

Apply 0026 **before** the app that follows it: that app's "Edit preset" calls this function. An
app from before 0026 never calls it, so applying the migration first changes nothing for anyone.

## Boundaries

- A change cannot be undone by the database: the preset holds what was saved last. The presets
  are few and an admin sees each change on Manage sessions.
- A preset still keeps no date: the weekday and the clock are taken from the kick-off the
  details carry, as when a preset is kept from a session.
- Sessions and drafts made from a preset earlier are not touched when the preset changes.
- The list still holds forty presets; changing one adds none.
