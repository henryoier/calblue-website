-- Owner-run ONLY on an idle disposable project with 0001–0020 installed and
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
  SELECT ('c04a0000-0000-4000-8000-' || lpad(p_number::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.ok(p_passed boolean,p_label text) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  IF p_passed IS DISTINCT FROM true THEN RAISE EXCEPTION 'Upload smoke failed: %',p_label; END IF;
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
      RAISE EXCEPTION 'Upload smoke expected % / % from %, received % / %',
        p_state,p_message,p_statement,actual_state,actual_message;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'Upload smoke expected error % from %',p_state,p_statement;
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
-- "next 3 | arrived 1 | on their way 2,3 (by 302)".
CREATE FUNCTION pg_temp.held(p_slug text) RETURNS text LANGUAGE sql SECURITY DEFINER AS $$
  SELECT 'next ' || a.next_number
      || ' | arrived ' || coalesce((SELECT string_agg(p.number::text,',' ORDER BY p.number) FROM public.gallery_photos p
                                     WHERE p.album_id=a.id AND p.status='ready' AND NOT (a.legacy AND p.uploaded_by IS NULL)),'none')
      || ' | on their way ' || coalesce((SELECT string_agg(p.number || ' by ' || right(p.uploaded_by::text,3),',' ORDER BY p.number)
                                          FROM public.gallery_photos p WHERE p.album_id=a.id AND p.status='pending'),'none')
    FROM public.gallery_albums a WHERE a.slug=p_slug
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
-- Move the moment at which numbers were given out into the past, as time would.
CREATE FUNCTION pg_temp.age(p_slug text,p_numbers integer[],p_by interval) RETURNS void
LANGUAGE sql SECURITY DEFINER AS $$
  UPDATE public.gallery_photos p SET created_at=p.created_at-p_by
    FROM public.gallery_albums a WHERE a.id=p.album_id AND a.slug=p_slug AND p.number=ANY(p_numbers)
$$;
CREATE FUNCTION pg_temp.logged() RETURNS bigint LANGUAGE sql SECURITY DEFINER AS $$
  SELECT count(*) FROM public.audit_log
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
    'photographer_requests','gallery_storage'] LOOP
    EXECUTE format('SELECT count(*) FROM public.%I',relation_name) INTO found_rows;
    PERFORM pg_temp.ok(found_rows=0,'empty scratch ' || relation_name);
  END LOOP;
  PERFORM pg_temp.ok(to_regprocedure('public.reserve_gallery_photos(uuid,jsonb)') IS NOT NULL,'0020 installed');
  PERFORM pg_temp.ok((SELECT count(*)=19 AND bool_and(a.legacy) FROM public.gallery_albums a)
    AND (SELECT count(*)=1951 FROM public.gallery_photos),'the gallery holds the albums of before, and nothing else');
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM vault.secrets s WHERE s.name='calblue_gallery_storage_secret'),'no key is set');
  -- Signed-in accounts call the three; no API role calls a helper.
  FOREACH signature IN ARRAY ARRAY['public.reserve_gallery_photos(uuid,jsonb)',
    'public.confirm_gallery_photos(uuid,integer[],integer[])','public.list_gallery_photos(uuid)'] LOOP
    PERFORM pg_temp.ok(has_function_privilege('authenticated',signature,'EXECUTE')
      AND NOT has_function_privilege('anon',signature,'EXECUTE')
      AND NOT has_function_privilege('public',signature,'EXECUTE'),'signed-in accounts only: ' || signature);
  END LOOP;
  FOREACH signature IN ARRAY ARRAY['public.gallery_hmac(bytea,bytea)','public.gallery_object(text,integer,text)',
    'public.gallery_storage_ready()','public.gallery_signed_url(text,bigint,integer,timestamptz)'] LOOP
    PERFORM pg_temp.ok(NOT has_function_privilege('authenticated',signature,'EXECUTE')
      AND NOT has_function_privilege('anon',signature,'EXECUTE')
      AND NOT has_function_privilege('public',signature,'EXECUTE'),'no API role calls the helper ' || signature);
  END LOOP;
  -- No API role can read or write the bucket's settings, and row-level security is on.
  PERFORM pg_temp.ok(NOT has_table_privilege('anon','public.gallery_storage','SELECT')
    AND NOT has_table_privilege('authenticated','public.gallery_storage','SELECT')
    AND NOT has_table_privilege('authenticated','public.gallery_storage','INSERT')
    AND NOT has_table_privilege('authenticated','public.gallery_storage','UPDATE')
    AND NOT has_table_privilege('authenticated','public.gallery_storage','DELETE')
    AND (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid='public.gallery_storage'::regclass),
    'no API role touches the bucket''s settings');
  -- No API role can read the Vault.
  PERFORM pg_temp.ok(NOT has_table_privilege('anon','vault.decrypted_secrets','SELECT')
    AND NOT has_table_privilege('authenticated','vault.decrypted_secrets','SELECT')
    AND NOT has_table_privilege('anon','vault.secrets','SELECT')
    AND NOT has_table_privilege('authenticated','vault.secrets','SELECT'),'no API role reads the Vault');
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon, authenticated',
    (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid=pg_my_temp_schema()));
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.sid(integer),pg_temp.ok(boolean,text),pg_temp.fails(text,text,text),
  pg_temp.as_user(integer,jsonb),pg_temp.aid(text),pg_temp.seen(text),pg_temp.held(text),
  pg_temp.signed(text,text,bigint),pg_temp.age(text,integer[],interval),pg_temp.logged() TO anon,authenticated;

