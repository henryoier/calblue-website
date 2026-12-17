# Session sign-up, teams, check-in and fees

Screens for training sessions, pickups and games, on top of migration 0006. The rules and the
reasons are in [docs/design/sessions.md](../docs/design/sessions.md); the database functions and
how to apply them are in [supabase/0006-sessions.md](../supabase/0006-sessions.md).

**Switched on** for everyone since December 3, 2026: `SESSIONS_ENABLED` in `config.js` is `true`.
The owner switched them on to start the try-out; the pass by hand that
[the guide](../supabase/0006-sessions.md) asks for before the switch was not made, and the
try-out is that pass. The wording was written without the owner's review and is being read in
the try-out.

## Screens

| Address | For | File |
|---|---|---|
| `#/sessions`, `#/games` | Everyone | `views/sessions.js` |
| `#/sessions/<id>` | Everyone | `views/sessions.js` |
| `#/sessions/run` | Admins and captains | `views/session-run.js` |
| `#/sessions/<id>/check-in` | Admins and captains | `views/session-run.js` |
| `#/manage/pickup` | Admins and team organisers | `views/pickup.js`: every type of session, teams, "Copy to a new date" |
| `#/manage/drafts` | Admins and team organisers | `views/session-drafts.js`: suggested sessions, created as drafts |
| `#/admin/fees` | Admins | `views/session-admin.js` |
| `#/admin/attendance` | Admins | `views/session-admin.js` |
| `#/admin/admins` | Admins | `views/admins.js` |
| `#/manage` | Admins and team organisers | `views/pickup.js`: the same page as `#/manage/pickup`; it is what the menu's Manage entry opens |

## The top of every page, and the menu

The owner's request of 2026-12-08: the pages showed too much, and what people come for (signing
up, running sessions, the season's attendance) was not in front. On a phone the signed-in top of
every page was 320 to 420 pixels: a two-row header, the menu, and a note with a button about
refreshing access. It is now two short rows, about 100 pixels:

- **One row** with the club's name, **Main site**, the language switch, and for a visitor
  **Sign in** (`renderLayout` in `js/layout.js`). The switch is put into `.app-header-lang`, the
  element `app/index.html` names in `data-lang-switch-in`.
