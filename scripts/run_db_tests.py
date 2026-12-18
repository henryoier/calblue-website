#!/usr/bin/env python3
"""Run the migrations and their SQL checks against a throwaway local database.

    python3 scripts/run_db_tests.py smoke --db-url postgresql://postgres:postgres@127.0.0.1:54322/postgres
    python3 scripts/run_db_tests.py seed  --db-url postgresql://postgres:postgres@127.0.0.1:54322/postgres
    python3 scripts/run_db_tests.py race  --db-url postgresql://postgres:postgres@127.0.0.1:54322/postgres

Each command needs an EMPTY database that looks like a new Supabase project: the `auth` schema and
the `anon` and `authenticated` roles, and nothing of ours in `public`. CI starts one inside its
runner with the Supabase CLI and throws it away afterwards. The address must be on this machine:
anything but a loopback host is refused, because `smoke` applies migrations and `seed` commits
demo data and `race` commits its fixtures.

smoke  Apply each migration in order and, straight after it, run the scripts written for it
       (supabase/tests/NNNN_*.sql). Every script must finish without an error, say that it is
       rolling back, and leave no account behind. This is the order the guides in supabase/ give
       for a scratch project: a migration's checks belong before the next migration.
seed   Apply the migrations the seed was written for. Check that the seed refuses to run without
       its opt-in line, run it with the line enabled, verify, run it again and verify again: the
       two fingerprints must match. Then apply the later migrations on top of that data.
race   Apply every migration, then make real simultaneous calls from separate connections. Twenty
       accounts sign up at the same moment for a session with one place left: one must get the
       place and nineteen must queue, each in a position of their own. Five callers finish one
       played session at the same moment: its charges must be written once. The fixtures stay in
       the database afterwards, so give this command a database of its own.
contract  Apply every migration, add a few sessions and accounts, and make every call a screen
       makes: signed out, as a member, as a parent and as an admin. Each real answer is then
       handed to the app's own code (app/js/sessions.js, fees.js, pickup.js, drafts.js, league.js, presets.js,
       photographers.js, gallery.js), which refuses any
       answer that is not exactly what it expects. This is the only check that joins the two
       halves: the SQL checks never run the screens' code, and the screens' tests use invented
       answers. Needs Node as well as psql. The fixtures stay in the database afterwards.

Needs `psql` and, for `contract`, Node. No hosted project is ever contacted.
"""

import argparse
import concurrent.futures
import datetime
import hashlib
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import time
import urllib.parse

if __package__:
    from . import check_seed
else:
    import check_seed

ROOT = pathlib.Path(__file__).resolve().parent.parent
MIGRATION = re.compile(r"^(\d{4})_.+\.sql$")
OPT_IN_OFF = "-- SET LOCAL calblue.seed_confirmation = 'disposable-demo-only';"
OPT_IN_ON = "SET LOCAL calblue.seed_confirmation = 'disposable-demo-only';"
REFUSAL = "seed_disposable_confirmation_required"
FINGERPRINT = re.compile(r"^([0-9a-f]{32})\|Fixture and read-access assertions passed", re.MULTILINE)
NOTICE = re.compile(r"NOTICE:\s+(.*)")
LOOPBACK = ("127.0.0.1", "localhost", "::1")
GATE = 4242           # advisory lock every simultaneous caller waits on
RACE_SIGN_UPS = 20    # accounts that go for the one free place
RACE_FINISHES = 5     # callers that finish the same session


def race_id(number):
    return f"c0350000-0000-4000-8000-{number:012d}"


RACE_SESSION, RACE_PLAYED = race_id(2001), race_id(2002)
# Accounts 1-24, each with a player 1001-1024. Players 1001-1020 race for a place; 1021 holds the
# other place; 1022-1024 played the session that the finishers race to finish.
RACE_FIXTURES = f"""
insert into auth.users(id,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
select ('c0350000-0000-4000-8000-' || lpad(listed.account::text,12,'0'))::uuid,
       'race-' || listed.account || '@example.invalid','{{}}','{{}}',now(),now()
  from generate_series(1,24) as listed(account);
insert into public.players(id,account_id,display_name)
select ('c0350000-0000-4000-8000-' || lpad((1000 + listed.account)::text,12,'0'))::uuid,
       ('c0350000-0000-4000-8000-' || lpad(listed.account::text,12,'0'))::uuid,
       'Race player ' || listed.account
  from generate_series(1,24) as listed(account);
insert into public.fee_schedules(name,game_type,amount,effective_from)
  values('Race pickup fee','pickup',5,current_date - 30);
insert into public.games(id,game_type,title,start_time,status,capacity) values
  ('{RACE_SESSION}','pickup','Race for one place',now() + interval '7 days','published',2),
  ('{RACE_PLAYED}','pickup','Race to finish',now() - interval '2 hours','published',null);
insert into public.game_registrations(game_id,player_id) values('{RACE_SESSION}','{race_id(1021)}');
insert into public.game_registrations(game_id,player_id,attendance)
select '{RACE_PLAYED}',('c0350000-0000-4000-8000-' || lpad((1000 + listed.account)::text,12,'0'))::uuid,'present'
  from generate_series(22,24) as listed(account);
"""
GATE_HELD = (f"select count(*) from pg_locks l where l.locktype = 'advisory' and l.classid = 0 "
             f"and l.objid = {GATE} and l.granted and l.mode = 'ExclusiveLock'")
# registered | waitlisted | distinct sign-up times among the waitlisted (their queue positions)
SIGN_UP_STATE = (f"select count(*) filter (where r.status = 'registered') || '|' "
                 f"|| count(*) filter (where r.status = 'waitlisted') || '|' "
                 f"|| count(distinct r.registered_at) filter (where r.status = 'waitlisted') "
                 f"from public.game_registrations r where r.game_id = '{RACE_SESSION}'")
# session status | charges | their total
FINISH_STATE = (f"select (select g.status from public.games g where g.id = '{RACE_PLAYED}') || '|' "
                f"|| count(*) || '|' || coalesce(sum(c.amount), 0)::numeric(10,2) "
                f"from public.charges c where c.game_id = '{RACE_PLAYED}'")


# The contract command: what the real database answers must be what the screens accept.
CONTRACT_OPEN, CONTRACT_PLAYED, CONTRACT_CANCELLED = race_id(3001), race_id(3002), race_id(3003)
CONTRACT_TEAMS, CONTRACT_BLACK, CONTRACT_WHITE = race_id(3004), race_id(3401), race_id(3402)
CONTRACT_PHONE = "c" * 64          # the secret of a phone that adds names without an account
CONTRACT_PICTURE = "data:image/jpeg;base64," + "A" * 377   # a member's own picture, as the app sends one
CONTRACT_MARK = "CONTRACT:"
# Accounts 31-36: 31 an admin, 32 Sam (verified), 33 Pat (a parent, not verified) with the child
# Lee (player 1034), 36 Kim (not verified). Player 1035 is a guest with no account.
# One open pickup with two places (kick-off 7:00 PM club time, a week ahead), one training session
# past kick-off with its own fee, one cancelled pickup, and one open game with two teams of two.
CONTRACT_KICK_OFF = ("((date_trunc('day', now() at time zone 'America/Los_Angeles') + interval '7 days 19 hours') "
                     "at time zone 'America/Los_Angeles')")
