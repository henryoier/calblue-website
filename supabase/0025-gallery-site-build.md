# Migration 0025: the database starts the site's build for a published album

The owner's report of 2026-12-13: two albums had been published, and the news had no card for
them.

A published album is in the gallery at once: the gallery reads it from the database when a
page is opened. What is **built with the site** is not: the album's card in the news, the link
from its game's result, its own page with the title and cover a chat app shows for a link, and
its line in the sitemap. The site is built on every push and on a schedule, and **GitHub runs
that schedule hours late.** On 2026-12-13 the two albums were published at 01:33 and the build
before was of 21:59; that weekend's builds, hourly by the schedule, came 7 to 9 hours apart.

So the database starts the build itself when what the site writes of a published album
changes. It is the mechanism of 0023, which starts the importer, with the same token.

**Nothing changes for anybody when it is applied.** Until the address is set (section 4),
nothing is sent, and an album waits for the next build as before.

It needs 0001–0024: the `http` extension in its own schema and the token of 0023, and the
albums' credit of 0021.

## The rules

- **The build is started when what the site writes of a published album changes**: the album
  is published or taken down, or its title, competition, day, cover or credit changes while it
  is published. Also when a published album is deleted, which only the database's owner can do.
- **Nothing else starts it**: a draft, an album of before (their pages are written into the
  repository), a save that changes nothing, a change that is refused, or a photo that is added
  or removed. The number of photos the news names follows at the next build of any kind.
- **An album's change never fails because of it.** Both triggers run after the change, and
  what they run raises nothing. A request that is not answered, or is refused, is written down
  (when, and with what HTTP status), and nothing more.
- **A build that was started less than a minute ago is not started again.** It has not read
  the albums yet: it runs the site's tests first, and on 2026-12-13 two builds read the albums
  136 and 169 seconds after they were started. It will read this change too. A request that
  failed holds nothing back: the next change asks again at once.
- **While another change is asking, a change asks nothing.** That other request's build reads
  both.
- The request waits four seconds at most.
- No address or no token: nothing is sent.

## What is sent

| | |
|---|---|
| To | The address in the one row of `gallery_site_build`. For the club: GitHub's address that runs the workflow `deploy.yml` |
| How | `POST`, with `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28` and the `User-Agent` `calblue-gallery-site-build` |
| With | `Authorization: Bearer` and the token from the Vault |
| Body | `{"ref": "main"}`: the branch whose workflow is run, from the row |

Nothing of the album goes with it. The build that is started asks the database for the
published albums, as every build does.

## The token

The one that starts the importer: the Vault's secret `calblue_gallery_import_trigger_token`
([0023](0023-gallery-import-trigger.md) says what it opens and what it does not). It may start
every workflow of the repository, so nothing new is needed for this. No function hands it out,
and it leaves the database in two places: the header of the importer's request, and the header
of this one.

## What it adds

| | |
|---|---|
| `gallery_site_build` | One row: the address, the branch, when the database last asked, and with what HTTP status it was answered (`0`: not reached). No API role can read or write it |
| `gallery_site_build_start` | Sends the request. `null` when nothing is sent; else the HTTP status, and `0` when there was no answer. It raises nothing. No API role can call it |
| `gallery_album_site_build` | What the two triggers run: it starts the build and lets the album's change stand. No API role can call it |
| `gallery_albums_site_build` | A trigger on the albums, after a change to a row: for an album a photographer added that is public before the change or after it, when its folder, title, competition, day, cover, credit, or whether it is published is no longer the same |
| `gallery_albums_site_build_deleted` | A trigger on the albums, after a row is deleted: for a published album a photographer added |

It replaces no released function, changes no released table, grants nothing, and adds no
refusal.

## 1. Preflight, read-only

Applying a migration is the owner's action. Use the project's `postgres` owner session. Run this
with 0001–0024 installed. All four values must be `true`.

```sql
select
  current_user = 'postgres' as owner_session,
  to_regprocedure('public.gallery_import_start()') is not null
    and exists (select 1 from pg_catalog.pg_extension e
                  join pg_catalog.pg_namespace n on n.oid = e.extnamespace
                 where e.extname = 'http' and n.nspname = 'gallery_http')
    as released_0023_ready,
  to_regprocedure('public.set_gallery_album_published(uuid,timestamptz,boolean)') is not null
    and exists (select 1 from pg_catalog.pg_attribute a
                 where a.attrelid = 'public.gallery_albums'::regclass and a.attname = 'credit' and not a.attisdropped)
    as the_albums_are_as_0021_left_them,
  to_regclass('public.gallery_site_build') is null
    and to_regprocedure('public.gallery_site_build_start()') is null
    and to_regprocedure('public.gallery_album_site_build()') is null
    and not exists (select 1 from pg_catalog.pg_trigger t
                     where t.tgrelid = 'public.gallery_albums'::regclass
                       and t.tgname in ('gallery_albums_site_build', 'gallery_albums_site_build_deleted'))
    as migration_0025_not_installed;
```

## 2. Apply once, then check what was installed

Run the **whole** unchanged `0025_gallery_site_build.sql` once. Its BEGIN/COMMIT makes the
installation atomic: an error leaves nothing behind. Do not rerun 0001–0024.

Then run this, straight after applying. All five values must be `true`.

