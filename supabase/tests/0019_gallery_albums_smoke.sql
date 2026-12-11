-- Owner-run ONLY on an idle disposable project with 0001–0019 installed and
-- every business table empty (at most one bootstrap admin account). The
-- gallery's two tables hold the albums of before, as 0019 lists them.
-- Synthetic JWT claims and roles; not real Auth or PostgREST.
-- Run the WHOLE script through ROLLBACK. Never run on a member-data project.
BEGIN ISOLATION LEVEL READ COMMITTED;
SELECT set_config('request.jwt.claims','{}',true);
SELECT set_config('request.jwt.claim.sub','',true);
SELECT set_config('request.jwt.claim.role','',true);

CREATE FUNCTION pg_temp.sid(p_number integer) RETURNS uuid LANGUAGE sql SECURITY INVOKER AS $$
  SELECT ('c0490000-0000-4000-8000-' || lpad(p_number::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.ok(p_passed boolean,p_label text) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  IF p_passed IS DISTINCT FROM true THEN RAISE EXCEPTION 'Gallery smoke failed: %',p_label; END IF;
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
      RAISE EXCEPTION 'Gallery smoke expected % / % from %, received % / %',
        p_state,p_message,p_statement,actual_state,actual_message;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'Gallery smoke expected error % from %',p_state,p_statement;
END $$;
CREATE FUNCTION pg_temp.as_user(p_number integer,p_roles jsonb DEFAULT '[]') RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.sid(p_number),
    'role','authenticated','app_metadata',jsonb_build_object('roles',p_roles))::text,true);
END $$;
-- An album's id and the version the database holds now, read as this script's owner under any
-- role. (A client gets both from the list it may read.)
CREATE FUNCTION pg_temp.aid(p_slug text) RETURNS uuid LANGUAGE sql SECURITY DEFINER AS $$
  SELECT a.id FROM public.gallery_albums a WHERE a.slug=p_slug
$$;
CREATE FUNCTION pg_temp.seen(p_slug text) RETURNS timestamptz LANGUAGE sql SECURITY DEFINER AS $$
  SELECT a.updated_at FROM public.gallery_albums a WHERE a.slug=p_slug
$$;
-- One album of the caller's own list, and an album in one line:
-- "published/mine/can_edit/photos/cover".
CREATE FUNCTION pg_temp.managed(p_slug text) RETURNS jsonb LANGUAGE sql SECURITY INVOKER AS $$
  SELECT listed.album FROM jsonb_array_elements(public.list_gallery_albums_to_manage()->'albums') listed(album)
   WHERE listed.album->>'slug'=p_slug
$$;
CREATE FUNCTION pg_temp.line(p_album jsonb) RETURNS text LANGUAGE sql SECURITY INVOKER AS $$
  SELECT (p_album->>'published') || '/' || (p_album->>'mine') || '/' || (p_album->>'can_edit') || '/'
      || (p_album->>'photos') || '/' || coalesce(p_album->>'cover','none')
$$;
-- What the audit log holds about albums, in order: "update by 202, delete by 201".
CREATE FUNCTION pg_temp.logged() RETURNS text LANGUAGE sql SECURITY DEFINER AS $$
  SELECT coalesce(string_agg(l.action || ' by ' || coalesce(right(l.actor_id::text,3),'nobody'),', ' ORDER BY l.id),'nothing')
    FROM public.audit_log l WHERE l.table_name='gallery_albums'
