-- Owner-run ONLY on an idle disposable project with 0001–0017 installed and
-- every business table empty (at most one bootstrap admin account).
-- Synthetic JWT claims and roles; not real Auth or PostgREST.
-- Run the WHOLE script through ROLLBACK. Never run on a member-data project.
BEGIN ISOLATION LEVEL READ COMMITTED;
SELECT set_config('request.jwt.claims','{}',true);
SELECT set_config('request.jwt.claim.sub','',true);
SELECT set_config('request.jwt.claim.role','',true);

CREATE FUNCTION pg_temp.sid(p_number integer) RETURNS uuid LANGUAGE sql SECURITY INVOKER AS $$
  SELECT ('c0470000-0000-4000-8000-' || lpad(p_number::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.ok(p_passed boolean,p_label text) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  IF p_passed IS DISTINCT FROM true THEN RAISE EXCEPTION 'Archive smoke failed: %',p_label; END IF;
END $$;
CREATE FUNCTION pg_temp.fails(p_statement text,p_state text,p_message text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER AS $$
DECLARE actual_state text; actual_message text;
BEGIN
  BEGIN
    EXECUTE p_statement;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS actual_state=RETURNED_SQLSTATE,actual_message=MESSAGE_TEXT;
    IF actual_state <> p_state OR (p_message IS NOT NULL AND actual_message <> p_message) THEN
      RAISE EXCEPTION 'Archive smoke expected % / % from %, received % / %',
        p_state,p_message,p_statement,actual_state,actual_message;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'Archive smoke expected error % from %',p_state,p_statement;
END $$;
CREATE FUNCTION pg_temp.as_user(p_number integer,p_roles jsonb DEFAULT '[]') RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.sid(p_number),
    'role','authenticated','app_metadata',jsonb_build_object('roles',p_roles))::text,true);
END $$;
-- A session five weeks from now, for one of the two teams, open for sign-up as soon as it is published.
CREATE FUNCTION pg_temp.details(p_team integer,p_type text,p_title text,p_teams jsonb,p_capacity integer) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER AS $$
  SELECT jsonb_build_object('team_id',pg_temp.sid(p_team),'venue_id',NULL,'title',p_title,
    'field_label',NULL,'timezone','UTC','gather_time',NULL,
    'start_time',to_char(date_trunc('day',statement_timestamp() AT TIME ZONE 'UTC')
      + make_interval(days => 35, hours => 4),'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'end_time',NULL,'capacity',p_capacity,'registration_opens_at',NULL,'registration_closes_at',NULL,
    'kit_color',NULL,'notes',NULL,'game_type',p_type,'teams',p_teams)
$$;
-- Each session of this script by a label, with the version its organiser last saw.
CREATE TEMP TABLE archive_state(label text PRIMARY KEY,id uuid NOT NULL,seen timestamptz NOT NULL) ON COMMIT DROP;
CREATE FUNCTION pg_temp.at(p_label text) RETURNS uuid LANGUAGE sql SECURITY DEFINER AS $$
  SELECT id FROM pg_temp.archive_state WHERE label=p_label
$$;
CREATE FUNCTION pg_temp.seen(p_label text) RETURNS timestamptz LANGUAGE sql SECURITY DEFINER AS $$
  SELECT seen FROM pg_temp.archive_state WHERE label=p_label
$$;
-- What a session holds, read as this script's owner under any role: "sign-ups|teams", or "gone".
-- (After 0017 no session of this script is ever gone.)
CREATE FUNCTION pg_temp.holds(p_label text) RETURNS text LANGUAGE sql SECURITY DEFINER AS $$
  SELECT coalesce((SELECT (SELECT count(*) FROM public.game_registrations r WHERE r.game_id=g.id) || '|'
      || (SELECT count(*) FROM public.session_teams t WHERE t.game_id=g.id)
    FROM public.games g WHERE g.id=pg_temp.at(p_label)),'gone')
$$;
-- Create a session as the caller, publish it unless it is to stay a draft, and remember it.
CREATE FUNCTION pg_temp.make(p_label text,p_team integer,p_type text,p_teams jsonb,p_capacity integer,p_publish boolean DEFAULT true)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER AS $$
DECLARE row_data record;
BEGIN
  SELECT * INTO STRICT row_data FROM public.save_pickup_game(NULL,NULL,
    pg_temp.details(p_team,p_type,'Synthetic ' || p_label,p_teams,p_capacity));
  IF p_publish THEN
    SELECT * INTO STRICT row_data FROM public.transition_pickup_game(row_data.id,row_data.updated_at,'publish');
  END IF;
  INSERT INTO pg_temp.archive_state VALUES(p_label,row_data.id,row_data.updated_at);
END $$;
-- Cancel a session as the caller, and remember the version the cancellation left.
CREATE FUNCTION pg_temp.call_off(p_label text) RETURNS void LANGUAGE plpgsql SECURITY INVOKER AS $$
DECLARE row_data record;
BEGIN
  SELECT * INTO STRICT row_data FROM public.transition_pickup_game(pg_temp.at(p_label),pg_temp.seen(p_label),'cancel','Field closed');
  PERFORM pg_temp.ok(row_data.status='cancelled','cancelled ' || p_label);
  UPDATE pg_temp.archive_state SET seen=row_data.updated_at WHERE label=p_label;
END $$;

-- Whether a session is archived, and the version it has now, read as this script's owner under any role.
CREATE FUNCTION pg_temp.archived(p_label text) RETURNS boolean LANGUAGE sql SECURITY DEFINER AS $$
  SELECT g.archived_at IS NOT NULL FROM public.games g WHERE g.id=pg_temp.at(p_label)
$$;
CREATE FUNCTION pg_temp.version(p_label text) RETURNS timestamptz LANGUAGE sql SECURITY DEFINER AS $$
  SELECT g.updated_at FROM public.games g WHERE g.id=pg_temp.at(p_label)
$$;
-- Whether the list of sessions shows a session to whoever asks.
CREATE FUNCTION pg_temp.listed(p_label text) RETURNS boolean LANGUAGE sql SECURITY INVOKER AS $$
  SELECT EXISTS(SELECT 1 FROM jsonb_array_elements(public.list_sessions()->'sessions') s WHERE s->>'id'=pg_temp.at(p_label)::text)
$$;
-- Whether whoever asks finds a session by reading the table itself.
CREATE FUNCTION pg_temp.readable(p_label text) RETURNS boolean LANGUAGE sql SECURITY INVOKER AS $$
  SELECT EXISTS(SELECT 1 FROM public.games g WHERE g.id=pg_temp.at(p_label))
$$;

DO $$
DECLARE relation_name text; found_rows bigint;
BEGIN
  PERFORM pg_temp.ok(current_user = pg_catalog.pg_get_userbyid(
    (SELECT relowner FROM pg_catalog.pg_class WHERE oid='public.games'::regclass)),'table owner session');
  PERFORM pg_temp.ok((SELECT count(*) FROM auth.users) IN (0,1),'zero or one scratch Auth account');
  FOREACH relation_name IN ARRAY ARRAY['players','venues','clubs','teams','competitions','games',
    'role_grants','competition_registrations','game_registrations','fee_schedules','billing_periods',
    'charges','payments','period_player_summaries','period_account_summaries','session_teams','session_guests'] LOOP
    EXECUTE format('SELECT count(*) FROM public.%I',relation_name) INTO found_rows;
    PERFORM pg_temp.ok(found_rows=0,'empty scratch ' || relation_name);
  END LOOP;
  PERFORM pg_temp.ok(EXISTS(SELECT 1 FROM information_schema.columns c
    WHERE c.table_schema='public' AND c.table_name='games' AND c.column_name='archived_at'),'0017 installed');
  -- The functions 0017 replaced kept the privileges they had.
  PERFORM pg_temp.ok(has_function_privilege('authenticated','public.delete_cancelled_session(uuid,timestamptz)','EXECUTE')
    AND NOT has_function_privilege('anon','public.delete_cancelled_session(uuid,timestamptz)','EXECUTE')
    AND NOT has_function_privilege('public','public.delete_cancelled_session(uuid,timestamptz)','EXECUTE')
    AND has_function_privilege('authenticated','public.list_managed_sessions(integer)','EXECUTE')
    AND NOT has_function_privilege('anon','public.list_managed_sessions(integer)','EXECUTE')
    AND has_function_privilege('authenticated','public.list_pickup_games(integer)','EXECUTE')
    AND NOT has_function_privilege('anon','public.list_pickup_games(integer)','EXECUTE')
    AND has_function_privilege('anon','public.list_sessions(integer,text)','EXECUTE')
    AND has_function_privilege('authenticated','public.list_sessions(integer,text)','EXECUTE')
    AND NOT has_function_privilege('anon','public.session_game(uuid)','EXECUTE')
    AND NOT has_function_privilege('authenticated','public.session_game(uuid)','EXECUTE'),
    'the replaced functions kept their privileges');
  -- A visitor reads the columns of a session they read before, and not the new one.
  PERFORM pg_temp.ok(has_column_privilege('anon','public.games','id','SELECT')
    AND NOT has_column_privilege('anon','public.games','archived_at','SELECT'),'a visitor has no right to the new column');
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon, authenticated',
    (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid=pg_my_temp_schema()));
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.sid(integer),pg_temp.ok(boolean,text),pg_temp.fails(text,text,text),
  pg_temp.as_user(integer,jsonb),pg_temp.details(integer,text,text,jsonb,integer),pg_temp.at(text),pg_temp.seen(text),
  pg_temp.holds(text),pg_temp.make(text,integer,text,jsonb,integer,boolean),pg_temp.call_off(text),
  pg_temp.archived(text),pg_temp.version(text),pg_temp.listed(text),pg_temp.readable(text) TO anon,authenticated;
GRANT SELECT ON pg_temp.archive_state TO anon,authenticated;
GRANT INSERT,UPDATE ON pg_temp.archive_state TO authenticated;

-- Accounts: 101 admin, 102 the organiser of Team A, 103 the organiser of Team B, 104-106 members with a player each.
INSERT INTO auth.users(id,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
SELECT pg_temp.sid(account_number),'archive-' || account_number || '@example.invalid','{}','{}',now(),now()
  FROM unnest(ARRAY[101,102,103,104,105,106]) account_number;
UPDATE public.profiles SET roles=ARRAY['admin'] WHERE id=pg_temp.sid(101);
INSERT INTO public.clubs(id,name,is_us) VALUES(pg_temp.sid(201),'Synthetic CalBlue',true);
INSERT INTO public.teams(id,club_id,name) VALUES(pg_temp.sid(301),pg_temp.sid(201),'Team A'),(pg_temp.sid(302),pg_temp.sid(201),'Team B');
INSERT INTO public.role_grants(account_id,role,team_id) VALUES
  (pg_temp.sid(102),'organiser',pg_temp.sid(301)),(pg_temp.sid(103),'organiser',pg_temp.sid(302));
INSERT INTO public.players(id,account_id,display_name) VALUES
  (pg_temp.sid(604),pg_temp.sid(104),'Member A'),(pg_temp.sid(605),pg_temp.sid(105),'Member B'),
  (pg_temp.sid(606),pg_temp.sid(106),'Member C');

-- Team A's organiser makes six sessions: a pickup with two teams of one ("gone"), a training
-- ("kept"), a training that will be called off and not deleted ("off"), a game ("open"), a draft
-- that is never published ("draft") and a training that will carry a charge ("charged").
-- Team B's organiser makes one training ("other").
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(102);
DO $$
BEGIN
  PERFORM pg_temp.make('gone',301,'pickup',jsonb_build_array(
    jsonb_build_object('name','Blue','capacity',1,'outside',false),jsonb_build_object('name','Visitors','capacity',1,'outside',true)),2);
  PERFORM pg_temp.make('kept',301,'training','[]'::jsonb,5);
  PERFORM pg_temp.make('off',301,'training','[]'::jsonb,5);
  PERFORM pg_temp.make('open',301,'friendly','[]'::jsonb,NULL);
  PERFORM pg_temp.make('draft',301,'pickup','[]'::jsonb,4,false);
  PERFORM pg_temp.make('charged',301,'training','[]'::jsonb,5);
END $$;
SELECT pg_temp.as_user(103);
DO $$ BEGIN PERFORM pg_temp.make('other',302,'training','[]'::jsonb,5); END $$;

-- People sign up: on "gone", an account in the club's own team, a name in the other club's team
-- and an account that waits; two accounts on "kept"; one each on "off", "open" and "charged".
SELECT pg_temp.as_user(104);
DO $$ BEGIN
  PERFORM public.sign_up_for_session(pg_temp.at('gone'),pg_temp.sid(604));
  PERFORM public.sign_up_for_session(pg_temp.at('kept'),pg_temp.sid(604));
  PERFORM public.sign_up_for_session(pg_temp.at('off'),pg_temp.sid(604));
  PERFORM public.sign_up_for_session(pg_temp.at('charged'),pg_temp.sid(604));
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
SET LOCAL ROLE anon;
DO $$
DECLARE result jsonb;
BEGIN
  result := public.sign_up_by_name(pg_temp.at('gone'),repeat('a',43),pg_temp.sid(901),'Guest One');
  PERFORM pg_temp.ok(result->>'status'='registered','a name takes the other club''s place');
  -- A visitor cannot call the function at all.
  PERFORM pg_temp.fails(format('SELECT public.delete_cancelled_session(%L,%L)',pg_temp.at('gone'),pg_temp.seen('gone')),'42501');
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(105);
DO $$
DECLARE result jsonb;
BEGIN
  result := public.sign_up_for_session(pg_temp.at('gone'),pg_temp.sid(605));
  PERFORM pg_temp.ok(result->>'status'='waitlisted','the session is full: the next account waits');
  PERFORM public.sign_up_for_session(pg_temp.at('open'),pg_temp.sid(605));
END $$;
SELECT pg_temp.as_user(106);
DO $$ BEGIN PERFORM public.sign_up_for_session(pg_temp.at('kept'),pg_temp.sid(606)); END $$;
DO $$ BEGIN
  PERFORM pg_temp.ok(pg_temp.holds('gone')='3|2' AND pg_temp.holds('kept')='2|0' AND pg_temp.holds('off')='1|0'
    AND pg_temp.holds('open')='1|0' AND pg_temp.holds('draft')='0|0' AND pg_temp.holds('charged')='1|0'
    AND pg_temp.holds('other')='0|0','seven sessions with their sign-ups and teams');
END $$;

-- Who may delete, and what, is as it was in 0016. A member who organises nothing: nothing.
SELECT pg_temp.as_user(104);
DO $$ BEGIN
  PERFORM pg_temp.fails(format('SELECT public.delete_cancelled_session(%L,%L)',pg_temp.at('gone'),pg_temp.seen('gone')),
    '42501','pickup_forbidden');
END $$;
-- The organiser: a session that is not cancelled is refused, whatever its state.
SELECT pg_temp.as_user(102);
DO $$
BEGIN
  PERFORM pg_temp.fails(format('SELECT public.delete_cancelled_session(%L,%L)',pg_temp.at('gone'),pg_temp.seen('gone')),
    'P0001','pickup_conflict');
  PERFORM pg_temp.fails(format('SELECT public.delete_cancelled_session(%L,%L)',pg_temp.at('open'),pg_temp.seen('open')),
    'P0001','pickup_conflict');
  PERFORM pg_temp.fails(format('SELECT public.delete_cancelled_session(%L,%L)',pg_temp.at('draft'),pg_temp.seen('draft')),
    'P0001','pickup_conflict');
  PERFORM pg_temp.fails(format('SELECT public.delete_cancelled_session(NULL,%L)',pg_temp.seen('gone')),'22023','pickup_invalid');
  PERFORM pg_temp.fails(format('SELECT public.delete_cancelled_session(%L,NULL)',pg_temp.at('gone')),'22023','pickup_invalid');
  PERFORM pg_temp.fails(format('SELECT public.delete_cancelled_session(%L,%L)',pg_temp.at('gone'),'infinity'),'22023','pickup_invalid');
  PERFORM pg_temp.fails(format('SELECT public.delete_cancelled_session(%L,%L)',pg_temp.sid(999),pg_temp.seen('gone')),'P0001','pickup_conflict');
  PERFORM pg_temp.ok(NOT pg_temp.archived('gone') AND NOT pg_temp.archived('open') AND NOT pg_temp.archived('draft'),
    'nothing was archived by a refused call');
END $$;

-- Two sessions are called off. A cancelled session is still shown, as it was before 0017: it is
-- on the list while somebody has a place on it, it has its page, and anyone may read its row.
DO $$
DECLARE before_cancel timestamptz := pg_temp.seen('gone');
BEGIN
  PERFORM pg_temp.call_off('gone');
  PERFORM pg_temp.call_off('off');
  PERFORM pg_temp.fails(format('SELECT public.delete_cancelled_session(%L,%L)',pg_temp.at('gone'),before_cancel),
    'P0001','pickup_conflict');
  PERFORM pg_temp.ok(pg_temp.holds('gone')='3|2' AND NOT pg_temp.archived('gone'),'a version from before the cancellation archives nothing');
END $$;
SELECT pg_temp.as_user(103);
DO $$ BEGIN
  PERFORM pg_temp.fails(format('SELECT public.delete_cancelled_session(%L,%L)',pg_temp.at('gone'),pg_temp.seen('gone')),
    '42501','pickup_forbidden');
END $$;
SELECT pg_temp.as_user(104);
DO $$ BEGIN
  PERFORM pg_temp.ok(pg_temp.listed('gone') AND pg_temp.listed('off') AND pg_temp.listed('kept'),
    'before it is deleted, a cancelled session is on the list of who has a place on it');
  PERFORM pg_temp.ok(public.session_detail(pg_temp.at('gone'))->'session'->>'status'='cancelled','and it has its page');
  PERFORM pg_temp.ok(pg_temp.readable('gone') AND pg_temp.readable('off') AND pg_temp.readable('kept') AND NOT pg_temp.readable('draft'),
    'and a member reads its row, as any session that is not a draft');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
SET LOCAL ROLE anon;
DO $$ BEGIN
  PERFORM pg_temp.ok(pg_temp.readable('gone') AND pg_temp.readable('kept') AND NOT pg_temp.readable('draft'),
    'and so does a visitor');
END $$;
RESET ROLE;

-- A cancelled session that has a charge is never deleted.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(102);
DO $$ BEGIN PERFORM pg_temp.call_off('charged'); END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
INSERT INTO public.charges(player_id,account_id,game_id,kind,description,amount,charge_date,source)
  VALUES(pg_temp.sid(604),pg_temp.sid(104),pg_temp.at('charged'),'adjustment','Synthetic charge',5,current_date,'manual');
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(102);
DO $$ BEGIN
  PERFORM pg_temp.fails(format('SELECT public.delete_cancelled_session(%L,%L)',pg_temp.at('charged'),pg_temp.seen('charged')),
    'P0001','pickup_conflict');
  PERFORM pg_temp.ok(pg_temp.holds('charged')='1|0' AND NOT pg_temp.archived('charged'),'a session with a charge is not archived');
END $$;

-- The organiser deletes the cancelled session. The answer is its id. Nothing is removed: the
-- session is there with its sign-ups and its teams, and it is archived.
DO $$
BEGIN
  PERFORM pg_temp.ok(public.delete_cancelled_session(pg_temp.at('gone'),pg_temp.seen('gone'))=pg_temp.at('gone'),
    'the organiser deletes the cancelled session');
  PERFORM pg_temp.ok(pg_temp.holds('gone')='3|2' AND pg_temp.archived('gone'),
    'the session is kept with its sign-ups and its teams, and it is archived');
  -- Asked again, with the version it was deleted at or with the one that left: refused.
  PERFORM pg_temp.fails(format('SELECT public.delete_cancelled_session(%L,%L)',pg_temp.at('gone'),pg_temp.seen('gone')),
    'P0001','pickup_conflict');
  PERFORM pg_temp.fails(format('SELECT public.delete_cancelled_session(%L,%L)',pg_temp.at('gone'),pg_temp.version('gone')),
    'P0001','pickup_conflict');
  -- Its organiser no longer has it to manage, on either list, and its page is not found.
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM public.list_managed_sessions() managed WHERE managed.id=pg_temp.at('gone'))
    AND (SELECT count(*)=5 FROM public.list_managed_sessions()),'Manage sessions lists the five that are left for this team');
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM public.list_pickup_games() managed WHERE managed.id=pg_temp.at('gone'))
    AND (SELECT count(*)=1 FROM public.list_pickup_games()),'the old list of pickup games no longer has it');
  PERFORM pg_temp.fails(format('SELECT public.session_detail(%L)',pg_temp.at('gone')),'P0001','session_not_found');
  -- The row itself is still there for its organiser to read, with the day it was archived.
  PERFORM pg_temp.ok((SELECT g.archived_at IS NOT NULL AND g.status='cancelled' FROM public.games g WHERE g.id=pg_temp.at('gone')),
    'its organiser still reads the row itself');
