-- Owner-run ONLY on an idle disposable project with 0001–0024 installed and
-- every business table empty (at most one bootstrap admin account).
-- Synthetic JWT claims and roles; not real Auth or PostgREST.
-- Run the WHOLE script through ROLLBACK. Never run on a member-data project.
BEGIN ISOLATION LEVEL READ COMMITTED;
SELECT set_config('request.jwt.claims','{}',true);
SELECT set_config('request.jwt.claim.sub','',true);
SELECT set_config('request.jwt.claim.role','',true);

CREATE FUNCTION pg_temp.sid(p_number integer) RETURNS uuid LANGUAGE sql SECURITY INVOKER AS $$
  SELECT ('c0540000-0000-4000-8000-' || lpad(p_number::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.ok(p_passed boolean,p_label text) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  IF p_passed IS DISTINCT FROM true THEN RAISE EXCEPTION 'Waiting smoke failed: %',p_label; END IF;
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
      RAISE EXCEPTION 'Waiting smoke expected % / % from %, received % / %',
        p_state,p_message,p_statement,actual_state,actual_message;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'Waiting smoke expected error % from %',p_state,p_statement;
END $$;
CREATE FUNCTION pg_temp.as_user(p_number integer,p_roles jsonb DEFAULT '[]') RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.sid(p_number),
    'role','authenticated','app_metadata',jsonb_build_object('roles',p_roles))::text,true);
