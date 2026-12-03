"""The NCCSF league's player lists: what is read from the league's pages, what is published, what is kept on failure.

Every name and id here is invented.
"""
from datetime import datetime, timedelta, timezone
import io
import json
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
import re
import tempfile
import unittest

from scripts import sync_league, sync_nccsf
from scripts.sync_league import (build, clean_name, empty_snapshot, is_fresh, main, parse_team_list, parse_team_page,
                                 photo_of, valid_snapshot)

ROOT = Path(__file__).resolve().parents[1]
NOW = datetime(2026, 12, 3, 5, 0, tzinfo=timezone.utc)
STAMP = '2026-12-03T05:00:00+00:00'


def team_list(*teams):
    """The league's team page: each team is linked from its crest (no text) and from its name."""
    rows = ''.join(f'<tr><td><a href="team?a=tp&amp;tid={identifier}"><img src="../img/team/logo/{identifier}.png"></a></td>'
                   f'<td><a href="team?a=tp&amp;tid={identifier}">{name}</a></td>'
                   f'<td><a href="team?a=tp&amp;tid={identifier}&amp;tab=player">Players</a></td></tr>' for identifier, name in teams)
    return f'<html><body><a href="league?a=rule&amp;lid=36">League Rule</a><table>{rows}</table></body></html>'


def row(player, last, first, status='Accepted', kind='local', date='09/12', extension='jpg'):
    image = f'<img src="../img/player/photo//{player // 100}/thumb-{player}.{extension}">' if player else '<img src="../img/nophoto.png">'
    return f'<tr><td>{image}</td><td>{last}</td><td>{first}</td><td>{status}</td><td>{kind}</td><td>{date}</td></tr>'


def team_page(identifier, *rows):
    return (f'<html><body><a href="team?a=tp&amp;tid={identifier}">Team</a><table id="other"><tr><td>x</td></tr></table>'
            f'<table id="playerList"><tr><th>P</th><th>L</th><th>F</th><th>Status</th><th>Types</th><th>D</th></tr>{"".join(rows)}</table></body></html>')


TEAMS = team_list((701, 'Invented Rovers'), (702, 'Example United'))
PAGE_701 = team_page(701, row(12345, 'Example', 'Sam'), row(12301, 'Example', 'Kim', extension='png'),
                     row(990, 'Gone', 'Lee', status='Left'), row(12377, 'Example', 'Pat', status='Suspended', kind='guest'))
PAGE_702 = team_page(702, row(4401, 'Sample', 'Robin', extension='jpeg'), row(7, 'Sample', 'Alex', status='Sign Waiver'))