END $$;

-- Who had a place on it no longer finds it: not on the list, not by its address, not in the
-- table. A session that was only called off is still there.
SELECT pg_temp.as_user(104);
DO $$ BEGIN
  PERFORM pg_temp.ok(NOT pg_temp.listed('gone') AND pg_temp.listed('off') AND pg_temp.listed('kept'),
    'who had a place no longer finds it on the list; a session that is only cancelled is still there');
  PERFORM pg_temp.fails(format('SELECT public.session_detail(%L)',pg_temp.at('gone')),'P0001','session_not_found');
  PERFORM pg_temp.ok(public.session_detail(pg_temp.at('off'))->'session'->>'status'='cancelled',
    'a cancelled session that was not deleted still has its page');
  PERFORM pg_temp.fails(format('SELECT public.cancel_session_sign_up(%L,%L)',pg_temp.at('gone'),pg_temp.sid(604)),'P0001','session_not_found');
  PERFORM pg_temp.ok(NOT pg_temp.readable('gone') AND pg_temp.readable('off') AND pg_temp.readable('kept'),
    'a member who reads the table itself no longer finds it');
END $$;
SELECT pg_temp.as_user(105);
DO $$ BEGIN
  PERFORM pg_temp.fails(format('SELECT public.sign_up_for_session(%L,%L)',pg_temp.at('gone'),pg_temp.sid(605)),'P0001','session_not_found');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
