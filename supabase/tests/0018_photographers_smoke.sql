-- Owner-run ONLY on an idle disposable project with 0001–0018 installed and
-- every business table empty (at most one bootstrap admin account).
-- Synthetic JWT claims and roles; not real Auth or PostgREST.
-- Run the WHOLE script through ROLLBACK. Never run on a member-data project.
BEGIN ISOLATION LEVEL READ COMMITTED;
SELECT set_config('request.jwt.claims','{}',true);
SELECT set_config('request.jwt.claim.sub','',true);
SELECT set_config('request.jwt.claim.role','',true);

CREATE FUNCTION pg_temp.sid(p_number integer) RETURNS uuid LANGUAGE sql SECURITY INVOKER AS $$
  SELECT ('c0480000-0000-4000-8000-' || lpad(p_number::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.ok(p_passed boolean,p_label text) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  IF p_passed IS DISTINCT FROM true THEN RAISE EXCEPTION 'Photographer smoke failed: %',p_label; END IF;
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
      RAISE EXCEPTION 'Photographer smoke expected % / % from %, received % / %',
        p_state,p_message,p_statement,actual_state,actual_message;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'Photographer smoke expected error % from %',p_state,p_statement;
END $$;
CREATE FUNCTION pg_temp.as_user(p_number integer,p_roles jsonb DEFAULT '[]') RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.sid(p_number),
    'role','authenticated','app_metadata',jsonb_build_object('roles',p_roles))::text,true);
END $$;
-- What the database holds for an account, read as this script's owner under any role:
-- "its roles | the roles mirrored into its token | its request".
CREATE FUNCTION pg_temp.holds(p_number integer) RETURNS text LANGUAGE sql SECURITY DEFINER AS $$
  SELECT array_to_string(p.roles,',') || ' | '
      || coalesce((SELECT string_agg(listed.role,',' ORDER BY listed.ordinality)
                     FROM jsonb_array_elements_text(u.raw_app_meta_data->'roles') WITH ORDINALITY listed(role,ordinality)),'')
      || ' | ' || coalesce((SELECT r.status || CASE WHEN r.decided_by IS NULL THEN '' ELSE ' by ' || right(r.decided_by::text,3) END
                              FROM public.photographer_requests r WHERE r.account_id=p.id),'no request')
    FROM public.profiles p JOIN auth.users u ON u.id=p.id WHERE p.id=pg_temp.sid(p_number)
$$;
-- The caller's own standing, as the app reads it, in one line.
CREATE FUNCTION pg_temp.standing() RETURNS text LANGUAGE sql SECURITY INVOKER AS $$
  SELECT (s->>'photographer') || '/' || (s->>'admin') || '/' || (s->>'request') || '/'
      || CASE WHEN s->'requested_at'='null'::jsonb THEN 'no time' ELSE 'a time' END
    FROM public.photographer_status() s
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
    'photographer_requests'] LOOP
    EXECUTE format('SELECT count(*) FROM public.%I',relation_name) INTO found_rows;
    PERFORM pg_temp.ok(found_rows=0,'empty scratch ' || relation_name);
  END LOOP;
  PERFORM pg_temp.ok(to_regprocedure('public.set_photographer(uuid,boolean)') IS NOT NULL,'0018 installed');
  -- A signed-in account may call the five; a visitor and PUBLIC may not. No API role may call the helpers.
  FOREACH signature IN ARRAY ARRAY['public.photographer_status()','public.request_photographer(text)',
    'public.list_photographers()','public.set_photographer(uuid,boolean)','public.decline_photographer_request(uuid)'] LOOP
    PERFORM pg_temp.ok(has_function_privilege('authenticated',signature,'EXECUTE')
      AND NOT has_function_privilege('anon',signature,'EXECUTE')
      AND NOT has_function_privilege('public',signature,'EXECUTE'),'signed-in accounts only: ' || signature);
  END LOOP;
  FOREACH signature IN ARRAY ARRAY['public.is_photographer()','public.photographer_person(uuid)'] LOOP
    PERFORM pg_temp.ok(NOT has_function_privilege('authenticated',signature,'EXECUTE')
      AND NOT has_function_privilege('anon',signature,'EXECUTE')
      AND NOT has_function_privilege('public',signature,'EXECUTE'),'no API role calls the helper ' || signature);
  END LOOP;
  -- No API role can read or write the table of requests, and row-level security is on.
  PERFORM pg_temp.ok(NOT has_table_privilege('anon','public.photographer_requests','SELECT')
    AND NOT has_table_privilege('authenticated','public.photographer_requests','SELECT')
    AND NOT has_table_privilege('authenticated','public.photographer_requests','INSERT')
    AND NOT has_table_privilege('authenticated','public.photographer_requests','UPDATE')
    AND NOT has_table_privilege('authenticated','public.photographer_requests','DELETE')
    AND (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid='public.photographer_requests'::regclass),
    'no API role touches the table of requests');
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon, authenticated',
    (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid=pg_my_temp_schema()));
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.sid(integer),pg_temp.ok(boolean,text),pg_temp.fails(text,text,text),
  pg_temp.as_user(integer,jsonb),pg_temp.holds(integer),pg_temp.standing() TO anon,authenticated;

