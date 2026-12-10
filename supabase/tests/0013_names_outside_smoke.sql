-- Owner-run ONLY on an idle disposable project with 0001–0013 installed and
-- every business table empty (at most one bootstrap admin account).
-- Synthetic JWT claims and roles; not real Auth or PostgREST.
-- Run the WHOLE script through ROLLBACK. Never run on a member-data project.
BEGIN ISOLATION LEVEL READ COMMITTED;
SELECT set_config('request.jwt.claims','{}',true);
SELECT set_config('request.jwt.claim.sub','',true);
SELECT set_config('request.jwt.claim.role','',true);

CREATE FUNCTION pg_temp.sid(p_number integer) RETURNS uuid LANGUAGE sql SECURITY INVOKER AS $$
  SELECT ('c0430000-0000-4000-8000-' || lpad(p_number::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.ok(p_passed boolean,p_label text) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  IF p_passed IS DISTINCT FROM true THEN RAISE EXCEPTION 'Names smoke failed: %',p_label; END IF;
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
      RAISE EXCEPTION 'Names smoke expected % / % from %, received % / %',
        p_state,p_message,p_statement,actual_state,actual_message;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'Names smoke expected error % from %',p_state,p_statement;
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
CREATE TEMP TABLE names_state(label text PRIMARY KEY,id uuid) ON COMMIT DROP;
CREATE FUNCTION pg_temp.at(p_label text) RETURNS uuid LANGUAGE sql SECURITY DEFINER AS $$
  SELECT id FROM pg_temp.names_state WHERE label=p_label
$$;
-- Where a player stands in a session: "in:<team>" ("in:-" on a plain list), "waiting", "cancelled", "none".
-- It runs as this script's owner, so that a check can be made under any role.
CREATE FUNCTION pg_temp.place(p_session text,p_player integer) RETURNS text LANGUAGE sql SECURITY DEFINER AS $$
  SELECT coalesce((SELECT CASE r.status WHEN 'registered' THEN 'in:' || coalesce(t.name,'-')
        WHEN 'waitlisted' THEN 'waiting' ELSE r.status END
      FROM public.game_registrations r LEFT JOIN public.session_teams t ON t.id=r.session_team_id
     WHERE r.game_id=pg_temp.at(p_session) AND r.player_id=pg_temp.sid(p_player)),'none')
$$;
-- Owner-only: a name that was on a list before this rule, added from the phone 'aaa…'.
CREATE FUNCTION pg_temp.earlier_name(p_number integer,p_session text,p_status text,p_team text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  INSERT INTO public.players(id,display_name) VALUES(pg_temp.sid(p_number),'Earlier ' || p_number);
  INSERT INTO public.session_guests(player_id,device_hash)
    VALUES(pg_temp.sid(p_number),public.session_device_hash(repeat('a',43)));
  INSERT INTO public.game_registrations(game_id,player_id,status,participation,registered_at,session_team_id)
    VALUES(pg_temp.at(p_session),pg_temp.sid(p_number),p_status,'player',clock_timestamp(),
      CASE WHEN p_team IS NULL THEN NULL ELSE pg_temp.at(p_team) END);
END $$;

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
  PERFORM pg_temp.ok(to_regprocedure('public.session_team_for(uuid,boolean)') IS NOT NULL,'0013 installed');
  -- The new helper and the two it changes stay private; adding a name is open as before.
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM unnest(ARRAY['public','anon','authenticated']) AS api(role_name),
      unnest(ARRAY['public.session_team_for(uuid,boolean)','public.session_fill_teams(uuid)',
        'public.promote_from_waitlist(uuid)']) AS helper(signature)
    WHERE has_function_privilege(api.role_name,helper.signature,'EXECUTE')),'the helpers are private');
  PERFORM pg_temp.ok(has_function_privilege('anon','public.sign_up_by_name(uuid,text,uuid,text,uuid)','EXECUTE')
    AND has_function_privilege('authenticated','public.sign_up_by_name(uuid,text,uuid,text,uuid)','EXECUTE')
    AND NOT has_function_privilege('public','public.sign_up_by_name(uuid,text,uuid,text,uuid)','EXECUTE'),
    'adding a name is open to visitors and accounts, as it was');
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon, authenticated',
    (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid=pg_my_temp_schema()));
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.sid(integer),pg_temp.ok(boolean,text),pg_temp.fails(text,text,text),
  pg_temp.as_user(integer,jsonb),pg_temp.details(text,text,jsonb,integer),pg_temp.team(text,integer,boolean),
  pg_temp.at(text),pg_temp.place(text,integer) TO anon,authenticated;
