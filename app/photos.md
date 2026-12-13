# Photos and photographers

The owner's ask of 2026-12-10: some people should be able to put photos into the galleries
themselves. Until now the owner was sent a shared folder and had each album added by a pull
request (see [R2_MEDIA.md](../R2_MEDIA.md)).

This is being built in steps. **Step 1: who is a photographer. Step 2: the gallery's albums in
the database** ([migration 0019](../supabase/0019-gallery-albums.md)). **Step 3: the albums on
the Photos page. Step 4: links for putting photos into the media bucket**
([migration 0020](../supabase/0020-gallery-uploads.md)). **Step 5: an album's own page, where
photos are uploaded. Step 6, here: removing photos, choosing an album's cover, and the photo
credit** ([migration 0021](../supabase/0021-gallery-removal.md)). Next, the public gallery reads
its albums from the database.

## The switch

`PHOTOGRAPHERS_ENABLED` in `config.js` is **`true`** since December 11, 2026: the pages below are
shown. Switched off, there is no page at their addresses, no entry in the menu and no link to
them; the database has the role either way ([migration 0018](../supabase/0018-photographers.md)).
The pages belong to the session screens and need them on.

Uploading has a switch of its own in the database: without the row of `gallery_storage` and the
key in the project's Vault, an album's page says "Uploading is not switched on yet"
([migration 0020](../supabase/0020-gallery-uploads.md), section 4). Production has both since
December 11, 2026.

## The role

`photographer` is a club-wide role, like `admin`: it is in the account's row, and in its token
once the token is refreshed.

- **A member asks**, on the Photos page, with a line for the admins if they like.
- **An admin answers** on the Photographers page: Approve or Decline.
- **Or an admin makes someone a photographer directly**, by finding their account.
- **An admin can take the role away.** The person may then ask again.
- A request that was declined is not asked again by the member. An admin can still give the role.
- **An admin may do what photographers do** without holding the role.

What a photographer may do follows the account's row, so an approval and a removal count at
once. The menu follows the token: Photos appears in it after "Refresh my access" at the bottom
of any page, after signing in again, or within the hour.

## Screens

| Address | For | What it shows |
|---|---|---|
| `#/photos` | Every signed-in account | Where the account stands. Not asked yet: what photographers do, a line for the admins (optional, 300 characters), **Ask to be a photographer**. Waiting: "Your request is waiting for an admin." and the day it was asked. Declined: that an admin can still decide. A photographer, or an admin: that they may, and under it **the albums** (below) |
| `#/photos/<album>` | Photographers and admins | One album: its photos, and **Add photos** (below) |
| `#/admin/photographers` | Admins | **Requests**, the longest waiting first, each with the person's name, what they wrote and when, and Approve / Decline. **Current photographers**, with Remove photographer. **Make someone a photographer**: the account search of the Admins page |

Ways in: Photos is in the menu of a photographer and of an admin. Any other member reaches it
from the line at the end of My identity. Admins find Photographers among the links on Manage
sessions, and from the Photos page.

## The albums

For a photographer and for an admin the Photos page holds the albums, in two lists.

- **Yours to change**: the albums the account may change, drafts first. For a photographer these
  are the albums they created; for an admin, every album a photographer created.
- **On the site**: the other published albums. They are listed because photos can be added to
  them. The 19 albums from before the database are here for everyone: their pages are part of
  the site's code, and their details are not changed on this page.

Every album has **Open album**, which leads to the album's own page.

| Button | What it does |
|---|---|
| **New album** | A form: title, day (from 1990, not after tomorrow), competition (optional), photo credit (optional). Above them, **Game (optional)** offers the club's games, and choosing one fills in the first three; see below. The album is created as a **draft**: only its photographer and the admins see it |
| **Edit** | The same form, holding the album's details. The album's address stays as it is |
| **Publish** | Shown once the album has a photo. Asks first. Everyone can then see the album |
| **Take down** | Asks first. The album is a draft again; its photos are kept |
| **Delete** | Shown while the album has no photos. Asks first |

A change is sent with the version of the album the page last read. When somebody else changed
the album in the meantime the database refuses it, and the page reads the list again and says
so. A change that was confirmed is put on the page without reading the list again.

An album's cover is drawn from `MEDIA_BASE_URL` in `config.js`: the media bucket, as the public
site reads it.

### The game of a new album

