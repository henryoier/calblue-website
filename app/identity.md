# My identity — issue #31

The signed-in `#/identity` screen manages the person behind an account and identities for which
that account is the guardian. It uses the existing Supabase `players` table and released RLS.
An account with **no assigned roles** can use this screen. No migration, seed, account-role grant,
public-site change, profile backfill or production-hosting change is part of this feature.

## What is implemented

- Create your own identity only when your account has none. The database's unique account index
  remains authoritative if two tabs attempt creation concurrently. There is no second-self button,
  upsert or automatic replacement of an existing identity.
- Open and edit one person's display/legal name, Chinese name, picture, positions, preferred
  number, jersey size, WeChat ID, phone number, emergency contact, medical notes and
  public-roster preference.
- Add a child identity without a login: `account_id` is null and `guardian_account_id` is your
  signed-in account. Existing guardian-linked identities remain manageable even if an authorized
  later workflow has linked them to their own login.
- See verification status and private decision notes without controls to change them. New identities use the database's
  pending status. Creating a person does not grant the `player` role or change the sign-in
  account's display name, email or roles.
- Preserve an open draft during same-account session notifications and **Refresh my access**.
  Reloading, leaving the page, signing out or switching accounts discards the local draft; private
  form data is not persisted in browser storage, URLs or logs.

The page initially loads summaries only. You must open a specific person to load sensitive fields.
While an editor is open, finish saving or explicitly discard the local changes before switching
people. A failed save may have reached the server: reload the identities to check before retrying,
especially when creating a child. Aborting a browser request does not prove a database rollback.

## Date of birth and validation

Date of birth is optional when creating an identity. A supplied value must be a real calendar date
and cannot be in the future. A known under-18 player cannot create a self identity without a
guardian; a guardian must add them through their own account.

**Date of birth can be corrected after creation** (the owner's request of 2026-12-03, migration
0009). Whoever manages an identity may change the date, fill it in where it was left blank, or
take it away: the account itself for its own identity, the guardian for a child's. The same
checks apply as when creating, so an identity an account holds for itself stays an adult's. The
form sends the date only when it was changed, and the database decides: a date it refuses is shown
on the field. Until 0009 is applied to a project, that project refuses a changed date and the form
answers as it does for an identity the account cannot reach; every other field saves as before. A
verified identity stays verified, and nothing records what the date was before.

## Five things every registered player is asked for

The club asks every registered player for **a name, a picture, a date of birth, a phone number and
a shirt number** (the admins' decision of 2026-12-09: with these on record the season's attendance
and what everyone owes can be worked out without chasing people). `PROFILE_REQUIRED_ENABLED` in
`app/config.js` switches it; it is on. It applies on the short page, which is the page when the
session screens are on.

- **A person's own form starts with the five**, each marked "(required)": display name, picture,
  date of birth, phone number, preferred shirt number. The Chinese name and the WeChat ID follow.
  Legal name, positions, jersey size, the emergency contact, medical notes and the roster choice
  stay under "More details".
- **Saving without one of them is refused**, with a sentence under each field that is missing
  ("Enter your date of birth."). The page checks the form as it stands, because a change sends only
  what was changed. A date of birth under 18 is still refused, as before.
- **The league's photo counts as a picture.** A player whose identity was made from their league record is not asked
  for another one. While the page does not know what is on record (the read failed), it asks for
  no picture.
- **An identity saved before this, or made from the league's record, is not changed.** The page
  lists what it still lacks above the list ("Your profile still needs: …") with **Complete my
  profile**, which opens the form. `profileState()` of `js/identity.js` reads that: one read of
  the account's own row; it writes nothing.
