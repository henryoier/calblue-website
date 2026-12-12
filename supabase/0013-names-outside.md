# Migration 0013: a name without an account is for another club's team

The admins' rule of 2026-12-09: whoever collects the money keeps the list. A game, a training and
the club's own teams of a pickup are the club's lists, and signing up for them needs an account.
A team that another club brings (`session_teams.outside`, migration 0011) is that club's list: a
name is enough there.

The pages have followed the rule since 2026-12-10. This migration makes the database refuse what
the pages no longer offer.

It adds one private helper and replaces the bodies of three released functions. It creates no
table, column, policy, trigger, role, account or data, and changes no privilege. Migrations
0001–0012 stay byte-for-byte unchanged. Source: section 20 of `docs/design/schema.sql`; generated
output: [0013_names_outside.sql](migrations/0013_names_outside.sql).

**Order:** 0013 needs 0011 (the flag on a team) and follows 0012.

## What changes

"A name" is a player added from a phone with `sign_up_by_name`: someone with a row in
`session_guests`. A guest an admin records has no such row and is treated as an account is.

| Function | What differs from the released body |
|---|---|
| `session_team_for(session, named)` (new, private) | The team a player of one kind may be given now: one with a free place; for a name only another club's; for an account the club's own first; then the team with the most room |
| `sign_up_by_name` | A name takes a place only in another club's team. On a session with no such team, or for a team of the club's own, it answers `session_account_required` (42501). With no team named it is given another club's team; when those are full and the session is not, `session_team_full`; when the session is full it waits |
| `promote_from_waitlist` | In a session **with teams**, the earliest waiter who **may** take the place that opened is moved in, and is given the team in the same step: an account any place, a name only another club's. A session without teams, and every league fixture, is promoted by the released lines, which are unchanged |
| `session_fill_teams` | A player who is given a team gets one of the right kind |

## What does not change

- **Nobody who is on a list is taken off it.** A name that was on one of the club's lists before
  0013 stays there, is answered with its sign-up when it asks again, and can still take itself
  off. It cannot move to another team of the club's own, and once off it cannot come back
  without an account.
- **Admins.** `add_session_player` and `move_session_player` are not in this migration: an admin
  puts anyone anywhere, as before.
- **Accounts.** `sign_up_for_session` is not in this migration. An account may join any team,
  another club's included.
- The brakes against a flood of made-up names, and that a name belongs to the phone that added it.

## Known limits

- The waitlist opens only when the whole session is full. A name that finds the other clubs'
  teams full while the club's own team has room is told the team is full; it does not wait.
  (Migration 0024 lifts this: a full team takes waiters. See the
  [team waiting guide](0024-team-waiting.md).)
- A name that was waiting on a session with no team of another club is not moved in by itself
  when a place opens there, since that place is the club's. An admin can add it.
- An account that has waited longest may be given a place in another club's team when that is
  the place that opened.

## 1. Preflight, read-only

Applying a migration is the owner's action. Use the project's `postgres` owner session. Run this
with 0001–0012 installed. All three values must be `true`.

```sql
select
  current_user = 'postgres' as owner_session,
  exists (select 1 from information_schema.columns c
    where c.table_schema = 'public' and c.table_name = 'session_teams' and c.column_name = 'outside')
    and exists (select 1 from information_schema.columns c
      where c.table_schema = 'public' and c.table_name = 'games' and c.column_name = 'address')
    and to_regprocedure('public.sign_up_by_name(uuid,text,uuid,text,uuid)') is not null
    and to_regprocedure('public.promote_from_waitlist(uuid)') is not null
    and to_regprocedure('public.session_fill_teams(uuid)') is not null as released_0012_ready,
  to_regprocedure('public.session_team_for(uuid,boolean)') is null as migration_0013_not_installed;
```

## 2. Apply once, then check what was installed

Run the **whole** unchanged `0013_names_outside.sql` once. Its BEGIN/COMMIT makes the
installation atomic: an error leaves nothing behind. Do not rerun 0001–0012.

Then run this. All five values must be `true`.

```sql
select
  to_regprocedure('public.session_team_for(uuid,boolean)') is not null
    and not has_function_privilege('anon', 'public.session_team_for(uuid,boolean)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.session_team_for(uuid,boolean)', 'EXECUTE')
    as the_helper_is_private,
  position('session_account_required'
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.sign_up_by_name(uuid,text,uuid,text,uuid)'))) > 0
    as a_name_is_held_to_other_clubs_teams,
  position('name_team is not null else own_team is not null'
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.promote_from_waitlist(uuid)'))) > 0
    as the_queue_knows_whose_a_team_is,
  position('public.session_team_for(p_session, pending.named)'
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.session_fill_teams(uuid)'))) > 0
    as a_team_is_given_by_the_helper,
  has_function_privilege('anon', 'public.sign_up_by_name(uuid,text,uuid,text,uuid)', 'EXECUTE')
    and has_function_privilege('authenticated', 'public.sign_up_by_name(uuid,text,uuid,text,uuid)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.promote_from_waitlist(uuid)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.promote_from_waitlist(uuid)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.session_fill_teams(uuid)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.session_fill_teams(uuid)', 'EXECUTE')
    as privileges_are_as_they_were;
```

## 3. Check behaviour on the scratch project

CI already runs the script below on every pull request, against a throwaway database inside the
runner (workflow "Check database migrations"). Running it on the scratch project as well proves
the hosted project behaves the same.

The scratch project must be idle, with every business table empty and at most one bootstrap admin
account. Presets it already holds may stay. The script rolls everything back.

Run the complete [0013_names_outside_smoke.sql](tests/0013_names_outside_smoke.sql). Expected
last notice: `0013 names smoke passed; rolling back.`

Never run it on the production project: it inserts and rolls back synthetic accounts.

## 4. Production

The app that is live offers a name only another club's team, so 0013 can be applied at any time:
nothing the pages offer is refused by it. Names that are on lists when it is applied stay there.