-- The hash the signature is built from, against the examples of RFC 4231 (1, 2, 6 and 7), a key
-- of exactly one block, and no key at all.
DO $$ BEGIN
  PERFORM pg_temp.ok(encode(public.gallery_hmac(decode(repeat('0b',20),'hex'),convert_to('Hi There','UTF8')),'hex')
    ='b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7','HMAC-SHA256: RFC 4231, case 1');
  PERFORM pg_temp.ok(encode(public.gallery_hmac(convert_to('Jefe','UTF8'),convert_to('what do ya want for nothing?','UTF8')),'hex')
    ='5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843','HMAC-SHA256: RFC 4231, case 2');
  PERFORM pg_temp.ok(encode(public.gallery_hmac(decode(repeat('aa',131),'hex'),
      convert_to('Test Using Larger Than Block-Size Key - Hash Key First','UTF8')),'hex')
    ='60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54','HMAC-SHA256: RFC 4231, case 6, a key longer than a block');
  PERFORM pg_temp.ok(encode(public.gallery_hmac(decode(repeat('aa',131),'hex'),convert_to(
      'This is a test using a larger than block-size key and a larger than block-size data. The key needs to be hashed before being used by the HMAC algorithm.','UTF8')),'hex')
    ='9b09ffa71b942fcb27635fbcd5b0e944bfdc63644f0713938a7f51535c3a35e2','HMAC-SHA256: RFC 4231, case 7');
  PERFORM pg_temp.ok(encode(public.gallery_hmac(decode(repeat('aa',64),'hex'),convert_to('a key of exactly one block','UTF8')),'hex')
    ='1402e78febc203832ee750db421b28b07ebe6f3b26f45762f9f6f6dd8791ff0d','HMAC-SHA256: a key of exactly one block');
  PERFORM pg_temp.ok(encode(public.gallery_hmac(''::bytea,''::bytea),'hex')
    ='b613679a0814d9ec772f95d778c35fc5ff1697c493715653c6c712144292c5ad','HMAC-SHA256: no key and no message');
  -- Where a photo is kept: three digits, and four from photo 1000 on.
  PERFORM pg_temp.ok(public.gallery_object('tiger',7,'thumb')='gallery/tiger/thumb/007.jpg'
    AND public.gallery_object('tiger',135,'full')='gallery/tiger/full/135.jpg'
    AND public.gallery_object('tiger',999,'full')='gallery/tiger/full/999.jpg'
    AND public.gallery_object('tiger',1000,'full')='gallery/tiger/full/1000.jpg'
    AND public.gallery_object('2026-12-05-invented-album',9999,'thumb')='gallery/2026-12-05-invented-album/thumb/9999.jpg',
    'a photo''s place in the bucket');
END $$;

-- Accounts: 301 an admin; 302, 303 and 305 photographers; 304 a member.
INSERT INTO auth.users(id,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
SELECT pg_temp.sid(account_number),'upload-' || account_number || '@example.invalid','{}','{}',now(),now()
  FROM unnest(ARRAY[301,302,303,304,305]) account_number;
UPDATE public.profiles SET roles=ARRAY['admin'] WHERE id=pg_temp.sid(301);
UPDATE public.profiles SET roles=ARRAY['photographer'] WHERE id IN (pg_temp.sid(302),pg_temp.sid(303),pg_temp.sid(305));

-- A photographer makes an album.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(302);
DO $$ BEGIN
  PERFORM pg_temp.ok(public.save_gallery_album(NULL,NULL,'{"title":"Invented album","played_on":"2026-12-05"}')->>'slug'
    ='2026-12-05-invented-album','the photographer''s album');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);

-- While no bucket and no key are set: uploading is not set up, nobody is given a link, and
-- asking for one changes nothing. A bucket without its key, or a key without its bucket, is
-- not enough.
DO $$ BEGIN
  PERFORM pg_temp.ok(public.gallery_storage_ready() IS FALSE,'uploading is not set up');
  PERFORM pg_temp.fails($q$SELECT public.gallery_signed_url('gallery/tiger/full/007.jpg',1000,900,now())$q$,'P0001','gallery_storage_missing');
END $$;
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(302);
DO $$
DECLARE listed jsonb;
BEGIN
  listed := public.list_gallery_photos(pg_temp.aid('2026-12-05-invented-album'));
  PERFORM pg_temp.ok(listed->>'uploading'='false' AND listed->'photos'='[]'::jsonb AND listed->'unfinished'='[]'::jsonb
    AND listed->'album'->>'slug'='2026-12-05-invented-album' AND (SELECT count(*) FROM jsonb_object_keys(listed))=4,
    'the album''s photos: none, and uploading is not set up');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_photos(%L,%L)',pg_temp.aid('2026-12-05-invented-album'),
    '[{"full":4567890,"thumb":98765}]'),'P0001','gallery_storage_missing');
  PERFORM pg_temp.ok(pg_temp.held('2026-12-05-invented-album')='next 1 | arrived none | on their way none',
    'asking for a link while uploading is not set up gives out no number');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
