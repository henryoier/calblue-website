-- Owner-run ONLY on an idle disposable project with 0001–0012 installed and
-- every business table empty (at most one bootstrap admin account).
-- Synthetic JWT claims and roles; not real Auth or PostgREST.
-- Run the WHOLE script through ROLLBACK. Never run on a member-data project.
BEGIN ISOLATION LEVEL READ COMMITTED;
SELECT set_config('request.jwt.claims','{}',true);
SELECT set_config('request.jwt.claim.sub','',true);
SELECT set_config('request.jwt.claim.role','',true);

CREATE FUNCTION pg_temp.sid(p_number integer) RETURNS uuid LANGUAGE sql SECURITY INVOKER AS $$
  SELECT ('c0420000-0000-4000-8000-' || lpad(p_number::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.ok(p_passed boolean,p_label text) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  IF p_passed IS DISTINCT FROM true THEN RAISE EXCEPTION 'Opponent and address smoke failed: %',p_label; END IF;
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
      RAISE EXCEPTION 'Opponent and address smoke expected % / % from %, received % / %',
        p_state,p_message,p_statement,actual_state,actual_message;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'Opponent and address smoke expected error % from %',p_state,p_statement;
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
-- A session five weeks from now, open for sign-up as soon as it is published. p_more adds or replaces keys.
CREATE FUNCTION pg_temp.details(p_type text,p_title text,p_more jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql SECURITY INVOKER AS $$
  SELECT jsonb_build_object('team_id',pg_temp.sid(301),'venue_id',NULL,'title',p_title,
    'field_label','Synthetic field 2','timezone','UTC','gather_time',NULL,
    'start_time',pg_temp.iso(date_trunc('day',statement_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
      + make_interval(days => 35, hours => 4)),
    'end_time',NULL,'capacity',22,'registration_opens_at',NULL,'registration_closes_at',NULL,
    'kit_color',NULL,'notes',NULL,'game_type',p_type,'teams','[]'::jsonb) || p_more
$$;
-- A session's two facts as the organisers' list returns them: "opponent|address", with "-" for none.
CREATE FUNCTION pg_temp.listed(p_session uuid) RETURNS text LANGUAGE sql SECURITY INVOKER AS $$
  SELECT coalesce(managed.opponent,'-') || '|' || coalesce(managed.address,'-')
    FROM public.list_managed_sessions() managed WHERE managed.id=p_session
$$;
CREATE TEMP TABLE address_state(label text PRIMARY KEY,id uuid) ON COMMIT DROP;

DO $$
DECLARE relation_name text; found_rows bigint; fact record;
BEGIN
  PERFORM pg_temp.ok(current_user = pg_catalog.pg_get_userbyid(
    (SELECT relowner FROM pg_catalog.pg_class WHERE oid='public.games'::regclass)),'table owner session');
  PERFORM pg_temp.ok((SELECT count(*) FROM auth.users) IN (0,1),'zero or one scratch Auth account');
  FOREACH relation_name IN ARRAY ARRAY['players','venues','clubs','teams','competitions','games',
    'role_grants','competition_registrations','game_registrations','fee_schedules','billing_periods',
    'charges','payments','period_player_summaries','period_account_summaries','session_teams'] LOOP
    EXECUTE format('SELECT count(*) FROM public.%I',relation_name) INTO found_rows;
    PERFORM pg_temp.ok(found_rows=0,'empty scratch ' || relation_name);
  END LOOP;
  -- The two new columns: text that may be empty.
  FOR fact IN SELECT c.table_name,c.data_type,c.is_nullable,c.column_default FROM information_schema.columns c
     WHERE c.table_schema='public' AND c.column_name='address' AND c.table_name IN ('games','session_presets') LOOP
    PERFORM pg_temp.ok(fact.data_type='text' AND fact.is_nullable='YES' AND fact.column_default IS NULL,'0012 installed: address on ' || fact.table_name);
  END LOOP;
  PERFORM pg_temp.ok((SELECT count(*)=2 FROM information_schema.columns c WHERE c.table_schema='public'
    AND c.column_name='address' AND c.table_name IN ('games','session_presets')),'both tables have the column');
  -- What each API role may call is as it was. The organisers' list was made again: its privileges too.
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM unnest(ARRAY['anon','authenticated']) AS api(role_name),
      unnest(ARRAY['public.validate_pickup_game_details(jsonb)','public.session_summary(uuid)',
        'public.session_preset_json(uuid)']) AS helper(signature)
    WHERE has_function_privilege(api.role_name,helper.signature,'EXECUTE')),'the helpers stay private');
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM unnest(ARRAY[
      'public.save_pickup_game(uuid,timestamptz,jsonb)','public.save_session_preset(uuid,text,boolean)',
      'public.list_managed_sessions(integer)']) AS callable(signature)
    WHERE has_function_privilege('anon',callable.signature,'EXECUTE')
       OR NOT has_function_privilege('authenticated',callable.signature,'EXECUTE')),'signed-in calls only');
  PERFORM pg_temp.ok(NOT has_function_privilege('public','public.list_managed_sessions(integer)','EXECUTE'),
    'the list that was made again is not open to PUBLIC');
  PERFORM pg_temp.ok((SELECT count(*)=1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='list_managed_sessions'),'one organisers'' list, not two');
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon, authenticated',
    (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid=pg_my_temp_schema()));
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.sid(integer),pg_temp.ok(boolean,text),pg_temp.fails(text,text,text),
  pg_temp.as_user(integer,jsonb),pg_temp.iso(timestamptz),pg_temp.details(text,text,jsonb),
  pg_temp.listed(uuid) TO anon,authenticated;