END $$;
-- A session five weeks from now, open for sign-up as soon as it is published.
CREATE FUNCTION pg_temp.details(p_type text,p_title text,p_teams jsonb,p_capacity integer) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER AS $$
  SELECT jsonb_build_object('team_id',pg_temp.sid(301),'venue_id',NULL,'title',p_title,
    'field_label',NULL,'timezone','UTC','gather_time',NULL,
    'start_time',to_char(date_trunc('day',statement_timestamp() AT TIME ZONE 'UTC')
      + make_interval(days => 35, hours => 4),'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'end_time',NULL,'capacity',p_capacity,'registration_opens_at',NULL,'registration_closes_at',NULL,
    'kit_color',NULL,'notes',NULL,'game_type',p_type,'teams',p_teams)
$$;
CREATE FUNCTION pg_temp.team(p_name text,p_capacity integer,p_outside boolean) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER AS $$
  SELECT jsonb_build_object('name',p_name,'capacity',p_capacity,'outside',p_outside)
$$;
CREATE TEMP TABLE waiting_state(label text PRIMARY KEY,id uuid) ON COMMIT DROP;
CREATE FUNCTION pg_temp.at(p_label text) RETURNS uuid LANGUAGE sql SECURITY DEFINER AS $$
  SELECT id FROM pg_temp.waiting_state WHERE label=p_label
$$;
-- Where a player stands in a session: "in:<team>" ("in:-" on a plain list), "waiting:<team>"
-- ("waiting:-" without a team), "cancelled", "none". It runs as this script's owner, so that a
-- check can be made under any role.
CREATE FUNCTION pg_temp.place(p_session text,p_player integer) RETURNS text LANGUAGE sql SECURITY DEFINER AS $$
  SELECT coalesce((SELECT CASE r.status WHEN 'registered' THEN 'in:' || coalesce(t.name,'-')
        WHEN 'waitlisted' THEN 'waiting:' || coalesce(t.name,'-') ELSE r.status END
      FROM public.game_registrations r LEFT JOIN public.session_teams t ON t.id=r.session_team_id
     WHERE r.game_id=pg_temp.at(p_session) AND r.player_id=pg_temp.sid(p_player)),'none')
$$;
-- A waiter's number in their line, as the database counts it; null for whoever is not waiting.
CREATE FUNCTION pg_temp.spot(p_session text,p_player integer) RETURNS integer LANGUAGE sql SECURITY DEFINER AS $$
  SELECT public.session_wait_position(r.id) FROM public.game_registrations r
   WHERE r.game_id=pg_temp.at(p_session) AND r.player_id=pg_temp.sid(p_player)
$$;
-- The team in which a waiter for a team would be seated now, by its name; null while there is no
-- place. The helper it asks is private, so this runs as the script's owner.
CREATE FUNCTION pg_temp.seat(p_session text,p_team text,p_named boolean) RETURNS text LANGUAGE sql SECURITY DEFINER AS $$
  SELECT t.name FROM public.session_teams t
   WHERE t.id=public.session_wait_seat(pg_temp.at(p_session),pg_temp.at(p_team),p_named)
$$;
-- A name added from the phone 'aaa…' (or another: a phone keeps ten names), for a team or for none.
CREATE FUNCTION pg_temp.guest(p_session text,p_player integer,p_team text DEFAULT NULL,p_phone text DEFAULT 'a') RETURNS jsonb
LANGUAGE sql SECURITY INVOKER AS $$
  SELECT CASE WHEN p_team IS NULL
    THEN public.sign_up_by_name(pg_temp.at(p_session),repeat(p_phone,43),pg_temp.sid(p_player),'Guest ' || p_player)
    ELSE public.sign_up_by_name(pg_temp.at(p_session),repeat(p_phone,43),pg_temp.sid(p_player),'Guest ' || p_player,pg_temp.at(p_team)) END
$$;
-- Whether an answer says "waiting, at this number, for this team", with no team of a seat.
CREATE FUNCTION pg_temp.waits(p_result jsonb,p_number integer,p_team text) RETURNS boolean
LANGUAGE sql SECURITY INVOKER AS $$
  SELECT p_result->>'status'='waitlisted' AND (p_result->>'waitlist_position')::integer=p_number
    AND p_result->'team_id'='null'::jsonb
    AND CASE WHEN p_team IS NULL THEN p_result->'waiting_team_id'='null'::jsonb
             ELSE (p_result->>'waiting_team_id')::uuid=pg_temp.at(p_team) END
$$;

DO $$
DECLARE relation_name text; found_rows bigint;
BEGIN
  PERFORM pg_temp.ok(current_user = pg_catalog.pg_get_userbyid(
    (SELECT relowner FROM pg_catalog.pg_class WHERE oid='public.games'::regclass)),'table owner session');
  PERFORM pg_temp.ok((SELECT count(*) FROM auth.users) IN (0,1),'zero or one scratch Auth account');
  FOREACH relation_name IN ARRAY ARRAY['players','venues','clubs','teams','competitions','games',
    'role_grants','competition_registrations','game_registrations','fee_schedules','billing_periods',
    'charges','payments','period_player_summaries','period_account_summaries','session_teams','session_guests'] LOOP
    EXECUTE format('SELECT count(*) FROM public.%I',relation_name) INTO found_rows;
    PERFORM pg_temp.ok(found_rows=0,'empty scratch ' || relation_name);
  END LOOP;
  PERFORM pg_temp.ok(to_regprocedure('public.session_wait_seat(uuid,uuid,boolean)') IS NOT NULL
    AND to_regprocedure('public.session_wait_position(uuid)') IS NOT NULL,'0024 installed');
  -- The two new helpers and the functions this section changes stay private; signing up is open as it was.
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM unnest(ARRAY['public','anon','authenticated']) AS api(role_name),
      unnest(ARRAY['public.session_wait_seat(uuid,uuid,boolean)','public.session_wait_position(uuid)',
        'public.promote_from_waitlist(uuid)','public.session_seat(uuid,uuid,uuid)',
        'public.session_sign_up_result(uuid)','public.session_my_sign_ups(uuid,text)']) AS helper(signature)
    WHERE has_function_privilege(api.role_name,helper.signature,'EXECUTE')),'the helpers are private');
  PERFORM pg_temp.ok(has_function_privilege('anon','public.sign_up_by_name(uuid,text,uuid,text,uuid)','EXECUTE')
    AND has_function_privilege('authenticated','public.sign_up_by_name(uuid,text,uuid,text,uuid)','EXECUTE')
    AND has_function_privilege('authenticated','public.sign_up_for_session(uuid,uuid,uuid)','EXECUTE')
    AND NOT has_function_privilege('anon','public.sign_up_for_session(uuid,uuid,uuid)','EXECUTE')
    AND has_function_privilege('anon','public.session_detail(uuid,text)','EXECUTE')
    AND has_function_privilege('authenticated','public.session_detail(uuid,text)','EXECUTE')
    AND NOT has_function_privilege('public','public.session_detail(uuid,text)','EXECUTE'),
    'signing up and reading a session are open to whom they were');
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon, authenticated',
    (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid=pg_my_temp_schema()));
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.sid(integer),pg_temp.ok(boolean,text),pg_temp.fails(text,text,text),
  pg_temp.as_user(integer,jsonb),pg_temp.details(text,text,jsonb,integer),pg_temp.team(text,integer,boolean),
  pg_temp.at(text),pg_temp.place(text,integer),pg_temp.spot(text,integer),pg_temp.guest(text,integer,text,text),
  pg_temp.waits(jsonb,integer,text),pg_temp.seat(text,text,boolean) TO anon,authenticated;
