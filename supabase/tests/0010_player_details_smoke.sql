-- Owner-run ONLY on an idle disposable project with 0001–0010 installed and
-- every business table empty (at most one bootstrap admin account).
-- Synthetic JWT claims and roles; not real Auth or PostgREST.
-- Run the WHOLE script through ROLLBACK. Never run on a member-data project.
BEGIN ISOLATION LEVEL READ COMMITTED;
SELECT set_config('request.jwt.claims','{}',true);
SELECT set_config('request.jwt.claim.sub','',true);
SELECT set_config('request.jwt.claim.role','',true);

CREATE FUNCTION pg_temp.sid(p_number integer) RETURNS uuid LANGUAGE sql SECURITY INVOKER AS $$
  SELECT ('c0400000-0000-4000-8000-' || lpad(p_number::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.ok(p_passed boolean,p_label text) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  IF p_passed IS DISTINCT FROM true THEN RAISE EXCEPTION 'Player details smoke failed: %',p_label; END IF;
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
      RAISE EXCEPTION 'Player details smoke expected % / % from %, received % / %',
        p_state,p_message,left(p_statement,200),actual_state,actual_message;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'Player details smoke expected error % from %',p_state,left(p_statement,200);
END $$;
CREATE FUNCTION pg_temp.as_user(p_number integer,p_roles jsonb DEFAULT '[]') RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.sid(p_number),
    'role','authenticated','app_metadata',jsonb_build_object('roles',p_roles))::text,true);
END $$;
-- A picture as the app sends one: a JPEG as a data address. The letter makes two pictures differ;
-- the length is that of the whole address.
CREATE FUNCTION pg_temp.picture(p_letter text DEFAULT 'A',p_length integer DEFAULT 400) RETURNS text
LANGUAGE sql SECURITY INVOKER AS $$
  SELECT 'data:image/jpeg;base64,' || repeat(p_letter,p_length - 23)
$$;
-- The league's small photo of a player, as the site publishes it.
CREATE FUNCTION pg_temp.photo(p_player integer,p_extension text) RETURNS text LANGUAGE sql SECURITY INVOKER AS $$
  SELECT 'https://nccsf.org/en/img/player/photo/' || (p_player / 100) || '/thumb-' || p_player || '.' || p_extension
