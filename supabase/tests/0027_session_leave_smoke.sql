-- Owner-run ONLY on an idle disposable project with 0001–0027 installed and no accounts or data.
-- Synthetic claims, real API roles. Run the whole script through ROLLBACK, never on production.
BEGIN ISOLATION LEVEL READ COMMITTED;
SELECT set_config('request.jwt.claims','{}',true);
SELECT set_config('request.jwt.claim.sub','',true);
SELECT set_config('request.jwt.claim.role','',true);

CREATE FUNCTION pg_temp.sid(n integer) RETURNS uuid LANGUAGE sql SECURITY INVOKER AS $$
  SELECT ('c0570000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.ok(passed boolean,label text) RETURNS void LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  IF passed IS DISTINCT FROM true THEN RAISE EXCEPTION 'Leave smoke failed: %',label; END IF;
END $$;
CREATE FUNCTION pg_temp.fails(statement_text text,expected text,message text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  BEGIN
    EXECUTE statement_text;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE <> expected OR (message IS NOT NULL AND SQLERRM <> message) THEN RAISE; END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'Expected refusal % for %',expected,statement_text;
END $$;
CREATE FUNCTION pg_temp.as_user(n integer,roles jsonb DEFAULT '[]') RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.sid(n),
    'role','authenticated','app_metadata',jsonb_build_object('roles',roles))::text,true);
END $$;
CREATE FUNCTION pg_temp.redacted(page jsonb,expected integer) RETURNS boolean LANGUAGE sql SECURITY INVOKER AS $$
  SELECT page->'can_view_leave_reasons' = 'false'::jsonb AND page->'roster' = 'null'::jsonb
    AND jsonb_array_length(page->'leaves') = expected AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(page->'leaves') item
       WHERE jsonb_typeof(item->'display_name') IS DISTINCT FROM 'string'
          OR item - ARRAY['display_name','chinese_name','photo_url'] IS DISTINCT FROM
             '{"reason":null,"cancelled_at":null,"player_id":null,"team_name":null}'::jsonb)
    AND page::text NOT LIKE '%PRIVATE-%'
$$;

DO $$
DECLARE rel text;
BEGIN
  PERFORM pg_temp.ok(current_user = pg_catalog.pg_get_userbyid((SELECT relowner FROM pg_catalog.pg_class
    WHERE oid='public.game_registrations'::regclass)), 'table owner session');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT FROM auth.users),'empty disposable Auth');
  FOREACH rel IN ARRAY ARRAY['profiles','players','clubs','teams','competitions','venues','games','role_grants',
    'competition_registrations','game_registrations','fee_schedules','billing_periods','charges','payments',
    'period_player_summaries','period_account_summaries','session_teams','session_guests','session_leaves'] LOOP
    EXECUTE format('SELECT pg_temp.ok(NOT EXISTS (SELECT FROM public.%I),%L)',rel,'empty ' || rel);
  END LOOP;
  PERFORM pg_temp.ok((SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.session_leaves'::regclass)
    AND NOT EXISTS (SELECT FROM pg_catalog.pg_policy WHERE polrelid='public.session_leaves'::regclass)
    AND NOT EXISTS (SELECT FROM pg_catalog.pg_trigger WHERE tgrelid='public.session_leaves'::regclass AND NOT tgisinternal)
    AND NOT EXISTS (SELECT FROM pg_catalog.pg_publication_tables WHERE schemaname='public' AND tablename='session_leaves')
    AND NOT EXISTS (SELECT FROM pg_catalog.pg_depend WHERE refclassid='pg_class'::regclass
      AND refobjid='public.session_leaves'::regclass AND classid='pg_rewrite'::regclass),
    'RLS with no policies, audit trigger, publication or dependent view');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT FROM unnest(ARRAY['anon','authenticated','service_role']) api(role_name)
    WHERE has_table_privilege(api.role_name,'public.session_leaves','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       OR has_any_column_privilege(api.role_name,'public.session_leaves','SELECT,INSERT,UPDATE,REFERENCES')),
    'no direct privileges even under Supabase defaults');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT FROM unnest(ARRAY['anon','authenticated']) api(role_name),
    unnest(ARRAY['public.guard_session_membership()','public.sync_session_leave()',
      'public.session_unseat(uuid,uuid)','public.session_seat(uuid,uuid,uuid)',
      'public.session_device_hash(text)']) helper(signature)
    WHERE has_function_privilege(api.role_name,helper.signature,'EXECUTE')),
    'private helpers stay private');
  PERFORM pg_temp.ok(to_regprocedure('public.cancel_sign_up_by_name(uuid,text,uuid)') IS NULL
    AND NOT has_function_privilege('anon','public.cancel_session_sign_up(uuid,uuid)','EXECUTE')
    AND has_function_privilege('authenticated','public.cancel_session_sign_up(uuid,uuid)','EXECUTE')
    AND has_function_privilege('anon','public.leave_session(uuid,uuid,text,text)','EXECUTE')
    AND has_function_privilege('authenticated','public.leave_session(uuid,uuid,text,text)','EXECUTE')
    AND NOT has_function_privilege('public','public.leave_session(uuid,uuid,text,text)','EXECUTE'),
    'only the intended API calls');
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon, authenticated',
    (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid=pg_my_temp_schema()));
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.sid(integer),pg_temp.ok(boolean,text),pg_temp.fails(text,text,text),
  pg_temp.as_user(integer,jsonb),pg_temp.redacted(jsonb,integer) TO anon,authenticated;

