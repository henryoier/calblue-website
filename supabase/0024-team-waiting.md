# Migration 0024: a full team has its own waitlist

The owner's ask of 2026-12-12, when the other clubs' captains were asked to sign their teams up
for the Thursday pickup on the site: is there a waitlist for each team? There was not.

A session had **one** waitlist. It opened when every place of the session was taken, and a waiter
was moved into whichever team had the free place, of the kind the waiter may take (migration
0013). In a pickup that other clubs bring teams to, that left two holes:

- **Nobody could wait for a team that was full while another team had room.** A player of a club
  whose team was full could join another club's team or stay away. With the club's own teams
  full, a member could only join another club's team, where the club counts and collects
  nothing.
- **A place that opened in one club's team could go to a waiter who had come for another
  club's.**

From this migration on **a waiter waits for a team**.

It adds two private helpers and replaces the bodies of five released functions. It creates no
table, column, policy, trigger, role, account or data, and changes no privilege: a waiting
sign-up carries its team in `game_registrations.session_team_id`, the column a seated one
carries its team in. Migrations 0001–0023 stay byte-for-byte unchanged. Source: section 31 of
`docs/design/schema.sql`; generated output: [0024_team_waiting.sql](migrations/0024_team_waiting.sql).

**Order:** 0024 needs 0013 (whose a team is decides who may sit in it) and follows 0023.

## The rules

| Who signs up for what | What happens |
|---|---|
| A team that has a place | Seated in it, as before |
| **Another club's team that is full** | **Waits for that team**, whether or not the session has room elsewhere. A place that opens in that team goes to its first waiter |
| **One of the club's own teams that is full** | Seated in **another of the club's own** teams when one has a place; else waits. The club's own teams **share one line**: a place that opens in any of them goes to the first waiter of any of them. A member comes to play for the club; which of its teams is the organiser's to settle |
| No team named (a session without teams; older pages when a session is full) | As before: seated while the session has room, else waits without a team, and is moved as 0013 moves: an account into any team, the club's own first; a name into another club's |
| A name without an account, for a team of the club's own | Refused with `session_account_required`, as before: `sign_up_by_name` (0013) is not in this migration |
| Any of it where the session keeps no waitlist | Refused as before: `session_team_full` for a full team, `session_full` for a full session |