The form of a new album offers the club's games up to today, the latest first: every game of
the season that the schedules of the public site hold (`FIXTURE_SOURCES` in `config.js`:
`data/nccsf.json`, `data/swpl.json`; the files the drafts screen reads the coming games from),
at most sixty. A photographer chooses the game and presses **Create album**:

| Field | Filled with |
|---|---|
| Title | `CalBlue vs <the other team>`, as the albums of before are titled |
| Day | The day of the game |
| Competition | As the schedule names it. A league game of the SWPL file, which that file only calls "League", gets `<year> SWPL Pacific Premier League` |

Once a game is chosen, the three fields are folded into one line that says what was filled in.
**Change the details** shows them again, filled in; so does "Type the details yourself". The
photo credit stays on show: it is the photographer's to write. Nothing else is kept of the
choice: an album has a title, a day and a competition, and no link to a game.

When the page already lists an album of that day whose title names the other team, the line
says "This game already has an album" and leads to it: photos of the same game belong into one
album, and every photographer may add photos to a published album. A second album can still be
created.

Why it is there: the news feed links a result to the album of its game when the album has the
game's day and the other team's name in its title after " vs " (`scripts/build_news.py`). A
title typed another way still gives the album its own card in the news; only the link from the
result is missing. The competition says where the album stands on the public gallery page: in
the section of that competition, among its albums by its day. A competition the page has no
section for gets one, named after it; an album without a competition stands in a first section,
"Latest albums" ([R2_MEDIA.md](../R2_MEDIA.md)).

Without a game in the schedules, or when they cannot be read, the form has no such field and
says nothing about it. The form that changes an album never has it.

## An album's page: adding photos

The page shows the album's title, day, competition, whether it is a draft, and its photos as a
grid of small copies, each with its number. A photographer opens every published album and their
own drafts; an admin opens every album.

**Add photos** opens the device's file chooser (several files at once; photos can also be
dropped onto the page). Then, for each photo:

1. **It is made ready in the browser.** A JPEG keeps its picture data byte for byte: the same
   pixels, the same quality, the same size. What is beside the picture is left out: where and
   when it was taken, the camera and its owner, comments, a preview, and anything a phone appends
   after the picture. Two things beside the picture are kept, because the picture is wrong
   without them: which way up it is, and its colour profile. A picture of another kind (a PNG)
   is saved as a JPEG of the same size. A small copy is drawn for the pages that show many
   photos: its longer side is at most 1200.
2. **The database gives it a number and two links** (migration 0020).
3. **The browser puts the two copies straight into the media bucket**, the small one first.
4. **The database is told that it arrived.** The photo joins the page.

Photos go three at a time. Each file has a line in the list: waiting, getting ready, uploading
with its progress, added as photo N, or why it was not added. A file that was not added can be
tried again or taken off the list. **The page must stay open until the photos are added**; the
browser asks before the window is closed in the middle.

| The page says | When |
|---|---|
| This is not a photo this browser can read | The file is not a picture, or a kind this browser does not read (on most browsers: HEIC). Save it as a JPEG |
| This photo is over 40 MB | The bucket takes up to 40 MB a photo |
| This picture is too large to convert here | A picture that is not a JPEG and has more than 16 million pixels |
| The upload did not get through | The connection failed twice. Try again |
| Uploading is not switched on yet | The database has no bucket and no key. Nothing is offered |
| Photos that were started here and never arrived | Numbers given out more than twenty minutes ago whose photos never came. **Clear them** gives the numbers up |

A photo's number is never given twice. A photo that was not added leaves its number unused.

**The bucket must allow it.** A browser may put a photo into the bucket only if the bucket's CORS
rule allows `PUT` with the header `content-type` from the app's address, and delete one only if
it allows `DELETE`. The production bucket has that rule since 2026-12-11.

## An album's page: photos from a Google Drive folder

Under **Add photos** the page has a field: **Or add photos from a Google Drive folder**. The
photographer shares the folder with "Anyone with the link" in Drive, pastes its link, and presses
**Import**. The page then only asks: an importer outside the browser puts the folder's photos
into the album ([R2_MEDIA.md](../R2_MEDIA.md), migration 0022). **The page may be closed.**

- **Only the folder's id leaves the page.** `galleryFolder` reads it out of the link as Drive's
  Share gives it (`…/drive/folders/<id>?usp=sharing`, with `/u/0/`, `open?id=`, and a resource
  key where an older link carries one). A link to one file, and anything that is not a link to a
  Drive folder, is refused at the field, with what to paste instead.
