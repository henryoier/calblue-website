# Migration 0023: the database starts the importer

Found on 2026-12-11, the day importing from a shared Drive folder went live (0022).

An import that was asked for waits until the importer runs. The importer is a workflow of the
club's repository, `import-gallery-photos.yml`, with a schedule of ten minutes. **GitHub runs
that schedule hours late.** In the workflow's first two hours on the default branch GitHub did
not run it once: every import of that day was started by hand. The repository's other
schedules show the same. The deployment that is set to every six hours on weekdays ran 9 to
29 hours apart, and the daily job ran 2 to 22 hours after its time (its last twelve runs).

So the database starts the importer itself, at the moment an import is asked for.

**Nothing changes for anybody when it is applied.** Until the address and the token are set
(section 4), nothing is sent, and an import waits for the schedule as before.

It needs 0001–0022.

## The rules

- Asking for an import is what it was (0022): who may ask, for which album, one import an album
  and three an account. Every refusal is the same.
- **Once the import is kept, the database sends one request**: to the address that starts the
  importer's workflow, with a token that may start it.
- **Asking never fails because of it.** A request that is not answered, or is refused, is
  written down (when, and with what HTTP status), and nothing more. The import is kept.
- **A request that is refused sends nothing.** The importer is started only for an import that
  is kept.
- The request waits four seconds at most.
- No address or no token: nothing is sent.

## What is sent

| | |
|---|---|
| To | The address in the one row of `gallery_import_trigger`. For the club: GitHub's address that runs the workflow `import-gallery-photos.yml` |
| How | `POST`, with `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28` and a `User-Agent` |
| With | `Authorization: Bearer` and the token from the Vault |
| Body | `{"ref": "main"}`: the branch whose workflow is run, from the row |

Nothing of the import goes with it: no album, no folder, no account. The workflow that is
started asks the database what waits, as it does on its schedule.

## The token

A **fine-grained personal access token** of the repository's owner, for this one repository,
with the permission `Actions: Read and write`. GitHub adds read access to the repository's
metadata to every such token; it has no other permission.

- **What it opens:** starting, cancelling and re-running the workflows of this repository,
  switching a workflow on or off, and deleting a run's log, artifacts and caches.
- **What it does not open:** the code (it cannot push or change a file), the repository's
  secrets and variables, its settings, or any other repository. Tried on 2026-12-11 with the
  club's token: asked to create a branch, to list the secrets and to list the variables, GitHub
  answered `403` each time; asked for another repository's workflows, `404`.
- **Where it is:** in the Vault, under the name `calblue_gallery_import_trigger_token`. No
  function hands it out, no API role can read it, and it is in no table of the gallery. It
  leaves the database in one place: the header of the request above.
- **It is sent to the address the row names.** Only the database's owner can write that row.

## What it adds

| | |
|---|---|
| `gallery_import_trigger` | One row: the address, the branch, when the database last asked, and with what HTTP status it was answered (`0`: not reached). No API role can read or write it |
| `gallery_import_start` | Sends the request. `null` while no address or no token is set; else the HTTP status, and `0` when there was no answer. It raises nothing. No API role can call it |
| The schema `gallery_http` | Holds the `http` extension, which sends the request. No API role may use the schema: so no API role can send a request with the extension |
| `request_gallery_import` | Replaced: the released body, word for word, and one statement more, which starts the importer once the import is kept. Its name, arguments and privileges stay |

It changes no released table, and adds no refusal.

## 1. Preflight, read-only

Applying a migration is the owner's action. Use the project's `postgres` owner session. Run this
with 0001–0022 installed. All four values must be `true`.

```sql
select
  current_user = 'postgres' as owner_session,
  to_regprocedure('public.request_gallery_import(uuid,text,text)') is not null
    and to_regprocedure('public.gallery_imports_json(uuid)') is not null
    and to_regprocedure('public.gallery_import_ready()') is not null
    and to_regclass('public.gallery_imports') is not null
    as released_0022_ready,
  to_regclass('public.gallery_import_trigger') is null
    and to_regprocedure('public.gallery_import_start()') is null
    and not exists (select 1 from pg_catalog.pg_namespace n where n.nspname = 'gallery_http')
    and not exists (select 1 from pg_catalog.pg_extension e where e.extname = 'http')
    as migration_0023_not_installed,
  exists (select 1 from pg_catalog.pg_available_extensions x where x.name = 'http')
    as the_http_extension_can_be_installed;
```

## 2. Apply once, then check what was installed

Run the **whole** unchanged `0023_gallery_import_trigger.sql` once. Its BEGIN/COMMIT makes the
installation atomic: an error leaves nothing behind. Do not rerun 0001–0022.

Then run this, straight after applying. All five values must be `true`.

