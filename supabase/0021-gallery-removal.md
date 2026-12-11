# Migration 0021: removing a photo, and an album's photo credit

Two asks of the owner. 2026-12-10: a photographer removes the photos they uploaded, and an admin
removes any photo. 2026-12-11: the gallery says who an album's photos are by, and when several
photographers put photos into one album, all of them are named.

Nothing reads the new functions yet, and nothing changes for a visitor except one thing: every
album the public functions give out now has a `credit`, which is empty for the 19 albums of
before. Migrations 0001–0020 stay byte-for-byte unchanged. Source: section 28 of
`docs/design/schema.sql`; generated output:
[0021_gallery_removal.sql](migrations/0021_gallery_removal.sql).

**Order:** 0021 follows 0020. It needs 0020 (the bucket's settings and the signing key), 0019
(albums and photos) and 0018 (who is a photographer).

## Removing a photo

A removal is real: the photo's row goes, and its two files in the media bucket go. The database
cannot reach the bucket, so a removal takes two steps, as an upload does.

1. `remove_gallery_photos(album, numbers)` **hides the photos at once**, from every list and
   every page, writes who removed which photo to the audit log, and answers with two links for
   each photo. A link is good for one thing: delete this one file. It is good for fifteen
   minutes.
2. The browser uses the links. The bucket answers the same whether the file was there or not.
3. `forget_gallery_photos(album, numbers)` drops the rows.

If the browser stops between the steps, the photo stays hidden and its files may still be in the
bucket. `list_gallery_photos` names such photos as `removing` to whoever may finish them; asking
`remove_gallery_photos` again gives new links, and writes nothing more to the audit log.

The rules:

- **A photographer removes a photo they uploaded. An admin removes any photo**, the photos of the
  albums of before among them. Nobody else removes anything.
- **A published album keeps at least one photo.** To remove its last photo the album is taken
  down first. Asking anyway is refused with `gallery_last_photo`.
- When the photo that was chosen as an album's cover is removed, the album shows its first photo
  again. That is a change of the album's details: it gets a new version and an audit entry.
- **A photo's number is not given again.** An address that was shared never shows another photo.
- An album with a removal still to finish cannot be deleted.

### What a link can and cannot do

- It deletes **one** file, whose name the database chose: the full-size copy or the small copy of
  a photo that was just hidden. It names that file, so it deletes nothing else.
- It cannot put a file: a link that deletes and a link that puts are signed differently.
- It ends after fifteen minutes.
- It carries the id of the bucket's key and a signature. The key's secret cannot be worked out
  from it, and stays in the project's Vault.

The bucket must allow a browser to send `DELETE` from the app's address. The production
bucket's CORS rule allows `PUT` and `DELETE` since 2026-12-11.

## The photo credit

Every album the database gives out now has a `credit`: who its photos are by.

- **Unless the album says otherwise, the credit is the people who uploaded the photos the album
  shows**, by the names they have on the club's lists, whoever uploaded first named first. A
  second photographer who adds photos to a published album is named after the first. A
  photographer whose photos are all removed is no longer named.
- Someone without a name on the club's lists is named by the name of their account. Someone
  with neither is not named.
- **Whoever may change the album may write the credit themselves**, up to 120 characters: for
  photos somebody else took. An empty credit gives the uploaders' names again.
- The 19 albums of before have no credit: nobody uploaded their photos here. Their details are
  not changed through these functions, so a credit for one of them is written by a migration.

A changed credit is in the audit log, like a changed title.

## What it adds and changes

| | |
|---|---|
| `gallery_photos.status` | A third state, `removed`: hidden, its files being deleted. Every function that shows photos shows `ready` ones only, as before |
| `gallery_albums.credit` | The credit written by hand, or null |
| `remove_gallery_photos(album, numbers)` | New, for photographers and admins: 1 to 20 photos |
| `forget_gallery_photos(album, numbers)` | New: finishes a removal |
| `gallery_delete_url`, `gallery_album_credit` | New helpers. Not callable by clients. The first reads the bucket's key, as 0020's signer does |
| `gallery_album_json`, `gallery_album_managed` | Replaced: the album's `credit`; for the Photos page also `credit_written`, the credit written by hand |
| `save_gallery_album` | Replaced: the details may carry `credit` |
| `list_gallery_photos` | Replaced: each photo says whether the caller may remove it (`removable`), and `removing` names removals to finish |
| Trigger `audit_gallery_albums` | Drawn again, so that a changed credit is audited |

The four replaced functions keep their names, their arguments and their privileges. Their bodies
are the released ones with the lines named above added: the generator of this migration takes
the released text and changes only those lines.

New errors: `gallery_last_photo` (P0001). The others are 0019's and 0020's.

## 1. Preflight, read-only

Applying a migration is the owner's action. Use the project's `postgres` owner session. Run this
with 0001–0020 installed. All three values must be `true`.

```sql
select
  current_user = 'postgres' as owner_session,
  to_regprocedure('public.reserve_gallery_photos(uuid,jsonb)') is not null
    and to_regprocedure('public.gallery_signed_url(text,bigint,integer,timestamptz)') is not null
    and exists (select 1 from pg_catalog.pg_constraint c
                 where c.conrelid = 'public.gallery_photos'::regclass and c.conname = 'gallery_photos_status_check')
    and exists (select 1 from pg_catalog.pg_trigger t
                 where t.tgrelid = 'public.gallery_albums'::regclass and t.tgname = 'audit_gallery_albums')
    as released_0020_ready,
  to_regprocedure('public.remove_gallery_photos(uuid,integer[])') is null
    and not exists (select 1 from pg_catalog.pg_attribute a
                     where a.attrelid = 'public.gallery_albums'::regclass and a.attname = 'credit' and not a.attisdropped)
    as migration_0021_not_installed;
```

## 2. Apply once, then check what was installed

Run the **whole** unchanged `0021_gallery_removal.sql` once. Its BEGIN/COMMIT makes the
installation atomic: an error leaves nothing behind. Do not rerun 0001–0020.

Then run this, straight after applying. All five values must be `true`.

```sql
select
  (select count(*) = 2 from unnest(array['public.remove_gallery_photos(uuid,integer[])',
      'public.forget_gallery_photos(uuid,integer[])']) as listed(signature)
    where has_function_privilege('authenticated', listed.signature, 'EXECUTE')
      and not has_function_privilege('anon', listed.signature, 'EXECUTE'))
    as signed_in_accounts_call_the_two,
  (select count(*) = 0 from unnest(array['public.gallery_album_credit(uuid)', 'public.gallery_delete_url(text,integer,timestamptz)',
      'public.gallery_album_json(uuid)', 'public.gallery_album_managed(uuid)']) as listed(signature)
    where has_function_privilege('authenticated', listed.signature, 'EXECUTE')
       or has_function_privilege('anon', listed.signature, 'EXECUTE'))
    as no_api_role_calls_the_helpers,
  (select count(*) = 2 from unnest(array['public.save_gallery_album(uuid,timestamptz,jsonb)', 'public.list_gallery_photos(uuid)']) as listed(signature)
    where has_function_privilege('authenticated', listed.signature, 'EXECUTE')
      and not has_function_privilege('anon', listed.signature, 'EXECUTE'))
    and (select count(*) = 2 from unnest(array['public.list_gallery_albums()', 'public.gallery_album(text)']) as listed(signature)
          where has_function_privilege('authenticated', listed.signature, 'EXECUTE')
            and has_function_privilege('anon', listed.signature, 'EXECUTE'))
    as what_was_released_keeps_its_privileges,
  (select pg_catalog.pg_get_constraintdef(c.oid) like '%''pending''%''ready''%''removed''%' from pg_catalog.pg_constraint c
    where c.conrelid = 'public.gallery_photos'::regclass and c.conname = 'gallery_photos_status_check')
    and exists (select 1 from pg_catalog.pg_attribute a
                 where a.attrelid = 'public.gallery_albums'::regclass and a.attname = 'credit' and not a.attisdropped)
    and (select count(*) = 1 and bool_and(pg_catalog.pg_get_triggerdef(t.oid) like '%old.credit%new.credit%')
           from pg_catalog.pg_trigger t
          where t.tgrelid = 'public.gallery_albums'::regclass and t.tgname = 'audit_gallery_albums')
    as a_photo_has_a_third_state_and_an_album_a_credit,
  not exists (select 1 from public.gallery_photos p where p.status = 'removed')
    and not exists (select 1 from public.gallery_albums a where a.credit is not null)
    and (select bool_and(listed.album ? 'credit') from jsonb_array_elements(public.list_gallery_albums()) as listed(album))
    as nothing_is_removed_and_every_album_says_its_credit;
```

On a project where photographers already uploaded photos, the last value is still `true`: the
migration removes nothing and writes no credit, and a credit that comes from the uploaders'
names is not a written one.

## 3. Check behaviour on the scratch project

CI already runs the script below on every pull request, against a throwaway database inside the
runner (workflow "Check database migrations"). Running it on the scratch project as well proves
the hosted project behaves the same.

The scratch project must be idle, with every business table empty and at most one bootstrap admin
account; the gallery must hold the albums of before; no bucket and no key may be set. The script
sets an invented bucket and an invented key, and rolls everything back. No request leaves the
database.

Run the complete [0021_gallery_removal_smoke.sql](tests/0021_gallery_removal_smoke.sql).
Expected last notice: `0021 gallery removal smoke passed; rolling back.`

Never run it on the production project: it inserts and rolls back synthetic accounts.

The script holds three links that delete, signed outside the database for an invented key: the
signer must give exactly those. `tests/test_gallery_removal_artifacts.py` recomputes the three
with a second implementation, which it first holds against the example in the AWS documentation.

## Boundaries

- The database takes the browser's word that the files were deleted: it cannot look into the
  bucket. A removal that was finished without deleting leaves two files in the bucket that no
  page shows and whose addresses nobody was given by the gallery.
- A photographer whose role was taken away removes nothing, their own photos included. An admin
  does it for them.
- A photographer cannot finish a removal in an album that was taken down meanwhile and is not
  theirs: for them it is no album at all. Its photographer and the admins can.
- The credit names a person by the name they have on the club's lists at the moment the album is
  read: a changed name changes the credit.
