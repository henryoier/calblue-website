#!/usr/bin/env python3
"""Check this repository's SQL conventions without running a database.

    python3 scripts/check_sql.py

This is a lexer plus checks for unquoted, public-qualified DDL, not a SQL
parser. Nested comments, standard/E strings and tagged dollar bodies are
supported. Quoted identifiers are rejected instead of bypassing checks.
Types, dynamic SQL, function semantics and concurrency need a scratch
Supabase execution test. The SQL is a one-time installation, not replayable.
Generation drift is checked separately and without writes:
    python3 scripts/build_migrations.py --check
"""

from dataclasses import dataclass
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
MIG_DIR = ROOT / "supabase" / "migrations"
CORE = "0001_core.sql"
MONEY = "0002_money.sql"
POLICIES = "0003_rls.sql"
VERIFICATION = "0004_player_verification.sql"
PICKUP = "0005_pickup_games.sql"
SESSIONS = "0006_sessions.sql"
LEAGUE = "0007_league_link.sql"
PRESETS = "0008_session_presets.sql"
BIRTH = "0009_date_of_birth.sql"
DETAILS = "0010_player_details.sql"
OUTSIDE = "0011_outside_teams.sql"
OPPONENT = "0012_opponent_address.sql"
NAMES = "0013_names_outside.sql"
REPORT = "0014_report_outside.sql"
TEMPLATE = "0015_league_template.sql"
DELETED = "0016_delete_cancelled.sql"
ARCHIVED = "0017_archived_sessions.sql"
PHOTOGRAPHERS = "0018_photographers.sql"
GALLERY = "0019_gallery_albums.sql"
UPLOADS = "0020_gallery_uploads.sql"
REMOVAL = "0021_gallery_removal.sql"
IMPORTS = "0022_gallery_imports.sql"
TRIGGER = "0023_gallery_import_trigger.sql"
WAITING = "0024_team_waiting.sql"
SITE_BUILD = "0025_gallery_site_build.sql"
PRESET_EDIT = "0026_preset_edit.sql"
LEAVE = "0027_session_leave.sql"
LANDED_TARGETS = (CORE, MONEY, POLICIES, VERIFICATION, PICKUP, SESSIONS, LEAGUE, PRESETS, BIRTH, DETAILS, OUTSIDE, OPPONENT, NAMES,
                  REPORT, TEMPLATE, DELETED, ARCHIVED, PHOTOGRAPHERS, GALLERY, UPLOADS, REMOVAL, IMPORTS, TRIGGER, WAITING, SITE_BUILD,
                  PRESET_EDIT, LEAVE)
CORE_TABLES = {
    "profiles", "players", "venues", "clubs", "teams", "competitions",
    "games", "role_grants", "competition_registrations", "game_registrations",
}
MONEY_TABLES = {
    "fee_schedules", "billing_periods", "charges", "payments",
    "period_player_summaries", "period_account_summaries", "audit_log",
}
MONEY_MUTABLE_TABLES = {"fee_schedules", "billing_periods", "charges", "payments"}
MONEY_VIEWS = {"v_account_balance", "v_account_ledger", "v_public_roster"}
API_ROLES = {"public", "anon", "authenticated"}
AUTH_FUNCTIONS = {
    "app_roles()", "has_role(text)", "is_admin()",
    "has_grant_on_competition(uuid,text[])", "owns_player(uuid)",
    "can_register_player(uuid)", "manages_game(uuid)",
    "can_register_for_game(uuid,uuid)", "read_game_emergency_contacts(uuid)",
    "finalise_game_attendance(uuid)", "close_billing_period(uuid)",
    "read_public_roster()",
}
ANON_FUNCTIONS = {"read_public_roster()"}
GUARD_FUNCTIONS = {
    "profiles": "guard_role_change",
    "players": "guard_verification",
    "game_registrations": "guard_attendance",
}
PUBLIC_COLUMNS = {
    "clubs": {"id", "name", "short_name", "crest_url", "city", "is_us", "created_at", "updated_at"},
    "venues": {"id", "name", "address", "map_url", "surface", "timezone", "created_at", "updated_at"},
}
ANON_GAME_COLUMNS = {
    "id", "competition_id", "team_id", "game_type", "title", "opponent", "home_away",
    "home_team_id", "away_team_id", "stage_label", "round_number", "venue_id", "field_label",
    "timezone", "gather_time", "start_time", "end_time", "game_date", "capacity", "min_players",
    "waitlist_enabled", "registration_opens_at", "registration_closes_at", "kit_color",
    "fee_override", "no_show_fee_override", "status", "cancellation_reason",
    "attendance_locked_at", "created_at", "updated_at",
}
CHARGE_INSERT_COLUMNS = {
    "id", "player_id", "account_id", "game_id", "competition_id", "billing_period_id",
    "kind", "description", "amount", "charge_date", "source",
}
ROSTER_COLUMNS = ("id", "display_name", "preferred_number", "default_positions", "photo_url")
# 0006: helpers nobody may call, two reads and the two sign-up-by-name calls anyone may make, and
# the calls a signed-in account may make. Each function authorizes its caller itself; the lists
# only bound who may reach it.
SESSION_HELPERS = {
    "session_game(uuid)", "session_summary(uuid)", "session_my_sign_ups(uuid,text)",
    "session_my_players(text)", "session_sign_up_result(uuid)",
    "session_attendance_counts(uuid)", "session_charge_lines(uuid)",
    "session_teams_json(uuid)", "session_fill_teams(uuid)", "session_sync_limits(uuid)", "session_team_details(jsonb)",
    "session_device_hash(text)", "session_sign_up_open(uuid)", "session_seat(uuid,uuid,uuid)",
    "session_unseat(uuid,uuid)", "guard_session_team()",
}
# The one function 0006 creates that runs as its caller: a row guard, like the released ones.
SESSION_INVOKER = {"guard_session_team()"}
SESSION_PUBLIC_READS = {"list_sessions(integer,text)", "session_detail(uuid,text)"}
SESSION_PUBLIC_WRITES = {"sign_up_by_name(uuid,text,uuid,text,uuid)", "cancel_sign_up_by_name(uuid,text,uuid)"}
SESSION_SIGNED_IN_CALLS = {
    "sign_up_for_session(uuid,uuid,uuid)", "cancel_session_sign_up(uuid,uuid)",
    "mark_session_attendance(uuid,uuid[],text)", "add_session_player(uuid,uuid,uuid,boolean)",
    "move_session_player(uuid,uuid,uuid)",
    "list_sessions_to_finish()", "preview_session_charges(uuid)",
    "finalise_session(uuid,integer,numeric)", "attendance_report(date,date)",
    "list_managed_sessions(integer)",
}
# The only statements 0006 may run besides functions, privileges on them and one policy: two
# tables that no client can reach, their indexes, one column, and two triggers. Each exactly once.
SESSION_DDL = (
    r"create table public\.session_teams \(.*\)",
    r"create table public\.session_guests \(.*\)",
    r"create index session_teams_by_game on public\.session_teams\(game_id, slot\)",
    r"create index session_guests_by_device on public\.session_guests\(device_hash\)",
    r"create index session_guests_recent on public\.session_guests\(created_at\)",
    r"create index greg_by_session_team on public\.game_registrations\(session_team_id\) "
    r"where session_team_id is not null",
    r"create trigger session_teams_touch before update on public\.session_teams "
    r"for each row execute function public\.touch_updated_at\(\)",
    r"create trigger greg_team_guard before insert or update on public\.game_registrations "
    r"for each row execute function public\.guard_session_team\(\)",
    r"alter table public\.session_teams enable row level security",
    r"alter table public\.session_guests enable row level security",
    r"revoke all on table public\.session_teams from public, anon, authenticated",
    r"revoke all on table public\.session_guests from public, anon, authenticated",
    r"alter table public\.game_registrations add column session_team_id uuid, "
    r"add constraint greg_session_team_fk foreign key \(game_id, session_team_id\) "
    r"references public\.session_teams\(game_id, id\) on delete set null \(session_team_id\)",
)
# The 0005 functions whose bodies 0006 replaces. Their privileges stay as 0005 left them.
SESSION_REPLACED = {
    "guard_pickup_game_write()": "invoker",
    "validate_pickup_game_details(jsonb)": "definer",
    "save_pickup_game(uuid,timestamptz,jsonb)": "definer",
    "transition_pickup_game(uuid,timestamptz,text,text)": "definer",
}
DOLLAR = re.compile(r"\$(?:[A-Za-z_][A-Za-z_0-9]*)?\$")


@dataclass
class Scan:
    clean: str
    comments_removed: str
    bodies: list
    problems: list


def line_of(text, index):
    return text.count("\n", 0, index) + 1


def scan_sql(sql):
    """Mask noise without changing character offsets or newline positions."""
    clean, comments_removed = list(sql), list(sql)
    problems, bodies = [], []
    i, n = 0, len(sql)

    def blank(target, start, end):
        for pos in range(start, end):
            if target[pos] != "\n":
                target[pos] = " "

    while i < n:
        start, comment = i, False
        if sql.startswith("--", i):
            end = sql.find("\n", i)
            i, comment = (n if end == -1 else end), True
        elif sql.startswith("/*", i):
            i, depth = i + 2, 1
            while i < n and depth:
                if sql.startswith("/*", i):
                    depth, i = depth + 1, i + 2
                elif sql.startswith("*/", i):
                    depth, i = depth - 1, i + 2
                else:
                    i += 1
            if depth:
                problems.append((start, "unterminated block comment"))
            comment = True
        elif sql[i] in "'\"":
            quote = sql[i]
            escaped = (quote == "'" and i > 0 and sql[i - 1] in "eE"
                       and (i < 2 or not (sql[i - 2].isalnum() or sql[i - 2] == "_")))
            i, closed = i + 1, False
            while i < n:
                if escaped and sql[i] == "\\":
                    i = min(i + 2, n)
                elif sql[i] == quote:
                    i += 1
                    if i < n and sql[i] == quote:
                        i += 1
                    else:
                        closed = True
                        break
                else:
                    i += 1
            if not closed:
                problems.append((start, "unterminated quoted string or identifier"))
            if quote == '"':
                problems.append((start, "quoted identifiers are outside this checker's supported DDL"))
        elif (sql[i] == "$" and (i == 0 or not (sql[i - 1].isalnum() or sql[i - 1] in "_$"))
              and (match := DOLLAR.match(sql, i))):
            delimiter = match.group()
            end = sql.find(delimiter, match.end())
            if end == -1:
                problems.append((start, f"unterminated dollar body {delimiter}"))
                i = n
            else:
                i = end + len(delimiter)
                bodies.append((start, i, sql[match.end():end]))
        else:
            i += 1
            continue
        blank(clean, start, i)
        if comment:
            blank(comments_removed, start, i)
    return Scan("".join(clean), "".join(comments_removed), bodies, problems)


def strip_noise(sql):
    return scan_sql(sql).clean


def check_parens(name, clean, problems):
    depth = 0
    for pos, char in enumerate(clean):
        depth += (char == "(") - (char == ")")
        if depth < 0:
            problems.append(f"{name}:{line_of(clean, pos)}: unbalanced closing parenthesis")
            return
    if depth:
        problems.append(f"{name}: {depth} unclosed parenthesis/es")


def statements(scan):
    start = 0
    for match in re.finditer(";", scan.clean):
        if scan.clean[start:match.start()].strip():
            yield start, match.start(), scan.clean[start:match.start()]
        start = match.end()
    if scan.clean[start:].strip():
        yield start, len(scan.clean), scan.clean[start:]


def matches(pattern, text):
    return re.search(pattern, text, re.I | re.S)


def split_columns(body):
    """Split an outer table list, ignoring nested parentheses."""
    depth, start, result = 0, 0, []
    for pos, char in enumerate(body):
        depth += (char == "(") - (char == ")")
        if char == "," and depth == 0:
            result.append(body[start:pos].strip())
            start = pos + 1
    result.append(body[start:].strip())
    return result


def function_signature(name, args, declaration=False):
    # The checked migrations use no arguments or simple named scalar arguments.
    # This does not attempt to parse every PostgreSQL argument mode/default/type.
    types = []
    for arg in args.split(","):
        if declaration:
            arg = re.split(r"\bdefault\b|=", arg, maxsplit=1, flags=re.I)[0]
        words = arg.lower().split()
        if words:
            types.append(words[-1] if declaration else " ".join(words))
    return name.lower() + "(" + ",".join(types) + ")"


FUNCTION = r"^\s*create\s+(?:or\s+replace\s+)?function\s+public\.(\w+)\s*\(([^()]*)\)"
RLS = r"^\s*alter\s+table\s+public\.(\w+)\s+(enable|disable)\s+row\s+level\s+security\s*$"
POLICY = r"^\s*create\s+policy\s+(\w+)\s+on\s+public\.(\w+)\b(.*)$"


def parse_grant(statement, revoke=False):
    """Parse the small explicit GRANT subset used by the policy migration.

    Unsupported forms (ALL objects, grant options, implicit schemas or roles)
    return None and are rejected. This intentionally is not a PostgreSQL parser.
    """
    action, connector = ("revoke", "from") if revoke else ("grant", "to")
    grant = matches(rf"^\s*{action}\s+(.+?)\s+on\s+(?:(table|function|sequence|schema)\s+)?(.+?)\s+{connector}\s+(.+?)\s*$", statement)
    if not grant:
        return None
    roles = [value.strip().lower() for value in grant[4].split(",")]
    if not roles or any(not re.fullmatch(r"[a-z_][a-z_0-9]*", role) for role in roles):
        return None
    privileges = []
    for value in split_columns(grant[1]):
        privilege = matches(r"^(select|insert|update|delete|usage|execute|all(?:\s+privileges)?)\s*(?:\(([^()]*)\))?\s*$", value)
        if not privilege:
            return None
        if privilege[1].lower().startswith("all") and not revoke:
            return None
        columns = tuple(column.strip().lower() for column in (privilege[2] or "").split(",") if column.strip())
        if any(not re.fullmatch(r"[a-z_][a-z_0-9]*", column) for column in columns):
            return None
        privileges.append(("all" if privilege[1].lower().startswith("all") else privilege[1].lower(), columns))
    kind = (grant[2] or "table").lower()
    targets = []
    for value in split_columns(grant[3]):
        if kind == "function":
            target = matches(r"^public\.(\w+)\s*\(([^()]*)\)\s*$", value)
            if not target:
                return None
            targets.append(function_signature(target[1], target[2]))
        elif kind == "schema":
            if value.strip().lower() != "public":
                return None
            targets.append("public")
        else:
            target = matches(r"^public\.(\w+)\s*$", value)
            if not target:
                return None
            targets.append(target[1].lower())
    return kind, roles, targets, privileges


def policy_queries_profiles(statement):
    """Ignore the policy's target while rejecting direct profile lookups."""
    policy = matches(POLICY, statement)
    body = policy[3] if policy else statement
    return bool(matches(r"\bpublic\.profiles\b|\b(?:from|join)\s+profiles\b|,\s*profiles\b", body))


def required_policy_acl():
    """Reviewed client surface; rows still require the applicable RLS policy.

    Entries are (role, kind, object, privilege, column); empty column means a
    whole-object grant. Extending this matrix is a deliberate security change.
    """
    acl = set()

    def add(role, kind, targets, privileges, columns=("",)):
        acl.update((role, kind, target, privilege, column)
                   for target in targets for privilege in privileges for column in columns)

    add("authenticated", "function", AUTH_FUNCTIONS, ("execute",))
    add("anon", "function", ANON_FUNCTIONS, ("execute",))
    for role in ("anon", "authenticated"):
        add(role, "schema", ("public",), ("usage",))
    add("authenticated", "table", (CORE_TABLES | MONEY_TABLES | MONEY_VIEWS) - PUBLIC_COLUMNS.keys(), ("select",))
    add("anon", "table", {"competitions", "teams", "fee_schedules", "v_public_roster"}, ("select",))
    add("anon", "table", ("games",), ("select",), ANON_GAME_COLUMNS)
    for table, columns in PUBLIC_COLUMNS.items():
        for role in ("anon", "authenticated"):
            add(role, "table", (table,), ("select",), columns)
    add("authenticated", "table", {
        "players", "competitions", "games", "competition_registrations", "game_registrations",
        "clubs", "venues", "teams", "fee_schedules", "billing_periods",
    }, ("insert", "update"))
    add("authenticated", "table", ("profiles",), ("update",), ("display_name", "phone", "locale", "roles"))
    add("authenticated", "table", ("payments",), ("insert",))
    add("authenticated", "table", ("charges",), ("insert",), CHARGE_INSERT_COLUMNS)
    add("authenticated", "table", ("charges",), ("update",), ("voided_at", "void_reason"))
    add("authenticated", "table", ("role_grants",), ("insert", "delete"))
    return acl


def check_policy_acl(scan, problems):
    required = required_policy_acl()
    allowed = required
    granted = set()
    for _, _, statement in statements(scan):
        if matches(r"^\s*alter\s+default\s+privileges\b", statement):
            problems.append(f"{POLICIES}: default privilege changes are outside the explicit client allowlist")
            continue
        is_grant = bool(matches(r"^\s*grant\b", statement))
        is_revoke = bool(matches(r"^\s*revoke\b", statement))
        if not is_grant and not is_revoke:
            continue
        parsed = parse_grant(statement, revoke=is_revoke)
        if parsed is None:
            problems.append(f"{POLICIES}: unsupported or broad {'GRANT' if is_grant else 'REVOKE'}; use explicit reviewed objects, privileges and roles")
            continue
        kind, roles, targets, privileges = parsed
        for role in roles:
            for target in targets:
                for privilege, columns in privileges:
                    if is_revoke:
                        granted.difference_update({entry for entry in granted
                            if entry[:3] == (role, kind, target)
                            and (privilege == "all" or entry[3] == privilege)
                            and (not columns or entry[4] in columns)})
                        continue
                    for column in columns or ("",):
                        entry = (role, kind, target, privilege, column)
                        if entry not in allowed:
                            suffix = f"({column})" if column else ""
                            problems.append(f"{POLICIES}: unapproved client grant: {role} {privilege.upper()}{suffix} on {kind} public.{target}")
                        granted.add(entry)
    for role, kind, target, privilege, column in sorted(required - granted):
        suffix = f"({column})" if column else ""
        problems.append(f"{POLICIES}: missing explicit client grant: {role} {privilege.upper()}{suffix} on {kind} public.{target}")


def installation_checks(name, scan, tables, required_tables, mutable_tables, problems):
    """Check one installation's transaction, table access and helper boundaries."""
    stage = "core" if name == CORE else "money" if name == MONEY else "RLS"
    parts = list(statements(scan))
    if not parts or parts[0][2].strip().lower() not in {"begin", "begin transaction"}:
        problems.append(f"{name}: {stage} installation must start with BEGIN")
    if not parts or parts[-1][2].strip().lower() != "commit":
        problems.append(f"{name}: {stage} installation must end with COMMIT")
    for _, _, statement in parts[1:-1]:
        if matches(r"^\s*(?:begin|start\s+transaction|commit|end|rollback)\b", statement):
            problems.append(f"{name}: transaction boundaries cannot appear inside the installation")
    for table in sorted(required_tables - tables.keys()):
        problems.append(f"{name}: required {stage} table public.{table} is missing")

    touched, rls = set(), set()
    table_revokes, function_revokes, sequence_revokes, functions = {}, {}, {}, {}
    for start, end, statement in parts:
        touch = matches(
            r"^\s*create\s+trigger\s+\w+\s+before\s+update\s+on\s+public\.(\w+)\s+"
            r"for\s+each\s+row\s+execute\s+function\s+public\.touch_updated_at\s*\(\s*\)\s*$",
            statement,
        )
        if touch:
            touched.add(touch[1].lower())
        security = matches(RLS, statement)
        if security:
            if security[2].lower() == "enable":
                rls.add(security[1].lower())
            else:
                rls.discard(security[1].lower())
        revoke = matches(r"^\s*revoke\s+(all(?:\s+privileges)?|execute)\s+on\s+(table|function|sequence)\s+(.+?)\s+from\s+(.+?)\s*$", statement)
        if revoke:
            roles = {role.strip().lower() for role in revoke[4].split(",")}
            if revoke[2].lower() == "table" and revoke[1].lower().startswith("all"):
                for table in re.findall(r"public\.(\w+)", revoke[3], re.I):
                    table_revokes.setdefault(table.lower(), set()).update(roles)
            elif revoke[2].lower() == "sequence" and revoke[1].lower().startswith("all"):
                for sequence in re.findall(r"public\.(\w+)", revoke[3], re.I):
                    sequence_revokes.setdefault(sequence.lower(), set()).update(roles)
            elif revoke[2].lower() == "function":
                for function_name, args in re.findall(r"public\.(\w+)\s*\(([^()]*)\)", revoke[3], re.I):
                    key = function_signature(function_name, args)
                    function_revokes.setdefault(key, set()).update(roles)
        if name != POLICIES and matches(r"^\s*grant\b.+\bto\s+.*\b(public|anon|authenticated)\b", statement):
            problems.append(f"{name}: API role grants belong in the later policy migration")
        if name != POLICIES and matches(r"^\s*create\s+policy\b", statement):
            problems.append(f"{name}: access policies belong in the later policy migration")
        function = matches(FUNCTION, statement)
        if function:
            key = function_signature(function[1], function[2], declaration=True)
            bodies = [body for body in scan.bodies if start <= body[0] < end]
            header_end = bodies[0][0] if bodies else end
            header = scan.clean[start:header_end]
            paths = list(re.finditer(r"\bset\s+search_path\s*(?:=|to)", header, re.I))
            fixed_path = False
            if len(paths) == 1:
                suffix = scan.comments_removed[start + paths[0].end():header_end]
                allowed_path = r"(?:''|pg_catalog)" if name == CORE else "''"
                fixed_path = bool(matches(rf"^\s*{allowed_path}\s*(?=as\b|language\b|security\b|stable\b|volatile\b|immutable\b|$)", suffix))
            if not fixed_path:
                description = "fixed empty or pg_catalog" if name == CORE else "fixed empty"
                problems.append(f"{name}: public.{key} needs a {description} search_path")
            if not bodies:
                problems.append(f"{name}: public.{key} needs a dollar-quoted function body for inspection")
            body = scan_sql(bodies[0][2]) if bodies else scan_sql("")
            for pos, issue in body.problems:
                problems.append(f"{name}: public.{key} body line {line_of(bodies[0][2], pos)}: {issue}")
            functions[function[1].lower()] = (statement, body)
        elif matches(r"^\s*create\s+(?:or\s+replace\s+)?function\b", statement):
            problems.append(f"{name}: function declaration is outside this checker's supported public-qualified DDL")

    for table, definition in sorted(tables.items()):
        if table not in rls:
            problems.append(f"{name}: public.{table} must enable RLS in the {stage} migration")
        missing_roles = API_ROLES - table_revokes.get(table, set())
        if missing_roles:
            problems.append(f"{name}: public.{table} must revoke ALL table privileges from {', '.join(sorted(missing_roles))}")
        columns = split_columns(definition)
        for column in (("created_at", "updated_at") if table in mutable_tables else ("created_at",)):
            if not any(matches(rf"^{column}\s+timestamptz\s+not\s+null\s+default\s+(?:pg_catalog\.)?now\s*\(\s*\)", value) for value in columns):
                problems.append(f"{name}: public.{table}.{column} needs timestamptz NOT NULL DEFAULT now()")
        if table in mutable_tables and table not in touched:
            problems.append(f"{name}: public.{table} needs a row BEFORE UPDATE touch_updated_at trigger")

    for _, _, statement in parts:
        function = matches(FUNCTION, statement)
        if function:
            key = function_signature(function[1], function[2], declaration=True)
            missing_roles = API_ROLES - function_revokes.get(key, set())
            if missing_roles:
                problems.append(f"{name}: public.{key} must revoke EXECUTE from {', '.join(sorted(missing_roles))}")
    return functions, table_revokes, sequence_revokes


