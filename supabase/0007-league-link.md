# Migration 0007: linking an identity to a league player

A member who plays in the NCCSF league can link their identity to the league's record of them.
The league's small photo of them then shows beside their name on session lists. Migration 0007
adds what that needs in the database: which league player an identity is linked to, the rule
that one league player is linked to one identity, and the photo on the lists.

The league's list of players is not in the database. The site publishes it
(`data/nccsf-league.json`, built by `scripts/sync_league.py`), and the app shows it to pick from.

It creates no role, no account and no data. Migrations 0001–0006 stay byte-for-byte unchanged.
Source: section 14 of `docs/design/schema.sql`; generated output:
[0007_league_link.sql](migrations/0007_league_link.sql). The app's side is in
[app/league.md](../app/league.md).

**Order:** 0007 needs 0006. Apply 0006 first (its own guide: [0006-sessions.md](0006-sessions.md)).

## What it installs

**One column:** `players.league_ref`, the league player an identity is linked to, written as
`nccsf:` followed by the league's id for the player. A check holds that format. A unique index
(`players_league_ref`) holds the rule: one league player is linked to at most one identity,
first come first served.

**One guard trigger** on `players` (`players_league_link_guard`): a client's own write to a
player through the table API never sets or changes `league_ref` or `photo_url`. An admin's write
may, as an admin may edit any player.

**Functions a client can call:**

