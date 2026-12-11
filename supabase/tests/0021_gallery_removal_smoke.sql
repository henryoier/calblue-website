-- Owner-run ONLY on an idle disposable project with 0001–0021 installed and
-- every business table empty (at most one bootstrap admin account). The
-- gallery's two tables hold the albums of before, as 0019 lists them; no
-- bucket and no key are set.
-- Synthetic JWT claims and roles; not real Auth or PostgREST. The bucket and
-- its key are invented: no request leaves the database.
-- Run the WHOLE script through ROLLBACK. Never run on a member-data project.
BEGIN ISOLATION LEVEL READ COMMITTED;
SELECT set_config('request.jwt.claims','{}',true);
SELECT set_config('request.jwt.claim.sub','',true);
SELECT set_config('request.jwt.claim.role','',true);

CREATE FUNCTION pg_temp.sid(p_number integer) RETURNS uuid LANGUAGE sql SECURITY INVOKER AS $$
  SELECT ('c04b0000-0000-4000-8000-' || lpad(p_number::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.ok(p_passed boolean,p_label text) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  IF p_passed IS DISTINCT FROM true THEN RAISE EXCEPTION 'Removal smoke failed: %',p_label; END IF;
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
      RAISE EXCEPTION 'Removal smoke expected % / % from %, received % / %',
        p_state,p_message,p_statement,actual_state,actual_message;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'Removal smoke expected error % from %',p_state,p_statement;
END $$;
CREATE FUNCTION pg_temp.as_user(p_number integer,p_roles jsonb DEFAULT '[]') RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.sid(p_number),
    'role','authenticated','app_metadata',jsonb_build_object('roles',p_roles))::text,true);
END $$;
-- An album's id and version, read as this script's owner under any role.
CREATE FUNCTION pg_temp.aid(p_slug text) RETURNS uuid LANGUAGE sql SECURITY DEFINER AS $$
  SELECT a.id FROM public.gallery_albums a WHERE a.slug=p_slug
$$;
CREATE FUNCTION pg_temp.seen(p_slug text) RETURNS timestamptz LANGUAGE sql SECURITY DEFINER AS $$
  SELECT a.updated_at FROM public.gallery_albums a WHERE a.slug=p_slug
$$;
-- What the database holds for an album, in one line:
-- "next 6 | shown 1,3 | hidden 2 | on their way none | cover 3".
CREATE FUNCTION pg_temp.held(p_slug text) RETURNS text LANGUAGE sql SECURITY DEFINER AS $$
  SELECT 'next ' || a.next_number
      || ' | shown ' || coalesce((SELECT string_agg(p.number::text,',' ORDER BY p.number) FROM public.gallery_photos p
                                   WHERE p.album_id=a.id AND p.status='ready' AND NOT (a.legacy AND p.uploaded_by IS NULL)),'none')
      || ' | hidden ' || coalesce((SELECT string_agg(p.number::text,',' ORDER BY p.number) FROM public.gallery_photos p
                                    WHERE p.album_id=a.id AND p.status='removed'),'none')
      || ' | on their way ' || coalesce((SELECT string_agg(p.number::text,',' ORDER BY p.number) FROM public.gallery_photos p
                                          WHERE p.album_id=a.id AND p.status='pending'),'none')
      || ' | cover ' || coalesce(a.cover_number::text,'not chosen')
    FROM public.gallery_albums a WHERE a.slug=p_slug