GRANT SELECT ON pg_temp.waiting_state TO anon,authenticated;
GRANT INSERT ON pg_temp.waiting_state TO authenticated;

-- Accounts: 101 admin, 102 an organiser of Team A, 104-108 members with a player each.
INSERT INTO auth.users(id,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
SELECT pg_temp.sid(account_number),'waiting-' || account_number || '@example.invalid','{}','{}',now(),now()
  FROM unnest(ARRAY[101,102,104,105,106,107,108]) account_number;
UPDATE public.profiles SET roles=ARRAY['admin'] WHERE id=pg_temp.sid(101);
INSERT INTO public.clubs(id,name,is_us) VALUES(pg_temp.sid(201),'Synthetic CalBlue',true);
INSERT INTO public.teams(id,club_id,name) VALUES(pg_temp.sid(301),pg_temp.sid(201),'Team A');
INSERT INTO public.role_grants(account_id,role,team_id) VALUES(pg_temp.sid(102),'organiser',pg_temp.sid(301));
INSERT INTO public.players(id,account_id,display_name) VALUES
  (pg_temp.sid(604),pg_temp.sid(104),'Member A'),(pg_temp.sid(605),pg_temp.sid(105),'Member B'),
  (pg_temp.sid(606),pg_temp.sid(106),'Member C'),(pg_temp.sid(607),pg_temp.sid(107),'Member D'),
  (pg_temp.sid(608),pg_temp.sid(108),'Member E');

-- Four sessions: a pickup with two teams of the club's own and two of other clubs, one place
-- each; a training with one place; a pickup that will keep no waitlist; and a pickup for moves
-- between two other clubs' teams.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(102);
DO $$
DECLARE row_data record; made record;
BEGIN
  FOR made IN SELECT * FROM (VALUES
      ('mixed','pickup',jsonb_build_array(pg_temp.team('Blue',1,false),pg_temp.team('White',1,false),
         pg_temp.team('Reds',1,true),pg_temp.team('Greens',1,true)),4),
      ('plain','training','[]'::jsonb,1),
      ('closed','pickup',jsonb_build_array(pg_temp.team('Blue',1,false),pg_temp.team('Reds',1,true)),2),
      ('moves','pickup',jsonb_build_array(pg_temp.team('Blue',1,false),pg_temp.team('Reds',1,true),pg_temp.team('Greens',1,true)),3)
    ) AS wanted(label,kind,teams,capacity) LOOP
    SELECT * INTO STRICT row_data FROM public.save_pickup_game(NULL,NULL,
      pg_temp.details(made.kind,'Synthetic ' || made.label,made.teams,made.capacity));
    SELECT * INTO STRICT row_data FROM public.transition_pickup_game(row_data.id,row_data.updated_at,'publish');
    INSERT INTO pg_temp.waiting_state VALUES(made.label,row_data.id);
    INSERT INTO pg_temp.waiting_state
      SELECT made.label || '.' || lower(each.team->>'name'),(each.team->>'id')::uuid
        FROM public.list_managed_sessions() managed, jsonb_array_elements(managed.teams) AS each(team)
       WHERE managed.id=row_data.id;
  END LOOP;
  PERFORM pg_temp.ok((SELECT count(*)=13 FROM pg_temp.waiting_state),'four sessions and their nine teams');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
UPDATE public.games SET waitlist_enabled=false WHERE id=pg_temp.at('closed');

-- The helper, with every team free: an account is given the team it asks for, a name never one
-- of the club's own, and whoever names no team the team 0013 gives.
DO $$
BEGIN
  PERFORM pg_temp.ok(public.session_wait_seat(pg_temp.at('mixed'),pg_temp.at('mixed.white'),false)=pg_temp.at('mixed.white')
    AND public.session_wait_seat(pg_temp.at('mixed'),pg_temp.at('mixed.greens'),false)=pg_temp.at('mixed.greens')
    AND public.session_wait_seat(pg_temp.at('mixed'),pg_temp.at('mixed.greens'),true)=pg_temp.at('mixed.greens'),
    'a free team is the seat of whoever asks for it and may have it');
  PERFORM pg_temp.ok(public.session_wait_seat(pg_temp.at('mixed'),pg_temp.at('mixed.blue'),true) IS NULL,
    'a name is never seated in a team of the club''s own');
  PERFORM pg_temp.ok(public.session_wait_seat(pg_temp.at('mixed'),NULL,false)=pg_temp.at('mixed.blue')
    AND public.session_wait_seat(pg_temp.at('mixed'),NULL,true)=pg_temp.at('mixed.reds')
    AND public.session_wait_seat(pg_temp.at('mixed'),pg_temp.at('closed.blue'),false)=pg_temp.at('mixed.blue'),
    'without a team of this session, the team 0013 gives');
END $$;

-- Names. A team of another club that is full takes a waiter, though the session has room.
SET LOCAL ROLE anon;
DO $$
DECLARE result jsonb;
BEGIN
  result := pg_temp.guest('mixed',901,'mixed.reds');
  PERFORM pg_temp.ok(result->>'status'='registered' AND (result->>'team_id')::uuid=pg_temp.at('mixed.reds')
    AND result->'waiting_team_id'='null'::jsonb AND result->'waitlist_position'='null'::jsonb,
    'a name takes the place in another club''s team');
  result := pg_temp.guest('mixed',902,'mixed.reds');
  PERFORM pg_temp.ok(pg_temp.waits(result,1,'mixed.reds') AND pg_temp.place('mixed',902)='waiting:Reds',
    'the next name waits for that team, though three places of the session are free');
  PERFORM pg_temp.ok(pg_temp.guest('mixed',902,'mixed.reds')=result,'asked again, the answer is the same wait');
  PERFORM pg_temp.ok(pg_temp.waits(pg_temp.guest('mixed',903,'mixed.reds'),2,'mixed.reds'),'a third name is second in that team''s line');
  PERFORM pg_temp.ok(pg_temp.guest('mixed',904,'mixed.greens')->>'status'='registered','the other club''s team has its place');
  PERFORM pg_temp.ok(pg_temp.waits(pg_temp.guest('mixed',905,'mixed.greens'),1,'mixed.greens'),
    'a name that waits for the other team is first in its own line');
  -- What 0013 refuses, it still refuses: a team of the club's own; and with no team named, a
  -- name that finds no room in another club's team is told so and takes nothing.
  PERFORM pg_temp.fails(format('SELECT pg_temp.guest(%L,%L,%L)','mixed',906,'mixed.blue'),'42501','session_account_required');
  PERFORM pg_temp.fails(format('SELECT pg_temp.guest(%L,%L)','mixed',906),'P0001','session_team_full');
  PERFORM pg_temp.ok(pg_temp.place('mixed',906)='none','a refused name is not kept');
END $$;
RESET ROLE;

-- Accounts. The club's own teams are one to them: with a place in either, they are seated.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(104);
DO $$
DECLARE result jsonb;
BEGIN
  result := public.sign_up_for_session(pg_temp.at('mixed'),pg_temp.sid(604),pg_temp.at('mixed.blue'));
  PERFORM pg_temp.ok(result->>'status'='registered' AND (result->>'team_id')::uuid=pg_temp.at('mixed.blue'),'an account takes the team it asks for');
END $$;
SELECT pg_temp.as_user(105);
DO $$
DECLARE result jsonb;
BEGIN
  result := public.sign_up_for_session(pg_temp.at('mixed'),pg_temp.sid(605),pg_temp.at('mixed.blue'));
  PERFORM pg_temp.ok(result->>'status'='registered' AND (result->>'team_id')::uuid=pg_temp.at('mixed.white'),
    'asked for a full team of the club''s own, an account is seated in the club''s other team');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
-- Every place is taken now. A name that names no team waits without one, as the released pages ask.
SET LOCAL ROLE anon;
DO $$
BEGIN
  PERFORM pg_temp.ok(pg_temp.waits(pg_temp.guest('mixed',908),4,NULL),
    'with the session full, a name that names no team waits without one, behind every waiter');
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(106);
DO $$
BEGIN
  PERFORM pg_temp.ok(pg_temp.waits(public.sign_up_for_session(pg_temp.at('mixed'),pg_temp.sid(606),pg_temp.at('mixed.blue')),1,'mixed.blue'),
    'with both full, an account waits: first in the club''s line, whatever the names wait for, with a team or without');
END $$;
SELECT pg_temp.as_user(107);
DO $$
BEGIN
  PERFORM pg_temp.ok(pg_temp.waits(public.sign_up_for_session(pg_temp.at('mixed'),pg_temp.sid(607),pg_temp.at('mixed.white')),2,'mixed.white'),
    'the club''s teams share one line: who asks for the other team is second');
END $$;
SELECT pg_temp.as_user(108);
DO $$
BEGIN
  PERFORM pg_temp.ok(pg_temp.waits(public.sign_up_for_session(pg_temp.at('mixed'),pg_temp.sid(608)),7,NULL),
    'a sign-up that names no team waits without one, behind every waiter, as before');
  PERFORM pg_temp.ok(pg_temp.spot('mixed',902)=1 AND pg_temp.spot('mixed',903)=2 AND pg_temp.spot('mixed',905)=1
    AND pg_temp.spot('mixed',606)=1 AND pg_temp.spot('mixed',607)=2 AND pg_temp.spot('mixed',604) IS NULL,
    'each waiter has the number of their own line');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);

