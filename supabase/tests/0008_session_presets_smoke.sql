-- Owner-run ONLY on an idle disposable project with 0001–0008 installed and
-- every business table empty (at most one bootstrap admin account).
-- Synthetic JWT claims and roles; not real Auth or PostgREST.
-- Run the WHOLE script through ROLLBACK. Never run on a member-data project.
BEGIN ISOLATION LEVEL READ COMMITTED;
SELECT set_config('request.jwt.claims','{}',true);
SELECT set_config('request.jwt.claim.sub','',true);
SELECT set_config('request.jwt.claim.role','',true);

CREATE FUNCTION pg_temp.sid(p_number integer) RETURNS uuid LANGUAGE sql SECURITY INVOKER AS $$
  SELECT ('c0380000-0000-4000-8000-' || lpad(p_number::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.ok(p_passed boolean,p_label text) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  IF p_passed IS DISTINCT FROM true THEN RAISE EXCEPTION 'Session presets smoke failed: %',p_label; END IF;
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
      RAISE EXCEPTION 'Session presets smoke expected % / % from %, received % / %',
        p_state,p_message,p_statement,actual_state,actual_message;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'Session presets smoke expected error % from %',p_state,p_statement;
END $$;
CREATE FUNCTION pg_temp.as_user(p_number integer,p_roles jsonb DEFAULT '[]') RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.sid(p_number),
    'role','authenticated','app_metadata',jsonb_build_object('roles',p_roles))::text,true);
END $$;
-- 19:05 on the first Thursday that is at least two weeks away, on the clock of Los Angeles.
CREATE FUNCTION pg_temp.kick_off() RETURNS timestamptz LANGUAGE sql SECURITY INVOKER AS $$
  SELECT (days.day + time '19:05') AT TIME ZONE 'America/Los_Angeles'
    FROM (SELECT (statement_timestamp() AT TIME ZONE 'America/Los_Angeles')::date + ahead AS day
            FROM generate_series(14,20) ahead) days
   WHERE extract(isodow FROM days.day)=4