def core_checks(scan, tables, problems):
    """Core must be safe independently of the later policy migration."""
    parts = list(statements(scan))
    functions, _, _ = installation_checks(CORE, scan, tables, CORE_TABLES, CORE_TABLES, problems)

    profiles = split_columns(tables.get("profiles", ""))
    if not any(matches(r"^roles\s+text\s*\[\s*\]\s+not\s+null\b", column) for column in profiles):
        problems.append(f"{CORE}: profiles.roles must be a real non-null text[] column")
    players = split_columns(tables.get("players", ""))
    if not any(matches(r"^payer_account_id\s+uuid\s+generated\s+always\s+as\s*\(\s*coalesce\s*\(\s*account_id\s*,\s*guardian_account_id\s*\)\s*\)\s+stored\s*$", column) for column in players):
        problems.append(f"{CORE}: players.payer_account_id must store coalesce(account_id, guardian_account_id)")
    if not any(matches(r"^\s*create\s+unique\s+index\s+players_one_per_account\s+on\s+public\.players\s*\(\s*account_id\s*\)\s*(?:where\s+account_id\s+is\s+not\s+null\s*)?$", statement) for _, _, statement in parts):
        problems.append(f"{CORE}: players_one_per_account must be a unique index on players(account_id)")
    registrations = split_columns(tables.get("game_registrations", ""))
    if not any(matches(r"^(?:constraint\s+\w+\s+)?unique\s*\(\s*game_id\s*,\s*player_id\s*\)\s*$", column) for column in registrations):
        problems.append(f"{CORE}: game_registrations needs UNIQUE (game_id, player_id)")
    for name in ("enforce_game_capacity", "promote_from_waitlist"):
        body = functions.get(name, ("", scan_sql("")))[1]
        if not matches(r"\b(?:pg_catalog\.)?pg_advisory_xact_lock\s*\(", body.clean):
            problems.append(f"{CORE}: {name} must execute a per-game advisory lock")
    for name in ("handle_new_user", "sync_role_claim", "enforce_game_capacity", "promote_from_waitlist", "on_slot_freed"):
        declaration = functions.get(name, ("", None))[0]
        if not matches(r"\bsecurity\s+definer\b", declaration):
            problems.append(f"{CORE}: {name} must be SECURITY DEFINER for its trusted trigger work")


def money_checks(scan, tables, problems):
    """Check money's installation boundaries, not runtime billing semantics."""
    _, table_revokes, sequence_revokes = installation_checks(
        MONEY, scan, tables, MONEY_TABLES, MONEY_MUTABLE_TABLES, problems,
    )
    parts = list(statements(scan))
    views = {}
    for _, _, statement in parts:
        view = matches(r"^\s*create\s+(?:or\s+replace\s+)?view\s+public\.(\w+)\s*(?:with\s*\(([^()]*)\)\s*)?as\b", statement)
        if view:
            # A definer view could bypass the underlying tables' later RLS rules.
            options = split_columns(view[2] or "")
            views[view[1].lower()] = any(
                matches(r"^security_invoker\s*=\s*true\s*$", option) for option in options
            )
        elif matches(r"^\s*create\s+(?:or\s+replace\s+)?view\b", statement):
            problems.append(f"{MONEY}: view declaration is outside this checker's supported public-qualified DDL")
        altered_view = matches(r"^\s*alter\s+view\s+public\.(\w+)\s+(set|reset)\s*\(([^()]*)\)\s*$", statement)
        if altered_view and matches(r"\bsecurity_invoker\b", altered_view[3]):
            views[altered_view[1].lower()] = (
                altered_view[2].lower() == "set"
                and any(matches(r"^security_invoker\s*=\s*true\s*$", option)
                        for option in split_columns(altered_view[3]))
            )
    for view in sorted(MONEY_VIEWS - views.keys()):
        problems.append(f"{MONEY}: required view public.{view} is missing")
    for view, invoker in sorted(views.items()):
        if not invoker:
            problems.append(f"{MONEY}: public.{view} needs security_invoker = true")
        missing_roles = API_ROLES - table_revokes.get(view, set())
        if missing_roles:
            problems.append(f"{MONEY}: public.{view} must revoke ALL view privileges from {', '.join(sorted(missing_roles))}")
    missing_roles = API_ROLES - sequence_revokes.get("audit_log_id_seq", set())
    if missing_roles:
        problems.append(f"{MONEY}: public.audit_log_id_seq must revoke ALL sequence privileges from {', '.join(sorted(missing_roles))}")

    # Inspect full top-level statements with comments removed, retaining the SQL
    # literals that define the partial index and inclusive date range. Names in
    # comments, string expressions, or function bodies cannot satisfy these checks.
    raw_parts = [scan.comments_removed[start:end] for start, end, _ in parts]
    if not any(matches(
        r"^\s*create\s+unique\s+index\s+charges_auto_once\s+on\s+public\.charges\s*"
        r"\(\s*game_id\s*,\s*player_id\s*,\s*kind\s*\)\s+where\s+"
        r"source\s*=\s*(?-i:'auto')\s+and\s+voided_at\s+is\s+null\s+and\s+game_id\s+is\s+not\s+null\s*$",
        statement,
    ) for statement in raw_parts):
        problems.append(f"{MONEY}: missing charges_auto_once unique index on (game_id, player_id, kind) for active automatic game charges")
    if not any(matches(
        r"^\s*alter\s+table\s+public\.billing_periods\s+add\s+constraint\s+billing_periods_no_overlap\s+"
        r"exclude\s+using\s+gist\s*\(\s*(?:pg_catalog\.)?daterange\s*\(\s*start_date\s*,\s*end_date\s*,\s*'\[\]'\s*\)\s+with\s+&&\s*\)\s*$",
        statement,
    ) for statement in raw_parts):
        problems.append(f"{MONEY}: missing billing_periods_no_overlap exclusion constraint on the inclusive date range")
    if not any(matches(
        r"^\s*create\s+trigger\s+charges_immutable\s+before\s+(?:update\s+or\s+delete|delete\s+or\s+update)\s+"
        r"on\s+public\.charges\s+for\s+each\s+row\s+execute\s+function\s+public\.charges_are_immutable\s*\(\s*\)\s*$",
        statement,
    ) for _, _, statement in parts):
        problems.append(f"{MONEY}: missing row BEFORE UPDATE OR DELETE charge immutability trigger")


def policy_checks(scan, enabled_rls, problems):
    """Check policy installation shape; SQL role-matrix tests remain required."""
    functions, _, _ = installation_checks(POLICIES, scan, {}, set(), set(), problems)
    check_policy_acl(scan, problems)
    parts = list(statements(scan))
    declared = {function_signature(function[1], function[2], declaration=True)
                for _, _, statement in parts if (function := matches(FUNCTION, statement))}
    for helper in sorted(AUTH_FUNCTIONS - declared):
        problems.append(f"{POLICIES}: required client helper public.{helper} is missing")
    for helper, (_, body) in functions.items():
        for relation in re.finditer(r"\b(?:from|join)\s+(?:(\w+)\.)?pg_class\b", body.clean, re.I):
            if (relation[1] or "").lower() != "pg_catalog":
                problems.append(f"{POLICIES}: public.{helper}() must qualify pg_class as pg_catalog.pg_class; empty search_path still searches temporary relations")
    policies, triggers = {}, {}
    for _, _, statement in parts:
        altered_function = matches(r"^\s*alter\s+function\s+public\.(\w+)\s*\(([^()]*)\)\s+(.+)$", statement)
        if altered_function:
            signature = function_signature(altered_function[1], altered_function[2])
            rename = matches(r"^rename\s+to\s+(\w+)\s*$", altered_function[3])
            allowed_renames = {
                "finalise_game_attendance(uuid)": "finalise_game_attendance_internal",
                "close_billing_period(uuid)": "close_billing_period_internal",
            }
            if not rename or allowed_renames.get(signature) != rename[1].lower():
                problems.append(f"{POLICIES}: function alterations must not bypass checked search paths/privileges; only the two private billing renames are allowed")
        elif matches(r"^\s*alter\s+function\b", statement):
            problems.append(f"{POLICIES}: function alterations must not bypass checked search paths/privileges; public-qualified DDL is required")
        if matches(r"^\s*alter\s+policy\b", statement):
            problems.append(f"{POLICIES}: ALTER POLICY is outside the checked create-policy contract")
        if matches(r"^\s*(?:alter|drop)\s+view\b", statement):
            problems.append(f"{POLICIES}: view alterations/drops are outside the checked safe projection contract")
        changed_view = matches(r"^\s*create\s+(?:or\s+replace\s+)?view\s+public\.(\w+)\b", statement)
        if changed_view and changed_view[1].lower() != "v_public_roster":
            problems.append(f"{POLICIES}: only the public roster view may be replaced in this policy migration")
        elif not changed_view and matches(r"^\s*create\s+(?:or\s+replace\s+)?view\b", statement):
            problems.append(f"{POLICIES}: view declaration is outside this checker's supported public-qualified DDL")
        policy = matches(POLICY, statement)
        if policy:
            policy_name, table = policy[1].lower(), policy[2].lower()
            policies.setdefault(table, set()).add(policy_name)
            header = matches(r"^\s*(?:as\s+(?:permissive|restrictive)\s+)?for\s+(?:all|select|insert|update|delete)\s+to\s+(.+?)\s+(?=using\b|with\s+check\b)", policy[3])
            roles = {role.strip().lower() for role in header[1].split(",")} if header else set()
            if not roles or roles - {"anon", "authenticated"}:
                problems.append(f"{POLICIES}: policy {policy_name} must explicitly target anon/authenticated and supply a predicate")
        elif matches(r"^\s*create\s+policy\b", statement):
            problems.append(f"{POLICIES}: policy declaration is outside this checker's supported public-qualified DDL")
        dropped_policy = matches(r"^\s*drop\s+policy\s+(?:if\s+exists\s+)?(\w+)\s+on\s+public\.(\w+)\b", statement)
        if dropped_policy:
            policies.get(dropped_policy[2].lower(), set()).discard(dropped_policy[1].lower())
        trigger = matches(r"^\s*create\s+trigger\s+(\w+)\s+before\s+((?:insert|update)(?:\s+or\s+(?:insert|update))*)\s+on\s+public\.(\w+)\s+for\s+each\s+row\s+execute\s+function\s+public\.(\w+)\s*\(\s*\)\s*$", statement)
        if trigger:
            triggers[(trigger[3].lower(), trigger[1].lower())] = (
                trigger[4].lower(), set(re.split(r"\s+or\s+", trigger[2].lower())),
            )
        dropped_trigger = matches(r"^\s*drop\s+trigger\s+(?:if\s+exists\s+)?(\w+)\s+on\s+public\.(\w+)\b", statement)
        if dropped_trigger:
            triggers.pop((dropped_trigger[2].lower(), dropped_trigger[1].lower()), None)

    for table in sorted(CORE_TABLES | MONEY_TABLES):
        if table not in enabled_rls:
            problems.append(f"{POLICIES}: public.{table} must keep RLS enabled")
        if not policies.get(table):
            problems.append(f"{POLICIES}: public.{table} needs at least one real policy")
    for table, function in GUARD_FUNCTIONS.items():
        events = set().union(*(events for (target, _), (helper, events) in triggers.items()
                              if target == table and helper == function))
        if events != {"insert", "update"}:
            problems.append(f"{POLICIES}: public.{table} needs row BEFORE INSERT and UPDATE protection using {function}()")
        if function not in functions:
            problems.append(f"{POLICIES}: required guard public.{function}() is missing")
        elif matches(r"\bsecurity\s+definer\b", functions[function][0]):
            problems.append(f"{POLICIES}: public.{function}() must keep SECURITY INVOKER caller context")

    # The public roster intentionally has no base-table SELECT grant. Its only
    # definer projection is a small, fixed result, not an arbitrary player row.
    declaration, body = functions.get("read_public_roster", ("", scan_sql("")))
    returns = matches(r"\breturns\s+table\s*\(([^()]*)\)", declaration)
    columns = tuple(column.split()[0].lower() for column in split_columns(returns[1])) if returns else ()
    if columns != ROSTER_COLUMNS or not matches(r"\bsecurity\s+definer\b", declaration):
        problems.append(f"{POLICIES}: read_public_roster() must be a SECURITY DEFINER projection of the five safe roster columns")
    row_query = matches(r"^\s*select\s+(.+?)\s+from\s+public\.players\s+(?:as\s+)?(\w+)\s+where\s+(.+?)(?:\s+order\s+by\s+[\w\s,.]+)?\s*;?\s*$", body.comments_removed)
    safe_query = False
    if row_query:
        alias = row_query[2].lower()
        selected = tuple(re.sub(r"\s+", "", column).lower() for column in split_columns(row_query[1]))
        conditions = {re.sub(r"\s+", "", condition) for condition in re.split(r"\band\b", row_query[3], flags=re.I)}
        expected_filter = {alias + ".is_public", alias + ".verification_status='verified'"}
        safe_query = selected == tuple(alias + "." + column for column in ROSTER_COLUMNS) and conditions == expected_filter
    if not safe_query:
        problems.append(f"{POLICIES}: read_public_roster() must select only the five safe columns of opt-in verified players")
    view_pattern = (
        r"^\s*create\s+(?:or\s+replace\s+)?view\s+public\.v_public_roster\s+"
        r"with\s*\(\s*security_invoker\s*=\s*true\s*\)\s+as\s+select\s+"
        + r"\s*,\s*".join(ROSTER_COLUMNS)
        + r"\s+from\s+public\.read_public_roster\s*\(\s*\)\s*$"
    )
    if not any(matches(view_pattern, statement) for _, _, statement in parts):
        problems.append(f"{POLICIES}: v_public_roster must be an invoker view over only read_public_roster()'s five safe columns")
    for _, _, statement in parts:
        if matches(r"^\s*create\s+(?:or\s+replace\s+)?view\s+public\.v_public_roster\b", statement) and not matches(view_pattern, statement):
            problems.append(f"{POLICIES}: every v_public_roster replacement must preserve the checked safe invoker projection")


def verification_checks(scan, problems):
    """Bounded issue32 shape/security checks, not a proof of function semantics."""
    parts = list(statements(scan))
    plain = [statement.strip().lower() for _, _, statement in parts]
    if not plain or plain[0] != "begin" or plain[-1] != "commit":
        problems.append(f"{VERIFICATION}: verification installation needs one BEGIN/COMMIT transaction")
    if any(matches(r"^(begin|commit|rollback|start\s+transaction)\b", text) for text in plain[1:-1]):
        problems.append(f"{VERIFICATION}: transaction boundaries cannot appear inside installation")
    expected = {
        "guard_player_verification_decision()": "invoker",
        "list_player_verifications(text,integer)": "invoker",
        "decide_player_verifications(uuid[],timestamptz[],text,text)": "definer",
    }
    public_rpc = set(expected) - {"guard_player_verification_decision()"}
    projection = ("id", "display_name", "legal_name", "verification_status", "verification_note",
                  "created_at", "updated_at", "decided_by", "decided_at")
    functions, revoked, granted = {}, {}, set()
    for start, end, statement in parts:
        function = matches(FUNCTION, statement)
        if function:
            signature = function_signature(function[1], function[2], declaration=True)
            bodies = [(pos, body) for pos, _, body in scan.bodies if start <= pos < end]
            if len(bodies) != 1 or signature not in expected:
                problems.append(f"{VERIFICATION}: only the three checked verification functions are allowed")
                continue
            position, source = bodies[0]
            declaration = scan.comments_removed[start:position]
            body = scan_sql(source)
            functions[signature] = body
            if not matches(r"\bsecurity\s+" + expected[signature] + r"\b", declaration):
                problems.append(f"{VERIFICATION}: {signature} must keep SECURITY {expected[signature].upper()}")
            if not matches(r"\bset\s+search_path\s*=\s*''", declaration):
                problems.append(f"{VERIFICATION}: {signature} needs fixed empty search_path")
            if signature in public_rpc:
                returned = matches(r"\breturns\s+table\s*\(([^()]*)\)", declaration)
                names = tuple(column.split()[0].lower() for column in split_columns(returned[1])) if returned else ()
                if names != projection:
                    problems.append(f"{VERIFICATION}: {signature} must return only the nine safe verification columns")
                if not matches(r"\bif\s+(?:auth\.uid\(\)|actor)\s+is\s+null\s+or\s+public\.is_admin\(\)\s+is\s+not\s+true\s+then", body.clean):
                    problems.append(f"{VERIFICATION}: {signature} needs explicit fail-closed JWT admin authorization")
                if matches(r"\bcurrent_user\b", body.clean):
                    problems.append(f"{VERIFICATION}: public RPCs must not authorize their SECURITY DEFINER owner")
            continue
        if matches(r"^\s*(grant|revoke)\b", statement):
            is_revoke = bool(matches(r"^\s*revoke\b", statement))
            parsed = parse_grant(statement, revoke=is_revoke)
            if not parsed:
                problems.append(f"{VERIFICATION}: unsupported privilege change")
                continue
            kind, roles, targets, privileges = parsed
            allowed = (kind == "function" and set(targets) <= set(expected)
                       and set(roles) <= API_ROLES and privileges == [("all", ())]) if is_revoke else (
                kind == "function" and set(targets) <= public_rpc
                and roles == ["authenticated"] and privileges == [("execute", ())])
            if not allowed:
                problems.append(f"{VERIFICATION}: privileges may expose only the two authenticated verification RPCs")
            elif is_revoke:
                for target in targets:
                    revoked.setdefault(target, set()).update(roles)
            else:
                granted.update(targets)
            continue
        if not (matches(r"^\s*(?:begin|commit)\s*$", statement)
                or matches(r"^\s*alter\s+table\s+public\.players\s+add\s+column\b", statement)
                or matches(r"^\s*create\s+index\s+players_pending_verification\s+on\s+public\.players\b", statement)
                or matches(r"^\s*create\s+trigger\s+players_verification_decision_guard\s+before\s+insert\s+or\s+update\s+on\s+public\.players\s+for\s+each\s+row\s+execute\s+function\s+public\.guard_player_verification_decision\(\)\s*$", statement)):
            problems.append(f"{VERIFICATION}: statement is outside the additive verification contract")

    for signature in expected:
        if signature not in functions:
            problems.append(f"{VERIFICATION}: missing verification helper {signature}")
        if revoked.get(signature, set()) != API_ROLES:
            problems.append(f"{VERIFICATION}: {signature} must revoke PUBLIC/anon/authenticated before narrow grants")
    if granted != public_rpc:
        problems.append(f"{VERIFICATION}: authenticated execution grants are incomplete")
    for pattern, label in [
        (r"\badd\s+column\s+decided_by\s+uuid\s+references\s+public\.profiles\s*\(id\)", "reviewer foreign key"),
        (r"\badd\s+column\s+decided_at\s+timestamptz\b", "decision timestamp"),
        (r"\badd\s+constraint\s+players_verification_decision_pair\b", "paired decision metadata constraint"),
        (r"\badd\s+constraint\s+players_pending_without_decision\b", "pending metadata constraint"),
        (r"\bcreate\s+trigger\s+players_verification_decision_guard\b", "direct-write decision guard"),
        (r"\bcreate\s+index\s+players_pending_verification\b", "pending queue index"),
    ]:
        if not matches(pattern, scan.clean):
            problems.append(f"{VERIFICATION}: missing {label}")
    guard = functions.get("guard_player_verification_decision()", scan_sql(""))
    for pattern, label in [
        (r"actor\s+is\s+null\s+and\s+current_user\s*=\s*pg_catalog\.pg_get_userbyid", "NULL-actor-only owner maintenance"),
        (r"\bfrom\s+pg_catalog\.pg_class\b", "qualified owner catalog"),
        (r"new\.decided_by\s*:=\s*actor", "trusted reviewer stamp"),
        (r"new\.decided_at\s*:=\s*statement_timestamp\(\)", "trusted decision timestamp"),
        (r"new\.updated_at\s*:=\s*statement_timestamp\(\)", "insert version normalization"),
        (r"\(new\.decided_by,\s*new\.decided_at\)\s+is\s+distinct\s+from\s*\(old\.decided_by,\s*old\.decided_at\)", "metadata tampering protection"),
    ]:
        if not matches(pattern, guard.clean):
            problems.append(f"{VERIFICATION}: guard needs {label}")
    queue = functions.get("list_player_verifications(text,integer)", scan_sql(""))
    if not matches(r"order\s+by\s+p\.created_at\s+desc,\s*p\.id\s+desc\s+limit\s+51\s+offset\s+p_offset", queue.clean):
        problems.append(f"{VERIFICATION}: queue needs stable newest-first 51-row pagination")
    if not matches(r"strpos\s*\(\s*lower\(p\.display_name\)", queue.clean) or matches(r"\bilike\b|\bexecute\b", queue.clean):
        problems.append(f"{VERIFICATION}: search must stay literal, not dynamic SQL or wildcard matching")
    decision = functions.get("decide_player_verifications(uuid[],timestamptz[],text,text)", scan_sql(""))
    lock = matches(r"perform\s+public\.lock_billing\(\)", decision.clean)
    rows = matches(r"\bfrom\s+public\.players\b", decision.clean)
    if not lock or not rows or lock.start() > rows.start() or not matches(r"\bfor\s+update\b", decision.clean):
        problems.append(f"{VERIFICATION}: billing lock must precede player reads/row locks")
    for pattern, label in [
        (r"requested\s+not\s+between\s+1\s+and\s+50", "bounded batch size"),
        (r"array_ndims\(p_player_ids\)\s+is\s+distinct\s+from\s+1", "one-dimensional arrays"),
        (r"count\(distinct\s+target\)", "unique player ids"),
        (r"p\.updated_at\s*=\s*wanted\.expected_at", "optimistic version comparison"),
        (r"get\s+diagnostics\s+affected\s*=\s*row_count", "affected-row assertion"),
        (r"if\s+affected\s*<>\s*requested\s+then", "all-or-nothing result check"),
    ]:
        if not matches(pattern, decision.clean):
            problems.append(f"{VERIFICATION}: decision RPC needs {label}")