class ReadingTheLeaguesPages(unittest.TestCase):
    def test_the_team_list_gives_each_team_once_with_its_name(self):
        self.assertEqual(parse_team_list(TEAMS), [(701, 'Invented Rovers'), (702, 'Example United')])
        self.assertEqual(parse_team_list(team_list((9, 'A &amp; B  FC'))), [(9, 'A & B FC')])

    def test_a_page_that_is_not_the_team_list_is_refused(self):
        for html in ['', '<html>Login</html>', '<a href="team?a=teams&amp;lid=36">Teams</a>',
                     team_list(*[(number, f'Team {number}') for number in range(1, 62)])]:
            with self.assertRaises(ValueError):
                parse_team_list(html)

    def test_a_player_has_the_leagues_id_a_name_and_the_small_photo(self):
        players, skipped = parse_team_page(701, PAGE_701)
        self.assertEqual(skipped, 0)
        self.assertEqual(players, [
            {'id': '12301', 'name': 'Kim Example', 'photo': 'https://nccsf.org/en/img/player/photo/123/thumb-12301.png'},
            {'id': '12377', 'name': 'Pat Example', 'photo': 'https://nccsf.org/en/img/player/photo/123/thumb-12377.jpg'},
            {'id': '12345', 'name': 'Sam Example', 'photo': 'https://nccsf.org/en/img/player/photo/123/thumb-12345.jpg'},
        ], 'first name then last name, in name order; the player who left is not listed')

    def test_nothing_but_id_name_and_photo_is_kept(self):
        snapshot, _notes = build(TEAMS, {701: PAGE_701, 702: PAGE_702}, None, NOW)
        text = json.dumps(snapshot)
        for word in ('Accepted', 'Suspended', 'Waiver', 'Left', 'local', 'guest', '09/12', 'Gone'):
            self.assertNotIn(word, text)
        for team in snapshot['teams']:
            for player in team['players']:
                self.assertEqual(sorted(player), ['id', 'name', 'photo'])

    def test_rows_without_a_usable_name_or_photo_are_left_out_and_counted(self):
        page = team_page(701, row(12345, 'Example', 'Sam'), row(0, 'Nophoto', 'Lee'), row(12346, '', ''),
                         row(12347, 'x' * 90, 'Kim'), row(12345, 'Twice', 'Sam'), '<tr><td>short</td></tr>')
        players, skipped = parse_team_page(701, page)
        self.assertEqual([player['name'] for player in players], ['Sam Example'])
        self.assertEqual(skipped, 5)

    def test_a_page_that_is_not_the_teams_player_list_is_refused(self):
        for html in ['<html>Login</html>', team_page(999, row(12345, 'Example', 'Sam')),
                     team_page(701), team_page(701, row(990, 'Gone', 'Lee', status='Left')),
                     team_page(701, *[row(1000 + number, 'Example', f'Player{number}') for number in range(201)])]:
            with self.assertRaises(ValueError):
                parse_team_page(701, html)

    def test_only_the_leagues_own_small_photos_are_accepted(self):
        self.assertEqual(photo_of('../img/player/photo//11/thumb-1122.jpg'), ('1122', 'https://nccsf.org/en/img/player/photo/11/thumb-1122.jpg'))
        self.assertEqual(photo_of('https://nccsf.org/en/img/player/photo/0/thumb-7.jpeg'), ('7', 'https://nccsf.org/en/img/player/photo/0/thumb-7.jpeg'))
        for source in ['', None, '../img/nophoto.png', '../img/player/photo/11/1122_AbCdEf.jpg', '../img/player/photo/12/thumb-1122.jpg',
                       '../img/player/photo/11/thumb-1122.gif', '../img/player/photo/11/thumb-1122.jpg?x=1', '../img/player/photo/0/thumb-0.jpg',
                       'javascript:alert(1)//img/player/photo/11/thumb-1122.JPG']:
            self.assertIsNone(photo_of(source), source)

    def test_a_name_is_one_line_of_1_to_80_characters(self):
        self.assertEqual(clean_name('  Sam \n  Example '), None, 'a line break inside a name is not a name')
        self.assertEqual(clean_name('  Sam    Example '), 'Sam Example')
        for unusable in ['', '   ', 'x' * 81, 'Bad\x07name']:
            self.assertIsNone(clean_name(unusable))