$$;
CREATE FUNCTION pg_temp.iso(p_moment timestamptz) RETURNS text LANGUAGE sql SECURITY INVOKER AS $$
  SELECT to_char(p_moment AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')
$$;
-- A pickup with two teams and every time set, as an organiser fills it in.
CREATE FUNCTION pg_temp.pickup_details() RETURNS jsonb LANGUAGE sql SECURITY INVOKER AS $$
  SELECT jsonb_build_object('team_id',pg_temp.sid(301),'venue_id',NULL,'title','Synthetic Thursday pickup',
    'field_label','Synthetic field 2','timezone','America/Los_Angeles',
    'gather_time',pg_temp.iso(pg_temp.kick_off() - interval '20 minutes'),
    'start_time',pg_temp.iso(pg_temp.kick_off()),
    'end_time',pg_temp.iso(pg_temp.kick_off() + interval '95 minutes'),
    'capacity',22,'registration_opens_at',pg_temp.iso(pg_temp.kick_off() - interval '6 days'),
    'registration_closes_at',pg_temp.iso(pg_temp.kick_off() - interval '2 hours'),
    'kit_color','Black or white','notes','Synthetic note','game_type','pickup',
    'teams',jsonb_build_array(jsonb_build_object('name','Black','capacity',11),
                              jsonb_build_object('name','White','capacity',11)))
$$;
-- A training with nothing optional set and no teams.
CREATE FUNCTION pg_temp.training_details() RETURNS jsonb LANGUAGE sql SECURITY INVOKER AS $$
  SELECT jsonb_build_object('team_id',pg_temp.sid(301),'venue_id',NULL,'title','Synthetic training',
    'field_label',NULL,'timezone','UTC','gather_time',NULL,
    'start_time',pg_temp.iso(date_trunc('day',statement_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
      + make_interval(days => 35, hours => 4)),
    'end_time',NULL,'capacity',30,'registration_opens_at',NULL,'registration_closes_at',NULL,
    'kit_color',NULL,'notes',NULL,'game_type','training','teams','[]'::jsonb)
$$;
CREATE TEMP TABLE preset_state(label text PRIMARY KEY,id uuid) ON COMMIT DROP;

DO $$
DECLARE relation_name text; found_rows bigint;
BEGIN
  PERFORM pg_temp.ok(current_user = pg_catalog.pg_get_userbyid(
    (SELECT relowner FROM pg_catalog.pg_class WHERE oid='public.session_presets'::regclass)),'table owner session');
  PERFORM pg_temp.ok((SELECT count(*) FROM auth.users) IN (0,1),'zero or one scratch Auth account');
  FOREACH relation_name IN ARRAY ARRAY['players','venues','clubs','teams','competitions','games',
    'role_grants','competition_registrations','game_registrations','fee_schedules','billing_periods',
    'charges','payments','period_player_summaries','period_account_summaries','session_presets'] LOOP
    EXECUTE format('SELECT count(*) FROM public.%I',relation_name) INTO found_rows;
    PERFORM pg_temp.ok(found_rows=0,'empty scratch ' || relation_name);
  END LOOP;
  PERFORM pg_temp.ok(to_regprocedure('public.save_session_preset(uuid,text,boolean)') IS NOT NULL,'0008 installed');
  -- What each API role may call: three calls for a signed-in account, no helper, and no table.
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM unnest(ARRAY[
      'public.list_session_presets()','public.save_session_preset(uuid,text,boolean)',
      'public.delete_session_preset(uuid)']) AS callable(signature)
    WHERE has_function_privilege('anon',callable.signature,'EXECUTE')
       OR NOT has_function_privilege('authenticated',callable.signature,'EXECUTE')),'signed-in calls only');
  PERFORM pg_temp.ok(NOT has_function_privilege('anon','public.session_preset_json(uuid)','EXECUTE')
    AND NOT has_function_privilege('authenticated','public.session_preset_json(uuid)','EXECUTE'),'the helper stays private');
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM unnest(ARRAY['anon','authenticated']) AS api(role_name),
      unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) AS privilege(kind)
    WHERE has_table_privilege(api.role_name,'public.session_presets',privilege.kind)),'no API role reaches the table');
  PERFORM pg_temp.ok((SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.session_presets'::regclass),
    'row-level security is on');
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon, authenticated',
    (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid=pg_my_temp_schema()));
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.sid(integer),pg_temp.ok(boolean,text),pg_temp.fails(text,text,text),
  pg_temp.as_user(integer,jsonb),pg_temp.kick_off(),pg_temp.iso(timestamptz),pg_temp.pickup_details(),
  pg_temp.training_details() TO anon,authenticated;
GRANT SELECT ON pg_temp.preset_state TO anon,authenticated;
GRANT INSERT,UPDATE ON pg_temp.preset_state TO authenticated;

