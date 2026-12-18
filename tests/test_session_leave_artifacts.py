"""Offline guards for 0027. Role and transition behaviour belongs to the disposable SQL smoke."""

import hashlib
from pathlib import Path
import re
import unittest

from scripts import build_migrations, check_sql

ROOT = Path(__file__).resolve().parents[1] / 'supabase'
NAME = '0027_session_leave.sql'


class SessionLeaveTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sql = (ROOT / 'migrations' / NAME).read_text(encoding='utf-8')
        cls.smoke = (ROOT / 'tests/0027_session_leave_smoke.sql').read_text(encoding='utf-8')
        cls.guide = (ROOT / '0027-session-leave.md').read_text(encoding='utf-8')

    def test_append_only_and_generated(self):
        generated = build_migrations.build()
        self.assertEqual(tuple(generated), check_sql.LANDED_TARGETS)
        self.assertEqual(build_migrations.PLAN[NAME][1], [34])
        self.assertEqual(self.sql, generated[NAME])
        earlier = [p for p in sorted((ROOT / 'migrations').glob('*.sql')) if p.name[:4] < '0027']
        self.assertEqual(len(earlier), 26)
        self.assertEqual(hashlib.sha256(b''.join(p.read_bytes() for p in earlier)).hexdigest(),
                         '300d0d57e4f810c3c44892970d9fd7e09fc61f061e3ebf4a3265dd600cc8ec5e')
        self.assertEqual(check_sql.check_migrations(generated), [])

    def test_privilege_mutations_are_rejected(self):
        for statement in ['grant select on table public.session_leaves to authenticated;',
                          'create policy leak on public.session_leaves for select using (true);',
                          'create view public.leak as select * from public.session_leaves;',
                          'create trigger audit after insert on public.session_leaves for each row execute function public.audit_row();',
                          'grant execute on function public.sync_session_leave() to anon, authenticated;',
                          'grant execute on function public.session_unseat(uuid, uuid) to authenticated;',
                          'commit; begin;']:
            with self.subTest(statement=statement):
                self.assertRejected('COMMIT;', statement + '\nCOMMIT;')

    def assertRejected(self, before, after):
        self.assertIn(before, self.sql)
        sql = self.sql.replace(before, after, 1)
        # Check just the migration's structural contract, without reparsing all released SQL.
        scan, problems = check_sql.scan_sql(sql), []
        check_sql.additive_checks(NAME, scan, problems, check_sql.LEAVE_CONTRACT)
        check_sql.leave_checks(scan, problems)
        self.assertTrue(problems, before)

    def test_bypasses_and_projection_mutations_are_rejected(self):
        for before, after in [
            ('enable row level security', 'disable row level security'),
            ('authenticated, service_role;', 'authenticated;'),
            ('drop function public.cancel_sign_up_by_name(uuid, text, uuid);', ''),
            ('before insert or update of status, participation', 'before update of status'),
            ('security invoker', 'security definer'),
            ('security definer', 'security invoker'),
            ("set search_path = ''", 'set search_path = public'),
            ('or public.owns_player(p_player)', ''),
            ('if auth.uid() is null or public.is_admin() is not true then', 'if auth.uid() is null then'),
            ('perform public.lock_billing();', ''),
            ('public.can_register_player(p_player) is not true', 'false'),
            ('sg.device_hash = phone_hash', 'true'),
            ('btrim(p_reason, spaces)', 'p_reason'),
            ('char_length(cleaned) not between 1 and 120', 'false'),
            ('r.player_id = p_player for update;', 'r.player_id = p_player;'),
            ("if existing.status = 'cancelled' then", 'if false then'),
            ('delete from public.session_leaves where registration_id = old.id;', 'null;'),
            ('return public.session_unseat(p_session, p_player);', 'return null;'),
            ('can_view := staff or exists', 'can_view := true or exists'),
            ('r.game_id = p_session and r.player_id = any(mine)', 'true'),
            ('case when can_view then l.reason end', 'l.reason'),
            ('case when can_view then l.cancelled_at end', 'l.cancelled_at'),
            ('case when staff or r.player_id = any(mine) then r.player_id end', 'r.player_id'),
            ('case when staff or r.player_id = any(mine) then l.team_name end', 'l.team_name'),
            ('order by l.cancelled_at desc', 'order by l.cancelled_at'),
            ('return public.session_unseat(p_session, p_player);',
             'insert into public.audit_log default values; return public.session_unseat(p_session, p_player);'),
        ]:
            with self.subTest(before=before):
                self.assertRejected(before, after)

    def test_smoke_is_rolled_back_and_checks_real_roles(self):
        scan = check_sql.scan_sql(self.smoke)
        self.assertEqual(scan.problems, [])
        commands = [statement.strip().lower() for _, _, statement in check_sql.statements(scan)]
        self.assertEqual(commands[0], 'begin isolation level read committed')
        self.assertEqual(commands[-1], 'rollback')
        self.assertFalse(any(s.startswith(('commit', 'rollback')) for s in commands[:-1]))
        self.assertNotIn('security definer', self.smoke.lower())
        for required in ['set local role anon', 'set local role authenticated', 'reset role']:
            self.assertIn(required, commands)
        for required in ['pg_catalog.pg_policy', 'pg_catalog.pg_depend', 'pg_catalog.pg_publication_tables',
                         'public.audit_log', 'public.cancel_sign_up_by_name', 'public.cancel_session_sign_up',
                         'public.session_unseat', 'public.leave_session', 'pg_temp.redacted',
                         'duplicate preserves timestamp', 'waitlist re-entry clears leave',
                         'staff removal neither grants access', 'cancelled event shows its public reason only',
                         '0027 session leave smoke passed; rolling back.']:
            self.assertIn(required, self.smoke)

    def test_guide_is_indexed_and_has_only_read_only_checks(self):
        index = (ROOT / 'README.md').read_text(encoding='utf-8')
        self.assertIn('27. [0027_session_leave.sql](migrations/0027_session_leave.sql)', index)
        self.assertIn('[session leave migration and test guide](0027-session-leave.md)', index)
        self.assertIn('[0027_session_leave_smoke.sql](tests/0027_session_leave_smoke.sql)', self.guide)
        blocks = re.findall(r'```sql\n(.*?)\n```', self.guide, re.S)
        self.assertEqual(len(blocks), 2)
        for sql in blocks:
            scan = check_sql.scan_sql(sql)
            self.assertEqual(scan.problems, [])
            self.assertEqual(len(list(check_sql.statements(scan))), 1)
            self.assertTrue(scan.clean.strip().lower().startswith('select'))
            self.assertNotRegex(scan.clean.lower(), r'\b(insert|update|delete|alter|grant|revoke|drop|create)\b')