SET LOCAL ROLE anon;
DO $$ BEGIN
  PERFORM pg_temp.ok(NOT pg_temp.listed('gone') AND pg_temp.listed('off') AND pg_temp.listed('kept'),'nor does a visitor find it on the list');
  PERFORM pg_temp.fails(format('SELECT public.session_detail(%L)',pg_temp.at('gone')),'P0001','session_not_found');
  PERFORM pg_temp.fails(format('SELECT public.sign_up_by_name(%L,%L,%L,%L)',pg_temp.at('gone'),repeat('b',43),pg_temp.sid(902),'Guest Two'),
    'P0001','session_not_found');
  PERFORM pg_temp.ok(NOT pg_temp.readable('gone') AND pg_temp.readable('off') AND pg_temp.readable('kept') AND NOT pg_temp.readable('draft'),
    'a visitor who reads the table itself finds what is public and not archived');
  -- The new column is not a visitor's to read.
  PERFORM pg_temp.fails('SELECT g.archived_at FROM public.games g LIMIT 1','42501');
END $$;
RESET ROLE;
-- Nor does an admin find it on a list or by its address. The row is theirs to read.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(101,'["admin"]');
DO $$ BEGIN
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM public.list_managed_sessions() managed WHERE managed.id=pg_temp.at('gone'))
    AND (SELECT count(*)=6 FROM public.list_managed_sessions()),'an admin''s Manage sessions lists the six that are left');
  PERFORM pg_temp.fails(format('SELECT public.session_detail(%L)',pg_temp.at('gone')),'P0001','session_not_found');
  PERFORM pg_temp.ok(NOT pg_temp.listed('gone'),'nor is it on an admin''s list of sessions');
  PERFORM pg_temp.ok(pg_temp.readable('gone'),'an admin still reads the row itself');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
