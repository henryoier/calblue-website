# Migration 0010: a player's own picture, Chinese name and contact

An identity could show one picture: the league's small photo of a linked player. It had no place
for the name teammates know a person by, or for how to reach them. Migration 0010 adds four
optional things to an identity: a picture of its own, a Chinese name, a WeChat ID and a phone
number.

It adds four columns to `players`, each with its rule, one helper function that no API role may
call, and replaces the body of the released `session_detail`. It creates no table, policy,
trigger, role, account or data, and grants nothing. Migrations 0001–0009 stay byte-for-byte
unchanged. Source: section 17 of `docs/design/schema.sql`; generated output:
[0010_player_details.sql](migrations/0010_player_details.sql). The app's side is in
[app/identity.md](../app/identity.md).

**Order:** 0010 needs 0007, which created `list_photo_url` and the released body of
`session_detail` that it replaces. It is written to follow 0009.

## What it adds

| Column | What it holds | Rule |
|---|---|---|
| `avatar` | The player's own picture, a small JPEG as a data address | At most 12000 characters (about 9 KB); `data:image/jpeg;base64,` and nothing else |
| `chinese_name` | A Chinese name | 1 to 40 characters, trimmed, on one line |
| `wechat_id` | A WeChat ID | 1 to 40 characters, trimmed, on one line |
| `phone` | A phone number | 5 to 40 digits, spaces and `+ ( ) . -` |

All four may be empty. They are written through the table, as an identity's name is. Row-level
security already limits a write to the account itself, the guardian of a child's identity, and
the admins; this migration changes no policy and no privilege.

The picture is kept in the row, so that a list is one answer from the database and needs no file
storage. The app scales a chosen photo down to 128 by 128 before it is sent.

## Who sees what

| | Sees |
|---|---|
| Anyone who reads a session's list or waitlist (`session_detail`), signed in or not | Each name's picture and Chinese name |
| The account itself, a child's guardian, the admins (the table, under row-level security) | All four |
| Anyone else | Neither the WeChat ID nor the phone number: no list and no function returns them |

On a session's list and its waitlist, `photo_url` is now the picture a list may show for that
player: their own, else the league's small photo of them, else nothing (`list_player_photo`).
Each name there also carries `chinese_name`. The check-in roster in the same answer is as it was
(the league's photo, no Chinese name): the app draws it without pictures, so it does not carry
them a second time. Nothing else in `session_detail` differs, and its privileges stay as 0006
left them. `league_links` still answers with the league's photo.

## 1. Preflight, read-only

Applying a migration is the owner's action. Use the project's `postgres` owner session. Run this
with 0001–0009 installed. All three values must be `true`.

```sql
select
  current_user = 'postgres' as owner_session,
  to_regprocedure('public.list_photo_url(text)') is not null
    and to_regprocedure('public.session_detail(uuid,text)') is not null
    and position('new.date_of_birth is distinct from old.date_of_birth'
      in pg_catalog.pg_get_functiondef(to_regprocedure('public.guard_verification()'))) > 0 as released_0009_ready,
  to_regprocedure('public.list_player_photo(text,text)') is null
    and not exists (select 1 from information_schema.columns c
      where c.table_schema = 'public' and c.table_name = 'players'
        and c.column_name in ('avatar', 'chinese_name', 'wechat_id', 'phone')) as migration_0010_not_installed;
```

## 2. Apply once, then check what was installed

Run the **whole** unchanged `0010_player_details.sql` once. Its BEGIN/COMMIT makes the
installation atomic: an error leaves nothing behind. Do not rerun 0001–0009.

Then run this. All five values must be `true`.

```sql
select
  (select count(*) = 4 and bool_and(c.data_type = 'text' and c.is_nullable = 'YES' and c.column_default is null)
     from information_schema.columns c
    where c.table_schema = 'public' and c.table_name = 'players'
      and c.column_name in ('avatar', 'chinese_name', 'wechat_id', 'phone')) as four_columns_that_may_be_empty,
  (select count(*) from pg_catalog.pg_constraint k
    where k.conrelid = to_regclass('public.players') and k.contype = 'c'
      and k.conname in ('players_avatar_format', 'players_chinese_name_format',
                        'players_wechat_id_format', 'players_phone_format')) = 4 as each_has_its_rule,
  (select p.prosecdef from pg_catalog.pg_proc p where p.oid = to_regprocedure('public.list_player_photo(text,text)'))
    and not has_function_privilege('anon', 'public.list_player_photo(text,text)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.list_player_photo(text,text)', 'EXECUTE')
    as no_api_role_may_call_the_helper,
  position('public.list_player_photo(pl.avatar, pl.photo_url)'
    in pg_catalog.pg_get_functiondef(to_regprocedure('public.session_detail(uuid,text)'))) > 0
    and has_function_privilege('anon', 'public.session_detail(uuid,text)', 'EXECUTE')
    and has_function_privilege('authenticated', 'public.session_detail(uuid,text)', 'EXECUTE')
    as lists_show_the_picture_and_keep_their_privileges,
  not has_column_privilege('anon', 'public.players', 'wechat_id', 'SELECT')
    and not has_column_privilege('anon', 'public.players', 'phone', 'SELECT')
    and not has_column_privilege('anon', 'public.players', 'avatar', 'UPDATE') as a_visitor_still_has_no_access_to_the_table;
```

## 3. Check behaviour on the scratch project

CI already runs the script below on every pull request, against a throwaway database inside the
runner (workflow "Check database migrations"). Running it on the scratch project as well proves
the hosted project behaves the same.

The scratch project must be idle, with every business table empty and at most one bootstrap admin
account. The script rolls everything back.

Run the complete [0010_player_details_smoke.sql](tests/0010_player_details_smoke.sql). Expected
last notice: `0010 player details smoke passed; rolling back.`

Never run it on the production project: it inserts and rolls back synthetic accounts.

## 4. Production comes before the app

The app's My identity page reads the four columns. **Apply 0010 to the production project before
the app that reads them is deployed**: against a database without the columns, that page cannot
load an identity. The other order is safe: the app from before 0010 does not ask for the columns,
shows no picture it does not know, and ignores the Chinese name on a list.

## Boundaries

- A picture is at most 12000 characters and travels inside every answer that lists the player.
  Twelve of the site's own photographs, made into pictures the same way, came to between 5,600 and
  10,400 characters, 7,500 in the middle. A full session of 44 players who all have one adds about
  330 KB to that answer, and at most 530 KB. If pictures become common, the next step is file
  storage and an address in the row.
- No screen shows an admin a player's WeChat ID or phone number yet. The database lets an admin
  read them, as an admin reads any player.
- Nothing checks that a WeChat ID exists or that a phone number can be called.
- A picture is whatever its owner chose. Nothing reviews it, and an admin can take it away by
  clearing the column.