-- A place opens in another club's team: it goes to the first waiter of that team.
SET LOCAL ROLE anon;
DO $$
BEGIN
  PERFORM pg_temp.ok(public.cancel_sign_up_by_name(pg_temp.at('mixed'),repeat('a',43),pg_temp.sid(908))->>'status'='cancelled'
    AND pg_temp.place('mixed',902)='waiting:Reds','the name without a team leaves the line, and nobody moves');
  PERFORM pg_temp.ok(public.cancel_sign_up_by_name(pg_temp.at('mixed'),repeat('a',43),pg_temp.sid(901))->>'status'='cancelled','a name leaves the Reds');
  PERFORM pg_temp.ok(pg_temp.place('mixed',902)='in:Reds' AND pg_temp.place('mixed',903)='waiting:Reds' AND pg_temp.spot('mixed',903)=1
    AND pg_temp.place('mixed',905)='waiting:Greens' AND pg_temp.place('mixed',606)='waiting:Blue' AND pg_temp.place('mixed',608)='waiting:-',
    'the place goes to the first who waits for that team, and nobody else moves');
END $$;
RESET ROLE;
-- A place opens in a team of the club's own: the first of the club's line, into the team they asked for.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(104);
DO $$
BEGIN
  PERFORM pg_temp.ok(public.cancel_session_sign_up(pg_temp.at('mixed'),pg_temp.sid(604))->>'status'='cancelled','an account leaves Blue');
  PERFORM pg_temp.ok(pg_temp.place('mixed',606)='in:Blue' AND pg_temp.place('mixed',607)='waiting:White' AND pg_temp.spot('mixed',607)=1
    AND pg_temp.place('mixed',903)='waiting:Reds' AND pg_temp.place('mixed',905)='waiting:Greens',
    'the club''s place goes to the first of the club''s line; the names ahead of it wait on');