DO $$
DECLARE entry public.audit_log;
BEGIN
  -- Nothing was removed, and nothing else was touched.
  PERFORM pg_temp.ok((SELECT count(*)=8 FROM public.game_registrations) AND (SELECT count(*)=2 FROM public.session_teams),
    'no sign-up and no team was removed');
  PERFORM pg_temp.ok((SELECT g.status='cancelled' AND g.cancellation_reason='Field closed' AND g.title='Synthetic gone'
      AND g.archived_at IS NOT NULL FROM public.games g WHERE g.id=pg_temp.at('gone')),'the session is the cancelled session it was');
  PERFORM pg_temp.ok(pg_temp.holds('kept')='2|0' AND pg_temp.holds('off')='1|0' AND pg_temp.holds('open')='1|0'
    AND pg_temp.holds('draft')='0|0' AND pg_temp.holds('charged')='1|0' AND pg_temp.holds('other')='0|0'
    AND (SELECT count(*)=1 FROM public.games g WHERE g.archived_at IS NOT NULL),
    'every other session holds what it held, and none of them is archived');
  PERFORM pg_temp.ok((SELECT count(*)=4 FROM public.players)
    AND EXISTS(SELECT 1 FROM public.players p WHERE p.id=pg_temp.sid(901) AND p.display_name='Guest One')
    AND EXISTS(SELECT 1 FROM public.session_guests g WHERE g.player_id=pg_temp.sid(901))
    AND (SELECT count(*)=6 FROM public.profiles p WHERE p.id IN (SELECT pg_temp.sid(n) FROM generate_series(101,106) n)),
    'no player, no name and no account was touched');
  -- The audit log says who archived it, with the session before and after.
  SELECT * INTO STRICT entry FROM public.audit_log a WHERE a.table_name='games' AND a.action='update';
  PERFORM pg_temp.ok(entry.actor_id=pg_temp.sid(102) AND entry.row_id=pg_temp.at('gone')::text
    AND entry.before->>'title'='Synthetic gone' AND entry.before->>'status'='cancelled' AND entry.before->>'archived_at' IS NULL
    AND entry.after->>'status'='cancelled' AND entry.after->>'archived_at' IS NOT NULL,
    'the audit log holds who archived the session, and the session before and after');
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM public.audit_log a WHERE a.action='delete'),'the audit log has no deletion');
END $$;

