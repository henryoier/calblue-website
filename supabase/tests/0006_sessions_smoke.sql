-- Owner-run ONLY on an idle disposable project with 0001–0006 installed and
-- every business table empty (at most one bootstrap admin account).
-- Synthetic JWT claims and roles; not real Auth, PostgREST or concurrent
-- sessions (scripts/run_db_tests.py race covers real concurrency in CI).
-- Run the WHOLE script through ROLLBACK. Never run on a member-data project.
BEGIN ISOLATION LEVEL READ COMMITTED;
SELECT set_config('request.jwt.claims','{}',true);
SELECT set_config('request.jwt.claim.sub','',true);
SELECT set_config('request.jwt.claim.role','',true);

CREATE FUNCTION pg_temp.sid(p_number integer) RETURNS uuid LANGUAGE sql SECURITY INVOKER AS $$
  SELECT ('c0340000-0000-4000-8000-' || lpad(p_number::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.ok(p_passed boolean,p_label text) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  IF p_passed IS DISTINCT FROM true THEN RAISE EXCEPTION 'Session smoke failed: %',p_label; END IF;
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
      RAISE EXCEPTION 'Session smoke expected % / % from %, received % / %',
        p_state,p_message,p_statement,actual_state,actual_message;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'Session smoke expected error % from %',p_state,p_statement;
END $$;
CREATE FUNCTION pg_temp.as_user(p_number integer,p_roles jsonb DEFAULT '[]') RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.sid(p_number),
    'role','authenticated','app_metadata',jsonb_build_object('roles',p_roles))::text,true);
END $$;
CREATE FUNCTION pg_temp.details(p_type text,p_team uuid,p_capacity integer,p_days integer DEFAULT 35)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER AS $$
  SELECT jsonb_build_object('team_id',p_team,'venue_id',NULL,'title','Synthetic ' || p_type,
    'field_label',NULL,'timezone','UTC','gather_time',NULL,
    'start_time',to_char(date_trunc('day',statement_timestamp() AT TIME ZONE 'UTC')
      + make_interval(days => p_days, hours => 4),'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'end_time',NULL,'capacity',p_capacity,'registration_opens_at',NULL,
    'registration_closes_at',NULL,'kit_color',NULL,'notes','Bring both shirts','game_type',p_type)
$$;
-- Owner-only: move a session's kick-off into the past, as time would.
CREATE FUNCTION pg_temp.kick_off(p_session uuid) RETURNS void LANGUAGE sql SECURITY INVOKER AS $$
  UPDATE public.games SET start_time=now()-interval '2 hours',gather_time=NULL,end_time=NULL,
    registration_opens_at=NULL,registration_closes_at=NULL WHERE id=p_session
$$;
CREATE TEMP TABLE session_state(label text PRIMARY KEY,id uuid) ON COMMIT DROP;

DO $$
DECLARE relation_name text; found_rows bigint;
BEGIN
  PERFORM pg_temp.ok(current_user = pg_catalog.pg_get_userbyid(
    (SELECT relowner FROM pg_catalog.pg_class WHERE oid='public.games'::regclass)),'table owner session');
  PERFORM pg_temp.ok((SELECT count(*) FROM auth.users) IN (0,1),'zero or one scratch Auth account');
  FOREACH relation_name IN ARRAY ARRAY['players','venues','clubs','teams','competitions','games',
    'role_grants','competition_registrations','game_registrations','fee_schedules','billing_periods',
    'charges','payments','period_player_summaries','period_account_summaries'] LOOP
    EXECUTE format('SELECT count(*) FROM public.%I',relation_name) INTO found_rows;
    PERFORM pg_temp.ok(found_rows=0,'empty scratch ' || relation_name);
  END LOOP;
  PERFORM pg_temp.ok(to_regprocedure('public.finalise_session(uuid,integer,numeric)') IS NOT NULL,'0006 installed');
  -- What each API role may call: two reads and two sign-up-by-name calls for anyone, ten
  -- signed-in calls, no helper.
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM unnest(ARRAY[
      'public.list_sessions(integer,text)','public.session_detail(uuid,text)',
      'public.sign_up_by_name(uuid,text,uuid,text,uuid)',
      'public.cancel_sign_up_by_name(uuid,text,uuid)']) AS open_call(signature)
    WHERE NOT has_function_privilege('anon',open_call.signature,'EXECUTE')
       OR NOT has_function_privilege('authenticated',open_call.signature,'EXECUTE')),'calls open to everyone');
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM unnest(ARRAY[
      'public.sign_up_for_session(uuid,uuid,uuid)','public.cancel_session_sign_up(uuid,uuid)',
      'public.mark_session_attendance(uuid,uuid[],text)',
      'public.add_session_player(uuid,uuid,uuid,boolean)','public.move_session_player(uuid,uuid,uuid)',
      'public.list_sessions_to_finish()','public.preview_session_charges(uuid)',
      'public.finalise_session(uuid,integer,numeric)','public.attendance_report(date,date)',
      'public.list_managed_sessions(integer)']) AS callable(signature)
    WHERE has_function_privilege('anon',callable.signature,'EXECUTE')
       OR NOT has_function_privilege('authenticated',callable.signature,'EXECUTE')),'signed-in calls only');
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM unnest(ARRAY[
      'public.session_game(uuid)','public.session_summary(uuid)','public.session_my_sign_ups(uuid,text)',
      'public.session_my_players(text)','public.session_sign_up_result(uuid)',
      'public.session_teams_json(uuid)','public.session_fill_teams(uuid)','public.session_sync_limits(uuid)',
      'public.session_team_details(jsonb)',
      'public.session_device_hash(text)','public.session_sign_up_open(uuid)',
      'public.session_seat(uuid,uuid,uuid)','public.session_unseat(uuid,uuid)','public.guard_session_team()',
      'public.session_attendance_counts(uuid)','public.session_charge_lines(uuid)',
      'public.validate_pickup_game_details(jsonb)','public.promote_from_waitlist(uuid)',
      'public.finalise_game_attendance_internal(uuid)']) AS helper(signature)
    WHERE has_function_privilege('anon',helper.signature,'EXECUTE')
       OR has_function_privilege('authenticated',helper.signature,'EXECUTE')),'helpers stay private');
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon, authenticated',
    (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid=pg_my_temp_schema()));
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.sid(integer),pg_temp.ok(boolean,text),pg_temp.fails(text,text,text),
  pg_temp.as_user(integer,jsonb),pg_temp.details(text,uuid,integer,integer) TO anon,authenticated;
REVOKE ALL ON FUNCTION pg_temp.kick_off(uuid) FROM PUBLIC,anon,authenticated;
GRANT SELECT ON pg_temp.session_state TO anon,authenticated;
GRANT INSERT,UPDATE ON pg_temp.session_state TO authenticated;