$$;
-- Whether a link is exactly the one the signer gives for deleting that object, for fifteen
-- minutes from the moment the link itself names. (A client cannot call the signer.)
CREATE FUNCTION pg_temp.deletes(p_link text,p_object text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER AS $$
  SELECT p_link = public.gallery_delete_url(p_object,900,make_timestamptz(
      substr(d.stamp,1,4)::integer,substr(d.stamp,5,2)::integer,substr(d.stamp,7,2)::integer,
      substr(d.stamp,10,2)::integer,substr(d.stamp,12,2)::integer,substr(d.stamp,14,2)::double precision,'UTC'))
    FROM (SELECT substring(p_link FROM 'X-Amz-Date=([0-9]{8}T[0-9]{6})Z') AS stamp) d
$$;
-- How many rows an album's photos have, whatever their state.
CREATE FUNCTION pg_temp.photo_rows(p_slug text) RETURNS bigint LANGUAGE sql SECURITY DEFINER AS $$
  SELECT count(*) FROM public.gallery_photos p JOIN public.gallery_albums a ON a.id=p.album_id WHERE a.slug=p_slug
$$;
-- The audit log: how many entries, and the newest one about a photo, in one line.
CREATE FUNCTION pg_temp.logged() RETURNS bigint LANGUAGE sql SECURITY DEFINER AS $$
  SELECT count(*) FROM public.audit_log
$$;
CREATE FUNCTION pg_temp.last_removal() RETURNS text LANGUAGE sql SECURITY DEFINER AS $$
  SELECT l.action || ' ' || l.table_name || ' photo ' || split_part(l.row_id,'/',2) || ' of ' || (l.before->>'slug')
      || ' by ' || right(l.actor_id::text,3) || ', uploaded by ' || coalesce(right(l.before->>'uploaded_by',3),'nobody')
      || ', was ' || (l.before->>'status') || CASE WHEN l.after IS NULL THEN '' ELSE ', with an after' END
      || CASE WHEN split_part(l.row_id,'/',1)=(SELECT a.id::text FROM public.gallery_albums a WHERE a.slug=l.before->>'slug') THEN '' ELSE ', WRONG ALBUM' END
    FROM public.audit_log l WHERE l.table_name='gallery_photos' ORDER BY l.id DESC LIMIT 1
$$;
-- Put photos into an album as the caller: numbers are given, and all are said to have arrived.
CREATE FUNCTION pg_temp.upload(p_slug text,p_count integer) RETURNS integer[] LANGUAGE plpgsql SECURITY INVOKER AS $$
DECLARE given jsonb; numbers integer[];
BEGIN
  given := public.reserve_gallery_photos(pg_temp.aid(p_slug),
    (SELECT jsonb_agg(jsonb_build_object('full',1000,'thumb',100)) FROM generate_series(1,p_count)));
  SELECT array_agg((photo.item->>'number')::integer ORDER BY (photo.item->>'number')::integer) INTO numbers
    FROM jsonb_array_elements(given->'photos') AS photo(item);
  PERFORM public.confirm_gallery_photos(pg_temp.aid(p_slug),numbers,ARRAY[]::integer[]);
  RETURN numbers;
END $$;

DO $$
DECLARE relation_name text; found_rows bigint; signature text;
BEGIN
  PERFORM pg_temp.ok(current_user = pg_catalog.pg_get_userbyid(
    (SELECT relowner FROM pg_catalog.pg_class WHERE oid='public.profiles'::regclass)),'table owner session');
  PERFORM pg_temp.ok((SELECT count(*) FROM auth.users) IN (0,1),'zero or one scratch Auth account');
  FOREACH relation_name IN ARRAY ARRAY['players','venues','clubs','teams','competitions','games',
    'role_grants','competition_registrations','game_registrations','fee_schedules','billing_periods',
    'charges','payments','period_player_summaries','period_account_summaries','session_teams','session_guests',
    'photographer_requests','gallery_storage'] LOOP
    EXECUTE format('SELECT count(*) FROM public.%I',relation_name) INTO found_rows;
    PERFORM pg_temp.ok(found_rows=0,'empty scratch ' || relation_name);
  END LOOP;
  PERFORM pg_temp.ok(to_regprocedure('public.remove_gallery_photos(uuid,integer[])') IS NOT NULL,'0021 installed');
  PERFORM pg_temp.ok((SELECT count(*)=19 AND bool_and(a.legacy) AND bool_and(a.credit IS NULL) FROM public.gallery_albums a)
    AND (SELECT count(*)=1951 AND bool_and(p.status='ready') FROM public.gallery_photos p),
    'the gallery holds the albums of before, without a credit, and nothing else');
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM vault.secrets s WHERE s.name='calblue_gallery_storage_secret'),'no key is set');
  -- Signed-in accounts call the two new functions; no API role calls a helper, old or new.
  FOREACH signature IN ARRAY ARRAY['public.remove_gallery_photos(uuid,integer[])','public.forget_gallery_photos(uuid,integer[])',
    'public.save_gallery_album(uuid,timestamptz,jsonb)','public.list_gallery_photos(uuid)'] LOOP
    PERFORM pg_temp.ok(has_function_privilege('authenticated',signature,'EXECUTE')
      AND NOT has_function_privilege('anon',signature,'EXECUTE')
      AND NOT has_function_privilege('public',signature,'EXECUTE'),'signed-in accounts only: ' || signature);
  END LOOP;
  FOREACH signature IN ARRAY ARRAY['public.gallery_album_credit(uuid)','public.gallery_delete_url(text,integer,timestamptz)',
    'public.gallery_album_json(uuid)','public.gallery_album_managed(uuid)','public.gallery_signed_url(text,bigint,integer,timestamptz)'] LOOP
    PERFORM pg_temp.ok(NOT has_function_privilege('authenticated',signature,'EXECUTE')
      AND NOT has_function_privilege('anon',signature,'EXECUTE')
      AND NOT has_function_privilege('public',signature,'EXECUTE'),'no API role calls the helper ' || signature);
  END LOOP;
  -- What everyone could read before, everyone still reads.
  FOREACH signature IN ARRAY ARRAY['public.list_gallery_albums()','public.gallery_album(text)'] LOOP
    PERFORM pg_temp.ok(has_function_privilege('anon',signature,'EXECUTE') AND has_function_privilege('authenticated',signature,'EXECUTE'),
      'still for everyone: ' || signature);
  END LOOP;
  -- A photo is on its way, shown, or hidden while it is being removed: nothing else.
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_photos(album_id,number,status)
    SELECT a.id,9000,'gone' FROM public.gallery_albums a WHERE a.slug='tiger'$q$,'23514');
  -- The audit trigger of an album's details is there once, and now watches the credit.
  PERFORM pg_temp.ok((SELECT count(*)=1 AND bool_and(pg_get_triggerdef(t.oid) LIKE '%old.credit%new.credit%')
    FROM pg_catalog.pg_trigger t WHERE t.tgrelid='public.gallery_albums'::regclass AND t.tgname='audit_gallery_albums'),
    'the audit trigger watches the credit');
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon, authenticated',
    (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid=pg_my_temp_schema()));
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.sid(integer),pg_temp.ok(boolean,text),pg_temp.fails(text,text,text),
  pg_temp.as_user(integer,jsonb),pg_temp.aid(text),pg_temp.seen(text),pg_temp.held(text),
  pg_temp.deletes(text,text),pg_temp.photo_rows(text),pg_temp.logged(),pg_temp.last_removal(),pg_temp.upload(text,integer) TO anon,authenticated;

