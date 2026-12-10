-- Owner-run ONLY on an idle disposable project with 0001–0014 installed and
-- every business table empty (at most one bootstrap admin account).
-- Synthetic JWT claims and roles; not real Auth or PostgREST.
-- Run the WHOLE script through ROLLBACK. Never run on a member-data project.
BEGIN ISOLATION LEVEL READ COMMITTED;
SELECT set_config('request.jwt.claims','{}',true);
SELECT set_config('request.jwt.claim.sub','',true);
SELECT set_config('request.jwt.claim.role','',true);

CREATE FUNCTION pg_temp.sid(p_number integer) RETURNS uuid LANGUAGE sql SECURITY INVOKER AS $$
  SELECT ('c0440000-0000-4000-8000-' || lpad(p_number::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.ok(p_passed boolean,p_label text) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  IF p_passed IS DISTINCT FROM true THEN RAISE EXCEPTION 'Report smoke failed: %',p_label; END IF;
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
      RAISE EXCEPTION 'Report smoke expected % / % from %, received % / %',
        p_state,p_message,p_statement,actual_state,actual_message;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'Report smoke expected error % from %',p_state,p_statement;
END $$;
CREATE FUNCTION pg_temp.as_user(p_number integer,p_roles jsonb DEFAULT '[]') RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.sid(p_number),
    'role','authenticated','app_metadata',jsonb_build_object('roles',p_roles))::text,true);
END $$;
-- A session five weeks from now, open for sign-up as soon as it is published.
CREATE FUNCTION pg_temp.details(p_type text,p_title text,p_teams jsonb,p_capacity integer) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER AS $$
  SELECT jsonb_build_object('team_id',pg_temp.sid(301),'venue_id',NULL,'title',p_title,
    'field_label',NULL,'timezone','UTC','gather_time',NULL,
    'start_time',to_char(date_trunc('day',statement_timestamp() AT TIME ZONE 'UTC')
      + make_interval(days => 35, hours => 4),'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'end_time',NULL,'capacity',p_capacity,'registration_opens_at',NULL,'registration_closes_at',NULL,
    'kit_color',NULL,'notes',NULL,'game_type',p_type,'teams',p_teams)
$$;
CREATE FUNCTION pg_temp.team(p_name text,p_capacity integer,p_outside boolean) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER AS $$
  SELECT jsonb_build_object('name',p_name,'capacity',p_capacity,'outside',p_outside)
$$;
CREATE TEMP TABLE report_state(label text PRIMARY KEY,id uuid) ON COMMIT DROP;
CREATE FUNCTION pg_temp.at(p_label text) RETURNS uuid LANGUAGE sql SECURITY DEFINER AS $$
  SELECT id FROM pg_temp.report_state WHERE label=p_label
$$;
-- Owner-only: move a session's kick-off into the past, as time would.
CREATE FUNCTION pg_temp.kick_off(p_label text) RETURNS void LANGUAGE sql SECURITY INVOKER AS $$
  UPDATE public.games SET start_time=now()-interval '2 hours',gather_time=NULL,end_time=NULL,
    registration_opens_at=NULL,registration_closes_at=NULL WHERE id=pg_temp.at(p_label)
$$;
-- One player's line of a report: "pickup/training/games/outside/absent", and "account" or "no account".
CREATE FUNCTION pg_temp.line(p_report jsonb,p_player integer) RETURNS text LANGUAGE sql SECURITY INVOKER AS $$
  SELECT coalesce((SELECT concat_ws('/',row_data->>'pickup',row_data->>'training',row_data->>'games',
        row_data->>'outside',row_data->>'absent') || CASE WHEN (row_data->>'has_account')::boolean THEN ' account' ELSE ' no account' END
      FROM jsonb_array_elements(p_report->'players') AS listed(row_data)
     WHERE (row_data->>'player_id')::uuid=pg_temp.sid(p_player)),'not listed')
$$;
-- One session's line of a report: "signed up/played/outside".
CREATE FUNCTION pg_temp.counted(p_report jsonb,p_label text) RETURNS text LANGUAGE sql SECURITY INVOKER AS $$
  SELECT coalesce((SELECT concat_ws('/',row_data->>'signed_up',row_data->>'played',row_data->>'outside')
      FROM jsonb_array_elements(p_report->'sessions') AS listed(row_data)
     WHERE (row_data->>'id')::uuid=pg_temp.at(p_label)),'not listed')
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
  PERFORM pg_temp.ok(position('t.outside' in pg_catalog.pg_get_functiondef(
    to_regprocedure('public.attendance_report(date,date)'))) > 0,'0014 installed');
  -- The report is for signed-in accounts, and inside it for admins, as it was. It only reads.
  PERFORM pg_temp.ok(has_function_privilege('authenticated','public.attendance_report(date,date)','EXECUTE')
    AND NOT has_function_privilege('anon','public.attendance_report(date,date)','EXECUTE')
    AND NOT has_function_privilege('public','public.attendance_report(date,date)','EXECUTE'),'who may call the report');
  PERFORM pg_temp.ok((SELECT p.provolatile='s' AND p.prosecdef FROM pg_catalog.pg_proc p
     WHERE p.oid=to_regprocedure('public.attendance_report(date,date)')),'the report only reads');
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon, authenticated',
    (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid=pg_my_temp_schema()));
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.sid(integer),pg_temp.ok(boolean,text),pg_temp.fails(text,text,text),
  pg_temp.as_user(integer,jsonb),pg_temp.details(text,text,jsonb,integer),pg_temp.team(text,integer,boolean),
  pg_temp.at(text),pg_temp.line(jsonb,integer),pg_temp.counted(jsonb,text) TO anon,authenticated;