GRANT SELECT ON pg_temp.address_state TO anon,authenticated;
GRANT INSERT,UPDATE ON pg_temp.address_state TO authenticated;

-- Accounts: 101 admin, 102 an organiser of Team A (may manage its sessions), 104 a member.
INSERT INTO auth.users(id,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
SELECT pg_temp.sid(account_number),'address-' || account_number || '@example.invalid','{}','{}',now(),now()
  FROM unnest(ARRAY[101,102,104]) account_number;
UPDATE public.profiles SET roles=ARRAY['admin'] WHERE id=pg_temp.sid(101);
INSERT INTO public.clubs(id,name,is_us) VALUES(pg_temp.sid(201),'Synthetic CalBlue',true);
INSERT INTO public.teams(id,club_id,name) VALUES(pg_temp.sid(301),pg_temp.sid(201),'Team A');
INSERT INTO public.role_grants(account_id,role,team_id) VALUES(pg_temp.sid(102),'organiser',pg_temp.sid(301));

-- An organiser saves a game with an opponent and an address: both are trimmed and returned.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(102);
DO $$
DECLARE row_data record; plain record;
BEGIN
  SELECT * INTO STRICT row_data FROM public.save_pickup_game(NULL,NULL,pg_temp.details('friendly','Synthetic game',
    jsonb_build_object('opponent','  Synthetic Rovers  ','address',' 12 Synthetic Road, Example City ')));
  INSERT INTO pg_temp.address_state VALUES('game',row_data.id);
  PERFORM pg_temp.ok(pg_temp.listed(row_data.id)='Synthetic Rovers|12 Synthetic Road, Example City','a new game keeps its opponent and its address, trimmed');
  PERFORM pg_temp.ok((SELECT managed.game_type='friendly' AND managed.title='Synthetic game' AND managed.teams='[]'::jsonb
    AND managed.capacity=22 FROM public.list_managed_sessions() managed WHERE managed.id=row_data.id),
    'the organisers'' list still returns what it returned');

  -- Saved again by a page that does not know the two: they are kept.
  SELECT * INTO STRICT row_data FROM public.save_pickup_game(row_data.id,row_data.updated_at,
    pg_temp.details('friendly','Synthetic game, renamed') - 'game_type');
  PERFORM pg_temp.ok(pg_temp.listed(row_data.id)='Synthetic Rovers|12 Synthetic Road, Example City',
    'an update that sends neither keeps both');
  PERFORM pg_temp.ok(row_data.title='Synthetic game, renamed','and saves the rest');

  -- One sent, the other left out: the one is written, the other kept.
  SELECT * INTO STRICT row_data FROM public.save_pickup_game(row_data.id,row_data.updated_at,
    pg_temp.details('friendly','Synthetic game, renamed',jsonb_build_object('opponent','Synthetic United')) - 'game_type');
  PERFORM pg_temp.ok(pg_temp.listed(row_data.id)='Synthetic United|12 Synthetic Road, Example City','one sent and one left out');

  -- Sent as nothing: null, or only spaces. Both are cleared.
  SELECT * INTO STRICT row_data FROM public.save_pickup_game(row_data.id,row_data.updated_at,
    pg_temp.details('friendly','Synthetic game, renamed',jsonb_build_object('opponent',NULL,'address','   ')) - 'game_type');
  PERFORM pg_temp.ok(pg_temp.listed(row_data.id)='-|-','sent as nothing, both are cleared');

  -- And set again, for the readers below.
  SELECT * INTO STRICT row_data FROM public.save_pickup_game(row_data.id,row_data.updated_at,
    pg_temp.details('friendly','Synthetic game, renamed',
      jsonb_build_object('opponent','Synthetic Rovers','address','12 Synthetic Road, Example City')) - 'game_type');

  -- What is not one line of text within its limit is refused, and nothing is saved.
  PERFORM pg_temp.fails(format('SELECT * FROM public.save_pickup_game(NULL,NULL,%L)',
    pg_temp.details('friendly','Odd',jsonb_build_object('opponent',repeat('x',101)))),'22023','pickup_invalid');
  PERFORM pg_temp.fails(format('SELECT * FROM public.save_pickup_game(NULL,NULL,%L)',
    pg_temp.details('friendly','Odd',jsonb_build_object('address',repeat('x',201)))),'22023','pickup_invalid');
  PERFORM pg_temp.fails(format('SELECT * FROM public.save_pickup_game(NULL,NULL,%L)',
    pg_temp.details('friendly','Odd',jsonb_build_object('opponent',E'two\nlines'))),'22023','pickup_invalid');
  PERFORM pg_temp.fails(format('SELECT * FROM public.save_pickup_game(NULL,NULL,%L)',
    pg_temp.details('friendly','Odd',jsonb_build_object('address',E'two\nlines'))),'22023','pickup_invalid');
  PERFORM pg_temp.fails(format('SELECT * FROM public.save_pickup_game(NULL,NULL,%L)',
    pg_temp.details('friendly','Odd',jsonb_build_object('opponent',7))),'22023','pickup_invalid');
  PERFORM pg_temp.fails(format('SELECT * FROM public.save_pickup_game(NULL,NULL,%L)',
    pg_temp.details('friendly','Odd',jsonb_build_object('address',jsonb_build_array('a')))),'22023','pickup_invalid');
  -- The longest that is accepted, and another key that is still refused.
  SELECT * INTO STRICT plain FROM public.save_pickup_game(NULL,NULL,pg_temp.details('training','Synthetic long',
    jsonb_build_object('opponent',repeat('x',100),'address',repeat('y',200))));
  PERFORM pg_temp.ok(pg_temp.listed(plain.id)=repeat('x',100) || '|' || repeat('y',200),'100 and 200 characters are accepted');
  PERFORM pg_temp.fails(format('SELECT * FROM public.save_pickup_game(NULL,NULL,%L)',
    pg_temp.details('friendly','Odd',jsonb_build_object('colour','red'))),'22023','pickup_invalid');

  -- A session saved without the two has neither.
  SELECT * INTO STRICT plain FROM public.save_pickup_game(NULL,NULL,pg_temp.details('pickup','Synthetic pickup'));
  INSERT INTO pg_temp.address_state VALUES('pickup',plain.id);
  PERFORM pg_temp.ok(pg_temp.listed(plain.id)='-|-','a session saved without them has neither');
  PERFORM pg_temp.ok((SELECT count(*)=3 FROM public.list_managed_sessions()),'three sessions saved, none of the refused ones');

  -- A pickup with an address of its own, for the preset below.
  SELECT * INTO STRICT plain FROM public.save_pickup_game(plain.id,plain.updated_at,
    pg_temp.details('pickup','Synthetic pickup',jsonb_build_object('address','7 Synthetic Lane')) - 'game_type');
  SELECT * INTO STRICT row_data FROM public.transition_pickup_game(row_data.id,row_data.updated_at,'publish');
  PERFORM pg_temp.ok(pg_temp.listed(row_data.id)='Synthetic Rovers|12 Synthetic Road, Example City','publishing changes neither');
END $$;

-- Who manages a session is as it was: a member can neither save one nor read the organisers' list.
SELECT pg_temp.as_user(104);
DO $$
BEGIN
  PERFORM pg_temp.fails(format('SELECT * FROM public.save_pickup_game(NULL,NULL,%L)',
    pg_temp.details('friendly','Odd',jsonb_build_object('opponent','Synthetic Rovers'))),'42501','pickup_forbidden');
  PERFORM pg_temp.fails('SELECT * FROM public.list_managed_sessions()','42501','pickup_forbidden');
END $$;

-- An admin keeps the pickup as a preset: the preset remembers the address, and no opponent.
SELECT pg_temp.as_user(101,'["admin"]');
DO $$
DECLARE preset jsonb; game jsonb;
BEGIN
  preset := public.save_session_preset((SELECT id FROM pg_temp.address_state WHERE label='pickup'),'Synthetic address preset');
  PERFORM pg_temp.ok(preset->>'address'='7 Synthetic Lane','a preset keeps the session''s address');
  PERFORM pg_temp.ok(NOT (preset ? 'opponent'),'and no opponent');
  PERFORM pg_temp.ok((SELECT listed.item->>'address' FROM jsonb_array_elements(public.list_session_presets()) AS listed(item)
     WHERE listed.item->>'id'=preset->>'id')='7 Synthetic Lane','the list of presets answers the same');
  -- A preset of a session with no address has none; a game's opponent does not travel with it.
  game := public.save_session_preset((SELECT id FROM pg_temp.address_state WHERE label='game'),'Synthetic game preset');
  PERFORM pg_temp.ok(game->>'address'='12 Synthetic Road, Example City' AND NOT (game ? 'opponent'),'a game''s preset: the address, not the opponent');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);

