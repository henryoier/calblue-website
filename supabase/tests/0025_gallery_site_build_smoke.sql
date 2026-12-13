-- Owner-run ONLY on an idle disposable project with 0001–0025 installed and
-- every business table empty (at most one bootstrap admin account). The
-- gallery's two tables hold the albums of before, as 0019 lists them; no
-- address and no trigger token are set.
-- Synthetic JWT claims and roles; not real Auth or PostgREST. The token and
-- the address are invented. The address is on the database's own machine, at
-- a port where nothing listens: the requests this script makes are refused
-- there, and none leaves the machine.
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
  IF p_passed IS DISTINCT FROM true THEN RAISE EXCEPTION 'Site build smoke failed: %',p_label; END IF;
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
      RAISE EXCEPTION 'Site build smoke expected % / % from %, received % / %',
        p_state,p_message,p_statement,actual_state,actual_message;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'Site build smoke expected error % from %',p_state,p_statement;
END $$;
CREATE FUNCTION pg_temp.as_user(p_number integer,p_roles jsonb DEFAULT '[]') RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.sid(p_number),
    'role','authenticated','app_metadata',jsonb_build_object('roles',p_roles))::text,true);
END $$;
-- The invented token that starts the repository's workflows. It is in no other place.
CREATE FUNCTION pg_temp.token() RETURNS text LANGUAGE sql IMMUTABLE SECURITY INVOKER AS $$
  SELECT 'invented-trigger-token-for-tests-only-0003'::text
$$;
-- What the database wrote down about starting the build, in a few words.
CREATE FUNCTION pg_temp.asked() RETURNS text LANGUAGE sql SECURITY DEFINER AS $$
  SELECT coalesce((SELECT CASE WHEN t.asked_at IS NULL AND t.answered IS NULL THEN 'never asked'
                               WHEN t.asked_at IS NULL OR t.answered IS NULL THEN 'half written'
                               ELSE 'asked, answered ' || t.answered END
                     FROM public.gallery_site_build t),'no address')
$$;
-- As if the database had never asked.
CREATE FUNCTION pg_temp.forget() RETURNS void LANGUAGE sql SECURITY DEFINER AS $$
  UPDATE public.gallery_site_build SET asked_at=NULL,answered=NULL
$$;
-- As if the database had asked so many seconds ago, and had been answered so.
CREATE FUNCTION pg_temp.asked_ago(p_seconds integer,p_answered integer) RETURNS void LANGUAGE sql SECURITY DEFINER AS $$
  UPDATE public.gallery_site_build SET asked_at=now()-make_interval(secs=>p_seconds),answered=p_answered
$$;
-- How many seconds ago the database last asked, by the clock of this transaction.
CREATE FUNCTION pg_temp.asked_seconds() RETURNS integer LANGUAGE sql SECURITY DEFINER AS $$
  SELECT extract(epoch FROM now()-t.asked_at)::integer FROM public.gallery_site_build t
$$;
-- An album by its folder: its id, and the time of its last change, which a change must name.
CREATE FUNCTION pg_temp.aid(p_slug text) RETURNS uuid LANGUAGE sql SECURITY DEFINER AS $$
  SELECT a.id FROM public.gallery_albums a WHERE a.slug=p_slug
$$;
CREATE FUNCTION pg_temp.stamp(p_slug text) RETURNS timestamptz LANGUAGE sql SECURITY DEFINER AS $$
  SELECT a.updated_at FROM public.gallery_albums a WHERE a.slug=p_slug
$$;
-- A photo that has arrived, as the upload leaves it.
CREATE FUNCTION pg_temp.photo(p_slug text,p_number integer) RETURNS void LANGUAGE sql SECURITY DEFINER AS $$
  INSERT INTO public.gallery_photos(album_id,number,status,uploaded_by)
  SELECT a.id,p_number,'ready',a.created_by FROM public.gallery_albums a WHERE a.slug=p_slug
