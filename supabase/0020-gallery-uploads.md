# Migration 0020: links for putting photos into the media bucket

The owner's ask of 2026-12-10: photographers put photos into the club's galleries themselves.
0019 gave the database the albums. 0020 lets a photographer's browser put a photo straight into
the club's media bucket.

The database does not hold the photo and does not pass it on. It hands out **links**. A link is
good for one thing: put this one object, of exactly this size, as a JPEG. It is good for
fifteen minutes. It is signed with the bucket's key the way the bucket's own S3 interface asks:
a presigned URL, AWS Signature Version 4.

Nothing reads these functions yet, and **no bucket and no key are set by this migration**.
Until both are set (section 4), asking for a link fails with `gallery_storage_missing`, and
nothing else changes. Migrations 0001–0019 stay byte-for-byte unchanged. Source: section 27 of
`docs/design/schema.sql`; generated output:
[0020_gallery_uploads.sql](migrations/0020_gallery_uploads.sql).

**Order:** 0020 follows 0019. It needs 0019 (albums and photo numbers), 0018 (who is a
photographer) and the project's Vault.

## The rules

The owner's decisions of 2026-12-10:

- A photographer adds photos to **every published album**, the albums of before among them, and
  to the drafts they may change. An admin adds photos to every album.
- **A photo keeps the size it has.** It is kept twice: a full-size copy of up to 40 MB, and a
  small copy of up to 2 MB for the pages that show many photos. Both are JPEG.
- A photo's number is given once. A number that was given out for a photo that never arrived is
  given up, and is not given again.

## How a photo is uploaded

1. The browser asks `reserve_gallery_photos(album, sizes)` for up to twenty photos at a time,
   naming the size in bytes of each photo's two copies. The answer has a number for each photo
   and two links.
2. The browser puts each copy to its link. The bucket takes exactly the size that was named,
   as `image/jpeg`, and nothing else.
3. The browser calls `confirm_gallery_photos(album, arrived, failed)`. The photos that arrived
   are shown from then on. The numbers of those that failed are given up.

A photo is confirmed by whoever was given its number. The database takes their word that the
photo arrived: it cannot look into the bucket. A photo that is shown and has no file shows as a
broken picture, to be removed by its photographer or an admin (removing photos is the next
migration).

## What it adds

| | |
|---|---|
| `gallery_storage` | One row: the bucket's S3 address, its name, its region and the **id** of its key. No API role can read or write it |
| The key's secret | Not in a table of this schema. It is in the project's Vault, under the name `calblue_gallery_storage_secret`. Two functions of this migration read it; none hands it out |
| `reserve_gallery_photos(album, sizes)` | For photographers and admins: numbers and links for 1 to 20 photos. A photographer may have 60 photos on their way at a time. An album ends at photo 9999 |
| `confirm_gallery_photos(album, arrived, failed)` | Says what became of numbers that were given out |
| `list_gallery_photos(album)` | The photos of an album the caller may add to: each number, and whether it is the caller's own. Also whether uploading is set up, and the numbers that never arrived and that the caller may give up |
| Four helpers | `gallery_signed_url` (the signer), `gallery_hmac` (HMAC-SHA256, from the database's own `sha256`), `gallery_object` (a photo's place in the bucket), `gallery_storage_ready`. Not callable by clients |

Errors: `gallery_forbidden` (42501), `gallery_invalid` (22023), and with P0001
`gallery_conflict`, `gallery_storage_missing`, `gallery_full`, `gallery_too_many_uploads`.

### What a link can and cannot do

- It puts **one** object, whose name the database chose: `gallery/<slug>/full/NNN.jpg` or
  `.../thumb/NNN.jpg`, for a number that was just given out. It cannot name another object, so
  it cannot replace a photo that is there, or write anywhere else in the bucket.
- Its size and its type are signed with it. The bucket refuses another size or another type.
- It ends after fifteen minutes.
- It carries the key's id and a signature. The key's secret cannot be worked out from it.
- Whoever holds a link can use it until it ends. It is given to the photographer who asked,
  over the connection the app already uses.

## 1. Preflight, read-only

Applying a migration is the owner's action. Use the project's `postgres` owner session. Run this
with 0001–0019 installed. All three values must be `true`.

```sql
select
  current_user = 'postgres' as owner_session,
  to_regprocedure('public.gallery_album_managed(uuid)') is not null
    and to_regprocedure('public.gallery_editor(uuid)') is not null
    and to_regclass('public.gallery_photos') is not null
    and to_regclass('vault.decrypted_secrets') is not null
    as released_0019_and_the_vault_ready,
  to_regclass('public.gallery_storage') is null
    and to_regprocedure('public.reserve_gallery_photos(uuid,jsonb)') is null
    as migration_0020_not_installed;
```

## 2. Apply once, then check what was installed

Run the **whole** unchanged `0020_gallery_uploads.sql` once. Its BEGIN/COMMIT makes the
installation atomic: an error leaves nothing behind. Do not rerun 0001–0019.