$$;
CREATE FUNCTION pg_temp.details(p_team uuid,p_capacity integer) RETURNS jsonb LANGUAGE sql SECURITY INVOKER AS $$
  SELECT jsonb_build_object('team_id',p_team,'venue_id',NULL,'title','Synthetic pickup',
    'field_label',NULL,'timezone','UTC','gather_time',NULL,
    'start_time',to_char(date_trunc('day',statement_timestamp() AT TIME ZONE 'UTC')
      + make_interval(days => 35, hours => 4),'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'end_time',NULL,'capacity',p_capacity,'registration_opens_at',NULL,
    'registration_closes_at',NULL,'kit_color',NULL,'notes',NULL,'game_type','pickup')
$$;
-- How many rows an update changed, for a caller whom row-level security lets see none.
CREATE FUNCTION pg_temp.touched(p_statement text) RETURNS bigint LANGUAGE plpgsql SECURITY INVOKER AS $$
DECLARE found_rows bigint;
BEGIN
  EXECUTE p_statement;
  GET DIAGNOSTICS found_rows = ROW_COUNT;
  RETURN found_rows;
END $$;
CREATE TEMP TABLE details_state(label text PRIMARY KEY,id uuid) ON COMMIT DROP;

DO $$
DECLARE relation_name text; found_rows bigint;
BEGIN
  PERFORM pg_temp.ok(current_user = pg_catalog.pg_get_userbyid(
    (SELECT relowner FROM pg_catalog.pg_class WHERE oid='public.players'::regclass)),'table owner session');
  PERFORM pg_temp.ok((SELECT count(*) FROM auth.users) IN (0,1),'zero or one scratch Auth account');
  FOREACH relation_name IN ARRAY ARRAY['players','venues','clubs','teams','competitions','games',
    'role_grants','competition_registrations','game_registrations','fee_schedules','billing_periods',
    'charges','payments','period_player_summaries','period_account_summaries','session_presets'] LOOP
    EXECUTE format('SELECT count(*) FROM public.%I',relation_name) INTO found_rows;
    PERFORM pg_temp.ok(found_rows=0,'empty scratch ' || relation_name);
  END LOOP;
  -- 0010: four columns that may be empty, each with its rule, and one helper nobody may call.
  PERFORM pg_temp.ok((SELECT count(*)=4 AND bool_and(data_type='text' AND is_nullable='YES' AND column_default IS NULL)
      FROM information_schema.columns WHERE table_schema='public' AND table_name='players'
       AND column_name IN ('avatar','chinese_name','wechat_id','phone')),'the four columns, text, empty unless filled in');
  PERFORM pg_temp.ok((SELECT count(*) FROM pg_catalog.pg_constraint WHERE conrelid='public.players'::regclass AND contype='c'
      AND conname IN ('players_avatar_format','players_chinese_name_format','players_wechat_id_format','players_phone_format'))=4,
    'each column has its rule');
  PERFORM pg_temp.ok((SELECT prosecdef AND provolatile='i' FROM pg_catalog.pg_proc
      WHERE oid='public.list_player_photo(text,text)'::regprocedure),'the helper is installed');
  PERFORM pg_temp.ok(NOT has_function_privilege('anon','public.list_player_photo(text,text)','EXECUTE')
    AND NOT has_function_privilege('authenticated','public.list_player_photo(text,text)','EXECUTE'),
    'no API role may call the helper');
  PERFORM pg_temp.ok(has_function_privilege('anon','public.session_detail(uuid,text)','EXECUTE')
    AND has_function_privilege('authenticated','public.session_detail(uuid,text)','EXECUTE'),
    'the replaced session_detail keeps its privileges');
  -- The table's privileges are as they were: a signed-in account through row-level security, a visitor not at all.
  PERFORM pg_temp.ok(has_column_privilege('authenticated','public.players','wechat_id','SELECT')
    AND has_column_privilege('authenticated','public.players','avatar','UPDATE')
    AND NOT has_column_privilege('anon','public.players','wechat_id','SELECT')
    AND NOT has_column_privilege('anon','public.players','phone','SELECT')
    AND NOT has_column_privilege('anon','public.players','avatar','SELECT')
    AND NOT has_column_privilege('anon','public.players','avatar','UPDATE'),'the table''s privileges are as they were');
  -- The picture a list may show: a player's own before the league's, and nothing that is neither.
  PERFORM pg_temp.ok(public.list_player_photo(pg_temp.picture(),pg_temp.photo(1122,'jpg'))=pg_temp.picture()
    AND public.list_player_photo(pg_temp.picture('B',12000),NULL)=pg_temp.picture('B',12000),
    'a player''s own picture is shown, before the league''s');
  PERFORM pg_temp.ok(public.list_player_photo(NULL,pg_temp.photo(1122,'jpg'))=pg_temp.photo(1122,'jpg'),
    'with no picture of their own, the league''s photo');
  PERFORM pg_temp.ok(public.list_player_photo(NULL,NULL) IS NULL
    AND public.list_player_photo(NULL,'https://photos.example.invalid/custom.jpg') IS NULL,'with neither, nothing');
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM unnest(ARRAY[
      pg_temp.picture('A',12001),'data:image/png;base64,AAAA','data:image/svg+xml;base64,AAAA',
      'data:image/jpeg;base64,','data:image/jpeg;base64,AA AA','data:image/jpeg;base64,AA' || chr(10) || 'AA',
      'data:image/jpeg;base64,AA===','data:image/jpeg,AAAA','DATA:image/jpeg;base64,AAAA',
      ' data:image/jpeg;base64,AAAA','data:text/html;base64,AAAA','javascript:alert(1)',
      'https://photos.example.invalid/custom.jpg','']) other(value)
    WHERE public.list_player_photo(other.value,NULL) IS NOT NULL
       OR public.list_player_photo(other.value,pg_temp.photo(7,'png')) IS DISTINCT FROM pg_temp.photo(7,'png')),
    'what is not a small JPEG is never shown, and the league''s photo is shown in its place');
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon, authenticated',
    (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid=pg_my_temp_schema()));
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.sid(integer),pg_temp.ok(boolean,text),pg_temp.fails(text,text,text),
  pg_temp.as_user(integer,jsonb),pg_temp.picture(text,integer),pg_temp.photo(integer,text),
  pg_temp.details(uuid,integer),pg_temp.touched(text) TO anon,authenticated;
