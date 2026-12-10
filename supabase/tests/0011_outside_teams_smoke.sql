-- Owner-run ONLY on an idle disposable project with 0001–0011 installed and
-- every business table empty (at most one bootstrap admin account).
-- Synthetic JWT claims and roles; not real Auth or PostgREST.
-- Run the WHOLE script through ROLLBACK. Never run on a member-data project.
BEGIN ISOLATION LEVEL READ COMMITTED;
SELECT set_config('request.jwt.claims','{}',true);
SELECT set_config('request.jwt.claim.sub','',true);
SELECT set_config('request.jwt.claim.role','',true);

CREATE FUNCTION pg_temp.sid(p_number integer) RETURNS uuid LANGUAGE sql SECURITY INVOKER AS $$
  SELECT ('c0410000-0000-4000-8000-' || lpad(p_number::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.ok(p_passed boolean,p_label text) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  IF p_passed IS DISTINCT FROM true THEN RAISE EXCEPTION 'Outside teams smoke failed: %',p_label; END IF;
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
      RAISE EXCEPTION 'Outside teams smoke expected % / % from %, received % / %',
        p_state,p_message,p_statement,actual_state,actual_message;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'Outside teams smoke expected error % from %',p_state,p_statement;
END $$;
CREATE FUNCTION pg_temp.as_user(p_number integer,p_roles jsonb DEFAULT '[]') RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.sid(p_number),
    'role','authenticated','app_metadata',jsonb_build_object('roles',p_roles))::text,true);
END $$;
CREATE FUNCTION pg_temp.iso(p_moment timestamptz) RETURNS text LANGUAGE sql SECURITY INVOKER AS $$
  SELECT to_char(p_moment AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')
$$;
-- A pickup five weeks from now, open for sign-up as soon as it is published, with the teams given.
CREATE FUNCTION pg_temp.details(p_teams jsonb,p_capacity integer) RETURNS jsonb LANGUAGE sql SECURITY INVOKER AS $$
  SELECT jsonb_build_object('team_id',pg_temp.sid(301),'venue_id',NULL,'title','Synthetic Thursday pickup',
    'field_label','Synthetic field 2','timezone','UTC','gather_time',NULL,
    'start_time',pg_temp.iso(date_trunc('day',statement_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
      + make_interval(days => 35, hours => 4)),
    'end_time',NULL,'capacity',p_capacity,'registration_opens_at',NULL,'registration_closes_at',NULL,
    'kit_color',NULL,'notes',NULL,'game_type','pickup','teams',p_teams)
$$;
-- A team as the form sends it: with its id when it exists, and with the flag when p_outside is given.
CREATE FUNCTION pg_temp.team(p_name text,p_capacity integer,p_outside boolean DEFAULT NULL,p_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER AS $$
  SELECT jsonb_build_object('name',p_name,'capacity',p_capacity)
    || CASE WHEN p_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('id',p_id) END
    || CASE WHEN p_outside IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('outside',p_outside) END
$$;
-- The teams of a session as "name=flag", in their order.
CREATE FUNCTION pg_temp.flags(p_teams jsonb) RETURNS text LANGUAGE sql SECURITY INVOKER AS $$
  SELECT coalesce(string_agg((listed.team->>'name') || '=' || (listed.team->>'outside'),', ' ORDER BY listed.place),'')
    FROM jsonb_array_elements(p_teams) WITH ORDINALITY AS listed(team,place)
$$;
CREATE TEMP TABLE outside_state(label text PRIMARY KEY,id uuid) ON COMMIT DROP;

DO $$
DECLARE relation_name text; found_rows bigint; fact record;
BEGIN
  PERFORM pg_temp.ok(current_user = pg_catalog.pg_get_userbyid(
    (SELECT relowner FROM pg_catalog.pg_class WHERE oid='public.session_teams'::regclass)),'table owner session');
  PERFORM pg_temp.ok((SELECT count(*) FROM auth.users) IN (0,1),'zero or one scratch Auth account');
  FOREACH relation_name IN ARRAY ARRAY['players','venues','clubs','teams','competitions','games',
    'role_grants','competition_registrations','game_registrations','fee_schedules','billing_periods',
    'charges','payments','period_player_summaries','period_account_summaries','session_teams'] LOOP
    EXECUTE format('SELECT count(*) FROM public.%I',relation_name) INTO found_rows;
    PERFORM pg_temp.ok(found_rows=0,'empty scratch ' || relation_name);
  END LOOP;
  -- The column: true or false, never unknown, and false unless said otherwise.
  SELECT data_type,is_nullable,column_default INTO fact FROM information_schema.columns
   WHERE table_schema='public' AND table_name='session_teams' AND column_name='outside';
  PERFORM pg_temp.ok(fact.data_type='boolean' AND fact.is_nullable='NO' AND fact.column_default='false','0011 installed: the column');
  -- What each API role may call is as it was: the two helpers stay private, the two management
  -- calls are for signed-in accounts, and no API role reaches the table.
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM unnest(ARRAY['anon','authenticated']) AS api(role_name),
      unnest(ARRAY['public.session_teams_json(uuid)','public.session_team_details(jsonb)']) AS helper(signature)
    WHERE has_function_privilege(api.role_name,helper.signature,'EXECUTE')),'the helpers stay private');
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM unnest(ARRAY[
      'public.save_pickup_game(uuid,timestamptz,jsonb)','public.save_session_preset(uuid,text,boolean)']) AS callable(signature)
    WHERE has_function_privilege('anon',callable.signature,'EXECUTE')
       OR NOT has_function_privilege('authenticated',callable.signature,'EXECUTE')),'signed-in calls only');
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM unnest(ARRAY['anon','authenticated']) AS api(role_name),
      unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) AS privilege(kind)
    WHERE has_table_privilege(api.role_name,'public.session_teams',privilege.kind)),'no API role reaches the table');
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon, authenticated',
    (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid=pg_my_temp_schema()));
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.sid(integer),pg_temp.ok(boolean,text),pg_temp.fails(text,text,text),
  pg_temp.as_user(integer,jsonb),pg_temp.iso(timestamptz),pg_temp.details(jsonb,integer),
  pg_temp.team(text,integer,boolean,uuid),pg_temp.flags(jsonb) TO anon,authenticated;
