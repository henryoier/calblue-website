-- Owner-run ONLY on an idle disposable project with 0001–0007 installed and
-- every business table empty (at most one bootstrap admin account).
-- Synthetic JWT claims and roles; not real Auth or PostgREST.
-- Run the WHOLE script through ROLLBACK. Never run on a member-data project.
BEGIN ISOLATION LEVEL READ COMMITTED;
SELECT set_config('request.jwt.claims','{}',true);
SELECT set_config('request.jwt.claim.sub','',true);
SELECT set_config('request.jwt.claim.role','',true);

CREATE FUNCTION pg_temp.sid(p_number integer) RETURNS uuid LANGUAGE sql SECURITY INVOKER AS $$
  SELECT ('c0370000-0000-4000-8000-' || lpad(p_number::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.ok(p_passed boolean,p_label text) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  IF p_passed IS DISTINCT FROM true THEN RAISE EXCEPTION 'League link smoke failed: %',p_label; END IF;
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
      RAISE EXCEPTION 'League link smoke expected % / % from %, received % / %',
        p_state,p_message,p_statement,actual_state,actual_message;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'League link smoke expected error % from %',p_state,p_statement;
END $$;
CREATE FUNCTION pg_temp.as_user(p_number integer,p_roles jsonb DEFAULT '[]') RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.sid(p_number),
    'role','authenticated','app_metadata',jsonb_build_object('roles',p_roles))::text,true);
END $$;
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
CREATE TEMP TABLE league_state(label text PRIMARY KEY,id uuid) ON COMMIT DROP;

DO $$
DECLARE relation_name text; found_rows bigint;
BEGIN
  PERFORM pg_temp.ok(current_user = pg_catalog.pg_get_userbyid(
    (SELECT relowner FROM pg_catalog.pg_class WHERE oid='public.players'::regclass)),'table owner session');
  PERFORM pg_temp.ok((SELECT count(*) FROM auth.users) IN (0,1),'zero or one scratch Auth account');
  FOREACH relation_name IN ARRAY ARRAY['players','venues','clubs','teams','competitions','games',
    'role_grants','competition_registrations','game_registrations','fee_schedules','billing_periods',
    'charges','payments','period_player_summaries','period_account_summaries'] LOOP
    EXECUTE format('SELECT count(*) FROM public.%I',relation_name) INTO found_rows;
    PERFORM pg_temp.ok(found_rows=0,'empty scratch ' || relation_name);
  END LOOP;
  PERFORM pg_temp.ok(to_regprocedure('public.link_league_player(text,text)') IS NOT NULL,'0007 installed');
  -- What each API role may call: three calls for a signed-in account, no helper, and the
  -- released read of a session as before.
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM unnest(ARRAY[
      'public.link_league_player(text,text)','public.unlink_league_player(uuid)',
      'public.league_links()']) AS callable(signature)
    WHERE has_function_privilege('anon',callable.signature,'EXECUTE')
       OR NOT has_function_privilege('authenticated',callable.signature,'EXECUTE')),'signed-in calls only');
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM unnest(ARRAY[
      'public.league_photo_url(text,text)','public.list_photo_url(text)',
      'public.guard_player_league_link()']) AS helper(signature)
    WHERE has_function_privilege('anon',helper.signature,'EXECUTE')
       OR has_function_privilege('authenticated',helper.signature,'EXECUTE')),'helpers stay private');
  PERFORM pg_temp.ok(has_function_privilege('anon','public.session_detail(uuid,text)','EXECUTE')
    AND has_function_privilege('authenticated','public.session_detail(uuid,text)','EXECUTE'),
    'the replaced session_detail keeps its privileges');
  -- The two helpers, asked directly by the owner.
  PERFORM pg_temp.ok(public.league_photo_url('nccsf:1122','jpg')=pg_temp.photo(1122,'jpg')
    AND public.league_photo_url('nccsf:7','png')='https://nccsf.org/en/img/player/photo/0/thumb-7.png'
    AND public.league_photo_url('nccsf:12345','jpeg')='https://nccsf.org/en/img/player/photo/123/thumb-12345.jpeg',
    'the photo address is built from the id: the folder is the id without its last two digits');
  PERFORM pg_temp.ok(public.league_photo_url('nccsf:1122','gif') IS NULL
    AND public.league_photo_url('nccsf:1122',NULL) IS NULL AND public.league_photo_url(NULL,'jpg') IS NULL
    AND public.league_photo_url('swpl:1122','jpg') IS NULL AND public.league_photo_url('nccsf:0','jpg') IS NULL,
    'no photo address for anything else');
  PERFORM pg_temp.ok(public.list_photo_url(pg_temp.photo(1122,'jpg'))=pg_temp.photo(1122,'jpg')
    AND public.list_photo_url(pg_temp.photo(7,'png'))=pg_temp.photo(7,'png'),'a league photo may be shown');
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM unnest(ARRAY[
      'http://nccsf.org/en/img/player/photo/11/thumb-1122.jpg',
      'https://nccsf.org.example.invalid/en/img/player/photo/11/thumb-1122.jpg',
      'https://nccsf.org/en/img/player/photo/11/thumb-1122.jpg?next=x',
      'https://nccsf.org/en/img/player/photo/11/thumb-1122.jpg#x',
      'https://nccsf.org/en/img/player/photo/11/1122_AbCdEf.jpg',
      'https://nccsf.org/en/img/player/photo/11/thumb-0.jpg',
      'https://nccsf.org/en/img/player/photo/11/thumb-1122.gif',
      ' https://nccsf.org/en/img/player/photo/11/thumb-1122.jpg',
      'https://photos.example.invalid/custom.jpg','javascript:alert(1)','']) AS other(url)
    WHERE public.list_photo_url(other.url) IS NOT NULL) AND public.list_photo_url(NULL) IS NULL,
    'nothing else may be shown');
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon, authenticated',
    (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid=pg_my_temp_schema()));
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.sid(integer),pg_temp.ok(boolean,text),pg_temp.fails(text,text,text),
  pg_temp.as_user(integer,jsonb),pg_temp.photo(integer,text),pg_temp.details(uuid,integer) TO anon,authenticated;
