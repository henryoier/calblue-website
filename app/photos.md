# Photos and photographers

The owner's ask of 2026-12-10: some people should be able to put photos into the galleries
themselves. Until now the owner was sent a shared folder and had each album added by a pull
request (see [R2_MEDIA.md](../R2_MEDIA.md)).

This is being built in steps. **Step 1, here: who is a photographer.** Creating albums and
uploading come next, and this page grows with them.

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
| `#/photos` | Every signed-in account | Where the account stands. Not asked yet: what photographers do, a line for the admins (optional, 300 characters), **Ask to be a photographer**. Waiting: "Your request is waiting for an admin." and the day it was asked. Declined: that an admin can still decide. A photographer, or an admin: that they may |
| `#/admin/photographers` | Admins | **Requests**, the longest waiting first, each with the person's name, what they wrote and when, and Approve / Decline. **Current photographers**, with Remove photographer. **Make someone a photographer**: the account search of the Admins page |

Ways in: Photos is in the menu of a photographer and of an admin. Any other member reaches it
from the line at the end of My identity. Admins find Photographers among the links on Manage
sessions, and from the Photos page.

## Code

- `js/photographers.js`: the service (`status`, `request`, `list`, `set`, `decline`). It calls
  the five functions of migration 0018 and reads each answer strictly. No imports, so the
  command-line runner loads it on its own.
- `views/photos.js`, `views/photographers.js`: the two pages. The second takes the Admins
  page's service as `accounts`, for its search.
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
- `supabase/tests/0018_photographers_smoke.sql`: who may do what, on a real database.

## Not in this step

Albums, uploading, publishing and removing photos. A member is not told by email when their
request is answered: they see it on the Photos page.