END $$;
SELECT pg_temp.as_user(105);
DO $$
BEGIN
  PERFORM pg_temp.ok(public.cancel_session_sign_up(pg_temp.at('mixed'),pg_temp.sid(605))->>'status'='cancelled','an account leaves White');
  PERFORM pg_temp.ok(pg_temp.place('mixed',607)='in:White','the next of the club''s line is seated in the team that opened');
END $$;
-- The club's line is one line: a waiter who asked for White is seated in Blue when Blue opens.
-- The account that waits without a team has waited longer, and is seated first.
SELECT pg_temp.as_user(104);
DO $$
BEGIN
  PERFORM pg_temp.ok(pg_temp.waits(public.sign_up_for_session(pg_temp.at('mixed'),pg_temp.sid(604),pg_temp.at('mixed.white')),2,'mixed.white'),
    'an account that comes back waits for White, behind the account without a team');
END $$;
SELECT pg_temp.as_user(106);
DO $$
BEGIN
  PERFORM pg_temp.ok(public.cancel_session_sign_up(pg_temp.at('mixed'),pg_temp.sid(606))->>'status'='cancelled','Blue opens');
  PERFORM pg_temp.ok(pg_temp.place('mixed',608)='in:Blue' AND pg_temp.place('mixed',604)='waiting:White' AND pg_temp.spot('mixed',604)=1,
    'a waiter without a team is moved as before: an account into the club''s own team');