def pickup_checks(scan, problems):
    """Bounded issue33 DDL/ACL checks, not runtime scope or transition proof."""
    parts = list(statements(scan))
    plain = [statement.strip().lower() for _, _, statement in parts]
    if not plain or plain[0] != "begin" or plain[-1] != "commit":
        problems.append(f"{PICKUP}: pickup installation needs one BEGIN/COMMIT transaction")
    if any(matches(r"^(begin|commit|rollback|start\s+transaction)\b", text) for text in plain[1:-1]):
        problems.append(f"{PICKUP}: transaction boundaries cannot appear inside installation")
    expected = {
        "can_manage_pickup_team(uuid)": "definer",
        "validate_pickup_game_details(jsonb)": "definer",
        "guard_pickup_game_write()": "invoker",
        "pickup_game_options()": "definer",
        "list_pickup_games(integer)": "definer",
        "save_pickup_game(uuid,timestamptz,jsonb)": "definer",
        "transition_pickup_game(uuid,timestamptz,text,text)": "definer",
    }
    private = {"validate_pickup_game_details(jsonb)", "guard_pickup_game_write()"}
    callable_helpers = set(expected) - private
    functions, revoked, granted = set(), {}, set()
    policy_count, trigger_count = 0, 0
    policy_pattern = (
        r"^\s*create\s+policy\s+games_pickup_staff_read\s+on\s+public\.games\s+"
        r"for\s+select\s+to\s+authenticated\s+using\s*\(\s*game_type\s*=\s*(?-i:'pickup')\s+"
        r"and\s+public\.can_manage_pickup_team\s*\(\s*team_id\s*\)\s*\)\s*$"
    )
    trigger_pattern = (
        r"^\s*create\s+trigger\s+games_u_pickup_guard\s+before\s+"
        r"((?:insert|update|delete)(?:\s+or\s+(?:insert|update|delete))*)\s+on\s+public\.games\s+"
        r"for\s+each\s+row\s+execute\s+function\s+public\.guard_pickup_game_write\s*\(\s*\)\s*$"
    )
    for start, end, statement in parts:
        function = matches(FUNCTION, statement)
        if function:
            signature = function_signature(function[1], function[2], declaration=True)
            bodies = [(pos, body) for pos, _, body in scan.bodies if start <= pos < end]
            if len(bodies) != 1 or signature not in expected or signature in functions:
                problems.append(f"{PICKUP}: declare each of the seven checked pickup functions exactly once")
                continue
            functions.add(signature)
            position, source = bodies[0]
            declaration = scan.clean[start:position]
            modes = re.findall(r"\bsecurity\s+(definer|invoker)\b", declaration, re.I)
            if [mode.lower() for mode in modes] != [expected[signature]]:
                problems.append(f"{PICKUP}: {signature} must keep SECURITY {expected[signature].upper()}")
            paths = list(re.finditer(r"\bset\s+search_path\s*(?:=|to)", declaration, re.I))
            fixed_path = len(paths) == 1 and bool(matches(
                r"^\s*''\s*(?=as\b|language\b|security\b|stable\b|volatile\b|immutable\b|$)",
                scan.comments_removed[start + paths[0].end():position],
            ))
            if not fixed_path:
                problems.append(f"{PICKUP}: {signature} needs fixed empty search_path")
            body = scan_sql(source)
            for pos, issue in body.problems:
                problems.append(f"{PICKUP}: {signature} body line {line_of(source, pos)}: {issue}")
            check_parens(f"{PICKUP}: {signature} body", body.clean, problems)
            if signature in callable_helpers and matches(r"\bcurrent_user\b", body.clean):
                problems.append(f"{PICKUP}: callable helpers must not authorize their SECURITY DEFINER owner")
            continue
        if matches(r"^\s*(grant|revoke)\b", statement):
            is_revoke = bool(matches(r"^\s*revoke\b", statement))
            parsed = parse_grant(statement, revoke=is_revoke)
            if not parsed:
                problems.append(f"{PICKUP}: unsupported privilege change")
                continue
            kind, roles, targets, privileges = parsed
            allowed = (kind == "function" and set(targets) <= set(expected)
                       and set(roles) <= API_ROLES and privileges == [("all", ())]) if is_revoke else (
                kind == "function" and set(targets) <= callable_helpers
                and roles == ["authenticated"] and privileges == [("execute", ())])
            if not allowed:
                problems.append(f"{PICKUP}: privileges may expose only the authenticated scope helper and four pickup RPCs")
            elif is_revoke:
                for target in targets:
                    revoked.setdefault(target, set()).update(roles)
                    if "authenticated" in roles:
                        granted.discard(target)
            else:
                for target in targets:
                    if revoked.get(target, set()) != API_ROLES:
                        problems.append(f"{PICKUP}: {target} must revoke PUBLIC/anon/authenticated before its grant")
                granted.update(targets)
            continue
        if matches(r"^\s*create\s+policy\b", statement):
            if not matches(policy_pattern, scan.comments_removed[start:end]):
                problems.append(f"{PICKUP}: only the authenticated pickup-team SELECT policy is allowed")
            else:
                policy_count += 1
            continue
        if matches(r"^\s*create\s+trigger\b", statement):
            trigger = matches(trigger_pattern, statement)
            events = re.split(r"\s+or\s+", trigger[1].lower()) if trigger else []
            if len(events) != 3 or set(events) != {"insert", "update", "delete"}:
                problems.append(f"{PICKUP}: pickup guard must run BEFORE INSERT/UPDATE/DELETE for each games row")
            else:
                trigger_count += 1
            continue
        if not matches(r"^\s*(?:begin|commit)\s*$", statement):
            problems.append(f"{PICKUP}: statement is outside the additive pickup contract")
    for signature in expected:
        if signature not in functions:
            problems.append(f"{PICKUP}: missing pickup helper {signature}")
        if revoked.get(signature, set()) != API_ROLES:
            problems.append(f"{PICKUP}: {signature} must revoke PUBLIC/anon/authenticated")
    if granted != callable_helpers:
        problems.append(f"{PICKUP}: authenticated execution grants are incomplete")
    if policy_count != 1:
        problems.append(f"{PICKUP}: exactly one scoped pickup SELECT policy is required")
    if trigger_count != 1:
        problems.append(f"{PICKUP}: exactly one pickup row guard is required")


# 0007: one column and its rule, one row guard, two helpers nobody may call, three calls for a
# signed-in account, and the released session_detail with one more field.
LEAGUE_CONTRACT = {
    "helpers": {"league_photo_url(text,text)", "list_photo_url(text)", "guard_player_league_link()"},
    "invoker": {"guard_player_league_link()"},
    "calls": {"link_league_player(text,text)", "unlink_league_player(uuid)", "league_links()"},
    "replaced": {"session_detail(uuid,text)": "definer"},
    "ddl": (
        r"alter table public\.players add column league_ref text, add constraint players_league_ref_format "
        r"check \(league_ref is null or league_ref ~ '\^nccsf:\[1-9\]\[0-9\]\{0,8\}\$'\)",
        r"create unique index players_league_ref on public\.players\(league_ref\) where league_ref is not null",
        r"create trigger players_league_link_guard before insert or update on public\.players "
        r"for each row execute function public\.guard_player_league_link\(\)",
    ),
}


# 0008: one table that only functions reach, one helper nobody may call, and three calls for a
# signed-in account. Each call refuses everyone but an admin; the scratch-database scripts prove it.
PRESET_CONTRACT = {
    "helpers": {"session_preset_json(uuid)"},
    "invoker": set(),
    "calls": {"list_session_presets()", "save_session_preset(uuid,text,boolean)", "delete_session_preset(uuid)"},
    "replaced": {},
    "ddl": (
        r"create table public\.session_presets \(.*\)",
        r"create unique index session_presets_name on public\.session_presets \(lower\(name\)\)",
        r"create trigger session_presets_touch before update on public\.session_presets "
        r"for each row execute function public\.touch_updated_at\(\)",
        r"alter table public\.session_presets enable row level security",
        r"revoke all on table public\.session_presets from public, anon, authenticated",
    ),
}


# 0011: one column on session_teams, and four released functions that read or write it. It adds
# no function, no call for a client and no privilege, and changes nobody's rights: who may sign
# up, and what anyone owes, is as it was.
OUTSIDE_CONTRACT = {
    "helpers": set(),
    "invoker": set(),
    "calls": set(),
    "replaced": {"session_teams_json(uuid)": "definer", "session_team_details(jsonb)": "definer",
                 "save_pickup_game(uuid,timestamptz,jsonb)": "definer", "save_session_preset(uuid,text,boolean)": "definer"},
    "ddl": (
        r"alter table public\.session_teams add column outside boolean not null default false",
    ),
}


def outside_checks(scan, problems):
    """What 0011 must hold to: the flag is read and written where a session's teams are, and nowhere
    that decides who may sign up."""
    bodies = {}
    for start, end, statement in statements(scan):
        function = matches(FUNCTION, statement)
        if function:
            bodies[function_signature(function[1], function[2], declaration=True)] = re.sub(
                r"\s+", " ", scan.comments_removed[start:end])
    rules = (
        ("session_teams_json(uuid)", "'outside', t.outside,", "must return each team's flag"),
        ("session_team_details(jsonb)", "given.key not in ('id','name','capacity','outside')",
         "must accept the key outside and no other new key"),
        ("session_team_details(jsonb)", "jsonb_typeof(item -> 'outside') is distinct from 'boolean'",
         "must refuse a flag that is not true or false"),
        ("save_pickup_game(uuid,timestamptz,jsonb)", "set outside = (listed.item ->> 'outside')::boolean",
         "must write each team's flag"),
        ("save_pickup_game(uuid,timestamptz,jsonb)", "where t.game_id = saved_id and t.slot = listed.place and listed.item ? 'outside'",
         "must write the flags of the saved session's own teams only, and leave a team that was sent without one as it is"),
        ("save_session_preset(uuid,text,boolean)", "jsonb_build_object('name', t.name, 'capacity', t.capacity, 'outside', t.outside)",
         "must keep each team's flag in the preset"),
    )
    for signature, needle, rule in rules:
        if bodies.get(signature, "").count(needle) != 1:
            problems.append(f"{OUTSIDE}: {signature} {rule}")
    # The management functions keep their gates: an organiser of the team, and an admin for presets.
    if "public.can_manage_pickup_team(" not in bodies.get("save_pickup_game(uuid,timestamptz,jsonb)", ""):
        problems.append(f"{OUTSIDE}: save_pickup_game(uuid,timestamptz,jsonb) must keep its check of who manages the team")
    if "public.is_admin() is not true" not in bodies.get("save_session_preset(uuid,text,boolean)", ""):
        problems.append(f"{OUTSIDE}: save_session_preset(uuid,text,boolean) must stay for admins only")


# 0012: one column on games and one on session_presets, five released functions that read or write
# a session's opponent and address, and the organisers' list made again with two more columns (a
# function's columns cannot be changed in place). It changes nobody's rights.
OPPONENT_CONTRACT = {
    "helpers": set(),
    "invoker": set(),
    "calls": {"list_managed_sessions(integer)"},
    "replaced": {"validate_pickup_game_details(jsonb)": "definer", "save_pickup_game(uuid,timestamptz,jsonb)": "definer",
                 "session_summary(uuid)": "definer", "session_preset_json(uuid)": "definer",
                 "save_session_preset(uuid,text,boolean)": "definer"},
    "ddl": (
        r"alter table public\.games add column address text check \(char_length\(address\) between 1 and 200\)",
        r"alter table public\.session_presets add column address text check \(char_length\(address\) between 1 and 200\)",
        r"drop function public\.list_managed_sessions\(integer\)",
    ),
}


def opponent_checks(scan, problems):
    """What 0012 must hold to: the two are checked, written only where a session is saved, kept when
    a caller leaves them out, and the organisers' list keeps its gate."""
    bodies = {}
    for start, end, statement in statements(scan):
        function = matches(FUNCTION, statement)
        if function:
            bodies[function_signature(function[1], function[2], declaration=True)] = re.sub(
                r"\s+", " ", scan.comments_removed[start:end])
    rules = (
        ("validate_pickup_game_details(jsonb)", "array['fee_override','game_type','teams','opponent','address']",
         "must accept the keys opponent and address and no other new key"),
        ("validate_pickup_game_details(jsonb)", "or char_length(result.opponent) > 100 or result.opponent ~ '[[:cntrl:]]'",
         "must hold the opponent to one line of 100 characters"),
        ("validate_pickup_game_details(jsonb)", "or char_length(result.address) > 200 or result.address ~ '[[:cntrl:]]'",
         "must hold the address to one line of 200 characters"),
        ("save_pickup_game(uuid,timestamptz,jsonb)", "opponent=case when p_details ? 'opponent' then details.opponent else g.opponent end",
         "must keep the opponent of a session whose update does not send one"),
        ("save_pickup_game(uuid,timestamptz,jsonb)", "address=case when p_details ? 'address' then details.address else g.address end",
         "must keep the address of a session whose update does not send one"),
        ("session_summary(uuid)", "'opponent', g.opponent, 'address', g.address,", "must return the two"),
        ("list_managed_sessions(integer)", "g.game_type, public.session_teams_json(g.id), g.opponent, g.address",
         "must return the two after the columns it had"),
        ("session_preset_json(uuid)", "'address', p.address,", "must return a preset's address"),
        ("save_session_preset(uuid,text,boolean)", "squads, auth.uid(), game.address)", "must keep the session's address in the preset"),
    )
    for signature, needle, rule in rules:
        if bodies.get(signature, "").count(needle) != 1:
            problems.append(f"{OPPONENT}: {signature} {rule}")
    managed = bodies.get("list_managed_sessions(integer)", "")
    if "public.can_manage_pickup_team(g.team_id)" not in managed or "raise exception 'pickup_forbidden'" not in managed:
        problems.append(f"{OPPONENT}: list_managed_sessions(integer) must keep its checks of who manages a session")
    if "public.can_manage_pickup_team(" not in bodies.get("save_pickup_game(uuid,timestamptz,jsonb)", ""):
        problems.append(f"{OPPONENT}: save_pickup_game(uuid,timestamptz,jsonb) must keep its check of who manages the team")
    if "public.is_admin() is not true" not in bodies.get("save_session_preset(uuid,text,boolean)", ""):
        problems.append(f"{OPPONENT}: save_session_preset(uuid,text,boolean) must stay for admins only")
    # A preset remembers where, not against whom.
    if "opponent" in bodies.get("save_session_preset(uuid,text,boolean)", "") + bodies.get("session_preset_json(uuid)", ""):
        problems.append(f"{OPPONENT}: a preset must not keep an opponent")


# 0013: one private helper and the bodies of three released functions. A name without an account
# takes a place only in another club's team; the queue and the choice of a team follow. No table,
# no column, no privilege. The admins' functions are not in it.
NAMES_CONTRACT = {
    "helpers": {"session_team_for(uuid,boolean)"},
    "invoker": set(),
    "calls": set(),
    "replaced": {"session_fill_teams(uuid)": "definer", "promote_from_waitlist(uuid)": "definer",
                 "sign_up_by_name(uuid,text,uuid,text,uuid)": "definer"},
    "ddl": (),
}


def names_checks(scan, problems):
    """What 0013 must hold to: a name is refused on the club's own lists, nobody on a list is
    dropped, a session without teams moves its queue as released, and the brakes stay."""
    bodies = {}
    for start, end, statement in statements(scan):
        function = matches(FUNCTION, statement)
        if function:
            bodies[function_signature(function[1], function[2], declaration=True)] = re.sub(
                r"\s+", " ", scan.comments_removed[start:end])
    by_name, queue = "sign_up_by_name(uuid,text,uuid,text,uuid)", "promote_from_waitlist(uuid)"
    rules = (
        ("session_team_for(uuid,boolean)", "and (t.outside or not p_named)", 1,
         "must offer a name another club's team only"),
        ("session_team_for(uuid,boolean)", "order by (t.outside and not p_named), t.capacity - held.taken desc, t.slot, t.created_at, t.id", 1,
         "must give an account the club's own teams first, then the team with the most room"),
        ("session_team_for(uuid,boolean)", "where t.game_id = p_session and held.taken < t.capacity", 1,
         "must offer only a team of the session that has a free place"),
        ("session_fill_teams(uuid)", "target := public.session_team_for(p_session, pending.named);", 1,
         "must ask the helper for each player's team"),
        ("session_fill_teams(uuid)", "if target is null and pending.named then target := public.session_team_for(p_session, false); end if;", 1,
         "must place a name that already holds a place as before, when no other club's team has room"),
        (queue, "if exists (select 1 from public.session_teams t where t.game_id = p_game) then", 1,
         "must keep its new part to sessions that have teams"),
        (queue, "then name_team is not null else own_team is not null end", 1,
         "must move in only a waiter who may take the place that opened"),
        (queue, "session_team_id = case when is_named then name_team else own_team end", 1,
         "must give the waiter it moves in a team of the right kind"),
        (queue, "order by registered_at, id limit 1 for update skip locked;", 1,
         "must keep the released choice for a session without teams"),
        (queue, "if taken >= cap then return null; end if;", 1, "must never move anyone into a full session"),
        (by_name, "raise exception 'session_account_required' using errcode = '42501';", 2,
         "must refuse a name on a list of the club's own, for a new sign-up and for a move"),
        (by_name, "if not exists (select 1 from public.session_teams t where t.game_id = p_session and t.outside) or (p_team is not null and team_outside is not true) then", 1,
         "must refuse a name where no team is another club's, and in a team that is the club's own"),
        (by_name, "seat_team := public.session_team_for(p_session, true);", 1,
         "must choose another club's team for a name that names none"),
        (by_name, "if p_team is null or p_team is not distinct from existing.session_team_id then return public.session_sign_up_result(existing.id); end if;", 1,
         "must answer a repeated sign-up with the sign-up there is"),
        (by_name, "raise exception 'session_busy' using errcode = 'P0001';", 1, "must keep the brakes against a flood of names"),
        (by_name, "if known <> phone_hash then raise exception 'session_forbidden' using errcode = '42501'; end if;", 1,
         "must keep a name to the phone that added it"),
    )
    for signature, needle, wanted, rule in rules:
        if bodies.get(signature, "").count(needle) != wanted:
            problems.append(f"{NAMES}: {signature} {rule}")
    # Nothing in it takes a player off a list, and nothing in it writes money.
    for signature, body in bodies.items():
        if re.search(r"\bdelete\s+from\b|status\s*=\s*'cancelled'|public\.charges|public\.payments", body):
            problems.append(f"{NAMES}: {signature} must not take a player off a list or touch what anyone owes")


# 0014: the body of the attendance report, and nothing else. The report counts the sessions played
# in other clubs' teams apart from the club's own; it stays for admins, and it only reads.
REPORT_CONTRACT = {
    "helpers": set(),
    "invoker": set(),
    "calls": set(),
    "replaced": {"attendance_report(date,date)": "definer"},
    "ddl": (),
}


def report_checks(scan, problems):
    """What 0014 must hold to: a session played is in exactly one of a player's four counts, the
    report stays for admins, and it writes nothing."""
    body = ""
    for start, end, statement in statements(scan):
        function = matches(FUNCTION, statement)
        if function and function_signature(function[1], function[2], declaration=True) == "attendance_report(date,date)":
            body = re.sub(r"\s+", " ", scan.comments_removed[start:end])
    played = "r.status = 'registered' and (r.attendance = 'present' or (r.attendance = 'unknown' and g.start_time <= now()))"
    rules = (
        (f"count(*) filter (where {played} and g.game_type = 'pickup' and not coalesce(st.outside, false)) as pickup,", 1,
         "must count a pickup played on the club's own list, and not one in another club's team"),
        (f"count(*) filter (where {played} and g.game_type = 'training' and not coalesce(st.outside, false)) as training,", 1,
         "must count a training played on the club's own list only"),
        (f"count(*) filter (where {played} and g.game_type = 'friendly' and not coalesce(st.outside, false)) as games,", 1,
         "must count a game played on the club's own list only"),
        (f"count(*) filter (where {played} and coalesce(st.outside, false)) as outside", 2,
         "must count the sessions played in another club's team, per player and per session"),
        ("left join public.session_teams st on st.id = r.session_team_id", 2,
         "must read whose a team is from the player's own team, and keep players who have no team"),
        ("'outside', t.outside)", 1, "must return a player's count"),
        ("'outside', s.outside)", 1, "must return a session's count"),
        ("where t.pickup + t.training + t.games + t.outside + t.absent + t.excused + t.late_cancels > 0;", 1,
         "must list a player who only played in another club's team"),
        ("if auth.uid() is null or public.is_admin() is not true then raise exception 'session_forbidden' using errcode = '42501'; end if;", 1,
         "must stay for admins"),
        ("or p_to < p_from or p_to - p_from > 366 then", 1, "must keep the limit on its dates"),
        ("if jsonb_array_length(sessions_json) > 2000 or jsonb_array_length(players_json) > 5000 then", 1,
         "must keep the limit on its size"),
    )
    for needle, wanted, rule in rules:
        if body.count(needle) != wanted:
            problems.append(f"{REPORT}: attendance_report(date,date) {rule}")
    if not re.search(r"\blanguage plpgsql stable security definer\b", body):
        problems.append(f"{REPORT}: attendance_report(date,date) must stay a function that only reads")
    if re.search(r"\b(insert\s+into|update\s+public\.|delete\s+from|perform\s+public\.)", body):
        problems.append(f"{REPORT}: attendance_report(date,date) must write nothing")


# 0015: a league player is a template any account may use. The unique index of 0007 is dropped and
# the bodies of two released functions are replaced; nothing is created and no privilege changes.
TEMPLATE_CONTRACT = {
    "helpers": set(),
    "invoker": set(),
    "calls": set(),
    "replaced": {"link_league_player(text,text)": "definer", "league_links()": "definer"},
    "ddl": (
        r"drop index public\.players_league_ref",
    ),
}


def template_checks(scan, problems):
    """What 0015 must hold to: picking a league player somebody else picked is not refused, the
    caller's own identity alone is changed, and who holds what stays for admins."""
    bodies = {}
    for start, end, statement in statements(scan):
        function = matches(FUNCTION, statement)
        if function:
            bodies[function_signature(function[1], function[2], declaration=True)] = re.sub(
                r"\s+", " ", scan.comments_removed[start:end])
    pick, read = "link_league_player(text,text)", "league_links()"
    signed_in = "if auth.uid() is null then raise exception 'authentication_required' using errcode = '42501'; end if;"
    rules = (
        (pick, "league_player_taken", 0, "must not refuse a league player another identity was made from"),
        (pick, "pl.league_ref = p_ref", 0, "must not look for who else holds the league player"),
        (pick, signed_in, 1, "must stay for signed-in accounts"),
        (pick, "if p_ref is null or p_ref !~ '^nccsf:[1-9][0-9]{0,8}$' or (p_extension is not null and p_extension not in ('jpg','jpeg','png')) then "
               "raise exception 'league_player_invalid' using errcode = '22023'; end if;", 1,
         "must still refuse what cannot be a league player or a photo's kind"),
        (pick, "select pl.* into mine from public.players pl where pl.account_id = auth.uid() for update;", 1,
         "must take the caller's own identity, and no other"),
        (pick, "if mine.id is null then raise exception 'identity_required' using errcode = 'P0001'; end if;", 1,
         "must still ask for an identity first"),
        (pick, "update public.players pl set league_ref = p_ref, photo_url = photo where pl.id = mine.id;", 1,
         "must write the caller's own identity alone"),
        (pick, "photo := public.league_photo_url(p_ref, p_extension);", 1, "must take the photo's address from the league's own pattern"),
        (read, signed_in, 1, "must stay for signed-in accounts"),
        (read, "'taken', '[]'::jsonb,", 1, "must answer that no league player is taken"),
        (read, "from public.players pl where pl.account_id = auth.uid()),", 1, "must answer the caller's own link"),
        (read, "'links', case when public.is_admin() then", 1, "must keep who holds each league player for admins alone"),
    )
    for signature, needle, wanted, rule in rules:
        if bodies.get(signature, "").count(needle) != wanted:
            problems.append(f"{TEMPLATE}: {signature} {rule}")
    if not re.search(r"\blanguage plpgsql stable security definer\b", bodies.get(read, "")):
        problems.append(f"{TEMPLATE}: {read} must stay a function that only reads")
    for signature, body in bodies.items():
        writes = len(re.findall(r"\b(?:insert\s+into|update\s+public\.|delete\s+from)", body))
        if writes != (1 if signature == pick else 0):
            problems.append(f"{TEMPLATE}: {signature} must write nothing but the caller's own league record")


# 0016: one new call, which deletes a cancelled session with its sign-ups and its teams. Nothing
# released is replaced, and nothing else is created.
DELETE_CONTRACT = {
    "helpers": set(),
    "invoker": set(),
    "calls": {"delete_cancelled_session(uuid,timestamptz)"},
    "replaced": {},
    "ddl": (),
}


def delete_checks(scan, problems):
    """What 0016 must hold to: only a cancelled session is deleted, by whoever may cancel it, as
    they last saw it, never one with a charge; and nothing but that session's own rows goes."""
    signature, body = "delete_cancelled_session(uuid,timestamptz)", ""
    for start, end, statement in statements(scan):
        function = matches(FUNCTION, statement)
        if function and function_signature(function[1], function[2], declaration=True) == signature:
            body = re.sub(r"\s+", " ", scan.comments_removed[start:end])
    refused = "then raise exception 'pickup_forbidden' using errcode = '42501'; end if;"
    conflict = "then raise exception 'pickup_conflict' using errcode = 'P0001'; end if;"
    sign_ups = "delete from public.game_registrations r where r.game_id = p_game_id;"
    teams = "delete from public.session_teams t where t.game_id = p_game_id;"
    session = "delete from public.games g where g.id = p_game_id and g.status = 'cancelled' and g.updated_at = p_expected_updated_at;"
    record = ("insert into public.audit_log (actor_id, action, table_name, row_id, before, after) "
              "values (auth.uid(), 'delete', 'games', previous.id::text, to_jsonb(previous), null);")
    state = ("if previous.status <> 'cancelled' or previous.updated_at is distinct from p_expected_updated_at "
             "or previous.attendance_locked_at is not null "
             "or exists (select 1 from public.charges c where c.game_id = p_game_id) " + conflict)
    rules = (
        ("if auth.uid() is null or not (public.is_admin() or exists ( select 1 from public.teams t "
         "where public.can_manage_pickup_team(t.id))) " + refused, "must be for signed-in admins and organisers"),
        ("if not exists (select 1 from public.profiles p where p.id = auth.uid()) " + refused, "must ask for the caller's own account"),
        ("if public.can_manage_pickup_team(previous.team_id) is not true " + refused, "must ask for the right to manage the session's own team"),
        ("perform public.lock_billing();", "must take the billing lock, as every change to a session does"),
        ("select g.* into previous from public.games g where g.id = p_game_id for update;", "must lock the session it reads"),
        ("if not found or previous.game_type not in ('pickup','training','friendly') " + conflict,
         "must refuse what is not a pickup, a training or a game"),
        (state, "must delete only a cancelled session, as the caller last saw it, with no charge and no locked attendance"),
        (record, "must write what was deleted, and by whom, to the audit log"),
        (sign_ups, "must delete that session's sign-ups, and no other"),
        (teams, "must delete that session's teams, and no other"),
        (session, "must delete that one session, still cancelled and still as the caller saw it"),
        ("get diagnostics affected = row_count; if affected <> 1 " + conflict, "must fail when it deleted no session"),
        ("return p_game_id;", "must answer with the session it deleted"),
    )
    for needle, rule in rules:
        if body.count(needle) != 1:
            problems.append(f"{DELETED}: {signature} {rule}")
    # The session's state is checked before anything is written, and its own rows go before it does.
    order = [body.find(needle) for needle in (state, record, sign_ups, teams, session)]
    if -1 not in order and order != sorted(order):
        problems.append(f"{DELETED}: {signature} must check the session first, then delete its sign-ups, its teams and the session, in that order")
    # Its writes are the audit entry and the three deletes above, each bound to the one session.
    if len(re.findall(r"\bdelete\s+from\b", body)) != 3 or len(re.findall(r"\binsert\s+into\b", body)) != 1 \
            or re.search(r"\bupdate\s+public\.|\btruncate\b", body):
        problems.append(f"{DELETED}: {signature} must write nothing but the audit entry and the three deletes: no player, account or money row")
    if not re.search(r"\blanguage plpgsql security definer set search_path = ''", body):
        problems.append(f"{DELETED}: {signature} must run as its owner with an empty search path")


