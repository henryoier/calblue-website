# Email sign-in — issue #30

This PR adds email magic-link sign-in to the member app. It does not change public-site navigation,
deploy a new app subdomain, edit Supabase settings, or run/change database migrations or seed data.
Identity editing is documented separately in [My identity](identity.md); schedules, registration,
check-in and billing remain placeholders.

## What is implemented

- An accessible email form at `#/sign-in`, with sending, generic success, retry and error states.
  Only submitting the form sends a request; viewing the page never sends email.
- The link in the email opens the sign-in page with one button, which signs in the browser it is
  pressed in (see "The email's link" below). An email sent with the older template comes back
  through a PKCE callback, handled before session/profile initialization. A protected route such
  as `#/identity` returns to that route after sign-in rather than always going home.
- Supabase-managed session persistence and automatic token refresh. Reloading the same origin
  restores the login and reloads the signed-in account's own profile.
- Blank `display_name` is valid: the app uses the account email and explains that editing comes later.
  The existing database trigger creates the profile; the browser does not insert rows or assign roles.
- **Refresh my access**, at the foot of every page while signed in, refreshes the JWT and
  reevaluates navigation and the current route. Role changes are not immediate until token
  refresh. RLS remains authoritative; hiding a navigation item is not authorization.
- **Sign out**, at the foot of every page beside the account's name, clears this device's session
  and cached account/profile state after confirmation.
  It does not revoke other devices' sessions. A failed sign-out never claims success.

## Important behavior

The link in a sign-in email comes straight to the app with the hash of the email's one-time key
(see "The email's link" below). Opening it uses nothing: the page shows one button, and the key
is sent when the person presses it. So the link signs in whichever browser it is opened in.

An email sent with the older template leads through Supabase instead, and comes back with a code
that only the browser that asked for the email can exchange: that browser stores the PKCE
verifier, and a new request replaces it. The app still finishes such a link, in that browser
only; opening it anywhere uses the key up. Use only the latest email. Links are one-time and
their expiration is controlled by Supabase. Avoid repeatedly requesting emails while waiting.

The app stores only a validated destination and timestamps alongside the SDK's own Auth storage;
it does not store the requested email or callback code in its destination record. The destination
expires after 60 minutes and must match an existing non-auth route. Unknown routes, query strings,
external URLs and sign-out destinations fall back to members home. Storage must work for reliable
PKCE across reloads/tabs. A one-minute resend cooldown is a UX safeguard, not an anti-abuse boundary;
Supabase still controls server-side email limits. Use one active sign-in request at a time.

Callbacks are removed from the address bar before SDK creation. This is important for the pinned
`supabase-js@2.45.4` / `auth-js@2.65.0`: PKCE initialization can automatically exchange a code even
when `detectSessionInUrl` is false. The app owns one explicit exchange and does not accept implicit
access-token/refresh-token fragments. Provider error descriptions are not rendered or logged. A
`no-referrer` policy avoids forwarding callback URLs through app resource/navigation referrers.
The initial callback request still reaches the static host; host logging policies are separate.

## The email's link: one button, in any browser

Until December 2026 the link in the email led to Supabase, which checked it and sent the person
back with a code that only the browser that had asked for the email could exchange. The first
person to try the app on a phone created an account in one browser and opened the email's link
in another. The address was confirmed, that browser could not be signed in, and the link had
used up the code in the same email. A link tapped in a mail app opens the phone's own browser, so
everyone who asks for the email inside a chat app meets this.

Now the project's two email templates write the link as

```
{{ .SiteURL }}?token_hash={{ .TokenHash }}&type=email
```

It opens the app itself, at the project's Site URL. What happens then:

- The key's hash is taken out of the address before anything else runs and is kept in memory
  only. A reload forgets it; the link in the email can be opened again.
- The sign-in page shows **Finish signing in** and one button, **Sign in here**. Nothing has been
  sent to Supabase at that point: a mail service that opens links to scan them, a preview and a
  tap by mistake use nothing up, and the code in the same email still works.
- Pressing the button sends the hash (`verifyOtp` with `token_hash`, type `email`). Supabase
  checks it, confirms a new address, and answers with the session. It needs no stored request,
  so the browser the mail app opened is signed in. Where this browser did ask for the email, the
  person goes on to the page they were heading for; anywhere else, to the home page.
