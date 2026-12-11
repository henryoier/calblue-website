-- Owner-run ONLY on an idle disposable project with 0001–0022 installed and
-- every business table empty (at most one bootstrap admin account). The
-- gallery's two tables hold the albums of before, as 0019 lists them; no
-- bucket, no key and no importer's token are set.
-- Synthetic JWT claims and roles; not real Auth or PostgREST. The bucket, its
-- key, the importer's token and the Drive folders are invented: no request
-- leaves the database.
-- Run the WHOLE script through ROLLBACK. Never run on a member-data project.
BEGIN ISOLATION LEVEL READ COMMITTED;
SELECT set_config('request.jwt.claims','{}',true);
SELECT set_config('request.jwt.claim.sub','',true);
SELECT set_config('request.jwt.claim.role','',true);

CREATE FUNCTION pg_temp.sid(p_number integer) RETURNS uuid LANGUAGE sql SECURITY INVOKER AS $$
  SELECT ('c04c0000-0000-4000-8000-' || lpad(p_number::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.ok(p_passed boolean,p_label text) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  IF p_passed IS DISTINCT FROM true THEN RAISE EXCEPTION 'Imports smoke failed: %',p_label; END IF;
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
      RAISE EXCEPTION 'Imports smoke expected % / % from %, received % / %',
        p_state,p_message,p_statement,actual_state,actual_message;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'Imports smoke expected error % from %',p_state,p_statement;
END $$;
CREATE FUNCTION pg_temp.as_user(p_number integer,p_roles jsonb DEFAULT '[]') RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.sid(p_number),
    'role','authenticated','app_metadata',jsonb_build_object('roles',p_roles))::text,true);
END $$;
-- The importer's invented token. It is long enough to be one, and is in no other place.
CREATE FUNCTION pg_temp.token() RETURNS text LANGUAGE sql IMMUTABLE SECURITY INVOKER AS $$
  SELECT 'invented-importer-token-for-tests-only-0001'::text
$$;
-- An album's id, read as this script's owner under any role.
CREATE FUNCTION pg_temp.aid(p_slug text) RETURNS uuid LANGUAGE sql SECURITY DEFINER AS $$
  SELECT a.id FROM public.gallery_albums a WHERE a.slug=p_slug
$$;
-- What the database holds of the photos somebody uploaded to an album, in one line:
-- "next 138 | shown 136 by 502 | on their way 137 by 502".
CREATE FUNCTION pg_temp.held(p_slug text) RETURNS text LANGUAGE sql SECURITY DEFINER AS $$
  SELECT 'next ' || a.next_number
      || ' | shown ' || coalesce((SELECT string_agg(p.number || ' by ' || right(p.uploaded_by::text,3),',' ORDER BY p.number)
                                   FROM public.gallery_photos p WHERE p.album_id=a.id AND p.status='ready' AND p.uploaded_by IS NOT NULL),'none')
      || ' | on their way ' || coalesce((SELECT string_agg(p.number || ' by ' || right(p.uploaded_by::text,3),',' ORDER BY p.number)
                                          FROM public.gallery_photos p WHERE p.album_id=a.id AND p.status='pending'),'none')
    FROM public.gallery_albums a WHERE a.slug=p_slug
$$;
-- An import as the database holds it, in one line.
CREATE FUNCTION pg_temp.import_row(p_import uuid) RETURNS text LANGUAGE sql SECURITY DEFINER AS $$
  SELECT i.status || ' | folder ' || i.folder || ' | key ' || coalesce(i.resource_key,'none') || ' | found ' || coalesce(i.found::text,'none')
      || ' | already ' || i.already || ' | added ' || i.added || ' | skipped ' || i.skipped || ' | problem ' || coalesce(i.problem,'none')
      || ' | notes ' || jsonb_array_length(i.notes) || ' | by ' || right(i.requested_by::text,3)
      || ' | started ' || CASE WHEN i.started_at IS NULL THEN 'no' ELSE 'yes' END
      || ' | finished ' || CASE WHEN i.finished_at IS NULL THEN 'no' ELSE 'yes' END
    FROM public.gallery_imports i WHERE i.id=p_import
$$;
-- The files of Drive an album holds, each with the photo it became: "FILE_aaaaaaaaaa01 is 136".
CREATE FUNCTION pg_temp.files(p_slug text) RETURNS text LANGUAGE sql SECURITY DEFINER AS $$
  SELECT coalesce(string_agg(f.file_id || ' is ' || f.number,', ' ORDER BY f.number),'none')
    FROM public.gallery_import_files f JOIN public.gallery_albums a ON a.id=f.album_id WHERE a.slug=p_slug
$$;
-- Whether a link is exactly the one the signer gives for that object and size, for fifteen
-- minutes from the moment the link itself names. (A client cannot call the signer.)
CREATE FUNCTION pg_temp.signed(p_link text,p_object text,p_bytes bigint) RETURNS boolean
LANGUAGE sql SECURITY DEFINER AS $$
  SELECT p_link = public.gallery_signed_url(p_object,p_bytes,900,make_timestamptz(
      substr(d.stamp,1,4)::integer,substr(d.stamp,5,2)::integer,substr(d.stamp,7,2)::integer,
      substr(d.stamp,10,2)::integer,substr(d.stamp,12,2)::integer,substr(d.stamp,14,2)::double precision,'UTC'))
    FROM (SELECT substring(p_link FROM 'X-Amz-Date=([0-9]{8}T[0-9]{6})Z') AS stamp) d
$$;
-- The whole script is one transaction, in which now() stands still. These move an import's
-- moments into the past, as time would: when it was asked for, and when it was last heard of.
CREATE FUNCTION pg_temp.asked(p_import uuid,p_ago interval) RETURNS void LANGUAGE sql SECURITY DEFINER AS $$
  UPDATE public.gallery_imports SET created_at=now()-p_ago WHERE id=p_import
$$;
CREATE FUNCTION pg_temp.heard(p_import uuid,p_ago interval) RETURNS void LANGUAGE sql SECURITY DEFINER AS $$
  UPDATE public.gallery_imports SET seen_at=now()-p_ago WHERE id=p_import
$$;
-- Ids this script gets back and needs again, kept by a name.
CREATE TEMP TABLE smoke_kept (name text PRIMARY KEY,value uuid NOT NULL);
CREATE FUNCTION pg_temp.keep(p_name text,p_value uuid) RETURNS void LANGUAGE sql SECURITY DEFINER AS $$
  INSERT INTO pg_temp.smoke_kept(name,value) VALUES (p_name,p_value) ON CONFLICT (name) DO UPDATE SET value=excluded.value
$$;
CREATE FUNCTION pg_temp.kept(p_name text) RETURNS uuid LANGUAGE sql SECURITY DEFINER AS $$
  SELECT k.value FROM pg_temp.smoke_kept k WHERE k.name=p_name
$$;
-- p_count photos of a folder, as the importer names them: [{"file","full","thumb"}, ...].
CREATE FUNCTION pg_temp.photos(p_prefix text,p_count integer) RETURNS jsonb LANGUAGE sql SECURITY INVOKER AS $$
  SELECT jsonb_agg(jsonb_build_object('file',p_prefix || lpad(n::text,6,'0'),'full',1000,'thumb',100) ORDER BY n)
    FROM generate_series(1,p_count) n
$$;