-- Accounts: 101 admin, 102 an organiser of Team A (may manage its sessions), 104 a member.
INSERT INTO auth.users(id,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
SELECT pg_temp.sid(account_number),'preset-' || account_number || '@example.invalid','{}','{}',now(),now()
  FROM unnest(ARRAY[101,102,104]) account_number;
UPDATE public.profiles SET roles=ARRAY['admin'] WHERE id=pg_temp.sid(101);
INSERT INTO public.clubs(id,name,is_us) VALUES(pg_temp.sid(201),'Synthetic CalBlue',true);
INSERT INTO public.teams(id,club_id,name) VALUES(pg_temp.sid(301),pg_temp.sid(201),'Team A');
INSERT INTO public.role_grants(account_id,role,team_id) VALUES(pg_temp.sid(102),'organiser',pg_temp.sid(301));

-- An admin keeps a pickup under a name.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(101,'["admin"]');
DO $$
DECLARE row_data record; preset jsonb; listed jsonb;
BEGIN
  PERFORM pg_temp.ok(public.list_session_presets()='[]'::jsonb,'no preset to begin with');
  SELECT * INTO STRICT row_data FROM public.save_pickup_game(NULL,NULL,pg_temp.pickup_details());
  INSERT INTO pg_temp.preset_state VALUES('pickup',row_data.id);
  preset := public.save_session_preset(row_data.id,'  Thursday pickup  ');
  INSERT INTO pg_temp.preset_state VALUES('first',(preset->>'id')::uuid);
  PERFORM pg_temp.ok(preset - 'id' - 'updated_at' = jsonb_build_object('name','Thursday pickup','game_type','pickup',
      'team_id',pg_temp.sid(301),'venue_id',NULL,'title','Synthetic Thursday pickup','field_label','Synthetic field 2',
      'timezone','America/Los_Angeles','weekday',4,'start_clock','19:05','gather_minutes',20,'duration_minutes',95,
      'opens_minutes',8640,'closes_minutes',120,'capacity',22,'kit_color','Black or white','notes','Synthetic note',
      'teams',jsonb_build_array(jsonb_build_object('name','Black','capacity',11),
                                jsonb_build_object('name','White','capacity',11))),
    'a preset keeps the type, the place, the clock times, the limit, the kit, the notes and the teams');
  PERFORM pg_temp.ok(NOT (preset ? 'fee_override') AND NOT (preset ? 'start_time') AND NOT (preset ? 'created_by'),
    'a preset holds no date, no fee and not who made it');
  listed := public.list_session_presets();
  PERFORM pg_temp.ok(jsonb_array_length(listed)=1 AND listed->0=preset,'the list answers with the same preset');
  -- A name in use is refused, whatever its capitals and spaces.
  PERFORM pg_temp.fails(format('SELECT public.save_session_preset(%L,%L)',row_data.id,'Thursday pickup'),'P0001','preset_exists');
  PERFORM pg_temp.fails(format('SELECT public.save_session_preset(%L,%L,false)',row_data.id,' THURSDAY PICKUP '),'P0001','preset_exists');
  -- What is not a session or not a name.
  PERFORM pg_temp.fails(format('SELECT public.save_session_preset(NULL,%L)','Other'),'22023','preset_invalid');
  PERFORM pg_temp.fails(format('SELECT public.save_session_preset(%L,%L)',pg_temp.sid(999),'Other'),'22023','preset_invalid');
  PERFORM pg_temp.fails(format('SELECT public.save_session_preset(%L,NULL)',row_data.id),'22023','preset_invalid');
  PERFORM pg_temp.fails(format('SELECT public.save_session_preset(%L,%L)',row_data.id,'   '),'22023','preset_invalid');
  PERFORM pg_temp.fails(format('SELECT public.save_session_preset(%L,%L)',row_data.id,repeat('x',61)),'22023','preset_invalid');
  PERFORM pg_temp.fails(format('SELECT public.save_session_preset(%L,%L)',row_data.id,E'two\nlines'),'22023','preset_invalid');
  PERFORM pg_temp.fails(format('SELECT public.save_session_preset(%L,%L,NULL)',row_data.id,'Other'),'22023','preset_invalid');
  PERFORM pg_temp.ok(jsonb_array_length(public.list_session_presets())=1,'a refusal saves nothing');
END $$;

-- Replacing keeps one preset under the name, with the new session's details.
DO $$
DECLARE row_data record; preset jsonb; second jsonb; listed jsonb;
BEGIN
  SELECT * INTO STRICT row_data FROM public.save_pickup_game(NULL,NULL,pg_temp.training_details());
  INSERT INTO pg_temp.preset_state VALUES('training',row_data.id);
  preset := public.save_session_preset(row_data.id,'thursday PICKUP',true);
  PERFORM pg_temp.ok(preset->>'name'='thursday PICKUP' AND preset->>'game_type'='training'
    AND preset->>'title'='Synthetic training' AND preset->>'timezone'='UTC' AND preset->>'start_clock'='04:00'
    AND preset->'gather_minutes'='null'::jsonb AND preset->'duration_minutes'='null'::jsonb
    AND preset->'opens_minutes'='null'::jsonb AND preset->'closes_minutes'='null'::jsonb
    AND preset->'capacity'='30'::jsonb AND preset->'teams'='[]'::jsonb AND preset->'field_label'='null'::jsonb,
    'replacing takes the other session''s details; what it has not set is null, and no teams is an empty list');
  PERFORM pg_temp.ok((preset->>'weekday')::integer BETWEEN 1 AND 7
    AND (preset->>'id')::uuid <> (SELECT state.id FROM pg_temp.preset_state state WHERE state.label='first'),
    'the replaced preset is a new one');
  PERFORM pg_temp.ok(jsonb_array_length(public.list_session_presets())=1,'one preset under the name');
  -- A second name: the list is by name, whatever the capitals.
  second := public.save_session_preset((SELECT state.id FROM pg_temp.preset_state state WHERE state.label='pickup'),'Saturday game');
  INSERT INTO pg_temp.preset_state VALUES('second',(second->>'id')::uuid);
  listed := public.list_session_presets();
  PERFORM pg_temp.ok(jsonb_array_length(listed)=2 AND listed->0->>'name'='Saturday game'
    AND listed->1->>'name'='thursday PICKUP','the list is in the order of the names');
  -- A preset is a copy: changing or cancelling the session afterwards does not change it.
  PERFORM 1 FROM public.transition_pickup_game(row_data.id,row_data.updated_at,'cancel','Synthetic reason');
  PERFORM pg_temp.ok(public.list_session_presets()->1->>'title'='Synthetic training','a preset outlives its session''s cancellation');
END $$;

-- Deleting.
DO $$
DECLARE gone jsonb; second uuid := (SELECT state.id FROM pg_temp.preset_state state WHERE state.label='second');
BEGIN
  gone := public.delete_session_preset(second);
  PERFORM pg_temp.ok(gone=jsonb_build_object('id',second),'deleting answers with the preset''s id');
  PERFORM pg_temp.fails(format('SELECT public.delete_session_preset(%L)',second),'P0001','preset_missing');
  PERFORM pg_temp.fails('SELECT public.delete_session_preset(NULL)','22023','preset_invalid');
  PERFORM pg_temp.ok(jsonb_array_length(public.list_session_presets())=1
    AND (SELECT count(*) FROM public.list_managed_sessions(0))=2,'deleting a preset touches no session');
END $$;

-- Everyone else: an organiser who may manage the team's sessions, and a member.
SELECT pg_temp.as_user(102);
DO $$
DECLARE pickup uuid := (SELECT state.id FROM pg_temp.preset_state state WHERE state.label='pickup');
BEGIN
  PERFORM pg_temp.ok((SELECT count(*) FROM public.list_managed_sessions(0))=2,'the organiser manages the team''s sessions');
  PERFORM pg_temp.fails('SELECT public.list_session_presets()','42501','preset_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.save_session_preset(%L,%L)',pickup,'Organiser preset'),'42501','preset_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.save_session_preset(%L,%L,true)',pickup,'thursday pickup'),'42501','preset_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.delete_session_preset(%L)',
    (SELECT state.id FROM pg_temp.preset_state state WHERE state.label='first')),'42501','preset_forbidden');
  PERFORM pg_temp.fails('SELECT count(*) FROM public.session_presets','42501');
  PERFORM pg_temp.fails('DELETE FROM public.session_presets','42501');