CONTRACT_FIXTURES = f"""
insert into auth.users(id,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
select ('c0350000-0000-4000-8000-' || lpad(listed.account::text,12,'0'))::uuid,
       'contract-' || listed.account || '@example.invalid','{{}}','{{}}',now(),now()
  from generate_series(31,36) as listed(account);
update public.profiles set display_name = 'Pat Example' where id = '{race_id(33)}';
update public.profiles set roles = array['admin'] where id = '{race_id(31)}';
insert into public.clubs(id,name,is_us) values('{race_id(3101)}','Contract club',true);
insert into public.teams(id,club_id,name) values('{race_id(3201)}','{race_id(3101)}','Contract team');
insert into public.venues(id,name,address,map_url,timezone)
  values('{race_id(3301)}','Example Park','1 Example Way','https://maps.example.invalid/park','America/Los_Angeles');
insert into public.players(id,account_id,display_name,verification_status,preferred_number,default_positions) values
  ('{race_id(1031)}','{race_id(31)}','Admin Example','verified',null,'{{}}'),
  ('{race_id(1032)}','{race_id(32)}','Sam Example','verified',7,'{{CM,CF}}'),
  ('{race_id(1033)}','{race_id(33)}','Pat Example','pending',null,'{{}}'),
  ('{race_id(1036)}','{race_id(36)}','Kim Example','pending',null,'{{}}');
insert into public.players(id,guardian_account_id,display_name,date_of_birth)
  values('{race_id(1034)}','{race_id(33)}','Lee Example',current_date - 3000);
insert into public.players(id,display_name) values('{race_id(1035)}','Guest Example');
update public.players set avatar = '{CONTRACT_PICTURE}', chinese_name = '帕特', wechat_id = 'pat_example',
       phone = '650 555 0133' where id = '{race_id(1033)}';
insert into public.fee_schedules(name,game_type,amount,effective_from)
  values('Contract pickup fee','pickup',5,current_date - 30);
insert into public.games(id,team_id,venue_id,game_type,title,field_label,timezone,gather_time,start_time,
    end_time,capacity,registration_closes_at,kit_color,notes,status) values
  ('{CONTRACT_OPEN}','{race_id(3201)}','{race_id(3301)}','pickup','Evening pickup','Field 2',
   'America/Los_Angeles',{CONTRACT_KICK_OFF} - interval '15 minutes',{CONTRACT_KICK_OFF},
   {CONTRACT_KICK_OFF} + interval '2 hours',2,{CONTRACT_KICK_OFF} - interval '1 hour',
   'White and dark','Bring both shirts','published');
insert into public.games(id,team_id,game_type,title,timezone,start_time,fee_override,status) values
  ('{CONTRACT_PLAYED}','{race_id(3201)}','training','Team training','America/Los_Angeles',
   now() - interval '2 hours',3.50,'published');
insert into public.games(id,team_id,game_type,title,timezone,start_time,status,cancellation_reason) values
  ('{CONTRACT_CANCELLED}','{race_id(3201)}','pickup','Rained out','America/Los_Angeles',
   now() + interval '3 days','cancelled','Field closed');
insert into public.game_registrations(game_id,player_id) values
  ('{CONTRACT_PLAYED}','{race_id(1032)}'),('{CONTRACT_PLAYED}','{race_id(1034)}'),('{CONTRACT_PLAYED}','{race_id(1036)}');
insert into public.games(id,team_id,game_type,title,timezone,gather_time,start_time,capacity,kit_color,notes,status) values
  ('{CONTRACT_TEAMS}','{race_id(3201)}','friendly','League game vs Example FC','America/Los_Angeles',
   {CONTRACT_KICK_OFF} + interval '2 days' - interval '30 minutes',{CONTRACT_KICK_OFF} + interval '2 days',4,
   'White','Arrive 30 minutes early','published');
-- The game has an opponent and an address of its own (migration 0012).
update public.games set opponent = 'Example FC', address = '1 Example Road, Example City' where id = '{CONTRACT_TEAMS}';
-- Black is the club's own team; White is another club's (migration 0011).
insert into public.session_teams(id,game_id,slot,name,capacity,outside) values
  ('{CONTRACT_BLACK}','{CONTRACT_TEAMS}',1,'Black',2,false),('{CONTRACT_WHITE}','{CONTRACT_TEAMS}',2,'White',2,true);
-- Uploading is set up (migration 0020) with an invented bucket and an invented key: links are
-- signed for it, and no request is ever made to it.
insert into public.gallery_storage (endpoint, bucket, access_key_id)
values ('https://contract-store.example.invalid', 'contract-bucket', 'CONTRACTACCESSKEY01');
select vault.create_secret('contract/secret+key/for/tests/only000001', 'calblue_gallery_storage_secret') is not null;
-- Importing from a shared folder is set up (migration 0022): the database holds the hash of an
-- invented importer's token. No importer runs.
insert into public.gallery_importer (token_hash) values (encode(sha256(convert_to('contract-importer-token-for-tests-only-000001', 'UTF8')), 'hex'));
"""
# Every database function a screen calls. The API finds a function by its name and the names of
# the parameters it is sent, so the harness compares what the app sends with these.
CONTRACT_FUNCTIONS = ("list_sessions", "session_detail", "sign_up_for_session", "cancel_session_sign_up",
                      "list_sessions_to_finish", "attendance_report", "mark_session_attendance", "add_session_player",
                      "move_session_player", "sign_up_by_name", "leave_session",
                      "preview_session_charges", "finalise_session", "list_managed_sessions", "pickup_game_options",
                      "save_pickup_game", "link_league_player",
                      "list_session_presets", "save_session_preset", "delete_session_preset", "update_session_preset",
                      "photographer_status", "request_photographer", "list_photographers", "set_photographer",
                      "decline_photographer_request",
                      "list_gallery_albums_to_manage", "save_gallery_album", "set_gallery_album_published", "delete_gallery_album",
                      "list_gallery_photos", "reserve_gallery_photos", "confirm_gallery_photos",
                      "remove_gallery_photos", "forget_gallery_photos",
                      "list_gallery_imports", "request_gallery_import", "stop_gallery_import")
CONTRACT_SIGNATURES = (
    "select replace(coalesce(json_object_agg(p.proname, coalesce(to_json(p.proargnames[1:p.pronargs]), '[]'::json)), "
    "'{}'::json)::text, E'\\n', '') from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace "
    "where n.nspname = 'public' and p.proname = any(array["
    + ",".join(f"'{name}'" for name in CONTRACT_FUNCTIONS) + "])")
