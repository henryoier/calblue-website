-- Owner-run ONLY on an idle disposable project with 0001–0023 installed and
-- every business table empty (at most one bootstrap admin account). The
-- gallery's two tables hold the albums of before, as 0019 lists them; no
-- bucket, no key, no importer's token, no address and no trigger token are set.
-- Synthetic JWT claims and roles; not real Auth or PostgREST. The bucket, its
-- key, the two tokens and the address are invented. The address is on the
-- database's own machine, at a port where nothing listens: the requests this
-- script makes are refused there, and none leaves the machine.
-- Run the WHOLE script through ROLLBACK. Never run on a member-data project.
BEGIN ISOLATION LEVEL READ COMMITTED;
SELECT set_config('request.jwt.claims','{}',true);
SELECT set_config('request.jwt.claim.sub','',true);
SELECT set_config('request.jwt.claim.role','',true);

CREATE FUNCTION pg_temp.sid(p_number integer) RETURNS uuid LANGUAGE sql SECURITY INVOKER AS $$
  SELECT ('c04d0000-0000-4000-8000-' || lpad(p_number::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.ok(p_passed boolean,p_label text) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  IF p_passed IS DISTINCT FROM true THEN RAISE EXCEPTION 'Import trigger smoke failed: %',p_label; END IF;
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
      RAISE EXCEPTION 'Import trigger smoke expected % / % from %, received % / %',
        p_state,p_message,p_statement,actual_state,actual_message;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'Import trigger smoke expected error % from %',p_state,p_statement;
END $$;
CREATE FUNCTION pg_temp.as_user(p_number integer,p_roles jsonb DEFAULT '[]') RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.sid(p_number),
    'role','authenticated','app_metadata',jsonb_build_object('roles',p_roles))::text,true);
END $$;
-- The invented token that starts the importer. It is in no other place.
CREATE FUNCTION pg_temp.token() RETURNS text LANGUAGE sql IMMUTABLE SECURITY INVOKER AS $$
  SELECT 'invented-trigger-token-for-tests-only-0001'::text
$$;
-- One of the albums of before, by its place in the order of their folders' names.
CREATE FUNCTION pg_temp.album(p_place integer) RETURNS uuid LANGUAGE sql SECURITY DEFINER AS $$
  SELECT a.id FROM public.gallery_albums a WHERE a.legacy ORDER BY a.slug OFFSET p_place-1 LIMIT 1
$$;
-- What the database wrote down about starting the importer, in a few words.
CREATE FUNCTION pg_temp.asked() RETURNS text LANGUAGE sql SECURITY DEFINER AS $$
  SELECT coalesce((SELECT CASE WHEN t.asked_at IS NULL AND t.answered IS NULL THEN 'never asked'
                               WHEN t.asked_at IS NULL OR t.answered IS NULL THEN 'half written'
                               ELSE 'asked, answered ' || t.answered END
                     FROM public.gallery_import_trigger t),'no address')
$$;
-- As if the database had never asked.
CREATE FUNCTION pg_temp.forget() RETURNS void LANGUAGE sql SECURITY DEFINER AS $$
  UPDATE public.gallery_import_trigger SET asked_at=NULL,answered=NULL
$$;
-- The draft this script makes.
CREATE FUNCTION pg_temp.draft() RETURNS uuid LANGUAGE sql SECURITY DEFINER AS $$
  SELECT a.id FROM public.gallery_albums a WHERE a.slug='2026-12-05-invented-trigger-album'
$$;
-- How many imports wait.
CREATE FUNCTION pg_temp.waiting() RETURNS bigint LANGUAGE sql SECURITY DEFINER AS $$
  SELECT count(*) FROM public.gallery_imports i WHERE i.status='queued'
$$;