-- Accounts: 401 an admin; 402, 403, 405 and 406 photographers; 404 a member.
-- 402 has a name on the club's lists, 403 only the name of their account, 405 and 406 no name.
INSERT INTO auth.users(id,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
SELECT pg_temp.sid(account_number),'removal-' || account_number || '@example.invalid','{}','{}',now(),now()
  FROM unnest(ARRAY[401,402,403,404,405,406]) account_number;
UPDATE public.profiles SET roles=ARRAY['admin'] WHERE id=pg_temp.sid(401);
UPDATE public.profiles SET roles=ARRAY['photographer'] WHERE id IN (pg_temp.sid(402),pg_temp.sid(403),pg_temp.sid(405),pg_temp.sid(406));
UPDATE public.profiles SET display_name='Account Name Only' WHERE id=pg_temp.sid(402);
UPDATE public.profiles SET display_name='  Sam Invented ' WHERE id=pg_temp.sid(403);
INSERT INTO public.players(id,account_id,display_name) VALUES (pg_temp.sid(702),pg_temp.sid(402),'Pat Invented');

-- While no bucket and no key are set, no link that deletes is signed, and nothing is hidden.
DO $$ BEGIN
  PERFORM pg_temp.fails($q$SELECT public.gallery_delete_url('gallery/tiger/full/007.jpg',900,now())$q$,'P0001','gallery_storage_missing');
END $$;
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(401);
DO $$ BEGIN
  PERFORM pg_temp.fails(format('SELECT public.remove_gallery_photos(%L,ARRAY[135])',pg_temp.aid('tiger')),'P0001','gallery_storage_missing');
  PERFORM pg_temp.ok(pg_temp.held('tiger')='next 136 | shown none | hidden none | on their way none | cover 127'
    AND (public.gallery_album('tiger')->>'photos')::integer=135,'a removal that cannot be signed hides nothing');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
INSERT INTO public.gallery_storage(endpoint,bucket,access_key_id)
VALUES ('https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com','invented-bucket','INVENTEDACCESSKEY0001');
SELECT vault.create_secret('invented/secret+key/for/tests/only0000001','calblue_gallery_storage_secret') IS NOT NULL;

-- The signer gives exactly the links that the bucket's own tooling signs for deleting the same
-- object at the same moment (botocore's presigner; the expected links are recomputed by
-- tests/test_gallery_removal_artifacts.py). Then another kind of address: a store on this
-- machine, with a port and its own region.
DO $$ BEGIN
  PERFORM pg_temp.ok(public.gallery_delete_url('gallery/2026-12-05-invented-album/full/007.jpg',900,'2026-12-11 08:30:00+00')
    ='https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com/invented-bucket/gallery/2026-12-05-invented-album/full/007.jpg?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=INVENTEDACCESSKEY0001%2F20261211%2Fauto%2Fs3%2Faws4_request&X-Amz-Date=20261211T083000Z&X-Amz-Expires=900&X-Amz-SignedHeaders=host&X-Amz-Signature=5f134e09d3b58b0feda336700dc9d9def6719422475f35b6ebc9a40efd72efd1',
    'the link that deletes a full-size photo is signed as the bucket''s own tooling signs it');
  PERFORM pg_temp.ok(public.gallery_delete_url('gallery/tiger/thumb/1000.jpg',900,'2026-12-11 08:30:00+00')
    ='https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com/invented-bucket/gallery/tiger/thumb/1000.jpg?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=INVENTEDACCESSKEY0001%2F20261211%2Fauto%2Fs3%2Faws4_request&X-Amz-Date=20261211T083000Z&X-Amz-Expires=900&X-Amz-SignedHeaders=host&X-Amz-Signature=8b4b597bc1f4a4a469435b59cdf395adc30eee259d07b4e0a5af6f462d43dbff',
    'the link that deletes a small copy is signed as the bucket''s own tooling signs it');
  -- The link is for that object, that moment and that duration: another of any of them is another link.
  PERFORM pg_temp.ok(public.gallery_delete_url('gallery/tiger/thumb/1001.jpg',900,'2026-12-11 08:30:00+00')
      NOT LIKE '%8b4b597bc1f4a4a469435b59cdf395adc30eee259d07b4e0a5af6f462d43dbff'
    AND public.gallery_delete_url('gallery/tiger/full/1000.jpg',900,'2026-12-11 08:30:00+00')
      NOT LIKE '%8b4b597bc1f4a4a469435b59cdf395adc30eee259d07b4e0a5af6f462d43dbff'
    AND public.gallery_delete_url('gallery/tiger/thumb/1000.jpg',900,'2026-12-11 08:30:01+00')
      NOT LIKE '%8b4b597bc1f4a4a469435b59cdf395adc30eee259d07b4e0a5af6f462d43dbff'
    AND public.gallery_delete_url('gallery/tiger/thumb/1000.jpg',899,'2026-12-11 08:30:00+00')
      NOT LIKE '%8b4b597bc1f4a4a469435b59cdf395adc30eee259d07b4e0a5af6f462d43dbff',
    'another object, moment or duration is another signature');
  -- A link that deletes is not a link that puts: the same object and moment give another signature.
  PERFORM pg_temp.ok(right(public.gallery_delete_url('gallery/tiger/thumb/1000.jpg',900,'2026-12-11 08:30:00+00'),64)
    <> right(public.gallery_signed_url('gallery/tiger/thumb/1000.jpg',98765,900,'2026-12-11 08:30:00+00'),64),
    'a link that deletes cannot put, and a link that puts cannot delete');
  -- What is not a photo of the gallery, or a duration, is not signed.
  PERFORM pg_temp.fails($q$SELECT public.gallery_delete_url('other/file.jpg',900,now())$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_delete_url('gallery/tiger/full/007.png',900,now())$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_delete_url('gallery/Tiger/full/007.jpg',900,now())$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_delete_url('gallery/tiger/raw/007.jpg',900,now())$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_delete_url('gallery/tiger/full/7.jpg',900,now())$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_delete_url('gallery/tiger/full/',900,now())$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_delete_url('gallery/tiger',900,now())$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_delete_url('gallery/../other/full/007.jpg',900,now())$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_delete_url('gallery/tiger/full/007.jpg?x=1',900,now())$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_delete_url(NULL,900,now())$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_delete_url('gallery/tiger/full/007.jpg',0,now())$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_delete_url('gallery/tiger/full/007.jpg',3601,now())$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_delete_url('gallery/tiger/full/007.jpg',NULL,now())$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_delete_url('gallery/tiger/full/007.jpg',900,NULL)$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_delete_url('gallery/tiger/full/007.jpg',900,'infinity')$q$,'22023','gallery_invalid');
END $$;
UPDATE public.gallery_storage SET endpoint='http://localhost:9000',bucket='calblue-e2e',region='us-east-1',access_key_id='minioadmin';
SELECT vault.update_secret((SELECT s.id FROM vault.secrets s WHERE s.name='calblue_gallery_storage_secret'),'minioadmin') IS NULL;
DO $$ BEGIN
  PERFORM pg_temp.ok(public.gallery_delete_url('gallery/tiger/full/136.jpg',900,'2026-12-11 08:30:00+00')
    ='http://localhost:9000/calblue-e2e/gallery/tiger/full/136.jpg?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=minioadmin%2F20261211%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20261211T083000Z&X-Amz-Expires=900&X-Amz-SignedHeaders=host&X-Amz-Signature=afff18a73956cc8aa85a6fb12e9538195da0008264a9d3bf6f2196a422b3a3fb',
    'a store with a port and its own region is signed for as well');
END $$;
UPDATE public.gallery_storage SET endpoint='https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com',bucket='invented-bucket',
  region='auto',access_key_id='INVENTEDACCESSKEY0001';
SELECT vault.update_secret((SELECT s.id FROM vault.secrets s WHERE s.name='calblue_gallery_storage_secret'),
  'invented/secret+key/for/tests/only0000001') IS NULL;

-- A visitor is given nothing new. A member neither, whatever their token says.
SET LOCAL ROLE anon;
DO $$ BEGIN
  PERFORM pg_temp.fails(format('SELECT public.remove_gallery_photos(%L,ARRAY[1])',pg_temp.aid('tiger')),'42501');
  PERFORM pg_temp.fails(format('SELECT public.forget_gallery_photos(%L,ARRAY[1])',pg_temp.aid('tiger')),'42501');
  PERFORM pg_temp.fails($q$SELECT public.gallery_delete_url('gallery/tiger/full/007.jpg',900,now())$q$,'42501');
  PERFORM pg_temp.fails(format('SELECT public.gallery_album_credit(%L)',pg_temp.aid('tiger')),'42501');
  -- The albums of before have no credit: nobody uploaded their photos here.
  PERFORM pg_temp.ok(public.gallery_album('tiger') ? 'credit' AND public.gallery_album('tiger')->'credit'='null'::jsonb
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.list_gallery_albums()) listed(album) WHERE listed.album->'credit'<>'null'::jsonb)
    AND jsonb_array_length(public.list_gallery_albums())=19,'a visitor reads the albums of before, each without a credit');
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(404,'["admin","photographer"]');
DO $$ BEGIN
  PERFORM pg_temp.fails(format('SELECT public.remove_gallery_photos(%L,ARRAY[1])',pg_temp.aid('tiger')),'42501','gallery_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.forget_gallery_photos(%L,ARRAY[1])',pg_temp.aid('tiger')),'42501','gallery_forbidden');
  PERFORM pg_temp.fails($q$SELECT public.gallery_delete_url('gallery/tiger/full/007.jpg',900,now())$q$,'42501');
  PERFORM pg_temp.ok(pg_temp.held('tiger')='next 136 | shown none | hidden none | on their way none | cover 127','a forged token hides nothing');