```sql
select
  not has_function_privilege('anon', 'public.gallery_site_build_start()', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.gallery_site_build_start()', 'EXECUTE')
    and not has_function_privilege('anon', 'public.gallery_album_site_build()', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.gallery_album_site_build()', 'EXECUTE')
    as no_api_role_starts_the_build,
  (select c.relrowsecurity from pg_catalog.pg_class c where c.oid = 'public.gallery_site_build'::regclass)
    and not has_table_privilege('anon', 'public.gallery_site_build', 'SELECT')
    and not has_table_privilege('anon', 'public.gallery_site_build', 'INSERT')
    and not has_table_privilege('authenticated', 'public.gallery_site_build', 'SELECT')
    and not has_table_privilege('authenticated', 'public.gallery_site_build', 'INSERT')
    and not has_table_privilege('authenticated', 'public.gallery_site_build', 'UPDATE')
    and not has_table_privilege('authenticated', 'public.gallery_site_build', 'DELETE')
    as no_api_role_touches_the_address,
  (select count(*) = 2 and bool_and(t.tgenabled = 'O') from pg_catalog.pg_trigger t
    where t.tgrelid = 'public.gallery_albums'::regclass
      and t.tgname in ('gallery_albums_site_build', 'gallery_albums_site_build_deleted'))
    as the_two_triggers_are_on_the_albums,
  has_function_privilege('authenticated', 'public.save_gallery_album(uuid,timestamptz,jsonb)', 'EXECUTE')
    and has_function_privilege('authenticated', 'public.set_gallery_album_published(uuid,timestamptz,boolean)', 'EXECUTE')
    and has_function_privilege('anon', 'public.list_gallery_albums()', 'EXECUTE')
    as the_albums_calls_are_as_before,
  not exists (select 1 from public.gallery_site_build)
    and public.gallery_site_build_start() is null
    as no_address_is_set_and_nothing_is_sent;
```

## 3. Check behaviour on the scratch project

`supabase/tests/0025_gallery_site_build_smoke.sql` proves what the functions and the triggers
do. It is for an idle scratch project with 0001–0025 installed, every business table empty,
and no address or trigger token set. It sets invented ones inside its own transaction, and
rolls everything back. Never run it on a project with members' data.

Its address is on the database's own machine, at a port where nothing listens. The requests it
makes are refused there, and none leaves the machine.

It holds: that no API role starts the build, runs what the triggers run, or reads or writes
the address; that the two triggers are on the albums and on; what the row takes for an
address, a branch and a status; that nothing is sent without an address, and nothing without a
token; that an address that does not answer is written down as `0`; that publishing, taking
down, and a change of title, competition, day, cover or credit of a published album each ask
for the build, by the photographer and by an admin, and that the change stands though the
build could not be started; that a draft, an album of before, a save that changes nothing, a
change that is refused, and deleting a draft ask nothing; that ten and fifty-nine seconds
after a build was started a change asks for no other, and after a minute it does; that an
answer of `0`, `401`, `500`, `199` or `300` holds the next change back by nothing; and that
the token is in no row of the gallery.

What it cannot hold: what the request carries, and what happens when two changes ask at the
same moment (it is one transaction). Both are held by `scripts/check_sql.py`, which reads the
migration's text, and by the end-to-end run of the pull request, in which a stand-in takes the
requests and a second connection holds the row.

In CI the same script runs against a throwaway PostgreSQL (`scripts/run_db_tests.py smoke`).

## 4. Set the address (later, and once)

This is not part of applying the migration. It is done by the owner, or on the owner's word.
The token is the one 0023 set: nothing is done about it. Shape of the statement:

```text
insert into public.gallery_site_build (url)
values ('https://api.github.com/repos/<owner>/<repository>/actions/workflows/deploy.yml/dispatches');
```

Then try it once, as the owner: `select public.gallery_site_build_start();`. It answers `204`,
and a run of "Deploy public site" appears in the repository within seconds.

| Answer | What it means |
|---|---|
| `204` | The build was started |
| `401` | The token is wrong, or has run out |
| `403` | The token lacks the permission |
| `404` | The address is wrong, or the token does not reach this repository |
| `422` | The branch is not there, or the workflow cannot be started by hand |
| `0` | No answer within four seconds |
| `null` | Nothing was sent: no address, no token, another change was asking, or a build was started less than a minute ago |

To look later: `select asked_at, answered from public.gallery_site_build;`.

To switch it off: delete the row of `gallery_site_build`. A token that has run out answers
`401`; albums then wait for the next build again, and so do imports for the schedule (0023).

## Boundaries

- **The minute rests on the build's order of steps.** The build must read the albums more than
  a minute after it is started. Today it does: the site's tests run first. Should the build be
  changed to read the albums sooner, a change made between that reading and the end of the
  minute would wait for the next build. `tests/test_gallery_site_build_artifacts.py` holds the
  workflow to that order.
- **Nothing asks twice.** A build whose start failed is not tried again by itself: the next
  change of a published album asks, and so does the schedule, which GitHub runs late.
- **A build that is started cancels a build that is running**, as a push does (the workflow's
  `concurrency`). A change more than a minute after the last one, while that one's build still
  runs, does this; a build takes two to three and a half minutes.
- The request is made while the album is changed: the change takes up to four seconds longer
  when the address is slow, and the album's row is locked for that time.
- The four seconds bound the connection and the answer. Should the database be unable to find
  the address at all for longer than the API lets a call run (eight seconds for a signed-in
  account), the change fails with a time-out and can be tried again. Not tried.
- A change that asked for a build and is then undone (its transaction fails later) has started
  a build for nothing. The build then finds the albums as they were.
- Starting the build is not in the audit log. The row says when the database last asked.
