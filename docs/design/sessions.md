# Session sign-up, attendance and fees: phase 1 as built

**Status:** built and tested in CI, switched off. Migration 0006 is applied to no hosted project
yet. Nothing here is visible to a member until the switch in `app/config.js` is turned on.

A session is a pickup or a training game. League and cup games are phase 2 (section 10).

All wording on the screens is new copy and is waiting for the owner's review.
Names, times and amounts in the examples are placeholders.

## 1. What it does

1. An organiser creates a session on the Manage sessions screen and publishes it.
2. Members sign up with one tap, for themselves or their children. When a session is full they
   join a waitlist and move in automatically when someone cancels or more places are added.
3. At the field, an admin or the session's captain marks who came.
4. After kick-off they press **Finish session**, see who will be charged, and confirm. The
   database writes one charge for each player who played, at the fee in force on the session's
   date, on that player's account or their parent's. The session is then locked.
5. Admins set the fees on the Fees page and read attendance on the Attendance page.

## 2. States

| A session is | Meaning |
|---|---|
| Draft | Only its organisers see it |
| Open (`published`) | Members can sign up |
| Sign-up closed (`reg_closed`) | The organiser closed sign-up. Members can still cancel |
| Played (`completed`) | Attendance can no longer be marked. Charges are not written yet |
| Finished (`locked`) | Attendance is final and charges are written. Nothing changes again |
| Cancelled | Kept with its sign-ups and the reason. Never charged |

Finishing moves a session from open or sign-up closed through played to finished in one step.
A session sits at "played" only if something other than these screens put it there; the
check-in screen can still finish it.

A sign-up is **signed up**, **waiting** (with a position) or **cancelled**. Attendance is kept
apart from it: **not marked**, **present**, **absent** or **excused**.

## 3. Rules

The database enforces every rule. Each has a case in `supabase/tests/0006_sessions_smoke.sql`.

1. A session never holds more players than it has places. When several people go for the last
   place at the same moment, one gets it and the others join the waitlist.
2. When a player with a place cancels, the person who has waited longest moves in. The same
   happens when an organiser adds places.
3. Members sign up and cancel only for themselves and their children. A player under 18 is signed
   up by the parent's account, not their own.
4. Sign-up opens at the session's opening time, if one is set, and closes at the closing time, or
   at kick-off when none is set. Cancelling works until kick-off. Cancelling a place after the
   closing time is recorded as late.
5. Pickup and training are open to any signed-in account with a player profile, verified or not.
6. Only admins and the session's captains mark attendance. Members cannot mark themselves.
7. A session can be finished only after kick-off. Finishing writes one charge for each player
   marked present and nothing for anyone else. Anyone left unmarked is recorded as absent.
8. The fee is the one in force on the session's date. It is copied into the charge, so a later
   fee change never alters a charge already written.
9. Finishing a session twice changes nothing. A cancelled session never produces a charge.
10. After finishing, attendance and the session are frozen.
11. The charge goes to the player's own account. A child with no account of their own is charged
    to the parent's account. A guest with no account is charged to nobody: the fee is recorded
    under their name and collected in person.
12. The names of people signed up are shown to verified members, the session's organisers and
    captains, and admins. Everyone else sees only the numbers.

## 4. Who can do what

| | Signed out | Signed-in member | Captain of the session | Admin |
|---|---|---|---|---|
| See sessions, places taken and the fee | Yes | Yes | Yes | Yes |
| See who is coming | No | Verified members | Yes | Yes |
| Sign up and cancel, for self and children | No | Yes | Yes | Yes |
| Mark attendance and finish the session | No | No | Yes | Yes |
| Add someone who turned up, set fees, read the attendance report | No | No | No | Yes |
| Create and publish sessions | No | No | No | Yes |

A captain of the session is an account with a captain grant for that session or its team. No
screen hands out grants yet, so at first admins run every session.

Team organisers (the grant migration 0005 uses) also create and publish sessions for their team,
and see the names of people signed up. They cannot mark attendance.