-- Accounts: 101 and 106 admins; 102-105 members. 102 and 105 have a player profile, 105 with a Chinese name.
INSERT INTO auth.users(id,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
SELECT pg_temp.sid(account_number),'photographer-' || account_number || '@example.invalid','{}','{}',now(),now()
  FROM unnest(ARRAY[101,102,103,104,105,106]) account_number;
UPDATE public.profiles SET roles=ARRAY['admin'] WHERE id IN (pg_temp.sid(101),pg_temp.sid(106));
UPDATE public.profiles SET roles=ARRAY['coach'] WHERE id=pg_temp.sid(104);
UPDATE public.profiles SET display_name='Account Three' WHERE id=pg_temp.sid(103);
INSERT INTO public.players(id,account_id,display_name,chinese_name) VALUES
  (pg_temp.sid(602),pg_temp.sid(102),'Member A',NULL),(pg_temp.sid(605),pg_temp.sid(105),'Member D','示例');

-- The role is a role an account's row may hold; a role nobody defined still is not.
DO $$ BEGIN
  PERFORM pg_temp.fails(format('UPDATE public.profiles SET roles=ARRAY[''wizard''] WHERE id=%L',pg_temp.sid(105)),'23514');
  PERFORM pg_temp.ok(pg_temp.holds(101)='admin | admin | no request' AND pg_temp.holds(102)=' |  | no request'
    AND pg_temp.holds(104)='coach | coach | no request','six accounts, nobody a photographer, nobody asked');
END $$;

-- A visitor can call none of the five.
SET LOCAL ROLE anon;
DO $$ BEGIN
  PERFORM pg_temp.fails('SELECT public.photographer_status()','42501');
  PERFORM pg_temp.fails('SELECT public.request_photographer(''please'')','42501');
  PERFORM pg_temp.fails('SELECT public.list_photographers()','42501');
  PERFORM pg_temp.fails(format('SELECT public.set_photographer(%L,true)',pg_temp.sid(102)),'42501');
  PERFORM pg_temp.fails(format('SELECT public.decline_photographer_request(%L)',pg_temp.sid(102)),'42501');
END $$;
RESET ROLE;

-- A member: not a photographer, has not asked. They can give the role to nobody, themselves
-- included, by the functions or by writing their own row, and cannot read who asked.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(102);
DO $$ BEGIN
  PERFORM pg_temp.ok(pg_temp.standing()='false/false/none/no time','a member starts as no photographer, with no request');
  PERFORM pg_temp.fails('SELECT public.list_photographers()','42501','photographer_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.set_photographer(%L,true)',pg_temp.sid(102)),'42501','photographer_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.decline_photographer_request(%L)',pg_temp.sid(103)),'42501','photographer_forbidden');
  PERFORM pg_temp.fails(format('UPDATE public.profiles SET roles=ARRAY[''photographer''] WHERE id=%L',pg_temp.sid(102)),
    '42501','profile_roles_forbidden');
  PERFORM pg_temp.fails('SELECT count(*) FROM public.photographer_requests','42501');
  PERFORM pg_temp.fails('SELECT public.is_photographer()','42501');
  PERFORM pg_temp.fails(format('SELECT public.photographer_person(%L)',pg_temp.sid(101)),'42501');
  -- A note of more than 300 characters, or with a control character, is refused.
  PERFORM pg_temp.fails(format('SELECT public.request_photographer(%L)',repeat('x',301)),'22023','photographer_invalid');
  PERFORM pg_temp.fails(format('SELECT public.request_photographer(%L)','a' || chr(7) || 'b'),'22023','photographer_invalid');
  PERFORM pg_temp.ok(pg_temp.holds(102)=' |  | no request','a refused call changed nothing');