DO $$
DECLARE relation_name text; found_rows bigint;
BEGIN
  PERFORM pg_temp.ok(current_user = pg_catalog.pg_get_userbyid(
    (SELECT relowner FROM pg_catalog.pg_class WHERE oid='public.profiles'::regclass)),'table owner session');
  PERFORM pg_temp.ok((SELECT count(*) FROM auth.users) IN (0,1),'zero or one scratch Auth account');
  FOREACH relation_name IN ARRAY ARRAY['players','venues','clubs','teams','competitions','games',
    'role_grants','competition_registrations','game_registrations','fee_schedules','billing_periods',
    'charges','payments','period_player_summaries','period_account_summaries','session_teams','session_guests',
    'photographer_requests','gallery_storage','gallery_importer','gallery_imports','gallery_import_files',
    'gallery_import_trigger'] LOOP
    EXECUTE format('SELECT count(*) FROM public.%I',relation_name) INTO found_rows;
    PERFORM pg_temp.ok(found_rows=0,'empty scratch ' || relation_name);
  END LOOP;
  PERFORM pg_temp.ok(to_regprocedure('public.gallery_import_start()') IS NOT NULL,'0023 installed');
  PERFORM pg_temp.ok((SELECT count(*)=19 AND bool_and(a.legacy) FROM public.gallery_albums a)
    AND (SELECT count(*)=1951 AND bool_and(p.status='ready') FROM public.gallery_photos p),
    'the gallery holds the albums of before, and nothing else');
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM vault.secrets s
    WHERE s.name IN ('calblue_gallery_storage_secret','calblue_gallery_import_trigger_token')),'no key and no token are set');
  -- The extension that sends requests is in a schema of its own, which no API role may use.
  PERFORM pg_temp.ok((SELECT n.nspname FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid=e.extnamespace
                       WHERE e.extname='http')='gallery_http','the http extension is in its own schema');
  PERFORM pg_temp.ok(NOT has_schema_privilege('anon','gallery_http','USAGE') AND NOT has_schema_privilege('authenticated','gallery_http','USAGE')
    AND NOT has_schema_privilege('public','gallery_http','USAGE') AND NOT has_schema_privilege('anon','gallery_http','CREATE')
    AND NOT has_schema_privilege('authenticated','gallery_http','CREATE'),'no API role may use that schema');
  -- Nobody but the database's owner starts the importer. Asking for an import is for signed-in accounts, as it was.
  PERFORM pg_temp.ok(NOT has_function_privilege('authenticated','public.gallery_import_start()','EXECUTE')
    AND NOT has_function_privilege('anon','public.gallery_import_start()','EXECUTE')
    AND NOT has_function_privilege('public','public.gallery_import_start()','EXECUTE'),'no API role calls the helper');
  PERFORM pg_temp.ok(has_function_privilege('authenticated','public.request_gallery_import(uuid,text,text)','EXECUTE')
    AND NOT has_function_privilege('anon','public.request_gallery_import(uuid,text,text)','EXECUTE')
    AND NOT has_function_privilege('public','public.request_gallery_import(uuid,text,text)','EXECUTE'),
    'asking for an import is for signed-in accounts only, as before');
  -- No API role can read or write where the importer is started, and row-level security is on.
  PERFORM pg_temp.ok(NOT has_table_privilege('anon','public.gallery_import_trigger','SELECT')
    AND NOT has_table_privilege('authenticated','public.gallery_import_trigger','SELECT')
    AND NOT has_table_privilege('authenticated','public.gallery_import_trigger','INSERT')
    AND NOT has_table_privilege('authenticated','public.gallery_import_trigger','UPDATE')
    AND NOT has_table_privilege('authenticated','public.gallery_import_trigger','DELETE')
    AND NOT has_table_privilege('anon','public.gallery_import_trigger','INSERT')
    AND (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid='public.gallery_import_trigger'::regclass),
    'no API role touches gallery_import_trigger');
  -- The row holds an address of the web without a space, a branch's name, and an HTTP status.
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_import_trigger(url) VALUES ('ftp://127.0.0.1/start')$q$,'23514');
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_import_trigger(url) VALUES ('127.0.0.1:9/start')$q$,'23514');
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_import_trigger(url) VALUES ('http://127.0.0.1:9/a start')$q$,'23514');
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_import_trigger(url) VALUES ('http://')$q$,'23514');
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_import_trigger(url) VALUES ('http://127.0.0.1:9/' || repeat('a',282))$q$,'23514');
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_import_trigger(url) VALUES (NULL)$q$,'23502');
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_import_trigger(url,ref) VALUES ('http://127.0.0.1:9/start','a branch')$q$,'23514');
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_import_trigger(url,ref) VALUES ('http://127.0.0.1:9/start','')$q$,'23514');
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_import_trigger(url,answered) VALUES ('http://127.0.0.1:9/start',1000)$q$,'23514');
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_import_trigger(only_row,url) VALUES (false,'http://127.0.0.1:9/start')$q$,'23514');
  PERFORM pg_temp.ok(public.gallery_import_start() IS NULL AND pg_temp.asked()='no address','installed, no address is set and nothing is sent');
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon, authenticated',
    (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid=pg_my_temp_schema()));
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.sid(integer),pg_temp.ok(boolean,text),pg_temp.fails(text,text,text),
  pg_temp.as_user(integer,jsonb),pg_temp.token(),pg_temp.album(integer),pg_temp.asked(),pg_temp.forget(),
  pg_temp.draft(),pg_temp.waiting() TO anon,authenticated;