$$;
-- The album this script works with, changed by its photographer: the details that are given, the others as they are.
CREATE FUNCTION pg_temp.change(p_details jsonb) RETURNS jsonb LANGUAGE sql SECURITY INVOKER AS $$
  SELECT public.save_gallery_album(pg_temp.aid('2026-12-05-invented-build-album'),pg_temp.stamp('2026-12-05-invented-build-album'),
    jsonb_build_object('title','Invented build album','played_on','2026-12-05') || p_details)
$$;
CREATE FUNCTION pg_temp.publish(p_slug text,p_published boolean) RETURNS jsonb LANGUAGE sql SECURITY INVOKER AS $$
  SELECT public.set_gallery_album_published(pg_temp.aid(p_slug),pg_temp.stamp(p_slug),p_published)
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
    'gallery_import_trigger','gallery_site_build'] LOOP
    EXECUTE format('SELECT count(*) FROM public.%I',relation_name) INTO found_rows;
    PERFORM pg_temp.ok(found_rows=0,'empty scratch ' || relation_name);
  END LOOP;
  PERFORM pg_temp.ok(to_regprocedure('public.gallery_site_build_start()') IS NOT NULL
    AND to_regprocedure('public.gallery_album_site_build()') IS NOT NULL,'0025 installed');
  PERFORM pg_temp.ok((SELECT count(*)=19 AND bool_and(a.legacy) FROM public.gallery_albums a)
    AND (SELECT count(*)=1951 AND bool_and(p.status='ready') FROM public.gallery_photos p),
    'the gallery holds the albums of before, and nothing else');
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM vault.secrets s WHERE s.name='calblue_gallery_import_trigger_token'),'no token is set');
  -- Nobody but the database's owner starts the build, and no API role runs what the triggers run.
  PERFORM pg_temp.ok(NOT has_function_privilege('authenticated','public.gallery_site_build_start()','EXECUTE')
    AND NOT has_function_privilege('anon','public.gallery_site_build_start()','EXECUTE')
    AND NOT has_function_privilege('public','public.gallery_site_build_start()','EXECUTE')
    AND NOT has_function_privilege('authenticated','public.gallery_album_site_build()','EXECUTE')
    AND NOT has_function_privilege('anon','public.gallery_album_site_build()','EXECUTE')
    AND NOT has_function_privilege('public','public.gallery_album_site_build()','EXECUTE'),'no API role calls either function');
  -- No API role can read or write where the build is started, and row-level security is on.
  PERFORM pg_temp.ok(NOT has_table_privilege('anon','public.gallery_site_build','SELECT')
    AND NOT has_table_privilege('authenticated','public.gallery_site_build','SELECT')
    AND NOT has_table_privilege('authenticated','public.gallery_site_build','INSERT')
    AND NOT has_table_privilege('authenticated','public.gallery_site_build','UPDATE')
    AND NOT has_table_privilege('authenticated','public.gallery_site_build','DELETE')
    AND NOT has_table_privilege('anon','public.gallery_site_build','INSERT')
    AND (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid='public.gallery_site_build'::regclass),
    'no API role touches gallery_site_build');
  -- The two triggers: after a row of the albums is changed, and after one is deleted. Both are on.
  PERFORM pg_temp.ok((SELECT string_agg(t.tgname::text || ':' || t.tgtype::text || ':' || t.tgenabled::text || ':' || p.proname::text,' ' ORDER BY t.tgname)
                        FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_proc p ON p.oid=t.tgfoid
                       WHERE t.tgrelid='public.gallery_albums'::regclass AND NOT t.tgisinternal AND t.tgname LIKE 'gallery_albums_site_build%')
    ='gallery_albums_site_build:17:O:gallery_album_site_build gallery_albums_site_build_deleted:9:O:gallery_album_site_build',
    'two row triggers on the albums: after an update, and after a delete');
  -- The row holds an address of the web without a space, a branch's name, and an HTTP status.
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_site_build(url) VALUES ('ftp://127.0.0.1/start')$q$,'23514');
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_site_build(url) VALUES ('127.0.0.1:9/start')$q$,'23514');
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_site_build(url) VALUES ('http://127.0.0.1:9/a start')$q$,'23514');
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_site_build(url) VALUES ('http://')$q$,'23514');
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_site_build(url) VALUES ('http://127.0.0.1:9/' || repeat('a',282))$q$,'23514');
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_site_build(url) VALUES (NULL)$q$,'23502');
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_site_build(url,ref) VALUES ('http://127.0.0.1:9/start','a branch')$q$,'23514');
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_site_build(url,ref) VALUES ('http://127.0.0.1:9/start','')$q$,'23514');
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_site_build(url,answered) VALUES ('http://127.0.0.1:9/start',1000)$q$,'23514');
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_site_build(only_row,url) VALUES (false,'http://127.0.0.1:9/start')$q$,'23514');
  PERFORM pg_temp.ok(public.gallery_site_build_start() IS NULL AND pg_temp.asked()='no address','installed, no address is set and nothing is sent');
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon, authenticated',
    (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid=pg_my_temp_schema()));
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.sid(integer),pg_temp.ok(boolean,text),pg_temp.fails(text,text,text),
  pg_temp.as_user(integer,jsonb),pg_temp.token(),pg_temp.asked(),pg_temp.forget(),pg_temp.asked_ago(integer,integer),pg_temp.asked_seconds(),
  pg_temp.aid(text),pg_temp.stamp(text),pg_temp.photo(text,integer),pg_temp.change(jsonb),pg_temp.publish(text,boolean) TO anon,authenticated;