END $$;

-- The member asks, with a note typed over two lines. The note is kept on one line. Asking again
-- while it waits changes nothing.
DO $$
DECLARE answer jsonb; again jsonb;
BEGIN
  answer := public.request_photographer(E'  I take   photos\nat the Saturday games ');
  PERFORM pg_temp.ok(answer->>'request'='pending' AND answer->>'photographer'='false' AND answer->>'requested_at' IS NOT NULL,
    'the member asks: the request waits');
  again := public.request_photographer('Another note');
  PERFORM pg_temp.ok(again=answer AND pg_temp.standing()='false/false/pending/a time','asking again changes nothing');
END $$;
SELECT pg_temp.as_user(103);
DO $$ BEGIN
  PERFORM pg_temp.ok(public.request_photographer()->>'request'='pending','a member asks without a note');
END $$;
SELECT pg_temp.as_user(105);
DO $$ BEGIN
  PERFORM pg_temp.ok(public.request_photographer('   ')->>'request'='pending','a note of spaces is no note');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
DO $$ BEGIN
  PERFORM pg_temp.ok((SELECT r.note='I take photos at the Saturday games' FROM public.photographer_requests r WHERE r.account_id=pg_temp.sid(102))
    AND (SELECT r.note IS NULL FROM public.photographer_requests r WHERE r.account_id=pg_temp.sid(103))
    AND (SELECT r.note IS NULL FROM public.photographer_requests r WHERE r.account_id=pg_temp.sid(105))
    AND pg_temp.holds(102)=' |  | pending','three requests wait; the first note is kept, on one line');
END $$;

-- An admin reads who is waiting, with the name on the sign-up lists, the Chinese name, the
-- account's own name and the email; and that nobody is a photographer yet.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(101,'["admin"]');
DO $$
DECLARE listed jsonb;
BEGIN
  listed := public.list_photographers();
  PERFORM pg_temp.ok(jsonb_array_length(listed->'requests')=3 AND jsonb_array_length(listed->'photographers')=0,
    'an admin sees three requests and no photographer');
  PERFORM pg_temp.ok(listed->'requests'->0->>'account_id'=pg_temp.sid(102)::text
    AND listed->'requests'->0->>'player'='Member A' AND listed->'requests'->0->>'chinese_name'=''
    AND listed->'requests'->0->>'email'='photographer-102@example.invalid'
    AND listed->'requests'->0->>'note'='I take photos at the Saturday games'
    AND listed->'requests'->0->>'requested_at' IS NOT NULL
    AND listed->'requests'->1->>'display_name'='Account Three' AND listed->'requests'->1->>'player'=''
    AND listed->'requests'->1->'note'='null'::jsonb
    AND listed->'requests'->2->>'player'='Member D' AND listed->'requests'->2->>'chinese_name'='示例',
    'each request names the account as the admins know it');
END $$;

-- The admin approves the first. The role is in the account's row and mirrored into its token;
-- the request is answered; the audit log has the change, with who made it.
DO $$
DECLARE answer jsonb;
BEGIN
  answer := public.set_photographer(pg_temp.sid(102),true);
  PERFORM pg_temp.ok(answer->>'account_id'=pg_temp.sid(102)::text AND answer->>'photographer'='true' AND answer->>'player'='Member A',
    'the admin approves: the answer is the account, a photographer');
  PERFORM pg_temp.ok(pg_temp.holds(102)='photographer | photographer | approved by 101',
    'the role is in the row and in the token, and the request is answered by that admin');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