$$;
-- A photo's row, written as this script's owner: what the next migration's upload will write.
CREATE FUNCTION pg_temp.put(p_slug text,p_number integer,p_status text,p_by integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  INSERT INTO public.gallery_photos(album_id,number,status,uploaded_by)
  SELECT a.id,p_number,p_status,pg_temp.sid(p_by) FROM public.gallery_albums a WHERE a.slug=p_slug;
  UPDATE public.gallery_albums SET next_number=greatest(next_number,p_number+1) WHERE slug=p_slug;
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
    'photographer_requests'] LOOP
    EXECUTE format('SELECT count(*) FROM public.%I',relation_name) INTO found_rows;
    PERFORM pg_temp.ok(found_rows=0,'empty scratch ' || relation_name);
  END LOOP;
  PERFORM pg_temp.ok(to_regprocedure('public.save_gallery_album(uuid,timestamptz,jsonb)') IS NOT NULL,'0019 installed');
  -- The albums of before: nineteen, published, nobody's own; 1,951 photos; each album has its
  -- photos 1 to its count, and a cover among them.
  PERFORM pg_temp.ok((SELECT count(*)=19 AND bool_and(a.legacy AND a.published_at IS NOT NULL AND a.created_by IS NULL)
    FROM public.gallery_albums a),'nineteen albums of before, published');
  PERFORM pg_temp.ok((SELECT count(*)=1951 AND bool_and(p.status='ready' AND p.uploaded_by IS NULL)
    FROM public.gallery_photos p),'their 1,951 photos');
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM public.gallery_albums a WHERE a.cover_number IS NULL
      OR a.cover_number NOT BETWEEN 1 AND a.next_number-1
      OR (SELECT count(*)<>a.next_number-1 OR min(p.number)<>1 OR max(p.number)<>a.next_number-1
            FROM public.gallery_photos p WHERE p.album_id=a.id)),
    'each album of before has its photos 1 to its count, and a cover among them');
  PERFORM pg_temp.ok(pg_temp.logged()='nothing','installing wrote nothing about albums into the audit log');
  -- Everyone reads; signed-in accounts call the four; no API role calls the helpers.
  FOREACH signature IN ARRAY ARRAY['public.list_gallery_albums()','public.gallery_album(text)'] LOOP
    PERFORM pg_temp.ok(has_function_privilege('anon',signature,'EXECUTE')
      AND has_function_privilege('authenticated',signature,'EXECUTE')
      AND NOT has_function_privilege('public',signature,'EXECUTE'),'visitors and accounts read: ' || signature);
  END LOOP;
  FOREACH signature IN ARRAY ARRAY['public.list_gallery_albums_to_manage()','public.save_gallery_album(uuid,timestamptz,jsonb)',
    'public.set_gallery_album_published(uuid,timestamptz,boolean)','public.delete_gallery_album(uuid,timestamptz)'] LOOP
    PERFORM pg_temp.ok(has_function_privilege('authenticated',signature,'EXECUTE')
      AND NOT has_function_privilege('anon',signature,'EXECUTE')
      AND NOT has_function_privilege('public',signature,'EXECUTE'),'signed-in accounts only: ' || signature);
  END LOOP;
  FOREACH signature IN ARRAY ARRAY['public.gallery_editor(uuid)','public.gallery_album_json(uuid)',
    'public.gallery_album_managed(uuid)'] LOOP
    PERFORM pg_temp.ok(NOT has_function_privilege('authenticated',signature,'EXECUTE')
      AND NOT has_function_privilege('anon',signature,'EXECUTE')
      AND NOT has_function_privilege('public',signature,'EXECUTE'),'no API role calls the helper ' || signature);
  END LOOP;
  -- No API role can read or write the two tables, and row-level security is on.
  FOREACH relation_name IN ARRAY ARRAY['gallery_albums','gallery_photos'] LOOP
    PERFORM pg_temp.ok(NOT has_table_privilege('anon','public.' || relation_name,'SELECT')
      AND NOT has_table_privilege('authenticated','public.' || relation_name,'SELECT')
      AND NOT has_table_privilege('authenticated','public.' || relation_name,'INSERT')
      AND NOT has_table_privilege('authenticated','public.' || relation_name,'UPDATE')
      AND NOT has_table_privilege('authenticated','public.' || relation_name,'DELETE')
      AND (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid=('public.' || relation_name)::regclass),
      'no API role touches ' || relation_name);
  END LOOP;
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon, authenticated',
    (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid=pg_my_temp_schema()));
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.sid(integer),pg_temp.ok(boolean,text),pg_temp.fails(text,text,text),
  pg_temp.as_user(integer,jsonb),pg_temp.aid(text),pg_temp.seen(text),pg_temp.managed(text),pg_temp.line(jsonb),
  pg_temp.logged(),pg_temp.put(text,integer,text,integer) TO anon,authenticated;