- **A child's identity is not asked for them**: its form is as it was.
- **Signing up for a session asks for it** ([sessions.md](sessions.md), "Signing up, two ways").
  A sign-up that finds something missing sends the person here, to
  `#/identity?finish=1&returnTo=<the page they came from>`: the form of their own identity then
  opens by itself, and once nothing is missing the page says "Your profile is complete." with
  **Back to sign up**. The address to go back to is checked the way a sign-in's is
  (`safeReturnTo`): one that leads out of the app is replaced by the app's first page.
- The database does not enforce this yet.

## Picture, Chinese name and contact

An identity can carry four more things, all optional (the owner's request of 2026-12-04,
migration 0010; the database's side is in [supabase/0010-player-details.md](../supabase/0010-player-details.md)).

| On the form | What it is | Who sees it |
|---|---|---|
| **Chinese name** | The name teammates know the person by, up to 40 characters | Everyone: it stands under the name on a session's list, and on the identity's card |
| **Picture** | The person's own picture | Everyone: it is the avatar beside the name on a session's list, in place of the league's photo |
| **WeChat ID** | Up to 40 characters | Whoever manages the identity, and the admins |
| **Phone number** | 5 to 40 digits, spaces and `+ ( ) . -` | Whoever manages the identity, and the admins |

**Choose a picture** opens the browser's own chooser (on a phone: the photo library or the
camera). The page cuts the chosen photo to its middle square, scales it to 128 by 128 and keeps it
as a JPEG of at most about 9 KB (`views/picture.js`); a picture still too long is made again at
lower quality, then smaller. All of this happens in the browser: the photo that was chosen is not
uploaded, only the small picture is saved, with the form. **Remove the picture** takes it away
when the form is saved. A picture is sent only when it was chosen, changed or removed.

The order in which a list shows an avatar: the person's own picture, else the league's photo of a
linked player, else two characters of the name.

No screen shows an admin a player's WeChat ID or phone number yet; the database lets an admin
read them. No list and no database function returns them.

The page reads the four columns. A project without migration 0010 cannot load an identity on this
page, so 0010 is applied to a project before this version of the app is deployed for it.

Preferred number accepts a whole number from **0 to 99**, or blank. Positions are comma-separated
(for example `CM, CF`). Required fields and field errors are checked before saving, and the data
service independently validates the submitted fields. Ownership, verification, claims and generated
billing fields never come from the form.

## Privacy and verification

Public-roster opt-in defaults off. When an identity is both **opted in and verified**, the existing
public roster projection exposes its ID, display name, preferred number, positions and photo URL.
An opt-in on a pending/rejected identity saves a preference but does not publish it. Editing those
public fields on a verified, opted-in identity changes the projection immediately. This PR does not
connect the existing public website's static Players directory to this projection.

Legal name, DOB, WeChat ID, phone number, emergency contacts and medical notes are not in the
public projection or identity summary list. The selected detail is available to the person, their guardian and authorized admins;
relevant authorized match staff can access emergency/medical information through the existing
checked match-contact function. Do not describe medical data as visible only to the person.