-- Accounts: 701 an admin; 702 and 703 photographers.
INSERT INTO auth.users(id,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
SELECT pg_temp.sid(account_number),'build-' || account_number || '@example.invalid','{}','{}',now(),now()
  FROM unnest(ARRAY[701,702,703]) account_number;
UPDATE public.profiles SET roles=ARRAY['admin'] WHERE id=pg_temp.sid(701);
UPDATE public.profiles SET roles=ARRAY['photographer'] WHERE id IN (pg_temp.sid(702),pg_temp.sid(703));

-- ---- No address is set: an album is published and changed as before, and nothing is asked ------
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(702);
DO $$
DECLARE made jsonb;
BEGIN
  made := public.save_gallery_album(NULL,NULL,'{"title":"Invented build album","played_on":"2026-12-05"}');
  PERFORM pg_temp.ok(made->>'slug'='2026-12-05-invented-build-album' AND made->>'published'='false','the photographer has a draft');
  PERFORM pg_temp.photo('2026-12-05-invented-build-album',1);
  PERFORM pg_temp.photo('2026-12-05-invented-build-album',2);
  made := pg_temp.publish('2026-12-05-invented-build-album',true);
  PERFORM pg_temp.ok(made->>'published'='true' AND pg_temp.asked()='no address','without an address the album is published, and nothing is asked');
  made := pg_temp.change('{"competition":"Invented League"}');
  PERFORM pg_temp.ok(made->>'competition'='Invented League' AND pg_temp.asked()='no address','and it is changed, and nothing is asked');
  -- No API role starts the build, runs what the triggers run, or reads or sets where the build is started.
  PERFORM pg_temp.fails('SELECT public.gallery_site_build_start()','42501');
  PERFORM pg_temp.fails('SELECT public.gallery_album_site_build()','42501');
  PERFORM pg_temp.fails('SELECT count(*) FROM public.gallery_site_build','42501');
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_site_build(url) VALUES ('http://127.0.0.1:9/start')$q$,'42501');
END $$;
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims','{}',true);
DO $$ BEGIN
  PERFORM pg_temp.fails('SELECT public.gallery_site_build_start()','42501');
  PERFORM pg_temp.fails('SELECT public.gallery_album_site_build()','42501');
  PERFORM pg_temp.fails('SELECT count(*) FROM public.gallery_site_build','42501');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);

