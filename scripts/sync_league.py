#!/usr/bin/env python3
"""The players of every team in the NCCSF league, for the members app.

A new member who plays in the league picks themselves from this list, and their name and photo are
filled in for them. The list is everyone the league's own site shows on a team's roster.

The pages are fetched beforehand (the deploy workflow does it with curl, once a day) and read here:

    sync_league.py --is-fresh PREVIOUS.json     exit 0 when that snapshot is recent enough to publish again
    sync_league.py --team-ids TEAMS.html        the league's team ids, one per line, for the fetching loop
    sync_league.py --teams-file TEAMS.html --pages-dir DIR [--previous PREVIOUS.json] --output data/nccsf-league.json

DIR holds one file per team, named team-<id>.html.

Kept of each player: the league's id for them, their name as the league shows it, and the address
of their small photo on the league's site. Not kept: their status with the league (accepted,
suspended and so on), their type, any date. A player the league marks as having left a team is
not listed.

The repository keeps no list of players: data/nccsf-league.json is committed empty, and the site
publishes what this script builds at deploy time. A source that is missing, or that does not look
like the league's pages, never empties the list: the previous snapshot (what the site publishes
now) is kept, for the whole league or for the one team whose page failed.
"""
import argparse
from datetime import datetime, timezone
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import sys

LEAGUE_ID = 36   # the 2026 Fall League; scripts/sync_nccsf.py reads the same league
TEAM_LIST_URL = f'https://nccsf.org/en/league/team?a=teams&lid={LEAGUE_ID}'
TEAM_URL = 'https://nccsf.org/en/league/team?a=tp&tid={team}&tab=player'
PHOTO_URL = 'https://nccsf.org/en/img/player/photo/{folder}/thumb-{player}.{extension}'
SCHEMA_VERSION = 1
MAX_AGE_HOURS = 20          # the workflow runs many times a day; the league is asked once a day
MAX_TEAMS = 60
MAX_TEAM_ROWS = 200         # rows of one team's table, those who left included
MAX_NAME = 80
MAX_PAGE_BYTES = 5_000_000

# A small photo's address as the league's pages write it: ../img/player/photo//11/thumb-1122.jpg
THUMBNAIL = re.compile(r'/img/player/photo/+(\d{1,7})/+thumb-(\d{1,9})\.(jpg|jpeg|png)$')
# The same address as this script publishes it. The folder is the player's id without its last two digits.
PUBLISHED_PHOTO = re.compile(r'https://nccsf\.org/en/img/player/photo/(\d{1,7})/thumb-(\d{1,9})\.(jpg|jpeg|png)')
CONTROL = re.compile(r'[\x00-\x1f\x7f-\x9f]')


def clean_text(value):
    return ' '.join(str(value).split())


def clean_name(value):
    """A name as it is published: one line, 1 to 80 characters. None when it cannot be used."""
    if CONTROL.search(str(value)):
        return None
    name = clean_text(value)
    return name if 1 <= len(name) <= MAX_NAME else None


def photo_of(source):
    """(the league's id for the player, the photo's published address) from an image's address, or None."""
    match = THUMBNAIL.search(source or '')
    if not match:
        return None
    folder, player, extension = int(match[1]), int(match[2]), match[3]
    if player < 1 or folder != player // 100:
        return None
    return str(player), PHOTO_URL.format(folder=folder, player=player, extension=extension)


class TeamList(HTMLParser):
    """The teams of the league's team page: every link to a team's page, with the text inside it."""

    def __init__(self):
        super().__init__()
        self.teams = {}      # id -> name
        self._team = None
        self._text = []

    def handle_starttag(self, tag, attrs):
        if tag != 'a':
            return
        href = dict(attrs).get('href') or ''
        match = re.search(r'[?&]tid=(\d{1,6})(?:&|$)', href)
        self._team = int(match[1]) if match and re.search(r'[?&]a=tp(?:&|$)', href) else None
        self._text = []

    def handle_data(self, data):
        if self._team is not None:
            self._text.append(data)

    def handle_endtag(self, tag):
        if tag != 'a' or self._team is None:
            return
        name = clean_name(''.join(self._text))
        # A team is linked more than once (its crest, its name, its roster): the first link with text names it.
        if name and self._team not in self.teams:
            self.teams[self._team] = name
        self._team = None


def parse_team_list(html):
    """[(team id, team name)] in id order. ValueError when the page is not the league's list of teams."""
    parser = TeamList()
    parser.feed(html)
    if not parser.teams:
        raise ValueError('no team found on the list of teams')
    if len(parser.teams) > MAX_TEAMS:
        raise ValueError(f'{len(parser.teams)} teams on the list of teams: more than a league has')
    return sorted(parser.teams.items())