# 0017: "deleting" a cancelled session archives it. One column, the table's public read, and five
# released functions whose bodies it replaces. It creates no function and changes no privilege.
ARCHIVE_CONTRACT = {
    "helpers": set(),
    "invoker": set(),
    "calls": set(),
    "replaced": {"session_game(uuid)": "definer", "list_pickup_games(integer)": "definer", "list_sessions(integer,text)": "definer",
                 "list_managed_sessions(integer)": "definer", "delete_cancelled_session(uuid,timestamptz)": "definer"},
    "ddl": (
        r"alter table public\.games add column archived_at timestamptz",
        r"alter policy games_public_read on public\.games using \(status <> 'draft' and archived_at is null\)",
    ),
}


def archive_checks(scan, problems):
    """What 0017 must hold to: deleting sets archived_at and removes nothing; it is still only for a
    cancelled session, by whoever may cancel it, as last seen, never one with a charge, and never
    twice; and no list and no page shows an archived session."""
    bodies = {}
    for start, end, statement in statements(scan):
        function = matches(FUNCTION, statement)
        if function:
            bodies[function_signature(function[1], function[2], declaration=True)] = re.sub(
                r"\s+", " ", scan.comments_removed[start:end])
    refused = "then raise exception 'pickup_forbidden' using errcode = '42501'; end if;"
    conflict = "then raise exception 'pickup_conflict' using errcode = 'P0001'; end if;"
    state = ("if previous.status <> 'cancelled' or previous.archived_at is not null "
             "or previous.updated_at is distinct from p_expected_updated_at or previous.attendance_locked_at is not null "
             "or exists (select 1 from public.charges c where c.game_id = p_game_id) " + conflict)
    archive = ("update public.games g set archived_at = statement_timestamp() where g.id = p_game_id and g.status = 'cancelled' "
               "and g.archived_at is null and g.updated_at = p_expected_updated_at returning g.* into archived;")
    record = ("insert into public.audit_log (actor_id, action, table_name, row_id, before, after) "
              "values (auth.uid(), 'update', 'games', previous.id::text, to_jsonb(previous), to_jsonb(archived));")
    delete = "delete_cancelled_session(uuid,timestamptz)"
    rules = (
        (delete, "if auth.uid() is null or not (public.is_admin() or exists ( select 1 from public.teams t "
                 "where public.can_manage_pickup_team(t.id))) " + refused, "must be for signed-in admins and organisers"),
        (delete, "if not exists (select 1 from public.profiles p where p.id = auth.uid()) " + refused, "must ask for the caller's own account"),
        (delete, "if public.can_manage_pickup_team(previous.team_id) is not true " + refused, "must ask for the right to manage the session's own team"),
        (delete, "perform public.lock_billing();", "must take the billing lock, as every change to a session does"),
        (delete, "select g.* into previous from public.games g where g.id = p_game_id for update;", "must lock the session it reads"),
        (delete, "if not found or previous.game_type not in ('pickup','training','friendly') " + conflict,
         "must refuse what is not a pickup, a training or a game"),
        (delete, state, "must archive only a cancelled session that is not archived yet, as the caller last saw it, with no charge and no locked attendance"),
        (delete, archive, "must set archived_at on that one session, still cancelled, not archived and as the caller saw it"),
        (delete, "if archived.id is null " + conflict, "must fail when it archived no session"),
        (delete, record, "must write who archived the session, and the session before and after, to the audit log"),
        (delete, "return p_game_id;", "must answer with the session it archived"),
        ("session_game(uuid)", "if not found or game.game_type not in ('pickup','training','friendly') or game.status = 'draft' "
                               "or game.archived_at is not null then raise exception 'session_not_found' using errcode = 'P0001'; end if;",
         "must not find an archived session, as it does not find a draft"),
        ("list_sessions(integer,text)", "where g.game_type in ('pickup','training','friendly') and g.start_time > now() and g.archived_at is null and (g.status in",
         "must leave archived sessions off the list"),
        ("list_managed_sessions(integer)", "where g.game_type in ('pickup','training','friendly') and g.archived_at is null "
                                           "and public.can_manage_pickup_team(g.team_id) order by",
         "must leave archived sessions off the list of sessions to manage"),
        ("list_pickup_games(integer)", "from public.games g where g.game_type = 'pickup' and g.archived_at is null "
                                       "and public.can_manage_pickup_team(g.team_id) order by",
         "must leave archived games off the old list of pickup games"),
    )
    for signature, needle, rule in rules:
        if bodies.get(signature, "").count(needle) != 1:
            problems.append(f"{ARCHIVED}: {signature} {rule}")
    body = bodies.get(delete, "")
    # The session's state is checked first; then it is archived; then the record is written.
    order = [body.find(needle) for needle in (state, archive, record)]
    if -1 not in order and order != sorted(order):
        problems.append(f"{ARCHIVED}: {delete} must check the session first, then archive it, then write the audit entry")
    # Its writes are that one update and the audit entry.
    if len(re.findall(r"\bupdate\s+public\.", body)) != 1 or len(re.findall(r"\binsert\s+into\b", body)) != 1:
        problems.append(f"{ARCHIVED}: {delete} must write nothing but archived_at and the audit entry")
    # Nothing in this migration removes a row, in any function or while installing.
    whole = re.sub(r"\s+", " ", scan.comments_removed).lower()
    if re.search(r"\bdelete\s+from\b|\btruncate\b|\bdrop\s", whole):
        problems.append(f"{ARCHIVED}: nothing may be deleted, truncated or dropped: a deleted session is kept")
    for signature, text in bodies.items():
        if signature != delete and re.search(r"\b(update|insert\s+into)\b", text.split(" as $$", 1)[-1]):
            problems.append(f"{ARCHIVED}: {signature} reads; it must not write")
        if not re.search(r"\bsecurity definer set search_path = ''", text):
            problems.append(f"{ARCHIVED}: {signature} must run as its owner with an empty search path")


# 0018: the photographer role. One more value in the check on profiles.roles, one table that no
# API role can touch, two helpers and five calls. It replaces nothing that was released.
PHOTOGRAPHER_CONTRACT = {
    "helpers": {"is_photographer()", "photographer_person(uuid)"},
    "invoker": set(),
    "calls": {"photographer_status()", "request_photographer(text)", "list_photographers()", "set_photographer(uuid,boolean)",
              "decline_photographer_request(uuid)"},
    "replaced": {},
    "ddl": (
        r"alter table public\.profiles drop constraint profiles_roles_check",
        r"alter table public\.profiles add constraint profiles_roles_check check \(roles <@ "
        r"array\['player','coach','referee','treasurer','admin','developer','photographer'\]\)",
        r"create table public\.photographer_requests \(.*\)",
        r"alter table public\.photographer_requests enable row level security",
        r"revoke all on table public\.photographer_requests from public, anon, authenticated",
    ),
}


def photographer_checks(scan, problems):
    """What 0018 must hold to: only an admin gives, takes or refuses the role and reads who asked;
    an account asks only for itself; and the role is written nowhere else."""
    bodies = {}
    for start, end, statement in statements(scan):
        function = matches(FUNCTION, statement)
        if function:
            bodies[function_signature(function[1], function[2], declaration=True)] = re.sub(
                r"\s+", " ", scan.comments_removed[start:end])
    refused = "then raise exception 'photographer_forbidden' using errcode = '42501'; end if;"
    conflict = "then raise exception 'photographer_conflict' using errcode = 'P0001'; end if;"
    admin = ("if auth.uid() is null or public.is_admin() is not true "
             "or not exists (select 1 from public.profiles p where p.id = auth.uid()) " + refused)
    give = "update public.profiles p set roles = array_append(p.roles, 'photographer') where p.id = p_account;"
    take = "update public.profiles p set roles = array_remove(p.roles, 'photographer') where p.id = p_account;"
    rules = (
        ("list_photographers()", admin, "must be for admins"),
        ("set_photographer(uuid,boolean)", admin, "must be for admins"),
        ("decline_photographer_request(uuid)", admin, "must be for admins"),
        ("set_photographer(uuid,boolean)", "select p.* into target from public.profiles p where p.id = p_account for update;",
         "must lock the account it changes"),
        ("set_photographer(uuid,boolean)", give, "must add the one role to the one account"),
        ("set_photographer(uuid,boolean)", take, "must take the one role from the one account"),
        ("set_photographer(uuid,boolean)", "delete from public.photographer_requests r where r.account_id = p_account;",
         "must forget only that account's request when the role is taken away"),
        ("decline_photographer_request(uuid)", "update public.photographer_requests r set status = 'declined', decided_at = now(), "
         "decided_by = auth.uid() where r.account_id = p_account and r.status = 'pending';",
         "must turn down only a waiting request of the one account"),
        ("decline_photographer_request(uuid)", "get diagnostics affected = row_count; if affected <> 1 " + conflict,
         "must fail when there was no waiting request"),
        ("request_photographer(text)", "if auth.uid() is null " + refused, "must be for signed-in accounts"),
        ("request_photographer(text)", "select p.* into own from public.profiles p where p.id = auth.uid() for update;",
         "must read the caller's own account"),
        ("request_photographer(text)", "if 'photographer' = any(own.roles) or asked.status = 'declined' " + conflict,
         "must refuse a photographer, and a request that was turned down"),
        ("request_photographer(text)", "insert into public.photographer_requests (account_id, note) values (auth.uid(), line)",
         "must ask for the caller, and for nobody else"),
        ("request_photographer(text)", "if char_length(line) > 300 or line ~ '[[:cntrl:]]' then raise exception 'photographer_invalid'",
         "must hold the note to 300 characters on one line"),
        ("photographer_status()", "select p.* into own from public.profiles p where p.id = auth.uid();",
         "must read the caller's own account"),
        ("photographer_status()", "select r.* into asked from public.photographer_requests r where r.account_id = auth.uid();",
         "must read the caller's own request"),
        ("is_photographer()", "where p.id = auth.uid() and p.roles && array['photographer','admin'])",
         "must read the caller's own row: a photographer, or an admin"),
    )
    for signature, needle, rule in rules:
        if bodies.get(signature, "").count(needle) != 1:
            problems.append(f"{PHOTOGRAPHERS}: {signature} {rule}")
    # The role is written by the one function, twice (given, taken); no other function writes an account's row.
    for signature, text in bodies.items():
        writes = len(re.findall(r"\bupdate\s+public\.profiles\b|\binsert\s+into\s+public\.profiles\b|\bdelete\s+from\s+public\.profiles\b", text))
        if writes != (2 if signature == "set_photographer(uuid,boolean)" else 0):
            problems.append(f"{PHOTOGRAPHERS}: {signature} must not write accounts' rows"
                            if signature != "set_photographer(uuid,boolean)" else
                            f"{PHOTOGRAPHERS}: {signature} must write an account's row twice: the role given, the role taken")
        if re.search(r"\bauth\.users\b|\brole_grants\b|'admin'\s*\)", text) and signature not in ("is_photographer()", "photographer_status()"):
            problems.append(f"{PHOTOGRAPHERS}: {signature} must not touch sign-in accounts, scoped grants or the admin role")
        if not re.search(r"\bsecurity definer set search_path = ''", text):
            problems.append(f"{PHOTOGRAPHERS}: {signature} must run as its owner with an empty search path")
    # The functions that only read are declared so, and write nothing.
    for signature in ("is_photographer()", "photographer_person(uuid)", "photographer_status()", "list_photographers()"):
        text = bodies.get(signature, "")
        if " stable security definer " not in text or re.search(r"\b(insert\s+into|update\s+public\.|delete\s+from)\b", text):
            problems.append(f"{PHOTOGRAPHERS}: {signature} reads; it must be STABLE and write nothing")


# 0019: the gallery's albums and their photos. Two tables no API role can touch, three helpers,
# four calls for photographers and two reads for everyone; the albums that exist today are listed.
# It replaces nothing that was released.
GALLERY_CONTRACT = {
    "helpers": {"gallery_editor(uuid)", "gallery_album_json(uuid)", "gallery_album_managed(uuid)"},
    "invoker": set(),
    "calls": {"list_gallery_albums_to_manage()", "save_gallery_album(uuid,timestamptz,jsonb)",
              "set_gallery_album_published(uuid,timestamptz,boolean)", "delete_gallery_album(uuid,timestamptz)"},
    "open": {"list_gallery_albums()", "gallery_album(text)"},
    "replaced": {},
    "ddl": (
        r"create table public\.gallery_albums \(.*\)",
        r"alter table public\.gallery_albums enable row level security",
        r"revoke all on table public\.gallery_albums from public, anon, authenticated",
        r"create table public\.gallery_photos \(.*\)",
        r"alter table public\.gallery_photos enable row level security",
        r"revoke all on table public\.gallery_photos from public, anon, authenticated",
        r"insert into public\.gallery_albums \(slug, title, competition, played_on, cover_number, legacy, next_number, published_at\) values .*",
        r"insert into public\.gallery_photos \(album_id, number, status\) select a\.id, listed\.number, 'ready' "
        r"from public\.gallery_albums a cross join lateral generate_series\(1, a\.next_number - 1\) as listed\(number\) where a\.legacy",
        r"create trigger audit_gallery_albums after update on public\.gallery_albums for each row when "
        r"\(\(old\.title, old\.competition, old\.played_on, old\.cover_number, old\.published_at\) is distinct from "
        r"\(new\.title, new\.competition, new\.played_on, new\.cover_number, new\.published_at\)\) execute function public\.audit_row\(\)",
        r"create trigger audit_gallery_albums_deleted after delete on public\.gallery_albums for each row execute function public\.audit_row\(\)",
    ),
}


def gallery_checks(scan, problems):
    """What 0019 must hold to: visitors read published albums and ready photos only; only a
    photographer creates an album; only its creator or an admin changes, publishes or deletes
    it, as last seen; and the albums of before are listed and left alone."""
    bodies = {}
    for start, end, statement in statements(scan):
        function = matches(FUNCTION, statement)
        if function:
            bodies[function_signature(function[1], function[2], declaration=True)] = re.sub(
                r"\s+", " ", scan.comments_removed[start:end])
    forbidden = "then raise exception 'gallery_forbidden' using errcode = '42501'; end if;"
    conflict = "then raise exception 'gallery_conflict' using errcode = 'P0001'; end if;"
    caller = "if auth.uid() is null or public.is_photographer() is not true " + forbidden
    locked = "select a.* into previous from public.gallery_albums a where a.id = p_album for update;"
    right = "if previous.legacy or public.gallery_editor(previous.created_by) is not true " + forbidden
    seen = "if previous.updated_at is distinct from p_expected_updated_at " + conflict
    save, publish, delete = ("save_gallery_album(uuid,timestamptz,jsonb)", "set_gallery_album_published(uuid,timestamptz,boolean)",
                             "delete_gallery_album(uuid,timestamptz)")
    rules = [
        ("list_gallery_albums()", "where a.published_at is not null order by", "must list published albums only"),
        ("gallery_album(text)", "where a.slug = p_slug and a.published_at is not null;", "must find a published album only"),
        ("gallery_album(text)", "where p.album_id = found_id and p.status = 'ready'", "must give the numbers of photos that have arrived, and no other"),
        ("gallery_album(text)", "if p_slug is null or char_length(p_slug) > 80 or p_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then raise exception 'gallery_invalid'",
         "must refuse what is not a slug"),
        ("gallery_album_json(uuid)", "'photos', (select count(*) from public.gallery_photos p where p.album_id = a.id and p.status = 'ready')",
         "must count the photos that have arrived, and no other"),
        ("gallery_editor(uuid)", "where p.id = auth.uid() and ('admin' = any(p.roles) or ('photographer' = any(p.roles) and p.id = p_created_by)))",
         "must read the caller's own row: an admin, or the photographer who created the album"),
        ("gallery_album_managed(uuid)", "'can_edit', not a.legacy and public.gallery_editor(a.created_by))",
         "must offer no change to an album of before"),
        ("list_gallery_albums_to_manage()", caller, "must be for photographers and admins"),
        ("list_gallery_albums_to_manage()", "where a.published_at is not null or public.gallery_editor(a.created_by) order by",
         "must show a draft only to whoever may change it"),
        (save, caller, "must be for photographers and admins"),
        (save, "values (candidate, new_title, new_competition, new_day, auth.uid()) returning id into saved_id;",
         "must create the album as the caller's own, unpublished"),
        (save, "where a.created_by = auth.uid() and a.published_at is null) >= 20 then raise exception 'gallery_limit'",
         "must hold a photographer to twenty drafts"),
        (save, "where p.album_id = p_album and p.number = new_cover and p.status = 'ready') then raise exception 'gallery_invalid'",
         "must take as cover only a photo of that album that has arrived"),
        (save, "if new_day > (now() at time zone 'America/Los_Angeles')::date + 1 then raise exception 'gallery_invalid'",
         "must refuse a day that is still to come"),
        (publish, caller, "must be for photographers and admins"),
        (publish, "where p.album_id = p_album and p.status = 'ready') then raise exception 'gallery_empty'",
         "must not publish an album without a photo"),
        (delete, caller, "must be for photographers and admins"),
        (delete, "if exists (select 1 from public.gallery_photos p where p.album_id = p_album) then raise exception 'gallery_not_empty'",
         "must not delete an album that has photos"),
        (delete, "delete from public.gallery_albums a where a.id = p_album and a.updated_at = p_expected_updated_at;",
         "must delete that one album, as the caller last saw it"),
    ]
    for signature in (save, publish, delete):
        rules += [(signature, locked, "must lock the album it changes"),
                  (signature, right, "must ask for the right to that album, and leave the albums of before alone"),
                  (signature, seen, "must refuse an album that changed since the caller read it")]
    for signature, needle, rule in rules:
        if bodies.get(signature, "").count(needle) != 1:
            problems.append(f"{GALLERY}: {signature} {rule}")
    for signature in (save, publish, delete):
        body = bodies.get(signature, "")
        # The caller, the album's lock, the right to it and the version are checked, in that order, before anything is written.
        order = [body.find(needle) for needle in (caller, locked, right, seen)]
        written = [found.start() for found in re.finditer(r"\b(?:update|delete from) public\.gallery_albums\b", body)]
        if -1 not in order and (order != sorted(order) or not written or min(written) < order[-1]):
            problems.append(f"{GALLERY}: {signature} must check the caller, the album, the right to it and its version before it writes")
    # What each function writes: an album's own row, and nothing else. No function writes a photo here.
    writes = {save: (1, 1, 0), publish: (0, 1, 0), delete: (0, 0, 1)}
    for signature, text in bodies.items():
        found = (len(re.findall(r"\binsert\s+into\s+public\.gallery_albums\b", text)), len(re.findall(r"\bupdate\s+public\.gallery_albums\b", text)),
                 len(re.findall(r"\bdelete\s+from\s+public\.gallery_albums\b", text)))
        if found != writes.get(signature, (0, 0, 0)):
            problems.append(f"{GALLERY}: {signature} writes albums in a way its contract does not name")
        if re.search(r"\b(?:insert\s+into|update|delete\s+from)\s+public\.(?!gallery_albums\b)", text) or re.search(r"\bauth\.users\b", text):
            problems.append(f"{GALLERY}: {signature} must write nothing but an album's own row")
        if not re.search(r"\bsecurity definer set search_path = ''", text):
            problems.append(f"{GALLERY}: {signature} must run as its owner with an empty search path")
    for signature in ("gallery_editor(uuid)", "gallery_album_json(uuid)", "gallery_album_managed(uuid)", "list_gallery_albums()", "gallery_album(text)",
                      "list_gallery_albums_to_manage()"):
        if " stable security definer " not in bodies.get(signature, ""):
            problems.append(f"{GALLERY}: {signature} reads; it must be STABLE")
    # The albums of before: every listed row is marked as one, and is published.
    whole = re.sub(r"\s+", " ", scan.comments_removed)
    listed = re.search(r"insert into public\.gallery_albums \(slug, title, competition, played_on, cover_number, legacy, next_number, published_at\) values (.*?);", whole)
    rows = re.findall(r"\('[a-z0-9-]+', '[^']+', '[^']+', date '\d{4}-\d{2}-\d{2}', \d+, true, \d+, now\(\)\)", listed[1]) if listed else []
    if not listed or not rows or ", ".join(rows) != listed[1].strip():
        problems.append(f"{GALLERY}: every album listed while installing must be an album of before, published, with its day and its number of photos")


# 0020: links for putting photos into the media bucket. One table of settings no API role can
# touch, four helpers (the bucket's key is read by two of them and handed out by none), and three
# calls for photographers. It replaces nothing that was released.
UPLOAD_CONTRACT = {
    "helpers": {"gallery_hmac(bytea,bytea)", "gallery_object(text,integer,text)", "gallery_storage_ready()",
                "gallery_signed_url(text,bigint,integer,timestamptz)"},
    "invoker": set(),
    "calls": {"reserve_gallery_photos(uuid,jsonb)", "confirm_gallery_photos(uuid,integer[],integer[])", "list_gallery_photos(uuid)"},
    "replaced": {},
    "ddl": (
        r"create table public\.gallery_storage \(.*\)",
        r"alter table public\.gallery_storage enable row level security",
        r"revoke all on table public\.gallery_storage from public, anon, authenticated",
    ),
}