-- ---- An address without a token, and a token without an address: nothing is sent --------------
INSERT INTO public.gallery_site_build(url) VALUES ('http://127.0.0.1:9/invented/build');
DO $$ BEGIN
  PERFORM pg_temp.ok(public.gallery_site_build_start() IS NULL AND pg_temp.asked()='never asked','an address without a token sends nothing');
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_site_build(url) VALUES ('http://127.0.0.1:9/another')$q$,'23505');
  PERFORM pg_temp.ok((SELECT t.ref='main' FROM public.gallery_site_build t),'the branch is main unless the row says otherwise');
END $$;
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(702);
DO $$ BEGIN
  PERFORM pg_temp.change('{"competition":"Invented League","credit":"Invented Studio"}');
  PERFORM pg_temp.ok(pg_temp.asked()='never asked','a change with an address and no token asks nothing');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
DELETE FROM public.gallery_site_build;
SELECT vault.create_secret(pg_temp.token(),'calblue_gallery_import_trigger_token') IS NOT NULL;
DO $$ BEGIN
  PERFORM pg_temp.ok(public.gallery_site_build_start() IS NULL AND pg_temp.asked()='no address','a token without an address sends nothing');
END $$;

-- ---- Both are set, and the address does not answer --------------------------------------------
INSERT INTO public.gallery_site_build(url) VALUES ('http://127.0.0.1:9/invented/build');
DO $$ BEGIN
  PERFORM pg_temp.ok(public.gallery_site_build_start()=0 AND pg_temp.asked()='asked, answered 0','an address that does not answer is written down as 0');
  -- An album of before is not built from the database: a change to one asks nothing.
  PERFORM pg_temp.forget();
  UPDATE public.gallery_albums SET title=title || ' (changed)',cover_number=1,published_at=NULL WHERE slug='tiger';
  UPDATE public.gallery_albums SET published_at=now() WHERE slug='tiger';
  PERFORM pg_temp.ok(pg_temp.asked()='never asked','a change to an album of before asks nothing');