END $$;
SELECT pg_temp.as_user(108);
DO $$
BEGIN
  PERFORM pg_temp.ok(public.cancel_session_sign_up(pg_temp.at('mixed'),pg_temp.sid(608))->>'status'='cancelled','Blue opens again');
  PERFORM pg_temp.ok(pg_temp.place('mixed',604)='in:Blue','who asked for White is seated in Blue: the club''s teams share their waiting');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);

-- Other clubs' teams do not share: a waiter of one is not moved into another.
SET LOCAL ROLE anon;
DO $$
DECLARE result jsonb;
BEGIN
  PERFORM pg_temp.ok(public.cancel_sign_up_by_name(pg_temp.at('mixed'),repeat('a',43),pg_temp.sid(904))->>'status'='cancelled','a name leaves the Greens');
  PERFORM pg_temp.ok(pg_temp.place('mixed',905)='in:Greens' AND pg_temp.place('mixed',903)='waiting:Reds','the Greens'' waiter is seated; the Reds'' waiter waits');
  PERFORM pg_temp.ok(public.cancel_sign_up_by_name(pg_temp.at('mixed'),repeat('a',43),pg_temp.sid(905))->>'status'='cancelled','the Greens are empty');
  PERFORM pg_temp.ok(pg_temp.place('mixed',903)='waiting:Reds' AND pg_temp.seat('mixed','mixed.greens',true)='Greens'
    AND pg_temp.seat('mixed','mixed.reds',true) IS NULL,
    'a free place in the Greens does not take the Reds'' waiter');
  -- The waiter may ask for the team that has the place, and is seated there.
  result := pg_temp.guest('mixed',903,'mixed.greens');
  PERFORM pg_temp.ok(result->>'status'='registered' AND (result->>'team_id')::uuid=pg_temp.at('mixed.greens')
    AND result->'waiting_team_id'='null'::jsonb,'a waiter who asks for a team with a place is seated in it');
  -- A waiter who asks for another full team of another club joins that line at its end.
  PERFORM pg_temp.ok(pg_temp.waits(pg_temp.guest('mixed',906,'mixed.reds'),1,'mixed.reds')
    AND pg_temp.waits(pg_temp.guest('mixed',907,'mixed.greens'),1,'mixed.greens'),'two names wait, one for each team');
  PERFORM pg_temp.ok(pg_temp.waits(pg_temp.guest('mixed',906,'mixed.greens'),2,'mixed.greens') AND pg_temp.spot('mixed',907)=1,
    'changing to another club''s line means joining it at its end');
END $$;
RESET ROLE;
-- Between the club's own teams a waiter keeps the place in the line: it is the same line.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(105);
DO $$
BEGIN
  PERFORM pg_temp.ok(pg_temp.waits(public.sign_up_for_session(pg_temp.at('mixed'),pg_temp.sid(605),pg_temp.at('mixed.blue')),1,'mixed.blue'),'an account waits for Blue');
END $$;
SELECT pg_temp.as_user(106);
DO $$
BEGIN
  PERFORM pg_temp.ok(pg_temp.waits(public.sign_up_for_session(pg_temp.at('mixed'),pg_temp.sid(606),pg_temp.at('mixed.white')),2,'mixed.white'),'another waits for White');
END $$;
SELECT pg_temp.as_user(105);
DO $$
BEGIN
  PERFORM pg_temp.ok(pg_temp.waits(public.sign_up_for_session(pg_temp.at('mixed'),pg_temp.sid(605),pg_temp.at('mixed.white')),1,'mixed.white')
    AND pg_temp.spot('mixed',606)=2,'asking for the club''s other team keeps the place in the club''s line');
  -- What the page of a session answers: each waiter with the team they wait for.
  PERFORM pg_temp.ok((SELECT jsonb_agg(entry->>'waiting_team_id') FROM jsonb_array_elements(
      public.session_detail(pg_temp.at('mixed'))->'my_sign_ups') AS mine(entry))=jsonb_build_array(pg_temp.at('mixed.white')::text)
    AND public.session_detail(pg_temp.at('mixed'))->'my_sign_ups'->0->'team_id'='null'::jsonb
    AND (public.session_detail(pg_temp.at('mixed'))->'my_sign_ups'->0->>'waitlist_position')::integer=1,
    'an account reads its own wait: the team, the number, and no team of a seat');
  PERFORM pg_temp.ok((SELECT count(*) FILTER (WHERE (entry->>'team_id')::uuid=pg_temp.at('mixed.greens'))=2
      AND count(*) FILTER (WHERE (entry->>'team_id')::uuid=pg_temp.at('mixed.white'))=2 AND count(*)=4
      FROM jsonb_array_elements(public.session_detail(pg_temp.at('mixed'))->'waitlist') AS waiting(entry))
    AND public.session_detail(pg_temp.at('mixed'))->'roster'='null'::jsonb,
    'the page lists four waiters, each with their team; a member is not handed the list of those who run the session');