GRANT SELECT ON pg_temp.league_state TO anon,authenticated;
GRANT INSERT,UPDATE ON pg_temp.league_state TO authenticated;

-- Accounts: 101 admin, 104 and 105 members, 106 a parent with a child,
-- 109 an account with no identity yet. Player 620 is a guest with no account,
-- whose photo an admin once set by hand.
INSERT INTO auth.users(id,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
SELECT pg_temp.sid(account_number),'league-' || account_number || '@example.invalid','{}','{}',now(),now()
  FROM unnest(ARRAY[101,104,105,106,109]) account_number;
UPDATE public.profiles SET roles=ARRAY['admin'] WHERE id=pg_temp.sid(101);
INSERT INTO public.clubs(id,name,is_us) VALUES(pg_temp.sid(201),'Synthetic CalBlue',true);
INSERT INTO public.teams(id,club_id,name) VALUES(pg_temp.sid(301),pg_temp.sid(201),'Team A');
INSERT INTO public.players(id,account_id,display_name,verification_status) VALUES
  (pg_temp.sid(604),pg_temp.sid(104),'Member A','verified'),
  (pg_temp.sid(605),pg_temp.sid(105),'Member B','pending'),
  (pg_temp.sid(606),pg_temp.sid(106),'Parent P','pending');
INSERT INTO public.players(id,guardian_account_id,display_name,date_of_birth)
  VALUES(pg_temp.sid(616),pg_temp.sid(106),'Child L',current_date - 3000);
INSERT INTO public.players(id,display_name,photo_url)
  VALUES(pg_temp.sid(620),'Guest G','https://photos.example.invalid/custom.jpg');

-- A member links their own identity, and only through the function.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(104);
DO $$
DECLARE result jsonb; links jsonb;
BEGIN
  links := public.league_links();
  PERFORM pg_temp.ok(links->'mine'=jsonb_build_object('player_id',pg_temp.sid(604),'league_ref',NULL,'photo_url',NULL)
    AND links->'taken'='[]'::jsonb AND links->'links'='null'::jsonb,'before linking: nothing is taken');
  result := public.link_league_player('nccsf:1122','jpg');
  PERFORM pg_temp.ok(result=jsonb_build_object('player_id',pg_temp.sid(604),'league_ref','nccsf:1122',
    'photo_url',pg_temp.photo(1122,'jpg')),'linking answers with the link and the photo');
  PERFORM pg_temp.ok((SELECT pl.league_ref='nccsf:1122' AND pl.photo_url=pg_temp.photo(1122,'jpg')
    FROM public.players pl WHERE pl.id=pg_temp.sid(604)),'the link and the photo are stored');
  result := public.link_league_player('nccsf:7','png');
  PERFORM pg_temp.ok(result->>'league_ref'='nccsf:7' AND result->>'photo_url'=pg_temp.photo(7,'png')
    AND (SELECT count(*)=1 FROM public.players pl WHERE pl.league_ref IS NOT NULL),
    'linking again replaces the earlier link');
  result := public.link_league_player('nccsf:1122');
  PERFORM pg_temp.ok(result->'photo_url'='null'::jsonb
    AND (SELECT pl.photo_url IS NULL FROM public.players pl WHERE pl.id=pg_temp.sid(604)),
    'a link without a photo stores none');
  PERFORM public.link_league_player('nccsf:1122','jpeg');
  result := public.link_league_player('nccsf:1122','jpeg');
  PERFORM pg_temp.ok(result->>'photo_url'=pg_temp.photo(1122,'jpeg'),'the same link twice is the same link');
  PERFORM pg_temp.fails('SELECT public.link_league_player(''swpl:5'',''jpg'')','22023','league_player_invalid');
  PERFORM pg_temp.fails('SELECT public.link_league_player(''nccsf:0'',''jpg'')','22023','league_player_invalid');
  PERFORM pg_temp.fails('SELECT public.link_league_player(''nccsf:1122 '',''jpg'')','22023','league_player_invalid');
  PERFORM pg_temp.fails('SELECT public.link_league_player(''nccsf:1234567890'',''jpg'')','22023','league_player_invalid');
  PERFORM pg_temp.fails('SELECT public.link_league_player(''nccsf:1122'',''gif'')','22023','league_player_invalid');
  PERFORM pg_temp.fails('SELECT public.link_league_player(NULL,''jpg'')','22023','league_player_invalid');
  -- The table API: a member's own write changes neither the link nor the photo.
  PERFORM pg_temp.fails(format('UPDATE public.players SET league_ref=%L WHERE id=%L','nccsf:9',pg_temp.sid(604)),
    '42501','player_league_link_forbidden');
  PERFORM pg_temp.fails(format('UPDATE public.players SET league_ref=NULL WHERE id=%L',pg_temp.sid(604)),
    '42501','player_league_link_forbidden');
  PERFORM pg_temp.fails(format('UPDATE public.players SET photo_url=%L WHERE id=%L',
    'https://photos.example.invalid/me.jpg',pg_temp.sid(604)),'42501','player_league_link_forbidden');
  PERFORM pg_temp.fails(format('UPDATE public.players SET photo_url=%L WHERE id=%L',
    pg_temp.photo(7,'png'),pg_temp.sid(604)),'42501','player_league_link_forbidden');
  UPDATE public.players SET jersey_size='M' WHERE id=pg_temp.sid(604);
  PERFORM pg_temp.ok((SELECT pl.jersey_size='M' AND pl.league_ref='nccsf:1122' AND pl.photo_url=pg_temp.photo(1122,'jpeg')
    FROM public.players pl WHERE pl.id=pg_temp.sid(604)),'an ordinary edit of the identity keeps the link');
END $$;

-- First come, first served: a league player somebody is linked to is refused to everyone else.
SELECT pg_temp.as_user(105);
DO $$
DECLARE links jsonb;
BEGIN
  PERFORM pg_temp.fails('SELECT public.link_league_player(''nccsf:1122'',''jpg'')','P0001','league_player_taken');
  links := public.league_links();
  PERFORM pg_temp.ok(links->'taken'='["nccsf:1122"]'::jsonb AND links->'mine'->'league_ref'='null'::jsonb
    AND links->'links'='null'::jsonb,'a member sees which league players are taken, not by whom');
  PERFORM pg_temp.ok((SELECT count(*)=1 FROM public.players),'and reads no other member''s identity from the table');
  PERFORM public.link_league_player('nccsf:20001','png');
  PERFORM pg_temp.fails(format('SELECT public.unlink_league_player(%L)',pg_temp.sid(604)),
    '42501','player_league_link_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.unlink_league_player(%L)',pg_temp.sid(999)),
    '42501','player_league_link_forbidden');