# The app modules the contract harness runs, in the order they are loaded.
CONTRACT_SOURCES = ("app/js/sessions.js", "app/js/fees.js", "app/js/pickup.js", "app/js/device.js", "app/js/admins.js",
                    "app/js/drafts.js", "app/js/league.js", "app/js/presets.js", "app/js/photographers.js",
                    "app/js/gallery.js")


def contract_draft(today):
    """A league fixture twelve days ahead, as the public site's schedule files hold one, and the
    draft the app must build for it (app/js/drafts.js): the same details, key for key."""
    day = today + datetime.timedelta(days=12)
    fixture = {"id": "3455", "startsAt": f"{day}T01:00:00Z", "status": "scheduled", "competition": "Invented League",
               "round": "Sun-10", "home": {"name": "Invented Rovers"}, "away": {"name": "CalBlue"},
               "venue": {"name": "Invented Park", "mapUrl": "https://maps.example.invalid/park"}}
    details = {"team_id": race_id(3201), "venue_id": None, "title": "Invented Rovers vs CalBlue", "field_label": "Invented Park",
               "timezone": "America/Los_Angeles", "gather_time": f"{day}T00:30:00Z", "start_time": f"{day}T01:00:00Z",
               "end_time": None, "capacity": None, "registration_opens_at": None, "registration_closes_at": None,
               "kit_color": None, "notes": "Invented League, Sun-10\nMap: https://maps.example.invalid/park",
               "game_type": "friendly", "teams": []}
    return fixture, details


def contract_preset(today):
    """What the form of Manage sessions hands over when an admin changes a preset (migration 0026), and the details
    the app must make of it and send (pickupPresetDetails in app/js/pickup.js): the same, key for key, as the database
    is sent here. A game nine days ahead with two teams; the limit that was typed gives way to the teams' sum, and
    the opponent, which a preset does not keep, is not sent."""
    day = today + datetime.timedelta(days=9)
    typed = {"team_id": race_id(3201), "venue_id": None, "title": "League game, Fridays", "field_label": "Example Park, Field 3",
             "timezone": "America/Los_Angeles", "gather_time": f"{day}T03:30:00Z", "start_time": f"{day}T04:00:00Z",
             "end_time": f"{day}T05:40:00Z", "capacity": 5, "registration_opens_at": None,
             "registration_closes_at": f"{day}T03:00:00Z", "kit_color": "Blue", "notes": None,
             "address": "2 Example Road, Example City", "opponent": "Example FC"}
    teams = [{"name": "Black", "capacity": 3, "outside": False}, {"name": "Visitors", "capacity": 4, "outside": True}]
    form = {"details": typed, "type": "friendly", "teams": [{"id": None, **team} for team in teams]}
    sent = {**{key: value for key, value in typed.items() if key != "opponent"}, "capacity": 7, "game_type": "friendly", "teams": teams}
    return form, sent