GRANT SELECT ON pg_temp.details_state TO anon,authenticated;
GRANT INSERT,UPDATE ON pg_temp.details_state TO authenticated;

-- Accounts: 101 admin, 102 a member with an identity of their own, 103 a guardian with a child,
-- 104 another member. Player 620 is a guest with no account.
INSERT INTO auth.users(id,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
SELECT pg_temp.sid(account_number),'details-' || account_number || '@example.invalid','{}','{}',now(),now()
  FROM unnest(ARRAY[101,102,103,104]) account_number;
UPDATE public.profiles SET roles=ARRAY['admin'] WHERE id=pg_temp.sid(101);
INSERT INTO public.clubs(id,name,is_us) VALUES(pg_temp.sid(201),'Synthetic CalBlue',true);
INSERT INTO public.teams(id,club_id,name) VALUES(pg_temp.sid(301),pg_temp.sid(201),'Team A');
INSERT INTO public.players(id,account_id,display_name,verification_status)
  VALUES(pg_temp.sid(602),pg_temp.sid(102),'Member B','verified');
INSERT INTO public.players(id,guardian_account_id,display_name,date_of_birth)
  VALUES(pg_temp.sid(603),pg_temp.sid(103),'Child C',current_date - 3000);
INSERT INTO public.players(id,display_name) VALUES(pg_temp.sid(620),'Guest G');

-- A member fills in their own picture, Chinese name and contact, through the table.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(102);
DO $$
DECLARE column_name text; bad text;
BEGIN
  UPDATE public.players SET avatar=pg_temp.picture(), chinese_name='示例', wechat_id='member_b', phone='+1 (650) 555-0100'
   WHERE id=pg_temp.sid(602);
  PERFORM pg_temp.ok((SELECT avatar=pg_temp.picture() AND chinese_name='示例' AND wechat_id='member_b'
      AND phone='+1 (650) 555-0100' FROM public.players WHERE id=pg_temp.sid(602)),
    'a member fills in their picture, Chinese name and contact');
  -- A picture as long as the rule allows, and no longer.
  UPDATE public.players SET avatar=pg_temp.picture('B',12000) WHERE id=pg_temp.sid(602);
  PERFORM pg_temp.fails(format('UPDATE public.players SET avatar=%L WHERE id=%L',
    pg_temp.picture('B',12001),pg_temp.sid(602)),'23514');
  -- Only a JPEG as a data address is a picture.
  FOREACH bad IN ARRAY ARRAY['data:image/png;base64,AAAA','data:image/svg+xml;base64,AAAA','data:image/jpeg;base64,',
    'data:image/jpeg;base64,AA AA','data:image/jpeg;base64,AA===','data:image/jpeg,AAAA','DATA:image/jpeg;base64,AAAA',
    ' data:image/jpeg;base64,AAAA','data:text/html;base64,AAAA','javascript:alert(1)',
    'https://photos.example.invalid/custom.jpg',''] LOOP
    PERFORM pg_temp.fails(format('UPDATE public.players SET avatar=%L WHERE id=%L',bad,pg_temp.sid(602)),'23514');
  END LOOP;
  PERFORM pg_temp.fails(format('UPDATE public.players SET avatar=%L WHERE id=%L',
    'data:image/jpeg;base64,AA' || chr(10) || 'AA',pg_temp.sid(602)),'23514');
  -- A Chinese name and a WeChat ID: 1 to 40 characters, trimmed, on one line.
  FOREACH column_name IN ARRAY ARRAY['chinese_name','wechat_id'] LOOP
    FOREACH bad IN ARRAY ARRAY['',' ',' padded','padded ',repeat('名',41),'two' || chr(10) || 'lines','tab' || chr(9) || 'bed'] LOOP
      PERFORM pg_temp.fails(format('UPDATE public.players SET %I=%L WHERE id=%L',column_name,bad,pg_temp.sid(602)),'23514');
    END LOOP;
    EXECUTE format('UPDATE public.players SET %I=%L WHERE id=%L',column_name,repeat('名',40),pg_temp.sid(602));
    EXECUTE format('UPDATE public.players SET %I=%L WHERE id=%L',column_name,'a',pg_temp.sid(602));
  END LOOP;
  -- A phone number: 5 to 40 digits, spaces and + ( ) . -
  FOREACH bad IN ARRAY ARRAY['','1234','call me','650-555-0100 ext','６５０５５５０１００',repeat('1',41),
    '555' || chr(10) || '0100','<650>5550100'] LOOP
    PERFORM pg_temp.fails(format('UPDATE public.players SET phone=%L WHERE id=%L',bad,pg_temp.sid(602)),'23514');
  END LOOP;
  UPDATE public.players SET phone='12345' WHERE id=pg_temp.sid(602);
  UPDATE public.players SET phone=repeat('1',40) WHERE id=pg_temp.sid(602);
  UPDATE public.players SET phone='650.555.0100' WHERE id=pg_temp.sid(602);
  -- A refused change changes nothing, also beside one that would have been accepted.
  PERFORM pg_temp.fails(format('UPDATE public.players SET jersey_size=%L, phone=%L WHERE id=%L',
    'M','call me',pg_temp.sid(602)),'23514');
  PERFORM pg_temp.ok((SELECT avatar=pg_temp.picture('B',12000) AND chinese_name='a' AND wechat_id='a'
      AND phone='650.555.0100' AND jersey_size IS NULL FROM public.players WHERE id=pg_temp.sid(602)),
    'a refused change changes nothing');
  -- Each can be taken away again.
  UPDATE public.players SET avatar=NULL, chinese_name=NULL, wechat_id=NULL, phone=NULL WHERE id=pg_temp.sid(602);
  PERFORM pg_temp.ok((SELECT avatar IS NULL AND chinese_name IS NULL AND wechat_id IS NULL AND phone IS NULL
      FROM public.players WHERE id=pg_temp.sid(602)),'each can be taken away again');
  UPDATE public.players SET avatar=pg_temp.picture(), chinese_name='示例', wechat_id='member_b', phone='+1 (650) 555-0100'
   WHERE id=pg_temp.sid(602);
  -- None of this touches what only an admin decides.
  PERFORM pg_temp.ok((SELECT verification_status='verified' AND decided_by IS NULL FROM public.players
      WHERE id=pg_temp.sid(602)),'a verified identity stays verified');
  PERFORM pg_temp.fails(format('UPDATE public.players SET chinese_name=%L, verification_note=%L WHERE id=%L',
    '示例','Synthetic note',pg_temp.sid(602)),'42501','player_verification_forbidden');
END $$;

-- A guardian fills them in for a child; a member can create an identity with them.
SELECT pg_temp.as_user(103);
DO $$
BEGIN
  UPDATE public.players SET avatar=pg_temp.picture('C'), chinese_name='小明' WHERE id=pg_temp.sid(603);
  PERFORM pg_temp.ok((SELECT avatar=pg_temp.picture('C') AND chinese_name='小明' AND wechat_id IS NULL AND phone IS NULL
      FROM public.players WHERE id=pg_temp.sid(603)),'a guardian fills in a child''s picture and Chinese name');
  PERFORM pg_temp.ok(pg_temp.touched(format('UPDATE public.players SET chinese_name=%L, avatar=NULL WHERE id=%L',
    '别人',pg_temp.sid(602)))=0,'a guardian cannot change another account''s identity');
END $$;
SELECT pg_temp.as_user(104);
DO $$
BEGIN
  -- A new identity is held to the same rules.
  PERFORM pg_temp.fails(format('INSERT INTO public.players(account_id,display_name,avatar) VALUES(%L,%L,%L)',
    pg_temp.sid(104),'Member D','data:image/png;base64,AAAA'),'23514');
  PERFORM pg_temp.fails(format('INSERT INTO public.players(account_id,display_name,phone) VALUES(%L,%L,%L)',
    pg_temp.sid(104),'Member D','call me'),'23514');
  INSERT INTO public.players(id,account_id,display_name,chinese_name,wechat_id,phone)
    VALUES(pg_temp.sid(604),pg_temp.sid(104),'Member D','丁','member_d','650 555 0104');
  -- Another member reaches neither the member's identity nor the child's: not to change, not to read.
  PERFORM pg_temp.ok(pg_temp.touched(format('UPDATE public.players SET avatar=NULL, wechat_id=NULL WHERE id IN (%L,%L)',
    pg_temp.sid(602),pg_temp.sid(603)))=0,'another member changes nobody''s details');
  PERFORM pg_temp.ok((SELECT count(*) FROM public.players WHERE id IN (pg_temp.sid(602),pg_temp.sid(603)))=0
    AND (SELECT count(*) FROM public.players WHERE wechat_id='member_b' OR phone LIKE '%0100')=0
    AND (SELECT count(*) FROM public.players)=1,'another member reads nobody else''s contact');
END $$;
RESET ROLE;

-- A visitor has no access to the table at all.
SELECT set_config('request.jwt.claims','{}',true);
SET LOCAL ROLE anon;
DO $$
BEGIN
  PERFORM pg_temp.fails('SELECT wechat_id, phone FROM public.players','42501');
  PERFORM pg_temp.fails('SELECT avatar, chinese_name FROM public.players','42501');
  PERFORM pg_temp.fails('UPDATE public.players SET avatar=NULL','42501');
  PERFORM pg_temp.fails(format('SELECT public.list_player_photo(%L,NULL)',pg_temp.picture()),'42501');
END $$;
RESET ROLE;

-- An admin reads a member's contact, as an admin reads any player.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(101,'["admin"]');
DO $$
BEGIN
  PERFORM pg_temp.ok((SELECT wechat_id='member_b' AND phone='+1 (650) 555-0100' FROM public.players
      WHERE id=pg_temp.sid(602)),'an admin reads a member''s contact');
  PERFORM pg_temp.fails(format('SELECT public.list_player_photo(%L,NULL)',pg_temp.picture()),'42501');
END $$;

-- A session's list: every name carries the picture a list may show and the Chinese name,
-- and nothing of anyone's contact.
DO $$
DECLARE row_data record;
BEGIN
  SELECT * INTO STRICT row_data FROM public.save_pickup_game(NULL,NULL,pg_temp.details(pg_temp.sid(301),2));
  SELECT * INTO STRICT row_data FROM public.transition_pickup_game(row_data.id,row_data.updated_at,'publish');
  INSERT INTO pg_temp.details_state VALUES('s1',row_data.id);
END $$;
SELECT pg_temp.as_user(102);
DO $$ BEGIN
  -- Linked to a league player as well: the member's own picture comes first.
  PERFORM public.link_league_player('nccsf:1122','jpg');
  PERFORM public.sign_up_for_session((SELECT state.id FROM pg_temp.details_state state WHERE state.label='s1'),pg_temp.sid(602));
END $$;
SELECT pg_temp.as_user(104);
DO $$ BEGIN
  PERFORM public.link_league_player('nccsf:20001','png');
  PERFORM public.sign_up_for_session((SELECT state.id FROM pg_temp.details_state state WHERE state.label='s1'),pg_temp.sid(604));
END $$;
SELECT pg_temp.as_user(103);
DO $$
DECLARE result jsonb;
BEGIN
  result := public.sign_up_for_session((SELECT state.id FROM pg_temp.details_state state WHERE state.label='s1'),pg_temp.sid(603));
  PERFORM pg_temp.ok(result->>'status'='waitlisted','the third sign-up waits');
END $$;
RESET ROLE;

-- Signed out: the list anyone can read.
SELECT set_config('request.jwt.claims','{}',true);
SET LOCAL ROLE anon;
DO $$
DECLARE detail jsonb;
BEGIN
  detail := public.session_detail((SELECT state.id FROM pg_temp.details_state state WHERE state.label='s1'));
  PERFORM pg_temp.ok(jsonb_array_length(detail->'attendees')=2 AND jsonb_array_length(detail->'waitlist')=1
    AND detail->'roster'='null'::jsonb,'two on the list, one waiting, no roster for a visitor');
  PERFORM pg_temp.ok(detail->'attendees'->0=jsonb_build_object('display_name','Member B','jersey_number',NULL,
      'participation','player','team_id',NULL,'photo_url',pg_temp.picture(),'chinese_name','示例'),
    'the list: a member''s own picture before the league''s photo, and the Chinese name');
  PERFORM pg_temp.ok(detail->'attendees'->1=jsonb_build_object('display_name','Member D','jersey_number',NULL,
      'participation','player','team_id',NULL,'photo_url',pg_temp.photo(20001,'png'),'chinese_name','丁'),
    'the list: the league''s photo for a member with no picture of their own');
  PERFORM pg_temp.ok(detail->'waitlist'->0=jsonb_build_object('display_name','Child C',
      'photo_url',pg_temp.picture('C'),'chinese_name','小明'),'the waitlist carries both too');
  PERFORM pg_temp.ok(detail::text !~ '(wechat|member_b|member_d|555-0100|555 0104)','the list carries nobody''s contact');
END $$;
RESET ROLE;

SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(101,'["admin"]');
DO $$
DECLARE s1 uuid; detail jsonb;
BEGIN
  SELECT state.id INTO STRICT s1 FROM pg_temp.details_state state WHERE state.label='s1';
  -- A guest with neither a picture nor a Chinese name is on the list with nothing for both.
  PERFORM public.add_session_player(s1,pg_temp.sid(620),NULL,false);
  detail := public.session_detail(s1);
  -- The check-in roster is as it was: the league's photo of the two linked players, and no
  -- picture or Chinese name a second time.
  PERFORM pg_temp.ok(jsonb_array_length(detail->'roster')=4
    AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(detail->'roster') entry
                    WHERE NOT entry ? 'photo_url' OR entry ? 'chinese_name' OR entry->>'photo_url' LIKE 'data:%')
    AND (SELECT count(*)=2 FROM jsonb_array_elements(detail->'roster') entry
          WHERE entry->>'photo_url' IN (pg_temp.photo(1122,'jpg'),pg_temp.photo(20001,'png'))),
    'the check-in roster is as it was');
  PERFORM pg_temp.ok(jsonb_array_length(detail->'attendees')=3
    AND detail->'attendees'->0->>'photo_url'=pg_temp.picture(),'the list beside it still shows the member''s own picture');
  PERFORM pg_temp.ok((SELECT entry->'photo_url'='null'::jsonb AND entry->'chinese_name'='null'::jsonb
      FROM jsonb_array_elements(detail->'attendees') entry WHERE entry->>'display_name'='Guest G'),
    'a guest with neither has nothing for both');
  PERFORM pg_temp.ok(detail::text !~ '(wechat|member_b|member_d|555-0100|555 0104)','an admin''s answer carries nobody''s contact either');