A waiter may ask for another team. With a place there they are seated; without one they change
lines. They keep their place in the line where the old wait was for those places too (no team,
or both teams the club's own), and otherwise join the new line at its end.

A place opens when someone leaves the list, when an organiser makes room, and, new with this
migration, when a seated player moves to another team: until now a place in a team was waited
for only when the whole session was full, and then nobody could move.

## What changes

| Function | What differs from the released body |
|---|---|
| `session_wait_seat(session, team, named)` (new, private) | The team in which a waiter for `team` would be seated now, or null: another club's team is that team while it has a place; one of the club's own is that team, else another of the club's own with a place; never one of the club's own for a name; with no team, the team 0013 gives |
| `session_wait_position(registration)` (new, private) | A waiter's number in their own line: the waiters before them who wait for the same places |
| `promote_from_waitlist` | In a session **with teams**, each waiter is asked where they would sit now, the earliest first, and the first who has a seat is moved into it. A session without teams, and every league game, move their line as released |
| `session_seat` | A sign-up that names a team is seated where a waiter for that team would be seated, and else **waits for that team**. A waiter who asks for another team is seated (while the session itself has room) or changes lines. A seated player moves as released, and the place that is left is then offered to whoever waits for it |
| `session_sign_up_result`, `session_my_sign_ups` | `waitlist_position` is the number in the waiter's own line. New key `waiting_team_id`: the team that is waited for. `team_id` stays the team of a seat, and is null for a waiter: the released pages refuse a waiter with a `team_id` |
| `session_detail` | Each entry of `waitlist` carries `team_id`, the team that is waited for. The roster of those who run the session carries it as `waiting_team_id` |

## What does not change

- **Nobody who is on a list is taken off it**, and nobody who waits loses their turn: a waiter
  from before 0024 has no team, and is moved as before.
- **Names.** A name without an account takes a place, and now waits, only in another club's
  team. `sign_up_by_name` is not in this migration; it refuses the club's own teams before a
  seat is asked for.
- **Admins and organisers.** `add_session_player` and `move_session_player` are not in this
  migration: they put anyone anywhere, and give a waiter a place in any team, as before.
- **A session without teams** has its one line.
- **Attendance and money.** A waiter is not on the list; what a waiting sign-up carries counts
  nowhere.

## Known limits

- **The club's own teams are one to a member.** Someone who asks for one of them may be seated
  in another. The page says which.
- **An account may wait for another club's team**, as it may join one.
- **A waiter without a team stands in every line they may be seated from.** Older pages make
  such waiters when a session is full. They are counted in the number of whoever waits behind
  them for a team.
- **A team that changes hands.** If an organiser marks a team that names wait for as the club's
  own, those names are no longer moved in by themselves: a name is never seated in the club's
  own team. An admin can seat them.
- **The number is the waiter's own line's.** The count of waiters on a session's page is the
  session's.

## 1. Preflight, read-only

Applying a migration is the owner's action. Use the project's `postgres` owner session. Run this
with 0001–0023 installed. All three values must be `true`.

```sql
select
  current_user = 'postgres' as owner_session,
  to_regprocedure('public.session_team_for(uuid,boolean)') is not null
    and to_regprocedure('public.promote_from_waitlist(uuid)') is not null
    and to_regprocedure('public.session_seat(uuid,uuid,uuid)') is not null
    and to_regprocedure('public.session_sign_up_result(uuid)') is not null
    and to_regprocedure('public.session_my_sign_ups(uuid,text)') is not null
    and to_regprocedure('public.session_detail(uuid,text)') is not null
    and to_regclass('public.gallery_import_trigger') is not null as released_0023_ready,
  to_regprocedure('public.session_wait_seat(uuid,uuid,boolean)') is null as migration_0024_not_installed;
```

## 2. Apply once, then check what was installed

Run the **whole** unchanged `0024_team_waiting.sql` once. Its BEGIN/COMMIT makes the installation
atomic: an error leaves nothing behind. Do not rerun 0001–0023.

Then run this. All five values must be `true`.

```sql
select
  to_regprocedure('public.session_wait_seat(uuid,uuid,boolean)') is not null
    and to_regprocedure('public.session_wait_position(uuid)') is not null
    and not has_function_privilege('anon', 'public.session_wait_seat(uuid,uuid,boolean)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.session_wait_seat(uuid,uuid,boolean)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.session_wait_position(uuid)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.session_wait_position(uuid)', 'EXECUTE')
    as the_helpers_are_private,
  position('public.session_wait_seat(p_game, waiter.session_team_id, waiter.named)'
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.promote_from_waitlist(uuid)'))) > 0
    as the_line_asks_where_each_waiter_would_sit,
  position('public.session_wait_seat(p_session, p_team, named)'
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.session_seat(uuid,uuid,uuid)'))) > 0
    as a_full_team_takes_waiters,
  position('waiting_team_id'
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.session_sign_up_result(uuid)'))) > 0
    and position('waiting_team_id'
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.session_my_sign_ups(uuid,text)'))) > 0
    and position('waiting_team_id'
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.session_detail(uuid,text)'))) > 0
    as the_pages_are_told_the_team_that_is_waited_for,
  has_function_privilege('anon', 'public.sign_up_by_name(uuid,text,uuid,text,uuid)', 'EXECUTE')
    and has_function_privilege('authenticated', 'public.sign_up_for_session(uuid,uuid,uuid)', 'EXECUTE')
    and has_function_privilege('anon', 'public.session_detail(uuid,text)', 'EXECUTE')
    and has_function_privilege('authenticated', 'public.session_detail(uuid,text)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.promote_from_waitlist(uuid)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.promote_from_waitlist(uuid)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.session_seat(uuid,uuid,uuid)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.session_seat(uuid,uuid,uuid)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.session_sign_up_result(uuid)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.session_sign_up_result(uuid)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.session_my_sign_ups(uuid,text)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.session_my_sign_ups(uuid,text)', 'EXECUTE')
    as privileges_are_as_they_were;
```

## 3. Check behaviour on the scratch project

CI already runs the script below on every pull request, against a throwaway database inside the
runner (workflow "Check database migrations"). Running it on the scratch project as well proves
the hosted project behaves the same.

The scratch project must be idle, with every business table empty and at most one bootstrap admin
account. Presets it already holds may stay. The script rolls everything back.

Run the complete [0024_team_waiting_smoke.sql](tests/0024_team_waiting_smoke.sql). Expected
last notice: `0024 team waiting smoke passed; rolling back.`

Never run it on the production project: it inserts and rolls back synthetic accounts.

## 4. Production

Apply 0024 **before** the pages that offer waiting for a team are published. The pages that are
live keep working against it:

- They name a team only while it shows a place. If the place is gone by the time the sign-up
  arrives, the player now waits for that team (or, for one of the club's own, is seated in
  another of the club's own) where the page used to say that the team is full. The page shows
  the answer: seated, or waiting and at which number.
- They make a waiter without a team when a session is full, as before. Such a waiter is moved
  as before.
- They read `team_id` of a waiter as null, which it stays.

Sign-ups that are waiting when 0024 is applied have no team and keep their turn.