END $$;

-- A photographer makes an album and puts three photos into it. Its credit is the name they
-- have on the club's lists, which goes before the name of their account.
SELECT pg_temp.as_user(402);
DO $$
DECLARE made jsonb; album uuid;
BEGIN
  made := public.save_gallery_album(NULL,NULL,'{"title":"Invented album","played_on":"2026-12-05"}');
  album := (made->>'id')::uuid;
  PERFORM pg_temp.ok(made ? 'credit' AND made->'credit'='null'::jsonb AND made ? 'credit_written' AND made->'credit_written'='null'::jsonb,
    'a new album without photos has no credit yet');
  PERFORM pg_temp.ok(pg_temp.upload('2026-12-05-invented-album',3)=ARRAY[1,2,3],'three photos');
  made := public.set_gallery_album_published(album,pg_temp.seen('2026-12-05-invented-album'),true);
  PERFORM pg_temp.ok(made->>'credit'='Pat Invented' AND made->'credit_written'='null'::jsonb AND made->>'published'='true',
    'the album''s credit is its photographer''s name on the club''s lists');
END $$;
-- Another photographer adds two photos; and two who have no name add one each.
SELECT pg_temp.as_user(403);
DO $$ BEGIN PERFORM pg_temp.ok(pg_temp.upload('2026-12-05-invented-album',2)=ARRAY[4,5],'two more photos, by another photographer'); END $$;
SELECT pg_temp.as_user(405);
DO $$ BEGIN PERFORM pg_temp.ok(pg_temp.upload('2026-12-05-invented-album',1)=ARRAY[6],'one by a photographer without a name'); END $$;
SELECT pg_temp.as_user(406);
DO $$ BEGIN PERFORM pg_temp.ok(pg_temp.upload('2026-12-05-invented-album',1)=ARRAY[7],'and one by another'); END $$;
RESET ROLE;
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims','{}',true);
DO $$
DECLARE seen jsonb := public.gallery_album('2026-12-05-invented-album');
BEGIN
  PERFORM pg_temp.ok(seen->>'credit'='Pat Invented, Sam Invented' AND seen->'numbers'='[1, 2, 3, 4, 5, 6, 7]'::jsonb AND NOT seen ? 'credit_written',
    'a visitor reads who the photos are by: whoever uploaded first is named first, and who has no name is not named');
  PERFORM pg_temp.ok(public.list_gallery_albums()->0->>'credit'='Pat Invented, Sam Invented' AND jsonb_array_length(public.list_gallery_albums())=20,
    'and the list of albums says the same');
END $$;
RESET ROLE;

-- Who may remove which photo: a photographer their own, an admin every one.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(402);
DO $$
DECLARE listed jsonb := public.list_gallery_photos(pg_temp.aid('2026-12-05-invented-album'));
BEGIN
  PERFORM pg_temp.ok((SELECT string_agg((photo.item->>'number') || CASE WHEN (photo.item->>'removable')::boolean THEN ' yes' ELSE ' no' END
      || CASE WHEN (photo.item->>'mine')::boolean THEN ' mine' ELSE '' END,', ' ORDER BY (photo.item->>'number')::integer)
      FROM jsonb_array_elements(listed->'photos') photo(item))='1 yes mine, 2 yes mine, 3 yes mine, 4 no, 5 no, 6 no, 7 no'
    AND listed->'removing'='[]'::jsonb AND (SELECT count(*) FROM jsonb_object_keys(listed))=5,
    'a photographer may remove their own photos, and no other');