-- Accounts: 101 admin, 102 team organiser, 103 captain, 104-108 members,
-- 106 also a parent, 109 an account with no player, 110 a child with a login.
INSERT INTO auth.users(id,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
SELECT pg_temp.sid(account_number),'session-' || account_number || '@example.invalid','{}','{}',now(),now()
  FROM generate_series(101,110) account_number;
UPDATE public.profiles SET roles=ARRAY['admin'] WHERE id=pg_temp.sid(101);
UPDATE public.profiles SET display_name='Parent P' WHERE id=pg_temp.sid(106);
INSERT INTO public.clubs(id,name,is_us) VALUES(pg_temp.sid(201),'Synthetic CalBlue',true);
INSERT INTO public.teams(id,club_id,name) VALUES
  (pg_temp.sid(301),pg_temp.sid(201),'Team A'),(pg_temp.sid(302),pg_temp.sid(201),'Team B');
INSERT INTO public.role_grants(account_id,role,team_id) VALUES
  (pg_temp.sid(102),'organiser',pg_temp.sid(301)),(pg_temp.sid(103),'captain',pg_temp.sid(301));
INSERT INTO public.players(id,account_id,display_name,verification_status,preferred_number,default_positions) VALUES
  (pg_temp.sid(603),pg_temp.sid(103),'Captain K','verified',NULL,'{}'),
  (pg_temp.sid(604),pg_temp.sid(104),'Member A','verified',7,'{CM}'),
  (pg_temp.sid(605),pg_temp.sid(105),'Member B','pending',NULL,'{}'),
  (pg_temp.sid(606),pg_temp.sid(106),'Parent P','pending',NULL,'{}'),
  (pg_temp.sid(607),pg_temp.sid(107),'Member C','pending',NULL,'{}'),
  (pg_temp.sid(608),pg_temp.sid(108),'Member D','pending',NULL,'{}');
INSERT INTO public.players(id,guardian_account_id,display_name,date_of_birth)
  VALUES(pg_temp.sid(616),pg_temp.sid(106),'Child L',current_date - 3000);
INSERT INTO public.players(id,account_id,display_name,date_of_birth)
  VALUES(pg_temp.sid(610),pg_temp.sid(110),'Child With Login',current_date - 3000);
INSERT INTO public.players(id,display_name) VALUES(pg_temp.sid(620),'Guest G');
INSERT INTO public.fee_schedules(name,game_type,amount,effective_from)
  VALUES('Synthetic pickup fee','pickup',5,current_date - 400);

-- Sessions are created through the management functions, now for both types.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(101,'["admin"]');
DO $$
DECLARE row_data record;
BEGIN
  SELECT * INTO STRICT row_data FROM public.save_pickup_game(NULL,NULL,
    pg_temp.details('pickup',pg_temp.sid(301),2));
  SELECT * INTO STRICT row_data FROM public.transition_pickup_game(row_data.id,row_data.updated_at,'publish');
  INSERT INTO pg_temp.session_state VALUES('s1',row_data.id);
  SELECT * INTO STRICT row_data FROM public.save_pickup_game(NULL,NULL,
    pg_temp.details('training',pg_temp.sid(301),NULL,36));
  PERFORM pg_temp.ok((SELECT g.game_type='training' AND g.status='draft' FROM public.games g
    WHERE g.id=row_data.id),'training draft created');
  PERFORM pg_temp.fails(format('SELECT * FROM public.save_pickup_game(%L,%L,%L::jsonb)',row_data.id,
    row_data.updated_at,pg_temp.details('pickup',pg_temp.sid(301),NULL,36)),'22023','pickup_invalid');
  SELECT * INTO STRICT row_data FROM public.save_pickup_game(row_data.id,row_data.updated_at,
    pg_temp.details('training',pg_temp.sid(301),NULL,36) - 'game_type');
  PERFORM pg_temp.ok((SELECT g.game_type='training' FROM public.games g WHERE g.id=row_data.id),
    'an edit without a type keeps the type');
  SELECT * INTO STRICT row_data FROM public.transition_pickup_game(row_data.id,row_data.updated_at,'publish');
  INSERT INTO pg_temp.session_state VALUES('t1',row_data.id);
  PERFORM pg_temp.fails(format('SELECT * FROM public.save_pickup_game(NULL,NULL,%L::jsonb)',
    pg_temp.details('league',pg_temp.sid(301),2)),'22023','pickup_invalid');
  PERFORM pg_temp.fails(format('SELECT * FROM public.save_pickup_game(NULL,NULL,%L::jsonb)',
    pg_temp.details('pickup',pg_temp.sid(301),2) || '{"game_type":null}'),'22023','pickup_invalid');
  PERFORM pg_temp.fails(format('UPDATE public.games SET title=%L WHERE id=%L','Direct',row_data.id),
    '42501','pickup_rpc_required');
  PERFORM pg_temp.fails('INSERT INTO public.games(game_type,title,start_time) '
    'VALUES(''training'',''Direct'',now()+interval ''9 days'')','42501','pickup_rpc_required');
END $$;
SELECT pg_temp.as_user(102);
DO $$
DECLARE row_data record;
BEGIN
  SELECT * INTO STRICT row_data FROM public.save_pickup_game(NULL,NULL,
    pg_temp.details('training',pg_temp.sid(301),NULL,37));
  PERFORM pg_temp.ok(row_data.status='draft','a team organiser creates a training session');
  PERFORM pg_temp.fails(format('SELECT * FROM public.save_pickup_game(NULL,NULL,%L::jsonb)',
    pg_temp.details('training',pg_temp.sid(302),NULL,37)),'42501','pickup_forbidden');
  PERFORM pg_temp.ok((SELECT count(*)=3 FROM public.list_managed_sessions())
    AND (SELECT count(*)=2 FROM public.list_managed_sessions() listed WHERE listed.game_type='training')
    AND (SELECT count(*)=1 FROM public.list_pickup_games()),'management lists show both types');
END $$;

-- Signed out: sessions, the fee, the notes and who is coming. No roster, no account calls.
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
SET LOCAL ROLE anon;
DO $$
DECLARE listing jsonb; detail jsonb; s1 uuid;
BEGIN
  SELECT state.id INTO STRICT s1 FROM pg_temp.session_state state WHERE state.label='s1';
  listing := public.list_sessions();
  PERFORM pg_temp.ok(jsonb_array_length(listing->'sessions')=2 AND listing->'signed_in'='false'::jsonb
    AND listing->'players'='[]'::jsonb AND listing->'has_more'='false'::jsonb,'signed-out list');
  PERFORM pg_temp.ok((listing->'sessions'->0->>'id')::uuid=s1
    AND (listing->'sessions'->0->>'fee')::numeric=5 AND (listing->'sessions'->1->>'fee')::numeric=0
    AND listing->'sessions'->0->>'game_type'='pickup' AND listing->'sessions'->1->>'game_type'='training'
    AND (listing->'sessions'->0->>'capacity')::integer=2 AND listing->'sessions'->1->'capacity'='null'::jsonb
    AND listing->'sessions'->0->'places_taken'='0'::jsonb AND listing->'sessions'->0->'sign_up_open'='true'::jsonb
    AND listing->'sessions'->0->>'notes'='Bring both shirts' AND listing->'sessions'->0->'my_sign_ups'='[]'::jsonb
    AND listing->'sessions'->0->'teams'='[]'::jsonb,
    'signed-out list fields');
  detail := public.session_detail(s1);
  PERFORM pg_temp.ok(detail->'attendees'='[]'::jsonb AND detail->'waitlist'='[]'::jsonb
    AND detail->'roster'='null'::jsonb AND NOT detail->'viewer' ? 'names_visible'
    AND detail->'viewer'->'signed_in'='false'::jsonb AND detail->'session'->>'notes'='Bring both shirts',
    'signed-out detail has the list and the notes but no roster');
  PERFORM pg_temp.fails(format('SELECT public.sign_up_for_session(%L,%L)',s1,pg_temp.sid(604)),'42501');
  PERFORM pg_temp.fails('SELECT public.list_sessions_to_finish()','42501');
  PERFORM pg_temp.fails('SELECT public.list_sessions(-1)','22023','session_invalid');
  PERFORM pg_temp.fails(format('SELECT public.session_detail(%L)',pg_temp.sid(999)),'P0001','session_not_found');
END $$;
RESET ROLE;

-- Sign-up: places first, then the waitlist; a repeat returns the same sign-up.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(104);
DO $$
DECLARE result jsonb; s1 uuid;
BEGIN
  SELECT state.id INTO STRICT s1 FROM pg_temp.session_state state WHERE state.label='s1';
  result := public.sign_up_for_session(s1,pg_temp.sid(604));
  PERFORM pg_temp.ok(result->>'status'='registered' AND result->'waitlist_position'='null'::jsonb,'first place');
  result := public.sign_up_for_session(s1,pg_temp.sid(604));
  PERFORM pg_temp.ok(result->>'status'='registered','a repeat returns the same sign-up');
  PERFORM pg_temp.fails(format('SELECT public.sign_up_for_session(%L,%L)',s1,pg_temp.sid(605)),
    '42501','session_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.sign_up_for_session(%L,%L)',pg_temp.sid(999),pg_temp.sid(604)),
    'P0001','session_not_found');
  PERFORM pg_temp.fails('SELECT public.sign_up_for_session(NULL,NULL)','22023','session_invalid');
  PERFORM pg_temp.fails(format('SELECT public.cancel_session_sign_up(%L,%L)',s1,pg_temp.sid(605)),
    '42501','session_forbidden');
END $$;
SELECT pg_temp.as_user(105);
DO $$
DECLARE result jsonb; detail jsonb; s1 uuid;
BEGIN
  SELECT state.id INTO STRICT s1 FROM pg_temp.session_state state WHERE state.label='s1';
  result := public.sign_up_for_session(s1,pg_temp.sid(605));
  PERFORM pg_temp.ok(result->>'status'='registered','an unverified player takes the last place');
  detail := public.session_detail(s1);
  PERFORM pg_temp.ok(jsonb_typeof(detail->'attendees')='array' AND detail->'roster'='null'::jsonb
    AND detail->'session'->>'notes'='Bring both shirts'
    AND jsonb_array_length(detail->'my_sign_ups')=1,'an unverified member sees the list and their own sign-up');
END $$;
SELECT pg_temp.as_user(106);
DO $$
DECLARE result jsonb; listing jsonb; s1 uuid;
BEGIN
  SELECT state.id INTO STRICT s1 FROM pg_temp.session_state state WHERE state.label='s1';
  result := public.sign_up_for_session(s1,pg_temp.sid(616));
  PERFORM pg_temp.ok(result->>'status'='waitlisted' AND (result->>'waitlist_position')::integer=1,
    'a parent puts a child on the waitlist of a full session');
  result := public.sign_up_for_session(s1,pg_temp.sid(606));
  PERFORM pg_temp.ok(result->>'status'='waitlisted' AND (result->>'waitlist_position')::integer=2,'second in the queue');
  listing := public.list_sessions();
  PERFORM pg_temp.ok(listing->'signed_in'='true'::jsonb AND jsonb_array_length(listing->'players')=2
    AND (listing->'players'->0->>'id')::uuid=pg_temp.sid(606) AND listing->'players'->0->'is_self'='true'::jsonb
    AND (listing->'players'->1->>'id')::uuid=pg_temp.sid(616) AND listing->'players'->1->'can_sign_up'='true'::jsonb
    AND listing->'sessions'->0->'places_taken'='2'::jsonb AND listing->'sessions'->0->'waiting'='2'::jsonb
    AND jsonb_array_length(listing->'sessions'->0->'my_sign_ups')=2
    AND (listing->'sessions'->0->'my_sign_ups'->0->>'player_id')::uuid=pg_temp.sid(616)
    AND (listing->'sessions'->0->'my_sign_ups'->0->>'waitlist_position')::integer=1
    AND (listing->'sessions'->0->'my_sign_ups'->1->>'waitlist_position')::integer=2
    AND listing->'sessions'->1->'my_sign_ups'='[]'::jsonb,'a parent sees both identities and both positions');
