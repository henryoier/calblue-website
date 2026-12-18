# Session sign-up, attendance and fees: as built

**Status:** built and tested in CI, switched off. Migration 0006 is applied to no hosted project
yet. Nothing here is visible to a member until the switch in `app/config.js` is turned on.

All wording on the screens is new copy and is waiting for the owner's review.
Names, times and amounts in the examples are placeholders.

## 1. What the club does today, and what this replaces

| Today | Tool | In the app |
|---|---|---|
| Tuesday training | A shared sign-up list in the group chat | A training session: one numbered list |
| Thursday pickup | A mini program: four or more teams of 11, first come first in, a wait queue, the organiser moves people | A pickup session with teams |
| Weekend games | A sign-up list in the group chat | A game: the fixture's details and one numbered list |

The three use one format. A **session** is a training session, a pickup or a game. It has a time,
a place, a kit colour, notes and a sign-up list. A session may have **teams**.

What the app adds is the record: who signed up, who came, and from that the fee for each player.

## 2. How a session runs

1. An admin (or a team's organiser) creates a session as a draft. A draft is visible to nobody
   else and takes no sign-ups. The admin publishes it when sign-up should start. The "Drafts from
   the schedule" page suggests the drafts to create: the weekly training and pickup, and the
   league games on the club's site.
2. People put themselves on the list:
   - **with an account:** they sign in once and stay signed in. One tap signs them up as themselves.
   - **without an account:** they type their name. The phone remembers it, so next time it is
     one tap too, and only that phone and the admins can take the name off again.
3. In a session with teams, a person joins a team that has room. When every team is full they
   join the waitlist. When someone leaves, the longest waiter gets that place.
4. An admin can add anyone by name, take a name off, and move a player to another team or from
   the waitlist into a team.
5. The club does not take roll: the list is the attendance. It is locked at kick-off. After
   that nobody can be taken off it, and everyone on it counts as having played. An admin can
   still add someone who played without signing up.
6. After kick-off they press **Finish session**, see who played, and confirm. The database makes
   that final and locks the session. When a fee is set, it also writes one charge for each
   player who played.

## 3. States

| A session is | Meaning |
|---|---|
| Draft | Only its organisers see it. No sign-ups |
| Open (`published`) | People can sign up |
| Sign-up closed (`reg_closed`) | The organiser closed sign-up. People can still cancel |
| Played (`completed`) | Attendance can no longer be marked. Charges are not written yet |
| Finished (`locked`) | Attendance is final. Charges are written if the session has a fee. Nothing changes again |
| Cancelled | Kept with its sign-ups and the reason. Never charged |

A sign-up is **signed up**, **waiting** (with a position) or **cancelled**. Attendance is kept
apart from it: **not marked**, **present**, **absent** or **excused**. Once the session has
started, not marked counts as having played (rule 8).

## 4. Rules

The database enforces these rules. See `supabase/tests/0006_sessions_smoke.sql` for the original
rules and `supabase/tests/0027_session_leave_smoke.sql` for personal withdrawals.

1. A session never holds more players than it has places, and a team never more than its limit,
   unless an admin decides so (rule 6). When several people go for the last place at the same
   moment, one gets it and the others join the waitlist.
2. With teams, the session's limit is the sum of the team limits.
3. When a player with a place leaves, the person who has waited longest moves in, into the team
   that was left. The same happens when an organiser adds places.
4. Accounts sign up players they manage. A name added without an account may join an outside
   team; the original device proves ownership.
5. Sign-up opens at the session's opening time, if one is set, and closes at the closing time, or
   at kick-off when none is set. Leaving works until kick-off. Giving up a place after the
   deadline is recorded as late. A personal withdrawal, even from the waitlist, requires a reason
   (1–120 characters after trimming). Rejoining either list clears it. Cancelling the event or
   removing somebody else as an admin does not create a personal leave.
6. Admins add players, remove other people's registrations and move players between teams. The session's captains can move
   players. Adding or moving someone into a full team or a full session is the organiser's
   decision: that limit goes up by one, and nobody who has a place loses it. The place a moved
   player left goes to the longest waiter.
7. Nobody is ticked off at the field: no screen marks attendance. The database can still record
   an absence or an excuse (`mark_session_attendance`, for admins and the session's captains),
   and the screens show and count one that exists.
8. The list is the attendance. Once a session has started, everyone signed up played. A session
   can be finished only after kick-off. Finishing records everyone on the list as present, and
   when the session has a fee it writes one charge for each of them.
9. The fee is the one in force on the session's date. It is copied into the charge, so a later
   fee change never alters a charge already written.
10. Finishing a session twice changes nothing. A cancelled session never produces a charge.
11. A charge goes to the player's account. A name added without an account has no account: its
    fee is recorded under the name, reaches nobody's bill, and is collected in person.
12. Anyone opening the session sees who is coming, waiting or on personal leave. Only players
    on those lists (including through a guardian or matching guest device) and that session's
    staff see leave reasons and times. Only owners and staff see player IDs and previous team
    labels on leave entries. See the [0027 contract](../../supabase/0027-session-leave.md).
    The check-in roster is for admins and captains.

## 5. Who can do what

| | Anyone, signed in or not | Captain of the session | Admin |
|---|---|---|---|
| See sessions, the names on each list, places taken and the fee | Yes | Yes | Yes |
| Sign up and cancel: with an account, or by name | Yes | Yes | Yes |
| Move a player to another team, or from the waitlist into a team | No | Yes | Yes |
| Mark attendance and finish the session | No | Yes | Yes |
| Add anyone by name, take a name off | No | No | Yes |
| Create and publish sessions | No | No | Yes |
| Set fees, read the attendance report, make other admins | No | No | Yes |

A captain of the session is an account with a captain grant for that session or its team. No
screen hands out grants yet, so at first admins run every session. Team organisers (the grant
migration 0005 uses) also create and publish sessions for their team.

**Admins.** The Admins page lists the admins and lets an admin make any signed-up account an
admin, or remove the role from another admin. Nobody changes their own admin role there. The
first admin is set once in the database by the owner.

## 6. Fees

The club works its money out at the end of each quarter, from the attendance report: the number
of times each player took part, times a price per session that is decided then (owner, Dec 1).
Until then no fee needs to be set. Sessions run and are finished without one, no charge is
written, and no member page mentions a fee.

The fee list remains for a session that should write a charge when it is finished. The database
decides the fee for a session in this order and uses the first it finds:

1. A fee set on that one session by an admin (the fee override on the Manage sessions form).
2. The fee list for that type of session, as in force on the session's date. The Fees page adds
   entries to this list for training, pickup and games. Earlier entries are kept.
3. Otherwise $0.00, and no charge is written.

No-shows and late cancellations are recorded and not charged.

## 7. Screens

| Address | Who | What |
|---|---|---|
| `#/sessions` (and `#/games`) | Everyone | Sessions that have not started: the open ones, and a cancelled one somebody is still signed up for, marked as cancelled |
| `#/sessions/<id>` | Everyone | One session: details, the list of names, sign-up with an account or by name, teams |
| `#/sessions/run` | Admins and captains | Sessions past kick-off that are waiting to be finished |
| `#/sessions/<id>/check-in` | Admins and captains | The roster: move players, add and remove names (admins; removing only before kick-off), see who played, finish |
| `#/manage/pickup` | Admins and team organisers | "Manage sessions": create training, pickup or a game, with or without teams; publish, close, cancel, copy to a new date |
| `#/manage/drafts` | Admins and team organisers | "Drafts from the schedule": the sessions of the next eight days and the coming league games that do not exist yet, created as drafts with one button |
| `#/admin/fees` | Admins | The fee for each type, and a form to change it from a date |
| `#/admin/attendance` | Admins | Attendance between two dates, by player and by session, with CSV downloads |
| `#/admin/admins` | Admins | Who is an admin; make another account an admin |

The screens ask the database and show its answer. They decide nothing about access.

## 8. Database

Migration 0006, described in [supabase/0006-sessions.md](../../supabase/0006-sessions.md).

- **Two small tables that no client can reach.** `session_teams` holds a session's teams.
  `session_guests` links a name added without an account to a hash of the secret of the phone
  that added it. Both have row level security and no policy: only the functions read and write
  them. `game_registrations` gets one column, the team of a sign-up, which only the functions
  may set.
- **A game is stored as type `friendly`.** The released rules for league and cup fixtures
  (verified players on a season roster) are untouched and are not used for these lists.
- **Sign-up is one function** (two, counting the by-name one): "take a place, or join the
  waitlist if full" happens in one step under the session's lock, after moving any waiting
  player into a free place, so a newcomer cannot jump the queue.
- **Finishing is a handshake.** The screen shows the preview, then sends back the number of
  charges and the total it showed. If attendance changed in between, nothing is written. After
  writing, the function compares what was written with what was shown and undoes everything if
  they differ.
- **Locks.** Every function that writes takes the billing lock, then the session's lock, in that
  order, as the released functions do.
- **Names without an account are bounded:** ten per phone, 300 in ten minutes overall, 200 on one
  session. Past that the answer is "ask an organiser to add you".

## 9. Choices made, open to change

| # | Choice | The alternative |
|---|---|---|
| 1 | Signing up by name needs no account and no code. Whoever has the phone that added a name can take it off; nobody else but an admin can | Require an account for every sign-up |
| 2 | The list of names is open to anyone who opens the session | Names for signed-in people only |
| 3 | A player picks their own team; admins and captains can move them | Only organisers place players |
| 4 | No-shows and late cancellations are recorded, not charged | Charge a fee |
| 5 | Admins run check-in and finishing at first | Build a screen that hands out captain grants |
| 6 | Games are plain lists open to anyone | Limit league games to the season roster |
| 7 | No messages are sent | Wait for notifications |
| 8 | All wording on the screens | The owner's edits |
| 9 | The club does not take roll: the list is the attendance, locked at kick-off; everyone on it played (owner, Dec 1) | Count only the players an organiser marked present |
| 10 | Money is worked out at the end of a quarter from the attendance report, with a price per session decided then (owner, Dec 1) | Set a fee before each session and write a charge when it is finished |
| 11 | A cancelled session that somebody is signed up for stays on the list until its kick-off | It leaves the list at once |

No fee is set for now: the price per session is decided at the end of the quarter.

## 10. History: what changed after the first build

The first build (reviewed as a design on Nov 30) required an account for every sign-up, had one
list per session with one limit, showed names to verified members only and left games for
later. The owner then described how the club runs sign-ups today, and the build changed to match
it: names without an account, teams inside a session, games as plain lists, open name lists,
organisers moving and adding players, and an Admins page.

On Dec 1, after the screens had been used end to end in a browser, the owner chose attendance
first: the app keeps who took part, and attendance and the money owed follow from that. The
first build counted only players an organiser had marked present and recorded everyone else as
absent when the session was finished. Now the list is the attendance (rule 8), a session with
no fee is finished without a word about charges, and the report counts the same way. The same
evening the owner added that the club does not take roll and that the list is locked at
kick-off: the buttons that marked a player present, absent or excused were removed.

Smaller differences from that design: the row "a quarter is closed before a session in it is
finished" cannot happen, because the released database refuses to close a quarter with an
unfinished session; and a preview (`?preview=sessions` on the app's address) turns the screens on in one browser so
they can be tried before the switch is flipped.

## 11. Not built yet

- Creating drafts with nobody pressing a button. The drafts page suggests them and an organiser
  creates them; a job that creates them on its own would run in the database and is not built.
- Sign-in with a typed code, for browsers inside chat apps where an email link opens elsewhere.
- Voiding a charge and adding a missed game fee from a screen. They follow the member-management
  pull request, which has the account page.
- Email, push or chat messages. A player who moves in from the waitlist sees it in the app only.
- Fees for no-shows and late cancellations. They are recorded, so a fee can be added later.
- Turning a name added without an account into an account, with its history.
- A screen for giving out captain grants.
- Amounts in the attendance report: a price per session for the quarter, typed in at its end,
  times each player's count.
- Closing a quarter, and payment reports.

## 12. Tests

| Test | Where it runs | What it covers |
|---|---|---|
| `supabase/tests/0006_sessions_smoke.sql` | CI, real Postgres | Each rule above: signed out, with an account, from a phone with names, as a captain, an organiser and an admin |
| `supabase/tests/0006_sessions_isolation_smoke.sql` | CI, real Postgres | The writing functions refuse a transaction that is not READ COMMITTED |
| `scripts/run_db_tests.py race` | CI, real Postgres, many connections | Twenty sign-ups at the same moment for one free place seat exactly one. Five finishes of one session at the same moment charge once |
| `scripts/run_db_tests.py contract` | CI, real Postgres and Node | Every call a screen makes is made against the database. Each real answer is handed to the app's own code, which must accept it and read it correctly, and each call must use the parameter names the database function has |
| `scripts/check_sql.py` | CI and locally | 0006 contains only what is described here: its functions with their security mode, search path and grants, two private tables, one column, two triggers and one policy |
| `tests/test_session_artifacts.py` | CI and locally | Migrations 0001–0005 are byte-for-byte unchanged, and each of nineteen wrong edits to 0006 is caught |
| Logic and service tests in `app/tests/` | CI and locally | What the screens send and how they read each answer and refusal |
| Browser tests in `app/tests/` | CI, headless Chrome | Every screen, with invented in-memory services |
| By hand, once | The owner, with three phones | Sign up with an account and by name, join a team, fill it, wait, cancel, move, check in, finish, and read the charge |

## 13. Rollout

1. Apply migration 0005 and merge the pickup pull request, as that pull request describes.
2. Merge this work. It changes nothing a member can see.
3. Apply migration 0006 to the scratch project, run its two check scripts, then apply it to
   production. Guide: [supabase/0006-sessions.md](../../supabase/0006-sessions.md).
4. Open the app with `?preview=sessions` added to its address, sign in as an admin, make the
   other organisers admins. Setting fees is optional (section 6).
5. Do the pass by hand, each phone with the preview on. Leave the fees unset unless a real
   charge is wanted: no screen voids a charge yet.
6. Set `SESSIONS_ENABLED` to `true` in `app/config.js`.

Anyone can use any of this only once the app is hosted at its production address (`DESIGN.md`
section 2). Until then sign-in works only from the local preview addresses listed in
`app/sign-in.md`. Signing up by name needs no sign-in, but it needs the app to be reachable.

The switch and the preview link only show or hide screens. They are not access control: once
0006 is applied, the database answers these functions for anyone who calls them, within the
rules in section 4.