END $$;
SELECT pg_temp.as_user(401);
DO $$
DECLARE listed jsonb := public.list_gallery_photos(pg_temp.aid('2026-12-05-invented-album'));
BEGIN
  PERFORM pg_temp.ok((SELECT bool_and((photo.item->>'removable')::boolean) AND NOT bool_or((photo.item->>'mine')::boolean) AND count(*)=7
      FROM jsonb_array_elements(listed->'photos') photo(item)),'an admin may remove every photo, their own or not');
  listed := public.list_gallery_photos(pg_temp.aid('tiger'));
  PERFORM pg_temp.ok((SELECT bool_and((photo.item->>'removable')::boolean) AND count(*)=135 FROM jsonb_array_elements(listed->'photos') photo(item)),
    'and every photo of an album of before');
END $$;

-- What is not one to twenty numbers of photos, each once, is refused, and hides nothing.
SELECT pg_temp.as_user(402);
DO $$
DECLARE album uuid := pg_temp.aid('2026-12-05-invented-album'); kind text;
BEGIN
  FOREACH kind IN ARRAY ARRAY['remove_gallery_photos','forget_gallery_photos'] LOOP
    PERFORM pg_temp.fails(format('SELECT public.%I(%L,ARRAY[]::integer[])',kind,album),'22023','gallery_invalid');
    PERFORM pg_temp.fails(format('SELECT public.%I(%L,NULL)',kind,album),'22023','gallery_invalid');
    PERFORM pg_temp.fails(format('SELECT public.%I(NULL,ARRAY[1])',kind),'22023','gallery_invalid');
    PERFORM pg_temp.fails(format('SELECT public.%I(%L,ARRAY[1,1])',kind,album),'22023','gallery_invalid');
    PERFORM pg_temp.fails(format('SELECT public.%I(%L,ARRAY[0])',kind,album),'22023','gallery_invalid');
    PERFORM pg_temp.fails(format('SELECT public.%I(%L,ARRAY[10000])',kind,album),'22023','gallery_invalid');
    PERFORM pg_temp.fails(format('SELECT public.%I(%L,ARRAY[1,NULL])',kind,album),'22023','gallery_invalid');
    PERFORM pg_temp.fails(format('SELECT public.%I(%L,ARRAY[[1,2],[3,4]])',kind,album),'22023','gallery_invalid');
    PERFORM pg_temp.fails(format('SELECT public.%I(%L,(SELECT array_agg(n) FROM generate_series(1,21) n))',kind,album),'22023','gallery_invalid');
    -- An album that is not there; a number that is no photo of the album.
    PERFORM pg_temp.fails(format('SELECT public.%I(%L,ARRAY[1])',kind,pg_temp.sid(999)),'P0001','gallery_conflict');
    PERFORM pg_temp.fails(format('SELECT public.%I(%L,ARRAY[99])',kind,album),'P0001','gallery_conflict');
    PERFORM pg_temp.fails(format('SELECT public.%I(%L,ARRAY[1,99])',kind,album),'P0001','gallery_conflict');
  END LOOP;
  -- Somebody else's photo, alone or beside one's own.
  PERFORM pg_temp.fails(format('SELECT public.remove_gallery_photos(%L,ARRAY[4])',album),'42501','gallery_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.remove_gallery_photos(%L,ARRAY[1,4])',album),'42501','gallery_forbidden');
  -- A photo of an album of before is not a photographer's to remove.
  PERFORM pg_temp.fails(format('SELECT public.remove_gallery_photos(%L,ARRAY[135])',pg_temp.aid('tiger')),'42501','gallery_forbidden');
  -- A photo that is shown is not one whose removal can be finished.
  PERFORM pg_temp.fails(format('SELECT public.forget_gallery_photos(%L,ARRAY[1])',album),'P0001','gallery_conflict');
  PERFORM pg_temp.ok(pg_temp.held('2026-12-05-invented-album')='next 8 | shown 1,2,3,4,5,6,7 | hidden none | on their way none | cover not chosen'
    AND pg_temp.held('tiger')='next 136 | shown none | hidden none | on their way none | cover 127','a refused call hid nothing');
END $$;

-- The photographer removes photo 2. It is hidden at once, the removal is written down, and
-- the answer has a link for each of the photo's two objects.
DO $$
DECLARE album uuid := pg_temp.aid('2026-12-05-invented-album'); given jsonb; before_log bigint := pg_temp.logged();
  before_seen timestamptz := pg_temp.seen('2026-12-05-invented-album');
BEGIN
  given := public.remove_gallery_photos(album,ARRAY[2]);
  PERFORM pg_temp.ok(given->>'seconds'='900' AND jsonb_array_length(given->'photos')=1 AND given->'photos'->0->>'number'='2'
    AND (SELECT count(*) FROM jsonb_object_keys(given))=3 AND (SELECT count(*) FROM jsonb_object_keys(given->'photos'->0))=3,
    'the answer names the photo, and how long its links are good');
  PERFORM pg_temp.ok(pg_temp.deletes(given->'photos'->0->>'full','gallery/2026-12-05-invented-album/full/002.jpg')
    AND pg_temp.deletes(given->'photos'->0->>'thumb','gallery/2026-12-05-invented-album/thumb/002.jpg'),
    'each link is the signer''s, for deleting that one object, for fifteen minutes');
  PERFORM pg_temp.ok(NOT pg_temp.deletes(given->'photos'->0->>'full','gallery/2026-12-05-invented-album/full/001.jpg')
    AND NOT pg_temp.deletes(given->'photos'->0->>'full','gallery/2026-12-05-invented-album/thumb/002.jpg'),'and for no other object');
  PERFORM pg_temp.ok(given::text NOT LIKE '%invented/secret%' AND given::text NOT LIKE '%tests/only%'
    AND given->'photos'->0->>'full' LIKE '%X-Amz-Credential=INVENTEDACCESSKEY0001\%2F%&X-Amz-SignedHeaders=host&X-Amz-Signature=%',
    'a link carries the key''s id and a signature, and not the key');
  PERFORM pg_temp.ok(abs(extract(epoch FROM clock_timestamp() - to_timestamp(substring(given->'photos'->0->>'full' FROM 'X-Amz-Date=([0-9]{8}T[0-9]{6})Z'),
    'YYYYMMDD"T"HH24MISS')::timestamp AT TIME ZONE 'UTC')) < 120,'the links are signed at the moment they are asked for');
  PERFORM pg_temp.ok(given->'album'->>'photos'='6' AND given->'album'->>'cover'='1'
    AND pg_temp.held('2026-12-05-invented-album')='next 8 | shown 1,3,4,5,6,7 | hidden 2 | on their way none | cover not chosen',
    'the photo is hidden at once: the album has six photos');
  PERFORM pg_temp.ok(pg_temp.logged()=before_log+1
    AND pg_temp.last_removal()='delete gallery_photos photo 2 of 2026-12-05-invented-album by 402, uploaded by 402, was ready',
    'the audit log says who removed which photo, and whose it was');
  PERFORM pg_temp.ok(pg_temp.seen('2026-12-05-invented-album')=before_seen,'removing a photo that is not the cover is no change of the album''s details');