## 5. Fees

The database decides the fee for a session in this order and uses the first it finds:

1. A fee set on that one session by an admin (the fee override on the Manage sessions form).
2. The fee list for that type of session, as in force on the session's date. The Fees page adds
   entries to this list: "pickup costs this much from this date". Earlier entries are kept.
3. Otherwise $0.00, and no charge is written.

No-shows and late cancellations are recorded and not charged. The database can charge a no-show
fee only when one is set on the individual session, and no screen sets it.

## 6. Screens

| Address | Who | What |
|---|---|---|
| `#/sessions` (and `#/games`) | Everyone | Open sessions that have not started, with a sign-up button for each of the account's players |
| `#/sessions/<id>` | Everyone | One session: details, sign-up, waitlist position, who is coming |
| `#/sessions/run` | Admins and captains | Sessions past kick-off that are waiting to be finished |
| `#/sessions/<id>/check-in` | Admins and captains | Mark attendance, add a walk-in or a guest (admins), preview the charges, finish |
| `#/manage/pickup` | Admins and team organisers | "Manage sessions": create pickup or training sessions, publish, close, cancel, copy to a new date |
| `#/admin/fees` | Admins | The fee for pickup and for training, and a form to change either from a date |
| `#/admin/attendance` | Admins | Attendance between two dates, by player and by session, with CSV downloads |

The screens ask the database and show its answer. They decide nothing about access.

## 7. Database

Migration 0006, described in [supabase/0006-sessions.md](../../supabase/0006-sessions.md). It adds
functions and one read policy. It adds no table and changes no released rule.

- **Sign-up is one function.** The released rules would allow a direct write, but "take a place,
  or join the waitlist if full" would then be two requests. One function does both under the
  session's lock, after moving any waiting player into a free place, so a newcomer cannot jump
  the queue.
- **Finishing is a handshake.** The screen shows the preview, then sends back the number of
  charges and the total it showed. If attendance changed in between, nothing is written and the
  new preview is shown. After writing, the function compares what was written with what was
  shown, and undoes everything if they differ.
- **Locks.** Every function that writes takes the billing lock, then the session's lock, in that
  order, as the released functions do.
- **Errors.** `session_forbidden` (42501), `session_invalid` (22023), and P0001 for
  `session_not_found`, `session_closed`, `session_full`, `session_conflict`,
  `session_not_started`, `session_changed` and `session_charge_mismatch`.

## 8. Choices made, open to change

The owner has not reviewed these yet. Each is how the code behaves today.

| # | Choice | The alternative |
|---|---|---|
| 1 | No-shows and late cancellations are recorded, not charged | Charge a fee. It needs a small database change |
| 2 | Pickup and training are open to any signed-in account with a player profile | Verified players only, which changes a released rule |
| 3 | Names are shown to verified members, organisers, captains and admins | Every signed-in account, or staff only |
| 4 | Admins run check-in and finishing at first | Build a screen that hands out captain grants |
| 5 | Sign-up and cancelling close as in rule 4 | A fixed cut-off, such as two hours before kick-off |
| 6 | Only admins add people at check-in | Let captains do it, with a search that returns names only |
| 7 | No messages are sent | Wait for notifications |
| 8 | Pickup and training first; league and cup games follow | Build the phase 2 admin screens first |
| 9 | All wording on the screens | The owner's edits |

Still needed from the owner: the fee for a pickup session and for a training session.

## 9. Differences from the reviewed design

| The design said | What was built, and why |
|---|---|
| Seven new functions | Eleven callable functions and seven private helpers. Added: `mark_session_attendance` (one call marks many players and stamps who did it), `list_sessions_to_finish`, `attendance_report` (counted in the database, so a busy quarter is not cut short by a page limit) and `list_managed_sessions` (the management list with training sessions) |
| A walk-in gets a place | A walk-in gets a place and is marked present in the same step, because they are standing at the field |
| "The quarter is closed before a session in it is finished: finishing is refused" | This cannot happen. The released database refuses to close a quarter while a session in it is unfinished |
| Three pull requests | One. Everything ships switched off, so one review and one merge is simpler than three stacked ones |
| Void a charge and add a missed game fee on the admin account page | Not built yet. That page arrives with the member-management pull request; the two changes follow it |
| The switch in `app/config.js` only | Also a preview: `?preview=sessions` on the app's address turns the screens on in one browser. Without it nobody could set the fees or try the screens before members see them |