END $$;
-- The list for those who run the session says it too, and an admin seats a waiter in any team, as before.
SELECT pg_temp.as_user(101,'["admin"]');
DO $$
DECLARE roster jsonb := public.session_detail(pg_temp.at('mixed'))->'roster';
BEGIN
  PERFORM pg_temp.ok((SELECT count(*) FILTER (WHERE entry->>'status'='waitlisted')=4
      AND bool_and(entry->'team_id'='null'::jsonb AND entry->>'waiting_team_id' IS NOT NULL) FILTER (WHERE entry->>'status'='waitlisted')
      AND bool_and(entry->'waiting_team_id'='null'::jsonb) FILTER (WHERE entry->>'status'<>'waitlisted')
      FROM jsonb_array_elements(roster) AS listed(entry)),'the list of those who run the session names the team of each waiter, and of nobody else');
  PERFORM public.move_session_player(pg_temp.at('mixed'),pg_temp.sid(606),pg_temp.at('mixed.blue'));
  PERFORM pg_temp.ok(pg_temp.place('mixed',606)='in:Blue' AND pg_temp.place('mixed',605)='waiting:White' AND pg_temp.spot('mixed',605)=1,
    'an admin gives a waiter a place in a team of the admin''s choice');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);

-- A free place in another club's team does not take a waiter of the club's own teams either.
SET LOCAL ROLE anon;
DO $$
BEGIN
  PERFORM pg_temp.ok(public.cancel_sign_up_by_name(pg_temp.at('mixed'),repeat('a',43),pg_temp.sid(903))->>'status'='cancelled'
    AND pg_temp.place('mixed',907)='in:Greens' AND pg_temp.spot('mixed',906)=1,'the Greens'' line moves up, one by one');
  PERFORM pg_temp.ok(public.cancel_sign_up_by_name(pg_temp.at('mixed'),repeat('a',43),pg_temp.sid(907))->>'status'='cancelled'
    AND pg_temp.place('mixed',906)='in:Greens','and again');
  PERFORM pg_temp.ok(public.cancel_sign_up_by_name(pg_temp.at('mixed'),repeat('a',43),pg_temp.sid(906))->>'status'='cancelled'
    AND pg_temp.seat('mixed','mixed.greens',true)='Greens','the Greens are empty, and nobody waits for them');
  PERFORM pg_temp.ok(pg_temp.place('mixed',605)='waiting:White' AND pg_temp.seat('mixed','mixed.white',false) IS NULL,
    'the club''s waiter is not moved into another club''s free place');
END $$;
RESET ROLE;

-- A seated player who moves to another team leaves a place: whoever waits for it is moved in at once.
SET LOCAL ROLE anon;
DO $$
DECLARE result jsonb;
BEGIN
  PERFORM pg_temp.ok(pg_temp.guest('moves',921,'moves.reds','b')->>'status'='registered'
    AND pg_temp.waits(pg_temp.guest('moves',922,'moves.reds','b'),1,'moves.reds'),'one name in the Reds, one waiting for them');
  result := pg_temp.guest('moves',921,'moves.greens','b');
  PERFORM pg_temp.ok(result->>'status'='registered' AND (result->>'team_id')::uuid=pg_temp.at('moves.greens'),'the seated name moves to the Greens');
  PERFORM pg_temp.ok(pg_temp.place('moves',921)='in:Greens' AND pg_temp.place('moves',922)='in:Reds',
    'the place a seated player leaves goes to whoever waits for it');
  -- The next name waits for the Reds again, and the Greens are given back.
  PERFORM pg_temp.ok(pg_temp.waits(pg_temp.guest('moves',923,'moves.reds','b'),1,'moves.reds')
    AND public.cancel_sign_up_by_name(pg_temp.at('moves'),repeat('b',43),pg_temp.sid(921))->>'status'='cancelled'
    AND pg_temp.place('moves',923)='waiting:Reds' AND pg_temp.seat('moves','moves.greens',true)='Greens','a name waits for the Reds while the Greens are empty');
