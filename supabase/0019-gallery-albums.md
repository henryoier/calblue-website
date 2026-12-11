# Migration 0019: the gallery's albums, in the database

The owner's ask of 2026-12-10: photographers (0018) put photos into the club's galleries
themselves. Until now the list of albums, and how many photos each has, was written into the
public site's code, so every new album was a pull request.

0019 gives the database that list: **which albums there are, and which photo numbers each has.**
The photos themselves stay where they are, in the club's media bucket, under
`gallery/<the album's slug>/thumb/NNN.jpg` and `.../full/NNN.jpg`.

Nothing reads these functions yet: the Photos page, uploading, and the public gallery reading
from the database are the next steps. Migrations 0001–0018 stay byte-for-byte unchanged. Source:
section 26 of `docs/design/schema.sql`; generated output:
[0019_gallery_albums.sql](migrations/0019_gallery_albums.sql).

**Order:** 0019 follows 0018. It needs 0018 (who is a photographer) and 0002 (the audit log).

## The rules

The owner's decisions of 2026-12-10:

- A photographer creates an album. It is a **draft**, which only they and the admins see, until
  they publish it. The uploader publishes; nobody approves it first.
- Whoever created an album, and any admin, may change its details, choose its cover, publish it,
  take it down again, and delete it while it has no photos.
- Another photographer is offered every published album, to add photos to it (the upload comes
  with the next migration), and may not change it or take it down.
- An admin may do what photographers do.
- Anyone may read the published albums: the gallery is public.

## What it adds