def contract_calls(today):
    """[(name, account or None for signed out, roles, statement)]: every call a screen makes.

    Each statement prints one line that starts with CONTRACT_MARK and carries the answer as JSON,
    in the text form the API sends: a function's own JSON, or rows as the table API returns them.
    """
    one_line = lambda text: f"replace(({text})::text, E'\\n', '')"
    answer = lambda expression: f"select '{CONTRACT_MARK}' || {one_line(expression)}"
    rows = lambda query: (f"select '{CONTRACT_MARK}' || {one_line('coalesce(json_agg(listed), ' + repr('[]') + '::json)')} "
                          f"from ({query}) listed")
    written = lambda statement: (f"with written as ({statement}) select '{CONTRACT_MARK}' || "
                                 f"{one_line('row_to_json(written)')} from written")
    player = lambda number: race_id(1000 + number)
    album, album_changed = contract_album(today)
    album_credited = {**album_changed, "credit": CONTRACT_CREDIT}
    # The caller's own album, read from the list a photographer may read: no API role reads the table.
    own_album = ("(select listed.album from jsonb_array_elements(public.list_gallery_albums_to_manage() -> 'albums') listed(album) "
                 "where listed.album ->> 'mine' = 'true') own")
    # An album of before, by its id, read the same way.
    tiger = ("(select (listed.album ->> 'id')::uuid from jsonb_array_elements(public.list_gallery_albums_to_manage() -> 'albums') listed(album) "
             "where listed.album ->> 'slug' = 'tiger')")
    start, end = today - datetime.timedelta(days=40), today + datetime.timedelta(days=40)
    fee_columns = "id,name,competition_id,game_type,amount,effective_from,effective_to,created_at"
    sign_up = lambda number: answer(f"public.sign_up_for_session('{CONTRACT_OPEN}','{player(number)}')")
    admin = ["admin"]
    teams, phone, name_1, name_2 = CONTRACT_TEAMS, CONTRACT_PHONE, race_id(3501), race_id(3502)
    draft = json.dumps(contract_draft(today)[1]).replace("'", "''")
    preset_sent = json.dumps(contract_preset(today)[1]).replace("'", "''")
    return [
        ("list.signed_out", None, [], answer("public.list_sessions(0)")),
        ("detail.signed_out", None, [], answer(f"public.session_detail('{CONTRACT_OPEN}')")),
        ("sign_up.place", 32, [], sign_up(32)),
        ("sign_up.repeat", 32, [], sign_up(32)),
        ("sign_up.parent", 33, [], sign_up(33)),
        ("sign_up.waitlist", 33, [], sign_up(34)),
        ("list.member", 33, [], answer("public.list_sessions(0)")),
        ("detail.parent", 33, [], answer(f"public.session_detail('{CONTRACT_OPEN}')")),
        ("detail.names", 32, [], answer(f"public.session_detail('{CONTRACT_OPEN}')")),
        ("detail.no_names", 36, [], answer(f"public.session_detail('{CONTRACT_OPEN}')")),
        ("cancel", 32, [], answer(f"public.leave_session('{CONTRACT_OPEN}','{player(32)}','Travel',null)")),
        ("leave.self", 32, [], answer(f"public.session_detail('{CONTRACT_OPEN}')")),
        ("leave.member", 33, [], answer(f"public.session_detail('{CONTRACT_OPEN}')")),
        ("leave.outsider", 36, [], answer(f"public.session_detail('{CONTRACT_OPEN}')")),
        ("leave.public", None, [], answer(f"public.session_detail('{CONTRACT_OPEN}')")),
        ("detail.cancelled", None, [], answer(f"public.session_detail('{CONTRACT_CANCELLED}')")),
        ("detail.staff", 31, admin, answer(f"public.session_detail('{CONTRACT_PLAYED}')")),
        ("mark", 31, admin, answer(f"public.mark_session_attendance('{CONTRACT_PLAYED}', "
                                   f"array['{player(32)}','{player(34)}']::uuid[], 'present')")),
        ("walk_in", 31, admin, answer(f"public.add_session_player('{CONTRACT_PLAYED}','{player(35)}',null,true)")),
        ("detail.marked", 31, admin, answer(f"public.session_detail('{CONTRACT_PLAYED}')")),
        ("to_finish", 31, admin, answer("public.list_sessions_to_finish()")),
        ("preview", 31, admin, answer(f"public.preview_session_charges('{CONTRACT_PLAYED}')")),
        ("finish", 31, admin, answer(f"public.finalise_session('{CONTRACT_PLAYED}', 4, 14)")),
        ("finish.again", 31, admin, answer(f"public.finalise_session('{CONTRACT_PLAYED}', 4, 14)")),
        ("preview.finished", 31, admin, answer(f"public.preview_session_charges('{CONTRACT_PLAYED}')")),
        ("detail.finished", 31, admin, answer(f"public.session_detail('{CONTRACT_PLAYED}')")),
        ("report", 31, admin, answer(f"public.attendance_report(date '{start}', date '{end}')")),
        ("managed", 31, admin, rows("select * from public.list_managed_sessions(0)")),
        ("options", 31, admin, answer("public.pickup_game_options()")),
        ("fees", 31, admin, rows(f"select {fee_columns} from public.fee_schedules where competition_id is null "
                                 f"and game_type in ('pickup','training') order by effective_from desc, created_at desc, id")),
        ("fee.set", 31, admin, written(f"insert into public.fee_schedules(name,game_type,amount,effective_from) "
                                       f"values('Training fee from 2031-01-01','training',3.5,date '2031-01-01') "
                                       f"returning {fee_columns}")),
        ("people", 31, admin, rows("select id, display_name, chinese_name from public.players where display_name ilike '%example%' "
                                   "order by display_name, id limit 20")),
        # The roster's search asks the same of the Chinese name. Nobody's holds "example". One
        # character, 帕, is in no player's name and in one player's Chinese name.
        ("people.chinese", 31, admin, rows("select id, display_name, chinese_name from public.players where chinese_name ilike '%example%' "
                                           "order by display_name, id limit 20")),
        ("people.one", 31, admin, rows("select id, display_name, chinese_name from public.players where display_name ilike '%帕%' "
                                       "order by display_name, id limit 20")),
        ("people.one.chinese", 31, admin, rows("select id, display_name, chinese_name from public.players where chinese_name ilike '%帕%' "
                                               "order by display_name, id limit 20")),
        ("guest", 31, admin, written("insert into public.players(display_name) values('Guest Two') "
                                     "returning id, display_name")),
        # A game with two teams of two, and names added from a phone with no account.
        ("team.join", 32, [], answer(f"public.sign_up_for_session('{teams}','{player(32)}','{CONTRACT_BLACK}')")),
        # Since migration 0013 a name takes a place only in another club's team: White.
        ("name.add", None, [], answer(f"public.sign_up_by_name('{teams}','{phone}','{name_1}','Guest One','{CONTRACT_WHITE}')")),
        ("name.again", None, [], answer(f"public.sign_up_by_name('{teams}','{phone}','{name_1}','Guest One','{CONTRACT_WHITE}')")),
        ("name.second", None, [], answer(f"public.sign_up_by_name('{teams}','{phone}','{name_2}','Guest Two',null)")),
        ("team.detail", None, [], answer(f"public.session_detail('{teams}','{phone}')")),
        ("team.list", None, [], answer(f"public.list_sessions(0,'{phone}')")),
        ("name.cancel", None, [], answer(f"public.leave_session('{teams}','{name_2}','Family','{phone}')")),
        ("leave.phone", None, [], answer(f"public.session_detail('{teams}','{phone}')")),
        ("team.move", 31, admin, answer(f"public.move_session_player('{teams}','{player(32)}','{CONTRACT_WHITE}')")),
        ("team.add", 31, admin, answer(f"public.add_session_player('{teams}','{player(36)}','{CONTRACT_BLACK}',false)")),
        ("team.roster", 31, admin, answer(f"public.session_detail('{teams}',null)")),
        # The Admins page reads and changes account rows directly, under the released rules.
        ("admins.list", 31, admin, rows("select id,display_name,email,roles from public.profiles "
                                        "where roles @> array['admin'] order by display_name, id limit 200")),
        ("admins.find", 31, admin, rows("select id,display_name,email,roles from public.profiles "
                                        "where email ilike '%contract-3%' order by display_name, id limit 20")),
        # The page shows each account by the name of its player profile, and finds an account by that
        # name. These are the page's other questions, each as the admin asks it.
        ("admins.list.names", 31, admin, rows("select account_id,display_name,chinese_name from public.players "
                                              f"where account_id in ('{race_id(31)}') limit 1")),
        ("admins.find.players", 31, admin, rows("select account_id,display_name,chinese_name from public.players "
                                                "where display_name ilike '%contract-3%' and account_id is not null "
                                                "order by display_name, account_id limit 20")),
        ("admins.find.chinese", 31, admin, rows("select account_id,display_name,chinese_name from public.players "
                                                "where chinese_name ilike '%contract-3%' and account_id is not null "
                                                "order by display_name, account_id limit 20")),
        ("admins.find.names", 31, admin, rows("select account_id,display_name,chinese_name from public.players where account_id in ("
                                              + ",".join(f"'{race_id(number)}'" for number in range(31, 37)) + ") limit 6")),
        # "sam ex" is in no account's own name and in no email: only Sam's player profile has it.
        ("admins.name.profiles", 31, admin, rows("select id,display_name,email,roles from public.profiles "
                                                 "where display_name ilike '%sam ex%' or email ilike '%sam ex%' "
                                                 "order by display_name, id limit 20")),
        ("admins.name.players", 31, admin, rows("select account_id,display_name,chinese_name from public.players "
                                                "where display_name ilike '%sam ex%' and account_id is not null "
                                                "order by display_name, account_id limit 20")),
        ("admins.name.chinese", 31, admin, rows("select account_id,display_name,chinese_name from public.players "
                                                "where chinese_name ilike '%sam ex%' and account_id is not null "
                                                "order by display_name, account_id limit 20")),
        ("admins.name.account", 31, admin, rows("select id,display_name,email,roles from public.profiles "
                                                f"where id in ('{race_id(32)}') limit 1")),
        ("admins.name.names", 31, admin, rows("select account_id,display_name,chinese_name from public.players "
                                              f"where account_id in ('{race_id(32)}') limit 1")),
        # 帕 is in no account's name, in no email and in no player's name: only in Pat's Chinese name.
        ("admins.one.profiles", 31, admin, rows("select id,display_name,email,roles from public.profiles "
                                                "where display_name ilike '%帕%' or email ilike '%帕%' "
                                                "order by display_name, id limit 20")),
        ("admins.one.players", 31, admin, rows("select account_id,display_name,chinese_name from public.players "
                                               "where display_name ilike '%帕%' and account_id is not null "
                                               "order by display_name, account_id limit 20")),
        ("admins.one.chinese", 31, admin, rows("select account_id,display_name,chinese_name from public.players "
                                               "where chinese_name ilike '%帕%' and account_id is not null "
                                               "order by display_name, account_id limit 20")),
        ("admins.one.account", 31, admin, rows("select id,display_name,email,roles from public.profiles "
                                               f"where id in ('{race_id(33)}') limit 1")),
        ("admins.one.names", 31, admin, rows("select account_id,display_name,chinese_name from public.players "
                                             f"where account_id in ('{race_id(33)}') limit 1")),
        ("admins.set", 31, admin, f"with written as (update public.profiles set roles = array['admin'] "
                                  f"where id = '{race_id(32)}' and roles @> array[]::text[] and roles <@ array[]::text[] "
                                  f"returning id,display_name,email,roles) select '{CONTRACT_MARK}' || "
                                  f"replace(coalesce(json_agg(written), '[]'::json)::text, E'\\n', '') from written"),
        # A league player as a template: Sam's identity takes one, Kim's takes the same one (since
        # migration 0015 that is not refused), and the list carries the league's photo for both.
        ("league.link", 32, [], answer("public.link_league_player('nccsf:12345','jpg')")),
        ("league.link.second", 36, [], answer("public.link_league_player('nccsf:12345','jpg')")),
        ("league.detail", None, [], answer(f"public.session_detail('{teams}','{phone}')")),
        ("team.remove", 31, admin, answer(f"public.cancel_session_sign_up('{teams}','{player(36)}')")),
        # Presets: an admin keeps the game with two teams under a name, reads the list, and deletes the preset.
        ("preset.none", 31, admin, answer("public.list_session_presets()")),
        ("preset.save", 31, admin, answer(f"public.save_session_preset('{teams}','Thursday pickup')")),
        ("preset.list", 31, admin, answer("public.list_session_presets()")),
        # The preset is changed where it stands (migration 0026): as the list last showed it, with the details the app sends.
        ("preset.update", 31, admin, f"select '{CONTRACT_MARK}' || replace(public.update_session_preset((listed.preset ->> 'id')::uuid, "
                                     f"(listed.preset ->> 'updated_at')::timestamptz, 'Friday game', '{preset_sent}'::jsonb)::text, E'\\n', '') "
                                     f"from (select public.list_session_presets() -> 0 as preset) listed"),
        # No API role can read the table, so the preset's id is asked from the list.
        ("preset.delete", 31, admin, answer("public.delete_session_preset((public.list_session_presets() -> 0 ->> 'id')::uuid)")),
        # Photographers (migration 0018). Pat asks with a line, an admin reads the list and approves; Kim asks
        # without one and is turned down; then the role is taken from Pat again. Each account reads where it stands.
        ("photographer.status.member", 33, [], answer("public.photographer_status()")),
        ("photographer.request", 33, [], answer("public.request_photographer('I take photos at the games')")),
        ("photographer.status.pending", 33, [], answer("public.photographer_status()")),
        ("photographer.list", 31, admin, answer("public.list_photographers()")),
        ("photographer.approve", 31, admin, answer(f"public.set_photographer('{race_id(33)}', true)")),
        ("photographer.status.holder", 33, [], answer("public.photographer_status()")),
        ("photographer.list.after", 31, admin, answer("public.list_photographers()")),
        # The gallery's albums (migration 0019), while Pat is a photographer. Pat reads the albums, creates one,
        # changes its details, asks to take the draft down (it is one: the answer is the album, unchanged), reads
        # the list again and deletes it. An album's id and version come from the list, as the app gets them.
        ("gallery.list", 33, [], answer("public.list_gallery_albums_to_manage()")),
        ("gallery.create", 33, [], answer(f"public.save_gallery_album(null, null, '{json.dumps(album)}'::jsonb)")),
        ("gallery.save", 33, [], f"select '{CONTRACT_MARK}' || replace(public.save_gallery_album((own.album ->> 'id')::uuid, "
                                 f"(own.album ->> 'updated_at')::timestamptz, '{json.dumps(album_changed)}'::jsonb)::text, E'\\n', '') "
                                 f"from {own_album}"),
        ("gallery.takedown", 33, [], f"select '{CONTRACT_MARK}' || replace(public.set_gallery_album_published((own.album ->> 'id')::uuid, "
                                     f"(own.album ->> 'updated_at')::timestamptz, false)::text, E'\\n', '') from {own_album}"),
        ("gallery.list.mine", 33, [], answer("public.list_gallery_albums_to_manage()")),
        # Photos (migration 0020), in an album of before: Pat reads its photos, is given a number and two links
        # for one more, says that it arrived, and reads the photos again. Nothing is sent to the bucket.
        ("gallery.photos", 33, [], answer(f"public.list_gallery_photos({tiger})")),
        ("gallery.reserve", 33, [], answer(f"public.reserve_gallery_photos({tiger}, '[{{\"full\": 4567890, \"thumb\": 98765}}]'::jsonb)")),
        ("gallery.confirm", 33, [], answer(f"public.confirm_gallery_photos({tiger}, array[136], array[]::integer[])")),
        ("gallery.photos.after", 33, [], answer(f"public.list_gallery_photos({tiger})")),
        # Removing a photo, and the photo credit (migration 0021). Pat removes the photo they put in, reads the
        # photos again (it is hidden, and named as a removal to finish), and finishes. Then Pat writes the credit
        # of their own draft by hand. Nothing is sent to the bucket.
        ("gallery.removePhotos", 33, [], answer(f"public.remove_gallery_photos({tiger}, array[136])")),
        ("gallery.photos.removing", 33, [], answer(f"public.list_gallery_photos({tiger})")),
        ("gallery.forgetPhotos", 33, [], answer(f"public.forget_gallery_photos({tiger}, array[136])")),
        # Imports from a shared Drive folder (migration 0022). Pat reads the album's imports (there are none), asks for
        # one, reads them again (it waits), and stops it. No importer runs: nothing is read from Drive or sent to the bucket.
        ("gallery.imports", 33, [], answer(f"public.list_gallery_imports({tiger})")),
        ("gallery.requestImport", 33, [], answer(f"public.request_gallery_import({tiger}, '{CONTRACT_FOLDER}', null)")),
        ("gallery.imports.waiting", 33, [], answer(f"public.list_gallery_imports({tiger})")),
        ("gallery.stopImport", 33, [], answer(f"public.stop_gallery_import((public.list_gallery_imports({tiger}) -> 'imports' -> 0 ->> 'id')::uuid)")),
        ("gallery.save.credit", 33, [], f"select '{CONTRACT_MARK}' || replace(public.save_gallery_album((own.album ->> 'id')::uuid, "
                                        f"(own.album ->> 'updated_at')::timestamptz, '{json.dumps(album_credited)}'::jsonb)::text, E'\\n', '') "
                                        f"from {own_album}"),
        ("gallery.delete", 33, [], f"select '{CONTRACT_MARK}' || replace(to_json(public.delete_gallery_album((own.album ->> 'id')::uuid, "
                                   f"(own.album ->> 'updated_at')::timestamptz))::text, E'\\n', '') from {own_album}"),
        ("photographer.request.second", 36, [], answer("public.request_photographer(null)")),
        ("photographer.decline", 31, admin, answer(f"public.decline_photographer_request('{race_id(36)}')")),
        ("photographer.status.declined", 36, [], answer("public.photographer_status()")),
        ("photographer.remove", 31, admin, answer(f"public.set_photographer('{race_id(33)}', false)")),
        ("photographer.status.admin", 31, admin, answer("public.photographer_status()")),
        # Drafts from the schedule: the draft the app builds for a league fixture, saved by the database.
        ("draft.save", 31, admin, rows(f"select * from public.save_pickup_game(null, null, '{draft}'::jsonb)")),
        ("draft.listed", 31, admin, rows("select * from public.list_managed_sessions(0)")),
    ]


