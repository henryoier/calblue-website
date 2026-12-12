"""Offline contracts for migration 0019 (the gallery's albums and their photos, in the database).

These tests read text. They do not run PostgreSQL: what the functions do is proved by
supabase/tests/0019_gallery_albums_smoke.sql and scripts/run_db_tests.py against a throwaway
database in CI.
"""

import datetime
import hashlib
from pathlib import Path
import re
import unittest

from scripts import build_migrations, check_sql


ROOT = Path(__file__).resolve().parents[1]
NAME = "0019_gallery_albums.sql"
FORBIDDEN = "    raise exception 'gallery_forbidden' using errcode = '42501';\n  end if;\n"
CALLER = "  if auth.uid() is null or public.is_photographer() is not true then\n" + FORBIDDEN
SIGNED_IN = "  if auth.uid() is null then\n" + FORBIDDEN
LOCKED = "  select a.* into previous from public.gallery_albums a where a.id = p_album for update;\n"
GONE = "  if not found then\n    raise exception 'gallery_conflict' using errcode = 'P0001';\n  end if;\n"
RIGHT = "  if previous.legacy or public.gallery_editor(previous.created_by) is not true then\n" + FORBIDDEN
SEEN = ("  if previous.updated_at is distinct from p_expected_updated_at then\n"
        "    raise exception 'gallery_conflict' using errcode = 'P0001';\n  end if;\n")
# What every change to one album checks first, in this order.
GATE = LOCKED + GONE + RIGHT + SEEN
# The line that follows the gate in each of the three functions that change an album.
AFTER = {"save": "  if new_cover is not null and not exists (select 1 from public.gallery_photos p\n",
         "publish": "  if p_published and not exists (select 1 from public.gallery_photos p\n",
         "delete": "  if exists (select 1 from public.gallery_photos p where p.album_id = p_album) then\n"}
EMPTY = ("  if p_published and not exists (select 1 from public.gallery_photos p\n"
         "      where p.album_id = p_album and p.status = 'ready') then\n"
         "    raise exception 'gallery_empty' using errcode = 'P0001';\n  end if;\n")
NOT_EMPTY = ("  if exists (select 1 from public.gallery_photos p where p.album_id = p_album) then\n"
             "    raise exception 'gallery_not_empty' using errcode = 'P0001';\n  end if;\n")
DELETE = "  delete from public.gallery_albums a where a.id = p_album and a.updated_at = p_expected_updated_at;\n"
CREATE = ("    insert into public.gallery_albums (slug, title, competition, played_on, created_by)\n"
          "    values (candidate, new_title, new_competition, new_day, auth.uid())\n")
EDITOR = "       and ('admin' = any(p.roles) or ('photographer' = any(p.roles) and p.id = p_created_by)))"
OPEN = ("list_gallery_albums()", "gallery_album(text)")
CALLS = ("list_gallery_albums_to_manage()", "save_gallery_album(uuid, timestamptz, jsonb)",
         "set_gallery_album_published(uuid, timestamptz, boolean)", "delete_gallery_album(uuid, timestamptz)")
HELPERS = ("gallery_editor(uuid)", "gallery_album_json(uuid)", "gallery_album_managed(uuid)")
UPDATE_TRIGGER = ("create trigger audit_gallery_albums after update on public.gallery_albums\n"
                  "  for each row when ((old.title, old.competition, old.played_on, old.cover_number, old.published_at)\n"
                  "                     is distinct from (new.title, new.competition, new.played_on, new.cover_number, new.published_at))\n"
                  "  execute function public.audit_row();\n")
DELETE_TRIGGER = ("create trigger audit_gallery_albums_deleted after delete on public.gallery_albums\n"
                  "  for each row execute function public.audit_row();\n")
ROW = re.compile(r"^  \('([a-z0-9-]+)', '([^']+)', '([^']+)', date '(\d{4}-\d{2}-\d{2})', (\d+), true, (\d+), now\(\)\)[,;]$", re.M)