- The page says which browser the button signs in, and how to be signed in inside the app the
  email was asked from: go back to it and type the code from the same email.
- **Sign in another way** puts the link aside and shows the ordinary page.
- A key Supabase refuses (used already, or older than the project's expiry) is of no further use:
  the ordinary page comes back with "That sign-in link has been used already or has expired" on
  top. A failure that may pass (no connection, a failing service, too many attempts) leaves the
  button for another press.
- A browser that is signed in is never moved to another account by a link: the page says that the
  link was not used, and how to use it (sign out, then open it again).
- Only a well-formed hash with `type=email` in the address's query is taken. Anything else that
  looks like sign-in material is removed from the address and refused, as before.

**What this gives up.** The older link could sign in only the browser that had asked for it, so
a link that somebody else passed on did nothing. This one signs in whoever presses the button,
as the code does for whoever types it. Someone could ask for an email for their own account and
pass its link on; a person who pressed the button would then be using that other account, and
what they typed on My identity would be read by its owner. They would see that account's email
address in the header. For this reason the page never signs in when it loads, and never replaces
an account that is signed in. Most sign-in links work this way. The club chose a link that works
in the browser a phone opens over one that is tied to the browser that asked.

**The templates.** In the Supabase dashboard, under Authentication → Emails, the **Magic Link**
and **Confirm signup** templates (a first-time address gets the second one) lead with the code
and carry the link second. Each has these two lines; the words around them are the club's own:

```html
<p>{{ .Token }}</p>
<p><a href="{{ .SiteURL }}?token_hash={{ .TokenHash }}&amp;type=email">Sign in</a></p>
```

The app has to be live before the templates change: an app from before this change does not
know the new link. The other way round is safe, because the app still finishes an older link.

## Sign in and Register: the page as the app ships

With passwords, new accounts and the emails' code all on (`PASSWORD_SIGN_IN_ENABLED` and
`SIGN_IN_CODE_ENABLED`, both true in `app/config.js`), the sign-in page has **two tabs**
(`accountPage` in `views/sign-in.js`; since 2026-12-09, from the admins' feedback: asking for the
code and typing it were on two tabs, and a password could only be set after signing in):

- **Sign in** (open first): the email and the password. Under them, folded away, **"Forgot your
  password, or never set one? Sign in with a code by email"**: an email field, Send me the code,
  the code's field and Sign in with the code, in one place. A password that is refused, or an
  address that is not confirmed yet, opens this part with the address that was typed.