END $$;
RESET ROLE;
DO $$ BEGIN
  PERFORM pg_temp.ok((SELECT pl.league_ref='nccsf:1122' FROM public.players pl WHERE pl.id=pg_temp.sid(604)),
    'another member''s link is untouched');
END $$;

-- An account with no identity has nothing to link, and cannot create one that is already linked.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(109);
DO $$
BEGIN
  PERFORM pg_temp.ok(public.league_links()->'mine'='null'::jsonb,'no identity: no link of one''s own');
  PERFORM pg_temp.fails('SELECT public.link_league_player(''nccsf:30001'',''jpg'')','P0001','identity_required');
  PERFORM pg_temp.fails('SELECT public.unlink_league_player()','P0001','identity_required');
  PERFORM pg_temp.fails(format('INSERT INTO public.players(account_id,display_name,league_ref) VALUES(%L,%L,%L)',
    pg_temp.sid(109),'Member N','nccsf:30001'),'42501','player_league_link_forbidden');
  PERFORM pg_temp.fails(format('INSERT INTO public.players(account_id,display_name,photo_url) VALUES(%L,%L,%L)',
    pg_temp.sid(109),'Member N',pg_temp.photo(30001,'jpg')),'42501','player_league_link_forbidden');
  INSERT INTO public.players(id,account_id,display_name) VALUES(pg_temp.sid(609),pg_temp.sid(109),'Member N');
  PERFORM public.link_league_player('nccsf:30001','jpg');
  PERFORM pg_temp.ok((SELECT pl.league_ref='nccsf:30001' FROM public.players pl WHERE pl.id=pg_temp.sid(609)),
    'a new identity is linked straight after it is created');