Verification is one gate, not a registration entitlement. Official league/cup participation also
depends on the player role where applicable and competition approval; pickup/training does not
require verification. Registration remains a later issue; the administrator review workflow is
documented in [Player verification — issue #32](verification.md).

Decision notes are loaded only when the member/guardian opens the private detail. A rejection
reason is read-only, escaped as text and absent from summary lists and the public projection.
Editing member details does not automatically reopen a completed verification decision.

Every personal read and update includes explicit account/guardian ownership filters, even when
the signed-in account is an admin. RLS is the actual authorization boundary. A forged identifier,
hidden button or client validation must never substitute for it.

## Local review

Use the existing no-build preview at `http://localhost:8091/app/#/identity` after switching its
server to this PR's worktree. Coordinate that switch before stopping an existing preview. The
approved callback origins remain unchanged; arbitrary ports cannot perform a real email round trip.

```sh
python3 -m http.server 8091 --bind 127.0.0.1
```

Do not rerun migrations or seed data. The owner already initialized the configured project during
sign-in testing. Use only owner-approved test accounts and invented non-sensitive test details.
The automated suites use doubles and make no Supabase requests or writes.

### Owner browser checks

1. Signed out, open `#/identity`: expect the sign-in guard. Sign in with an account you control.
   An account with no player identity should offer creation; no `player` role is required.
2. Create your own identity, including number **0**. Leave public opt-in off. Expect one own identity
   and pending verification. Open it, edit permitted fields, save, reload and reopen: values persist.
   There must be no option to add another identity for yourself or edit verification. Change the
   date of birth to another adult's date and save: it persists. A date under 18 is refused.
3. Try an empty display name, number `100`/`-1`/`1.5`, and a future DOB during creation. Expect a
   clear validation error and no write. Cancel the form when finished.
4. Add an invented child under your account. Confirm it is separate from your own identity, can
   be reopened/edited, and persists after reload. Open only one detail at a time. Summary lists
   must never display emergency contacts or medical notes.
5. Save public opt-in on a pending identity: the wording must not claim it is already public.
   Do not grant yourself verification/admin roles just to test publication.
6. Edit a field without saving, then click **Refresh my access**: the draft should remain. Sign out
   or switch to a different account: the prior person's form and private values must disappear.
   A late request must not restore the old screen. Never assume an interrupted save rolled back.
7. Check keyboard labels/focus, Enter submission, errors, loading and retry at desktop and 360px.
   Open `/app/tests/`: expect PASS with no failures. Browser tests use only synthetic doubles.

### Database isolation checks — owner-controlled test accounts only

These are separate from mocks and should use an approved disposable test project/account when
possible. Do not use real medical notes or paste tokens, request headers or login links into reports.

After creating your own identity through the UI, this browser-console check attempts a duplicate
for that **same signed-in account**. Run it only on the agreed test account, not an arbitrary member.
Expected: `duplicateRejected: true`, code `23505`, and still exactly one own identity.

```js
{
  const client = await (await import('/app/js/supabase.js')).getClient();
  const result = await client.auth.getUser();
  if (result.error || !result.data.user) throw new Error('Sign in to the test account first.');
  const own = await client.from('players').select('id')
    .eq('account_id', result.data.user.id).single();
  if (own.error || !own.data) throw new Error('Create the test account identity first.');
  const duplicate = await client.from('players').insert({
    account_id: result.data.user.id,
    display_name: 'Duplicate identity test'
  });
  console.log({ duplicateRejected: duplicate.error?.code === '23505', code: duplicate.error?.code });
}
```

For isolation, use a second approved non-admin account that is **not the first person's guardian**.
In that account's browser, replace the placeholder below with the first test identity's player UUID
(not its Auth user UUID). Expected: no error and `visibleRows: 0`. The snippet prints no medical data.

```js
{
  const client = await (await import('/app/js/supabase.js')).getClient();
  const result = await client.from('players').select('id,medical_notes')
    .eq('id', 'PASTE_FIRST_TEST_PLAYER_UUID_HERE');
  console.log({ code: result.error?.code || null, visibleRows: result.data?.length ?? null });
}
```

An anonymous request must likewise never read medical fields. A guardian/admin is deliberately
authorized, so using one as the second account would not test unrelated-member isolation.

## Offline checks and limits

```sh
python3 scripts/run_js_tests.py
python3 scripts/run_async_js_tests.py
python3 -m unittest discover -s tests -q
python3 scripts/check_site.py
python3 scripts/check_no_build.py
python3 scripts/check_secrets.py
python3 scripts/build_migrations.py --check
python3 scripts/check_sql.py
python3 scripts/check_seed.py
git diff --check
```

Use the existing macOS JavaScriptCore locally and CI's preinstalled runtime; no Node/npm/package
installation is required. Pure/async tests cover validation, payloads, scopes, errors and races.
They do not prove browser DOM behavior, actual RLS enforcement, database concurrency or hosting.