CONTRACT_CREDIT = "Contract Studio"   # the credit the contract writes on its album by hand
CONTRACT_FOLDER = "1CONTRACTfolder_000000000-0000001"   # the invented Drive folder the contract asks to import


def contract_album(today):
    """The details of the album the contract creates, and the details it then changes it to. Its day is in the past."""
    day = str(today - datetime.timedelta(days=5))
    return ({"title": "Contract album", "played_on": day, "competition": "Contract cup"},
            {"title": "Contract album, second half", "played_on": str(today - datetime.timedelta(days=4)), "competition": ""})


def contract_facts(today):
    player = lambda number: race_id(1000 + number)
    album, album_changed = contract_album(today)
    fixture, details = contract_draft(today)
    preset_form, preset_details = contract_preset(today)
    noon = datetime.datetime.combine(today, datetime.time(12), tzinfo=datetime.timezone.utc)
    return {"draft_fixture": fixture, "draft_details": details, "preset_form": preset_form, "preset_details": preset_details,
            "now_ms": int(noon.timestamp() * 1000),"teams": CONTRACT_TEAMS, "black": CONTRACT_BLACK, "white": CONTRACT_WHITE, "phone": CONTRACT_PHONE,
            "name_1": race_id(3501), "name_2": race_id(3502), "kim": player(36), "picture": CONTRACT_PICTURE,
            "admin_account": race_id(31), "sam_account": race_id(32), "pat_account": race_id(33), "pat_chinese": "帕特",
            "kim_account": race_id(36),
            "album_details": album, "album_changed": album_changed, "album_slug": album["played_on"] + "-contract-album",
            "album_credited": {**album_changed, "credit": CONTRACT_CREDIT}, "import_folder": CONTRACT_FOLDER,
            "open": CONTRACT_OPEN, "played": CONTRACT_PLAYED, "cancelled": CONTRACT_CANCELLED,
            "sam": player(32), "pat": player(33), "lee": player(34), "guest": player(35),
            "from": str(today - datetime.timedelta(days=40)), "to": str(today + datetime.timedelta(days=40))}


