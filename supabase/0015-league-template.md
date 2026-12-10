# Migration 0015: a league player is a template any account may use

The owner's rule of 2026-12-09: the NCCSF league's record of a player is a template for a new
identity, and nothing more. Picking yourself fills in your name and your league photo; once the
identity is saved it is your own. The pages have worked that way since that day.

The database still held the older rule of 0007: a league player belongs to at most one identity,
first come, first served. A member whose record somebody else had picked, by mistake or not,
could then not use their own, and an admin had to free it by hand. 0015 takes that rule away.

It drops one index and replaces the bodies of two released functions. It creates no table,
column, function, policy, trigger, role, account or data, and changes no privilege. Migrations
0001–0014 stay byte-for-byte unchanged. Source: section 22 of `docs/design/schema.sql`; generated
output: [0015_league_template.sql](migrations/0015_league_template.sql).

**Order:** 0015 needs 0007 and follows 0014.

## What changes

| | Before | With 0015 |
|---|---|---|
| The unique index `players_league_ref` | One identity for each league player | Dropped: any number of identities can be made from one league player |
| `link_league_player` | Refuses a league player another identity holds (`league_player_taken`) | Never refuses for that reason |
| `league_links`, the key `taken` | The league players somebody holds | Always an empty list. The key stays for pages that read it |

What stays: the column `players.league_ref`, the check on its format, and the guard that keeps a
client's own write from changing it or `photo_url`. `link_league_player` still changes the
caller's own identity alone, still asks for an identity first, and still refuses what cannot be a
league player. `league_links` still answers the caller's own record, and who holds what to
admins alone. `unlink_league_player` is unchanged. Nobody's record is touched.

## 1. Preflight, read-only

Applying a migration is the owner's action. Use the project's `postgres` owner session. Run this
with 0001–0014 installed. All three values must be `true`.

```sql
select
  current_user = 'postgres' as owner_session,
  to_regprocedure('public.link_league_player(text,text)') is not null
    and to_regprocedure('public.league_links()') is not null
    and position('t.outside'
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.attendance_report(date,date)'))) > 0
    as released_0014_ready,
  to_regclass('public.players_league_ref') is not null
    and position('league_player_taken'
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.link_league_player(text,text)'))) > 0
    as migration_0015_not_installed;
```

## 2. Apply once, then check what was installed

Run the **whole** unchanged `0015_league_template.sql` once. Its BEGIN/COMMIT makes the
installation atomic: an error leaves nothing behind. Do not rerun 0001–0014.

Then run this. All five values must be `true`.

```sql
select
  to_regclass('public.players_league_ref') is null
    and not exists (select 1 from pg_catalog.pg_index i
      join pg_catalog.pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
      where i.indrelid = 'public.players'::regclass and i.indisunique and a.attname = 'league_ref')
    as one_league_player_for_many_identities,
  position('league_player_taken'
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.link_league_player(text,text)'))) = 0
    as picking_is_never_refused_as_taken,
  position('''taken'', ''[]''::jsonb'
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.league_links()'))) > 0
    as no_league_player_is_taken,
  exists (select 1 from pg_catalog.pg_constraint c
      where c.conname = 'players_league_ref_format' and c.conrelid = 'public.players'::regclass)
    and exists (select 1 from pg_catalog.pg_trigger t
      where t.tgname = 'players_league_link_guard' and t.tgrelid = 'public.players'::regclass)
    as the_record_is_still_guarded,
  (select bool_and(has_function_privilege('authenticated', callable.signature, 'EXECUTE')
      and not has_function_privilege('anon', callable.signature, 'EXECUTE'))
    from unnest(array['public.link_league_player(text,text)', 'public.league_links()',
      'public.unlink_league_player(uuid)']) as callable(signature))
    as privileges_are_as_they_were;
```

## 3. Check behaviour on the scratch project

CI already runs the script below on every pull request, against a throwaway database inside the
runner (workflow "Check database migrations"). Running it on the scratch project as well proves
the hosted project behaves the same.

The scratch project must be idle, with every business table empty and at most one bootstrap admin
account. Presets it already holds may stay. The script rolls everything back.

Run the complete [0015_league_template_smoke.sql](tests/0015_league_template_smoke.sql). Expected
last notice: `0015 league template smoke passed; rolling back.`

Never run it on the production project: it inserts and rolls back synthetic accounts.

## 4. Production and the app

Apply 0015 before the app that follows it. Either order is safe:

- **The app from before 0015 on a database with 0015.** Its picker asks which league players are
  taken, is told none, and offers every player. Its Admins page still lists who holds what, and
  an admin can still remove one.
- **The app that follows on a database without 0015.** It offers every player. Picking one that
  somebody else holds is refused by the database: the identity is made, without the league's
  photo, and the page says so.

## Boundaries

- Nothing proves that a member is the league player they picked, as before. It now costs the real
  player nothing: they pick their own record all the same.
- The record an identity was made from is kept (`players.league_ref`), because the league's
  photo on the lists comes from it. Nothing else reads it.
- An identity that has its league record removed keeps its name and its sign-ups; the league's
  photo leaves the lists.