DO $$
DECLARE relation_name text; found_rows bigint; signature text;
BEGIN
  PERFORM pg_temp.ok(current_user = pg_catalog.pg_get_userbyid(
    (SELECT relowner FROM pg_catalog.pg_class WHERE oid='public.profiles'::regclass)),'table owner session');
  PERFORM pg_temp.ok((SELECT count(*) FROM auth.users) IN (0,1),'zero or one scratch Auth account');
  FOREACH relation_name IN ARRAY ARRAY['players','venues','clubs','teams','competitions','games',
    'role_grants','competition_registrations','game_registrations','fee_schedules','billing_periods',
    'charges','payments','period_player_summaries','period_account_summaries','session_teams','session_guests',
    'photographer_requests','gallery_storage','gallery_importer','gallery_imports','gallery_import_files'] LOOP
    EXECUTE format('SELECT count(*) FROM public.%I',relation_name) INTO found_rows;
    PERFORM pg_temp.ok(found_rows=0,'empty scratch ' || relation_name);
  END LOOP;
  PERFORM pg_temp.ok(to_regprocedure('public.claim_gallery_import(text)') IS NOT NULL,'0022 installed');
  PERFORM pg_temp.ok((SELECT count(*)=19 AND bool_and(a.legacy) FROM public.gallery_albums a)
    AND (SELECT count(*)=1951 AND bool_and(p.status='ready') FROM public.gallery_photos p),
    'the gallery holds the albums of before, and nothing else');
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM vault.secrets s WHERE s.name='calblue_gallery_storage_secret'),'no key is set');
  -- Signed-in accounts call the three; a visitor does not.
  FOREACH signature IN ARRAY ARRAY['public.request_gallery_import(uuid,text,text)','public.list_gallery_imports(uuid)',
    'public.stop_gallery_import(uuid)'] LOOP
    PERFORM pg_temp.ok(has_function_privilege('authenticated',signature,'EXECUTE')
      AND NOT has_function_privilege('anon',signature,'EXECUTE')
      AND NOT has_function_privilege('public',signature,'EXECUTE'),'signed-in accounts only: ' || signature);
  END LOOP;
  -- The importer has no account: its calls are reached without one, and each asks for its token.
  FOREACH signature IN ARRAY ARRAY['public.gallery_import_waiting()','public.claim_gallery_import(text)',
    'public.progress_gallery_import(text,uuid,integer,integer)','public.reserve_gallery_import_photos(text,uuid,jsonb)',
    'public.confirm_gallery_import_photos(text,uuid,jsonb,integer[])','public.finish_gallery_import(text,uuid,jsonb)'] LOOP
    PERFORM pg_temp.ok(has_function_privilege('anon',signature,'EXECUTE') AND has_function_privilege('authenticated',signature,'EXECUTE')
      AND NOT has_function_privilege('public',signature,'EXECUTE'),'reached without an account: ' || signature);
  END LOOP;
  FOREACH signature IN ARRAY ARRAY['public.gallery_importer_ok(text)','public.gallery_import_ready()',
    'public.gallery_import_allowed(uuid,uuid)','public.gallery_imports_json(uuid)',
    'public.gallery_signed_url(text,bigint,integer,timestamptz)'] LOOP
    PERFORM pg_temp.ok(NOT has_function_privilege('authenticated',signature,'EXECUTE')
      AND NOT has_function_privilege('anon',signature,'EXECUTE')
      AND NOT has_function_privilege('public',signature,'EXECUTE'),'no API role calls the helper ' || signature);
  END LOOP;
  -- No API role can read or write the three tables, and row-level security is on for each.
  FOREACH relation_name IN ARRAY ARRAY['gallery_importer','gallery_imports','gallery_import_files'] LOOP
    PERFORM pg_temp.ok(NOT has_table_privilege('anon','public.' || relation_name,'SELECT')
      AND NOT has_table_privilege('authenticated','public.' || relation_name,'SELECT')
      AND NOT has_table_privilege('authenticated','public.' || relation_name,'INSERT')
      AND NOT has_table_privilege('authenticated','public.' || relation_name,'UPDATE')
      AND NOT has_table_privilege('authenticated','public.' || relation_name,'DELETE')
      AND NOT has_table_privilege('anon','public.' || relation_name,'INSERT')
      AND (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid=('public.' || relation_name)::regclass),
      'no API role touches ' || relation_name);
  END LOOP;
  -- An import is in one of five states, and the token's row holds a SHA-256 and nothing else.
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_importer(token_hash) VALUES ('not a hash')$q$,'23514');
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_importer(token_hash) VALUES (upper(repeat('ab',32)))$q$,'23514');
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_importer(only_row,token_hash) VALUES (false,repeat('ab',32))$q$,'23514');
  PERFORM pg_temp.ok(NOT public.gallery_import_ready() AND NOT public.gallery_importer_ok(pg_temp.token()),
    'installed, importing is not set up and no token is the importer''s');
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon, authenticated',
    (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid=pg_my_temp_schema()));
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.sid(integer),pg_temp.ok(boolean,text),pg_temp.fails(text,text,text),
  pg_temp.as_user(integer,jsonb),pg_temp.token(),pg_temp.aid(text),pg_temp.held(text),pg_temp.import_row(uuid),
  pg_temp.files(text),pg_temp.signed(text,text,bigint),pg_temp.keep(text,uuid),pg_temp.kept(text),
  pg_temp.photos(text,integer) TO anon,authenticated;

-- Accounts: 501 an admin; 502, 503 and 505 photographers; 504 a member.
-- 502 has a name on the club's lists.
INSERT INTO auth.users(id,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
SELECT pg_temp.sid(account_number),'imports-' || account_number || '@example.invalid','{}','{}',now(),now()
  FROM unnest(ARRAY[501,502,503,504,505]) account_number;
UPDATE public.profiles SET roles=ARRAY['admin'] WHERE id=pg_temp.sid(501);
UPDATE public.profiles SET roles=ARRAY['photographer'] WHERE id IN (pg_temp.sid(502),pg_temp.sid(503),pg_temp.sid(505));
INSERT INTO public.players(id,account_id,display_name) VALUES (pg_temp.sid(802),pg_temp.sid(502),'Pat Invented');

-- ---- While importing is not set up -----------------------------------------------------------
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(502);
DO $$ BEGIN
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,NULL)',pg_temp.aid('tiger'),'FOLDER_tiger_0001'),'P0001','gallery_storage_missing');
  PERFORM pg_temp.ok(public.list_gallery_imports(pg_temp.aid('tiger'))='{"importing": false, "imports": []}'::jsonb,
    'an album''s page reads that importing is not set up, and no import');
END $$;
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims','{}',true);
DO $$ BEGIN
  PERFORM pg_temp.ok(public.gallery_import_waiting() IS FALSE,'nothing waits');
  PERFORM pg_temp.fails(format('SELECT public.claim_gallery_import(%L)',pg_temp.token()),'42501','gallery_forbidden');
  -- A visitor reaches neither the photographers' calls nor a helper.
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,NULL)',pg_temp.aid('tiger'),'FOLDER_tiger_0001'),'42501');
  PERFORM pg_temp.fails(format('SELECT public.list_gallery_imports(%L)',pg_temp.aid('tiger')),'42501');
  PERFORM pg_temp.fails(format('SELECT public.stop_gallery_import(%L)',pg_temp.sid(1)),'42501');
  PERFORM pg_temp.fails(format('SELECT public.gallery_importer_ok(%L)',pg_temp.token()),'42501');
  PERFORM pg_temp.fails('SELECT public.gallery_import_ready()','42501');
  PERFORM pg_temp.fails(format('SELECT public.gallery_import_allowed(%L,%L)',pg_temp.sid(502),pg_temp.aid('tiger')),'42501');
  PERFORM pg_temp.fails(format('SELECT public.gallery_imports_json(%L)',pg_temp.aid('tiger')),'42501');
  PERFORM pg_temp.fails('SELECT count(*) FROM public.gallery_imports','42501');
  PERFORM pg_temp.fails('SELECT count(*) FROM public.gallery_importer','42501');
  PERFORM pg_temp.fails('SELECT count(*) FROM public.gallery_import_files','42501');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);