INSERT INTO public.gallery_storage(endpoint,bucket,access_key_id)
VALUES ('https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com','invented-bucket','INVENTEDACCESSKEY0001');
DO $$ BEGIN
  PERFORM pg_temp.ok(public.gallery_storage_ready() IS FALSE,'a bucket without its key is not enough');
  PERFORM pg_temp.fails($q$SELECT public.gallery_signed_url('gallery/tiger/full/007.jpg',1000,900,now())$q$,'P0001','gallery_storage_missing');
  -- The settings take one row, and only what a bucket's address, name, region and key id look like.
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_storage(only_row,endpoint,bucket,access_key_id)
    VALUES (false,'https://second.example.invalid','second-bucket','SECONDACCESSKEY0001')$q$,'23514');
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_storage(endpoint,bucket,access_key_id)
    VALUES ('https://second.example.invalid','second-bucket','SECONDACCESSKEY0001')$q$,'23505');
  PERFORM pg_temp.fails($q$UPDATE public.gallery_storage SET endpoint='ftp://store.example.invalid'$q$,'23514');
  PERFORM pg_temp.fails($q$UPDATE public.gallery_storage SET endpoint='https://store.example.invalid/path'$q$,'23514');
  PERFORM pg_temp.fails($q$UPDATE public.gallery_storage SET endpoint='https://store.example.invalid?x=1'$q$,'23514');
  PERFORM pg_temp.fails($q$UPDATE public.gallery_storage SET bucket='Not A Bucket'$q$,'23514');
  PERFORM pg_temp.fails($q$UPDATE public.gallery_storage SET bucket='a/b'$q$,'23514');
  PERFORM pg_temp.fails($q$UPDATE public.gallery_storage SET region='us east'$q$,'23514');
  PERFORM pg_temp.fails($q$UPDATE public.gallery_storage SET access_key_id='short'$q$,'23514');
  PERFORM pg_temp.fails($q$UPDATE public.gallery_storage SET access_key_id='HAS/A/SLASH0001'$q$,'23514');
END $$;
DELETE FROM public.gallery_storage;
SELECT vault.create_secret('invented/secret+key/for/tests/only0000001','calblue_gallery_storage_secret') IS NOT NULL;
DO $$ BEGIN
  PERFORM pg_temp.ok(public.gallery_storage_ready() IS FALSE,'a key without its bucket is not enough');
  PERFORM pg_temp.fails($q$SELECT public.gallery_signed_url('gallery/tiger/full/007.jpg',1000,900,now())$q$,'P0001','gallery_storage_missing');
END $$;
INSERT INTO public.gallery_storage(endpoint,bucket,access_key_id)
VALUES ('https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com','invented-bucket','INVENTEDACCESSKEY0001');

-- With both set, the signer gives exactly the links that the bucket's own tooling signs for the
-- same bucket, key, object, size and moment (botocore's presigner; the expected links are
-- recomputed by tests/test_gallery_uploads_artifacts.py). Then another kind of address: a store
-- on this machine, with a port and its own region.
DO $$ BEGIN
  PERFORM pg_temp.ok(public.gallery_storage_ready(),'with a bucket and its key, uploading is set up');
  PERFORM pg_temp.ok(public.gallery_signed_url('gallery/2026-12-05-invented-album/full/007.jpg',4567890,900,'2026-12-11 08:30:00+00')
    ='https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com/invented-bucket/gallery/2026-12-05-invented-album/full/007.jpg?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=INVENTEDACCESSKEY0001%2F20261211%2Fauto%2Fs3%2Faws4_request&X-Amz-Date=20261211T083000Z&X-Amz-Expires=900&X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost&X-Amz-Signature=afc41cafea7524a85aa85f7bf9cc87ab9a51e337636d3ab162991dce7c4512f8',
    'the link for a full-size photo is signed as the bucket''s own tooling signs it');
  PERFORM pg_temp.ok(public.gallery_signed_url('gallery/tiger/thumb/1000.jpg',98765,900,'2026-12-11 08:30:00+00')
    ='https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com/invented-bucket/gallery/tiger/thumb/1000.jpg?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=INVENTEDACCESSKEY0001%2F20261211%2Fauto%2Fs3%2Faws4_request&X-Amz-Date=20261211T083000Z&X-Amz-Expires=900&X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost&X-Amz-Signature=1f140bf71b83b08b8ad3ccc608105782f334ab395ff67df2cb3c6ee0da591d84',
    'the link for a small copy is signed as the bucket''s own tooling signs it');
  -- The link is for that size, that moment and that object: another of any of them is another link.
  PERFORM pg_temp.ok(public.gallery_signed_url('gallery/tiger/thumb/1000.jpg',98766,900,'2026-12-11 08:30:00+00')
      NOT LIKE '%1f140bf71b83b08b8ad3ccc608105782f334ab395ff67df2cb3c6ee0da591d84'
    AND public.gallery_signed_url('gallery/tiger/thumb/1000.jpg',98765,900,'2026-12-11 08:30:01+00')
      NOT LIKE '%1f140bf71b83b08b8ad3ccc608105782f334ab395ff67df2cb3c6ee0da591d84'
    AND public.gallery_signed_url('gallery/tiger/thumb/1001.jpg',98765,900,'2026-12-11 08:30:00+00')
      NOT LIKE '%1f140bf71b83b08b8ad3ccc608105782f334ab395ff67df2cb3c6ee0da591d84'
    AND public.gallery_signed_url('gallery/tiger/thumb/1000.jpg',98765,899,'2026-12-11 08:30:00+00')
      NOT LIKE '%1f140bf71b83b08b8ad3ccc608105782f334ab395ff67df2cb3c6ee0da591d84',
    'another size, moment, object or duration is another signature');
  -- What is not a photo of the gallery, a size or a duration is not signed.
  PERFORM pg_temp.fails($q$SELECT public.gallery_signed_url('other/file.jpg',1000,900,now())$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_signed_url('gallery/tiger/full/007.png',1000,900,now())$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_signed_url('gallery/Tiger/full/007.jpg',1000,900,now())$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_signed_url('gallery/tiger/raw/007.jpg',1000,900,now())$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_signed_url('gallery/tiger/full/7.jpg',1000,900,now())$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_signed_url('gallery/tiger/full/00007.jpg',1000,900,now())$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_signed_url('gallery/../other/full/007.jpg',1000,900,now())$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_signed_url('gallery/tiger/full/007.jpg?x=1',1000,900,now())$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_signed_url('gallery/tiger/full/007xjpg',1000,900,now())$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_signed_url(NULL,1000,900,now())$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_signed_url('gallery/tiger/full/007.jpg',0,900,now())$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_signed_url('gallery/tiger/full/007.jpg',41943041,900,now())$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_signed_url('gallery/tiger/full/007.jpg',NULL,900,now())$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_signed_url('gallery/tiger/full/007.jpg',1000,0,now())$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_signed_url('gallery/tiger/full/007.jpg',1000,3601,now())$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_signed_url('gallery/tiger/full/007.jpg',1000,900,NULL)$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_signed_url('gallery/tiger/full/007.jpg',1000,900,'infinity')$q$,'22023','gallery_invalid');
  PERFORM pg_temp.ok(public.gallery_signed_url('gallery/tiger/full/007.jpg',41943040,3600,now()) LIKE 'https://%','40 MB and one hour are the most');