def as_api(account, roles, statement):
    """One transaction that runs `statement` the way the API would: signed out, or as an account."""
    if account is None:
        claims, role = json.dumps({"role": "anon"}), "anon"
    else:
        claims = json.dumps({"sub": race_id(account), "role": "authenticated", "app_metadata": {"roles": roles}})
        role = "authenticated"
    return (f"begin; select set_config('request.jwt.claims', '{claims}', true); "
            f"set local role {role}; {statement}; commit;")


def strip_modules(source):
    """The harness runs the app modules as one script: drop import lines and the export keyword."""
    source = re.sub(r"^\s*import\s+[^;]*;\s*$", "", source, flags=re.MULTILINE)
    return re.sub(r"^export\s+", "", source, flags=re.MULTILINE)


class Failure(Exception):
    """A step did not do what it must. The message is what the person reads."""


def check_local(url):
    """Refuse every address that is not a database on this machine."""
    parts = urllib.parse.urlsplit(url)
    if parts.scheme not in ("postgresql", "postgres"):
        raise Failure("--db-url must be a postgresql:// address")
    redirects = set(urllib.parse.parse_qs(parts.query)) & {"host", "hostaddr", "service"}
    if parts.hostname not in LOOPBACK or redirects:
        raise Failure(f"refusing to touch {parts.hostname or 'an unnamed host'}: this runs only against a "
                      "database on this machine (127.0.0.1, localhost or ::1)")


def migrations(root):
    """[(number, path)] for supabase/migrations/NNNN_*.sql, in order."""
    found = []
    for path in sorted((pathlib.Path(root) / "supabase" / "migrations").glob("*.sql")):
        match = MIGRATION.match(path.name)
        if match:
            found.append((match.group(1), path))
    if not found:
        raise Failure("no migrations found under supabase/migrations")
    return found


def scripts_for(root, number):
    return sorted((pathlib.Path(root) / "supabase" / "tests").glob(f"{number}_*.sql"))


def tail(text, lines=25):
    kept = [line for line in text.strip().splitlines() if line.strip()][-lines:]
    return "\n".join(f"    {line[:400]}" for line in kept)


class Database:
    def __init__(self, url, psql="psql", run=subprocess.run):
        check_local(url)
        self.url, self.psql, self._run = url, psql, run

    def _psql(self, *arguments):
        # psql reads PG* variables; none of them may point this run anywhere else.
        environment = {key: value for key, value in os.environ.items() if not key.startswith("PG")}
        environment["PGCONNECT_TIMEOUT"] = "15"
        command = [self.psql, self.url, "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", *arguments]
        try:
            done = self._run(command, capture_output=True, text=True, env=environment, timeout=900)
        except FileNotFoundError:
            raise Failure(f"{self.psql} was not found; install the PostgreSQL client or pass --psql PATH")
        except subprocess.TimeoutExpired:
            raise Failure("psql did not finish within 15 minutes")
        return done.returncode, done.stdout, done.stderr

    def file(self, path):
        return self._psql("-f", str(path))

    def commands(self, *sql):
        """Run each string in one session, in order. One string is one transaction."""
        arguments = []
        for statement in sql:
            arguments += ["-c", statement]
        return self._psql(*arguments)

    def value(self, sql):
        code, output, errors = self._psql("-c", sql)
        if code != 0:
            raise Failure(f"could not query the database (psql exit {code})\n{tail(errors)}")
        return output.strip()

    def accounts(self):
        return int(self.value("select count(*) from auth.users"))