GRANT SELECT ON pg_temp.outside_state TO anon,authenticated;
GRANT INSERT,UPDATE ON pg_temp.outside_state TO authenticated;

-- Accounts: 101 admin, 102 an organiser of Team A (may manage its sessions), 104 a member.
INSERT INTO auth.users(id,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
SELECT pg_temp.sid(account_number),'outside-' || account_number || '@example.invalid','{}','{}',now(),now()
  FROM unnest(ARRAY[101,102,104]) account_number;
UPDATE public.profiles SET roles=ARRAY['admin'] WHERE id=pg_temp.sid(101);
INSERT INTO public.clubs(id,name,is_us) VALUES(pg_temp.sid(201),'Synthetic CalBlue',true);
INSERT INTO public.teams(id,club_id,name) VALUES(pg_temp.sid(301),pg_temp.sid(201),'Team A');
INSERT INTO public.role_grants(account_id,role,team_id) VALUES(pg_temp.sid(102),'organiser',pg_temp.sid(301));

-- An organiser saves a pickup: a team sent without the flag and one sent as the club's own are the
-- club's own; one sent as another club's is another club's.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(102);
DO $$
DECLARE row_data record; listed jsonb; black uuid; white uuid; visitors uuid; guests uuid;
BEGIN
  SELECT * INTO STRICT row_data FROM public.save_pickup_game(NULL,NULL,pg_temp.details(jsonb_build_array(
    pg_temp.team('Black',11),pg_temp.team('White',11,false),pg_temp.team('Visitors',11,true)),33));
  INSERT INTO pg_temp.outside_state VALUES('pickup',row_data.id);
  SELECT managed.teams INTO STRICT listed FROM public.list_managed_sessions() managed WHERE managed.id=row_data.id;
  PERFORM pg_temp.ok(pg_temp.flags(listed)='Black=false, White=false, Visitors=true','a new session: each team says whose it is');
  PERFORM pg_temp.ok((SELECT bool_and(team ? 'id' AND team ? 'name' AND team ? 'capacity' AND team ? 'taken' AND team ? 'outside')
    FROM jsonb_array_elements(listed) AS each(team)),'a team is read with what it had, and the flag');
  black := (listed->0->>'id')::uuid; white := (listed->1->>'id')::uuid; visitors := (listed->2->>'id')::uuid;
  INSERT INTO pg_temp.outside_state VALUES('black',black),('white',white),('visitors',visitors);

  -- Saved again: a team sent with the flag takes it; a team sent without it keeps what it has.
  SELECT * INTO STRICT row_data FROM public.save_pickup_game(row_data.id,row_data.updated_at,pg_temp.details(jsonb_build_array(
    pg_temp.team('Black',11,true,black),pg_temp.team('White',11,NULL,white),pg_temp.team('Visitors',11,NULL,visitors)),33) - 'game_type');
  SELECT managed.teams INTO STRICT listed FROM public.list_managed_sessions() managed WHERE managed.id=row_data.id;
  PERFORM pg_temp.ok(pg_temp.flags(listed)='Black=true, White=false, Visitors=true',
    'saved again: a flag that is sent is written, and one that is left out is kept');

  -- Teams in another order, with a new one among them: each flag goes to its own team.
  SELECT * INTO STRICT row_data FROM public.save_pickup_game(row_data.id,row_data.updated_at,pg_temp.details(jsonb_build_array(
    pg_temp.team('Visitors',11,false,visitors),pg_temp.team('Guests',5,true),pg_temp.team('Black',11,NULL,black),
    pg_temp.team('White',11,false,white)),38) - 'game_type');
  SELECT managed.teams INTO STRICT listed FROM public.list_managed_sessions() managed WHERE managed.id=row_data.id;
  PERFORM pg_temp.ok(pg_temp.flags(listed)='Visitors=false, Guests=true, Black=true, White=false',
    'reordered, with a new team: each flag goes to its own team');
  PERFORM pg_temp.ok((listed->0->>'id')::uuid=visitors AND (listed->2->>'id')::uuid=black AND (listed->3->>'id')::uuid=white,
    'the teams keep their ids');
  guests := (listed->1->>'id')::uuid;

  -- A team taken away: the others keep their flags.
  SELECT * INTO STRICT row_data FROM public.save_pickup_game(row_data.id,row_data.updated_at,pg_temp.details(jsonb_build_array(
    pg_temp.team('Visitors',11,NULL,visitors),pg_temp.team('Black',11,NULL,black),pg_temp.team('White',11,NULL,white)),33) - 'game_type');
  SELECT managed.teams INTO STRICT listed FROM public.list_managed_sessions() managed WHERE managed.id=row_data.id;
  PERFORM pg_temp.ok(pg_temp.flags(listed)='Visitors=false, Black=true, White=false','a team removed: the others keep their flags');
  PERFORM pg_temp.ok(row_data.capacity=33,'the session''s limit is still the sum of its teams');

  -- A flag is true or false. Anything else is refused, and nothing is saved.
  PERFORM pg_temp.fails(format('SELECT * FROM public.save_pickup_game(NULL,NULL,%L)',pg_temp.details(jsonb_build_array(
    jsonb_build_object('name','Odd','capacity',11,'outside','yes')),11)),'22023','pickup_invalid');
  PERFORM pg_temp.fails(format('SELECT * FROM public.save_pickup_game(NULL,NULL,%L)',pg_temp.details(jsonb_build_array(
    jsonb_build_object('name','Odd','capacity',11,'outside',1)),11)),'22023','pickup_invalid');
  PERFORM pg_temp.fails(format('SELECT * FROM public.save_pickup_game(NULL,NULL,%L)',pg_temp.details(jsonb_build_array(
    jsonb_build_object('name','Odd','capacity',11,'outside',NULL)),11)),'22023','pickup_invalid');
  -- Another key is still refused.
  PERFORM pg_temp.fails(format('SELECT * FROM public.save_pickup_game(NULL,NULL,%L)',pg_temp.details(jsonb_build_array(
    jsonb_build_object('name','Odd','capacity',11,'colour','red')),11)),'22023','pickup_invalid');
  PERFORM pg_temp.ok((SELECT count(*)=1 FROM public.list_managed_sessions()),'a refused session is not saved');

  -- Published, so that people can sign up.
  SELECT * INTO STRICT row_data FROM public.transition_pickup_game(row_data.id,row_data.updated_at,'publish');
END $$;

-- Who manages a session is as it was: a member cannot save one, with the flag or without.
SELECT pg_temp.as_user(104);
DO $$
BEGIN
  PERFORM pg_temp.fails(format('SELECT * FROM public.save_pickup_game(NULL,NULL,%L)',pg_temp.details(jsonb_build_array(
    pg_temp.team('Visitors',11,true)),11)),'42501','pickup_forbidden');
END $$;

-- An admin keeps the session as a preset: the preset remembers which teams are other clubs'.
-- Presets the project already holds are left alone: this one has a name of its own and is found by its id.
SELECT pg_temp.as_user(101,'["admin"]');
DO $$
DECLARE preset jsonb;
BEGIN
  preset := public.save_session_preset((SELECT id FROM pg_temp.outside_state WHERE label='pickup'),'Synthetic outside teams preset');
  PERFORM pg_temp.ok(preset->'teams'=jsonb_build_array(
      jsonb_build_object('name','Visitors','capacity',11,'outside',false),
      jsonb_build_object('name','Black','capacity',11,'outside',true),
      jsonb_build_object('name','White','capacity',11,'outside',false)),
    'a preset keeps each team''s name, limit and flag, and nothing else of it');
  PERFORM pg_temp.ok((SELECT listed.item->'teams' FROM jsonb_array_elements(public.list_session_presets()) AS listed(item)
     WHERE listed.item->>'id'=preset->>'id')=preset->'teams','the list of presets answers the same');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);