-- Accounts: 201 an admin; 202, 203 and 205 photographers; 204 a member.
INSERT INTO auth.users(id,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
SELECT pg_temp.sid(account_number),'gallery-' || account_number || '@example.invalid','{}','{}',now(),now()
  FROM unnest(ARRAY[201,202,203,204,205]) account_number;
UPDATE public.profiles SET roles=ARRAY['admin'] WHERE id=pg_temp.sid(201);
UPDATE public.profiles SET roles=ARRAY['photographer'] WHERE id IN (pg_temp.sid(202),pg_temp.sid(203),pg_temp.sid(205));

-- A visitor reads the published albums, and nothing else.
SET LOCAL ROLE anon;
DO $$
DECLARE albums jsonb; one jsonb;
BEGIN
  albums := public.list_gallery_albums();
  PERFORM pg_temp.ok(jsonb_array_length(albums)=19 AND albums->0->>'slug'='abronzino-south-san-francisco-ac'
    AND albums->18->>'slug'='upsl-athletico','a visitor reads the nineteen albums, the latest first');
  PERFORM pg_temp.ok((SELECT sum((a.album->>'photos')::integer)=1951 FROM jsonb_array_elements(albums) a(album))
    AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(albums) a(album)
      WHERE NOT (a.album ?& ARRAY['slug','title','competition','played_on','legacy','photos','cover'])
         OR (SELECT count(*) FROM jsonb_object_keys(a.album))<>7 OR a.album->>'legacy'<>'true'),
    'each with its seven facts and no other, 1,951 photos in all');
  one := public.gallery_album('swpl-legends-sc');
  PERFORM pg_temp.ok(one->>'title'='CalBlue vs Legends SC' AND one->>'competition'='2026 SWPL Pacific Premier League'
    AND one->>'played_on'='2026-11-14' AND one->>'photos'='159' AND one->>'cover'='27'
    AND jsonb_array_length(one->'numbers')=159 AND one->'numbers'->>0='1' AND one->'numbers'->>158='159',
    'a visitor reads one album, with the numbers of its photos');
  PERFORM pg_temp.fails($q$SELECT public.gallery_album('no-such-album')$q$,'P0001','gallery_not_found');
  PERFORM pg_temp.fails($q$SELECT public.gallery_album('Not A Slug')$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.gallery_album(NULL)$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails('SELECT public.list_gallery_albums_to_manage()','42501');
  PERFORM pg_temp.fails($q$SELECT public.save_gallery_album(NULL,NULL,'{"title":"Mine","played_on":"2026-12-05"}')$q$,'42501');
  PERFORM pg_temp.fails(format('SELECT public.set_gallery_album_published(%L,now(),false)',pg_temp.aid('tiger')),'42501');
  PERFORM pg_temp.fails(format('SELECT public.delete_gallery_album(%L,now())',pg_temp.aid('tiger')),'42501');
  PERFORM pg_temp.fails('SELECT count(*) FROM public.gallery_albums','42501');
  PERFORM pg_temp.fails('SELECT count(*) FROM public.gallery_photos','42501');
  PERFORM pg_temp.fails(format('SELECT public.gallery_editor(%L)',pg_temp.sid(201)),'42501');
  PERFORM pg_temp.fails(format('SELECT public.gallery_album_json(%L)',pg_temp.aid('tiger')),'42501');
  PERFORM pg_temp.fails(format('SELECT public.gallery_album_managed(%L)',pg_temp.aid('tiger')),'42501');
END $$;
RESET ROLE;

-- A member reads what a visitor reads, and can do nothing a photographer does: not by the
-- functions, not with a token that names the role, not by writing the tables.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(204,'["photographer","admin"]');
DO $$ BEGIN
  PERFORM pg_temp.ok(jsonb_array_length(public.list_gallery_albums())=19
    AND public.gallery_album('tiger')->>'photos'='135','a member reads the published albums too');
  PERFORM pg_temp.fails('SELECT public.list_gallery_albums_to_manage()','42501','gallery_forbidden');
  PERFORM pg_temp.fails($q$SELECT public.save_gallery_album(NULL,NULL,'{"title":"Mine","played_on":"2026-12-05"}')$q$,
    '42501','gallery_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.set_gallery_album_published(%L,%L,false)',pg_temp.aid('tiger'),pg_temp.seen('tiger')),
    '42501','gallery_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.delete_gallery_album(%L,%L)',pg_temp.aid('tiger'),pg_temp.seen('tiger')),
    '42501','gallery_forbidden');
  PERFORM pg_temp.fails($q$INSERT INTO public.gallery_albums(slug,title,played_on) VALUES ('mine','Mine','2026-12-05')$q$,'42501');
  PERFORM pg_temp.fails($q$UPDATE public.gallery_albums SET title='Mine'$q$,'42501');
  PERFORM pg_temp.fails('DELETE FROM public.gallery_photos','42501');
END $$;