END $$;
SELECT pg_temp.as_user(110);
DO $$
DECLARE listing jsonb; s1 uuid;
BEGIN
  SELECT state.id INTO STRICT s1 FROM pg_temp.session_state state WHERE state.label='s1';
  PERFORM pg_temp.fails(format('SELECT public.sign_up_for_session(%L,%L)',s1,pg_temp.sid(610)),
    '42501','session_forbidden');
  listing := public.list_sessions();
  PERFORM pg_temp.ok(jsonb_array_length(listing->'players')=1
    AND listing->'players'->0->'can_sign_up'='false'::jsonb,'a child with a login cannot sign up alone');
END $$;
SELECT pg_temp.as_user(109);
DO $$
DECLARE s1 uuid;
BEGIN
  SELECT state.id INTO STRICT s1 FROM pg_temp.session_state state WHERE state.label='s1';
  PERFORM pg_temp.fails(format('SELECT public.sign_up_for_session(%L,%L)',s1,pg_temp.sid(604)),
    '42501','session_forbidden');
  PERFORM pg_temp.ok(public.list_sessions()->'players'='[]'::jsonb,'an account with no player has nobody to sign up');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
SELECT pg_temp.ok((SELECT count(*)=4 FROM public.game_registrations)
  AND (SELECT r.jersey_number=7 AND r.positions='{CM}' AND r.registered_by=pg_temp.sid(104)
       AND r.participation='player' FROM public.game_registrations r WHERE r.player_id=pg_temp.sid(604))
  AND (SELECT r.registered_by=pg_temp.sid(106) FROM public.game_registrations r WHERE r.player_id=pg_temp.sid(616)),
  'one row per player, with the usual number and positions copied');

-- Who sees names: verified members, the session's organisers, captains, admins.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(104);
DO $$
DECLARE detail jsonb; s1 uuid;
BEGIN
  SELECT state.id INTO STRICT s1 FROM pg_temp.session_state state WHERE state.label='s1';
  detail := public.session_detail(s1);
  PERFORM pg_temp.ok(detail->'viewer'->'can_check_in'='false'::jsonb
    AND jsonb_array_length(detail->'attendees')=2 AND detail->'attendees'->0->>'display_name'='Member A'
    AND (detail->'attendees'->0->>'jersey_number')::integer=7
    AND jsonb_array_length(detail->'waitlist')=2 AND detail->'waitlist'->0->>'display_name'='Child L'
    AND detail->'roster'='null'::jsonb,'a verified member sees who is coming');
  PERFORM pg_temp.fails(format('SELECT public.mark_session_attendance(%L,ARRAY[%L]::uuid[],''present'')',
    s1,pg_temp.sid(604)),'42501','session_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.preview_session_charges(%L)',s1),'42501','session_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.finalise_session(%L,0,0)',s1),'42501','session_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.add_session_player(%L,%L,NULL,true)',s1,pg_temp.sid(620)),'42501','session_forbidden');
  PERFORM pg_temp.fails('SELECT public.attendance_report(current_date,current_date)','42501','session_forbidden');
  PERFORM pg_temp.ok(public.list_sessions_to_finish()->'sessions'='[]'::jsonb,'a member has nothing to finish');
END $$;
SELECT pg_temp.as_user(102);
DO $$
DECLARE detail jsonb; s1 uuid;
BEGIN
  SELECT state.id INTO STRICT s1 FROM pg_temp.session_state state WHERE state.label='s1';
  detail := public.session_detail(s1);
  PERFORM pg_temp.ok(detail->'viewer'->'can_check_in'='false'::jsonb
    AND detail->'roster'='null'::jsonb,'a team organiser sees names but runs no check-in');
END $$;
SELECT pg_temp.as_user(103);
DO $$
DECLARE detail jsonb; s1 uuid;
BEGIN
  SELECT state.id INTO STRICT s1 FROM pg_temp.session_state state WHERE state.label='s1';
  detail := public.session_detail(s1);
  PERFORM pg_temp.ok(detail->'viewer'->'can_check_in'='true'::jsonb AND detail->'viewer'->'is_admin'='false'::jsonb
    AND jsonb_array_length(detail->'roster')=4
    AND detail->'roster'->0->>'display_name'='Member A' AND detail->'roster'->0->>'status'='registered'
    AND detail->'roster'->0->'billable'='true'::jsonb AND detail->'roster'->2->>'status'='waitlisted',
    'a captain receives the check-in roster');
END $$;

-- Cancelling frees a place for the longest waiter; coming back means the back of the queue.
SELECT pg_temp.as_user(104);
DO $$
DECLARE result jsonb; s1 uuid;
BEGIN
  SELECT state.id INTO STRICT s1 FROM pg_temp.session_state state WHERE state.label='s1';
  result := public.cancel_session_sign_up(s1,pg_temp.sid(604));
  PERFORM pg_temp.ok(result->>'status'='cancelled' AND result->'late_cancel'='false'::jsonb,'cancel before the deadline');
  result := public.cancel_session_sign_up(s1,pg_temp.sid(604));
  PERFORM pg_temp.ok(result->>'status'='cancelled','cancelling twice changes nothing');
  result := public.sign_up_for_session(s1,pg_temp.sid(604));
  PERFORM pg_temp.ok(result->>'status'='waitlisted' AND (result->>'waitlist_position')::integer=2,
    'signing up again joins the back of the queue');
END $$;
SELECT pg_temp.as_user(108);
DO $$
DECLARE s1 uuid;
BEGIN
  SELECT state.id INTO STRICT s1 FROM pg_temp.session_state state WHERE state.label='s1';
  PERFORM pg_temp.fails(format('SELECT public.cancel_session_sign_up(%L,%L)',s1,pg_temp.sid(608)),
    'P0001','session_conflict');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
SELECT pg_temp.ok((SELECT r.status='registered' FROM public.game_registrations r WHERE r.player_id=pg_temp.sid(616))
  AND (SELECT r.status='waitlisted' FROM public.game_registrations r WHERE r.player_id=pg_temp.sid(606))
  AND (SELECT count(*)=4 FROM public.game_registrations),'the longest waiter moved in, and no second row appeared');

-- More room moves waiting players in; less room than people is refused.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(101,'["admin"]');
DO $$
DECLARE row_data record; s1 uuid;
BEGIN
  SELECT state.id INTO STRICT s1 FROM pg_temp.session_state state WHERE state.label='s1';
  SELECT listed.id,listed.updated_at INTO STRICT row_data FROM public.list_managed_sessions() listed WHERE listed.id=s1;
  SELECT * INTO STRICT row_data FROM public.save_pickup_game(s1,row_data.updated_at,
    pg_temp.details('pickup',pg_temp.sid(301),3));
  PERFORM pg_temp.ok((public.session_detail(s1)->'session'->>'places_taken')::integer=3
    AND (public.session_detail(s1)->'session'->>'waiting')::integer=1
    AND public.session_detail(s1)->'waitlist'->0->>'display_name'='Member A','raising the limit promotes in order');
  PERFORM pg_temp.fails(format('SELECT * FROM public.save_pickup_game(%L,%L,%L::jsonb)',s1,row_data.updated_at,
    pg_temp.details('pickup',pg_temp.sid(301),2)),'22023','pickup_capacity_conflict');
  SELECT * INTO STRICT row_data FROM public.save_pickup_game(s1,row_data.updated_at,
    pg_temp.details('pickup',pg_temp.sid(301),NULL));
  PERFORM pg_temp.ok((public.session_detail(s1)->'session'->>'places_taken')::integer=4
    AND (public.session_detail(s1)->'session'->>'waiting')::integer=0,'removing the limit seats everyone waiting');
  SELECT * INTO STRICT row_data FROM public.save_pickup_game(s1,row_data.updated_at,
    pg_temp.details('pickup',pg_temp.sid(301),4));
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
UPDATE public.games SET waitlist_enabled=false WHERE id=(SELECT state.id FROM pg_temp.session_state state WHERE state.label='s1');
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(108);
SELECT pg_temp.fails(format('SELECT public.sign_up_for_session(%L,%L)',state.id,pg_temp.sid(608)),
  'P0001','session_full') FROM pg_temp.session_state state WHERE state.label='s1';
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
UPDATE public.games SET waitlist_enabled=true WHERE id=(SELECT state.id FROM pg_temp.session_state state WHERE state.label='s1');
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(108);
SELECT pg_temp.ok(public.sign_up_for_session(state.id,pg_temp.sid(608))->>'status'='waitlisted','queue of one')
  FROM pg_temp.session_state state WHERE state.label='s1';