END $$;
UPDATE public.gallery_storage SET endpoint='http://localhost:9000',bucket='calblue-e2e',region='us-east-1',access_key_id='minioadmin';
SELECT vault.update_secret((SELECT id FROM vault.secrets WHERE name='calblue_gallery_storage_secret'),'minioadmin') IS NULL;
DO $$ BEGIN
  PERFORM pg_temp.ok(public.gallery_signed_url('gallery/tiger/full/136.jpg',1134,900,'2026-12-11 08:30:00+00')
    ='http://localhost:9000/calblue-e2e/gallery/tiger/full/136.jpg?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=minioadmin%2F20261211%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20261211T083000Z&X-Amz-Expires=900&X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost&X-Amz-Signature=52dd7473a917650f39f1c01982c65c924c7fc1b177f4ca8f2c7ff7bad98fcb52',
    'a store with a port and its own region is signed for as well');
END $$;
UPDATE public.gallery_storage SET endpoint='https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com',bucket='invented-bucket',
  region='auto',access_key_id='INVENTEDACCESSKEY0001';
SELECT vault.update_secret((SELECT id FROM vault.secrets WHERE name='calblue_gallery_storage_secret'),
  'invented/secret+key/for/tests/only0000001') IS NULL;

-- A visitor is given nothing. A member neither, whatever their token says, and reads neither the
-- settings nor the key.
SET LOCAL ROLE anon;
DO $$ BEGIN
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_photos(%L,%L)',pg_temp.aid('tiger'),'[{"full":1000,"thumb":100}]'),'42501');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_photos(%L,ARRAY[1],ARRAY[]::integer[])',pg_temp.aid('tiger')),'42501');
  PERFORM pg_temp.fails(format('SELECT public.list_gallery_photos(%L)',pg_temp.aid('tiger')),'42501');
  PERFORM pg_temp.fails($q$SELECT public.gallery_signed_url('gallery/tiger/full/007.jpg',1000,900,now())$q$,'42501');
  PERFORM pg_temp.fails('SELECT public.gallery_storage_ready()','42501');
  PERFORM pg_temp.fails($q$SELECT public.gallery_hmac('a'::bytea,'b'::bytea)$q$,'42501');
  PERFORM pg_temp.fails($q$SELECT public.gallery_object('tiger',7,'full')$q$,'42501');
  PERFORM pg_temp.fails('SELECT count(*) FROM public.gallery_storage','42501');
  PERFORM pg_temp.fails('SELECT count(*) FROM vault.decrypted_secrets','42501');
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(304,'["photographer","admin"]');
DO $$ BEGIN
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_photos(%L,%L)',pg_temp.aid('tiger'),'[{"full":1000,"thumb":100}]'),
    '42501','gallery_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_photos(%L,ARRAY[1],ARRAY[]::integer[])',pg_temp.aid('tiger')),
    '42501','gallery_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.list_gallery_photos(%L)',pg_temp.aid('tiger')),'42501','gallery_forbidden');
  PERFORM pg_temp.fails($q$SELECT public.gallery_signed_url('gallery/tiger/full/007.jpg',1000,900,now())$q$,'42501');
  PERFORM pg_temp.fails('SELECT public.gallery_storage_ready()','42501');
  PERFORM pg_temp.fails('SELECT endpoint FROM public.gallery_storage','42501');
  PERFORM pg_temp.fails($q$UPDATE public.gallery_storage SET bucket='mine'$q$,'42501');
  PERFORM pg_temp.fails('SELECT decrypted_secret FROM vault.decrypted_secrets','42501');
  PERFORM pg_temp.fails('SELECT secret FROM vault.secrets','42501');
END $$;

-- The photographer asks for two photos in their draft: two numbers, and for each a link for the
-- full-size copy and one for the small copy, signed for exactly the sizes that were named.
SELECT pg_temp.as_user(302);
DO $$
DECLARE album uuid := pg_temp.aid('2026-12-05-invented-album'); version timestamptz := pg_temp.seen('2026-12-05-invented-album');
  logged bigint := pg_temp.logged(); given jsonb; listed jsonb;