DO $$ BEGIN
  PERFORM pg_temp.ok((SELECT count(*)=1 FROM public.audit_log a WHERE a.table_name='profiles' AND a.action='update'
      AND a.row_id=pg_temp.sid(102)::text AND a.actor_id=pg_temp.sid(101)
      AND a.before->'roles'='[]'::jsonb AND a.after->'roles'='["photographer"]'::jsonb),
    'the audit log holds the change of roles and who made it');
END $$;
-- For the member it counts at once, with the token they already had (which does not name the role).
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(102);
DO $$ BEGIN
  PERFORM pg_temp.ok(pg_temp.standing()='true/false/none/no time','the member is a photographer at once, with the same token');
  PERFORM pg_temp.fails('SELECT public.request_photographer()','P0001','photographer_conflict');
  -- A photographer is not an admin.
  PERFORM pg_temp.fails('SELECT public.list_photographers()','42501','photographer_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.set_photographer(%L,true)',pg_temp.sid(105)),'42501','photographer_forbidden');
END $$;
RESET ROLE;
-- The helper later migrations ask: a photographer and an admin may; a member and a visitor may not.
DO $$ BEGIN
  PERFORM pg_temp.as_user(102); PERFORM pg_temp.ok(public.is_photographer(),'the helper: a photographer may');
  PERFORM pg_temp.as_user(103); PERFORM pg_temp.ok(NOT public.is_photographer(),'the helper: a member who only asked may not');
  PERFORM pg_temp.as_user(101,'["admin"]'); PERFORM pg_temp.ok(public.is_photographer(),'the helper: an admin may');
  PERFORM set_config('request.jwt.claims','{}',true);
  PERFORM pg_temp.ok(NOT public.is_photographer(),'the helper: a visitor may not');
END $$;

-- The admin turns the second request down. That member is told so, and cannot ask again.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(101,'["admin"]');
DO $$
DECLARE answer jsonb;
BEGIN
  answer := public.decline_photographer_request(pg_temp.sid(103));
  PERFORM pg_temp.ok(answer->>'account_id'=pg_temp.sid(103)::text AND answer->>'photographer'='false'
    AND pg_temp.holds(103)=' |  | declined by 101','the admin turns a request down');
  -- There is nothing more to turn down: not twice, not a request that was approved, not an account that never asked.
  PERFORM pg_temp.fails(format('SELECT public.decline_photographer_request(%L)',pg_temp.sid(103)),'P0001','photographer_conflict');
  PERFORM pg_temp.fails(format('SELECT public.decline_photographer_request(%L)',pg_temp.sid(102)),'P0001','photographer_conflict');
  PERFORM pg_temp.fails(format('SELECT public.decline_photographer_request(%L)',pg_temp.sid(104)),'P0001','photographer_conflict');
  PERFORM pg_temp.fails('SELECT public.decline_photographer_request(NULL)','22023','photographer_invalid');
  -- What is not an account, or not a yes or a no.
  PERFORM pg_temp.fails('SELECT public.set_photographer(NULL,true)','22023','photographer_invalid');
  PERFORM pg_temp.fails(format('SELECT public.set_photographer(%L,NULL)',pg_temp.sid(104)),'22023','photographer_invalid');
  PERFORM pg_temp.fails(format('SELECT public.set_photographer(%L,true)',pg_temp.sid(999)),'P0001','photographer_conflict');
END $$;
SELECT pg_temp.as_user(103);
DO $$ BEGIN
  PERFORM pg_temp.ok(pg_temp.standing()='false/false/declined/no time','the member reads that the request was turned down');
  PERFORM pg_temp.fails('SELECT public.request_photographer(''again'')','P0001','photographer_conflict');
END $$;

-- The admin gives the role directly: to an account that never asked (and has another role, which
-- it keeps), and to the one that was turned down.
SELECT pg_temp.as_user(101,'["admin"]');
DO $$ BEGIN
  PERFORM pg_temp.ok(public.set_photographer(pg_temp.sid(104),true)->>'photographer'='true'
    AND pg_temp.holds(104)='coach,photographer | coach,photographer | approved by 101',
    'the admin gives the role to an account that never asked; its other role stays');
  PERFORM pg_temp.ok(public.set_photographer(pg_temp.sid(103),true)->>'photographer'='true'
    AND pg_temp.holds(103)='photographer | photographer | approved by 101',
    'the admin gives the role to the account that was turned down');