SELECT pg_temp.as_user(107);
SELECT pg_temp.ok((public.sign_up_for_session(state.id,pg_temp.sid(607))->>'waitlist_position')::integer=2,'queue of two')
  FROM pg_temp.session_state state WHERE state.label='s1';

-- After the sign-up deadline: no new sign-ups, and a cancellation is recorded as late.
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
UPDATE public.games SET registration_closes_at=now()-interval '1 minute'
  WHERE id=(SELECT state.id FROM pg_temp.session_state state WHERE state.label='s1');
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(103);
SELECT pg_temp.fails(format('SELECT public.sign_up_for_session(%L,%L)',state.id,pg_temp.sid(603)),
  'P0001','session_closed') FROM pg_temp.session_state state WHERE state.label='s1';
SELECT pg_temp.as_user(105);
SELECT pg_temp.ok(public.cancel_session_sign_up(state.id,pg_temp.sid(605))->'late_cancel'='true'::jsonb,'late cancellation')
  FROM pg_temp.session_state state WHERE state.label='s1';
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
SELECT pg_temp.ok((SELECT r.status='registered' FROM public.game_registrations r WHERE r.player_id=pg_temp.sid(608))
  AND (SELECT r.status='cancelled' AND r.late_cancel AND r.cancelled_at IS NOT NULL
       FROM public.game_registrations r WHERE r.player_id=pg_temp.sid(605)),'a late cancellation still frees the place');
UPDATE public.games SET registration_closes_at=NULL
  WHERE id=(SELECT state.id FROM pg_temp.session_state state WHERE state.label='s1');

-- Sign-up closed by the organiser: nobody new, but check-in and cancelling work.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(101,'["admin"]');
DO $$
DECLARE row_data record; s1 uuid;
BEGIN
  SELECT state.id INTO STRICT s1 FROM pg_temp.session_state state WHERE state.label='s1';
  SELECT listed.id,listed.updated_at INTO STRICT row_data FROM public.list_managed_sessions() listed WHERE listed.id=s1;
  SELECT * INTO STRICT row_data FROM public.transition_pickup_game(s1,row_data.updated_at,'close');
  PERFORM pg_temp.ok(row_data.status='reg_closed','sign-up closed');
END $$;
SELECT pg_temp.as_user(103);
DO $$
DECLARE counts jsonb; s1 uuid;
BEGIN
  SELECT state.id INTO STRICT s1 FROM pg_temp.session_state state WHERE state.label='s1';
  PERFORM pg_temp.fails(format('SELECT public.sign_up_for_session(%L,%L)',s1,pg_temp.sid(603)),'P0001','session_closed');
  counts := public.mark_session_attendance(s1,ARRAY[pg_temp.sid(616),pg_temp.sid(604),pg_temp.sid(616)],'present');
  PERFORM pg_temp.ok(counts->'signed_up'='4'::jsonb AND counts->'present'='2'::jsonb AND counts->'unmarked'='2'::jsonb
    AND counts->'waiting'='1'::jsonb,'a captain marks two players present');
  counts := public.mark_session_attendance(s1,ARRAY[pg_temp.sid(606)],'excused');
  PERFORM pg_temp.ok(counts->'excused'='1'::jsonb AND counts->'unmarked'='1'::jsonb,'excused');
  PERFORM pg_temp.fails(format('SELECT public.mark_session_attendance(%L,ARRAY[%L]::uuid[],''present'')',
    s1,pg_temp.sid(605)),'P0001','session_conflict');
  PERFORM pg_temp.fails(format('SELECT public.mark_session_attendance(%L,ARRAY[%L]::uuid[],''late'')',
    s1,pg_temp.sid(604)),'22023','session_invalid');
  PERFORM pg_temp.fails(format('SELECT public.mark_session_attendance(%L,ARRAY[]::uuid[],''present'')',s1),
    '22023','session_invalid');
  PERFORM pg_temp.fails(format('SELECT public.mark_session_attendance(%L,ARRAY[NULL]::uuid[],''present'')',s1),
    '22023','session_invalid');
  PERFORM pg_temp.fails(format('SELECT public.add_session_player(%L,%L,NULL,true)',s1,pg_temp.sid(620)),'42501','session_forbidden');
END $$;
SELECT pg_temp.as_user(106);
SELECT pg_temp.fails(format('SELECT public.cancel_session_sign_up(%L,%L)',state.id,pg_temp.sid(616)),
  'P0001','session_conflict') FROM pg_temp.session_state state WHERE state.label='s1';
SELECT pg_temp.as_user(108);
SELECT pg_temp.ok(public.cancel_session_sign_up(state.id,pg_temp.sid(608))->>'status'='cancelled','cancel while sign-up is closed')
  FROM pg_temp.session_state state WHERE state.label='s1';
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
SELECT pg_temp.ok((SELECT r.attendance='present' AND r.checked_in_by=pg_temp.sid(103) AND r.checked_in_at IS NOT NULL
       FROM public.game_registrations r WHERE r.player_id=pg_temp.sid(616))
  AND (SELECT r.attendance='excused' AND r.checked_in_by=pg_temp.sid(103) AND r.checked_in_at IS NULL
       FROM public.game_registrations r WHERE r.player_id=pg_temp.sid(606))
  AND (SELECT r.status='registered' FROM public.game_registrations r WHERE r.player_id=pg_temp.sid(607)),
  'marks are stamped, and the waiting player moved in while sign-up was closed');

-- Walk-ins: admins only; a full session's limit rises by exactly one each time.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(101,'["admin"]');
DO $$
DECLARE counts jsonb; s1 uuid;
BEGIN
  SELECT state.id INTO STRICT s1 FROM pg_temp.session_state state WHERE state.label='s1';
  counts := public.add_session_player(s1,pg_temp.sid(620),NULL,true);
  PERFORM pg_temp.ok(counts->'signed_up'='5'::jsonb AND counts->'capacity'='5'::jsonb AND counts->'present'='3'::jsonb,
    'a guest is added to a full session and the limit rises by one');
  counts := public.add_session_player(s1,pg_temp.sid(608),NULL,true);
  PERFORM pg_temp.ok(counts->'signed_up'='6'::jsonb AND counts->'capacity'='6'::jsonb AND counts->'present'='4'::jsonb,
    'someone who had cancelled is added back');
  counts := public.add_session_player(s1,pg_temp.sid(620),NULL,true);
  PERFORM pg_temp.ok(counts->'signed_up'='6'::jsonb AND counts->'capacity'='6'::jsonb,'adding the same person twice changes nothing');
  PERFORM pg_temp.fails(format('SELECT public.add_session_player(%L,%L,NULL,true)',s1,pg_temp.sid(998)),'22023','session_invalid');
  PERFORM pg_temp.ok(public.list_sessions_to_finish()->'sessions'='[]'::jsonb,'nothing to finish before kick-off');
  PERFORM pg_temp.fails(format('SELECT public.finalise_session(%L,4,20)',s1),'P0001','session_not_started');
END $$;

-- After kick-off: the to-finish list, the preview and finishing.
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
SELECT pg_temp.kick_off(state.id) FROM pg_temp.session_state state WHERE state.label='s1';
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(103);
DO $$
DECLARE due jsonb; preview jsonb; result jsonb; s1 uuid;
BEGIN
  SELECT state.id INTO STRICT s1 FROM pg_temp.session_state state WHERE state.label='s1';
  due := public.list_sessions_to_finish();
  PERFORM pg_temp.ok(jsonb_array_length(due->'sessions')=1 AND (due->'sessions'->0->>'id')::uuid=s1
    AND due->'sessions'->0->'counts'->'signed_up'='6'::jsonb AND due->'sessions'->0->'counts'->'present'='4'::jsonb
    AND due->'sessions'->0->'counts'->'excused'='1'::jsonb AND due->'sessions'->0->'counts'->'unmarked'='1'::jsonb,
    'a captain sees the session waiting to be finished');
  PERFORM pg_temp.ok(public.list_sessions()->'sessions'->0->>'game_type'='training',
    'a started session leaves the member list');
  preview := public.preview_session_charges(s1);
  PERFORM pg_temp.ok(preview->'can_finish'='true'::jsonb AND preview->'finished'='false'::jsonb
    AND (preview->>'fee')::numeric=5 AND (preview->>'no_show_fee')::numeric=0
    AND (preview->>'players')::integer=5 AND (preview->>'total')::numeric=25
    AND jsonb_array_length(preview->'charged')=5 AND jsonb_array_length(preview->'not_charged')=1,'preview totals');
  PERFORM pg_temp.ok(preview->'charged'->0->>'display_name'='Child L' AND preview->'charged'->0->'via_guardian'='true'::jsonb
    AND preview->'charged'->0->>'payer_name'='Parent P' AND preview->'charged'->0->>'kind'='game_fee'
    AND preview->'charged'->1->>'display_name'='Guest G' AND preview->'charged'->1->'billable'='false'::jsonb
    AND preview->'charged'->0->'unmarked'='false'::jsonb
    AND (SELECT listed->>'kind'='game_fee' AND listed->'unmarked'='true'::jsonb AND (listed->>'amount')::numeric=5
           FROM jsonb_array_elements(preview->'charged') listed WHERE listed->>'display_name'='Member C')
    AND preview->'not_charged'->0->>'display_name'='Parent P' AND preview->'not_charged'->0->>'reason'='excused'
    AND preview->'not_charged'->0->'unmarked'='false'::jsonb,
    'preview lines say who pays and why others do not; the list is the attendance, so the unmarked player played');
  PERFORM pg_temp.fails(format('SELECT public.finalise_session(%L,4,20)',s1),'P0001','session_changed');
  PERFORM pg_temp.fails(format('SELECT public.finalise_session(%L,5,24.99)',s1),'P0001','session_changed');
  PERFORM pg_temp.fails(format('SELECT public.finalise_session(%L,-1,0)',s1),'22023','session_invalid');
  result := public.finalise_session(s1,5,25);
  PERFORM pg_temp.ok(result->>'status'='locked' AND result->'already_finished'='false'::jsonb
    AND (result->>'players')::integer=5 AND (result->>'total')::numeric=25,'finished');
  result := public.finalise_session(s1,0,0);
  PERFORM pg_temp.ok(result->'already_finished'='true'::jsonb AND (result->>'players')::integer=5
    AND (result->>'total')::numeric=25,'finishing twice changes nothing');
  PERFORM pg_temp.ok(public.preview_session_charges(s1)->'finished'='true'::jsonb
    AND public.list_sessions_to_finish()->'sessions'='[]'::jsonb,'a finished session leaves the to-finish list');
  PERFORM pg_temp.fails(format('SELECT public.mark_session_attendance(%L,ARRAY[%L]::uuid[],''present'')',
    s1,pg_temp.sid(607)),'P0001','session_conflict');