END $$;
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(702);
DO $$
DECLARE made jsonb; step record;
BEGIN
  -- Saved as it is: nothing the site writes has changed, and nothing is asked.
  made := pg_temp.change('{"competition":"Invented League","credit":"Invented Studio"}');
  PERFORM pg_temp.ok(pg_temp.asked()='never asked','a published album that is saved as it is asks nothing');
  -- Each thing the site writes of a published album, changed by itself: the build is asked for, and the change stands.
  FOR step IN SELECT * FROM (VALUES
      ('its title','{"title":"Invented build album, retitled","competition":"Invented League","credit":"Invented Studio"}'::jsonb,'title','Invented build album, retitled'),
      ('its competition','{"title":"Invented build album, retitled","competition":"Invented Cup","credit":"Invented Studio"}'::jsonb,'competition','Invented Cup'),
      ('no competition','{"title":"Invented build album, retitled","credit":"Invented Studio"}'::jsonb,'competition',NULL),
      ('its day','{"title":"Invented build album, retitled","played_on":"2026-12-04","credit":"Invented Studio"}'::jsonb,'played_on','2026-12-04'),
      ('its cover','{"title":"Invented build album, retitled","played_on":"2026-12-04","credit":"Invented Studio","cover":2}'::jsonb,'cover','2'),
      ('its credit','{"title":"Invented build album, retitled","played_on":"2026-12-04","credit":"Other Studio"}'::jsonb,'credit_written','Other Studio'))
      AS given(label,details,field,expected) LOOP
    PERFORM pg_temp.forget();
    made := pg_temp.change(step.details);
    PERFORM pg_temp.ok(made->>step.field IS NOT DISTINCT FROM step.expected,'the change of ' || step.label || ' stands though the build could not be started');
    PERFORM pg_temp.ok(pg_temp.asked()='asked, answered 0','a published album''s change of ' || step.label || ' asks for the build');
  END LOOP;
  PERFORM pg_temp.ok(position(pg_temp.token() IN made::text)=0 AND position('127.0.0.1' IN made::text)=0,'the answer holds nothing of the token or of the address');
  -- A build that was started less than a minute ago has not read the albums yet: it is not asked for again.
  PERFORM pg_temp.asked_ago(10,204);
  made := pg_temp.change('{"title":"Invented build album","played_on":"2026-12-04","credit":"Other Studio"}');
  PERFORM pg_temp.ok(made->>'title'='Invented build album' AND pg_temp.asked()='asked, answered 204'
    AND pg_temp.asked_seconds()=10,'ten seconds after a build was started, a change asks for no other');
  PERFORM pg_temp.asked_ago(59,201);
  PERFORM pg_temp.change('{"title":"Invented build album","played_on":"2026-12-05","credit":"Other Studio"}');
  PERFORM pg_temp.ok(pg_temp.asked()='asked, answered 201' AND pg_temp.asked_seconds()=59,'nor after fifty-nine seconds');
  -- After a minute it is.
  PERFORM pg_temp.asked_ago(61,204);
  PERFORM pg_temp.change('{"title":"Invented build album","played_on":"2026-12-05","credit":"Invented Studio"}');
  PERFORM pg_temp.ok(pg_temp.asked()='asked, answered 0' AND pg_temp.asked_seconds()=0,'after a minute a change asks for the build again');
  -- A build that could not be started holds nothing back: the next change asks at once.
  FOR step IN SELECT * FROM (VALUES (0,'Studio A'),(401,'Studio B'),(500,'Studio C'),(199,'Studio D'),(300,'Studio E')) AS given(answered,credit) LOOP
    PERFORM pg_temp.asked_ago(10,step.answered);
    PERFORM pg_temp.change(jsonb_build_object('credit',step.credit));
    PERFORM pg_temp.ok(pg_temp.asked()='asked, answered 0' AND pg_temp.asked_seconds()=0,
      'ten seconds after an answer of ' || step.answered || ' a change asks again');
  END LOOP;
  -- Taken down, and published again: each asks for the build.
  PERFORM pg_temp.forget();
  made := pg_temp.publish('2026-12-05-invented-build-album',false);
  PERFORM pg_temp.ok(made->>'published'='false' AND pg_temp.asked()='asked, answered 0','taking the album down asks for the build');
  -- A draft is not on the site: its changes ask nothing.
  PERFORM pg_temp.forget();
  PERFORM pg_temp.change('{"title":"Invented build album, a draft again","competition":"Invented Cup","credit":"Studio F","cover":1}');
  PERFORM pg_temp.ok(pg_temp.asked()='never asked','a draft''s changes ask nothing');
  made := pg_temp.publish('2026-12-05-invented-build-album',true);
  PERFORM pg_temp.ok(made->>'published'='true' AND pg_temp.asked()='asked, answered 0','publishing it again asks for the build');
  -- Told twice that it is published: nothing changes, and nothing is asked.
  PERFORM pg_temp.forget();
  PERFORM pg_temp.publish('2026-12-05-invented-build-album',true);
  PERFORM pg_temp.ok(pg_temp.asked()='never asked','an album that is published already asks nothing when it is published again');
  -- A change that is refused asks nothing.
  PERFORM pg_temp.fails(format('SELECT public.save_gallery_album(%L,%L,%L)',pg_temp.aid('2026-12-05-invented-build-album'),
    pg_temp.stamp('2026-12-05-invented-build-album')-interval '1 second','{"title":"Stale","played_on":"2026-12-05"}'),'P0001','gallery_conflict');
  PERFORM pg_temp.fails(format('SELECT public.save_gallery_album(%L,%L,%L)',pg_temp.aid('2026-12-05-invented-build-album'),
    pg_temp.stamp('2026-12-05-invented-build-album'),'{"title":"","played_on":"2026-12-05"}'),'22023','gallery_invalid');
  PERFORM pg_temp.ok(pg_temp.asked()='never asked','a change that is refused asks nothing');
  -- A second album, a draft that is deleted: nothing is asked.
  made := public.save_gallery_album(NULL,NULL,'{"title":"Invented mistake","played_on":"2026-12-05"}');
  PERFORM public.delete_gallery_album((made->>'id')::uuid,(made->>'updated_at')::timestamptz);
  PERFORM pg_temp.ok(pg_temp.aid('2026-12-05-invented-mistake') IS NULL AND pg_temp.asked()='never asked','deleting a draft asks nothing');
