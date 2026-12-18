# CalBlue database migrations

Apply migrations in order, once each:

1. [0001_core.sql](migrations/0001_core.sql): issue #25 / merged PR #79. Its released bytes are unchanged.
2. [0002_money.sql](migrations/0002_money.sql): issue #26 / merged PR #80. Read the
   [billing migration and test guide](0002-money.md) before running it.
3. [0003_rls.sql](migrations/0003_rls.sql): issue #27 / merged PR #81. Read the
   [access-policy migration and test guide](0003-rls.md).
4. [0004_player_verification.sql](migrations/0004_player_verification.sql): issue #32. Read the
   [player verification migration and test guide](0004-player-verification.md). This adds decision
   metadata and checked admin RPCs; it does not apply itself or grant anyone an admin role.
5. [0005_pickup_games.sql](migrations/0005_pickup_games.sql): issue #33. Read the
   [pickup migration and test guide](0005-pickup-games.md). Team-scoped checked pickup RPCs;
   no accounts, role grants, teams, venues or seed data are created.
6. [0006_sessions.sql](migrations/0006_sessions.sql): issues #34–#38. Read the
   [session migration and test guide](0006-sessions.md). Sign-up with an account or by name,
   teams, waitlist, organiser moves, check-in, finishing and the attendance report for training,
   pickup and games; needs 0005. It adds functions, two tables no client can reach, one column
   and one read policy, and creates no account, role grant or data.
7. [0007_league_link.sql](migrations/0007_league_link.sql): the owner's request of 2026-12-02. Read
   the [league link migration and test guide](0007-league-link.md). A member links their identity
   to their record in the NCCSF league, one identity per league player, and the league's small
   photo shows on session lists; needs 0006. It adds one column with its rule, one guard, three
   functions for signed-in accounts, and one more field in what `session_detail` returns. It
   creates no account, role grant or data.
8. [0008_session_presets.sql](migrations/0008_session_presets.sql): the owner's request of 2026-12-02. Read
   the [session presets migration and test guide](0008-session-presets.md). An admin keeps a session's
   details under a name and starts a draft from it with only the date left to check; needs 0007. It adds
   one table no client can reach and three functions that refuse everyone but an admin, and creates no
   account, role grant or data.
9. [0009_date_of_birth.sql](migrations/0009_date_of_birth.sql): the owner's request of 2026-12-03. Read
   the [date of birth migration and test guide](0009-date-of-birth.md). Whoever manages an identity may
   correct its date of birth; an identity an account holds for itself stays an adult's. It replaces the
   body of the released row guard on `players` and nothing else: no table, function, privilege or data.
10. [0010_player_details.sql](migrations/0010_player_details.sql): the owner's request of 2026-12-04. Read
    the [player details migration and test guide](0010-player-details.md). An identity can carry a picture
    of its own, a Chinese name, a WeChat ID and a phone number; a session's list shows the picture and the
    Chinese name, and no list shows the contact. It adds four columns to `players` with their rules and
    one helper no client can call, and replaces the body of the released `session_detail`. Apply it to
    production **before** the app that reads the columns.
11. [0011_outside_teams.sql](migrations/0011_outside_teams.sql): the admins' rules of 2026-12-09. Read
    the [outside teams migration and test guide](0011-outside-teams.md). A team inside a session says
    whether it is the club's own or another club's; needs 0008. It adds one column to `session_teams`
    and replaces the bodies of four released functions that read or write a session's teams. It changes
    nobody's rights: who may sign up, and what anyone owes, is as it was. Apply it to production
    **before** the app that sends the flag.
12. [0012_opponent_address.sql](migrations/0012_opponent_address.sql): the admins' feedback of 2026-12-08.
    Read the [opponent and address migration and test guide](0012-opponent-address.md). A session's
    details carry who the game is against and an address typed for it; needs 0011. It adds one column
    to `games` and one to `session_presets`, replaces the bodies of five released functions and makes
    the organisers' list again with two more columns. It changes nobody's rights. Apply it to
    production **before** the app that sends the two.
13. [0013_names_outside.sql](migrations/0013_names_outside.sql): the admins' rule of 2026-12-09.
    Read the [names migration and test guide](0013-names-outside.md). A name without an account takes
    a place only in another club's team; the waitlist and the choice of a team follow; needs 0011. It
    adds one private helper and replaces the bodies of three released functions. Nobody who is on a
    list is taken off it, and admins add and move anyone as before.