END $$;
SELECT pg_temp.as_user(107);
DO $$
DECLARE s1 uuid;
BEGIN
  SELECT state.id INTO STRICT s1 FROM pg_temp.session_state state WHERE state.label='s1';
  PERFORM pg_temp.fails(format('SELECT public.cancel_session_sign_up(%L,%L)',s1,pg_temp.sid(607)),'P0001','session_conflict');
END $$;
SELECT pg_temp.as_user(105);
SELECT pg_temp.fails(format('SELECT public.sign_up_for_session(%L,%L)',state.id,pg_temp.sid(605)),
  'P0001','session_closed') FROM pg_temp.session_state state WHERE state.label='s1';
SELECT pg_temp.as_user(101,'["admin"]');
SELECT pg_temp.fails(format('SELECT public.add_session_player(%L,%L,NULL,true)',state.id,pg_temp.sid(605)),
  'P0001','session_conflict') FROM pg_temp.session_state state WHERE state.label='s1';
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
SELECT pg_temp.ok((SELECT count(*)=5 AND sum(c.amount)=25 AND min(c.amount)=5 AND bool_and(c.kind='game_fee' AND c.source='auto')
       FROM public.charges c WHERE c.game_id=state.id)
  AND (SELECT c.account_id=pg_temp.sid(106) FROM public.charges c WHERE c.game_id=state.id AND c.player_id=pg_temp.sid(616))
  AND (SELECT c.account_id=pg_temp.sid(104) FROM public.charges c WHERE c.game_id=state.id AND c.player_id=pg_temp.sid(604))
  AND (SELECT c.account_id IS NULL FROM public.charges c WHERE c.game_id=state.id AND c.player_id=pg_temp.sid(620))
  AND (SELECT r.attendance='present' AND r.checked_in_by IS NULL AND r.checked_in_at IS NULL
       FROM public.game_registrations r WHERE r.game_id=state.id AND r.player_id=pg_temp.sid(607))
  AND (SELECT c.account_id=pg_temp.sid(107) FROM public.charges c WHERE c.game_id=state.id AND c.player_id=pg_temp.sid(607))
  AND (SELECT count(*)=0 FROM public.game_registrations r WHERE r.game_id=state.id AND r.status='registered' AND r.attendance='unknown')
  AND (SELECT g.status='locked' AND g.attendance_locked_at IS NOT NULL AND g.capacity=6 FROM public.games g WHERE g.id=state.id),
  'one charge per player who played, on the right account; the unmarked player is recorded as present with no organiser''s stamp; the session is locked')
  FROM pg_temp.session_state state WHERE state.label='s1';

-- A free training session: open to an unverified player, finished with no charge.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(105);
SELECT pg_temp.ok(public.sign_up_for_session(state.id,pg_temp.sid(605))->>'status'='registered','training sign-up')
  FROM pg_temp.session_state state WHERE state.label='t1';
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
SELECT pg_temp.kick_off(state.id) FROM pg_temp.session_state state WHERE state.label='t1';
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(101,'["admin"]');
DO $$
DECLARE preview jsonb; result jsonb; t1 uuid;
BEGIN
  SELECT state.id INTO STRICT t1 FROM pg_temp.session_state state WHERE state.label='t1';
  preview := public.preview_session_charges(t1);
  PERFORM pg_temp.ok((preview->>'fee')::numeric=0 AND preview->'charged'='[]'::jsonb
    AND preview->'not_charged'->0->>'reason'='no_fee' AND preview->'not_charged'->0->'unmarked'='true'::jsonb
    AND (preview->>'total')::numeric=0,'a session with no fee charges nobody, and its unmarked player played');
  result := public.finalise_session(t1,0,0);
  PERFORM pg_temp.ok(result->>'status'='locked' AND (result->>'players')::integer=0
    AND (SELECT listed->>'attendance'='present' FROM jsonb_array_elements(public.session_detail(t1)->'roster') listed
          WHERE listed->>'display_name'='Member B')
    AND public.preview_session_charges(t1)->'not_charged'->0->'unmarked'='false'::jsonb,
    'finishing a session with no fee records the attendance: the unmarked player is present');
END $$;

-- A cancelled session keeps its sign-ups and is never charged. A no-show fee
-- set on a session is previewed and written. A queue is never jumped.
DO $$
DECLARE row_data record; s2 uuid; s3 uuid; s4 uuid;
BEGIN
  SELECT * INTO STRICT row_data FROM public.save_pickup_game(NULL,NULL,pg_temp.details('pickup',pg_temp.sid(301),5,38));
  SELECT * INTO STRICT row_data FROM public.transition_pickup_game(row_data.id,row_data.updated_at,'publish');
  s2 := row_data.id;
  INSERT INTO pg_temp.session_state VALUES('s2',s2);
  SELECT * INTO STRICT row_data FROM public.save_pickup_game(NULL,NULL,pg_temp.details('pickup',pg_temp.sid(301),NULL,39));
  SELECT * INTO STRICT row_data FROM public.transition_pickup_game(row_data.id,row_data.updated_at,'publish');
  s3 := row_data.id;
  INSERT INTO pg_temp.session_state VALUES('s3',s3);
  SELECT * INTO STRICT row_data FROM public.save_pickup_game(NULL,NULL,pg_temp.details('pickup',pg_temp.sid(301),1,40));
  SELECT * INTO STRICT row_data FROM public.transition_pickup_game(row_data.id,row_data.updated_at,'publish');
  s4 := row_data.id;
  INSERT INTO pg_temp.session_state VALUES('s4',s4);
END $$;
SELECT pg_temp.as_user(104);
SELECT pg_temp.ok(public.sign_up_for_session(state.id,pg_temp.sid(604))->>'status'='registered','sign-up ' || state.label)
  FROM pg_temp.session_state state WHERE state.label IN ('s2','s3','s4');
SELECT pg_temp.as_user(108);
SELECT pg_temp.ok(public.sign_up_for_session(state.id,pg_temp.sid(608))->>'status'='registered','second sign-up s3')
  FROM pg_temp.session_state state WHERE state.label='s3';
SELECT pg_temp.as_user(105);
SELECT pg_temp.ok(public.sign_up_for_session(state.id,pg_temp.sid(605))->>'status'='waitlisted','waiting on s4')
  FROM pg_temp.session_state state WHERE state.label='s4';
SELECT pg_temp.as_user(101,'["admin"]');
DO $$
DECLARE row_data record; s2 uuid;
BEGIN
  SELECT state.id INTO STRICT s2 FROM pg_temp.session_state state WHERE state.label='s2';
  SELECT listed.id,listed.updated_at INTO STRICT row_data FROM public.list_managed_sessions() listed WHERE listed.id=s2;
  SELECT * INTO STRICT row_data FROM public.transition_pickup_game(s2,row_data.updated_at,'cancel','Field closed');
  PERFORM pg_temp.ok(public.session_detail(s2)->'session'->>'status'='cancelled'
    AND public.session_detail(s2)->'session'->>'cancellation_reason'='Field closed'
    AND (public.session_detail(s2)->'session'->>'places_taken')::integer=1,'a cancelled session keeps its sign-ups');
  PERFORM pg_temp.ok((SELECT listed->>'status'='cancelled' AND listed->>'cancellation_reason'='Field closed'
        AND listed->'sign_up_open'='false'::jsonb
      FROM jsonb_array_elements(public.list_sessions()->'sessions') listed WHERE (listed->>'id')::uuid=s2),
    'a cancelled session people had signed up for stays on the list, so that they see it is off');
  PERFORM pg_temp.fails(format('SELECT public.finalise_session(%L,0,0)',s2),'P0001','session_conflict');
  PERFORM pg_temp.fails(format('SELECT public.mark_session_attendance(%L,ARRAY[%L]::uuid[],''present'')',
    s2,pg_temp.sid(604)),'P0001','session_conflict');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