def upload_checks(scan, problems):
    """What 0020 must hold to: the bucket's key stays in the database; a link puts one photo of
    one stated size, as a JPEG, for a short time; only a photographer is given links, for an
    album they may add to; a number is given once; and a photo is shown once whoever was given
    its number says it arrived."""
    bodies = {}
    for start, end, statement in statements(scan):
        function = matches(FUNCTION, statement)
        if function:
            bodies[function_signature(function[1], function[2], declaration=True)] = re.sub(
                r"\s+", " ", scan.comments_removed[start:end])
    forbidden = "then raise exception 'gallery_forbidden' using errcode = '42501'; end if;"
    caller = "if auth.uid() is null or public.is_photographer() is not true " + forbidden
    signer, ready = "gallery_signed_url(text,bigint,integer,timestamptz)", "gallery_storage_ready()"
    reserve, confirm, listed = "reserve_gallery_photos(uuid,jsonb)", "confirm_gallery_photos(uuid,integer[],integer[])", "list_gallery_photos(uuid)"
    secret = "from vault.decrypted_secrets v where v.name = 'calblue_gallery_storage_secret'"
    rules = [
        (signer, "select v.decrypted_secret into secret " + secret + ";", "must read the bucket's key from the Vault, by its name"),
        (signer, "if settings.endpoint is null or secret is null or secret = '' then raise exception 'gallery_storage_missing'",
         "must refuse while the bucket or its key is not set"),
        (signer, "if p_object is null or p_object !~ '^gallery/[a-z0-9]+(-[a-z0-9]+)*/(thumb|full)/[0-9]{3,4}[.]jpg$'",
         "must sign for a photo of the gallery, and nothing else in the bucket"),
        # Each limit is read with what follows it, so that a longer number is not taken for it.
        (signer, "or p_bytes is null or p_bytes not between 1 and 41943040 or p_seconds is null", "must sign for a stated size of at most 40 MB"),
        (signer, "or p_seconds is null or p_seconds not between 1 and 3600 or p_at is null or not isfinite(p_at) then", "must sign for an hour at most"),
        (signer, "|| '&X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost';", "must sign the object's size and type with the link"),
        (signer, "canonical := 'PUT' || line || path || line || query || line || 'content-length:' || p_bytes || line || 'content-type:image/jpeg' || line",
         "must sign a PUT of that size, as a JPEG"),
        (signer, "signing := public.gallery_hmac(convert_to('AWS4' || secret, 'UTF8'), convert_to(day, 'UTF8'));",
         "must derive the signing key as Signature Version 4 says"),
        (signer, "return settings.endpoint || path || '?' || query || '&X-Amz-Signature=' || encode(public.gallery_hmac(signing, convert_to(to_sign, 'UTF8')), 'hex');",
         "must hand out the link with its signature, and nothing else"),
        (ready, "select exists (select 1 from public.gallery_storage) and exists (select 1 " + secret + " and char_length(v.decrypted_secret) > 0)",
         "must say whether the bucket and its key are set, and no more"),
        ("gallery_object(text,integer,text)", "|| case when p_number < 1000 then lpad(p_number::text, 3, '0') else p_number::text end || '.jpg'",
         "must name a photo with three digits, and with four from photo 1000 on"),
        (reserve, caller, "must be for photographers and admins"),
        (reserve, "select a.* into album from public.gallery_albums a where a.id = p_album for update;", "must lock the album whose numbers it gives out"),
        (reserve, "if album.published_at is null and public.gallery_editor(album.created_by) is not true " + forbidden,
         "must add to a draft only for whoever may change it"),
        (reserve, "or jsonb_array_length(p_photos) not between 1 and 20 or exists (select 1 from jsonb_array_elements(p_photos) as photo(item)",
         "must give out twenty numbers at most"),
        (reserve, "or (photo.item ->> 'full')::bigint > 41943040 or (photo.item ->> 'thumb')::bigint > 2097152) then raise exception 'gallery_invalid'",
         "must hold a photo to 40 MB and its small copy to 2 MB"),
        (reserve, "if album.next_number + wanted - 1 > 9999 then raise exception 'gallery_full'", "must stop at photo 9999"),
        (reserve, "where p.uploaded_by = auth.uid() and p.status = 'pending') + wanted > 60 then raise exception 'gallery_too_many_uploads'",
         "must hold a photographer to sixty photos on their way"),
        (reserve, "first_number := album.next_number; update public.gallery_albums a set next_number = first_number + wanted where a.id = p_album;",
         "must give each number once"),
        (reserve, "select p_album, first_number + photo.place::integer - 1, 'pending', auth.uid() from jsonb_array_elements(p_photos) with ordinality as photo(item, place);",
         "must keep each number as on its way, for the caller"),
        (reserve, "(photo.item ->> 'full')::bigint, 900, moment)", "must sign the full-size copy for its stated size, for fifteen minutes"),
        (reserve, "(photo.item ->> 'thumb')::bigint, 900, moment)", "must sign the small copy for its stated size, for fifteen minutes"),
        (confirm, caller, "must be for photographers and admins"),
        (confirm, "and ((p.number = any(p_arrived) and p.uploaded_by = auth.uid()) or (p.number = any(p_failed) and public.gallery_editor(p.uploaded_by)))) <> cardinality(named) then raise exception 'gallery_conflict'",
         "must take only numbers that are on their way: confirmed by whoever was given them, given up by them or an admin"),
        (confirm, "update public.gallery_photos p set status = 'ready' where p.album_id = p_album and p.number = any(p_arrived) and p.status = 'pending' and p.uploaded_by = auth.uid();",
         "must show only the caller's own photos that were on their way"),
        (confirm, "delete from public.gallery_photos p where p.album_id = p_album and p.number = any(p_failed) and p.status = 'pending' and public.gallery_editor(p.uploaded_by);",
         "must give up only numbers that never arrived"),
        (listed, caller, "must be for photographers and admins"),
        (listed, "if not found or (album.published_at is null and public.gallery_editor(album.created_by) is not true) then raise exception 'gallery_conflict'",
         "must not show somebody else's draft"),
        (listed, "from public.gallery_photos p where p.album_id = p_album and p.status = 'ready'), '[]'::jsonb)", "must list the photos that arrived, and no other"),
    ]
    for signature, needle, rule in rules:
        if bodies.get(signature, "").count(needle) != 1:
            problems.append(f"{UPLOADS}: {signature} {rule}")
    whole = re.sub(r"\s+", " ", scan.comments_removed)
    # The bucket's key is read in two places, both helpers, and its settings by the same two.
    for signature, text in bodies.items():
        reads_key = "decrypted_secret" in text or "vault." in text
        if reads_key != (signature in (signer, ready)):
            problems.append(f"{UPLOADS}: {signature} must not read the bucket's key" if reads_key
                            else f"{UPLOADS}: {signature} must read the bucket's key from the Vault")
        if ("public.gallery_storage " in text or "public.gallery_storage)" in text) != (signature in (signer, ready)):
            problems.append(f"{UPLOADS}: only the two helpers that sign and say whether uploading is set up may read the bucket's settings")
        if not re.search(r"\bsecurity definer set search_path = ''", text):
            problems.append(f"{UPLOADS}: {signature} must run as its owner with an empty search path")
        if re.search(r"\braise\s+(?:notice|warning|log|info|debug)\b", text):
            problems.append(f"{UPLOADS}: {signature} must not write to the log")
    # What each function writes. Nothing writes the settings, an account, or an album's details.
    writes = {reserve: {"update public.gallery_albums": 1, "insert into public.gallery_photos": 1, "delete from public.gallery_photos": 1},
              confirm: {"update public.gallery_photos": 1, "delete from public.gallery_photos": 1}}
    for signature, text in bodies.items():
        found = {}
        for verb, table in re.findall(r"\b(insert\s+into|update|delete\s+from)\s+(public\.[a-z_]+|vault\.[a-z_]+|auth\.[a-z_]+)", text):
            key = re.sub(r"\s+", " ", verb) + " " + table
            found[key] = found.get(key, 0) + 1
        if found != writes.get(signature, {}):
            problems.append(f"{UPLOADS}: {signature} writes in a way its contract does not name")
    if "set next_number = first_number + wanted where a.id = p_album;" in bodies.get(reserve, "") and re.search(
            r"update public\.gallery_albums a set (?!next_number = first_number \+ wanted where)", bodies.get(reserve, "")):
        problems.append(f"{UPLOADS}: {reserve} must change nothing of an album but its next number")
    for signature in (ready, signer, listed):
        if " stable security definer " not in bodies.get(signature, ""):
            problems.append(f"{UPLOADS}: {signature} reads; it must be STABLE")
    for signature in ("gallery_hmac(bytea,bytea)", "gallery_object(text,integer,text)"):
        if " immutable security definer " not in bodies.get(signature, ""):
            problems.append(f"{UPLOADS}: {signature} computes from what it is given; it must be IMMUTABLE")
    # No settings and no key are written while installing.
    if re.search(r"\binsert\s+into\s+public\.gallery_storage\b|\bvault\.create_secret\b|\bvault\.update_secret\b", whole):
        problems.append(f"{UPLOADS}: installing must set no bucket and no key")


# 0021: removing a photo, and an album's photo credit. Two helpers (the second signs, and reads
# the bucket's key), two calls for photographers, and four released functions replaced: the two
# that draw an album gain its credit, saving an album takes one, and an album's photos say which
# the caller may remove. One new state for a photo, one new column for an album, and the audit
# trigger of an album's details drawn again with the credit in it.
REMOVAL_CONTRACT = {
    "helpers": {"gallery_album_credit(uuid)", "gallery_delete_url(text,integer,timestamptz)"},
    "invoker": set(),
    "calls": {"remove_gallery_photos(uuid,integer[])", "forget_gallery_photos(uuid,integer[])"},
    "replaced": {"gallery_album_json(uuid)": "definer", "gallery_album_managed(uuid)": "definer",
                 "save_gallery_album(uuid,timestamptz,jsonb)": "definer", "list_gallery_photos(uuid)": "definer"},
    "ddl": (
        r"alter table public\.gallery_photos drop constraint gallery_photos_status_check",
        r"alter table public\.gallery_photos add constraint gallery_photos_status_check check \(status in \('pending','ready','removed'\)\)",
        r"alter table public\.gallery_albums add column credit text check \(char_length\(credit\) between 1 and 120\)",
        r"drop trigger audit_gallery_albums on public\.gallery_albums",
        r"create trigger audit_gallery_albums after update on public\.gallery_albums for each row when "
        r"\(\(old\.title, old\.competition, old\.played_on, old\.cover_number, old\.published_at, old\.credit\) is distinct from "
        r"\(new\.title, new\.competition, new\.played_on, new\.cover_number, new\.published_at, new\.credit\)\) execute function public\.audit_row\(\)",
    ),
}


def removal_checks(scan, problems):
    """What 0021 must hold to: a photo is removed by whoever uploaded it or by an admin, and by
    nobody else; it is hidden before its files are deleted, and the removal is written down; a
    link deletes one photo's one object, for a short time; a published album keeps a photo; and
    what was released keeps its rules where its body is replaced."""
    bodies = {}
    for start, end, statement in statements(scan):
        function = matches(FUNCTION, statement)
        if function:
            bodies[function_signature(function[1], function[2], declaration=True)] = re.sub(
                r"\s+", " ", scan.comments_removed[start:end])
    forbidden = "then raise exception 'gallery_forbidden' using errcode = '42501'; end if;"
    conflict = "then raise exception 'gallery_conflict' using errcode = 'P0001'; end if;"
    caller = "if auth.uid() is null or public.is_photographer() is not true " + forbidden
    signer, credit = "gallery_delete_url(text,integer,timestamptz)", "gallery_album_credit(uuid)"
    remove, forget = "remove_gallery_photos(uuid,integer[])", "forget_gallery_photos(uuid,integer[])"
    json, managed, save, listed = ("gallery_album_json(uuid)", "gallery_album_managed(uuid)", "save_gallery_album(uuid,timestamptz,jsonb)",
                                   "list_gallery_photos(uuid)")
    secret = "from vault.decrypted_secrets v where v.name = 'calblue_gallery_storage_secret'"
    draft = "if not found or (album.published_at is null and public.gallery_editor(album.created_by) is not true) " + conflict
    locked = "select a.* into album from public.gallery_albums a where a.id = p_album for update;"
    named = ("or cardinality(p_numbers) not between 1 and 20 or exists (select 1 from unnest(p_numbers) as given(number) "
             "where given.number is null or given.number not between 1 and 9999) "
             "or (select count(distinct given.number) from unnest(p_numbers) as given(number)) <> cardinality(p_numbers) then raise exception 'gallery_invalid'")
    rules = [
        (signer, "select v.decrypted_secret into secret " + secret + ";", "must read the bucket's key from the Vault, by its name"),
        (signer, "if settings.endpoint is null or secret is null or secret = '' then raise exception 'gallery_storage_missing'",
         "must refuse while the bucket or its key is not set"),
        (signer, "if p_object is null or p_object !~ '^gallery/[a-z0-9]+(-[a-z0-9]+)*/(thumb|full)/[0-9]{3,4}[.]jpg$' or p_seconds is null",
         "must sign for a photo of the gallery, and nothing else in the bucket"),
        (signer, "or p_seconds is null or p_seconds not between 1 and 3600 or p_at is null or not isfinite(p_at) then", "must sign for an hour at most"),
        (signer, "|| '&X-Amz-SignedHeaders=host';", "must sign the bucket's address with the link, and no other header"),
        (signer, "canonical := 'DELETE' || line || path || line || query || line || 'host:' || regexp_replace(settings.endpoint, '^https?://', '') || line "
                 "|| line || 'host' || line || 'UNSIGNED-PAYLOAD';", "must sign a DELETE of that one object"),
        (signer, "signing := public.gallery_hmac(convert_to('AWS4' || secret, 'UTF8'), convert_to(day, 'UTF8'));",
         "must derive the signing key as Signature Version 4 says"),
        (signer, "return settings.endpoint || path || '?' || query || '&X-Amz-Signature=' || encode(public.gallery_hmac(signing, convert_to(to_sign, 'UTF8')), 'hex');",
         "must hand out the link with its signature, and nothing else"),
        (credit, "select coalesce(a.credit, ( select string_agg(named.name, ', ' order by named.first_number)", "must give what the album says, or else the uploaders' names"),
        (credit, "where p.album_id = a.id and p.status = 'ready' group by 1) named where named.name is not null))",
         "must name only whoever uploaded a photo the album shows"),
        (remove, caller, "must be for photographers and admins"),
        (remove, locked, "must lock the album whose photos it hides"),
        (remove, draft, "must not reach into somebody else's draft"),
        (remove, named, "must take one to twenty numbers, each once"),
        (remove, "where p.album_id = p_album and p.number = any(p_numbers) and p.status in ('ready','removed')) <> cardinality(p_numbers) " + conflict,
         "must take only photos that are shown, or whose removal was started"),
        (remove, "where p.album_id = p_album and p.number = any(p_numbers) and public.gallery_editor(p.uploaded_by) is not true) " + forbidden,
         "must remove a photo only for whoever uploaded it, or an admin"),
        (remove, "if album.published_at is not null and not exists (select 1 from public.gallery_photos p where p.album_id = p_album "
                 "and p.status = 'ready' and p.number <> all(p_numbers)) then raise exception 'gallery_last_photo'", "must leave a published album a photo"),
        (remove, "insert into public.audit_log (actor_id, action, table_name, row_id, before) select auth.uid(), 'delete', 'gallery_photos', "
                 "p.album_id::text || '/' || p.number, to_jsonb(p) || jsonb_build_object('slug', album.slug) from public.gallery_photos p "
                 "where p.album_id = p_album and p.number = any(p_numbers) and p.status = 'ready';", "must write down who removed which photo"),
        (remove, "update public.gallery_photos p set status = 'removed' where p.album_id = p_album and p.number = any(p_numbers) and p.status = 'ready';",
         "must hide the photos it was asked to remove, and no other"),
        (remove, "if album.cover_number = any(p_numbers) then update public.gallery_albums a set cover_number = null, "
                 "updated_at = greatest(clock_timestamp(), album.updated_at + interval '1 microsecond') where a.id = p_album; end if;",
         "must let an album whose cover goes show its first photo, as a change of the album"),
        (remove, "'full', public.gallery_delete_url(public.gallery_object(album.slug, given.number, 'full'), 900, moment),",
         "must sign the deletion of the full-size copy, for fifteen minutes"),
        (remove, "'thumb', public.gallery_delete_url(public.gallery_object(album.slug, given.number, 'thumb'), 900, moment)) order by given.number)",
         "must sign the deletion of the small copy, for fifteen minutes"),
        (forget, caller, "must be for photographers and admins"),
        (forget, locked, "must lock the album whose rows it drops"),
        (forget, draft, "must not reach into somebody else's draft"),
        (forget, named, "must take one to twenty numbers, each once"),
        (forget, "where p.album_id = p_album and p.number = any(p_numbers) and p.status = 'removed' and public.gallery_editor(p.uploaded_by)) "
                 "<> cardinality(p_numbers) " + conflict, "must take only photos whose removal was started, from whoever may remove them"),
        (forget, "delete from public.gallery_photos p where p.album_id = p_album and p.number = any(p_numbers) and p.status = 'removed' "
                 "and public.gallery_editor(p.uploaded_by);", "must drop only rows whose removal was started"),
        (json, "'photos', (select count(*) from public.gallery_photos p where p.album_id = a.id and p.status = 'ready')",
         "must count the photos that are shown, and no other"),
        (json, "'credit', public.gallery_album_credit(a.id),", "must say who the photos are by"),
        (managed, "'can_edit', not a.legacy and public.gallery_editor(a.created_by), 'credit_written', a.credit)",
         "must offer no change to an album of before, and say what credit was written by hand"),
        (save, caller, "must be for photographers and admins"),
        (save, "select a.* into previous from public.gallery_albums a where a.id = p_album for update;", "must lock the album it changes"),
        (save, "if previous.legacy or public.gallery_editor(previous.created_by) is not true " + forbidden,
         "must ask for the right to that album, and leave the albums of before alone"),
        (save, "if previous.updated_at is distinct from p_expected_updated_at " + conflict, "must refuse an album that changed since the caller read it"),
        (save, "values (candidate, new_title, new_competition, new_day, new_credit, auth.uid()) returning id into saved_id;",
         "must create the album as the caller's own, unpublished"),
        (save, "where a.created_by = auth.uid() and a.published_at is null) >= 20 then raise exception 'gallery_limit'",
         "must hold a photographer to twenty drafts"),
        (save, "where p.album_id = p_album and p.number = new_cover and p.status = 'ready') then raise exception 'gallery_invalid'",
         "must take as cover only a photo of that album that is shown"),
        (save, "if new_day > (now() at time zone 'America/Los_Angeles')::date + 1 then raise exception 'gallery_invalid'",
         "must refuse a day that is still to come"),
        (save, "where given.name not in ('title','competition','played_on','cover','credit'))", "must take the five details it knows, and no other"),
        (save, "or char_length(new_credit) > 120 or new_credit ~ '[[:cntrl:]]' or day_text", "must hold a credit to 120 characters of plain text"),
        (save, "credit = case when p_details ? 'credit' then new_credit else a.credit end,", "must leave the credit alone unless one is sent"),
        (listed, caller, "must be for photographers and admins"),
        (listed, draft.replace(" " + conflict, " then raise exception 'gallery_conflict'"), "must not show somebody else's draft"),
        (listed, "'removable', public.gallery_editor(p.uploaded_by)) order by p.number) from public.gallery_photos p where p.album_id = p_album "
                 "and p.status = 'ready'), '[]'::jsonb)", "must list the photos that are shown, and say which the caller may remove"),
        (listed, "where p.album_id = p_album and p.status = 'removed' and public.gallery_editor(p.uploaded_by)), '[]'::jsonb));",
         "must name an unfinished removal only to whoever may finish it"),
    ]
    for signature, needle, rule in rules:
        if bodies.get(signature, "").count(needle) != 1:
            problems.append(f"{REMOVAL}: {signature} {rule}")
    # The caller, the album and the right to each photo are checked, in that order, before anything is written.
    for signature in (remove, forget):
        body = bodies.get(signature, "")
        order = [body.find(needle) for needle in (caller, locked, draft)]
        written = [found.start() for found in re.finditer(r"\b(?:insert into|update|delete from) public\.", body)]
        if -1 not in order and (order != sorted(order) or not written or min(written) < order[-1]):
            problems.append(f"{REMOVAL}: {signature} must check the caller and the album before it writes")
    remove_body = bodies.get(remove, "")
    right = remove_body.find("public.gallery_editor(p.uploaded_by) is not true) " + forbidden)
    hidden = remove_body.find("update public.gallery_photos p set status = 'removed'")
    if -1 not in (right, hidden) and not right < remove_body.find("raise exception 'gallery_last_photo'") < remove_body.find("insert into public.audit_log") < hidden:
        problems.append(f"{REMOVAL}: {remove} must ask for the right to each photo, then leave a published album a photo, then write the removal down, then hide")
    # The bucket's key is read by the signer alone; nothing writes to the log; everything runs as its owner.
    for signature, text in bodies.items():
        reads_key = "decrypted_secret" in text or "vault." in text or "public.gallery_storage " in text
        if reads_key != (signature == signer):
            problems.append(f"{REMOVAL}: {signature} must not read the bucket's key or its settings" if reads_key
                            else f"{REMOVAL}: {signature} must read the bucket's key from the Vault")
        if not re.search(r"\bsecurity definer set search_path = ''", text):
            problems.append(f"{REMOVAL}: {signature} must run as its owner with an empty search path")
        if re.search(r"\braise\s+(?:notice|warning|log|info|debug)\b", text):
            problems.append(f"{REMOVAL}: {signature} must not write to the log")
    # What each function writes, and nothing else.
    writes = {remove: {"insert into public.audit_log": 1, "update public.gallery_photos": 1, "update public.gallery_albums": 1},
              forget: {"delete from public.gallery_photos": 1},
              save: {"insert into public.gallery_albums": 1, "update public.gallery_albums": 1}}
    for signature, text in bodies.items():
        found = {}
        for verb, table in re.findall(r"\b(insert\s+into|update|delete\s+from)\s+(public\.[a-z_]+|vault\.[a-z_]+|auth\.[a-z_]+)", text):
            key = re.sub(r"\s+", " ", verb) + " " + table
            found[key] = found.get(key, 0) + 1
        if found != writes.get(signature, {}):
            problems.append(f"{REMOVAL}: {signature} writes in a way its contract does not name")
    for signature in (credit, signer, json, managed, listed):
        if " stable security definer " not in bodies.get(signature, ""):
            problems.append(f"{REMOVAL}: {signature} reads; it must be STABLE")
    # No photo is removed, and no credit written, while installing.
    whole = re.sub(r"\s+", " ", scan.comments_removed)
    outside = re.sub(r"\$\$.*?\$\$", "", whole)
    if re.search(r"\b(?:insert\s+into|update|delete\s+from)\s+(?:public|vault|auth)\.", outside):
        problems.append(f"{REMOVAL}: installing must change no row")


# 0022: photos imported from a shared Drive folder. Three tables no API role can touch (the
# importer's token as its SHA-256, the imports that were asked for, and the files of Drive an
# album holds), four helpers, three calls for photographers, and six calls the importer makes
# without an account: one that anyone may make and that says only whether an import waits, and
# five that check the importer's token before anything else. It replaces nothing that was released.
IMPORT_CONTRACT = {
    "helpers": {"gallery_importer_ok(text)", "gallery_import_ready()", "gallery_import_allowed(uuid,uuid)", "gallery_imports_json(uuid)"},
    "invoker": set(),
    "calls": {"request_gallery_import(uuid,text,text)", "list_gallery_imports(uuid)", "stop_gallery_import(uuid)"},
    "open": {"gallery_import_waiting()", "claim_gallery_import(text)", "progress_gallery_import(text,uuid,integer,integer)",
             "reserve_gallery_import_photos(text,uuid,jsonb)", "confirm_gallery_import_photos(text,uuid,jsonb,integer[])",
             "finish_gallery_import(text,uuid,jsonb)"},
    "replaced": {},
    "ddl": (
        r"create table public\.gallery_importer \(.*\)",
        r"alter table public\.gallery_importer enable row level security",
        r"revoke all on table public\.gallery_importer from public, anon, authenticated",
        r"create table public\.gallery_imports \(.*\)",
        r"create index gallery_imports_album_idx on public\.gallery_imports \(album_id, created_at desc\)",
        r"create index gallery_imports_waiting_idx on public\.gallery_imports \(created_at\) where status in \('queued','running'\)",
        r"alter table public\.gallery_imports enable row level security",
        r"revoke all on table public\.gallery_imports from public, anon, authenticated",
        r"create table public\.gallery_import_files \(.*\)",
        r"alter table public\.gallery_import_files enable row level security",
        r"revoke all on table public\.gallery_import_files from public, anon, authenticated",
    ),
}