END $$;

-- A parent: the link is for the caller's own identity, never a child's.
SELECT pg_temp.as_user(106);
DO $$
DECLARE result jsonb;
BEGIN
  result := public.link_league_player('nccsf:40001','jpg');
  PERFORM pg_temp.ok(result->>'player_id'=pg_temp.sid(606)::text
    AND (SELECT pl.league_ref IS NULL AND pl.photo_url IS NULL FROM public.players pl WHERE pl.id=pg_temp.sid(616)),
    'the parent''s own identity is linked, the child''s is not');
  PERFORM pg_temp.fails(format('SELECT public.unlink_league_player(%L)',pg_temp.sid(616)),
    '42501','player_league_link_forbidden');
  PERFORM pg_temp.fails(format('UPDATE public.players SET league_ref=%L WHERE id=%L','nccsf:40002',pg_temp.sid(616)),
    '42501','player_league_link_forbidden');
  result := public.unlink_league_player(pg_temp.sid(606));
  PERFORM pg_temp.ok(result=jsonb_build_object('player_id',pg_temp.sid(606),'league_ref',NULL,'photo_url',NULL)
    AND (SELECT pl.league_ref IS NULL AND pl.photo_url IS NULL FROM public.players pl WHERE pl.id=pg_temp.sid(606)),
    'a member removes their own link, and the league photo goes with it');
  PERFORM public.unlink_league_player();
  PERFORM public.link_league_player('nccsf:40001','jpg');
END $$;
RESET ROLE;

-- Signed out: none of the three calls.
SELECT set_config('request.jwt.claims','{}',true);
SET LOCAL ROLE anon;
DO $$
BEGIN
  PERFORM pg_temp.fails('SELECT public.league_links()','42501');
  PERFORM pg_temp.fails('SELECT public.link_league_player(''nccsf:1'',''jpg'')','42501');
  PERFORM pg_temp.fails('SELECT public.unlink_league_player()','42501');
END $$;
RESET ROLE;

-- The owner's own writes are held by the table's two rules: one identity per league player, and the format.
DO $$
BEGIN
  PERFORM pg_temp.fails(format('UPDATE public.players SET league_ref=%L WHERE id=%L','nccsf:1122',pg_temp.sid(616)),'23505');
  PERFORM pg_temp.fails(format('UPDATE public.players SET league_ref=%L WHERE id=%L','league:1',pg_temp.sid(616)),'23514');
  PERFORM pg_temp.fails(format('UPDATE public.players SET league_ref=%L WHERE id=%L','nccsf:01',pg_temp.sid(616)),'23514');
END $$;

-- A session's list: every name carries the photo a list may show, and nothing else of the column.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(101,'["admin"]');
DO $$
DECLARE row_data record;
BEGIN
  SELECT * INTO STRICT row_data FROM public.save_pickup_game(NULL,NULL,pg_temp.details(pg_temp.sid(301),2));
  SELECT * INTO STRICT row_data FROM public.transition_pickup_game(row_data.id,row_data.updated_at,'publish');
  INSERT INTO pg_temp.league_state VALUES('s1',row_data.id);
END $$;
SELECT pg_temp.as_user(104);
DO $$ BEGIN
  PERFORM public.sign_up_for_session((SELECT state.id FROM pg_temp.league_state state WHERE state.label='s1'),pg_temp.sid(604));
END $$;
SELECT pg_temp.as_user(105);
DO $$ BEGIN
  PERFORM public.sign_up_for_session((SELECT state.id FROM pg_temp.league_state state WHERE state.label='s1'),pg_temp.sid(605));
END $$;
SELECT pg_temp.as_user(106);
DO $$
DECLARE result jsonb;
BEGIN
  result := public.sign_up_for_session((SELECT state.id FROM pg_temp.league_state state WHERE state.label='s1'),pg_temp.sid(606));
  PERFORM pg_temp.ok(result->>'status'='waitlisted','the third sign-up waits');