-- Team B's organiser deletes their own cancelled session. An admin deletes any: a draft that was
-- called off, and a game that had a sign-up. Not even an admin deletes the one that has a charge.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(103);
DO $$ BEGIN
  PERFORM pg_temp.call_off('other');
  PERFORM pg_temp.ok(public.delete_cancelled_session(pg_temp.at('other'),pg_temp.seen('other'))=pg_temp.at('other'),
    'another team''s organiser deletes their own');
  PERFORM pg_temp.ok((SELECT count(*)=0 FROM public.list_managed_sessions()),'and has nothing left to manage');
END $$;
SELECT pg_temp.as_user(101,'["admin"]');
DO $$ BEGIN
  PERFORM pg_temp.call_off('draft');
  PERFORM pg_temp.ok(public.delete_cancelled_session(pg_temp.at('draft'),pg_temp.seen('draft'))=pg_temp.at('draft'),
    'an admin deletes a draft that was called off');
  PERFORM pg_temp.call_off('open');
  PERFORM pg_temp.ok(public.delete_cancelled_session(pg_temp.at('open'),pg_temp.seen('open'))=pg_temp.at('open'),
    'an admin deletes a cancelled game that had a sign-up');
  PERFORM pg_temp.fails(format('SELECT public.delete_cancelled_session(%L,%L)',pg_temp.at('charged'),pg_temp.seen('charged')),
    'P0001','pickup_conflict');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);