END $$;
-- (Read in statements of their own: a list read in the statement that changes it would see what was there before.)
DO $$
DECLARE listed jsonb := public.list_gallery_photos(pg_temp.aid('2026-12-05-invented-album'));
BEGIN
  PERFORM pg_temp.ok((SELECT string_agg(photo.item->>'number',',' ORDER BY (photo.item->>'number')::integer)
      FROM jsonb_array_elements(listed->'photos') photo(item))='1,3,4,5,6,7' AND listed->'removing'='[2]'::jsonb,
    'the photographer''s list no longer shows it, and names it as a removal to finish');
END $$;
SELECT pg_temp.as_user(403);
DO $$ BEGIN
  PERFORM pg_temp.ok(public.list_gallery_photos(pg_temp.aid('2026-12-05-invented-album'))->'removing'='[]'::jsonb,
    'another photographer is not told about a removal that is not theirs to finish');
  PERFORM pg_temp.fails(format('SELECT public.forget_gallery_photos(%L,ARRAY[2])',pg_temp.aid('2026-12-05-invented-album')),'P0001','gallery_conflict');
  PERFORM pg_temp.fails(format('SELECT public.remove_gallery_photos(%L,ARRAY[2])',pg_temp.aid('2026-12-05-invented-album')),'42501','gallery_forbidden');
END $$;
SELECT pg_temp.as_user(401);
DO $$ BEGIN
  PERFORM pg_temp.ok(public.list_gallery_photos(pg_temp.aid('2026-12-05-invented-album'))->'removing'='[2]'::jsonb,'an admin is told');
END $$;
RESET ROLE;
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims','{}',true);
DO $$ BEGIN
  PERFORM pg_temp.ok(public.gallery_album('2026-12-05-invented-album')->'numbers'='[1, 3, 4, 5, 6, 7]'::jsonb
    AND public.gallery_album('2026-12-05-invented-album')->>'photos'='6','a visitor no longer gets the photo');
END $$;
RESET ROLE;

-- Asking again, before the files are deleted, gives links again and writes nothing more down.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(402);
DO $$
DECLARE album uuid := pg_temp.aid('2026-12-05-invented-album'); given jsonb; before_log bigint := pg_temp.logged();
BEGIN
  given := public.remove_gallery_photos(album,ARRAY[2]);
  PERFORM pg_temp.ok(pg_temp.deletes(given->'photos'->0->>'thumb','gallery/2026-12-05-invented-album/thumb/002.jpg')
    AND pg_temp.logged()=before_log AND pg_temp.held('2026-12-05-invented-album') LIKE '% | shown 1,3,4,5,6,7 | hidden 2 | %',
    'a removal that was started is given its links again, and is written down once');
  -- A photo that is shown and one whose removal was started, together.
  given := public.remove_gallery_photos(album,ARRAY[3,2]);
  PERFORM pg_temp.ok(given->'photos'->0->>'number'='2' AND given->'photos'->1->>'number'='3' AND pg_temp.logged()=before_log+1
    AND pg_temp.last_removal()='delete gallery_photos photo 3 of 2026-12-05-invented-album by 402, uploaded by 402, was ready',
    'two at once come back in order; only the one that was shown is written down');
END $$;
-- Finishing: the rows go. A number that went is not given again.
DO $$
DECLARE album uuid := pg_temp.aid('2026-12-05-invented-album'); done jsonb; before_log bigint := pg_temp.logged();
BEGIN
  done := public.forget_gallery_photos(album,ARRAY[3,2]);
  PERFORM pg_temp.ok(done->'forgotten'='[2, 3]'::jsonb AND done->'album'->>'photos'='5' AND (SELECT count(*) FROM jsonb_object_keys(done))=2,
    'finishing answers with the numbers and the album');
  PERFORM pg_temp.ok(pg_temp.held('2026-12-05-invented-album')='next 8 | shown 1,4,5,6,7 | hidden none | on their way none | cover not chosen'
    AND pg_temp.logged()=before_log,'the rows are gone, and finishing writes nothing more down');
  PERFORM pg_temp.fails(format('SELECT public.forget_gallery_photos(%L,ARRAY[2])',album),'P0001','gallery_conflict');
  PERFORM pg_temp.fails(format('SELECT public.remove_gallery_photos(%L,ARRAY[2])',album),'P0001','gallery_conflict');
  PERFORM pg_temp.ok(pg_temp.upload('2026-12-05-invented-album',1)=ARRAY[8],'the next photo is number 8: a number that went is not given again');
END $$;
DO $$ BEGIN
  PERFORM pg_temp.ok(public.list_gallery_photos(pg_temp.aid('2026-12-05-invented-album'))->'removing'='[]'::jsonb,'nothing is left to finish');
END $$;