14. [0014_report_outside.sql](migrations/0014_report_outside.sql): the admins' rule of 2026-12-09.
    Read the [report migration and test guide](0014-report-outside.md). The attendance report counts
    the sessions played in other clubs' teams apart from the club's own, per player and per session;
    needs 0011. It replaces the body of one released function, which stays for admins and only reads.
15. [0015_league_template.sql](migrations/0015_league_template.sql): the owner's rule of 2026-12-09.
    Read the [league template migration and test guide](0015-league-template.md). A league player is
    a template any account may use: the unique index of 0007 is dropped and picking a league player
    somebody else picked is no longer refused; needs 0007. It replaces the bodies of two released
    functions and touches nobody's record.
16. [0016_delete_cancelled.sql](migrations/0016_delete_cancelled.sql): the owner's ask of 2026-12-10.
    Read the [delete migration and test guide](0016-delete-cancelled.md). A cancelled session can be
    deleted, with its sign-ups and its teams, by whoever may cancel it; needs 0006. It adds one
    function and replaces nothing. No player, account or name is deleted, and the audit log keeps
    what was deleted and by whom. **Since 0017 a deleted session is archived instead.**
17. [0017_archived_sessions.sql](migrations/0017_archived_sessions.sql): the owner's word of 2026-12-10,
    hours after 0016. Read the [archive migration and test guide](0017-archived-sessions.md). A deleted
    session is no longer removed: it is marked archived, keeps its sign-ups and its teams, and no list
    and no page shows it to anyone. Needs 0016. One column on `games`, the table's public read, and
    five released functions replaced in place; no function, privilege or row is added or removed.
18. [0018_photographers.sql](migrations/0018_photographers.sql): the owner's ask of 2026-12-10. Read the
    [photographer migration and test guide](0018-photographers.md). A new club-wide role, photographer:
    a member asks and an admin approves, or an admin gives it directly; needs 0001 and 0003. One more
    value the roles of an account may hold, one table no API role can touch, and five calls. Nobody
    becomes a photographer by it, and a photographer can do nothing more yet.
19. [0019_gallery_albums.sql](migrations/0019_gallery_albums.sql): the same ask. Read the
    [gallery album migration and test guide](0019-gallery-albums.md). The list of the gallery's albums
    and of each album's photo numbers moves into the database; needs 0018 and 0002. Two tables no API
    role can touch, two reads for everyone (the published albums), four calls for photographers and
    admins (create, change, publish, delete), and the 19 albums that exist today with their 1,951
    photos, as the site's code lists them. The photos themselves stay in the media bucket. Nothing
    reads these functions yet.
20. [0020_gallery_uploads.sql](migrations/0020_gallery_uploads.sql): the same ask. Read the
    [gallery upload migration and test guide](0020-gallery-uploads.md). A photographer's browser puts a
    photo straight into the media bucket through links the database signs (presigned URLs, AWS
    Signature Version 4): one object, of one stated size, as a JPEG, for fifteen minutes. Needs 0019,
    0018 and the project's Vault. One table of settings no API role can touch, four helpers and three
    calls. No bucket and no key are set by it: until they are, no link is given.
21. [0021_gallery_removal.sql](migrations/0021_gallery_removal.sql): the same ask, and the owner's ask of
    2026-12-11 for a photo credit. Read the [gallery removal migration and test guide](0021-gallery-removal.md).
    A photographer removes a photo they uploaded and an admin any photo: it is hidden at once, the
    removal is written to the audit log, and the browser deletes its two files through links the
    database signs. A published album keeps at least one photo. Every album now says who its photos
    are by: the people who uploaded them, or a credit written by hand. Needs 0020. Two helpers, two
    calls, and four released functions replaced with the same names, arguments and privileges.
22. [0022_gallery_imports.sql](migrations/0022_gallery_imports.sql): the owner's ask of 2026-12-11.
    Read the [gallery imports migration and test guide](0022-gallery-imports.md). A photographer
    hands over a shared Google Drive folder instead of choosing files, and an importer outside the
    database puts the folder's photos into the album: with the numbers and signed links a
    photographer's browser is given, in the name of whoever asked. The importer has no account: it
    is let in by a token, of which the database keeps the SHA-256. Needs 0021. Three tables no API
    role can touch, four helpers, three calls for photographers and six for the importer. No token
    is set by it: until one is, nobody can ask for an import.