-- A photographer. The token names no role: what counts is the account's row.
SELECT pg_temp.as_user(202);
DO $$
DECLARE listed jsonb; made jsonb; second jsonb; third jsonb; early jsonb;
BEGIN
  listed := public.list_gallery_albums_to_manage()->'albums';
  PERFORM pg_temp.ok(jsonb_array_length(listed)=19 AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(listed) a(album)
      WHERE pg_temp.line(a.album) NOT LIKE 'true/false/false/%' OR NOT (a.album ?& ARRAY['id','updated_at'])),
    'a photographer is offered the nineteen albums of before, and may change none of them');
  made := public.save_gallery_album(NULL,NULL,
    '{"title":"  CalBlue  vs Invented   FC ","played_on":"2026-12-05","competition":" Winter  friendly "}');
  PERFORM pg_temp.ok(made->>'slug'='2026-12-05-calblue-vs-invented-fc' AND made->>'title'='CalBlue vs Invented FC'
    AND made->>'competition'='Winter friendly' AND made->>'played_on'='2026-12-05' AND made->>'legacy'='false'
    AND pg_temp.line(made)='false/true/true/0/none' AND (made->>'id')::uuid=pg_temp.aid('2026-12-05-calblue-vs-invented-fc'),
    'a photographer creates an album: a draft of their own, in a folder named by its day and title');
  second := public.save_gallery_album(NULL,NULL,'{"title":"CalBlue vs Invented FC","played_on":"2026-12-05"}');
  PERFORM pg_temp.ok(second->>'slug'='2026-12-05-calblue-vs-invented-fc-2' AND second->'competition'='null'::jsonb,
    'a second album of that day and title gets a folder of its own; a competition is not required');
  third := public.save_gallery_album(NULL,NULL,'{"title":"周六友谊赛","played_on":"2026-12-05","competition":null}');
  PERFORM pg_temp.ok(third->>'slug'='2026-12-05-album' AND third->>'title'='周六友谊赛',
    'a title without plain letters still gets a folder');
  early := public.save_gallery_album(NULL,NULL,'{"title":"Founding season","played_on":"1996-05-04"}');
  PERFORM pg_temp.ok(early->>'slug'='1996-05-04-founding-season','an album of the club''s early years can be made');
  -- What is not an album's details is refused, and leaves nothing behind.
  PERFORM pg_temp.fails($q$SELECT public.save_gallery_album(NULL,NULL,'{"played_on":"2026-12-05"}')$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.save_gallery_album(NULL,NULL,'{"title":"   ","played_on":"2026-12-05"}')$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.save_gallery_album(NULL,NULL,'{"title":5,"played_on":"2026-12-05"}')$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.save_gallery_album(NULL,NULL,%L)',
    jsonb_build_object('title',repeat('x',121),'played_on','2026-12-05')),'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.save_gallery_album(NULL,NULL,'{"title":"a\u0007b","played_on":"2026-12-05"}')$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.save_gallery_album(NULL,NULL,'{"title":"No day"}')$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.save_gallery_album(NULL,NULL,'{"title":"Day","played_on":"2026-02-30"}')$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.save_gallery_album(NULL,NULL,'{"title":"Day","played_on":"2026-13-01"}')$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.save_gallery_album(NULL,NULL,'{"title":"Day","played_on":"2026-12-5"}')$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.save_gallery_album(NULL,NULL,'{"title":"Day","played_on":20261205}')$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.save_gallery_album(NULL,NULL,'{"title":"Day","played_on":"1989-12-31"}')$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.save_gallery_album(NULL,NULL,%L)',jsonb_build_object('title','Day',
    'played_on',to_char((now() AT TIME ZONE 'America/Los_Angeles')::date+2,'YYYY-MM-DD'))),'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.save_gallery_album(NULL,NULL,'{"title":"Key","played_on":"2026-12-05","slug":"mine"}')$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.save_gallery_album(NULL,NULL,'{"title":"Key","played_on":"2026-12-05","competition":5}')$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.save_gallery_album(NULL,NULL,%L)',
    jsonb_build_object('title','Long','played_on','2026-12-05','competition',repeat('x',121))),'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.save_gallery_album(NULL,NULL,'{"title":"Cover","played_on":"2026-12-05","cover":1}')$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.save_gallery_album(NULL,now(),'{"title":"Seen","played_on":"2026-12-05"}')$q$,'22023','gallery_invalid');
  PERFORM pg_temp.fails('SELECT public.save_gallery_album(NULL,NULL,NULL)','22023','gallery_invalid');
  PERFORM pg_temp.fails($q$SELECT public.save_gallery_album(NULL,NULL,'[]')$q$,'22023','gallery_invalid');
  -- Tomorrow is allowed: the day is the club's, and an account's clock may be ahead of it.
  PERFORM pg_temp.ok(public.save_gallery_album(NULL,NULL,jsonb_build_object('title','Tomorrow',
    'played_on',to_char((now() AT TIME ZONE 'America/Los_Angeles')::date+1,'YYYY-MM-DD')))->>'title'='Tomorrow','tomorrow is allowed');
  PERFORM pg_temp.ok(jsonb_array_length(public.list_gallery_albums_to_manage()->'albums')=24,
    'the photographer''s list: the nineteen and their five drafts');
END $$;