-- The bucket and its key, without the importer's token: still not set up.
INSERT INTO public.gallery_storage(endpoint,bucket,access_key_id)
VALUES ('https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com','invented-bucket','INVENTEDACCESSKEY0001');
SELECT vault.create_secret('invented/secret+key/for/tests/only0000001','calblue_gallery_storage_secret') IS NOT NULL;
DO $$ BEGIN
  PERFORM pg_temp.ok(public.gallery_storage_ready() AND NOT public.gallery_import_ready(),'the bucket alone does not set importing up');
END $$;
-- The importer's token, as the database keeps it: its SHA-256.
INSERT INTO public.gallery_importer(token_hash) VALUES (encode(sha256(convert_to(pg_temp.token(),'UTF8')),'hex'));
DO $$ BEGIN
  PERFORM pg_temp.ok(public.gallery_import_ready(),'the bucket and the token set importing up');
  PERFORM pg_temp.ok(public.gallery_importer_ok(pg_temp.token()),'the token is the importer''s');
  PERFORM pg_temp.ok(NOT public.gallery_importer_ok(pg_temp.token() || 'x') AND NOT public.gallery_importer_ok(NULL)
    AND NOT public.gallery_importer_ok('') AND NOT public.gallery_importer_ok(left(pg_temp.token(),31))
    AND NOT public.gallery_importer_ok(repeat('a',201)) AND NOT public.gallery_importer_ok(upper(pg_temp.token()))
    AND NOT public.gallery_importer_ok(encode(sha256(convert_to(pg_temp.token(),'UTF8')),'hex')),
    'another token, none, a short or long one, and the hash itself are not');
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_importer(token_hash) VALUES (repeat('ab',32))$q$,'23505');
END $$;

-- ---- Who may ask, and for what ---------------------------------------------------------------
SET LOCAL ROLE authenticated;
-- A member, and a member whose token says they are a photographer and an admin: the account's row is asked, not the token.
SELECT pg_temp.as_user(504);
DO $$ BEGIN
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,NULL)',pg_temp.aid('tiger'),'FOLDER_tiger_0001'),'42501','gallery_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.list_gallery_imports(%L)',pg_temp.aid('tiger')),'42501','gallery_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.stop_gallery_import(%L)',pg_temp.sid(1)),'42501','gallery_forbidden');
END $$;
SELECT pg_temp.as_user(504,'["photographer","admin"]');
DO $$ BEGIN
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,NULL)',pg_temp.aid('tiger'),'FOLDER_tiger_0001'),'42501','gallery_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.list_gallery_imports(%L)',pg_temp.aid('tiger')),'42501','gallery_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.stop_gallery_import(%L)',pg_temp.sid(1)),'42501','gallery_forbidden');
END $$;
SELECT pg_temp.as_user(502);
DO $$
DECLARE made jsonb; one jsonb; tiger uuid := pg_temp.aid('tiger');
BEGIN
  -- A folder is named by its id, and by nothing that could be an address.
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(NULL,%L,NULL)','FOLDER_tiger_0001'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,NULL,NULL)',tiger),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,NULL)',tiger,'short'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,NULL)',tiger,'https://drive.google.com/drive/folders/FOLDER_tiger_0001'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,NULL)',tiger,'FOLDER tiger 0001'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,NULL)',tiger,'FOLDER_tiger_0001?x=1'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,NULL)',tiger,'../FOLDER_tiger_0001'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,NULL)',tiger,repeat('a',101)),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,%L)',tiger,'FOLDER_tiger_0001','bad key!'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,%L)',tiger,'FOLDER_tiger_0001',''),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,NULL)',pg_temp.sid(1),'FOLDER_tiger_0001'),'P0001','gallery_conflict');
  -- Asked for: the album's page reads one import that waits, the caller's own, which the caller may stop.
  made := public.request_gallery_import(tiger,'FOLDER_tiger_0001','0-KEY_abc');
  one := made->'imports'->0;
  PERFORM pg_temp.ok(made->>'importing'='true' AND jsonb_array_length(made->'imports')=1
    AND (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(made) k)=ARRAY['importing','imports']
    AND (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(one) k)
        =ARRAY['added','already','asked_at','can_stop','finished_at','found','id','mine','notes','problem','skipped','status'],
    'the answer is the album''s imports, each with its twelve facts');
  PERFORM pg_temp.ok(one->>'status'='queued' AND one->'found'='null'::jsonb AND one->>'already'='0' AND one->>'added'='0'
    AND one->>'skipped'='0' AND one->'problem'='null'::jsonb AND one->'notes'='[]'::jsonb AND one->'finished_at'='null'::jsonb
    AND one->>'mine'='true' AND one->>'can_stop'='true' AND one->>'asked_at' IS NOT NULL,'a new import waits, and is the caller''s to stop');
  PERFORM pg_temp.keep('tiger',(one->>'id')::uuid);
  PERFORM pg_temp.ok(pg_temp.import_row(pg_temp.kept('tiger'))
    ='queued | folder FOLDER_tiger_0001 | key 0-KEY_abc | found none | already 0 | added 0 | skipped 0 | problem none | notes 0 | by 502 | started no | finished no',
    'the database keeps the folder, its key and who asked');
  -- An album has one import at a time.
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,NULL)',tiger,'FOLDER_other_0002'),'P0001','gallery_import_busy');
END $$;
SELECT pg_temp.as_user(503);
DO $$
DECLARE made jsonb; one jsonb; draft jsonb;
BEGIN
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,NULL)',pg_temp.aid('tiger'),'FOLDER_other_0002'),'P0001','gallery_import_busy');
  -- Another photographer sees the import on the album's page, and may not stop it.
  one := public.list_gallery_imports(pg_temp.aid('tiger'))->'imports'->0;
  PERFORM pg_temp.ok(one->>'id'=pg_temp.kept('tiger')::text AND one->>'mine'='false' AND one->>'can_stop'='false','another photographer sees it, and may not stop it');
  PERFORM pg_temp.fails(format('SELECT public.stop_gallery_import(%L)',pg_temp.kept('tiger')),'42501','gallery_forbidden');
  PERFORM pg_temp.ok(pg_temp.import_row(pg_temp.kept('tiger')) LIKE 'queued | %','and it still waits');
  -- A draft of their own: its photographer asks for an import into it.
  draft := public.save_gallery_album(NULL,NULL,'{"title":"Invented album","played_on":"2026-12-05"}');
  PERFORM pg_temp.ok(draft->>'slug'='2026-12-05-invented-album','a draft');
  made := public.request_gallery_import((draft->>'id')::uuid,'FOLDER_draft_0003',NULL);
  PERFORM pg_temp.keep('draft',(made->'imports'->0->>'id')::uuid);
  PERFORM pg_temp.ok(pg_temp.import_row(pg_temp.kept('draft')) LIKE 'queued | folder FOLDER_draft_0003 | key none | %| by 503 | %','into a draft, by whoever may change it');