23. [0023_gallery_import_trigger.sql](migrations/0023_gallery_import_trigger.sql): found on
    2026-12-11, when GitHub ran the importer's schedule hours late. Read the
    [gallery import trigger migration and test guide](0023-gallery-import-trigger.md). When an
    import is asked for, the database itself starts the importer: one request to the address
    that starts the importer's workflow, with a token from the Vault. Needs 0022. One table no
    API role can touch, one helper no API role can call, the "http" extension in a schema of
    its own that no API role may use, and one released function replaced with the same name,
    arguments and privileges. No address and no token are set by it: until both are, nothing
    is sent, and an import waits for the schedule as before.
24. [0024_team_waiting.sql](migrations/0024_team_waiting.sql): the owner's ask of 2026-12-12.
    Read the [team waiting migration and test guide](0024-team-waiting.md). A session had one
    waitlist, which opened when every place was taken. Now a full team takes waiters while the
    session has room elsewhere; a place that opens in another club's team goes to that team's
    first waiter; and the club's own teams share one line. Needs 0013. Two private helpers,
    and five released functions replaced with the same names, arguments and privileges. No
    table and no column: a waiting sign-up carries its team in the column a seated one does.
25. [0025_gallery_site_build.sql](migrations/0025_gallery_site_build.sql): the owner's report of
    2026-12-13, when two published albums had no card in the news. Read the
    [gallery site build migration and test guide](0025-gallery-site-build.md). A published album
    is in the gallery at once, but its card in the news, the link from its game's result and
    its own page are written when the site is built, and GitHub runs the build's schedule hours
    late. Now the database starts the build itself when what the site writes of a published
    album changes: one request, with the token of 0023. Needs 0023. One table no API role can
    touch, two functions no API role can call, and two triggers on the albums; no released
    function is replaced. No address is set by it: until one is, nothing is sent.
26. [0026_preset_edit.sql](migrations/0026_preset_edit.sql): the owner's ask of 2026-12-14,
    that a preset can be changed. Read the
    [preset edit migration and test guide](0026-preset-edit.md). A preset could be kept from a
    session, replaced by another session under its name, and deleted; to change one thing in it
    an admin went through a draft. Now one call changes a preset where it stands: for admins,
    only as the caller last saw it, from a session's details checked by a session's own
    parsers. Needs 0012. One function for signed-in accounts; no table, no column, and no
    released function is replaced.
27. [0027_session_leave.sql](migrations/0027_session_leave.sql): require a reason to leave a
    session or its waitlist. Only participants and session staff see reasons and times. Read the
    [session leave migration and test guide](0027-session-leave.md). Install before the new app:
    personal cancellation from old clients is deliberately refused.

Migrations 0001–0004 have owner-reported scratch verification; PR #107 recorded the results and
remaining manual coverage. Migration 0005 still needs its own owner-run execution checks. On a
database with 0001–0004 already installed, apply **0005 only**, once, after its preflight; do not
rerun earlier migrations. Existing scratch logins/admin roles also mean it is no longer an empty
database suitable for empty-only smoke scripts. The older installation sections below describe
their historical stages, not instructions to restart them. The **new 0005** guide separately permits
a narrowly guarded single-admin bootstrap-only disposable scratch state without resetting its
existing login, profile or audit history. It does not permit testing against real member data.

Issue #28 / PR #82 provides an optional [disposable development seed](seed.md).
It **commits demo data**, requires explicit
opt-in and an empty, idle scratch project, and must never run on production. If all three
migrations already passed, run only the seed/verification steps in that guide; do not reapply migrations.

If 0001 and 0002 already passed, continue with **0003 only**, then its two smoke files.
Do not rerun the earlier migrations or their deny-by-default smoke tests after 0003 installs
policies and grants. No production Supabase project is changed by CI or the coding agent.

If you already applied and tested 0001 for PR #79, keep that empty scratch project and continue
with 0002. **Do not rerun 0001.** Its core-only smoke scripts belong before 0002; the new billing
guards deliberately change the later runtime behavior, including the isolation error message.

Issue #25 added the **core schema file and its checks**, not a live database deployment or a
member-facing feature. Nothing in GitHub Actions applies SQL to a hosted Supabase project. The public website
and `/app/` placeholder remain unchanged.

## What migration 0001 installs