-- Accounts: 601 an admin; 602 and 603 photographers; 604 a member.
INSERT INTO auth.users(id,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
SELECT pg_temp.sid(account_number),'trigger-' || account_number || '@example.invalid','{}','{}',now(),now()
  FROM unnest(ARRAY[601,602,603,604]) account_number;
UPDATE public.profiles SET roles=ARRAY['admin'] WHERE id=pg_temp.sid(601);
UPDATE public.profiles SET roles=ARRAY['photographer'] WHERE id IN (pg_temp.sid(602),pg_temp.sid(603));

-- ---- While importing is not set up, asking is refused as before, and nothing is asked --------
INSERT INTO public.gallery_import_trigger(url) VALUES ('http://127.0.0.1:9/invented/start');
SELECT vault.create_secret(pg_temp.token(),'calblue_gallery_import_trigger_token') IS NOT NULL;
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(602);
DO $$ BEGIN
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,NULL)',pg_temp.album(1),'FOLDER_first_0001'),'P0001','gallery_storage_missing');
  PERFORM pg_temp.ok(pg_temp.asked()='never asked' AND pg_temp.waiting()=0,'while importing is not set up no import is kept, and nothing is asked');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
DELETE FROM public.gallery_import_trigger;
DELETE FROM vault.secrets WHERE name='calblue_gallery_import_trigger_token';

-- Importing is set up as 0022 sets it up: an invented bucket, its key, and the importer's token.
INSERT INTO public.gallery_storage(endpoint,bucket,access_key_id)
VALUES ('https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com','invented-bucket','INVENTEDACCESSKEY0001');
SELECT vault.create_secret('invented/secret+key/for/tests/only0000001','calblue_gallery_storage_secret') IS NOT NULL;
INSERT INTO public.gallery_importer(token_hash) VALUES (encode(sha256(convert_to('invented-importer-token-for-tests-only-0002','UTF8')),'hex'));

-- ---- No address is set: asking is as it was --------------------------------------------------
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(602);
DO $$
DECLARE made jsonb;
BEGIN
  made := public.request_gallery_import(pg_temp.album(1),'FOLDER_first_0001',NULL);
  PERFORM pg_temp.ok(made->>'importing'='true' AND jsonb_array_length(made->'imports')=1 AND made->'imports'->0->>'status'='queued'
    AND made->'imports'->0->>'mine'='true' AND made->'imports'->0->>'can_stop'='true','without an address an import is kept and waits, as before');
  PERFORM pg_temp.ok(pg_temp.asked()='no address' AND pg_temp.waiting()=1,'and nothing is asked of anybody');
  -- No API role starts the importer, reads or sets where it is started, or sends a request of its own.
  PERFORM pg_temp.fails('SELECT public.gallery_import_start()','42501');
  PERFORM pg_temp.fails('SELECT count(*) FROM public.gallery_import_trigger','42501');
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_import_trigger(url) VALUES ('http://127.0.0.1:9/start')$q$,'42501');
  PERFORM pg_temp.fails($q$SELECT gallery_http.http_get('http://127.0.0.1:9/')$q$,'42501');