def import_checks(scan, problems):
    """What 0022 must hold to: only the importer's token opens the importer's calls, and the
    database keeps that token as a hash; only whoever may add photos to an album asks for an
    import into it; the importer puts photos in the name of whoever asked, while that account
    may still add to the album, within the limits a photographer's browser has; a file of Drive
    is put into an album once; and an import that was stopped stays stopped."""
    bodies = {}
    for start, end, statement in statements(scan):
        function = matches(FUNCTION, statement)
        if function:
            bodies[function_signature(function[1], function[2], declaration=True)] = re.sub(
                r"\s+", " ", scan.comments_removed[start:end])
    forbidden = "then raise exception 'gallery_forbidden' using errcode = '42501'; end if;"
    conflict = "then raise exception 'gallery_conflict' using errcode = 'P0001'; end if;"
    caller = "if auth.uid() is null or public.is_photographer() is not true " + forbidden
    token = "if public.gallery_importer_ok(p_token) is not true " + forbidden
    draft = "if not found or (album.published_at is null and public.gallery_editor(album.created_by) is not true) " + conflict
    ok, ready, allowed, shown = ("gallery_importer_ok(text)", "gallery_import_ready()", "gallery_import_allowed(uuid,uuid)",
                                 "gallery_imports_json(uuid)")
    request, listed, stop = "request_gallery_import(uuid,text,text)", "list_gallery_imports(uuid)", "stop_gallery_import(uuid)"
    waiting, claim, progress = "gallery_import_waiting()", "claim_gallery_import(text)", "progress_gallery_import(text,uuid,integer,integer)"
    reserve, confirm, finish = ("reserve_gallery_import_photos(text,uuid,jsonb)", "confirm_gallery_import_photos(text,uuid,jsonb,integer[])",
                                "finish_gallery_import(text,uuid,jsonb)")
    importer = (claim, progress, reserve, confirm, finish)
    stale = "(i.status = 'running' and coalesce(i.seen_at, i.started_at) < now() - interval '10 minutes')"
    at_work = "if not found or job.status <> 'running' " + conflict
    rules = [
        (ok, "select p_token is not null and char_length(p_token) between 32 and 200 and exists (select 1 from public.gallery_importer g "
             "where g.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex'))", "must hold a token against the hash the database keeps, and nothing else"),
        (ready, "select exists (select 1 from public.gallery_importer) and public.gallery_storage_ready()",
         "must say whether the importer's token and the bucket are set, and no more"),
        (allowed, "where p.id = p_account and p.roles && array['photographer','admin'] and (a.published_at is not null or 'admin' = any(p.roles) or a.created_by = p.id))",
         "must hold an account to the rule a photographer's browser is held to"),
        (shown, "'can_stop', i.status in ('queued','running') and public.gallery_editor(i.requested_by)) as item",
         "must let an import be stopped by whoever asked for it and by an admin"),
        (shown, "where i.album_id = p_album order by i.created_at desc limit 5) as one", "must show one album's imports, five at most"),
        (request, caller, "must be for photographers and admins"),
        (request, "or p_folder is null or p_folder !~ '^[A-Za-z0-9_-]{10,100}$' or (p_resource_key is not null and p_resource_key !~ '^[A-Za-z0-9_-]{1,100}$') then raise exception 'gallery_invalid'",
         "must take a folder's id and a resource key, and nothing that could be an address"),
        (request, "if public.gallery_import_ready() is not true then raise exception 'gallery_storage_missing'", "must refuse while importing is not set up"),
        (request, "select a.* into album from public.gallery_albums a where a.id = p_album for update;", "must lock the album it asks for"),
        (request, draft, "must not import into somebody else's draft"),
        (request, "if exists (select 1 from public.gallery_imports i where i.album_id = p_album and i.status in ('queued','running')) then raise exception 'gallery_import_busy'",
         "must hold an album to one import at a time"),
        (request, "where i.requested_by = auth.uid() and i.status in ('queued','running')) >= 3 then raise exception 'gallery_too_many_imports'",
         "must hold an account to three imports at a time"),
        (request, "insert into public.gallery_imports (album_id, requested_by, folder, resource_key) values (p_album, auth.uid(), p_folder, p_resource_key);",
         "must keep the import in the caller's name"),
        (listed, caller, "must be for photographers and admins"),
        (listed, draft, "must not show the imports of somebody else's draft"),
        (stop, caller, "must be for photographers and admins"),
        (stop, "if public.gallery_editor(job.requested_by) is not true " + forbidden, "must be for whoever asked for the import, and for admins"),
        (stop, "if job.status in ('queued','running') then update public.gallery_imports i set status = 'stopped', finished_at = now() where i.id = p_import; end if;",
         "must stop an import that waits or is at work, and change no other"),
        (waiting, "select exists (select 1 from public.gallery_imports i where i.status = 'queued' or " + stale + ")",
         "must say whether an import waits, and nothing else"),
        (claim, "where i.status = 'queued' or " + stale + " order by i.created_at limit 1 for update skip locked;",
         "must take the import that has waited longest, or one that has not been heard of for ten minutes"),
        (claim, "if public.gallery_import_allowed(job.requested_by, job.album_id) is not true then update public.gallery_imports i "
                "set status = 'failed', problem = 'not_allowed', finished_at = now() where i.id = job.id; continue; end if;",
         "must fail an import whose asker may no longer add photos to the album"),
        (progress, "if job.status = 'running' then update public.gallery_imports i set found = p_found, already = p_already, seen_at = now() where i.id = p_import; end if;",
         "must change only an import that is at work"),
        (reserve, at_work, "must give numbers only to an import that is at work"),
        (reserve, "select a.* into album from public.gallery_albums a where a.id = job.album_id for update;", "must lock the album whose numbers it gives out"),
        (reserve, "if public.gallery_import_allowed(job.requested_by, job.album_id) is not true then raise exception 'gallery_import_not_allowed'",
         "must give numbers only while the asker may add photos to the album"),
        (reserve, "join public.gallery_import_files f on f.album_id = job.album_id and f.file_id = photo.item ->> 'file') " + conflict,
         "must not put a file into an album that holds it"),
        (reserve, "or jsonb_array_length(p_photos) not between 1 and 20 or exists (select 1 from jsonb_array_elements(p_photos) as photo(item)",
         "must give out twenty numbers at most"),
        (reserve, "or (photo.item ->> 'full')::bigint > 41943040 or (photo.item ->> 'thumb')::bigint > 2097152)",
         "must hold a photo to 40 MB and its small copy to 2 MB"),
        (reserve, "if album.next_number + wanted - 1 > 9999 then raise exception 'gallery_full'", "must stop at photo 9999"),
        (reserve, "where p.uploaded_by = job.requested_by and p.status = 'pending') + wanted > 60 then raise exception 'gallery_too_many_uploads'",
         "must hold the asker to sixty photos on their way"),
        (reserve, "first_number := album.next_number; update public.gallery_albums a set next_number = first_number + wanted where a.id = job.album_id;",
         "must give each number once"),
        (reserve, "select job.album_id, first_number + photo.place::integer - 1, 'pending', job.requested_by from jsonb_array_elements(p_photos) with ordinality as photo(item, place);",
         "must keep each number as on its way, in the asker's name"),
        (reserve, "(photo.item ->> 'full')::bigint, 900, moment)", "must sign the full-size copy for its stated size, for fifteen minutes"),
        (reserve, "(photo.item ->> 'thumb')::bigint, 900, moment)", "must sign the small copy for its stated size, for fifteen minutes"),
        (confirm, "if job.status <> 'running' then delete from public.gallery_photos p where p.album_id = job.album_id and p.number = any(named) "
                  "and p.status = 'pending' and p.uploaded_by = job.requested_by; return jsonb_build_object('status', job.status, 'added', job.added); end if;",
         "must show nothing more for an import that is no longer at work, and give its numbers up"),
        (confirm, "where p.album_id = job.album_id and p.status = 'pending' and p.uploaded_by = job.requested_by and p.number = any(named)) <> cardinality(named) " + conflict,
         "must take only numbers that the asker was given and that are on their way"),
        (confirm, "into twice from jsonb_array_elements(p_arrived) as photo(item) join public.gallery_import_files f on f.album_id = job.album_id and f.file_id = photo.item ->> 'file';",
         "must find the files the album came to hold meanwhile"),
        (confirm, "update public.gallery_photos p set status = 'ready' where p.album_id = job.album_id and p.number = any(arrived) and p.number <> all(twice) and p.status = 'pending' and p.uploaded_by = job.requested_by;",
         "must show only the asker's photos that were on their way, and no file twice"),
        (confirm, "insert into public.gallery_import_files (album_id, file_id, number, import_id) select job.album_id, photo.item ->> 'file', (photo.item ->> 'number')::integer, p_import "
                  "from jsonb_array_elements(p_arrived) as photo(item) on conflict (album_id, file_id) do nothing;",
         "must remember each file with the photo it became"),
        (confirm, "delete from public.gallery_photos p where p.album_id = job.album_id and p.number = any(p_failed || twice) and p.status = 'pending' and p.uploaded_by = job.requested_by;",
         "must give up only numbers that never arrived, or whose file the album holds"),
        (confirm, "update public.gallery_imports i set added = i.added + cardinality(arrived) - cardinality(twice), seen_at = now() where i.id = p_import;",
         "must count a photo once"),
        (finish, "if job.status <> 'running' then return jsonb_build_object('status', job.status); end if;", "must leave an import that was stopped as it is"),
        (finish, "or jsonb_typeof(p_result -> 'status') is distinct from 'string' or (p_result ->> 'status') not in ('done','failed')",
         "must end an import as done or as failed"),
        # Read with what follows it, so that a longer number is not taken for the limit.
        (finish, "or jsonb_typeof(p_result -> 'notes') is distinct from 'array' or jsonb_array_length(p_result -> 'notes') > 50 "
                 "or exists (select 1 from jsonb_array_elements(p_result -> 'notes') as note(item)", "must keep fifty notes at most"),
    ]
    for signature, needle, rule in rules:
        if bodies.get(signature, "").count(needle) != 1:
            problems.append(f"{IMPORTS}: {signature} {rule}")
    # The importer's five calls check its token before anything else.
    for signature in importer:
        if not re.search(r"\bbegin " + re.escape(token), bodies.get(signature, "")):
            problems.append(f"{IMPORTS}: {signature} must check the importer's token before anything else")
    whole = re.sub(r"\s+", " ", scan.comments_removed)
    for signature, text in bodies.items():
        # The token's hash is read in two places, both helpers. No function reads the bucket's key itself.
        if ("public.gallery_importer " in text or "public.gallery_importer)" in text) != (signature in (ok, ready)):
            problems.append(f"{IMPORTS}: only the two helpers that hold a token against its hash and say whether importing is set up may read the importer's row")
        if "decrypted_secret" in text or "vault." in text:
            problems.append(f"{IMPORTS}: {signature} must not read the bucket's key")
        if not re.search(r"\bsecurity definer set search_path = ''", text):
            problems.append(f"{IMPORTS}: {signature} must run as its owner with an empty search path")
        if re.search(r"\braise\s+(?:notice|warning|log|info|debug)\b", text):
            problems.append(f"{IMPORTS}: {signature} must not write to the log")
        # A call a visitor can reach never reads who is signed in: the importer has no account.
        if signature in importer + (waiting,) and re.search(r"\bauth\.uid\s*\(", text):
            problems.append(f"{IMPORTS}: {signature} must not ask who is signed in")
    # What each function writes. Nothing writes the importer's row, an account, or an album's details.
    writes = {request: {"insert into public.gallery_imports": 1},
              stop: {"update public.gallery_imports": 1},
              claim: {"update public.gallery_imports": 2},
              progress: {"update public.gallery_imports": 1},
              reserve: {"delete from public.gallery_photos": 1, "update public.gallery_albums": 1, "insert into public.gallery_photos": 1,
                        "update public.gallery_imports": 1},
              confirm: {"update public.gallery_photos": 1, "insert into public.gallery_import_files": 1, "delete from public.gallery_photos": 2,
                        "update public.gallery_imports": 1},
              finish: {"update public.gallery_imports": 1}}
    for signature, text in bodies.items():
        found = {}
        for verb, table in re.findall(r"\b(insert\s+into|update|delete\s+from)\s+(public\.[a-z_]+|vault\.[a-z_]+|auth\.[a-z_]+)", text):
            key = re.sub(r"\s+", " ", verb) + " " + table
            found[key] = found.get(key, 0) + 1
        if found != writes.get(signature, {}):
            problems.append(f"{IMPORTS}: {signature} writes in a way its contract does not name")
    if re.search(r"update public\.gallery_albums a set (?!next_number = first_number \+ wanted where)", bodies.get(reserve, "")):
        problems.append(f"{IMPORTS}: {reserve} must change nothing of an album but its next number")
    for signature in (ok, ready, allowed, shown, listed, waiting):
        if " stable security definer " not in bodies.get(signature, ""):
            problems.append(f"{IMPORTS}: {signature} reads; it must be STABLE")
    # No token is set while installing.
    if re.search(r"\binsert\s+into\s+public\.gallery_importer\b|\bupdate\s+public\.gallery_importer\b", whole):
        problems.append(f"{IMPORTS}: installing must set no token")


TRIGGER_CONTRACT = {
    "helpers": {"gallery_import_start()"},
    "invoker": set(),
    "calls": set(),
    "replaced": {"request_gallery_import(uuid,text,text)": "definer"},
    "ddl": (
        r"create schema gallery_http",
        r"revoke all on schema gallery_http from public, anon, authenticated",
        r"create extension http with schema gallery_http",
        r"create table public\.gallery_import_trigger \(.*\)",
        r"alter table public\.gallery_import_trigger enable row level security",
        r"revoke all on table public\.gallery_import_trigger from public, anon, authenticated",
    ),
}


def trigger_checks(scan, problems):
    """What 0023 must hold to: asking for an import keeps every rule it had, and starts the
    importer only once the import is kept; the importer is started with the token from the
    Vault, at the address the database holds, by a function no API role can call, with an
    extension no API role can use; the token goes into that one request's header and nowhere
    else; and nothing about starting the importer can make asking for an import fail."""
    bodies = {}
    for start, end, statement in statements(scan):
        function = matches(FUNCTION, statement)
        if function:
            bodies[function_signature(function[1], function[2], declaration=True)] = re.sub(
                r"\s+", " ", scan.comments_removed[start:end])
    forbidden = "then raise exception 'gallery_forbidden' using errcode = '42501'; end if;"
    conflict = "then raise exception 'gallery_conflict' using errcode = 'P0001'; end if;"
    request, begin = "request_gallery_import(uuid,text,text)", "gallery_import_start()"
    rules = [
        # Asking for an import: the rules of 0022, each as it was.
        (request, "begin if auth.uid() is null or public.is_photographer() is not true " + forbidden, "must be for photographers and admins, and ask that first"),
        (request, "or p_folder is null or p_folder !~ '^[A-Za-z0-9_-]{10,100}$' or (p_resource_key is not null and p_resource_key !~ '^[A-Za-z0-9_-]{1,100}$') then raise exception 'gallery_invalid'",
         "must take a folder's id and a resource key, and nothing that could be an address"),
        (request, "if public.gallery_import_ready() is not true then raise exception 'gallery_storage_missing'", "must refuse while importing is not set up"),
        (request, "select a.* into album from public.gallery_albums a where a.id = p_album for update;", "must lock the album it asks for"),
        (request, "if not found or (album.published_at is null and public.gallery_editor(album.created_by) is not true) " + conflict, "must not import into somebody else's draft"),
        (request, "if exists (select 1 from public.gallery_imports i where i.album_id = p_album and i.status in ('queued','running')) then raise exception 'gallery_import_busy'",
         "must hold an album to one import at a time"),
        (request, "where i.requested_by = auth.uid() and i.status in ('queued','running')) >= 3 then raise exception 'gallery_too_many_imports'",
         "must hold an account to three imports at a time"),
        (request, "insert into public.gallery_imports (album_id, requested_by, folder, resource_key) values (p_album, auth.uid(), p_folder, p_resource_key); "
                  "perform public.gallery_import_start(); return public.gallery_imports_json(p_album); end $$",
         "must keep the import in the caller's name, then start the importer, then answer as before"),
        # Starting the importer.
        (begin, "begin select t.* into target from public.gallery_import_trigger t; if not found then return null; end if;", "must send nothing while no address is set"),
        (begin, "select v.decrypted_secret into secret from vault.decrypted_secrets v where v.name = 'calblue_gallery_import_trigger_token'; "
                "if secret is null or secret = '' then return null; end if;", "must read the token from the Vault, and send nothing without one"),
        (begin, "perform gallery_http.http_set_curlopt('CURLOPT_TIMEOUT_MS', '4000');", "must wait four seconds at most"),
        (begin, "from gallery_http.http(('POST', target.url, array[gallery_http.http_header('Authorization', 'Bearer ' || secret),",
         "must send the token in the request's header, to the address the database holds"),
        (begin, "'application/json', jsonb_build_object('ref', target.ref)::text)::gallery_http.http_request) h; exception when others then answer := 0; end;",
         "must name the branch and nothing else, and take a request that fails for one that was not answered"),
        (begin, "answer := coalesce(answer, 0); update public.gallery_import_trigger t set asked_at = now(), answered = answer where t.only_row; return answer; "
                "exception when others then return 0; end $$", "must write the answer down, and raise nothing"),
    ]
    for signature, needle, rule in rules:
        if bodies.get(signature, "").count(needle) != 1:
            problems.append(f"{TRIGGER}: {signature} {rule}")
    asked, started = bodies.get(request, ""), bodies.get(begin, "")
    # The importer is started once, and nothing else of asking knows how.
    if asked.count("gallery_import_start") != 1 or re.search(r"\bvault\.|decrypted_secret|\bgallery_http\.|\bextensions\.|gallery_import_trigger\b", asked):
        problems.append(f"{TRIGGER}: {request} must start the importer once, through the helper, and read neither the token nor the address itself")
    # The token is read once and used once.
    if len(re.findall(r"\bsecret\b", started)) != 5 or started.count("decrypted_secret") != 2 or started.count("gallery_http.http(") != 1:
        problems.append(f"{TRIGGER}: {begin} must use the token for the one request's header and for nothing else")
    if re.findall(r"\breturn ([^;]+);", started) != ["null", "null", "answer", "0"]:
        problems.append(f"{TRIGGER}: {begin} must answer with nothing but null, the HTTP status, or 0")
    if re.search(r"\braise\b", started):
        problems.append(f"{TRIGGER}: {begin} must raise nothing and write nothing to the log")
    for signature, text in bodies.items():
        if not re.search(r"\bsecurity definer set search_path = ''", text):
            problems.append(f"{TRIGGER}: {signature} must run as its owner with an empty search path")
        if re.search(r"\braise\s+(?:notice|warning|log|info|debug)\b", text):
            problems.append(f"{TRIGGER}: {signature} must not write to the log")
    writes = {request: {"insert into public.gallery_imports": 1}, begin: {"update public.gallery_import_trigger": 1}}
    for signature, text in bodies.items():
        found = {}
        for verb, table in re.findall(r"\b(insert\s+into|update|delete\s+from)\s+(public\.[a-z_]+|vault\.[a-z_]+|auth\.[a-z_]+)", text):
            key = re.sub(r"\s+", " ", verb) + " " + table
            found[key] = found.get(key, 0) + 1
        if found != writes.get(signature, {}):
            problems.append(f"{TRIGGER}: {signature} writes in a way its contract does not name")
    # Neither the address nor the token is set while installing.
    whole = re.sub(r"\s+", " ", scan.comments_removed)
    if re.search(r"\binsert\s+into\s+public\.gallery_import_trigger\b|\bvault\.create_secret\b|\bvault\.update_secret\b|\binsert\s+into\s+vault\.", whole):
        problems.append(f"{TRIGGER}: installing must set no address and no token")


# 0024: two private helpers and the bodies of five released functions. A waiter waits for a team:
# a full team takes waiters while the session has room elsewhere, a place in another club's team
# goes to that team's first waiter, and the club's own teams share one line. No table, no column,
# no privilege. Adding a name (0013) and the admins' functions are not in it.
WAITING_CONTRACT = {
    "helpers": {"session_wait_seat(uuid,uuid,boolean)", "session_wait_position(uuid)"},
    "invoker": set(),
    "calls": set(),
    "replaced": {"promote_from_waitlist(uuid)": "definer", "session_seat(uuid,uuid,uuid)": "definer",
                 "session_sign_up_result(uuid)": "definer", "session_my_sign_ups(uuid,text)": "definer",
                 "session_detail(uuid,text)": "definer"},
    "ddl": (),
}


def waiting_checks(scan, problems):
    """What 0024 must hold to: a waiter is seated only where they wait (another club's team: that
    team; the club's own: any of its own; a name never in the club's own); the earliest waiter who
    has a seat is moved in first; a session without teams moves its line as released; nobody is
    taken off a list; and what the pages are answered keeps a seat's team apart from a wait's."""
    bodies = {}
    for start, end, statement in statements(scan):
        function = matches(FUNCTION, statement)
        if function:
            bodies[function_signature(function[1], function[2], declaration=True)] = re.sub(
                r"\s+", " ", scan.comments_removed[start:end])
    where, number = "session_wait_seat(uuid,uuid,boolean)", "session_wait_position(uuid)"
    queue, seat = "promote_from_waitlist(uuid)", "session_seat(uuid,uuid,uuid)"
    answer, mine, page = "session_sign_up_result(uuid)", "session_my_sign_ups(uuid,text)", "session_detail(uuid,text)"
    seated = "(select count(*) from public.game_registrations r where r.session_team_id = t.id and r.status = 'registered' and r.participation in ('player','keeper'))"
    told = ("'waitlist_position', public.session_wait_position(r.id), 'team_id', case when r.status = 'registered' then r.session_team_id end, "
            "'waiting_team_id', case when r.status = 'waitlisted' then r.session_team_id end,")
    line_first = "while public.promote_from_waitlist(p_session) is not null loop null; end loop;"
    rules = (
        # Where a waiter would sit now.
        (where, "when asked.id is null then public.session_team_for(p_session, p_named)", 1,
         "must give a waiter without a team the team 0013 gives"),
        (where, "when asked.outside then ( select t.id from public.session_teams t where t.id = asked.id and " + seated + " < t.capacity)", 1,
         "must seat a waiter of another club's team in that team, and only while it has a free place"),
        (where, "when p_named then null", 1, "must never seat a name in a team of the club's own"),
        (where, "where t.game_id = p_session and not t.outside and held.taken < t.capacity order by (t.id <> asked.id), t.capacity - held.taken desc, t.slot, t.created_at, t.id limit 1", 1,
         "must seat a waiter of the club's own teams in the team asked for first, else in another of the club's own that has a place"),
        (where, "left join public.session_teams asked on asked.id = given.team and asked.game_id = p_session", 1,
         "must take a team for the waiter's only when it is a team of this session"),
        # A waiter's number.
        (number, "select case when r.status = 'waitlisted' then (", 1, "must number waiters alone"),
        (number, "and (w.registered_at, w.id) < (r.registered_at, r.id)", 1, "must count the waiters who came before"),
        (number, "when mine.id is null then true when mine.outside then theirs.id is null or theirs.id = mine.id "
                 "else (theirs.id is not null and not theirs.outside) or (theirs.id is null and not exists ( "
                 "select 1 from public.session_guests sg where sg.player_id = w.player_id))", 1,
         "must count the waiters of the same line: another club's team with those without a team, the club's own teams together with the accounts without one"),
        # The line moves.
        (queue, "if current_setting('transaction_isolation') <> 'read committed' then raise exception 'registration_requires_read_committed' using errcode = '0A000'; end if; "
                "perform pg_advisory_xact_lock(hashtextextended(p_game::text, 0));", 1, "must keep its isolation rule and its lock"),
        (queue, "if taken >= cap then return null; end if;", 1, "must never move anyone into a full session"),
        (queue, "if exists (select 1 from public.session_teams t where t.game_id = p_game) then", 1,
         "must keep its part for teams to sessions that have teams"),
        (queue, "order by r.registered_at, r.id for update of r skip locked loop target := public.session_wait_seat(p_game, waiter.session_team_id, waiter.named);", 1,
         "must ask each waiter's seat, the earliest waiter first"),
        (queue, "if target is not null then update public.game_registrations set status = 'registered', session_team_id = target where id = waiter.id and game_id = p_game "
                "and status = 'waitlisted' and participation in ('player','keeper') returning id into promoted; return promoted; end if;", 1,
         "must move in the first waiter who has a seat, into that seat, and one waiter a call"),
        (queue, "order by registered_at, id limit 1 for update skip locked;", 1, "must keep the released choice for a session without teams"),
        # Taking a place, or a place in a line.
        (seat, "named := exists (select 1 from public.session_guests sg where sg.player_id = p_player);", 1,
         "must know a name without an account from an account"),
        (seat, "if existing.id is not null and existing.status = 'waitlisted' and p_team is not null and existing.session_team_id is distinct from p_team then "
               "if public.session_sign_up_open(p_session) is not true then raise exception 'session_closed' using errcode = 'P0001'; end if; " + line_first, 1,
         "must let those who wait already go first when a waiter asks for another team, and only while sign-up is open"),
        (seat, "select count(*) into taken from public.game_registrations r where r.game_id = p_session and r.status = 'registered' "
               "and r.participation in ('player','keeper'); "
               "seat_team := case when game.capacity is null or taken < game.capacity then public.session_wait_seat(p_session, p_team, named) end; "
               "if seat_team is not null then "
               "update public.game_registrations r set status = 'registered', session_team_id = seat_team where r.id = existing.id;", 1,
         "must seat a waiter who asks for a team that has a place for them, and only while the session itself has room"),
        (seat, "registered_at = case when existing.session_team_id is null or (was_outside is false and team.outside is false) then r.registered_at else clock_timestamp() end", 1,
         "must keep a waiter's place in the line only where the old wait was for these places too"),
        (seat, line_first, 3, "must fill free places from the line before a newcomer or a waiter who changes is counted, and after a seated player has moved"),
        (seat, "update public.game_registrations r set session_team_id = p_team where r.id = existing.id; "
               "-- New in 0024: the place that was left may be one that somebody waits for. " + line_first + " end if; return existing.id;", 1,
         "must offer the place a seated player leaves to whoever waits for it"),
        (seat, "if taken < game.capacity then next_status := 'registered'; elsif game.waitlist_enabled then next_status := 'waitlisted'; "
               "else raise exception 'session_full' using errcode = 'P0001'; end if;", 1,
         "must keep the session's own limit, and its refusal where it keeps no waitlist"),
        (seat, "seat_team := case when next_status = 'registered' then public.session_wait_seat(p_session, p_team, named) end; "
               "if seat_team is not null then chosen := seat_team; elsif game.waitlist_enabled then next_status := 'waitlisted'; chosen := p_team; "
               "else raise exception 'session_team_full' using errcode = 'P0001'; end if;", 1,
         "must seat a sign-up for a team where a waiter for it would sit, else make it wait for that team, and refuse it where the session keeps no waitlist"),
        (seat, "if team_taken >= team.capacity then raise exception 'session_team_full' using errcode = 'P0001'; end if; "
               "update public.game_registrations r set session_team_id = p_team where r.id = existing.id;", 1,
         "must move a seated player as released: into a team with a place, and nowhere else"),
        (seat, "if has_teams and next_status = 'registered' and chosen is null then perform public.session_fill_teams(p_session); end if;", 1,
         "must give a team to a seated player who named none, as released"),
        # What the pages are answered.
        (answer, told, 1, "must answer the number of the waiter's own line, a seat's team as team_id alone, and the team waited for as waiting_team_id"),
        (mine, told, 1, "must answer the number of the waiter's own line, a seat's team as team_id alone, and the team waited for as waiting_team_id"),
        (mine, "and ((auth.uid() is not null and (pl.account_id = auth.uid() or pl.guardian_account_id = auth.uid())) or (p_device_hash is not null and exists "
               "(select 1 from public.session_guests sg where sg.player_id = pl.id and sg.device_hash = p_device_hash)))", 1,
         "must answer the caller's own sign-ups alone, as released"),
        (page, "'chinese_name', pl.chinese_name, 'team_id', r.session_team_id) order by r.registered_at, r.id), '[]'::jsonb) into waitlist", 1,
         "must list each waiter with the team that is waited for"),
        (page, "'team_id', case when r.status = 'registered' then r.session_team_id end, 'waiting_team_id', case when r.status = 'waitlisted' then r.session_team_id end, "
               "'photo_url', public.list_photo_url(pl.photo_url))", 1, "must tell those who run the session which team each waiter waits for"),
        (page, "staff := auth.uid() is not null and (public.is_admin() or public.manages_game(p_session));", 1,
         "must know those who run the session as released"),
        (page, "if staff then", 1, "must hand the roster to those who run the session alone"),
    )
    for signature, needle, wanted, rule in rules:
        if bodies.get(signature, "").count(needle) != wanted:
            problems.append(f"{WAITING}: {signature} {rule}")
    # Nothing in it takes a player off a list, and nothing in it writes money.
    for signature, body in bodies.items():
        if re.search(r"\bdelete\s+from\b|status\s*=\s*'cancelled'|public\.charges|public\.payments", body):
            problems.append(f"{WAITING}: {signature} must not take a player off a list or touch what anyone owes")
    # Only the line and the seat write, and only sign-ups.
    writes = {queue: {"update public.game_registrations": 2}, seat: {"update public.game_registrations": 4, "insert into public.game_registrations": 1}}
    for signature, body in bodies.items():
        found = {}
        for verb, table in re.findall(r"\b(insert\s+into|update|delete\s+from)\s+(public\.[a-z_]+|auth\.[a-z_]+)", body):
            key = re.sub(r"\s+", " ", verb) + " " + table
            found[key] = found.get(key, 0) + 1
        if found != writes.get(signature, {}):
            problems.append(f"{WAITING}: {signature} writes in a way its contract does not name")
    # A name is refused on the club's own lists by sign_up_by_name (0013), which this migration must leave alone.
    if "sign_up_by_name(uuid,text,uuid,text,uuid)" in bodies or "session_team_for(uuid,boolean)" in bodies or "session_fill_teams(uuid)" in bodies:
        problems.append(f"{WAITING}: adding a name, and the choice of a team for a seated player, stay as 0013 left them")