-- Anyone who can read the session reads the two.
SET LOCAL ROLE anon;
DO $$
DECLARE game uuid; detail jsonb; listing jsonb;
BEGIN
  SELECT id INTO STRICT game FROM pg_temp.address_state WHERE label='game';
  detail := public.session_detail(game);
  PERFORM pg_temp.ok(detail->'session'->>'opponent'='Synthetic Rovers' AND detail->'session'->>'address'='12 Synthetic Road, Example City',
    'a visitor reads the opponent and the address on the session''s page');
  PERFORM pg_temp.ok(detail->'session'->>'title'='Synthetic game, renamed' AND detail->'session'->'venue'='null'::jsonb,
    'with what the page read before');
  listing := public.list_sessions();
  PERFORM pg_temp.ok(listing->'sessions'->0->>'opponent'='Synthetic Rovers' AND listing->'sessions'->0->>'address'='12 Synthetic Road, Example City',
    'and on the list of sessions');
  PERFORM pg_temp.fails('SELECT * FROM public.list_managed_sessions()','42501');
END $$;
RESET ROLE;

-- The owner's own writes are held by the columns: an address is 1 to 200 characters, or nothing.
DO $$
BEGIN
  PERFORM pg_temp.fails('UPDATE public.games SET address=''''','23514');
  PERFORM pg_temp.fails(format('UPDATE public.games SET address=%L',repeat('x',201)),'23514');
  PERFORM pg_temp.fails('UPDATE public.session_presets SET address='''' WHERE name=''Synthetic address preset''','23514');
END $$;
SELECT set_config('request.jwt.claims','{}',true);
DO $$ BEGIN RAISE NOTICE '0012 opponent and address smoke passed; rolling back.'; END $$;
ROLLBACK;