-- A draft is the photographer's own: no visitor, no member and no other photographer sees it.
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
SET LOCAL ROLE anon;
DO $$ BEGIN
  PERFORM pg_temp.ok(jsonb_array_length(public.list_gallery_albums())=19,'a visitor does not see a draft in the list');
  PERFORM pg_temp.fails($q$SELECT public.gallery_album('2026-12-05-calblue-vs-invented-fc')$q$,'P0001','gallery_not_found');
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(203);
DO $$
DECLARE album uuid := pg_temp.aid('2026-12-05-calblue-vs-invented-fc'); version timestamptz := pg_temp.seen('2026-12-05-calblue-vs-invented-fc');
BEGIN
  PERFORM pg_temp.ok(jsonb_array_length(public.list_gallery_albums_to_manage()->'albums')=19
    AND pg_temp.managed('2026-12-05-calblue-vs-invented-fc') IS NULL,'another photographer does not see the draft');
  PERFORM pg_temp.fails(format('SELECT public.save_gallery_album(%L,%L,%L)',album,version,
    '{"title":"Theirs","played_on":"2026-12-05"}'),'42501','gallery_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.set_gallery_album_published(%L,%L,true)',album,version),'42501','gallery_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.delete_gallery_album(%L,%L)',album,version),'42501','gallery_forbidden');
  -- An album of before is nobody's own: a photographer changes none of them.
  PERFORM pg_temp.fails(format('SELECT public.save_gallery_album(%L,%L,%L)',pg_temp.aid('tiger'),pg_temp.seen('tiger'),
    '{"title":"Tigers","played_on":"2026-05-24"}'),'42501','gallery_forbidden');
END $$;

-- The photographer changes their album's details. Its folder stays. A version that is not the
-- one last read is refused. An album without a photo has no cover and cannot be published.
SELECT pg_temp.as_user(202);
DO $$
DECLARE slug text := '2026-12-05-calblue-vs-invented-fc'; album uuid := pg_temp.aid('2026-12-05-calblue-vs-invented-fc');
  first_version timestamptz := pg_temp.seen('2026-12-05-calblue-vs-invented-fc'); changed jsonb;