END $$;
SELECT pg_temp.as_user(502);
DO $$
DECLARE made jsonb;
BEGIN
  -- Somebody else's draft is no album at all.
  PERFORM pg_temp.fails(format('SELECT public.list_gallery_imports(%L)',pg_temp.aid('2026-12-05-invented-album')),'P0001','gallery_conflict');
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,NULL)',pg_temp.aid('2026-12-05-invented-album'),'FOLDER_other_0002'),'P0001','gallery_conflict');
  -- An account has three imports at a time.
  made := public.request_gallery_import(pg_temp.aid('hehe'),'FOLDER_hehe_00004',NULL);
  PERFORM pg_temp.keep('hehe',(made->'imports'->0->>'id')::uuid);
  made := public.request_gallery_import(pg_temp.aid('nbh'),'FOLDER_nbh_000005',NULL);
  PERFORM pg_temp.keep('nbh',(made->'imports'->0->>'id')::uuid);
  PERFORM pg_temp.fails(format('SELECT public.request_gallery_import(%L,%L,NULL)',pg_temp.aid('sfu'),'FOLDER_sfu_000006'),'P0001','gallery_too_many_imports');
END $$;
SELECT pg_temp.as_user(505);
DO $$
DECLARE made jsonb;
BEGIN
  made := public.request_gallery_import(pg_temp.aid('btg'),'FOLDER_btg_000007',NULL);
  PERFORM pg_temp.keep('btg',(made->'imports'->0->>'id')::uuid);
END $$;
SELECT pg_temp.as_user(501);
DO $$
DECLARE one jsonb;
BEGIN
  -- An admin sees every album's imports, and may stop each.
  one := public.list_gallery_imports(pg_temp.aid('tiger'))->'imports'->0;
  PERFORM pg_temp.ok(one->>'mine'='false' AND one->>'can_stop'='true','an admin may stop a photographer''s import');
  PERFORM pg_temp.ok(jsonb_array_length(public.list_gallery_imports(pg_temp.aid('2026-12-05-invented-album'))->'imports')=1,'and reads the imports of a draft');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
-- Asked for at five moments: the tiger album's first, then the draft's, hehe's, nbh's and btg's.
SELECT pg_temp.asked(pg_temp.kept('tiger'),interval '50 minutes'),pg_temp.asked(pg_temp.kept('draft'),interval '40 minutes'),
       pg_temp.asked(pg_temp.kept('hehe'),interval '30 minutes'),pg_temp.asked(pg_temp.kept('nbh'),interval '20 minutes'),
       pg_temp.asked(pg_temp.kept('btg'),interval '10 minutes');

-- ---- The importer: taking an import, numbers and links, what arrived --------------------------
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims','{}',true);
DO $$
DECLARE job jsonb; given jsonb; tiger uuid := pg_temp.kept('tiger'); token text := pg_temp.token();
  two text := '[{"file":"FILE_aaaaaaaaaa01","full":4567890,"thumb":98765},{"file":"FILE_bbbbbbbbbb02","full":1000,"thumb":100}]';
BEGIN
  PERFORM pg_temp.ok(public.gallery_import_waiting(),'an import waits');
  PERFORM pg_temp.fails(format('SELECT public.claim_gallery_import(%L)','wrong-' || token),'42501','gallery_forbidden');
  PERFORM pg_temp.fails('SELECT public.claim_gallery_import(NULL)','42501','gallery_forbidden');
  -- The import that has waited longest is taken, with what the importer needs and no more.
  job := public.claim_gallery_import(token);
  PERFORM pg_temp.ok(job->>'import'=tiger::text AND job->>'folder'='FOLDER_tiger_0001' AND job->>'resource_key'='0-KEY_abc'
    AND job->'album'='{"slug": "tiger", "title": "CalBlue vs Tiger"}'::jsonb AND job->>'added'='0' AND job->'files'='[]'::jsonb
    AND (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(job) k)=ARRAY['added','album','files','folder','import','resource_key'],
    'the importer takes the import that has waited longest');
  PERFORM pg_temp.ok(pg_temp.import_row(tiger) LIKE 'running | %| started yes | finished no','it is at work');
  job := public.claim_gallery_import(token);
  PERFORM pg_temp.ok(job->>'import'=pg_temp.kept('draft')::text AND job->'album'->>'slug'='2026-12-05-invented-album' AND job->'resource_key'='null'::jsonb,
    'then the next one: an import that is at work is not taken twice');
  -- How many photos the folder holds.
  PERFORM pg_temp.fails(format('SELECT public.progress_gallery_import(%L,%L,5,0)','wrong-' || token,tiger),'42501','gallery_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.progress_gallery_import(%L,%L,-1,0)',token,tiger),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.progress_gallery_import(%L,%L,5,6)',token,tiger),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.progress_gallery_import(%L,%L,100000,0)',token,tiger),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.progress_gallery_import(%L,NULL,5,0)',token),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.progress_gallery_import(%L,%L,NULL,0)',token,tiger),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.progress_gallery_import(%L,%L,5,0)',token,pg_temp.sid(1)),'P0001','gallery_conflict');
  PERFORM pg_temp.ok(public.progress_gallery_import(token,tiger,5,0)='{"status": "running"}'::jsonb
    AND pg_temp.import_row(tiger) LIKE 'running | folder FOLDER_tiger_0001 | key 0-KEY_abc | found 5 | already 0 | added 0 | %','the page can say 0 of 5');
  PERFORM pg_temp.ok(public.progress_gallery_import(token,pg_temp.kept('hehe'),9,0)='{"status": "queued"}'::jsonb
    AND pg_temp.import_row(pg_temp.kept('hehe')) LIKE 'queued | % | found none | %','an import that is not at work is not changed');
  -- Numbers and links: what is not a list of one to twenty photos of a folder is refused.
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_import_photos(%L,%L,%L::jsonb)','wrong-' || token,tiger,two),'42501','gallery_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_import_photos(%L,%L,NULL)',token,tiger),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_import_photos(%L,NULL,%L::jsonb)',token,two),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_import_photos(%L,%L,%L::jsonb)',token,tiger,'{}'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_import_photos(%L,%L,%L::jsonb)',token,tiger,'[]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_import_photos(%L,%L,%L::jsonb)',token,tiger,'[7]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_import_photos(%L,%L,%L::jsonb)',token,tiger,pg_temp.photos('FILE_many_',21)),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_import_photos(%L,%L,%L::jsonb)',token,tiger,'[{"full":1000,"thumb":100}]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_import_photos(%L,%L,%L::jsonb)',token,tiger,'[{"file":"short","full":1000,"thumb":100}]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_import_photos(%L,%L,%L::jsonb)',token,tiger,'[{"file":"FILE/aaaaaaaa/01","full":1000,"thumb":100}]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_import_photos(%L,%L,%L::jsonb)',token,tiger,'[{"file":7,"full":1000,"thumb":100}]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_import_photos(%L,%L,%L::jsonb)',token,tiger,'[{"file":"FILE_aaaaaaaaaa01","full":"1000","thumb":100}]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_import_photos(%L,%L,%L::jsonb)',token,tiger,'[{"file":"FILE_aaaaaaaaaa01","full":0,"thumb":100}]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_import_photos(%L,%L,%L::jsonb)',token,tiger,'[{"file":"FILE_aaaaaaaaaa01","full":1.5,"thumb":100}]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_import_photos(%L,%L,%L::jsonb)',token,tiger,'[{"file":"FILE_aaaaaaaaaa01","full":41943041,"thumb":100}]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_import_photos(%L,%L,%L::jsonb)',token,tiger,'[{"file":"FILE_aaaaaaaaaa01","full":1000,"thumb":2097153}]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_import_photos(%L,%L,%L::jsonb)',token,tiger,'[{"file":"FILE_aaaaaaaaaa01","full":1000,"thumb":100,"name":"x"}]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_import_photos(%L,%L,%L::jsonb)',token,tiger,
    '[{"file":"FILE_aaaaaaaaaa01","full":1000,"thumb":100},{"file":"FILE_aaaaaaaaaa01","full":2000,"thumb":200}]'),'22023','gallery_invalid');
  -- An import that waits, and one that is not there, are given nothing.
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_import_photos(%L,%L,%L::jsonb)',token,pg_temp.kept('hehe'),two),'P0001','gallery_conflict');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_import_photos(%L,%L,%L::jsonb)',token,pg_temp.sid(1),two),'P0001','gallery_conflict');
  PERFORM pg_temp.ok(pg_temp.held('tiger')='next 136 | shown none | on their way none','what was refused gave no number');
  -- Two photos: the album's next two numbers, in the asker's name, with links signed for each stated size.
  given := public.reserve_gallery_import_photos(token,tiger,two::jsonb);
  PERFORM pg_temp.ok(given->>'seconds'='900' AND jsonb_array_length(given->'photos')=2
    AND (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(given) k)=ARRAY['photos','seconds']
    AND given->'photos'->0->>'number'='136' AND given->'photos'->0->>'file'='FILE_aaaaaaaaaa01'
    AND given->'photos'->1->>'number'='137' AND given->'photos'->1->>'file'='FILE_bbbbbbbbbb02',
    'each photo gets the album''s next number, and its file is named with it');
  PERFORM pg_temp.ok(pg_temp.signed(given->'photos'->0->>'full','gallery/tiger/full/136.jpg',4567890)
    AND pg_temp.signed(given->'photos'->0->>'thumb','gallery/tiger/thumb/136.jpg',98765)
    AND pg_temp.signed(given->'photos'->1->>'full','gallery/tiger/full/137.jpg',1000)
    AND pg_temp.signed(given->'photos'->1->>'thumb','gallery/tiger/thumb/137.jpg',100),
    'the links are the signer''s: this object, this size, fifteen minutes');
  PERFORM pg_temp.ok(pg_temp.held('tiger')='next 138 | shown none | on their way 136 by 502,137 by 502','the numbers are on their way in the asker''s name');
