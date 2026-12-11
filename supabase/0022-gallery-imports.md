# Migration 0022: photos imported from a shared Drive folder

The owner's ask of 2026-12-11: a photographer hands over the link of a Google Drive folder
instead of choosing files, as the club's albums were made before ("之前都是提供的shared gdrive
链接上传的"). The folder's photos are then put into the album in the background.

This migration is the database's part. It moves no photo itself: the database cannot reach
Drive or the bucket. An **importer** that runs outside the database, and outside anybody's
browser, lists the folder, makes each photo ready, and puts it into the bucket. The database
keeps what was asked, lets the importer in, and hands it numbers and signed links.

**Nothing changes for anybody when it is applied.** Until the importer's token is set
(section 4), asking for an import fails with `gallery_storage_missing`, and every other call of
the gallery works as before.

It needs 0001–0021, and the bucket's settings of 0020 (section 4 there).

## The rules

- Whoever may add photos to an album may ask for an import into it: a photographer for every
  published album and for the drafts they may change, an admin for every album.
- An album has one import waiting or at work at a time. An account has three.
- The photos are put into the album **in the name of whoever asked**, with the numbers and the
  signed links a photographer's browser is given (0020), and within the same limits: twenty
  photos a request, sixty on their way, 40 MB and 2 MB, photo 9999. The album's photo credit
  names the asker, as for photos they upload themselves.
- The importer is given numbers only **while the asker may still add photos to the album**. An
  asker who is no photographer any more ends their imports.
- A file of Drive is put into an album once. A folder that is imported again adds what is new.
  When an import that was taken up again is at work twice, a file both runs put is shown once.
- Whoever asked, or an admin, may stop an import. What it added stays; a photo that was on its
  way at that moment is not added.
- An import that is at work and has not been heard of for ten minutes is taken up again.

## How an import goes

| Step | Who | Call |
|---|---|---|
| Ask | A photographer, on the album's page | `request_gallery_import(album, folder, resource key)`. The folder is named by its **id**, which the page takes out of the link; the database takes nothing that could be an address |
| Is anything waiting? | Anyone | `gallery_import_waiting()`: yes or no, and nothing else |
| Take it | The importer | `claim_gallery_import(token)`: the import that has waited longest, with the folder's id, the album's folder name, and the files of Drive the album already holds |
| Say what was found | The importer | `progress_gallery_import(token, import, found, already)`. The answer says whether the import is still at work |
| Numbers and links | The importer | `reserve_gallery_import_photos(token, import, photos)`: up to twenty photos, each with its file's id and the sizes of its two copies |
| Say what arrived | The importer | `confirm_gallery_import_photos(token, import, arrived, failed)`: those photos are shown from then on, and the album remembers their files. For an import that was stopped meanwhile nothing more is shown: the numbers are given up |
| End | The importer | `finish_gallery_import(token, import, result)`: done or failed, with the counts and up to fifty names of files that were not added |
| Look | A photographer | `list_gallery_imports(album)`: the album's last five imports |
| Stop | Whoever asked, or an admin | `stop_gallery_import(import)` |

## The importer's token

The importer has no account. It is let in by a **token**: a long random text that is in the
importer's own settings and nowhere else. The database keeps the token's SHA-256, in the one row
of `gallery_importer`, and each of the importer's five calls holds the token it is given against
that hash before it does anything else. The calls can be reached by anyone, as every public call
of the site can; without the token each of them answers `gallery_forbidden`.

What the token opens: taking the imports that photographers asked for, and putting photos into
those albums in the askers' names. It does not open any account, any other album, or the
bucket's key, which stays in the Vault (0020).

## What it adds

| | |
|---|---|
| `gallery_importer` | One row: the SHA-256 of the importer's token. No API role can read or write it |
| `gallery_imports` | One row for each import that was asked for: the album, who asked, the folder's id, its state (`queued`, `running`, `done`, `failed`, `stopped`), the counts, and up to fifty notes. No API role can read or write it |
| `gallery_import_files` | The files of Drive an album holds, each with the photo it became. No API role can read or write it |
| Four helpers | `gallery_importer_ok` (holds a token against the hash), `gallery_import_ready`, `gallery_import_allowed` (the rule of 0020 for an account that is not the caller), `gallery_imports_json`. Not callable by clients |
| Three calls for photographers | `request_gallery_import`, `list_gallery_imports`, `stop_gallery_import` |
| Six calls for the importer | `gallery_import_waiting` and the five that take the token |

It replaces nothing that was released, and changes no released table.

New refusals: `gallery_import_busy` (the album has an import waiting or at work),
`gallery_too_many_imports` (the caller has three), `gallery_import_not_allowed` (to the importer:
the asker may no longer add photos to the album).

## 1. Preflight, read-only

Applying a migration is the owner's action. Use the project's `postgres` owner session. Run this
with 0001–0021 installed. All three values must be `true`.

```sql
select
  current_user = 'postgres' as owner_session,
  to_regprocedure('public.forget_gallery_photos(uuid,integer[])') is not null
    and to_regprocedure('public.gallery_storage_ready()') is not null
    and to_regprocedure('public.gallery_signed_url(text,bigint,integer,timestamptz)') is not null
    and to_regprocedure('public.gallery_editor(uuid)') is not null
    and to_regprocedure('public.is_photographer()') is not null
    as released_0021_ready,
  to_regclass('public.gallery_importer') is null
    and to_regclass('public.gallery_imports') is null
    and to_regclass('public.gallery_import_files') is null
    and to_regprocedure('public.claim_gallery_import(text)') is null
    as migration_0022_not_installed;
```

## 2. Apply once, then check what was installed