| Area | Tables / behavior |
|---|---|
| Accounts and people | `profiles`, `players`; profile bootstrap on Auth signup, role metadata synchronization, at most one player identity per account, generated payer account, guest/guardian identities. |
| Fixtures and organizations | `venues`, `clubs`, `teams`, `competitions`, `games`; timezone-derived game date and update timestamps. |
| Participation | `role_grants`, `competition_registrations`, `game_registrations`; exactly one scope per role grant, unique season/match registration, separate registration status and attendance. |
| Internal slot handling | Serialized capacity checks, player/keeper-only counting, waitlist promotion when a counted slot is cancelled, deleted or changed to a nonplaying role. |

All ten tables have RLS enabled **without client policies**, and table privileges are revoked
from `PUBLIC`, `anon` and `authenticated`. Internal helper execution is also revoked from those
roles. The browser cannot read or write these tables just because migration 0001 was applied.
Owner/server access is still privileged; this is not a restriction on a database administrator.

No member/admin authorization policy, registration screen, eligibility check, signup deadline
workflow, attendance-finalization billing or money table is delivered by migration 0001. Those are
separate issues. Issue #27 must explicitly grant the minimum table/function privileges alongside its policies;
policies alone do not undo this migration's revocations. Do not re-grant all privileges to make a
later screen work.

## Source and generation

`docs/design/schema.sql` is the canonical source. Only sections 0–3 are emitted for issue #25.
Do not run the whole draft source as a migration; it also contains unimplemented later phases.

```bash
python3 scripts/build_migrations.py --target 0001_core.sql
python3 scripts/build_migrations.py --check
python3 scripts/check_sql.py
python3 -m unittest discover -s tests -v
```

Default generation/checking now requires **0001 through 0027**. Sections 11 to 34 append
forward-only verification, pickup, session, league-link, preset, date-of-birth, player-details, outside-team, opponent-and-address, names, report, league-template, delete, archive, photographer, gallery-album, gallery-upload, gallery-removal, gallery-import, import-trigger, team-waiting, site-build, preset-edit and session-leave changes without rewriting released sections. Future files require explicit repeatable
`--target` selections; they are not silently created as part of this issue. `--check` never writes
files or creates directories and fails if a required file is missing or different.

Generation is reproducible; **SQL execution is not replay-idempotent**. Apply 0001 once using
migration tracking, or once manually on a fresh scratch project and record that application.
The generated file has `BEGIN`/`COMMIT` so an error does not commit half an installation. Do not
add blanket `IF NOT EXISTS`, drop existing tables, or repeatedly paste a partially applied file
to conceal a failure. A subsequent schema change after release must be a new migration.

## Explicit corrections to the draft

These corrections are in the canonical source as well as the generated file; none is a hidden
generated-only divergence:

- Add the players-to-clubs foreign key after `clubs` exists; the original ordering failed on a
  fresh database.
- Add missing `updated_at` columns/touch triggers for mutable teams and role grants, and the
  missing clubs touch trigger.
- Derive `game_date` on every game write, using the named venue's timezone when present. A
  venue-less game uses its own timezone. A caller cannot override the derived date directly.
- Enforce exactly one competition/game/team target per role grant.
- Keep registration identity/game/player immutable; moves require a distinct registration.
- Count occupied slots as a trusted internal function so future RLS visibility cannot cause
  undercounting. Serialize registration changes, allow same-player upserts, and count only
  registered players/keepers. Registration changes and promotion require the default
  `READ COMMITTED` transaction isolation so counts get fresh snapshots after lock waits;
  other isolation modes fail with `registration_requires_read_committed` (`0A000`).
  In particular, an advisory lock alone cannot refresh a stale `REPEATABLE READ` snapshot.
- Promote only waiting players/keepers in published or registration-closed games with waitlists
  enabled and finite capacity. Cancelled/completed/locked/draft games are not auto-promoted.
  Order eligible candidates by `registered_at, id`; skip rows locked by another transaction and
  recheck status. A concurrently locked candidate may be skipped or leave a vacancy for a later
  registration operation; this is not a claim of strict FIFO under concurrent edits.
- Install RLS/table/function restrictions in 0001 rather than exposing tables until a later PR.
  Definer helpers have fixed empty search paths and qualified application-object references.

The slot helpers do not implement the full future registration workflow. Game-capacity edits,
deadline/eligibility rules and retries under concurrent transactions require the later feature
tests; they must not be inferred from a passing structural check.