BEGIN
  changed := public.save_gallery_album(album,first_version,
    '{"title":"CalBlue vs Invented United","played_on":"2026-12-06","competition":"Winter friendly"}');
  PERFORM pg_temp.ok(changed->>'slug'=slug AND changed->>'title'='CalBlue vs Invented United' AND changed->>'played_on'='2026-12-06'
    AND (changed->>'updated_at')::timestamptz>first_version AND (changed->>'updated_at')::timestamptz=pg_temp.seen(slug)
    AND pg_temp.line(changed)='false/true/true/0/none','the photographer changes the title and the day; the folder stays');
  PERFORM pg_temp.ok(pg_temp.logged()='update by 202','the audit log says who changed the details');
  PERFORM pg_temp.fails(format('SELECT public.save_gallery_album(%L,%L,%L)',album,first_version,
    '{"title":"Late","played_on":"2026-12-06"}'),'P0001','gallery_conflict');
  PERFORM pg_temp.fails(format('SELECT public.save_gallery_album(%L,NULL,%L)',album,
    '{"title":"Unseen","played_on":"2026-12-06"}'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.save_gallery_album(%L,%L,%L)',pg_temp.sid(999),first_version,
    '{"title":"Nowhere","played_on":"2026-12-06"}'),'P0001','gallery_conflict');
  PERFORM pg_temp.fails(format('SELECT public.save_gallery_album(%L,%L,%L)',album,pg_temp.seen(slug),
    '{"title":"CalBlue vs Invented United","played_on":"2026-12-06","cover":1}'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.set_gallery_album_published(%L,%L,true)',album,pg_temp.seen(slug)),'P0001','gallery_empty');
  PERFORM pg_temp.fails(format('SELECT public.set_gallery_album_published(%L,%L,NULL)',album,pg_temp.seen(slug)),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.set_gallery_album_published(%L,NULL,true)',album),'22023','gallery_invalid');
  PERFORM pg_temp.ok(pg_temp.logged()='update by 202' AND pg_temp.seen(slug)=(changed->>'updated_at')::timestamptz,
    'a refused call changed nothing');
END $$;

-- Photos arrive (the next migration's upload writes these rows): two have arrived, one is still
-- on its way. Only the ones that arrived count; the first of them is the cover until one is chosen.
SELECT pg_temp.put('2026-12-05-calblue-vs-invented-fc',1,'ready',202);
SELECT pg_temp.put('2026-12-05-calblue-vs-invented-fc',2,'pending',202);
SELECT pg_temp.put('2026-12-05-calblue-vs-invented-fc',3,'ready',203);
DO $$
DECLARE slug text := '2026-12-05-calblue-vs-invented-fc'; album uuid := pg_temp.aid('2026-12-05-calblue-vs-invented-fc');
  answer jsonb; published jsonb; again jsonb;
BEGIN
  PERFORM pg_temp.ok(pg_temp.line(pg_temp.managed(slug))='false/true/true/2/1'
    AND pg_temp.logged()='update by 202','photos that arrived are counted; counting them up is no entry in the audit log');
  answer := public.save_gallery_album(album,pg_temp.seen(slug),
    '{"title":"CalBlue vs Invented United","played_on":"2026-12-06","competition":"Winter friendly","cover":3}');
  PERFORM pg_temp.ok(pg_temp.line(answer)='false/true/true/2/3','the photographer chooses the cover');
  PERFORM pg_temp.fails(format('SELECT public.save_gallery_album(%L,%L,%L)',album,pg_temp.seen(slug),
    '{"title":"CalBlue vs Invented United","played_on":"2026-12-06","cover":2}'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.save_gallery_album(%L,%L,%L)',album,pg_temp.seen(slug),
    '{"title":"CalBlue vs Invented United","played_on":"2026-12-06","cover":9}'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.save_gallery_album(%L,%L,%L)',album,pg_temp.seen(slug),
    '{"title":"CalBlue vs Invented United","played_on":"2026-12-06","cover":0}'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.save_gallery_album(%L,%L,%L)',album,pg_temp.seen(slug),
    '{"title":"CalBlue vs Invented United","played_on":"2026-12-06","cover":"3"}'),'22023','gallery_invalid');
  PERFORM pg_temp.fails(format('SELECT public.save_gallery_album(%L,%L,%L)',album,pg_temp.seen(slug),
    '{"title":"CalBlue vs Invented United","played_on":"2026-12-06","cover":1.5}'),'22023','gallery_invalid');
  -- Details saved without naming a cover keep the cover; naming none goes back to the first photo.
  answer := public.save_gallery_album(album,pg_temp.seen(slug),'{"title":"CalBlue vs Invented United","played_on":"2026-12-06"}');
  PERFORM pg_temp.ok(pg_temp.line(answer)='false/true/true/2/3' AND answer->'competition'='null'::jsonb,
    'details saved without a cover keep the cover; a competition that is left out is taken away');
  answer := public.save_gallery_album(album,pg_temp.seen(slug),
    '{"title":"CalBlue vs Invented United","played_on":"2026-12-06","competition":"Winter friendly","cover":null}');
  PERFORM pg_temp.ok(pg_temp.line(answer)='false/true/true/2/1','with no cover chosen it is the first photo again');
  answer := public.save_gallery_album(album,pg_temp.seen(slug),
    '{"title":"CalBlue vs Invented United","played_on":"2026-12-06","competition":"Winter friendly","cover":3}');
  PERFORM pg_temp.ok(pg_temp.logged()='update by 202, update by 202, update by 202, update by 202, update by 202',
    'each change of the details is in the audit log, and each refusal is not');
  -- Publishing. Publishing what is published changes nothing.
  published := public.set_gallery_album_published(album,pg_temp.seen(slug),true);
  PERFORM pg_temp.ok(pg_temp.line(published)='true/true/true/2/3' AND (published->>'updated_at')::timestamptz>(answer->>'updated_at')::timestamptz,
    'the photographer publishes their album');
  again := public.set_gallery_album_published(album,pg_temp.seen(slug),true);
  PERFORM pg_temp.ok(again=published AND pg_temp.seen(slug)=(published->>'updated_at')::timestamptz,
    'publishing a published album changes nothing');
  PERFORM pg_temp.fails(format('SELECT public.set_gallery_album_published(%L,%L,false)',album,(answer->>'updated_at')::timestamptz),
    'P0001','gallery_conflict');
  PERFORM pg_temp.fails(format('SELECT public.delete_gallery_album(%L,%L)',album,pg_temp.seen(slug)),'P0001','gallery_not_empty');
  PERFORM pg_temp.ok(pg_temp.logged()='update by 202, update by 202, update by 202, update by 202, update by 202, update by 202',
    'publishing is in the audit log once');
END $$;

-- Now everyone sees it: first in the list, with the photos that arrived and the chosen cover.
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
SET LOCAL ROLE anon;
DO $$
DECLARE albums jsonb; one jsonb;
BEGIN
  albums := public.list_gallery_albums();
  PERFORM pg_temp.ok(jsonb_array_length(albums)=20 AND albums->0->>'slug'='2026-12-05-calblue-vs-invented-fc'
    AND albums->0->>'title'='CalBlue vs Invented United' AND albums->0->>'played_on'='2026-12-06' AND albums->0->>'legacy'='false'
    AND albums->0->>'photos'='2' AND albums->0->>'cover'='3' AND (SELECT count(*) FROM jsonb_object_keys(albums->0))=7,
    'a visitor sees the published album first, with its seven facts');
  one := public.gallery_album('2026-12-05-calblue-vs-invented-fc');
  PERFORM pg_temp.ok(one->'numbers'='[1,3]'::jsonb AND one->>'photos'='2' AND one->>'cover'='3'
    AND NOT (one ?| ARRAY['id','updated_at','mine','can_edit','published']),
    'and reads its two photos by number: the one still on its way is not among them');
  PERFORM pg_temp.fails($q$SELECT public.gallery_album('2026-12-05-calblue-vs-invented-fc-2')$q$,'P0001','gallery_not_found');
END $$;
RESET ROLE;

-- Another photographer is offered it to add photos to, and may not change it or take it down.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(203);
DO $$
DECLARE slug text := '2026-12-05-calblue-vs-invented-fc'; album uuid := pg_temp.aid('2026-12-05-calblue-vs-invented-fc');
BEGIN
  PERFORM pg_temp.ok(jsonb_array_length(public.list_gallery_albums_to_manage()->'albums')=20
    AND pg_temp.line(pg_temp.managed(slug))='true/false/false/2/3','another photographer is offered the published album');
  PERFORM pg_temp.fails(format('SELECT public.set_gallery_album_published(%L,%L,false)',album,pg_temp.seen(slug)),'42501','gallery_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.save_gallery_album(%L,%L,%L)',album,pg_temp.seen(slug),
    '{"title":"Theirs","played_on":"2026-12-06"}'),'42501','gallery_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.delete_gallery_album(%L,%L)',album,pg_temp.seen(slug)),'42501','gallery_forbidden');
END $$;

-- An admin sees every draft and may change, take down, publish and delete any album that a
-- photographer made. The albums of before are not changed here, by an admin either.
SELECT pg_temp.as_user(201,'["admin"]');
DO $$
DECLARE slug text := '2026-12-05-calblue-vs-invented-fc'; album uuid := pg_temp.aid('2026-12-05-calblue-vs-invented-fc');
  answer jsonb; gone uuid;
BEGIN
  PERFORM pg_temp.ok(jsonb_array_length(public.list_gallery_albums_to_manage()->'albums')=24
    AND pg_temp.line(pg_temp.managed(slug))='true/false/true/2/3'
    AND pg_temp.line(pg_temp.managed('2026-12-05-calblue-vs-invented-fc-2'))='false/false/true/0/none'
    AND pg_temp.line(pg_temp.managed('tiger'))='true/false/false/135/127',
    'an admin sees every draft, may change what photographers made, and not the albums of before');
  answer := public.set_gallery_album_published(album,pg_temp.seen(slug),false);
  PERFORM pg_temp.ok(pg_temp.line(answer)='false/false/true/2/3','an admin takes a photographer''s album down');
  PERFORM pg_temp.ok(jsonb_array_length(public.list_gallery_albums())=19,'it is gone from the public list');
  answer := public.set_gallery_album_published(album,pg_temp.seen(slug),true);
  answer := public.save_gallery_album(album,pg_temp.seen(slug),
    '{"title":"CalBlue vs Invented United (friendly)","played_on":"2026-12-06","competition":"Winter friendly"}');
  PERFORM pg_temp.ok(pg_temp.line(answer)='true/false/true/2/3' AND answer->>'title'='CalBlue vs Invented United (friendly)',
    'an admin publishes it again and changes its title');
  PERFORM pg_temp.fails(format('SELECT public.save_gallery_album(%L,%L,%L)',pg_temp.aid('tiger'),pg_temp.seen('tiger'),
    '{"title":"Tigers","played_on":"2026-05-24"}'),'42501','gallery_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.set_gallery_album_published(%L,%L,false)',pg_temp.aid('tiger'),pg_temp.seen('tiger')),
    '42501','gallery_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.delete_gallery_album(%L,%L)',pg_temp.aid('tiger'),pg_temp.seen('tiger')),
    '42501','gallery_forbidden');
  -- Deleting: an album with photos stays; an empty one goes, as it was last read.
  PERFORM pg_temp.fails(format('SELECT public.delete_gallery_album(%L,%L)',album,pg_temp.seen(slug)),'P0001','gallery_not_empty');
  PERFORM pg_temp.fails(format('SELECT public.delete_gallery_album(%L,%L)',pg_temp.aid('2026-12-05-album'),now()-interval '1 day'),
    'P0001','gallery_conflict');
  gone := public.delete_gallery_album(pg_temp.aid('2026-12-05-album'),pg_temp.seen('2026-12-05-album'));
  PERFORM pg_temp.ok(gone IS NOT NULL AND pg_temp.aid('2026-12-05-album') IS NULL
    AND jsonb_array_length(public.list_gallery_albums_to_manage()->'albums')=23,'an admin deletes a photographer''s empty album');
  PERFORM pg_temp.fails(format('SELECT public.delete_gallery_album(%L,now())',gone),'P0001','gallery_conflict');
