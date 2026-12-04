-- Owner-run ONLY on an idle disposable project with 0001–0009 installed and
-- every business table empty (at most one bootstrap admin account).
-- Synthetic JWT claims and roles; not real Auth or PostgREST.
-- Run the WHOLE script through ROLLBACK. Never run on a member-data project.
BEGIN ISOLATION LEVEL READ COMMITTED;
SELECT set_config('request.jwt.claims','{}',true);
SELECT set_config('request.jwt.claim.sub','',true);
SELECT set_config('request.jwt.claim.role','',true);

CREATE FUNCTION pg_temp.sid(p_number integer) RETURNS uuid LANGUAGE sql SECURITY INVOKER AS $$
  SELECT ('c0390000-0000-4000-8000-' || lpad(p_number::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.ok(p_passed boolean,p_label text) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  IF p_passed IS DISTINCT FROM true THEN RAISE EXCEPTION 'Date of birth smoke failed: %',p_label; END IF;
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
      RAISE EXCEPTION 'Date of birth smoke expected % / % from %, received % / %',
        p_state,p_message,p_statement,actual_state,actual_message;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'Date of birth smoke expected error % from %',p_state,p_statement;
END $$;
CREATE FUNCTION pg_temp.as_user(p_number integer,p_roles jsonb DEFAULT '[]') RETURNS void
LANGUAGE plpgsql SECURITY INVOKER AS $$
BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.sid(p_number),
    'role','authenticated','app_metadata',jsonb_build_object('roles',p_roles))::text,true);
END $$;
-- The date that many years before today, moved by a number of days. born(18) is eighteen today;
-- born(18,1) is one day short of eighteen.
CREATE FUNCTION pg_temp.born(p_years integer,p_days integer DEFAULT 0) RETURNS date
LANGUAGE sql SECURITY INVOKER AS $$
  SELECT (current_date - make_interval(years => p_years))::date + p_days
$$;
-- How many rows an update changed, for a caller whom row-level security lets see none.
CREATE FUNCTION pg_temp.touched(p_statement text) RETURNS bigint LANGUAGE plpgsql SECURITY INVOKER AS $$
DECLARE found_rows bigint;
BEGIN
  EXECUTE p_statement;
  GET DIAGNOSTICS found_rows = ROW_COUNT;
  RETURN found_rows;
END $$;

DO $$
DECLARE relation_name text; found_rows bigint;
BEGIN
  PERFORM pg_temp.ok(current_user = pg_catalog.pg_get_userbyid(
    (SELECT relowner FROM pg_catalog.pg_class WHERE oid='public.players'::regclass)),'table owner session');
  PERFORM pg_temp.ok((SELECT count(*) FROM auth.users) IN (0,1),'zero or one scratch Auth account');
  FOREACH relation_name IN ARRAY ARRAY['players','venues','clubs','teams','competitions','games',
    'role_grants','competition_registrations','game_registrations','fee_schedules','billing_periods',
    'charges','payments','period_player_summaries','period_account_summaries','session_presets'] LOOP
    EXECUTE format('SELECT count(*) FROM public.%I',relation_name) INTO found_rows;
    PERFORM pg_temp.ok(found_rows=0,'empty scratch ' || relation_name);
  END LOOP;
  -- 0009 replaces the body of the released guard and nothing else.
  PERFORM pg_temp.ok(position('new.date_of_birth is distinct from old.date_of_birth'
    IN pg_catalog.pg_get_functiondef('public.guard_verification()'::regprocedure)) > 0,'0009 installed');
  PERFORM pg_temp.ok(NOT (SELECT prosecdef FROM pg_catalog.pg_proc WHERE oid='public.guard_verification()'::regprocedure),
    'the guard still runs as its caller');
  PERFORM pg_temp.ok(NOT has_function_privilege('anon','public.guard_verification()','EXECUTE')
    AND NOT has_function_privilege('authenticated','public.guard_verification()','EXECUTE'),'no API role may call the guard');
  PERFORM pg_temp.ok((SELECT count(*) FROM pg_catalog.pg_trigger
     WHERE tgrelid='public.players'::regclass AND NOT tgisinternal AND tgenabled <> 'D'
       AND tgname='players_auth_guard' AND tgfoid='public.guard_verification()'::regprocedure)=1,
    'the trigger on players still calls the guard');
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon, authenticated',
    (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid=pg_my_temp_schema()));
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.sid(integer),pg_temp.ok(boolean,text),pg_temp.fails(text,text,text),
  pg_temp.as_user(integer,jsonb),pg_temp.born(integer,integer),pg_temp.touched(text) TO anon,authenticated;