INSERT INTO auth.users(id,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
  SELECT pg_temp.sid(n),'leave-' || n || '@example.invalid','{}','{}',now(),now() FROM generate_series(1,9) n;
INSERT INTO public.players(id,account_id,display_name)
  SELECT pg_temp.sid(200+n),pg_temp.sid(n),'Member ' || n FROM generate_series(1,9) n;
UPDATE public.players SET chinese_name='球员二',avatar='data:image/jpeg;base64,YQ==' WHERE id=pg_temp.sid(202);
UPDATE public.players SET guardian_account_id=pg_temp.sid(7),date_of_birth=current_date-3000 WHERE id=pg_temp.sid(208);
INSERT INTO public.players(id,guardian_account_id,display_name) VALUES(pg_temp.sid(210),pg_temp.sid(1),'Admin child');
INSERT INTO public.games(id,game_type,title,start_time,status,capacity) VALUES
  (pg_temp.sid(101),'pickup','Two teams',now()+interval '7 days','published',2),
  (pg_temp.sid(102),'training','Practice',now()+interval '7 days','published',NULL),
  (pg_temp.sid(103),'friendly','Friendly',now()+interval '7 days','published',NULL),
  (pg_temp.sid(104),'pickup','Started',now()-interval '1 hour','published',NULL),
  (pg_temp.sid(105),'training','Late',now()+interval '1 day','reg_closed',1),
  (pg_temp.sid(106),'friendly','Other guests',now()+interval '2 days','published',1);
UPDATE public.games SET registration_closes_at=now()-interval '2 hours' WHERE id=pg_temp.sid(105);
INSERT INTO public.role_grants(account_id,role,game_id) VALUES
  (pg_temp.sid(4),'captain',pg_temp.sid(101)),(pg_temp.sid(5),'captain',pg_temp.sid(102));
INSERT INTO public.session_teams(id,game_id,slot,name,capacity,outside) VALUES
  (pg_temp.sid(301),pg_temp.sid(101),1,'Home',1,false),(pg_temp.sid(302),pg_temp.sid(101),2,'Visitors',1,true),
  (pg_temp.sid(303),pg_temp.sid(106),1,'Other visitors',1,true);
INSERT INTO public.game_registrations(game_id,player_id,status) VALUES
  (pg_temp.sid(101),pg_temp.sid(206),'cancelled'),(pg_temp.sid(102),pg_temp.sid(205),'registered'),
  (pg_temp.sid(104),pg_temp.sid(202),'registered'),(pg_temp.sid(105),pg_temp.sid(202),'registered'),
  (pg_temp.sid(105),pg_temp.sid(203),'waitlisted');
INSERT INTO public.game_registrations(game_id,player_id,attendance) VALUES (pg_temp.sid(102),pg_temp.sid(202),'present');

SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(2);
SELECT pg_temp.ok(public.sign_up_for_session(pg_temp.sid(101),pg_temp.sid(202),pg_temp.sid(301))->>'status'='registered','member joins');
SELECT pg_temp.fails('SELECT * FROM public.session_leaves','42501');
SELECT pg_temp.fails('SELECT public.session_unseat(pg_temp.sid(101),pg_temp.sid(202))','42501');
SELECT pg_temp.fails('SELECT public.cancel_session_sign_up(pg_temp.sid(101),pg_temp.sid(202))','42501','session_forbidden');
SELECT pg_temp.fails('UPDATE public.game_registrations SET status=''cancelled'' WHERE game_id=pg_temp.sid(101)','42501','session_forbidden');
SELECT pg_temp.fails('DELETE FROM public.game_registrations WHERE game_id=pg_temp.sid(101)','42501');
SELECT pg_temp.fails('SELECT public.leave_session(pg_temp.sid(101),pg_temp.sid(202),''x'',repeat(''a'',43))','42501','session_forbidden');
SELECT pg_temp.fails('SELECT public.leave_session(pg_temp.sid(102),pg_temp.sid(202),''x'')','P0001','session_conflict');
SELECT pg_temp.fails('SELECT public.leave_session(pg_temp.sid(104),pg_temp.sid(202),''x'')','P0001','session_closed');
DO $$
DECLARE bad text;
BEGIN
  FOREACH bad IN ARRAY ARRAY[NULL,'',E' \r\n\t',U&'\0085\00A0\1680\2007\200B\2028\202F\205F\3000\FEFF',
                              U&'\200D\2060',repeat('球',121)] LOOP
    PERFORM pg_temp.fails(format('SELECT public.leave_session(pg_temp.sid(101),pg_temp.sid(202),%L)',bad),
      '22023','session_invalid_reason');
  END LOOP;
END $$;
SELECT pg_temp.as_user(3);
SELECT pg_temp.ok(public.sign_up_for_session(pg_temp.sid(101),pg_temp.sid(203),pg_temp.sid(301))->>'status'='waitlisted','member waits');
SELECT pg_temp.fails('SELECT public.cancel_session_sign_up(pg_temp.sid(101),pg_temp.sid(203))','42501','session_forbidden');
SELECT pg_temp.fails('SELECT public.leave_session(pg_temp.sid(101),pg_temp.sid(202),''x'')','42501','session_forbidden');
SELECT pg_temp.fails('SELECT public.leave_session(pg_temp.sid(101),pg_temp.sid(203),NULL)','22023','session_invalid_reason');

RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
SET LOCAL ROLE anon;
SELECT pg_temp.fails('SELECT * FROM public.session_leaves','42501');
SELECT pg_temp.fails('SELECT public.cancel_session_sign_up(pg_temp.sid(101),pg_temp.sid(202))','42501');
SELECT pg_temp.fails('SELECT public.leave_session(pg_temp.sid(101),pg_temp.sid(202),''x'')','42501','session_forbidden');
SELECT pg_temp.ok(public.sign_up_by_name(pg_temp.sid(101),repeat('a',43),pg_temp.sid(401),'Visitor A',pg_temp.sid(302))->>'status'='registered','guest joins');
SELECT pg_temp.ok(public.sign_up_by_name(pg_temp.sid(101),repeat('b',43),pg_temp.sid(402),'Visitor B',pg_temp.sid(302))->>'status'='waitlisted','guest waits');
SELECT pg_temp.fails('SELECT public.cancel_sign_up_by_name(pg_temp.sid(101),repeat(''a'',43),pg_temp.sid(401))','42883');
SELECT pg_temp.fails('SELECT public.leave_session(pg_temp.sid(101),pg_temp.sid(402),''x'',repeat(''a'',43))','42501','session_forbidden');
SELECT pg_temp.fails('SELECT public.leave_session(pg_temp.sid(101),pg_temp.sid(402),''x'',''short'')','22023','session_invalid');
SELECT pg_temp.fails('SELECT public.leave_session(pg_temp.sid(101),pg_temp.sid(402),''  '',repeat(''b'',43))','22023','session_invalid_reason');
SELECT pg_temp.ok(public.leave_session(pg_temp.sid(101),pg_temp.sid(402),'PRIVATE-wait',repeat('b',43))->>'status'='cancelled','guest leaves waitlist');
SELECT pg_temp.ok(public.session_detail(pg_temp.sid(101),repeat('b',43))#>>'{leaves,0,team_name}'='Visitors','requested team retained');
SELECT pg_temp.ok(public.session_detail(pg_temp.sid(101),repeat('a',43))#>>'{leaves,0,reason}'='PRIVATE-wait','registered guest sees reason');
SELECT pg_temp.ok(public.sign_up_by_name(pg_temp.sid(106),repeat('c',43),pg_temp.sid(403),'Visitor C',pg_temp.sid(303))->>'status'='registered','unrelated phone signs up elsewhere');
SELECT pg_temp.ok(pg_temp.redacted(public.session_detail(pg_temp.sid(101),repeat('c',43)),1),'unrelated device sees names only');
SELECT pg_temp.ok(public.session_detail(pg_temp.sid(101),repeat('b',43))#>>'{leaves,0,reason}'='PRIVATE-wait','guest sees own leave');
SELECT pg_temp.ok(public.leave_session(pg_temp.sid(101),pg_temp.sid(402),'changed',repeat('b',43))->>'status'='cancelled','guest retries');
SELECT pg_temp.ok(public.session_detail(pg_temp.sid(101),repeat('b',43))#>>'{leaves,0,reason}'='PRIVATE-wait','guest retry keeps first reason');
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(3);
SELECT pg_temp.ok(public.session_detail(pg_temp.sid(101))#>>'{leaves,0,reason}'='PRIVATE-wait','waiting account sees reason');
SELECT pg_temp.as_user(2);
DO $$
DECLARE s uuid := pg_temp.sid(101); p uuid := pg_temp.sid(202); result jsonb; page jsonb;
BEGIN
  result := public.leave_session(s,p,U&'\3000PRIVATE-家中  有事 ⚽\00A0');
  PERFORM pg_temp.ok(result=jsonb_build_object('player_id',p,'status','cancelled','team_id',NULL,
    'waiting_team_id',NULL,'waitlist_position',NULL,'late_cancel',false),'fresh unseat result');
  page := public.session_detail(s);
  PERFORM pg_temp.ok(page->'can_view_leave_reasons'='true'::jsonb AND page#>>'{leaves,0,reason}'='PRIVATE-家中  有事 ⚽'
    AND page#>>'{leaves,0,player_id}'=p::text AND page#>>'{leaves,0,team_name}'='Home'
    AND (page#>>'{leaves,0,cancelled_at}')::timestamptz >= now() AND page#>>'{leaves,1,reason}'='PRIVATE-wait'
    AND page#>'{leaves,1,player_id}'='null'::jsonb AND page#>'{leaves,1,team_name}'='null'::jsonb,
    'newest first, Unicode trimmed only at edges, participants see times but not other ids or teams');
  PERFORM pg_temp.ok(public.leave_session(s,p,'replacement')=result,'duplicate returns same result');
  PERFORM pg_temp.ok(public.session_detail(s)=page,'duplicate preserves timestamp, reason and list');
  PERFORM pg_temp.ok(public.list_sessions()::text NOT LIKE '%PRIVATE-%','list feed excludes reasons');
END $$;
SELECT pg_temp.as_user(3);
SELECT pg_temp.ok(public.session_detail(pg_temp.sid(101))#>>'{my_sign_ups,0,status}'='registered','waiter promoted once');
SELECT pg_temp.as_user(5);
SELECT pg_temp.ok(pg_temp.redacted(public.session_detail(pg_temp.sid(101)),2),'participant and captain elsewhere is not staff here');
SELECT pg_temp.fails('SELECT public.leave_session(pg_temp.sid(101),pg_temp.sid(205),''x'')','P0001','session_conflict');
SELECT pg_temp.fails('INSERT INTO public.game_registrations(game_id,player_id,status) VALUES (pg_temp.sid(101),pg_temp.sid(205),''waitlisted'')','42501');
SELECT pg_temp.as_user(6);
SELECT pg_temp.fails('SELECT public.leave_session(pg_temp.sid(101),pg_temp.sid(206),''x'')','P0001','session_conflict');
SELECT pg_temp.ok(pg_temp.redacted(public.session_detail(pg_temp.sid(101)),2),'legacy cancelled registration confers nothing');
SELECT pg_temp.as_user(4);
SELECT pg_temp.ok(public.session_detail(pg_temp.sid(101))#>>'{leaves,0,reason}'='PRIVATE-家中  有事 ⚽'
  AND public.session_detail(pg_temp.sid(101))#>>'{leaves,1,player_id}'=pg_temp.sid(402)::text,'session captain sees the list');
SELECT pg_temp.fails('SELECT public.cancel_session_sign_up(pg_temp.sid(101),pg_temp.sid(203))','42501','session_forbidden');
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
SET LOCAL ROLE anon;
SELECT pg_temp.ok(pg_temp.redacted(public.session_detail(pg_temp.sid(101)),2)
  AND public.session_detail(pg_temp.sid(101))#>>'{leaves,0,chinese_name}'='球员二'
  AND public.session_detail(pg_temp.sid(101))#>>'{leaves,0,photo_url}'='data:image/jpeg;base64,YQ==','share link sees list names and safe photos only');
SELECT pg_temp.ok(public.session_detail(pg_temp.sid(101),repeat('b',43))#>>'{leaves,0,reason}'='PRIVATE-家中  有事 ⚽','personal guest leave counts');
SELECT pg_temp.ok(public.sign_up_by_name(pg_temp.sid(101),repeat('b',43),pg_temp.sid(402),NULL,pg_temp.sid(302))->>'status'='waitlisted','guest rejoins waitlist');
SELECT pg_temp.ok(jsonb_array_length(public.session_detail(pg_temp.sid(101))->'leaves')=1,'waitlist re-entry clears leave');
SELECT pg_temp.ok(public.leave_session(pg_temp.sid(101),pg_temp.sid(401),'PRIVATE-new',repeat('a',43))->>'status'='cancelled','guest leaves seat');
SELECT pg_temp.ok(public.session_detail(pg_temp.sid(101),repeat('b',43))#>>'{my_sign_ups,0,status}'='registered','guest promoted');
RESET ROLE;
UPDATE public.session_teams SET name='Renamed' WHERE id=pg_temp.sid(302);
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(1,'["admin"]');
SELECT pg_temp.ok(public.session_detail(pg_temp.sid(101))#>>'{leaves,0,team_name}'='Visitors','staff sees original team after rename');
SELECT pg_temp.fails('SELECT * FROM public.session_leaves','42501');
SELECT pg_temp.fails('UPDATE public.game_registrations SET participation=''coach'' WHERE player_id=pg_temp.sid(203)','42501','session_forbidden');
SELECT pg_temp.fails('SELECT public.leave_session(pg_temp.sid(101),pg_temp.sid(203),''x'')','42501','session_forbidden');
SELECT pg_temp.ok(public.cancel_session_sign_up(pg_temp.sid(101),pg_temp.sid(203))->>'status'='cancelled','admin removes another player');
SELECT pg_temp.as_user(3);
SELECT pg_temp.fails('SELECT public.leave_session(pg_temp.sid(101),pg_temp.sid(203),''x'')','P0001','session_conflict');
SELECT pg_temp.ok(pg_temp.redacted(public.session_detail(pg_temp.sid(101)),2),'staff removal neither grants access nor creates leave');
SELECT pg_temp.ok(public.leave_session(pg_temp.sid(105),pg_temp.sid(203),'PRIVATE-queue')->>'late_cancel'='false','account gives up waitlist without a late flag');
SELECT pg_temp.as_user(2);
SELECT pg_temp.ok(public.sign_up_for_session(pg_temp.sid(101),pg_temp.sid(202),pg_temp.sid(301))->>'status'='registered','account rejoins');
SELECT pg_temp.ok(jsonb_array_length(public.session_detail(pg_temp.sid(101))->'leaves')=1,'seat re-entry clears leave');
SELECT pg_temp.ok(public.leave_session(pg_temp.sid(105),pg_temp.sid(202),'PRIVATE-late')->>'late_cancel'='true','late leave remains late');
SELECT pg_temp.as_user(1,'["admin"]');
SELECT public.sign_up_for_session(pg_temp.sid(102),pg_temp.sid(201));
SELECT public.sign_up_for_session(pg_temp.sid(102),pg_temp.sid(210));
SELECT pg_temp.fails('SELECT public.cancel_session_sign_up(pg_temp.sid(102),pg_temp.sid(201))','42501','session_forbidden');
SELECT pg_temp.fails('SELECT public.cancel_session_sign_up(pg_temp.sid(102),pg_temp.sid(210))','42501','session_forbidden');
SELECT pg_temp.fails('UPDATE public.game_registrations SET status=''cancelled'' WHERE player_id=pg_temp.sid(201)','42501','session_forbidden');
SELECT pg_temp.ok(public.leave_session(pg_temp.sid(102),pg_temp.sid(201),'PRIVATE-admin')->>'status'='cancelled','admin leaves personally');
SELECT public.add_session_player(pg_temp.sid(102),pg_temp.sid(201),NULL,false);
SELECT pg_temp.ok(public.session_detail(pg_temp.sid(102))->'leaves'='[]'::jsonb,'admin re-add clears leave');
SELECT pg_temp.as_user(7);
SELECT public.sign_up_for_session(pg_temp.sid(103),pg_temp.sid(208));
SELECT pg_temp.as_user(8);
SELECT pg_temp.fails('SELECT public.leave_session(pg_temp.sid(103),pg_temp.sid(208),''x'')','42501','session_forbidden');
SELECT pg_temp.as_user(7);
SELECT pg_temp.ok(public.leave_session(pg_temp.sid(103),pg_temp.sid(208),repeat('球',120))->>'status'='cancelled','guardian leaves friendly at length limit');
SELECT pg_temp.ok(public.session_detail(pg_temp.sid(103))#>>'{leaves,0,reason}'=repeat('球',120),'120 characters preserved');
SELECT pg_temp.as_user(1,'["admin"]');
SELECT * FROM public.transition_pickup_game(pg_temp.sid(101),
  (SELECT updated_at FROM public.games WHERE id=pg_temp.sid(101)),'cancel','Rain');
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
SET LOCAL ROLE anon;
SELECT pg_temp.ok(pg_temp.redacted(public.session_detail(pg_temp.sid(101)),1)
  AND public.session_detail(pg_temp.sid(101))#>>'{session,cancellation_reason}'='Rain',
  'cancelled event shows its public reason only');
RESET ROLE;
DO $$
BEGIN
  PERFORM pg_temp.ok((SELECT count(*)=4 FROM public.session_leaves)
    AND NOT EXISTS (SELECT FROM public.session_leaves l JOIN public.game_registrations r ON r.id=l.registration_id
      WHERE r.status<>'cancelled' OR l.reason IN ('x','replacement','PRIVATE-admin','PRIVATE-wait')),
    'no forged, failed, re-entered or overwritten leave');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT FROM public.game_registrations r WHERE to_jsonb(r)::text LIKE '%PRIVATE-%')
    AND NOT EXISTS (SELECT FROM public.audit_log a WHERE to_jsonb(a)::text LIKE '%PRIVATE-%')
    AND NOT EXISTS (SELECT FROM public.charges),'no reason in general rows or audit, no charges');
  RAISE NOTICE '0027 session leave smoke passed; rolling back.';
END $$;
ROLLBACK;