class BuildingTheSnapshot(unittest.TestCase):
    def setUp(self):
        self.snapshot, self.notes = build(TEAMS, {701: PAGE_701, 702: PAGE_702}, None, NOW)

    def test_the_snapshot_lists_every_team_and_passes_its_own_check(self):
        self.assertEqual(self.notes, [])
        self.assertTrue(valid_snapshot(self.snapshot))
        self.assertEqual(self.snapshot['updatedAt'], STAMP)
        self.assertEqual([(team['id'], team['name'], len(team['players']), team['updatedAt']) for team in self.snapshot['teams']],
                         [(701, 'Invented Rovers', 3, STAMP), (702, 'Example United', 2, STAMP)])
        self.assertEqual(self.snapshot['teams'][1]['players'][0], {'id': '7', 'name': 'Alex Sample', 'photo': 'https://nccsf.org/en/img/player/photo/0/thumb-7.jpg'})

    def test_one_teams_failed_page_keeps_that_teams_previous_list(self):
        later = NOW + timedelta(days=1)
        for missing in (None, '<html>Service unavailable</html>'):
            snapshot, notes = build(TEAMS, {701: missing, 702: PAGE_702}, self.snapshot, later)
            self.assertTrue(valid_snapshot(snapshot))
            first, second = snapshot['teams']
            self.assertEqual(first['players'], self.snapshot['teams'][0]['players'])
            self.assertEqual(first['updatedAt'], STAMP, 'the kept list says how old it is')
            self.assertEqual(second['updatedAt'], '2026-12-04T05:00:00+00:00')
            self.assertEqual(len(notes), 1)
            self.assertIn('Invented Rovers', notes[0])
            self.assertIn('is kept', notes[0])

    def test_a_team_that_fails_with_nothing_to_fall_back_on_is_left_out(self):
        snapshot, notes = build(TEAMS, {701: None, 702: PAGE_702}, None, NOW)
        self.assertEqual([team['id'] for team in snapshot['teams']], [702])
        self.assertIn('left out', notes[0])
        self.assertTrue(valid_snapshot(snapshot))

    def test_a_failed_team_list_keeps_the_whole_previous_snapshot(self):
        for broken in (None, '', '<html>Login</html>'):
            snapshot, notes = build(broken, {}, self.snapshot, NOW + timedelta(days=1))
            self.assertEqual(snapshot, self.snapshot)
            self.assertIn('previous list is kept for the whole league', notes[-1])

    def test_with_no_source_and_no_previous_snapshot_the_list_is_empty_not_broken(self):
        for previous in (None, {}, {'teams': 'nonsense'}):
            snapshot, _notes = build('<html>Login</html>', {}, previous, NOW)
            self.assertEqual(snapshot, empty_snapshot())
            self.assertTrue(valid_snapshot(snapshot))
        snapshot, notes = build(TEAMS, {701: None, 702: None}, None, NOW)
        self.assertEqual(snapshot, empty_snapshot())
        self.assertIn('no team could be read', notes[-1])

    def test_a_player_shown_on_two_teams_is_listed_once(self):
        page = team_page(702, row(12345, 'Example', 'Sam'), row(4401, 'Sample', 'Robin'))
        snapshot, notes = build(TEAMS, {701: PAGE_701, 702: page}, None, NOW)
        ids = [player['id'] for team in snapshot['teams'] for player in team['players']]
        self.assertEqual(sorted(ids), sorted(set(ids)))
        self.assertEqual([player['id'] for player in snapshot['teams'][1]['players']], ['4401'])
        self.assertIn('already listed on another team', notes[0])

    def test_the_check_refuses_anything_that_is_not_exactly_a_snapshot(self):
        def changed(edit):
            copy = json.loads(json.dumps(self.snapshot))
            edit(copy)
            return copy
        player = lambda snapshot: snapshot['teams'][0]['players'][0]
        self.assertTrue(valid_snapshot(changed(lambda snapshot: None)))
        for edit in [
            lambda s: s.update(schemaVersion=2), lambda s: s.update(leagueId=35), lambda s: s.update(extra=1),
            lambda s: s.update(updatedAt='yesterday'), lambda s: s.update(updatedAt='2026-12-03T05:00:00'), lambda s: s.update(teams=[]),
            lambda s: s.update(source='https://example.com/'),
            lambda s: s['teams'][0].update(id='701'), lambda s: s['teams'][0].update(id=True), lambda s: s['teams'][1].update(id=701),
            lambda s: s['teams'][0].update(name=' Padded '), lambda s: s['teams'][0].update(players=[]),
            lambda s: s['teams'][0].update(status='x'), lambda s: s['teams'][0].update(updatedAt=None),
            lambda s: player(s).update(id=12301), lambda s: player(s).update(id='012301'), lambda s: player(s).update(id='4401'),
            lambda s: player(s).update(name=''), lambda s: player(s).update(name='Two\nlines'), lambda s: player(s).update(status='Suspended'),
            lambda s: player(s).update(photo='https://nccsf.org/en/img/player/photo/123/thumb-12345.jpg'),
            lambda s: player(s).update(photo='https://nccsf.org/en/img/player/photo/12/thumb-12301.png'),
            lambda s: player(s).update(photo='http://nccsf.org/en/img/player/photo/123/thumb-12301.png'),
            lambda s: player(s).update(photo='https://nccsf.org.example.com/en/img/player/photo/123/thumb-12301.png'),
            lambda s: player(s).update(photo='https://nccsf.org/en/img/player/photo/123/thumb-12301.png?next=x'),
            lambda s: player(s).update(photo='https://nccsf.org/en/img/player/photo/123/12301_AbCdEf.png'),
        ]:
            self.assertFalse(valid_snapshot(changed(edit)))
        for other in (None, [], 'text', 7):
            self.assertFalse(valid_snapshot(other))

    def test_a_snapshot_is_published_again_for_twenty_hours(self):
        self.assertTrue(is_fresh(self.snapshot, NOW))
        self.assertTrue(is_fresh(self.snapshot, NOW + timedelta(hours=19, minutes=59)))
        self.assertFalse(is_fresh(self.snapshot, NOW + timedelta(hours=20)))
        self.assertFalse(is_fresh(self.snapshot, NOW - timedelta(minutes=1)), 'a snapshot from the future is not trusted')
        self.assertFalse(is_fresh(empty_snapshot(), NOW), 'an empty list is always built again')
        self.assertFalse(is_fresh(None, NOW))
        self.assertFalse(is_fresh({'teams': []}, NOW))


