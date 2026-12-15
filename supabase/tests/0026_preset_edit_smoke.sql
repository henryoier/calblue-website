-- Owner-run ONLY on an idle disposable project with 0001–0026 installed and
-- every business table empty (at most one bootstrap admin account).
-- Synthetic JWT claims and roles; not real Auth or PostgREST.
-- Run the WHOLE script through ROLLBACK. Never run on a member-data project.
BEGIN ISOLATION LEVEL READ COMMITTED;
SELECT set_config('request.jwt.claims','{}',true);
SELECT set_config('request.jwt.claim.sub','',true);
SELECT set_config('request.jwt.claim.role','',true);

CREATE FUNCTION pg_temp.sid(p_number integer) RETURNS uuid LANGUAGE sql SECURITY INVOKER AS $$
  SELECT ('c0560000-0000-4000-8000-' || lpad(p_number::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.ok(p_passed boolean,p_label text) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  IF p_passed IS DISTINCT FROM true THEN RAISE EXCEPTION 'Preset edit smoke failed: %',p_label; END IF;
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
      RAISE EXCEPTION 'Preset edit smoke expected % / % from %, received % / %',
        p_state,p_message,p_statement,actual_state,actual_message;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'Preset edit smoke expected error % from %',p_state,p_statement;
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
-- What this script made, by a label: a preset or a session, with the moment its admin last read it.
-- Every statement here runs in one transaction, so a preset's updated_at stays what it was when
-- the preset was made: the moment read first is "as last seen" for every change below.
CREATE TEMP TABLE edit_state(label text PRIMARY KEY,id uuid NOT NULL,seen timestamptz NOT NULL) ON COMMIT DROP;
CREATE FUNCTION pg_temp.at(p_label text) RETURNS uuid LANGUAGE sql SECURITY DEFINER AS $$
  SELECT id FROM pg_temp.edit_state WHERE label=p_label
$$;
CREATE FUNCTION pg_temp.seen(p_label text) RETURNS timestamptz LANGUAGE sql SECURITY DEFINER AS $$
  SELECT seen FROM pg_temp.edit_state WHERE label=p_label
$$;
-- What the table holds of a preset, read as this script's owner under any role.
CREATE FUNCTION pg_temp.stored(p_label text) RETURNS jsonb LANGUAGE sql SECURITY DEFINER AS $$
  SELECT to_jsonb(p) FROM public.session_presets p WHERE p.id=pg_temp.at(p_label)
$$;
-- A change of the first preset that must be refused.
CREATE FUNCTION pg_temp.refused(p_details jsonb,p_state text,p_message text DEFAULT NULL,p_name text DEFAULT 'Thursday pickup')
RETURNS void LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  PERFORM pg_temp.fails(format('SELECT public.update_session_preset(%L,%L,%L,%L::jsonb)',
    pg_temp.at('first'),pg_temp.seen('first'),p_name,p_details),p_state,p_message);
END $$;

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
  PERFORM pg_temp.ok(to_regprocedure('public.update_session_preset(uuid,timestamptz,text,jsonb)') IS NOT NULL,'0026 installed');
  -- What each API role may call: the new call is for a signed-in account, like the three before it.
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM unnest(ARRAY[
      'public.update_session_preset(uuid,timestamptz,text,jsonb)','public.list_session_presets()',
      'public.save_session_preset(uuid,text,boolean)','public.delete_session_preset(uuid)']) AS callable(signature)
    WHERE has_function_privilege('anon',callable.signature,'EXECUTE')
       OR NOT has_function_privilege('authenticated',callable.signature,'EXECUTE')),'signed-in calls only');
  PERFORM pg_temp.ok(NOT has_function_privilege('anon','public.session_preset_json(uuid)','EXECUTE')
    AND NOT has_function_privilege('authenticated','public.session_preset_json(uuid)','EXECUTE'),'the helper stays private');
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM unnest(ARRAY['anon','authenticated']) AS api(role_name),
      unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) AS privilege(kind)
    WHERE has_table_privilege(api.role_name,'public.session_presets',privilege.kind)),'no API role reaches the table');
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon, authenticated',
    (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid=pg_my_temp_schema()));
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.sid(integer),pg_temp.ok(boolean,text),pg_temp.fails(text,text,text),
  pg_temp.as_user(integer,jsonb),pg_temp.kick_off(),pg_temp.iso(timestamptz),pg_temp.pickup_details(),
  pg_temp.training_details(),pg_temp.at(text),pg_temp.seen(text),pg_temp.stored(text),
  pg_temp.refused(jsonb,text,text,text) TO anon,authenticated;