# 0025: one table, two private functions and two triggers on the albums. When what the site writes
# of a published album changes, the database starts the site's build: one request, with the token
# that starts the importer. No released function is replaced, and nothing is granted.
SITE_BUILD_CONTRACT = {
    "helpers": {"gallery_site_build_start()", "gallery_album_site_build()"},
    "invoker": set(),
    "calls": set(),
    "replaced": {},
    "ddl": (
        r"create table public\.gallery_site_build \(.*\)",
        r"alter table public\.gallery_site_build enable row level security",
        r"revoke all on table public\.gallery_site_build from public, anon, authenticated",
        r"create trigger gallery_albums_site_build after update on public\.gallery_albums for each row when "
        r"\(not new\.legacy and \(old\.published_at is not null or new\.published_at is not null\) and "
        r"\(old\.slug, old\.title, old\.competition, old\.played_on, old\.cover_number, old\.credit, old\.published_at is null\) is distinct from "
        r"\(new\.slug, new\.title, new\.competition, new\.played_on, new\.cover_number, new\.credit, new\.published_at is null\)\) "
        r"execute function public\.gallery_album_site_build\(\)",
        r"create trigger gallery_albums_site_build_deleted after delete on public\.gallery_albums for each row when "
        r"\(not old\.legacy and old\.published_at is not null\) execute function public\.gallery_album_site_build\(\)",
    ),
}


def site_build_checks(scan, problems):
    """What 0025 must hold to: the site's build is started with the token from the Vault, at the
    address the database holds, by a function no API role can call; the token goes into that one
    request's header and nowhere else; a build that was started less than a minute ago is not
    started again, nor one while another change is asking; and nothing about starting the build
    can make an album's change fail: both triggers run after the change, and what they run
    raises nothing."""
    bodies = {}
    for start, end, statement in statements(scan):
        function = matches(FUNCTION, statement)
        if function:
            bodies[function_signature(function[1], function[2], declaration=True)] = re.sub(
                r"\s+", " ", scan.comments_removed[start:end])
    begin, run = "gallery_site_build_start()", "gallery_album_site_build()"
    rules = [
        (begin, "begin select t.* into target from public.gallery_site_build t for update skip locked; if not found then return null; end if;",
         "must send nothing while no address is set, or while another change is asking"),
        (begin, "if target.answered between 200 and 299 and target.asked_at > now() - interval '60 seconds' then return null; end if;",
         "must not start a build again within a minute of one that was started"),
        (begin, "select v.decrypted_secret into secret from vault.decrypted_secrets v where v.name = 'calblue_gallery_import_trigger_token'; "
                "if secret is null or secret = '' then return null; end if;", "must read the token from the Vault, and send nothing without one"),
        (begin, "perform gallery_http.http_set_curlopt('CURLOPT_TIMEOUT_MS', '4000');", "must wait four seconds at most"),
        (begin, "from gallery_http.http(('POST', target.url, array[gallery_http.http_header('Authorization', 'Bearer ' || secret),",
         "must send the token in the request's header, to the address the database holds"),
        (begin, "'application/json', jsonb_build_object('ref', target.ref)::text)::gallery_http.http_request) h; exception when others then answer := 0; end;",
         "must name the branch and nothing else, and take a request that fails for one that was not answered"),
        (begin, "answer := coalesce(answer, 0); update public.gallery_site_build t set asked_at = now(), answered = answer where t.only_row; return answer; "
                "exception when others then return 0; end $$", "must write the answer down, and raise nothing"),
        (run, "begin perform public.gallery_site_build_start(); return null; exception when others then return null; end $$",
         "must start the build and let the album's change stand, whatever becomes of the request"),
    ]
    for signature, needle, rule in rules:
        if bodies.get(signature, "").count(needle) != 1:
            problems.append(f"{SITE_BUILD}: {signature} {rule}")
    started, ran = bodies.get(begin, ""), bodies.get(run, "")
    # What the triggers run knows nothing of how the build is started.
    if ran.count("gallery_site_build_start") != 1 or re.search(r"\bvault\.|decrypted_secret|\bgallery_http\.|\bextensions\.|public\.gallery_site_build\b", ran):
        problems.append(f"{SITE_BUILD}: {run} must start the build once, through the helper, and read neither the token nor the address itself")
    if " returns trigger " not in ran:
        problems.append(f"{SITE_BUILD}: {run} must be what the two triggers run")
    # The token is read once and used once.
    if len(re.findall(r"\bsecret\b", started)) != 5 or started.count("decrypted_secret") != 2 or started.count("gallery_http.http(") != 1:
        problems.append(f"{SITE_BUILD}: {begin} must use the token for the one request's header and for nothing else")
    if re.findall(r"\breturn ([^;]+);", started) != ["null", "null", "null", "answer", "0"]:
        problems.append(f"{SITE_BUILD}: {begin} must answer with nothing but null, the HTTP status, or 0")
    for signature, body in ((begin, started), (run, ran)):
        if re.search(r"\braise\b", body):
            problems.append(f"{SITE_BUILD}: {signature} must raise nothing and write nothing to the log")
        if re.search(r"\bauth\.uid\b|\bcurrent_setting\b|request\.jwt", body):
            problems.append(f"{SITE_BUILD}: {signature} must not ask who changed the album")
    for signature, body in bodies.items():
        if not re.search(r"\bsecurity definer set search_path = ''", body):
            problems.append(f"{SITE_BUILD}: {signature} must run as its owner with an empty search path")
    writes = {begin: {"update public.gallery_site_build": 1}}
    for signature, body in bodies.items():
        found = {}
        for verb, table in re.findall(r"\b(insert\s+into|update|delete\s+from)\s+(public\.[a-z_]+|vault\.[a-z_]+|auth\.[a-z_]+)", body):
            key = re.sub(r"\s+", " ", verb) + " " + table
            found[key] = found.get(key, 0) + 1
        if found != writes.get(signature, {}):
            problems.append(f"{SITE_BUILD}: {signature} writes in a way its contract does not name")
    # Neither the address nor the token is set while installing, and no released function is touched.
    whole = re.sub(r"\s+", " ", scan.comments_removed)
    if re.search(r"\binsert\s+into\s+public\.gallery_site_build\b|\bvault\.create_secret\b|\bvault\.update_secret\b|\binsert\s+into\s+vault\.", whole):
        problems.append(f"{SITE_BUILD}: installing must set no address and no token")
    if re.search(r"\bcreate\s+or\s+replace\b|\bdrop\b|\balter\s+table\s+public\.gallery_albums\b", whole, re.I):
        problems.append(f"{SITE_BUILD}: installing must replace no function, drop nothing, and leave the albums' table as it is")


# 0026: one call for a signed-in account, which changes one preset where it stands. No table, no
# column, no helper; no released function is replaced and no privilege of another is touched.
PRESET_EDIT_CONTRACT = {
    "helpers": set(),
    "invoker": set(),
    "calls": {"update_session_preset(uuid,timestamptz,text,jsonb)"},
    "replaced": {},
    "ddl": (),
}


def preset_edit_checks(scan, problems):
    """What 0026 must hold to: only an admin changes a preset, only as they last saw it, from details
    the two parsers of a session have checked; and nothing but that one preset is written."""
    signature, body = "update_session_preset(uuid,timestamptz,text,jsonb)", ""
    for start, end, statement in statements(scan):
        function = matches(FUNCTION, statement)
        if function and function_signature(function[1], function[2], declaration=True) == signature:
            body = re.sub(r"\s+", " ", scan.comments_removed[start:end])
    invalid = "then raise exception 'preset_invalid' using errcode = '22023'; end if;"
    admin = "if auth.uid() is null or public.is_admin() is not true then raise exception 'preset_forbidden' using errcode = '42501'; end if;"
    asked = ("if p_preset is null or p_expected_updated_at is null or not isfinite(p_expected_updated_at) "
             "or extract(year from p_expected_updated_at at time zone 'UTC') not between 1 and 9999 "
             "or char_length(label) not between 1 and 60 or label ~ '[[:cntrl:]]' "
             "or jsonb_typeof(p_details) is distinct from 'object' "
             "or not (p_details ?& array['game_type','teams']) "
             "or p_details ? 'fee_override' "
             "or (p_details ? 'opponent' and jsonb_typeof(p_details -> 'opponent') <> 'null') " + invalid)
    parsed = "details := public.validate_pickup_game_details(p_details);"
    club = ("if details.team_id is not null and not exists ( select 1 from public.teams t join public.clubs c on c.id = t.club_id "
            "where t.id = details.team_id and c.is_us) " + invalid)
    squads = ("if exists (select 1 from public.session_team_details(p_details -> 'teams') d where d.id is not null) "
              "or (select count(*) <> count(distinct lower(d.name)) from public.session_team_details(p_details -> 'teams') d) " + invalid)
    far = "if greatest(abs(gather), abs(lasting), abs(opens), abs(closes)) > 5000000 " + invalid
    where = "where p.id = p_preset and p.updated_at = p_expected_updated_at; get diagnostics affected = row_count;"
    named = "exception when unique_violation then raise exception 'preset_exists' using errcode = 'P0001'; end;"
    gone = ("if affected <> 1 then if exists (select 1 from public.session_presets p where p.id = p_preset) then "
            "raise exception 'preset_conflict' using errcode = 'P0001'; end if; "
            "raise exception 'preset_missing' using errcode = 'P0001'; end if;")
    rules = (
        (admin, "must be for signed-in admins"),
        (asked, "must refuse a call without the preset, the moment it was read, a name of 1 to 60 characters, "
                "the type and the teams, and one that carries a fee or an opponent"),
        (parsed, "must have a session's parser check the details"),
        (club, "must refuse an organising team that is not the club's own"),
        (squads, "must refuse a team with an id and two teams of one name"),
        (far, "must refuse a time the app could not read back"),
        ("kick_off := details.start_time at time zone details.timezone;", "must read the weekday and the clock in the details' time zone"),
        ("weekday = extract(isodow from kick_off)::smallint, start_clock = date_trunc('minute', kick_off)::time,",
         "must keep the weekday and the clock of the kick-off, and no date"),
        ("capacity = coalesce(team_total, details.capacity),", "must make the limit the sum of the teams' limits where there are teams"),
        (where, "must change only the preset it was asked for, and only as the caller last saw it"),
        (named, "must refuse a name another preset has"),
        (gone, "must say whether the preset was changed meanwhile or is gone"),
        ("return public.session_preset_json(p_preset);", "must answer with the preset as the app reads it"),
    )
    for needle, rule in rules:
        if body.count(needle) != 1:
            problems.append(f"{PRESET_EDIT}: {signature} {rule}")
    # Everything is checked before the one write.
    order = [body.find(needle) for needle in (admin, asked, parsed, club, squads, far, where, gone)]
    if -1 not in order and order != sorted(order):
        problems.append(f"{PRESET_EDIT}: {signature} must check the caller and the details before it writes")
    # Its one write is the update of that preset. It reads no session and no sign-up.
    if len(re.findall(r"\bupdate\s+public\.", body)) != 1 or not re.search(r"\bupdate public\.session_presets p set name = label,", body) \
            or re.search(r"\b(insert\s+into|delete\s+from|truncate)\b", body):
        problems.append(f"{PRESET_EDIT}: {signature} must write nothing but the one preset: no insert, no delete, no other table")
    if re.search(r"\b(from|join|into|update)\s+public\.(games|session_teams|game_registrations|charges|profiles)\b", body):
        problems.append(f"{PRESET_EDIT}: {signature} must read no session, sign-up, charge or account")
    if not re.search(r"\blanguage plpgsql security definer set search_path = ''", body):
        problems.append(f"{PRESET_EDIT}: {signature} must run as its owner with an empty search path")


# 0027: a private record of current leave; the only new public call takes a reason.
LEAVE_CONTRACT = {
    "helpers": {"guard_session_membership()", "sync_session_leave()"},
    "invoker": {"guard_session_membership()"},
    "calls": set(),
    "open": {"leave_session(uuid,uuid,text,text)"},
    "replaced": {"cancel_session_sign_up(uuid,uuid)": "definer", "session_detail(uuid,text)": "definer"},
    "ddl": (
        r"create table public\.session_leaves \( registration_id uuid primary key references public\.game_registrations\(id\) "
        r"on delete cascade, reason text not null check \(char_length\(reason\) between 1 and 120\), "
        r"cancelled_at timestamptz not null default clock_timestamp\(\), team_name text \)",
        r"alter table public\.session_leaves enable row level security",
        r"revoke all on table public\.session_leaves from public, anon, authenticated, service_role",
        r"create trigger greg_session_membership before insert or update of status, participation, cancelled_at, late_cancel "
        r"on public\.game_registrations for each row execute function public\.guard_session_membership\(\)",
        r"create trigger greg_session_leave after update of status on public\.game_registrations "
        r"for each row when \(old\.status is distinct from new\.status\) execute function public\.sync_session_leave\(\)",
        r"drop function public\.cancel_sign_up_by_name\(uuid, text, uuid\)",
    ),
}


def leave_checks(scan, problems):
    """Keep the checks, writes and redaction in order. Exercise them as real roles in the SQL smoke."""
    bodies = {}
    for start, end, statement in statements(scan):
        function = matches(FUNCTION, statement)
        if function:
            source = next((body for pos, _, body in scan.bodies if start <= pos < end), "")
            bodies[function[1]] = re.sub(r"\s+", " ", scan_sql(source).comments_removed)
    lock = "perform pg_advisory_xact_lock(hashtextextended(p_session::text, 0));"
    unseat = "return public.session_unseat(p_session, p_player);"
    required = {
        "guard_session_membership": ["current_user is distinct from pg_catalog.pg_get_userbyid(",
                                     "from pg_catalog.pg_class where oid = tg_relid",
                                     "and not exists (select 1 from public.games g where g.id = new.game_id",
                                     "g.game_type in ('league','tournament','cup')", "raise exception 'session_forbidden'"],
        "sync_session_leave": ["if old.status = 'cancelled' then delete from public.session_leaves where registration_id = old.id;",
                               "elsif new.status = 'cancelled'", "g.game_type in ('pickup','training','friendly')",
                               "and not exists (select 1 from public.session_leaves l where l.registration_id = new.id)",
                               "public.is_admin() is not true or public.owns_player(new.player_id)",
                               "raise exception 'session_invalid_reason'"],
        "cancel_session_sign_up": ["if auth.uid() is null or public.is_admin() is not true then", "perform public.lock_billing();",
                                   "or public.owns_player(p_player) then raise exception 'session_forbidden'", lock, unseat],
        "leave_session": ["public.session_device_hash(p_device)", "btrim(p_reason, spaces)",
                          "if cleaned is null or char_length(cleaned) not between 1 and 120", "raise exception 'session_invalid_reason'",
                          "perform public.lock_billing();", "if auth.uid() is not null and not exists", lock,
                          "perform public.session_game(p_session);", "if p_device is null then if public.can_register_player(p_player) is not true",
                          "elsif not exists (select 1 from public.session_guests sg where sg.player_id = p_player and sg.device_hash = phone_hash)",
                          "where r.game_id = p_session and r.player_id = p_player for update;", "if not found or existing.participation not in",
                          "if existing.status = 'cancelled' then if not exists (select 1 from public.session_leaves l where l.registration_id = existing.id)",
                          "else insert into public.session_leaves(registration_id, reason, team_name) values (existing.id, cleaned,",
                          "t.id = existing.session_team_id and t.game_id = p_session", unseat],
        "session_detail": ["public.session_device_hash(p_device)", "game := public.session_game(p_session);",
                           "staff := auth.uid() is not null and (public.is_admin() or public.manages_game(p_session));",
                           "players := public.session_my_players(phone_hash);", "can_view := staff or exists (",
                           "r.game_id = p_session and r.player_id = any(mine) and r.participation in ('player','keeper')",
                           "r.status in ('registered','waitlisted') or (r.status = 'cancelled' and exists ( select 1 from public.session_leaves l where l.registration_id = r.id)",
                           "'player_id', case when staff or r.player_id = any(mine) then r.player_id end",
                           "'team_name', case when staff or r.player_id = any(mine) then l.team_name end",
                           "'reason', case when can_view then l.reason end", "'cancelled_at', case when can_view then l.cancelled_at end",
                           "order by l.cancelled_at desc, r.id", "join public.session_leaves l on l.registration_id = r.id",
                           "where r.game_id = p_session and r.status = 'cancelled'", "'leaves', leaves, 'can_view_leave_reasons', can_view"],
    }
    for name, fragments in required.items():
        body = bodies.get(name, "")
        offset = 0
        for fragment in fragments:
            pos = body.find(fragment, offset)
            if pos == -1:
                problems.append(f"{LEAVE}: {name} missing or out of order: {fragment}")
                break
            offset = pos + len(fragment)
        writes = re.findall(r"\b(?:insert into|update|delete from) public\.\w+", body, re.I)
        allowed = {"leave_session": ["insert into public.session_leaves"],
                   "sync_session_leave": ["delete from public.session_leaves"]}
        if writes != allowed.get(name, []) or re.search(r"\b(?:execute|audit_log|raise notice)\b", body, re.I):
            problems.append(f"{LEAVE}: {name} must not publish or write anything else")