- **Main site**, with the club's crest, leads to the public site's home page in the same tab
  (the owner's ask of 2026-12-14: the app's only way to the main site was the footer's "Public
  site"). The site opens in the language the app was read in, and its **Sign in** leads back.
  The club's name still leads to the app's first page. Where the row has no room for the words
  "Main site" (a visitor's phone in English, with Sign in beside it) the crest alone is left:
  the link is one line high and what does not fit on it is cut off (`.app-site-link` in
  `css/app.css`), so no width is written down for any language or font.
- **The menu**, for an account. A visitor has one page, the list, so no menu is drawn.
- **The account is at the foot of the page:** who is signed in, **Sign out**, and **Refresh my
  access** with what it answers. Refreshing access is for someone an admin has just given a role;
  the role is in the account's token, which is otherwise renewed within the hour. A page the
  account may not open ("You do not have access") says where the button is.

**The app opens on the list of sessions.** With the session screens on there is no Home page:
`#/` draws the list, as `#/sessions` does, and the club's name leads there. The Home page
(`views/home.js`) exists only while the screens are off.

With the session screens on, the menu is short: **Sessions** for everyone, **My identity** for a
signed-in account, and **Manage** for an admin. The owner asked for the short menu on 2026-12-03:
an admin's menu had twelve entries, one for each screen.

**Manage opens on the sessions themselves** (`views/pickup.js`, at `#/manage` and at its older
address `#/manage/pickup`): creating and publishing sessions is what is done there most. Until
2026-12-08 the entry opened a page of six links, one tap and one screen of reading before anything
could be done. For an admin the page has, under its heading, links to the three other admin
pages: **Attendance**, **Fees** and **Admins**; the menu's Manage entry leads back from them. A
team's organiser who is not an admin opens the page by its address and has no such links; their
grants live in the database, and each screen still refuses whoever has no right to it.

Not linked from anywhere in this first version, though their addresses still answer: the sessions
to finish (`#/sessions/run`), Verify players (`#/admin/verify`), and the Payments, Audit log and
Clubs & teams pages, which hold no screen yet.

The menu marks the entry the open page belongs to (`navSection` in `js/layout.js`): the first
page and a session's page belong to Sessions, and everything opened from Manage belongs to Manage.

With the session screens off, the menu is as it was before them: one entry for each screen.

| Module | What it talks to |
|---|---|
| `js/sessions.js` | The session functions of 0006 |
| `js/device.js` | This browser's storage: the secret for names added without an account |
| `js/pickup.js` | The management functions of 0005 and 0006 |
| `js/drafts.js` | Nothing: works out which sessions to suggest. Reads the public site's schedule files |
| `js/fees.js` | The fee list |
| `js/admins.js` | Account rows, for the Admins page |
| `js/preview.js` | The preview link |
| `js/notice.js` | Nothing: the status line and error box every session screen shares |
| `views/typed-search.js` | Nothing: runs a search field's search a moment after the last key |

Each module checks every field of every answer and refuses an answer that is not exactly as
expected, so a screen never shows half-understood data.

## Searching while typing

The app has three search fields: "Find an account by name or email" on Admins, "Find a player by
name" on a session's roster, and "Search by name" on Verify players. Each searches while the
person types, with no button to press. The owner asked for this on 2026-12-04: the first admin
typed a name and waited for an answer that only the Search button gave.

- The search is sent 300 ms after the last key (`TYPED_SEARCH_MS` in `views/typed-search.js`):
  one request for a burst of keys.
- The field is left alone. It is not switched off while its search runs, the page around it is
  not drawn again, and nothing takes the keyboard: on a phone, any of these would close the
  keyboard in the middle of a name. Only the results change. No message bar comes up; a screen
  reader hears the results, whose place on the page is a polite live region.
- A newer search takes the place of an older one: the older request is given up, and an answer
  that arrives late is dropped.
- Admins and the roster search from two characters on, or from one when it is a Chinese,
  Japanese or Korean character: a family name is often a single one. With fewer, nothing is
  asked, nothing is complained about, and the results for an earlier text go. Verify players has
  no minimum; an emptied field shows the pending queue again.
- Admins and the roster look in the name on the sign-up lists and in the player's Chinese name
  (migration 0010), and show the Chinese name beside the name. Admins also looks in the account's
  own name and in its email. Verify players looks in the name and the legal name: its search is
  a database function (`list_player_verifications`), so looking in the Chinese name there takes
  a migration.
- Text an input method is still composing is searched for too. A phone's keyboard composes every
  word, so waiting for the composition to end would mean waiting for a space. For a name typed as
  pinyin this searches for the letters first and for the characters once they are chosen.
- Enter and the Search button are still there and search at once, as they did.
- On the roster the search field now keeps the name its results are for when the page is drawn
  again. Adding a player from the results empties it.

## Presets

An admin types the same details every week. On Manage sessions, "Save as a preset" on a session
keeps its details under a name: the type, organising team, place, clock times, limit, kit, notes
and the teams with their names and limits. A preset holds no date and no fee. "New draft from
this preset" opens the ordinary form filled in, with the kick-off on the first day from today
that has the preset's weekday and whose kick-off is still to come; the admin checks the date and
saves the draft like any other. A name in use is replaced only after a second, explicit press.

Presets need migration 0008 ([the guide](../supabase/0008-session-presets.md)) and are shown to
an admin when `SESSION_PRESETS_ENABLED` in `config.js` is `true` (it is, since December 3, 2026),
or in the sessions preview.
The code is `js/presets.js` (the service and the draft) and `views/presets.js` (the block).

**A preset is changed where it stands** (the owner's ask of 2026-12-14; migration 0026,
[the guide](../supabase/0026-preset-edit.md)). Before, changing one thing in a preset took a draft
from it, a save, and "Save as a preset" again under the same name. Now each preset has **Edit
preset**:

- It opens the ordinary form of Manage sessions, filled as a draft from the preset is, with the
  **preset's name** as its first field and **Save preset** as its button.
- The form works with dates, and a preset keeps the weekday and the clock times. So the form
  shows the preset's next day, and says so: a date on another weekday moves the preset to that
  weekday.
- What a preset does not keep is not asked for: a fee and an opponent.
- Saving makes no session and no draft. Sessions and drafts made from the preset earlier stay
  as they are.
- The database changes the preset only as the admin last saw it (its `updated_at`), as it does
  for a session. When another admin changed or deleted it meanwhile, nothing is overwritten:
  the form closes, the presets are read again, and the block says what happened. A name another
  preset has is refused under the name field, and the form stays open.

The code: `pickupPresetDetails` in `js/pickup.js` (a session's details as a preset takes them),
`update` in `js/presets.js`, the button and `refresh` in `views/presets.js`, and `submitPreset`
in `views/pickup.js`. An app that is ahead of migration 0026 shows the button, and saving then
says that the change could not be confirmed: apply the migration first.

On Manage sessions the presets are **one line until they are opened**: "Presets" and how many
there are (`details[data-presets-fold]` in `views/presets.js`). The block opens by itself when it
has something to ask or to say: a name for a new preset, the question before deleting, the result
of a change, a list that could not be loaded. Opened or closed by the admin, it stays so while
the page is on show. Before 2026-12-08 the card stood open, half a screen tall, between "Create a
session" and the sessions.

## The list and a session's page: what people come for is first

- **Sessions** groups cards by month and year. The tile, weekday and 24-hour clock use the
  session's time zone, not the device's or UTC. The first line shows time, type and, for a
  visitor, whether signing up needs an account. Venue and any fee sit under the title.
- **Places** are for the whole session. A separate outside-team count adds only the open
  places a guest may take and never exceeds the session's remaining capacity. A guest can
  see “Outside teams: waitlist only” even when CalBlue still has room. No queue is offered
  when waiting is off and the outside teams are full. The title always opens the session.
- **Filter by type** appears only when the loaded page has more than one type. It filters
  those rows in place, without a request or a change to their order. On paginated lists the
  control says it applies only to this page. Refresh and a sign-up keep the filter when
  available; Earlier or Later resets it. Only available directions are drawn. Refresh is
  beside the heading, including after an error.
- **One player** can still sign up or join a session-wide waitlist directly from the list.
  Teams or multiple identities lead to the session page. On the list, cancelling or leaving
  a queue opens a separate confirmation with focus on **Keep my sign-up**. On the session
  page the bar only opens the sheet for a player already on the list; it never cancels.
- **A session's page** is in the order people read it: (1) what it is, then what there is to
  know; (2) how many have signed up; (3) who is coming, with the rule that the list is locked at
  kick-off. The sign-up is not in the page's flow: it is a sheet that the page's one button opens
  (see "One button, and the sign-up as a sheet" below). What an organiser typed (the place, the
  address, the kit) is marked as never translated.
- **What there is to know stands in a few rows** (`[data-session-facts]`, each row a `dl`), each
  with a mark in front of it that the stylesheet draws: ⏰ **When**, with **Be there** and **Ends**
  beside it; 🆚 **Opponent**; 📍 **Where**, with the **Address** under it in small type; 👕 **Kit**,
  with the **Fee** beside it (💵 where there is no kit); 📝 the organiser's notes. A piece is there
  only for what the session has. Each piece is still a name and its value: the name of a row's
  first piece, which the mark says, and of the address are not drawn, and are read by a screen
  reader. Until 2026-12-09 the facts ran together in two lines; the admins asked for a list, and
  from then until 2026-12-15 each stood on a line of its own under its name. The owner then asked
  for a shorter page with everything kept: on a phone the names of who is coming began more than
  a screen down.
- **How many have signed up** (`[data-session-count]`) stands right under those rows: the number
  in large type, the limit ("12 / 16 signed up"), how many places are left while the sign-up is
  open ("4 places left", or "Full"), how many wait, a bar, and with teams each team and how full
  it is. All of that is for the eye; the sentence that says it (`[data-session-places]`, "12 of
  16 places taken") is kept for a screen reader and is not drawn.
- **Signing up is the filled button** (`.app-sessions-primary`); leaving and changing team are
  quiet ones.
- **Adding another person's name** is folded away (`details[data-session-another]`, "Add another
  name") once the phone or the account has a name on the page. For whoever has none, the form is
  the way in and stands open.

## One button, and the sign-up as a sheet

The owner's ask of 2026-12-15, after the WeChat mini program the club's Thursday pickup used: one
sign-up button at the bottom of the screen; which team, which teams can be joined and their
details are chosen in a window that the button opens. Until then the sign-up stood in the page,
between what there is to know and the names, with a button for each team: on a pickup of four
teams the names began more than a screen down.

- **The bar** (`[data-session-bar]`) is fixed to the bottom of the screen, wherever the page is
  scrolled to: **Share**, and the page's one button (`[data-session-sheet-open]`). The button says
  where the viewer stands, or what they can do (`data-session-bar-state`):
  `open` "Sign up", "Join the waitlist", "Sign up Guest One" (the filled button);
  `in` "You're in: Black." with "Change or cancel" under it ("Open to cancel" where the session
  has no teams), or "The list is locked." after kick-off;
  `waiting` "Waiting: number 2"; `none` why nothing can be done ("Sign-up is closed."). The viewer
  is the account's own player, else the one name this phone has added. A phone with several
  names and no account is told how many of them are on the list ("2 of your names are in.").
- **One tap where there is nothing to choose** (`placeBar`): where the sheet would hold one
  button and nothing else (a training or a game for the account's own player, on a list that
  takes no typed names, as the app ships; the waitlist of such a session when it is full), the
  bar's button does it at once and opens nothing, as the button did when it stood in the page.
  With a team to choose, a second person to sign up, a form for a name or a profile to finish,
  the button opens the sheet. Taking a name off a list is always in the sheet.
- **The sheet** (`[data-session-sheet]`, `role="dialog"`) rises from the bottom over a dimmed page.
  It says first which session this is (title, when, where), then holds what the page's Sign-up
  part held: the viewer's lines, the form for a name, the notices, who the list is for. It is
  put away by **Close**, a tap beside it, or Escape; the keyboard goes to its heading when it
  opens and back to the button when it closes. The page behind does not move, and its own parts
  (what there is to know, the count, the names, the bar) are `inert` while the sheet is open.
  The app's top row and footer are outside this page and are not.
- **A change that went through puts the sheet away**: what happened is read on the page (the
  count, the names, the bar's button) and in the message above the bar. **A refusal leaves the
  sheet open** with what is true now, and its message is shown at the top of the screen, where
  the sheet does not reach. The sheet stays open while the page is drawn again.
- **A team is chosen, then confirmed** (`teamChoices` in `views/sessions.js`): a row for each team
  that has a place, with how full it is ("Black 9/11, 2 places left"), and a row for each line to
  wait in ("Full: wait for a place"). A tap on a row signs nobody up. One button under the rows
  (`[data-session-confirm]`) confirms: until a row is chosen it reads "Choose a team first" and
  cannot be pressed; then it reads what the row is ("Join Black", "Wait for Visitors") and
  carries the team. Where there is one row, it is chosen already. The form for a typed name
  chooses its team the same way; Enter in its field before a choice moves to the first row. A
  session without teams has no rows: one tap in the sheet signs up.
- **Share** stands in the bar, and what it opens is a panel over the bar.
- The page says by a class that it has the bar and that the sheet is open
  (`.app-sessions-has-bar`, `.app-sessions-sheet-open`): its end stays clear of the bar, and a
  message is placed clear of the bar or of the sheet. The footer under the page is kept clear of
  the bar with `:has()`, where the browser knows it.

## Manage sessions: cards by date, one first button each

Third step of the owner's request of 2026-12-08. The page listed every session with five or six
buttons under each other, its times as stored ("2026-12-12 19:40 (America/Los_Angeles)"), the
newest created first: six sessions were 5000 pixels on a phone.

- The page is its heading, **Create a session**, the link to the drafts from the schedule, the
  presets, and the sessions. The form for one session opens **above** the list and takes no room
  until it is opened (`[data-pickup-editor]` is hidden while empty). Reload stands after the
  list, with the page buttons.
- **Coming up** first, the soonest at the top; **Past sessions** folded away, the latest first.
  The database still hands over a page of twenty, the newest created first
  (`list_managed_sessions`): the order is made on the page, within that page.
- **A session is a card**: its type and state, its name, and "Sat, Dec 12 · 1:30 PM PST · Fair
  Oaks Park Field 3". Its first button is what is done most in its state: **Review publication**
  for a draft, **Open the list** (the session's own page, with who is coming and Share) for one
  members can see. Then **Edit details**. Close registration, Cancel game, Copy to a new date and
  Save as a preset are under **More** (`details[data-pickup-more]`).
- Without the session screens (`sessions: false`) the page is the pickup page it was.

## Deleting a cancelled session

A cancelled session stayed on Manage sessions for ever. Since December 10, 2026 (the owner's ask,
while trying the app out) its card has **Delete game**, the last button under More
(`pickupSessionRowTemplate` in `views/pickup.js`). Only a cancelled session has it: to delete a
draft or a published session, cancel it first. Cancelling asks for a reason and is the step that
tells people the session is off; deleting is the clean-up after it.

The button opens the same confirmation step the three state changes use. It says what deleting
does: nobody sees the game any more, and the game and its sign-up list are kept as archived. No
reason is asked for. Confirming calls `remove()` of `js/pickup.js`, which sends the session's id
and the version the list showed to `delete_cancelled_session` and counts the deletion as done
only when the database answers with that id. The list is then read again.

**A deleted session is archived, not removed** (the owner's word, the day the button went live;
[migration 0017](../supabase/0017-archived-sessions.md)). The database marks the session and
keeps it with its sign-ups and its teams. No list and no page shows an archived session to
anyone, organisers and admins included: it is off the list of sessions and off Manage sessions,
and its page says "This session is not available. It may have been removed." There is no list
of archived sessions and no button that brings one back; the database's owner can.
[Migration 0016](../supabase/0016-delete-cancelled.md), live for a few hours, removed the
session and its list for good.

Whoever may cancel a session may delete it. The database refuses a session that is not
cancelled, one that changed since the list was read, one that has a charge, and one that is
deleted already.

## My identity: the short page

With the session screens on, My identity (`views/identity.js`, option `simple`) is the short page
of the first version (the owner's request of 2026-12-08):

- The page starts with its heading. The card of three paragraphs about identities, verification
  and the public roster is gone.
- The person's own identity is its picture and its names, with the league block under it. The
  verification state, the positions, the number and the public-roster state are not shown.
- **Children you manage** is shown only to an account that has a child's identity (the first
  version treats everyone who signs up as an adult; the owner, 2026-12-01).
- The form starts with the name, the Chinese name, the picture, the WeChat ID and the phone
  number. The legal name, the date of birth, the positions, the number, the jersey size, the
  emergency contact, the medical notes and the public-roster choice are under **More details**,
  with the sentence about who can see them. A problem in a folded field opens the part.
- The empty "Private details" panel takes no room until an identity is opened.
- "Reload identities" is on show only when the list could not be read, after everything else.

Nothing is removed and nothing about saving changed: the fields are all in the form, folded or
not. Without the session screens the page is the long one, as it was.

## Sessions are not finished one by one (first version)

`SESSION_FINISH_ENABLED` in `app/config.js` is **false**. Finishing a session made its attendance
final and wrote a charge for each player who played; it was done session by session, on the
session's roster, and a page listed the sessions still to finish. The club decided on 2026-12-01
to count attendance by the quarter and to settle money then, at a price for one session, and the
owner's request of 2026-12-08 asks for a first version without what it does not use. So, while
the switch is off:

- A session's roster (`#/sessions/<id>/check-in`) has **no Finish section**, reads no preview of
  charges, and links back to Manage sessions.
- `#/sessions/run`, the page of sessions to finish, answers "Page not found".
- **The list of sessions does not say how many sessions wait to be finished**, and does not ask
  the database (`finishing` in `sessionsView`, `views/sessions.js`). Until 2026-12-14 it did:
  an admin or a captain read "1 session is waiting to be finished" above the list from the
  first kick-off on, for good, since no session is finished any more, and the line led to the
  page above, which is not there. (The owner's report of that day.)
- **Attendance** does not speak of finishing: a session that has kicked off has been played
  (`sessionReportState(session, false)` is "Played" or "Not started").
- Nothing else changes. The list is still locked at kick-off, and everyone on it still counts as
  having played: that is the database's rule, with or without finishing
  (`attendance_report`). No charge is written by anything.

Nothing is removed. `finish_session`, `finish_session_preview` and `sessions_to_finish` stay in
the database, the screens stay in `views/session-run.js`, and their tests run with the switch on.
Setting the switch to true brings all of it back.

## A session's roster: one line for each player

On the roster a player was a card of three paragraphs: the name, the team, and a button "Take
<name> off the list": about 175 pixels each on a phone, so a pickup with four teams of eleven was
more than 7000 pixels. A player is now **one line**: the name and, in a session with teams, the
team. Tapping the line opens what can be done with the player under it
(`details[data-checkin-manage]`): another team, and before kick-off **Take off**, whose name for a
screen reader is still "Take <name> off the list". A player nothing can be done with is the line
alone. The page starts with its heading and the names; the rule about the list and Reload come
after them.

## The session form: five fields first

The form to create or change a session was sixteen fields in a row. With the session screens on
it starts with what every session needs: the type, the name, the place, when to be there, the
kick-off and the limit; then the teams. The others (the organising team, a saved venue, the time
zone, the end, when sign-up opens and closes, the kit, a fee of its own, the notes) are under
**More options** (`details[data-pickup-options]` in `views/pickup.js`). A game's kit is not: see
"A game's kit colour" below.

When to be there joined the first fields on 2026-12-10, at the owner's request: a session needs no
end, and what players need is when to be there and when it starts. Both stay optional. The end is
under More options; a session without one has no "Ends" line on its page.

- The part starts **open** for a session that has any of what it holds (`pickupHasOptions`), so
  that what is set is seen; for a new draft it starts closed. A copy and a draft from a preset
  start as the session they come from.
- A problem in a folded field opens the part before the keyboard is put in the field.
- Nothing about saving changed: the same fields are sent, whether they were looked at or not.

## A game's kit colour

On 2026-12-12 a league game was on the site without its kit colour, and players asked in the group
chat what to wear. The game had been made from "Drafts from the schedule" (the schedule files have
no kit), the form kept "Kit color" under More options, and the page of a session without a kit
had no line about it. Since then, for a **game** (`game_type` `friendly`):

- **The form** asks for the kit colour with the first fields, after the limit (`pickupPlaceKit` in
  `views/pickup.js`). The type chosen for a new draft decides where the field stands; what was
  typed moves with it. For a pickup and a training it stays under More options.
- **Review publication** shows the kit colour of any session that has one. A game without one gets
  a field for it in that step: every game passes there, whichever way its draft was made (the
  form, a copy, a preset, the schedule). What is typed is saved first, through the same function as
  the form (`pickupDetailsOf` in `js/pickup.js`: every other detail is sent as it is), and the game
  is then published as it was saved. Left empty, the game is published as before. A kit that is
  refused publishes nothing.
- **A game's page** says **Kit: To be confirmed** while the game is still to come and has no kit
  (`facts()` in `views/sessions.js`). A pickup or a training without a kit has no such line.

Nothing in the database changed: `kit_color` is the column it was, and it stays optional.

## A session's opponent and address

The admins' feedback of 2026-12-08 asked for a session's page to list, among the rest, who a game
is against and the address. Since migration 0012 a session's details carry both:

- **The session form** has **Opponent (optional)** and **Address (optional)** under More options
  (`PICKUP_SESSION_INPUTS` in `views/pickup.js`). Each is one line: 100 and 200 characters. The part
  opens by itself for a session that has either.
- **A session's page** lists **Opponent** after the times, and **Address** after the place
  (`facts()` in `views/sessions.js`). An address typed for the session stands in the place of the
  saved venue's; with neither, the line is not there.
- A web address typed as the address, or anywhere in the notes, is a link that can be tapped: an
  organiser pastes a map link, and players open it (`sessionTextParts` in `js/sessions.js`; since
  December 10, 2026). Only an `http` or `https` address whose host is a name with a dot becomes a
  link; the words around it, and the full stop or bracket that ends the sentence, stay text.
- A copy starts with both. A preset, and next week's suggested draft, keep the address and not the
  opponent.

The database's answer to a save does not carry the two: the service sends them with the details
and takes them out of what the answer is compared with (`PICKUP_EXTRA_FIELDS` in `js/pickup.js`).
They are read from the organisers' list. A caller that leaves them out sends neither, and the
database then keeps what the session has.

**The database must have migration 0012 before this app is deployed**
([the migration's guide](../supabase/0012-opponent-address.md)).

## Teams of other clubs

The admins' rule of 2026-12-09: whoever collects the money keeps the list. A pickup's teams are of
two kinds: the club's own, and teams that other clubs bring, who collect their own fees. Since
migration 0011 a team says which it is (`outside`), and the app sets and shows it:

- **The session form** has a tick in each team's row, **Another club's team**
  (`input[data-team-outside]` in `views/pickup.js`). A new team is the club's own. The form sends
  the flag with every team: the database keeps the flag of a team that is sent without one, so
  leaving it out could not clear it. A copy, and a draft from a preset, start with the teams as
  they were.
- **A session's page** says **Another club's team** under such a team's name
  (`p[data-session-team-outside]` in `views/sessions.js`). The club's own teams say nothing.
- **Presets** keep the flag (`presetClean` and `presetDraft` in `js/presets.js`). A preset kept
  before migration 0011 says nothing of its teams: they are the club's own until it is saved again.

Nothing else acts on the flag yet: a typed name still joins any team, and the attendance report
counts everyone alike. Those rules come with the migrations that follow.

**The database must have migration 0011 before this app is deployed.** A database without it
refuses a team that carries a key it does not know, so no session with teams could be saved
([the migration's guide](../supabase/0011-outside-teams.md)).

## Attendance: what each player owes

The owner's request of 2026-12-08 names the third thing the app is for: the season's attendance,
to work out what everyone pays. The club decided on 2026-12-01 that money is settled at the end
of a quarter, at a price for one session, and not session by session.

`#/admin/attendance` (`attendanceView` in `views/session-admin.js`) shows, for two dates, how often
each player played each type of session, and beside the name the **amount due**: the sessions
played times the price of one session of that type (`sessionAmountDue` in `js/sessions.js`; cents
are added as whole numbers). Under the table is the total. The amount is the second column, so
that on a phone it is on the screen without scrolling the table sideways; the counts follow it.

- **The prices** are three fields above the table: Pickup, Training, Game. They start from the
  fee list (`#/admin/fees`): the fee in force on the last day shown. A price can be typed over,
  to see what another price comes to; **nothing typed there is saved**, and a typed price is kept
  when other dates are shown. Setting a price for good is done on the Fees page.
- **A price that is missing** makes the amount of whoever played that type unknown, shown as a
  dash, and the total too: an empty field is not read as "free". A fee of 0 on the Fees page is
  a price: that type is free.
- **The download** of the players' table ends with the amount due, as a plain number.
- The sessions of those dates are a second table, folded away ("By session (n)").
- Nothing is written to the database and no charge is made: this page reads the attendance
  (`attendance_report`) and the fee list, and multiplies.

## The list of who is coming

The names are in sign-up order, grouped by team in a session with teams. Each team is a low card
(`.app-sessions-team`): its name at one end of the heading, how full it is at the other ("9 of
11"; the heading's text is still "Black (9 of 11)", with brackets that are not drawn), and
"Another club's team" as a small label beside it. **On a phone the faces stand six to a row, so
a team of eleven is two rows** (`.app-sessions-faces`: six where the list is 30rem wide or less,
asked of the list's own width with a container query; wider, as many as fit; a browser without
container queries has as many as fit everywhere, which is six or seven on a phone). Until
2026-12-15 they stood three to a row with "1." "2." before the names;
the owner found three too few, and the numbers went with the wide cells (the count is on the
card). A shirt number is a small badge on the avatar's corner; a name is two lines at most.

Each name
has a round avatar over it: two characters of the name on one of eight colours (`sessionAvatar` in
`js/sessions.js`), so the same name looks the same everywhere. The stylesheet draws the characters
from `data-initials`; they are not part of the page's text, are skipped by screen readers, and need
no translation.

Over the characters lies a picture when there is one: the player's own (My identity, migration
0010), else the league's small photo of a linked player (migration 0007). A player's Chinese
name, when they gave one, stands under the name. Both come with the list from the database
(`photo_url` and `chinese_name` on each name), and the app shows a picture only when it is one of
those two kinds (`sessionPhoto`).

## Signing up, two ways

- **With an account.** The person signs in once and stays signed in. One tap signs them up as
  themselves; the button names the team in a session with teams.
  **Signing up asks for a finished player profile** (since 2026-12-09, with
  `PROFILE_REQUIRED_ENABLED` on, which is how the app ships): a name, a picture, a date of birth,
  a phone number and a shirt number ([identity.md](identity.md)). An account whose profile lacks
  something, or that has none, gets no sign-up button. In its place the page says what is missing
  ("To sign up, finish your player profile first. It still needs: …") with **Complete my
  profile** (or **Create my profile**), which opens My identity; once nothing is missing, My
  identity offers **Back to sign up**. The list says the same once, above the sessions. Leaving a
  list one is already on is never stopped, and a read that fails stops nobody.
  With the rule off, the first sign-up asks once on the session page for the name to show on the
  list, saves it as the player profile, and signs the person up; the rest of the profile can wait.
- **By name, without an account: for another club's team.** Whoever collects the money keeps the
  list (the admins' rules of 2026-12-09). A game, a training and the club's own teams at a pickup
  are for registered players; a name is enough for a team that another club brings
  ([Teams of other clubs](#teams-of-other-clubs)). With `ACCOUNT_LISTS_ENABLED` on, which is how
  the app ships:
  - **A session with no team of another club** has no name field. A visitor reads "This list is
    for registered players. Sign in or create an account to sign up.": the first link opens the
    sign-in page, the second its Register tab, and both lead back to the session. An account has
    no "Add another name" there.
  - **A session with another club's team** has the name field, and it offers that club's teams
    only ("Join Visitors"). Under it: "No account needed for another club's team. …". A visitor
    also reads "CalBlue's own teams are for registered players. Sign in or create an account to
    join one."
  - **Other clubs' teams with no place left**, while the club's own still have room: the name
    field offers the line of each such team ("Wait for Visitors"), see
    [Waiting for a team](#waiting-for-a-team). Where the session keeps no waitlist, or with
    `TEAM_WAITING_ENABLED` off: no name field, and "The other clubs' teams are full."
  - **A name this phone remembers** is offered the same: no sign-up on a list of the club's own,
    another club's teams where there are any. A name that is on a list already stays, and can be
    taken off.
  - An account joins any team, the club's own or another club's.

  The rule is in `sessionTeamsFor` and `sessionNamesAllowed` (`js/sessions.js`), which the list
  and a session's page ask. With the switch off, a typed name joins any list, as before.

  How a name is kept: the first time, the browser
  makes a random secret and keeps it (`calblue.sessions.device` in its storage). The database
  stores only a hash of it. From then on that browser gets its names back, signs them up with one
  tap, and is the only one, besides the admins, that can take them off a list.
  **A name that is on the list already is asked about once** ("Sam Example is already on this
  list. Add another person with the same name?", with **Add anyway** and **Go back**): two
  entries of one name cannot be told apart, and their attendance is counted as two people's.
  Capitals and spaces make no difference, a Chinese name counts, and the waiting list counts
  (`sessionNameOnList` in `js/sessions.js`). A member's own first sign-up is not asked: their
  entry belongs to their account. The check is the page's, for the list it has loaded; the
  database accepts two entries of one name, as it must for two people who share one.

Clearing the browser's storage loses the secret: the names stay on their lists, and only an
admin can take them off. A name added this way has no account, so its fee reaches nobody's bill.

The lists of registered players are the database's rule too, since migration 0013
([its guide](../supabase/0013-names-outside.md)): it refuses a name without an account on a list of
the club's own (`session_account_required`), gives a name that names no team another club's team,
and moves in from the waitlist the earliest waiter who may take the place that opened. Nobody who
was on a list is taken off it.

The finished profile is the pages' rule only: the database accepts a sign-up from any account that
has a player. An admin can still add anyone to any list from the session's roster.

## Waiting for a team

The owner's ask of 2026-12-12, when the other clubs' captains were asked to sign their teams up
on the site: is there a waitlist for each team? Until then a session had one waitlist, which
opened when every place of the session was taken.

**A team that is full has its own waitlist** (`TEAM_WAITING_ENABLED` in `config.js`, on; the
database's side is migration 0024, [its guide](../supabase/0024-team-waiting.md)):

- **Another club's team that is full** is offered as a line: "Wait for Visitors", beside "Join
  Reds" for the teams that still have a place. A place that opens in that team goes to the first
  in its line, and to nobody who waits for another club's team.
- **CalBlue's own teams share one line.** While either has a place, a member joins that one, and
  no line is offered. With both full: "Wait for Black / White". A place that opens in either goes
  to the first of that line. A member comes to play for the club; which of its teams is the
  organiser's to settle.
- **A name without an account** is offered other clubs' teams and their lines only, as before.
- **Where a waiter stands**: "You're number 2 on the waitlist for Visitors. If a place opens you
  move in automatically." The number is the one in that line. A waiter is also offered the teams
  that have a place now ("Join Reds"): joining one ends the wait.
- **Who is waiting** is listed by line: "Waiting for Black / White (2)", "Waiting for Visitors
  (3)", and "Waiting (1)" for whoever waits without a team (a session without teams has only
  that one).
- **Under the sign-up**, once a team of another club is full: "A team that is full has its own
  waitlist. CalBlue's own teams share one."
- **The organisers' list** says which team each waiter waits for ("waiting for Visitors"), and
  the team to seat them in starts there. An organiser can still seat a waiter in any team.
- **On the list of sessions** a session with teams sends the player to its page ("Choose a
  team"), also when every team is full: the lines are chosen there.

Waiting is asked for as joining is: the button sends the team, and the database answers with a
seat or with a place in the line (`waiting_team_id`). So a place that opened a moment ago is
taken at once, and a CalBlue team asked for while the club's other team has a place is answered
with a seat there. The lines are `sessionWaitTeams`, `sessionWaitLabel` and `sessionWaitLines`
in `js/sessions.js`.

A session that keeps no waitlist offers no line: a full team is not offered, as before. With the
switch off the pages are as they were: a waitlist is offered when the whole session is full.

## Attendance: other clubs' teams apart

A session played in a team that another club brings is that club's to charge for. Since migration
0014 ([its guide](../supabase/0014-report-outside.md)) the attendance report says so, and the
Attendance page (`views/session-admin.js`) follows it:

- A player's **Pickup**, **Training** and **Games** count the sessions played on the club's own
  lists. **Other clubs' teams** counts the rest. **Total played** is all four.
- **Amount due** is worked out from the first three alone (`sessionAmountDue`), so a session in
  another club's team adds nothing, and somebody who only played there owes $0.00.
- The column, and the sentence that explains it, are on the page only when somebody has such a
  session. Both downloads always have the column.
- The report follows where a player is now: an admin who moves a player into one of the club's own
  teams makes that session the club's to charge for.

On a database without 0014 the report has no such count: the page reads it as none, and the
sessions are counted with the club's own, as before.

## Sharing a session

A session's page has a **Share** button under its details (not for a cancelled session). It opens
the text for a chat, each line with a mark in front of it:

    💪 Tuesday training
    ⏰ Tue, Dec 15, 8:00 PM PST
    📍 Fair Oaks Park Field 2

    📋 Sign up: https://calbluefc.com/app/?lang=en#/sessions/…

The first mark says what kind of session it is: 💪 a training, ⚽️ a pickup, 🏟️ a game, and ⚽️ for
anything else. A title that already begins with a mark of its own keeps it and is given no second
one. When and where have a line each, and a line with nothing to say is left out. The empty line
sets the way to sign up apart. (Both are feedback of 2026-12-15: the marks from the club's chat,
where the plain text read flat; the empty line from the owner.) The marks are the same in every
language. The app's own words in it (the date, "Place to be confirmed", "Sign up:") are in
the language the page is shown in; what an organiser typed stays as written. The address carries
that language (`?lang=zh`), so the people who open it read the page as the sharer did, and nothing
else of the sharer's address: `js/share.js`.

**Copy the text** puts it on the clipboard. A browser that lets no script copy (some browsers
inside chat apps) has the text selected and is told to press and hold it. **Share the link…** is
there where the browser has a share menu of its own (`navigator.share`), and hands it the title
and the address. On Manage sessions, a session that members can see links to its page.

**Make a picture** draws the session on a canvas in the person's own browser: the crest, the kind
of session, its title, when and where, and a QR code of the same address the text carries
(`js/poster.js`, `views/session-poster.js`). The picture is shown as an image, so that pressing
and holding it sends or saves it; that is how a picture leaves the browser inside WeChat, where
scanning it there (识别图中二维码) opens the session. **Save the picture** is a download link (not
shown inside WeChat, which saves no file from a link), and **Share the picture…** is there where
the phone's share menu takes files. Nothing is uploaded: the picture exists only on that phone.

The QR code is made by `js/qr.js`, written for this app because the app has no build step and one
pinned dependency (ADR 0001): byte mode, error-correction level M, versions 1 to 10 (213 bytes; a
session's address is about 80). Its tests hold known answers that were compared module by module
with an independent encoder and read back by a phone's reader, and a reader of their own that
checks every block's error correction (`tests/qr.logic.js`).

**The card a chat app draws for the link.** `index.html` carries `og:title`, `og:description` and
`og:image` (the crest). Once a session is loaded the app puts the session's own title, time and
place into the page's title and into those tags, and puts the served words back when the page is
left (`shareSetCard`). What a chat app does with them is the chat app's decision:

- Shared from a phone's browser through its share menu, the link arrived in WeChat as a card with
  the title, the line and the crest (the owner's phone, December 4, 2026). That menu reads the
  open page, which is why the app rewrites the tags for a session.
- A reader that fetches the address itself and runs no script sees the page as it is served: the
  same name and picture for every session, because the site is static files and every address of
  the app is one `index.html`. Only a page rendered by a server for each session could say more.
- Inside WeChat's own browser a page chooses its card only through WeChat's JS-SDK, which needs a
  verified Official Account, and for accounts of mainland entities a domain with an ICP filing.
  The club has no such account.

## The switch and the preview link

- `SESSIONS_ENABLED = true` in `config.js` turns the screens on for everyone. That is how the
  app ships.
- `?preview=sessions` on the app's address (for example
  `http://localhost:8080/app/?preview=sessions`) turns them on in one browser while the switch is
  off. A banner says so and has a button to turn it off; `?preview=off` does the same. With the
  switch on, the address opens the app as any other and there is no banner.

Neither is access control. They show or hide screens. What anyone may read or do is decided by
the database, whether or not a screen for it is shown.

With the switch off and no preview, the app behaves exactly as before this work: the Games
placeholder, and "Manage pickup" with pickup games only.

## What the screens rely on

- Sign-up, cancel, teams, moves, check-in, finishing, the to-finish list, the report and the
  management list call the functions of migration 0006.
- The Fees page reads and adds rows of `fee_schedules`. The Admins page reads and updates rows of
  `profiles`. Finding a member by name and recording a guest at check-in read and add rows of
  `players`. The released rules let only admins do these for other people.
  `supabase/tests/0006_sessions_smoke.sql` pins each, for an admin and for a member.

## Behaviour worth knowing

- **One tap, one answer.** A sign-up that lands on the waitlist says so with the position. A
  repeat tap returns the same sign-up. A typed name keeps the same id until its sign-up is
  confirmed, so a lost answer never adds the name twice.
- **Teams.** A team that is full is offered as a line to wait in
  ([Waiting for a team](#waiting-for-a-team)); in a session that keeps no waitlist it is not
  offered. A player in a team can move to another team that has room while sign-up is open; the
  place that is left goes to whoever waits for it.
- **Messages stay in view.** A result or a problem is a bar at the bottom edge of the screen, so it
  is seen wherever a long page is scrolled to, and showing it never moves the page. A
  confirmation leaves after eight seconds; a problem stays until the next action. A tap
  dismisses either (`js/notice.js`).
- **Unclear answers are not retried blindly.** When a change may or may not have reached the
  database, the screen says it could not confirm and reads the current state again.
- **Organisers.** On the roster page an admin adds a member or a guest (also after kick-off, for
  someone who played without signing up), takes a name off before kick-off, and moves players; a
  captain moves players.
- **The list is the attendance.** The club does not take roll. A session's list is locked at
  kick-off: after that nobody can be taken off it (an admin can still add someone who played),
  and everyone on it counts as having played. No screen marks anyone present, absent or excused.
  The roster, the finishing preview and the attendance report count this way; the database
  decides it, and an absence recorded there is still shown and counted.
- **Finishing shows before it writes.** "Finish session" shows who played and who did not, and
  what will be charged when a fee is set. "Finalise attendance" (or "Finalise and write charges")
  sends the number of charges and their total back. If attendance changed in between, nothing is
  written and the new preview is shown.
- **No fee set.** No member page mentions a fee, finishing writes no charge, and the attendance
  report still counts who played. The club works the money out from that report at the end of a
  quarter.
- **A cancelled session** that somebody is signed up for stays on the list until its kick-off,
  marked "Cancelled" with the reason.
- **Admins.** Nobody changes their own admin role, so the last admin cannot lock everyone out.
  A change is refused when the account's roles changed since the list was loaded. An account is
  found, and shown, by the name of its player profile: the name its owner typed when they first
  signed up for a session. An account row has no name of its own unless something set one, so
  without this only the email found anyone. The email is shown beside the name, to tell two people
  of one name apart. A name added to a list without an account belongs to no account and is not
  found.
- **Drafts from the schedule.** The page lists what is coming up and does not exist yet: each
  weekly training and pickup of the next eight days, as a copy of the latest one on that weekday
  and time, with its teams; and each league game of the next four weeks listed in the public
  site's `data/nccsf.json` and `data/swpl.json` (`FIXTURE_SOURCES` in `config.js`). One button
  creates the ticked ones as drafts. Nothing is created on its own, and a draft takes no sign-ups
  until someone publishes it on Manage sessions. A game's venue becomes its field label, which the
  sign-up list shows as the place, and its map link goes into the notes; a venue the club has
  saved under that name is used instead.
- **Copy to a new date** opens a new draft with the same details and teams and every time moved
  one week later. Nothing is saved until the form is saved.
- **Times** are shown in the session's own timezone, not the browser's.
- **CSV downloads** put a `'` before a cell that starts with `=`, `+`, `-` or `@`, so a
  spreadsheet does not run a player's name as a formula.

## Tests

```bash
python3 scripts/run_js_tests.py          # logic: sessions, device, fees, preview and the rest
python3 scripts/run_async_js_tests.py    # services against exact doubles of the database calls
python3 scripts/run_browser_tests.py     # every screen in headless Chrome
```

The browser suites use invented in-memory services: no Auth, database or network call is made.
The database side is tested separately against a real Postgres in CI.

One CI check joins the two sides: `python3 scripts/run_db_tests.py contract` asks the real
database everything a screen asks and passes each answer through the modules above. It also
compares the parameter names each call sends with the names the database function has. If a
function and the code that calls it ever drift apart, that check fails instead of a member
seeing "Sessions could not be loaded".

Not covered by any automated test: real Auth sessions, the Supabase client library on the wire,
and the screens on real phones. That is what the pass by hand is for.