END $$;
-- Another photographer may not change the album: refused, and nothing is asked.
SELECT pg_temp.as_user(703);
DO $$ BEGIN
  PERFORM pg_temp.fails(format('SELECT public.set_gallery_album_published(%L,%L,false)',pg_temp.aid('2026-12-05-invented-build-album'),
    pg_temp.stamp('2026-12-05-invented-build-album')),'42501','gallery_forbidden');
  PERFORM pg_temp.ok(pg_temp.asked()='never asked','who may not change the album asks nothing');
END $$;
-- An admin changes it: the build is asked for.
SELECT pg_temp.as_user(701);
DO $$
DECLARE made jsonb;
BEGIN
  made := public.save_gallery_album(pg_temp.aid('2026-12-05-invented-build-album'),pg_temp.stamp('2026-12-05-invented-build-album'),
    '{"title":"Invented build album, by an admin","played_on":"2026-12-05","competition":"Invented Cup"}');
  PERFORM pg_temp.ok(made->>'title'='Invented build album, by an admin' AND pg_temp.asked()='asked, answered 0','an admin''s change of a published album asks for the build');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);

-- ---- A published album that is deleted ----------------------------------------------------------
-- The app deletes an album only when it holds no photo. Here the photos are taken away by the database's
-- owner, and the album, still published, is deleted by its photographer.
DELETE FROM public.gallery_photos WHERE album_id=pg_temp.aid('2026-12-05-invented-build-album');
SELECT pg_temp.forget();
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(702);
DO $$ BEGIN
  PERFORM public.delete_gallery_album(pg_temp.aid('2026-12-05-invented-build-album'),pg_temp.stamp('2026-12-05-invented-build-album'));
  PERFORM pg_temp.ok(pg_temp.aid('2026-12-05-invented-build-album') IS NULL AND pg_temp.asked()='asked, answered 0','deleting a published album asks for the build');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);

-- ---- What the database keeps, and what it does not ---------------------------------------------
DO $$
BEGIN
  PERFORM pg_temp.ok((SELECT count(*)=1 AND bool_and(t.asked_at IS NOT NULL AND t.answered=0) FROM public.gallery_site_build t),
    'one row says when the database last asked, and how it was answered');
  PERFORM pg_temp.ok((SELECT position(pg_temp.token() IN t::text)=0 FROM public.gallery_site_build t)
    AND NOT EXISTS(SELECT 1 FROM public.gallery_albums a WHERE position(pg_temp.token() IN a::text)>0),
    'the token is in the Vault, and in no row of the gallery');
  PERFORM pg_temp.ok((SELECT count(*) FROM public.audit_log WHERE table_name='gallery_site_build')=0,
    'starting the build is not in the audit log');
  PERFORM pg_temp.ok((SELECT count(*)=19 AND bool_and(a.legacy) FROM public.gallery_albums a),'the albums of before are all there');
  -- The token is taken away: nothing is sent.
  DELETE FROM vault.secrets WHERE name='calblue_gallery_import_trigger_token';
  PERFORM pg_temp.forget();
  PERFORM pg_temp.ok(public.gallery_site_build_start() IS NULL AND pg_temp.asked()='never asked','without the token nothing is sent again');
  -- The address is taken away.
  DELETE FROM public.gallery_site_build;
  PERFORM pg_temp.ok(public.gallery_site_build_start() IS NULL AND pg_temp.asked()='no address','and without the address neither');
  RAISE NOTICE '0025 gallery site build smoke passed; rolling back.';
END $$;
ROLLBACK;