END $$;
DO $$
DECLARE tiger uuid := pg_temp.kept('tiger'); token text := pg_temp.token();
  first text := '[{"number":136,"file":"FILE_aaaaaaaaaa01"}]';
BEGIN
  -- What arrived: what is not a list of numbers with their files is refused.
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_import_photos(%L,%L,%L::jsonb,ARRAY[137])','wrong-' || token,tiger,first),'42501','gallery_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_import_photos(%L,%L,NULL,ARRAY[137])',token,tiger),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_import_photos(%L,%L,%L::jsonb,NULL)',token,tiger,first),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_import_photos(%L,NULL,%L::jsonb,ARRAY[137])',token,first),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_import_photos(%L,%L,%L::jsonb,ARRAY[137])',token,tiger,'{"number":136}'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_import_photos(%L,%L,%L::jsonb,ARRAY[137])',token,tiger,'[136]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_import_photos(%L,%L,%L::jsonb,ARRAY[137])',token,tiger,'[{"number":136}]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_import_photos(%L,%L,%L::jsonb,ARRAY[137])',token,tiger,'[{"number":"136","file":"FILE_aaaaaaaaaa01"}]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_import_photos(%L,%L,%L::jsonb,ARRAY[137])',token,tiger,'[{"number":0,"file":"FILE_aaaaaaaaaa01"}]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_import_photos(%L,%L,%L::jsonb,ARRAY[137])',token,tiger,'[{"number":10000,"file":"FILE_aaaaaaaaaa01"}]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_import_photos(%L,%L,%L::jsonb,ARRAY[137])',token,tiger,'[{"number":136,"file":"short"}]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_import_photos(%L,%L,%L::jsonb,ARRAY[137])',token,tiger,'[{"number":136,"file":"FILE_aaaaaaaaaa01","size":1}]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_import_photos(%L,%L,%L::jsonb,ARRAY[]::integer[])',token,tiger,'[]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_import_photos(%L,%L,%L::jsonb,ARRAY[136])',token,tiger,first),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_import_photos(%L,%L,%L::jsonb,ARRAY[NULL]::integer[])',token,tiger,first),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_import_photos(%L,%L,%L::jsonb,ARRAY[[137]])',token,tiger,first),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_import_photos(%L,%L,%L::jsonb,ARRAY[]::integer[])',token,tiger,
    '[{"number":136,"file":"FILE_aaaaaaaaaa01"},{"number":137,"file":"FILE_aaaaaaaaaa01"}]'),'22023','gallery_invalid');
  -- A number that is not on its way for this import's asker is refused whole.
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_import_photos(%L,%L,%L::jsonb,ARRAY[135])',token,tiger,first),'P0001','gallery_conflict');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_import_photos(%L,%L,%L::jsonb,ARRAY[138])',token,tiger,first),'P0001','gallery_conflict');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_import_photos(%L,%L,%L::jsonb,ARRAY[137])',token,pg_temp.kept('draft'),first),'P0001','gallery_conflict');
  PERFORM pg_temp.ok(public.confirm_gallery_import_photos(token,pg_temp.kept('hehe'),first::jsonb,ARRAY[137])='{"status": "queued", "added": 0}'::jsonb,
    'the word of an import that is not at work shows nothing, and says how the import stands');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_import_photos(%L,%L,%L::jsonb,ARRAY[137])',token,pg_temp.sid(1),first),'P0001','gallery_conflict');
  PERFORM pg_temp.ok(pg_temp.held('tiger')='next 138 | shown none | on their way 136 by 502,137 by 502' AND pg_temp.files('tiger')='none','what was refused changed nothing');
  -- One arrived, one did not: the first is shown, the second's number is given up, and the album remembers the file.
  PERFORM pg_temp.ok(public.confirm_gallery_import_photos(token,tiger,first::jsonb,ARRAY[137])='{"status": "running", "added": 1}'::jsonb,'one photo was added');
  PERFORM pg_temp.ok(pg_temp.held('tiger')='next 138 | shown 136 by 502 | on their way none' AND pg_temp.files('tiger')='FILE_aaaaaaaaaa01 is 136'
    AND pg_temp.import_row(tiger) LIKE 'running | % | found 5 | already 0 | added 1 | %','it is shown, in the asker''s name, and remembered');
  PERFORM pg_temp.ok((public.gallery_album('tiger')->>'photos')::integer=136 AND public.gallery_album('tiger')->'numbers'->135='136'::jsonb
    AND public.gallery_album('tiger')->>'credit'='Pat Invented','a visitor gets the photo, and reads who it is by: whoever asked for the import');
  -- A file the album holds is not put into it again; a number is not given twice.
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_import_photos(%L,%L,%L::jsonb)',token,tiger,
    '[{"file":"FILE_cccccccccc03","full":1000,"thumb":100},{"file":"FILE_aaaaaaaaaa01","full":1000,"thumb":100}]'),'P0001','gallery_conflict');
  PERFORM pg_temp.ok(pg_temp.held('tiger')='next 138 | shown 136 by 502 | on their way none','a file that is held gives no number');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
