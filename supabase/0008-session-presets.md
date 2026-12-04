# Migration 0008: session presets for admins

An admin types the same details every week: the Thursday pickup with its four teams, the Tuesday
training on its field. A preset keeps those details under a name. Starting a draft from a preset
leaves only the date to check. Migration 0008 adds what that needs in the database: one table
that holds the presets, and three functions an admin calls.

It creates no role, no account and no data. Migrations 0001–0007 stay byte-for-byte unchanged.
Source: section 15 of `docs/design/schema.sql`; generated output:
[0008_session_presets.sql](migrations/0008_session_presets.sql). The app's side is in
[app/sessions.md](../app/sessions.md), "Presets".

**Order:** 0008 needs 0007. Apply 0007 first (its own guide: [0007-league-link.md](0007-league-link.md)).

## What it installs

**One table:** `session_presets`. A preset holds a name (1 to 60 characters, one preset per name
whatever its capitals), the session's type, organising team, saved venue, title, field, time
zone, limit, kit and notes, the teams with their names and limits, and the kick-off as a weekday
and a clock time. The other times are kept as minutes from the kick-off: gathering, the end, and
the opening and closing of sign-up. A preset holds **no date and no fee**.

No API role can read or write the table. Row-level security is on and there is no policy.

**Three functions for a signed-in account**, each of which refuses everyone but an admin
(`preset_forbidden`):

| Function | What it does |
|---|---|
| `list_session_presets()` | Every preset, by name |
| `save_session_preset(session, name, replace)` | Keeps the stored session's details under the name. Everything is read from the session and its teams, each team with the limit it has now. A name in use is refused (`preset_exists`) unless `replace` is true. Forty presets are the most (`preset_limit`) |
| `delete_session_preset(preset)` | Deletes a preset (`preset_missing` when it is already gone). Sessions made from it are not touched |

**One helper** no API role may call: `session_preset_json(preset)`, the preset as the app reads it.

What it does **not** do:

- A preset gives no way to create or change a session. The app fills the ordinary form from a
  preset, and the draft is saved through `save_pickup_game`, with that function's own checks.
- It replaces no released function and changes no released table.

## 1. Preflight, read-only

Applying a migration is the owner's action. Use the project's `postgres` owner session. Run this
with 0001–0007 installed. All four values must be `true`.

```sql
select
  current_user = 'postgres' as owner_session,
  to_regprocedure('public.link_league_player(text,text)') is not null
    and to_regprocedure('public.league_links()') is not null as migration_0007_installed,
  to_regclass('public.session_teams') is not null
    and to_regprocedure('public.is_admin()') is not null
    and to_regprocedure('public.touch_updated_at()') is not null as released_helpers_ready,
  to_regclass('public.session_presets') is null
    and not exists (select 1 from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in ('session_preset_json','list_session_presets',
       'save_session_preset','delete_session_preset')) as migration_0008_not_installed;
```

## 2. Apply once, then check what was installed

Run the **whole** unchanged `0008_session_presets.sql` once. Its BEGIN/COMMIT makes the
installation atomic: an error leaves nothing behind. It is not safe to run twice. Do not rerun
0001–0007.

Then run this. All seven values must be `true`.

```sql
select
  to_regclass('public.session_presets') is not null as table_exists,
  (select c.relrowsecurity from pg_catalog.pg_class c where c.oid = to_regclass('public.session_presets'))
    and not exists (select 1 from pg_catalog.pg_policy p where p.polrelid = to_regclass('public.session_presets'))
    as row_security_on_and_no_policy,
  not exists (select 1 from unnest(array['anon','authenticated']) as api(role_name),
      unnest(array['SELECT','INSERT','UPDATE','DELETE']) as privilege(kind)
     where has_table_privilege(api.role_name, 'public.session_presets', privilege.kind)) as no_api_role_reaches_the_table,
  not exists (select 1 from unnest(array['public.list_session_presets()',
      'public.save_session_preset(uuid,text,boolean)', 'public.delete_session_preset(uuid)']) as callable(signature)
     where has_function_privilege('anon', callable.signature, 'EXECUTE')
        or not has_function_privilege('authenticated', callable.signature, 'EXECUTE')) as signed_in_calls_only,
  not has_function_privilege('anon', 'public.session_preset_json(uuid)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.session_preset_json(uuid)', 'EXECUTE') as helper_is_private,
  to_regclass('public.session_presets_name') is not null
    and exists (select 1 from pg_catalog.pg_trigger t
     where t.tgrelid = to_regclass('public.session_presets') and t.tgname = 'session_presets_touch') as index_and_trigger_exist,
  (select count(*) from public.session_presets) = 0 as no_preset_yet;
```

## 3. Check behaviour on the scratch project

CI already runs the script below on every pull request, against a throwaway database inside the
runner (workflow "Check database migrations"). Running it on the scratch project as well proves
the hosted project behaves the same.

The scratch project must be idle, with every business table empty and at most one bootstrap admin
account. The script rolls everything back.

Run the complete [0008_session_presets_smoke.sql](tests/0008_session_presets_smoke.sql). Expected
last notice: `0008 session presets smoke passed; rolling back.`

Never run it on the production project: it inserts and rolls back synthetic accounts.

## 4. After production

The presets stay hidden until `SESSION_PRESETS_ENABLED` in `app/config.js` is `true`. A browser
with the sessions preview on (`?preview=sessions`) shows them to an admin before that.

1. One pass by hand as an admin, with the preview on. On Manage sessions, press "Save as a
   preset" on a session with teams and give it a name: it appears under "Presets" with its type,
   weekday, time and teams. Press "New draft from this preset": the form is filled in and the
   kick-off is on the next such weekday. Save the draft, then delete the preset: the draft stays.
2. Set `SESSION_PRESETS_ENABLED` to `true` in `app/config.js` (a one-line pull request).

**Done on December 3, 2026.** Step 1 was not made on production; the try-out is that pass.

The switch and the preview only show or hide the block. They are not access control. Once 0008
is applied, the database answers these functions for an admin and refuses everyone else.

## Boundaries

- Presets are the admins'. A team's organiser who is not an admin has none; "Copy to a new date"
  does the same job for them from last week's session.
- A preset is a copy made when it is saved. Changing or cancelling the session afterwards does not
  change the preset; save it again under the same name to replace it.
- A preset keeps each team's limit as it was when the preset was saved, including a place an
  organiser added to a full team. The form shows the limits before the draft is saved.
- A preset points at its organising team and saved venue. If one of them is deleted, the preset
  keeps the rest. If the admin can no longer use the team or the venue, the app says so and
  starts no draft; save the preset again from a current session.
- The app sets a draft's kick-off for the first day from today with the preset's weekday whose
  kick-off is still to come, on the clock of the preset's time zone. A week in which that clock
  time does not exist (the night the clocks change) is skipped.