def require_empty(database):
    looks_right = database.value(
        "select (to_regclass('auth.users') is not null"
        " and exists (select from pg_roles where rolname = 'anon')"
        " and exists (select from pg_roles where rolname = 'authenticated'))::text")
    if looks_right != "true":
        raise Failure("the database does not look like a Supabase project: it needs auth.users and the "
                      "anon and authenticated roles")
    empty = database.value(
        "select (to_regclass('public.profiles') is null and (select count(*) from auth.users) = 0)::text")
    if empty != "true":
        raise Failure("the database is not empty: public.profiles or an account already exists. "
                      "Start from a fresh scratch database.")


def apply(database, migration, say, note=""):
    started = time.monotonic()
    code, _, errors = database.file(migration)
    if code != 0:
        raise Failure(f"{migration.name} did not apply{note} (psql exit {code})\n{tail(errors)}")
    say(f"  ok    apply {migration.name}{note} ({time.monotonic() - started:.1f} s)")


def run_smoke(database, root, say):
    ordered = migrations(root)
    for number, migration in ordered:
        if not scripts_for(root, number):
            raise Failure(f"{migration.name} has no check in supabase/tests/{number}_*.sql")
    require_empty(database)
    count = 0
    for number, migration in ordered:
        apply(database, migration, say)
        for script in scripts_for(root, number):
            code, _, errors = database.file(script)
            if code != 0:
                raise Failure(f"{script.name} failed (psql exit {code})\n{tail(errors)}")
            verdicts = [text.strip() for text in NOTICE.findall(errors) if "rolling back" in text.lower()]
            if not verdicts:
                raise Failure(f"{script.name} ended without saying that its checks passed and that it rolls back"
                              f"\n{tail(errors)}")
            left = database.accounts()
            if left:
                raise Failure(f"{script.name} left {left} account(s) behind; a check must roll everything back")
            count += 1
            say(f"  ok    check {script.name}: {verdicts[-1]}")
    return f"smoke: {len(ordered)} migrations applied to an empty database, {count} check scripts passed"


def fingerprint(database, script, label):
    code, output, errors = database.file(script)
    if code != 0:
        raise Failure(f"{script.name} failed {label} (psql exit {code})\n{tail(errors)}")
    match = FINGERPRINT.search(output)
    if not match:
        raise Failure(f"{script.name} printed no fingerprint {label}\n{tail(output)}")
    return match.group(1)


def run_seed(database, root, say):
    require_empty(database)
    root = pathlib.Path(root)
    ordered = [path for _, path in migrations(root)]
    needed = list(check_seed.REQUIRED_MIGRATIONS)
    if [path.name for path in ordered[:len(needed)]] != needed:
        raise Failure(f"the seed is written for {', '.join(needed)}; they must be the first migrations")
    seed, verify = root / "supabase" / "seed.sql", root / "supabase" / "tests" / "seed_verify.sql"
    source = seed.read_text(encoding="utf-8")
    if source.count(OPT_IN_OFF) != 1 or source.count(OPT_IN_ON) != 1:
        raise Failure("supabase/seed.sql must hold its opt-in line exactly once, commented out")

    for migration in ordered[:len(needed)]:
        apply(database, migration, say)

    code, _, errors = database.file(seed)
    if code == 0 or REFUSAL not in errors:
        raise Failure(f"the seed must refuse to run without its opt-in line ({REFUSAL}); psql exit {code}"
                      f"\n{tail(errors)}")
    if database.accounts():
        raise Failure("the refused seed still wrote accounts")
    say("  ok    seed.sql as committed is refused and writes nothing")

    with tempfile.TemporaryDirectory(prefix="calblue-seed-") as directory:
        opted_in = pathlib.Path(directory) / "seed.sql"
        opted_in.write_text(source.replace(OPT_IN_OFF, OPT_IN_ON), encoding="utf-8")
        code, _, errors = database.file(opted_in)
        if code != 0:
            raise Failure(f"the seed failed with its opt-in line enabled (psql exit {code})\n{tail(errors)}")
        accounts = database.accounts()
        if not accounts:
            raise Failure("the seed reported success and wrote no account")
        say(f"  ok    seed.sql with the opt-in line enabled: {accounts} demo accounts")
        first = fingerprint(database, verify, "after the first seed run")
        say(f"  ok    check {verify.name}: fingerprint {first}")
        code, _, errors = database.file(opted_in)
        if code != 0:
            raise Failure(f"the second seed run failed (psql exit {code})\n{tail(errors)}")
        second = fingerprint(database, verify, "after the second seed run")
        if second != first:
            raise Failure(f"the second seed run changed the data: fingerprint {first} became {second}")
        say(f"  ok    second seed run changed nothing: fingerprint {second}")

    later = ordered[len(needed):]
    for migration in later:
        apply(database, migration, say, note=" over the seeded data")
    return (f"seed: refused without opt-in, installed once, unchanged by a second run; "
            f"{len(later)} later migration(s) applied over the data")


def as_caller(account, roles, call):
    """One transaction that makes `call` the way the API would for that signed-in account."""
    claims = json.dumps({"sub": race_id(account), "role": "authenticated", "app_metadata": {"roles": roles}})
    return (f"begin; select set_config('request.jwt.claims', '{claims}', true); "
            f"set local role authenticated; {call}; commit;")


def together(database, calls, label):
    """Make every call at the same moment, each from its own connection.

    One connection takes an advisory lock. Every caller first asks for the same lock and waits.
    When all of them are waiting the lock is released, and they all proceed at once.
    """
    count = len(calls)
    hold = (
        f"select pg_advisory_lock({GATE})",
        f"do $$ declare arrived integer; begin for attempt in 1..600 loop "
        f"select count(*) into arrived from pg_locks l where l.locktype = 'advisory' and l.classid = 0 "
        f"and l.objid = {GATE} and not l.granted; exit when arrived >= {count}; perform pg_sleep(0.1); "
        f"end loop; if arrived < {count} then raise exception 'only % of {count} callers reached the gate', "
        f"arrived; end if; end $$",
        f"select pg_advisory_unlock({GATE})",
    )
    with concurrent.futures.ThreadPoolExecutor(max_workers=count + 1) as pool:
        gate = pool.submit(database.commands, *hold)
        deadline = time.monotonic() + 30
        while database.value(GATE_HELD) != "1":
            if gate.done() or time.monotonic() > deadline:
                raise Failure(f"{label}: the gate that starts the callers together was never held"
                              f"\n{tail(gate.result()[2]) if gate.done() else ''}".rstrip())
            time.sleep(0.2)
        callers = [pool.submit(database.commands, f"select pg_advisory_lock_shared({GATE})", call)
                   for call in calls]
        results = [caller.result() for caller in callers]
        gate_code, _, gate_errors = gate.result()
    if gate_code != 0:
        raise Failure(f"{label}: the {count} callers did not all start together\n{tail(gate_errors)}")
    failed = [errors for code, _, errors in results if code != 0]
    if failed:
        raise Failure(f"{label}: {len(failed)} of {count} simultaneous calls failed\n{tail(failed[0])}")