-- The cover. The photographer chooses photo 8 as cover and then removes it: the album shows
-- its first photo again, and that is a change of the album, written down as one.
DO $$
DECLARE album uuid := pg_temp.aid('2026-12-05-invented-album'); saved jsonb; given jsonb; before_log bigint; before_seen timestamptz;
BEGIN
  saved := public.save_gallery_album(album,pg_temp.seen('2026-12-05-invented-album'),
    '{"title":"Invented album","played_on":"2026-12-05","cover":8}');
  PERFORM pg_temp.ok(saved->>'cover'='8' AND pg_temp.held('2026-12-05-invented-album') LIKE '% | cover 8','photo 8 is the cover');
  before_log := pg_temp.logged(); before_seen := pg_temp.seen('2026-12-05-invented-album');
  given := public.remove_gallery_photos(album,ARRAY[8]);
  PERFORM pg_temp.ok(given->'album'->>'cover'='1' AND pg_temp.held('2026-12-05-invented-album')='next 9 | shown 1,4,5,6,7 | hidden 8 | on their way none | cover not chosen'
    AND pg_temp.seen('2026-12-05-invented-album')>before_seen AND (given->'album'->>'updated_at')::timestamptz=pg_temp.seen('2026-12-05-invented-album'),
    'an album whose cover is removed shows its first photo, and has a new version');
  PERFORM pg_temp.ok(pg_temp.logged()=before_log+2,'the removal and the change of cover are both written down');
  -- A photo that is hidden cannot be chosen as cover.
  PERFORM pg_temp.fails(format('SELECT public.save_gallery_album(%L,%L,%L)',album,pg_temp.seen('2026-12-05-invented-album'),
    '{"title":"Invented album","played_on":"2026-12-05","cover":8}'),'22023','gallery_invalid');
  PERFORM public.forget_gallery_photos(album,ARRAY[8]);
END $$;

-- A published album keeps a photo. The other photographers remove theirs; the last one stays
-- until the album is taken down.
SELECT pg_temp.as_user(403);
DO $$
DECLARE album uuid := pg_temp.aid('2026-12-05-invented-album');
BEGIN
  PERFORM public.remove_gallery_photos(album,ARRAY[4,5]);
  PERFORM public.forget_gallery_photos(album,ARRAY[4,5]);
END $$;
-- A photographer whose role is taken away removes nothing, not even their own photo. An admin does.
RESET ROLE;
UPDATE public.profiles SET roles='{}' WHERE id=pg_temp.sid(405);
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(405,'["photographer"]');
DO $$ BEGIN
  PERFORM pg_temp.fails(format('SELECT public.remove_gallery_photos(%L,ARRAY[6])',pg_temp.aid('2026-12-05-invented-album')),'42501','gallery_forbidden');
END $$;
-- An account that is deleted leaves its photos behind, as nobody's: an admin removes them.
RESET ROLE;
DELETE FROM auth.users WHERE id=pg_temp.sid(406);
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(401);
DO $$
DECLARE album uuid := pg_temp.aid('2026-12-05-invented-album'); given jsonb;
BEGIN
  given := public.remove_gallery_photos(album,ARRAY[6,7]);
  PERFORM pg_temp.ok(pg_temp.last_removal()='delete gallery_photos photo 7 of 2026-12-05-invented-album by 401, uploaded by nobody, was ready'
    AND given->'album'->>'photos'='1' AND given->'album'->>'credit'='Pat Invented',
    'an admin removes a former photographer''s photo and a deleted account''s photo; the credit follows the photos that are left');
  PERFORM public.forget_gallery_photos(album,ARRAY[6,7]);
  -- The last photo of a published album stays, for an admin too.
  PERFORM pg_temp.fails(format('SELECT public.remove_gallery_photos(%L,ARRAY[1])',album),'P0001','gallery_last_photo');
  PERFORM pg_temp.ok(pg_temp.held('2026-12-05-invented-album')='next 9 | shown 1 | hidden none | on their way none | cover not chosen',
    'the last photo of a published album is not removed');
END $$;
SELECT pg_temp.as_user(402);
DO $$
DECLARE album uuid := pg_temp.aid('2026-12-05-invented-album'); given jsonb;
BEGIN
  PERFORM pg_temp.fails(format('SELECT public.remove_gallery_photos(%L,ARRAY[1])',album),'P0001','gallery_last_photo');
  PERFORM public.set_gallery_album_published(album,pg_temp.seen('2026-12-05-invented-album'),false);
  given := public.remove_gallery_photos(album,ARRAY[1]);
  PERFORM pg_temp.ok(given->'album'->>'photos'='0' AND given->'album'->'cover'='null'::jsonb AND given->'album'->'credit'='null'::jsonb,
    'taken down, the album gives up its last photo: no photo, no cover, no credit');
  -- An album with a removal still to finish cannot be published, and cannot be deleted.
  PERFORM pg_temp.fails(format('SELECT public.set_gallery_album_published(%L,%L,true)',album,pg_temp.seen('2026-12-05-invented-album')),'P0001','gallery_empty');
  PERFORM pg_temp.fails(format('SELECT public.delete_gallery_album(%L,%L)',album,pg_temp.seen('2026-12-05-invented-album')),'P0001','gallery_not_empty');
  PERFORM public.forget_gallery_photos(album,ARRAY[1]);
  PERFORM pg_temp.ok(public.delete_gallery_album(album,pg_temp.seen('2026-12-05-invented-album'))=album,'once the removal is finished the album can be deleted');
END $$;

-- Somebody else's draft is no album at all: nothing of it is removed, and nothing finished.
DO $$ BEGIN
  PERFORM pg_temp.ok(public.save_gallery_album(NULL,NULL,'{"title":"Second album","played_on":"2026-12-06"}')->>'slug'='2026-12-06-second-album','a draft');
  PERFORM pg_temp.ok(pg_temp.upload('2026-12-06-second-album',2)=ARRAY[1,2],'with two photos');
END $$;
SELECT pg_temp.as_user(403);
DO $$ BEGIN
  PERFORM pg_temp.fails(format('SELECT public.remove_gallery_photos(%L,ARRAY[1])',pg_temp.aid('2026-12-06-second-album')),'P0001','gallery_conflict');
  PERFORM pg_temp.fails(format('SELECT public.forget_gallery_photos(%L,ARRAY[1])',pg_temp.aid('2026-12-06-second-album')),'P0001','gallery_conflict');