GRANT SELECT ON pg_temp.edit_state TO anon,authenticated;
GRANT INSERT ON pg_temp.edit_state TO authenticated;

-- Accounts: 101 and 103 admins, 102 an organiser of Team A (may manage its sessions), 104 a member.
-- Team A is the club's own; "Their team" is another club's. One saved venue, on New York's clock.
INSERT INTO auth.users(id,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
SELECT pg_temp.sid(account_number),'preset-edit-' || account_number || '@example.invalid','{}','{}',now(),now()
  FROM unnest(ARRAY[101,102,103,104]) account_number;
UPDATE public.profiles SET roles=ARRAY['admin'] WHERE id IN (pg_temp.sid(101),pg_temp.sid(103));
INSERT INTO public.clubs(id,name,is_us) VALUES(pg_temp.sid(201),'Synthetic CalBlue',true),
  (pg_temp.sid(202),'Synthetic visitors',false);
INSERT INTO public.teams(id,club_id,name) VALUES(pg_temp.sid(301),pg_temp.sid(201),'Team A'),
  (pg_temp.sid(302),pg_temp.sid(202),'Their team');
INSERT INTO public.role_grants(account_id,role,team_id) VALUES(pg_temp.sid(102),'organiser',pg_temp.sid(301));
INSERT INTO public.venues(id,name,timezone) VALUES(pg_temp.sid(401),'Synthetic venue','America/New_York');

-- An admin keeps a pickup as a preset, then changes the preset where it stands.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(101,'["admin"]');
DO $$
DECLARE row_data record; preset jsonb; changed jsonb; friday timestamptz := pg_temp.kick_off() + interval '1 day 55 minutes';
BEGIN
  SELECT * INTO STRICT row_data FROM public.save_pickup_game(NULL,NULL,pg_temp.pickup_details());
  INSERT INTO pg_temp.edit_state VALUES('session',row_data.id,row_data.updated_at);
  preset := public.save_session_preset(row_data.id,'Thursday pickup');
  INSERT INTO pg_temp.edit_state VALUES('first',(preset->>'id')::uuid,(preset->>'updated_at')::timestamptz);
  -- Friday at 20:00 with other times, three teams (one of them another club's), and another name.
  changed := public.update_session_preset(pg_temp.at('first'),pg_temp.seen('first'),'  Friday pickup  ',
    pg_temp.pickup_details() || jsonb_build_object('title','  Synthetic Friday pickup ','field_label','Synthetic field 3',
      'gather_time',pg_temp.iso(friday - interval '30 minutes'),'start_time',pg_temp.iso(friday),
      'end_time',pg_temp.iso(friday + interval '100 minutes'),
      'registration_opens_at',pg_temp.iso(friday - interval '5 days'),
      'registration_closes_at',pg_temp.iso(friday - interval '1 hour'),
      'capacity',99,'kit_color','Blue','notes','Changed note','address','1 Synthetic Way','opponent',NULL,
      'teams',jsonb_build_array(jsonb_build_object('name','Black','capacity',12),
                                jsonb_build_object('name',' White ','capacity',12,'outside',false),
                                jsonb_build_object('name','Visitors','capacity',10,'outside',true))));
  PERFORM pg_temp.ok(changed - 'updated_at' = jsonb_build_object('id',pg_temp.at('first'),'name','Friday pickup',
      'game_type','pickup','team_id',pg_temp.sid(301),'venue_id',NULL,'title','Synthetic Friday pickup',
      'field_label','Synthetic field 3','timezone','America/Los_Angeles','weekday',5,'start_clock','20:00',
      'gather_minutes',30,'duration_minutes',100,'opens_minutes',7200,'closes_minutes',60,'capacity',34,
      'kit_color','Blue','notes','Changed note','address','1 Synthetic Way',
      'teams',jsonb_build_array(jsonb_build_object('name','Black','capacity',12,'outside',false),
                                jsonb_build_object('name','White','capacity',12,'outside',false),
                                jsonb_build_object('name','Visitors','capacity',10,'outside',true))),
    'the preset is what the details say: the name, the weekday and the clock of the kick-off, the other times as minutes, '
    || 'the teams with whose each is, and with teams the sum of their limits; it keeps its id');
  PERFORM pg_temp.ok(NOT (changed ? 'start_time') AND NOT (changed ? 'fee_override') AND NOT (changed ? 'opponent')
    AND NOT (changed ? 'created_by'),'a changed preset holds no date, no fee, no opponent and not who made it');
  PERFORM pg_temp.ok(public.list_session_presets() = jsonb_build_array(changed),'the list answers with the changed preset, and no other');
  -- No session is read or written: the one the preset came from is as it was.
  PERFORM pg_temp.ok((SELECT count(*) FROM public.list_managed_sessions(0))=1
    AND (SELECT count(*) FROM public.list_managed_sessions(0) listed
          WHERE listed.id=row_data.id AND listed.title='Synthetic Thursday pickup' AND listed.capacity=22
            AND listed.updated_at=row_data.updated_at)=1,'the session the preset came from is untouched');
  -- The type and the teams can go: the preset becomes the details, whole. What they do not set is null.
  changed := public.update_session_preset(pg_temp.at('first'),pg_temp.seen('first'),'Friday pickup',pg_temp.training_details());
  PERFORM pg_temp.ok(changed->>'name'='Friday pickup' AND changed->>'game_type'='training'
    AND changed->>'title'='Synthetic training' AND changed->>'timezone'='UTC' AND changed->>'start_clock'='04:00'
    AND changed->'gather_minutes'='null'::jsonb AND changed->'duration_minutes'='null'::jsonb
    AND changed->'opens_minutes'='null'::jsonb AND changed->'closes_minutes'='null'::jsonb
    AND changed->'capacity'='30'::jsonb AND changed->'teams'='[]'::jsonb AND changed->'field_label'='null'::jsonb
    AND changed->'kit_color'='null'::jsonb AND changed->'notes'='null'::jsonb AND changed->'address'='null'::jsonb,
    'another type, no teams and nothing optional: the preset holds none of what it had');
  -- Back to the pickup, under its first name, for what follows.
  changed := public.update_session_preset(pg_temp.at('first'),pg_temp.seen('first'),'Thursday pickup',pg_temp.pickup_details());
  PERFORM pg_temp.ok(changed->>'name'='Thursday pickup' AND (changed->>'weekday')::integer=4 AND changed->>'start_clock'='19:05'
    AND (changed->>'gather_minutes')::integer=20 AND (changed->>'duration_minutes')::integer=95
    AND (changed->>'opens_minutes')::integer=8640 AND (changed->>'closes_minutes')::integer=120
    AND (changed->>'capacity')::integer=22 AND jsonb_array_length(changed->'teams')=2,'and back again');
END $$;

-- Every refusal leaves the preset as it is.
DO $$
DECLARE kept jsonb := pg_temp.stored('first'); details jsonb := pg_temp.pickup_details(); changed jsonb;
BEGIN
  -- What is not a preset, not a moment, not a name.
  PERFORM pg_temp.fails(format('SELECT public.update_session_preset(NULL,%L,%L,%L::jsonb)',pg_temp.seen('first'),'Other',details),'22023','preset_invalid');
  PERFORM pg_temp.fails(format('SELECT public.update_session_preset(%L,NULL,%L,%L::jsonb)',pg_temp.at('first'),'Other',details),'22023','preset_invalid');
  PERFORM pg_temp.fails(format('SELECT public.update_session_preset(%L,%L,%L,%L::jsonb)',pg_temp.at('first'),'infinity','Other',details),'22023','preset_invalid');
  PERFORM pg_temp.refused(details,'22023','preset_invalid',NULL);
  PERFORM pg_temp.refused(details,'22023','preset_invalid','   ');
  PERFORM pg_temp.refused(details,'22023','preset_invalid',repeat('x',61));
  PERFORM pg_temp.refused(details,'22023','preset_invalid',E'two\nlines');
  -- Details that are not a preset's: not an object, without the type or the teams, with a fee or an opponent.
  PERFORM pg_temp.refused(NULL,'22023','preset_invalid');
  PERFORM pg_temp.refused('[]'::jsonb,'22023','preset_invalid');
  PERFORM pg_temp.refused('null'::jsonb,'22023','preset_invalid');
  PERFORM pg_temp.refused(details - 'game_type','22023','preset_invalid');
  PERFORM pg_temp.refused(details - 'teams','22023','preset_invalid');
  PERFORM pg_temp.refused(details || '{"fee_override":null}'::jsonb,'22023','preset_invalid');
  PERFORM pg_temp.refused(details || '{"fee_override":5}'::jsonb,'22023','preset_invalid');
  PERFORM pg_temp.refused(details || '{"opponent":"Synthetic rivals"}'::jsonb,'22023','preset_invalid');
  -- What a session's own parsers refuse.
  PERFORM pg_temp.refused(details - 'title','22023','pickup_invalid');
  PERFORM pg_temp.refused(details || '{"title":"   "}'::jsonb,'22023','pickup_invalid');
  PERFORM pg_temp.refused(details || '{"timezone":"Mars/Olympus"}'::jsonb,'22023','pickup_invalid');
  PERFORM pg_temp.refused(details || '{"capacity":0}'::jsonb,'22023','pickup_invalid');
  PERFORM pg_temp.refused(details || '{"game_type":"league"}'::jsonb,'22023','pickup_invalid');
  PERFORM pg_temp.refused(details || '{"unknown":"x"}'::jsonb,'22023','pickup_invalid');
  PERFORM pg_temp.refused(details || jsonb_build_object('end_time',pg_temp.iso(pg_temp.kick_off() - interval '1 minute')),'22023','pickup_invalid');
  PERFORM pg_temp.refused(details || jsonb_build_object('venue_id',pg_temp.sid(999)),'22023','pickup_invalid');
  PERFORM pg_temp.refused(details || '{"teams":[{"name":"Black","capacity":0}]}'::jsonb,'22023','pickup_invalid');
  PERFORM pg_temp.refused(details || '{"teams":{"name":"Black"}}'::jsonb,'22023','pickup_invalid');
  PERFORM pg_temp.refused(details || jsonb_build_object('teams',(SELECT jsonb_agg(jsonb_build_object('name','Team ' || number,'capacity',1))
    FROM generate_series(1,21) number)),'22023','pickup_invalid');
  -- Teams a preset cannot hold, and an organising team that is not the club's own.
  PERFORM pg_temp.refused(details || jsonb_build_object('teams',jsonb_build_array(
    jsonb_build_object('id',pg_temp.sid(501),'name','Black','capacity',11))),'22023','preset_invalid');
  PERFORM pg_temp.refused(details || '{"teams":[{"name":"Black","capacity":11},{"name":" black ","capacity":11}]}'::jsonb,'22023','preset_invalid');
  PERFORM pg_temp.refused(details || jsonb_build_object('team_id',pg_temp.sid(302)),'22023','preset_invalid');
  PERFORM pg_temp.refused(details || jsonb_build_object('team_id',pg_temp.sid(999)),'22023','preset_invalid');
  -- A time the app could not read back: sign-up opening ten years before the kick-off.
  PERFORM pg_temp.refused(details || jsonb_build_object('registration_opens_at',pg_temp.iso(pg_temp.kick_off() - interval '3660 days')),'22023','preset_invalid');
  -- Changed since it was read; gone; and a name another preset has, whatever its capitals and spaces.
  PERFORM pg_temp.fails(format('SELECT public.update_session_preset(%L,%L,%L,%L::jsonb)',pg_temp.at('first'),
    pg_temp.seen('first') - interval '1 microsecond','Thursday pickup',details),'P0001','preset_conflict');
  PERFORM pg_temp.fails(format('SELECT public.update_session_preset(%L,%L,%L,%L::jsonb)',pg_temp.sid(999),
    pg_temp.seen('first'),'Thursday pickup',details),'P0001','preset_missing');
  PERFORM public.save_session_preset(pg_temp.at('session'),'Saturday game');
  PERFORM pg_temp.refused(details,'P0001','preset_exists',' saturday GAME ');
  PERFORM pg_temp.ok(pg_temp.stored('first') = kept AND jsonb_array_length(public.list_session_presets())=2,
    'a refusal changes nothing, and adds no preset');
  -- Its own name in other capitals is its own.
  changed := public.update_session_preset(pg_temp.at('first'),pg_temp.seen('first'),'THURSDAY pickup',details);
  PERFORM pg_temp.ok(changed->>'name'='THURSDAY pickup' AND changed->>'title'='Synthetic Thursday pickup'
    AND (changed->>'capacity')::integer=22 AND pg_temp.stored('first') - 'name' = kept - 'name',
    'a preset may take its own name in other capitals, with nothing else changed');
  -- A saved venue decides the time zone; the weekday and the clock are read there.
  changed := public.update_session_preset(pg_temp.at('first'),pg_temp.seen('first'),'THURSDAY pickup',
    details || jsonb_build_object('venue_id',pg_temp.sid(401)));
  PERFORM pg_temp.ok(changed->>'venue_id'=pg_temp.sid(401)::text AND changed->>'timezone'='America/New_York'
    AND (changed->>'weekday')::integer=4 AND changed->>'start_clock'='22:05',
    'with a saved venue the preset is on the venue''s clock: 19:05 in Los Angeles is 22:05 there');
  changed := public.update_session_preset(pg_temp.at('first'),pg_temp.seen('first'),'THURSDAY pickup',
    details || jsonb_build_object('venue_id',pg_temp.sid(401),
      'start_time',pg_temp.iso(pg_temp.kick_off() + interval '3 hours 25 minutes'),
      'end_time',pg_temp.iso(pg_temp.kick_off() + interval '5 hours')));
  PERFORM pg_temp.ok((changed->>'weekday')::integer=5 AND changed->>'start_clock'='01:30'
    AND (changed->>'gather_minutes')::integer=225 AND (changed->>'duration_minutes')::integer=95,
    'a kick-off late on Thursday in Los Angeles is early on Friday there: the weekday follows the venue''s clock');
END $$;

-- Another admin changes it too. The preset keeps who made it.
SELECT pg_temp.as_user(103,'["admin"]');
DO $$
DECLARE changed jsonb;
BEGIN
  changed := public.update_session_preset(pg_temp.at('first'),pg_temp.seen('first'),'Changed by another admin',pg_temp.pickup_details());
  PERFORM pg_temp.ok(changed->>'name'='Changed by another admin' AND changed->'venue_id'='null'::jsonb
    AND changed->>'timezone'='America/Los_Angeles','any admin changes any preset');
  PERFORM pg_temp.ok(pg_temp.stored('first')->>'created_by'=pg_temp.sid(101)::text,'the preset keeps who made it');
END $$;

-- Everyone else: an organiser who may manage the team's sessions, and a member.
SELECT pg_temp.as_user(102);
DO $$
BEGIN
  PERFORM pg_temp.ok((SELECT count(*) FROM public.list_managed_sessions(0))=1,'the organiser manages the team''s sessions');
  PERFORM pg_temp.refused(pg_temp.pickup_details(),'42501','preset_forbidden','Organiser preset');
  PERFORM pg_temp.fails('UPDATE public.session_presets SET title=''x''','42501');
END $$;
SELECT pg_temp.as_user(104);
DO $$
BEGIN
  PERFORM pg_temp.refused(pg_temp.pickup_details(),'42501','preset_forbidden','Member preset');
END $$;
-- An account whose token says admin but that is signed out of the claims: the role alone is not enough.
SELECT set_config('request.jwt.claims','{"role":"authenticated","app_metadata":{"roles":["admin"]}}',true);
DO $$
BEGIN
  PERFORM pg_temp.refused(pg_temp.pickup_details(),'42501','preset_forbidden','No account');
END $$;
RESET ROLE;

-- Signed out: not this call either.
SELECT set_config('request.jwt.claims','{}',true);
SET LOCAL ROLE anon;
DO $$
BEGIN
  PERFORM pg_temp.refused(pg_temp.pickup_details(),'42501',NULL,'Anon preset');
END $$;
RESET ROLE;

-- Nothing but that one preset was written.
DO $$
BEGIN
  PERFORM pg_temp.ok(pg_temp.stored('first')->>'name'='Changed by another admin'
    AND (SELECT count(*) FROM public.session_presets)=2 AND (SELECT count(*) FROM public.games)=1
    AND (SELECT count(*) FROM public.session_teams)=2,'two presets, one session with its two teams');
END $$;
SELECT set_config('request.jwt.claims','{}',true);
DO $$ BEGIN RAISE NOTICE '0026 preset edit smoke passed; rolling back.'; END $$;
ROLLBACK;