END $$;
SELECT pg_temp.as_user(101,'["admin"]');
DO $$
DECLARE s1 uuid; detail jsonb; links jsonb; result jsonb;
BEGIN
  SELECT state.id INTO STRICT s1 FROM pg_temp.league_state state WHERE state.label='s1';
  -- A guest whose photo is not one of the league's: on the list, without a photo.
  PERFORM public.add_session_player(s1,pg_temp.sid(620),NULL,false);
  detail := public.session_detail(s1);
  PERFORM pg_temp.ok(jsonb_array_length(detail->'attendees')=3 AND jsonb_array_length(detail->'waitlist')=1
    AND jsonb_array_length(detail->'roster')=4,'three on the list, one waiting, four on the roster');
  PERFORM pg_temp.ok(detail->'attendees'->0=jsonb_build_object('display_name','Member A','jersey_number',NULL,
      'participation','player','team_id',NULL,'photo_url',pg_temp.photo(1122,'jpeg'))
    AND detail->'attendees'->1->>'photo_url'=pg_temp.photo(20001,'png')
    AND detail->'attendees'->2->>'display_name'='Guest G' AND detail->'attendees'->2->'photo_url'='null'::jsonb,
    'the list: a league photo is shown, any other photo is not');
  PERFORM pg_temp.ok(detail->'waitlist'->0=jsonb_build_object('display_name','Parent P','photo_url',pg_temp.photo(40001,'jpg')),
    'the waitlist carries the photo too');
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM jsonb_array_elements(detail->'roster') entry WHERE NOT entry ? 'photo_url')
    AND (SELECT count(*)=3 FROM jsonb_array_elements(detail->'roster') entry WHERE entry->>'photo_url' IS NOT NULL),
    'the roster carries the photo too');
  -- An admin sees who holds each link and can remove one. A photo an admin set by hand stays.
  links := public.league_links();
  PERFORM pg_temp.ok(links->'mine'='null'::jsonb
    AND links->'taken'='["nccsf:1122","nccsf:20001","nccsf:30001","nccsf:40001"]'::jsonb
    AND jsonb_array_length(links->'links')=4
    AND links->'links'->0=jsonb_build_object('player_id',pg_temp.sid(604),'display_name','Member A','league_ref','nccsf:1122'),
    'an admin sees who holds each link');
  UPDATE public.players SET photo_url='https://photos.example.invalid/by-hand.jpg' WHERE id=pg_temp.sid(605);
  result := public.unlink_league_player(pg_temp.sid(605));
  PERFORM pg_temp.ok(result->>'player_id'=pg_temp.sid(605)::text
    AND (SELECT pl.league_ref IS NULL AND pl.photo_url='https://photos.example.invalid/by-hand.jpg'
           FROM public.players pl WHERE pl.id=pg_temp.sid(605)),
    'an admin removes a link; a photo that is not the league''s stays in the column');
  PERFORM pg_temp.ok(public.session_detail(s1)->'attendees'->1->'photo_url'='null'::jsonb,
    'and that photo is still not shown on a list');
  PERFORM pg_temp.fails(format('SELECT public.unlink_league_player(%L)',pg_temp.sid(999)),'P0001','identity_required');
END $$;
-- The league player that was freed can be taken by someone else.
SELECT pg_temp.as_user(109);
DO $$
BEGIN
  PERFORM public.link_league_player('nccsf:20001','png');
  PERFORM pg_temp.ok(public.league_links()->'taken'='["nccsf:1122","nccsf:20001","nccsf:40001"]'::jsonb,
    'a freed league player can be linked again, and the earlier link of that identity is gone');
END $$;
RESET ROLE;
-- Signed out: the list is open, with its photos; the roster is not.
SELECT set_config('request.jwt.claims','{}',true);
SET LOCAL ROLE anon;
DO $$
DECLARE detail jsonb;
BEGIN
  detail := public.session_detail((SELECT state.id FROM pg_temp.league_state state WHERE state.label='s1'));
  PERFORM pg_temp.ok(detail->'attendees'->0->>'photo_url'=pg_temp.photo(1122,'jpeg')
    AND detail->'waitlist'->0->>'photo_url'=pg_temp.photo(40001,'jpg') AND detail->'roster'='null'::jsonb,
    'signed out: the list and its photos, no roster');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
DO $$ BEGIN RAISE NOTICE '0007 league link smoke passed; rolling back.'; END $$;
ROLLBACK;