UPDATE public.games SET no_show_fee_override=3 WHERE id=(SELECT state.id FROM pg_temp.session_state state WHERE state.label='s3');
SELECT pg_temp.kick_off(state.id) FROM pg_temp.session_state state WHERE state.label='s3';
-- Room appears without a promotion (an owner edit): the next sign-up must not jump the queue.
UPDATE public.games SET capacity=2 WHERE id=(SELECT state.id FROM pg_temp.session_state state WHERE state.label='s4');
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(107);
SELECT pg_temp.ok(public.sign_up_for_session(state.id,pg_temp.sid(607))->>'status'='waitlisted','a newcomer waits behind the queue')
  FROM pg_temp.session_state state WHERE state.label='s4';
SELECT pg_temp.as_user(101,'["admin"]');
DO $$
DECLARE preview jsonb; result jsonb; report jsonb; s3 uuid; s4 uuid;
BEGIN
  SELECT state.id INTO STRICT s3 FROM pg_temp.session_state state WHERE state.label='s3';
  SELECT state.id INTO STRICT s4 FROM pg_temp.session_state state WHERE state.label='s4';
  PERFORM pg_temp.ok(public.session_detail(s4)->'attendees'->1->>'display_name'='Member B'
    AND public.session_detail(s4)->'waitlist'->0->>'display_name'='Member C','the waiting player was seated first');
  PERFORM public.mark_session_attendance(s3,ARRAY[pg_temp.sid(604)],'present');
  -- The list is the attendance: until someone marks the second player, they count as having played.
  report := public.attendance_report(current_date - 2,current_date + 60);
  PERFORM pg_temp.ok((SELECT (listed->>'played')::integer=2 AND (listed->>'present')::integer=1
        AND (listed->>'unmarked')::integer=1 AND listed->'started'='true'::jsonb AND listed->>'status'<>'locked'
      FROM jsonb_array_elements(report->'sessions') listed WHERE (listed->>'id')::uuid=s3)
    AND (SELECT (listed->>'pickup')::integer=2 AND (listed->>'absent')::integer=0
      FROM jsonb_array_elements(report->'players') listed WHERE listed->>'display_name'='Member D')
    AND (SELECT (listed->>'played')::integer=0 AND (listed->>'signed_up')::integer=2 AND listed->'started'='false'::jsonb
      FROM jsonb_array_elements(report->'sessions') listed WHERE (listed->>'id')::uuid=s4),
    'once a session has started an unmarked player counts as having played; before kick-off nobody has');
  preview := public.preview_session_charges(s3);
  PERFORM pg_temp.ok((preview->>'players')::integer=2 AND (preview->>'total')::numeric=10
    AND preview->'charged'->1->>'kind'='game_fee' AND preview->'charged'->1->'unmarked'='true'::jsonb
    AND preview->'charged'->0->'unmarked'='false'::jsonb AND preview->'not_charged'='[]'::jsonb,
    'an unmarked player is previewed as having played');
  PERFORM public.mark_session_attendance(s3,ARRAY[pg_temp.sid(608)],'absent');
  preview := public.preview_session_charges(s3);
  PERFORM pg_temp.ok((preview->>'players')::integer=2 AND (preview->>'total')::numeric=8
    AND preview->'charged'->0->>'kind'='game_fee' AND (preview->'charged'->0->>'amount')::numeric=5
    AND preview->'charged'->1->>'kind'='no_show' AND (preview->'charged'->1->>'amount')::numeric=3
    AND preview->'not_charged'='[]'::jsonb,'a no-show fee is previewed');
  result := public.finalise_session(s3,2,8);
  PERFORM pg_temp.ok((result->>'players')::integer=2 AND (result->>'total')::numeric=8,'a no-show fee is written');
  report := public.attendance_report(current_date - 2,current_date + 60);
  PERFORM pg_temp.ok(jsonb_array_length(report->'sessions')=4
    AND (SELECT count(*)=3 FROM jsonb_array_elements(report->'sessions') listed WHERE listed->>'status'='locked')
    AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(report->'sessions') listed WHERE listed->>'status'='cancelled'),
    'the report lists played and open sessions, not cancelled ones');
  PERFORM pg_temp.ok((SELECT (listed->>'pickup')::integer=2 AND (listed->>'training')::integer=0
        FROM jsonb_array_elements(report->'players') listed WHERE listed->>'display_name'='Member A')
    AND (SELECT (listed->>'training')::integer=1 AND (listed->>'late_cancels')::integer=1 AND (listed->>'pickup')::integer=0
        FROM jsonb_array_elements(report->'players') listed WHERE listed->>'display_name'='Member B')
    AND (SELECT (listed->>'pickup')::integer=1 AND (listed->>'absent')::integer=1
        FROM jsonb_array_elements(report->'players') listed WHERE listed->>'display_name'='Member D')
    AND (SELECT (listed->>'pickup')::integer=1 AND (listed->>'absent')::integer=0
        FROM jsonb_array_elements(report->'players') listed WHERE listed->>'display_name'='Member C')
    AND (SELECT (listed->>'excused')::integer=1
        FROM jsonb_array_elements(report->'players') listed WHERE listed->>'display_name'='Parent P'),
    'the report counts sessions per player');
  PERFORM pg_temp.fails('SELECT public.attendance_report(current_date,current_date - 1)','22023','session_invalid');
  PERFORM pg_temp.fails('SELECT public.attendance_report(current_date - 400,current_date)','22023','session_invalid');
  PERFORM pg_temp.fails('SELECT public.attendance_report(NULL,current_date)','22023','session_invalid');
END $$;

-- The Fees page and the walk-in form use three released table rules directly,
-- through no function of 0006: an admin adds a fee entry, finds players by
-- name and records a guest with a name only. A member can do none of it.
SELECT pg_temp.as_user(101,'["admin"]');
WITH added AS (
  INSERT INTO public.fee_schedules(name,game_type,amount,effective_from)
  VALUES('Training fee from 2999-01-01','training',3.5,date '2999-01-01')
  RETURNING id,name,competition_id,game_type,amount,effective_from,effective_to,created_at)
SELECT pg_temp.ok(count(*)=1 AND bool_and(a.competition_id IS NULL AND a.game_type='training'
    AND a.amount=3.5 AND a.effective_from=date '2999-01-01' AND a.effective_to IS NULL),
  'an admin adds a fee entry with a name, a type, an amount and a start date') FROM added a;
SELECT pg_temp.ok((SELECT count(*)=2 FROM public.fee_schedules f
    WHERE f.competition_id IS NULL AND f.game_type IN ('pickup','training')),
  'the fee list reads back both club-wide entries');
SELECT pg_temp.ok((SELECT count(*)=4 FROM public.players pl WHERE pl.display_name ILIKE '%member%')
  AND (SELECT count(*)=1 FROM public.players pl WHERE pl.display_name ILIKE '%guest g%'),
  'an admin finds players by part of a name');
WITH guest AS (
  INSERT INTO public.players(display_name) VALUES('Guest From Check-in')
  RETURNING id,display_name,account_id,guardian_account_id,payer_account_id,verification_status)
SELECT pg_temp.ok(count(*)=1 AND bool_and(g.display_name='Guest From Check-in' AND g.account_id IS NULL
    AND g.guardian_account_id IS NULL AND g.payer_account_id IS NULL AND g.verification_status='pending'),
  'an admin records a guest with a name only, billed to nobody') FROM guest g;
SELECT pg_temp.as_user(104);
SELECT pg_temp.fails($sql$INSERT INTO public.fee_schedules(name,game_type,amount,effective_from)
  VALUES('Fee by a member','pickup',1,current_date)$sql$,'42501');
SELECT pg_temp.fails($sql$INSERT INTO public.players(display_name) VALUES('Guest by a member')$sql$,'42501');
SELECT pg_temp.ok((SELECT count(*)=1 FROM public.players pl WHERE pl.display_name ILIKE '%member%')
  AND (SELECT count(*)=0 FROM public.players pl WHERE pl.display_name ILIKE '%guest%'),
  'a member finds only their own identity by name');

-- A later fee change never alters a charge that was written.
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
INSERT INTO public.fee_schedules(name,game_type,amount,effective_from)
  VALUES('Synthetic pickup fee, raised','pickup',7,current_date - 300);
SELECT pg_temp.ok(public.resolve_game_fee(state.id)=7
  AND (SELECT count(*)=5 AND sum(c.amount)=25 FROM public.charges c WHERE c.game_id=state.id),
  'the fee list changed and the written charges did not')
  FROM pg_temp.session_state state WHERE state.label='s1';