- **When it starts.** The database starts the importer at the moment the import is asked for
  (migration 0023): on 2026-12-11 the importer had an import 21 seconds after it was asked
  for, and put the folder's 159 photos (1.3 GB) into the album in 7 minutes. The page says
  "usually within a minute" and "a hundred photos take about five minutes". An import that
  still waits after five minutes was not started (GitHub did not take the request, or is slow):
  the page says to stop it and import again, which asks GitHub again.
- **How the import stands** is shown in the same place: waiting to start; reading the folder;
  N of M added so far; done, with how many photos were added, how many the album had already,
  and each file that was not added with the reason; failed, with why and what to do; stopped.
  While an import waits or is at work the page reads this every fifteen seconds, and **Refresh**
  reads it at once. Photos the import adds join the page.
- **One import an album at a time.** While one waits or is at work the field is away, and
  whoever asked for it, or an admin, can **Stop the import**. What it added stays.
- **Pasted again**, a folder adds only what the album does not hold yet.
- An import that is over stays on the page for a week.
- The photos are the photographer's own, as if they had uploaded them: they may remove them, and
  the album's photo credit names them.

The field is there only where the database says importing is set up. Where it is not (the
importer's token is not set, or the database is from before migration 0022) the page is as it is
without it.

**In the form of a new album** the same link can be pasted, into **Google Drive folder
(optional)**. **Create album** then creates the album, asks for the folder's photos, and opens
the album's page, which says how they are coming. So an album from a game and a Drive folder
takes: New album, choose the game, paste the link, Create album. A link that cannot be used is
refused at its field before anything is created. When the album was created and its folder
could not be asked for, the page says so, and the album's own page takes the link again.

| The page says | When |
|---|---|
| That is a link to one file | The link is to a file or a document, not to a folder |
| That is not a link to a Google Drive folder | Anything else: open the folder in Drive, Share, Copy link |
| This album already has an import under way | Somebody asked a moment before |
| You have three imports under way | An account has three at a time |
| The folder could not be opened | It is not shared with "Anyone with the link", or it is gone |
| Google Drive did not answer | Drive refused the importer or was not reached. Import again later |
| a folder: what is inside a folder is not imported | Only the folder's own files are taken |
| not a photo / over 40 MB / could not be converted / could not be read / could not be stored | Why one file was not added |

## An album's page: removing photos, the cover, the credit

**Tap a photo to select it.** Several can be selected. What can be done with the selection
stands above the photos:

| Button | Offered when | What it does |
|---|---|---|
| **Use as cover** | One photo is selected, and the album is the caller's to change | The album shows that photo on its card and in the gallery. Without a chosen cover an album shows its first photo |
| **Remove** | Every selected photo is the caller's to remove: a photographer's own uploads, and for an admin any photo | Asks first. Then the photos are hidden at once, their files are deleted from the bucket, and their numbers are never given again |
| **Clear selection** | Always | |

A removal cannot be undone. It takes three steps, as an upload does: the database hides the
photos and gives a link for each file, the browser deletes the files through the links, and the
database then forgets the photos. If the browser stops in between, the photos stay hidden, and
the page says **Photos that are hidden and whose files are still to delete**, with **Finish
removing**.

| The page says | When |
|---|---|
| A published album keeps at least one photo | The selection is every photo of a published album. Take the album down first, on the Photos page |
| A photo is removed by whoever uploaded it, or by an admin | The selection holds somebody else's photo: Remove is not offered |
| Photos removed: N. Still to finish: M | A file could not be deleted. Finish removing tries again |

**The photo credit.** An album says who its photos are by, on its card and on its page: "Photos
by …". Unless a credit is written, it is the people who uploaded the photos the album shows, by
the names they have on the club's lists, whoever uploaded first named first. The album's form
has **Photo credit (optional)** for writing another one, for photos somebody else took. An empty
field gives the uploaders' names again. The 19 albums of before have no credit.

## Code

- `js/photographers.js`: the service (`status`, `request`, `list`, `set`, `decline`). It calls
  the five functions of migration 0018 and reads each answer strictly. No imports, so the
  command-line runner loads it on its own.
- `views/photos.js`, `views/photographers.js`: the two pages. The second takes the Admins
  page's service as `accounts`, for its search.
- `js/gallery.js`: the album service (`list`, `create`, `save`, `publish`, `remove`, and for an
  album's photos `photos`, `reserve`, `confirm`, `removePhotos`, `forgetPhotos`). It calls four
  functions of migration 0019, three of migration 0020 and two of migration 0021, and reads each
  answer strictly: a link is accepted only if it names the photo it was asked for and is signed.
  It sends an album's version back as the database wrote it. No imports. For a shared Drive
  folder: `galleryFolder` (the folder a pasted link names), `galleryCleanImports`, and the
  service's `imports`, `requestImport` and `stopImport`, which call three functions of
  migration 0022.
- `js/photo-files.js`: a chosen file made ready. `photoJpeg` reads a JPEG's bytes and says which
  to keep; `photoPrepare` gives the two copies. The first half needs no browser.
- `js/photo-upload.js`: the queue. It asks for numbers, puts the copies, confirms, and keeps each
  file's state. `removeAlbumPhotos` removes photos twenty at a time: hidden, files deleted,
  forgotten. No imports.
- `views/album.js`: an album's page: the upload, the selection, the removal and the cover, and
  the field for a Drive folder's link with how its import stands (`albumImportLines`).
- `views/albums.js`: the albums, drawn into the Photos page for whoever may do what
  photographers do. `loadGames` gives the form of a new album the club's games:
  `galleryLoadGames` and `galleryGames` in `js/gallery.js`.
- `js/layout.js`: `PHOTOS_NAV_ITEM`, in the menu when `photographersEnabled`.
- `js/admins.js`: the Admins page accepts an account whose roles include `photographer`.

## Tests

- `tests/photographers.logic.js` (shared with the command line): what the service sends and
  accepts, every refusal, one change at a time.
- `tests/photos.test.js`, `tests/photographers.test.js`: the two pages in every state.
- `tests/sessions.app.test.js`: switched off there is no page, no menu entry and no link;
  switched on, who reaches which page.
- `scripts/run_db_tests.py contract`: the database's real answers to the five functions go
  through the service (twelve calls).
- `tests/gallery.logic.js` (shared with the command line): what the album service sends and
  accepts, every refusal, one change at a time. `tests/albums.test.js`: the albums on the page:
  the two lists, the form, each question, each refusal.
- `scripts/run_db_tests.py contract`: six calls for the albums: a photographer reads the list,
  creates an album, changes it, asks to take the draft down, reads the list again, deletes it.
  Publishing needs a photo, so its real answer joins the contract with the upload.
- `tests/photo-files.logic.js` (shared with the command line): invented JPEGs, built byte by
  byte: what is kept, what is left out, which way up, and what is no JPEG at all.
  `tests/album.test.js` makes real pictures in the browser and has them made ready.
- `tests/photo-upload.logic.js` (shared): the queue: the order of its calls, a file that cannot
  be made ready, a copy that does not arrive, a refusal of the database, a confirmation that
  does not come.
- `tests/album.test.js`: the album's page in every state.
- `scripts/run_db_tests.py contract`: four calls for an album's photos: a photographer reads the
  photos of an album of before, is given a number and two links, says that the photo arrived,
  and reads the photos again. The links are signed for an invented bucket; nothing is sent.
- Removing, the cover and the credit: `tests/gallery.logic.js` and `tests/photo-upload.logic.js`
  (what is sent, what a link that deletes must be, a file that cannot be deleted, a refusal in
  the middle); `tests/album.test.js` (the selection, the question, each refusal, finishing a
  removal, the cover); `tests/albums.test.js` (the credit on the card and in the form).
- `scripts/run_db_tests.py contract`: four calls more: a photographer removes the photo they put
  in, reads the photos again while it is hidden, finishes the removal, and writes a credit.
- Photos from a Drive folder: `tests/gallery.logic.js` (which links name a folder, and which do
  not; how an album's imports are read; what is sent and every refusal); `tests/album.test.js`
  (where the field is offered, what is refused at it, an import from asking to its end with the
  photos joining the page, stopping, each refusal, each sentence); `tests/albums.test.js` (the
  link in the form of a new album: where the field is, what is refused, what is sent, the page
  that opens).
- `scripts/run_db_tests.py contract`: four calls more: a photographer reads an album's imports,
  asks for one, reads them again, and stops it. No importer runs.
- `supabase/tests/0018_photographers_smoke.sql`: who may do what, on a real database.

## Not in this step

HEIC photos chosen in a browser that does not read them (the importer reads HEIC from a Drive
folder), video, captions and reordering. A member is not told by email when their request
is answered: they see it on the Photos page.