END $$;
RESET ROLE;
-- The session's own limit holds for a waiter as for a newcomer. Its limit is set below its teams'
-- here, which the app never does: one player is seated, and that is all the session takes.
UPDATE public.games SET capacity=1 WHERE id=pg_temp.at('moves');
SET LOCAL ROLE anon;
DO $$
BEGIN
  PERFORM pg_temp.ok(pg_temp.waits(pg_temp.guest('moves',923,'moves.greens','b'),1,'moves.greens') AND pg_temp.place('moves',923)='waiting:Greens',
    'a waiter who asks for a team is not seated past the session''s own limit');
END $$;
RESET ROLE;

-- A session that keeps no waitlist refuses what it refused: a full team, and then a full session.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(107);
DO $$
BEGIN
  PERFORM pg_temp.ok(public.sign_up_for_session(pg_temp.at('closed'),pg_temp.sid(607),pg_temp.at('closed.blue'))->>'status'='registered','the one place of the club''s team');
END $$;
SELECT pg_temp.as_user(108);
DO $$
BEGIN
  PERFORM pg_temp.fails(format('SELECT public.sign_up_for_session(%L,%L,%L)',pg_temp.at('closed'),pg_temp.sid(608),pg_temp.at('closed.blue')),
    'P0001','session_team_full');
  PERFORM pg_temp.ok(pg_temp.place('closed',608)='none','without a waitlist a full team takes nobody');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
SET LOCAL ROLE anon;
DO $$
BEGIN
  PERFORM pg_temp.ok(pg_temp.guest('closed',911,'closed.reds')->>'status'='registered','a name takes the other club''s place');
  PERFORM pg_temp.fails(format('SELECT pg_temp.guest(%L,%L,%L)','closed',912,'closed.reds'),'P0001','session_full');
END $$;
RESET ROLE;

-- A session without teams keeps its one line, and names no team.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(104);
DO $$
BEGIN
  PERFORM pg_temp.ok(public.sign_up_for_session(pg_temp.at('plain'),pg_temp.sid(604))->>'status'='registered','the training''s one place');
END $$;
SELECT pg_temp.as_user(107);
DO $$
BEGIN
  PERFORM pg_temp.ok(pg_temp.waits(public.sign_up_for_session(pg_temp.at('plain'),pg_temp.sid(607)),1,NULL),'the next account waits, for no team');
END $$;
SELECT pg_temp.as_user(108);
DO $$
BEGIN
  PERFORM pg_temp.ok(pg_temp.waits(public.sign_up_for_session(pg_temp.at('plain'),pg_temp.sid(608)),2,NULL),'and the one after it is second');
END $$;
SELECT pg_temp.as_user(104);
DO $$
BEGIN
  PERFORM pg_temp.ok(public.cancel_session_sign_up(pg_temp.at('plain'),pg_temp.sid(604))->>'status'='cancelled','the place is given back');
  PERFORM pg_temp.ok(pg_temp.place('plain',607)='in:-' AND pg_temp.place('plain',608)='waiting:-' AND pg_temp.spot('plain',608)=1,
    'on a plain list the longest waiter moves in, as before');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);

DO $$
BEGIN
  PERFORM pg_temp.ok((SELECT count(*)=0 FROM public.game_registrations r JOIN public.session_guests g ON g.player_id=r.player_id
     JOIN public.session_teams t ON t.id=r.session_team_id
    WHERE r.status IN ('registered','waitlisted') AND NOT t.outside),
    'no name sits in, or waits for, a team of the club''s own');
  PERFORM pg_temp.ok((SELECT count(*)=0 FROM public.session_teams t
    WHERE (SELECT count(*) FROM public.game_registrations r WHERE r.session_team_id=t.id AND r.status='registered'
            AND r.participation IN ('player','keeper')) > t.capacity),'no team holds more players than its limit');
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM public.players p WHERE p.id IN (pg_temp.sid(912)))
    AND NOT EXISTS(SELECT 1 FROM public.session_guests g WHERE g.player_id IN (pg_temp.sid(912))),
    'no refused name left a player behind');
  RAISE NOTICE '0024 team waiting smoke passed; rolling back.';
END $$;
ROLLBACK;