SELECT pg_temp.ok((SELECT count(*)=7 AND sum(c.amount)=33 FROM public.charges c)
  AND (SELECT count(*)=1 AND min(c.amount)=3 FROM public.charges c WHERE c.kind='no_show')
  AND NOT EXISTS(SELECT 1 FROM public.charges c JOIN pg_temp.session_state state ON state.id=c.game_id
                 WHERE state.label IN ('t1','s2','s4')),
  'seven charges in all: none for the free, cancelled or unfinished sessions');
-- The club's own process: teams inside a pickup, names added without an account,
-- weekend games, organisers moving and adding players, and admins.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(101,'["admin"]');
DO $$
DECLARE row_data record; k1 uuid; detail jsonb;
BEGIN
  SELECT * INTO STRICT row_data FROM public.save_pickup_game(NULL,NULL,
    pg_temp.details('pickup',pg_temp.sid(301),NULL,40)
      || '{"teams":[{"name":" Black ","capacity":2},{"name":"White","capacity":2}]}'::jsonb);
  PERFORM pg_temp.ok(row_data.capacity=4,'the limit of a session with teams is the sum of its teams');
  SELECT * INTO STRICT row_data FROM public.transition_pickup_game(row_data.id,row_data.updated_at,'publish');
  k1 := row_data.id;
  INSERT INTO pg_temp.session_state VALUES('k1',k1);
  detail := public.session_detail(k1);
  INSERT INTO pg_temp.session_state VALUES('ta',(detail->'session'->'teams'->0->>'id')::uuid),
    ('tb',(detail->'session'->'teams'->1->>'id')::uuid);
  PERFORM pg_temp.ok(detail->'session'->'teams'->0->>'name'='Black'
    AND (detail->'session'->'teams'->1->>'capacity')::integer=2
    AND detail->'session'->'teams'->0->'taken'='0'::jsonb,'teams come in order with a trimmed name and a limit');
  PERFORM pg_temp.ok((SELECT listed.teams->1->>'name'='White' FROM public.list_managed_sessions() listed
    WHERE listed.id=k1),'the management list carries the teams');
  PERFORM pg_temp.fails(format('SELECT * FROM public.save_pickup_game(NULL,NULL,%L::jsonb)',
    pg_temp.details('pickup',pg_temp.sid(301),NULL,41) || '{"teams":[{"name":"A","capacity":0}]}'::jsonb),
    '22023','pickup_invalid');
  PERFORM pg_temp.fails(format('SELECT * FROM public.save_pickup_game(NULL,NULL,%L::jsonb)',
    pg_temp.details('pickup',pg_temp.sid(301),NULL,41)
      || '{"teams":[{"name":"A","capacity":2},{"name":"a","capacity":2}]}'::jsonb),'22023','pickup_invalid');
  PERFORM pg_temp.fails(format('SELECT * FROM public.save_pickup_game(NULL,NULL,%L::jsonb)',
    pg_temp.details('pickup',pg_temp.sid(301),NULL,41) || '{"teams":{"name":"A"}}'::jsonb),'22023','pickup_invalid');
END $$;
SELECT pg_temp.as_user(104);
SELECT pg_temp.ok(signed.result->>'status'='registered' AND (signed.result->>'team_id')::uuid=ta.id,
    'a player joins the team they chose')
  FROM pg_temp.session_state k1, pg_temp.session_state ta,
       LATERAL (SELECT public.sign_up_for_session(k1.id,pg_temp.sid(604),ta.id) AS result) signed
 WHERE k1.label='k1' AND ta.label='ta';
SELECT pg_temp.as_user(105);
SELECT pg_temp.ok((public.sign_up_for_session(k1.id,pg_temp.sid(605),ta.id)->>'team_id')::uuid=ta.id,
    'a second player fills that team')
  FROM pg_temp.session_state k1, pg_temp.session_state ta WHERE k1.label='k1' AND ta.label='ta';
SELECT pg_temp.as_user(107);
DO $$
DECLARE k1 uuid; ta uuid; tb uuid; result jsonb;
BEGIN
  SELECT id INTO STRICT k1 FROM pg_temp.session_state WHERE label='k1';
  SELECT id INTO STRICT ta FROM pg_temp.session_state WHERE label='ta';
  SELECT id INTO STRICT tb FROM pg_temp.session_state WHERE label='tb';
  PERFORM pg_temp.fails(format('SELECT public.sign_up_for_session(%L,%L,%L)',k1,pg_temp.sid(607),ta),
    'P0001','session_team_full');
  result := public.sign_up_for_session(k1,pg_temp.sid(607));
  PERFORM pg_temp.ok(result->>'status'='registered' AND (result->>'team_id')::uuid=tb,
    'with no team named, the emptiest team is chosen');
  PERFORM pg_temp.fails(format('SELECT public.sign_up_for_session(%L,%L,%L)',k1,pg_temp.sid(607),ta),
    'P0001','session_team_full');
  PERFORM pg_temp.fails(format('SELECT public.sign_up_for_session(%L,%L,%L)',k1,pg_temp.sid(607),pg_temp.sid(998)),
    '22023','session_invalid');
  PERFORM pg_temp.fails('SELECT count(*) FROM public.session_teams','42501');
  PERFORM pg_temp.fails('SELECT count(*) FROM public.session_guests','42501');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
SET LOCAL ROLE anon;
DO $$
DECLARE k1 uuid; tb uuid; result jsonb; detail jsonb; listing jsonb;
  phone text := repeat('a',43); other text := repeat('b',43);
BEGIN
  SELECT id INTO STRICT k1 FROM pg_temp.session_state WHERE label='k1';
  SELECT id INTO STRICT tb FROM pg_temp.session_state WHERE label='tb';
  result := public.sign_up_by_name(k1,phone,pg_temp.sid(901),'  Guest   One ',tb);
  PERFORM pg_temp.ok(result->>'status'='registered' AND (result->>'team_id')::uuid=tb
    AND (result->>'player_id')::uuid=pg_temp.sid(901),'a name is added without an account, into a team');
  PERFORM pg_temp.ok(public.sign_up_by_name(k1,phone,pg_temp.sid(901),'Someone Else',tb)=result,
    'sending the same name again returns the same sign-up');
  result := public.sign_up_by_name(k1,phone,pg_temp.sid(902),'Guest Two');
  PERFORM pg_temp.ok(result->>'status'='waitlisted' AND (result->>'waitlist_position')::integer=1
    AND result->'team_id'='null'::jsonb,'when every team is full a name joins the waitlist');
  detail := public.session_detail(k1,phone);
  PERFORM pg_temp.ok(jsonb_array_length(detail->'attendees')=4
    AND detail->'attendees'->3->>'display_name'='Guest One' AND (detail->'attendees'->3->>'team_id')::uuid=tb
    AND detail->'waitlist'->0->>'display_name'='Guest Two' AND detail->'roster'='null'::jsonb
    AND detail->'session'->>'notes'='Bring both shirts',
    'everyone sees who is coming, who is waiting and the notes; signed out, nobody sees the roster');
  PERFORM pg_temp.ok(jsonb_array_length(detail->'players')=2 AND detail->'players'->0->'by_name'='true'::jsonb
    AND detail->'players'->0->'can_sign_up'='true'::jsonb AND detail->'players'->0->'is_self'='false'::jsonb
    AND jsonb_array_length(detail->'my_sign_ups')=2,'the phone gets its own names and their sign-ups back');
  PERFORM pg_temp.ok(public.session_detail(k1)->'players'='[]'::jsonb
    AND public.session_detail(k1,other)->'my_sign_ups'='[]'::jsonb,'another phone gets none of them');
  listing := public.list_sessions(0,phone);
  PERFORM pg_temp.ok(jsonb_array_length(listing->'players')=2 AND listing->'signed_in'='false'::jsonb,
    'the list knows the phone too');
  PERFORM pg_temp.fails(format('SELECT public.sign_up_by_name(%L,%L,%L,%L)',k1,other,pg_temp.sid(901),'X'),
    '42501','session_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.sign_up_by_name(%L,%L,%L,%L)',k1,phone,pg_temp.sid(604),'X'),
    '42501','session_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.sign_up_by_name(%L,%L,%L,%L)',k1,'short',pg_temp.sid(903),'X'),
    '22023','session_invalid');
  PERFORM pg_temp.fails(format('SELECT public.sign_up_by_name(%L,%L,%L,%L)',k1,phone,pg_temp.sid(903),'   '),
    '22023','session_invalid');
  PERFORM pg_temp.fails(format('SELECT public.sign_up_by_name(%L,%L,%L,%L)',k1,phone,pg_temp.sid(903),repeat('n',41)),
    '22023','session_invalid');
  PERFORM pg_temp.fails(format('SELECT public.list_sessions(0,%L)','short'),'22023','session_invalid');
  PERFORM pg_temp.fails(format('SELECT public.cancel_sign_up_by_name(%L,%L,%L)',k1,other,pg_temp.sid(901)),
    '42501','session_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.sign_up_for_session(%L,%L)',k1,pg_temp.sid(901)),'42501');
  PERFORM pg_temp.fails(format('SELECT public.move_session_player(%L,%L,%L)',k1,pg_temp.sid(901),tb),'42501');
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(104);
DO $$
DECLARE k1 uuid; ta uuid; tb uuid; result jsonb; detail jsonb;
BEGIN
  SELECT id INTO STRICT k1 FROM pg_temp.session_state WHERE label='k1';
  SELECT id INTO STRICT ta FROM pg_temp.session_state WHERE label='ta';
  SELECT id INTO STRICT tb FROM pg_temp.session_state WHERE label='tb';
  result := public.cancel_session_sign_up(k1,pg_temp.sid(604));
  PERFORM pg_temp.ok(result->>'status'='cancelled' AND result->'team_id'='null'::jsonb,'a player leaves their team');
  detail := public.session_detail(k1);
  PERFORM pg_temp.ok((SELECT (listed->>'team_id')::uuid=ta FROM jsonb_array_elements(detail->'attendees') listed
      WHERE listed->>'display_name'='Guest Two') AND detail->'waitlist'='[]'::jsonb,
    'the longest waiter takes the place in the team that was left');
  PERFORM pg_temp.fails(format('UPDATE public.game_registrations SET session_team_id=%L WHERE game_id=%L AND player_id=%L',
    tb,k1,pg_temp.sid(604)),'42501','session_team_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.move_session_player(%L,%L,%L)',k1,pg_temp.sid(607),ta),
    '42501','session_forbidden');