def additive_checks(name, scan, problems, contract):
    """Bounded checks for a migration that adds functions for signed-in accounts to released tables.

    `contract` names everything the migration may hold: `helpers` (functions no API role may call),
    `invoker` (the helpers that run as their caller: row guards), `calls` (functions a signed-in
    account may call, each of which reads its caller from the JWT), `replaced` (released functions
    whose bodies it replaces, with the security mode each keeps; their privileges are not touched)
    and `ddl` (the only other statements, each exactly once). Behaviour is proved by the
    scratch-database scripts.
    """
    parts = list(statements(scan))
    plain = [statement.strip().lower() for _, _, statement in parts]
    if not plain or plain[0] != "begin" or plain[-1] != "commit":
        problems.append(f"{name}: installation needs one BEGIN/COMMIT transaction")
    if any(matches(r"^(begin|commit|rollback|start\s+transaction)\b", text) for text in plain[1:-1]):
        problems.append(f"{name}: transaction boundaries cannot appear inside installation")
    helpers, invoker, calls = contract["helpers"], contract["invoker"], contract["calls"]
    # `open`: the calls a visitor may make as well as a signed-in account (public reads). Most contracts have none.
    open_calls = contract.get("open", set())
    replaced, ddl_patterns = contract["replaced"], contract["ddl"]
    created = helpers | calls | open_calls
    functions, revoked, granted = set(), {}, set()
    ddl_seen = [0] * len(ddl_patterns)
    for start, end, statement in parts:
        normal = re.sub(r"\s+", " ", scan.comments_removed[start:end]).strip().lower()
        ddl = [index for index, pattern in enumerate(ddl_patterns) if re.fullmatch(pattern, normal, re.S)]
        if ddl:
            ddl_seen[ddl[0]] += 1
            continue
        function = matches(FUNCTION, statement)
        if function:
            signature = function_signature(function[1], function[2], declaration=True)
            replaces = bool(matches(r"^\s*create\s+or\s+replace\s+function\b", statement))
            bodies = [(pos, body) for pos, _, body in scan.bodies if start <= pos < end]
            if len(bodies) != 1 or signature in functions or signature not in (replaced if replaces else created):
                problems.append(f"{name}: {signature} is not a function this migration may "
                                f"{'replace' if replaces else 'create'}, or it appears twice")
                continue
            functions.add(signature)
            expected_mode = replaced.get(signature, "invoker" if signature in invoker else "definer")
            position, source = bodies[0]
            declaration = scan.clean[start:position]
            modes = re.findall(r"\bsecurity\s+(definer|invoker)\b", declaration, re.I)
            if [mode.lower() for mode in modes] != [expected_mode]:
                problems.append(f"{name}: {signature} must be SECURITY {expected_mode.upper()}")
            paths = list(re.finditer(r"\bset\s+search_path\s*(?:=|to)", declaration, re.I))
            fixed_path = len(paths) == 1 and bool(matches(
                r"^\s*''\s*(?=as\b|language\b|security\b|stable\b|volatile\b|immutable\b|$)",
                scan.comments_removed[start + paths[0].end():position],
            ))
            if not fixed_path:
                problems.append(f"{name}: {signature} needs fixed empty search_path")
            body = scan_sql(source)
            for pos, issue in body.problems:
                problems.append(f"{name}: {signature} body line {line_of(source, pos)}: {issue}")
            check_parens(f"{name}: {signature} body", body.clean, problems)
            # Only a row guard may compare current_user (it trusts the table's owner).
            if signature not in invoker and matches(r"\bcurrent_user\b", body.clean):
                problems.append(f"{name}: {signature} must not authorize its SECURITY DEFINER owner")
            # A function a client can reach reads its caller from the JWT.
            if signature in calls and not matches(r"\bauth\.uid\s*\(\s*\)", body.clean):
                problems.append(f"{name}: {signature} must read the caller with auth.uid()")
            continue
        if matches(r"^\s*(grant|revoke)\b", statement):
            is_revoke = bool(matches(r"^\s*revoke\b", statement))
            parsed = parse_grant(statement, revoke=is_revoke)
            if not parsed:
                problems.append(f"{name}: unsupported privilege change")
                continue
            kind, roles, targets, privileges = parsed
            if is_revoke:
                if not (kind == "function" and set(targets) <= created and set(roles) <= API_ROLES
                        and privileges == [("all", ())]):
                    problems.append(f"{name}: only this migration's own functions may be revoked, in full")
                    continue
                for target in targets:
                    revoked.setdefault(target, set()).update(roles)
                    if "authenticated" in roles:
                        granted.discard(target)
                continue
            for_accounts = set(targets) <= calls and set(roles) == {"authenticated"}
            for_everyone = bool(open_calls) and set(targets) <= open_calls and set(roles) == {"anon", "authenticated"}
            if not (kind == "function" and privileges == [("execute", ())] and (for_accounts or for_everyone)):
                problems.append(f"{name}: privileges may let signed-in accounts execute this migration's calls, "
                                "and nothing else")
                continue
            for target in targets:
                if revoked.get(target, set()) != API_ROLES:
                    problems.append(f"{name}: {target} must revoke PUBLIC/anon/authenticated before its grant")
                granted.add(target)
            continue
        if not matches(r"^\s*(?:begin|commit)\s*$", statement):
            problems.append(f"{name}: statement is outside the additive contract")
    for signature in sorted(created | set(replaced)):
        if signature not in functions:
            problems.append(f"{name}: missing function {signature}")
    for signature in sorted(created):
        if revoked.get(signature, set()) != API_ROLES:
            problems.append(f"{name}: {signature} must revoke PUBLIC/anon/authenticated")
    if granted != calls | open_calls:
        problems.append(f"{name}: signed-in accounts must be able to execute exactly this migration's calls")
    for pattern, seen in zip(ddl_patterns, ddl_seen):
        if seen != 1:
            problems.append(f"{name}: expected exactly one statement like {pattern[:60]!r}, found {seen}")


# 0009: the body of the released row guard on players, and nothing else. It creates no function,
# no table and no privilege; the guard keeps running as its caller.
BIRTH_CONTRACT = {
    "helpers": set(),
    "invoker": {"guard_verification()"},
    "calls": set(),
    "replaced": {"guard_verification()": "invoker"},
    "ddl": (),
}


def birth_checks(scan, problems):
    """What the replaced guard must still refuse. Behaviour is proved by the scratch-database script."""
    bodies = [body for _, _, body in scan.bodies]
    if len(bodies) != 1:
        problems.append(f"{BIRTH}: expected the one guard and no other function")
        return
    code = re.sub(r"\s+", " ", scan_sql(bodies[0]).clean).lower()
    kept = (
        ("the table owner's own writes pass", r"if current_user = pg_catalog\.pg_get_userbyid\(.*\) then return new; end if;"),
        ("a caller with no account is refused", r"if auth\.uid\(\) is null then raise exception"),
        ("the ownership columns cannot change",
         r"\(new\.id, new\.account_id, new\.guardian_account_id, new\.claim_code, new\.claimed_at, new\.created_at\) "
         r"is distinct from \(old\.id, old\.account_id, old\.guardian_account_id, old\.claim_code, old\.claimed_at, old\.created_at\) "
         r"then raise exception"),
        ("the verification decision stays the admins'",
         r"\(new\.verification_status, new\.verification_note\) is distinct from "
         r"\(old\.verification_status, old\.verification_note\) then raise exception"),
        ("a self-managed identity cannot become a minor's",
         r"new\.date_of_birth is distinct from old\.date_of_birth and "
         r"new\.date_of_birth > \(current_date - interval ?\)::date and new\.guardian_account_id is null then raise exception"),
    )
    for label, pattern in kept:
        if len(re.findall(pattern, code)) != 1:
            problems.append(f"{BIRTH}: guard_verification() must keep this rule, once: {label}")
    # Text inside quotes is blanked above, so the age is read from the body with its strings in place:
    # once where an identity is created, once where its date of birth is corrected.
    spoken = re.sub(r"\s+", " ", scan_sql(bodies[0]).comments_removed).lower()
    if len(re.findall(r"> \(current_date - interval '18 years'\)::date and new\.guardian_account_id is null", spoken)) != 2:
        problems.append(f"{BIRTH}: guard_verification() must hold the age of 18 in both places, and only there")
    if spoken.count("'minor_requires_guardian'") != 2 or spoken.count("'player_verification_forbidden'") != 2:
        problems.append(f"{BIRTH}: guard_verification() must name its refusals as the released guard does")
    # The date of birth is no longer part of what only an admin may change.
    if re.search(r"new\.verification_note, new\.date_of_birth", code):
        problems.append(f"{BIRTH}: guard_verification() still treats the date of birth as the admins' alone")


# 0010: four columns on players and their rules, one helper nobody may call, and the released
# session_detail with the picture a list may show and the Chinese name on its list and waitlist. No call for a client and
# no privilege: the columns are written through the table, as a player's name is.
DETAILS_CONTRACT = {
    "helpers": {"list_player_photo(text,text)"},
    "invoker": set(),
    "calls": set(),
    "replaced": {"session_detail(uuid,text)": "definer"},
    "ddl": (
        r"alter table public\.players add column avatar text, add column chinese_name text, "
        r"add column wechat_id text, add column phone text, "
        r"add constraint players_avatar_format check \(.*\), "
        r"add constraint players_chinese_name_format check \(.*\), "
        r"add constraint players_wechat_id_format check \(.*\), "
        r"add constraint players_phone_format check \(.*\)",
    ),
}
# The one form a picture is kept in, and how long it may be. Keep in step with app/js/identity.js.
DETAILS_PICTURE = "'^data:image/jpeg;base64,[A-Za-z0-9+/]+={0,2}$'"
DETAILS_PICTURE_LIMIT = "12000"


def details_checks(scan, problems):
    """What 0010 must hold to: the picture's one form, and contact details that no function returns."""
    spoken = re.sub(r"\s+", " ", scan.comments_removed)
    rules = (
        ("a picture is a small JPEG as a data address",
         f"check (avatar is null or (char_length(avatar) <= {DETAILS_PICTURE_LIMIT} and avatar ~ {DETAILS_PICTURE}))"),
        ("a Chinese name is 1 to 40 characters, trimmed, on one line",
         "check (chinese_name is null or (char_length(chinese_name) between 1 and 40 "
         "and chinese_name = btrim(chinese_name) and chinese_name !~ '[[:cntrl:]]'))"),
        ("a WeChat ID is 1 to 40 characters, trimmed, on one line",
         "check (wechat_id is null or (char_length(wechat_id) between 1 and 40 "
         "and wechat_id = btrim(wechat_id) and wechat_id !~ '[[:cntrl:]]'))"),
        ("a phone number is 5 to 40 digits, spaces and + ( ) . -",
         "check (phone is null or phone ~ '^[0-9+() .-]{5,40}$')"),
    )
    for label, rule in rules:
        if spoken.count(rule) != 1:
            problems.append(f"{DETAILS}: the players table must hold this rule, once: {label}")
    # The same form and the same limit where a list decides what to show.
    if spoken.count(DETAILS_PICTURE) != 2 or len(re.findall(rf"char_length\(\w+\) <= {DETAILS_PICTURE_LIMIT}(?![0-9])", spoken)) != 2 \
            or len(re.findall(r"char_length\((?:avatar|p_avatar)\) <= ", spoken)) != 2:
        problems.append(f"{DETAILS}: list_player_photo must test a picture exactly as the table's rule does")
    bodies = {}
    for start, end, statement in statements(scan):
        function = matches(FUNCTION, statement)
        if function:
            bodies[function_signature(function[1], function[2], declaration=True)] = " ".join(
                re.sub(r"\s+", " ", scan_sql(body).comments_removed) for pos, _, body in scan.bodies if start <= pos < end)
    photo = bodies.get("list_player_photo(text,text)", "")
    if "then p_avatar else public.list_photo_url(p_url) end" not in photo:
        problems.append(f"{DETAILS}: list_player_photo must fall back to the league's photo through list_photo_url")
    detail = bodies.get("session_detail(uuid,text)", "")
    if detail.count("'photo_url', public.list_player_photo(pl.avatar, pl.photo_url), 'chinese_name', pl.chinese_name)") != 2 \
            or detail.count("pl.chinese_name") != 2:
        problems.append(f"{DETAILS}: session_detail must give the list and the waitlist, and nothing else, the picture and the Chinese name")
    if re.search(r"\bpl\.avatar\b(?!, pl\.photo_url\))", detail):
        problems.append(f"{DETAILS}: session_detail must take a picture only through list_player_photo")
    # The check-in roster is as 0007 left it: the league's photo, and no picture a second time.
    if detail.count("'team_id', case when r.status = 'registered' then r.session_team_id end, "
                    "'photo_url', public.list_photo_url(pl.photo_url))") != 1 or detail.count("list_photo_url") != 1:
        problems.append(f"{DETAILS}: session_detail must leave the check-in roster as it was")
    # Contact details are read through the table, under row-level security: no function returns them.
    for body in bodies.values():
        if re.search(r"\b(wechat_id|phone)\b", body):
            problems.append(f"{DETAILS}: no function may read a WeChat ID or a phone number")
            break


def session_checks(scan, problems):
    """Bounded 0006 DDL/ACL checks. Behaviour is proved by the scratch-database scripts."""
    parts = list(statements(scan))
    plain = [statement.strip().lower() for _, _, statement in parts]
    if not plain or plain[0] != "begin" or plain[-1] != "commit":
        problems.append(f"{SESSIONS}: session installation needs one BEGIN/COMMIT transaction")
    if any(matches(r"^(begin|commit|rollback|start\s+transaction)\b", text) for text in plain[1:-1]):
        problems.append(f"{SESSIONS}: transaction boundaries cannot appear inside installation")
    public_calls = SESSION_PUBLIC_READS | SESSION_PUBLIC_WRITES
    created = SESSION_HELPERS | public_calls | SESSION_SIGNED_IN_CALLS
    callable_functions = public_calls | SESSION_SIGNED_IN_CALLS
    functions, revoked = set(), {}
    granted = {"anon": set(), "authenticated": set()}
    policy_count = 0
    ddl_seen = [0] * len(SESSION_DDL)
    policy_pattern = (
        r"^\s*create\s+policy\s+games_session_staff_read\s+on\s+public\.games\s+"
        r"for\s+select\s+to\s+authenticated\s+using\s*\(\s*game_type\s+in\s*\(\s*(?-i:'training')\s*,"
        r"\s*(?-i:'friendly')\s*\)\s+and\s+public\.can_manage_pickup_team\s*\(\s*team_id\s*\)\s*\)\s*$"
    )
    for start, end, statement in parts:
        normal = re.sub(r"\s+", " ", scan.comments_removed[start:end]).strip().lower()
        ddl = [index for index, pattern in enumerate(SESSION_DDL) if re.fullmatch(pattern, normal, re.S)]
        if ddl:
            ddl_seen[ddl[0]] += 1
            continue
        function = matches(FUNCTION, statement)
        if function:
            signature = function_signature(function[1], function[2], declaration=True)
            replaces = bool(matches(r"^\s*create\s+or\s+replace\s+function\b", statement))
            bodies = [(pos, body) for pos, _, body in scan.bodies if start <= pos < end]
            expected_mode = SESSION_REPLACED.get(signature, "invoker" if signature in SESSION_INVOKER else "definer")
            if (len(bodies) != 1 or signature in functions
                    or signature not in (SESSION_REPLACED if replaces else created)):
                problems.append(f"{SESSIONS}: {signature} is not a function this migration may "
                                f"{'replace' if replaces else 'create'}, or it appears twice")
                continue
            functions.add(signature)
            position, source = bodies[0]
            declaration = scan.clean[start:position]
            modes = re.findall(r"\bsecurity\s+(definer|invoker)\b", declaration, re.I)
            if [mode.lower() for mode in modes] != [expected_mode]:
                problems.append(f"{SESSIONS}: {signature} must be SECURITY {expected_mode.upper()}")
            paths = list(re.finditer(r"\bset\s+search_path\s*(?:=|to)", declaration, re.I))
            fixed_path = len(paths) == 1 and bool(matches(
                r"^\s*''\s*(?=as\b|language\b|security\b|stable\b|volatile\b|immutable\b|$)",
                scan.comments_removed[start + paths[0].end():position],
            ))
            if not fixed_path:
                problems.append(f"{SESSIONS}: {signature} needs fixed empty search_path")
            body = scan_sql(source)
            for pos, issue in body.problems:
                problems.append(f"{SESSIONS}: {signature} body line {line_of(source, pos)}: {issue}")
            check_parens(f"{SESSIONS}: {signature} body", body.clean, problems)
            # Only the released row guard may compare current_user (it trusts the table owner).
            if (signature != "guard_pickup_game_write()" and signature not in SESSION_INVOKER
                    and matches(r"\bcurrent_user\b", body.clean)):
                problems.append(f"{SESSIONS}: {signature} must not authorize its SECURITY DEFINER owner")
            # A function a client can reach reads its caller from the JWT.
            if signature in callable_functions and not matches(r"\bauth\.uid\s*\(\s*\)", body.clean):
                problems.append(f"{SESSIONS}: {signature} must read the caller with auth.uid()")
            continue
        if matches(r"^\s*(grant|revoke)\b", statement):
            is_revoke = bool(matches(r"^\s*revoke\b", statement))
            parsed = parse_grant(statement, revoke=is_revoke)
            if not parsed:
                problems.append(f"{SESSIONS}: unsupported privilege change")
                continue
            kind, roles, targets, privileges = parsed
            if is_revoke:
                if not (kind == "function" and set(targets) <= created and set(roles) <= API_ROLES
                        and privileges == [("all", ())]):
                    problems.append(f"{SESSIONS}: only this migration's own functions may be revoked, in full")
                    continue
                for target in targets:
                    revoked.setdefault(target, set()).update(roles)
                    for role in roles:
                        granted.get(role, set()).discard(target)
                continue
            allowed = public_calls if "anon" in roles else callable_functions
            if not (kind == "function" and set(targets) <= allowed and privileges == [("execute", ())]
                    and set(roles) <= {"anon", "authenticated"} and "authenticated" in roles):
                problems.append(f"{SESSIONS}: privileges may expose two reads and the two sign-up-by-name calls "
                                "to anon and authenticated, and the other session calls to authenticated only")
                continue
            for target in targets:
                if revoked.get(target, set()) != API_ROLES:
                    problems.append(f"{SESSIONS}: {target} must revoke PUBLIC/anon/authenticated before its grant")
                for role in roles:
                    granted[role].add(target)
            continue
        if matches(r"^\s*create\s+policy\b", statement):
            if not matches(policy_pattern, scan.comments_removed[start:end]):
                problems.append(f"{SESSIONS}: only the authenticated session-team SELECT policy is allowed")
            else:
                policy_count += 1
            continue
        if not matches(r"^\s*(?:begin|commit)\s*$", statement):
            problems.append(f"{SESSIONS}: statement is outside the additive session contract")
    for signature in sorted(created | set(SESSION_REPLACED)):
        if signature not in functions:
            problems.append(f"{SESSIONS}: missing function {signature}")
    for signature in sorted(created):
        if revoked.get(signature, set()) != API_ROLES:
            problems.append(f"{SESSIONS}: {signature} must revoke PUBLIC/anon/authenticated")
    if granted["anon"] != public_calls:
        problems.append(f"{SESSIONS}: anon may execute exactly the two public reads and the two sign-up-by-name calls")
    if granted["authenticated"] != callable_functions:
        problems.append(f"{SESSIONS}: authenticated execution grants are incomplete or too wide")
    if policy_count != 1:
        problems.append(f"{SESSIONS}: exactly one session-team SELECT policy is required")
    for pattern, seen in zip(SESSION_DDL, ddl_seen):
        if seen != 1:
            problems.append(f"{SESSIONS}: expected exactly one statement like {pattern[:60]!r}, found {seen}")


def check_migrations(migrations, required_targets=LANDED_TARGETS):
    """Return findings; focused fixtures may explicitly require only core."""
    problems = []
    for target in required_targets:
        if target not in migrations:
            stage = ("core" if target == CORE else "money" if target == MONEY
                     else "RLS" if target == POLICIES else "pickup" if target == PICKUP
                     else "sessions" if target == SESSIONS else "league link" if target == LEAGUE
                     else "session presets" if target == PRESETS
                     else "date of birth" if target == BIRTH
                     else "player details" if target == DETAILS
                     else "outside teams" if target == OUTSIDE
                     else "opponent and address" if target == OPPONENT
                     else "names outside" if target == NAMES
                     else "report outside" if target == REPORT
                     else "league template" if target == TEMPLATE
                     else "delete cancelled" if target == DELETED
                     else "archived sessions" if target == ARCHIVED
                     else "photographers" if target == PHOTOGRAPHERS
                     else "gallery albums" if target == GALLERY
                     else "gallery uploads" if target == UPLOADS
                     else "gallery removal" if target == REMOVAL
                     else "gallery imports" if target == IMPORTS
                     else "gallery import trigger" if target == TRIGGER
                     else "team waiting" if target == WAITING
                     else "gallery site build" if target == SITE_BUILD
                     else "preset edit" if target == PRESET_EDIT
                     else "session leave" if target == LEAVE else target)
            problems.append(f"{target}: required {stage} migration is missing")
    seen, all_rls = set(), set()
    for name, sql in sorted(migrations.items()):
        scan = scan_sql(sql)
        for pos, issue in scan.problems:
            problems.append(f"{name}:{line_of(sql, pos)}: {issue}")
        check_parens(name, scan.clean, problems)
        events, tables = [], {}
        for start, _, statement in statements(scan):
            table = matches(r"^\s*create\s+table\s+(?:if\s+not\s+exists\s+)?public\.(\w+)\s*\((.*)\)\s*$", statement)
            if table:
                table_name = table[1].lower()
                tables[table_name] = table[2]
                events.append((start + table.start(1), "create", table_name))
            policy = matches(r"^\s*create\s+policy\b", statement)
            if policy and policy_queries_profiles(statement):
                problems.append(f"{name}:{line_of(sql, start + policy.end() - len('policy'))}: policy queries profiles; use JWT role helpers to avoid recursion")
            for match in re.finditer(r"\breferences\s+public\.(\w+)", statement, re.I):
                events.append((start + match.start(), "ref", match[1].lower()))
            security = matches(RLS, statement)
            if security:
                if security[2].lower() == "enable":
                    all_rls.add(security[1].lower())
                else:
                    all_rls.discard(security[1].lower())
        for pos, kind, table in sorted(events):
            if kind == "create":
                if table in seen:
                    problems.append(f"{name}:{line_of(sql, pos)}: public.{table} created twice")
                seen.add(table)  # Self-referencing foreign keys are legal.
            elif table not in seen:
                problems.append(f"{name}:{line_of(sql, pos)}: references public.{table} before it is created")
        if name == CORE:
            core_checks(scan, tables, problems)
        if name == MONEY:
            money_checks(scan, tables, problems)
        if name == POLICIES:
            policy_checks(scan, all_rls, problems)
        if name == VERIFICATION:
            verification_checks(scan, problems)
        if name == PICKUP:
            pickup_checks(scan, problems)
        if name == SESSIONS:
            session_checks(scan, problems)
        if name == LEAGUE:
            additive_checks(name, scan, problems, LEAGUE_CONTRACT)
        if name == PRESETS:
            additive_checks(name, scan, problems, PRESET_CONTRACT)
        if name == BIRTH:
            additive_checks(name, scan, problems, BIRTH_CONTRACT)
            birth_checks(scan, problems)
        if name == DETAILS:
            additive_checks(name, scan, problems, DETAILS_CONTRACT)
            details_checks(scan, problems)
        if name == OUTSIDE:
            additive_checks(name, scan, problems, OUTSIDE_CONTRACT)
            outside_checks(scan, problems)
        if name == OPPONENT:
            additive_checks(name, scan, problems, OPPONENT_CONTRACT)
            opponent_checks(scan, problems)
        if name == NAMES:
            additive_checks(name, scan, problems, NAMES_CONTRACT)
            names_checks(scan, problems)
        if name == REPORT:
            additive_checks(name, scan, problems, REPORT_CONTRACT)
            report_checks(scan, problems)
        if name == TEMPLATE:
            additive_checks(name, scan, problems, TEMPLATE_CONTRACT)
            template_checks(scan, problems)
        if name == DELETED:
            additive_checks(name, scan, problems, DELETE_CONTRACT)
            delete_checks(scan, problems)
        if name == ARCHIVED:
            additive_checks(name, scan, problems, ARCHIVE_CONTRACT)
            archive_checks(scan, problems)
        if name == PHOTOGRAPHERS:
            additive_checks(name, scan, problems, PHOTOGRAPHER_CONTRACT)
            photographer_checks(scan, problems)
        if name == GALLERY:
            additive_checks(name, scan, problems, GALLERY_CONTRACT)
            gallery_checks(scan, problems)
        if name == UPLOADS:
            additive_checks(name, scan, problems, UPLOAD_CONTRACT)
            upload_checks(scan, problems)
        if name == REMOVAL:
            additive_checks(name, scan, problems, REMOVAL_CONTRACT)
            removal_checks(scan, problems)
        if name == IMPORTS:
            additive_checks(name, scan, problems, IMPORT_CONTRACT)
            import_checks(scan, problems)
        if name == TRIGGER:
            additive_checks(name, scan, problems, TRIGGER_CONTRACT)
            trigger_checks(scan, problems)
        if name == WAITING:
            additive_checks(name, scan, problems, WAITING_CONTRACT)
            waiting_checks(scan, problems)
        if name == SITE_BUILD:
            additive_checks(name, scan, problems, SITE_BUILD_CONTRACT)
            site_build_checks(scan, problems)
        if name == PRESET_EDIT:
            additive_checks(name, scan, problems, PRESET_EDIT_CONTRACT)
            preset_edit_checks(scan, problems)
        if name == LEAVE:
            additive_checks(name, scan, problems, LEAVE_CONTRACT)
            leave_checks(scan, problems)
    if POLICIES in migrations:
        for table in sorted(seen - all_rls):
            problems.append(f"{POLICIES}: public.{table} never has row-level security enabled")
    return problems


def main():
    if len(sys.argv) > 1:
        print("usage: python3 scripts/check_sql.py (generation drift: scripts/build_migrations.py --check)", file=sys.stderr)
        return 2
    files = sorted(MIG_DIR.glob("*.sql")) if MIG_DIR.exists() else []
    try:
        migrations = {path.name: path.read_text(encoding="utf-8-sig") for path in files}
    except (OSError, UnicodeError) as error:
        print(f"check_sql: FAILED — {error}", file=sys.stderr)
        return 1
    problems = check_migrations(migrations)
    if problems:
        print("check_sql: FAILED")
        for problem in problems:
            print(f"  - {problem}")
        return 1
    print(f"check_sql: ok ({len(files)} migration(s); structural checks only, scratch Supabase execution still required)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