REVOKE ALL ON FUNCTION pg_temp.earlier_name(integer,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT SELECT ON pg_temp.names_state TO anon,authenticated;
GRANT INSERT ON pg_temp.names_state TO authenticated;

-- Accounts: 101 admin, 102 an organiser of Team A, 104-106 members with a player each.
INSERT INTO auth.users(id,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
SELECT pg_temp.sid(account_number),'names-' || account_number || '@example.invalid','{}','{}',now(),now()
  FROM unnest(ARRAY[101,102,104,105,106]) account_number;
UPDATE public.profiles SET roles=ARRAY['admin'] WHERE id=pg_temp.sid(101);
INSERT INTO public.clubs(id,name,is_us) VALUES(pg_temp.sid(201),'Synthetic CalBlue',true);
INSERT INTO public.teams(id,club_id,name) VALUES(pg_temp.sid(301),pg_temp.sid(201),'Team A');
INSERT INTO public.role_grants(account_id,role,team_id) VALUES(pg_temp.sid(102),'organiser',pg_temp.sid(301));
INSERT INTO public.players(id,account_id,display_name) VALUES
  (pg_temp.sid(604),pg_temp.sid(104),'Member A'),(pg_temp.sid(605),pg_temp.sid(105),'Member B'),
  (pg_temp.sid(606),pg_temp.sid(106),'Member C');

-- Six sessions: a pickup with a team of the club's own and a team of another club; a pickup of
-- the club's own teams; a training with one place; a game; a second mixed pickup; and a pickup
-- whose two teams are both other clubs'.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(102);
DO $$
DECLARE row_data record; made record;
BEGIN
  FOR made IN SELECT * FROM (VALUES
      ('mixed','pickup',jsonb_build_array(pg_temp.team('Blue',1,false),pg_temp.team('Visitors',2,true)),3),
      ('club','pickup',jsonb_build_array(pg_temp.team('Black',1,false),pg_temp.team('White',1,false)),2),
      ('training','training','[]'::jsonb,1),
      ('game','friendly','[]'::jsonb,NULL),
      ('second','pickup',jsonb_build_array(pg_temp.team('Blue',2,false),pg_temp.team('Visitors',1,true)),3),
      ('guests','pickup',jsonb_build_array(pg_temp.team('Reds',1,true),pg_temp.team('Greens',2,true)),3)
    ) AS wanted(label,kind,teams,capacity) LOOP
    SELECT * INTO STRICT row_data FROM public.save_pickup_game(NULL,NULL,
      pg_temp.details(made.kind,'Synthetic ' || made.label,made.teams,made.capacity));
    SELECT * INTO STRICT row_data FROM public.transition_pickup_game(row_data.id,row_data.updated_at,'publish');
    INSERT INTO pg_temp.names_state VALUES(made.label,row_data.id);
    INSERT INTO pg_temp.names_state
      SELECT made.label || '.' || lower(each.team->>'name'),(each.team->>'id')::uuid
        FROM public.list_managed_sessions() managed, jsonb_array_elements(managed.teams) AS each(team)
       WHERE managed.id=row_data.id;
  END LOOP;
  PERFORM pg_temp.ok((SELECT count(*)=14 FROM pg_temp.names_state),'six sessions and their eight teams');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);

-- A phone with no account. A list of the club's own refuses its name; nothing is left behind.
SET LOCAL ROLE anon;
DO $$
DECLARE phone text := repeat('a',43); other text := repeat('b',43); result jsonb;
BEGIN
  PERFORM pg_temp.fails(format('SELECT public.sign_up_by_name(%L,%L,%L,%L)',pg_temp.at('club'),phone,pg_temp.sid(990),'Guest Zero'),
    '42501','session_account_required');
  PERFORM pg_temp.fails(format('SELECT public.sign_up_by_name(%L,%L,%L,%L,%L)',pg_temp.at('club'),phone,pg_temp.sid(990),'Guest Zero',pg_temp.at('club.black')),
    '42501','session_account_required');
  PERFORM pg_temp.fails(format('SELECT public.sign_up_by_name(%L,%L,%L,%L)',pg_temp.at('training'),phone,pg_temp.sid(990),'Guest Zero'),
    '42501','session_account_required');
  PERFORM pg_temp.fails(format('SELECT public.sign_up_by_name(%L,%L,%L,%L)',pg_temp.at('game'),phone,pg_temp.sid(990),'Guest Zero'),
    '42501','session_account_required');
  -- Where another club has a team: the club's own team is refused; a team of another session is not a team.
  PERFORM pg_temp.fails(format('SELECT public.sign_up_by_name(%L,%L,%L,%L,%L)',pg_temp.at('mixed'),phone,pg_temp.sid(990),'Guest Zero',pg_temp.at('mixed.blue')),
    '42501','session_account_required');
  PERFORM pg_temp.fails(format('SELECT public.sign_up_by_name(%L,%L,%L,%L,%L)',pg_temp.at('mixed'),phone,pg_temp.sid(990),'Guest Zero',pg_temp.at('club.black')),
    '22023','session_invalid');
  PERFORM pg_temp.ok(public.session_detail(pg_temp.at('mixed'),phone)->'players'='[]'::jsonb
    AND pg_temp.place('mixed',990)='none' AND pg_temp.place('club',990)='none','a refused name is not kept');

  -- Another club's team takes the name. Asked again, the answer is the same sign-up.
  result := public.sign_up_by_name(pg_temp.at('mixed'),phone,pg_temp.sid(901),'  Guest   One ',pg_temp.at('mixed.visitors'));
  PERFORM pg_temp.ok(result->>'status'='registered' AND (result->>'team_id')::uuid=pg_temp.at('mixed.visitors'),
    'a name joins another club''s team');
  PERFORM pg_temp.ok(public.sign_up_by_name(pg_temp.at('mixed'),phone,pg_temp.sid(901),'Someone Else',pg_temp.at('mixed.visitors'))=result
    AND public.sign_up_by_name(pg_temp.at('mixed'),phone,pg_temp.sid(901),'Someone Else')=result,
    'the same name again, with its team or with none, returns the same sign-up');
  PERFORM pg_temp.fails(format('SELECT public.sign_up_by_name(%L,%L,%L,%L,%L)',pg_temp.at('mixed'),phone,pg_temp.sid(901),'Guest One',pg_temp.at('mixed.blue')),
    '42501','session_account_required');
  PERFORM pg_temp.ok(pg_temp.place('mixed',901)='in:Visitors','and it cannot move to the club''s own team');
  -- With no team named, a name is given another club's team, never the club's own.
  result := public.sign_up_by_name(pg_temp.at('mixed'),phone,pg_temp.sid(902),'Guest Two');
  PERFORM pg_temp.ok(result->>'status'='registered' AND (result->>'team_id')::uuid=pg_temp.at('mixed.visitors'),
    'with no team named, the other club''s team');
  -- That team is full now and the club's own has a place: the name is told so, and takes nothing.
  PERFORM pg_temp.fails(format('SELECT public.sign_up_by_name(%L,%L,%L,%L)',pg_temp.at('mixed'),phone,pg_temp.sid(903),'Guest Three'),
    'P0001','session_team_full');
  PERFORM pg_temp.fails(format('SELECT public.sign_up_by_name(%L,%L,%L,%L,%L)',pg_temp.at('mixed'),phone,pg_temp.sid(903),'Guest Three',pg_temp.at('mixed.visitors')),
    'P0001','session_team_full');
  PERFORM pg_temp.ok(pg_temp.place('mixed',903)='none','a name does not take the club''s free place');
  -- What the released function refused, it still refuses: another phone's name, an empty name.
  PERFORM pg_temp.fails(format('SELECT public.sign_up_by_name(%L,%L,%L,%L)',pg_temp.at('mixed'),other,pg_temp.sid(901),'X'),
    '42501','session_forbidden');
  PERFORM pg_temp.fails(format('SELECT public.sign_up_by_name(%L,%L,%L,%L,%L)',pg_temp.at('mixed'),phone,pg_temp.sid(903),'   ',pg_temp.at('mixed.visitors')),
    '22023','session_invalid');
END $$;
RESET ROLE;

-- Where every team is another club's, names come and go as they always did: a team of their
-- choice, a move to the other, the team with the most room when none is named, then the queue.
SET LOCAL ROLE anon;
DO $$
DECLARE phone text := repeat('d',43); result jsonb;
BEGIN
  result := public.sign_up_by_name(pg_temp.at('guests'),phone,pg_temp.sid(921),'Guest Red',pg_temp.at('guests.reds'));
  PERFORM pg_temp.ok(result->>'status'='registered' AND pg_temp.place('guests',921)='in:Reds','a name joins the team it names');
  result := public.sign_up_by_name(pg_temp.at('guests'),phone,pg_temp.sid(921),'Guest Red',pg_temp.at('guests.greens'));
  PERFORM pg_temp.ok(pg_temp.place('guests',921)='in:Greens','a name moves between other clubs'' teams');
  result := public.sign_up_by_name(pg_temp.at('guests'),phone,pg_temp.sid(922),'Guest Tie');
  PERFORM pg_temp.ok(pg_temp.place('guests',922)='in:Reds','with no team named and as much room in each, the earlier team');
  result := public.sign_up_by_name(pg_temp.at('guests'),phone,pg_temp.sid(923),'Guest Last');
  PERFORM pg_temp.ok(pg_temp.place('guests',923)='in:Greens','then the one team that has room');
  result := public.sign_up_by_name(pg_temp.at('guests'),phone,pg_temp.sid(924),'Guest Late');
  PERFORM pg_temp.ok(result->>'status'='waitlisted' AND (result->>'waitlist_position')::integer=1,'and with the session full, the queue');
  PERFORM pg_temp.ok(public.cancel_sign_up_by_name(pg_temp.at('guests'),phone,pg_temp.sid(922))->>'status'='cancelled','a name leaves');
  PERFORM pg_temp.ok(pg_temp.place('guests',924)='in:Reds','the waiting name takes the place that was left');
END $$;
RESET ROLE;

-- An account takes the club's own place. The session is full: a name waits, then an account.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(104);
DO $$
DECLARE result jsonb;
BEGIN
  result := public.sign_up_for_session(pg_temp.at('mixed'),pg_temp.sid(604));
  PERFORM pg_temp.ok(result->>'status'='registered' AND (result->>'team_id')::uuid=pg_temp.at('mixed.blue'),'an account is given the club''s own team');
  -- An account that adds another person's name is held to the same rule as a visitor.
  PERFORM pg_temp.fails(format('SELECT public.sign_up_by_name(%L,%L,%L,%L)',pg_temp.at('club'),repeat('c',43),pg_temp.sid(991),'Guest Friend'),
    '42501','session_account_required');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
SET LOCAL ROLE anon;
DO $$
DECLARE result jsonb;
BEGIN
  result := public.sign_up_by_name(pg_temp.at('mixed'),repeat('a',43),pg_temp.sid(903),'Guest Three');
  PERFORM pg_temp.ok(result->>'status'='waitlisted' AND (result->>'waitlist_position')::integer=1,
    'with the session full, a name waits');
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(105);
DO $$
DECLARE result jsonb;
BEGIN
  result := public.sign_up_for_session(pg_temp.at('mixed'),pg_temp.sid(605));
  PERFORM pg_temp.ok(result->>'status'='waitlisted' AND (result->>'waitlist_position')::integer=2,'an account waits behind it');
END $$;
-- The club's own place opens: it goes to the account, though the name has waited longer.
SELECT pg_temp.as_user(104);
DO $$
BEGIN
  PERFORM pg_temp.ok(public.cancel_session_sign_up(pg_temp.at('mixed'),pg_temp.sid(604))->>'status'='cancelled','the account gives its place back');
  PERFORM pg_temp.ok(pg_temp.place('mixed',605)='in:Blue' AND pg_temp.place('mixed',903)='waiting',
    'the club''s own place goes to the first account waiting, not to the name ahead of it');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
-- A place in the other club's team opens: the name gets it.
SET LOCAL ROLE anon;
DO $$
BEGIN
  PERFORM pg_temp.ok(public.cancel_sign_up_by_name(pg_temp.at('mixed'),repeat('a',43),pg_temp.sid(901))->>'status'='cancelled','a name is taken off');
  PERFORM pg_temp.ok(pg_temp.place('mixed',903)='in:Visitors','the waiting name gets the place in the other club''s team');
END $$;
RESET ROLE;
-- An account waits ahead of a name; the place that opens is in the other club's team: first come, first in.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(106);
DO $$
DECLARE result jsonb;
BEGIN
  result := public.sign_up_for_session(pg_temp.at('mixed'),pg_temp.sid(606));
  PERFORM pg_temp.ok(result->>'status'='waitlisted' AND (result->>'waitlist_position')::integer=1,'an account waits');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
SET LOCAL ROLE anon;
DO $$
DECLARE result jsonb;
BEGIN
  result := public.sign_up_by_name(pg_temp.at('mixed'),repeat('a',43),pg_temp.sid(904),'Guest Four');
  PERFORM pg_temp.ok(result->>'status'='waitlisted' AND (result->>'waitlist_position')::integer=2,'a name waits behind it');
  PERFORM pg_temp.ok(public.cancel_sign_up_by_name(pg_temp.at('mixed'),repeat('a',43),pg_temp.sid(902))->>'status'='cancelled','another name is taken off');
  PERFORM pg_temp.ok(pg_temp.place('mixed',606)='in:Visitors' AND pg_temp.place('mixed',904)='waiting',
    'an account may be given the other club''s place when it has waited longest');
END $$;
RESET ROLE;
-- The club's own place opens with only a name waiting: nobody is moved in, and the place stays free.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(105);
DO $$
BEGIN
  PERFORM pg_temp.ok(public.cancel_session_sign_up(pg_temp.at('mixed'),pg_temp.sid(605))->>'status'='cancelled','the account in the club''s team leaves');
  PERFORM pg_temp.ok(pg_temp.place('mixed',904)='waiting','the name is not moved into the club''s own team');
END $$;
SELECT pg_temp.as_user(104);
DO $$
DECLARE result jsonb;
BEGIN
  result := public.sign_up_for_session(pg_temp.at('mixed'),pg_temp.sid(604));
  PERFORM pg_temp.ok(result->>'status'='registered' AND (result->>'team_id')::uuid=pg_temp.at('mixed.blue')
    AND pg_temp.place('mixed',904)='waiting','an account takes the club''s place while the name waits');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);