END $$;

-- The credit, written by hand: for photos somebody else took.
SELECT pg_temp.as_user(402);
DO $$
DECLARE album uuid := pg_temp.aid('2026-12-06-second-album'); saved jsonb; before_log bigint := pg_temp.logged(); long text := repeat('x',121);
  details text := '{"title":"Second album","played_on":"2026-12-06"';
BEGIN
  saved := public.save_gallery_album(album,pg_temp.seen('2026-12-06-second-album'),(details || ',"credit":"  Invented   Studio "}')::jsonb);
  PERFORM pg_temp.ok(saved->>'credit'='Invented Studio' AND saved->>'credit_written'='Invented Studio' AND pg_temp.logged()=before_log+1,
    'a credit that is written is the album''s credit, tidied, and the change is written down');
  -- Details sent without a credit leave it as it is.
  saved := public.save_gallery_album(album,pg_temp.seen('2026-12-06-second-album'),(details || ',"competition":"Invented Cup"}')::jsonb);
  PERFORM pg_temp.ok(saved->>'credit'='Invented Studio' AND saved->>'competition'='Invented Cup','details sent without a credit leave the credit alone');
  -- What is not up to 120 characters of plain text is refused.
  PERFORM pg_temp.fails(format('SELECT public.save_gallery_album(%L,%L,%L)',album,pg_temp.seen('2026-12-06-second-album'),details || ',"credit":"' || long || '"}'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.save_gallery_album(%L,%L,%L)',album,pg_temp.seen('2026-12-06-second-album'),details || ',"credit":7}'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.save_gallery_album(%L,%L,%L)',album,pg_temp.seen('2026-12-06-second-album'),details || ',"credit":["a"]}'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.save_gallery_album(%L,%L,%L)',album,pg_temp.seen('2026-12-06-second-album'),details || ',"credit":"a\u0007b"}'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.save_gallery_album(%L,%L,%L)',album,pg_temp.seen('2026-12-06-second-album'),details || ',"credits":"a"}'),'22023','gallery_invalid');
  saved := public.save_gallery_album(album,pg_temp.seen('2026-12-06-second-album'),(details || ',"credit":"' || repeat('y',120) || '"}')::jsonb);
  PERFORM pg_temp.ok(char_length(saved->>'credit')=120,'120 characters are the most');
  -- No credit, or an empty one: the uploaders' names again.
  saved := public.save_gallery_album(album,pg_temp.seen('2026-12-06-second-album'),(details || ',"credit":"   "}')::jsonb);
  PERFORM pg_temp.ok(saved->>'credit'='Pat Invented' AND saved->'credit_written'='null'::jsonb,'an empty credit gives the uploaders'' names again');
  saved := public.save_gallery_album(album,pg_temp.seen('2026-12-06-second-album'),(details || ',"credit":"Invented Studio"}')::jsonb);
  saved := public.save_gallery_album(album,pg_temp.seen('2026-12-06-second-album'),(details || ',"credit":null}')::jsonb);
  PERFORM pg_temp.ok(saved->>'credit'='Pat Invented' AND saved->'credit_written'='null'::jsonb,'and so does no credit');
  -- A new album can be given its credit as it is made.
  saved := public.save_gallery_album(NULL,NULL,'{"title":"Third album","played_on":"2026-12-07","credit":"A Friend Of The Club"}');
  PERFORM pg_temp.ok(saved->>'credit'='A Friend Of The Club' AND saved->>'credit_written'='A Friend Of The Club' AND saved->>'photos'='0',
    'a new album can be made with a credit');
  -- An album of before is not given a credit here.
  PERFORM pg_temp.fails(format('SELECT public.save_gallery_album(%L,%L,%L)',pg_temp.aid('tiger'),pg_temp.seen('tiger'),
    '{"title":"CalBlue vs Tiger","played_on":"2026-05-24","credit":"Somebody"}'),'42501','gallery_forbidden');
END $$;

-- An admin removes a photo of an album of before. The album's cover stays, and it has one photo fewer.
SELECT pg_temp.as_user(401);
DO $$
DECLARE album uuid := pg_temp.aid('tiger'); given jsonb;
BEGIN
  given := public.remove_gallery_photos(album,ARRAY[135]);
  PERFORM pg_temp.ok(pg_temp.deletes(given->'photos'->0->>'full','gallery/tiger/full/135.jpg') AND given->'album'->>'photos'='134'
    AND given->'album'->>'cover'='127' AND pg_temp.last_removal()='delete gallery_photos photo 135 of tiger by 401, uploaded by nobody, was ready',
    'an admin removes a photo of an album of before');
  PERFORM public.forget_gallery_photos(album,ARRAY[135]);
  PERFORM pg_temp.ok(pg_temp.photo_rows('tiger')=134
    AND pg_temp.held('tiger')='next 136 | shown none | hidden none | on their way none | cover 127','it is gone, and its number is not given again');
END $$;
RESET ROLE;
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims','{}',true);
DO $$ BEGIN
  PERFORM pg_temp.ok(jsonb_array_length(public.gallery_album('tiger')->'numbers')=134 AND NOT public.gallery_album('tiger')->'numbers' @> '[135]'::jsonb
    AND public.gallery_album('tiger')->'numbers' @> '[134]'::jsonb,'a visitor reads the album of before without the photo that was removed');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);

DO $$ BEGIN
  PERFORM pg_temp.ok((SELECT count(*)=18 FROM public.gallery_albums a WHERE a.legacy AND (SELECT count(*) FROM public.gallery_photos p
      WHERE p.album_id=a.id AND p.status='ready')=a.next_number-1)
    AND (SELECT count(*) FROM public.gallery_photos p JOIN public.gallery_albums a ON a.id=p.album_id WHERE a.legacy)=1950,
    'at the end the other albums of before are as they were, and one photo was removed from one');
  RAISE NOTICE '0021 gallery removal smoke passed; rolling back.';
END $$;
ROLLBACK;
