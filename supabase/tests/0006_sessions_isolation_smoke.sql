-- Owner-run only on the same disposable project with 0001–0006 installed.
-- Synthetic admin claims need no fixture account: every write below rejects
-- the isolation level before it reads a profile, a session or a sign-up.
-- This is not a race test (scripts/run_db_tests.py race is).
BEGIN ISOLATION LEVEL REPEATABLE READ;
SELECT set_config('request.jwt.claims',
  '{"sub":"c0340000-0000-4000-8000-000000000101","role":"authenticated","app_metadata":{"roles":["admin"]}}',true);
SELECT set_config('request.jwt.claim.sub','',true);
SELECT set_config('request.jwt.claim.role','',true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE statement text; rejected boolean; actual_message text;
BEGIN
  FOREACH statement IN ARRAY ARRAY[
    'SELECT public.sign_up_for_session(''c0340000-0000-4000-8000-000000000701'',''c0340000-0000-4000-8000-000000000601'')',
    'SELECT public.cancel_session_sign_up(''c0340000-0000-4000-8000-000000000701'',''c0340000-0000-4000-8000-000000000601'')',
    'SELECT public.mark_session_attendance(''c0340000-0000-4000-8000-000000000701'',ARRAY[''c0340000-0000-4000-8000-000000000601'']::uuid[],''present'')',
    'SELECT public.add_session_player(''c0340000-0000-4000-8000-000000000701'',''c0340000-0000-4000-8000-000000000601'',NULL,true)',
    'SELECT public.move_session_player(''c0340000-0000-4000-8000-000000000701'',''c0340000-0000-4000-8000-000000000601'',''c0340000-0000-4000-8000-000000000801'')',
    'SELECT public.sign_up_by_name(''c0340000-0000-4000-8000-000000000701'',repeat(''d'',43),''c0340000-0000-4000-8000-000000000602'',''Name'')',
    'SELECT public.cancel_sign_up_by_name(''c0340000-0000-4000-8000-000000000701'',repeat(''d'',43),''c0340000-0000-4000-8000-000000000602'')',
    'SELECT public.finalise_session(''c0340000-0000-4000-8000-000000000701'',0,0)'
  ] LOOP
    rejected := false;
    BEGIN
      EXECUTE statement;
    EXCEPTION WHEN SQLSTATE '0A000' THEN
      GET STACKED DIAGNOSTICS actual_message=MESSAGE_TEXT;
      IF actual_message <> 'billing_requires_read_committed' THEN RAISE EXCEPTION 'Unexpected isolation error'; END IF;
      rejected := true;
    END;
    IF NOT rejected THEN RAISE EXCEPTION 'Expected READ COMMITTED requirement: %',statement; END IF;
  END LOOP;
  RAISE NOTICE '0006 sessions isolation smoke passed; rolling back.';
END $$;
RESET ROLE;
ROLLBACK;
