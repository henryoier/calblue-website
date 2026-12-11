# Photos and photographers

The owner's ask of 2026-12-10: some people should be able to put photos into the galleries
themselves. Until now the owner was sent a shared folder and had each album added by a pull
request (see [R2_MEDIA.md](../R2_MEDIA.md)).

This is being built in steps. **Step 1: who is a photographer. Step 2: the gallery's albums in
the database** ([migration 0019](../supabase/0019-gallery-albums.md)). **Step 3, here: the albums
on the Photos page.** Uploading comes next, and then the public gallery reads its albums from
the database.

## The switch

`PHOTOGRAPHERS_ENABLED` in `config.js` is **`false`**. The pages below are built and tested, and
are not shown: until a photographer has something to do, asking for the role would get a member
nothing. Switching it on shows the pages; the database has the role either way
([migration 0018](../supabase/0018-photographers.md)). The pages belong to the session screens
and need them on.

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
| `#/admin/photographers` | Admins | **Requests**, the longest waiting first, each with the person's name, what they wrote and when, and Approve / Decline. **Current photographers**, with Remove photographer. **Make someone a photographer**: the account search of the Admins page |

Ways in: Photos is in the menu of a photographer and of an admin. Any other member reaches it
from the line at the end of My identity. Admins find Photographers among the links on Manage
sessions, and from the Photos page.

## The albums

For a photographer and for an admin the Photos page holds the albums, in two lists.

- **Yours to change**: the albums the account may change, drafts first. For a photographer these
  are the albums they created; for an admin, every album a photographer created.
- **On the site**: the other published albums. They are listed because photos can be added to
  them (with the next step). The 19 albums from before the database are here for everyone: their
  pages are part of the site's code, and they are not changed on this page.

| Button | What it does |
|---|---|
| **New album** | A form: title, day (from 1990, not after tomorrow), competition (optional). The album is created as a **draft**: only its photographer and the admins see it |
| **Edit** | The same form, holding the album's details. The album's address stays as it is |
| **Publish** | Shown once the album has a photo. Asks first. Everyone can then see the album |
| **Take down** | Asks first. The album is a draft again; its photos are kept |
| **Delete** | Shown while the album has no photos. Asks first |

A change is sent with the version of the album the page last read. When somebody else changed
the album in the meantime the database refuses it, and the page reads the list again and says
so. A change that was confirmed is put on the page without reading the list again.

An album's cover is drawn from `MEDIA_BASE_URL` in `config.js`: the media bucket, as the public
site reads it.

## Code

- `js/photographers.js`: the service (`status`, `request`, `list`, `set`, `decline`). It calls
  the five functions of migration 0018 and reads each answer strictly. No imports, so the
  command-line runner loads it on its own.
- `views/photos.js`, `views/photographers.js`: the two pages. The second takes the Admins
  page's service as `accounts`, for its search.
- `js/gallery.js`: the album service (`list`, `create`, `save`, `publish`, `remove`). It calls
  four functions of migration 0019 and reads each answer strictly. It sends an album's version
  back as the database wrote it. No imports.
- `views/albums.js`: the albums, drawn into the Photos page for whoever may do what
  photographers do.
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
- `supabase/tests/0018_photographers_smoke.sql`: who may do what, on a real database.

## Not in this step

Uploading and removing photos, and choosing an album's cover (the service can; the page has no
button for it until an album's photos are shown). A member is not told by email when their
request is answered: they see it on the Photos page.