END $$;
SELECT pg_temp.as_user(106);
SELECT pg_temp.ok(public.sign_up_for_session(k1.id,pg_temp.sid(616))->>'status'='waitlisted','a child waits for a place')
  FROM pg_temp.session_state k1 WHERE k1.label='k1';
SELECT pg_temp.as_user(101,'["admin"]');
DO $$
DECLARE k1 uuid; ta uuid; tb uuid; counts jsonb; row_data record; g1 uuid; report jsonb;
BEGIN
  SELECT id INTO STRICT k1 FROM pg_temp.session_state WHERE label='k1';
  SELECT id INTO STRICT ta FROM pg_temp.session_state WHERE label='ta';
  SELECT id INTO STRICT tb FROM pg_temp.session_state WHERE label='tb';
  counts := public.move_session_player(k1,pg_temp.sid(607),ta);
  PERFORM pg_temp.ok((counts->>'capacity')::integer=5 AND (counts->>'signed_up')::integer=5
    AND (counts->>'waiting')::integer=0
    AND (SELECT (listed->>'taken')::integer=3 AND (listed->>'capacity')::integer=3
      FROM jsonb_array_elements(counts->'teams') listed WHERE (listed->>'id')::uuid=ta)
    AND (SELECT (listed->>'taken')::integer=2 AND (listed->>'capacity')::integer=2
      FROM jsonb_array_elements(counts->'teams') listed WHERE (listed->>'id')::uuid=tb)
    AND (SELECT r.status='registered' AND r.session_team_id=tb FROM public.game_registrations r
      WHERE r.game_id=k1 AND r.player_id=pg_temp.sid(616)),
    'an organiser moves a player into a full team: it grows by one, and the place left goes to the longest waiter');
  PERFORM pg_temp.as_user(108);
  PERFORM pg_temp.ok(public.sign_up_for_session(k1,pg_temp.sid(608))->>'status'='waitlisted','the session is full again');
  PERFORM pg_temp.as_user(101,'["admin"]');
  counts := public.move_session_player(k1,pg_temp.sid(608),tb);
  PERFORM pg_temp.ok((counts->>'capacity')::integer=6 AND (counts->>'waiting')::integer=0
    AND (SELECT (listed->>'capacity')::integer=3 AND (listed->>'taken')::integer=3
      FROM jsonb_array_elements(counts->'teams') listed WHERE (listed->>'id')::uuid=tb),
    'an organiser moves a waiting player into a team of a full session: that team grows by one');
  counts := public.add_session_player(k1,pg_temp.sid(620),tb,false);
  PERFORM pg_temp.ok((counts->>'capacity')::integer=7 AND (counts->>'signed_up')::integer=7
    AND (counts->>'present')::integer=0 AND (SELECT (listed->>'capacity')::integer=4
      FROM jsonb_array_elements(counts->'teams') listed WHERE (listed->>'id')::uuid=tb),
    'an admin adds a name before kick-off: not marked present, and the team grows by one');
  PERFORM pg_temp.ok((SELECT sum((listed->>'capacity')::integer)=7 FROM jsonb_array_elements(counts->'teams') listed)
    AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(counts->'teams') listed
      WHERE (listed->>'taken')::integer > (listed->>'capacity')::integer),
    'the session limit is still the sum of the team limits, and no team holds more than its limit');
  PERFORM pg_temp.fails(format('SELECT public.move_session_player(%L,%L,%L)',k1,pg_temp.sid(607),pg_temp.sid(998)),
    '22023','session_invalid');
  PERFORM pg_temp.fails(format('SELECT public.move_session_player(%L,%L,%L)',k1,pg_temp.sid(604),ta),
    'P0001','session_conflict');
  counts := public.cancel_session_sign_up(k1,pg_temp.sid(901));
  PERFORM pg_temp.ok(counts->>'status'='cancelled','an admin takes a name off the list');

  -- A weekend game: the same list, open to a player who is not verified, with its own fee.
  SELECT * INTO STRICT row_data FROM public.save_pickup_game(NULL,NULL,
    pg_temp.details('friendly',pg_temp.sid(301),NULL,42));
  SELECT * INTO STRICT row_data FROM public.transition_pickup_game(row_data.id,row_data.updated_at,'publish');
  g1 := row_data.id;
  INSERT INTO pg_temp.session_state VALUES('g1',g1);
  INSERT INTO public.fee_schedules(name,game_type,amount,effective_from)
    VALUES('Synthetic game fee','friendly',10,current_date - 1);
  PERFORM pg_temp.ok((SELECT listed.game_type='friendly' FROM public.list_managed_sessions() listed WHERE listed.id=g1)
    AND (public.session_detail(g1)->'session'->>'fee')::numeric=10
    AND public.session_detail(g1)->'session'->>'game_type'='friendly','a game is a session with its own fee');
  PERFORM pg_temp.fails(format('UPDATE public.games SET title=%L WHERE id=%L','Direct',g1),'42501','pickup_rpc_required');
  report := public.attendance_report(current_date - 2,current_date + 60);
  PERFORM pg_temp.ok((SELECT listed->'has_account'='false'::jsonb AND listed ? 'games'
      FROM jsonb_array_elements(report->'players') listed WHERE listed->>'display_name'='Guest G'),
    'the report says who has no account and counts games');

  -- An admin makes another account an admin; a member cannot change roles.
  UPDATE public.profiles SET roles=ARRAY['admin'] WHERE id=pg_temp.sid(108);
  PERFORM pg_temp.ok((SELECT p.roles=ARRAY['admin'] FROM public.profiles p WHERE p.id=pg_temp.sid(108)),
    'an admin makes another account an admin');
  PERFORM pg_temp.ok((SELECT count(*)=2 FROM public.profiles p WHERE p.roles @> ARRAY['admin'] AND p.email ILIKE 'session-%')
    AND (SELECT count(*)=10 FROM public.profiles p WHERE p.email ILIKE '%session-%'),
    'an admin reads who is an admin and finds accounts by email');
  UPDATE public.profiles SET roles=ARRAY[]::text[] WHERE id=pg_temp.sid(108)
     AND roles @> ARRAY['admin'] AND roles <@ ARRAY['admin'];
  PERFORM pg_temp.ok((SELECT p.roles='{}' FROM public.profiles p WHERE p.id=pg_temp.sid(108)),
    'an admin removes the role, matching the roles that were shown');
END $$;
SELECT pg_temp.as_user(105);
SELECT pg_temp.ok(public.sign_up_for_session(g1.id,pg_temp.sid(605))->>'status'='registered',
    'a player who is not verified signs up for a game')
  FROM pg_temp.session_state g1 WHERE g1.label='g1';
SELECT pg_temp.fails(format('UPDATE public.profiles SET roles=ARRAY[''admin''] WHERE id=%L',pg_temp.sid(105)),
  '42501','profile_roles_forbidden');
SELECT pg_temp.ok((SELECT count(*)=1 FROM public.profiles),'a member reads only their own account');
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
SET LOCAL ROLE anon;
DO $$
DECLARE k1 uuid; phone text := repeat('a',43);
BEGIN
  SELECT id INTO STRICT k1 FROM pg_temp.session_state WHERE label='k1';
  PERFORM pg_temp.ok(public.cancel_sign_up_by_name(k1,phone,pg_temp.sid(902))->>'status'='cancelled',
    'the phone takes its own name off the list');
  FOR number IN 903..910 LOOP
    PERFORM public.sign_up_by_name(k1,phone,pg_temp.sid(number),'Name ' || number);
  END LOOP;
  PERFORM pg_temp.fails(format('SELECT public.sign_up_by_name(%L,%L,%L,%L)',k1,phone,pg_temp.sid(911),'One too many'),
    'P0001','session_busy');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
DO $$ BEGIN RAISE NOTICE '0006 sessions smoke passed; rolling back.'; END $$;
ROLLBACK;