END $$;
SELECT pg_temp.as_user(202);
DO $$
DECLARE gone uuid;
BEGIN
  PERFORM pg_temp.ok(pg_temp.line(pg_temp.managed('2026-12-05-calblue-vs-invented-fc'))='true/true/true/2/3',
    'the photographer''s album is still theirs after an admin changed it');
  gone := public.delete_gallery_album(pg_temp.aid('2026-12-05-calblue-vs-invented-fc-2'),pg_temp.seen('2026-12-05-calblue-vs-invented-fc-2'));
  PERFORM pg_temp.ok(gone IS NOT NULL AND pg_temp.aid('2026-12-05-calblue-vs-invented-fc-2') IS NULL,
    'the photographer deletes an empty album of their own');
  PERFORM pg_temp.ok(pg_temp.logged()='update by 202, update by 202, update by 202, update by 202, update by 202, update by 202, '
    || 'update by 201, update by 201, update by 201, delete by 201, delete by 202',
    'the audit log holds every change and both deletions, each with who made it, and no creation');
END $$;

-- Twenty drafts at a time for one photographer.
SELECT pg_temp.as_user(205);
DO $$
DECLARE made integer := 0;
BEGIN
  FOR made IN 1..20 LOOP
    PERFORM public.save_gallery_album(NULL,NULL,jsonb_build_object('title','Draft ' || made,'played_on','2026-11-01'));
  END LOOP;
  PERFORM pg_temp.fails($q$SELECT public.save_gallery_album(NULL,NULL,'{"title":"One too many","played_on":"2026-11-01"}')$q$,
    'P0001','gallery_limit');
  PERFORM pg_temp.ok(jsonb_array_length(public.list_gallery_albums_to_manage()->'albums')=40,
    'a photographer has twenty drafts at a time: the twenty-first is refused');