class PlayerTable(HTMLParser):
    """The rows of a team's player table: each row's cells as text, and its first image."""

    def __init__(self):
        super().__init__()
        self.found = False
        self.rows = []
        self._inside = False
        self._row = None
        self._cell = None

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == 'table' and attrs.get('id') == 'playerList':
            self._inside = self.found = True
        if not self._inside:
            return
        if tag == 'tr':
            self._row = {'cells': [], 'image': ''}
        elif self._row is not None and tag == 'td':
            self._cell = []
        elif self._row is not None and tag == 'img' and not self._row['image']:
            self._row['image'] = attrs.get('src') or ''

    def handle_data(self, data):
        if self._cell is not None:
            self._cell.append(data)

    def handle_endtag(self, tag):
        if not self._inside:
            return
        if tag == 'td' and self._cell is not None and self._row is not None:
            self._row['cells'].append(clean_text(''.join(self._cell)))
            self._cell = None
        elif tag == 'tr' and self._row is not None:
            if self._row['cells']:
                self.rows.append(self._row)
            self._row = None
        elif tag == 'table':
            self._inside = False


def parse_team_page(team, html):
    """([player], rows skipped) of one team's page. A player is {'id', 'name', 'photo'}.

    The table's cells are: photo, last name, first name, status, type, date. Only the first three
    are read, and the status only to leave out a player who left. ValueError when the page is not
    that team's player list.
    """
    # The team's own id is in the page's links, written with "&" or, as HTML should, with "&amp;".
    if not re.search(rf'(?:[?&]|&amp;)tid={team}(?:\D|$)', html):
        raise ValueError('the page is not this team\'s')
    parser = PlayerTable()
    parser.feed(html)
    if not parser.found:
        raise ValueError('the page has no player table')
    if len(parser.rows) > MAX_TEAM_ROWS:
        raise ValueError(f'{len(parser.rows)} rows in the player table: more than a team has')
    players, seen, skipped = [], set(), 0
    for row in parser.rows:
        cells = row['cells']
        if len(cells) < 4:
            skipped += 1
            continue
        if cells[3].casefold() == 'left':
            continue
        name = clean_name(f'{cells[2]} {cells[1]}')
        photo = photo_of(row['image'])
        if not name or not photo or photo[0] in seen:
            skipped += 1   # no usable name, no photo to tell who it is by, or listed twice
            continue
        seen.add(photo[0])
        players.append({'id': photo[0], 'name': name, 'photo': photo[1]})
    if not players:
        raise ValueError('the player table lists nobody')
    players.sort(key=lambda player: (player['name'].casefold(), int(player['id'])))
    return players, skipped


def parse_time(value):
    """An aware datetime from the text this script writes, or None."""
    if not isinstance(value, str):
        return None
    try:
        moment = datetime.fromisoformat(value)
    except ValueError:
        return None
    return moment if moment.tzinfo else None


def empty_snapshot():
    return {'schemaVersion': SCHEMA_VERSION, 'leagueId': LEAGUE_ID, 'updatedAt': None, 'source': TEAM_LIST_URL, 'teams': []}


def valid_snapshot(value):
    """Whether a value is a snapshot exactly as this script writes one. The app checks the same things."""
    if not isinstance(value, dict) or set(value) != {'schemaVersion', 'leagueId', 'updatedAt', 'source', 'teams'}:
        return False
    teams = value['teams']
    if value['schemaVersion'] != SCHEMA_VERSION or value['leagueId'] != LEAGUE_ID or value['source'] != TEAM_LIST_URL \
            or not isinstance(teams, list) or len(teams) > MAX_TEAMS:
        return False
    if value['updatedAt'] is None:
        return teams == []
    if parse_time(value['updatedAt']) is None or not teams:
        return False
    team_ids, player_ids = set(), set()
    for team in teams:
        if not isinstance(team, dict) or set(team) != {'id', 'name', 'updatedAt', 'players'}:
            return False
        if type(team['id']) is not int or not 0 < team['id'] < 1_000_000 or team['id'] in team_ids:
            return False
        if not isinstance(team['name'], str) or clean_name(team['name']) != team['name'] or parse_time(team['updatedAt']) is None:
            return False
        players = team['players']
        if not isinstance(players, list) or not players or len(players) > MAX_TEAM_ROWS:
            return False
        team_ids.add(team['id'])
        for player in players:
            if not isinstance(player, dict) or set(player) != {'id', 'name', 'photo'}:
                return False
            identifier, name, photo = player['id'], player['name'], player['photo']
            if not isinstance(identifier, str) or not re.fullmatch(r'[1-9]\d{0,8}', identifier) or identifier in player_ids:
                return False
            if not isinstance(name, str) or clean_name(name) != name:
                return False
            match = PUBLISHED_PHOTO.fullmatch(photo) if isinstance(photo, str) else None
            if not match or match[2] != identifier or int(match[1]) != int(identifier) // 100:
                return False
            player_ids.add(identifier)
    return True


def is_fresh(snapshot, now, max_age_hours=MAX_AGE_HOURS):
    """Whether a snapshot holds players and was built less than `max_age_hours` ago."""
    if not valid_snapshot(snapshot) or not snapshot['teams']:
        return False
    age = (now - parse_time(snapshot['updatedAt'])).total_seconds()
    return 0 <= age < max_age_hours * 3600


