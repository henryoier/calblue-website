# Manage pickup games

`/app/#/manage/pickup` is where an admin, or a team's organiser, creates a pickup game and takes it
from draft to published, closes its registration, or cancels it (issue #33). Members cannot see or
join games in the app yet: that is the work that follows. The public site's schedule is unchanged.

The code is in three files:

- `app/views/pickup.js`: the screen.
- `app/js/pickup.js`: the checks, the conversion of times, and the four calls to the database.
- Migration `0005_pickup_games.sql`: the database functions that decide who may do what and make each
  change. The [0005 guide](../supabase/0005-pickup-games.md) says how to install and check it.

## Who can use it

- **An admin** manages every pickup game, including games with no team, and may set a game's fee.
- **A team's organiser** manages the games of that team and no others. The grant is a row in
  `role_grants` with the role `organiser` and one of CalBlue's own teams. An organiser cannot set a
  fee; when an organiser edits a game, the fee an admin set stays as it is.
- **Everyone else** who is signed in sees the menu entry, opens the screen, and is told that access
  could not be confirmed. The menu entry gives no access: the database functions refuse the calls.
  The entry shows for every signed-in account because a team grant lives in the database, not in
  the sign-in token the menu can read.

No screen creates teams, venues or grants yet (issue #52). Until then an admin can create a game
with no team and no saved venue, with a location typed by hand.

## What a game goes through

| State | How it gets there | What can still be done |
|---|---|---|
| Draft | "Create pickup", then "Save draft" | Edit, publish, cancel |
| Published | "Review publication", then confirm | Edit, close registration, cancel |
| Registration closed | "Close registration", then confirm | Edit, cancel |
| Cancelled | "Cancel game", with a reason, then confirm | Nothing: it is read only |

Saving details never changes the state, and nothing is published without its own confirmation
step. Cancelling keeps the registrations a game has, for the record; a cancelled game cannot be
finished and produces no charge. This screen does not reopen or delete a game.

Publishing needs a kick-off time in the future. A limit on players cannot be set below the number
already registered. A game whose attendance is locked, or that has a charge, cannot be changed.

## Times

Every time on the screen is a time on the clock at the game's place, in the time zone the form
shows, never in the time zone of the browser. A saved venue brings its time zone; without one the
organiser types it (for example `America/Los_Angeles`).

- A time that does not exist there (the hour skipped when clocks go forward) or exists twice (the
  hour repeated when they go back) is refused, with a request to choose another.
- A time that is left as it was keeps its stored value exactly, down to the microsecond.
- If a saved venue's time zone was changed after a game was saved, the form shows the same moments
  in the new zone and asks for a review before saving.

The order is checked before anything is sent: gather at or before kick-off, the end after kick-off,
registration opening before it closes, and closing at or before kick-off.

## When two people change the same game

Every change says which version of the game it was made on. If someone else changed the game in
the meantime, the database refuses, and the screen asks to reload and look again. Nothing is
overwritten silently.

## When an answer is lost

If the connection drops after a change was sent, the change may or may not have been made. The
screen does not guess and does not send it again. It locks the editor and offers one way on,
"Reload games to check", which reads the list from its first page (a new draft would be at the
top). Leaving the screen clears what was typed; nothing is kept in the browser or in the address.

## What is public

The notes of a published game can be read by signed-in members, and a cancellation's reason shows
on the game. Neither is a place for medical or contact details. Whatever is typed is put on the
page as text, never as markup.

## How it is checked

- `app/tests/pickup.logic.js` and `app/tests/pickup.data.test.js`: the checks, the times and the
  service against doubles of the database calls. They run on the command line
  (`python3 scripts/run_js_tests.py`, `python3 scripts/run_async_js_tests.py`) and in the browser.
- `app/tests/pickup.test.js` and `app/tests/pickup.app.test.js`: the screen and its place in the app,
  in a real browser (`python3 scripts/run_browser_tests.py`; CI runs it on every pull request).
- `supabase/tests/0005_*.sql`: the database functions on a real Postgres (CI, "Check database
  migrations").

None of these uses a real account, sends an email or touches a hosted project.