-- Names that were on lists before this rule. Nobody is taken off.
SELECT pg_temp.earlier_name(911,'second','registered');
SELECT pg_temp.earlier_name(912,'second','registered');
SELECT pg_temp.earlier_name(913,'club','registered','club.black');
DO $$
BEGIN
  -- Two names that hold a place and have no team: the first gets the other club's team, and the
  -- second, with no room left there, is placed as before, in a team of the club's own.
  PERFORM pg_temp.ok(public.session_fill_teams(pg_temp.at('second'))=2,'both are given a team');
  PERFORM pg_temp.ok(pg_temp.place('second',911)='in:Visitors' AND pg_temp.place('second',912)='in:Blue',
    'a name that holds a place is never left without a team');
END $$;
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(105);
DO $$
DECLARE result jsonb;
BEGIN
  result := public.sign_up_for_session(pg_temp.at('second'),pg_temp.sid(605));
  PERFORM pg_temp.ok(result->>'status'='registered' AND (result->>'team_id')::uuid=pg_temp.at('second.blue'),
    'an account with no team named gets the club''s own team');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
SET LOCAL ROLE anon;
DO $$
DECLARE result jsonb; phone text := repeat('a',43);
BEGIN
  -- A name on a list of the club's own from before: asking again answers with its sign-up.
  result := public.sign_up_by_name(pg_temp.at('club'),phone,pg_temp.sid(913),'x');
  PERFORM pg_temp.ok(result->>'status'='registered' AND (result->>'team_id')::uuid=pg_temp.at('club.black'),
    'a name that was on the club''s list stays on it');
  PERFORM pg_temp.ok(public.sign_up_by_name(pg_temp.at('club'),phone,pg_temp.sid(913),'x',pg_temp.at('club.black'))=result,'with its team named too');
  PERFORM pg_temp.fails(format('SELECT public.sign_up_by_name(%L,%L,%L,%L,%L)',pg_temp.at('club'),phone,pg_temp.sid(913),'x',pg_temp.at('club.white')),
    '42501','session_account_required');
  -- It can still take itself off. After that it cannot come back without an account.
  PERFORM pg_temp.ok(public.cancel_sign_up_by_name(pg_temp.at('club'),phone,pg_temp.sid(913))->>'status'='cancelled','it can take itself off');
  PERFORM pg_temp.fails(format('SELECT public.sign_up_by_name(%L,%L,%L,%L)',pg_temp.at('club'),phone,pg_temp.sid(913),'x'),
    '42501','session_account_required');