END $$;
SELECT pg_temp.as_user(104);
DO $$
BEGIN
  PERFORM pg_temp.fails('SELECT public.list_session_presets()','42501','preset_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.save_session_preset(%L,%L)',
    (SELECT state.id FROM pg_temp.preset_state state WHERE state.label='pickup'),'Member preset'),'42501','preset_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.delete_session_preset(%L)',pg_temp.sid(1)),'42501','preset_forbidden');
END $$;
-- An account whose token says admin but that is signed out of the claims: the role alone is not enough.
SELECT set_config('request.jwt.claims','{"role":"authenticated","app_metadata":{"roles":["admin"]}}',true);
DO $$
BEGIN
  PERFORM pg_temp.fails('SELECT public.list_session_presets()','42501','preset_forbidden');
END $$;
RESET ROLE;

-- Signed out: none of the three calls.
SELECT set_config('request.jwt.claims','{}',true);
SET LOCAL ROLE anon;
DO $$
BEGIN
  PERFORM pg_temp.fails('SELECT public.list_session_presets()','42501');
  PERFORM pg_temp.fails(format('SELECT public.save_session_preset(%L,%L)',pg_temp.sid(1),'Anon preset'),'42501');
  PERFORM pg_temp.fails(format('SELECT public.delete_session_preset(%L)',pg_temp.sid(1)),'42501');