END $$;
-- Another admin gives it again: nothing changes, and the first admin stays the one who gave it.
SELECT pg_temp.as_user(106,'["admin"]');
DO $$
DECLARE listed jsonb;
BEGIN
  PERFORM pg_temp.ok(public.set_photographer(pg_temp.sid(104),true)->>'photographer'='true'
    AND pg_temp.holds(104)='coach,photographer | coach,photographer | approved by 101','giving the role twice changes nothing');
  listed := public.list_photographers();
  PERFORM pg_temp.ok(jsonb_array_length(listed->'requests')=1 AND listed->'requests'->0->>'account_id'=pg_temp.sid(105)::text
    AND jsonb_array_length(listed->'photographers')=3
    AND (SELECT string_agg(right(holder->>'account_id',3),',' ORDER BY holder->>'account_id')='102,103,104'
           FROM jsonb_array_elements(listed->'photographers') holder)
    AND (SELECT bool_and(holder->>'since' IS NOT NULL) FROM jsonb_array_elements(listed->'photographers') holder),
    'the list: one request still waits, three photographers, each with the day they were made one');
END $$;

-- An admin is not a photographer by that, but may do what photographers do. An admin can be
-- made one and unmade, and stays an admin.
SELECT pg_temp.as_user(101,'["admin"]');
DO $$ BEGIN
  PERFORM pg_temp.ok(pg_temp.standing()='false/true/none/no time','an admin reads: no photographer, an admin');
  PERFORM pg_temp.ok(public.set_photographer(pg_temp.sid(101),true)->>'photographer'='true'
    AND pg_temp.holds(101)='admin,photographer | admin,photographer | approved by 101'
    AND pg_temp.standing()='true/true/none/no time','an admin can be made a photographer');
  PERFORM pg_temp.ok(public.set_photographer(pg_temp.sid(101),false)->>'photographer'='false'
    AND pg_temp.holds(101)='admin | admin | no request','and unmade: still an admin');
END $$;

-- The admin takes the role away. It is gone from the row and from the token, the request is
-- forgotten, the other role stays, and the member may ask again.
DO $$ BEGIN
  PERFORM pg_temp.ok(public.set_photographer(pg_temp.sid(102),false)->>'photographer'='false'
    AND pg_temp.holds(102)=' |  | no request','the admin takes the role away: row, token and request');
  PERFORM pg_temp.ok(public.set_photographer(pg_temp.sid(102),false)->>'photographer'='false'
    AND pg_temp.holds(102)=' |  | no request','taking it away twice changes nothing');
  PERFORM pg_temp.ok(public.set_photographer(pg_temp.sid(104),false)->>'photographer'='false'
    AND pg_temp.holds(104)='coach | coach | no request','the other role of an account stays');
END $$;
SELECT pg_temp.as_user(102);
DO $$ BEGIN
  PERFORM pg_temp.ok(pg_temp.standing()='false/false/none/no time','the member is no photographer any more, at once');
  PERFORM pg_temp.ok(public.request_photographer('Back for the spring season')->>'request'='pending',
    'and may ask again');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);

-- An account that is deleted takes its request with it.
DELETE FROM auth.users WHERE id=pg_temp.sid(105);
DO $$ BEGIN
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM public.photographer_requests r WHERE r.account_id=pg_temp.sid(105))
    AND (SELECT count(*)=2 FROM public.photographer_requests),'a deleted account takes its request with it');
  PERFORM pg_temp.ok((SELECT count(*)=1 FROM public.profiles p WHERE 'photographer'=ANY(p.roles))
    AND pg_temp.holds(103)='photographer | photographer | approved by 101' AND pg_temp.holds(102)=' |  | pending'
    AND pg_temp.holds(106)='admin | admin | no request',
    'at the end: one photographer, one request waiting, the admins as they were');
  RAISE NOTICE '0018 photographer smoke passed; rolling back.';
END $$;
ROLLBACK;