BEGIN
  given := public.reserve_gallery_photos(album,'[{"full":4567890,"thumb":98765},{"thumb":54321,"full":3000000}]');
  PERFORM pg_temp.ok((SELECT count(*) FROM jsonb_object_keys(given))=3 AND given->>'seconds'='900'
    AND given->'album'->>'slug'='2026-12-05-invented-album' AND given->'album'->>'photos'='0'
    AND jsonb_array_length(given->'photos')=2 AND given->'photos'->0->>'number'='1' AND given->'photos'->1->>'number'='2'
    AND (SELECT count(*) FROM jsonb_object_keys(given->'photos'->0))=3,'two numbers are given, in the order asked');
  PERFORM pg_temp.ok(pg_temp.signed(given->'photos'->0->>'full','gallery/2026-12-05-invented-album/full/001.jpg',4567890)
    AND pg_temp.signed(given->'photos'->0->>'thumb','gallery/2026-12-05-invented-album/thumb/001.jpg',98765)
    AND pg_temp.signed(given->'photos'->1->>'full','gallery/2026-12-05-invented-album/full/002.jpg',3000000)
    AND pg_temp.signed(given->'photos'->1->>'thumb','gallery/2026-12-05-invented-album/thumb/002.jpg',54321),
    'each link is the signer''s, for that object and that size, for fifteen minutes');
  PERFORM pg_temp.ok(NOT pg_temp.signed(given->'photos'->0->>'full','gallery/2026-12-05-invented-album/full/001.jpg',4567891)
    AND NOT pg_temp.signed(given->'photos'->0->>'full','gallery/2026-12-05-invented-album/full/002.jpg',4567890),
    'and for no other size or object');
  PERFORM pg_temp.ok(given->'photos'->0->>'full' LIKE
      'https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com/invented-bucket/gallery/2026-12-05-invented-album/full/001.jpg?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=INVENTEDACCESSKEY0001%2F%'
    AND given->'photos'->0->>'full' ~ '&X-Amz-Expires=900&X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost&X-Amz-Signature=[0-9a-f]{64}$'
    AND given::text NOT LIKE '%invented/secret%' AND given::text NOT LIKE '%tests/only%','a link carries the key''s id and a signature, and not the key');
  PERFORM pg_temp.ok(abs(extract(epoch FROM (clock_timestamp() - make_timestamptz(
      substr(d.stamp,1,4)::integer,substr(d.stamp,5,2)::integer,substr(d.stamp,7,2)::integer,
      substr(d.stamp,10,2)::integer,substr(d.stamp,12,2)::integer,substr(d.stamp,14,2)::double precision,'UTC')))) < 120,
    'the links are signed at the moment they are asked for')
    FROM (SELECT substring(given->'photos'->0->>'full' FROM 'X-Amz-Date=([0-9]{8}T[0-9]{6})Z') AS stamp) d;
  PERFORM pg_temp.ok(pg_temp.held('2026-12-05-invented-album')='next 3 | arrived none | on their way 1 by 302,2 by 302',
    'the two numbers are kept as on their way, for the photographer');
  PERFORM pg_temp.ok(pg_temp.seen('2026-12-05-invented-album')=version AND pg_temp.logged()=logged,
    'giving out numbers is no change of the album''s details and no entry in the audit log');
  listed := public.list_gallery_photos(album);
  PERFORM pg_temp.ok(listed->>'uploading'='true' AND listed->'photos'='[]'::jsonb AND listed->'unfinished'='[]'::jsonb,
    'a photo on its way is not listed, and is not unfinished yet');
  -- What is not a list of one to twenty pairs of sizes is refused, and gives out no number.
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_photos(%L,%L)',album,'{"full":1000,"thumb":100}'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_photos(%L,%L)',album,'[]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_photos(%L,NULL)',album),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_photos(NULL,%L)','[{"full":1000,"thumb":100}]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_photos(%L,%L)',album,
    (SELECT jsonb_agg(jsonb_build_object('full',1000,'thumb',100)) FROM generate_series(1,21))),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_photos(%L,%L)',album,'[[1000,100]]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_photos(%L,%L)',album,'[{"full":1000}]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_photos(%L,%L)',album,'[{"thumb":100}]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_photos(%L,%L)',album,'[{"full":1000,"thumb":100,"name":"x.jpg"}]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_photos(%L,%L)',album,'[{"full":0,"thumb":100}]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_photos(%L,%L)',album,'[{"full":-5,"thumb":100}]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_photos(%L,%L)',album,'[{"full":1000.5,"thumb":100}]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_photos(%L,%L)',album,'[{"full":"1000","thumb":100}]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_photos(%L,%L)',album,'[{"full":41943041,"thumb":100}]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_photos(%L,%L)',album,'[{"full":1000,"thumb":2097153}]'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_photos(%L,%L)',album,'[{"full":1000,"thumb":100},{"full":1000,"thumb":null}]'),
    '22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_photos(%L,%L)',pg_temp.sid(999),'[{"full":1000,"thumb":100}]'),'P0001','gallery_conflict');
  PERFORM pg_temp.ok(pg_temp.held('2026-12-05-invented-album')='next 3 | arrived none | on their way 1 by 302,2 by 302',
    'a refused call gave out no number');
END $$;

-- Another photographer is given nothing for somebody else's draft, does not see its photos, and
-- can say nothing about the numbers that were given to its photographer.
SELECT pg_temp.as_user(303);
DO $$
DECLARE album uuid := pg_temp.aid('2026-12-05-invented-album');
BEGIN
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_photos(%L,%L)',album,'[{"full":1000,"thumb":100}]'),'42501','gallery_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.list_gallery_photos(%L)',album),'P0001','gallery_conflict');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_photos(%L,ARRAY[1],ARRAY[]::integer[])',album),'P0001','gallery_conflict');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_photos(%L,ARRAY[]::integer[],ARRAY[1])',album),'P0001','gallery_conflict');
  PERFORM pg_temp.fails(format('SELECT public.list_gallery_photos(%L)',pg_temp.sid(999)),'P0001','gallery_conflict');
  PERFORM pg_temp.fails('SELECT public.list_gallery_photos(NULL)','22023','gallery_invalid');
END $$;

-- The photographer says what became of the two: the first arrived, the second did not. The first
-- is shown from now on; the second's number is given up, and is not given again.
SELECT pg_temp.as_user(302);
DO $$
DECLARE album uuid := pg_temp.aid('2026-12-05-invented-album'); version timestamptz := pg_temp.seen('2026-12-05-invented-album');
  logged bigint := pg_temp.logged(); answer jsonb; listed jsonb; given jsonb;