def run_race(database, root, say):
    require_empty(database)
    ordered = migrations(root)
    for _, migration in ordered:
        apply(database, migration, say)
    code, _, errors = database.commands(RACE_FIXTURES)
    if code != 0:
        raise Failure(f"the race fixtures did not install (psql exit {code})\n{tail(errors)}")
    say("  ok    fixtures: a session with one place left, and a played session with three present")

    together(database, [as_caller(account, [], f"select public.sign_up_for_session("
                                               f"'{RACE_SESSION}', '{race_id(1000 + account)}')")
                        for account in range(1, RACE_SIGN_UPS + 1)], "sign-up race")
    state = database.value(SIGN_UP_STATE)
    wanted = f"2|{RACE_SIGN_UPS - 1}|{RACE_SIGN_UPS - 1}"
    if state != wanted:
        raise Failure(f"sign-up race: expected {wanted} (places taken | waiting | distinct queue positions), "
                      f"found {state}")
    say(f"  ok    {RACE_SIGN_UPS} simultaneous sign-ups for the last place: 1 seated, "
        f"{RACE_SIGN_UPS - 1} queued, each in a position of their own")

    together(database, [as_caller(21, ["admin"], f"select public.finalise_session('{RACE_PLAYED}', 3, 15)")
                        for _ in range(RACE_FINISHES)], "finish race")
    state = database.value(FINISH_STATE)
    if state != "locked|3|15.00":
        raise Failure(f"finish race: expected locked|3|15.00 (status | charges | total), found {state}")
    say(f"  ok    {RACE_FINISHES} simultaneous finishes of one session: 3 charges of $5.00, written once")
    return (f"race: {len(ordered)} migrations applied; {RACE_SIGN_UPS} simultaneous sign-ups filled exactly "
            f"the one free place; {RACE_FINISHES} simultaneous finishes charged once")


def run_contract(database, root, say, node="node", save=None):
    require_empty(database)
    ordered = migrations(root)
    for _, migration in ordered:
        apply(database, migration, say)
    code, _, errors = database.commands(CONTRACT_FIXTURES)
    if code != 0:
        raise Failure(f"the contract fixtures did not install (psql exit {code})\n{tail(errors)}")
    today = datetime.date.fromisoformat(database.value("select current_date::text"))
    samples = {}
    for name, account, roles, statement in contract_calls(today):
        code, output, errors = database.commands(as_api(account, roles, statement))
        if code != 0:
            raise Failure(f"contract call {name} failed in the database (psql exit {code})\n{tail(errors)}")
        answers = [line[len(CONTRACT_MARK):] for line in output.splitlines() if line.startswith(CONTRACT_MARK)]
        if len(answers) != 1:
            raise Failure(f"contract call {name} returned {len(answers)} answers, expected one\n{tail(output)}")
        try:
            samples[name] = json.loads(answers[0])
        except ValueError:
            raise Failure(f"contract call {name} did not return JSON\n{tail(answers[0])}")
    say(f"  ok    {len(samples)} calls answered by the database, as signed out, a member, a parent and an admin")
    stored = database.value(f"select device_hash from public.session_guests where player_id = '{race_id(3501)}'")
    if stored != hashlib.sha256(CONTRACT_PHONE.encode()).hexdigest():
        raise Failure("the phone's secret is not stored as its SHA-256 hash")
    try:
        signatures = json.loads(database.value(CONTRACT_SIGNATURES))
    except ValueError:
        raise Failure("the database did not list the parameters of its functions")
    missing = sorted(set(CONTRACT_FUNCTIONS) - set(signatures))
    if missing:
        raise Failure(f"the database has no function named {', '.join(missing)}")
    if save:
        pathlib.Path(save).write_text(json.dumps({"samples": samples, "facts": {**contract_facts(today), "today": str(today)}},
                                                 indent=1), encoding="utf-8")

    script = "\n".join([
        *(strip_modules((pathlib.Path(root) / name).read_text(encoding="utf-8")) for name in CONTRACT_SOURCES),
        f"const SAMPLES = {json.dumps(samples)};", f"const FACTS = {json.dumps(contract_facts(today))};",
        f"const SIGNATURES = {json.dumps(signatures)};",
        (pathlib.Path(root) / "scripts" / "contract_harness.js").read_text(encoding="utf-8")])
    try:
        done = database._run([node], input=script, capture_output=True, text=True, timeout=120)
    except FileNotFoundError:
        raise Failure(f"{node} was not found; the contract check runs the app's own JavaScript and needs Node")
    except subprocess.TimeoutExpired:
        raise Failure("the contract harness did not finish within two minutes")
    if done.returncode != 0:
        raise Failure(f"the contract harness stopped (exit {done.returncode})\n{tail(done.stderr)}")
    try:
        records = json.loads(done.stdout)
    except ValueError:
        raise Failure(f"the contract harness printed no result\n{tail(done.stdout)}")
    checked = {record["sample"] for record in records}
    unread = sorted(set(samples) - checked - {"options"})
    if unread:
        raise Failure(f"no screen code read these answers: {', '.join(unread)}")
    refused = [record for record in records if record["problems"]]
    if refused or not records:
        lines = [f"    {record['sample']}: {'; '.join(record['problems'])}" for record in refused]
        raise Failure(f"{len(refused)} of {len(records)} database answers are not what the screens accept\n"
                      + "\n".join(lines))
    say(f"  ok    {len(records)} answers accepted and read correctly by the code the screens use, "
        f"each call sent with the parameter names the database function has")
    return (f"contract: {len(ordered)} migrations applied; {len(samples)} database answers, "
            f"each accepted by the screens' own code")


def main(argv=None, out=None, run=subprocess.run):
    out = sys.stdout if out is None else out
    parser = argparse.ArgumentParser(description="Run migrations and their SQL checks on a throwaway local database.")
    parser.add_argument("command", choices=("smoke", "seed", "race", "contract"))
    parser.add_argument("--db-url", required=True, help="postgresql:// address of an EMPTY local Supabase database")
    parser.add_argument("--psql", default="psql", help="psql executable (default: psql)")
    parser.add_argument("--root", default=str(ROOT), help="repository root (default: this repository)")
    parser.add_argument("--node", default="node", help="Node executable for the contract command (default: node)")
    parser.add_argument("--save", help="contract only: also write the database's answers to this JSON file")
    args = parser.parse_args(argv)

    def say(line=""):
        print(line, file=out, flush=True)

    try:
        database = Database(args.db_url, args.psql, run)
        if args.command == "contract":
            summary = run_contract(database, args.root, say, args.node, args.save)
        else:
            command = {"smoke": run_smoke, "seed": run_seed, "race": run_race}[args.command]
            summary = command(database, args.root, say)
    except Failure as failure:
        say(f"run_db_tests: FAILED — {failure}")
        return 1
    say(f"run_db_tests: ok — {summary}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