| Function | Who may call it | What it does |
|---|---|---|
| `link_league_player(ref, extension)` | A signed-in account, for its own identity | Links the caller's own identity to that league player and stores the address of the league's small photo of them (`extension` is the photo's kind: `jpg`, `jpeg` or `png`; without it no photo is stored). Linking again replaces the earlier link. A league player somebody else is linked to is refused |
| `unlink_league_player(player)` | A signed-in account for its own identity (no argument); an admin for any player | Removes the link and the league photo that came with it. A photo that is not one of the league's stays |
| `league_links()` | Any signed-in account | The caller's own link, and which league players are taken. An admin also gets who holds each link |

Three private helpers are callable by no API role: `league_photo_url`, `list_photo_url` and the
trigger function `guard_player_league_link`.

**One function of 0006 gets a new body and keeps its privileges:** `session_detail`. Each name it
returns (who is coming, who is waiting, the check-in roster) carries one more field, `photo_url`:
the photo a list may show. That is the league's small photo of a player, at an address of the form
`https://nccsf.org/en/img/player/photo/<folder>/thumb-<id>.jpg` (or `.jpeg`, `.png`), or nothing.
Whatever else the column holds stays in the database. Nothing else in the function differs; a
test compares the two bodies line by line.

**What changes for what is already there:**

- A photo address already stored on a player stays. A list shows it only if it is one of the
  league's small photos.
- Before 0007 a member could set any `photo_url` on their own identity through the table API (no
  screen did). After 0007 only `link_league_player` and `unlink_league_player` change it for a
  member.
- An app from before the picker keeps working: the lists carry one more field, which it ignores.

## 1. Preflight, read-only

Applying a migration is the owner's action. Use the project's `postgres` owner session. Run this
with 0001–0006 installed. The first four values must be `true`.

```sql
select
  current_user = 'postgres' as owner_session,
  to_regprocedure('public.session_detail(uuid,text)') is not null
    and to_regprocedure('public.list_sessions(integer,text)') is not null
    and to_regprocedure('public.sign_up_for_session(uuid,uuid,uuid)') is not null
    and to_regclass('public.session_teams') is not null as migration_0006_installed,
  to_regprocedure('public.lock_billing()') is not null
    and to_regprocedure('public.is_admin()') is not null
    and to_regprocedure('public.guard_verification()') is not null as released_helpers_ready,
  not exists (select 1 from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in ('league_photo_url','list_photo_url',
       'guard_player_league_link','link_league_player','unlink_league_player','league_links'))
    and not exists (select 1 from pg_catalog.pg_attribute a
     where a.attrelid = to_regclass('public.players') and a.attname = 'league_ref'
       and not a.attisdropped)
    and to_regclass('public.players_league_ref') is null
    and not exists (select 1 from pg_catalog.pg_trigger t
     where t.tgrelid = to_regclass('public.players') and t.tgname = 'players_league_link_guard')
    as migration_0007_not_installed,
  (select count(*) from public.players pl where pl.photo_url is not null) as players_with_a_photo_today;
```

`players_with_a_photo_today` is for information. Those addresses stay in the column; after 0007
a list shows one only if it is one of the league's small photos.

## 2. Apply once, then check what was installed

Run the **whole** unchanged `0007_league_link.sql` once. Its BEGIN/COMMIT makes the installation
atomic: an error leaves nothing behind. It is not safe to run twice. Do not rerun 0001–0006.

Then run this. All eight values must be `true`.

```sql
with expected(signature, api, definer) as (values
  ('public.league_photo_url(text,text)', 'none', true),
  ('public.list_photo_url(text)', 'none', true),
  ('public.guard_player_league_link()', 'none', false),
  ('public.link_league_player(text,text)', 'signed_in', true),
  ('public.unlink_league_player(uuid)', 'signed_in', true),
  ('public.league_links()', 'signed_in', true)
), routines as (
  select e.*, p.oid, p.prosecdef, p.proowner, p.proconfig
    from expected e left join pg_catalog.pg_proc p on p.oid = to_regprocedure(e.signature)
)
select
  count(oid) = 6 and bool_and(prosecdef = definer
    and pg_catalog.pg_get_userbyid(proowner) = current_user) as functions_ready,
  count(oid) = 6 and bool_and(coalesce(proconfig @> array['search_path=""'], false)) as paths_fixed,
  count(oid) = 6 and bool_and(coalesce(
    not has_function_privilege('anon', oid, 'EXECUTE')
    and has_function_privilege('authenticated', oid, 'EXECUTE') = (api = 'signed_in'), false))
    as execution_acl_ready,
  exists (select 1 from pg_catalog.pg_attribute a
    where a.attrelid = to_regclass('public.players') and a.attname = 'league_ref'
      and not a.attisdropped)
    and exists (select 1 from pg_catalog.pg_constraint c
    where c.conrelid = to_regclass('public.players') and c.conname = 'players_league_ref_format'
      and c.contype = 'c') as link_column_ready,
  exists (select 1 from pg_catalog.pg_index i
    where i.indexrelid = to_regclass('public.players_league_ref')
      and i.indrelid = to_regclass('public.players') and i.indisunique and i.indpred is not null)
    as one_identity_per_league_player,
  exists (select 1 from pg_catalog.pg_trigger t
    where t.tgrelid = to_regclass('public.players') and t.tgname = 'players_league_link_guard'
      and not t.tgisinternal and t.tgenabled = 'O'
      and t.tgfoid = to_regprocedure('public.guard_player_league_link()')) as link_guard_ready,
  pg_catalog.pg_get_functiondef(to_regprocedure('public.session_detail(uuid,text)'))
    like '%public.list_photo_url(pl.photo_url)%' as lists_carry_the_photo,
  has_function_privilege('anon', to_regprocedure('public.session_detail(uuid,text)'), 'EXECUTE')
    and has_function_privilege('authenticated', to_regprocedure('public.session_detail(uuid,text)'), 'EXECUTE')
    as session_detail_still_open
from routines;
```

## 3. Check behaviour on the scratch project

CI already runs everything below on every pull request, against a throwaway database inside the
runner (workflow "Check database migrations"). Running it on the scratch project as well proves
the hosted project behaves the same.

The scratch project must be idle, with every business table empty and at most one bootstrap admin
account. Both scripts roll everything back.

1. Run the complete [0007_league_link_smoke.sql](tests/0007_league_link_smoke.sql). Expected last
   notice: `0007 league link smoke passed; rolling back.`
2. Run the complete
   [0007_league_link_isolation_smoke.sql](tests/0007_league_link_isolation_smoke.sql). Expected
   last notice: `0007 league link isolation smoke passed; rolling back.`

Never run either on the production project: they insert and roll back synthetic accounts.

## 4. After production

The picker stays hidden until `LEAGUE_LINK_ENABLED` in `app/config.js` is `true`. A browser with
the sessions preview on (`?preview=sessions`) shows it before that.

1. Check that the site publishes the league's lists: `https://calbluefc.com/data/nccsf-league.json`
   holds teams. Without them the picker says the lists are not available, and people type a name
   as before.
2. One pass by hand with two phones, each with the preview on. On the first, sign in with an
   account that has no identity, open a session, choose "Find yourself in the league", pick a
   player and sign up: the photo stands on the list. On the second, with another account, the
   same player says "Linked to another account". On the first, remove the link in My identity:
   the photo leaves the list and the second phone can pick that player.
3. Set `LEAGUE_LINK_ENABLED` to `true` in `app/config.js` (a one-line pull request).

**Done on December 3, 2026.** Step 1 was checked that day: 14 teams and 485 players, each with a
photo, and the app's own code reads the file. Step 2 was not made; the try-out is that pass.

The switch and the preview only show or hide the picker. They are not access control. Once 0007
is applied, the database answers these functions for any signed-in account, within the rules
above.

## Boundaries

- **Since migration 0015** ([its guide](0015-league-template.md)) a league player is no longer one
  identity's alone: any number of identities can be made from one, `league_player_taken` is no
  longer raised, and the app has no "League links" list. What this page says about "first come,
  first served" and "Linked to another account" describes 0007 as it was released.
- Nothing proves that a member is the league player they picked. A link is first come, first
  served. An admin removes a wrong one on the Admins page ("League links"), which calls
  `unlink_league_player(player)`.
- The photo is the league's and stays on the league's site. Each visitor's browser loads it from
  `nccsf.org` when a list is shown. If the league removes it, the list shows the name's initials.
- The link keeps the league's id for the player. Whether the league keeps a player's id from one
  season to the next is not known. If it does not, last season's photo address may stop working
  (the list then shows initials), and the member links again.
- A member cannot upload a photo of their own. That needs file storage and is not built.
- Only the NCCSF league. A reference to another league is refused by the column's check.