BEGIN
  -- What is not one to twenty numbers, each named once, is refused.
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_photos(%L,ARRAY[]::integer[],ARRAY[]::integer[])',album),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_photos(%L,ARRAY[1],ARRAY[1])',album),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_photos(%L,ARRAY[1,1],ARRAY[]::integer[])',album),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_photos(%L,ARRAY[1,NULL],ARRAY[]::integer[])',album),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_photos(%L,ARRAY[0],ARRAY[]::integer[])',album),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_photos(%L,ARRAY[10000],ARRAY[]::integer[])',album),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_photos(%L,ARRAY[[1,2]],ARRAY[]::integer[])',album),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_photos(%L,NULL,ARRAY[1])',album),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_photos(%L,ARRAY[1],NULL)',album),'22023','gallery_invalid');
  PERFORM pg_temp.fails('SELECT public.confirm_gallery_photos(NULL,ARRAY[1],ARRAY[]::integer[])','22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_photos(%L,(SELECT array_agg(n) FROM generate_series(1,21) n),ARRAY[]::integer[])',album),
    '22023','gallery_invalid');
  -- A number that was not given out is not one that can be confirmed, alone or beside one that was.
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_photos(%L,ARRAY[3],ARRAY[]::integer[])',album),'P0001','gallery_conflict');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_photos(%L,ARRAY[1,3],ARRAY[2])',album),'P0001','gallery_conflict');
  PERFORM pg_temp.ok(pg_temp.held('2026-12-05-invented-album')='next 3 | arrived none | on their way 1 by 302,2 by 302','a refused call changed nothing');
  answer := public.confirm_gallery_photos(album,ARRAY[1],ARRAY[2]);
  PERFORM pg_temp.ok(answer->'arrived'='[1]'::jsonb AND answer->'album'->>'photos'='1' AND answer->'album'->>'cover'='1'
    AND (SELECT count(*) FROM jsonb_object_keys(answer))=2,'the first photo arrived: the album has a photo, and a cover');
  PERFORM pg_temp.ok(pg_temp.held('2026-12-05-invented-album')='next 3 | arrived 1 | on their way none','the second number is given up');
  PERFORM pg_temp.ok(pg_temp.seen('2026-12-05-invented-album')=version AND pg_temp.logged()=logged,
    'a photo that arrives is no change of the album''s details and no entry in the audit log');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_photos(%L,ARRAY[1],ARRAY[]::integer[])',album),'P0001','gallery_conflict');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_photos(%L,ARRAY[]::integer[],ARRAY[1])',album),'P0001','gallery_conflict');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_photos(%L,ARRAY[]::integer[],ARRAY[2])',album),'P0001','gallery_conflict');
  listed := public.list_gallery_photos(album);
  PERFORM pg_temp.ok(listed->'photos'='[{"mine": true, "number": 1}]'::jsonb AND listed->'album'->>'photos'='1','the photo that arrived is listed, as the caller''s own');
  given := public.reserve_gallery_photos(album,'[{"full":2000000,"thumb":40000}]');
  PERFORM pg_temp.ok(given->'photos'->0->>'number'='3'
    AND pg_temp.signed(given->'photos'->0->>'thumb','gallery/2026-12-05-invented-album/thumb/003.jpg',40000),
    'the next photo is number 3: a number that was given up is not given again');
  answer := public.confirm_gallery_photos(album,ARRAY[3],ARRAY[]::integer[]);
  PERFORM pg_temp.ok(answer->'arrived'='[3]'::jsonb AND answer->'album'->>'photos'='2' AND answer->'album'->>'cover'='1','it arrives too');
  -- With a photo the album can be published.
  PERFORM pg_temp.ok(public.set_gallery_album_published(album,pg_temp.seen('2026-12-05-invented-album'),true)->>'published'='true',
    'an album with a photo that arrived can be published');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
SET LOCAL ROLE anon;
DO $$ BEGIN
  PERFORM pg_temp.ok(public.gallery_album('2026-12-05-invented-album')->'numbers'='[1,3]'::jsonb,'a visitor is given the photos that arrived: 1 and 3');
END $$;
RESET ROLE;

-- Another photographer adds a photo to the published album, and to an album of before. An admin
-- adds one to a draft that is not their own.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(303);
DO $$
DECLARE album uuid := pg_temp.aid('2026-12-05-invented-album'); given jsonb; listed jsonb; answer jsonb;
BEGIN
  given := public.reserve_gallery_photos(album,'[{"full":1500000,"thumb":30000}]');
  PERFORM pg_temp.ok(given->'photos'->0->>'number'='4' AND given->'album'->>'can_edit'='false' AND given->'album'->>'mine'='false',
    'another photographer is given a number in a published album, which stays somebody else''s');
  -- The album's own photographer cannot confirm it, and neither can give up the other's number.
  PERFORM pg_temp.ok(public.confirm_gallery_photos(album,ARRAY[4],ARRAY[]::integer[])->'album'->>'photos'='3','and confirms it');
  listed := public.list_gallery_photos(album);
  PERFORM pg_temp.ok(listed->'photos'='[{"mine": false, "number": 1}, {"mine": false, "number": 3}, {"mine": true, "number": 4}]'::jsonb,
    'each photographer sees which photos are their own');
  given := public.reserve_gallery_photos(pg_temp.aid('tiger'),'[{"full":900000,"thumb":20000}]');
  PERFORM pg_temp.ok(given->'photos'->0->>'number'='136'
    AND pg_temp.signed(given->'photos'->0->>'full','gallery/tiger/full/136.jpg',900000)
    AND pg_temp.held('tiger')='next 137 | arrived none | on their way 136 by 303','an album of before takes a photo: the next number after its last');
  answer := public.confirm_gallery_photos(pg_temp.aid('tiger'),ARRAY[136],ARRAY[]::integer[]);
  PERFORM pg_temp.ok(answer->'album'->>'photos'='136' AND answer->'album'->>'legacy'='true' AND answer->'album'->>'cover'='127',
    'and has one photo more; its cover stays');
  PERFORM pg_temp.ok(jsonb_array_length(public.list_gallery_photos(pg_temp.aid('tiger'))->'photos')=136
    AND public.list_gallery_photos(pg_temp.aid('tiger'))->'photos'->135='{"mine": true, "number": 136}'::jsonb
    AND public.list_gallery_photos(pg_temp.aid('tiger'))->'photos'->0='{"mine": false, "number": 1}'::jsonb,
    'its photos are listed, the new one as the photographer''s own');