REVOKE ALL ON FUNCTION pg_temp.kick_off(text) FROM PUBLIC,anon,authenticated;
GRANT SELECT ON pg_temp.report_state TO anon,authenticated;
GRANT INSERT ON pg_temp.report_state TO authenticated;

-- Accounts: 101 admin, 102 an organiser of Team A, 104-106 members with a player each. 620 is a
-- guest an admin recorded: a player with no account and no phone.
INSERT INTO auth.users(id,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
SELECT pg_temp.sid(account_number),'report-' || account_number || '@example.invalid','{}','{}',now(),now()
  FROM unnest(ARRAY[101,102,104,105,106]) account_number;
UPDATE public.profiles SET roles=ARRAY['admin'] WHERE id=pg_temp.sid(101);
INSERT INTO public.clubs(id,name,is_us) VALUES(pg_temp.sid(201),'Synthetic CalBlue',true);
INSERT INTO public.teams(id,club_id,name) VALUES(pg_temp.sid(301),pg_temp.sid(201),'Team A');
INSERT INTO public.role_grants(account_id,role,team_id) VALUES(pg_temp.sid(102),'organiser',pg_temp.sid(301));
INSERT INTO public.players(id,account_id,display_name) VALUES
  (pg_temp.sid(604),pg_temp.sid(104),'Member A'),(pg_temp.sid(605),pg_temp.sid(105),'Member B'),
  (pg_temp.sid(606),pg_temp.sid(106),'Member C');
INSERT INTO public.players(id,display_name) VALUES(pg_temp.sid(620),'Guest G');

-- Four sessions: a pickup with a team of the club's own and a team of another club; a training; a
-- game whose two teams are the club's own and another club's; and a pickup that is still to come.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(102);
DO $$
DECLARE row_data record; made record;
BEGIN
  FOR made IN SELECT * FROM (VALUES
      ('pickup','pickup',jsonb_build_array(pg_temp.team('Blue',3,false),pg_temp.team('Visitors',3,true)),6),
      ('training','training','[]'::jsonb,10),
      ('game','friendly',jsonb_build_array(pg_temp.team('Home',3,false),pg_temp.team('Away',3,true)),6),
      ('coming','pickup',jsonb_build_array(pg_temp.team('Blue',3,false),pg_temp.team('Visitors',3,true)),6)
    ) AS wanted(label,kind,teams,capacity) LOOP
    SELECT * INTO STRICT row_data FROM public.save_pickup_game(NULL,NULL,
      pg_temp.details(made.kind,'Synthetic ' || made.label,made.teams,made.capacity));
    SELECT * INTO STRICT row_data FROM public.transition_pickup_game(row_data.id,row_data.updated_at,'publish');
    INSERT INTO pg_temp.report_state VALUES(made.label,row_data.id);
    INSERT INTO pg_temp.report_state
      SELECT made.label || '.' || lower(each.team->>'name'),(each.team->>'id')::uuid
        FROM public.list_managed_sessions() managed, jsonb_array_elements(managed.teams) AS each(team)
       WHERE managed.id=row_data.id;
  END LOOP;
END $$;

-- Who signs up where. A plays in the club's own team of the pickup, trains, and plays the game at
-- home. B plays in the other club's team of the pickup and of the game. C is in the other club's
-- team of the pickup and will be marked absent. A name joins the other club's team of the pickup.
-- An admin adds the guest to the club's own team. Everyone signs up for the pickup still to come.
SELECT pg_temp.as_user(104);
DO $$
BEGIN
  PERFORM public.sign_up_for_session(pg_temp.at('pickup'),pg_temp.sid(604),pg_temp.at('pickup.blue'));
  PERFORM public.sign_up_for_session(pg_temp.at('training'),pg_temp.sid(604));
  PERFORM public.sign_up_for_session(pg_temp.at('game'),pg_temp.sid(604),pg_temp.at('game.home'));
  PERFORM public.sign_up_for_session(pg_temp.at('coming'),pg_temp.sid(604),pg_temp.at('coming.visitors'));
END $$;
SELECT pg_temp.as_user(105);
DO $$
BEGIN
  PERFORM public.sign_up_for_session(pg_temp.at('pickup'),pg_temp.sid(605),pg_temp.at('pickup.visitors'));
  PERFORM public.sign_up_for_session(pg_temp.at('game'),pg_temp.sid(605),pg_temp.at('game.away'));
END $$;
SELECT pg_temp.as_user(106);
DO $$
BEGIN
  PERFORM public.sign_up_for_session(pg_temp.at('pickup'),pg_temp.sid(606),pg_temp.at('pickup.visitors'));
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
SET LOCAL ROLE anon;
DO $$
BEGIN
  PERFORM public.sign_up_by_name(pg_temp.at('pickup'),repeat('a',43),pg_temp.sid(901),'Guest One',pg_temp.at('pickup.visitors'));
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(101,'["admin"]');
DO $$
DECLARE before jsonb;
BEGIN
  PERFORM public.add_session_player(pg_temp.at('pickup'),pg_temp.sid(620),pg_temp.at('pickup.blue'),false);
  PERFORM public.mark_session_attendance(pg_temp.at('pickup'),ARRAY[pg_temp.sid(606)],'absent');
  -- Before any kick-off nobody has played anywhere: every count of sessions played is nothing.
  before := public.attendance_report(current_date - 30,current_date + 60);
  PERFORM pg_temp.ok(jsonb_array_length(before->'sessions')=4
    AND pg_temp.counted(before,'pickup')='5/0/0' AND pg_temp.counted(before,'game')='2/0/0'
    AND pg_temp.counted(before,'training')='1/0/0' AND pg_temp.counted(before,'coming')='1/0/0',
    'before kick-off nobody has played, in any team');
  PERFORM pg_temp.ok(pg_temp.line(before,606)='0/0/0/0/1 account' AND pg_temp.line(before,604)='not listed',
    'a player with only an absence is listed; one with nothing yet is not');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);