class TheCommandLine(unittest.TestCase):
    def run_main(self, *arguments):
        output = io.StringIO()
        with redirect_stdout(output), redirect_stderr(io.StringIO()):
            code = main([str(argument) for argument in arguments])
        return code, output.getvalue()

    def test_the_three_commands(self):
        with tempfile.TemporaryDirectory() as folder:
            folder = Path(folder)
            (folder / 'teams.html').write_text(TEAMS, encoding='utf-8')
            (folder / 'team-701.html').write_text(PAGE_701, encoding='utf-8')
            # team 702's page was not fetched
            code, printed = self.run_main('--team-ids', folder / 'teams.html')
            self.assertEqual((code, printed), (0, '701\n702\n'))
            self.assertTrue(re.fullmatch(r'(\d+\n)*', printed), 'only numbers reach the shell loop')

            code, printed = self.run_main('--teams-file', folder / 'teams.html', '--pages-dir', folder, '--output', folder / 'out.json')
            self.assertEqual(code, 0)
            self.assertIn('league: 1 teams, 3 players', printed)
            self.assertIn('warning: Example United: its page could not be fetched; the team is left out', printed)
            written = json.loads((folder / 'out.json').read_text(encoding='utf-8'))
            self.assertTrue(valid_snapshot(written))
            self.assertFalse((folder / 'out.tmp').exists())

            self.assertEqual(self.run_main('--is-fresh', folder / 'out.json')[0], 0)
            self.assertEqual(self.run_main('--is-fresh', folder / 'missing.json')[0], 1)
            self.assertEqual(self.run_main('--is-fresh', folder / 'teams.html')[0], 1)

            # The next day the league's site is down: what was published is published again.
            (folder / 'teams.html').write_text('<html>Service unavailable</html>', encoding='utf-8')
            self.assertEqual(self.run_main('--team-ids', folder / 'teams.html'), (0, ''))
            code, printed = self.run_main('--teams-file', folder / 'teams.html', '--pages-dir', folder,
                                          '--previous', folder / 'out.json', '--output', folder / 'next.json')
            self.assertEqual(code, 0)
            self.assertEqual(json.loads((folder / 'next.json').read_text(encoding='utf-8')), written)

    def test_a_page_that_is_too_large_or_not_text_counts_as_not_fetched(self):
        with tempfile.TemporaryDirectory() as folder:
            folder = Path(folder)
            (folder / 'big.html').write_bytes(b'x' * (sync_league.MAX_PAGE_BYTES + 1))
            (folder / 'binary.html').write_bytes(b'\xff\xfe\x00')
            (folder / 'empty.html').write_bytes(b'')
            for name in ('big.html', 'binary.html', 'empty.html', 'missing.html'):
                self.assertIsNone(sync_league.read_text(folder / name), name)