-- Whoever asked is no photographer any more: the importer is given nothing in their name.
UPDATE public.profiles SET roles='{}' WHERE id=pg_temp.sid(502);
SET LOCAL ROLE anon;
DO $$ BEGIN
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_import_photos(%L,%L,%L::jsonb)',pg_temp.token(),pg_temp.kept('tiger'),
    '[{"file":"FILE_cccccccccc03","full":1000,"thumb":100}]'),'P0001','gallery_import_not_allowed');
  PERFORM pg_temp.ok(pg_temp.held('tiger')='next 138 | shown 136 by 502 | on their way none','and no number');
END $$;
RESET ROLE;
UPDATE public.profiles SET roles=ARRAY['photographer'] WHERE id=pg_temp.sid(502);
SET LOCAL ROLE anon;
DO $$
DECLARE given jsonb;
BEGIN
  given := public.reserve_gallery_import_photos(pg_temp.token(),pg_temp.kept('tiger'),'[{"file":"FILE_cccccccccc03","full":1000,"thumb":100}]');
  PERFORM pg_temp.ok(given->'photos'->0->>'number'='138' AND pg_temp.held('tiger')='next 139 | shown 136 by 502 | on their way 138 by 502',
    'a photographer again, the import goes on with the next number');
END $$;

-- ---- Stopping -------------------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(502);
DO $$
DECLARE one jsonb;
BEGIN
  PERFORM pg_temp.fails('SELECT public.stop_gallery_import(NULL)','22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.stop_gallery_import(%L)',pg_temp.sid(1)),'P0001','gallery_conflict');
  -- Another photographer's import is not the caller's to stop.
  PERFORM pg_temp.fails(format('SELECT public.stop_gallery_import(%L)',pg_temp.kept('btg')),'42501','gallery_forbidden');
  one := public.stop_gallery_import(pg_temp.kept('tiger'))->'imports'->0;
  PERFORM pg_temp.ok(one->>'status'='stopped' AND one->>'can_stop'='false' AND one->>'added'='1' AND one->>'finished_at' IS NOT NULL,
    'whoever asked stops the import; what it added is counted');
  -- Stopped twice is stopped.
  PERFORM pg_temp.ok(public.stop_gallery_import(pg_temp.kept('tiger'))->'imports'->0->>'status'='stopped','stopping again changes nothing');
END $$;
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims','{}',true);
DO $$
DECLARE tiger uuid := pg_temp.kept('tiger'); token text := pg_temp.token();
BEGIN
  -- The importer learns of it at its next word, and is given nothing more.
  PERFORM pg_temp.ok(public.progress_gallery_import(token,tiger,9,0)='{"status": "stopped"}'::jsonb,'the importer is told');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_import_photos(%L,%L,%L::jsonb)',token,tiger,'[{"file":"FILE_dddddddddd04","full":1000,"thumb":100}]'),'P0001','gallery_conflict');
  -- The photo that was on its way when the import was stopped is not shown: its number is given up.
  PERFORM pg_temp.ok(public.confirm_gallery_import_photos(token,tiger,'[{"number":138,"file":"FILE_cccccccccc03"}]',ARRAY[]::integer[])='{"status": "stopped", "added": 1}'::jsonb,
    'the importer is told that the import was stopped');
  PERFORM pg_temp.ok(pg_temp.held('tiger')='next 139 | shown 136 by 502 | on their way none' AND pg_temp.files('tiger')='FILE_aaaaaaaaaa01 is 136',
    'a photo that arrives after the stop is not shown, and its number is given up');
  -- A photo that is shown is not touched by that.
  PERFORM pg_temp.ok(public.confirm_gallery_import_photos(token,tiger,'[{"number":136,"file":"FILE_aaaaaaaaaa01"}]',ARRAY[]::integer[])='{"status": "stopped", "added": 1}'::jsonb,
    'naming a photo that is shown changes nothing of how the import stands');
  PERFORM pg_temp.ok(pg_temp.held('tiger')='next 139 | shown 136 by 502 | on their way none' AND (public.gallery_album('tiger')->>'photos')::integer=136,
    'a photo the import added before it was stopped stays');
  PERFORM pg_temp.ok(public.finish_gallery_import(token,tiger,'{"status":"done","found":5,"already":0,"skipped":0,"problem":null,"notes":[]}')='{"status": "stopped"}'::jsonb,
    'an import that was stopped stays stopped');
  PERFORM pg_temp.ok(pg_temp.import_row(tiger)
    ='stopped | folder FOLDER_tiger_0001 | key 0-KEY_abc | found 5 | already 0 | added 1 | skipped 0 | problem none | notes 0 | by 502 | started yes | finished yes',
    'and is as it was when it was stopped');
  PERFORM pg_temp.ok(pg_temp.held('tiger')='next 139 | shown 136 by 502 | on their way none' AND pg_temp.files('tiger')='FILE_aaaaaaaaaa01 is 136',
    'what it added stays, and nothing of it is on its way');
END $$;

-- ---- How an import ends ----------------------------------------------------------------------
DO $$
DECLARE job jsonb; given jsonb; hehe uuid := pg_temp.kept('hehe'); token text := pg_temp.token(); bad text;
  done text := '{"status":"done","found":4,"already":1,"skipped":1,"problem":null,"notes":[{"name":"IMG_0004.MOV","reason":"not_a_photo"}]}';