## Core manual verification — before applying 0002

There is no local PostgreSQL/Docker environment. The Python linter checks a documented subset
of SQL structure and repository conventions; it cannot prove PostgreSQL execution, privileges,
trigger behavior, delivery of Auth emails or concurrency correctness.

1. Use a **fresh, disposable Supabase scratch project**, not a project containing member data.
   Keep it separate from the configured CalBlue project; these files have not been applied there.
   In the scratch dashboard, open **SQL Editor → New query** and use the `postgres` / database-owner
   role, not an `anon` or `authenticated` session. No database password is needed in the editor.
2. Review [migrations/0001_core.sql](migrations/0001_core.sql), copy the **complete file** into the
   query, clear any partial text selection, and run it **once**. Confirm there are no SQL errors.
   This commits the ten core tables and their restrictions to the scratch project. If it fails,
   stop and report the exact error; do not drop tables or loosen permissions to get past it.
3. Open another new query in the **same scratch project** and run the complete
   [tests/0001_core_smoke.sql](tests/0001_core_smoke.sql). Then use a separate new query for the
   complete [tests/0001_core_isolation_smoke.sql](tests/0001_core_isolation_smoke.sql).
   Do not run just a selected statement or paste all three files into one query. The core script
   checks synthetic accounts, constraints, triggers and restricted access; the isolation script
   checks rejection of `REPEATABLE READ`. Expected failures, including the duplicate-account
   identity check, are caught and asserted inside the scripts, so you should not see those as
   unhandled SQL errors.

   Both scripts must finish without errors; passing one does not compensate for failure in the
   other. Each emits a success **notice** before its final `ROLLBACK`; the dashboard may not show
   notices in its results pane. Do not mistake a standalone rollback or a generic no-rows message
   for proof that the entire script ran. Stop on any SQL error and report it. Successful smoke
   runs roll back synthetic users/data, temporary policies and grants; the schema installed in
   step 2 remains. Do not rerun the migration just to repeat a smoke test.
4. Record the tested commit and each run outcome in PR #79 using the template below. The scripts
   are reviewed but **not yet executed against PostgreSQL by the coding agent**. Do not paste
   passwords, private keys or real member data into the PR.
5. Separately verify two-session races on the scratch project before enabling registration:
   two players competing for one remaining slot, simultaneous cancellation/promotion, and
   cancellation of a candidate selected for promotion. Verify no overbooking or resurrection
   of a cancelled registration. Use two independent transactions; sequential smoke tests do
   not prove these properties. Avoid assuming that separate SQL Editor runs retain a session.

Copy this result template into the PR after testing and replace `not run` with the actual result:

```text
Tested PR commit: <full commit SHA>
Environment: fresh disposable Supabase project; database-owner role
0001_core.sql: not run
0001_core_smoke.sql: not run
0001_core_isolation_smoke.sql: not run
SQL error, if any: <exact error text, with private information removed>
Two-session concurrency: not tested
```

The project owner confirmed the scratch application and both core smoke scripts before PR #79
merged and issue #25 closed. This is user-reported verification, not a database run by the coding
agent. The owner also confirmed all three money files before PR #80 merged and issue #26 closed.
The owner also confirmed all three RLS files before PR #81 merged and issue #27 closed. The owner
confirmed seed application, verification, rerun and matching fingerprints before PR #82 merged
and issue #28 closed. CI never contacts a hosted Supabase project; its database check, described
below, uses a throwaway local database inside the runner. App-shell testing needs no SQL.

## Automated database check

`.github/workflows/check-database.yml` runs on every pull request. Inside its runner it starts a
local Supabase database with the Supabase CLI and then runs `scripts/run_db_tests.py` twice:

- `smoke` applies each migration to the empty database and, straight after it, runs that
  migration's scripts from `tests/`. Each script must finish without an error, announce that it
  rolls back and leave no account behind. A migration without a script fails the check.
- `seed` starts from an empty database again, applies the migrations the seed was written for,
  checks that `seed.sql` as committed is refused, runs it with the opt-in line enabled, verifies,
  runs it again and requires the same fingerprint. It then applies the later migrations over that
  data.

The runner refuses any address that is not on its own machine. This is execution on a local stack
with the Postgres build and Auth schema that Supabase publishes, not on the club's projects. It
does not replace applying a migration to the scratch project and then to production, and it does
not test browser Auth, the API gateway or two sessions racing each other.