class WhatTheRepositoryHolds(unittest.TestCase):
    def test_the_repository_keeps_no_list_of_players(self):
        committed = json.loads((ROOT / 'data' / 'nccsf-league.json').read_text(encoding='utf-8'))
        self.assertEqual(committed, empty_snapshot())
        self.assertTrue(valid_snapshot(committed))

    def test_it_reads_the_league_the_schedule_is_read_from(self):
        self.assertEqual(sync_league.LEAGUE_ID, sync_nccsf.LEAGUE_ID)
        self.assertEqual(sync_league.TEAM_LIST_URL, sync_nccsf.TEAM_LIST_URL)

    def test_search_engines_are_asked_to_leave_the_list_alone(self):
        self.assertIn('Disallow: /data/nccsf-league.json', (ROOT / 'robots.txt').read_text(encoding='utf-8').splitlines())


class TheDeployStep(unittest.TestCase):
    """The step of the deploy workflow that builds the list, read as text."""

    @classmethod
    def setUpClass(cls):
        text = (ROOT / '.github' / 'workflows' / 'deploy.yml').read_text(encoding='utf-8')
        parts = re.split(r'(?m)^      - name: (.+)$', text)
        cls.names = [parts[index].strip() for index in range(1, len(parts), 2)]
        cls.steps = {parts[index].strip(): parts[index + 1] for index in range(1, len(parts), 2)}
        cls.step = cls.steps["Sync the NCCSF league's player lists (once a day)"]

    def test_it_runs_before_the_site_is_checked_and_uploaded(self):
        at = self.names.index("Sync the NCCSF league's player lists (once a day)")
        self.assertLess(self.names.index('Sync official competition rosters'), at)
        self.assertLess(at, self.names.index('Validate site'))
        self.assertLess(at, self.names.index('Upload static site'))

    def test_the_league_is_asked_only_when_the_published_list_is_old(self):
        fresh = self.step.index('scripts/sync_league.py --is-fresh')
        self.assertLess(self.step.index('https://calbluefc.com/data/nccsf-league.json'), fresh)
        self.assertLess(fresh, self.step.index('nccsf.org'), 'no request to the league before the published list is found old')
        between = self.step[fresh:self.step.index('nccsf.org')]
        self.assertIn('exit 0', between)

    def test_it_pauses_between_requests_and_says_who_is_asking(self):
        loop = self.step[self.step.index('for team in'):]
        self.assertIn('sleep 1', loop[:loop.index('done')])
        self.assertIn('CalBlueRosterSync/1.0 (+https://calbluefc.com/)', self.step)
        self.assertEqual(self.step.count('--max-time'), self.step.count('curl '), 'every request has a time limit')

    def test_a_failure_of_the_leagues_site_never_fails_the_deploy(self):
        requests = [line for line in self.step.splitlines() if 'nccsf.org' in line]
        self.assertEqual(len(requests), 2, 'the team list, and one team page inside the loop')
        for line in self.step.split('curl ')[1:]:
            self.assertIn('||', line, 'a failed request is followed by a fallback')
        self.assertIn('--previous "$league_dir/previous.json"', self.step)
        self.assertNotIn('set -e', self.step)


if __name__ == '__main__':
    unittest.main()