END $$;

-- A role that is taken away counts at once, with the token the account already has.
SELECT pg_temp.as_user(201,'["admin"]');
SELECT public.set_photographer(pg_temp.sid(203),false);
SELECT pg_temp.as_user(203,'["photographer"]');
DO $$ BEGIN
  PERFORM pg_temp.fails('SELECT public.list_gallery_albums_to_manage()','42501','gallery_forbidden');
  PERFORM pg_temp.fails($q$SELECT public.save_gallery_album(NULL,NULL,'{"title":"Late","played_on":"2026-12-05"}')$q$,
    '42501','gallery_forbidden');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);

-- An account that is deleted leaves its albums behind: nobody's own, for the admins to look after.
DELETE FROM auth.users WHERE id=pg_temp.sid(205);
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(202);
DO $$ BEGIN
  PERFORM pg_temp.ok(jsonb_array_length(public.list_gallery_albums_to_manage()->'albums')=22,
    'the drafts of a deleted account are not offered to a photographer');
END $$;
SELECT pg_temp.as_user(201,'["admin"]');
DO $$ BEGIN
  PERFORM pg_temp.ok(jsonb_array_length(public.list_gallery_albums_to_manage()->'albums')=42
    AND pg_temp.line(pg_temp.managed('2026-11-01-draft-1'))='false/false/true/0/none',
    'an admin still sees them and may change them');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);

DO $$ BEGIN
  -- An account that changed an album is named in the audit log, which is kept: it cannot be deleted.
  PERFORM pg_temp.fails(format('DELETE FROM auth.users WHERE id=%L',pg_temp.sid(202)),'23503',
    'update or delete on table "profiles" violates foreign key constraint "audit_log_actor_id_fkey" on table "audit_log"');
  PERFORM pg_temp.ok((SELECT count(*)=19 AND bool_and(a.published_at IS NOT NULL) FROM public.gallery_albums a WHERE a.legacy)
    AND (SELECT count(*)=1951 FROM public.gallery_photos p JOIN public.gallery_albums a ON a.id=p.album_id WHERE a.legacy),
    'at the end the albums of before are as they were');
  PERFORM pg_temp.ok((SELECT count(*)=23 FROM public.gallery_albums a WHERE NOT a.legacy)
    AND (SELECT count(*)=1 FROM public.gallery_albums a WHERE NOT a.legacy AND a.published_at IS NOT NULL)
    AND (SELECT count(*)=20 FROM public.gallery_albums a WHERE NOT a.legacy AND a.created_by IS NULL),
    'and beside them: one published album and twenty-two drafts, twenty of them nobody''s own');
  RAISE NOTICE '0019 gallery album smoke passed; rolling back.';
END $$;
ROLLBACK;