END $$;
RESET ROLE;

-- The list has room for forty. The owner fills it; the admin's next one is refused, a replacement is not.
INSERT INTO public.session_presets(name,game_type,title,timezone,weekday,start_clock)
SELECT 'Filler ' || filler,'pickup','Synthetic filler','UTC',1,time '10:00' FROM generate_series(1,39) filler;
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(101,'["admin"]');
DO $$
DECLARE pickup uuid := (SELECT state.id FROM pg_temp.preset_state state WHERE state.label='pickup'); preset jsonb;
BEGIN
  PERFORM pg_temp.ok(jsonb_array_length(public.list_session_presets())=40,'forty presets');
  PERFORM pg_temp.fails(format('SELECT public.save_session_preset(%L,%L)',pickup,'One too many'),'P0001','preset_limit');
  preset := public.save_session_preset(pickup,'filler 7',true);
  PERFORM pg_temp.ok(preset->>'name'='filler 7' AND preset->>'title'='Synthetic Thursday pickup'
    AND jsonb_array_length(public.list_session_presets())=40,'a full list still lets a preset be replaced');
END $$;
RESET ROLE;

-- The owner's own writes are held by the table's rules: one preset per name, a trimmed name, a known type, a real weekday.
DO $$
BEGIN
  PERFORM pg_temp.fails('INSERT INTO public.session_presets(name,game_type,title,timezone,weekday,start_clock)
    VALUES(''FILLER 1'',''pickup'',''x'',''UTC'',1,time ''10:00'')','23505');
  PERFORM pg_temp.fails('INSERT INTO public.session_presets(name,game_type,title,timezone,weekday,start_clock)
    VALUES('' padded '',''pickup'',''x'',''UTC'',1,time ''10:00'')','23514');
  PERFORM pg_temp.fails('INSERT INTO public.session_presets(name,game_type,title,timezone,weekday,start_clock)
    VALUES(''League preset'',''league'',''x'',''UTC'',1,time ''10:00'')','23514');
  PERFORM pg_temp.fails('INSERT INTO public.session_presets(name,game_type,title,timezone,weekday,start_clock)
    VALUES(''Day eight'',''pickup'',''x'',''UTC'',8,time ''10:00'')','23514');
  PERFORM pg_temp.fails('INSERT INTO public.session_presets(name,game_type,title,timezone,weekday,start_clock,teams)
    VALUES(''Odd teams'',''pickup'',''x'',''UTC'',1,time ''10:00'',''{}''::jsonb)','23514');
END $$;
SELECT set_config('request.jwt.claims','{}',true);
DO $$ BEGIN RAISE NOTICE '0008 session presets smoke passed; rolling back.'; END $$;
ROLLBACK;
