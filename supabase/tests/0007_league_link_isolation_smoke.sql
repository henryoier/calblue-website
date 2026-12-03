-- Owner-run only on the same disposable project with 0001–0007 installed.
-- Synthetic claims need no fixture account: both writes below reject the
-- isolation level before they read an identity.
BEGIN ISOLATION LEVEL REPEATABLE READ;
SELECT set_config('request.jwt.claims',
  '{"sub":"c0370000-0000-4000-8000-000000000101","role":"authenticated","app_metadata":{"roles":["admin"]}}',true);
SELECT set_config('request.jwt.claim.sub','',true);
SELECT set_config('request.jwt.claim.role','',true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE statement text; rejected boolean; actual_message text;
BEGIN
  FOREACH statement IN ARRAY ARRAY[
    'SELECT public.link_league_player(''nccsf:1122'',''jpg'')',
    'SELECT public.unlink_league_player()',
    'SELECT public.unlink_league_player(''c0370000-0000-4000-8000-000000000604'')'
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
  RAISE NOTICE '0007 league link isolation smoke passed; rolling back.';
END $$;
RESET ROLE;
ROLLBACK;