Then run this, straight after applying. All five values must be `true`.

```sql
select
  (select c.relrowsecurity from pg_catalog.pg_class c where c.oid = 'public.gallery_storage'::regclass)
    and not has_table_privilege('anon', 'public.gallery_storage', 'SELECT')
    and not has_table_privilege('authenticated', 'public.gallery_storage', 'SELECT')
    and not has_table_privilege('authenticated', 'public.gallery_storage', 'INSERT')
    and not has_table_privilege('authenticated', 'public.gallery_storage', 'UPDATE')
    and not has_table_privilege('authenticated', 'public.gallery_storage', 'DELETE')
    as no_api_role_touches_the_settings,
  not has_table_privilege('anon', 'vault.decrypted_secrets', 'SELECT')
    and not has_table_privilege('authenticated', 'vault.decrypted_secrets', 'SELECT')
    and not has_table_privilege('anon', 'vault.secrets', 'SELECT')
    and not has_table_privilege('authenticated', 'vault.secrets', 'SELECT')
    as no_api_role_reads_the_vault,
  (select count(*) = 3 from unnest(array['public.reserve_gallery_photos(uuid,jsonb)',
      'public.confirm_gallery_photos(uuid,integer[],integer[])', 'public.list_gallery_photos(uuid)']) as listed(signature)
    where has_function_privilege('authenticated', listed.signature, 'EXECUTE')
      and not has_function_privilege('anon', listed.signature, 'EXECUTE'))
    as signed_in_accounts_call_the_three,
  (select count(*) = 0 from unnest(array['public.gallery_hmac(bytea,bytea)', 'public.gallery_object(text,integer,text)',
      'public.gallery_storage_ready()', 'public.gallery_signed_url(text,bigint,integer,timestamptz)']) as listed(signature)
    where has_function_privilege('authenticated', listed.signature, 'EXECUTE')
       or has_function_privilege('anon', listed.signature, 'EXECUTE'))
    as no_api_role_calls_the_helpers,
  not public.gallery_storage_ready()
    and not exists (select 1 from public.gallery_storage)
    and encode(public.gallery_hmac(convert_to('Jefe', 'UTF8'), convert_to('what do ya want for nothing?', 'UTF8')), 'hex')
        = '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843'
    as uploading_is_not_set_up_and_the_hash_is_right;
```

## 3. Check behaviour on the scratch project

CI already runs the script below on every pull request, against a throwaway database inside the
runner (workflow "Check database migrations"). Running it on the scratch project as well proves
the hosted project behaves the same.

The scratch project must be idle, with every business table empty and at most one bootstrap admin
account; the gallery must hold the albums of before; no bucket and no key may be set. The script
sets an invented bucket and an invented key, and rolls everything back. No request leaves the
database.

Run the complete [0020_gallery_uploads_smoke.sql](tests/0020_gallery_uploads_smoke.sql).
Expected last notice: `0020 gallery upload smoke passed; rolling back.`

Never run it on the production project: it inserts and rolls back synthetic accounts.

The script holds three links that were signed outside the database, for an invented key: the
signer must give exactly those. `tests/test_gallery_uploads_artifacts.py` recomputes the three
with a second implementation, which it first holds against the example in the AWS documentation.

## 4. Set the bucket and its key (later, and once)

This is not part of applying the migration. It is done when uploading is switched on, by the
owner or on the owner's word, with the bucket's real values. Shape of the two statements (the
values are never written into a file of this repository):

```text
insert into public.gallery_storage (endpoint, bucket, access_key_id)
values ('https://<account id>.r2.cloudflarestorage.com', '<bucket>', '<access key id>');
select vault.create_secret('<secret access key>', 'calblue_gallery_storage_secret');
```

The bucket also needs a CORS rule, set by the owner in the bucket's dashboard: it must allow
`PUT` with the header `content-type` from `https://calbluefc.com` and
`https://app.calbluefc.com`.

To change the key later: `vault.update_secret(<the secret's id>, '<new secret>')` and update the
row's `access_key_id`. To switch uploading off at once: delete the row of `gallery_storage`.
Links that were already handed out stay good until they end, or until the key is revoked in the
bucket's dashboard.

## Boundaries

- The database takes the browser's word for the two sizes and for "it arrived". The sizes are
  enforced by the bucket through the signature; "it arrived" is not checked.
- A photographer who closes the page in the middle leaves numbers on their way. After twenty
  minutes `list_gallery_photos` names them as unfinished to that photographer and to the admins;
  after an hour the next request for that album gives them up by itself. An object that was put
  and never confirmed stays in the bucket, unused, under a number that is not given again.
- Giving out numbers and confirming photos change neither an album's details nor its version,
  and are not in the audit log: who uploaded each photo is in the photo's own row.
- Removing photos and choosing an album's cover on the page are the next migration.
