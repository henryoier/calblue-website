# Finding yourself in the NCCSF league

A member who plays in the NCCSF league can pick their own record from the league's player lists.
Their name is filled in from it, and the league's small photo of them shows beside their name on
the session lists. The database side is migrations 0007 and 0015:
[supabase/0007-league-link.md](../supabase/0007-league-link.md),
[supabase/0015-league-template.md](../supabase/0015-league-template.md).

**Switched on** since December 3, 2026: `LEAGUE_LINK_ENABLED` in `config.js` is `true`, with the
session screens. The wording was written without the owner's review and is being read in the
try-out.

## A template, not a link

Since December 9, 2026 (the owner's rule): **the league's record is a template for a new
identity, and nothing more.** Picking yourself fills in your name and your league photo when the
identity is made. From then on the identity is your own: you change its name and its picture
like any other, and My identity shows nothing about the league.

- **An account with no identity** finds itself in the league on My identity. The form for a new
  identity opens, filled in with the league's name and with the league's photo as its picture.
  The person changes what they like, adds the rest and saves. Nothing is saved by tapping.
- **An account that has an identity** is not shown the league. Its card and its form show its
  own picture, else the league's photo the record holds.
- **The photo is kept as its address, not as a copy.** The league's site does not let a browser
  read its photos, so a page cannot copy one into the identity's own picture. When the form is
  saved with the league's photo still as the picture, the page asks the database to put the
  photo's address on record (`link_league_player` of 0007, which also records which league
  player it is). Saved with a picture of their own, nothing of the league's is kept.
- **One league player, any number of identities** (since December 10, 2026, with migration
  0015). The picker offers every player, whoever picked them before, and asks the database
  nothing. The Admins page has no "League links" list: there is nothing to free. The words
  "link" and "linked" remain in the database's names.

## Where it shows

| Where | For | File |
|---|---|---|
| A session's page, in the name form | Only with the profile rule off (`PROFILE_REQUIRED_ENABLED`; it ships on): a signed-in member with no identity yet, signing up for the first time. As shipped, such a member is sent to My identity, where the league is | `views/sessions.js`, `views/league-picker.js` |
| My identity, inside "Your player identity" | A member with no identity yet: picking themselves opens the form for a new identity, filled in with the league's name and photo. A member with an identity: nothing | `views/identity-league.js`, `views/identity.js`, `views/league-picker.js` |
| Every session's list of names | Everyone: the avatar of a player made from a league record is their league photo, unless they have a picture of their own (My identity) | `views/avatar.js` |

| Module | What it talks to |
|---|---|
| `js/league.js` | `link_league_player` of 0007, and the league's lists that the site publishes |

## How it goes

On a session's page a first-time member sees the one field for their name, as before, and under
it "Find yourself in the league". They choose their team and tap their own face. The name field
is filled with the league's name and can still be changed. Signing up then does three things in
order: saves the identity, links it to the league player, signs them up. A link that fails never
stops the sign-up; the page says in one line why there is no photo.

In My identity a member with no identity yet picks themselves and gets the form for a new
identity, filled in with the league's name and photo (see "A template, not a link"). The picker
has no section of its own: it stands inside "Your player identity".

## Where the players come from

`LEAGUE_SOURCE` in `config.js` is the address of the league's lists, relative to the app's page:
`../data/nccsf-league.json`, which `scripts/sync_league.py` builds from the league's public team
pages once a day. `leagueCleanLists` in `js/league.js` accepts the file only as that script writes
it. An empty file, a missing one or a damaged one gives "The league's player lists are not
available right now", and people type a name as before.

Team and player names are the league's and are not translated (`translate="no"`).

## Photos

- The only photo address the app ever puts into a picture is the league's small photo of a
  player: `https://nccsf.org/en/img/player/photo/<folder>/thumb-<id>.jpg`, `.jpeg` or `.png`
  (`sessionPhoto` in `js/sessions.js`). The database lets only such an address out to a list, and
  the app checks it again. Anything else is left out, and the name's initials show.
- The browser loads the photo from the league's site when the list is shown. The app's page sends
  no referrer. A photo that does not load is taken away, and the initials under it show.
- The initials are always there, under the photo: they show while it loads.

## Behaviour worth knowing

- Nothing proves that a member is the player they picked. It costs the real player nothing:
  they pick their own record all the same, and both identities then show the league's photo
  until one of them chooses a picture of their own.
- The picker asks for nothing until it is opened. Opening it fetches the league's lists from the
  site, and nothing from the database.
- On a database from before 0015, picking a player somebody else holds is refused there: the
  identity is made without the league's photo, and the page says so.
- The league's name can be longer than the 40 characters a list name may have. The name field
  takes its first 40.
- A member who already has an identity is not offered the picker, on a session's page or in My
  identity: the league is for making an identity, not for changing one.
- A child's identity is never made from the league.

## Tests

| File | What it covers |
|---|---|
| `tests/league.logic.js` | What is accepted from the league file and from the database, what is sent, the refusals by name (also run from the command line) |
| `tests/league-picker.test.js` | The picker: closed, teams, faces, every player there to pick, lists that fail or are empty, a late answer; the avatar with a photo |
| `tests/sessions.league.test.js` | A first sign-up with a pick: the order of the three steps, a link that fails, a profile that cannot be saved; photos on the list |
| `tests/identity-league.test.js` | My identity: the picker for an account with no identity; the form filled in from the league; saving it, with the league's photo or a picture of their own; the photo that could not be put on record; an account with an identity is not shown the league |
| `tests/sessions.app.test.js` | On as shipped and in a preview, off with the switch off, never for a signed-out visitor; My identity has its league part only when the league is on; the Admins page has none |

The test page refuses pictures from other sites (its Content-Security-Policy), so no test fetches
a photo from the league. A list drawn with photos is checked in a document that loads nothing.