END $$;
RESET ROLE;

-- A session without teams moves its queue as it always did, whoever waits.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(104);
DO $$
BEGIN
  PERFORM pg_temp.ok(public.sign_up_for_session(pg_temp.at('training'),pg_temp.sid(604))->>'status'='registered','the training''s one place');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
SELECT pg_temp.earlier_name(914,'training','waitlisted');
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(105);
DO $$
DECLARE result jsonb;
BEGIN
  result := public.sign_up_for_session(pg_temp.at('training'),pg_temp.sid(605));
  PERFORM pg_temp.ok(result->>'status'='waitlisted' AND (result->>'waitlist_position')::integer=2,'an account waits behind an earlier name');
END $$;
SELECT pg_temp.as_user(104);
DO $$
BEGIN
  PERFORM pg_temp.ok(public.cancel_session_sign_up(pg_temp.at('training'),pg_temp.sid(604))->>'status'='cancelled','the place is given back');
  PERFORM pg_temp.ok(pg_temp.place('training',914)='in:-' AND pg_temp.place('training',605)='waiting',
    'on a plain list the longest waiter moves in, as before');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);

DO $$
BEGIN
  PERFORM pg_temp.ok(NOT EXISTS(SELECT 1 FROM public.players p WHERE p.id IN (pg_temp.sid(990),pg_temp.sid(991)))
    AND NOT EXISTS(SELECT 1 FROM public.session_guests g WHERE g.player_id IN (pg_temp.sid(990),pg_temp.sid(991))),
    'no refused name left a player behind');
  PERFORM pg_temp.ok((SELECT count(*)=0 FROM public.game_registrations r JOIN public.session_guests g ON g.player_id=r.player_id
     JOIN public.session_teams t ON t.id=r.session_team_id
    WHERE r.status='registered' AND NOT t.outside AND r.player_id NOT IN (pg_temp.sid(912))),
    'no name sits in a team of the club''s own, but the one that was placed as before');
  RAISE NOTICE '0013 names smoke passed; rolling back.';
END $$;
ROLLBACK;