```sql
select
  (select n.nspname = 'gallery_http' from pg_catalog.pg_extension e
     join pg_catalog.pg_namespace n on n.oid = e.extnamespace where e.extname = 'http')
    and not has_schema_privilege('anon', 'gallery_http', 'USAGE')
    and not has_schema_privilege('authenticated', 'gallery_http', 'USAGE')
    as the_extension_is_in_a_schema_no_api_role_may_use,
  not has_function_privilege('anon', 'public.gallery_import_start()', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.gallery_import_start()', 'EXECUTE')
    as no_api_role_starts_the_importer,
  has_function_privilege('authenticated', 'public.request_gallery_import(uuid,text,text)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.request_gallery_import(uuid,text,text)', 'EXECUTE')
    as asking_is_for_signed_in_accounts_as_before,
  (select c.relrowsecurity from pg_catalog.pg_class c where c.oid = 'public.gallery_import_trigger'::regclass)
    and not has_table_privilege('anon', 'public.gallery_import_trigger', 'SELECT')
    and not has_table_privilege('anon', 'public.gallery_import_trigger', 'INSERT')
    and not has_table_privilege('authenticated', 'public.gallery_import_trigger', 'SELECT')
    and not has_table_privilege('authenticated', 'public.gallery_import_trigger', 'INSERT')
    and not has_table_privilege('authenticated', 'public.gallery_import_trigger', 'UPDATE')
    and not has_table_privilege('authenticated', 'public.gallery_import_trigger', 'DELETE')
    as no_api_role_touches_the_address,
  not exists (select 1 from public.gallery_import_trigger)
    and not exists (select 1 from vault.secrets s where s.name = 'calblue_gallery_import_trigger_token')
    and public.gallery_import_start() is null
    as no_address_and_no_token_are_set_and_nothing_is_sent;
```

## 3. Check behaviour on the scratch project

`supabase/tests/0023_gallery_import_trigger_smoke.sql` proves what the functions do. It is for
an idle scratch project with 0001–0023 installed, every business table empty, and no bucket,
key, importer's token, address or trigger token set. It sets invented ones inside its own
transaction, and rolls everything back. Never run it on a project with members' data.

Its address is on the database's own machine, at a port where nothing listens. The requests it
makes are refused there, and none leaves the machine.

It holds: that no API role starts the importer, reads or writes the address, or uses the
extension's schema; what the row takes for an address, a branch and a status; that nothing is
sent without an address, and nothing without a token; that an address that does not answer is
written down as `0`; that an import is kept though the importer could not be started; that
asking starts the importer once the import is kept, for a photographer, into a draft, and for
an admin; that a request that is refused keeps no import and writes nothing down; that the
answer holds nothing of the token or the address; and that the token is in no row of the
gallery.

What it cannot hold: what the request carries, and that a refused request sends nothing at
all. A request that was sent and then undone leaves no trace in the database. Both are held by
`scripts/check_sql.py`, which reads the migration's text, and by the end-to-end run of the
pull request, in which a stand-in takes the requests.

In CI the same script runs against a throwaway PostgreSQL (`scripts/run_db_tests.py smoke`).

## 4. Set the address and the token (later, and once)

This is not part of applying the migration. It is done by the owner, or on the owner's word.
The token is made in GitHub (Settings, Developer settings, Fine-grained tokens): this one
repository, `Actions: Read and write`, nothing else. It is written into no file of this
repository. Shape of the two statements:

```text
select vault.create_secret('<the token>', 'calblue_gallery_import_trigger_token');

insert into public.gallery_import_trigger (url)
values ('https://api.github.com/repos/<owner>/<repository>/actions/workflows/import-gallery-photos.yml/dispatches');
```

Then try it once, as the owner: `select public.gallery_import_start();`. It answers `204`, and
a run of the workflow appears in the repository within seconds.

| Answer | What it means |
|---|---|
| `204` | The workflow was started |
| `401` | The token is wrong, or has run out |
| `403` | The token lacks the permission |
| `404` | The address is wrong, or the token does not reach this repository |
| `422` | The branch is not there, or the workflow cannot be started by hand |
| `0` | No answer within four seconds |
| `null` | No address, or no token: nothing was sent |

To look later: `select asked_at, answered from public.gallery_import_trigger;`.

To switch it off: delete the row of `gallery_import_trigger`. To change the token: replace the
Vault's secret of that name. A token that has run out answers `401`; imports then wait for the
schedule again.

## Boundaries

- **Nothing asks twice.** An import whose start failed waits for the schedule, which GitHub
  runs late. Stopping the import and asking again starts the importer again; what the import
  had added stays, and is not added twice (0022).
- **An import that was left unfinished is not started again by this.** That is an import whose
  run died, or to which Drive closed. The schedule takes it up, or stopping it and asking again.
- The request is made while asking: asking takes up to four seconds longer when the address is
  slow, and the album's row is locked for that time.
- The four seconds bound the connection and the answer. Should the database be unable to find
  the address at all for longer than the API lets a call run (eight seconds for a signed-in
  account), asking fails with a time-out, keeps no import, and can be tried again. Not tried.
- The workflow that is started may find nothing to do: another run took the import first. It
  then ends in seconds.
- Starting the importer is not in the audit log. The row says when the database last asked.
- The `http` extension's own functions belong to the database's administrator role, as on
  every hosted project. They are kept from API roles by the schema, which API roles may not use.