## 10. Phase 2: league and cup games

The same sign-up, check-in and finish screens apply. The released rules add conditions for these
games: the player is verified, is approved on that competition's season roster, and the account
has the player role. Three admin screens are needed first: competitions, season rosters and
fixtures.

Two answers from the owner decide how it looks:

1. Is sign-up for a league game first come, first served up to the squad size, or do players say
   they are available and a coach picks?
2. Are league games charged per game, or covered by season dues?

## 11. Not included

- Email, push or chat messages. A player who moves in from the waitlist sees it in the app only.
- Fees for no-shows and late cancellations. They are recorded, so a fee can be added later.
- Billing guests who have no account.
- A different fee for goalkeepers.
- Choosing a line-up or a shirt number for one game.
- A member's own attendance history page.
- Sessions that repeat by themselves. "Copy to a new date" covers the weekly case.
- A screen for giving out captain grants.
- Closing a quarter, and payment reports.

## 12. Tests

| Test | Where it runs | What it covers |
|---|---|---|
| `supabase/tests/0006_sessions_smoke.sql` | CI, real Postgres | Each rule above as a member, another member, a parent, a captain, an organiser, an admin and signed out |
| `supabase/tests/0006_sessions_isolation_smoke.sql` | CI, real Postgres | The writing functions refuse a transaction that is not READ COMMITTED |
| `scripts/run_db_tests.py race` | CI, real Postgres, many connections | Twenty sign-ups at the same moment for one free place seat exactly one. Five finishes of one session at the same moment charge once |
| `scripts/run_db_tests.py contract` | CI, real Postgres and Node | Every call a screen makes is made against the database, signed out, as a member, as a parent and as an admin. Each real answer is handed to the app's own code, which must accept it and read it correctly, and each call must use the parameter names the database function has. It joins the two halves: the SQL checks never run the screens' code, and the screens' tests use invented answers |
| `scripts/check_sql.py` | CI and locally | 0006 contains only what is described here: the functions, their security mode, search path and grants, and one policy |
| `tests/test_session_artifacts.py` | CI and locally | Migrations 0001–0005 are byte-for-byte unchanged, and each of twelve wrong edits to 0006 is caught |
| Logic and service tests in `app/tests/` | CI and locally | What the screens send and how they read each answer and refusal |
| Browser tests in `app/tests/` | CI, headless Chrome | Every screen, with invented in-memory services |
| By hand, once | The owner, with three accounts | Sign up, waitlist, cancel, check in, finish, and read the charge |

## 13. Rollout

1. Apply migration 0005 and merge the pickup pull request, as that pull request describes.
2. Merge this work. It changes nothing a member can see.
3. Apply migration 0006 to the scratch project, run its two check scripts, then apply it to
   production. Guide: [supabase/0006-sessions.md](../../supabase/0006-sessions.md).
4. Open the app with `?preview=sessions` added to its address, sign in as an admin, and set the
   two fees on the Fees page.
5. Do the pass by hand with three accounts, each with the preview on. Give the test session a
   fee of 0 on the form unless a real charge is wanted: no screen voids a charge yet.
6. Set `SESSIONS_ENABLED` to `true` in `app/config.js`.

Members can use any of this only once the app is hosted at its production address
(`DESIGN.md` section 2). Until then sign-in works only from the local preview addresses listed in
`app/sign-in.md`.

The switch and the preview link only show or hide screens. They are not access control: once
0006 is applied, the database answers these functions for any account that calls them, within
the rules in section 3.