END $$;
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims','{}',true);
DO $$ BEGIN
  PERFORM pg_temp.fails('SELECT public.gallery_import_start()','42501');
  PERFORM pg_temp.fails('SELECT count(*) FROM public.gallery_import_trigger','42501');
  PERFORM pg_temp.fails($q$SELECT gallery_http.http_get('http://127.0.0.1:9/')$q$,'42501');
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,NULL)',pg_temp.album(2),'FOLDER_second_0001'),'42501');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);

-- ---- An address without a token, and a token without an address: nothing is sent --------------
INSERT INTO public.gallery_import_trigger(url) VALUES ('http://127.0.0.1:9/invented/start');
DO $$ BEGIN
  PERFORM pg_temp.ok(public.gallery_import_start() IS NULL AND pg_temp.asked()='never asked','an address without a token sends nothing');
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_import_trigger(url) VALUES ('http://127.0.0.1:9/another')$q$,'23505');
  PERFORM pg_temp.ok((SELECT t.ref='main' FROM public.gallery_import_trigger t),'the branch is main unless the row says otherwise');
END $$;
DELETE FROM public.gallery_import_trigger;
SELECT vault.create_secret(pg_temp.token(),'calblue_gallery_import_trigger_token') IS NOT NULL;
DO $$ BEGIN
  PERFORM pg_temp.ok(public.gallery_import_start() IS NULL AND pg_temp.asked()='no address','a token without an address sends nothing');
END $$;

-- ---- Both are set, and the address does not answer --------------------------------------------
INSERT INTO public.gallery_import_trigger(url) VALUES ('http://127.0.0.1:9/invented/start');
DO $$ BEGIN
  PERFORM pg_temp.ok(public.gallery_import_start()=0 AND pg_temp.asked()='asked, answered 0','an address that does not answer is written down as 0');
END $$;
SELECT pg_temp.forget();
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(602);
DO $$
DECLARE made jsonb;
BEGIN
  -- A request that is refused asks nothing: the importer is started only for an import that is kept.
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,NULL)',pg_temp.album(1),'FOLDER_other_0002'),'P0001','gallery_import_busy');
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,NULL)',pg_temp.album(2),'short'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,NULL)',pg_temp.album(2),'https://drive.google.com/drive/folders/FOLDER_second_0001'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,%L)',pg_temp.album(2),'FOLDER_second_0001','bad key!'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(NULL,%L,NULL)','FOLDER_second_0001'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,NULL)',pg_temp.sid(1),'FOLDER_second_0001'),'P0001','gallery_conflict');
  PERFORM pg_temp.ok(pg_temp.asked()='never asked' AND pg_temp.waiting()=1,'a request that is refused keeps no import and asks nothing');
  -- An import that is kept: the importer is asked for and is not reached. The import is kept all the same.
  made := public.request_gallery_import(pg_temp.album(2),'FOLDER_second_0001','0-KEY_abc');
  PERFORM pg_temp.ok(made->>'importing'='true' AND jsonb_array_length(made->'imports')=1 AND made->'imports'->0->>'status'='queued'
    AND made->'imports'->0->>'mine'='true' AND made->'imports'->0->>'can_stop'='true','the import is kept though the importer could not be started');
  PERFORM pg_temp.ok(pg_temp.asked()='asked, answered 0' AND pg_temp.waiting()=2,'asking for an import asks for the importer, once the import is kept');
  PERFORM pg_temp.ok(position(pg_temp.token() IN made::text)=0 AND position('127.0.0.1' IN made::text)=0,'the answer holds nothing of the token or of the address');
  -- A draft of their own, and the rule of three imports an account.
  made := public.save_gallery_album(NULL,NULL,'{"title":"Invented trigger album","played_on":"2026-12-05"}');
  PERFORM pg_temp.forget();
  PERFORM public.request_gallery_import((made->>'id')::uuid,'FOLDER_draft_0003',NULL);
  PERFORM pg_temp.ok(pg_temp.asked()='asked, answered 0' AND pg_temp.waiting()=3,'and so does the next import, into a draft');
  PERFORM pg_temp.forget();
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,NULL)',pg_temp.album(3),'FOLDER_third_0001'),'P0001','gallery_too_many_imports');
  PERFORM pg_temp.ok(pg_temp.asked()='never asked' AND pg_temp.waiting()=3,'a fourth import of one account is refused, and asks nothing');