Run the **whole** unchanged `0022_gallery_imports.sql` once. Its BEGIN/COMMIT makes the
installation atomic: an error leaves nothing behind. Do not rerun 0001–0021.

Then run this, straight after applying. All five values must be `true`.

```sql
select
  (select count(*) = 3 from unnest(array['public.request_gallery_import(uuid,text,text)',
      'public.list_gallery_imports(uuid)', 'public.stop_gallery_import(uuid)']) as listed(signature)
    where has_function_privilege('authenticated', listed.signature, 'EXECUTE')
      and not has_function_privilege('anon', listed.signature, 'EXECUTE'))
    as signed_in_accounts_call_the_three,
  (select count(*) = 6 from unnest(array['public.gallery_import_waiting()', 'public.claim_gallery_import(text)',
      'public.progress_gallery_import(text,uuid,integer,integer)', 'public.reserve_gallery_import_photos(text,uuid,jsonb)',
      'public.confirm_gallery_import_photos(text,uuid,jsonb,integer[])', 'public.finish_gallery_import(text,uuid,jsonb)']) as listed(signature)
    where has_function_privilege('anon', listed.signature, 'EXECUTE')
      and has_function_privilege('authenticated', listed.signature, 'EXECUTE'))
    as the_importers_six_are_reached_without_an_account,
  (select count(*) = 0 from unnest(array['public.gallery_importer_ok(text)', 'public.gallery_import_ready()',
      'public.gallery_import_allowed(uuid,uuid)', 'public.gallery_imports_json(uuid)']) as listed(signature)
    where has_function_privilege('authenticated', listed.signature, 'EXECUTE')
       or has_function_privilege('anon', listed.signature, 'EXECUTE'))
    as no_api_role_calls_the_helpers,
  (select count(*) = 3 from unnest(array['public.gallery_importer', 'public.gallery_imports', 'public.gallery_import_files']) as listed(relation)
    where (select c.relrowsecurity from pg_catalog.pg_class c where c.oid = listed.relation::regclass)
      and not has_table_privilege('anon', listed.relation, 'SELECT')
      and not has_table_privilege('anon', listed.relation, 'INSERT')
      and not has_table_privilege('authenticated', listed.relation, 'SELECT')
      and not has_table_privilege('authenticated', listed.relation, 'INSERT')
      and not has_table_privilege('authenticated', listed.relation, 'UPDATE')
      and not has_table_privilege('authenticated', listed.relation, 'DELETE'))
    as no_api_role_touches_the_three_tables,
  not exists (select 1 from public.gallery_importer)
    and not exists (select 1 from public.gallery_imports)
    and not exists (select 1 from public.gallery_import_files)
    and not public.gallery_import_ready()
    and not public.gallery_import_waiting()
    as no_token_is_set_and_nothing_waits;
```

## 3. Check behaviour on the scratch project

`supabase/tests/0022_gallery_imports_smoke.sql` proves what the functions do. It is for an idle
scratch project with 0001–0022 installed, every business table empty, and no bucket, key or token
set. It sets an invented bucket, key and token inside its own transaction, and rolls everything
back. Never run it on a project with members' data.

It holds: who may ask, and for what; that a folder is named by an id and by nothing else; one
import an album and three an account; that only the importer's token opens the importer's calls,
and that another token, none, a short one and the hash itself do not; the order in which imports
are taken; numbers and links in the asker's name, signed as the signer of 0020 signs them; what
is and is not a list of photos, of arrivals, and a result; that a file is put into an album
once; that an asker who lost the role ends the import; stopping, by whoever asked and by an
admin, that a stopped import stays stopped, and that a photo that arrives after the stop is not
shown; an import that is not heard of for ten minutes;
the limits of sixty photos on their way and photo 9999; and that an album that is deleted takes
its imports with it.

In CI the same script runs against a throwaway PostgreSQL (`scripts/run_db_tests.py smoke`).

## 4. Set the importer's token (later, and once)

This is not part of applying the migration. It is done when importing is switched on, by the
owner or on the owner's word. The token is a random text of at least 32 characters, made on the
machine that sets it, for example with `python3 -c "import secrets; print(secrets.token_urlsafe(48))"`.
It goes to two places, and is written into no file of this repository:

1. **The database gets its SHA-256.** Shape of the statement:

   ```text
   insert into public.gallery_importer (token_hash)
   values (encode(sha256(convert_to('<the token>', 'UTF8')), 'hex'));
   ```

2. **The importer gets the token itself**: the repository's Actions secret
   `GALLERY_IMPORT_TOKEN`. To read Drive the importer also needs
   `GOOGLE_DRIVE_SERVICE_ACCOUNT`, the key file of a service account with which it signs in,
   or `GOOGLE_DRIVE_API_KEY`, a Google API key that may use the Drive API; it takes both, and
   signs in where it can. Either way it reads folders that are shared with "Anyone with the
   link", and nothing else ([R2_MEDIA.md](../R2_MEDIA.md) says why it signs in).

Importing also needs the bucket and its key (0020, section 4).

To change the token: update `token_hash` in the one row, and the secret. To switch importing
off at once: delete the row of `gallery_importer`. Imports that wait then stay where they are,
and nobody can ask for another.

## Boundaries

- The database takes the importer's word for what it found in the folder and for "it arrived",
  as it takes a photographer's browser's word (0020). The sizes are enforced by the bucket
  through the signature.
- Imports are not in the audit log. Who asked for an import is in its own row, and who a photo
  is by is in the photo's row: the asker.
- A photo that is removed later stays remembered as a file the album held: importing the folder
  again does not bring it back.
- The page that asks for an import, and the importer itself, are not in this migration.