DO $$
BEGIN
  PERFORM pg_temp.ok((SELECT count(*)=7 FROM public.games) AND (SELECT count(*)=4 FROM public.games g WHERE g.archived_at IS NOT NULL)
    AND NOT pg_temp.archived('kept') AND NOT pg_temp.archived('off') AND NOT pg_temp.archived('charged'),
    'the seven sessions are all there: four archived, three not');
  PERFORM pg_temp.ok((SELECT count(*)=4 FROM public.audit_log a WHERE a.table_name='games' AND a.action='update'
      AND a.after->>'archived_at' IS NOT NULL) AND NOT EXISTS(SELECT 1 FROM public.audit_log a WHERE a.action='delete'),
    'four sessions deleted, four audit entries, nothing removed');
  PERFORM pg_temp.ok((SELECT count(*)=4 FROM public.players) AND (SELECT count(*)=8 FROM public.game_registrations)
    AND (SELECT count(*)=2 FROM public.session_teams),'the players, the sign-ups and the teams are all there');
END $$;

-- The way back, which no screen offers: the table's owner clears archived_at, and the session is
-- the cancelled session it was, on its organiser's list again.
UPDATE public.games SET archived_at=NULL WHERE id=pg_temp.at('other');
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(103);
DO $$ BEGIN
  PERFORM pg_temp.ok((SELECT count(*)=1 FROM public.list_managed_sessions() managed
    WHERE managed.id=pg_temp.at('other') AND managed.status='cancelled'),'the table''s owner can bring one back');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
DO $$ BEGIN RAISE NOTICE '0017 archive smoke passed; rolling back.'; END $$;
ROLLBACK;
