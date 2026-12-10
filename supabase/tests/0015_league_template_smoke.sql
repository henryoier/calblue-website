-- Owner-run ONLY on an idle disposable project with 0001–0015 installed and
-- every business table empty (at most one bootstrap admin account).
-- Synthetic JWT claims and roles; not real Auth or PostgREST.
-- Run the WHOLE script through ROLLBACK. Never run on a member-data project.
BEGIN ISOLATION LEVEL READ COMMITTED;
SELECT set_config('request.jwt.claims','{}',true);
SELECT set_config('request.jwt.claim.sub','',true);
SELECT set_config('request.jwt.claim.role','',true);

CREATE FUNCTION pg_temp.sid(p_number integer) RETURNS uuid LANGUAGE sql SECURITY INVOKER AS $$
  SELECT ('c0450000-0000-4000-8000-' || lpad(p_number::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.ok(p_passed boolean,p_label text) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  IF p_passed IS DISTINCT FROM true THEN RAISE EXCEPTION 'League template smoke failed: %',p_label; END IF;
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
      RAISE EXCEPTION 'League template smoke expected % / % from %, received % / %',
        p_state,p_message,p_statement,actual_state,actual_message;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'League template smoke expected error % from %',p_state,p_statement;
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
-- One identity's league record and photo, read as this script's owner: "ref|photo", with "-" for none.
CREATE FUNCTION pg_temp.record(p_player integer) RETURNS text LANGUAGE sql SECURITY DEFINER AS $$
  SELECT coalesce(pl.league_ref,'-') || '|' || coalesce(pl.photo_url,'-') FROM public.players pl WHERE pl.id=pg_temp.sid(p_player)
$$;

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
  -- The rule "one identity for each league player" is gone: its index. What a record may look like is not.
  PERFORM pg_temp.ok(to_regclass('public.players_league_ref') IS NULL,'0015 installed: the unique index is gone');
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_attribute a
      ON a.attrelid=i.indrelid AND a.attnum=ANY(i.indkey)
    WHERE i.indrelid='public.players'::regclass AND i.indisunique AND a.attname='league_ref'),
    'no other unique index holds the column');
  PERFORM pg_temp.ok(EXISTS(SELECT 1 FROM pg_catalog.pg_constraint c
    WHERE c.conname='players_league_ref_format' AND c.conrelid='public.players'::regclass),'the format of a league record is still checked');
  PERFORM pg_temp.ok(EXISTS(SELECT 1 FROM pg_catalog.pg_trigger t
    WHERE t.tgname='players_league_link_guard' AND t.tgrelid='public.players'::regclass AND NOT t.tgisinternal),
    'a client''s own write is still guarded');
  -- Who may call what is as it was.
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM unnest(ARRAY[
      'public.link_league_player(text,text)','public.unlink_league_player(uuid)','public.league_links()']) AS callable(signature)
    WHERE has_function_privilege('anon',callable.signature,'EXECUTE')
       OR has_function_privilege('public',callable.signature,'EXECUTE')
       OR NOT has_function_privilege('authenticated',callable.signature,'EXECUTE')),'signed-in calls only, as before');
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon, authenticated',
    (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid=pg_my_temp_schema()));
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.sid(integer),pg_temp.ok(boolean,text),pg_temp.fails(text,text,text),
  pg_temp.as_user(integer,jsonb),pg_temp.photo(integer,text),pg_temp.record(integer) TO anon,authenticated;

