# Session sign-up, check-in and fees

Screens for pickup and training sessions, on top of migration 0006. The rules and the reasons
are in [docs/design/sessions.md](../docs/design/sessions.md); the database functions and how to
apply them are in [supabase/0006-sessions.md](../supabase/0006-sessions.md).

**Switched off.** `SESSIONS_ENABLED` in `config.js` is `false`, so none of these screens or their
navigation entries exist for a member. Every word on them is new copy that the owner has not
reviewed.

## Screens

| Address | For | File |
|---|---|---|
| `#/sessions`, `#/games` | Everyone | `views/sessions.js` |
| `#/sessions/<id>` | Everyone | `views/sessions.js` |
| `#/sessions/run` | Admins and captains | `views/session-run.js` |
| `#/sessions/<id>/check-in` | Admins and captains | `views/session-run.js` |
| `#/admin/fees` | Admins | `views/session-admin.js` |
| `#/admin/attendance` | Admins | `views/session-admin.js` |
| `#/manage/pickup` | Admins and team organisers | `views/pickup.js`, with training and "Copy to a new date" added |

`js/sessions.js` talks to the session functions, `js/fees.js` to the fee list, and
`js/preview.js` holds the preview link. Each checks every field of every answer and refuses an
answer that is not exactly as expected, so a screen never shows half-understood data.

Admins get **Run sessions**, **Attendance** and **Fees** in the navigation. A captain is not a
role on the account but a grant in the database, so captains reach the same check-in from a
"waiting to be finished" note on the session list and from a link on the session's page.

## The switch and the preview link

- `SESSIONS_ENABLED = true` in `config.js` turns the screens on for everyone.
- `?preview=sessions` on the app's address (for example
  `http://localhost:8080/app/?preview=sessions`) turns them on in one browser while the switch is
  off. A banner says so and has a button to turn it off; `?preview=off` does the same. The choice
  is kept in that browser's storage so it survives the sign-in email link.

Neither is access control. They show or hide screens. What an account may read or do is decided
by the database, whether or not a screen for it is shown.

With the switch off and no preview, the app behaves exactly as before this work: the Games
placeholder, and "Manage pickup" with pickup games only.

## What the screens rely on

- Sign-up, cancel, check-in, walk-ins, finishing, the to-finish list, the report and the
  management list call the functions of migration 0006.
- The Fees page reads and adds rows of `fee_schedules` directly. The released rules let anyone
  read the fee list and only admins add to it.
- At check-in, finding a member by name and recording a guest read and add rows of `players`
  directly. The released rules let only admins do either for other people.
  `supabase/tests/0006_sessions_smoke.sql` pins both, for an admin and for a member.

## Behaviour worth knowing

- **One tap, one answer.** A sign-up that lands on the waitlist says so with the position. A
  repeat tap returns the same sign-up.
- **Unclear answers are not retried blindly.** When a change may or may not have reached the
  database, the screen says it could not confirm and reads the current state again.
- **Finishing shows before it writes.** "Finish session" shows who will be charged and how much.
  "Finalise and write charges" sends that count and total back. If attendance changed in between,
  nothing is written and the new preview is shown.
- **Guests.** "Add guest" records a player with a name only and adds them to the session. Their
  fee is recorded under their name and reaches nobody's bill.
- **Copy to a new date** opens a new draft with the same details and every time moved one week
  later. Nothing is saved until the form is saved, and the copy is never an edit of the original.
- **Times** are shown in the session's own timezone, not the browser's.
- **CSV downloads** put a `'` before a cell that starts with `=`, `+`, `-` or `@`, so a
  spreadsheet does not run a player's name as a formula.

## Tests

```bash
python3 scripts/run_js_tests.py          # logic: sessions, fees, preview and the rest
python3 scripts/run_async_js_tests.py    # services against exact doubles of the database calls
python3 scripts/run_browser_tests.py     # every screen in headless Chrome
```

The browser suites are `tests/sessions*.test.js`, `tests/session-run.test.js`,
`tests/session-admin.test.js`, `tests/pickup.sessions.test.js`, `tests/fees.suites.test.js` and
`tests/preview.suites.test.js`. They use invented in-memory services: no Auth, database or
network call is made. The database side is tested separately against a real Postgres in CI.

One CI check joins the two sides: `python3 scripts/run_db_tests.py contract` asks the real
database everything a screen asks and passes each answer through `js/sessions.js`, `js/fees.js`
and `js/pickup.js`. It also compares the parameter names each call sends with the names the
database function has. If a function and the code that calls it ever drift apart, that check
fails instead of a member seeing "Sessions could not be loaded".

Not covered by any automated test: real Auth sessions, the Supabase client library on the wire,
and the screens on real phones. That is what the pass by hand is for.