BEGIN
  job := public.claim_gallery_import(token);
  PERFORM pg_temp.ok(job->>'import'=hehe::text AND job->'album'->>'slug'='hehe','the next import is taken');
  given := public.reserve_gallery_import_photos(token,hehe,'[{"file":"FILE_hhhhhhhhhh01","full":1000,"thumb":100},{"file":"FILE_hhhhhhhhhh02","full":1000,"thumb":100}]');
  PERFORM pg_temp.ok(public.confirm_gallery_import_photos(token,hehe,'[{"number":67,"file":"FILE_hhhhhhhhhh01"},{"number":68,"file":"FILE_hhhhhhhhhh02"}]',ARRAY[]::integer[])
    ='{"status": "running", "added": 2}'::jsonb AND pg_temp.held('hehe')='next 69 | shown 67 by 502,68 by 502 | on their way none'
    AND pg_temp.files('hehe')='FILE_hhhhhhhhhh01 is 67, FILE_hhhhhhhhhh02 is 68','two photos of another album');
  -- What is not a result is refused.
  PERFORM pg_temp.fails(format('SELECT public.finish_gallery_import(%L,%L,%L::jsonb)','wrong-' || token,hehe,done),'42501','gallery_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.finish_gallery_import(%L,%L,NULL)',token,hehe),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.finish_gallery_import(%L,NULL,%L::jsonb)',token,done),'22023','gallery_invalid');
  FOREACH bad IN ARRAY ARRAY[
    '[]','"done"',
    '{"status":"queued","found":4,"already":1,"skipped":1,"problem":null,"notes":[]}',
    '{"status":"stopped","found":4,"already":1,"skipped":1,"problem":null,"notes":[]}',
    '{"status":7,"found":4,"already":1,"skipped":1,"problem":null,"notes":[]}',
    '{"found":4,"already":1,"skipped":1,"problem":null,"notes":[]}',
    '{"status":"done","already":1,"skipped":1,"problem":null,"notes":[]}',
    '{"status":"done","found":-1,"already":1,"skipped":1,"problem":null,"notes":[]}',
    '{"status":"done","found":"4","already":1,"skipped":1,"problem":null,"notes":[]}',
    '{"status":"done","found":100000,"already":1,"skipped":1,"problem":null,"notes":[]}',
    '{"status":"done","found":4,"skipped":1,"problem":null,"notes":[]}',
    '{"status":"done","found":4,"already":1,"skipped":1.5,"problem":null,"notes":[]}',
    '{"status":"done","found":4,"already":1,"skipped":1,"notes":[]}',
    '{"status":"done","found":4,"already":1,"skipped":1,"problem":"folder_unreadable","notes":[]}',
    '{"status":"failed","found":4,"already":1,"skipped":1,"problem":null,"notes":[]}',
    '{"status":"failed","found":4,"already":1,"skipped":1,"problem":"Not Allowed","notes":[]}',
    '{"status":"failed","found":4,"already":1,"skipped":1,"problem":7,"notes":[]}',
    '{"status":"done","found":4,"already":1,"skipped":1,"problem":null}',
    '{"status":"done","found":4,"already":1,"skipped":1,"problem":null,"notes":{}}',
    '{"status":"done","found":4,"already":1,"skipped":1,"problem":null,"notes":["IMG_0004.MOV"]}',
    '{"status":"done","found":4,"already":1,"skipped":1,"problem":null,"notes":[{"reason":"not_a_photo"}]}',
    '{"status":"done","found":4,"already":1,"skipped":1,"problem":null,"notes":[{"name":"","reason":"not_a_photo"}]}',
    '{"status":"done","found":4,"already":1,"skipped":1,"problem":null,"notes":[{"name":"a\tb","reason":"not_a_photo"}]}',
    '{"status":"done","found":4,"already":1,"skipped":1,"problem":null,"notes":[{"name":"IMG_0004.MOV"}]}',
    '{"status":"done","found":4,"already":1,"skipped":1,"problem":null,"notes":[{"name":"IMG_0004.MOV","reason":"Not a photo"}]}',
    '{"status":"done","found":4,"already":1,"skipped":1,"problem":null,"notes":[{"name":"IMG_0004.MOV","reason":"not_a_photo","size":1}]}',
    '{"status":"done","found":4,"already":1,"skipped":1,"problem":null,"notes":[],"added":9}'] LOOP
    PERFORM pg_temp.fails(format('SELECT public.finish_gallery_import(%L,%L,%L::jsonb)',token,hehe,bad),'22023','gallery_invalid');
  END LOOP;
  PERFORM pg_temp.fails(format('SELECT public.finish_gallery_import(%L,%L,%L::jsonb)',token,hehe,
    jsonb_build_object('status','done','found',4,'already',1,'skipped',1,'problem',NULL,'notes',jsonb_build_array(jsonb_build_object('name',repeat('n',201),'reason','not_a_photo')))),
    '22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.finish_gallery_import(%L,%L,%L::jsonb)',token,hehe,
    jsonb_build_object('status','done','found',60,'already',0,'skipped',51,'problem',NULL,
      'notes',(SELECT jsonb_agg(jsonb_build_object('name','file ' || n,'reason','not_a_photo')) FROM generate_series(1,51) n))),
    '22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.finish_gallery_import(%L,%L,%L::jsonb)',token,pg_temp.sid(1),done),'P0001','gallery_conflict');
  PERFORM pg_temp.ok(pg_temp.import_row(hehe) LIKE 'running | % | found none | already 0 | added 2 | skipped 0 | problem none | notes 0 | %| finished no','what was refused ended nothing');
  -- An import that was taken up again can be at work twice. Both runs are given numbers for the same file; it is shown once.
  given := public.reserve_gallery_import_photos(token,hehe,'[{"file":"FILE_hhhhhhhhhh03","full":1000,"thumb":100}]');
  PERFORM pg_temp.ok(given->'photos'->0->>'number'='69','the first run is given a number for the file');
  given := public.reserve_gallery_import_photos(token,hehe,'[{"file":"FILE_hhhhhhhhhh03","full":1000,"thumb":100},{"file":"FILE_hhhhhhhhhh05","full":1000,"thumb":100}]');
  PERFORM pg_temp.ok(given->'photos'->0->>'number'='70' AND given->'photos'->1->>'number'='71'
    AND pg_temp.held('hehe')='next 72 | shown 67 by 502,68 by 502 | on their way 69 by 502,70 by 502,71 by 502','the second run too: nobody holds the file yet');
  PERFORM pg_temp.ok(public.confirm_gallery_import_photos(token,hehe,'[{"number":69,"file":"FILE_hhhhhhhhhh03"}]',ARRAY[]::integer[])='{"status": "running", "added": 3}'::jsonb,
    'the first run''s photo is shown');
  PERFORM pg_temp.ok(public.confirm_gallery_import_photos(token,hehe,'[{"number":70,"file":"FILE_hhhhhhhhhh03"},{"number":71,"file":"FILE_hhhhhhhhhh05"}]',ARRAY[]::integer[])
    ='{"status": "running", "added": 4}'::jsonb,'the second run''s word counts one photo, not two');
  -- (Read in a statement of its own: what a visitor reads is read as of its statement's start.)
  PERFORM pg_temp.ok(pg_temp.held('hehe')='next 72 | shown 67 by 502,68 by 502,69 by 502,71 by 502 | on their way none'
    AND pg_temp.files('hehe')='FILE_hhhhhhhhhh01 is 67, FILE_hhhhhhhhhh02 is 68, FILE_hhhhhhhhhh03 is 69, FILE_hhhhhhhhhh05 is 71'
    AND (public.gallery_album('hehe')->>'photos')::integer=70,
    'a file that two runs of the importer both put is shown once');
  -- Done: the counts and the names of what was not added are kept for the album's page.
  PERFORM pg_temp.ok(public.finish_gallery_import(token,hehe,done::jsonb)='{"status": "done"}'::jsonb,'the import is done');
  PERFORM pg_temp.ok(pg_temp.import_row(hehe)
    ='done | folder FOLDER_hehe_00004 | key none | found 4 | already 1 | added 4 | skipped 1 | problem none | notes 1 | by 502 | started yes | finished yes','with what became of it');
  -- Ended twice is ended once: the second word changes nothing.
  PERFORM pg_temp.ok(public.finish_gallery_import(token,hehe,'{"status":"failed","found":0,"already":0,"skipped":0,"problem":"folder_unreadable","notes":[]}')='{"status": "done"}'::jsonb
    AND pg_temp.import_row(hehe) LIKE 'done | % | found 4 | %| problem none | %','an import that is over stays as it ended');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_import_photos(%L,%L,%L::jsonb)',token,hehe,'[{"file":"FILE_hhhhhhhhhh09","full":1000,"thumb":100}]'),'P0001','gallery_conflict');
END $$;
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(502);
DO $$
DECLARE one jsonb := public.list_gallery_imports(pg_temp.aid('hehe'))->'imports'->0;
BEGIN
  PERFORM pg_temp.ok(one->>'status'='done' AND one->>'found'='4' AND one->>'already'='1' AND one->>'added'='4' AND one->>'skipped'='1'
    AND one->'problem'='null'::jsonb AND one->'notes'='[{"name": "IMG_0004.MOV", "reason": "not_a_photo"}]'::jsonb
    AND one->>'can_stop'='false' AND one->>'finished_at' IS NOT NULL,'the album''s page reads how the import ended');
END $$;

-- ---- An import that is not heard of, and one whose asker may no longer add -------------------
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims','{}',true);
DO $$
DECLARE token text := pg_temp.token();
BEGIN
  PERFORM pg_temp.ok(public.claim_gallery_import(token)->>'import'=pg_temp.kept('nbh')::text,'the fourth import is taken');
  PERFORM pg_temp.ok(public.claim_gallery_import(token)->>'import'=pg_temp.kept('btg')::text,'and the fifth');
  PERFORM pg_temp.ok(public.claim_gallery_import(token) IS NULL AND public.gallery_import_waiting() IS FALSE,'then none waits: the importer is told so');
END $$;
RESET ROLE;
SELECT pg_temp.heard(pg_temp.kept('nbh'),interval '11 minutes'),pg_temp.heard(pg_temp.kept('btg'),interval '9 minutes');
SET LOCAL ROLE anon;
DO $$
DECLARE job jsonb; token text := pg_temp.token();
BEGIN
  PERFORM pg_temp.ok(public.gallery_import_waiting(),'an import that has not been heard of for eleven minutes waits again');
  job := public.claim_gallery_import(token);
  PERFORM pg_temp.ok(job->>'import'=pg_temp.kept('nbh')::text AND job->>'added'='0','it is taken up again');
  PERFORM pg_temp.ok(public.claim_gallery_import(token) IS NULL AND public.gallery_import_waiting() IS FALSE,
    'one that was heard of nine minutes ago is left to whoever has it');
END $$;
RESET ROLE;
-- 505 is no photographer any more; their import has not been heard of.
UPDATE public.profiles SET roles='{}' WHERE id=pg_temp.sid(505);
SELECT pg_temp.heard(pg_temp.kept('btg'),interval '11 minutes');
SET LOCAL ROLE anon;
DO $$ BEGIN
  PERFORM pg_temp.ok(public.claim_gallery_import(pg_temp.token()) IS NULL,'an import whose asker may no longer add photos is not taken');
  PERFORM pg_temp.ok(pg_temp.import_row(pg_temp.kept('btg'))
    ='failed | folder FOLDER_btg_000007 | key none | found none | already 0 | added 0 | skipped 0 | problem not_allowed | notes 0 | by 505 | started yes | finished yes',
    'it fails, and says why');
END $$;

-- ---- The limits a photographer's browser has --------------------------------------------------
DO $$
DECLARE nbh uuid := pg_temp.kept('nbh'); token text := pg_temp.token();
BEGIN
  -- Sixty of the asker's photos are on their way at a time, across albums and with what their own browser uploads.
  PERFORM public.reserve_gallery_import_photos(token,nbh,pg_temp.photos('FILE_nbh_a_',20));
  PERFORM public.reserve_gallery_import_photos(token,nbh,pg_temp.photos('FILE_nbh_b_',20));
  PERFORM public.reserve_gallery_import_photos(token,nbh,pg_temp.photos('FILE_nbh_c_',19));
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_import_photos(%L,%L,%L::jsonb)',token,nbh,pg_temp.photos('FILE_nbh_d_',2)),'P0001','gallery_too_many_uploads');
  PERFORM public.reserve_gallery_import_photos(token,nbh,pg_temp.photos('FILE_nbh_d_',1));
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_import_photos(%L,%L,%L::jsonb)',token,nbh,pg_temp.photos('FILE_nbh_e_',1)),'P0001','gallery_too_many_uploads');
  PERFORM pg_temp.ok(pg_temp.held('nbh') LIKE 'next 119 | shown none | on their way 59 by 502,%,118 by 502','sixty of the asker''s photos are on their way, and no more');
END $$;
RESET ROLE;
UPDATE public.gallery_albums SET next_number=9990 WHERE slug='nbh';
SET LOCAL ROLE anon;
DO $$ BEGIN
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_import_photos(%L,%L,%L::jsonb)',pg_temp.token(),pg_temp.kept('nbh'),pg_temp.photos('FILE_nbh_f_',11)),'P0001','gallery_full');
END $$;

-- ---- A folder that is imported again, a failure, and an album that goes -----------------------
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(502);
DO $$
DECLARE made jsonb;
BEGIN
  -- The tiger album's first import is over: another can be asked for. The page lists the latest first.
  made := public.request_gallery_import(pg_temp.aid('tiger'),'FOLDER_tiger_0001',NULL);
  PERFORM pg_temp.ok(jsonb_array_length(made->'imports')=2,'the album''s page lists both imports');
  PERFORM pg_temp.keep('tiger again',(SELECT (one.item->>'id')::uuid FROM jsonb_array_elements(made->'imports') one(item) WHERE one.item->>'status'='queued'));
END $$;
SELECT pg_temp.as_user(503);
DO $$
DECLARE draft jsonb; made jsonb;
BEGIN
  draft := public.save_gallery_album(NULL,NULL,'{"title":"Second album","played_on":"2026-12-06"}');
  made := public.request_gallery_import((draft->>'id')::uuid,'FOLDER_second_0008',NULL);
  PERFORM pg_temp.keep('second',(made->'imports'->0->>'id')::uuid);
END $$;
SELECT pg_temp.as_user(501);
DO $$ BEGIN
  -- An admin stops a photographer's import that waits.
  PERFORM pg_temp.ok(public.stop_gallery_import(pg_temp.kept('second'))->'imports'->0->>'status'='stopped','an admin stops an import that waits');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
SELECT pg_temp.asked(pg_temp.kept('tiger again'),interval '5 minutes');
SET LOCAL ROLE anon;
DO $$
DECLARE job jsonb; again uuid := pg_temp.kept('tiger again'); token text := pg_temp.token();
BEGIN
  job := public.claim_gallery_import(token);
  PERFORM pg_temp.ok(job->>'import'=again::text AND job->'files'='["FILE_aaaaaaaaaa01"]'::jsonb AND job->>'added'='0' AND job->'resource_key'='null'::jsonb,
    'the folder is imported again: the importer is told which of its files the album holds');
  PERFORM pg_temp.ok(public.progress_gallery_import(token,again,3,1)='{"status": "running"}'::jsonb,'three photos, one of them held');
  -- It fails: the album's page reads why.
  PERFORM pg_temp.ok(public.finish_gallery_import(token,again,'{"status":"failed","found":3,"already":1,"skipped":0,"problem":"folder_unreadable","notes":[]}')='{"status": "failed"}'::jsonb
    AND pg_temp.import_row(again)='failed | folder FOLDER_tiger_0001 | key none | found 3 | already 1 | added 0 | skipped 0 | problem folder_unreadable | notes 0 | by 502 | started yes | finished yes',
    'an import can fail, and says why');
  PERFORM pg_temp.ok(public.claim_gallery_import(token) IS NULL,'an import that was stopped while it waited is not taken');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
-- An album that is deleted takes its imports with it.
DO $$
DECLARE second uuid := pg_temp.aid('2026-12-06-second-album');
BEGIN
  PERFORM pg_temp.ok((SELECT count(*)=1 FROM public.gallery_imports i WHERE i.album_id=second),'the second draft has its import');
  DELETE FROM public.gallery_albums WHERE id=second;
  PERFORM pg_temp.ok((SELECT count(*)=0 FROM public.gallery_imports i WHERE i.id=pg_temp.kept('second')),'a deleted album''s imports go with it');
  PERFORM pg_temp.ok((SELECT count(*)=6 FROM public.gallery_imports) AND (SELECT count(*)=5 FROM public.gallery_import_files)
    AND (SELECT count(*)=1 FROM public.gallery_importer),'six imports and five remembered files are left, and the one token');
  PERFORM pg_temp.ok((SELECT count(*) FROM public.audit_log WHERE table_name IN ('gallery_imports','gallery_import_files','gallery_importer'))=0,
    'imports are not in the audit log: who asked is in the import''s own row');
  RAISE NOTICE '0022 gallery imports smoke passed; rolling back.';
END $$;
ROLLBACK;