-- The pickup, the training and the game kick off.
SELECT pg_temp.kick_off('pickup');
SELECT pg_temp.kick_off('training');
SELECT pg_temp.kick_off('game');

SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(101,'["admin"]');
DO $$
DECLARE report jsonb; row_data jsonb;
BEGIN
  report := public.attendance_report(current_date - 30,current_date + 60);
  -- By session: everyone who played is counted as before, and the other clubs' teams apart.
  PERFORM pg_temp.ok(pg_temp.counted(report,'pickup')='5/4/2','the pickup: five on the list, four played, two of them in another club''s team');
  PERFORM pg_temp.ok(pg_temp.counted(report,'game')='2/2/1','the game: two played, one of them in another club''s team');
  PERFORM pg_temp.ok(pg_temp.counted(report,'training')='1/1/0','a session without teams has nobody in another club''s team');
  PERFORM pg_temp.ok(pg_temp.counted(report,'coming')='1/0/0','a session still to come has nobody who played');
  -- By player: a session is in one of the four counts, and only the first three are the club's to charge for.
  PERFORM pg_temp.ok(pg_temp.line(report,604)='1/1/1/0/0 account','the club''s own: one pickup, one training, one game');
  PERFORM pg_temp.ok(pg_temp.line(report,605)='0/0/0/2/0 account','an account that played twice in other clubs'' teams: two there, none of the club''s');
  PERFORM pg_temp.ok(pg_temp.line(report,901)='0/0/0/1/0 no account','a name in another club''s team: one there, and no account');
  PERFORM pg_temp.ok(pg_temp.line(report,620)='1/0/0/0/0 no account','a guest an admin added to the club''s own team: one pickup');
  PERFORM pg_temp.ok(pg_temp.line(report,606)='0/0/0/0/1 account','absent in another club''s team: not played, so not counted there');
  PERFORM pg_temp.ok(jsonb_array_length(report->'players')=5,'five people in the report');
  -- Every player's four counts add up to the sessions they played, and the sessions agree.
  PERFORM pg_temp.ok((SELECT sum((p->>'pickup')::int + (p->>'training')::int + (p->>'games')::int + (p->>'outside')::int)
      FROM jsonb_array_elements(report->'players') AS listed(p))
    = (SELECT sum((s->>'played')::int) FROM jsonb_array_elements(report->'sessions') AS listed(s)),
    'what the players played adds up to what the sessions say');
  PERFORM pg_temp.ok((SELECT sum((p->>'outside')::int) FROM jsonb_array_elements(report->'players') AS listed(p))
    = (SELECT sum((s->>'outside')::int) FROM jsonb_array_elements(report->'sessions') AS listed(s)),
    'and so do the sessions played in other clubs'' teams');
  -- Every row carries the count, and what it carried before.
  FOR row_data IN SELECT p FROM jsonb_array_elements(report->'players') AS listed(p) LOOP
    PERFORM pg_temp.ok(row_data ?& ARRAY['player_id','display_name','has_account','pickup','training','games','absent','excused','late_cancels','outside'],
      'a player''s row has what it had, and the new count');
  END LOOP;
  FOR row_data IN SELECT s FROM jsonb_array_elements(report->'sessions') AS listed(s) LOOP
    PERFORM pg_temp.ok(row_data ?& ARRAY['id','title','game_type','game_date','status','started','signed_up','played','present','absent','excused','unmarked','late_cancels','outside'],
      'a session''s row has what it had, and the new count');
  END LOOP;
  -- An admin moves B to the club's own team of the pickup: the session is the club's to charge for now.
  PERFORM public.move_session_player(pg_temp.at('pickup'),pg_temp.sid(605),pg_temp.at('pickup.blue'));
  report := public.attendance_report(current_date - 30,current_date + 60);
  PERFORM pg_temp.ok(pg_temp.line(report,605)='1/0/0/1/0 account' AND pg_temp.counted(report,'pickup')='5/4/1',
    'moved to the club''s own team, the session counts as the club''s');
  -- The dates and their limits are as they were.
  PERFORM pg_temp.ok(jsonb_array_length(public.attendance_report(current_date + 200,current_date + 210)->'sessions')=0,'other dates, no sessions');
  PERFORM pg_temp.fails('SELECT public.attendance_report(current_date,current_date - 1)','22023','session_invalid');
  PERFORM pg_temp.fails('SELECT public.attendance_report(current_date,current_date + 400)','22023','session_invalid');
END $$;
-- Only an admin reads the report.
SELECT pg_temp.as_user(102);
DO $$
BEGIN
  PERFORM pg_temp.fails('SELECT public.attendance_report(current_date,current_date)','42501','session_forbidden');
END $$;
SELECT pg_temp.as_user(104);
DO $$
BEGIN
  PERFORM pg_temp.fails('SELECT public.attendance_report(current_date,current_date)','42501','session_forbidden');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
SET LOCAL ROLE anon;
DO $$
BEGIN
  PERFORM pg_temp.fails('SELECT public.attendance_report(current_date,current_date)','42501');
END $$;
RESET ROLE;

DO $$
BEGIN
  PERFORM pg_temp.ok((SELECT count(*)=0 FROM public.charges),'reading the report wrote no charge');
  RAISE NOTICE '0014 report smoke passed; rolling back.';
END $$;
ROLLBACK;