-- Anyone who can read the session reads the flag. Who may sign up is as it was: a name without
-- an account still joins a team of the club's own, as it joins another club's team.
SET LOCAL ROLE anon;
DO $$
DECLARE pickup uuid; black uuid; white uuid; detail jsonb; result jsonb; phone text := repeat('a',43);
BEGIN
  SELECT id INTO STRICT pickup FROM pg_temp.outside_state WHERE label='pickup';
  SELECT id INTO STRICT black FROM pg_temp.outside_state WHERE label='black';
  SELECT id INTO STRICT white FROM pg_temp.outside_state WHERE label='white';
  detail := public.session_detail(pickup);
  PERFORM pg_temp.ok(pg_temp.flags(detail->'session'->'teams')='Visitors=false, Black=true, White=false',
    'a visitor reads which teams are other clubs''');
  PERFORM pg_temp.ok(pg_temp.flags(public.list_sessions()->'sessions'->0->'teams')='Visitors=false, Black=true, White=false',
    'and so does the list of sessions');
  result := public.sign_up_by_name(pickup,phone,pg_temp.sid(901),'Guest One',black);
  PERFORM pg_temp.ok(result->>'status'='registered' AND (result->>'team_id')::uuid=black,'a name joins another club''s team');
  result := public.sign_up_by_name(pickup,phone,pg_temp.sid(902),'Guest Two',white);
  PERFORM pg_temp.ok(result->>'status'='registered' AND (result->>'team_id')::uuid=white,
    'and still joins a team of the club''s own: this migration changes nobody''s rights');
  detail := public.session_detail(pickup,phone);
  PERFORM pg_temp.ok((SELECT string_agg((team->>'name') || ':' || (team->>'taken'),', ' ORDER BY place)
      FROM jsonb_array_elements(detail->'session'->'teams') WITH ORDINALITY AS listed(team,place))='Visitors:0, Black:1, White:1',
    'the teams count their players as before');
END $$;
RESET ROLE;

-- The owner's own writes are held by the column: a team is one or the other.
DO $$
BEGIN
  PERFORM pg_temp.fails('UPDATE public.session_teams SET outside=NULL','23502');
  PERFORM pg_temp.ok((SELECT count(*) FILTER (WHERE outside)=1 AND count(*)=3 FROM public.session_teams),'three teams, one of another club');
END $$;
SELECT set_config('request.jwt.claims','{}',true);
DO $$ BEGIN RAISE NOTICE '0011 outside teams smoke passed; rolling back.'; END $$;
ROLLBACK;