def function_body(sql, name):
    """The body of one function in a migration, as written; the last one of that name."""
    scan = check_sql.scan_sql(sql)
    found = None
    for start, end, statement in check_sql.statements(scan):
        function = check_sql.matches(check_sql.FUNCTION, statement)
        if function and function[1] == name:
            found = next(body for position, _, body in scan.bodies if start <= position < end)
    if found is None:
        raise AssertionError(f"no {name}() in the migration")
    return found


class GalleryAlbumsArtifactTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.all = {path.name: path.read_text(encoding="utf-8")
                   for path in (ROOT / "supabase/migrations").glob("*.sql")}
        cls.sql = cls.all[NAME]

    def problems(self, old, new):
        """Structural findings for 0019 after one textual change to it."""
        self.assertEqual(self.sql.count(old), 1, "the text this test changes is not in the migration exactly once: " + old[:70])
        changed = dict(self.all)
        changed[NAME] = self.sql.replace(old, new)
        return [problem for problem in check_sql.check_migrations(changed) if problem.startswith(NAME)]

    def test_earlier_migrations_are_byte_identical(self):
        earlier = {
            "0001_core.sql": "140466986aa886b33767c951fbe5f265884d4bde6e44484e94a77599badb2668",
            "0003_rls.sql": "f20c2464f946f6c7209142120a8618330a65d3dc4ba4efc0af622088c3b9946b",
            "0018_photographers.sql": "c906f7876ef6b58fc7a15a9691913f62dd121bfaea4580a21ad42a5daf4c4450",
        }
        for name, digest in earlier.items():
            with self.subTest(name=name):
                self.assertEqual(hashlib.sha256((ROOT / "supabase/migrations" / name).read_bytes()).hexdigest(), digest)

    def test_generator_and_linter_agree_on_twenty_three_migrations(self):
        generated = build_migrations.build()
        self.assertEqual(tuple(generated), check_sql.LANDED_TARGETS)
        self.assertEqual(len(generated), 23)
        self.assertEqual(generated[NAME], self.sql)
        self.assertEqual(build_migrations.PLAN[NAME][1], [26])
        self.assertEqual(check_sql.check_migrations(generated), [])

    def test_the_migration_holds_two_tables_nine_functions_the_albums_of_before_and_two_triggers(self):
        scan = check_sql.scan_sql(self.sql)
        statements = [re.sub(r"\s+", " ", statement.strip()) for _, _, statement in check_sql.statements(scan)]
        kinds = [re.split(r"[(]| returns | from | to ", statement)[0].strip().lower() for statement in statements]
        self.assertEqual(kinds, [
            "begin",
            "create table public.gallery_albums", "alter table public.gallery_albums enable row level security",
            "revoke all on table public.gallery_albums",
            "create table public.gallery_photos", "alter table public.gallery_photos enable row level security",
            "revoke all on table public.gallery_photos",
            "create function public.gallery_editor", "create function public.gallery_album_json",
            "create function public.gallery_album_managed", "create function public.list_gallery_albums",
            "create function public.gallery_album", "create function public.list_gallery_albums_to_manage",
            "create function public.save_gallery_album", "create function public.set_gallery_album_published",
            "create function public.delete_gallery_album",
            *["revoke all on function public." + name.split("(")[0] for name in (*HELPERS, *OPEN, *CALLS)],
            *["grant execute on function public." + name.split("(")[0] for name in (*OPEN, *CALLS)],
            "insert into public.gallery_albums", "insert into public.gallery_photos",
            "create trigger audit_gallery_albums after update on public.gallery_albums for each row when",
            "create trigger audit_gallery_albums_deleted after delete on public.gallery_albums for each row execute function public.audit_row",
            "commit"])
        for name in (*HELPERS, *OPEN, *CALLS):
            self.assertEqual(self.sql.count(f"revoke all on function public.{name} from public, anon, authenticated;"), 1, name)
        for name in OPEN:
            self.assertEqual(self.sql.count(f"grant execute on function public.{name} to anon, authenticated;"), 1, name)
        for name in CALLS:
            self.assertEqual(self.sql.count(f"grant execute on function public.{name} to authenticated;"), 1, name)
        self.assertEqual(self.sql.count(UPDATE_TRIGGER), 1)
        self.assertEqual(self.sql.count(DELETE_TRIGGER), 1)
        self.assertEqual(check_sql.GALLERY_CONTRACT["replaced"], {})
        # It replaces nothing released, creates no policy or index, and gives a visitor the two reads only.
        code = scan.comments_removed.lower()
        for word in ("create or replace", "create policy", "create index", "drop function", "drop table", "alter function",
                     "security invoker", " to public", "truncate", "public.profiles set", "auth.users"):
            self.assertNotIn(word, code, word)
        self.assertEqual(code.count(" to anon"), 2)
        # The audit log is written after the albums of before are listed, so listing them is no entry in it.
        self.assertLess(self.sql.index("insert into public.gallery_photos (album_id, number, status)"), self.sql.index(UPDATE_TRIGGER))

    def test_the_tables_keep_a_folder_and_a_number_for_good(self):
        albums = self.sql[self.sql.index("create table public.gallery_albums ("):self.sql.index("alter table public.gallery_albums enable")]
        photos = self.sql[self.sql.index("create table public.gallery_photos ("):self.sql.index("alter table public.gallery_photos enable")]
        for needle in ("slug         text not null unique", "check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) between 2 and 80)",
                       "title        text not null check (char_length(title) between 1 and 120)", "played_on    date not null",
                       "published_at timestamptz,", "legacy       boolean not null default false",
                       "next_number  integer not null default 1 check (next_number between 1 and 10000)",
                       "created_by   uuid references public.profiles(id) on delete set null"):
            self.assertIn(needle, albums, needle)
        for needle in ("album_id    uuid not null references public.gallery_albums(id) on delete restrict",
                       "number      integer not null check (number between 1 and 9999)",
                       "status      text not null default 'pending' check (status in ('pending','ready'))",
                       "uploaded_by uuid references public.profiles(id) on delete set null", "primary key (album_id, number)"):
            self.assertIn(needle, photos, needle)
        # No function changes an album's slug, and none writes a photo: that is the next migration's.
        for name in ("save_gallery_album", "set_gallery_album_published", "delete_gallery_album"):
            body = function_body(self.sql, name)
            self.assertNotRegex(body, r"set\s+slug\b|,\s*slug\s*=", name)
            self.assertNotRegex(body, r"(insert\s+into|update|delete\s+from)\s+public\.gallery_photos", name)

    def test_the_albums_of_before_are_the_ones_the_site_lists(self):
        rows = ROW.findall(self.sql)
        self.assertEqual(len(rows), 19)
        self.assertEqual(sum(int(row[5]) - 1 for row in rows), 1951)
        self.assertEqual(len({row[0] for row in rows}), 19)
        # The site's own code: each album's folder, opponent, day, number of photos and competition.
        listed = re.findall(r"^\s+'?([a-z0-9-]+)'?: \{ opponent: '([^']*)', date: '([^']*)', count: (\d+), competition: '([^']*)' \},$",
                            (ROOT / "album.js").read_text(encoding="utf-8"), re.M)
        page = (ROOT / "gallery.html").read_text(encoding="utf-8")
        in_migration = {row[0]: row for row in rows}
        self.assertEqual(sorted(in_migration), sorted(slug for slug, *_ in listed),
                         "album.js lists an album the database does not, or the other way round: add it with a migration")
        for slug, opponent, day, count, competition in listed:
            with self.subTest(album=slug):
                _, title, held_competition, played_on, cover, next_number = in_migration[slug]
                self.assertEqual(title, "CalBlue vs " + opponent)
                self.assertEqual(held_competition, competition)
                self.assertEqual(played_on, str(datetime.datetime.strptime(day, "%B %d, %Y").date()))
                self.assertEqual(int(next_number), int(count) + 1)
                # Its cover is the picture its card shows on the gallery page.
                card = page.index(f"gallery-{slug}.html")
                picture = re.compile(r"gallery/" + re.escape(slug) + r"/thumb/(\d{3})\.jpg").search(page, card)
                self.assertIsNotNone(picture)
                self.assertEqual(int(cover), int(picture[1]))
                self.assertTrue(1 <= int(cover) <= int(count))
        # Each album of before gets its photos 1 to its count, all of them arrived.
        self.assertIn("select a.id, listed.number, 'ready'\n  from public.gallery_albums a cross join lateral "
                      "generate_series(1, a.next_number - 1) as listed(number)\n where a.legacy;", self.sql)

    def test_who_may_do_what_is_asked_of_the_accounts_row(self):
        for name in ("list_gallery_albums_to_manage", "save_gallery_album", "set_gallery_album_published", "delete_gallery_album"):
            self.assertEqual(function_body(self.sql, name).count(CALLER), 1, name)
        for name in ("save_gallery_album", "set_gallery_album_published", "delete_gallery_album"):
            body = function_body(self.sql, name)
            self.assertEqual(body.count(GATE), 1, name)
            # Nothing is written before the gate.
            self.assertNotRegex(body[:body.index(GATE)], r"\b(update|delete\s+from)\s+public\.gallery_albums", name)
        self.assertIn(EDITOR, function_body(self.sql, "gallery_editor"))
        for name in ("gallery_editor", "gallery_album_json", "gallery_album_managed", "list_gallery_albums", "gallery_album",
                     "list_gallery_albums_to_manage", "save_gallery_album", "set_gallery_album_published", "delete_gallery_album"):
            # No function trusts the roles in the caller's token.
            self.assertNotRegex(function_body(self.sql, name), r"has_role|is_admin\(|jwt|app_metadata", name)
        # What a visitor may call reads nothing about the caller, and gives no id, no version and no right.
        for name in ("list_gallery_albums", "gallery_album", "gallery_album_json"):
            body = function_body(self.sql, name)
            self.assertNotIn("auth.uid()", body, name)
            for word in ("'id'", "'updated_at'", "'mine'", "'can_edit'", "'published'", "created_by", "uploaded_by"):
                self.assertNotIn(word, body, f"{name}: {word}")

    def test_the_linter_refuses_a_gallery_anyone_could_change_or_a_draft_anyone_could_see(self):
        gate = lambda where, changed: (GATE + AFTER[where], changed + AFTER[where])
        cases = {
            "a visitor's list shows drafts": ("           where a.published_at is not null\n", ""),
            "a visitor opens a draft": ("where a.slug = p_slug and a.published_at is not null;", "where a.slug = p_slug;"),
            "a visitor gets the numbers of photos that have not arrived": (
                "               where p.album_id = found_id and p.status = 'ready'), '[]'::jsonb));",
                "               where p.album_id = found_id), '[]'::jsonb));"),
            "photos that have not arrived are counted": (
                "'photos', (select count(*) from public.gallery_photos p where p.album_id = a.id and p.status = 'ready'),",
                "'photos', (select count(*) from public.gallery_photos p where p.album_id = a.id),"),
            "what is not a slug is looked up": ("  if p_slug is null or char_length(p_slug) > 80 or p_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then",
                                                "  if p_slug is null then"),
            "any photographer changes any album": (EDITOR, "       and p.roles && array['admin','photographer'])"),
            "the right is read from the token": (EDITOR, "       and (public.is_admin() or ('photographer' = any(p.roles) and p.id = p_created_by)))"),
            "a draft is offered to every photographer": ("             where a.published_at is not null or public.gallery_editor(a.created_by)\n", ""),
            "an album of before is offered for change": ("'can_edit', not a.legacy and public.gallery_editor(a.created_by))",
                                                        "'can_edit', public.gallery_editor(a.created_by))"),
            "anyone signed in reads the photographers' list": (CALLER + "  return jsonb_build_object('albums',",
                                                               SIGNED_IN + "  return jsonb_build_object('albums',"),
            "anyone signed in creates an album": (CALLER + "  if p_details is null", SIGNED_IN + "  if p_details is null"),
            "anyone signed in publishes": (CALLER + "  if p_album is null or p_published is null", SIGNED_IN + "  if p_album is null or p_published is null"),
            "anyone signed in deletes": (CALLER + "  if p_album is null or p_expected_updated_at is null",
                                         SIGNED_IN + "  if p_album is null or p_expected_updated_at is null"),
            "another photographer changes the details": gate("save", LOCKED + GONE + SEEN),
            "another photographer publishes": gate("publish", LOCKED + GONE + SEEN),
            "another photographer deletes": gate("delete", LOCKED + GONE + SEEN),
            "an album of before is changed": gate("save", GATE.replace("previous.legacy or ", "")),
            "an album of before is taken down": gate("publish", GATE.replace("previous.legacy or ", "")),
            "an album of before is deleted": gate("delete", GATE.replace("previous.legacy or ", "")),
            "a version that was not the last read is saved over": gate("save", LOCKED + GONE + RIGHT),
            "a version that was not the last read is published": gate("publish", LOCKED + GONE + RIGHT),
            "a version that was not the last read is deleted": gate("delete", LOCKED + GONE + RIGHT),
            "the album is not locked while it is changed": gate("save", GATE.replace(" for update;", ";")),
            "the right is asked before the album is locked": gate("delete", RIGHT + LOCKED + GONE + SEEN),
            "an album without a photo is published": (EMPTY, ""),
            "an album is published on a photo that has not arrived": (EMPTY, EMPTY.replace(" and p.status = 'ready'", "")),
            "an album with photos is deleted": (NOT_EMPTY, ""),
            "every album is deleted": (DELETE, "  delete from public.gallery_albums a;\n"),
            "deleting takes the photos with it": (DELETE, "  delete from public.gallery_photos p where p.album_id = p_album;\n" + DELETE),
            "an album is created published": (CREATE, CREATE.replace("created_by)", "created_by, published_at)").replace("auth.uid())", "auth.uid(), now())")),
            "an album is created as nobody's": (CREATE, CREATE.replace("auth.uid())", "null)")),
            "any number of drafts": ("and a.published_at is null) >= 20 then", "and a.published_at is null) >= 20000 then"),
            "the cover is a photo of another album": ("      where p.album_id = p_album and p.number = new_cover and p.status = 'ready') then",
                                                      "      where p.number = new_cover and p.status = 'ready') then"),
            "the cover is a photo that has not arrived": ("      where p.album_id = p_album and p.number = new_cover and p.status = 'ready') then",
                                                          "      where p.album_id = p_album and p.number = new_cover) then"),
            "a day that is still to come": ("  if new_day > (now() at time zone 'America/Los_Angeles')::date + 1 then",
                                            "  if new_day > (now() at time zone 'America/Los_Angeles')::date + 1000 then"),
            "a function that runs as its caller": (
                "create function public.save_gallery_album(p_album uuid, p_expected_updated_at timestamptz, p_details jsonb)\nreturns jsonb\n"
                "language plpgsql security definer",
                "create function public.save_gallery_album(p_album uuid, p_expected_updated_at timestamptz, p_details jsonb)\nreturns jsonb\n"
                "language plpgsql security invoker"),
            "a public read that is not declared read-only": ("create function public.list_gallery_albums() returns jsonb\nlanguage sql stable security definer",
                                                             "create function public.list_gallery_albums() returns jsonb\nlanguage sql security definer"),
        }
        for label, (old, new) in cases.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems(old, new), [], label)

    def test_the_linter_refuses_anything_beside_the_contract(self):
        save = "grant execute on function public.save_gallery_album(uuid, timestamptz, jsonb) to authenticated;"
        read = "grant execute on function public.list_gallery_albums() to anon, authenticated;"
        closed = "revoke all on table public.gallery_photos from public, anon, authenticated;"
        one_row = "  ('swpl-legends-sc', 'CalBlue vs Legends SC', '2026 SWPL Pacific Premier League', date '2026-11-14', 27, true, 160, now()),"
        for label, (old, new) in {
            "a helper opened to clients": ("\nCOMMIT;", "\ngrant execute on function public.gallery_editor(uuid) to authenticated;\nCOMMIT;"),
            "the album as managed opened to visitors": ("\nCOMMIT;", "\ngrant execute on function public.gallery_album_managed(uuid) to anon, authenticated;\nCOMMIT;"),
            "creating albums opened to visitors": (save, save.replace("to authenticated", "to anon, authenticated")),
            "the public list closed to visitors": (read, read.replace("to anon, authenticated", "to authenticated")),
            "the public list given to PUBLIC": (read, read.replace("to anon, authenticated", "to public")),
            "a call not revoked first": ("revoke all on function public.save_gallery_album(uuid, timestamptz, jsonb) from public, anon, authenticated;\n", ""),
            "a call nobody may make": ("grant execute on function public.delete_gallery_album(uuid, timestamptz) to authenticated;\n", ""),
            "a read nobody may make": ("grant execute on function public.gallery_album(text) to anon, authenticated;\n", ""),
            "a table left to the API roles": (closed + "\n", ""),
            "a table without row-level security": ("alter table public.gallery_albums enable row level security;\n", ""),
            "a table readable by signed-in accounts": (closed, closed + "\ngrant select on table public.gallery_photos to authenticated;"),
            "a policy on a table": ("\nCOMMIT;", "\ncreate policy gallery_albums_read on public.gallery_albums for select to anon using (true);\nCOMMIT;"),
            "a second function": ("\nCOMMIT;", "\ncreate function public.extra() returns void language sql security definer set search_path = '' as $$ select $$;\nCOMMIT;"),
            "a released function replaced": ("\nCOMMIT;",
                "\ncreate or replace function public.is_photographer() returns boolean\nlanguage sql stable set search_path = '' as $$ select true $$;\nCOMMIT;"),
            "an album listed while installing that is not one of before": (one_row, one_row.replace("27, true, 160", "27, false, 160")),
            "an album listed while installing that is not published": (one_row, one_row.replace("160, now())", "160, null)")),
            "an album listed while installing as somebody's own": (
                "insert into public.gallery_albums (slug, title, competition, played_on, cover_number, legacy, next_number, published_at)\nvalues\n",
                "insert into public.gallery_albums (slug, title, competition, played_on, cover_number, legacy, next_number, created_by)\nvalues\n"),
            "albums of before without their photos": ("generate_series(1, a.next_number - 1) as listed(number)\n where a.legacy;",
                                                      "generate_series(1, a.next_number - 1) as listed(number)\n where false;"),
            "a deletion that the audit log does not record": (DELETE_TRIGGER, ""),
            "a change that the audit log does not record": (UPDATE_TRIGGER, ""),
            "the audit log records every touch of the row": (
                UPDATE_TRIGGER, "create trigger audit_gallery_albums after update on public.gallery_albums\n  for each row execute function public.audit_row();\n"),
            "an album removed while installing": ("\nCOMMIT;", "\ndelete from public.gallery_albums where slug = 'tiger';\nCOMMIT;"),
        }.items():
            with self.subTest(label=label):
                self.assertNotEqual(self.problems(old, new), [], label)

    def test_the_check_script_proves_the_behaviour_and_rolls_back(self):
        script = (ROOT / "supabase/tests/0019_gallery_albums_smoke.sql").read_text(encoding="utf-8")
        self.assertTrue(script.rstrip().endswith("ROLLBACK;"))
        self.assertNotRegex(check_sql.scan_sql(script).comments_removed, r"(?i)\bcommit\b")
        self.assertIn("rolling back", script)
        for word in ("list_gallery_albums()", "gallery_album(", "list_gallery_albums_to_manage", "save_gallery_album", "set_gallery_album_published",
                     "delete_gallery_album", "SET LOCAL ROLE anon", "gallery_forbidden", "gallery_invalid", "gallery_conflict", "gallery_not_found",
                     "gallery_empty", "gallery_not_empty", "gallery_limit", "audit_log_actor_id_fkey",
                     "nineteen albums of before, published",
                     "their 1,951 photos",
                     "each album of before has its photos 1 to its count, and a cover among them",
                     "installing wrote nothing about albums into the audit log",
                     "visitors and accounts read: ",
                     "signed-in accounts only: ",
                     "no API role calls the helper ",
                     "no API role touches ",
                     "a visitor reads the nineteen albums, the latest first",
                     "each with its seven facts and no other, 1,951 photos in all",
                     "a visitor reads one album, with the numbers of its photos",
                     "a member reads the published albums too",
                     "a photographer is offered the nineteen albums of before, and may change none of them",
                     "a photographer creates an album: a draft of their own, in a folder named by its day and title",
                     "a second album of that day and title gets a folder of its own; a competition is not required",
                     "a title without plain letters still gets a folder",
                     "an album of the club''s early years can be made",
                     "tomorrow is allowed",
                     "a visitor does not see a draft in the list",
                     "another photographer does not see the draft",
                     "the photographer changes the title and the day; the folder stays",
                     "the audit log says who changed the details",
                     "a refused call changed nothing",
                     "photos that arrived are counted; counting them up is no entry in the audit log",
                     "the photographer chooses the cover",
                     "details saved without a cover keep the cover; a competition that is left out is taken away",
                     "with no cover chosen it is the first photo again",
                     "the photographer publishes their album",
                     "publishing a published album changes nothing",
                     "a visitor sees the published album first, with its seven facts",
                     "and reads its two photos by number: the one still on its way is not among them",
                     "another photographer is offered the published album",
                     "an admin sees every draft, may change what photographers made, and not the albums of before",
                     "an admin takes a photographer''s album down",
                     "it is gone from the public list",
                     "an admin publishes it again and changes its title",
                     "an admin deletes a photographer''s empty album",
                     "the photographer''s album is still theirs after an admin changed it",
                     "the photographer deletes an empty album of their own",
                     "the audit log holds every change and both deletions, each with who made it, and no creation",
                     "a photographer has twenty drafts at a time: the twenty-first is refused",
                     "the drafts of a deleted account are not offered to a photographer",
                     "an admin still sees them and may change them",
                     "at the end the albums of before are as they were"):
            self.assertIn(word, script)
        # Every name and address in it is invented.
        self.assertNotRegex(script, r"@(?!example\.invalid)[a-z0-9.-]+\.[a-z]{2,}")
        self.assertNotIn("https://", script)

    def test_the_guide_and_the_index_name_the_migration(self):
        guide = (ROOT / "supabase/0019-gallery-albums.md").read_text(encoding="utf-8")
        index = (ROOT / "supabase/README.md").read_text(encoding="utf-8")
        self.assertIn("0019_gallery_albums.sql", guide)
        self.assertIn("0019_gallery_albums_smoke.sql", guide)
        self.assertIn("0019 gallery album smoke passed; rolling back.", guide)
        self.assertEqual(len(re.findall(r"```sql\n", guide)), 2, "the guide gives a preflight and a check, and no other SQL")
        self.assertIn("(migrations/0019_gallery_albums.sql)", index)
        self.assertIn("0019-gallery-albums.md", index)
        self.assertTrue(re.search(r"\*\*0001 through 0023\*\*", index))


if __name__ == "__main__":
    unittest.main()