| | |
|---|---|
| `gallery_albums` | One row for each album: its slug (its folder in the bucket, which never changes), title, competition, day, cover, whether it is published, who created it. No API role can read or write it |
| `gallery_photos` | One row for each photo: its album and its number. A number is given once and never again, so an address that was shared keeps showing the same photo. `pending` is a number given out for a photo that has not arrived; only `ready` photos are shown. No API role can read or write it |
| `list_gallery_albums()` | **For everyone, visitors too:** the published albums, the latest first. For each: slug, title, competition, day, number of photos, cover |
| `gallery_album(slug)` | **For everyone:** one published album, with the numbers of its photos |
| `list_gallery_albums_to_manage()` | For photographers and admins: every published album, and the drafts the caller may change (their own; for an admin, everyone's). For each, also: whether it is published, whether it is the caller's own, whether the caller may change it |
| `save_gallery_album(album, version, details)` | Create an album (`album` null), or change the details of one. Details: `title`, `played_on` ("2026-12-12": from 1990, not after tomorrow), and if wanted `competition` and `cover` (the number of one of its photos). A photographer has twenty drafts at a time |
| `set_gallery_album_published(album, version, yes or no)` | Publish, or take down again. An album without a photo cannot be published |
| `delete_gallery_album(album, version)` | Delete an album that has no photos: one that was created by mistake |
| Three helpers | `gallery_editor`, `gallery_album_json`, `gallery_album_managed`: not callable by clients |
| Two triggers | The audit log records who changed an album's details, who published it or took it down, and who deleted it. Who created it is in its own row |

`version` is the album's `updated_at` as the caller last read it: a change to an album that
somebody else changed in the meantime is refused, so nobody overwrites what they did not see.

Errors: `gallery_forbidden` (42501), `gallery_invalid` (22023), and with P0001 `gallery_conflict`
(changed in the meantime, or gone), `gallery_not_found`, `gallery_empty`, `gallery_not_empty`,
`gallery_limit`.

### The albums of before

The migration lists the **19 albums that exist today, with their 1,951 photos**, exactly as the
public site's code lists them (`album.js`: folder, opponent, competition, day, number of photos),
and as cover the picture each album's card shows on the gallery page. They are published, as they
are on the site. The bucket holds photos 001 to that number for each of them (read from the
bucket on 2026-12-10: all 19 folders hold exactly those files, twice, and nothing else).

Their pages are part of the site's code. So these functions offer them for adding photos, and do
not change their details, take them down or delete them, for an admin either: that stays a pull
request.

## 1. Preflight, read-only

Applying a migration is the owner's action. Use the project's `postgres` owner session. Run this
with 0001–0018 installed. All three values must be `true`.

```sql
select
  current_user = 'postgres' as owner_session,
  to_regprocedure('public.is_photographer()') is not null
    and to_regprocedure('public.audit_row()') is not null
    and to_regclass('public.photographer_requests') is not null
    as released_0018_ready,
  to_regclass('public.gallery_albums') is null
    and to_regclass('public.gallery_photos') is null
    and to_regprocedure('public.save_gallery_album(uuid,timestamptz,jsonb)') is null
    as migration_0019_not_installed;
```

## 2. Apply once, then check what was installed

Run the **whole** unchanged `0019_gallery_albums.sql` once. Its BEGIN/COMMIT makes the
installation atomic: an error leaves nothing behind. Do not rerun 0001–0018.

Then run this, straight after applying. All five values must be `true`.

```sql
select
  (select count(*) = 2 from unnest(array['public.gallery_albums', 'public.gallery_photos']) as listed(name)
    where (select c.relrowsecurity from pg_catalog.pg_class c where c.oid = listed.name::regclass)
      and not has_table_privilege('anon', listed.name, 'SELECT')
      and not has_table_privilege('authenticated', listed.name, 'SELECT')
      and not has_table_privilege('authenticated', listed.name, 'INSERT')
      and not has_table_privilege('authenticated', listed.name, 'UPDATE')
      and not has_table_privilege('authenticated', listed.name, 'DELETE'))
    as no_api_role_touches_the_two_tables,
  (select count(*) = 2 from unnest(array['public.list_gallery_albums()', 'public.gallery_album(text)']) as listed(signature)
    where has_function_privilege('anon', listed.signature, 'EXECUTE')
      and has_function_privilege('authenticated', listed.signature, 'EXECUTE'))
    as everyone_reads_the_published_albums,
  (select count(*) = 4 from unnest(array['public.list_gallery_albums_to_manage()',
      'public.save_gallery_album(uuid,timestamptz,jsonb)', 'public.set_gallery_album_published(uuid,timestamptz,boolean)',
      'public.delete_gallery_album(uuid,timestamptz)']) as listed(signature)
    where has_function_privilege('authenticated', listed.signature, 'EXECUTE')
      and not has_function_privilege('anon', listed.signature, 'EXECUTE'))
    as signed_in_accounts_call_the_four,
  (select count(*) = 0 from unnest(array['public.gallery_editor(uuid)', 'public.gallery_album_json(uuid)',
      'public.gallery_album_managed(uuid)']) as listed(signature)
    where has_function_privilege('authenticated', listed.signature, 'EXECUTE')
       or has_function_privilege('anon', listed.signature, 'EXECUTE'))
    as no_api_role_calls_the_helpers,
  (select count(*) = 19 and bool_and(a.legacy and a.published_at is not null) from public.gallery_albums a)
    and (select count(*) = 1951 and bool_and(p.status = 'ready') from public.gallery_photos p)
    and jsonb_array_length(public.list_gallery_albums()) = 19
    as the_nineteen_albums_are_listed_with_their_1951_photos;
```

## 3. Check behaviour on the scratch project

CI already runs the script below on every pull request, against a throwaway database inside the
runner (workflow "Check database migrations"). Running it on the scratch project as well proves
the hosted project behaves the same.

The scratch project must be idle, with every business table empty and at most one bootstrap admin
account. The gallery's two tables must hold the albums of before, as 0019 lists them. The script
rolls everything back.

Run the complete [0019_gallery_albums_smoke.sql](tests/0019_gallery_albums_smoke.sql).
Expected last notice: `0019 gallery album smoke passed; rolling back.`

Never run it on the production project: it inserts and rolls back synthetic accounts.

## 4. Production and the app

Nothing reads these functions when 0019 is applied, so nothing changes for anybody. Apply 0019
**before** the app and the public pages that follow it.

## Boundaries

- This migration writes no photo. A photo's row is written by the upload, in the next migration.
  Until then no album can be published, because publishing needs a photo.
- An album's slug is made from its day and its title when it is created
  (`2026-12-12-calblue-vs-invented-fc`), and stays when the title or the day is changed.
- Details that are saved without `competition` take the competition away. Details that are saved
  without `cover` keep the cover; `cover: null` goes back to the album's first photo.
- An account that only created albums can be deleted: its albums stay, as nobody's own, for the
  admins to look after. An account that changed, published or deleted an album is named in the
  audit log, which is kept, so it cannot be deleted. That is how the audit log treats every
  account (0002).
- The albums of before are not changed through these functions.