END $$;
-- Another photographer: an album that has an import waiting takes no second one, and somebody else's draft is no album at all.
SELECT pg_temp.as_user(603);
DO $$ BEGIN
  PERFORM pg_temp.ok(pg_temp.draft() IS NOT NULL,'the draft is there');
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,NULL)',pg_temp.album(1),'FOLDER_other_0002'),'P0001','gallery_import_busy');
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,NULL)',pg_temp.draft(),'FOLDER_other_0002'),'P0001','gallery_conflict');
  PERFORM pg_temp.ok(pg_temp.asked()='never asked' AND pg_temp.waiting()=3,'neither keeps an import or asks anything');
END $$;
-- A member, and a member whose token says they are a photographer and an admin: the account's row is asked, not the token.
SELECT pg_temp.as_user(604);
DO $$ BEGIN
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,NULL)',pg_temp.album(3),'FOLDER_third_0001'),'42501','gallery_forbidden');
END $$;
SELECT pg_temp.as_user(604,'["photographer","admin"]');
DO $$ BEGIN
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,NULL)',pg_temp.album(3),'FOLDER_third_0001'),'42501','gallery_forbidden');
  PERFORM pg_temp.ok(pg_temp.asked()='never asked' AND pg_temp.waiting()=3,'who may not ask keeps no import and asks nothing');
END $$;
-- An admin asks for an album of before: kept, and the importer is asked for.
SELECT pg_temp.as_user(601);
DO $$
DECLARE made jsonb;
BEGIN
  made := public.request_gallery_import(pg_temp.album(3),'FOLDER_third_0001',NULL);
  PERFORM pg_temp.ok(made->'imports'->0->>'status'='queued' AND pg_temp.asked()='asked, answered 0' AND pg_temp.waiting()=4,'an admin''s import is kept, and the importer is asked for');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);

-- ---- What the database keeps, and what it does not ---------------------------------------------
DO $$
BEGIN
  PERFORM pg_temp.ok((SELECT count(*)=1 AND bool_and(t.asked_at IS NOT NULL AND t.answered=0) FROM public.gallery_import_trigger t),
    'one row says when the database last asked, and how it was answered');
  PERFORM pg_temp.ok((SELECT position(pg_temp.token() IN t::text)=0 FROM public.gallery_import_trigger t)
    AND NOT EXISTS(SELECT 1 FROM public.gallery_imports i WHERE position(pg_temp.token() IN i::text)>0),
    'the token is in the Vault, and in no row of the gallery');
  PERFORM pg_temp.ok((SELECT count(*) FROM public.audit_log WHERE table_name='gallery_import_trigger')=0,
    'starting the importer is not in the audit log');
  -- The token is taken away: nothing is sent, and asking is as it was.
  DELETE FROM vault.secrets WHERE name='calblue_gallery_import_trigger_token';
  PERFORM pg_temp.forget();
  PERFORM pg_temp.ok(public.gallery_import_start() IS NULL AND pg_temp.asked()='never asked','without the token nothing is sent again');
  -- The address is taken away.
  DELETE FROM public.gallery_import_trigger;
  PERFORM pg_temp.ok(public.gallery_import_start() IS NULL AND pg_temp.asked()='no address','and without the address neither');
  RAISE NOTICE '0023 gallery import trigger smoke passed; rolling back.';
END $$;
ROLLBACK;