- **Register**: "Create a player account", the email and a password. Where the project confirms
  new addresses (the club's does), the answer says an email with a code is on its way, and the
  **code's field appears under the form**, with "Finish and sign in" and "Send the code again".
  The code is checked for the address the account was made for. Under it, one sentence for
  people who need no account, with a link to the sessions.
- There is **no "Email link" tab** and no form that only asks for a link. Every sign-in email
  still carries a link, and the page that link opens (one button, below) is unchanged.
- `#/sign-in?tab=register` opens the page on Register.
- A link that could not be used shows its reason above the tabs and opens the code part, where a
  new email is asked for.

Nothing about the service changed: the page calls the same `requestLink`, `verifyCode`,
`signInWithPassword` and `createAccount` of `js/auth.js`. The rules of the older page hold: a
password is read once and cleared whatever the answer; only an error's code chooses a sentence;
nothing is done for a page that was left.

With any of the three switched off, the page is the older one, described next.

## One way at a time

With more than one way to sign in switched on, the sign-in page has a tab for each: **Password**,
**Email link**, **Email code**. One form is on the screen at a time. With all three stacked the
page was about three phone screens long; with tabs it is 1064 px on the Password tab, 1342 px on
Email link and 1183 px on Email code, on a phone 844 px high (menu and footer included).

- The page opens on the first tab: Password when that is on, Email link otherwise. When the page
  is reached through a link that could not be used, it opens on Email link, where a new one is
  asked for.
- The forms stay in the page while their tab is closed, so an address typed for a link is already
  in the code's form, and nothing typed is lost when switching.
- A sentence that sends a person to another form names its tab ("sign in from the Email link
  tab", "type its code on the Email code tab").
- **Email code** stands on its own: "Send me the code" under its email field asks for the same
  email the Email link tab asks for, so a person who wants the code never leaves the tab. The
  code field takes the keyboard when the email is on its way. Enter in the email field sends the
  email while no code is typed; with a code typed it signs in.
- The tabs are buttons in a `tablist`: the Tab key stops at the open one, the left and right
  arrows move along them and wrap around, Home and End go to the first and the last.
- With the email link alone (both switches off) there is nothing to choose: the page has no tabs
  and is the page it always was.

## Sign-in with a code

The link in the email signs in the browser it opens in. A link tapped in a mail app opens the
phone's own browser, which is not where a person who asked from inside a chat app was. The same
email carries a code: typing it on the sign-in page signs in whichever browser it is typed into,
so the person stays where they are.

**The link and the code are one key.** Supabase issues one one-time token per email and shows it
twice: its hash inside the link, and the code. Whichever is used first uses the token up: after
the link's button has signed in, the code is refused, and after the code has signed in, the
link's button is. So a person uses one or the other. The page says so. Opening the link's page
without pressing its button uses nothing. (With the older template, opening the link used the
token up, in any browser, also in one that could not finish the sign-in.)

**Switched on** for the try-out of December 2026: `SIGN_IN_CODE_ENABLED` in `config.js` is `true`.
With it `false` the sign-in page offers no code. The form is only of use when the project's
emails carry the code: without the line below in both templates, the page asks for a code that
no email holds.

What the project's owner did to switch it on, in this order:

1. In the Supabase dashboard, under Authentication → Emails, open the **Magic Link** template and
   the **Confirm signup** template (a first-time address gets the second one). Each must show
   `{{ .Token }}`: see "The templates" under "The email's link" above.

2. Set `SIGN_IN_CODE_ENABLED` to `true` in `config.js`.

How it works:

- The sign-in page gets a second form: the email address and the code. It is filled with the
  address a link was just requested for.
- The code is checked by Supabase (`verifyOtp`, type `email`). Supabase limits the attempts, lets
  a code work once and expires it with the link. The app stores neither the address nor the code.
- A code needs no stored request and no redirect address, so it also works in a browser that
  never asked for the email.
- After a correct code the person goes to the page they were heading for, as with the link.
- The page names no code length. The project sets it (Authentication → Emails, "Email OTP
  length"): 6 is Supabase's default, and the club's test project sends 8. The app accepts 6 to 10
  digits.

Tried in a real browser against a local Supabase (its Auth service, its mail catcher, both
templates with the code and the link above): a first-time address and a returning one sign in
with the code; the link opened in another browser shows the button and uses nothing, and the
code of that same email then signs in where it was asked for; the link of another email, with its
button pressed in the other browser, signs that browser in, and the code of that email is then
refused; a wrong code is refused.

Not tested: an email delivered to a real inbox, and the browser inside a chat app. After
switching it on, try it once: request an email, type its code, and check that you are signed in.

## Sign-in with a password

An email each time is slow, and inside a chat app's browser the link often cannot finish the
sign-in at all. With a password a member signs in on the page they are on, and the browser keeps
them signed in afterwards, as it does today.

**Switched on** for the try-out of December 2026: `PASSWORD_SIGN_IN_ENABLED` in `config.js` is
`true`. With it `false` the sign-in page and My identity mention no password.

What a person sees when it is on:

- **The sign-in page** opens on the Password tab, "Sign in with your password": email address and
  password. The email link and the code are on the tabs beside it (see "One way at a time" below).
- **"Create an account instead"** turns the same form into the one for a new account. Where the
  project confirms addresses, the page then says that an email is on its way; opening its link and
  pressing the button, or typing its code, finishes the account and signs the person in. Where the
  project confirms nothing, the person is signed in at once.
- **My identity** gets a "Password" block: one field, "Save password". An account that has only
  ever used the email link has no password; this sets its first. It also replaces an old one.
- **A forgotten password** needs no flow of its own: sign in with the email link (or its code),
  then set a new password in My identity. The sign-in page says so under the password form.

How it works:

- `signInWithPassword`, `createAccount` and `setPassword` in `js/auth.js` call Supabase's
  `signInWithPassword`, `signUp` and `updateUser`. Supabase stores the password hashed, checks it
  and limits the attempts. The app keeps a password in no variable that outlives the one call,
  stores it nowhere, and clears the field whatever the answer.
- The account is the email address. There are no user names.
- A wrong password and an address with no account get the same sentence. The provider's own
  message, which can hold an address, never reaches the page.
- The app asks for 8 to 72 characters. The project's own rule may differ (the club's test project
  asks for 6 or more); when the project refuses a password the page says it was refused as too
  weak.
- A confirmation link comes back to the app like a sign-in link, so creating an account keeps the
  same short record in the browser that asking for a link does, and has the same one-minute pause.
- A password signs in at any address the app is served from and with browser storage blocked. It
  needs no redirect address.

**How a new address is confirmed is the project's setting, and the owner's decision.** In the
Supabase dashboard, under Authentication, the Email provider has a "Confirm email" switch:

- **"Confirm email" on** (the owner's choice of 2026-12-03, and how the test project is set): a
  new account must open the link in an email, or type its code, before its password works. It
  needs emails that arrive: the built-in mail service sends very few per hour, so custom SMTP
  comes first (the same step the code needs).
- **"Confirm email" off**: anyone can create an account for any address, their own or not, and is
  signed in at once. The page then also tells an address that has an account from one that has
  not ("This email address has an account already"). Not for launch.

The project's minimum password length should be 8, the same as the app asks for.

Tried in a real browser against a local Supabase (its Auth service and its mail catcher, "Confirm
email" on, both templates with the code line): a new account is told that an email is on its way;
before the address is confirmed its password is refused and the page says why; the confirmation
link and its button sign in, and so does the code from that email; after signing out
the email address and the password sign in with no email; a wrong password and an address with no
account are refused with the same sentence; an account that had only used the email link sets a
password in My identity and signs in with it; the form and the password block read in Chinese.

Not tested: the hosted project, a real inbox, a password manager's own behaviour, and the
browser inside a chat app.

Things to know:

- Creating an account for an address that already has one changes nothing about that account and
  sends it no email: its own password still signs in, and the password typed for the new account
  does not. On the local stack the page then says "This email address has an account already.
  Sign in instead.", so it does tell someone who types an address whether that address has an
  account. A hosted project may answer differently; that was not tried.
- If the project's "Secure password change" is on, setting a password needs a recent sign-in. The
  page then says to sign out, sign in again and set it.
- Changing the account's email address is not built.

## Before testing real email

Use your own dedicated test account and an owner-approved project with the existing schema/RLS.
Synthetic demo seed users are not real email-login accounts. Do not seed or reapply migrations to
test this feature. No email delivery or Auth dashboard changes are performed by the offline tests.

From this PR's worktree, serve the repository with the existing Python runtime:

```sh
python3 -m http.server 8091 --bind 127.0.0.1
```

Use `http://localhost:8091/app/`, not `127.0.0.1`, a worktree file URL or an arbitrary port.
The callback allow-list in `js/auth.js` is exactly:

- `https://calbluefc.com/app/` (where the public site serves the app today: see "The app at
  calbluefc.com/app/" below)
- `https://app.calbluefc.com/` (the separate origin planned for launch, not provisioned)
- `http://localhost:8080/app/`
- `http://localhost:8091/app/`

The request uses the exact root callback URL, without return-route query/hash parameters. The
intended route stays in browser storage. If another preview already occupies the chosen port,
do not terminate an unrelated process: stop the known preview or coordinate switching it first.
The app accepts a callback only at one of these, and the Supabase project must list the same
address under Authentication, URL Configuration, Redirect URLs: an address on one list and not on
the other still fails. `http://calbluefc.com/app/` (plain http), `https://www.calbluefc.com/app/`
and `https://calbluefc.com/app/index.html` are not on the list.

## The app at calbluefc.com/app/

`docs/design/DESIGN.md` §2 puts the app on its own origin, `app.calbluefc.com`, so that nothing
private shares an origin with the public pages. That origin is not provisioned: GitHub Pages
serves one custom domain for this repository, so it needs a route of its own in front. For the
try-out with a small group in December 2026 the app is used where the site already serves it,
`https://calbluefc.com/app/`. The separate origin stays the plan for launch.

What sharing the origin means:

- A signed-in browser keeps its session in the origin's storage. Any script a public page runs
  could read it. On 2026-12-03 the public pages ran the site's own scripts only; YouTube,
  Instagram and Google Drive appear as links and frames, which cannot read another origin's
  storage. `tests/test_public_page_scripts.py` holds that: it fails when a public page, a script
  written into one, the designs registry or one of the site's script files names a script on
  another site. **Before any such script is added (analytics, an embed, a widget), move the app
  to its own origin.**
- The app itself loads one script from elsewhere, as it always has: the pinned Supabase client
  from jsDelivr (`js/supabase.js`, `SUPABASE_CLIENT_VERSION` in `config.js`).
- Moving to `app.calbluefc.com` later costs every member one sign-in: storage does not follow to
  another origin.

What the owner sets in the Supabase project for this address: Site URL
`https://calbluefc.com/app/`, and the same address among the Redirect URLs. In Cloudflare,
"Always Use HTTPS" must stay on. It was off until 2026-12-03, so the site also answered over
plain http; since that day `http://calbluefc.com/app/` answers with a redirect to https. At a
plain-http address the app asks for no sign-in email and creates no account, but a password
could still be typed into a page that was not sent encrypted.

## Owner acceptance tests

### 1. Cold sign-in, intended route and profile

1. Start signed out in a fresh normal browser profile with storage enabled. Open
   `http://localhost:8091/app/#/identity`.
2. Click **Go to sign in**. Enter an email account you control and click **Send sign-in link**.
   There should be one request, then a generic inbox/spam notice, without revealing account existence.
3. Open the latest email link in this same browser and press **Sign in here**. It should finish at
   **My identity** (the identity summary/forms), not always at home. The key must disappear from
   the address bar. A new account with a blank display name must not crash or show `undefined`.
4. Visit Members home and reload. You should still be signed in, with your own email/name.

### 2. Sign-out and bad-link recovery

1. Click **Sign out**. Confirm the success notice, signed-out header, hidden private navigation and
   no old email/name/profile left on the page. Reload: still signed out.
2. Reopen the already-used email link and press the button. It must show a readable recovery
   message and the sign-in forms, without a blank page, exposed token or permanent spinner.
3. Wait at least one minute before requesting a replacement. Open the new link in a different
   browser: the button signs that browser in, and it lands on the home page.
4. Also test a genuinely expired link if practical. The exact expiration is a project setting,
   not a timer introduced by this PR. An email that never arrives is an SMTP/rate-limit/dashboard
   investigation, not proof that the callback code is broken.

### 3. Refresh a changed role (owner-controlled scratch project/account only)

1. With a dedicated account that has `admin` access, open a protected admin placeholder.
2. Using the project's authorized administration path, remove that account's `admin` role. Do not
   change a real member's role or remove your only administrator just to run a test.
3. Click **Refresh my access**. Admin navigation should disappear and the currently open protected
   route should say **You do not have access**. Restore the test role if needed and refresh again.
4. With a signed-in account, temporarily disconnect the network and try refreshing. A failure must
   be actionable, must not claim success, and must not restore another account's cached details.

## Offline and browser checks

```sh
python3 scripts/run_js_tests.py
python3 scripts/run_async_js_tests.py
osascript -l JavaScript scripts/run_session_tests.jxa.js
python3 -m unittest discover -s tests -q
python3 scripts/check_site.py
python3 scripts/check_no_build.py
python3 scripts/check_secrets.py
python3 scripts/build_migrations.py --check
python3 scripts/check_sql.py
python3 scripts/check_seed.py
```

Open `/app/tests/` and expect a **PASS** page title with no failures. Browser tests use injected
Auth/session doubles: no real emails, SDK/CDN requests or profile/database queries. Also inspect
the sign-in form at 360px width, keyboard focus, Enter submission and error announcements.
JavaScriptCore checks run logic and deterministic async doubles, not browser DOM parsing or
native module loading. Passing these checks does not certify SMTP, production RLS, app hosting
or a real login. Record those manual results separately before merging.