-- Accounts: 101 admin, 104-106 members with an identity each, 109 an account with no identity yet.
INSERT INTO auth.users(id,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
SELECT pg_temp.sid(account_number),'template-' || account_number || '@example.invalid','{}','{}',now(),now()
  FROM unnest(ARRAY[101,104,105,106,109]) account_number;
UPDATE public.profiles SET roles=ARRAY['admin'] WHERE id=pg_temp.sid(101);
INSERT INTO public.players(id,account_id,display_name) VALUES
  (pg_temp.sid(604),pg_temp.sid(104),'Member A'),(pg_temp.sid(605),pg_temp.sid(105),'Member B'),
  (pg_temp.sid(606),pg_temp.sid(106),'Member C');

-- One member fills their identity in from a league player.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(104);
DO $$
DECLARE result jsonb;
BEGIN
  result := public.link_league_player('nccsf:1122','jpg');
  PERFORM pg_temp.ok(result=jsonb_build_object('player_id',pg_temp.sid(604),'league_ref','nccsf:1122','photo_url',pg_temp.photo(1122,'jpg')),
    'a member takes a league player''s record and photo');
END $$;

-- Another member picks the same league player: it is theirs to use too, and the first keeps theirs.
SELECT pg_temp.as_user(105);
DO $$
DECLARE result jsonb; links jsonb;
BEGIN
  links := public.league_links();
  PERFORM pg_temp.ok(links->'taken'='[]'::jsonb,'no league player is taken, although one has been picked');
  result := public.link_league_player('nccsf:1122','jpg');
  PERFORM pg_temp.ok(result=jsonb_build_object('player_id',pg_temp.sid(605),'league_ref','nccsf:1122','photo_url',pg_temp.photo(1122,'jpg')),
    'a second member takes the same league player');
  PERFORM pg_temp.ok(pg_temp.record(604)='nccsf:1122|' || pg_temp.photo(1122,'jpg')
    AND pg_temp.record(605)='nccsf:1122|' || pg_temp.photo(1122,'jpg'),'both identities carry the record and its photo');
  links := public.league_links();
  PERFORM pg_temp.ok(links->'taken'='[]'::jsonb AND links->'mine'->>'league_ref'='nccsf:1122'
    AND (links->'mine'->>'player_id')::uuid=pg_temp.sid(605) AND links->'links'='null'::jsonb,
    'a member reads their own, nothing taken, and not who else');
  PERFORM pg_temp.ok((SELECT count(*)=1 FROM public.players),'and reads no other member''s identity from the table');
  -- Picking again, the same or another, is as it was.
  PERFORM pg_temp.ok(public.link_league_player('nccsf:1122','jpg')=result,'asked again, the same answer');
  PERFORM public.link_league_player('nccsf:7','png');
  PERFORM pg_temp.ok(pg_temp.record(605)='nccsf:7|' || pg_temp.photo(7,'png')
    AND pg_temp.record(604)='nccsf:1122|' || pg_temp.photo(1122,'jpg'),'picking another changes one''s own alone');
  PERFORM public.link_league_player('nccsf:1122','jpg');
  -- What cannot be a league player is still refused, and the table API still changes neither field.
  PERFORM pg_temp.fails('SELECT public.link_league_player(''swpl:5'',''jpg'')','22023','league_player_invalid');
  PERFORM pg_temp.fails('SELECT public.link_league_player(''nccsf:0'',''jpg'')','22023','league_player_invalid');
  PERFORM pg_temp.fails('SELECT public.link_league_player(''nccsf:1122'',''gif'')','22023','league_player_invalid');
  PERFORM pg_temp.fails(format('UPDATE public.players SET league_ref=%L WHERE id=%L','nccsf:9',pg_temp.sid(605)),
    '42501','player_league_link_forbidden');
  PERFORM pg_temp.fails(format('UPDATE public.players SET photo_url=%L WHERE id=%L',
    'https://photos.example.invalid/me.jpg',pg_temp.sid(605)),'42501','player_league_link_forbidden');
  -- Another member's record is not theirs to remove.
  PERFORM pg_temp.fails(format('SELECT public.unlink_league_player(%L)',pg_temp.sid(604)),
    '42501','player_league_link_forbidden');
END $$;

-- A third member, and then all three hold the same record.
SELECT pg_temp.as_user(106);
DO $$
BEGIN
  PERFORM public.link_league_player('nccsf:1122','jpeg');
  PERFORM pg_temp.ok(pg_temp.record(606)='nccsf:1122|' || pg_temp.photo(1122,'jpeg'),'a third, with the photo''s kind as they sent it');
END $$;

-- An admin still reads who holds what, and no league player is taken for them either.
SELECT pg_temp.as_user(101,'["admin"]');
DO $$
DECLARE links jsonb;
BEGIN
  links := public.league_links();
  PERFORM pg_temp.ok(links->'taken'='[]'::jsonb AND jsonb_array_length(links->'links')=3
    AND (SELECT bool_and(holder->>'league_ref'='nccsf:1122') FROM jsonb_array_elements(links->'links') AS listed(holder))
    AND links->'links'->0->>'display_name'='Member A' AND links->'links'->2->>'display_name'='Member C',
    'an admin reads the three identities made from the one league player');
  -- An admin can still take one identity's record away; the others keep theirs.
  PERFORM pg_temp.ok(public.unlink_league_player(pg_temp.sid(606))=jsonb_build_object('player_id',pg_temp.sid(606),'league_ref',NULL,'photo_url',NULL),
    'an admin removes one');
  PERFORM pg_temp.ok(pg_temp.record(606)='-|-' AND pg_temp.record(604)='nccsf:1122|' || pg_temp.photo(1122,'jpg')
    AND pg_temp.record(605)='nccsf:1122|' || pg_temp.photo(1122,'jpg'),'and the two others keep theirs');
END $$;

-- A member removes their own; the other member's stays.
SELECT pg_temp.as_user(105);
DO $$
BEGIN
  PERFORM public.unlink_league_player();
  PERFORM pg_temp.ok(pg_temp.record(605)='-|-' AND pg_temp.record(604)='nccsf:1122|' || pg_temp.photo(1122,'jpg'),
    'a member removes their own, and nobody else''s');
END $$;

-- An account with no identity has nothing to fill in.
SELECT pg_temp.as_user(109);
DO $$
BEGIN
  PERFORM pg_temp.ok(public.league_links()->'mine'='null'::jsonb AND public.league_links()->'taken'='[]'::jsonb,'no identity: nothing of one''s own');
  PERFORM pg_temp.fails('SELECT public.link_league_player(''nccsf:1122'',''jpg'')','P0001','identity_required');
END $$;
RESET ROLE;

-- Signed out: none of the three calls.
SELECT set_config('request.jwt.claims','{}',true);
SET LOCAL ROLE anon;
DO $$
BEGIN
  PERFORM pg_temp.fails('SELECT public.league_links()','42501');
  PERFORM pg_temp.fails('SELECT public.link_league_player(''nccsf:1122'',''jpg'')','42501');
  PERFORM pg_temp.fails('SELECT public.unlink_league_player()','42501');
END $$;
RESET ROLE;

-- The owner's own writes: a record of the wrong shape is still refused by the column.
DO $$
BEGIN
  PERFORM pg_temp.fails(format('UPDATE public.players SET league_ref=%L WHERE id=%L','league:1',pg_temp.sid(604)),'23514');
  RAISE NOTICE '0015 league template smoke passed; rolling back.';
END $$;
ROLLBACK;