def build(team_list_html, pages, previous, now):
    """(snapshot, notes). `pages` maps a team's id to its page's text, or to None when it was not fetched.

    `previous` is the snapshot to fall back on, or None. The notes say what was kept from it and why.
    """
    fallback = previous if valid_snapshot(previous) else empty_snapshot()
    stamp = now.isoformat(timespec='seconds')
    try:
        listed = parse_team_list(team_list_html or '')
    except ValueError as error:
        return fallback, [f'{error}; the previous list is kept for the whole league']
    kept = {team['id']: team for team in fallback['teams']}
    teams, seen, notes = [], set(), []
    for identifier, name in listed:
        try:
            html = pages.get(identifier)
            if html is None:
                raise ValueError('its page could not be fetched')
            players, skipped = parse_team_page(identifier, html)
            if skipped:
                notes.append(f'{name}: {skipped} row(s) left out (no usable name or photo)')
            updated = stamp
        except ValueError as error:
            if identifier not in kept:
                notes.append(f'{name}: {error}; the team is left out')
                continue
            players, updated = kept[identifier]['players'], kept[identifier]['updatedAt']
            notes.append(f'{name}: {error}; its list of {updated} is kept')
        # The league gives a player one id. Should it show the same id on two teams, the first team keeps it.
        fresh = [player for player in players if player['id'] not in seen]
        if len(fresh) != len(players):
            notes.append(f'{name}: {len(players) - len(fresh)} player(s) already listed on another team')
        if not fresh:
            continue
        seen.update(player['id'] for player in fresh)
        teams.append({'id': identifier, 'name': name, 'updatedAt': updated, 'players': fresh})
    if not teams:
        return fallback, notes + ['no team could be read; the previous list is kept for the whole league']
    snapshot = {'schemaVersion': SCHEMA_VERSION, 'leagueId': LEAGUE_ID, 'updatedAt': stamp, 'source': TEAM_LIST_URL, 'teams': teams}
    if not valid_snapshot(snapshot):
        return fallback, notes + ['the new list did not pass its own check; the previous list is kept for the whole league']
    return snapshot, notes


def read_text(path):
    """A fetched page's text, or None when the file is missing, empty, too large or not text."""
    try:
        raw = Path(path).read_bytes()
    except OSError:
        return None
    if not raw or len(raw) > MAX_PAGE_BYTES:
        return None
    try:
        return raw.decode('utf-8')
    except UnicodeDecodeError:
        return None


def read_snapshot(path):
    """The snapshot in a file, or None when there is none or it is not one."""
    text = read_text(path) if path else None
    if text is None:
        return None
    try:
        value = json.loads(text)
    except ValueError:
        return None
    return value if valid_snapshot(value) else None


def write_snapshot(snapshot, path):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps(snapshot, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf-8')
    temporary.replace(path)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--is-fresh', type=Path, metavar='PREVIOUS', help='exit 0 when this snapshot can be published again')
    parser.add_argument('--team-ids', type=Path, metavar='TEAMS', help='print the team ids of the league\'s team page')
    parser.add_argument('--teams-file', type=Path, help='the league\'s team page, fetched beforehand')
    parser.add_argument('--pages-dir', type=Path, help='the folder with team-<id>.html, one fetched page per team')
    parser.add_argument('--previous', type=Path, help='the snapshot to fall back on: what the site publishes now')
    parser.add_argument('--output', type=Path, help='where to write the snapshot')
    options = parser.parse_args(argv)
    now = datetime.now(timezone.utc)

    if options.is_fresh:
        return 0 if is_fresh(read_snapshot(options.is_fresh), now) else 1

    if options.team_ids:
        try:
            for identifier, _name in parse_team_list(read_text(options.team_ids) or ''):
                print(identifier)
        except ValueError as error:
            print(f'warning: {error}', file=sys.stderr)   # no ids: nothing is fetched, and the previous list is kept
        return 0

    if not (options.teams_file and options.pages_dir and options.output):
        parser.error('give --teams-file, --pages-dir and --output (or --is-fresh, or --team-ids)')
    team_list = read_text(options.teams_file)
    pages = {}
    try:
        for identifier, _name in parse_team_list(team_list or ''):
            pages[identifier] = read_text(options.pages_dir / f'team-{identifier}.html')
    except ValueError:
        pass   # build() reports it and keeps the previous list
    snapshot, notes = build(team_list, pages, read_snapshot(options.previous), now)
    write_snapshot(snapshot, options.output)
    for note in notes:
        print(f'warning: {note}')
    players = sum(len(team['players']) for team in snapshot['teams'])
    print(f"league: {len(snapshot['teams'])} teams, {players} players, as of {snapshot['updatedAt']}")
    return 0


if __name__ == '__main__':
    sys.exit(main())