END $$;
SELECT pg_temp.as_user(302);
DO $$
DECLARE album uuid := pg_temp.aid('2026-12-05-invented-album');
BEGIN
  PERFORM pg_temp.ok(public.save_gallery_album(NULL,NULL,'{"title":"Second invented album","played_on":"2026-12-06"}')->>'slug'
    ='2026-12-06-second-invented-album','a second draft');
  PERFORM public.reserve_gallery_photos(pg_temp.aid('2026-12-06-second-invented-album'),'[{"full":1000,"thumb":100},{"full":1000,"thumb":100}]');
END $$;
SELECT pg_temp.as_user(303);
DO $$ BEGIN
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_photos(%L,ARRAY[1],ARRAY[]::integer[])',pg_temp.aid('2026-12-06-second-invented-album')),
    'P0001','gallery_conflict');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_photos(%L,ARRAY[]::integer[],ARRAY[1])',pg_temp.aid('2026-12-06-second-invented-album')),
    'P0001','gallery_conflict');
END $$;
SELECT pg_temp.as_user(301);
DO $$
DECLARE second uuid := pg_temp.aid('2026-12-06-second-invented-album'); given jsonb;
BEGIN
  -- An admin cannot say that somebody else's photo arrived, and can give its number up.
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_photos(%L,ARRAY[1],ARRAY[]::integer[])',second),'P0001','gallery_conflict');
  PERFORM pg_temp.ok(public.confirm_gallery_photos(second,ARRAY[]::integer[],ARRAY[1])->'arrived'='[]'::jsonb
    AND pg_temp.held('2026-12-06-second-invented-album')='next 3 | arrived none | on their way 2 by 302',
    'an admin gives up a number that was given to a photographer');
  given := public.reserve_gallery_photos(second,'[{"full":1000,"thumb":100}]');
  PERFORM pg_temp.ok(given->'photos'->0->>'number'='3' AND given->'album'->>'can_edit'='true' AND given->'album'->>'mine'='false',
    'an admin adds a photo to a draft that is not their own');
  PERFORM pg_temp.ok(public.confirm_gallery_photos(second,ARRAY[3],ARRAY[]::integer[])->'album'->>'photos'='1','and says that it arrived');
  -- (Read in a statement of its own: a list read in the statement that changes it would see what was there before.)
  PERFORM pg_temp.ok(public.list_gallery_photos(second)->'photos'='[{"mine": true, "number": 3}]'::jsonb,'the admin''s photo is listed as their own');
END $$;

-- Numbers that were given out and never used. After twenty minutes their links have run out:
-- they are named as unfinished to whoever may give them up. After an hour the next request for
-- that album gives them up by itself. An album that has only such numbers still counts as having
-- photos until they are given up.
SELECT pg_temp.as_user(302);
DO $$
DECLARE second uuid := pg_temp.aid('2026-12-06-second-invented-album'); listed jsonb;
BEGIN
  PERFORM public.reserve_gallery_photos(second,'[{"full":1000,"thumb":100},{"full":1000,"thumb":100}]');
  PERFORM pg_temp.ok(pg_temp.held('2026-12-06-second-invented-album')='next 6 | arrived 3 | on their way 2 by 302,4 by 302,5 by 302','three numbers are on their way');
  PERFORM pg_temp.ok(public.list_gallery_photos(second)->'unfinished'='[]'::jsonb,'within twenty minutes nothing is unfinished');
  PERFORM pg_temp.age('2026-12-06-second-invented-album',ARRAY[2,4],interval '21 minutes');
  listed := public.list_gallery_photos(second);
  PERFORM pg_temp.ok(listed->'unfinished'='[2, 4]'::jsonb AND listed->'photos'='[{"mine": false, "number": 3}]'::jsonb,
    'after twenty minutes they are named as unfinished to the photographer who was given them');
END $$;
SELECT pg_temp.as_user(301);
DO $$ BEGIN
  PERFORM pg_temp.ok(public.list_gallery_photos(pg_temp.aid('2026-12-06-second-invented-album'))->'unfinished'='[2, 4]'::jsonb,'and to an admin');
END $$;
SELECT pg_temp.as_user(302);
DO $$
DECLARE second uuid := pg_temp.aid('2026-12-06-second-invented-album'); given jsonb;
BEGIN
  PERFORM pg_temp.ok(public.confirm_gallery_photos(second,ARRAY[]::integer[],ARRAY[2])->'arrived'='[]'::jsonb
    AND pg_temp.held('2026-12-06-second-invented-album')='next 6 | arrived 3 | on their way 4 by 302,5 by 302','the photographer gives one up');
  PERFORM pg_temp.age('2026-12-06-second-invented-album',ARRAY[4],interval '45 minutes');
  given := public.reserve_gallery_photos(second,'[{"full":1000,"thumb":100}]');
  PERFORM pg_temp.ok(given->'photos'->0->>'number'='6'
    AND pg_temp.held('2026-12-06-second-invented-album')='next 7 | arrived 3 | on their way 5 by 302,6 by 302',
    'after an hour the next request gives the old number up by itself; the younger one stays');
  PERFORM public.confirm_gallery_photos(second,ARRAY[]::integer[],ARRAY[5,6]);