END $$;

-- The link to the league is as it was: it answers with the league's photo, and removing it leaves
-- the member's own picture in place.
SELECT pg_temp.as_user(102);
DO $$
DECLARE s1 uuid; detail jsonb; links jsonb;
BEGIN
  SELECT state.id INTO STRICT s1 FROM pg_temp.details_state state WHERE state.label='s1';
  links := public.league_links();
  PERFORM pg_temp.ok(links->'mine'=jsonb_build_object('player_id',pg_temp.sid(602),'league_ref','nccsf:1122',
    'photo_url',pg_temp.photo(1122,'jpg')),'the league link answers with the league''s photo');
  -- Without a picture of their own, the league's photo shows again.
  UPDATE public.players SET avatar=NULL WHERE id=pg_temp.sid(602);
  detail := public.session_detail(s1);
  PERFORM pg_temp.ok(detail->'attendees'->0->>'photo_url'=pg_temp.photo(1122,'jpg')
    AND detail->'attendees'->0->>'chinese_name'='示例','with the picture taken away, the league''s photo shows again');
  UPDATE public.players SET avatar=pg_temp.picture('D') WHERE id=pg_temp.sid(602);
  PERFORM public.unlink_league_player();
  detail := public.session_detail(s1);
  PERFORM pg_temp.ok(detail->'attendees'->0->>'photo_url'=pg_temp.picture('D')
    AND (SELECT avatar=pg_temp.picture('D') AND photo_url IS NULL AND league_ref IS NULL FROM public.players
          WHERE id=pg_temp.sid(602)),'removing the league link leaves the member''s own picture');
  -- A member's own write still cannot set the league's photo.
  PERFORM pg_temp.fails(format('UPDATE public.players SET photo_url=%L WHERE id=%L',
    pg_temp.picture(),pg_temp.sid(602)),'42501','player_league_link_forbidden');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
DO $$ BEGIN RAISE NOTICE '0010 player details smoke passed; rolling back.'; END $$;
ROLLBACK;