-- Accounts: 101 admin, 102 a member with an identity of their own, 103 a guardian, 104 another member.
INSERT INTO auth.users(id,email,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
SELECT pg_temp.sid(account_number),'birth-' || account_number || '@example.invalid','{}','{}',now(),now()
  FROM unnest(ARRAY[101,102,103,104]) account_number;
UPDATE public.profiles SET roles=ARRAY['admin'] WHERE id=pg_temp.sid(101);

-- A member creates their own identity, then corrects its date of birth.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(102);
DO $$
BEGIN
  -- Creating is as it was: no date or an adult's for oneself; a minor's is refused.
  PERFORM pg_temp.fails(format('INSERT INTO public.players(id,account_id,display_name,date_of_birth) VALUES(%L,%L,%L,%L)',
    pg_temp.sid(602),pg_temp.sid(102),'Member B',pg_temp.born(18,1)),'42501','minor_requires_guardian');
  INSERT INTO public.players(id,account_id,display_name) VALUES(pg_temp.sid(602),pg_temp.sid(102),'Member B');
  PERFORM pg_temp.ok((SELECT date_of_birth IS NULL FROM public.players WHERE id=pg_temp.sid(602)),
    'an identity created with no date of birth');
  -- A missing date is filled in, a wrong one corrected.
  UPDATE public.players SET date_of_birth=pg_temp.born(30) WHERE id=pg_temp.sid(602);
  PERFORM pg_temp.ok((SELECT date_of_birth=pg_temp.born(30) FROM public.players WHERE id=pg_temp.sid(602)),
    'its owner fills in a missing date of birth');
  UPDATE public.players SET date_of_birth=pg_temp.born(31,12) WHERE id=pg_temp.sid(602);
  PERFORM pg_temp.ok((SELECT date_of_birth=pg_temp.born(31,12) FROM public.players WHERE id=pg_temp.sid(602)),
    'its owner corrects a date of birth');
  UPDATE public.players SET date_of_birth=pg_temp.born(18) WHERE id=pg_temp.sid(602);
  PERFORM pg_temp.ok((SELECT date_of_birth=pg_temp.born(18) FROM public.players WHERE id=pg_temp.sid(602)),
    'eighteen today is an adult');
  -- A date that would make one's own identity a minor's is refused, and nothing changes.
  PERFORM pg_temp.fails(format('UPDATE public.players SET date_of_birth=%L WHERE id=%L',
    pg_temp.born(18,1),pg_temp.sid(602)),'42501','minor_requires_guardian');
  PERFORM pg_temp.fails(format('UPDATE public.players SET date_of_birth=%L WHERE id=%L',
    current_date + 1,pg_temp.sid(602)),'42501','minor_requires_guardian');
  PERFORM pg_temp.fails(format('UPDATE public.players SET date_of_birth=%L, jersey_size=%L WHERE id=%L',
    pg_temp.born(5),'M',pg_temp.sid(602)),'42501','minor_requires_guardian');
  PERFORM pg_temp.ok((SELECT date_of_birth=pg_temp.born(18) AND jersey_size IS NULL FROM public.players WHERE id=pg_temp.sid(602)),
    'a refused correction changes nothing');
  -- A date can be taken away again, and the same date sent again changes nothing and is accepted.
  UPDATE public.players SET date_of_birth=NULL WHERE id=pg_temp.sid(602);
  PERFORM pg_temp.ok((SELECT date_of_birth IS NULL FROM public.players WHERE id=pg_temp.sid(602)),
    'a date of birth can be taken away');
  UPDATE public.players SET date_of_birth=pg_temp.born(30) WHERE id=pg_temp.sid(602);
  UPDATE public.players SET date_of_birth=pg_temp.born(30), jersey_size='M' WHERE id=pg_temp.sid(602);
  PERFORM pg_temp.ok((SELECT date_of_birth=pg_temp.born(30) AND jersey_size='M' FROM public.players WHERE id=pg_temp.sid(602)),
    'the same date with another change is accepted');
  -- What only an admin decides is still refused, alone or beside a date of birth.
  PERFORM pg_temp.fails(format('UPDATE public.players SET verification_status=%L WHERE id=%L',
    'verified',pg_temp.sid(602)),'42501','player_verification_forbidden');
  PERFORM pg_temp.fails(format('UPDATE public.players SET verification_note=%L WHERE id=%L',
    'Synthetic note',pg_temp.sid(602)),'42501','player_verification_forbidden');
  PERFORM pg_temp.fails(format('UPDATE public.players SET verification_status=%L, date_of_birth=%L WHERE id=%L',
    'verified',pg_temp.born(40),pg_temp.sid(602)),'42501','player_verification_forbidden');
  -- The ownership columns still cannot change.
  PERFORM pg_temp.fails(format('UPDATE public.players SET account_id=NULL, guardian_account_id=%L WHERE id=%L',
    pg_temp.sid(102),pg_temp.sid(602)),'42501','player_identity_immutable');
  PERFORM pg_temp.fails(format('UPDATE public.players SET created_at=%L WHERE id=%L',
    '2020-01-01T00:00:00Z',pg_temp.sid(602)),'42501','player_identity_immutable');
  PERFORM pg_temp.ok((SELECT date_of_birth=pg_temp.born(30) AND verification_status='pending' AND verification_note IS NULL
      AND account_id=pg_temp.sid(102) AND guardian_account_id IS NULL FROM public.players WHERE id=pg_temp.sid(602)),
    'after the refusals the identity is as its owner left it');
END $$;

-- A guardian corrects a child's date of birth; a child may be a minor or an adult.
SELECT pg_temp.as_user(103);
DO $$
BEGIN
  INSERT INTO public.players(id,guardian_account_id,display_name,date_of_birth)
    VALUES(pg_temp.sid(603),pg_temp.sid(103),'Child C',pg_temp.born(9));
  UPDATE public.players SET date_of_birth=pg_temp.born(10,40) WHERE id=pg_temp.sid(603);
  PERFORM pg_temp.ok((SELECT date_of_birth=pg_temp.born(10,40) FROM public.players WHERE id=pg_temp.sid(603)),
    'a guardian corrects a child''s date of birth, and the child stays a minor');
  UPDATE public.players SET date_of_birth=pg_temp.born(19) WHERE id=pg_temp.sid(603);
  PERFORM pg_temp.ok((SELECT date_of_birth=pg_temp.born(19) FROM public.players WHERE id=pg_temp.sid(603)),
    'an identity a guardian manages may hold an adult''s date');
  UPDATE public.players SET date_of_birth=pg_temp.born(9) WHERE id=pg_temp.sid(603);
  -- Somebody else's identity is out of reach: row-level security shows the guardian no such row.
  PERFORM pg_temp.ok(pg_temp.touched(format('UPDATE public.players SET date_of_birth=%L WHERE id=%L',
    pg_temp.born(50),pg_temp.sid(602)))=0,'a guardian cannot change another account''s identity');
END $$;

-- Another member reaches neither identity.
SELECT pg_temp.as_user(104);
DO $$
BEGIN
  PERFORM pg_temp.ok(pg_temp.touched(format('UPDATE public.players SET date_of_birth=%L WHERE id IN (%L,%L)',
    pg_temp.born(50),pg_temp.sid(602),pg_temp.sid(603)))=0,'another member changes nobody''s date of birth');
END $$;
RESET ROLE;

-- A visitor has no access to the table at all.
SELECT set_config('request.jwt.claims','{}',true);
SET LOCAL ROLE anon;
DO $$
BEGIN
  PERFORM pg_temp.fails('UPDATE public.players SET date_of_birth=NULL','42501');
END $$;
RESET ROLE;

-- Seen by the table's owner, both identities hold what their managers left. The member is then
-- verified, as an import by the owner would leave it.
DO $$
BEGIN
  PERFORM pg_temp.ok((SELECT date_of_birth=pg_temp.born(30) FROM public.players WHERE id=pg_temp.sid(602))
    AND (SELECT date_of_birth=pg_temp.born(9) FROM public.players WHERE id=pg_temp.sid(603)),
    'nobody else changed either date of birth');
END $$;
UPDATE public.players SET verification_status='verified' WHERE id=pg_temp.sid(602);

-- A verified identity stays verified when its owner corrects the date of birth.
SET LOCAL ROLE authenticated;
SELECT pg_temp.as_user(102);
DO $$
BEGIN
  UPDATE public.players SET date_of_birth=pg_temp.born(33) WHERE id=pg_temp.sid(602);
  PERFORM pg_temp.ok((SELECT date_of_birth=pg_temp.born(33) AND verification_status='verified' AND decided_by IS NULL
      AND decided_at IS NULL FROM public.players WHERE id=pg_temp.sid(602)),
    'a verified identity stays verified when its owner corrects the date of birth');
END $$;

-- An admin may set any date, as before. The owner can then change everything else, and can
-- correct the date only to an adult's.
SELECT pg_temp.as_user(101,'["admin"]');
DO $$
BEGIN
  UPDATE public.players SET date_of_birth=pg_temp.born(12) WHERE id=pg_temp.sid(602);
  PERFORM pg_temp.ok((SELECT date_of_birth=pg_temp.born(12) FROM public.players WHERE id=pg_temp.sid(602)),
    'an admin may set any date of birth');
END $$;
SELECT pg_temp.as_user(102);
DO $$
BEGIN
  UPDATE public.players SET jersey_size='L' WHERE id=pg_temp.sid(602);
  PERFORM pg_temp.ok((SELECT jersey_size='L' AND date_of_birth=pg_temp.born(12) FROM public.players WHERE id=pg_temp.sid(602)),
    'a date that is not being changed does not stop other changes');
  PERFORM pg_temp.fails(format('UPDATE public.players SET date_of_birth=%L WHERE id=%L',
    pg_temp.born(12,1),pg_temp.sid(602)),'42501','minor_requires_guardian');
  UPDATE public.players SET date_of_birth=pg_temp.born(25) WHERE id=pg_temp.sid(602);
  PERFORM pg_temp.ok((SELECT date_of_birth=pg_temp.born(25) FROM public.players WHERE id=pg_temp.sid(602)),
    'the owner corrects it to an adult''s date');
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims','{}',true);
DO $$ BEGIN RAISE NOTICE '0009 date of birth smoke passed; rolling back.'; END $$;
ROLLBACK;