END $$;
SELECT pg_temp.as_user(303);
DO $$ BEGIN
  PERFORM pg_temp.ok(public.list_gallery_photos(pg_temp.aid('2026-12-05-invented-album'))->'unfinished'='[]'::jsonb,
    'a photographer is not told about numbers that are not theirs to give up');
END $$;

-- Sixty photos on their way at a time for one photographer; photo 9999 is an album's last.
SELECT pg_temp.as_user(305);
DO $$
DECLARE made jsonb; album uuid; twenty jsonb := (SELECT jsonb_agg(jsonb_build_object('full',1000,'thumb',100)) FROM generate_series(1,20));
  given jsonb;
BEGIN
  made := public.save_gallery_album(NULL,NULL,'{"title":"Long invented album","played_on":"2026-12-07"}');
  album := (made->>'id')::uuid;
  FOR round IN 1..3 LOOP
    given := public.reserve_gallery_photos(album,twenty);
  END LOOP;
  PERFORM pg_temp.ok(given->'photos'->19->>'number'='60' AND jsonb_array_length(given->'photos')=20,'sixty numbers, twenty at a time');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_photos(%L,%L)',album,'[{"full":1000,"thumb":100}]'),'P0001','gallery_too_many_uploads');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_photos(%L,%L)',pg_temp.aid('tiger'),'[{"full":1000,"thumb":100}]'),
    'P0001','gallery_too_many_uploads');
  PERFORM public.confirm_gallery_photos(album,(SELECT array_agg(n) FROM generate_series(1,20) n),ARRAY[]::integer[]);
  PERFORM pg_temp.ok(public.reserve_gallery_photos(album,'[{"full":1000,"thumb":100}]')->'photos'->0->>'number'='61',
    'once some arrived, more are given');
  PERFORM public.confirm_gallery_photos(album,ARRAY[]::integer[],(SELECT array_agg(n) FROM generate_series(21,40) n));
  PERFORM public.confirm_gallery_photos(album,ARRAY[]::integer[],(SELECT array_agg(n) FROM generate_series(41,60) n));
  PERFORM public.confirm_gallery_photos(album,ARRAY[]::integer[],ARRAY[61]);
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
UPDATE public.gallery_albums SET next_number=9995 WHERE slug='2026-12-07-long-invented-album';
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(305);
DO $$
DECLARE album uuid := pg_temp.aid('2026-12-07-long-invented-album'); five jsonb := (SELECT jsonb_agg(jsonb_build_object('full',1000,'thumb',100)) FROM generate_series(1,5));
  given jsonb;
BEGIN
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_photos(%L,%L)',album,five || '[{"full":1000,"thumb":100}]'::jsonb),'P0001','gallery_full');
  given := public.reserve_gallery_photos(album,five);
  PERFORM pg_temp.ok(given->'photos'->0->>'number'='9995' AND given->'photos'->4->>'number'='9999'
    AND pg_temp.signed(given->'photos'->4->>'full','gallery/2026-12-07-long-invented-album/full/9999.jpg',1000)
    AND given->'photos'->4->>'full' LIKE '%/gallery/2026-12-07-long-invented-album/full/9999.jpg?%','photo 9999 is given, under four digits');
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_photos(%L,%L)',album,'[{"full":1000,"thumb":100}]'),'P0001','gallery_full');
END $$;

-- A role that is taken away counts at once, with the token the account already has.
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
UPDATE public.profiles SET roles='{}' WHERE id=pg_temp.sid(303);
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(303,'["photographer"]');
DO $$
DECLARE album uuid := pg_temp.aid('2026-12-05-invented-album');
BEGIN
  PERFORM pg_temp.fails(format('SELECT public.reserve_gallery_photos(%L,%L)',album,'[{"full":1000,"thumb":100}]'),'42501','gallery_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.confirm_gallery_photos(%L,ARRAY[4],ARRAY[]::integer[])',album),'42501','gallery_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.list_gallery_photos(%L)',album),'42501','gallery_forbidden');
END $$;

-- An album whose only numbers never arrived cannot be deleted while they are on their way; once
-- they are given up it can.
SELECT pg_temp.as_user(302);
DO $$
DECLARE made jsonb; album uuid;
BEGIN
  made := public.save_gallery_album(NULL,NULL,'{"title":"Mistaken invented album","played_on":"2026-12-08"}');
  album := (made->>'id')::uuid;
  PERFORM public.reserve_gallery_photos(album,'[{"full":1000,"thumb":100}]');
  PERFORM pg_temp.fails(format('SELECT public.delete_gallery_album(%L,%L)',album,pg_temp.seen('2026-12-08-mistaken-invented-album')),'P0001','gallery_not_empty');
  PERFORM public.confirm_gallery_photos(album,ARRAY[]::integer[],ARRAY[1]);
  PERFORM pg_temp.ok(public.delete_gallery_album(album,pg_temp.seen('2026-12-08-mistaken-invented-album'))=album,
    'an album whose numbers were all given up can be deleted');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);

DO $$ BEGIN
  PERFORM pg_temp.ok((SELECT count(*)=1951 FROM public.gallery_photos p JOIN public.gallery_albums a ON a.id=p.album_id
      WHERE a.legacy AND p.uploaded_by IS NULL AND p.status='ready')
    AND (SELECT count(*)=1 FROM public.gallery_photos p JOIN public.gallery_albums a ON a.id=p.album_id WHERE a.legacy AND p.uploaded_by IS NOT NULL),
    'at the end the photos of before are as they were, and one was added to them');
  PERFORM pg_temp.ok((SELECT count(*)=1 FROM public.gallery_storage) AND (SELECT count(*)=1 FROM vault.secrets WHERE name='calblue_gallery_storage_secret'),
    'one bucket and one key, both invented, until the rollback');
  RAISE NOTICE '0020 gallery upload smoke passed; rolling back.';
END $$;
ROLLBACK;
