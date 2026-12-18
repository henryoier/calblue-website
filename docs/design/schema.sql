-- =====================================================================
-- CalBlue platform — schema v0.3 (draft, for review)
--
-- Target: Postgres 15+ / Supabase.  Everything here is portable Postgres
-- except the references to `auth.users` and `auth.uid()` / `auth.jwt()`.
--
-- Read alongside docs/design/DESIGN.md. Nothing here has been applied to a
-- database yet; this is the contract we are agreeing before writing code.
-- =====================================================================

create extension if not exists pgcrypto;
create extension if not exists citext;
-- Supabase may already have citext in its extensions schema. This setup path
-- applies only inside the generated migration transaction; helpers below use
-- their own fixed empty search_path and fully qualified application objects.
set local search_path = public, extensions;

-- ---------------------------------------------------------------------
-- 0. Conventions
--   * every PK is a uuid, every table has created_at / updated_at
--   * status columns are text + CHECK, not enum types, so adding a state
--     is an ordinary migration rather than an ALTER TYPE dance
--   * money is numeric(10,2); it is exact, and the client formats it
--   * all instants are timestamptz (UTC); the *local* calendar date that
--     matters for billing is stored separately (see games.game_date)
-- Issue #25 extraction corrections are intentional: defer the players/clubs
-- FK until both tables exist; complete mutable timestamps; derive game dates
-- from the venue timezone; enforce one scope per role grant; serialize slot
-- transitions and keep internal helpers/client table access closed by default.
-- Core is installed atomically once. Later policy migrations must explicitly
-- grant the minimum client privileges; creating a policy alone grants nothing.
-- ---------------------------------------------------------------------

create or replace function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;


-- =====================================================================
-- 1. IDENTITY & ACCESS
-- =====================================================================

-- One row per login. Created automatically on sign-up.
create table public.profiles (
  id            uuid primary key references auth.users(id) on delete cascade,
  email         citext not null unique,
  display_name  text   not null default '',
  phone         text,
  -- Roles are additive: the same person is routinely a player, a coach and
  -- the point of contact for one tournament. Club-wide roles live here;
  -- roles that apply to only one competition or team live in role_grants.
  roles         text[] not null default '{}'
                check (roles <@ array['player','coach','referee','treasurer',
                                      'admin','developer']),
  locale        text   not null default 'en',
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create trigger profiles_touch before update on public.profiles
  for each row execute function public.touch_updated_at();

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, email, display_name)
  values (new.id, new.email,
          coalesce(new.raw_user_meta_data ->> 'display_name', ''))
  on conflict (id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Mirror profiles.roles into the JWT so RLS can read them from the token
-- instead of re-querying profiles (which would make profiles policies
-- recursive). NOTE: the claim only changes when the token is refreshed —
-- after a promotion, the user must re-login or refresh.
create or replace function public.sync_role_claim() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.roles is distinct from old.roles then
    update auth.users
       set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb)
                               || jsonb_build_object('roles', to_jsonb(new.roles))
     where id = new.id;
  end if;
  return new;
end $$;

create trigger profiles_sync_roles after insert or update of roles on public.profiles
  for each row execute function public.sync_role_claim();


-- A person inside the club. Deliberately separate from `profiles`, but
-- **at most one identity per account** (see the unique index below):
--   * an account never has two identities, so nothing in the UI ever asks
--     "which of your identities is playing today?"
--   * an identity may exist with NO account at all — a drop-in guest, a
--     visiting player, or a name imported from the old roster sheet — and
--     be claimed later with claim_code
--   * a child is their own identity with no account, pointed at a parent by
--     guardian_account_id. The parent therefore still has exactly one
--     identity (their own) while acting for, and paying for, the children.
create table public.players (
  id                      uuid primary key default gen_random_uuid(),
  account_id              uuid references public.profiles(id) on delete set null,
  guardian_account_id     uuid references public.profiles(id) on delete set null,
  display_name            text not null,
  legal_name              text,
  date_of_birth           date,
  default_positions       text[] not null default '{}',   -- '{CM,CF}'
  preferred_number        int check (preferred_number between 0 and 99),
  jersey_size             text,
  photo_url               text,
  home_club_id            uuid,  -- FK added below, after clubs exists
  emergency_contact_name  text,
  emergency_contact_phone text,
  medical_notes           text,                           -- restricted, see RLS
  verification_status     text not null default 'pending'
                          check (verification_status in ('pending','verified','rejected')),
  verification_note       text,
  is_public               boolean not null default false, -- opt-in public roster
  claim_code              text unique,                    -- for unclaimed identities
  claimed_at              timestamptz,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  -- Who receives this person's charges: themselves, or their guardian if
  -- they have no login of their own. coalesce of two columns is immutable,
  -- so this can be stored and indexed.
  payer_account_id        uuid generated always as
                          (coalesce(account_id, guardian_account_id)) stored
  -- "a minor must have a guardian" is enforced in the application, not here:
  -- date_of_birth is optional and current_date is not immutable.
);
-- at most one identity per account (many NULLs are allowed: guests)
create unique index players_one_per_account on public.players(account_id)
  where account_id is not null;
create index players_guardian  on public.players(guardian_account_id);
create index players_payer     on public.players(payer_account_id);
create index players_public    on public.players(is_public)
  where is_public and verification_status = 'verified';
create trigger players_touch before update on public.players
  for each row execute function public.touch_updated_at();


-- =====================================================================
-- 2. EVENTS & SCHEDULE
-- =====================================================================

create table public.venues (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  address     text,
  map_url     text,
  surface     text check (surface in ('grass','turf','indoor','other')),
  timezone    text not null default 'America/Los_Angeles',   -- IANA
  notes       text,                                          -- parking, gate code
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create trigger venues_touch before update on public.venues
  for each row execute function public.touch_updated_at();


-- An organisation. CalBlue is one row (is_us); every opponent and every
-- visiting side in a tournament we host is another. Cheap now, and it is what
-- lets section 9 exist at all without rewriting the fixture list.
create table public.clubs (
  id             uuid primary key default gen_random_uuid(),
  name           text not null,
  short_name     text,
  crest_url      text,
  city           text,
  contact_name   text,
  contact_email  citext,
  contact_phone  text,
  is_us          boolean not null default false,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create unique index clubs_only_one_us on public.clubs(is_us) where is_us;
create trigger clubs_touch before update on public.clubs
  for each row execute function public.touch_updated_at();

alter table public.players add constraint players_home_club_id_fkey
  foreign key (home_club_id) references public.clubs(id) on delete set null;

-- CalBlue currently fields one squad; this exists so that adding a B team, a
-- veterans side, or a visiting club's team is a row rather than a migration.
create table public.teams (
  id          uuid primary key default gen_random_uuid(),
  club_id     uuid not null references public.clubs(id) on delete restrict,
  name        text not null,
  short_name  text,
  age_group   text,
  is_default  boolean not null default false,   -- our primary squad
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index teams_by_club on public.teams(club_id);
create unique index teams_one_default on public.teams(is_default) where is_default;
create trigger teams_touch before update on public.teams
  for each row execute function public.touch_updated_at();


create table public.competitions (
  id                     uuid primary key default gen_random_uuid(),
  name                   text not null,                       -- 'Kylin Cup'
  kind                   text not null
                         check (kind in ('league','tournament','cup','friendly_series')),
  season_label           text,                                -- '2026 Spring'
  organiser              text,                                -- 'UPSL', 'NCCSF'
  external_url           text,
  start_date             date,
  end_date               date,
  status                 text not null default 'draft'
                         check (status in ('draft','published','in_progress',
                                           'completed','archived','cancelled')),
  roster_approval        boolean not null default true,       -- admin must approve joiners
  -- 'participant' = we play in it (UPSL, NCCSF).
  -- 'host'        = we run it and other clubs enter (see section 9).
  hosting_mode           text not null default 'participant'
                         check (hosting_mode in ('participant','host')),
  entry_opens_at         timestamptz,
  entry_closes_at        timestamptz,
  entry_fee              numeric(10,2) check (entry_fee >= 0),
  max_teams              int check (max_teams > 0),
  rules_url              text,
  roster_public          boolean not null default false,
  points_win             int not null default 3,
  points_draw            int not null default 1,
  default_fee_per_game   numeric(10,2) check (default_fee_per_game >= 0),
  default_no_show_fee    numeric(10,2) check (default_no_show_fee >= 0),
  description            text,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  check (end_date is null or start_date is null or end_date >= start_date)
);
create trigger competitions_touch before update on public.competitions
  for each row execute function public.touch_updated_at();


-- ONE table for every playable event: a league fixture, a tournament match,
-- a friendly, a pickup, a training session. `game_type` distinguishes them.
-- A pickup is exactly `game_type = 'pickup'` — never "competition_id is null",
-- because a friendly can also have no competition.
create table public.games (
  id                      uuid primary key default gen_random_uuid(),
  competition_id          uuid references public.competitions(id) on delete restrict,
  team_id                 uuid references public.teams(id),
  game_type               text not null
                          check (game_type in ('league','tournament','cup',
                                               'friendly','pickup','training')),
  title                   text not null,
  opponent                text,                        -- free text: 'San Ramon FC'
  home_away               text check (home_away in ('home','away','neutral')),
  -- for fixtures we run ourselves, both sides are real rows; for away games
  -- against a club we have not bothered to model, `opponent` is still fine
  home_team_id            uuid references public.teams(id) on delete restrict,
  away_team_id            uuid references public.teams(id) on delete restrict,
  stage_label             text,                        -- 'Group A', 'Semi-final'
  round_number            int,

  -- where
  venue_id                uuid references public.venues(id) on delete restrict,
  field_label             text,                        -- 'Turf 2', 'Field C'
  timezone                text not null default 'America/Los_Angeles',

  -- when
  gather_time             timestamptz,                 -- be at the field by
  start_time              timestamptz not null,        -- kick-off
  end_time                timestamptz,
  game_date               date not null,               -- local date, set by trigger

  -- logistics
  capacity                int check (capacity > 0),    -- null = unlimited
  min_players             int check (min_players > 0),
  waitlist_enabled        boolean not null default true,
  registration_opens_at   timestamptz,
  registration_closes_at  timestamptz,
  kit_color               text,
  notes                   text,

  -- money (null = inherit from competition, then fee_schedules, then 0)
  fee_override            numeric(10,2) check (fee_override >= 0),
  no_show_fee_override    numeric(10,2) check (no_show_fee_override >= 0),

  status                  text not null default 'draft'
                          check (status in ('draft','published','reg_closed',
                                            'completed','locked','cancelled')),
  cancellation_reason     text,
  attendance_locked_at    timestamptz,
  created_by              uuid references public.profiles(id),
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),

  check (end_time is null or end_time > start_time),
  check (gather_time is null or gather_time <= start_time),
  check (registration_closes_at is null or registration_closes_at <= start_time),
  -- a pickup or training session never belongs to a competition;
  -- a league/tournament/cup fixture always does
  check ((game_type in ('pickup','training')) = (competition_id is null)
         or game_type = 'friendly')
);
create index games_by_date   on public.games(game_date);
create index games_by_comp   on public.games(competition_id);
create index games_published on public.games(status, start_time)
  where status in ('published','reg_closed');

create or replace function public.set_game_date() returns trigger
language plpgsql security definer set search_path = '' as $$
declare venue_timezone text;
begin
  -- A named venue is authoritative; venue-less games use their own timezone.
  -- Run on every write so a direct game_date assignment cannot bypass derivation.
  if new.venue_id is not null then
    select timezone into venue_timezone from public.venues where id = new.venue_id;
    if not found then
      raise exception 'venue_not_found' using errcode = '23503';
    end if;
    new.timezone := venue_timezone;
  end if;
  new.game_date := (new.start_time at time zone new.timezone)::date;
  return new;
end $$;

create trigger games_set_date before insert or update
  on public.games for each row execute function public.set_game_date();
create trigger games_touch before update on public.games
  for each row execute function public.touch_updated_at();


-- Roles that apply to ONE thing rather than the whole club. The organiser of
-- the Kylin Cup is an organiser *of the Kylin Cup* — not a club-wide admin.
-- An account may hold any number of these at once, alongside its club-wide
-- roles in profiles.roles.
create table public.role_grants (
  id             uuid primary key default gen_random_uuid(),
  account_id     uuid not null references public.profiles(id) on delete cascade,
  role           text not null,
  competition_id uuid references public.competitions(id) on delete cascade,
  game_id        uuid references public.games(id) on delete cascade,
  team_id        uuid references public.teams(id) on delete cascade,
  granted_by     uuid references public.profiles(id),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint role_grant_allowed
    check (role in ('organiser','manager','captain','coach','treasurer')),
  constraint role_grant_scope_required
    check (num_nonnulls(competition_id, game_id, team_id) = 1)
);
create index role_grants_by_account on public.role_grants(account_id);
create index role_grants_by_comp    on public.role_grants(competition_id);
create trigger role_grants_touch before update on public.role_grants
  for each row execute function public.touch_updated_at();


-- =====================================================================
-- 3. PARTICIPATION
-- =====================================================================

-- Season eligibility: being on the roster makes you allowed to register for
-- that competition's games. It does not put you in any particular match.
create table public.competition_registrations (
  id              uuid primary key default gen_random_uuid(),
  competition_id  uuid not null references public.competitions(id) on delete cascade,
  player_id       uuid not null references public.players(id) on delete cascade,
  status          text not null default 'pending'
                  check (status in ('pending','approved','rejected','withdrawn')),
  jersey_number   int check (jersey_number between 0 and 99),
  positions       text[] not null default '{}',
  note            text,
  decided_by      uuid references public.profiles(id),
  decided_at      timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (competition_id, player_id)
);
-- two players cannot wear the same number in the same competition
create unique index comp_reg_unique_number
  on public.competition_registrations(competition_id, jersey_number)
  where status = 'approved' and jersey_number is not null;
create trigger comp_reg_touch before update on public.competition_registrations
  for each row execute function public.touch_updated_at();


-- The per-game slot. This one row carries intent (status), identity for the
-- match (number, position) and outcome (attendance) — and it is the only
-- input to billing.
create table public.game_registrations (
  id             uuid primary key default gen_random_uuid(),
  game_id        uuid not null references public.games(id) on delete cascade,
  player_id      uuid not null references public.players(id) on delete restrict,

  status         text not null default 'registered'
                 check (status in ('registered','waitlisted','cancelled')),
  participation  text not null default 'player'
                 check (participation in ('player','keeper','coach','volunteer')),

  jersey_number  int check (jersey_number between 0 and 99),
  positions      text[] not null default '{}',

  attendance     text not null default 'unknown'
                 check (attendance in ('unknown','present','absent','excused')),
  checked_in_at  timestamptz,
  checked_in_by  uuid references public.profiles(id),

  registered_by  uuid references public.profiles(id),   -- self, guardian or admin
  registered_at  timestamptz not null default now(),
  cancelled_at   timestamptz,
  late_cancel    boolean not null default false,
  note           text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),

  unique (game_id, player_id),                           -- one slot per person
  check (attendance = 'unknown' or status <> 'waitlisted')
);
create index greg_by_game   on public.game_registrations(game_id)
  where status in ('registered','waitlisted');
create index greg_by_player on public.game_registrations(player_id);
create index greg_waitlist  on public.game_registrations(game_id, registered_at)
  where status = 'waitlisted';
create trigger greg_touch before update on public.game_registrations
  for each row execute function public.touch_updated_at();


-- Capacity is enforced in the database, under a per-game advisory lock, so
-- two people clicking "register" at the same moment cannot both get the last
-- slot. The application catches 'game_full' and offers the waitlist instead.
create or replace function public.enforce_game_capacity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare cap int; taken int;
begin
  -- The count must get a fresh snapshot after waiting for the advisory lock.
  -- A REPEATABLE READ snapshot can predate another transaction's committed seat.
  -- Support only this isolation contract; fail closed for other modes.
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'registration_requires_read_committed' using errcode = '0A000';
  end if;
  -- Serialize all row transitions, including waitlist cancellations and deletes.
  -- Counting as the trusted function owner avoids undercounting rows hidden by RLS.
  if tg_op = 'DELETE' then
    perform pg_advisory_xact_lock(hashtextextended(old.game_id::text, 0));
    return old;
  end if;
  if tg_op = 'UPDATE' then
    if new.id is distinct from old.id
       or new.game_id is distinct from old.game_id
       or new.player_id is distinct from old.player_id then
      raise exception 'registration_identity_is_immutable' using errcode = '23514';
    end if;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(new.game_id::text, 0));
  if new.status <> 'registered'
     or new.participation not in ('player','keeper') then
    return new;
  end if;

  if tg_op = 'UPDATE' then
    -- Editing a row that already occupies a slot does not take another slot.
    if old.status = 'registered' and old.participation in ('player','keeper') then
      return new;
    end if;
  end if;

  select capacity into cap from public.games where id = new.game_id;
  if cap is null then
    return new;
  end if;

  select count(*) into taken
    from public.game_registrations
   where game_id = new.game_id
     and status = 'registered'
     and participation in ('player','keeper')
     -- The unique(game_id, player_id) constraint prevents another seat for this
     -- player. Excluding it also permits an idempotent INSERT ... ON CONFLICT.
     and player_id <> new.player_id;

  if taken >= cap then
    raise exception 'game_full' using errcode = '23514';
  end if;
  return new;
end $$;

create trigger greg_capacity
  before insert or update or delete on public.game_registrations
  for each row execute function public.enforce_game_capacity();


-- When a counted slot frees up, promote the earliest available player/keeper.
-- Locked candidates are skipped to avoid row-lock/advisory-lock deadlocks with
-- concurrent cancellations; status is rechecked so cancellations cannot be undone.
create or replace function public.promote_from_waitlist(p_game uuid)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare cap int; taken int; promoted uuid; game_status text; queue_enabled boolean;
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'registration_requires_read_committed' using errcode = '0A000';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_game::text, 0));

  select capacity, status, waitlist_enabled into cap, game_status, queue_enabled
    from public.games where id = p_game;
  if not found or cap is null or not queue_enabled
     or game_status not in ('published','reg_closed') then
    return null;
  end if;

  select count(*) into taken
    from public.game_registrations
   where game_id = p_game and status = 'registered'
     and participation in ('player','keeper');

  if taken >= cap then
    return null;
  end if;

  select id into promoted from public.game_registrations
   where game_id = p_game and status = 'waitlisted'
     and participation in ('player','keeper')
   order by registered_at, id
   limit 1 for update skip locked;

  if promoted is not null then
    update public.game_registrations set status = 'registered'
     where id = promoted and game_id = p_game and status = 'waitlisted'
       and participation in ('player','keeper')
    returning id into promoted;
  end if;

  return promoted;   -- caller (or a notification trigger) tells the player
end $$;

create or replace function public.on_slot_freed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.status = 'registered' and old.participation in ('player','keeper') then
    if tg_op = 'DELETE' then
      perform public.promote_from_waitlist(old.game_id);
    elsif new.status <> 'registered' or new.participation not in ('player','keeper') then
      perform public.promote_from_waitlist(old.game_id);
    end if;
  end if;
  return null;
end $$;

create trigger greg_promote after update or delete on public.game_registrations
  for each row execute function public.on_slot_freed();

-- Core must be safe to install before issue #27's policy/grant design exists.
-- RLS without policies denies row access; revoke table privileges too because
-- operations such as TRUNCATE are not controlled by RLS. Internal trigger
-- functions run under their owner where needed, not as public RPC endpoints.
alter table public.profiles enable row level security;
alter table public.players enable row level security;
alter table public.venues enable row level security;
alter table public.clubs enable row level security;
alter table public.teams enable row level security;
alter table public.competitions enable row level security;
alter table public.games enable row level security;
alter table public.role_grants enable row level security;
alter table public.competition_registrations enable row level security;
alter table public.game_registrations enable row level security;

revoke all on table public.profiles, public.players, public.venues, public.clubs,
  public.teams, public.competitions, public.games, public.role_grants,
  public.competition_registrations, public.game_registrations
  from public, anon, authenticated;

revoke all on function public.touch_updated_at() from public, anon, authenticated;
revoke all on function public.handle_new_user() from public, anon, authenticated;
revoke all on function public.sync_role_claim() from public, anon, authenticated;
revoke all on function public.set_game_date() from public, anon, authenticated;
revoke all on function public.enforce_game_capacity() from public, anon, authenticated;
revoke all on function public.promote_from_waitlist(uuid) from public, anon, authenticated;
revoke all on function public.on_slot_freed() from public, anon, authenticated;


-- =====================================================================
-- 4. MONEY
-- =====================================================================

-- Issue #26 corrects the draft's incomplete immutability and locking rules.
-- This phase is intentionally deny-by-default: trusted SQL can exercise the
-- foundation, but no browser policy, money RPC grant or entry-fee UI exists yet.
-- A club-wide transaction lock favors correctness over write throughput. The
-- BEFORE STATEMENT triggers below acquire it before ordinary DML row locks;
-- finalization additionally takes the existing per-game registration lock.
-- Explicit owner locks/disabled triggers/DDL remain privileged maintenance and
-- are outside this protocol. Two-session concurrency still needs runtime tests.
-- An owner's direct call to 0001's promote_from_waitlist takes the per-game lock
-- first and can deadlock against this ordering; maintenance must retry an aborted
-- transaction. This phase does not rewrite that previously released helper.
create or replace function public.lock_billing() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'billing_requires_read_committed' using errcode = '0A000';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('calblue:billing:v1', 0));
end $$;

create or replace function public.lock_billing_statement() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public.lock_billing();
  if tg_op = 'TRUNCATE' then
    raise exception 'billing_truncate_forbidden' using errcode = '23514';
  end if;
  return null;
end $$;

create table public.fee_schedules (
  id              uuid primary key default gen_random_uuid(),
  name            text not null,
  competition_id  uuid references public.competitions(id) on delete cascade,
  game_type       text check (game_type in ('league','tournament','cup',
                                            'friendly','pickup','training')),
  amount          numeric(10,2) not null check (amount >= 0 and amount <> 'NaN'::numeric),
  effective_from  date not null default current_date,
  effective_to    date,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  check (competition_id is not null or game_type is not null),
  check (effective_to is null or effective_to >= effective_from)
);
create trigger fee_schedules_touch before update on public.fee_schedules
  for each row execute function public.touch_updated_at();


create table public.billing_periods (
  id          uuid primary key default gen_random_uuid(),
  label       text not null unique,                 -- '2026-Q1'
  start_date  date not null,
  end_date    date not null,
  status      text not null default 'open'
              check (status in ('open','preview','closed')),
  closed_at   timestamptz,
  closed_by   uuid references public.profiles(id),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  check (end_date >= start_date),
  check ((status = 'closed') = (closed_at is not null)),
  check (status = 'closed' or closed_by is null)
);
-- periods must not overlap
alter table public.billing_periods
  add constraint billing_periods_no_overlap
  exclude using gist (daterange(start_date, end_date, '[]') with &&);
create trigger billing_periods_touch before update on public.billing_periods
  for each row execute function public.touch_updated_at();

-- The latest closed end date also seals earlier gaps: a newly backdated entry
-- in a gap would otherwise change an already-issued opening balance.
create or replace function public.require_open_billing_date(p_date date, p_period uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare cutoff date; period_row public.billing_periods;
begin
  perform public.lock_billing();
  if p_date is null then
    raise exception 'billing_date_required' using errcode = '23514';
  end if;
  select max(end_date) into cutoff from public.billing_periods where status = 'closed';
  if p_date <= cutoff then
    raise exception 'billing_history_closed' using errcode = '23514';
  end if;
  if p_period is not null then
    select * into period_row from public.billing_periods where id = p_period;
    if not found then
      raise exception 'billing_period_not_found' using errcode = '23503';
    end if;
    if period_row.status = 'closed' then
      raise exception 'billing_period_is_closed' using errcode = '23514';
    end if;
    if p_date not between period_row.start_date and period_row.end_date then
      raise exception 'billing_period_date_mismatch' using errcode = '23514';
    end if;
  end if;
end $$;


-- Immutable line items. A charge is written once, with the fee that applied
-- on the day — so changing a fee schedule next season never rewrites history.
-- Mistakes are voided (and re-issued), never edited or deleted.
create table public.charges (
  id                uuid primary key default gen_random_uuid(),
  -- nullable, because a tournament entry fee is owed by a club, not a person
  player_id         uuid references public.players(id) on delete restrict,
  account_id        uuid references public.profiles(id) on delete restrict, -- payer at the time
  game_id           uuid references public.games(id) on delete restrict,
  competition_id    uuid references public.competitions(id) on delete restrict,
  billing_period_id uuid references public.billing_periods(id) on delete restrict,
  kind              text not null
                    check (kind in ('game_fee','season_dues','no_show','late_cancel',
                                    'equipment','adjustment','credit','entry_fee')),
  description       text not null,
  amount            numeric(10,2) not null check (amount <> 0 and amount <> 'NaN'::numeric), -- negative = credit
  charge_date       date not null,
  source            text not null default 'auto' check (source in ('auto','manual')),
  created_by        uuid references public.profiles(id),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  voided_at         timestamptz,
  voided_by         uuid references public.profiles(id),
  void_reason       text,
  -- Exactly one subject. The entry FK and validation arrive with section 9;
  -- this forward-compatible column is not an authorized entry-fee workflow.
  entry_id          uuid,
  check (num_nonnulls(player_id, entry_id) = 1),
  check ((voided_at is null and voided_by is null and void_reason is null)
         or (voided_at is not null and nullif(btrim(void_reason), '') is not null))
);
-- makes attendance finalisation idempotent: re-running never double-charges
create unique index charges_auto_once on public.charges(game_id, player_id, kind)
  where source = 'auto' and voided_at is null and game_id is not null;
create index charges_by_player  on public.charges(player_id, charge_date);
create index charges_by_entry   on public.charges(entry_id);
create index charges_by_account on public.charges(account_id, charge_date);
create index charges_by_period  on public.charges(billing_period_id);

create or replace function public.charges_are_immutable() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'charges_are_immutable' using errcode = '23514';
  end if;
  perform public.require_open_billing_date(new.charge_date, new.billing_period_id);
  if tg_op = 'INSERT' then
    if new.voided_at is not null or new.voided_by is not null or new.void_reason is not null then
      raise exception 'charge_void_requires_update' using errcode = '23514';
    end if;
    return new;
  end if;
  -- Compare all present/future columns except the explicitly permitted fields.
  if (to_jsonb(new) - array['updated_at','billing_period_id','voided_at','voided_by','void_reason'])
     is distinct from
     (to_jsonb(old) - array['updated_at','billing_period_id','voided_at','voided_by','void_reason']) then
    raise exception 'charges_are_immutable' using errcode = '23514';
  end if;
  if old.billing_period_id is not null
     and new.billing_period_id is distinct from old.billing_period_id then
    raise exception 'billing_period_assignment_immutable' using errcode = '23514';
  end if;
  if old.voided_at is not null then
    if (new.voided_at, new.voided_by, new.void_reason)
       is distinct from (old.voided_at, old.voided_by, old.void_reason) then
      raise exception 'charge_void_is_final' using errcode = '23514';
    end if;
  elsif new.voided_at is not null then
    if nullif(btrim(new.void_reason), '') is null then
      raise exception 'charge_void_reason_required' using errcode = '23514';
    end if;
  elsif new.voided_by is not null or new.void_reason is not null then
    raise exception 'charge_void_reason_required' using errcode = '23514';
  end if;
  return new;
end $$;

create trigger charges_immutable before update or delete on public.charges
  for each row execute function public.charges_are_immutable();
create trigger charges_validate_insert before insert on public.charges
  for each row execute function public.charges_are_immutable();
create trigger charges_touch before update on public.charges
  for each row execute function public.touch_updated_at();


create table public.payments (
  id                uuid primary key default gen_random_uuid(),
  account_id        uuid not null references public.profiles(id) on delete restrict,
  player_id         uuid references public.players(id) on delete restrict,  -- optional allocation
  billing_period_id uuid references public.billing_periods(id) on delete restrict,
  amount            numeric(10,2) not null check (amount <> 0 and amount <> 'NaN'::numeric), -- negative = refund
  method            text not null default 'other'
                    check (method in ('venmo','zelle','cash','check','card','other')),
  payment_date      date not null default current_date,
  external_ref      text,                       -- Venmo note, check number
  recorded_by       uuid references public.profiles(id),
  note              text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index payments_by_account on public.payments(account_id, payment_date);
create index payments_by_period  on public.payments(billing_period_id);

-- Payments are facts too: corrections use a refund/replacement, not a rewrite.
create or replace function public.payments_are_immutable() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'payments_are_immutable' using errcode = '23514';
  end if;
  perform public.require_open_billing_date(new.payment_date, new.billing_period_id);
  if tg_op = 'UPDATE' then
    if (to_jsonb(new) - array['updated_at','billing_period_id'])
       is distinct from (to_jsonb(old) - array['updated_at','billing_period_id']) then
      raise exception 'payments_are_immutable' using errcode = '23514';
    end if;
    if old.billing_period_id is not null
       and new.billing_period_id is distinct from old.billing_period_id then
      raise exception 'billing_period_assignment_immutable' using errcode = '23514';
    end if;
  end if;
  return new;
end $$;
create trigger payments_immutable before insert or update or delete on public.payments
  for each row execute function public.payments_are_immutable();
create trigger payments_touch before update on public.payments
  for each row execute function public.touch_updated_at();


-- Frozen snapshots, written when a period is closed. Two grains, because
-- attendance is a property of a player and money is a property of a payer.
create table public.period_player_summaries (
  id                  uuid primary key default gen_random_uuid(),
  billing_period_id   uuid not null references public.billing_periods(id) on delete restrict,
  player_id           uuid not null references public.players(id),
  account_id          uuid references public.profiles(id),
  games_attended      int not null default 0,
  attended_league     int not null default 0,
  attended_tournament int not null default 0,
  attended_pickup     int not null default 0,
  attended_other      int not null default 0,
  no_shows            int not null default 0,
  late_cancels        int not null default 0,
  charges_total       numeric(10,2) not null default 0,
  created_at          timestamptz not null default now(),
  unique (billing_period_id, player_id)
);

create table public.period_account_summaries (
  id                uuid primary key default gen_random_uuid(),
  billing_period_id uuid not null references public.billing_periods(id) on delete restrict,
  account_id        uuid not null references public.profiles(id),
  opening_balance   numeric(10,2) not null default 0,
  charges_total     numeric(10,2) not null default 0,
  payments_total    numeric(10,2) not null default 0,
  closing_balance   numeric(10,2) not null default 0,
  created_at        timestamptz not null default now(),
  unique (billing_period_id, account_id)
);


create table public.audit_log (
  id         bigint generated always as identity primary key,
  actor_id   uuid references public.profiles(id),
  action     text not null,                   -- 'insert' | 'update' | 'delete' | 'break_glass'
  table_name text not null,
  row_id     text,
  before     jsonb,
  after      jsonb,
  created_at timestamptz not null default now()
);
create index audit_by_table on public.audit_log(table_name, created_at desc);

create or replace function public.guard_billing_period() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public.lock_billing();
  if tg_op <> 'INSERT' and old.status = 'closed' then
    raise exception 'billing_period_is_closed' using errcode = '23514';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  if tg_op = 'INSERT' then
    if new.status = 'closed' then
      raise exception 'billing_period_cannot_start_closed' using errcode = '23514';
    end if;
  else
    if (new.id, new.start_date, new.end_date, new.created_at)
       is distinct from (old.id, old.start_date, old.end_date, old.created_at) then
      raise exception 'billing_period_dates_immutable' using errcode = '23514';
    end if;
  end if;
  perform public.require_open_billing_date(new.start_date, null);
  if new.status = 'closed' then
    -- All ordinary status transitions, even direct trusted SQL updates, run
    -- exactly the same closure checks and snapshot writer. No client-settable
    -- session flag is accepted as evidence that closure was authorized.
    perform public.write_billing_period_summaries(old.id);
    new.closed_at := now();
    new.closed_by := auth.uid();
  elsif new.closed_at is not null or new.closed_by is not null then
    raise exception 'billing_period_not_closed' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger billing_periods_guard before insert or update or delete on public.billing_periods
  for each row execute function public.guard_billing_period();

create or replace function public.freeze_billing_history() returns trigger
language plpgsql security definer set search_path = '' as $$
declare period_status text;
begin
  if tg_op <> 'INSERT' then
    raise exception 'billing_history_is_immutable' using errcode = '23514';
  end if;
  select status into period_status from public.billing_periods where id = new.billing_period_id;
  if not found then
    raise exception 'billing_period_not_found' using errcode = '23503';
  end if;
  if period_status = 'closed' then
    raise exception 'billing_period_is_closed' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger player_summaries_frozen before insert or update or delete on public.period_player_summaries
  for each row execute function public.freeze_billing_history();
create trigger account_summaries_frozen before insert or update or delete on public.period_account_summaries
  for each row execute function public.freeze_billing_history();
create trigger audit_log_frozen before update or delete on public.audit_log
  for each row execute function public.freeze_billing_history();

-- These add guards rather than redefining any function released in 0001.
create or replace function public.guard_billed_game() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op <> 'INSERT' and (old.status = 'locked' or old.attendance_locked_at is not null) then
    if tg_op = 'DELETE' then
      raise exception 'game_attendance_is_locked' using errcode = '23514';
    end if;
    if (new.id, new.competition_id, new.game_type, new.start_time, new.timezone,
        new.venue_id, new.game_date, new.fee_override, new.no_show_fee_override,
        new.status, new.attendance_locked_at)
       is distinct from
       (old.id, old.competition_id, old.game_type, old.start_time, old.timezone,
        old.venue_id, old.game_date, old.fee_override, old.no_show_fee_override,
        old.status, old.attendance_locked_at) then
      raise exception 'game_attendance_is_locked' using errcode = '23514';
    end if;
  end if;
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      perform public.require_open_billing_date(old.game_date, null);
    end if;
    return old;
  end if;
  if new.status = 'locked' and (tg_op = 'INSERT' or old.status <> 'locked') then
    if tg_op = 'INSERT' then
      raise exception 'game_cannot_start_locked' using errcode = '23514';
    end if;
    if old.status <> 'completed' then
      raise exception 'game_must_be_completed' using errcode = '23514';
    end if;
    if (new.id, new.competition_id, new.game_type, new.start_time, new.timezone,
        new.venue_id, new.game_date, new.fee_override, new.no_show_fee_override)
       is distinct from
       (old.id, old.competition_id, old.game_type, old.start_time, old.timezone,
        old.venue_id, old.game_date, old.fee_override, old.no_show_fee_override) then
      raise exception 'game_finalisation_cannot_change_facts' using errcode = '23514';
    end if;
    perform public.write_game_attendance_charges(old.id);
    new.attendance_locked_at := now();
  end if;
  if (new.status = 'locked') <> (new.attendance_locked_at is not null) then
    raise exception 'game_attendance_lock_mismatch' using errcode = '23514';
  end if;
  -- Drafts deliberately do not block period closure. They cannot subsequently
  -- become published/completed historical games inside the sealed date range.
  if new.status <> 'draft' then
    if tg_op = 'INSERT' or old.status <> 'locked' then
      perform public.require_open_billing_date(new.game_date, null);
    end if;
  end if;
  if tg_op = 'UPDATE' and old.status not in ('draft','locked') then
    perform public.require_open_billing_date(old.game_date, null);
  end if;
  return new;
end $$;
-- Alphabetical ordering runs this after 0001's games_set_date trigger.
create trigger games_z_billing_guard before insert or update or delete on public.games
  for each row execute function public.guard_billed_game();

create or replace function public.guard_billed_registration() returns trigger
language plpgsql security definer set search_path = '' as $$
declare game_row public.games; target_game uuid;
begin
  target_game := case when tg_op = 'DELETE' then old.game_id else new.game_id end;
  select * into game_row from public.games where id = target_game;
  if not found then
    -- A parent-game DELETE may already hide its row in an FK cascade; the
    -- game guard checked that deletion before this child operation began.
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if game_row.status = 'locked' or game_row.attendance_locked_at is not null then
    if tg_op <> 'UPDATE' then
      raise exception 'game_attendance_is_locked' using errcode = '23514';
    end if;
    if (new.game_id, new.player_id, new.status, new.participation,
        new.attendance, new.checked_in_at, new.checked_in_by, new.late_cancel)
       is distinct from
       (old.game_id, old.player_id, old.status, old.participation,
        old.attendance, old.checked_in_at, old.checked_in_by, old.late_cancel) then
      raise exception 'game_attendance_is_locked' using errcode = '23514';
    end if;
  elsif game_row.status <> 'draft' then
    perform public.require_open_billing_date(game_row.game_date, null);
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger greg_billing_guard before insert or update or delete on public.game_registrations
  for each row execute function public.guard_billed_registration();

create trigger fee_schedules_billing_lock before insert or update or delete or truncate on public.fee_schedules
  for each statement execute function public.lock_billing_statement();
create trigger billing_periods_billing_lock before insert or update or delete or truncate on public.billing_periods
  for each statement execute function public.lock_billing_statement();
create trigger charges_billing_lock before insert or update or delete or truncate on public.charges
  for each statement execute function public.lock_billing_statement();
create trigger payments_billing_lock before insert or update or delete or truncate on public.payments
  for each statement execute function public.lock_billing_statement();
create trigger player_summaries_billing_lock before insert or update or delete or truncate on public.period_player_summaries
  for each statement execute function public.lock_billing_statement();
create trigger account_summaries_billing_lock before insert or update or delete or truncate on public.period_account_summaries
  for each statement execute function public.lock_billing_statement();
create trigger audit_log_billing_lock before insert or update or delete or truncate on public.audit_log
  for each statement execute function public.lock_billing_statement();
create trigger games_billing_lock before insert or update or delete or truncate on public.games
  for each statement execute function public.lock_billing_statement();
create trigger greg_billing_lock before insert or update or delete or truncate on public.game_registrations
  for each statement execute function public.lock_billing_statement();
create trigger players_billing_lock before insert or update or delete or truncate on public.players
  for each statement execute function public.lock_billing_statement();
create trigger competitions_billing_lock before insert or update or delete or truncate on public.competitions
  for each statement execute function public.lock_billing_statement();
create trigger profiles_billing_lock before insert or update or delete or truncate on public.profiles
  for each statement execute function public.lock_billing_statement();


-- =====================================================================
-- 5. BILLING FUNCTIONS AND INTERNAL WRITERS
-- =====================================================================

-- 5.1 What does this game cost a player? One definition, used by the
--     registration screen, the charge writer and the CSV export alike.
create or replace function public.resolve_game_fee(p_game uuid)
returns numeric
language sql stable set search_path = '' as $$
  select coalesce(
    g.fee_override,
    c.default_fee_per_game,
    (select fs.amount
       from public.fee_schedules fs
      where (fs.competition_id = g.competition_id
             or (fs.competition_id is null and fs.game_type = g.game_type))
        and (fs.game_type is null or fs.game_type = g.game_type)
        and fs.effective_from <= g.game_date
        and (fs.effective_to is null or fs.effective_to >= g.game_date)
      order by (fs.competition_id is not null) desc, fs.effective_from desc,
               fs.created_at desc, fs.id
      limit 1),
    0)
  from public.games g
  left join public.competitions c on c.id = g.competition_id
  where g.id = p_game
$$;

create or replace function public.resolve_no_show_fee(p_game uuid)
returns numeric
language sql stable set search_path = '' as $$
  select coalesce(g.no_show_fee_override, c.default_no_show_fee, 0)
  from public.games g
  left join public.competitions c on c.id = g.competition_id
  where g.id = p_game
$$;


-- 5.2 The game guard calls this private writer before moving completed→locked.
--     Direct owner status updates therefore cannot silently skip billing.
create or replace function public.write_game_attendance_charges(p_game uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare v_fee numeric; v_no_show numeric; v_game public.games;
begin
  perform public.lock_billing();
  perform pg_advisory_xact_lock(hashtextextended(p_game::text, 0));
  select * into v_game from public.games where id = p_game for update;
  if not found then
    raise exception 'game_not_found' using errcode = '23503';
  end if;
  if v_game.status in ('cancelled','locked') then
    return;
  end if;
  if v_game.status <> 'completed' then
    raise exception 'game_must_be_completed' using errcode = '23514';
  end if;
  perform public.require_open_billing_date(v_game.game_date, null);

  update public.game_registrations
     set attendance = 'absent'
   where game_id = p_game
     and status = 'registered'
     and participation in ('player','keeper')
     and attendance = 'unknown';

  v_fee     := public.resolve_game_fee(p_game);
  v_no_show := public.resolve_no_show_fee(p_game);

  -- the game fee, for everyone who actually played
  insert into public.charges (player_id, account_id, game_id, competition_id,
                              kind, description, amount, charge_date, source)
  select gr.player_id, p.payer_account_id, p_game, v_game.competition_id,
         'game_fee', v_game.title, v_fee, v_game.game_date, 'auto'
    from public.game_registrations gr
    join public.players p on p.id = gr.player_id
   where gr.game_id = p_game
     and gr.attendance = 'present'
     and gr.status = 'registered'
     and gr.participation in ('player','keeper')
     and v_fee > 0
  on conflict (game_id, player_id, kind)
    where source = 'auto' and voided_at is null and game_id is not null
    do nothing;

  -- the no-show fee, if the club charges one
  insert into public.charges (player_id, account_id, game_id, competition_id,
                              kind, description, amount, charge_date, source)
  select gr.player_id, p.payer_account_id, p_game, v_game.competition_id,
         'no_show', 'No-show: ' || v_game.title, v_no_show, v_game.game_date, 'auto'
    from public.game_registrations gr
    join public.players p on p.id = gr.player_id
   where gr.game_id = p_game
     and gr.attendance = 'absent'
     and gr.status = 'registered'
     and gr.participation in ('player','keeper')
     and v_no_show > 0
  on conflict (game_id, player_id, kind)
    where source = 'auto' and voided_at is null and game_id is not null
    do nothing;
end $$;

-- Retrying a successful finalization is a no-op, including after its period
-- closes. The private writer and partial unique index are defense in depth.
create or replace function public.finalise_game_attendance(p_game uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare game_status text;
begin
  perform public.lock_billing();
  perform pg_advisory_xact_lock(hashtextextended(p_game::text, 0));
  select status into game_status from public.games where id = p_game for update;
  if not found then
    raise exception 'game_not_found' using errcode = '23503';
  end if;
  if game_status in ('cancelled','locked') then
    return;
  end if;
  if game_status <> 'completed' then
    raise exception 'game_must_be_completed' using errcode = '23514';
  end if;
  update public.games
     set status = 'locked', attendance_locked_at = now()
   where id = p_game;
end $$;


-- 5.3 File every unassigned charge and payment into the period its date
--     falls in. Only touches open periods.
create or replace function public.assign_to_periods()
returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.lock_billing();
  update public.charges ch set billing_period_id = p.id
    from public.billing_periods p
   where ch.billing_period_id is null and p.status <> 'closed'
     and ch.charge_date between p.start_date and p.end_date;
  update public.payments pay set billing_period_id = p.id
    from public.billing_periods p
   where pay.billing_period_id is null and p.status <> 'closed'
     and pay.payment_date between p.start_date and p.end_date;
end $$;


-- 5.4 Close the quarter: freeze both snapshots. Refuses if any game in the
--     window still has unfinalised attendance, because that would silently
--     under-bill somebody.
-- Private snapshot writer used by the period guard. The guard, rather than a
-- forgeable GUC or an assumption about the caller, makes every close transition
-- execute these checks. Only the owner may insert snapshots in this phase;
-- future client grants for snapshots must remain SELECT-only.
create or replace function public.write_billing_period_summaries(p_period uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare v public.billing_periods;
begin
  perform public.lock_billing();
  select * into v from public.billing_periods where id = p_period for update;
  if not found then
    raise exception 'billing_period_not_found' using errcode = '23503';
  end if;
  if v.status = 'closed' then
    raise exception 'billing_period_is_closed' using errcode = '23514';
  end if;
  if exists (select 1 from public.billing_periods
              where id <> p_period and start_date < v.start_date and status <> 'closed')
     or exists (select 1 from public.billing_periods
                 where status = 'closed' and end_date >= v.start_date) then
    raise exception 'billing_period_close_out_of_order' using errcode = '23514';
  end if;
  if exists (select 1 from public.period_player_summaries where billing_period_id = p_period)
     or exists (select 1 from public.period_account_summaries where billing_period_id = p_period) then
    raise exception 'billing_period_snapshots_already_exist' using errcode = '23514';
  end if;

  if exists (select 1 from public.games g
              where g.game_date between v.start_date and v.end_date
                and g.status not in ('locked','cancelled','draft')) then
    raise exception 'billing_period_has_unfinalised_games' using errcode = '23514';
  end if;

  perform public.assign_to_periods();

  with att as (
    select gr.player_id,
           count(*) filter (where gr.status = 'registered' and gr.attendance = 'present') as present,
           count(*) filter (where gr.status = 'registered' and gr.attendance = 'present'
                              and g.game_type = 'league') as league,
           count(*) filter (where gr.status = 'registered' and gr.attendance = 'present'
                              and g.game_type in ('tournament','cup')) as tourn,
           count(*) filter (where gr.status = 'registered' and gr.attendance = 'present'
                              and g.game_type = 'pickup') as pickup,
           count(*) filter (where gr.status = 'registered' and gr.attendance = 'present'
                              and g.game_type in ('friendly','training')) as other,
           count(*) filter (where gr.status = 'registered' and gr.attendance = 'absent') as no_shows,
           count(*) filter (where gr.status = 'cancelled' and gr.late_cancel) as late_cancels
      from public.game_registrations gr
      join public.games g on g.id = gr.game_id
     where g.game_date between v.start_date and v.end_date
       -- Drafts are not played obligations. Cancelled games never contribute;
       -- only finalized registered players/keepers count toward attendance.
       and g.status = 'locked'
       and gr.participation in ('player','keeper')
       and (gr.status = 'registered' or (gr.status = 'cancelled' and gr.late_cancel))
     group by gr.player_id
  ), money as (
    select player_id, sum(amount) as total
      from public.charges
     where billing_period_id = p_period and voided_at is null and player_id is not null
     group by player_id
  ), ids as (
    select player_id from att
    union
    select player_id from money
  )
  insert into public.period_player_summaries (
    billing_period_id, player_id, account_id, games_attended,
    attended_league, attended_tournament, attended_pickup, attended_other,
    no_shows, late_cancels, charges_total)
  select p_period, i.player_id, pl.payer_account_id,
         coalesce(a.present, 0), coalesce(a.league, 0), coalesce(a.tourn, 0),
         coalesce(a.pickup, 0), coalesce(a.other, 0), coalesce(a.no_shows, 0),
         coalesce(a.late_cancels, 0), coalesce(m.total, 0)
    from ids i
    join public.players pl on pl.id = i.player_id
    left join att   a on a.player_id = i.player_id
    left join money m on m.player_id = i.player_id;

  insert into public.period_account_summaries (
    billing_period_id, account_id, opening_balance,
    charges_total, payments_total, closing_balance)
  select p_period,
         a.id,
         coalesce(o.opening, 0),
         coalesce(c.total, 0),
         coalesce(pm.total, 0),
         coalesce(o.opening, 0) + coalesce(c.total, 0) - coalesce(pm.total, 0)
    from public.profiles a
    left join lateral (
      select coalesce(sum(ch.amount), 0)
             - coalesce((select sum(p2.amount) from public.payments p2
                          where p2.account_id = a.id and p2.payment_date < v.start_date), 0)
             as opening
        from public.charges ch
       where ch.account_id = a.id and ch.voided_at is null
         and ch.charge_date < v.start_date) o on true
    left join lateral (
      select sum(ch.amount) as total from public.charges ch
       where ch.account_id = a.id and ch.billing_period_id = p_period
         and ch.voided_at is null) c on true
    left join lateral (
      select sum(pay.amount) as total from public.payments pay
       where pay.account_id = a.id and pay.billing_period_id = p_period) pm on true
   where coalesce(o.opening, 0) <> 0
      or coalesce(c.total, 0) <> 0
      or coalesce(pm.total, 0) <> 0;

end $$;

create or replace function public.close_billing_period(p_period uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare period_status text;
begin
  perform public.lock_billing();
  select status into period_status from public.billing_periods where id = p_period for update;
  if not found then
    raise exception 'billing_period_not_found' using errcode = '23503';
  end if;
  if period_status = 'closed' then
    raise exception 'billing_period_is_closed' using errcode = '23514';
  end if;
  -- The guard writes both snapshots before this state transition completes.
  update public.billing_periods set status = 'closed' where id = p_period;
end $$;


-- =====================================================================
-- 6. VIEWS the app reads
-- =====================================================================

-- Live balance for an account, over all time. This is the number that
-- actually matters; the period snapshots are the paper trail behind it.
create or replace view public.v_account_balance with (security_invoker = true) as
select a.id as account_id,
       coalesce(c.total, 0) as charges_total,
       coalesce(p.total, 0) as payments_total,
       coalesce(c.total, 0) - coalesce(p.total, 0) as balance
  from public.profiles a
  left join lateral (select sum(amount) total from public.charges
                      where account_id = a.id and voided_at is null) c on true
  left join lateral (select sum(amount) total from public.payments
                      where account_id = a.id) p on true;

-- One statement line per charge or payment, for the "why do I owe this?" screen.
create or replace view public.v_account_ledger with (security_invoker = true) as
select account_id, charge_date as entry_date, kind as entry_type,
       description, amount, 'charge'::text as direction, id as source_id
  from public.charges where voided_at is null
union all
select account_id, payment_date, method,
       coalesce(note, 'Payment received'), -amount, 'payment', id
  from public.payments;

-- Public roster: opt-in only, verified only.
create or replace view public.v_public_roster with (security_invoker = true) as
select p.id, p.display_name, p.preferred_number, p.default_positions, p.photo_url
  from public.players p
 where p.is_public and p.verification_status = 'verified';


-- =====================================================================
-- 7. ROW-LEVEL SECURITY
--   Roles come from the JWT (synced from profiles.roles above) so that
--   policies never re-query profiles — that would recurse.
-- =====================================================================

create or replace function public.app_roles() returns text[]
language plpgsql stable set search_path = '' as $$
declare claims jsonb;
begin
  if auth.uid() is null then return array[]::text[]; end if;
  claims := auth.jwt() -> 'app_metadata' -> 'roles';
  if jsonb_typeof(claims) is distinct from 'array' then return array[]::text[]; end if;
  if exists (select 1 from jsonb_array_elements(claims) item
              where jsonb_typeof(item) <> 'string') then
    return array[]::text[];
  end if;
  return array(select jsonb_array_elements_text(claims));
end $$;

create or replace function public.has_role(r text) returns boolean
language sql stable set search_path = '' as $$
  select coalesce(auth.uid() is not null and r = any(public.app_roles()), false)
$$;

create or replace function public.is_admin() returns boolean
language sql stable set search_path = '' as $$ select public.has_role('admin') $$;

-- Holding a scoped role over one competition, game or team. This is what
-- makes somebody the point of contact for a single tournament without
-- giving them any authority over the rest of the club.
create or replace function public.has_grant_on_competition(c uuid, roles text[])
returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and exists (select 1 from public.role_grants g
                  where g.account_id = auth.uid()
                    and g.competition_id = c
                    and g.role = any(roles))
$$;

create or replace function public.owns_player(p uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and exists (select 1 from public.players pl
                  where pl.id = p
                    and (pl.account_id = auth.uid()
                         or pl.guardian_account_id = auth.uid()))
$$;

-- Ownership is sufficient for private reads, but an account-bearing minor
-- cannot register itself. Account-less guardian identities always act through
-- their guardian. Date-of-birth changes are separately protected below.
create or replace function public.can_register_player(p uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and exists (
    select 1 from public.players pl where pl.id = p
      and (pl.guardian_account_id = auth.uid()
           or (pl.account_id = auth.uid()
               and (pl.date_of_birth is null
                    or pl.date_of_birth <= (current_date - interval '18 years')::date)))
  )
$$;

create or replace function public.manages_game(g uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and exists (
    select 1 from public.role_grants rg
    join public.games match on match.id = g
     where rg.account_id = auth.uid()
       and ((rg.role = 'captain' and
             (rg.game_id = match.id or rg.team_id = match.team_id
              or rg.competition_id = match.competition_id))
            or (rg.role = 'organiser' and rg.competition_id = match.competition_id)))
$$;

-- Baseline eligibility is checked as trusted SQL so hidden season/identity
-- rows cannot turn missing visibility into permission. Full registration UI,
-- notification and override workflows remain later issues.
create or replace function public.can_register_for_game(p_game uuid, p_player uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and public.can_register_player(p_player) and exists (
    select 1 from public.games g join public.players pl on pl.id = p_player
     where g.id = p_game and g.status = 'published'
       and g.start_time > now()
       and (g.registration_opens_at is null or g.registration_opens_at <= now())
       and (g.registration_closes_at is null or g.registration_closes_at > now())
       and (g.game_type in ('pickup','training')
            or (pl.verification_status = 'verified'
                and (pl.account_id is null or public.has_role('player'))
                and (g.game_type = 'friendly' or exists (
                  select 1 from public.competition_registrations cr
                   where cr.competition_id = g.competition_id
                     and cr.player_id = pl.id and cr.status = 'approved')))))
$$;

-- There is deliberately no public-row policy on players. A public-row policy
-- plus authenticated table-wide SELECT would reveal legal/medical/claim fields.
-- This projection is the only anonymous path to player information.
create or replace function public.read_public_roster()
returns table(id uuid, display_name text, preferred_number integer,
              default_positions text[], photo_url text)
language sql stable security definer set search_path = '' as $$
  select p.id, p.display_name, p.preferred_number, p.default_positions, p.photo_url
    from public.players p
   where p.is_public and p.verification_status = 'verified'
$$;

create or replace view public.v_public_roster with (security_invoker = true) as
select id, display_name, preferred_number, default_positions, photo_url
  from public.read_public_roster();

create or replace function public.read_game_emergency_contacts(p_game uuid)
returns table(player_id uuid, display_name text, emergency_contact_name text,
              emergency_contact_phone text, medical_notes text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not (public.is_admin() or public.manages_game(p_game)) then
    raise exception 'game_contacts_forbidden' using errcode = '42501';
  end if;
  return query
    select p.id, p.display_name, p.emergency_contact_name,
           p.emergency_contact_phone, p.medical_notes
      from public.game_registrations gr join public.players p on p.id = gr.player_id
     where gr.game_id = p_game and gr.status = 'registered';
end $$;

-- Preserve the released bodies and their transaction/immutability protocol.
-- Only these checked wrappers become RPCs; private originals/writers remain
-- revoked. JWT checks must never use current_user as authorization here:
-- SECURITY DEFINER necessarily runs as its owner for every caller.
alter function public.finalise_game_attendance(uuid) rename to finalise_game_attendance_internal;
alter function public.close_billing_period(uuid) rename to close_billing_period_internal;

create or replace function public.finalise_game_attendance(p_game uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not (public.is_admin() or public.manages_game(p_game)) then
    raise exception 'game_finalisation_forbidden' using errcode = '42501';
  end if;
  perform public.finalise_game_attendance_internal(p_game);
end $$;

create or replace function public.close_billing_period(p_period uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or public.is_admin() is not true then
    raise exception 'billing_close_forbidden' using errcode = '42501';
  end if;
  perform public.close_billing_period_internal(p_period);
end $$;

alter table public.profiles                  enable row level security;
alter table public.players                   enable row level security;
alter table public.role_grants               enable row level security;
alter table public.clubs                     enable row level security;
alter table public.venues                    enable row level security;
alter table public.teams                     enable row level security;
alter table public.competitions              enable row level security;
alter table public.games                     enable row level security;
alter table public.competition_registrations enable row level security;
alter table public.game_registrations        enable row level security;
alter table public.fee_schedules             enable row level security;
alter table public.billing_periods           enable row level security;
alter table public.charges                   enable row level security;
alter table public.payments                  enable row level security;
alter table public.period_player_summaries   enable row level security;
alter table public.period_account_summaries  enable row level security;
alter table public.audit_log                 enable row level security;

-- Guard functions are intentionally SECURITY INVOKER. For direct client DML
-- current_user is authenticated, even when the JWT says admin. For an Auth
-- bootstrap or a revoked trusted billing/waitlist writer it is the table owner.
-- This owner bypass must NEVER be copied into an exposed SECURITY DEFINER RPC.
create or replace function public.guard_role_change() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if current_user = pg_catalog.pg_get_userbyid((select relowner from pg_catalog.pg_class where oid = tg_relid)) then
    return new;
  end if;
  if auth.uid() is null or tg_op = 'INSERT' then
    raise exception 'profile_bootstrap_required' using errcode = '42501';
  end if;
  if (new.id, new.email, new.created_at) is distinct from (old.id, old.email, old.created_at) then
    raise exception 'profile_identity_immutable' using errcode = '42501';
  end if;
  if new.roles is distinct from old.roles and public.is_admin() is not true then
    raise exception 'profile_roles_forbidden' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger profiles_auth_guard before insert or update on public.profiles
  for each row execute function public.guard_role_change();

create or replace function public.guard_verification() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if current_user = pg_catalog.pg_get_userbyid((select relowner from pg_catalog.pg_class where oid = tg_relid)) then
    return new;
  end if;
  if auth.uid() is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' then
    if (new.id, new.account_id, new.guardian_account_id, new.claim_code, new.claimed_at, new.created_at)
       is distinct from
       (old.id, old.account_id, old.guardian_account_id, old.claim_code, old.claimed_at, old.created_at) then
      raise exception 'player_identity_immutable' using errcode = '42501';
    end if;
  end if;
  if public.is_admin() then return new; end if;
  if tg_op = 'INSERT' then
    if not coalesce((new.account_id = auth.uid() and new.guardian_account_id is null)
                    or (new.account_id is null and new.guardian_account_id = auth.uid()), false) then
      raise exception 'player_ownership_forbidden' using errcode = '42501';
    end if;
    if new.verification_status <> 'pending' or new.verification_note is not null
       or new.claim_code is not null or new.claimed_at is not null then
      raise exception 'player_verification_forbidden' using errcode = '42501';
    end if;
    if new.date_of_birth > (current_date - interval '18 years')::date
       and new.guardian_account_id is null then
      raise exception 'minor_requires_guardian' using errcode = '42501';
    end if;
    new.created_at := now();
  else
    if (new.verification_status, new.verification_note, new.date_of_birth)
       is distinct from (old.verification_status, old.verification_note, old.date_of_birth) then
      raise exception 'player_verification_forbidden' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
create trigger players_auth_guard before insert or update on public.players
  for each row execute function public.guard_verification();

create or replace function public.guard_fixture_scope() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if current_user = pg_catalog.pg_get_userbyid((select relowner from pg_catalog.pg_class where oid = tg_relid)) then
    return new;
  end if;
  if auth.uid() is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and new.id is distinct from old.id then
    raise exception 'fixture_identity_immutable' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    if new.created_by is not null and new.created_by <> auth.uid() then
      raise exception 'fixture_creator_forbidden' using errcode = '42501';
    end if;
    new.created_by := auth.uid();
    new.created_at := now();
  end if;
  if public.is_admin() then return new; end if;
  if tg_op = 'INSERT' then
    if public.has_grant_on_competition(new.competition_id, array['organiser']) is not true
       or new.status not in ('draft','published')
       or new.fee_override is not null or new.no_show_fee_override is not null
       or new.attendance_locked_at is not null then
      raise exception 'fixture_scope_forbidden' using errcode = '42501';
    end if;
  elsif (new.competition_id, new.team_id, new.home_team_id, new.away_team_id,
         new.game_type, new.fee_override, new.no_show_fee_override, new.created_by, new.created_at)
        is distinct from
        (old.competition_id, old.team_id, old.home_team_id, old.away_team_id,
         old.game_type, old.fee_override, old.no_show_fee_override, old.created_by, old.created_at) then
    raise exception 'fixture_scope_forbidden' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE'
     and (new.status = 'locked' or new.attendance_locked_at is distinct from old.attendance_locked_at)
     and public.manages_game(old.id) is not true then
    raise exception 'game_finalisation_forbidden' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger games_auth_guard before insert or update on public.games
  for each row execute function public.guard_fixture_scope();

create or replace function public.guard_competition_scope() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if current_user = pg_catalog.pg_get_userbyid((select relowner from pg_catalog.pg_class where oid = tg_relid)) then
    return new;
  end if;
  if auth.uid() is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and new.id is distinct from old.id then
    raise exception 'competition_identity_immutable' using errcode = '42501';
  end if;
  if public.is_admin() then return new; end if;
  if tg_op = 'INSERT' then
    raise exception 'competition_creation_forbidden' using errcode = '42501';
  end if;
  if (to_jsonb(new) - array['name','season_label','organiser','external_url','start_date',
                           'end_date','status','rules_url','description','updated_at'])
     is distinct from
     (to_jsonb(old) - array['name','season_label','organiser','external_url','start_date',
                           'end_date','status','rules_url','description','updated_at']) then
    raise exception 'competition_scope_forbidden' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger competitions_auth_guard before insert or update on public.competitions
  for each row execute function public.guard_competition_scope();

create or replace function public.guard_role_grant() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare target public.role_grants;
begin
  if current_user = pg_catalog.pg_get_userbyid((select relowner from pg_catalog.pg_class where oid = tg_relid)) then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if auth.uid() is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' then
    raise exception 'role_grant_updates_forbidden' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then target := old; else target := new; end if;
  if public.is_admin() is not true then
    if target.role not in ('captain','coach') or target.competition_id is null
       or target.game_id is not null or target.team_id is not null
       or public.has_grant_on_competition(target.competition_id, array['organiser']) is not true then
      raise exception 'role_grant_scope_forbidden' using errcode = '42501';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  if new.granted_by is not null and new.granted_by <> auth.uid() then
    raise exception 'role_grant_actor_forbidden' using errcode = '42501';
  end if;
  new.granted_by := auth.uid();
  new.created_at := now();
  return new;
end $$;
create trigger role_grants_auth_guard before insert or update or delete on public.role_grants
  for each row execute function public.guard_role_grant();
create trigger audit_role_grants after insert or update or delete on public.role_grants
  for each row execute function public.audit_row();

create or replace function public.guard_season_registration() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare organiser boolean;
begin
  if current_user = pg_catalog.pg_get_userbyid((select relowner from pg_catalog.pg_class where oid = tg_relid)) then
    return new;
  end if;
  if auth.uid() is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE'
     and (new.id, new.competition_id, new.player_id, new.created_at)
         is distinct from (old.id, old.competition_id, old.player_id, old.created_at) then
    raise exception 'season_registration_identity_immutable' using errcode = '42501';
  end if;
  organiser := public.has_grant_on_competition(new.competition_id, array['organiser']);
  if public.is_admin() then
    if new.status in ('approved','rejected')
       and (tg_op = 'INSERT' or new.status is distinct from old.status) then
      new.decided_by := auth.uid(); new.decided_at := now();
    end if;
    return new;
  end if;
  if tg_op = 'INSERT' then
    if public.can_register_player(new.player_id) is not true or new.status <> 'pending'
       or new.decided_by is not null or new.decided_at is not null then
      raise exception 'season_registration_forbidden' using errcode = '42501';
    end if;
    new.created_at := now();
    return new;
  end if;
  if organiser and new.status in ('approved','rejected') then
    new.decided_by := auth.uid(); new.decided_at := now();
    return new;
  end if;
  if public.can_register_player(old.player_id) is not true
     or (new.decided_by, new.decided_at) is distinct from (old.decided_by, old.decided_at)
     or (new.status is distinct from old.status and new.status not in ('pending','withdrawn')) then
    raise exception 'season_decision_forbidden' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger creg_auth_guard before insert or update on public.competition_registrations
  for each row execute function public.guard_season_registration();

create or replace function public.guard_attendance() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare own_identity boolean; staff boolean; game_row public.games;
begin
  if current_user = pg_catalog.pg_get_userbyid((select relowner from pg_catalog.pg_class where oid = tg_relid)) then
    return new;
  end if;
  if auth.uid() is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE'
     and (new.id, new.game_id, new.player_id, new.created_at)
         is distinct from (old.id, old.game_id, old.player_id, old.created_at) then
    raise exception 'registration_identity_forbidden' using errcode = '42501';
  end if;
  if public.is_admin() then return new; end if;
  own_identity := public.can_register_player(new.player_id);
  staff := public.manages_game(new.game_id);
  if tg_op = 'INSERT' then
    if own_identity is not true or public.can_register_for_game(new.game_id, new.player_id) is not true
       or new.status not in ('registered','waitlisted')
       or new.participation not in ('player','keeper')
       or new.attendance <> 'unknown' or new.checked_in_at is not null
       or new.checked_in_by is not null or new.late_cancel or new.cancelled_at is not null
       or (new.registered_by is not null and new.registered_by <> auth.uid())
       or new.registered_at is distinct from now() then
      raise exception 'registration_insert_forbidden' using errcode = '42501';
    end if;
    new.registered_by := auth.uid(); new.created_at := now();
    return new;
  end if;
  if own_identity is not true then
    -- Staff can check a child in, but may not register/cancel/reparent the child
    -- or change the child's playing/fee status. The same restriction covers
    -- other adults until an explicit staff registration workflow is delivered.
    if staff is not true
       or old.status <> 'registered'
       or (to_jsonb(new) - array['attendance','checked_in_at','checked_in_by','updated_at'])
          is distinct from
          (to_jsonb(old) - array['attendance','checked_in_at','checked_in_by','updated_at']) then
      raise exception 'registration_staff_fields_forbidden' using errcode = '42501';
    end if;
  else
    if (new.registered_by, new.registered_at, new.cancelled_at, new.late_cancel)
       is distinct from (old.registered_by, old.registered_at, old.cancelled_at, old.late_cancel)
       or new.participation not in ('player','keeper') then
      raise exception 'registration_metadata_forbidden' using errcode = '42501';
    end if;
    if new.status is distinct from old.status then
      if old.attendance <> 'unknown' then
        raise exception 'checked_in_registration_forbidden' using errcode = '42501';
      end if;
      select * into game_row from public.games where id = new.game_id;
      if not found or game_row.status not in ('published','reg_closed') or game_row.start_time <= now() then
        raise exception 'registration_window_closed' using errcode = '42501';
      end if;
      if new.status = 'cancelled' then
        new.cancelled_at := now();
        new.late_cancel := old.status = 'registered'
          and coalesce(game_row.registration_closes_at < now(), false);
      elsif old.status = 'cancelled'
            and public.can_register_for_game(new.game_id, new.player_id) then
        new.cancelled_at := null; new.late_cancel := false; new.registered_at := now();
      else
        raise exception 'registration_transition_forbidden' using errcode = '42501';
      end if;
    end if;
  end if;
  if (new.attendance, new.checked_in_at, new.checked_in_by)
     is distinct from (old.attendance, old.checked_in_at, old.checked_in_by) then
    if staff is not true then
      raise exception 'attendance_forbidden' using errcode = '42501';
    end if;
    new.checked_in_by := case when new.attendance = 'unknown' then null else auth.uid() end;
    new.checked_in_at := case when new.attendance = 'present' then now() else null end;
  end if;
  return new;
end $$;
create trigger greg_auth_guard before insert or update on public.game_registrations
  for each row execute function public.guard_attendance();

-- Separate anonymous policies never invoke authenticated-only helper functions.
create policy profiles_read on public.profiles for select to authenticated
  using (auth.uid() is not null and (id = auth.uid() or public.is_admin()));
create policy profiles_update on public.profiles for update to authenticated
  using (auth.uid() is not null and (id = auth.uid() or public.is_admin()))
  with check (auth.uid() is not null and (id = auth.uid() or public.is_admin()));

create policy players_read on public.players for select to authenticated
  using (auth.uid() is not null and (public.is_admin()
    or account_id = auth.uid() or guardian_account_id = auth.uid()));
create policy players_insert on public.players for insert to authenticated
  with check (auth.uid() is not null and (public.is_admin()
    or (account_id = auth.uid() and guardian_account_id is null)
    or (account_id is null and guardian_account_id = auth.uid())));
create policy players_update on public.players for update to authenticated
  using (auth.uid() is not null and (public.is_admin()
    or account_id = auth.uid() or guardian_account_id = auth.uid()))
  with check (auth.uid() is not null and (public.is_admin()
    or account_id = auth.uid() or guardian_account_id = auth.uid()));

create policy games_public_read on public.games for select to anon, authenticated
  using (status <> 'draft');
create policy games_staff_read on public.games for select to authenticated
  using (auth.uid() is not null and (public.is_admin() or public.manages_game(id)
    or public.has_grant_on_competition(competition_id, array['organiser'])));
create policy games_insert on public.games for insert to authenticated
  with check (auth.uid() is not null and (public.is_admin()
    or public.has_grant_on_competition(competition_id, array['organiser'])));
create policy games_update on public.games for update to authenticated
  using (auth.uid() is not null and (public.is_admin()
    or public.has_grant_on_competition(competition_id, array['organiser'])))
  with check (auth.uid() is not null and (public.is_admin()
    or public.has_grant_on_competition(competition_id, array['organiser'])));

create policy competitions_public_read on public.competitions for select to anon, authenticated
  using (status <> 'draft');
create policy competitions_staff_read on public.competitions for select to authenticated
  using (auth.uid() is not null and (public.is_admin()
    or public.has_grant_on_competition(id, array['organiser'])));
create policy competitions_insert on public.competitions for insert to authenticated
  with check (auth.uid() is not null and public.is_admin());
create policy competitions_update on public.competitions for update to authenticated
  using (auth.uid() is not null and (public.is_admin()
    or public.has_grant_on_competition(id, array['organiser'])))
  with check (auth.uid() is not null and (public.is_admin()
    or public.has_grant_on_competition(id, array['organiser'])));

-- Contact fields and venue gate-code notes are omitted from public column
-- grants, including for authenticated clients. A future admin-only projection
-- can retrieve them; do not add table-wide SELECT to fix a SELECT * request.
-- Anonymous game reads similarly omit game notes and the creator account;
-- authenticated members may read the operational notes of visible games.
create policy clubs_read on public.clubs for select to anon, authenticated using (true);
create policy clubs_insert on public.clubs for insert to authenticated
  with check (auth.uid() is not null and public.is_admin());
create policy clubs_update on public.clubs for update to authenticated
  using (auth.uid() is not null and public.is_admin())
  with check (auth.uid() is not null and public.is_admin());
create policy venues_read on public.venues for select to anon, authenticated using (true);
create policy venues_insert on public.venues for insert to authenticated
  with check (auth.uid() is not null and public.is_admin());
create policy venues_update on public.venues for update to authenticated
  using (auth.uid() is not null and public.is_admin())
  with check (auth.uid() is not null and public.is_admin());
create policy teams_read on public.teams for select to anon, authenticated using (true);
create policy teams_insert on public.teams for insert to authenticated
  with check (auth.uid() is not null and public.is_admin());
create policy teams_update on public.teams for update to authenticated
  using (auth.uid() is not null and public.is_admin())
  with check (auth.uid() is not null and public.is_admin());
create policy fees_read on public.fee_schedules for select to anon, authenticated using (true);
create policy fees_insert on public.fee_schedules for insert to authenticated
  with check (auth.uid() is not null and public.is_admin());
create policy fees_update on public.fee_schedules for update to authenticated
  using (auth.uid() is not null and public.is_admin())
  with check (auth.uid() is not null and public.is_admin());

create policy greg_read on public.game_registrations for select to authenticated
  using (auth.uid() is not null and (public.is_admin() or public.owns_player(player_id)
    or public.manages_game(game_id)));
create policy greg_insert on public.game_registrations for insert to authenticated
  with check (auth.uid() is not null and (public.is_admin()
    or public.can_register_for_game(game_id, player_id)));
create policy greg_update on public.game_registrations for update to authenticated
  using (auth.uid() is not null and (public.is_admin() or public.owns_player(player_id)
    or public.manages_game(game_id)))
  with check (auth.uid() is not null and (public.is_admin() or public.owns_player(player_id)
    or public.manages_game(game_id)));

create policy creg_read on public.competition_registrations for select to authenticated
  using (auth.uid() is not null and (public.is_admin() or public.owns_player(player_id)
    or public.has_grant_on_competition(competition_id, array['organiser'])));
create policy creg_insert on public.competition_registrations for insert to authenticated
  with check (auth.uid() is not null and (public.is_admin() or public.can_register_player(player_id)));
create policy creg_update on public.competition_registrations for update to authenticated
  using (auth.uid() is not null and (public.is_admin() or public.owns_player(player_id)
    or public.has_grant_on_competition(competition_id, array['organiser'])))
  with check (auth.uid() is not null and (public.is_admin() or public.owns_player(player_id)
    or public.has_grant_on_competition(competition_id, array['organiser'])));

-- Financial ownership is the historical payer, not today's identity/guardian
-- link. Moving guardians must not expose the previous payer's statements.
create policy charges_read on public.charges for select to authenticated
  using (auth.uid() is not null and (public.is_admin() or account_id = auth.uid()));
create policy charges_insert on public.charges for insert to authenticated
  with check (auth.uid() is not null and public.is_admin());
create policy charges_update on public.charges for update to authenticated
  using (auth.uid() is not null and public.is_admin())
  with check (auth.uid() is not null and public.is_admin());
create policy payments_read on public.payments for select to authenticated
  using (auth.uid() is not null and (public.is_admin() or account_id = auth.uid()));
create policy payments_insert on public.payments for insert to authenticated
  with check (auth.uid() is not null and public.is_admin());
create policy pps_read on public.period_player_summaries for select to authenticated
  using (auth.uid() is not null and (public.is_admin() or account_id = auth.uid()));
create policy pas_read on public.period_account_summaries for select to authenticated
  using (auth.uid() is not null and (public.is_admin() or account_id = auth.uid()));
create policy periods_read on public.billing_periods for select to authenticated
  using (auth.uid() is not null and (public.is_admin()
    or exists (select 1 from public.charges ch
                where ch.billing_period_id = billing_periods.id and ch.account_id = auth.uid())
    or exists (select 1 from public.payments pay
                where pay.billing_period_id = billing_periods.id and pay.account_id = auth.uid())
    or exists (select 1 from public.period_account_summaries s
                where s.billing_period_id = billing_periods.id and s.account_id = auth.uid())));
create policy periods_insert on public.billing_periods for insert to authenticated
  with check (auth.uid() is not null and public.is_admin());
create policy periods_update on public.billing_periods for update to authenticated
  using (auth.uid() is not null and public.is_admin())
  with check (auth.uid() is not null and public.is_admin());
create policy audit_read on public.audit_log for select to authenticated
  using (auth.uid() is not null and public.is_admin());

create policy grants_read on public.role_grants for select to authenticated
  using (auth.uid() is not null and (public.is_admin() or account_id = auth.uid()
    or public.has_grant_on_competition(competition_id, array['organiser'])));
create policy grants_insert on public.role_grants for insert to authenticated
  with check (auth.uid() is not null and (public.is_admin()
    or (role in ('captain','coach') and competition_id is not null and game_id is null and team_id is null
        and public.has_grant_on_competition(competition_id, array['organiser']))));
create policy grants_delete on public.role_grants for delete to authenticated
  using (auth.uid() is not null and (public.is_admin()
    or (role in ('captain','coach') and competition_id is not null and game_id is null and team_id is null
        and public.has_grant_on_competition(competition_id, array['organiser']))));

-- Revoke first, then grant the exact application surface. No table DELETE
-- except controlled grant revocation; no sequence/TRUNCATE/REFERENCES/TRIGGER
-- privileges. All snapshot/audit writes stay behind trusted internal writers.
revoke all on table public.profiles, public.players, public.role_grants, public.clubs,
  public.venues, public.teams, public.competitions, public.games,
  public.competition_registrations, public.game_registrations, public.fee_schedules,
  public.billing_periods, public.charges, public.payments, public.period_player_summaries,
  public.period_account_summaries, public.audit_log from public, anon, authenticated;
revoke all on table public.v_account_balance, public.v_account_ledger, public.v_public_roster
  from public, anon, authenticated;
revoke all on sequence public.audit_log_id_seq from public, anon, authenticated;

revoke all on function public.app_roles() from public, anon, authenticated;
revoke all on function public.has_role(text) from public, anon, authenticated;
revoke all on function public.is_admin() from public, anon, authenticated;
revoke all on function public.has_grant_on_competition(uuid, text[]) from public, anon, authenticated;
revoke all on function public.owns_player(uuid) from public, anon, authenticated;
revoke all on function public.can_register_player(uuid) from public, anon, authenticated;
revoke all on function public.manages_game(uuid) from public, anon, authenticated;
revoke all on function public.can_register_for_game(uuid, uuid) from public, anon, authenticated;
revoke all on function public.read_public_roster() from public, anon, authenticated;
revoke all on function public.read_game_emergency_contacts(uuid) from public, anon, authenticated;
revoke all on function public.finalise_game_attendance_internal(uuid) from public, anon, authenticated;
revoke all on function public.close_billing_period_internal(uuid) from public, anon, authenticated;
revoke all on function public.finalise_game_attendance(uuid) from public, anon, authenticated;
revoke all on function public.close_billing_period(uuid) from public, anon, authenticated;
revoke all on function public.guard_role_change() from public, anon, authenticated;
revoke all on function public.guard_verification() from public, anon, authenticated;
revoke all on function public.guard_fixture_scope() from public, anon, authenticated;
revoke all on function public.guard_competition_scope() from public, anon, authenticated;
revoke all on function public.guard_role_grant() from public, anon, authenticated;
revoke all on function public.guard_season_registration() from public, anon, authenticated;
revoke all on function public.guard_attendance() from public, anon, authenticated;

grant usage on schema public to anon, authenticated;
grant select on table public.competitions, public.teams, public.fee_schedules
  to anon, authenticated;
grant select (id, competition_id, team_id, game_type, title, opponent, home_away,
  home_team_id, away_team_id, stage_label, round_number, venue_id, field_label,
  timezone, gather_time, start_time, end_time, game_date, capacity, min_players,
  waitlist_enabled, registration_opens_at, registration_closes_at, kit_color,
  fee_override, no_show_fee_override, status, cancellation_reason, attendance_locked_at,
  created_at, updated_at) on table public.games to anon;
grant select on table public.games to authenticated;
grant select (id, name, short_name, crest_url, city, is_us, created_at, updated_at)
  on table public.clubs to anon, authenticated;
grant select (id, name, address, map_url, surface, timezone, created_at, updated_at)
  on table public.venues to anon, authenticated;
grant select on table public.profiles, public.players, public.role_grants,
  public.competition_registrations, public.game_registrations, public.billing_periods,
  public.charges, public.payments, public.period_player_summaries,
  public.period_account_summaries, public.audit_log to authenticated;
grant update (display_name, phone, locale, roles) on table public.profiles to authenticated;
grant insert, update on table public.players, public.competitions, public.games,
  public.competition_registrations, public.game_registrations, public.clubs, public.venues,
  public.teams, public.fee_schedules, public.billing_periods to authenticated;
grant insert, delete on table public.role_grants to authenticated;
-- Future hosted-entry fees cannot be inserted by any client until their
-- referenced entry model and validation arrive. Owner-only writers are intact.
grant insert (id, player_id, account_id, game_id, competition_id, billing_period_id,
  kind, description, amount, charge_date, source) on table public.charges to authenticated;
grant insert on table public.payments to authenticated;
grant update (voided_at, void_reason) on table public.charges to authenticated;
grant select on table public.v_account_balance, public.v_account_ledger to authenticated;
grant select on table public.v_public_roster to anon, authenticated;
grant execute on function public.app_roles(), public.has_role(text), public.is_admin(),
  public.has_grant_on_competition(uuid, text[]), public.owns_player(uuid),
  public.can_register_player(uuid), public.manages_game(uuid),
  public.can_register_for_game(uuid, uuid), public.read_game_emergency_contacts(uuid),
  public.finalise_game_attendance(uuid), public.close_billing_period(uuid) to authenticated;
grant execute on function public.read_public_roster() to anon, authenticated;


-- =====================================================================
-- 8. AUDIT
-- =====================================================================

create or replace function public.audit_row() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.audit_log (actor_id, action, table_name, row_id, before, after)
  values (auth.uid(), lower(tg_op), tg_table_name,
          coalesce(new.id, old.id)::text,
          case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) end,
          case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) end);
  return coalesce(new, old);
end $$;

create trigger audit_charges  after insert or update or delete on public.charges
  for each row execute function public.audit_row();
create trigger audit_payments after insert or update or delete on public.payments
  for each row execute function public.audit_row();
create trigger audit_profiles after update on public.profiles
  for each row execute function public.audit_row();
create trigger audit_periods  after update on public.billing_periods
  for each row execute function public.audit_row();

-- RLS and object privileges ship with the tables, not in a later policy PR.
-- SECURITY INVOKER views preserve the caller's future base-table policies.
-- Supabase's default table/sequence grants and default PUBLIC function EXECUTE
-- must be revoked explicitly. A privileged database owner can still maintain
-- the database; these grants are not intended to sandbox its administrator.
alter table public.fee_schedules enable row level security;
alter table public.billing_periods enable row level security;
alter table public.charges enable row level security;
alter table public.payments enable row level security;
alter table public.period_player_summaries enable row level security;
alter table public.period_account_summaries enable row level security;
alter table public.audit_log enable row level security;

revoke all on table public.fee_schedules, public.billing_periods, public.charges,
  public.payments, public.period_player_summaries, public.period_account_summaries,
  public.audit_log from public, anon, authenticated;
revoke all on table public.v_account_balance, public.v_account_ledger,
  public.v_public_roster from public, anon, authenticated;
revoke all on sequence public.audit_log_id_seq from public, anon, authenticated;

revoke all on function public.lock_billing() from public, anon, authenticated;
revoke all on function public.lock_billing_statement() from public, anon, authenticated;
revoke all on function public.require_open_billing_date(date, uuid) from public, anon, authenticated;
revoke all on function public.charges_are_immutable() from public, anon, authenticated;
revoke all on function public.payments_are_immutable() from public, anon, authenticated;
revoke all on function public.guard_billing_period() from public, anon, authenticated;
revoke all on function public.freeze_billing_history() from public, anon, authenticated;
revoke all on function public.guard_billed_game() from public, anon, authenticated;
revoke all on function public.guard_billed_registration() from public, anon, authenticated;
revoke all on function public.resolve_game_fee(uuid) from public, anon, authenticated;
revoke all on function public.resolve_no_show_fee(uuid) from public, anon, authenticated;
revoke all on function public.write_game_attendance_charges(uuid) from public, anon, authenticated;
revoke all on function public.finalise_game_attendance(uuid) from public, anon, authenticated;
revoke all on function public.assign_to_periods() from public, anon, authenticated;
revoke all on function public.write_billing_period_summaries(uuid) from public, anon, authenticated;
revoke all on function public.close_billing_period(uuid) from public, anon, authenticated;
revoke all on function public.audit_row() from public, anon, authenticated;


-- =====================================================================
-- 9. HOSTED TOURNAMENTS  (phase 2 — additive, nothing above changes)
--
--   Turning on the case where CalBlue *runs* the competition and other
--   clubs enter it. Everything in this section is a new table or a new
--   policy; the member-facing model in sections 1–8 is untouched, and a
--   Saturday pickup behaves exactly as it did before.
-- =====================================================================

-- One club's team entering one tournament we host.
create table public.tournament_entries (
  id                  uuid primary key default gen_random_uuid(),
  competition_id      uuid not null references public.competitions(id) on delete cascade,
  team_id             uuid not null references public.teams(id) on delete restrict,
  manager_account_id  uuid references public.profiles(id) on delete set null,
  status              text not null default 'draft'
                      check (status in ('draft','submitted','approved',
                                        'waitlisted','rejected','withdrawn')),
  group_id            uuid,                       -- set below, after groups exist
  seed                int,
  contact_name        text,
  contact_email       citext,
  contact_phone       text,
  entry_fee_amount    numeric(10,2) check (entry_fee_amount >= 0),
  note                text,
  submitted_at        timestamptz,
  decided_at          timestamptz,
  decided_by          uuid references public.profiles(id),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (competition_id, team_id)
);
create index entries_by_comp    on public.tournament_entries(competition_id, status);
create index entries_by_manager on public.tournament_entries(manager_account_id);
create trigger entries_touch before update on public.tournament_entries
  for each row execute function public.touch_updated_at();

-- Only a competition in 'host' mode can take entries.
create or replace function public.check_entry_is_hosted() returns trigger
language plpgsql as $$
begin
  if (select hosting_mode from public.competitions where id = new.competition_id)
     <> 'host' then
    raise exception 'this competition does not accept team entries';
  end if;
  return new;
end $$;
create trigger entries_hosted before insert or update of competition_id
  on public.tournament_entries
  for each row execute function public.check_entry_is_hosted();

-- Group stage, if the tournament has one. Knockout rounds are handled by
-- games.stage_label + round_number rather than a bracket engine.
create table public.competition_groups (
  id             uuid primary key default gen_random_uuid(),
  competition_id uuid not null references public.competitions(id) on delete cascade,
  label          text not null,                   -- 'Group A'
  sort_order     int  not null default 0,
  created_at     timestamptz not null default now(),
  unique (competition_id, label)
);
alter table public.tournament_entries
  add constraint entries_group_fk foreign key (group_id)
  references public.competition_groups(id) on delete set null;

-- The squad a visiting club submits. Reuses `players` — which is exactly why
-- players.account_id is nullable: a visiting player never needs a login.
create table public.entry_roster (
  id             uuid primary key default gen_random_uuid(),
  entry_id       uuid not null references public.tournament_entries(id) on delete cascade,
  player_id      uuid not null references public.players(id) on delete restrict,
  jersey_number  int check (jersey_number between 0 and 99),
  positions      text[] not null default '{}',
  status         text not null default 'submitted'
                 check (status in ('submitted','approved','ineligible')),
  note           text,
  created_at     timestamptz not null default now(),
  unique (entry_id, player_id)
);
create unique index entry_roster_number
  on public.entry_roster(entry_id, jersey_number)
  where jersey_number is not null and status <> 'ineligible';

-- Results. Both managers confirm; an admin can override.
create table public.game_results (
  game_id            uuid primary key references public.games(id) on delete cascade,
  home_score         int not null check (home_score >= 0),
  away_score         int not null check (away_score >= 0),
  outcome            text not null default 'played'
                     check (outcome in ('played','home_forfeit','away_forfeit','abandoned')),
  confirmed_by_home  boolean not null default false,
  confirmed_by_away  boolean not null default false,
  recorded_by        uuid references public.profiles(id),
  recorded_at        timestamptz not null default now(),
  note               text
);

-- Optional, and worth having: it is what produces a top-scorer table.
create table public.game_events (
  id          uuid primary key default gen_random_uuid(),
  game_id     uuid not null references public.games(id) on delete cascade,
  team_id     uuid references public.teams(id) on delete set null,
  player_id   uuid references public.players(id) on delete set null,
  minute      int check (minute between 0 and 130),
  kind        text not null
              check (kind in ('goal','own_goal','assist','yellow','red')),
  note        text,
  recorded_by uuid references public.profiles(id),
  created_at  timestamptz not null default now()
);
create index events_by_game on public.game_events(game_id);

-- Entry fees are ordinary charges, owed by the manager's account.
alter table public.charges
  add constraint charges_entry_fk foreign key (entry_id)
  references public.tournament_entries(id) on delete restrict;

-- A visiting club's manager is one more scoped grant, exactly like a captain.
alter table public.role_grants
  add column tournament_entry_id uuid
  references public.tournament_entries(id) on delete cascade;
alter table public.role_grants drop constraint role_grant_scope_required;
alter table public.role_grants
  add constraint role_grant_scope_required
  check (competition_id is not null or game_id is not null
         or team_id is not null or tournament_entry_id is not null);
alter table public.role_grants drop constraint role_grant_allowed;
alter table public.role_grants
  add constraint role_grant_allowed
  check (role in ('organiser','manager','captain','coach','treasurer',
                  'team_manager'));


-- --- the tables the public tournament pages read ---------------------

create or replace view public.v_standings as
with sides as (
  select g.competition_id, g.home_team_id as team_id,
         r.home_score as gf, r.away_score as ga
    from public.games g
    join public.game_results r on r.game_id = g.id
   where r.outcome <> 'abandoned'
     and g.home_team_id is not null and g.away_team_id is not null
  union all
  select g.competition_id, g.away_team_id,
         r.away_score, r.home_score
    from public.games g
    join public.game_results r on r.game_id = g.id
   where r.outcome <> 'abandoned'
     and g.home_team_id is not null and g.away_team_id is not null
)
select s.competition_id,
       e.group_id,
       s.team_id,
       count(*)                                   as played,
       count(*) filter (where s.gf > s.ga)        as won,
       count(*) filter (where s.gf = s.ga)        as drawn,
       count(*) filter (where s.gf < s.ga)        as lost,
       sum(s.gf)                                  as goals_for,
       sum(s.ga)                                  as goals_against,
       sum(s.gf) - sum(s.ga)                      as goal_difference,
       count(*) filter (where s.gf > s.ga) * c.points_win
     + count(*) filter (where s.gf = s.ga) * c.points_draw as points
  from sides s
  join public.competitions c on c.id = s.competition_id
  left join public.tournament_entries e
         on e.competition_id = s.competition_id and e.team_id = s.team_id
 group by s.competition_id, e.group_id, s.team_id, c.points_win, c.points_draw;

create or replace view public.v_scorers as
select g.competition_id, ev.team_id, ev.player_id,
       count(*) filter (where ev.kind = 'goal')   as goals,
       count(*) filter (where ev.kind = 'assist') as assists
  from public.game_events ev
  join public.games g on g.id = ev.game_id
 where ev.kind in ('goal','assist') and ev.player_id is not null
 group by g.competition_id, ev.team_id, ev.player_id;


-- --- who may touch what ----------------------------------------------

create or replace function public.manages_entry(e uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.tournament_entries te
     where te.id = e
       and (te.manager_account_id = auth.uid()
            or exists (select 1 from public.role_grants rg
                        where rg.account_id = auth.uid()
                          and rg.tournament_entry_id = te.id)))
$$;

alter table public.tournament_entries  enable row level security;
alter table public.competition_groups  enable row level security;
alter table public.entry_roster        enable row level security;
alter table public.game_results        enable row level security;
alter table public.game_events         enable row level security;

-- an approved entry is public (it is on the fixture list); your own entry is
-- visible to you at every status
create policy entries_read on public.tournament_entries for select
  using (public.is_admin()
         or status = 'approved'
         or public.manages_entry(id));
create policy entries_insert on public.tournament_entries for insert
  with check (public.is_admin() or manager_account_id = auth.uid());
create policy entries_update on public.tournament_entries for update
  using (public.is_admin() or public.manages_entry(id));
-- a manager may edit their entry but never approve it, seed it, or set its fee
create or replace function public.guard_entry_decision() returns trigger
language plpgsql as $$
begin
  if (new.status, new.seed, new.group_id, new.entry_fee_amount)
     is distinct from (old.status, old.seed, old.group_id, old.entry_fee_amount)
     and not public.is_admin() then
    -- the one status change a manager may make is withdrawing or submitting
    if new.status not in ('submitted','withdrawn')
       or (new.seed, new.group_id, new.entry_fee_amount)
          is distinct from (old.seed, old.group_id, old.entry_fee_amount) then
      raise exception 'only an admin may accept, seed or price an entry';
    end if;
  end if;
  return new;
end $$;
create trigger entries_guard before update on public.tournament_entries
  for each row execute function public.guard_entry_decision();

create policy groups_read on public.competition_groups for select using (true);
create policy groups_write on public.competition_groups for all
  using (public.is_admin()) with check (public.is_admin());

-- a squad list is visible to its own manager and to admins; to everyone else
-- only if the organiser turned rosters on for that tournament
create policy roster_read on public.entry_roster for select
  using (public.is_admin()
         or public.manages_entry(entry_id)
         or exists (select 1 from public.tournament_entries te
                      join public.competitions c on c.id = te.competition_id
                     where te.id = entry_id and c.roster_public
                       and te.status = 'approved'));
create policy roster_write on public.entry_roster for all
  using (public.is_admin() or public.manages_entry(entry_id))
  with check (public.is_admin() or public.manages_entry(entry_id));

create policy results_read on public.game_results for select using (true);
create policy results_write on public.game_results for all
  using (public.is_admin() or public.manages_game(game_id))
  with check (public.is_admin() or public.manages_game(game_id));

create policy events_read on public.game_events for select using (true);
create policy events_write on public.game_events for all
  using (public.is_admin() or public.manages_game(game_id))
  with check (public.is_admin() or public.manages_game(game_id));


-- A visiting manager needs to create and read the people on their own squad.
-- Those people have no login, so the ordinary "it's my account" rules in
-- section 7 do not reach them. RLS policies are OR-ed, so these widen the
-- existing ones rather than replacing them.
create policy players_read_by_entry_manager on public.players for select
  using (exists (select 1 from public.entry_roster er
                  where er.player_id = players.id
                    and public.manages_entry(er.entry_id)));

create policy players_insert_by_entry_manager on public.players for insert
  with check (account_id is null
              and exists (select 1 from public.tournament_entries te
                           where te.manager_account_id = auth.uid()));

create policy players_update_by_entry_manager on public.players for update
  using (account_id is null
         and exists (select 1 from public.entry_roster er
                      where er.player_id = players.id
                        and public.manages_entry(er.entry_id)));


-- Confirming a result. The organiser records the score; each side confirms
-- it. A side-manager may flip their own confirmation flag and nothing else.
create or replace function public.manages_game_side(g uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1
      from public.games gm
      join public.tournament_entries te
        on te.competition_id = gm.competition_id
       and te.team_id in (gm.home_team_id, gm.away_team_id)
     where gm.id = g and public.manages_entry(te.id))
$$;

drop policy results_write on public.game_results;
create policy results_write on public.game_results for all
  using (public.is_admin() or public.manages_game(game_id)
         or public.manages_game_side(game_id))
  with check (public.is_admin() or public.manages_game(game_id)
              or public.manages_game_side(game_id));

create or replace function public.guard_result_confirmation() returns trigger
language plpgsql as $$
begin
  if public.is_admin() or public.manages_game(new.game_id) then
    return new;
  end if;
  if (new.home_score, new.away_score, new.outcome, new.note)
     is distinct from (old.home_score, old.away_score, old.outcome, old.note) then
    raise exception 'a team manager may confirm a score, not change it';
  end if;
  return new;
end $$;

create trigger results_guard before update on public.game_results
  for each row execute function public.guard_result_confirmation();


-- =====================================================================
-- 10. CLIENTS: PUSH AND NOTIFICATIONS  (phase 2 — see DESIGN.md §12)
--
--   A phone app needs no new domain tables: it authenticates as the member
--   and the policies in section 7 already decide what it may see. These two
--   exist so we can reach a member at all, and they are wanted for email
--   reminders whether or not an app is ever built.
-- =====================================================================

create table public.devices (
  id           uuid primary key default gen_random_uuid(),
  account_id   uuid not null references public.profiles(id) on delete cascade,
  platform     text not null check (platform in ('ios','android','web')),
  push_token   text not null,
  app_version  text,
  last_seen_at timestamptz not null default now(),
  created_at   timestamptz not null default now(),
  unique (platform, push_token)
);
create index devices_by_account on public.devices(account_id);

create table public.notifications (
  id            uuid primary key default gen_random_uuid(),
  account_id    uuid not null references public.profiles(id) on delete cascade,
  kind          text not null
                check (kind in ('registration_confirmed','waitlist_promoted',
                                'game_reminder','game_cancelled',
                                'statement_ready','entry_decision')),
  title         text not null,
  body          text,
  payload       jsonb not null default '{}'::jsonb,   -- deep-link target
  scheduled_for timestamptz not null default now(),
  sent_at       timestamptz,
  read_at       timestamptz,
  created_at    timestamptz not null default now()
);
create index notifications_pending on public.notifications(scheduled_for)
  where sent_at is null;
create index notifications_by_account
  on public.notifications(account_id, created_at desc);

alter table public.devices       enable row level security;
alter table public.notifications enable row level security;

-- your devices and your notifications, nobody else's
create policy devices_own on public.devices for all
  using (account_id = auth.uid()) with check (account_id = auth.uid());
create policy notifications_own on public.notifications for select
  using (account_id = auth.uid());
create policy notifications_mark_read on public.notifications for update
  using (account_id = auth.uid()) with check (account_id = auth.uid());
-- only server-side jobs (service role, which bypasses RLS) create them

-- --- offline-safe check-in -------------------------------------------
-- The captain's phone queues marks with no signal and replays them on
-- reconnect. Two properties make that safe, and both already exist:
--   * game_registrations has unique (game_id, player_id), so a sync is an
--     upsert on a natural key — replaying the same queue changes nothing
--   * attendance is a state, not an event stream, so last-write-wins is a
--     correct and comprehensible rule
-- The client passes the time it recorded the mark; a stale queue can never
-- overwrite a more recent correction.
create or replace function public.sync_attendance(
  p_game       uuid,
  p_player     uuid,
  p_attendance text,
  p_marked_at  timestamptz)
returns boolean
language plpgsql security definer set search_path = public as $$
declare applied boolean;
begin
  if not (public.is_admin() or public.manages_game(p_game)) then
    raise exception 'only a captain or an admin may record attendance';
  end if;
  if p_attendance not in ('unknown','present','absent','excused') then
    raise exception 'bad attendance value %', p_attendance;
  end if;

  update public.game_registrations
     set attendance    = p_attendance,
         checked_in_at = p_marked_at,
         checked_in_by = auth.uid()
   where game_id = p_game
     and player_id = p_player
     and (checked_in_at is null or checked_in_at < p_marked_at)
  returning true into applied;

  return coalesce(applied, false);   -- false = a newer mark already won
end $$;

-- =====================================================================
-- 11. PLAYER VERIFICATION  (issue #32 — additive after released 0001–0003)
-- =====================================================================

-- Historical verified/rejected identities have no recorded reviewer/time.
-- Preserve that unknown history: this migration performs no data backfill.
alter table public.players
  add column decided_by uuid references public.profiles(id),
  add column decided_at timestamptz,
  add constraint players_verification_decision_pair
    check ((decided_by is null) = (decided_at is null)),
  add constraint players_pending_without_decision
    check (verification_status <> 'pending' or (decided_by is null and decided_at is null));

create index players_pending_verification on public.players(created_at desc, id desc)
  where verification_status = 'pending';

-- Keep the released ownership/DOB guard intact. This extra INVOKER guard
-- protects the new columns, including direct authenticated table writes.
-- The checked decision RPC runs as the owner, but retains a non-null JWT
-- actor and therefore does NOT take the owner-only maintenance exception.
create or replace function public.guard_player_verification_decision() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare actor uuid := auth.uid();
begin
  if actor is null and current_user = pg_catalog.pg_get_userbyid(
      (select relowner from pg_catalog.pg_class where oid = tg_relid)) then
    return new;
  end if;
  if tg_op = 'INSERT' then
    -- The original identity guard normalizes created_at, but not updated_at.
    -- Do not let a client poison queue/version parsing with infinity or a
    -- fabricated timestamp. Privileged imports remain explicit maintenance.
    new.updated_at := statement_timestamp();
    if new.decided_by is not null or new.decided_at is not null then
      raise exception 'verification_metadata_forbidden' using errcode = '42501';
    end if;
    if new.verification_status = 'pending' and new.verification_note is null then
      return new;
    end if;
  else
    if (new.decided_by, new.decided_at) is distinct from (old.decided_by, old.decided_at) then
      raise exception 'verification_metadata_forbidden' using errcode = '42501';
    end if;
    if (new.verification_status, new.verification_note)
       is not distinct from (old.verification_status, old.verification_note) then
      return new;
    end if;
  end if;
  if actor is null or public.is_admin() is not true then
    raise exception 'verification_forbidden' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and old.verification_status <> 'pending' then
    raise exception 'verification_conflict' using errcode = 'P0001';
  end if;
  if new.verification_status not in ('verified', 'rejected') then
    raise exception 'verification_status_invalid' using errcode = '22023';
  end if;
  new.verification_note := nullif(regexp_replace(new.verification_note,
    '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
  if char_length(new.verification_note) > 1000
     or translate(new.verification_note, E'\t\n\r', '') ~ '[[:cntrl:]]'
     or (new.verification_status = 'rejected' and new.verification_note is null) then
    raise exception 'verification_note_invalid' using errcode = '22023';
  end if;
  new.decided_by := actor;
  new.decided_at := statement_timestamp();
  return new;
end $$;
create trigger players_verification_decision_guard before insert or update on public.players
  for each row execute function public.guard_player_verification_decision();

-- A blank search is the pending queue. A literal name search includes all
-- statuses, so administrators can find a prior decision without changing it.
-- Fetch 51 rows: clients display 50 and use the extra row only as a next-page
-- indicator. No private medical/contact/account/guardian fields are returned.
create or replace function public.list_player_verifications(p_search text default '', p_offset integer default 0)
returns table(id uuid, display_name text, legal_name text, verification_status text,
              verification_note text, created_at timestamptz, updated_at timestamptz,
              decided_by uuid, decided_at timestamptz)
language plpgsql stable security invoker set search_path = '' as $$
declare needle text;
begin
  if auth.uid() is null or public.is_admin() is not true then
    raise exception 'verification_forbidden' using errcode = '42501';
  end if;
  needle := lower(regexp_replace(coalesce(p_search, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g'));
  if char_length(needle) > 100 or needle ~ '[[:cntrl:]]' or p_offset is null or p_offset < 0 then
    raise exception 'verification_search_invalid' using errcode = '22023';
  end if;
  return query
    select p.id, p.display_name, p.legal_name, p.verification_status,
           p.verification_note, p.created_at, p.updated_at, p.decided_by, p.decided_at
      from public.players p
     where (needle = '' and p.verification_status = 'pending')
        or (needle <> '' and (strpos(lower(p.display_name), needle) > 0
                             or strpos(lower(coalesce(p.legal_name, '')), needle) > 0))
     order by p.created_at desc, p.id desc
     limit 51 offset p_offset;
end $$;

-- The only verification writer exposed as an RPC. It authorizes the JWT,
-- validates the complete batch and locks billing BEFORE any player rows.
-- A stale, missing or already-decided row aborts the entire batch; callers
-- reload rather than silently overwrite a concurrent edit or retry a write.
create or replace function public.decide_player_verifications(
  p_player_ids uuid[], p_expected_updated_at timestamptz[], p_status text, p_note text)
returns table(id uuid, display_name text, legal_name text, verification_status text,
              verification_note text, created_at timestamptz, updated_at timestamptz,
              decided_by uuid, decided_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid(); note text; requested integer; affected integer;
begin
  if actor is null or public.is_admin() is not true then
    raise exception 'verification_forbidden' using errcode = '42501';
  end if;
  note := nullif(regexp_replace(p_note, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
  if array_ndims(p_player_ids) is distinct from 1
     or array_ndims(p_expected_updated_at) is distinct from 1
     or array_lower(p_player_ids, 1) is distinct from 1
     or array_lower(p_expected_updated_at, 1) is distinct from 1 then
    raise exception 'verification_batch_invalid' using errcode = '22023';
  end if;
  requested := cardinality(p_player_ids);
  if requested not between 1 and 50 or cardinality(p_expected_updated_at) <> requested
     or array_position(p_player_ids, null) is not null
     or array_position(p_expected_updated_at, null) is not null
     or (select count(distinct target) from unnest(p_player_ids) target) <> requested
     or p_status is null or p_status not in ('verified', 'rejected')
     or char_length(note) > 1000 or translate(note, E'\t\n\r', '') ~ '[[:cntrl:]]'
     or (p_status = 'rejected' and note is null) then
    raise exception 'verification_batch_invalid' using errcode = '22023';
  end if;
  perform public.lock_billing();
  if not exists (select 1 from public.profiles a where a.id = actor) then
    raise exception 'verification_admin_profile_required' using errcode = '42501';
  end if;
  perform 1 from public.players p where p.id = any(p_player_ids) order by p.id for update;
  if (select count(*) from public.players p
       join unnest(p_player_ids, p_expected_updated_at) as wanted(player_id, expected_at)
         on wanted.player_id = p.id
      where p.verification_status = 'pending' and p.updated_at = wanted.expected_at) <> requested then
    raise exception 'verification_conflict' using errcode = 'P0001';
  end if;
  return query
    update public.players p set verification_status = p_status, verification_note = note
      from unnest(p_player_ids, p_expected_updated_at) as wanted(player_id, expected_at)
     where p.id = wanted.player_id and p.verification_status = 'pending'
       and p.updated_at = wanted.expected_at
    returning p.id, p.display_name, p.legal_name, p.verification_status,
              p.verification_note, p.created_at, p.updated_at, p.decided_by, p.decided_at;
  get diagnostics affected = row_count;
  if affected <> requested then
    raise exception 'verification_conflict' using errcode = 'P0001';
  end if;
end $$;

revoke all on function public.guard_player_verification_decision() from public, anon, authenticated;
revoke all on function public.list_player_verifications(text, integer) from public, anon, authenticated;
revoke all on function public.decide_player_verifications(uuid[], timestamptz[], text, text) from public, anon, authenticated;
grant execute on function public.list_player_verifications(text, integer),
  public.decide_player_verifications(uuid[], timestamptz[], text, text) to authenticated;


-- =====================================================================
-- 12. PICKUP GAME MANAGEMENT  (issue #33 — additive after released 0001–0004)
-- =====================================================================

-- A team organiser manages only that CalBlue team's pickups. This does NOT
-- extend manages_game(), competition authority, attendance or contact access.
-- No grants or global roles are assigned by this migration.
create function public.can_manage_pickup_team(p_team_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and (public.is_admin() or exists (
    select 1 from public.role_grants r
    join public.teams t on t.id = r.team_id
    join public.clubs c on c.id = t.club_id and c.is_us
    where r.account_id = auth.uid() and r.role = 'organiser' and r.team_id = p_team_id))
$$;

create policy games_pickup_staff_read on public.games for select to authenticated
  using (game_type = 'pickup' and public.can_manage_pickup_team(team_id));

-- Clients, including admins, must use the checked RPCs for pickup writes.
-- Trust actual table-owner execution, not JWT claims or a caller-set GUC.
-- Existing owner-run billing internals and explicit maintenance still work.
-- Alphabetical ordering puts this after games_touch and before billing checks.
create function public.guard_pickup_game_write() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if (tg_op <> 'INSERT' and old.game_type = 'pickup')
     or (tg_op <> 'DELETE' and new.game_type = 'pickup') then
    if current_user is distinct from pg_catalog.pg_get_userbyid(
        (select relowner from pg_catalog.pg_class where oid = tg_relid)) then
      raise exception 'pickup_rpc_required' using errcode = '42501';
    end if;
    if tg_op <> 'DELETE' and auth.uid() is not null then
      if tg_op = 'INSERT' then
        new.created_at := statement_timestamp();
        new.updated_at := statement_timestamp();
      else
        -- Keep a distinct CAS version even for two RPC calls in one transaction.
        new.updated_at := greatest(statement_timestamp(), old.updated_at + interval '1 microsecond');
      end if;
    end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger games_u_pickup_guard before insert or update or delete on public.games
  for each row execute function public.guard_pickup_game_write();

-- Private form parser. Checked save/publish callers use this after authorization
-- and the billing lock. No status, ownership, financial-lock or audit fields
-- can be smuggled through jsonb_populate_record's otherwise permissive parser.
create function public.validate_pickup_game_details(p_details jsonb) returns public.games
language plpgsql security definer set search_path = '' as $$
declare
  result public.games; key text; value text; parsed_time timestamptz;
  required_keys text[] := array['team_id','venue_id','title','field_label','timezone',
    'gather_time','start_time','end_time','capacity','registration_opens_at',
    'registration_closes_at','kit_color','notes'];
begin
  if jsonb_typeof(p_details) is distinct from 'object'
     or not (p_details ?& required_keys) then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  for key in select jsonb_object_keys(p_details) loop
    if not (key = any(required_keys || array['fee_override'])) then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
    if key not in ('capacity','fee_override')
       and jsonb_typeof(p_details -> key) not in ('string','null') then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
  end loop;
  if jsonb_typeof(p_details -> 'title') <> 'string'
     or jsonb_typeof(p_details -> 'timezone') <> 'string'
     or jsonb_typeof(p_details -> 'start_time') <> 'string' then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  foreach key in array array['team_id','venue_id'] loop
    value := p_details ->> key;
    if value is not null and value !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
  end loop;
  foreach key in array array['gather_time','start_time','end_time','registration_opens_at','registration_closes_at'] loop
    value := p_details ->> key;
    if value is not null then
      if value !~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](\.[0-9]{1,6})?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$' then
        raise exception 'pickup_invalid' using errcode = '22023';
      end if;
      begin
        parsed_time := value::timestamptz;
      exception when invalid_datetime_format or datetime_field_overflow or invalid_time_zone_displacement_value then
        raise exception 'pickup_invalid' using errcode = '22023';
      end;
      if not isfinite(parsed_time)
         or extract(year from parsed_time at time zone 'UTC') not between 1 and 9999 then
        raise exception 'pickup_invalid' using errcode = '22023';
      end if;
    end if;
  end loop;
  if p_details -> 'capacity' <> 'null'::jsonb then
    if jsonb_typeof(p_details -> 'capacity') <> 'number'
       or (p_details ->> 'capacity') !~ '^[0-9]{1,5}$' then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
    if (p_details ->> 'capacity')::numeric not between 1 and 10000 then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
  end if;
  if p_details ? 'fee_override' and p_details -> 'fee_override' <> 'null'::jsonb then
    if jsonb_typeof(p_details -> 'fee_override') <> 'number'
       or (p_details ->> 'fee_override') !~ '^[0-9]{1,8}(\.[0-9]{1,2})?$' then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
    if (p_details ->> 'fee_override')::numeric > 99999999.99 then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
  end if;
  select * into result from jsonb_populate_record(null::public.games, p_details);
  result.title := regexp_replace(result.title, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  result.field_label := nullif(regexp_replace(result.field_label, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
  result.kit_color := nullif(regexp_replace(result.kit_color, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
  result.notes := nullif(regexp_replace(result.notes, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
  if result.title = '' or char_length(result.title) > 200 or result.title ~ '[[:cntrl:]]'
     or char_length(result.field_label) > 200 or result.field_label ~ '[[:cntrl:]]'
     or char_length(result.kit_color) > 100 or result.kit_color ~ '[[:cntrl:]]'
     or char_length(result.notes) > 4000 or translate(result.notes, E'\t\n\r', '') ~ '[[:cntrl:]]'
     or char_length(result.timezone) > 100 then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  if result.venue_id is not null then
    select v.timezone into value from public.venues v where v.id = result.venue_id for share;
    if not found then raise exception 'pickup_invalid' using errcode = '22023'; end if;
    result.timezone := value;
  end if;
  if char_length(result.timezone) > 100
     or not exists (select 1 from pg_catalog.pg_timezone_names z where z.name = result.timezone) then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  result.game_date := (result.start_time at time zone result.timezone)::date;
  if extract(year from result.game_date) not between 1 and 9999
     or result.gather_time > result.start_time or result.end_time <= result.start_time
     or result.registration_opens_at > result.start_time
     or result.registration_closes_at > result.start_time
     or result.registration_opens_at > result.registration_closes_at then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  return result;
end $$;

create function public.pickup_game_options() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare teams_json jsonb; venues_json jsonb;
begin
  if auth.uid() is null or not (public.is_admin() or exists (
      select 1 from public.teams t where public.can_manage_pickup_team(t.id)))
     or not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'name',t.name) order by t.name,t.id), '[]'::jsonb)
    into teams_json from public.teams t join public.clubs c on c.id = t.club_id and c.is_us
    where public.can_manage_pickup_team(t.id);
  select coalesce(jsonb_agg(jsonb_build_object('id',v.id,'name',v.name,'timezone',v.timezone,
    'address',v.address,'map_url',v.map_url) order by v.name,v.id), '[]'::jsonb)
    into venues_json from public.venues v;
  if jsonb_array_length(teams_json) > 1000 or jsonb_array_length(venues_json) > 1000
     or exists (select 1 from jsonb_array_elements(teams_json || venues_json) item
       where char_length(item ->> 'name') > 1000 or char_length(item ->> 'address') > 4000
          or char_length(item ->> 'map_url') > 4000 or char_length(item ->> 'timezone') > 100) then
    raise exception 'pickup_options_invalid' using errcode = '22023';
  end if;
  return jsonb_build_object('can_override_fee',public.is_admin(),'teams',teams_json,'venues',venues_json);
end $$;

-- Operational notes on a published game are already readable by signed-in
-- members under 0003. This management projection does not make notes private.
create function public.list_pickup_games(p_offset integer default 0)
returns table(id uuid, team_id uuid, venue_id uuid, title text, field_label text, timezone text,
  gather_time timestamptz, start_time timestamptz, end_time timestamptz, game_date date,
  capacity integer, registration_opens_at timestamptz, registration_closes_at timestamptz,
  kit_color text, notes text, fee_override numeric, status text, cancellation_reason text,
  updated_at timestamptz, created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not (public.is_admin() or exists (
      select 1 from public.teams t where public.can_manage_pickup_team(t.id)))
     or not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  if p_offset is null or p_offset < 0 then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  return query select g.id,g.team_id,g.venue_id,g.title,g.field_label,g.timezone,g.gather_time,
    g.start_time,g.end_time,g.game_date,g.capacity,g.registration_opens_at,g.registration_closes_at,
    g.kit_color,g.notes,g.fee_override,g.status,g.cancellation_reason,g.updated_at,g.created_at
    from public.games g where g.game_type = 'pickup' and public.can_manage_pickup_team(g.team_id)
    order by g.created_at desc,g.id desc limit 21 offset p_offset;
end $$;

create function public.save_pickup_game(p_game_id uuid, p_expected_updated_at timestamptz, p_details jsonb)
returns table(id uuid, team_id uuid, venue_id uuid, title text, field_label text, timezone text,
  gather_time timestamptz, start_time timestamptz, end_time timestamptz, game_date date,
  capacity integer, registration_opens_at timestamptz, registration_closes_at timestamptz,
  kit_color text, notes text, fee_override numeric, status text, cancellation_reason text,
  updated_at timestamptz, created_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare previous public.games; details public.games; saved_id uuid; affected integer;
begin
  if auth.uid() is null or not (public.is_admin() or exists (
      select 1 from public.teams t where public.can_manage_pickup_team(t.id))) then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  if (p_game_id is null) <> (p_expected_updated_at is null)
     or (p_expected_updated_at is not null and (not isfinite(p_expected_updated_at)
       or extract(year from p_expected_updated_at at time zone 'UTC') not between 1 and 9999)) then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  if public.is_admin() is not true and p_details ? 'fee_override' then
    raise exception 'pickup_fee_forbidden' using errcode = '42501';
  end if;
  perform public.lock_billing();
  if not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  if p_game_id is not null then
    select g.* into previous from public.games g where g.id = p_game_id for update;
    if not found or previous.game_type <> 'pickup' then
      raise exception 'pickup_conflict' using errcode = 'P0001';
    end if;
    if public.can_manage_pickup_team(previous.team_id) is not true then
      raise exception 'pickup_forbidden' using errcode = '42501';
    end if;
    if previous.updated_at is distinct from p_expected_updated_at
       or previous.status not in ('draft','published','reg_closed')
       or previous.attendance_locked_at is not null
       or exists (select 1 from public.charges c where c.game_id = p_game_id) then
      raise exception 'pickup_conflict' using errcode = 'P0001';
    end if;
  end if;
  details := public.validate_pickup_game_details(p_details);
  if public.can_manage_pickup_team(details.team_id) is not true then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  if details.team_id is not null then
    perform 1 from public.teams t join public.clubs c on c.id = t.club_id
      where t.id = details.team_id and c.is_us for share of t,c;
    if not found then raise exception 'pickup_invalid' using errcode = '22023'; end if;
  end if;
  if p_game_id is null then
    insert into public.games as g(team_id,venue_id,game_type,title,field_label,timezone,gather_time,
      start_time,end_time,capacity,registration_opens_at,registration_closes_at,kit_color,notes,
      fee_override,status,created_by)
    values(details.team_id,details.venue_id,'pickup',details.title,details.field_label,details.timezone,
      details.gather_time,details.start_time,details.end_time,details.capacity,details.registration_opens_at,
      details.registration_closes_at,details.kit_color,details.notes,details.fee_override,'draft',auth.uid())
    returning g.id into saved_id;
  else
    if details.capacity is not null and details.capacity < (select count(*) from public.game_registrations r
        where r.game_id = p_game_id and r.status = 'registered' and r.participation in ('player','keeper')) then
      raise exception 'pickup_capacity_conflict' using errcode = '22023';
    end if;
    update public.games g set team_id=details.team_id,venue_id=details.venue_id,title=details.title,
      field_label=details.field_label,timezone=details.timezone,gather_time=details.gather_time,
      start_time=details.start_time,end_time=details.end_time,capacity=details.capacity,
      registration_opens_at=details.registration_opens_at,registration_closes_at=details.registration_closes_at,
      kit_color=details.kit_color,notes=details.notes,
      fee_override=case when p_details ? 'fee_override' then details.fee_override else g.fee_override end
    where g.id = p_game_id and g.updated_at = p_expected_updated_at
    returning g.id into saved_id;
  end if;
  get diagnostics affected = row_count;
  if affected <> 1 or saved_id is null then raise exception 'pickup_conflict' using errcode = 'P0001'; end if;
  return query select g.id,g.team_id,g.venue_id,g.title,g.field_label,g.timezone,g.gather_time,
    g.start_time,g.end_time,g.game_date,g.capacity,g.registration_opens_at,g.registration_closes_at,
    g.kit_color,g.notes,g.fee_override,g.status,g.cancellation_reason,g.updated_at,g.created_at
    from public.games g where g.id = saved_id;
end $$;

create function public.transition_pickup_game(p_game_id uuid, p_expected_updated_at timestamptz,
  p_action text, p_reason text default null)
returns table(id uuid, team_id uuid, venue_id uuid, title text, field_label text, timezone text,
  gather_time timestamptz, start_time timestamptz, end_time timestamptz, game_date date,
  capacity integer, registration_opens_at timestamptz, registration_closes_at timestamptz,
  kit_color text, notes text, fee_override numeric, status text, cancellation_reason text,
  updated_at timestamptz, created_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare previous public.games; validated public.games; next_status text; reason text; affected integer;
begin
  if auth.uid() is null or not (public.is_admin() or exists (
      select 1 from public.teams t where public.can_manage_pickup_team(t.id))) then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  reason := nullif(regexp_replace(p_reason, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
  if p_game_id is null or p_expected_updated_at is null or not isfinite(p_expected_updated_at)
     or extract(year from p_expected_updated_at at time zone 'UTC') not between 1 and 9999
     or p_action is null or p_action not in ('publish','close','cancel')
     or char_length(reason) > 2000 or translate(reason, E'\t\n\r', '') ~ '[[:cntrl:]]'
     or (p_action = 'cancel' and reason is null) or (p_action <> 'cancel' and reason is not null) then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  perform public.lock_billing();
  if not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  select g.* into previous from public.games g where g.id = p_game_id for update;
  if not found or previous.game_type <> 'pickup' then
    raise exception 'pickup_conflict' using errcode = 'P0001';
  end if;
  if public.can_manage_pickup_team(previous.team_id) is not true then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  if previous.updated_at is distinct from p_expected_updated_at
     or previous.attendance_locked_at is not null
     or exists (select 1 from public.charges c where c.game_id = p_game_id)
     or not ((p_action = 'publish' and previous.status = 'draft' and previous.start_time > statement_timestamp())
       or (p_action = 'close' and previous.status = 'published')
       or (p_action = 'cancel' and previous.status in ('draft','published','reg_closed'))) then
    raise exception 'pickup_conflict' using errcode = 'P0001';
  end if;
  if p_action = 'publish' then
    -- Legacy/owner-maintained drafts must satisfy the same form contract.
    -- Require an explicit edit/save if normalization or venue changes are
    -- needed; publishing must not silently rewrite operational details.
    validated := public.validate_pickup_game_details(jsonb_build_object(
      'team_id',previous.team_id,'venue_id',previous.venue_id,'title',previous.title,
      'field_label',previous.field_label,'timezone',previous.timezone,
      'gather_time',previous.gather_time,'start_time',previous.start_time,'end_time',previous.end_time,
      'capacity',previous.capacity,'registration_opens_at',previous.registration_opens_at,
      'registration_closes_at',previous.registration_closes_at,'kit_color',previous.kit_color,
      'notes',previous.notes,'fee_override',previous.fee_override));
    if (validated.title,validated.field_label,validated.kit_color,validated.notes,validated.timezone,validated.game_date)
       is distinct from (previous.title,previous.field_label,previous.kit_color,previous.notes,previous.timezone,previous.game_date)
       or (previous.team_id is not null and not exists (
         select 1 from public.teams t join public.clubs c on c.id=t.club_id
         where t.id=previous.team_id and c.is_us)) then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
  end if;
  next_status := case p_action when 'publish' then 'published' when 'close' then 'reg_closed' else 'cancelled' end;
  return query update public.games g set status=next_status,
    cancellation_reason=case when p_action = 'cancel' then reason else g.cancellation_reason end
    where g.id = p_game_id and g.updated_at = p_expected_updated_at
    returning g.id,g.team_id,g.venue_id,g.title,g.field_label,g.timezone,g.gather_time,
      g.start_time,g.end_time,g.game_date,g.capacity,g.registration_opens_at,g.registration_closes_at,
      g.kit_color,g.notes,g.fee_override,g.status,g.cancellation_reason,g.updated_at,g.created_at;
  get diagnostics affected = row_count;
  if affected <> 1 then raise exception 'pickup_conflict' using errcode = 'P0001'; end if;
end $$;

revoke all on function public.can_manage_pickup_team(uuid) from public, anon, authenticated;
revoke all on function public.guard_pickup_game_write() from public, anon, authenticated;
revoke all on function public.validate_pickup_game_details(jsonb) from public, anon, authenticated;
revoke all on function public.pickup_game_options() from public, anon, authenticated;
revoke all on function public.list_pickup_games(integer) from public, anon, authenticated;
revoke all on function public.save_pickup_game(uuid, timestamptz, jsonb) from public, anon, authenticated;
revoke all on function public.transition_pickup_game(uuid, timestamptz, text, text) from public, anon, authenticated;
grant execute on function public.can_manage_pickup_team(uuid), public.pickup_game_options(),
  public.list_pickup_games(integer), public.save_pickup_game(uuid, timestamptz, jsonb),
  public.transition_pickup_game(uuid, timestamptz, text, text) to authenticated;

-- =====================================================================
-- 13. SESSION SIGN-UP, ATTENDANCE AND FINISHING  (issues #34–#38 — additive after 0005)
-- =====================================================================

-- A "session" is a pickup, a training session or a game (stored as type
-- 'friendly': a weekend fixture with a plain sign-up list). Anyone may put
-- their name on a session's list, as in the club's group chats: with an
-- account, or by name without one. League and cup fixtures that belong to a
-- competition keep the released 0003 rules and are not served here. Nothing here changes who may register, who may
-- mark attendance or how a fee is resolved: the functions call the released
-- checks, take the billing lock before the per-game lock, and read the caller
-- from the JWT. None authorizes from its SECURITY DEFINER owner.
-- Errors: session_forbidden and session_team_forbidden 42501, session_invalid
-- 22023, and P0001 for session_not_found, session_closed, session_full,
-- session_team_full, session_conflict, session_not_started, session_changed
-- and session_charge_mismatch.

-- Teams inside a session: a Thursday pickup is four or more sides of eleven,
-- and a player joins one of them. A session with no team rows is one plain
-- list. With teams, the session's limit is the sum of the team limits, so the
-- released capacity trigger and waitlist work unchanged. Which team a sign-up
-- is in is extra information that only the functions below may set. The table
-- has no policy and no grant: clients reach it through those functions only.
create table public.session_teams (
  id          uuid primary key default gen_random_uuid(),
  game_id     uuid not null references public.games(id) on delete cascade,
  slot        integer not null check (slot between 1 and 20),
  name        text not null check (char_length(name) between 1 and 60),
  capacity    integer not null check (capacity between 1 and 200),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (game_id, id)
);
create index session_teams_by_game on public.session_teams(game_id, slot);
create trigger session_teams_touch before update on public.session_teams
  for each row execute function public.touch_updated_at();
alter table public.session_teams enable row level security;
revoke all on table public.session_teams from public, anon, authenticated;

-- A sign-up's team is always a team of the same session.
alter table public.game_registrations
  add column session_team_id uuid,
  add constraint greg_session_team_fk foreign key (game_id, session_team_id)
    references public.session_teams(game_id, id) on delete set null (session_team_id);
create index greg_by_session_team on public.game_registrations(session_team_id)
  where session_team_id is not null;

-- A direct table write may not choose a team, and loses its team when its
-- status changes: a team limit cannot be bypassed around the functions.
create function public.guard_session_team() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if current_user is distinct from pg_catalog.pg_get_userbyid(
      (select relowner from pg_catalog.pg_class where oid = tg_relid)) then
    if tg_op = 'INSERT' then
      if new.session_team_id is not null then
        raise exception 'session_team_forbidden' using errcode = '42501';
      end if;
    elsif new.session_team_id is distinct from old.session_team_id then
      raise exception 'session_team_forbidden' using errcode = '42501';
    elsif new.status is distinct from old.status then
      new.session_team_id := null;
    end if;
  end if;
  return new;
end $$;
create trigger greg_team_guard before insert or update on public.game_registrations
  for each row execute function public.guard_session_team();

-- Signing up by name, without an account. A phone keeps one secret; the
-- names added from it belong to it, so only that phone and the admins can
-- take them off a list again. Only a hash of the secret is stored. The table
-- has no policy and no grant.
create table public.session_guests (
  player_id    uuid primary key references public.players(id) on delete cascade,
  device_hash  text not null check (device_hash ~ '^[0-9a-f]{64}$'),
  created_at   timestamptz not null default now()
);
create index session_guests_by_device on public.session_guests(device_hash);
create index session_guests_recent on public.session_guests(created_at);
alter table public.session_guests enable row level security;
revoke all on table public.session_guests from public, anon, authenticated;

-- Private helpers. Each is revoked from the API roles at the end of the section.
create function public.session_game(p_session uuid) returns public.games
language plpgsql stable security definer set search_path = '' as $$
declare game public.games;
begin
  select g.* into game from public.games g where g.id = p_session;
  if not found or game.game_type not in ('pickup','training','friendly') or game.status = 'draft' then
    raise exception 'session_not_found' using errcode = 'P0001';
  end if;
  return game;
end $$;

-- The hash a phone's secret is stored under, or null when none usable was sent.
create function public.session_device_hash(p_device text) returns text
language sql stable security definer set search_path = '' as $$
  select case when p_device ~ '^[A-Za-z0-9_-]{40,128}$'
              then encode(sha256(convert_to(p_device, 'UTF8')), 'hex') end
$$;

-- Whether new sign-ups are being taken: published, not started, inside its window.
create function public.session_sign_up_open(p_session uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select g.status = 'published' and g.start_time > now()
      and (g.registration_opens_at is null or g.registration_opens_at <= now())
      and (g.registration_closes_at is null or g.registration_closes_at > now())
    from public.games g where g.id = p_session), false)
$$;

-- The teams of a session, in order, with how many signed-up players each holds.
create function public.session_teams_json(p_session uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'capacity', t.capacity,
      'taken', (select count(*) from public.game_registrations r
                 where r.session_team_id = t.id and r.status = 'registered'
                   and r.participation in ('player','keeper')))
    order by t.slot, t.created_at, t.id), '[]'::jsonb)
  from public.session_teams t where t.game_id = p_session
$$;

-- Give a team to every signed-up player who has none, longest sign-up first:
-- the team with the most free places, the earliest team on a tie. A player who
-- moves in from the waitlist therefore takes the place that was just freed.
create function public.session_fill_teams(p_session uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare pending record; target uuid; filled integer := 0;
begin
  if not exists (select 1 from public.session_teams t where t.game_id = p_session) then
    return 0;
  end if;
  for pending in
    select r.id from public.game_registrations r
     where r.game_id = p_session and r.status = 'registered'
       and r.participation in ('player','keeper') and r.session_team_id is null
     order by r.registered_at, r.id
  loop
    select t.id into target
      from public.session_teams t
     cross join lateral (select count(*) as taken from public.game_registrations r
                          where r.session_team_id = t.id and r.status = 'registered'
                            and r.participation in ('player','keeper')) held
     where t.game_id = p_session and held.taken < t.capacity
     order by t.capacity - held.taken desc, t.slot, t.created_at, t.id
     limit 1;
    exit when target is null;
    update public.game_registrations r set session_team_id = target where r.id = pending.id;
    filled := filled + 1;
  end loop;
  return filled;
end $$;

-- After an organiser seats or moves a player past a limit, the limits follow:
-- a team's limit is at least the players it holds, and with teams the
-- session's limit is the sum of the team limits. A place that opened this way
-- (the team a moved player left) then goes to the longest waiter.
create function public.session_sync_limits(p_session uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare team_total integer; seated integer;
begin
  update public.session_teams t set capacity = held.taken
    from (select r.session_team_id, count(*)::integer as taken
            from public.game_registrations r
           where r.game_id = p_session and r.status = 'registered'
             and r.participation in ('player','keeper') and r.session_team_id is not null
           group by r.session_team_id) held
   where t.id = held.session_team_id and t.game_id = p_session and held.taken > t.capacity;
  select sum(t.capacity) into team_total from public.session_teams t where t.game_id = p_session;
  if team_total is not null then
    select count(*) into seated from public.game_registrations r
     where r.game_id = p_session and r.status = 'registered' and r.participation in ('player','keeper');
    update public.games g set capacity = greatest(team_total, seated)
     where g.id = p_session and g.capacity is distinct from greatest(team_total, seated);
  end if;
  while public.promote_from_waitlist(p_session) is not null loop
    null;
  end loop;
  perform public.session_fill_teams(p_session);
end $$;

-- The teams part of the management form: null or an empty list for one plain
-- list, else up to twenty teams, each {"id": an existing team or null,
-- "name": text, "capacity": 1 to 200}. Returned in the order given.
create function public.session_team_details(p_teams jsonb)
returns table(id uuid, slot integer, name text, capacity integer)
language plpgsql stable security definer set search_path = '' as $$
declare item jsonb; counter integer := 0; cleaned text;
begin
  if p_teams is null or jsonb_typeof(p_teams) = 'null' then
    return;
  end if;
  if jsonb_typeof(p_teams) <> 'array' or jsonb_array_length(p_teams) > 20 then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  for item in select listed.value from jsonb_array_elements(p_teams) with ordinality as listed(value, ord)
               order by listed.ord loop
    counter := counter + 1;
    if jsonb_typeof(item) <> 'object'
       or exists (select 1 from jsonb_object_keys(item) as given(key)
                   where given.key not in ('id','name','capacity'))
       or jsonb_typeof(item -> 'name') is distinct from 'string'
       or jsonb_typeof(item -> 'capacity') is distinct from 'number'
       or (item ->> 'capacity') !~ '^[0-9]{1,3}$'
       or (item ? 'id' and jsonb_typeof(item -> 'id') not in ('string','null'))
       or (item ->> 'id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
    cleaned := regexp_replace(item ->> 'name', '^[[:space:]]+|[[:space:]]+$', '', 'g');
    if cleaned = '' or char_length(cleaned) > 60 or cleaned ~ '[[:cntrl:]]'
       or (item ->> 'capacity')::integer not between 1 and 200 then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
    id := (item ->> 'id')::uuid;
    slot := counter;
    name := cleaned;
    capacity := (item ->> 'capacity')::integer;
    return next;
  end loop;
end $$;

-- What anyone may know about a session: the released public game columns,
-- the resolved fee, two counts, its teams and the organiser's notes, which
-- are the session's announcement and are shown to everyone.
create function public.session_summary(p_session uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', g.id, 'game_type', g.game_type, 'title', g.title,
    'venue', case when v.id is null then null else jsonb_build_object(
      'name', v.name, 'address', v.address, 'map_url', v.map_url) end,
    'field_label', g.field_label, 'timezone', g.timezone,
    'gather_time', g.gather_time, 'start_time', g.start_time, 'end_time', g.end_time,
    'game_date', g.game_date, 'capacity', g.capacity, 'waitlist_enabled', g.waitlist_enabled,
    'registration_opens_at', g.registration_opens_at,
    'registration_closes_at', g.registration_closes_at,
    'kit_color', g.kit_color,
    'notes', g.notes,
    'status', g.status, 'cancellation_reason', g.cancellation_reason,
    'fee', public.resolve_game_fee(g.id),
    'teams', public.session_teams_json(g.id),
    'places_taken', (select count(*) from public.game_registrations r
       where r.game_id = g.id and r.status = 'registered' and r.participation in ('player','keeper')),
    'waiting', (select count(*) from public.game_registrations r
       where r.game_id = g.id and r.status = 'waitlisted' and r.participation in ('player','keeper')),
    'sign_up_open', g.status = 'published' and g.start_time > now()
       and (g.registration_opens_at is null or g.registration_opens_at <= now())
       and (g.registration_closes_at is null or g.registration_closes_at > now()),
    'started', g.start_time <= now())
  from public.games g left join public.venues v on v.id = g.venue_id
  where g.id = p_session
$$;

-- The caller's own sign-ups for one session: their identity, their children's
-- and the names added from this phone.
create function public.session_my_sign_ups(p_session uuid, p_device_hash text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'player_id', r.player_id, 'display_name', pl.display_name, 'status', r.status,
      'waitlist_position', case when r.status = 'waitlisted' then (
        select count(*) + 1 from public.game_registrations w
         where w.game_id = r.game_id and w.status = 'waitlisted'
           and w.participation in ('player','keeper')
           and (w.registered_at, w.id) < (r.registered_at, r.id)) end,
      'team_id', case when r.status = 'registered' then r.session_team_id end,
      'attendance', r.attendance)
    order by pl.display_name, pl.id), '[]'::jsonb)
  from public.game_registrations r join public.players pl on pl.id = r.player_id
  where r.game_id = p_session and r.status in ('registered','waitlisted')
    and ((auth.uid() is not null
          and (pl.account_id = auth.uid() or pl.guardian_account_id = auth.uid()))
      or (p_device_hash is not null and exists (select 1 from public.session_guests sg
           where sg.player_id = pl.id and sg.device_hash = p_device_hash)))
$$;

-- The identities the caller may sign up: their own (a child with a login
-- cannot; the parent can), their children's, and the names added from this phone.
create function public.session_my_players(p_device_hash text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', mine.id, 'display_name', mine.display_name,
      'is_self', coalesce(mine.account_id = auth.uid(), false), 'by_name', mine.by_name,
      'can_sign_up', mine.by_name or public.can_register_player(mine.id))
    order by coalesce(mine.account_id = auth.uid(), false) desc, mine.by_name,
             mine.display_name, mine.id), '[]'::jsonb)
  from (select pl.id, pl.display_name, pl.account_id, false as by_name
          from public.players pl
         where auth.uid() is not null
           and (pl.account_id = auth.uid() or pl.guardian_account_id = auth.uid())
        union all
        select pl.id, pl.display_name, pl.account_id, true
          from public.session_guests sg join public.players pl on pl.id = sg.player_id
         where p_device_hash is not null and sg.device_hash = p_device_hash) mine
$$;

create function public.session_sign_up_result(p_registration uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('player_id', r.player_id, 'status', r.status,
    'waitlist_position', case when r.status = 'waitlisted' then (
      select count(*) + 1 from public.game_registrations w
       where w.game_id = r.game_id and w.status = 'waitlisted'
         and w.participation in ('player','keeper')
         and (w.registered_at, w.id) < (r.registered_at, r.id)) end,
    'team_id', case when r.status = 'registered' then r.session_team_id end,
    'late_cancel', r.late_cancel)
  from public.game_registrations r where r.id = p_registration
$$;

create function public.session_attendance_counts(p_session uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'signed_up', count(*) filter (where r.status = 'registered'),
    'present', count(*) filter (where r.status = 'registered' and r.attendance = 'present'),
    'absent', count(*) filter (where r.status = 'registered' and r.attendance = 'absent'),
    'excused', count(*) filter (where r.status = 'registered' and r.attendance = 'excused'),
    'unmarked', count(*) filter (where r.status = 'registered' and r.attendance = 'unknown'),
    'waiting', count(*) filter (where r.status = 'waitlisted'))
  from public.game_registrations r
  where r.game_id = p_session and r.participation in ('player','keeper')
$$;

-- The list is the attendance: a signed-up player played unless an organiser
-- marked them absent or excused. finalise_session() writes that down (it marks
-- the unmarked present) before write_game_attendance_charges() runs, so these
-- are exactly the rows that function acts on and what it writes for each: a
-- game fee for someone who played, a no-show fee for an absent player when the
-- session has such a fee, otherwise nothing. `attendance` is the stored mark.
-- The preview and the finishing check both read this, so they cannot disagree.
create function public.session_charge_lines(p_session uuid)
returns table(player_id uuid, display_name text, attendance text, kind text, amount numeric,
  payer_account_id uuid, payer_name text, via_guardian boolean)
language sql stable security definer set search_path = '' as $$
  select r.player_id, pl.display_name, r.attendance,
    case when r.attendance in ('present','unknown') and fees.fee > 0 then 'game_fee'
         when r.attendance = 'absent' and fees.no_show > 0 then 'no_show' end,
    case when r.attendance in ('present','unknown') and fees.fee > 0 then fees.fee
         when r.attendance = 'absent' and fees.no_show > 0 then fees.no_show end,
    pl.payer_account_id, nullif(payer.display_name, ''),
    pl.account_id is null and pl.guardian_account_id is not null
  from public.game_registrations r
  join public.players pl on pl.id = r.player_id
  left join public.profiles payer on payer.id = pl.payer_account_id
  cross join (select public.resolve_game_fee(p_session) as fee,
                     public.resolve_no_show_fee(p_session) as no_show) fees
  where r.game_id = p_session and r.status = 'registered'
    and r.participation in ('player','keeper')
$$;

-- The list: sessions that have not started, twenty to a page, for anyone: the
-- published ones, and a cancelled one that somebody is still signed up for,
-- so that they see it is off (a sign-up exists only if it had been published).
-- p_device is the secret of a phone that added names without an account:
-- those names and their sign-ups come back as the caller's own.
create function public.list_sessions(p_offset integer default 0, p_device text default null)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare ids uuid[]; sessions_json jsonb; phone_hash text := public.session_device_hash(p_device);
begin
  if p_offset is null or p_offset < 0 or p_offset > 100000
     or (p_device is not null and phone_hash is null) then
    raise exception 'session_invalid' using errcode = '22023';
  end if;
  select coalesce(array_agg(page.id order by page.start_time, page.id), '{}'::uuid[]) into ids
    from (select g.id, g.start_time from public.games g
           where g.game_type in ('pickup','training','friendly')
             and g.start_time > now()
             and (g.status in ('published','reg_closed')
                  or (g.status = 'cancelled' and exists (
                        select 1 from public.game_registrations r
                         where r.game_id = g.id and r.status in ('registered','waitlisted'))))
           order by g.start_time, g.id limit 21 offset p_offset) page;
  select coalesce(jsonb_agg(public.session_summary(listed.id)
      || jsonb_build_object('my_sign_ups', public.session_my_sign_ups(listed.id, phone_hash))
      order by listed.ord), '[]'::jsonb) into sessions_json
    from unnest(ids[1:20]) with ordinality as listed(id, ord);
  return jsonb_build_object('sessions', sessions_json,
    'has_more', coalesce(array_length(ids, 1), 0) > 20,
    'players', public.session_my_players(phone_hash), 'signed_in', auth.uid() is not null);
end $$;

-- One session, for anyone: its details, who is coming and who is waiting, by
-- name. The club's lists are open, as its group-chat lists are. The check-in
-- roster goes to the people the released rules let mark attendance: admins
-- and captains.
create function public.session_detail(p_session uuid, p_device text default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare game public.games; staff boolean; attendees jsonb; waitlist jsonb; roster jsonb;
  phone_hash text := public.session_device_hash(p_device);
begin
  if p_session is null or (p_device is not null and phone_hash is null) then
    raise exception 'session_invalid' using errcode = '22023';
  end if;
  game := public.session_game(p_session);
  staff := auth.uid() is not null and (public.is_admin() or public.manages_game(p_session));
  select coalesce(jsonb_agg(jsonb_build_object('display_name', pl.display_name,
      'jersey_number', r.jersey_number, 'participation', r.participation,
      'team_id', r.session_team_id)
      order by r.registered_at, r.id), '[]'::jsonb) into attendees
    from public.game_registrations r join public.players pl on pl.id = r.player_id
   where r.game_id = p_session and r.status = 'registered'
     and r.participation in ('player','keeper');
  select coalesce(jsonb_agg(jsonb_build_object('display_name', pl.display_name)
      order by r.registered_at, r.id), '[]'::jsonb) into waitlist
    from public.game_registrations r join public.players pl on pl.id = r.player_id
   where r.game_id = p_session and r.status = 'waitlisted'
     and r.participation in ('player','keeper');
  if staff then
    select coalesce(jsonb_agg(jsonb_build_object('player_id', r.player_id,
        'display_name', pl.display_name, 'jersey_number', r.jersey_number,
        'positions', r.positions, 'participation', r.participation, 'status', r.status,
        'attendance', r.attendance, 'late_cancel', r.late_cancel,
        'registered_at', r.registered_at, 'billable', pl.payer_account_id is not null,
        'team_id', case when r.status = 'registered' then r.session_team_id end)
        order by r.registered_at, r.id), '[]'::jsonb) into roster
      from public.game_registrations r join public.players pl on pl.id = r.player_id
     where r.game_id = p_session;
  end if;
  return jsonb_build_object('session', public.session_summary(p_session),
    'viewer', jsonb_build_object('signed_in', auth.uid() is not null, 'can_check_in', staff,
      'is_admin', auth.uid() is not null and public.is_admin()),
    'my_sign_ups', public.session_my_sign_ups(p_session, phone_hash),
    'players', public.session_my_players(phone_hash),
    'attendees', attendees, 'waitlist', waitlist, 'roster', roster);
end $$;

-- Seat one player: a place, or the next waitlist spot when the session is
-- full. The caller holds the billing lock and the session's lock and has
-- checked who is asking. Calling it again returns the same sign-up. In a
-- session with teams the caller may name the team; with none named, the
-- emptiest team is chosen. A player who has a place may change team while
-- sign-up is open and the other team has room. Returns the sign-up's id.
create function public.session_seat(p_session uuid, p_player uuid, p_team uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare game public.games; player public.players; existing public.game_registrations;
  team public.session_teams; saved_id uuid; taken integer; team_taken integer;
  next_status text; chosen uuid; has_teams boolean;
begin
  game := public.session_game(p_session);
  has_teams := exists (select 1 from public.session_teams t where t.game_id = p_session);
  if p_team is not null then
    select t.* into team from public.session_teams t where t.id = p_team and t.game_id = p_session;
    if not found then
      raise exception 'session_invalid' using errcode = '22023';
    end if;
  end if;
  select r.* into existing from public.game_registrations r
   where r.game_id = p_session and r.player_id = p_player for update;
  if existing.id is not null and existing.status in ('registered','waitlisted') then
    if existing.status = 'registered' and p_team is not null
       and existing.session_team_id is distinct from p_team then
      if public.session_sign_up_open(p_session) is not true then
        raise exception 'session_closed' using errcode = 'P0001';
      end if;
      select count(*) into team_taken from public.game_registrations r
       where r.session_team_id = p_team and r.status = 'registered'
         and r.participation in ('player','keeper');
      if team_taken >= team.capacity then
        raise exception 'session_team_full' using errcode = 'P0001';
      end if;
      update public.game_registrations r set session_team_id = p_team where r.id = existing.id;
    end if;
    return existing.id;
  end if;
  if public.session_sign_up_open(p_session) is not true then
    raise exception 'session_closed' using errcode = 'P0001';
  end if;
  -- People already waiting come first: fill any free place from the queue
  -- before this caller is counted, so a newcomer cannot jump it.
  while public.promote_from_waitlist(p_session) is not null loop
    null;
  end loop;
  perform public.session_fill_teams(p_session);
  if game.capacity is null then
    next_status := 'registered';
  else
    select count(*) into taken from public.game_registrations r
     where r.game_id = p_session and r.status = 'registered'
       and r.participation in ('player','keeper') and r.player_id <> p_player;
    if taken < game.capacity then
      next_status := 'registered';
    elsif game.waitlist_enabled then
      next_status := 'waitlisted';
    else
      raise exception 'session_full' using errcode = 'P0001';
    end if;
  end if;
  if next_status = 'registered' and p_team is not null then
    select count(*) into team_taken from public.game_registrations r
     where r.session_team_id = p_team and r.status = 'registered'
       and r.participation in ('player','keeper') and r.player_id <> p_player;
    if team_taken >= team.capacity then
      raise exception 'session_team_full' using errcode = 'P0001';
    end if;
    chosen := p_team;
  end if;
  select pl.* into player from public.players pl where pl.id = p_player;
  if existing.id is null then
    insert into public.game_registrations as r (game_id, player_id, status, participation,
      jersey_number, positions, registered_by, registered_at, session_team_id)
    values (p_session, p_player, next_status, 'player', player.preferred_number,
      player.default_positions, auth.uid(), clock_timestamp(), chosen)
    returning r.id into saved_id;
  else
    update public.game_registrations r set status = next_status, participation = 'player',
        jersey_number = player.preferred_number, positions = player.default_positions,
        attendance = 'unknown', checked_in_at = null, checked_in_by = null,
        registered_by = auth.uid(), registered_at = clock_timestamp(),
        cancelled_at = null, late_cancel = false, session_team_id = chosen
     where r.id = existing.id
    returning r.id into saved_id;
  end if;
  if has_teams and next_status = 'registered' and chosen is null then
    perform public.session_fill_teams(p_session);
  end if;
  return saved_id;
end $$;

-- Give one player's place back, under the same locks. Works until kick-off;
-- after the sign-up deadline it is recorded as late. The released trigger then
-- promotes the longest waiter, who takes the place in the team that was left.
create function public.session_unseat(p_session uuid, p_player uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare game public.games; existing public.game_registrations;
begin
  game := public.session_game(p_session);
  select r.* into existing from public.game_registrations r
   where r.game_id = p_session and r.player_id = p_player for update;
  if existing.id is null then
    raise exception 'session_conflict' using errcode = 'P0001';
  end if;
  if existing.status = 'cancelled' then
    return public.session_sign_up_result(existing.id);
  end if;
  if existing.attendance <> 'unknown' then
    raise exception 'session_conflict' using errcode = 'P0001';
  end if;
  if game.status not in ('published','reg_closed') or game.start_time <= now() then
    raise exception 'session_closed' using errcode = 'P0001';
  end if;
  update public.game_registrations r set status = 'cancelled', cancelled_at = now(),
      late_cancel = (existing.status = 'registered'
        and coalesce(game.registration_closes_at < now(), false)),
      session_team_id = null
   where r.id = existing.id;
  perform public.session_fill_teams(p_session);
  return public.session_sign_up_result(existing.id);
end $$;

-- Sign up with an account: for yourself or your child.
create function public.sign_up_for_session(p_session uuid, p_player uuid, p_team uuid default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare seat uuid;
begin
  if auth.uid() is null then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  if p_session is null or p_player is null then
    raise exception 'session_invalid' using errcode = '22023';
  end if;
  perform public.lock_billing();
  if not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_session::text, 0));
  perform public.session_game(p_session);
  if public.can_register_player(p_player) is not true then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  -- Two statements: the answer is read after the seat is written, not from the same snapshot.
  seat := public.session_seat(p_session, p_player, p_team);
  return public.session_sign_up_result(seat);
end $$;

-- Add a name to the list without an account. The phone sends its secret and
-- an id it chose for the name; sending the same pair again returns the same
-- sign-up, so a lost answer can be retried. A new name is stored with no
-- account: its fee is recorded under the name and reaches nobody's bill.
create function public.sign_up_by_name(p_session uuid, p_device text, p_player uuid, p_name text,
  p_team uuid default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare phone_hash text := public.session_device_hash(p_device); cleaned text; known text; seat uuid;
begin
  if p_session is null or p_player is null or phone_hash is null then
    raise exception 'session_invalid' using errcode = '22023';
  end if;
  perform public.lock_billing();
  if auth.uid() is not null
     and not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_session::text, 0));
  perform public.session_game(p_session);
  select sg.device_hash into known from public.session_guests sg where sg.player_id = p_player;
  if found then
    if known <> phone_hash then
      raise exception 'session_forbidden' using errcode = '42501';
    end if;
  else
    if exists (select 1 from public.players pl where pl.id = p_player) then
      raise exception 'session_forbidden' using errcode = '42501';
    end if;
    cleaned := regexp_replace(regexp_replace(coalesce(p_name, ''), '[[:space:]]+', ' ', 'g'),
      '^ | $', '', 'g');
    if cleaned = '' or char_length(cleaned) > 40 or cleaned ~ '[[:cntrl:]]' then
      raise exception 'session_invalid' using errcode = '22023';
    end if;
    if public.session_sign_up_open(p_session) is not true then
      raise exception 'session_closed' using errcode = 'P0001';
    end if;
    -- Brakes against a flood of made-up names: ten per phone, 300 in ten minutes
    -- overall (a popular session fills within minutes of its announcement) and
    -- 200 on one session.
    if (select count(*) from public.session_guests sg where sg.device_hash = phone_hash) >= 10
       or (select count(*) from public.session_guests sg
            where sg.created_at > now() - interval '10 minutes') >= 300
       or (select count(*) from public.game_registrations r
             join public.session_guests sg on sg.player_id = r.player_id
            where r.game_id = p_session and r.status in ('registered','waitlisted')) >= 200 then
      raise exception 'session_busy' using errcode = 'P0001';
    end if;
    insert into public.players(id, display_name) values (p_player, cleaned);
    insert into public.session_guests(player_id, device_hash) values (p_player, phone_hash);
  end if;
  -- Two statements: the answer is read after the seat is written, not from the same snapshot.
  seat := public.session_seat(p_session, p_player, p_team);
  return public.session_sign_up_result(seat);
end $$;

-- Give a place back, with an account: your own, your child's, or anyone's for an admin.
create function public.cancel_session_sign_up(p_session uuid, p_player uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  if p_session is null or p_player is null then
    raise exception 'session_invalid' using errcode = '22023';
  end if;
  perform public.lock_billing();
  if not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_session::text, 0));
  perform public.session_game(p_session);
  if not (public.is_admin() or public.can_register_player(p_player) is true) then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  return public.session_unseat(p_session, p_player);
end $$;

-- Take a name added from this phone off the list.
create function public.cancel_sign_up_by_name(p_session uuid, p_device text, p_player uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare phone_hash text := public.session_device_hash(p_device);
begin
  if p_session is null or p_player is null or phone_hash is null then
    raise exception 'session_invalid' using errcode = '22023';
  end if;
  perform public.lock_billing();
  if auth.uid() is not null
     and not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_session::text, 0));
  perform public.session_game(p_session);
  if not exists (select 1 from public.session_guests sg
      where sg.player_id = p_player and sg.device_hash = phone_hash) then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  return public.session_unseat(p_session, p_player);
end $$;

-- Check-in for the people the released rules let mark attendance. One call
-- marks any number of signed-up players, and stamps who did it.
create function public.mark_session_attendance(p_session uuid, p_players uuid[], p_attendance text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare game public.games; wanted uuid[]; matched integer;
begin
  if auth.uid() is null then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  if p_session is null or p_players is null or p_attendance is null
     or p_attendance not in ('unknown','present','absent','excused')
     or array_ndims(p_players) is distinct from 1
     or cardinality(p_players) not between 1 and 500
     or array_position(p_players, null::uuid) is not null then
    raise exception 'session_invalid' using errcode = '22023';
  end if;
  if not (public.is_admin() or public.manages_game(p_session)) then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  perform public.lock_billing();
  if not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_session::text, 0));
  game := public.session_game(p_session);
  if game.status not in ('published','reg_closed') then
    raise exception 'session_conflict' using errcode = 'P0001';
  end if;
  select array_agg(distinct listed.id) into wanted from unnest(p_players) as listed(id);
  select count(*) into matched from public.game_registrations r
   where r.game_id = p_session and r.player_id = any(wanted) and r.status = 'registered';
  if matched <> cardinality(wanted) then
    raise exception 'session_conflict' using errcode = 'P0001';
  end if;
  update public.game_registrations r set attendance = p_attendance,
      checked_in_by = case when p_attendance = 'unknown' then null else auth.uid() end,
      checked_in_at = case when p_attendance = 'present' then now() else null end
   where r.game_id = p_session and r.player_id = any(wanted) and r.status = 'registered'
     and r.attendance <> p_attendance;
  return public.session_attendance_counts(p_session);
end $$;

-- An admin puts someone on the list: a member who asked in the group chat, a
-- waiting player, a guest, or someone who turned up (p_present marks them
-- present). A full session's limit goes up by exactly one in the same step, so
-- nobody who holds a place loses it. A full team that is named grows by one
-- too: the organiser decides. With no team named, the emptiest team is used.
create function public.add_session_player(p_session uuid, p_player uuid, p_team uuid,
  p_present boolean)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare game public.games; player public.players; existing public.game_registrations;
  taken integer; target uuid;
begin
  if auth.uid() is null or public.is_admin() is not true then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  if p_session is null or p_player is null or p_present is null then
    raise exception 'session_invalid' using errcode = '22023';
  end if;
  perform public.lock_billing();
  if not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_session::text, 0));
  select g.* into game from public.games g where g.id = p_session for update;
  if not found or game.game_type not in ('pickup','training','friendly') or game.status = 'draft' then
    raise exception 'session_not_found' using errcode = 'P0001';
  end if;
  if game.status not in ('published','reg_closed') then
    raise exception 'session_conflict' using errcode = 'P0001';
  end if;
  if p_team is not null and not exists (select 1 from public.session_teams t
      where t.id = p_team and t.game_id = p_session) then
    raise exception 'session_invalid' using errcode = '22023';
  end if;
  select pl.* into player from public.players pl where pl.id = p_player;
  if not found then
    raise exception 'session_invalid' using errcode = '22023';
  end if;
  select r.* into existing from public.game_registrations r
   where r.game_id = p_session and r.player_id = p_player for update;
  if existing.id is not null and existing.status = 'registered'
     and existing.participation in ('player','keeper') then
    update public.game_registrations r
       set session_team_id = coalesce(p_team, r.session_team_id),
           attendance = case when p_present then 'present' else r.attendance end,
           checked_in_at = case when p_present and r.attendance <> 'present' then now()
                                else r.checked_in_at end,
           checked_in_by = case when p_present and r.attendance <> 'present' then auth.uid()
                                else r.checked_in_by end
     where r.id = existing.id;
  else
    select count(*) into taken from public.game_registrations r
     where r.game_id = p_session and r.status = 'registered'
       and r.participation in ('player','keeper') and r.player_id <> p_player;
    target := p_team;
    if target is null then
      -- A team with room and the most free places; with no room anywhere, the smallest team.
      select t.id into target
        from public.session_teams t
       cross join lateral (select count(*) as held from public.game_registrations r
                            where r.session_team_id = t.id and r.status = 'registered'
                              and r.participation in ('player','keeper')) counted
       where t.game_id = p_session
       order by (counted.held < t.capacity) desc, t.capacity - counted.held desc,
                counted.held, t.slot, t.created_at, t.id
       limit 1;
    end if;
    -- The released capacity trigger refuses a seat in a full session: make room first.
    if game.capacity is not null and taken >= game.capacity then
      update public.games g set capacity = taken + 1 where g.id = p_session;
    end if;
    if existing.id is null then
      insert into public.game_registrations (game_id, player_id, status, participation,
        jersey_number, positions, attendance, checked_in_at, checked_in_by,
        registered_by, registered_at, session_team_id)
      values (p_session, p_player, 'registered', 'player', player.preferred_number,
        player.default_positions, case when p_present then 'present' else 'unknown' end,
        case when p_present then now() end, case when p_present then auth.uid() end,
        auth.uid(), clock_timestamp(), target);
    else
      update public.game_registrations r set status = 'registered', participation = 'player',
          attendance = case when p_present then 'present' else 'unknown' end,
          checked_in_at = case when p_present then now() end,
          checked_in_by = case when p_present then auth.uid() end,
          registered_at = case when existing.status = 'cancelled' then clock_timestamp()
                               else r.registered_at end,
          cancelled_at = null, late_cancel = false, session_team_id = target
       where r.id = existing.id;
    end if;
  end if;
  perform public.session_sync_limits(p_session);
  return public.session_attendance_counts(p_session) || jsonb_build_object('player_id', p_player,
    'capacity', (select g.capacity from public.games g where g.id = p_session),
    'teams', public.session_teams_json(p_session));
end $$;

-- The people who run a session put a signed-up or waiting player into a team.
-- Moving someone into a full team is the organiser's decision: that team's
-- limit goes up by one, and so does the session's. The place the player left
-- goes to the longest waiter. A waiting player moved in while the session is
-- full raises the limits the same way, so nobody who holds a place loses it.
create function public.move_session_player(p_session uuid, p_player uuid, p_team uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare game public.games; existing public.game_registrations; taken integer;
begin
  if auth.uid() is null then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  if p_session is null or p_player is null or p_team is null then
    raise exception 'session_invalid' using errcode = '22023';
  end if;
  if not (public.is_admin() or public.manages_game(p_session)) then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  perform public.lock_billing();
  if not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_session::text, 0));
  select g.* into game from public.games g where g.id = p_session for update;
  if not found or game.game_type not in ('pickup','training','friendly') or game.status = 'draft' then
    raise exception 'session_not_found' using errcode = 'P0001';
  end if;
  if game.status not in ('published','reg_closed') then
    raise exception 'session_conflict' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.session_teams t
      where t.id = p_team and t.game_id = p_session) then
    raise exception 'session_invalid' using errcode = '22023';
  end if;
  select r.* into existing from public.game_registrations r
   where r.game_id = p_session and r.player_id = p_player for update;
  if existing.id is null or existing.status not in ('registered','waitlisted')
     or existing.participation not in ('player','keeper') then
    raise exception 'session_conflict' using errcode = 'P0001';
  end if;
  if existing.status = 'waitlisted' then
    select count(*) into taken from public.game_registrations r
     where r.game_id = p_session and r.status = 'registered'
       and r.participation in ('player','keeper');
    -- The released capacity trigger refuses a seat in a full session: make room first.
    if game.capacity is not null and taken >= game.capacity then
      update public.games g set capacity = taken + 1 where g.id = p_session;
    end if;
    update public.game_registrations r set status = 'registered', session_team_id = p_team
     where r.id = existing.id;
  elsif existing.session_team_id is distinct from p_team then
    update public.game_registrations r set session_team_id = p_team where r.id = existing.id;
  end if;
  perform public.session_sync_limits(p_session);
  return public.session_attendance_counts(p_session) || jsonb_build_object('player_id', p_player,
    'capacity', (select g.capacity from public.games g where g.id = p_session),
    'teams', public.session_teams_json(p_session));
end $$;

-- Sessions past kick-off that the caller may still finish. Everyone signed in
-- may call it; people who run no session receive an empty list.
create function public.list_sessions_to_finish() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare sessions_json jsonb;
begin
  if auth.uid() is null then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(public.session_summary(due.id)
      || jsonb_build_object('counts', public.session_attendance_counts(due.id))
      order by due.start_time, due.id), '[]'::jsonb) into sessions_json
    from (select g.id, g.start_time from public.games g
           where g.game_type in ('pickup','training','friendly')
             and g.status in ('published','reg_closed','completed')
             and g.start_time <= now()
             and (public.is_admin() or public.manages_game(g.id))
           order by g.start_time, g.id limit 50) due;
  return jsonb_build_object('sessions', sessions_json);
end $$;

-- Who played and who would be charged, how much and why, before anything is
-- written. `unmarked` says a line rests on the rule, not on an organiser's mark.
create function public.preview_session_charges(p_session uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare game public.games; charged jsonb; not_charged jsonb; total numeric; charged_count integer;
begin
  if auth.uid() is null then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  if p_session is null then
    raise exception 'session_invalid' using errcode = '22023';
  end if;
  if not (public.is_admin() or public.manages_game(p_session)) then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  game := public.session_game(p_session);
  select
    coalesce(jsonb_agg(jsonb_build_object('player_id', l.player_id, 'display_name', l.display_name,
        'kind', l.kind, 'amount', l.amount, 'billable', l.payer_account_id is not null,
        'payer_name', l.payer_name, 'via_guardian', l.via_guardian,
        'unmarked', l.attendance = 'unknown')
      order by l.display_name, l.player_id) filter (where l.kind is not null), '[]'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object('player_id', l.player_id, 'display_name', l.display_name,
        'reason', case when l.attendance in ('present','unknown') then 'no_fee'
                  else l.attendance end,
        'unmarked', l.attendance = 'unknown')
      order by l.display_name, l.player_id) filter (where l.kind is null), '[]'::jsonb),
    coalesce(sum(l.amount), 0), count(l.kind)
    into charged, not_charged, total, charged_count
    from public.session_charge_lines(p_session) l;
  return jsonb_build_object('session', public.session_summary(p_session),
    'fee', public.resolve_game_fee(p_session),
    'no_show_fee', public.resolve_no_show_fee(p_session),
    'can_finish', game.status in ('published','reg_closed','completed') and game.start_time <= now(),
    'finished', game.status = 'locked',
    'charged', charged, 'not_charged', not_charged,
    'players', charged_count, 'total', total);
end $$;

-- Finish a session: mark whoever is still unmarked present (the list is the
-- attendance), mark the session played, let the released writer create the
-- charges and lock it, all in one transaction. The caller sends the count and
-- total it was shown; if attendance changed since, nothing is written.
-- Finishing a finished session returns what was written and changes nothing.
create function public.finalise_session(p_session uuid, p_expected_players integer,
  p_expected_total numeric)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare game public.games; expected_count integer; expected_sum numeric;
  written_count integer; written_sum numeric;
begin
  if auth.uid() is null then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  if p_session is null or p_expected_players is null or p_expected_players < 0
     or p_expected_total is null or p_expected_total = 'NaN'::numeric
     or p_expected_total < 0 then
    raise exception 'session_invalid' using errcode = '22023';
  end if;
  if not (public.is_admin() or public.manages_game(p_session)) then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  perform public.lock_billing();
  if not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_session::text, 0));
  select g.* into game from public.games g where g.id = p_session for update;
  if not found or game.game_type not in ('pickup','training','friendly') or game.status = 'draft' then
    raise exception 'session_not_found' using errcode = 'P0001';
  end if;
  if game.status = 'locked' then
    select count(*), coalesce(sum(c.amount), 0) into written_count, written_sum
      from public.charges c
     where c.game_id = p_session and c.source = 'auto' and c.voided_at is null;
    return jsonb_build_object('status', 'locked', 'already_finished', true,
      'players', written_count, 'total', written_sum);
  end if;
  if game.status = 'cancelled' then
    raise exception 'session_conflict' using errcode = 'P0001';
  end if;
  if game.start_time > now() then
    raise exception 'session_not_started' using errcode = 'P0001';
  end if;
  select count(l.kind), coalesce(sum(l.amount), 0) into expected_count, expected_sum
    from public.session_charge_lines(p_session) l;
  if expected_count <> p_expected_players or expected_sum <> p_expected_total then
    raise exception 'session_changed' using errcode = 'P0001';
  end if;
  update public.game_registrations r set attendance = 'present'
   where r.game_id = p_session and r.status = 'registered'
     and r.participation in ('player','keeper') and r.attendance = 'unknown';
  if game.status <> 'completed' then
    update public.games g set status = 'completed' where g.id = p_session;
  end if;
  perform public.finalise_game_attendance_internal(p_session);
  select count(*), coalesce(sum(c.amount), 0) into written_count, written_sum
    from public.charges c
   where c.game_id = p_session and c.source = 'auto' and c.voided_at is null;
  if written_count <> expected_count or written_sum <> expected_sum then
    raise exception 'session_charge_mismatch' using errcode = 'P0001';
  end if;
  return jsonb_build_object('status', 'locked', 'already_finished', false,
    'players', written_count, 'total', written_sum);
end $$;

-- Attendance for admins: one row per session and one per player, counted in
-- the database so a busy quarter cannot be cut short by a page limit.
-- The list is the attendance: once a session has started, a signed-up player
-- played unless marked absent or excused. That is `played` per session and
-- the pickup, training and games counts per player; `present` and `unmarked`
-- say how many of them an organiser marked and how many rest on the rule.
create function public.attendance_report(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare sessions_json jsonb; players_json jsonb;
begin
  if auth.uid() is null or public.is_admin() is not true then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or not isfinite(p_from) or not isfinite(p_to)
     or p_to < p_from or p_to - p_from > 366 then
    raise exception 'session_invalid' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'title', g.title,
      'game_type', g.game_type, 'game_date', g.game_date, 'status', g.status,
      'started', g.start_time <= now(),
      'signed_up', s.signed_up, 'played', s.played, 'present', s.present, 'absent', s.absent,
      'excused', s.excused, 'unmarked', s.unmarked, 'late_cancels', s.late_cancels)
      order by g.start_time, g.id), '[]'::jsonb) into sessions_json
    from public.games g
    cross join lateral (
      select count(*) filter (where r.status = 'registered') as signed_up,
             count(*) filter (where r.status = 'registered' and (r.attendance = 'present'
               or (r.attendance = 'unknown' and g.start_time <= now()))) as played,
             count(*) filter (where r.status = 'registered' and r.attendance = 'present') as present,
             count(*) filter (where r.status = 'registered' and r.attendance = 'absent') as absent,
             count(*) filter (where r.status = 'registered' and r.attendance = 'excused') as excused,
             count(*) filter (where r.status = 'registered' and r.attendance = 'unknown') as unmarked,
             count(*) filter (where r.status = 'cancelled' and r.late_cancel) as late_cancels
        from public.game_registrations r
       where r.game_id = g.id and r.participation in ('player','keeper')) s
   where g.game_type in ('pickup','training','friendly')
     and g.status in ('published','reg_closed','completed','locked')
     and g.game_date between p_from and p_to;
  select coalesce(jsonb_agg(jsonb_build_object('player_id', t.player_id,
      'display_name', t.display_name, 'has_account', t.has_account,
      'pickup', t.pickup, 'training', t.training, 'games', t.games,
      'absent', t.absent, 'excused', t.excused, 'late_cancels', t.late_cancels)
      order by t.display_name, t.player_id), '[]'::jsonb) into players_json
    from (
      select r.player_id, pl.display_name, pl.payer_account_id is not null as has_account,
        count(*) filter (where r.status = 'registered' and (r.attendance = 'present'
                           or (r.attendance = 'unknown' and g.start_time <= now()))
                           and g.game_type = 'pickup') as pickup,
        count(*) filter (where r.status = 'registered' and (r.attendance = 'present'
                           or (r.attendance = 'unknown' and g.start_time <= now()))
                           and g.game_type = 'training') as training,
        count(*) filter (where r.status = 'registered' and (r.attendance = 'present'
                           or (r.attendance = 'unknown' and g.start_time <= now()))
                           and g.game_type = 'friendly') as games,
        count(*) filter (where r.status = 'registered' and r.attendance = 'absent') as absent,
        count(*) filter (where r.status = 'registered' and r.attendance = 'excused') as excused,
        count(*) filter (where r.status = 'cancelled' and r.late_cancel) as late_cancels
        from public.game_registrations r
        join public.games g on g.id = r.game_id
        join public.players pl on pl.id = r.player_id
       where g.game_type in ('pickup','training','friendly')
         and g.status in ('published','reg_closed','completed','locked')
         and g.game_date between p_from and p_to
         and r.participation in ('player','keeper')
       group by r.player_id, pl.display_name, pl.payer_account_id) t
   where t.pickup + t.training + t.games + t.absent + t.excused + t.late_cancels > 0;
  if jsonb_array_length(sessions_json) > 2000 or jsonb_array_length(players_json) > 5000 then
    raise exception 'session_invalid' using errcode = '22023';
  end if;
  return jsonb_build_object('from', p_from, 'to', p_to,
    'sessions', sessions_json, 'players', players_json);
end $$;

-- Training sessions are managed exactly like pickups: same organisers, same
-- checked functions, same compare-and-set writes. The four functions below
-- replace their 0005 bodies; a pickup behaves as before. The session type is
-- chosen when the session is created and never changes afterwards.
create policy games_session_staff_read on public.games for select to authenticated
  using (game_type in ('training','friendly') and public.can_manage_pickup_team(team_id));

create or replace function public.guard_pickup_game_write() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if (tg_op <> 'INSERT' and old.game_type in ('pickup','training','friendly'))
     or (tg_op <> 'DELETE' and new.game_type in ('pickup','training','friendly')) then
    if current_user is distinct from pg_catalog.pg_get_userbyid(
        (select relowner from pg_catalog.pg_class where oid = tg_relid)) then
      raise exception 'pickup_rpc_required' using errcode = '42501';
    end if;
    if tg_op <> 'DELETE' and auth.uid() is not null then
      if tg_op = 'INSERT' then
        new.created_at := statement_timestamp();
        new.updated_at := statement_timestamp();
      else
        -- Keep a distinct CAS version even for two RPC calls in one transaction.
        new.updated_at := greatest(statement_timestamp(), old.updated_at + interval '1 microsecond');
      end if;
    end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;

create or replace function public.validate_pickup_game_details(p_details jsonb) returns public.games
language plpgsql security definer set search_path = '' as $$
declare
  result public.games; key text; value text; parsed_time timestamptz;
  required_keys text[] := array['team_id','venue_id','title','field_label','timezone',
    'gather_time','start_time','end_time','capacity','registration_opens_at',
    'registration_closes_at','kit_color','notes'];
begin
  if jsonb_typeof(p_details) is distinct from 'object'
     or not (p_details ?& required_keys) then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  for key in select jsonb_object_keys(p_details) loop
    if not (key = any(required_keys || array['fee_override','game_type','teams'])) then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
    if key not in ('capacity','fee_override','teams')
       and jsonb_typeof(p_details -> key) not in ('string','null') then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
  end loop;
  if jsonb_typeof(p_details -> 'title') <> 'string'
     or jsonb_typeof(p_details -> 'timezone') <> 'string'
     or jsonb_typeof(p_details -> 'start_time') <> 'string' then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  -- New in 0006: optional teams, checked by their own parser.
  perform 1 from public.session_team_details(p_details -> 'teams');
  -- New in 0006: an optional session type. Absent means pickup, as before.
  if p_details ? 'game_type'
     and (p_details ->> 'game_type') is distinct from 'pickup'
     and (p_details ->> 'game_type') is distinct from 'training'
     and (p_details ->> 'game_type') is distinct from 'friendly' then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  foreach key in array array['team_id','venue_id'] loop
    value := p_details ->> key;
    if value is not null and value !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
  end loop;
  foreach key in array array['gather_time','start_time','end_time','registration_opens_at','registration_closes_at'] loop
    value := p_details ->> key;
    if value is not null then
      if value !~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](\.[0-9]{1,6})?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$' then
        raise exception 'pickup_invalid' using errcode = '22023';
      end if;
      begin
        parsed_time := value::timestamptz;
      exception when invalid_datetime_format or datetime_field_overflow or invalid_time_zone_displacement_value then
        raise exception 'pickup_invalid' using errcode = '22023';
      end;
      if not isfinite(parsed_time)
         or extract(year from parsed_time at time zone 'UTC') not between 1 and 9999 then
        raise exception 'pickup_invalid' using errcode = '22023';
      end if;
    end if;
  end loop;
  if p_details -> 'capacity' <> 'null'::jsonb then
    if jsonb_typeof(p_details -> 'capacity') <> 'number'
       or (p_details ->> 'capacity') !~ '^[0-9]{1,5}$' then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
    if (p_details ->> 'capacity')::numeric not between 1 and 10000 then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
  end if;
  if p_details ? 'fee_override' and p_details -> 'fee_override' <> 'null'::jsonb then
    if jsonb_typeof(p_details -> 'fee_override') <> 'number'
       or (p_details ->> 'fee_override') !~ '^[0-9]{1,8}(\.[0-9]{1,2})?$' then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
    if (p_details ->> 'fee_override')::numeric > 99999999.99 then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
  end if;
  select * into result from jsonb_populate_record(null::public.games, p_details);
  result.game_type := coalesce(result.game_type, 'pickup');
  result.title := regexp_replace(result.title, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  result.field_label := nullif(regexp_replace(result.field_label, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
  result.kit_color := nullif(regexp_replace(result.kit_color, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
  result.notes := nullif(regexp_replace(result.notes, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
  if result.title = '' or char_length(result.title) > 200 or result.title ~ '[[:cntrl:]]'
     or char_length(result.field_label) > 200 or result.field_label ~ '[[:cntrl:]]'
     or char_length(result.kit_color) > 100 or result.kit_color ~ '[[:cntrl:]]'
     or char_length(result.notes) > 4000 or translate(result.notes, E'\t\n\r', '') ~ '[[:cntrl:]]'
     or char_length(result.timezone) > 100 then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  if result.venue_id is not null then
    select v.timezone into value from public.venues v where v.id = result.venue_id for share;
    if not found then raise exception 'pickup_invalid' using errcode = '22023'; end if;
    result.timezone := value;
  end if;
  if char_length(result.timezone) > 100
     or not exists (select 1 from pg_catalog.pg_timezone_names z where z.name = result.timezone) then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  result.game_date := (result.start_time at time zone result.timezone)::date;
  if extract(year from result.game_date) not between 1 and 9999
     or result.gather_time > result.start_time or result.end_time <= result.start_time
     or result.registration_opens_at > result.start_time
     or result.registration_closes_at > result.start_time
     or result.registration_opens_at > result.registration_closes_at then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  return result;
end $$;

-- The 0005 management list is pickup-only and stays for clients that still
-- call it. This one also returns training sessions, the type of each row and
-- its teams.
create function public.list_managed_sessions(p_offset integer default 0)
returns table(id uuid, team_id uuid, venue_id uuid, title text, field_label text, timezone text,
  gather_time timestamptz, start_time timestamptz, end_time timestamptz, game_date date,
  capacity integer, registration_opens_at timestamptz, registration_closes_at timestamptz,
  kit_color text, notes text, fee_override numeric, status text, cancellation_reason text,
  updated_at timestamptz, created_at timestamptz, game_type text, teams jsonb)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not (public.is_admin() or exists (
      select 1 from public.teams t where public.can_manage_pickup_team(t.id)))
     or not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  if p_offset is null or p_offset < 0 then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  return query select g.id,g.team_id,g.venue_id,g.title,g.field_label,g.timezone,g.gather_time,
    g.start_time,g.end_time,g.game_date,g.capacity,g.registration_opens_at,g.registration_closes_at,
    g.kit_color,g.notes,g.fee_override,g.status,g.cancellation_reason,g.updated_at,g.created_at,
    g.game_type, public.session_teams_json(g.id)
    from public.games g
    where g.game_type in ('pickup','training','friendly') and public.can_manage_pickup_team(g.team_id)
    order by g.created_at desc,g.id desc limit 21 offset p_offset;
end $$;

create or replace function public.save_pickup_game(p_game_id uuid, p_expected_updated_at timestamptz, p_details jsonb)
returns table(id uuid, team_id uuid, venue_id uuid, title text, field_label text, timezone text,
  gather_time timestamptz, start_time timestamptz, end_time timestamptz, game_date date,
  capacity integer, registration_opens_at timestamptz, registration_closes_at timestamptz,
  kit_color text, notes text, fee_override numeric, status text, cancellation_reason text,
  updated_at timestamptz, created_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare previous public.games; details public.games; saved_id uuid; affected integer;
  team_total integer; final_capacity integer;
begin
  if auth.uid() is null or not (public.is_admin() or exists (
      select 1 from public.teams t where public.can_manage_pickup_team(t.id))) then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  if (p_game_id is null) <> (p_expected_updated_at is null)
     or (p_expected_updated_at is not null and (not isfinite(p_expected_updated_at)
       or extract(year from p_expected_updated_at at time zone 'UTC') not between 1 and 9999)) then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  if public.is_admin() is not true and p_details ? 'fee_override' then
    raise exception 'pickup_fee_forbidden' using errcode = '42501';
  end if;
  perform public.lock_billing();
  if not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  if p_game_id is not null then
    select g.* into previous from public.games g where g.id = p_game_id for update;
    if not found or previous.game_type not in ('pickup','training','friendly') then
      raise exception 'pickup_conflict' using errcode = 'P0001';
    end if;
    if public.can_manage_pickup_team(previous.team_id) is not true then
      raise exception 'pickup_forbidden' using errcode = '42501';
    end if;
    if previous.updated_at is distinct from p_expected_updated_at
       or previous.status not in ('draft','published','reg_closed')
       or previous.attendance_locked_at is not null
       or exists (select 1 from public.charges c where c.game_id = p_game_id) then
      raise exception 'pickup_conflict' using errcode = 'P0001';
    end if;
  end if;
  details := public.validate_pickup_game_details(p_details);
  if public.can_manage_pickup_team(details.team_id) is not true then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  if details.team_id is not null then
    perform 1 from public.teams t join public.clubs c on c.id = t.club_id
      where t.id = details.team_id and c.is_us for share of t,c;
    if not found then raise exception 'pickup_invalid' using errcode = '22023'; end if;
  end if;
  if p_game_id is null then
    insert into public.games as g(team_id,venue_id,game_type,title,field_label,timezone,gather_time,
      start_time,end_time,capacity,registration_opens_at,registration_closes_at,kit_color,notes,
      fee_override,status,created_by)
    values(details.team_id,details.venue_id,details.game_type,details.title,details.field_label,details.timezone,
      details.gather_time,details.start_time,details.end_time,details.capacity,details.registration_opens_at,
      details.registration_closes_at,details.kit_color,details.notes,details.fee_override,'draft',auth.uid())
    returning g.id into saved_id;
  else
    -- The type is fixed at creation: an edit may repeat it but not change it.
    if p_details ? 'game_type' and details.game_type <> previous.game_type then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
    if details.capacity is not null and details.capacity < (select count(*) from public.game_registrations r
        where r.game_id = p_game_id and r.status = 'registered' and r.participation in ('player','keeper')) then
      raise exception 'pickup_capacity_conflict' using errcode = '22023';
    end if;
    update public.games g set team_id=details.team_id,venue_id=details.venue_id,title=details.title,
      field_label=details.field_label,timezone=details.timezone,gather_time=details.gather_time,
      start_time=details.start_time,end_time=details.end_time,capacity=details.capacity,
      registration_opens_at=details.registration_opens_at,registration_closes_at=details.registration_closes_at,
      kit_color=details.kit_color,notes=details.notes,
      fee_override=case when p_details ? 'fee_override' then details.fee_override else g.fee_override end
    where g.id = p_game_id and g.updated_at = p_expected_updated_at
    returning g.id into saved_id;
  end if;
  get diagnostics affected = row_count;
  if affected <> 1 or saved_id is null then raise exception 'pickup_conflict' using errcode = 'P0001'; end if;
  -- New in 0006: teams. The form sends every team it wants to keep; a team
  -- with signed-up players cannot be removed or made smaller than its players.
  if p_details ? 'teams' then
    if exists (select 1 from public.session_team_details(p_details -> 'teams') d
                where d.id is not null and not exists (select 1 from public.session_teams t
                  where t.id = d.id and t.game_id = saved_id))
       or (select count(d.id) <> count(distinct d.id) or count(*) <> count(distinct lower(d.name))
             from public.session_team_details(p_details -> 'teams') d) then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
    if exists (select 1 from public.session_teams t
                where t.game_id = saved_id
                  and not exists (select 1 from public.session_team_details(p_details -> 'teams') d
                                   where d.id = t.id)
                  and exists (select 1 from public.game_registrations r
                               where r.session_team_id = t.id and r.status = 'registered'))
       or exists (select 1 from public.session_team_details(p_details -> 'teams') d
                   where d.id is not null and d.capacity < (select count(*)
                     from public.game_registrations r
                    where r.session_team_id = d.id and r.status = 'registered'
                      and r.participation in ('player','keeper'))) then
      raise exception 'pickup_capacity_conflict' using errcode = '22023';
    end if;
    delete from public.session_teams t where t.game_id = saved_id
       and not exists (select 1 from public.session_team_details(p_details -> 'teams') d
                        where d.id = t.id);
    update public.session_teams t set slot = d.slot, name = d.name, capacity = d.capacity
      from public.session_team_details(p_details -> 'teams') d where t.id = d.id;
    insert into public.session_teams(game_id, slot, name, capacity)
    select saved_id, d.slot, d.name, d.capacity
      from public.session_team_details(p_details -> 'teams') d where d.id is null;
  end if;
  -- With teams, the session's limit is the sum of the team limits.
  select sum(t.capacity) into team_total from public.session_teams t where t.game_id = saved_id;
  if team_total is not null then
    if team_total < (select count(*) from public.game_registrations r
        where r.game_id = saved_id and r.status = 'registered' and r.participation in ('player','keeper')) then
      raise exception 'pickup_capacity_conflict' using errcode = '22023';
    end if;
    update public.games g set capacity = team_total
     where g.id = saved_id and g.capacity is distinct from team_total;
  end if;
  -- New in 0006: more room moves waiting players in, longest wait first. The
  -- released trigger does this only when somebody cancels.
  if p_game_id is not null and previous.status in ('published','reg_closed') then
    select g.capacity into final_capacity from public.games g where g.id = saved_id;
    if final_capacity is null then
      update public.game_registrations r set status = 'registered'
       where r.game_id = p_game_id and r.status = 'waitlisted'
         and r.participation in ('player','keeper');
    else
      while public.promote_from_waitlist(p_game_id) is not null loop
        null;
      end loop;
    end if;
    perform public.session_fill_teams(saved_id);
  end if;
  return query select g.id,g.team_id,g.venue_id,g.title,g.field_label,g.timezone,g.gather_time,
    g.start_time,g.end_time,g.game_date,g.capacity,g.registration_opens_at,g.registration_closes_at,
    g.kit_color,g.notes,g.fee_override,g.status,g.cancellation_reason,g.updated_at,g.created_at
    from public.games g where g.id = saved_id;
end $$;

create or replace function public.transition_pickup_game(p_game_id uuid, p_expected_updated_at timestamptz,
  p_action text, p_reason text default null)
returns table(id uuid, team_id uuid, venue_id uuid, title text, field_label text, timezone text,
  gather_time timestamptz, start_time timestamptz, end_time timestamptz, game_date date,
  capacity integer, registration_opens_at timestamptz, registration_closes_at timestamptz,
  kit_color text, notes text, fee_override numeric, status text, cancellation_reason text,
  updated_at timestamptz, created_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare previous public.games; validated public.games; next_status text; reason text; affected integer;
begin
  if auth.uid() is null or not (public.is_admin() or exists (
      select 1 from public.teams t where public.can_manage_pickup_team(t.id))) then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  reason := nullif(regexp_replace(p_reason, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
  if p_game_id is null or p_expected_updated_at is null or not isfinite(p_expected_updated_at)
     or extract(year from p_expected_updated_at at time zone 'UTC') not between 1 and 9999
     or p_action is null or p_action not in ('publish','close','cancel')
     or char_length(reason) > 2000 or translate(reason, E'\t\n\r', '') ~ '[[:cntrl:]]'
     or (p_action = 'cancel' and reason is null) or (p_action <> 'cancel' and reason is not null) then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  perform public.lock_billing();
  if not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  select g.* into previous from public.games g where g.id = p_game_id for update;
  if not found or previous.game_type not in ('pickup','training','friendly') then
    raise exception 'pickup_conflict' using errcode = 'P0001';
  end if;
  if public.can_manage_pickup_team(previous.team_id) is not true then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  if previous.updated_at is distinct from p_expected_updated_at
     or previous.attendance_locked_at is not null
     or exists (select 1 from public.charges c where c.game_id = p_game_id)
     or not ((p_action = 'publish' and previous.status = 'draft' and previous.start_time > statement_timestamp())
       or (p_action = 'close' and previous.status = 'published')
       or (p_action = 'cancel' and previous.status in ('draft','published','reg_closed'))) then
    raise exception 'pickup_conflict' using errcode = 'P0001';
  end if;
  if p_action = 'publish' then
    -- Legacy/owner-maintained drafts must satisfy the same form contract.
    -- Require an explicit edit/save if normalization or venue changes are
    -- needed; publishing must not silently rewrite operational details.
    validated := public.validate_pickup_game_details(jsonb_build_object(
      'team_id',previous.team_id,'venue_id',previous.venue_id,'title',previous.title,
      'field_label',previous.field_label,'timezone',previous.timezone,
      'gather_time',previous.gather_time,'start_time',previous.start_time,'end_time',previous.end_time,
      'capacity',previous.capacity,'registration_opens_at',previous.registration_opens_at,
      'registration_closes_at',previous.registration_closes_at,'kit_color',previous.kit_color,
      'notes',previous.notes,'fee_override',previous.fee_override,'game_type',previous.game_type));
    if (validated.title,validated.field_label,validated.kit_color,validated.notes,validated.timezone,validated.game_date)
       is distinct from (previous.title,previous.field_label,previous.kit_color,previous.notes,previous.timezone,previous.game_date)
       or (previous.team_id is not null and not exists (
         select 1 from public.teams t join public.clubs c on c.id=t.club_id
         where t.id=previous.team_id and c.is_us)) then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
  end if;
  next_status := case p_action when 'publish' then 'published' when 'close' then 'reg_closed' else 'cancelled' end;
  return query update public.games g set status=next_status,
    cancellation_reason=case when p_action = 'cancel' then reason else g.cancellation_reason end
    where g.id = p_game_id and g.updated_at = p_expected_updated_at
    returning g.id,g.team_id,g.venue_id,g.title,g.field_label,g.timezone,g.gather_time,
      g.start_time,g.end_time,g.game_date,g.capacity,g.registration_opens_at,g.registration_closes_at,
      g.kit_color,g.notes,g.fee_override,g.status,g.cancellation_reason,g.updated_at,g.created_at;
  get diagnostics affected = row_count;
  if affected <> 1 then raise exception 'pickup_conflict' using errcode = 'P0001'; end if;
end $$;

revoke all on function public.guard_session_team() from public, anon, authenticated;
revoke all on function public.session_teams_json(uuid) from public, anon, authenticated;
revoke all on function public.session_fill_teams(uuid) from public, anon, authenticated;
revoke all on function public.session_sync_limits(uuid) from public, anon, authenticated;
revoke all on function public.session_team_details(jsonb) from public, anon, authenticated;
revoke all on function public.session_game(uuid) from public, anon, authenticated;
revoke all on function public.session_device_hash(text) from public, anon, authenticated;
revoke all on function public.session_sign_up_open(uuid) from public, anon, authenticated;
revoke all on function public.session_seat(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.session_unseat(uuid, uuid) from public, anon, authenticated;
revoke all on function public.sign_up_by_name(uuid, text, uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.cancel_sign_up_by_name(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.session_summary(uuid) from public, anon, authenticated;
revoke all on function public.session_my_sign_ups(uuid, text) from public, anon, authenticated;
revoke all on function public.session_my_players(text) from public, anon, authenticated;
revoke all on function public.session_sign_up_result(uuid) from public, anon, authenticated;
revoke all on function public.session_attendance_counts(uuid) from public, anon, authenticated;
revoke all on function public.session_charge_lines(uuid) from public, anon, authenticated;
revoke all on function public.list_sessions(integer, text) from public, anon, authenticated;
revoke all on function public.session_detail(uuid, text) from public, anon, authenticated;
revoke all on function public.sign_up_for_session(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.cancel_session_sign_up(uuid, uuid) from public, anon, authenticated;
revoke all on function public.mark_session_attendance(uuid, uuid[], text) from public, anon, authenticated;
revoke all on function public.add_session_player(uuid, uuid, uuid, boolean) from public, anon, authenticated;
revoke all on function public.move_session_player(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.list_sessions_to_finish() from public, anon, authenticated;
revoke all on function public.preview_session_charges(uuid) from public, anon, authenticated;
revoke all on function public.finalise_session(uuid, integer, numeric) from public, anon, authenticated;
revoke all on function public.attendance_report(date, date) from public, anon, authenticated;
revoke all on function public.list_managed_sessions(integer) from public, anon, authenticated;
grant execute on function public.list_sessions(integer, text), public.session_detail(uuid, text),
  public.sign_up_by_name(uuid, text, uuid, text, uuid),
  public.cancel_sign_up_by_name(uuid, text, uuid) to anon, authenticated;
grant execute on function public.sign_up_for_session(uuid, uuid, uuid),
  public.cancel_session_sign_up(uuid, uuid),
  public.mark_session_attendance(uuid, uuid[], text),
  public.add_session_player(uuid, uuid, uuid, boolean),
  public.move_session_player(uuid, uuid, uuid),
  public.list_sessions_to_finish(), public.preview_session_charges(uuid),
  public.finalise_session(uuid, integer, numeric), public.attendance_report(date, date),
  public.list_managed_sessions(integer) to authenticated;

-- =====================================================================
-- 14. LEAGUE PLAYER LINK  (owner request of 2026-12-02 — additive after 0006)
-- =====================================================================

-- A member who plays in the NCCSF league can link their identity to the
-- league's record of them. The league's small photo of them then shows beside
-- their name on session lists. The league's list of players is not in the
-- database: the site publishes it (data/nccsf-league.json) and the app shows
-- it to pick from. The database keeps only which league player an identity is
-- linked to, and holds the one rule: a league player is linked to at most one
-- identity, first come first served. An admin can remove a link. Nothing here
-- proves that a member is the player they picked.
--
-- league_ref is 'nccsf:' followed by the league's id for the player.
-- photo_url is a released column. From here on a member's own write through
-- the table API never changes either: link_league_player sets them for the
-- caller's own identity and unlink_league_player clears them.
-- Errors: authentication_required and player_league_link_forbidden 42501,
-- league_player_invalid 22023, and P0001 for identity_required and
-- league_player_taken.
alter table public.players add column league_ref text,
  add constraint players_league_ref_format
  check (league_ref is null or league_ref ~ '^nccsf:[1-9][0-9]{0,8}$');
create unique index players_league_ref on public.players(league_ref)
  where league_ref is not null;

-- The address of the league's small photo of a player, exactly as
-- scripts/sync_league.py publishes it: the folder is the player's id without
-- its last two digits.
create function public.league_photo_url(p_ref text, p_extension text) returns text
language sql immutable security definer set search_path = '' as $$
  select case when p_ref ~ '^nccsf:[1-9][0-9]{0,8}$' and p_extension in ('jpg','jpeg','png')
    then 'https://nccsf.org/en/img/player/photo/'
         || (substring(p_ref from 7)::integer / 100)::text
         || '/thumb-' || substring(p_ref from 7) || '.' || p_extension end
$$;

-- The photo address a list may show: one of the league's small photos, or
-- nothing. Whatever else the column holds stays in the database.
create function public.list_photo_url(p_url text) returns text
language sql immutable security definer set search_path = '' as $$
  select case when p_url ~ '^https://nccsf\.org/en/img/player/photo/[0-9]{1,7}/thumb-[1-9][0-9]{0,8}\.(jpg|jpeg|png)$'
    then p_url end
$$;

-- A client's own write to a player never sets or changes league_ref or
-- photo_url. An admin's may, as an admin may edit any player. The functions
-- below run as the table's owner and pass.
create function public.guard_player_league_link() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if current_user = pg_catalog.pg_get_userbyid((select relowner from pg_catalog.pg_class where oid = tg_relid)) then
    return new;
  end if;
  if public.is_admin() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.league_ref is not null or new.photo_url is not null then
      raise exception 'player_league_link_forbidden' using errcode = '42501';
    end if;
  elsif (new.league_ref, new.photo_url) is distinct from (old.league_ref, old.photo_url) then
    raise exception 'player_league_link_forbidden' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger players_league_link_guard before insert or update on public.players
  for each row execute function public.guard_player_league_link();

-- Link the caller's own identity to a league player and take the league's
-- small photo of that player. Linking again replaces the earlier link. A
-- league player somebody else is linked to is refused.
create function public.link_league_player(p_ref text, p_extension text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare mine public.players; photo text;
begin
  if auth.uid() is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;
  if p_ref is null or p_ref !~ '^nccsf:[1-9][0-9]{0,8}$'
     or (p_extension is not null and p_extension not in ('jpg','jpeg','png')) then
    raise exception 'league_player_invalid' using errcode = '22023';
  end if;
  perform public.lock_billing();
  select pl.* into mine from public.players pl where pl.account_id = auth.uid() for update;
  if mine.id is null then
    raise exception 'identity_required' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.players pl where pl.league_ref = p_ref and pl.id <> mine.id) then
    raise exception 'league_player_taken' using errcode = 'P0001';
  end if;
  photo := public.league_photo_url(p_ref, p_extension);
  update public.players pl set league_ref = p_ref, photo_url = photo where pl.id = mine.id;
  return jsonb_build_object('player_id', mine.id, 'league_ref', p_ref, 'photo_url', photo);
end $$;

-- Remove a link and the league photo that came with it. With no argument:
-- the caller's own. An admin may name any player. A photo that is not one of
-- the league's stays.
create function public.unlink_league_player(p_player uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare target public.players;
begin
  if auth.uid() is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;
  perform public.lock_billing();
  if p_player is null then
    select pl.* into target from public.players pl where pl.account_id = auth.uid() for update;
  elsif public.is_admin() then
    select pl.* into target from public.players pl where pl.id = p_player for update;
  else
    select pl.* into target from public.players pl
     where pl.id = p_player and pl.account_id = auth.uid() for update;
    if target.id is null then
      raise exception 'player_league_link_forbidden' using errcode = '42501';
    end if;
  end if;
  if target.id is null then
    raise exception 'identity_required' using errcode = 'P0001';
  end if;
  update public.players pl set league_ref = null,
         photo_url = case when public.list_photo_url(pl.photo_url) is null then pl.photo_url end
   where pl.id = target.id;
  return jsonb_build_object('player_id', target.id, 'league_ref', null, 'photo_url', null);
end $$;

-- For the picker: the caller's own link, and which league players are taken.
-- An admin also gets who holds each link, to be able to remove one.
create function public.league_links() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'mine', (select jsonb_build_object('player_id', pl.id, 'league_ref', pl.league_ref,
                      'photo_url', public.list_photo_url(pl.photo_url))
               from public.players pl where pl.account_id = auth.uid()),
    'taken', (select coalesce(jsonb_agg(pl.league_ref order by pl.league_ref), '[]'::jsonb)
                from public.players pl where pl.league_ref is not null),
    'links', case when public.is_admin() then
      (select coalesce(jsonb_agg(jsonb_build_object('player_id', pl.id,
                'display_name', pl.display_name, 'league_ref', pl.league_ref)
                order by pl.display_name, pl.id), '[]'::jsonb)
         from public.players pl where pl.league_ref is not null) end);
end $$;

-- The released session_detail, replaced to add one field to each name it
-- returns: 'photo_url', the photo a list may show. Nothing else differs, and
-- its privileges stay as 0006 left them.
create or replace function public.session_detail(p_session uuid, p_device text default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare game public.games; staff boolean; attendees jsonb; waitlist jsonb; roster jsonb;
  phone_hash text := public.session_device_hash(p_device);
begin
  if p_session is null or (p_device is not null and phone_hash is null) then
    raise exception 'session_invalid' using errcode = '22023';
  end if;
  game := public.session_game(p_session);
  staff := auth.uid() is not null and (public.is_admin() or public.manages_game(p_session));
  select coalesce(jsonb_agg(jsonb_build_object('display_name', pl.display_name,
      'jersey_number', r.jersey_number, 'participation', r.participation,
      'team_id', r.session_team_id, 'photo_url', public.list_photo_url(pl.photo_url))
      order by r.registered_at, r.id), '[]'::jsonb) into attendees
    from public.game_registrations r join public.players pl on pl.id = r.player_id
   where r.game_id = p_session and r.status = 'registered'
     and r.participation in ('player','keeper');
  select coalesce(jsonb_agg(jsonb_build_object('display_name', pl.display_name, 'photo_url', public.list_photo_url(pl.photo_url))
      order by r.registered_at, r.id), '[]'::jsonb) into waitlist
    from public.game_registrations r join public.players pl on pl.id = r.player_id
   where r.game_id = p_session and r.status = 'waitlisted'
     and r.participation in ('player','keeper');
  if staff then
    select coalesce(jsonb_agg(jsonb_build_object('player_id', r.player_id,
        'display_name', pl.display_name, 'jersey_number', r.jersey_number,
        'positions', r.positions, 'participation', r.participation, 'status', r.status,
        'attendance', r.attendance, 'late_cancel', r.late_cancel,
        'registered_at', r.registered_at, 'billable', pl.payer_account_id is not null,
        'team_id', case when r.status = 'registered' then r.session_team_id end, 'photo_url', public.list_photo_url(pl.photo_url))
        order by r.registered_at, r.id), '[]'::jsonb) into roster
      from public.game_registrations r join public.players pl on pl.id = r.player_id
     where r.game_id = p_session;
  end if;
  return jsonb_build_object('session', public.session_summary(p_session),
    'viewer', jsonb_build_object('signed_in', auth.uid() is not null, 'can_check_in', staff,
      'is_admin', auth.uid() is not null and public.is_admin()),
    'my_sign_ups', public.session_my_sign_ups(p_session, phone_hash),
    'players', public.session_my_players(phone_hash),
    'attendees', attendees, 'waitlist', waitlist, 'roster', roster);
end $$;

revoke all on function public.league_photo_url(text, text) from public, anon, authenticated;
revoke all on function public.list_photo_url(text) from public, anon, authenticated;
revoke all on function public.guard_player_league_link() from public, anon, authenticated;
revoke all on function public.link_league_player(text, text) from public, anon, authenticated;
revoke all on function public.unlink_league_player(uuid) from public, anon, authenticated;
revoke all on function public.league_links() from public, anon, authenticated;
grant execute on function public.link_league_player(text, text),
  public.unlink_league_player(uuid), public.league_links() to authenticated;


-- =====================================================================
-- 15. SESSION PRESETS  (owner request of 2026-12-02 — additive after 0007)
-- =====================================================================

-- What an admin types again every week, kept under a name: the type, the
-- organising team, the place, the clock times, the limit, the kit, the notes
-- and the teams with their names and limits. A preset holds no date. The app
-- fills a new draft from it for the next such weekday, and that draft is saved
-- through save_pickup_game like any other, so a preset gives nobody a right
-- they do not have. A preset holds no fee: fees come from the fee schedule.
-- Presets are the admins': only an admin reads, saves or deletes one.
-- Errors: preset_forbidden 42501, preset_invalid 22023, and P0001 for
-- preset_exists, preset_limit and preset_missing.
create table public.session_presets (
  id                uuid primary key default gen_random_uuid(),
  name              text not null check (char_length(name) between 1 and 60 and name = btrim(name)),
  game_type         text not null check (game_type in ('pickup','training','friendly')),
  team_id           uuid references public.teams(id) on delete set null,
  venue_id          uuid references public.venues(id) on delete set null,
  title             text not null,
  field_label       text,
  timezone          text not null,
  weekday           smallint not null check (weekday between 1 and 7),
  start_clock       time not null,
  gather_minutes    integer,
  duration_minutes  integer,
  opens_minutes     integer,
  closes_minutes    integer,
  capacity          integer check (capacity > 0),
  kit_color         text,
  notes             text,
  teams             jsonb not null default '[]'::jsonb check (jsonb_typeof(teams) = 'array'),
  created_by        uuid references public.profiles(id) on delete set null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create unique index session_presets_name on public.session_presets (lower(name));
create trigger session_presets_touch before update on public.session_presets
  for each row execute function public.touch_updated_at();
alter table public.session_presets enable row level security;
revoke all on table public.session_presets from public, anon, authenticated;

-- A preset as the app reads it. weekday is the kick-off's day on the clock of
-- `timezone` (ISO: Monday is 1) and start_clock its time there, 'HH:MM'. The
-- four *_minutes count from that moment to the kick-off (gather, registration
-- opening and closing) or from the kick-off to the end (duration); each is
-- null where the session had none.
create function public.session_preset_json(p_preset uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', p.id, 'name', p.name, 'game_type', p.game_type,
    'team_id', p.team_id, 'venue_id', p.venue_id, 'title', p.title, 'field_label', p.field_label,
    'timezone', p.timezone, 'weekday', p.weekday, 'start_clock', substring(p.start_clock::text from 1 for 5),
    'gather_minutes', p.gather_minutes, 'duration_minutes', p.duration_minutes,
    'opens_minutes', p.opens_minutes, 'closes_minutes', p.closes_minutes,
    'capacity', p.capacity, 'kit_color', p.kit_color, 'notes', p.notes, 'teams', p.teams,
    'updated_at', p.updated_at)
  from public.session_presets p where p.id = p_preset
$$;

-- Every preset, by name.
create function public.list_session_presets() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or public.is_admin() is not true then
    raise exception 'preset_forbidden' using errcode = '42501';
  end if;
  return (select coalesce(jsonb_agg(public.session_preset_json(p.id) order by lower(p.name), p.id), '[]'::jsonb)
            from public.session_presets p);
end $$;

-- Keep a session's details under a name. Everything is read from the stored
-- session and its teams, each team with the limit it has now. A name that is
-- in use is refused unless p_replace is true; the old preset is then replaced.
create function public.save_session_preset(p_session uuid, p_name text, p_replace boolean default false)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare game public.games; label text := btrim(coalesce(p_name, '')); kick_off timestamp;
  squads jsonb; saved uuid;
begin
  if auth.uid() is null or public.is_admin() is not true then
    raise exception 'preset_forbidden' using errcode = '42501';
  end if;
  if p_session is null or p_replace is null or char_length(label) not between 1 and 60
     or label ~ '[[:cntrl:]]' then
    raise exception 'preset_invalid' using errcode = '22023';
  end if;
  select g.* into game from public.games g where g.id = p_session;
  if game.id is null or game.game_type not in ('pickup','training','friendly') then
    raise exception 'preset_invalid' using errcode = '22023';
  end if;
  if p_replace then
    delete from public.session_presets p where lower(p.name) = lower(label);
  end if;
  if (select count(*) from public.session_presets) >= 40 then
    raise exception 'preset_limit' using errcode = 'P0001';
  end if;
  kick_off := game.start_time at time zone game.timezone;
  select coalesce(jsonb_agg(jsonb_build_object('name', t.name, 'capacity', t.capacity)
           order by t.slot, t.created_at, t.id), '[]'::jsonb) into squads
    from public.session_teams t where t.game_id = game.id;
  begin
    insert into public.session_presets as p (name, game_type, team_id, venue_id, title, field_label,
        timezone, weekday, start_clock, gather_minutes, duration_minutes, opens_minutes, closes_minutes,
        capacity, kit_color, notes, teams, created_by)
    values (label, game.game_type, game.team_id, game.venue_id, game.title, game.field_label,
        game.timezone, extract(isodow from kick_off)::smallint, date_trunc('minute', kick_off)::time,
        round(extract(epoch from (game.start_time - game.gather_time)) / 60)::integer,
        round(extract(epoch from (game.end_time - game.start_time)) / 60)::integer,
        round(extract(epoch from (game.start_time - game.registration_opens_at)) / 60)::integer,
        round(extract(epoch from (game.start_time - game.registration_closes_at)) / 60)::integer,
        game.capacity, game.kit_color, game.notes, squads, auth.uid())
    returning p.id into saved;
  exception when unique_violation then
    raise exception 'preset_exists' using errcode = 'P0001';
  end;
  return public.session_preset_json(saved);
end $$;

-- Delete a preset. Sessions made from it are not touched.
create function public.delete_session_preset(p_preset uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare gone uuid;
begin
  if auth.uid() is null or public.is_admin() is not true then
    raise exception 'preset_forbidden' using errcode = '42501';
  end if;
  if p_preset is null then
    raise exception 'preset_invalid' using errcode = '22023';
  end if;
  delete from public.session_presets p where p.id = p_preset returning p.id into gone;
  if gone is null then
    raise exception 'preset_missing' using errcode = 'P0001';
  end if;
  return jsonb_build_object('id', gone);
end $$;

revoke all on function public.session_preset_json(uuid) from public, anon, authenticated;
revoke all on function public.list_session_presets() from public, anon, authenticated;
revoke all on function public.save_session_preset(uuid, text, boolean) from public, anon, authenticated;
revoke all on function public.delete_session_preset(uuid) from public, anon, authenticated;
grant execute on function public.list_session_presets(),
  public.save_session_preset(uuid, text, boolean), public.delete_session_preset(uuid) to authenticated;


-- =====================================================================
-- 16. A DATE OF BIRTH ITS MANAGER CAN CORRECT  (owner request of 2026-12-03 — additive after 0008)
-- =====================================================================

-- A date of birth was set when an identity was created. After that only an
-- admin could change it, and no screen let an admin do so: a wrong or missing
-- date stayed wrong. Whoever manages an identity may now correct its date of
-- birth: the account itself for its own identity, the guardian for a child's.
-- Row-level security already limits an update to those two and the admins.
--
-- What stays as it was:
--   - an identity an account holds for itself is an adult's: a date that
--     makes it a minor's is refused (minor_requires_guardian), as it is when
--     the identity is created;
--   - the verification decision and its note are the admins' alone
--     (player_verification_forbidden);
--   - the ownership columns cannot change (player_identity_immutable).
-- A verified identity stays verified when its date of birth is corrected.
--
-- This replaces the body of the released guard and nothing else: the function
-- keeps its owner, its privileges and the trigger that calls it.
create or replace function public.guard_verification() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if current_user = pg_catalog.pg_get_userbyid((select relowner from pg_catalog.pg_class where oid = tg_relid)) then
    return new;
  end if;
  if auth.uid() is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' then
    if (new.id, new.account_id, new.guardian_account_id, new.claim_code, new.claimed_at, new.created_at)
       is distinct from
       (old.id, old.account_id, old.guardian_account_id, old.claim_code, old.claimed_at, old.created_at) then
      raise exception 'player_identity_immutable' using errcode = '42501';
    end if;
  end if;
  if public.is_admin() then return new; end if;
  if tg_op = 'INSERT' then
    if not coalesce((new.account_id = auth.uid() and new.guardian_account_id is null)
                    or (new.account_id is null and new.guardian_account_id = auth.uid()), false) then
      raise exception 'player_ownership_forbidden' using errcode = '42501';
    end if;
    if new.verification_status <> 'pending' or new.verification_note is not null
       or new.claim_code is not null or new.claimed_at is not null then
      raise exception 'player_verification_forbidden' using errcode = '42501';
    end if;
    if new.date_of_birth > (current_date - interval '18 years')::date
       and new.guardian_account_id is null then
      raise exception 'minor_requires_guardian' using errcode = '42501';
    end if;
    new.created_at := now();
  else
    if (new.verification_status, new.verification_note)
       is distinct from (old.verification_status, old.verification_note) then
      raise exception 'player_verification_forbidden' using errcode = '42501';
    end if;
    -- The date of birth can be corrected by whoever manages the identity.
    -- An identity an account holds for itself stays an adult's.
    if new.date_of_birth is distinct from old.date_of_birth
       and new.date_of_birth > (current_date - interval '18 years')::date
       and new.guardian_account_id is null then
      raise exception 'minor_requires_guardian' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

-- =====================================================================
-- 17. A PLAYER'S OWN PICTURE, CHINESE NAME AND CONTACT  (owner request of 2026-12-04 — additive after 0009)
-- =====================================================================

-- An identity can carry a picture of its own, a Chinese name, and how to
-- reach the person: a WeChat ID and a phone number. All four are optional.
-- Whoever manages the identity writes them through the table, as they write
-- its name: row-level security already limits a write to the account itself,
-- the guardian of a child's identity, and the admins.
--
-- avatar is a small JPEG as a data address, at most 12000 characters (about
-- 9 KB): the app scales a chosen photo down to 128 by 128 before it is sent.
-- It is kept in the row, so that a list is one answer from the database and
-- needs no file storage.
--
-- Who sees what:
--   - the picture and the Chinese name show beside the name on a session's
--     list and its waitlist, which anyone can read. The picture shows in
--     place of the league's photo of a linked player;
--   - the WeChat ID and the phone number are read through the table only:
--     by the account itself, a child's guardian and the admins, as row-level
--     security has it. No list and no function returns them.
alter table public.players
  add column avatar text,
  add column chinese_name text,
  add column wechat_id text,
  add column phone text,
  add constraint players_avatar_format
    check (avatar is null or (char_length(avatar) <= 12000
           and avatar ~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+={0,2}$')),
  add constraint players_chinese_name_format
    check (chinese_name is null or (char_length(chinese_name) between 1 and 40
           and chinese_name = btrim(chinese_name) and chinese_name !~ '[[:cntrl:]]')),
  add constraint players_wechat_id_format
    check (wechat_id is null or (char_length(wechat_id) between 1 and 40
           and wechat_id = btrim(wechat_id) and wechat_id !~ '[[:cntrl:]]')),
  add constraint players_phone_format
    check (phone is null or phone ~ '^[0-9+() .-]{5,40}$');

-- The picture a list may show for a player: their own, else the league's
-- small photo of them, else nothing.
create function public.list_player_photo(p_avatar text, p_url text) returns text
language sql immutable security definer set search_path = '' as $$
  select case when char_length(p_avatar) <= 12000
                   and p_avatar ~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+={0,2}$'
    then p_avatar else public.list_photo_url(p_url) end
$$;

-- The released session_detail, replaced so that each name on the list and on
-- the waitlist carries the picture a list may show for that player (their
-- own before the league's) and their Chinese name. The check-in roster is as
-- it was: it is drawn without pictures, so it does not carry them a second
-- time. Nothing else differs, and its privileges stay as 0006 left them.
create or replace function public.session_detail(p_session uuid, p_device text default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare game public.games; staff boolean; attendees jsonb; waitlist jsonb; roster jsonb;
  phone_hash text := public.session_device_hash(p_device);
begin
  if p_session is null or (p_device is not null and phone_hash is null) then
    raise exception 'session_invalid' using errcode = '22023';
  end if;
  game := public.session_game(p_session);
  staff := auth.uid() is not null and (public.is_admin() or public.manages_game(p_session));
  select coalesce(jsonb_agg(jsonb_build_object('display_name', pl.display_name,
      'jersey_number', r.jersey_number, 'participation', r.participation,
      'team_id', r.session_team_id, 'photo_url', public.list_player_photo(pl.avatar, pl.photo_url),
      'chinese_name', pl.chinese_name)
      order by r.registered_at, r.id), '[]'::jsonb) into attendees
    from public.game_registrations r join public.players pl on pl.id = r.player_id
   where r.game_id = p_session and r.status = 'registered'
     and r.participation in ('player','keeper');
  select coalesce(jsonb_agg(jsonb_build_object('display_name', pl.display_name, 'photo_url', public.list_player_photo(pl.avatar, pl.photo_url),
      'chinese_name', pl.chinese_name)
      order by r.registered_at, r.id), '[]'::jsonb) into waitlist
    from public.game_registrations r join public.players pl on pl.id = r.player_id
   where r.game_id = p_session and r.status = 'waitlisted'
     and r.participation in ('player','keeper');
  if staff then
    select coalesce(jsonb_agg(jsonb_build_object('player_id', r.player_id,
        'display_name', pl.display_name, 'jersey_number', r.jersey_number,
        'positions', r.positions, 'participation', r.participation, 'status', r.status,
        'attendance', r.attendance, 'late_cancel', r.late_cancel,
        'registered_at', r.registered_at, 'billable', pl.payer_account_id is not null,
        'team_id', case when r.status = 'registered' then r.session_team_id end, 'photo_url', public.list_photo_url(pl.photo_url))
        order by r.registered_at, r.id), '[]'::jsonb) into roster
      from public.game_registrations r join public.players pl on pl.id = r.player_id
     where r.game_id = p_session;
  end if;
  return jsonb_build_object('session', public.session_summary(p_session),
    'viewer', jsonb_build_object('signed_in', auth.uid() is not null, 'can_check_in', staff,
      'is_admin', auth.uid() is not null and public.is_admin()),
    'my_sign_ups', public.session_my_sign_ups(p_session, phone_hash),
    'players', public.session_my_players(phone_hash),
    'attendees', attendees, 'waitlist', waitlist, 'roster', roster);
end $$;

revoke all on function public.list_player_photo(text, text) from public, anon, authenticated;

-- =====================================================================
-- 18. TEAMS OF OTHER CLUBS INSIDE A SESSION  (admins' rules of 2026-12-09 — additive after 0010)
-- =====================================================================

-- A pickup has several teams, and not all of them are the club's own: other
-- clubs bring a team and collect their own fees. A team now says which it
-- is. outside is false for a team of the club's own, which is what every
-- team was until now, and true for another club's team. An organiser sets it
-- with the rest of the session's form, a preset remembers it, and everyone
-- who can read a session reads it with the session's teams.
--
-- This migration only records the fact. Nothing here changes who may sign up
-- or what anyone owes: the sign-up functions and the attendance report are
-- as they were. They read the flag in a later migration.
alter table public.session_teams add column outside boolean not null default false;

-- A session's teams as everyone reads them, with the new fact.
create or replace function public.session_teams_json(p_session uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'capacity', t.capacity,
      'outside', t.outside,
      'taken', (select count(*) from public.game_registrations r
                 where r.session_team_id = t.id and r.status = 'registered'
                   and r.participation in ('player','keeper')))
    order by t.slot, t.created_at, t.id), '[]'::jsonb)
  from public.session_teams t where t.game_id = p_session
$$;

-- The teams part of the management form may say "outside": true or false for
-- a team. Left out, a new team is the club's own and an existing team keeps
-- what it has.
create or replace function public.session_team_details(p_teams jsonb)
returns table(id uuid, slot integer, name text, capacity integer)
language plpgsql stable security definer set search_path = '' as $$
declare item jsonb; counter integer := 0; cleaned text;
begin
  if p_teams is null or jsonb_typeof(p_teams) = 'null' then
    return;
  end if;
  if jsonb_typeof(p_teams) <> 'array' or jsonb_array_length(p_teams) > 20 then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  for item in select listed.value from jsonb_array_elements(p_teams) with ordinality as listed(value, ord)
               order by listed.ord loop
    counter := counter + 1;
    if jsonb_typeof(item) <> 'object'
       or exists (select 1 from jsonb_object_keys(item) as given(key)
                   where given.key not in ('id','name','capacity','outside'))
       or jsonb_typeof(item -> 'name') is distinct from 'string'
       or jsonb_typeof(item -> 'capacity') is distinct from 'number'
       or (item ->> 'capacity') !~ '^[0-9]{1,3}$'
       or (item ? 'outside' and jsonb_typeof(item -> 'outside') is distinct from 'boolean')
       or (item ? 'id' and jsonb_typeof(item -> 'id') not in ('string','null'))
       or (item ->> 'id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
    cleaned := regexp_replace(item ->> 'name', '^[[:space:]]+|[[:space:]]+$', '', 'g');
    if cleaned = '' or char_length(cleaned) > 60 or cleaned ~ '[[:cntrl:]]'
       or (item ->> 'capacity')::integer not between 1 and 200 then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
    id := (item ->> 'id')::uuid;
    slot := counter;
    name := cleaned;
    capacity := (item ->> 'capacity')::integer;
    return next;
  end loop;
end $$;

-- Saving a session writes each team's flag. The body is the released one of
-- 0006 with one statement added, after the teams are written.
create or replace function public.save_pickup_game(p_game_id uuid, p_expected_updated_at timestamptz, p_details jsonb)
returns table(id uuid, team_id uuid, venue_id uuid, title text, field_label text, timezone text,
  gather_time timestamptz, start_time timestamptz, end_time timestamptz, game_date date,
  capacity integer, registration_opens_at timestamptz, registration_closes_at timestamptz,
  kit_color text, notes text, fee_override numeric, status text, cancellation_reason text,
  updated_at timestamptz, created_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare previous public.games; details public.games; saved_id uuid; affected integer;
  team_total integer; final_capacity integer;
begin
  if auth.uid() is null or not (public.is_admin() or exists (
      select 1 from public.teams t where public.can_manage_pickup_team(t.id))) then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  if (p_game_id is null) <> (p_expected_updated_at is null)
     or (p_expected_updated_at is not null and (not isfinite(p_expected_updated_at)
       or extract(year from p_expected_updated_at at time zone 'UTC') not between 1 and 9999)) then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  if public.is_admin() is not true and p_details ? 'fee_override' then
    raise exception 'pickup_fee_forbidden' using errcode = '42501';
  end if;
  perform public.lock_billing();
  if not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  if p_game_id is not null then
    select g.* into previous from public.games g where g.id = p_game_id for update;
    if not found or previous.game_type not in ('pickup','training','friendly') then
      raise exception 'pickup_conflict' using errcode = 'P0001';
    end if;
    if public.can_manage_pickup_team(previous.team_id) is not true then
      raise exception 'pickup_forbidden' using errcode = '42501';
    end if;
    if previous.updated_at is distinct from p_expected_updated_at
       or previous.status not in ('draft','published','reg_closed')
       or previous.attendance_locked_at is not null
       or exists (select 1 from public.charges c where c.game_id = p_game_id) then
      raise exception 'pickup_conflict' using errcode = 'P0001';
    end if;
  end if;
  details := public.validate_pickup_game_details(p_details);
  if public.can_manage_pickup_team(details.team_id) is not true then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  if details.team_id is not null then
    perform 1 from public.teams t join public.clubs c on c.id = t.club_id
      where t.id = details.team_id and c.is_us for share of t,c;
    if not found then raise exception 'pickup_invalid' using errcode = '22023'; end if;
  end if;
  if p_game_id is null then
    insert into public.games as g(team_id,venue_id,game_type,title,field_label,timezone,gather_time,
      start_time,end_time,capacity,registration_opens_at,registration_closes_at,kit_color,notes,
      fee_override,status,created_by)
    values(details.team_id,details.venue_id,details.game_type,details.title,details.field_label,details.timezone,
      details.gather_time,details.start_time,details.end_time,details.capacity,details.registration_opens_at,
      details.registration_closes_at,details.kit_color,details.notes,details.fee_override,'draft',auth.uid())
    returning g.id into saved_id;
  else
    -- The type is fixed at creation: an edit may repeat it but not change it.
    if p_details ? 'game_type' and details.game_type <> previous.game_type then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
    if details.capacity is not null and details.capacity < (select count(*) from public.game_registrations r
        where r.game_id = p_game_id and r.status = 'registered' and r.participation in ('player','keeper')) then
      raise exception 'pickup_capacity_conflict' using errcode = '22023';
    end if;
    update public.games g set team_id=details.team_id,venue_id=details.venue_id,title=details.title,
      field_label=details.field_label,timezone=details.timezone,gather_time=details.gather_time,
      start_time=details.start_time,end_time=details.end_time,capacity=details.capacity,
      registration_opens_at=details.registration_opens_at,registration_closes_at=details.registration_closes_at,
      kit_color=details.kit_color,notes=details.notes,
      fee_override=case when p_details ? 'fee_override' then details.fee_override else g.fee_override end
    where g.id = p_game_id and g.updated_at = p_expected_updated_at
    returning g.id into saved_id;
  end if;
  get diagnostics affected = row_count;
  if affected <> 1 or saved_id is null then raise exception 'pickup_conflict' using errcode = 'P0001'; end if;
  -- New in 0006: teams. The form sends every team it wants to keep; a team
  -- with signed-up players cannot be removed or made smaller than its players.
  if p_details ? 'teams' then
    if exists (select 1 from public.session_team_details(p_details -> 'teams') d
                where d.id is not null and not exists (select 1 from public.session_teams t
                  where t.id = d.id and t.game_id = saved_id))
       or (select count(d.id) <> count(distinct d.id) or count(*) <> count(distinct lower(d.name))
             from public.session_team_details(p_details -> 'teams') d) then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
    if exists (select 1 from public.session_teams t
                where t.game_id = saved_id
                  and not exists (select 1 from public.session_team_details(p_details -> 'teams') d
                                   where d.id = t.id)
                  and exists (select 1 from public.game_registrations r
                               where r.session_team_id = t.id and r.status = 'registered'))
       or exists (select 1 from public.session_team_details(p_details -> 'teams') d
                   where d.id is not null and d.capacity < (select count(*)
                     from public.game_registrations r
                    where r.session_team_id = d.id and r.status = 'registered'
                      and r.participation in ('player','keeper'))) then
      raise exception 'pickup_capacity_conflict' using errcode = '22023';
    end if;
    delete from public.session_teams t where t.game_id = saved_id
       and not exists (select 1 from public.session_team_details(p_details -> 'teams') d
                        where d.id = t.id);
    update public.session_teams t set slot = d.slot, name = d.name, capacity = d.capacity
      from public.session_team_details(p_details -> 'teams') d where t.id = d.id;
    insert into public.session_teams(game_id, slot, name, capacity)
    select saved_id, d.slot, d.name, d.capacity
      from public.session_team_details(p_details -> 'teams') d where d.id is null;
    -- New in 0011: which of the teams are other clubs'. Every team now stands
    -- at the place in the list it was sent at, so its flag is read by place.
    -- A team sent without the flag keeps the one it has: a page that does not
    -- know the flag yet can save a session without clearing it.
    update public.session_teams t
       set outside = (listed.item ->> 'outside')::boolean
      from jsonb_array_elements(case when jsonb_typeof(p_details -> 'teams') = 'array'
                                     then p_details -> 'teams' else '[]'::jsonb end)
           with ordinality as listed(item, place)
     where t.game_id = saved_id and t.slot = listed.place and listed.item ? 'outside'
       and t.outside is distinct from (listed.item ->> 'outside')::boolean;
  end if;
  -- With teams, the session's limit is the sum of the team limits.
  select sum(t.capacity) into team_total from public.session_teams t where t.game_id = saved_id;
  if team_total is not null then
    if team_total < (select count(*) from public.game_registrations r
        where r.game_id = saved_id and r.status = 'registered' and r.participation in ('player','keeper')) then
      raise exception 'pickup_capacity_conflict' using errcode = '22023';
    end if;
    update public.games g set capacity = team_total
     where g.id = saved_id and g.capacity is distinct from team_total;
  end if;
  -- New in 0006: more room moves waiting players in, longest wait first. The
  -- released trigger does this only when somebody cancels.
  if p_game_id is not null and previous.status in ('published','reg_closed') then
    select g.capacity into final_capacity from public.games g where g.id = saved_id;
    if final_capacity is null then
      update public.game_registrations r set status = 'registered'
       where r.game_id = p_game_id and r.status = 'waitlisted'
         and r.participation in ('player','keeper');
    else
      while public.promote_from_waitlist(p_game_id) is not null loop
        null;
      end loop;
    end if;
    perform public.session_fill_teams(saved_id);
  end if;
  return query select g.id,g.team_id,g.venue_id,g.title,g.field_label,g.timezone,g.gather_time,
    g.start_time,g.end_time,g.game_date,g.capacity,g.registration_opens_at,g.registration_closes_at,
    g.kit_color,g.notes,g.fee_override,g.status,g.cancellation_reason,g.updated_at,g.created_at
    from public.games g where g.id = saved_id;
end $$;

-- A preset remembers which teams are other clubs'. The body is the released
-- one of 0008 with the flag added to what is kept of each team.
create or replace function public.save_session_preset(p_session uuid, p_name text, p_replace boolean default false)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare game public.games; label text := btrim(coalesce(p_name, '')); kick_off timestamp;
  squads jsonb; saved uuid;
begin
  if auth.uid() is null or public.is_admin() is not true then
    raise exception 'preset_forbidden' using errcode = '42501';
  end if;
  if p_session is null or p_replace is null or char_length(label) not between 1 and 60
     or label ~ '[[:cntrl:]]' then
    raise exception 'preset_invalid' using errcode = '22023';
  end if;
  select g.* into game from public.games g where g.id = p_session;
  if game.id is null or game.game_type not in ('pickup','training','friendly') then
    raise exception 'preset_invalid' using errcode = '22023';
  end if;
  if p_replace then
    delete from public.session_presets p where lower(p.name) = lower(label);
  end if;
  if (select count(*) from public.session_presets) >= 40 then
    raise exception 'preset_limit' using errcode = 'P0001';
  end if;
  kick_off := game.start_time at time zone game.timezone;
  select coalesce(jsonb_agg(jsonb_build_object('name', t.name, 'capacity', t.capacity, 'outside', t.outside)
           order by t.slot, t.created_at, t.id), '[]'::jsonb) into squads
    from public.session_teams t where t.game_id = game.id;
  begin
    insert into public.session_presets as p (name, game_type, team_id, venue_id, title, field_label,
        timezone, weekday, start_clock, gather_minutes, duration_minutes, opens_minutes, closes_minutes,
        capacity, kit_color, notes, teams, created_by)
    values (label, game.game_type, game.team_id, game.venue_id, game.title, game.field_label,
        game.timezone, extract(isodow from kick_off)::smallint, date_trunc('minute', kick_off)::time,
        round(extract(epoch from (game.start_time - game.gather_time)) / 60)::integer,
        round(extract(epoch from (game.end_time - game.start_time)) / 60)::integer,
        round(extract(epoch from (game.start_time - game.registration_opens_at)) / 60)::integer,
        round(extract(epoch from (game.start_time - game.registration_closes_at)) / 60)::integer,
        game.capacity, game.kit_color, game.notes, squads, auth.uid())
    returning p.id into saved;
  exception when unique_violation then
    raise exception 'preset_exists' using errcode = 'P0001';
  end;
  return public.session_preset_json(saved);
end $$;

-- =====================================================================
-- 19. A SESSION'S OPPONENT AND ADDRESS  (admins' feedback of 2026-12-08 — additive after 0011)
-- =====================================================================

-- A session's page lists what there is to know, one thing on a line. Two of
-- the things asked for had no place: who a game is against, and the address
-- to drive to when the session is not at a saved venue.
--
-- games.opponent has been there since 0001, as free text, and no function
-- wrote it. It is now part of a session's details. address is new: free
-- text for this one session, shown in the place of the saved venue's
-- address. Both are optional, one line, trimmed. An organiser sets them
-- with the rest of the session's form; everyone who can read a session
-- reads them. A preset remembers the address, and not the opponent.
alter table public.games add column address text check (char_length(address) between 1 and 200);
alter table public.session_presets add column address text check (char_length(address) between 1 and 200);

-- The details of the form may carry "opponent" and "address": text or null.
-- The body is the released one of 0006 with the two keys allowed, trimmed and
-- held to one line of at most 100 and 200 characters.
create or replace function public.validate_pickup_game_details(p_details jsonb) returns public.games
language plpgsql security definer set search_path = '' as $$
declare
  result public.games; key text; value text; parsed_time timestamptz;
  required_keys text[] := array['team_id','venue_id','title','field_label','timezone',
    'gather_time','start_time','end_time','capacity','registration_opens_at',
    'registration_closes_at','kit_color','notes'];
begin
  if jsonb_typeof(p_details) is distinct from 'object'
     or not (p_details ?& required_keys) then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  for key in select jsonb_object_keys(p_details) loop
    if not (key = any(required_keys || array['fee_override','game_type','teams','opponent','address'])) then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
    if key not in ('capacity','fee_override','teams')
       and jsonb_typeof(p_details -> key) not in ('string','null') then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
  end loop;
  if jsonb_typeof(p_details -> 'title') <> 'string'
     or jsonb_typeof(p_details -> 'timezone') <> 'string'
     or jsonb_typeof(p_details -> 'start_time') <> 'string' then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  -- New in 0006: optional teams, checked by their own parser.
  perform 1 from public.session_team_details(p_details -> 'teams');
  -- New in 0006: an optional session type. Absent means pickup, as before.
  if p_details ? 'game_type'
     and (p_details ->> 'game_type') is distinct from 'pickup'
     and (p_details ->> 'game_type') is distinct from 'training'
     and (p_details ->> 'game_type') is distinct from 'friendly' then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  foreach key in array array['team_id','venue_id'] loop
    value := p_details ->> key;
    if value is not null and value !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
  end loop;
  foreach key in array array['gather_time','start_time','end_time','registration_opens_at','registration_closes_at'] loop
    value := p_details ->> key;
    if value is not null then
      if value !~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](\.[0-9]{1,6})?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$' then
        raise exception 'pickup_invalid' using errcode = '22023';
      end if;
      begin
        parsed_time := value::timestamptz;
      exception when invalid_datetime_format or datetime_field_overflow or invalid_time_zone_displacement_value then
        raise exception 'pickup_invalid' using errcode = '22023';
      end;
      if not isfinite(parsed_time)
         or extract(year from parsed_time at time zone 'UTC') not between 1 and 9999 then
        raise exception 'pickup_invalid' using errcode = '22023';
      end if;
    end if;
  end loop;
  if p_details -> 'capacity' <> 'null'::jsonb then
    if jsonb_typeof(p_details -> 'capacity') <> 'number'
       or (p_details ->> 'capacity') !~ '^[0-9]{1,5}$' then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
    if (p_details ->> 'capacity')::numeric not between 1 and 10000 then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
  end if;
  if p_details ? 'fee_override' and p_details -> 'fee_override' <> 'null'::jsonb then
    if jsonb_typeof(p_details -> 'fee_override') <> 'number'
       or (p_details ->> 'fee_override') !~ '^[0-9]{1,8}(\.[0-9]{1,2})?$' then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
    if (p_details ->> 'fee_override')::numeric > 99999999.99 then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
  end if;
  select * into result from jsonb_populate_record(null::public.games, p_details);
  result.game_type := coalesce(result.game_type, 'pickup');
  result.title := regexp_replace(result.title, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  result.field_label := nullif(regexp_replace(result.field_label, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
  result.kit_color := nullif(regexp_replace(result.kit_color, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
  result.notes := nullif(regexp_replace(result.notes, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
  -- New in 0012: who the game is against, and an address typed for this session.
  result.opponent := nullif(regexp_replace(result.opponent, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
  result.address := nullif(regexp_replace(result.address, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
  if result.title = '' or char_length(result.title) > 200 or result.title ~ '[[:cntrl:]]'
     or char_length(result.field_label) > 200 or result.field_label ~ '[[:cntrl:]]'
     or char_length(result.kit_color) > 100 or result.kit_color ~ '[[:cntrl:]]'
     or char_length(result.notes) > 4000 or translate(result.notes, E'\t\n\r', '') ~ '[[:cntrl:]]'
     or char_length(result.timezone) > 100
     or char_length(result.opponent) > 100 or result.opponent ~ '[[:cntrl:]]'
     or char_length(result.address) > 200 or result.address ~ '[[:cntrl:]]' then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  if result.venue_id is not null then
    select v.timezone into value from public.venues v where v.id = result.venue_id for share;
    if not found then raise exception 'pickup_invalid' using errcode = '22023'; end if;
    result.timezone := value;
  end if;
  if char_length(result.timezone) > 100
     or not exists (select 1 from pg_catalog.pg_timezone_names z where z.name = result.timezone) then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  result.game_date := (result.start_time at time zone result.timezone)::date;
  if extract(year from result.game_date) not between 1 and 9999
     or result.gather_time > result.start_time or result.end_time <= result.start_time
     or result.registration_opens_at > result.start_time
     or result.registration_closes_at > result.start_time
     or result.registration_opens_at > result.registration_closes_at then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  return result;
end $$;

-- Saving a session writes the two. The body is the one of 0011 with them in
-- the insert and the update. An update that does not send a key keeps what
-- the session has.
create or replace function public.save_pickup_game(p_game_id uuid, p_expected_updated_at timestamptz, p_details jsonb)
returns table(id uuid, team_id uuid, venue_id uuid, title text, field_label text, timezone text,
  gather_time timestamptz, start_time timestamptz, end_time timestamptz, game_date date,
  capacity integer, registration_opens_at timestamptz, registration_closes_at timestamptz,
  kit_color text, notes text, fee_override numeric, status text, cancellation_reason text,
  updated_at timestamptz, created_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare previous public.games; details public.games; saved_id uuid; affected integer;
  team_total integer; final_capacity integer;
begin
  if auth.uid() is null or not (public.is_admin() or exists (
      select 1 from public.teams t where public.can_manage_pickup_team(t.id))) then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  if (p_game_id is null) <> (p_expected_updated_at is null)
     or (p_expected_updated_at is not null and (not isfinite(p_expected_updated_at)
       or extract(year from p_expected_updated_at at time zone 'UTC') not between 1 and 9999)) then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  if public.is_admin() is not true and p_details ? 'fee_override' then
    raise exception 'pickup_fee_forbidden' using errcode = '42501';
  end if;
  perform public.lock_billing();
  if not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  if p_game_id is not null then
    select g.* into previous from public.games g where g.id = p_game_id for update;
    if not found or previous.game_type not in ('pickup','training','friendly') then
      raise exception 'pickup_conflict' using errcode = 'P0001';
    end if;
    if public.can_manage_pickup_team(previous.team_id) is not true then
      raise exception 'pickup_forbidden' using errcode = '42501';
    end if;
    if previous.updated_at is distinct from p_expected_updated_at
       or previous.status not in ('draft','published','reg_closed')
       or previous.attendance_locked_at is not null
       or exists (select 1 from public.charges c where c.game_id = p_game_id) then
      raise exception 'pickup_conflict' using errcode = 'P0001';
    end if;
  end if;
  details := public.validate_pickup_game_details(p_details);
  if public.can_manage_pickup_team(details.team_id) is not true then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  if details.team_id is not null then
    perform 1 from public.teams t join public.clubs c on c.id = t.club_id
      where t.id = details.team_id and c.is_us for share of t,c;
    if not found then raise exception 'pickup_invalid' using errcode = '22023'; end if;
  end if;
  if p_game_id is null then
    insert into public.games as g(team_id,venue_id,game_type,title,field_label,timezone,gather_time,
      start_time,end_time,capacity,registration_opens_at,registration_closes_at,kit_color,notes,
      fee_override,status,created_by,opponent,address)
    values(details.team_id,details.venue_id,details.game_type,details.title,details.field_label,details.timezone,
      details.gather_time,details.start_time,details.end_time,details.capacity,details.registration_opens_at,
      details.registration_closes_at,details.kit_color,details.notes,details.fee_override,'draft',auth.uid(),
      details.opponent,details.address)
    returning g.id into saved_id;
  else
    -- The type is fixed at creation: an edit may repeat it but not change it.
    if p_details ? 'game_type' and details.game_type <> previous.game_type then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
    if details.capacity is not null and details.capacity < (select count(*) from public.game_registrations r
        where r.game_id = p_game_id and r.status = 'registered' and r.participation in ('player','keeper')) then
      raise exception 'pickup_capacity_conflict' using errcode = '22023';
    end if;
    update public.games g set team_id=details.team_id,venue_id=details.venue_id,title=details.title,
      field_label=details.field_label,timezone=details.timezone,gather_time=details.gather_time,
      start_time=details.start_time,end_time=details.end_time,capacity=details.capacity,
      registration_opens_at=details.registration_opens_at,registration_closes_at=details.registration_closes_at,
      kit_color=details.kit_color,notes=details.notes,
      fee_override=case when p_details ? 'fee_override' then details.fee_override else g.fee_override end,
      -- New in 0012. Left out, each keeps what it has: a page that does not know them cannot clear them.
      opponent=case when p_details ? 'opponent' then details.opponent else g.opponent end,
      address=case when p_details ? 'address' then details.address else g.address end
    where g.id = p_game_id and g.updated_at = p_expected_updated_at
    returning g.id into saved_id;
  end if;
  get diagnostics affected = row_count;
  if affected <> 1 or saved_id is null then raise exception 'pickup_conflict' using errcode = 'P0001'; end if;
  -- New in 0006: teams. The form sends every team it wants to keep; a team
  -- with signed-up players cannot be removed or made smaller than its players.
  if p_details ? 'teams' then
    if exists (select 1 from public.session_team_details(p_details -> 'teams') d
                where d.id is not null and not exists (select 1 from public.session_teams t
                  where t.id = d.id and t.game_id = saved_id))
       or (select count(d.id) <> count(distinct d.id) or count(*) <> count(distinct lower(d.name))
             from public.session_team_details(p_details -> 'teams') d) then
      raise exception 'pickup_invalid' using errcode = '22023';
    end if;
    if exists (select 1 from public.session_teams t
                where t.game_id = saved_id
                  and not exists (select 1 from public.session_team_details(p_details -> 'teams') d
                                   where d.id = t.id)
                  and exists (select 1 from public.game_registrations r
                               where r.session_team_id = t.id and r.status = 'registered'))
       or exists (select 1 from public.session_team_details(p_details -> 'teams') d
                   where d.id is not null and d.capacity < (select count(*)
                     from public.game_registrations r
                    where r.session_team_id = d.id and r.status = 'registered'
                      and r.participation in ('player','keeper'))) then
      raise exception 'pickup_capacity_conflict' using errcode = '22023';
    end if;
    delete from public.session_teams t where t.game_id = saved_id
       and not exists (select 1 from public.session_team_details(p_details -> 'teams') d
                        where d.id = t.id);
    update public.session_teams t set slot = d.slot, name = d.name, capacity = d.capacity
      from public.session_team_details(p_details -> 'teams') d where t.id = d.id;
    insert into public.session_teams(game_id, slot, name, capacity)
    select saved_id, d.slot, d.name, d.capacity
      from public.session_team_details(p_details -> 'teams') d where d.id is null;
    -- New in 0011: which of the teams are other clubs'. Every team now stands
    -- at the place in the list it was sent at, so its flag is read by place.
    -- A team sent without the flag keeps the one it has: a page that does not
    -- know the flag yet can save a session without clearing it.
    update public.session_teams t
       set outside = (listed.item ->> 'outside')::boolean
      from jsonb_array_elements(case when jsonb_typeof(p_details -> 'teams') = 'array'
                                     then p_details -> 'teams' else '[]'::jsonb end)
           with ordinality as listed(item, place)
     where t.game_id = saved_id and t.slot = listed.place and listed.item ? 'outside'
       and t.outside is distinct from (listed.item ->> 'outside')::boolean;
  end if;
  -- With teams, the session's limit is the sum of the team limits.
  select sum(t.capacity) into team_total from public.session_teams t where t.game_id = saved_id;
  if team_total is not null then
    if team_total < (select count(*) from public.game_registrations r
        where r.game_id = saved_id and r.status = 'registered' and r.participation in ('player','keeper')) then
      raise exception 'pickup_capacity_conflict' using errcode = '22023';
    end if;
    update public.games g set capacity = team_total
     where g.id = saved_id and g.capacity is distinct from team_total;
  end if;
  -- New in 0006: more room moves waiting players in, longest wait first. The
  -- released trigger does this only when somebody cancels.
  if p_game_id is not null and previous.status in ('published','reg_closed') then
    select g.capacity into final_capacity from public.games g where g.id = saved_id;
    if final_capacity is null then
      update public.game_registrations r set status = 'registered'
       where r.game_id = p_game_id and r.status = 'waitlisted'
         and r.participation in ('player','keeper');
    else
      while public.promote_from_waitlist(p_game_id) is not null loop
        null;
      end loop;
    end if;
    perform public.session_fill_teams(saved_id);
  end if;
  return query select g.id,g.team_id,g.venue_id,g.title,g.field_label,g.timezone,g.gather_time,
    g.start_time,g.end_time,g.game_date,g.capacity,g.registration_opens_at,g.registration_closes_at,
    g.kit_color,g.notes,g.fee_override,g.status,g.cancellation_reason,g.updated_at,g.created_at
    from public.games g where g.id = saved_id;
end $$;

-- What anyone may know about a session, with the two.
create or replace function public.session_summary(p_session uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', g.id, 'game_type', g.game_type, 'title', g.title,
    'venue', case when v.id is null then null else jsonb_build_object(
      'name', v.name, 'address', v.address, 'map_url', v.map_url) end,
    'field_label', g.field_label, 'timezone', g.timezone,
    'gather_time', g.gather_time, 'start_time', g.start_time, 'end_time', g.end_time,
    'game_date', g.game_date, 'capacity', g.capacity, 'waitlist_enabled', g.waitlist_enabled,
    'registration_opens_at', g.registration_opens_at,
    'registration_closes_at', g.registration_closes_at,
    'kit_color', g.kit_color,
    'notes', g.notes,
    'opponent', g.opponent, 'address', g.address,
    'status', g.status, 'cancellation_reason', g.cancellation_reason,
    'fee', public.resolve_game_fee(g.id),
    'teams', public.session_teams_json(g.id),
    'places_taken', (select count(*) from public.game_registrations r
       where r.game_id = g.id and r.status = 'registered' and r.participation in ('player','keeper')),
    'waiting', (select count(*) from public.game_registrations r
       where r.game_id = g.id and r.status = 'waitlisted' and r.participation in ('player','keeper')),
    'sign_up_open', g.status = 'published' and g.start_time > now()
       and (g.registration_opens_at is null or g.registration_opens_at <= now())
       and (g.registration_closes_at is null or g.registration_closes_at > now()),
    'started', g.start_time <= now())
  from public.games g left join public.venues v on v.id = g.venue_id
  where g.id = p_session
$$;

-- The organisers' list returns the two as well. A function cannot be given
-- more columns in place, so it is dropped and made again in this
-- transaction, with the body and the privileges it had.
drop function public.list_managed_sessions(integer);
create function public.list_managed_sessions(p_offset integer default 0)
returns table(id uuid, team_id uuid, venue_id uuid, title text, field_label text, timezone text,
  gather_time timestamptz, start_time timestamptz, end_time timestamptz, game_date date,
  capacity integer, registration_opens_at timestamptz, registration_closes_at timestamptz,
  kit_color text, notes text, fee_override numeric, status text, cancellation_reason text,
  updated_at timestamptz, created_at timestamptz, game_type text, teams jsonb,
  opponent text, address text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not (public.is_admin() or exists (
      select 1 from public.teams t where public.can_manage_pickup_team(t.id)))
     or not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  if p_offset is null or p_offset < 0 then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  return query select g.id,g.team_id,g.venue_id,g.title,g.field_label,g.timezone,g.gather_time,
    g.start_time,g.end_time,g.game_date,g.capacity,g.registration_opens_at,g.registration_closes_at,
    g.kit_color,g.notes,g.fee_override,g.status,g.cancellation_reason,g.updated_at,g.created_at,
    g.game_type, public.session_teams_json(g.id), g.opponent, g.address
    from public.games g
    where g.game_type in ('pickup','training','friendly') and public.can_manage_pickup_team(g.team_id)
    order by g.created_at desc,g.id desc limit 21 offset p_offset;
end $$;

revoke all on function public.list_managed_sessions(integer) from public, anon, authenticated;
grant execute on function public.list_managed_sessions(integer) to authenticated;

-- A preset as the app reads it, with the address.
create or replace function public.session_preset_json(p_preset uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', p.id, 'name', p.name, 'game_type', p.game_type,
    'team_id', p.team_id, 'venue_id', p.venue_id, 'title', p.title, 'field_label', p.field_label,
    'timezone', p.timezone, 'weekday', p.weekday, 'start_clock', substring(p.start_clock::text from 1 for 5),
    'gather_minutes', p.gather_minutes, 'duration_minutes', p.duration_minutes,
    'opens_minutes', p.opens_minutes, 'closes_minutes', p.closes_minutes,
    'capacity', p.capacity, 'kit_color', p.kit_color, 'notes', p.notes, 'teams', p.teams,
    'address', p.address,
    'updated_at', p.updated_at)
  from public.session_presets p where p.id = p_preset
$$;

-- A preset keeps the session's address. The body is the one of 0011 with it.
create or replace function public.save_session_preset(p_session uuid, p_name text, p_replace boolean default false)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare game public.games; label text := btrim(coalesce(p_name, '')); kick_off timestamp;
  squads jsonb; saved uuid;
begin
  if auth.uid() is null or public.is_admin() is not true then
    raise exception 'preset_forbidden' using errcode = '42501';
  end if;
  if p_session is null or p_replace is null or char_length(label) not between 1 and 60
     or label ~ '[[:cntrl:]]' then
    raise exception 'preset_invalid' using errcode = '22023';
  end if;
  select g.* into game from public.games g where g.id = p_session;
  if game.id is null or game.game_type not in ('pickup','training','friendly') then
    raise exception 'preset_invalid' using errcode = '22023';
  end if;
  if p_replace then
    delete from public.session_presets p where lower(p.name) = lower(label);
  end if;
  if (select count(*) from public.session_presets) >= 40 then
    raise exception 'preset_limit' using errcode = 'P0001';
  end if;
  kick_off := game.start_time at time zone game.timezone;
  select coalesce(jsonb_agg(jsonb_build_object('name', t.name, 'capacity', t.capacity, 'outside', t.outside)
           order by t.slot, t.created_at, t.id), '[]'::jsonb) into squads
    from public.session_teams t where t.game_id = game.id;
  begin
    insert into public.session_presets as p (name, game_type, team_id, venue_id, title, field_label,
        timezone, weekday, start_clock, gather_minutes, duration_minutes, opens_minutes, closes_minutes,
        capacity, kit_color, notes, teams, created_by, address)
    values (label, game.game_type, game.team_id, game.venue_id, game.title, game.field_label,
        game.timezone, extract(isodow from kick_off)::smallint, date_trunc('minute', kick_off)::time,
        round(extract(epoch from (game.start_time - game.gather_time)) / 60)::integer,
        round(extract(epoch from (game.end_time - game.start_time)) / 60)::integer,
        round(extract(epoch from (game.start_time - game.registration_opens_at)) / 60)::integer,
        round(extract(epoch from (game.start_time - game.registration_closes_at)) / 60)::integer,
        game.capacity, game.kit_color, game.notes, squads, auth.uid(), game.address)
    returning p.id into saved;
  exception when unique_violation then
    raise exception 'preset_exists' using errcode = 'P0001';
  end;
  return public.session_preset_json(saved);
end $$;

-- =====================================================================
-- 20. A NAME WITHOUT AN ACCOUNT IS FOR ANOTHER CLUB'S TEAM  (admins' rule of 2026-12-09 — additive after 0012)
-- =====================================================================

-- Whoever collects the money keeps the list. A game, a training and the
-- club's own teams of a pickup are the club's lists: signing up for them
-- needs an account. A team that another club brings (session_teams.outside,
-- 0011) is that club's list: a name is enough there.
--
-- The pages have followed the rule since 2026-12-10. This section makes the
-- database refuse what the pages no longer offer:
--   * a name without an account takes a place only in another club's team;
--   * the waitlist moves the earliest waiter who MAY take the place that
--     opened: an account any place, a name only another club's;
--   * a player who is given a team (moved in from the waitlist, or added
--     without one) gets one of the right kind: an account the club's own
--     teams first, a name another club's.
--
-- "A name" is a player with a row in session_guests: someone added from a
-- phone with sign_up_by_name. A guest an admin records has no such row and is
-- treated as an account is. Nobody who is on a list is taken off it: a name
-- that was on a club's list before this section stays there, and can still
-- take itself off. Admins add and move anyone as before; their functions are
-- not in this section.

-- The team a player of one kind may be given now: one with a free place; for
-- a name only another club's; for an account the club's own first; then the
-- team with the most room, the earliest on a tie. Null when there is none.
-- Volatile on purpose: it is asked again after each place is given.
create function public.session_team_for(p_session uuid, p_named boolean) returns uuid
language sql volatile security definer set search_path = '' as $$
  select t.id
    from public.session_teams t
   cross join lateral (select count(*) as taken from public.game_registrations r
                        where r.session_team_id = t.id and r.status = 'registered'
                          and r.participation in ('player','keeper')) held
   where t.game_id = p_session and held.taken < t.capacity
     and (t.outside or not p_named)
   order by (t.outside and not p_named), t.capacity - held.taken desc, t.slot, t.created_at, t.id
   limit 1
$$;
revoke all on function public.session_team_for(uuid, boolean) from public, anon, authenticated;

-- Give a team to every signed-up player who has none. The body is the
-- released one of 0006 with the choice of the team handed to the helper. For
-- a session whose teams are all the club's own and whose players all have
-- accounts the choice is the one it was.
create or replace function public.session_fill_teams(p_session uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare pending record; target uuid; filled integer := 0;
begin
  if not exists (select 1 from public.session_teams t where t.game_id = p_session) then
    return 0;
  end if;
  for pending in
    select r.id, exists (select 1 from public.session_guests sg where sg.player_id = r.player_id) as named
      from public.game_registrations r
     where r.game_id = p_session and r.status = 'registered'
       and r.participation in ('player','keeper') and r.session_team_id is null
     order by r.registered_at, r.id
  loop
    -- New in 0013: whose the team is counts. A name that already holds a place and finds no
    -- room in another club's team is placed as before, so that nobody on a list is left out.
    target := public.session_team_for(p_session, pending.named);
    if target is null and pending.named then
      target := public.session_team_for(p_session, false);
    end if;
    exit when target is null;
    update public.game_registrations r set session_team_id = target where r.id = pending.id;
    filled := filled + 1;
  end loop;
  return filled;
end $$;

-- Move the earliest waiter in. The body is the released one of 0001 with the
-- part for a session that has teams. A game without teams, and every league
-- fixture, is promoted by the released lines, which are unchanged.
create or replace function public.promote_from_waitlist(p_game uuid)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare cap int; taken int; promoted uuid; game_status text; queue_enabled boolean;
  own_team uuid; name_team uuid; is_named boolean;
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'registration_requires_read_committed' using errcode = '0A000';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_game::text, 0));

  select capacity, status, waitlist_enabled into cap, game_status, queue_enabled
    from public.games where id = p_game;
  if not found or cap is null or not queue_enabled
     or game_status not in ('published','reg_closed') then
    return null;
  end if;

  select count(*) into taken
    from public.game_registrations
   where game_id = p_game and status = 'registered'
     and participation in ('player','keeper');

  if taken >= cap then
    return null;
  end if;

  -- New in 0013. In a session with teams a free place is a place in a team, and whose the team
  -- is decides who may take it: the earliest waiter who may is moved in, and is given the
  -- team in the same step. Anyone signed up who has no team yet is placed first.
  if exists (select 1 from public.session_teams t where t.game_id = p_game) then
    perform public.session_fill_teams(p_game);
    own_team := public.session_team_for(p_game, false);
    name_team := public.session_team_for(p_game, true);
    select r.id, exists (select 1 from public.session_guests sg where sg.player_id = r.player_id)
      into promoted, is_named
      from public.game_registrations r
     where r.game_id = p_game and r.status = 'waitlisted'
       and r.participation in ('player','keeper')
       and case when exists (select 1 from public.session_guests sg where sg.player_id = r.player_id)
                then name_team is not null else own_team is not null end
     order by r.registered_at, r.id
     limit 1 for update of r skip locked;
    if promoted is not null then
      update public.game_registrations
         set status = 'registered',
             session_team_id = case when is_named then name_team else own_team end
       where id = promoted and game_id = p_game and status = 'waitlisted'
         and participation in ('player','keeper')
      returning id into promoted;
    end if;
    return promoted;
  end if;

  select id into promoted from public.game_registrations
   where game_id = p_game and status = 'waitlisted'
     and participation in ('player','keeper')
   order by registered_at, id
   limit 1 for update skip locked;

  if promoted is not null then
    update public.game_registrations set status = 'registered'
     where id = promoted and game_id = p_game and status = 'waitlisted'
       and participation in ('player','keeper')
    returning id into promoted;
  end if;

  return promoted;   -- caller (or a notification trigger) tells the player
end $$;

-- Add a name to the list without an account. The body is the released one of
-- 0006 up to the seat: where the name may sit is new.
create or replace function public.sign_up_by_name(p_session uuid, p_device text, p_player uuid, p_name text,
  p_team uuid default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare phone_hash text := public.session_device_hash(p_device); cleaned text; known text; seat uuid;
  existing public.game_registrations; team_outside boolean; seat_team uuid; session_capacity integer;
  taken integer;
begin
  if p_session is null or p_player is null or phone_hash is null then
    raise exception 'session_invalid' using errcode = '22023';
  end if;
  perform public.lock_billing();
  if auth.uid() is not null
     and not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_session::text, 0));
  perform public.session_game(p_session);
  select sg.device_hash into known from public.session_guests sg where sg.player_id = p_player;
  if found then
    if known <> phone_hash then
      raise exception 'session_forbidden' using errcode = '42501';
    end if;
  else
    if exists (select 1 from public.players pl where pl.id = p_player) then
      raise exception 'session_forbidden' using errcode = '42501';
    end if;
    cleaned := regexp_replace(regexp_replace(coalesce(p_name, ''), '[[:space:]]+', ' ', 'g'),
      '^ | $', '', 'g');
    if cleaned = '' or char_length(cleaned) > 40 or cleaned ~ '[[:cntrl:]]' then
      raise exception 'session_invalid' using errcode = '22023';
    end if;
    if public.session_sign_up_open(p_session) is not true then
      raise exception 'session_closed' using errcode = 'P0001';
    end if;
    -- Brakes against a flood of made-up names: ten per phone, 300 in ten minutes
    -- overall (a popular session fills within minutes of its announcement) and
    -- 200 on one session.
    if (select count(*) from public.session_guests sg where sg.device_hash = phone_hash) >= 10
       or (select count(*) from public.session_guests sg
            where sg.created_at > now() - interval '10 minutes') >= 300
       or (select count(*) from public.game_registrations r
             join public.session_guests sg on sg.player_id = r.player_id
            where r.game_id = p_session and r.status in ('registered','waitlisted')) >= 200 then
      raise exception 'session_busy' using errcode = 'P0001';
    end if;
    insert into public.players(id, display_name) values (p_player, cleaned);
    insert into public.session_guests(player_id, device_hash) values (p_player, phone_hash);
  end if;
  -- New in 0013: a name without an account takes a place only in another club's team.
  if p_team is not null then
    select t.outside into team_outside from public.session_teams t
     where t.id = p_team and t.game_id = p_session;
    if not found then
      raise exception 'session_invalid' using errcode = '22023';
    end if;
  end if;
  select r.* into existing from public.game_registrations r
   where r.game_id = p_session and r.player_id = p_player;
  if existing.id is not null and existing.status in ('registered','waitlisted') then
    -- Already on the list. Asking for nothing new answers with the same sign-up, so a lost
    -- answer can be asked again, and a name that was on a list before this rule stays on it.
    if p_team is null or p_team is not distinct from existing.session_team_id then
      return public.session_sign_up_result(existing.id);
    end if;
    if team_outside is not true then
      raise exception 'session_account_required' using errcode = '42501';
    end if;
  else
    if not exists (select 1 from public.session_teams t where t.game_id = p_session and t.outside)
       or (p_team is not null and team_outside is not true) then
      raise exception 'session_account_required' using errcode = '42501';
    end if;
    seat_team := p_team;
    if seat_team is null then
      -- No team named: the other clubs' team with the most room. With the session full, the
      -- name waits, and is moved in when a place in such a team opens.
      if public.session_sign_up_open(p_session) is not true then
        raise exception 'session_closed' using errcode = 'P0001';
      end if;
      while public.promote_from_waitlist(p_session) is not null loop
        null;
      end loop;
      perform public.session_fill_teams(p_session);
      select g.capacity into session_capacity from public.games g where g.id = p_session;
      select count(*) into taken from public.game_registrations r
       where r.game_id = p_session and r.status = 'registered'
         and r.participation in ('player','keeper') and r.player_id <> p_player;
      if session_capacity is null or taken < session_capacity then
        seat_team := public.session_team_for(p_session, true);
        if seat_team is null then
          raise exception 'session_team_full' using errcode = 'P0001';
        end if;
      end if;
    end if;
  end if;
  -- Two statements: the answer is read after the seat is written, not from the same snapshot.
  seat := public.session_seat(p_session, p_player, case when existing.id is not null
      and existing.status in ('registered','waitlisted') then p_team else seat_team end);
  return public.session_sign_up_result(seat);
end $$;

-- =====================================================================
-- 21. THE ATTENDANCE REPORT COUNTS OTHER CLUBS' TEAMS APART  (admins' rule of 2026-12-09 — additive after 0013)
-- =====================================================================

-- Whoever collects the money keeps the list. A player in a team that another
-- club brings (session_teams.outside, 0011) is on that club's list: the
-- session is counted as played, and the club asks nothing for it.
--
-- The report, which is what the season's amounts are worked out from, now
-- says so:
--   * per player, "pickup", "training" and "games" count the sessions played
--     on the club's own lists, and "outside" counts the sessions played in
--     another club's team. A session is in exactly one of the four;
--   * per session, "played" is everyone who played, as before, and "outside"
--     says how many of them were in another club's team.
-- A page that does not know "outside" still reads a report it accepts, and
-- works out an amount due that leaves those sessions out.
--
-- The body is the released one of 0006 with those counts. Who may read the
-- report (admins), its dates and its limits are unchanged. The per-session
-- charges of 0006 are not touched.
create or replace function public.attendance_report(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare sessions_json jsonb; players_json jsonb;
begin
  if auth.uid() is null or public.is_admin() is not true then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or not isfinite(p_from) or not isfinite(p_to)
     or p_to < p_from or p_to - p_from > 366 then
    raise exception 'session_invalid' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'title', g.title,
      'game_type', g.game_type, 'game_date', g.game_date, 'status', g.status,
      'started', g.start_time <= now(),
      'signed_up', s.signed_up, 'played', s.played, 'present', s.present, 'absent', s.absent,
      'excused', s.excused, 'unmarked', s.unmarked, 'late_cancels', s.late_cancels,
      'outside', s.outside)
      order by g.start_time, g.id), '[]'::jsonb) into sessions_json
    from public.games g
    cross join lateral (
      select count(*) filter (where r.status = 'registered') as signed_up,
             count(*) filter (where r.status = 'registered' and (r.attendance = 'present'
               or (r.attendance = 'unknown' and g.start_time <= now()))) as played,
             count(*) filter (where r.status = 'registered' and r.attendance = 'present') as present,
             count(*) filter (where r.status = 'registered' and r.attendance = 'absent') as absent,
             count(*) filter (where r.status = 'registered' and r.attendance = 'excused') as excused,
             count(*) filter (where r.status = 'registered' and r.attendance = 'unknown') as unmarked,
             count(*) filter (where r.status = 'cancelled' and r.late_cancel) as late_cancels,
             -- New in 0014: of those who played, how many were in another club's team.
             count(*) filter (where r.status = 'registered' and (r.attendance = 'present'
               or (r.attendance = 'unknown' and g.start_time <= now()))
               and coalesce(st.outside, false)) as outside
        from public.game_registrations r
        left join public.session_teams st on st.id = r.session_team_id
       where r.game_id = g.id and r.participation in ('player','keeper')) s
   where g.game_type in ('pickup','training','friendly')
     and g.status in ('published','reg_closed','completed','locked')
     and g.game_date between p_from and p_to;
  select coalesce(jsonb_agg(jsonb_build_object('player_id', t.player_id,
      'display_name', t.display_name, 'has_account', t.has_account,
      'pickup', t.pickup, 'training', t.training, 'games', t.games,
      'absent', t.absent, 'excused', t.excused, 'late_cancels', t.late_cancels,
      'outside', t.outside)
      order by t.display_name, t.player_id), '[]'::jsonb) into players_json
    from (
      select r.player_id, pl.display_name, pl.payer_account_id is not null as has_account,
        count(*) filter (where r.status = 'registered' and (r.attendance = 'present'
                           or (r.attendance = 'unknown' and g.start_time <= now()))
                           and g.game_type = 'pickup' and not coalesce(st.outside, false)) as pickup,
        count(*) filter (where r.status = 'registered' and (r.attendance = 'present'
                           or (r.attendance = 'unknown' and g.start_time <= now()))
                           and g.game_type = 'training' and not coalesce(st.outside, false)) as training,
        count(*) filter (where r.status = 'registered' and (r.attendance = 'present'
                           or (r.attendance = 'unknown' and g.start_time <= now()))
                           and g.game_type = 'friendly' and not coalesce(st.outside, false)) as games,
        -- New in 0014: played in another club's team, of any type. Counted here, and in none of the three above.
        count(*) filter (where r.status = 'registered' and (r.attendance = 'present'
                           or (r.attendance = 'unknown' and g.start_time <= now()))
                           and coalesce(st.outside, false)) as outside,
        count(*) filter (where r.status = 'registered' and r.attendance = 'absent') as absent,
        count(*) filter (where r.status = 'registered' and r.attendance = 'excused') as excused,
        count(*) filter (where r.status = 'cancelled' and r.late_cancel) as late_cancels
        from public.game_registrations r
        join public.games g on g.id = r.game_id
        join public.players pl on pl.id = r.player_id
        left join public.session_teams st on st.id = r.session_team_id
       where g.game_type in ('pickup','training','friendly')
         and g.status in ('published','reg_closed','completed','locked')
         and g.game_date between p_from and p_to
         and r.participation in ('player','keeper')
       group by r.player_id, pl.display_name, pl.payer_account_id) t
   where t.pickup + t.training + t.games + t.outside + t.absent + t.excused + t.late_cancels > 0;
  if jsonb_array_length(sessions_json) > 2000 or jsonb_array_length(players_json) > 5000 then
    raise exception 'session_invalid' using errcode = '22023';
  end if;
  return jsonb_build_object('from', p_from, 'to', p_to,
    'sessions', sessions_json, 'players', players_json);
end $$;

-- =====================================================================
-- 22. A LEAGUE PLAYER IS A TEMPLATE ANY ACCOUNT MAY USE  (the owner's rule of 2026-12-09 — additive after 0014)
-- =====================================================================

-- The league's record of a player fills in a new identity's name and photo,
-- and nothing more: once saved, the identity is the person's own (the pages
-- have worked that way since 2026-12-09). 0007 still held the older rule,
-- that a league player belongs to at most one identity, first come first
-- served. A member whose record somebody else had picked, by mistake or not,
-- could then not use their own.
--
-- This section takes the rule away:
--   * the unique index on players.league_ref is dropped. The column, its
--     format check and the guard on a client's own writes stay;
--   * link_league_player no longer refuses a league player another identity
--     was made from;
--   * league_links answers that no league player is taken.
-- unlink_league_player is unchanged. Nobody's link is touched.
drop index public.players_league_ref;

-- Take the league's photo of a player for the caller's own identity. The body
-- is the released one of 0007 without the refusal of a player somebody else
-- picked.
create or replace function public.link_league_player(p_ref text, p_extension text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare mine public.players; photo text;
begin
  if auth.uid() is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;
  if p_ref is null or p_ref !~ '^nccsf:[1-9][0-9]{0,8}$'
     or (p_extension is not null and p_extension not in ('jpg','jpeg','png')) then
    raise exception 'league_player_invalid' using errcode = '22023';
  end if;
  perform public.lock_billing();
  select pl.* into mine from public.players pl where pl.account_id = auth.uid() for update;
  if mine.id is null then
    raise exception 'identity_required' using errcode = 'P0001';
  end if;
  photo := public.league_photo_url(p_ref, p_extension);
  update public.players pl set league_ref = p_ref, photo_url = photo where pl.id = mine.id;
  return jsonb_build_object('player_id', mine.id, 'league_ref', p_ref, 'photo_url', photo);
end $$;

-- For pages that still ask which league players are taken: none. The caller's
-- own link, and for an admin who holds each, are as they were.
create or replace function public.league_links() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception 'authentication_required' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'mine', (select jsonb_build_object('player_id', pl.id, 'league_ref', pl.league_ref,
                      'photo_url', public.list_photo_url(pl.photo_url))
               from public.players pl where pl.account_id = auth.uid()),
    -- New in 0015: no league player is taken. The key stays, empty, for pages that read it.
    'taken', '[]'::jsonb,
    'links', case when public.is_admin() then
      (select coalesce(jsonb_agg(jsonb_build_object('player_id', pl.id,
                'display_name', pl.display_name, 'league_ref', pl.league_ref)
                order by pl.display_name, pl.id), '[]'::jsonb)
         from public.players pl where pl.league_ref is not null) end);
end $$;

-- =====================================================================
-- 23. A CANCELLED SESSION CAN BE DELETED  (the owner's ask of 2026-12-10 — additive after 0015)
-- =====================================================================

-- A cancelled session stayed on Manage sessions for ever: nothing could take
-- it away, so the sessions made to try the app out would have stood there
-- beside the real ones. This section adds the one way a session is deleted.
--
--   * Only a cancelled session, of the three types served here. To delete a
--     draft or a published session, cancel it first.
--   * By whoever may cancel it: an admin, or the organiser of its team.
--   * Only as the caller last saw it (its updated_at), like every other
--     change to a session.
--   * Never one that has a charge, or whose attendance was locked. The
--     released guards also refuse one inside a closed billing period.
--
-- With the session go its sign-ups and its teams (and, by the released
-- cascade, a role that was granted for that one session). No player, no
-- account and no name is deleted: someone who was on its list is no longer
-- on it, and that is all. What was deleted, and by whom, is written to the
-- audit log.
--
-- The sign-ups and the teams are deleted here, in that order, before the
-- session itself, so that nothing depends on the order in which the
-- database would cascade. A sign-up that leaves a cancelled session moves no
-- waitlist (promote_from_waitlist does nothing for one).
-- Errors: pickup_forbidden 42501, pickup_invalid 22023, pickup_conflict P0001.
create function public.delete_cancelled_session(p_game_id uuid, p_expected_updated_at timestamptz)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare previous public.games; affected integer;
begin
  if auth.uid() is null or not (public.is_admin() or exists (
      select 1 from public.teams t where public.can_manage_pickup_team(t.id))) then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  if p_game_id is null or p_expected_updated_at is null or not isfinite(p_expected_updated_at)
     or extract(year from p_expected_updated_at at time zone 'UTC') not between 1 and 9999 then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  perform public.lock_billing();
  if not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  select g.* into previous from public.games g where g.id = p_game_id for update;
  if not found or previous.game_type not in ('pickup','training','friendly') then
    raise exception 'pickup_conflict' using errcode = 'P0001';
  end if;
  if public.can_manage_pickup_team(previous.team_id) is not true then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  if previous.status <> 'cancelled'
     or previous.updated_at is distinct from p_expected_updated_at
     or previous.attendance_locked_at is not null
     or exists (select 1 from public.charges c where c.game_id = p_game_id) then
    raise exception 'pickup_conflict' using errcode = 'P0001';
  end if;
  insert into public.audit_log (actor_id, action, table_name, row_id, before, after)
  values (auth.uid(), 'delete', 'games', previous.id::text, to_jsonb(previous), null);
  delete from public.game_registrations r where r.game_id = p_game_id;
  delete from public.session_teams t where t.game_id = p_game_id;
  delete from public.games g
   where g.id = p_game_id and g.status = 'cancelled' and g.updated_at = p_expected_updated_at;
  get diagnostics affected = row_count;
  if affected <> 1 then raise exception 'pickup_conflict' using errcode = 'P0001'; end if;
  return p_game_id;
end $$;

revoke all on function public.delete_cancelled_session(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.delete_cancelled_session(uuid, timestamptz) to authenticated;

-- =====================================================================
-- 24. A DELETED SESSION IS ARCHIVED, NOT REMOVED  (the owner's word of 2026-12-10 — additive after 0016)
-- =====================================================================

-- The owner, hours after 0016: a deleted session should only stop being
-- shown to people. It is basically never needed again, but it is kept, as
-- archived. 0016 removed the session and its sign-up list for good.
--
-- From here on, "deleting" a cancelled session sets games.archived_at, and
-- nothing is removed:
--   * the session keeps its state (cancelled), its sign-ups and its teams;
--   * nothing shows an archived session to anyone: the list of sessions, a
--     session's page and everything done on it, both lists of sessions to
--     manage, and the table's own public read;
--   * the money rules are untouched: to them it is the cancelled session it
--     was. A cancelled session is in no attendance report and has no charge.
-- Who may do it, and when, is as in 0016: whoever may cancel the session,
-- only a cancelled one, only as last seen, never one with a charge. Doing it
-- twice is refused. The audit log says who archived it.
--
-- There is no screen that brings an archived session back. The table's owner
-- can, by setting archived_at back to null.
alter table public.games add column archived_at timestamptz;

-- The table's public read (0003) let anyone read any session that is not a
-- draft. An archived one is no longer among them. Admins and the session's
-- organisers still read it through the released staff policies.
alter policy games_public_read on public.games
  using (status <> 'draft' and archived_at is null);

-- A session by its id, for everything that is done on a session's page: an
-- archived one is not found, like a draft. The body is the released one of
-- 0006 with that condition.
create or replace function public.session_game(p_session uuid) returns public.games
language plpgsql stable security definer set search_path = '' as $$
declare game public.games;
begin
  select g.* into game from public.games g where g.id = p_session;
  if not found or game.game_type not in ('pickup','training','friendly') or game.status = 'draft'
     or game.archived_at is not null then
    raise exception 'session_not_found' using errcode = 'P0001';
  end if;
  return game;
end $$;

-- The old pickup-only list of games to manage (0005), without archived ones.
create or replace function public.list_pickup_games(p_offset integer default 0)
returns table(id uuid, team_id uuid, venue_id uuid, title text, field_label text, timezone text,
  gather_time timestamptz, start_time timestamptz, end_time timestamptz, game_date date,
  capacity integer, registration_opens_at timestamptz, registration_closes_at timestamptz,
  kit_color text, notes text, fee_override numeric, status text, cancellation_reason text,
  updated_at timestamptz, created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not (public.is_admin() or exists (
      select 1 from public.teams t where public.can_manage_pickup_team(t.id)))
     or not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  if p_offset is null or p_offset < 0 then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  return query select g.id,g.team_id,g.venue_id,g.title,g.field_label,g.timezone,g.gather_time,
    g.start_time,g.end_time,g.game_date,g.capacity,g.registration_opens_at,g.registration_closes_at,
    g.kit_color,g.notes,g.fee_override,g.status,g.cancellation_reason,g.updated_at,g.created_at
    from public.games g where g.game_type = 'pickup' and g.archived_at is null
      and public.can_manage_pickup_team(g.team_id)
    order by g.created_at desc,g.id desc limit 21 offset p_offset;
end $$;

-- The list of sessions (0006), without archived ones. It listed a cancelled
-- session to the people on its list until its kick-off; an archived one has
-- kept its list, and is not shown.
create or replace function public.list_sessions(p_offset integer default 0, p_device text default null)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare ids uuid[]; sessions_json jsonb; phone_hash text := public.session_device_hash(p_device);
begin
  if p_offset is null or p_offset < 0 or p_offset > 100000
     or (p_device is not null and phone_hash is null) then
    raise exception 'session_invalid' using errcode = '22023';
  end if;
  select coalesce(array_agg(page.id order by page.start_time, page.id), '{}'::uuid[]) into ids
    from (select g.id, g.start_time from public.games g
           where g.game_type in ('pickup','training','friendly')
             and g.start_time > now()
             and g.archived_at is null
             and (g.status in ('published','reg_closed')
                  or (g.status = 'cancelled' and exists (
                        select 1 from public.game_registrations r
                         where r.game_id = g.id and r.status in ('registered','waitlisted'))))
           order by g.start_time, g.id limit 21 offset p_offset) page;
  select coalesce(jsonb_agg(public.session_summary(listed.id)
      || jsonb_build_object('my_sign_ups', public.session_my_sign_ups(listed.id, phone_hash))
      order by listed.ord), '[]'::jsonb) into sessions_json
    from unnest(ids[1:20]) with ordinality as listed(id, ord);
  return jsonb_build_object('sessions', sessions_json,
    'has_more', coalesce(array_length(ids, 1), 0) > 20,
    'players', public.session_my_players(phone_hash), 'signed_in', auth.uid() is not null);
end $$;

-- The list of sessions to manage (0012), without archived ones.
create or replace function public.list_managed_sessions(p_offset integer default 0)
returns table(id uuid, team_id uuid, venue_id uuid, title text, field_label text, timezone text,
  gather_time timestamptz, start_time timestamptz, end_time timestamptz, game_date date,
  capacity integer, registration_opens_at timestamptz, registration_closes_at timestamptz,
  kit_color text, notes text, fee_override numeric, status text, cancellation_reason text,
  updated_at timestamptz, created_at timestamptz, game_type text, teams jsonb,
  opponent text, address text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not (public.is_admin() or exists (
      select 1 from public.teams t where public.can_manage_pickup_team(t.id)))
     or not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  if p_offset is null or p_offset < 0 then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  return query select g.id,g.team_id,g.venue_id,g.title,g.field_label,g.timezone,g.gather_time,
    g.start_time,g.end_time,g.game_date,g.capacity,g.registration_opens_at,g.registration_closes_at,
    g.kit_color,g.notes,g.fee_override,g.status,g.cancellation_reason,g.updated_at,g.created_at,
    g.game_type, public.session_teams_json(g.id), g.opponent, g.address
    from public.games g
    where g.game_type in ('pickup','training','friendly') and g.archived_at is null
      and public.can_manage_pickup_team(g.team_id)
    order by g.created_at desc,g.id desc limit 21 offset p_offset;
end $$;

-- "Delete" archives. The checks are the released ones of 0016, and one more:
-- a session that is archived already is refused.
create or replace function public.delete_cancelled_session(p_game_id uuid, p_expected_updated_at timestamptz)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare previous public.games; archived public.games;
begin
  if auth.uid() is null or not (public.is_admin() or exists (
      select 1 from public.teams t where public.can_manage_pickup_team(t.id))) then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  if p_game_id is null or p_expected_updated_at is null or not isfinite(p_expected_updated_at)
     or extract(year from p_expected_updated_at at time zone 'UTC') not between 1 and 9999 then
    raise exception 'pickup_invalid' using errcode = '22023';
  end if;
  perform public.lock_billing();
  if not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  select g.* into previous from public.games g where g.id = p_game_id for update;
  if not found or previous.game_type not in ('pickup','training','friendly') then
    raise exception 'pickup_conflict' using errcode = 'P0001';
  end if;
  if public.can_manage_pickup_team(previous.team_id) is not true then
    raise exception 'pickup_forbidden' using errcode = '42501';
  end if;
  if previous.status <> 'cancelled'
     or previous.archived_at is not null
     or previous.updated_at is distinct from p_expected_updated_at
     or previous.attendance_locked_at is not null
     or exists (select 1 from public.charges c where c.game_id = p_game_id) then
    raise exception 'pickup_conflict' using errcode = 'P0001';
  end if;
  update public.games g set archived_at = statement_timestamp()
   where g.id = p_game_id and g.status = 'cancelled' and g.archived_at is null
     and g.updated_at = p_expected_updated_at
  returning g.* into archived;
  if archived.id is null then raise exception 'pickup_conflict' using errcode = 'P0001'; end if;
  insert into public.audit_log (actor_id, action, table_name, row_id, before, after)
  values (auth.uid(), 'update', 'games', previous.id::text, to_jsonb(previous), to_jsonb(archived));
  return p_game_id;
end $$;

-- =====================================================================
-- 25. PHOTOGRAPHERS  (the owner's ask of 2026-12-10 — additive after 0017)
-- =====================================================================

-- The owner: some people should be able to put photos into the galleries
-- themselves. Until now the owner was sent a shared folder and had each
-- album added by a pull request. Who may upload is a new club-wide role,
-- "photographer": a member asks for it and an admin approves, or an admin
-- gives it to an account directly.
--
-- This migration adds the role and the asking. A photographer can do
-- nothing more than before yet: albums and uploading come in later
-- migrations, and they ask public.is_photographer().
--
-- The role lives where the other club-wide roles live, in profiles.roles,
-- so the token carries it as it carries "admin" (0001 mirrors that column
-- into the token, and logs every change of it). role_grants cannot hold it:
-- every grant there is for one competition, team or session.
alter table public.profiles drop constraint profiles_roles_check;
alter table public.profiles add constraint profiles_roles_check
  check (roles <@ array['player','coach','referee','treasurer','admin','developer','photographer']);

-- One row for each account that asked, or that an admin gave the role to:
-- waiting ('pending'), given ('approved') or turned down ('declined').
-- No API role reads or writes the table; the functions below do.
create table public.photographer_requests (
  account_id   uuid primary key references public.profiles(id) on delete cascade,
  note         text check (char_length(note) between 1 and 300),
  status       text not null default 'pending' check (status in ('pending','approved','declined')),
  requested_at timestamptz not null default now(),
  decided_at   timestamptz,
  decided_by   uuid references public.profiles(id) on delete set null,
  constraint photographer_request_decided check ((status = 'pending') = (decided_at is null))
);
alter table public.photographer_requests enable row level security;
revoke all on table public.photographer_requests from public, anon, authenticated;

-- Whether the caller may do what photographers do: a photographer, or an
-- admin. It reads the account's own row and not its token, so that an
-- approval and a removal count from the moment they are made.
create function public.is_photographer() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and exists (
    select 1 from public.profiles p
     where p.id = auth.uid() and p.roles && array['photographer','admin'])
$$;

-- An account as the admins' page shows it: the name of its own player
-- profile (the name on the sign-up lists) with that player's Chinese name,
-- the account's own name, and its email.
create function public.photographer_person(p_account uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('account_id', p.id, 'email', p.email::text, 'display_name', p.display_name,
      'player', coalesce(pl.display_name, ''), 'chinese_name', coalesce(pl.chinese_name, ''))
    from public.profiles p left join public.players pl on pl.account_id = p.id
   where p.id = p_account
$$;

-- Where the caller stands: whether the account is a photographer, whether
-- it is an admin (who may do the same), and what became of its request:
-- 'none', 'pending' or 'declined'.
create function public.photographer_status() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare own public.profiles; asked public.photographer_requests; holds boolean;
begin
  if auth.uid() is null then
    raise exception 'photographer_forbidden' using errcode = '42501';
  end if;
  select p.* into own from public.profiles p where p.id = auth.uid();
  if not found then
    raise exception 'photographer_forbidden' using errcode = '42501';
  end if;
  holds := 'photographer' = any(own.roles);
  select r.* into asked from public.photographer_requests r where r.account_id = auth.uid();
  return jsonb_build_object('photographer', holds, 'admin', 'admin' = any(own.roles),
    'request', case when holds or asked.status is null or asked.status = 'approved' then 'none' else asked.status end,
    'requested_at', case when not holds and asked.status = 'pending' then asked.requested_at end);
end $$;

-- Ask to be a photographer, with a line for the admins if the caller wants
-- to say who they are. Asking while a request is waiting changes nothing.
-- A request an admin turned down is not asked again here: an admin gives
-- the role directly.
create function public.request_photographer(p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare own public.profiles; asked public.photographer_requests; line text;
begin
  if auth.uid() is null then
    raise exception 'photographer_forbidden' using errcode = '42501';
  end if;
  line := nullif(btrim(regexp_replace(coalesce(p_note, ''), '[[:space:]]+', ' ', 'g')), '');
  if char_length(line) > 300 or line ~ '[[:cntrl:]]' then
    raise exception 'photographer_invalid' using errcode = '22023';
  end if;
  select p.* into own from public.profiles p where p.id = auth.uid() for update;
  if not found then
    raise exception 'photographer_forbidden' using errcode = '42501';
  end if;
  select r.* into asked from public.photographer_requests r where r.account_id = auth.uid() for update;
  if 'photographer' = any(own.roles) or asked.status = 'declined' then
    raise exception 'photographer_conflict' using errcode = 'P0001';
  end if;
  if asked.status is distinct from 'pending' then
    insert into public.photographer_requests (account_id, note) values (auth.uid(), line)
    on conflict (account_id) do update
      set note = excluded.note, status = 'pending', requested_at = now(), decided_at = null, decided_by = null;
  end if;
  return public.photographer_status();
end $$;

-- For admins: who is waiting for an answer, the longest first, and who is
-- a photographer.
create function public.list_photographers() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or public.is_admin() is not true
     or not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'photographer_forbidden' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'requests', coalesce((select jsonb_agg(public.photographer_person(waiting.account_id)
          || jsonb_build_object('note', waiting.note, 'requested_at', waiting.requested_at)
          order by waiting.requested_at, waiting.account_id)
        from (select r.account_id, r.note, r.requested_at
                from public.photographer_requests r join public.profiles p on p.id = r.account_id
               where r.status = 'pending' and not ('photographer' = any(p.roles))
               order by r.requested_at, r.account_id limit 100) waiting), '[]'::jsonb),
    'photographers', coalesce((select jsonb_agg(public.photographer_person(holder.id)
          || jsonb_build_object('since', holder.since) order by holder.id)
        from (select p.id, (select r.decided_at from public.photographer_requests r
                             where r.account_id = p.id and r.status = 'approved') as since
                from public.profiles p where 'photographer' = any(p.roles)
               order by p.id limit 200) holder), '[]'::jsonb));
end $$;

-- An admin gives the role to an account, or takes it away. Giving it also
-- answers that account's request, whatever its state; taking it away
-- forgets the request, so that the person may ask again.
create function public.set_photographer(p_account uuid, p_photographer boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare target public.profiles;
begin
  if auth.uid() is null or public.is_admin() is not true
     or not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'photographer_forbidden' using errcode = '42501';
  end if;
  if p_account is null or p_photographer is null then
    raise exception 'photographer_invalid' using errcode = '22023';
  end if;
  select p.* into target from public.profiles p where p.id = p_account for update;
  if not found then
    raise exception 'photographer_conflict' using errcode = 'P0001';
  end if;
  if p_photographer then
    if not ('photographer' = any(target.roles)) then
      update public.profiles p set roles = array_append(p.roles, 'photographer') where p.id = p_account;
    end if;
    insert into public.photographer_requests (account_id, status, decided_at, decided_by)
    values (p_account, 'approved', now(), auth.uid())
    on conflict (account_id) do update
      set status = 'approved', decided_at = now(), decided_by = auth.uid()
      where public.photographer_requests.status <> 'approved';
  else
    if 'photographer' = any(target.roles) then
      update public.profiles p set roles = array_remove(p.roles, 'photographer') where p.id = p_account;
    end if;
    delete from public.photographer_requests r where r.account_id = p_account;
  end if;
  return public.photographer_person(p_account) || jsonb_build_object('photographer', p_photographer);
end $$;

-- An admin turns a waiting request down.
create function public.decline_photographer_request(p_account uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare affected integer;
begin
  if auth.uid() is null or public.is_admin() is not true
     or not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'photographer_forbidden' using errcode = '42501';
  end if;
  if p_account is null then
    raise exception 'photographer_invalid' using errcode = '22023';
  end if;
  update public.photographer_requests r
     set status = 'declined', decided_at = now(), decided_by = auth.uid()
   where r.account_id = p_account and r.status = 'pending';
  get diagnostics affected = row_count;
  if affected <> 1 then
    raise exception 'photographer_conflict' using errcode = 'P0001';
  end if;
  return public.photographer_person(p_account) || jsonb_build_object('photographer', false);
end $$;

revoke all on function public.is_photographer() from public, anon, authenticated;
revoke all on function public.photographer_person(uuid) from public, anon, authenticated;
revoke all on function public.photographer_status() from public, anon, authenticated;
revoke all on function public.request_photographer(text) from public, anon, authenticated;
revoke all on function public.list_photographers() from public, anon, authenticated;
revoke all on function public.set_photographer(uuid, boolean) from public, anon, authenticated;
revoke all on function public.decline_photographer_request(uuid) from public, anon, authenticated;
grant execute on function public.photographer_status() to authenticated;
grant execute on function public.request_photographer(text) to authenticated;
grant execute on function public.list_photographers() to authenticated;
grant execute on function public.set_photographer(uuid, boolean) to authenticated;
grant execute on function public.decline_photographer_request(uuid) to authenticated;

-- =====================================================================
-- 26. GALLERY ALBUMS  (the owner's ask of 2026-12-10 — additive after 0018)
-- =====================================================================

-- Photographers (0018) put photos into the club's galleries themselves. The
-- photos stay where they are, in the club's media bucket, under
--   gallery/<the album's slug>/thumb/NNN.jpg  and  .../full/NNN.jpg
-- This migration gives the database the list: which albums there are, and
-- which photo numbers each album has. Until now that list was written into
-- the public site's code, so a new album needed a pull request.
--
-- The rules (the owner's decisions of 2026-12-10):
--   * a photographer creates an album. It is a draft, which only they and
--     the admins see, until they publish it;
--   * a photographer may add photos to every published album and to their
--     own drafts (the photos themselves come with the next migration);
--   * whoever created an album, and any admin, may change its details,
--     choose its cover, publish it, take it down again, and delete it
--     while it has no photos;
--   * the albums that existed before this migration are listed here as the
--     public site's code lists them. Their pages are part of the site, so
--     their details are not changed through these functions.
-- An admin may do what photographers do. Who is a photographer or an admin
-- is read from the account's own row (0018), so a role that is given or
-- taken away counts at once.
--
-- Anyone may read the published albums: the gallery is public.
--
-- A photo's number is given once and never again, so an address that was
-- shared keeps showing the same photo. An album's slug is its folder in the
-- bucket and never changes either, whatever becomes of its title.
create table public.gallery_albums (
  id           uuid primary key default gen_random_uuid(),
  slug         text not null unique
               check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) between 2 and 80),
  title        text not null check (char_length(title) between 1 and 120),
  competition  text check (char_length(competition) between 1 and 120),
  played_on    date not null,
  cover_number integer,
  published_at timestamptz,
  legacy       boolean not null default false,
  next_number  integer not null default 1 check (next_number between 1 and 10000),
  created_by   uuid references public.profiles(id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
alter table public.gallery_albums enable row level security;
revoke all on table public.gallery_albums from public, anon, authenticated;

-- One row for each photo of an album. 'pending' is a number that was given
-- out for a photo that has not arrived yet; only 'ready' photos are shown.
create table public.gallery_photos (
  album_id    uuid not null references public.gallery_albums(id) on delete restrict,
  number      integer not null check (number between 1 and 9999),
  status      text not null default 'pending' check (status in ('pending','ready')),
  uploaded_by uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  primary key (album_id, number)
);
alter table public.gallery_photos enable row level security;
revoke all on table public.gallery_photos from public, anon, authenticated;

-- Whether the caller may change an album that p_created_by created: any
-- admin, or the photographer who created it.
create function public.gallery_editor(p_created_by uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and exists (
    select 1 from public.profiles p
     where p.id = auth.uid()
       and ('admin' = any(p.roles) or ('photographer' = any(p.roles) and p.id = p_created_by)))
$$;

-- An album as the public site reads it. Its cover is the photo that was
-- chosen, or else its first photo.
create function public.gallery_album_json(p_album uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('slug', a.slug, 'title', a.title, 'competition', a.competition,
      'played_on', a.played_on, 'legacy', a.legacy,
      'photos', (select count(*) from public.gallery_photos p where p.album_id = a.id and p.status = 'ready'),
      'cover', coalesce(
        (select p.number from public.gallery_photos p
          where p.album_id = a.id and p.status = 'ready' and p.number = a.cover_number),
        (select min(p.number) from public.gallery_photos p where p.album_id = a.id and p.status = 'ready')))
    from public.gallery_albums a where a.id = p_album
$$;

-- An album as the Photos page reads it: the same, and what the caller may
-- do with it.
create function public.gallery_album_managed(p_album uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select public.gallery_album_json(a.id) || jsonb_build_object('id', a.id,
      'published', a.published_at is not null, 'updated_at', a.updated_at,
      'mine', coalesce(a.created_by = auth.uid(), false),
      'can_edit', not a.legacy and public.gallery_editor(a.created_by))
    from public.gallery_albums a where a.id = p_album
$$;

-- For everyone: the published albums, the latest first.
create function public.list_gallery_albums() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(public.gallery_album_json(listed.id) order by listed.played_on desc, listed.slug), '[]'::jsonb)
    from (select a.id, a.played_on, a.slug from public.gallery_albums a
           where a.published_at is not null
           order by a.played_on desc, a.slug limit 500) listed
$$;

-- For everyone: one published album, with the numbers of its photos.
create function public.gallery_album(p_slug text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare found_id uuid;
begin
  if p_slug is null or char_length(p_slug) > 80 or p_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  select a.id into found_id from public.gallery_albums a where a.slug = p_slug and a.published_at is not null;
  if found_id is null then
    raise exception 'gallery_not_found' using errcode = 'P0001';
  end if;
  return public.gallery_album_json(found_id) || jsonb_build_object('numbers',
    coalesce((select jsonb_agg(p.number order by p.number) from public.gallery_photos p
               where p.album_id = found_id and p.status = 'ready'), '[]'::jsonb));
end $$;

-- For photographers: the albums the caller may add photos to. Every
-- published album, and the drafts the caller may change: their own, and
-- for an admin everyone's.
create function public.list_gallery_albums_to_manage() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or public.is_photographer() is not true then
    raise exception 'gallery_forbidden' using errcode = '42501';
  end if;
  return jsonb_build_object('albums', coalesce((
    select jsonb_agg(public.gallery_album_managed(listed.id) order by listed.played_on desc, listed.slug)
      from (select a.id, a.played_on, a.slug from public.gallery_albums a
             where a.published_at is not null or public.gallery_editor(a.created_by)
             order by a.played_on desc, a.slug limit 500) listed), '[]'::jsonb));
end $$;

-- Create an album (p_album null), or change the details of one. The
-- details: title, played_on ("2026-12-12": from 1990, not after tomorrow),
-- and if wanted competition and cover (the number of one of its photos).
-- A new album's slug is its date and its title in plain letters. A
-- photographer may have twenty drafts at a time.
create function public.save_gallery_album(p_album uuid, p_expected_updated_at timestamptz, p_details jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare previous public.gallery_albums; saved_id uuid; new_title text; new_competition text;
  day_text text; new_day date; new_cover integer; base text; candidate text; attempt integer := 1;
begin
  if auth.uid() is null or public.is_photographer() is not true then
    raise exception 'gallery_forbidden' using errcode = '42501';
  end if;
  if p_details is null or jsonb_typeof(p_details) <> 'object'
     or exists (select 1 from jsonb_object_keys(p_details) as given(name)
                 where given.name not in ('title','competition','played_on','cover'))
     or jsonb_typeof(p_details -> 'title') is distinct from 'string'
     or jsonb_typeof(p_details -> 'played_on') is distinct from 'string'
     or (p_details ? 'competition' and jsonb_typeof(p_details -> 'competition') not in ('string','null'))
     or (p_details ? 'cover' and jsonb_typeof(p_details -> 'cover') <> 'null'
         and (jsonb_typeof(p_details -> 'cover') <> 'number' or (p_details ->> 'cover') !~ '^[1-9][0-9]{0,3}$')) then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  new_title := btrim(regexp_replace(p_details ->> 'title', '[[:space:]]+', ' ', 'g'));
  new_competition := nullif(btrim(regexp_replace(coalesce(p_details ->> 'competition', ''), '[[:space:]]+', ' ', 'g')), '');
  day_text := p_details ->> 'played_on';
  new_cover := (p_details ->> 'cover')::integer;
  if char_length(new_title) not between 1 and 120 or new_title ~ '[[:cntrl:]]'
     or char_length(new_competition) > 120 or new_competition ~ '[[:cntrl:]]'
     or day_text !~ '^(199[0-9]|20[0-9]{2})-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  -- The day must exist in its month: there is no February 30.
  if substr(day_text, 9, 2)::integer > extract(day from (make_date(substr(day_text, 1, 4)::integer,
       substr(day_text, 6, 2)::integer, 1) + interval '1 month' - interval '1 day'))::integer then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  new_day := make_date(substr(day_text, 1, 4)::integer, substr(day_text, 6, 2)::integer, substr(day_text, 9, 2)::integer);
  if new_day > (now() at time zone 'America/Los_Angeles')::date + 1 then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  if p_album is null then
    if p_expected_updated_at is not null or new_cover is not null then
      raise exception 'gallery_invalid' using errcode = '22023';
    end if;
    if (select count(*) from public.gallery_albums a
         where a.created_by = auth.uid() and a.published_at is null) >= 20 then
      raise exception 'gallery_limit' using errcode = 'P0001';
    end if;
    base := btrim(left(btrim(regexp_replace(lower(new_title), '[^a-z0-9]+', '-', 'g'), '-'), 50), '-');
    base := to_char(new_day, 'YYYY-MM-DD') || '-' || coalesce(nullif(base, ''), 'album');
    -- Two albums of one day with one title start with the same slug: the second waits for the first.
    perform pg_advisory_xact_lock(hashtextextended('calblue gallery album ' || base, 0));
    candidate := base;
    while exists (select 1 from public.gallery_albums a where a.slug = candidate) loop
      attempt := attempt + 1;
      if attempt > 50 then
        raise exception 'gallery_limit' using errcode = 'P0001';
      end if;
      candidate := base || '-' || attempt;
    end loop;
    insert into public.gallery_albums (slug, title, competition, played_on, created_by)
    values (candidate, new_title, new_competition, new_day, auth.uid())
    returning id into saved_id;
    return public.gallery_album_managed(saved_id);
  end if;
  if p_expected_updated_at is null or not isfinite(p_expected_updated_at) then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  select a.* into previous from public.gallery_albums a where a.id = p_album for update;
  if not found then
    raise exception 'gallery_conflict' using errcode = 'P0001';
  end if;
  if previous.legacy or public.gallery_editor(previous.created_by) is not true then
    raise exception 'gallery_forbidden' using errcode = '42501';
  end if;
  if previous.updated_at is distinct from p_expected_updated_at then
    raise exception 'gallery_conflict' using errcode = 'P0001';
  end if;
  if new_cover is not null and not exists (select 1 from public.gallery_photos p
      where p.album_id = p_album and p.number = new_cover and p.status = 'ready') then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  update public.gallery_albums a
     set title = new_title, competition = new_competition, played_on = new_day,
         cover_number = case when p_details ? 'cover' then new_cover else a.cover_number end,
         updated_at = greatest(clock_timestamp(), previous.updated_at + interval '1 microsecond')
   where a.id = p_album;
  return public.gallery_album_managed(p_album);
end $$;

-- Publish an album, or take it down again. An album without a photo cannot
-- be published. Asking for the state it is in changes nothing.
create function public.set_gallery_album_published(p_album uuid, p_expected_updated_at timestamptz, p_published boolean)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare previous public.gallery_albums;
begin
  if auth.uid() is null or public.is_photographer() is not true then
    raise exception 'gallery_forbidden' using errcode = '42501';
  end if;
  if p_album is null or p_published is null or p_expected_updated_at is null or not isfinite(p_expected_updated_at) then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  select a.* into previous from public.gallery_albums a where a.id = p_album for update;
  if not found then
    raise exception 'gallery_conflict' using errcode = 'P0001';
  end if;
  if previous.legacy or public.gallery_editor(previous.created_by) is not true then
    raise exception 'gallery_forbidden' using errcode = '42501';
  end if;
  if previous.updated_at is distinct from p_expected_updated_at then
    raise exception 'gallery_conflict' using errcode = 'P0001';
  end if;
  if p_published and not exists (select 1 from public.gallery_photos p
      where p.album_id = p_album and p.status = 'ready') then
    raise exception 'gallery_empty' using errcode = 'P0001';
  end if;
  if (previous.published_at is not null) is distinct from p_published then
    update public.gallery_albums a
       set published_at = case when p_published then now() end,
           updated_at = greatest(clock_timestamp(), previous.updated_at + interval '1 microsecond')
     where a.id = p_album;
  end if;
  return public.gallery_album_managed(p_album);
end $$;

-- Delete an album that has no photos: one that was created by mistake.
create function public.delete_gallery_album(p_album uuid, p_expected_updated_at timestamptz) returns uuid
language plpgsql security definer set search_path = '' as $$
declare previous public.gallery_albums;
begin
  if auth.uid() is null or public.is_photographer() is not true then
    raise exception 'gallery_forbidden' using errcode = '42501';
  end if;
  if p_album is null or p_expected_updated_at is null or not isfinite(p_expected_updated_at) then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  select a.* into previous from public.gallery_albums a where a.id = p_album for update;
  if not found then
    raise exception 'gallery_conflict' using errcode = 'P0001';
  end if;
  if previous.legacy or public.gallery_editor(previous.created_by) is not true then
    raise exception 'gallery_forbidden' using errcode = '42501';
  end if;
  if previous.updated_at is distinct from p_expected_updated_at then
    raise exception 'gallery_conflict' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.gallery_photos p where p.album_id = p_album) then
    raise exception 'gallery_not_empty' using errcode = 'P0001';
  end if;
  delete from public.gallery_albums a where a.id = p_album and a.updated_at = p_expected_updated_at;
  return p_album;
end $$;

revoke all on function public.gallery_editor(uuid) from public, anon, authenticated;
revoke all on function public.gallery_album_json(uuid) from public, anon, authenticated;
revoke all on function public.gallery_album_managed(uuid) from public, anon, authenticated;
revoke all on function public.list_gallery_albums() from public, anon, authenticated;
revoke all on function public.gallery_album(text) from public, anon, authenticated;
revoke all on function public.list_gallery_albums_to_manage() from public, anon, authenticated;
revoke all on function public.save_gallery_album(uuid, timestamptz, jsonb) from public, anon, authenticated;
revoke all on function public.set_gallery_album_published(uuid, timestamptz, boolean) from public, anon, authenticated;
revoke all on function public.delete_gallery_album(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.list_gallery_albums() to anon, authenticated;
grant execute on function public.gallery_album(text) to anon, authenticated;
grant execute on function public.list_gallery_albums_to_manage() to authenticated;
grant execute on function public.save_gallery_album(uuid, timestamptz, jsonb) to authenticated;
grant execute on function public.set_gallery_album_published(uuid, timestamptz, boolean) to authenticated;
grant execute on function public.delete_gallery_album(uuid, timestamptz) to authenticated;

-- The albums that exist today, exactly as the public site's code lists them
-- (album.js): each one's folder, opponent, competition, day and number of
-- photos, and as cover the picture its card shows on the gallery page.
-- They are published, as they are on the site. The bucket holds photos 001
-- to that number for each of them.
insert into public.gallery_albums (slug, title, competition, played_on, cover_number, legacy, next_number, published_at)
values
  ('swpl-sf-glens', 'CalBlue vs SF Glens', '2026 SWPL Pacific Premier League', date '2026-09-13', 26, true, 100, now()),
  ('swpl-bay-area-united', 'CalBlue vs Bay Area United', '2026 SWPL Pacific Premier League', date '2026-09-19', 146, true, 342, now()),
  ('swpl-albion-sc-silicon-valley', 'CalBlue vs Albion SC Silicon Valley', '2026 SWPL Pacific Premier League', date '2026-10-03', 54, true, 302, now()),
  ('swpl-south-san-francisco-ac', 'CalBlue vs South San Francisco AC', '2026 SWPL Pacific Premier League', date '2026-11-08', 257, true, 302, now()),
  ('swpl-legends-sc', 'CalBlue vs Legends SC', '2026 SWPL Pacific Premier League', date '2026-11-14', 27, true, 160, now()),
  ('abronzino-south-san-francisco-ac', 'CalBlue vs South San Francisco AC', 'Abronzino Cup group stage', date '2026-11-22', 126, true, 127, now()),
  ('nccsf-hunters', 'CalBlue vs Hunters', '2026 NCCSF Fall League', date '2026-11-08', 39, true, 70, now()),
  ('tiger', 'CalBlue vs Tiger', '2026 NCCSF', date '2026-05-24', 127, true, 136, now()),
  ('nbh', 'CalBlue vs NBH', '2026 NCCSF', date '2026-05-23', 52, true, 59, now()),
  ('sfu', 'CalBlue vs SFU', '2026 NCCSF', date '2026-05-16', 11, true, 25, now()),
  ('hehe', 'CalBlue vs Hehe', '2026 NCCSF', date '2026-05-17', 42, true, 67, now()),
  ('btg', 'CalBlue vs Real Santa Clara', 'Beyond the Game', date '2026-06-28', 28, true, 29, now()),
  ('upsl-athletico', 'CalBlue vs Athletico San Jose', '2026 UPSL California Cup', date '2026-01-18', 29, true, 35, now()),
  ('upsl-bay-area', 'CalBlue vs Bay Area United', '2026 UPSL California Cup', date '2026-01-24', 19, true, 33, now()),
  ('upsl-san-ramon', 'CalBlue vs San Ramon FC', '2026 UPSL California Cup', date '2026-01-31', 49, true, 52, now()),
  ('kylin-aurora', 'CalBlue vs New York Aurora', '2026 Kylin Cup', date '2026-09-05', 13, true, 45, now()),
  ('kylin-dallas-group', 'CalBlue vs Dallas Dragon', '2026 Kylin Cup', date '2026-09-05', 29, true, 42, now()),
  ('kylin-kirin', 'CalBlue vs Los Angeles Kirin', '2026 Kylin Cup', date '2026-09-06', 20, true, 29, now()),
  ('kylin-dallas-third', 'CalBlue vs Dallas Dragon', '2026 Kylin Cup third-place match', date '2026-09-06', 5, true, 15, now());
insert into public.gallery_photos (album_id, number, status)
select a.id, listed.number, 'ready'
  from public.gallery_albums a cross join lateral generate_series(1, a.next_number - 1) as listed(number)
 where a.legacy;

-- From here on the audit log says who changed an album's details, who
-- published it or took it down, and who deleted it. Who created it is in
-- its own row. Counting photos up (the next migration) is not such a change.
create trigger audit_gallery_albums after update on public.gallery_albums
  for each row when ((old.title, old.competition, old.played_on, old.cover_number, old.published_at)
                     is distinct from (new.title, new.competition, new.played_on, new.cover_number, new.published_at))
  execute function public.audit_row();
create trigger audit_gallery_albums_deleted after delete on public.gallery_albums
  for each row execute function public.audit_row();

-- =====================================================================
-- 27. GALLERY UPLOADS  (the owner's ask of 2026-12-10 — additive after 0019)
-- =====================================================================

-- A photographer's browser puts a photo straight into the club's media
-- bucket. The database does not hold the photo and does not pass it on: it
-- hands out links. A link is good for one thing (put this one object, of
-- exactly this size, as a JPEG), for fifteen minutes, and is signed with
-- the bucket's key the way the bucket's own S3 interface asks: a presigned
-- URL, AWS Signature Version 4.
--
-- Where the bucket is, and the key's id, are the one row of
-- gallery_storage. The key's secret is in the project's Vault, under the
-- name 'calblue_gallery_storage_secret'. Neither is in this file, no API
-- role can read either, and no function hands the secret out. Until both
-- are set, asking for a link fails with gallery_storage_missing, and
-- nothing else changes.
--
-- The rules (the owner's decisions of 2026-12-10):
--   * a photographer adds photos to every published album and to the
--     drafts they may change; an admin to every album;
--   * a photo keeps the size it has. It is kept twice: a full-size copy of
--     up to 40 MB and a small copy of up to 2 MB, both JPEG;
--   * a photo's number is given once. A number that was given out for a
--     photo that never arrived is given up, and not given again.
--
-- Uploading takes three steps. reserve_gallery_photos gives numbers and
-- links. The browser puts each object. confirm_gallery_photos says which
-- arrived: those are shown from then on.
create table public.gallery_storage (
  only_row      boolean primary key default true check (only_row),
  endpoint      text not null check (endpoint ~ '^https?://[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$'),
  bucket        text not null check (bucket ~ '^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$'),
  region        text not null default 'auto' check (region ~ '^[a-z0-9-]{1,32}$'),
  access_key_id text not null check (access_key_id ~ '^[A-Za-z0-9]{8,128}$'),
  updated_at    timestamptz not null default now()
);
alter table public.gallery_storage enable row level security;
revoke all on table public.gallery_storage from public, anon, authenticated;

-- HMAC-SHA256 (RFC 2104), from the database's own sha256: it needs no
-- extension, wherever one is installed.
create function public.gallery_hmac(p_key bytea, p_message bytea) returns bytea
language sql immutable security definer set search_path = '' as $$
  with fitted as (
    select case when length(p_key) > 64 then sha256(p_key) else p_key end as key
  ), block as (
    select fitted.key || decode(repeat('00', 64 - length(fitted.key)), 'hex') as key from fitted
  )
  select sha256(
      (select decode(string_agg(lpad(to_hex(get_byte(block.key, place.at) # 92), 2, '0'), '' order by place.at), 'hex')
         from generate_series(0, 63) as place(at))
   || sha256(
      (select decode(string_agg(lpad(to_hex(get_byte(block.key, place.at) # 54), 2, '0'), '' order by place.at), 'hex')
         from generate_series(0, 63) as place(at))
   || p_message))
    from block
$$;

-- Where a photo is kept in the bucket: gallery/<slug>/<thumb|full>/007.jpg.
-- Three digits, as the albums of before have; four from photo 1000 on.
create function public.gallery_object(p_slug text, p_number integer, p_kind text) returns text
language sql immutable security definer set search_path = '' as $$
  select 'gallery/' || p_slug || '/' || p_kind || '/'
      || case when p_number < 1000 then lpad(p_number::text, 3, '0') else p_number::text end || '.jpg'
$$;

-- Whether uploading is set up: the bucket is named and its key is in the Vault.
create function public.gallery_storage_ready() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.gallery_storage)
     and exists (select 1 from vault.decrypted_secrets v
                  where v.name = 'calblue_gallery_storage_secret' and char_length(v.decrypted_secret) > 0)
$$;

-- A link that puts one object into the bucket, signed at p_at and good for
-- p_seconds. The object's size and its type, image/jpeg, are signed with
-- it: the bucket refuses anything else through this link.
create function public.gallery_signed_url(p_object text, p_bytes bigint, p_seconds integer, p_at timestamptz)
returns text
language plpgsql stable security definer set search_path = '' as $$
declare settings public.gallery_storage; secret text; stamp text; day text; scope text; path text; query text;
  canonical text; to_sign text; signing bytea; line text := chr(10);
begin
  select s.* into settings from public.gallery_storage s;
  select v.decrypted_secret into secret from vault.decrypted_secrets v where v.name = 'calblue_gallery_storage_secret';
  if settings.endpoint is null or secret is null or secret = '' then
    raise exception 'gallery_storage_missing' using errcode = 'P0001';
  end if;
  if p_object is null or p_object !~ '^gallery/[a-z0-9]+(-[a-z0-9]+)*/(thumb|full)/[0-9]{3,4}[.]jpg$'
     or p_bytes is null or p_bytes not between 1 and 41943040
     or p_seconds is null or p_seconds not between 1 and 3600 or p_at is null or not isfinite(p_at) then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  stamp := to_char(p_at at time zone 'UTC', 'YYYYMMDD"T"HH24MISS"Z"');
  day := left(stamp, 8);
  scope := day || '/' || settings.region || '/s3/aws4_request';
  path := '/' || settings.bucket || '/' || p_object;
  query := 'X-Amz-Algorithm=AWS4-HMAC-SHA256'
        || '&X-Amz-Credential=' || settings.access_key_id || '%2F' || replace(scope, '/', '%2F')
        || '&X-Amz-Date=' || stamp
        || '&X-Amz-Expires=' || p_seconds
        || '&X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost';
  canonical := 'PUT' || line || path || line || query || line
        || 'content-length:' || p_bytes || line
        || 'content-type:image/jpeg' || line
        || 'host:' || regexp_replace(settings.endpoint, '^https?://', '') || line
        || line || 'content-length;content-type;host' || line || 'UNSIGNED-PAYLOAD';
  to_sign := 'AWS4-HMAC-SHA256' || line || stamp || line || scope || line
        || encode(sha256(convert_to(canonical, 'UTF8')), 'hex');
  signing := public.gallery_hmac(convert_to('AWS4' || secret, 'UTF8'), convert_to(day, 'UTF8'));
  signing := public.gallery_hmac(signing, convert_to(settings.region, 'UTF8'));
  signing := public.gallery_hmac(signing, convert_to('s3', 'UTF8'));
  signing := public.gallery_hmac(signing, convert_to('aws4_request', 'UTF8'));
  return settings.endpoint || path || '?' || query || '&X-Amz-Signature='
      || encode(public.gallery_hmac(signing, convert_to(to_sign, 'UTF8')), 'hex');
end $$;

-- For photographers: numbers and links for up to twenty photos of one
-- album. p_photos: [{"full": bytes, "thumb": bytes}, ...], the sizes of
-- the two copies of each photo. A photographer may have sixty photos on
-- their way at a time.
create function public.reserve_gallery_photos(p_album uuid, p_photos jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare album public.gallery_albums; wanted integer; first_number integer; moment timestamptz := clock_timestamp();
begin
  if auth.uid() is null or public.is_photographer() is not true then
    raise exception 'gallery_forbidden' using errcode = '42501';
  end if;
  if p_album is null or p_photos is null or jsonb_typeof(p_photos) <> 'array'
     or jsonb_array_length(p_photos) not between 1 and 20
     or exists (select 1 from jsonb_array_elements(p_photos) as photo(item)
                 where jsonb_typeof(photo.item) <> 'object'
                    or exists (select 1 from jsonb_object_keys(photo.item) as given(name) where given.name not in ('full','thumb'))
                    or jsonb_typeof(photo.item -> 'full') is distinct from 'number'
                    or jsonb_typeof(photo.item -> 'thumb') is distinct from 'number'
                    or (photo.item ->> 'full') !~ '^[1-9][0-9]{0,8}$' or (photo.item ->> 'thumb') !~ '^[1-9][0-9]{0,8}$'
                    or (photo.item ->> 'full')::bigint > 41943040 or (photo.item ->> 'thumb')::bigint > 2097152) then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  select a.* into album from public.gallery_albums a where a.id = p_album for update;
  if not found then
    raise exception 'gallery_conflict' using errcode = 'P0001';
  end if;
  -- Photos are added to a published album, and to a draft by whoever may change it.
  if album.published_at is null and public.gallery_editor(album.created_by) is not true then
    raise exception 'gallery_forbidden' using errcode = '42501';
  end if;
  -- Numbers given out long ago for photos that never arrived are given up. They are not given again.
  delete from public.gallery_photos p
   where p.album_id = p_album and p.status = 'pending' and p.created_at < now() - interval '1 hour';
  wanted := jsonb_array_length(p_photos);
  if album.next_number + wanted - 1 > 9999 then
    raise exception 'gallery_full' using errcode = 'P0001';
  end if;
  if (select count(*) from public.gallery_photos p
       where p.uploaded_by = auth.uid() and p.status = 'pending') + wanted > 60 then
    raise exception 'gallery_too_many_uploads' using errcode = 'P0001';
  end if;
  first_number := album.next_number;
  update public.gallery_albums a set next_number = first_number + wanted where a.id = p_album;
  insert into public.gallery_photos (album_id, number, status, uploaded_by)
  select p_album, first_number + photo.place::integer - 1, 'pending', auth.uid()
    from jsonb_array_elements(p_photos) with ordinality as photo(item, place);
  return jsonb_build_object('album', public.gallery_album_managed(p_album), 'seconds', 900,
    'photos', (select jsonb_agg(jsonb_build_object('number', first_number + photo.place::integer - 1,
        'full', public.gallery_signed_url(public.gallery_object(album.slug, first_number + photo.place::integer - 1, 'full'),
                  (photo.item ->> 'full')::bigint, 900, moment),
        'thumb', public.gallery_signed_url(public.gallery_object(album.slug, first_number + photo.place::integer - 1, 'thumb'),
                  (photo.item ->> 'thumb')::bigint, 900, moment)) order by photo.place)
      from jsonb_array_elements(p_photos) with ordinality as photo(item, place)));
end $$;

-- Say what became of numbers that were given out: p_arrived are shown from
-- now on, p_failed are given up. A photo is confirmed by whoever was given
-- its number. A number is given up by them, or by an admin.
create function public.confirm_gallery_photos(p_album uuid, p_arrived integer[], p_failed integer[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare named integer[];
begin
  if auth.uid() is null or public.is_photographer() is not true then
    raise exception 'gallery_forbidden' using errcode = '42501';
  end if;
  if p_album is null or p_arrived is null or p_failed is null
     or coalesce(array_ndims(p_arrived), 1) <> 1 or coalesce(array_ndims(p_failed), 1) <> 1 then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  named := p_arrived || p_failed;
  if cardinality(named) not between 1 and 20
     or exists (select 1 from unnest(named) as given(number) where given.number is null or given.number not between 1 and 9999)
     or (select count(distinct given.number) from unnest(named) as given(number)) <> cardinality(named) then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  if (select count(*) from public.gallery_photos p
       where p.album_id = p_album and p.status = 'pending'
         and ((p.number = any(p_arrived) and p.uploaded_by = auth.uid())
           or (p.number = any(p_failed) and public.gallery_editor(p.uploaded_by)))) <> cardinality(named) then
    raise exception 'gallery_conflict' using errcode = 'P0001';
  end if;
  update public.gallery_photos p set status = 'ready'
   where p.album_id = p_album and p.number = any(p_arrived) and p.status = 'pending' and p.uploaded_by = auth.uid();
  delete from public.gallery_photos p
   where p.album_id = p_album and p.number = any(p_failed) and p.status = 'pending' and public.gallery_editor(p.uploaded_by);
  return jsonb_build_object('album', public.gallery_album_managed(p_album),
    'arrived', coalesce((select jsonb_agg(given.number order by given.number) from unnest(p_arrived) as given(number)), '[]'::jsonb));
end $$;

-- For photographers: the photos of one album they may add to. 'uploading'
-- says whether uploading is set up. 'unfinished' are the numbers that were
-- given out more than twenty minutes ago, never arrived, and that the
-- caller may give up.
create function public.list_gallery_photos(p_album uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare album public.gallery_albums;
begin
  if auth.uid() is null or public.is_photographer() is not true then
    raise exception 'gallery_forbidden' using errcode = '42501';
  end if;
  if p_album is null then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  select a.* into album from public.gallery_albums a where a.id = p_album;
  -- Somebody else's draft is, for the caller, no album at all.
  if not found or (album.published_at is null and public.gallery_editor(album.created_by) is not true) then
    raise exception 'gallery_conflict' using errcode = 'P0001';
  end if;
  return jsonb_build_object('album', public.gallery_album_managed(p_album), 'uploading', public.gallery_storage_ready(),
    'photos', coalesce((select jsonb_agg(jsonb_build_object('number', p.number,
          'mine', coalesce(p.uploaded_by = auth.uid(), false)) order by p.number)
        from public.gallery_photos p where p.album_id = p_album and p.status = 'ready'), '[]'::jsonb),
    'unfinished', coalesce((select jsonb_agg(p.number order by p.number)
        from public.gallery_photos p
       where p.album_id = p_album and p.status = 'pending' and p.created_at < now() - interval '20 minutes'
         and public.gallery_editor(p.uploaded_by)), '[]'::jsonb));
end $$;

revoke all on function public.gallery_hmac(bytea, bytea) from public, anon, authenticated;
revoke all on function public.gallery_object(text, integer, text) from public, anon, authenticated;
revoke all on function public.gallery_storage_ready() from public, anon, authenticated;
revoke all on function public.gallery_signed_url(text, bigint, integer, timestamptz) from public, anon, authenticated;
revoke all on function public.reserve_gallery_photos(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.confirm_gallery_photos(uuid, integer[], integer[]) from public, anon, authenticated;
revoke all on function public.list_gallery_photos(uuid) from public, anon, authenticated;
grant execute on function public.reserve_gallery_photos(uuid, jsonb) to authenticated;
grant execute on function public.confirm_gallery_photos(uuid, integer[], integer[]) to authenticated;
grant execute on function public.list_gallery_photos(uuid) to authenticated;

-- =====================================================================
-- 28. GALLERY PHOTO REMOVAL AND CREDIT  (the owner's asks of 2026-12-10 and 2026-12-11 — after 0020)
-- =====================================================================

-- Two things for the galleries.
--
-- Removing a photo. A photographer removes a photo they uploaded; an admin
-- removes any photo. A removal is real: the photo's row goes, and its two
-- objects in the bucket go. The database cannot reach the bucket, so a
-- removal takes two steps, as an upload does:
--   * remove_gallery_photos hides the photo at once, from every list and
--     every page, writes who removed it to the audit log, and hands out
--     two links, each good for one thing: delete this one object;
--   * the browser uses the links; forget_gallery_photos then drops the row.
-- A photo whose removal was started and not finished stays hidden, and is
-- named to whoever may finish it. A photo's number is not given again.
-- A published album keeps at least one photo: to remove its last photo,
-- the album is taken down first.
--
-- A photo credit (the owner's ask of 2026-12-11). The gallery says who an
-- album's photos are by. Unless the album says otherwise, those are the
-- people who uploaded its photos, by the names they have on the club's
-- lists, whoever uploaded first named first. Whoever may change the album
-- may write the credit themselves: for photos somebody else took.
alter table public.gallery_photos drop constraint gallery_photos_status_check;
alter table public.gallery_photos add constraint gallery_photos_status_check
  check (status in ('pending','ready','removed'));
alter table public.gallery_albums add column credit text
  check (char_length(credit) between 1 and 120);

-- Who an album's photos are by: what the album says, or else the people
-- who uploaded the photos it shows. Null when nobody is known, as for the
-- albums of before.
create function public.gallery_album_credit(p_album uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(a.credit, (
      select string_agg(named.name, ', ' order by named.first_number)
        from (select coalesce(nullif(btrim(pl.display_name), ''), nullif(btrim(pr.display_name), '')) as name,
                     min(p.number) as first_number
                from public.gallery_photos p
                join public.profiles pr on pr.id = p.uploaded_by
                left join public.players pl on pl.account_id = pr.id
               where p.album_id = a.id and p.status = 'ready'
               group by 1) named
       where named.name is not null))
    from public.gallery_albums a where a.id = p_album
$$;

-- A link that deletes one object of the bucket, signed at p_at and good
-- for p_seconds. It names that one object: it deletes nothing else.
create function public.gallery_delete_url(p_object text, p_seconds integer, p_at timestamptz) returns text
language plpgsql stable security definer set search_path = '' as $$
declare settings public.gallery_storage; secret text; stamp text; day text; scope text; path text; query text;
  canonical text; to_sign text; signing bytea; line text := chr(10);
begin
  select s.* into settings from public.gallery_storage s;
  select v.decrypted_secret into secret from vault.decrypted_secrets v where v.name = 'calblue_gallery_storage_secret';
  if settings.endpoint is null or secret is null or secret = '' then
    raise exception 'gallery_storage_missing' using errcode = 'P0001';
  end if;
  if p_object is null or p_object !~ '^gallery/[a-z0-9]+(-[a-z0-9]+)*/(thumb|full)/[0-9]{3,4}[.]jpg$'
     or p_seconds is null or p_seconds not between 1 and 3600 or p_at is null or not isfinite(p_at) then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  stamp := to_char(p_at at time zone 'UTC', 'YYYYMMDD"T"HH24MISS"Z"');
  day := left(stamp, 8);
  scope := day || '/' || settings.region || '/s3/aws4_request';
  path := '/' || settings.bucket || '/' || p_object;
  query := 'X-Amz-Algorithm=AWS4-HMAC-SHA256'
        || '&X-Amz-Credential=' || settings.access_key_id || '%2F' || replace(scope, '/', '%2F')
        || '&X-Amz-Date=' || stamp
        || '&X-Amz-Expires=' || p_seconds
        || '&X-Amz-SignedHeaders=host';
  canonical := 'DELETE' || line || path || line || query || line
        || 'host:' || regexp_replace(settings.endpoint, '^https?://', '') || line
        || line || 'host' || line || 'UNSIGNED-PAYLOAD';
  to_sign := 'AWS4-HMAC-SHA256' || line || stamp || line || scope || line
        || encode(sha256(convert_to(canonical, 'UTF8')), 'hex');
  signing := public.gallery_hmac(convert_to('AWS4' || secret, 'UTF8'), convert_to(day, 'UTF8'));
  signing := public.gallery_hmac(signing, convert_to(settings.region, 'UTF8'));
  signing := public.gallery_hmac(signing, convert_to('s3', 'UTF8'));
  signing := public.gallery_hmac(signing, convert_to('aws4_request', 'UTF8'));
  return settings.endpoint || path || '?' || query || '&X-Amz-Signature='
      || encode(public.gallery_hmac(signing, convert_to(to_sign, 'UTF8')), 'hex');
end $$;

-- An album as the public site reads it (0019), and now who its photos are by.
create or replace function public.gallery_album_json(p_album uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('slug', a.slug, 'title', a.title, 'competition', a.competition,
      'played_on', a.played_on, 'legacy', a.legacy, 'credit', public.gallery_album_credit(a.id),
      'photos', (select count(*) from public.gallery_photos p where p.album_id = a.id and p.status = 'ready'),
      'cover', coalesce(
        (select p.number from public.gallery_photos p
          where p.album_id = a.id and p.status = 'ready' and p.number = a.cover_number),
        (select min(p.number) from public.gallery_photos p where p.album_id = a.id and p.status = 'ready')))
    from public.gallery_albums a where a.id = p_album
$$;

-- An album as the Photos page reads it (0019), and now the credit that was
-- written by hand: null while the credit is the uploaders' names.
create or replace function public.gallery_album_managed(p_album uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select public.gallery_album_json(a.id) || jsonb_build_object('id', a.id,
      'published', a.published_at is not null, 'updated_at', a.updated_at,
      'mine', coalesce(a.created_by = auth.uid(), false),
      'can_edit', not a.legacy and public.gallery_editor(a.created_by), 'credit_written', a.credit)
    from public.gallery_albums a where a.id = p_album
$$;

-- Create an album, or change its details (0019). The details may now carry
-- 'credit': up to 120 characters, or null for the uploaders' names.
create or replace function public.save_gallery_album(p_album uuid, p_expected_updated_at timestamptz, p_details jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare previous public.gallery_albums; saved_id uuid; new_title text; new_competition text;
  day_text text; new_day date; new_cover integer; new_credit text; base text; candidate text; attempt integer := 1;
begin
  if auth.uid() is null or public.is_photographer() is not true then
    raise exception 'gallery_forbidden' using errcode = '42501';
  end if;
  if p_details is null or jsonb_typeof(p_details) <> 'object'
     or exists (select 1 from jsonb_object_keys(p_details) as given(name)
                 where given.name not in ('title','competition','played_on','cover','credit'))
     or jsonb_typeof(p_details -> 'title') is distinct from 'string'
     or jsonb_typeof(p_details -> 'played_on') is distinct from 'string'
     or (p_details ? 'competition' and jsonb_typeof(p_details -> 'competition') not in ('string','null'))
     or (p_details ? 'credit' and jsonb_typeof(p_details -> 'credit') not in ('string','null'))
     or (p_details ? 'cover' and jsonb_typeof(p_details -> 'cover') <> 'null'
         and (jsonb_typeof(p_details -> 'cover') <> 'number' or (p_details ->> 'cover') !~ '^[1-9][0-9]{0,3}$')) then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  new_title := btrim(regexp_replace(p_details ->> 'title', '[[:space:]]+', ' ', 'g'));
  new_competition := nullif(btrim(regexp_replace(coalesce(p_details ->> 'competition', ''), '[[:space:]]+', ' ', 'g')), '');
  day_text := p_details ->> 'played_on';
  new_cover := (p_details ->> 'cover')::integer;
  new_credit := nullif(btrim(regexp_replace(coalesce(p_details ->> 'credit', ''), '[[:space:]]+', ' ', 'g')), '');
  if char_length(new_title) not between 1 and 120 or new_title ~ '[[:cntrl:]]'
     or char_length(new_competition) > 120 or new_competition ~ '[[:cntrl:]]'
     or char_length(new_credit) > 120 or new_credit ~ '[[:cntrl:]]'
     or day_text !~ '^(199[0-9]|20[0-9]{2})-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  -- The day must exist in its month: there is no February 30.
  if substr(day_text, 9, 2)::integer > extract(day from (make_date(substr(day_text, 1, 4)::integer,
       substr(day_text, 6, 2)::integer, 1) + interval '1 month' - interval '1 day'))::integer then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  new_day := make_date(substr(day_text, 1, 4)::integer, substr(day_text, 6, 2)::integer, substr(day_text, 9, 2)::integer);
  if new_day > (now() at time zone 'America/Los_Angeles')::date + 1 then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  if p_album is null then
    if p_expected_updated_at is not null or new_cover is not null then
      raise exception 'gallery_invalid' using errcode = '22023';
    end if;
    if (select count(*) from public.gallery_albums a
         where a.created_by = auth.uid() and a.published_at is null) >= 20 then
      raise exception 'gallery_limit' using errcode = 'P0001';
    end if;
    base := btrim(left(btrim(regexp_replace(lower(new_title), '[^a-z0-9]+', '-', 'g'), '-'), 50), '-');
    base := to_char(new_day, 'YYYY-MM-DD') || '-' || coalesce(nullif(base, ''), 'album');
    -- Two albums of one day with one title start with the same slug: the second waits for the first.
    perform pg_advisory_xact_lock(hashtextextended('calblue gallery album ' || base, 0));
    candidate := base;
    while exists (select 1 from public.gallery_albums a where a.slug = candidate) loop
      attempt := attempt + 1;
      if attempt > 50 then
        raise exception 'gallery_limit' using errcode = 'P0001';
      end if;
      candidate := base || '-' || attempt;
    end loop;
    insert into public.gallery_albums (slug, title, competition, played_on, credit, created_by)
    values (candidate, new_title, new_competition, new_day, new_credit, auth.uid())
    returning id into saved_id;
    return public.gallery_album_managed(saved_id);
  end if;
  if p_expected_updated_at is null or not isfinite(p_expected_updated_at) then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  select a.* into previous from public.gallery_albums a where a.id = p_album for update;
  if not found then
    raise exception 'gallery_conflict' using errcode = 'P0001';
  end if;
  if previous.legacy or public.gallery_editor(previous.created_by) is not true then
    raise exception 'gallery_forbidden' using errcode = '42501';
  end if;
  if previous.updated_at is distinct from p_expected_updated_at then
    raise exception 'gallery_conflict' using errcode = 'P0001';
  end if;
  if new_cover is not null and not exists (select 1 from public.gallery_photos p
      where p.album_id = p_album and p.number = new_cover and p.status = 'ready') then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  update public.gallery_albums a
     set title = new_title, competition = new_competition, played_on = new_day,
         cover_number = case when p_details ? 'cover' then new_cover else a.cover_number end,
         credit = case when p_details ? 'credit' then new_credit else a.credit end,
         updated_at = greatest(clock_timestamp(), previous.updated_at + interval '1 microsecond')
   where a.id = p_album;
  return public.gallery_album_managed(p_album);
end $$;

-- For photographers: the photos of one album (0020). Each photo now says
-- whether the caller may remove it, and 'removing' are the numbers whose
-- removal was started and that the caller may finish.
create or replace function public.list_gallery_photos(p_album uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare album public.gallery_albums;
begin
  if auth.uid() is null or public.is_photographer() is not true then
    raise exception 'gallery_forbidden' using errcode = '42501';
  end if;
  if p_album is null then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  select a.* into album from public.gallery_albums a where a.id = p_album;
  -- Somebody else's draft is, for the caller, no album at all.
  if not found or (album.published_at is null and public.gallery_editor(album.created_by) is not true) then
    raise exception 'gallery_conflict' using errcode = 'P0001';
  end if;
  return jsonb_build_object('album', public.gallery_album_managed(p_album), 'uploading', public.gallery_storage_ready(),
    'photos', coalesce((select jsonb_agg(jsonb_build_object('number', p.number,
          'mine', coalesce(p.uploaded_by = auth.uid(), false),
          'removable', public.gallery_editor(p.uploaded_by)) order by p.number)
        from public.gallery_photos p where p.album_id = p_album and p.status = 'ready'), '[]'::jsonb),
    'unfinished', coalesce((select jsonb_agg(p.number order by p.number)
        from public.gallery_photos p
       where p.album_id = p_album and p.status = 'pending' and p.created_at < now() - interval '20 minutes'
         and public.gallery_editor(p.uploaded_by)), '[]'::jsonb),
    'removing', coalesce((select jsonb_agg(p.number order by p.number)
        from public.gallery_photos p
       where p.album_id = p_album and p.status = 'removed' and public.gallery_editor(p.uploaded_by)), '[]'::jsonb));
end $$;

-- Start removing up to twenty photos of one album. Each must be a photo
-- that is shown, or one whose removal was started, and the caller's to
-- remove: their own upload, or any photo for an admin. The photos are
-- hidden at once, and for each the answer has two links, good for fifteen
-- minutes, that delete its two objects from the bucket.
create function public.remove_gallery_photos(p_album uuid, p_numbers integer[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare album public.gallery_albums; moment timestamptz := clock_timestamp();
begin
  if auth.uid() is null or public.is_photographer() is not true then
    raise exception 'gallery_forbidden' using errcode = '42501';
  end if;
  if p_album is null or p_numbers is null or coalesce(array_ndims(p_numbers), 1) <> 1
     or cardinality(p_numbers) not between 1 and 20
     or exists (select 1 from unnest(p_numbers) as given(number) where given.number is null or given.number not between 1 and 9999)
     or (select count(distinct given.number) from unnest(p_numbers) as given(number)) <> cardinality(p_numbers) then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  select a.* into album from public.gallery_albums a where a.id = p_album for update;
  -- Somebody else's draft is, for the caller, no album at all.
  if not found or (album.published_at is null and public.gallery_editor(album.created_by) is not true) then
    raise exception 'gallery_conflict' using errcode = 'P0001';
  end if;
  if (select count(*) from public.gallery_photos p
       where p.album_id = p_album and p.number = any(p_numbers) and p.status in ('ready','removed')) <> cardinality(p_numbers) then
    raise exception 'gallery_conflict' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.gallery_photos p
              where p.album_id = p_album and p.number = any(p_numbers) and public.gallery_editor(p.uploaded_by) is not true) then
    raise exception 'gallery_forbidden' using errcode = '42501';
  end if;
  -- A published album keeps a photo.
  if album.published_at is not null and not exists (select 1 from public.gallery_photos p
      where p.album_id = p_album and p.status = 'ready' and p.number <> all(p_numbers)) then
    raise exception 'gallery_last_photo' using errcode = 'P0001';
  end if;
  -- Who removed which photo, and whose it was.
  insert into public.audit_log (actor_id, action, table_name, row_id, before)
  select auth.uid(), 'delete', 'gallery_photos', p.album_id::text || '/' || p.number, to_jsonb(p) || jsonb_build_object('slug', album.slug)
    from public.gallery_photos p
   where p.album_id = p_album and p.number = any(p_numbers) and p.status = 'ready';
  update public.gallery_photos p set status = 'removed'
   where p.album_id = p_album and p.number = any(p_numbers) and p.status = 'ready';
  -- An album whose chosen cover goes shows its first photo.
  if album.cover_number = any(p_numbers) then
    update public.gallery_albums a
       set cover_number = null, updated_at = greatest(clock_timestamp(), album.updated_at + interval '1 microsecond')
     where a.id = p_album;
  end if;
  return jsonb_build_object('album', public.gallery_album_managed(p_album), 'seconds', 900,
    'photos', (select jsonb_agg(jsonb_build_object('number', given.number,
        'full', public.gallery_delete_url(public.gallery_object(album.slug, given.number, 'full'), 900, moment),
        'thumb', public.gallery_delete_url(public.gallery_object(album.slug, given.number, 'thumb'), 900, moment)) order by given.number)
      from unnest(p_numbers) as given(number)));
end $$;

-- Finish removing: the rows of photos whose removal was started are
-- dropped, by whoever may remove them.
create function public.forget_gallery_photos(p_album uuid, p_numbers integer[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare album public.gallery_albums;
begin
  if auth.uid() is null or public.is_photographer() is not true then
    raise exception 'gallery_forbidden' using errcode = '42501';
  end if;
  if p_album is null or p_numbers is null or coalesce(array_ndims(p_numbers), 1) <> 1
     or cardinality(p_numbers) not between 1 and 20
     or exists (select 1 from unnest(p_numbers) as given(number) where given.number is null or given.number not between 1 and 9999)
     or (select count(distinct given.number) from unnest(p_numbers) as given(number)) <> cardinality(p_numbers) then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  select a.* into album from public.gallery_albums a where a.id = p_album for update;
  if not found or (album.published_at is null and public.gallery_editor(album.created_by) is not true) then
    raise exception 'gallery_conflict' using errcode = 'P0001';
  end if;
  if (select count(*) from public.gallery_photos p
       where p.album_id = p_album and p.number = any(p_numbers) and p.status = 'removed'
         and public.gallery_editor(p.uploaded_by)) <> cardinality(p_numbers) then
    raise exception 'gallery_conflict' using errcode = 'P0001';
  end if;
  delete from public.gallery_photos p
   where p.album_id = p_album and p.number = any(p_numbers) and p.status = 'removed' and public.gallery_editor(p.uploaded_by);
  return jsonb_build_object('album', public.gallery_album_managed(p_album),
    'forgotten', (select jsonb_agg(given.number order by given.number) from unnest(p_numbers) as given(number)));
end $$;

revoke all on function public.gallery_album_credit(uuid) from public, anon, authenticated;
revoke all on function public.gallery_delete_url(text, integer, timestamptz) from public, anon, authenticated;
revoke all on function public.remove_gallery_photos(uuid, integer[]) from public, anon, authenticated;
revoke all on function public.forget_gallery_photos(uuid, integer[]) from public, anon, authenticated;
grant execute on function public.remove_gallery_photos(uuid, integer[]) to authenticated;
grant execute on function public.forget_gallery_photos(uuid, integer[]) to authenticated;

-- The audit log also says who changed an album's credit.
drop trigger audit_gallery_albums on public.gallery_albums;
create trigger audit_gallery_albums after update on public.gallery_albums
  for each row when ((old.title, old.competition, old.played_on, old.cover_number, old.published_at, old.credit)
                     is distinct from (new.title, new.competition, new.played_on, new.cover_number, new.published_at, new.credit))
  execute function public.audit_row();

-- =====================================================================
-- 29. GALLERY IMPORTS FROM A SHARED DRIVE FOLDER  (the owner's ask of 2026-12-11 — additive after 0021)
-- =====================================================================

-- A photographer hands over a Google Drive folder instead of choosing
-- files. The folder's photos are then put into the album in the
-- background, by an importer that runs outside the database and outside
-- anybody's browser.
--
-- The database does three things for it.
--   * It keeps what was asked: one row for each import, with what became
--     of it.
--   * It lets the importer, and nobody else, take an import and put its
--     photos into the bucket: with the numbers and the signed links a
--     photographer's browser is given (section 27), in the name of whoever
--     asked, and only while that account may still add photos to the album.
--   * It remembers which files of Drive an album already holds, so that a
--     folder that is imported again adds only what is new.
--
-- The importer says who it is with a token. The database keeps the
-- token's SHA-256, in the one row of gallery_importer. The token itself is
-- not in the database and not in this file. Until that row is set, and the
-- bucket's key with it, nobody can ask for an import, and nothing else
-- changes.
--
-- The rules:
--   * whoever may add photos to an album may ask for an import into it;
--   * an album has one import waiting or at work at a time, an account
--     three;
--   * an import that is at work and has not been heard of for ten minutes
--     is taken up again. What it added stays, and is not added twice;
--   * whoever asked, or an admin, may stop an import. What it added stays.
create table public.gallery_importer (
  only_row   boolean primary key default true check (only_row),
  token_hash text not null check (token_hash ~ '^[0-9a-f]{64}$'),
  updated_at timestamptz not null default now()
);
alter table public.gallery_importer enable row level security;
revoke all on table public.gallery_importer from public, anon, authenticated;

-- One row for each import that was asked for. 'queued' waits for the
-- importer; 'running' is at work; 'done', 'failed' and 'stopped' are over.
-- folder is the Drive folder's id; resource_key is the key some older
-- links carry. found is how many photos the folder holds, already how
-- many of them the album held before, added how many were put into it,
-- skipped how many could not be. notes names up to fifty of those.
create table public.gallery_imports (
  id           uuid primary key default gen_random_uuid(),
  album_id     uuid not null references public.gallery_albums(id) on delete cascade,
  requested_by uuid not null references public.profiles(id) on delete cascade,
  folder       text not null check (folder ~ '^[A-Za-z0-9_-]{10,100}$'),
  resource_key text check (resource_key ~ '^[A-Za-z0-9_-]{1,100}$'),
  status       text not null default 'queued' check (status in ('queued','running','done','failed','stopped')),
  found        integer check (found between 0 and 99999),
  already      integer not null default 0 check (already between 0 and 99999),
  added        integer not null default 0 check (added between 0 and 9999),
  skipped      integer not null default 0 check (skipped between 0 and 99999),
  problem      text check (problem ~ '^[a-z_]{1,40}$'),
  notes        jsonb not null default '[]'::jsonb check (jsonb_typeof(notes) = 'array'),
  created_at   timestamptz not null default now(),
  started_at   timestamptz,
  seen_at      timestamptz,
  finished_at  timestamptz
);
create index gallery_imports_album_idx on public.gallery_imports (album_id, created_at desc);
create index gallery_imports_waiting_idx on public.gallery_imports (created_at) where status in ('queued','running');
alter table public.gallery_imports enable row level security;
revoke all on table public.gallery_imports from public, anon, authenticated;

-- The files of Drive an album holds, each with the photo it became.
create table public.gallery_import_files (
  album_id   uuid not null references public.gallery_albums(id) on delete cascade,
  file_id    text not null check (file_id ~ '^[A-Za-z0-9_-]{10,100}$'),
  number     integer not null check (number between 1 and 9999),
  import_id  uuid references public.gallery_imports(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (album_id, file_id)
);
alter table public.gallery_import_files enable row level security;
revoke all on table public.gallery_import_files from public, anon, authenticated;

-- Whether p_token is the importer's token.
create function public.gallery_importer_ok(p_token text) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_token is not null and char_length(p_token) between 32 and 200
     and exists (select 1 from public.gallery_importer g
                  where g.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex'))
$$;

-- Whether importing is set up: the importer's token is known, and the
-- bucket and its key are set.
create function public.gallery_import_ready() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.gallery_importer) and public.gallery_storage_ready()
$$;

-- Whether the account p_account may add photos to the album p_album: the
-- rule of reserve_gallery_photos, for an account that is not the caller.
create function public.gallery_import_allowed(p_account uuid, p_album uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles p join public.gallery_albums a on a.id = p_album
     where p.id = p_account and p.roles && array['photographer','admin']
       and (a.published_at is not null or 'admin' = any(p.roles) or a.created_by = p.id))
$$;

-- An album's imports as its page reads them: the latest first, five at
-- most. 'importing' says whether importing is set up. An import can be
-- stopped by whoever asked for it, and by an admin.
create function public.gallery_imports_json(p_album uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('importing', public.gallery_import_ready(),
    'imports', coalesce((select jsonb_agg(one.item order by one.created_at desc) from (
        select i.created_at, jsonb_build_object('id', i.id, 'status', i.status, 'found', i.found, 'already', i.already,
                 'added', i.added, 'skipped', i.skipped, 'problem', i.problem, 'notes', i.notes,
                 'asked_at', i.created_at, 'finished_at', i.finished_at,
                 'mine', coalesce(i.requested_by = auth.uid(), false),
                 'can_stop', i.status in ('queued','running') and public.gallery_editor(i.requested_by)) as item
          from public.gallery_imports i
         where i.album_id = p_album
         order by i.created_at desc limit 5) as one), '[]'::jsonb))
$$;

-- For photographers: ask for the photos of a Drive folder to be put into
-- an album. p_folder is the folder's id, as its link names it;
-- p_resource_key is the key some older links carry, or null.
create function public.request_gallery_import(p_album uuid, p_folder text, p_resource_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare album public.gallery_albums;
begin
  if auth.uid() is null or public.is_photographer() is not true then
    raise exception 'gallery_forbidden' using errcode = '42501';
  end if;
  if p_album is null or p_folder is null or p_folder !~ '^[A-Za-z0-9_-]{10,100}$'
     or (p_resource_key is not null and p_resource_key !~ '^[A-Za-z0-9_-]{1,100}$') then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  if public.gallery_import_ready() is not true then
    raise exception 'gallery_storage_missing' using errcode = 'P0001';
  end if;
  select a.* into album from public.gallery_albums a where a.id = p_album for update;
  -- Somebody else's draft is, for the caller, no album at all.
  if not found or (album.published_at is null and public.gallery_editor(album.created_by) is not true) then
    raise exception 'gallery_conflict' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.gallery_imports i where i.album_id = p_album and i.status in ('queued','running')) then
    raise exception 'gallery_import_busy' using errcode = 'P0001';
  end if;
  if (select count(*) from public.gallery_imports i
       where i.requested_by = auth.uid() and i.status in ('queued','running')) >= 3 then
    raise exception 'gallery_too_many_imports' using errcode = 'P0001';
  end if;
  insert into public.gallery_imports (album_id, requested_by, folder, resource_key)
  values (p_album, auth.uid(), p_folder, p_resource_key);
  return public.gallery_imports_json(p_album);
end $$;

-- For photographers: the imports of one album they may add to.
create function public.list_gallery_imports(p_album uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare album public.gallery_albums;
begin
  if auth.uid() is null or public.is_photographer() is not true then
    raise exception 'gallery_forbidden' using errcode = '42501';
  end if;
  if p_album is null then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  select a.* into album from public.gallery_albums a where a.id = p_album;
  if not found or (album.published_at is null and public.gallery_editor(album.created_by) is not true) then
    raise exception 'gallery_conflict' using errcode = 'P0001';
  end if;
  return public.gallery_imports_json(p_album);
end $$;

-- Stop an import that waits or is at work: whoever asked for it, or an
-- admin. The photos it added stay.
create function public.stop_gallery_import(p_import uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare job public.gallery_imports;
begin
  if auth.uid() is null or public.is_photographer() is not true then
    raise exception 'gallery_forbidden' using errcode = '42501';
  end if;
  if p_import is null then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  select i.* into job from public.gallery_imports i where i.id = p_import for update;
  if not found then
    raise exception 'gallery_conflict' using errcode = 'P0001';
  end if;
  if public.gallery_editor(job.requested_by) is not true then
    raise exception 'gallery_forbidden' using errcode = '42501';
  end if;
  if job.status in ('queued','running') then
    update public.gallery_imports i set status = 'stopped', finished_at = now() where i.id = p_import;
  end if;
  return public.gallery_imports_json(job.album_id);
end $$;

-- Whether an import waits to be taken: one that was asked for, or one
-- that is at work and has not been heard of for ten minutes. Anyone may
-- ask this. It says nothing else.
create function public.gallery_import_waiting() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.gallery_imports i
                  where i.status = 'queued'
                     or (i.status = 'running' and coalesce(i.seen_at, i.started_at) < now() - interval '10 minutes'))
$$;

-- For the importer: take the import that has waited longest. It answers
-- null when none waits. 'files' are the files of Drive the album already
-- holds. An import whose asker may no longer add photos to the album
-- fails here, and the next one is taken.
create function public.claim_gallery_import(p_token text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare job public.gallery_imports; album public.gallery_albums;
begin
  if public.gallery_importer_ok(p_token) is not true then
    raise exception 'gallery_forbidden' using errcode = '42501';
  end if;
  loop
    select i.* into job from public.gallery_imports i
     where i.status = 'queued'
        or (i.status = 'running' and coalesce(i.seen_at, i.started_at) < now() - interval '10 minutes')
     order by i.created_at limit 1 for update skip locked;
    if not found then
      return null;
    end if;
    if public.gallery_import_allowed(job.requested_by, job.album_id) is not true then
      update public.gallery_imports i set status = 'failed', problem = 'not_allowed', finished_at = now() where i.id = job.id;
      continue;
    end if;
    select a.* into album from public.gallery_albums a where a.id = job.album_id;
    update public.gallery_imports i set status = 'running', started_at = coalesce(i.started_at, now()), seen_at = now()
     where i.id = job.id;
    return jsonb_build_object('import', job.id, 'folder', job.folder, 'resource_key', job.resource_key,
      'album', jsonb_build_object('slug', album.slug, 'title', album.title), 'added', job.added,
      'files', coalesce((select jsonb_agg(f.file_id order by f.file_id)
                           from public.gallery_import_files f where f.album_id = job.album_id), '[]'::jsonb));
  end loop;
end $$;

-- For the importer: say how many photos the folder holds, and how many
-- of them the album held before. It answers whether the import is still
-- at work: one that was stopped is given up.
create function public.progress_gallery_import(p_token text, p_import uuid, p_found integer, p_already integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare job public.gallery_imports;
begin
  if public.gallery_importer_ok(p_token) is not true then
    raise exception 'gallery_forbidden' using errcode = '42501';
  end if;
  if p_import is null or p_found is null or p_found not between 0 and 99999
     or p_already is null or p_already not between 0 and p_found then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  select i.* into job from public.gallery_imports i where i.id = p_import for update;
  if not found then
    raise exception 'gallery_conflict' using errcode = 'P0001';
  end if;
  if job.status = 'running' then
    update public.gallery_imports i set found = p_found, already = p_already, seen_at = now() where i.id = p_import;
  end if;
  return jsonb_build_object('status', job.status);
end $$;

-- For the importer: numbers and links for up to twenty photos of an
-- import's album, as reserve_gallery_photos gives them, in the name of
-- whoever asked for the import. p_photos: [{"file": the file's id in
-- Drive, "full": bytes, "thumb": bytes}, ...].
create function public.reserve_gallery_import_photos(p_token text, p_import uuid, p_photos jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare job public.gallery_imports; album public.gallery_albums; wanted integer; first_number integer; moment timestamptz := clock_timestamp();
begin
  if public.gallery_importer_ok(p_token) is not true then
    raise exception 'gallery_forbidden' using errcode = '42501';
  end if;
  if p_import is null or p_photos is null or jsonb_typeof(p_photos) <> 'array'
     or jsonb_array_length(p_photos) not between 1 and 20
     or exists (select 1 from jsonb_array_elements(p_photos) as photo(item)
                 where jsonb_typeof(photo.item) <> 'object'
                    or exists (select 1 from jsonb_object_keys(photo.item) as given(name) where given.name not in ('file','full','thumb'))
                    or jsonb_typeof(photo.item -> 'file') is distinct from 'string'
                    or (photo.item ->> 'file') !~ '^[A-Za-z0-9_-]{10,100}$'
                    or jsonb_typeof(photo.item -> 'full') is distinct from 'number'
                    or jsonb_typeof(photo.item -> 'thumb') is distinct from 'number'
                    or (photo.item ->> 'full') !~ '^[1-9][0-9]{0,8}$' or (photo.item ->> 'thumb') !~ '^[1-9][0-9]{0,8}$'
                    or (photo.item ->> 'full')::bigint > 41943040 or (photo.item ->> 'thumb')::bigint > 2097152)
     or (select count(distinct photo.item ->> 'file') from jsonb_array_elements(p_photos) as photo(item)) <> jsonb_array_length(p_photos) then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  select i.* into job from public.gallery_imports i where i.id = p_import for update;
  if not found or job.status <> 'running' then
    raise exception 'gallery_conflict' using errcode = 'P0001';
  end if;
  select a.* into album from public.gallery_albums a where a.id = job.album_id for update;
  -- Whoever asked must still be allowed to add photos to the album.
  if public.gallery_import_allowed(job.requested_by, job.album_id) is not true then
    raise exception 'gallery_import_not_allowed' using errcode = 'P0001';
  end if;
  -- A file the album already holds is not put into it again.
  if exists (select 1 from jsonb_array_elements(p_photos) as photo(item)
               join public.gallery_import_files f on f.album_id = job.album_id and f.file_id = photo.item ->> 'file') then
    raise exception 'gallery_conflict' using errcode = 'P0001';
  end if;
  -- Numbers given out long ago for photos that never arrived are given up. They are not given again.
  delete from public.gallery_photos p
   where p.album_id = job.album_id and p.status = 'pending' and p.created_at < now() - interval '1 hour';
  wanted := jsonb_array_length(p_photos);
  if album.next_number + wanted - 1 > 9999 then
    raise exception 'gallery_full' using errcode = 'P0001';
  end if;
  if (select count(*) from public.gallery_photos p
       where p.uploaded_by = job.requested_by and p.status = 'pending') + wanted > 60 then
    raise exception 'gallery_too_many_uploads' using errcode = 'P0001';
  end if;
  first_number := album.next_number;
  update public.gallery_albums a set next_number = first_number + wanted where a.id = job.album_id;
  insert into public.gallery_photos (album_id, number, status, uploaded_by)
  select job.album_id, first_number + photo.place::integer - 1, 'pending', job.requested_by
    from jsonb_array_elements(p_photos) with ordinality as photo(item, place);
  update public.gallery_imports i set seen_at = now() where i.id = p_import;
  return jsonb_build_object('seconds', 900,
    'photos', (select jsonb_agg(jsonb_build_object('number', first_number + photo.place::integer - 1, 'file', photo.item ->> 'file',
        'full', public.gallery_signed_url(public.gallery_object(album.slug, first_number + photo.place::integer - 1, 'full'),
                  (photo.item ->> 'full')::bigint, 900, moment),
        'thumb', public.gallery_signed_url(public.gallery_object(album.slug, first_number + photo.place::integer - 1, 'thumb'),
                  (photo.item ->> 'thumb')::bigint, 900, moment)) order by photo.place)
      from jsonb_array_elements(p_photos) with ordinality as photo(item, place)));
end $$;

-- For the importer: say what became of numbers it was given. p_arrived:
-- [{"number": n, "file": the file's id in Drive}, ...] are shown from now
-- on, and the album remembers their files; p_failed are given up. An
-- import that is no longer at work (it was stopped meanwhile) shows
-- nothing more: every number that is named is given up, and the answer
-- says how the import stands. A file the album came to hold meanwhile
-- (an import that was taken up again can be at work twice) is not shown
-- twice: its number is given up.
create function public.confirm_gallery_import_photos(p_token text, p_import uuid, p_arrived jsonb, p_failed integer[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare job public.gallery_imports; arrived integer[]; named integer[]; twice integer[];
begin
  if public.gallery_importer_ok(p_token) is not true then
    raise exception 'gallery_forbidden' using errcode = '42501';
  end if;
  if p_import is null or p_arrived is null or p_failed is null or jsonb_typeof(p_arrived) <> 'array'
     or coalesce(array_ndims(p_failed), 1) <> 1 or jsonb_array_length(p_arrived) > 20
     or exists (select 1 from jsonb_array_elements(p_arrived) as photo(item)
                 where jsonb_typeof(photo.item) <> 'object'
                    or exists (select 1 from jsonb_object_keys(photo.item) as given(name) where given.name not in ('number','file'))
                    or jsonb_typeof(photo.item -> 'file') is distinct from 'string'
                    or (photo.item ->> 'file') !~ '^[A-Za-z0-9_-]{10,100}$'
                    or jsonb_typeof(photo.item -> 'number') is distinct from 'number'
                    or (photo.item ->> 'number') !~ '^[1-9][0-9]{0,3}$')
     or (select count(distinct photo.item ->> 'file') from jsonb_array_elements(p_arrived) as photo(item)) <> jsonb_array_length(p_arrived) then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  select coalesce(array_agg((photo.item ->> 'number')::integer), array[]::integer[]) into arrived
    from jsonb_array_elements(p_arrived) as photo(item);
  named := arrived || p_failed;
  if cardinality(named) not between 1 and 20
     or exists (select 1 from unnest(named) as given(number) where given.number is null or given.number not between 1 and 9999)
     or (select count(distinct given.number) from unnest(named) as given(number)) <> cardinality(named) then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  select i.* into job from public.gallery_imports i where i.id = p_import for update;
  if not found then
    raise exception 'gallery_conflict' using errcode = 'P0001';
  end if;
  if job.status <> 'running' then
    delete from public.gallery_photos p
     where p.album_id = job.album_id and p.number = any(named) and p.status = 'pending' and p.uploaded_by = job.requested_by;
    return jsonb_build_object('status', job.status, 'added', job.added);
  end if;
  -- Only numbers that this import's asker was given, and that are still on their way.
  if (select count(*) from public.gallery_photos p
       where p.album_id = job.album_id and p.status = 'pending' and p.uploaded_by = job.requested_by
         and p.number = any(named)) <> cardinality(named) then
    raise exception 'gallery_conflict' using errcode = 'P0001';
  end if;
  select coalesce(array_agg((photo.item ->> 'number')::integer), array[]::integer[]) into twice
    from jsonb_array_elements(p_arrived) as photo(item)
    join public.gallery_import_files f on f.album_id = job.album_id and f.file_id = photo.item ->> 'file';
  update public.gallery_photos p set status = 'ready'
   where p.album_id = job.album_id and p.number = any(arrived) and p.number <> all(twice) and p.status = 'pending' and p.uploaded_by = job.requested_by;
  insert into public.gallery_import_files (album_id, file_id, number, import_id)
  select job.album_id, photo.item ->> 'file', (photo.item ->> 'number')::integer, p_import
    from jsonb_array_elements(p_arrived) as photo(item)
  on conflict (album_id, file_id) do nothing;
  delete from public.gallery_photos p
   where p.album_id = job.album_id and p.number = any(p_failed || twice) and p.status = 'pending' and p.uploaded_by = job.requested_by;
  update public.gallery_imports i set added = i.added + cardinality(arrived) - cardinality(twice), seen_at = now() where i.id = p_import;
  return jsonb_build_object('status', 'running', 'added', job.added + cardinality(arrived) - cardinality(twice));
end $$;

-- For the importer: say how an import ended. p_result: {"status": 'done'
-- or 'failed', "found", "already", "skipped": counts, "problem": why it
-- failed or null, "notes": up to fifty [{"name": a file's name, "reason":
-- why it was not added}]}. An import that was stopped stays stopped.
create function public.finish_gallery_import(p_token text, p_import uuid, p_result jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare job public.gallery_imports;
begin
  if public.gallery_importer_ok(p_token) is not true then
    raise exception 'gallery_forbidden' using errcode = '42501';
  end if;
  if p_import is null or p_result is null or jsonb_typeof(p_result) <> 'object'
     or exists (select 1 from jsonb_object_keys(p_result) as given(name)
                 where given.name not in ('status','found','already','skipped','problem','notes'))
     or jsonb_typeof(p_result -> 'status') is distinct from 'string' or (p_result ->> 'status') not in ('done','failed')
     or jsonb_typeof(p_result -> 'found') is distinct from 'number' or (p_result ->> 'found') !~ '^(0|[1-9][0-9]{0,4})$'
     or jsonb_typeof(p_result -> 'already') is distinct from 'number' or (p_result ->> 'already') !~ '^(0|[1-9][0-9]{0,4})$'
     or jsonb_typeof(p_result -> 'skipped') is distinct from 'number' or (p_result ->> 'skipped') !~ '^(0|[1-9][0-9]{0,4})$'
     or jsonb_typeof(p_result -> 'problem') is null or jsonb_typeof(p_result -> 'problem') not in ('null','string')
     or (jsonb_typeof(p_result -> 'problem') = 'string' and (p_result ->> 'problem') !~ '^[a-z_]{1,40}$')
     or ((p_result ->> 'status') = 'failed') <> (jsonb_typeof(p_result -> 'problem') = 'string')
     or jsonb_typeof(p_result -> 'notes') is distinct from 'array' or jsonb_array_length(p_result -> 'notes') > 50
     or exists (select 1 from jsonb_array_elements(p_result -> 'notes') as note(item)
                 where jsonb_typeof(note.item) <> 'object'
                    or exists (select 1 from jsonb_object_keys(note.item) as given(name) where given.name not in ('name','reason'))
                    or jsonb_typeof(note.item -> 'name') is distinct from 'string'
                    or char_length(note.item ->> 'name') not between 1 and 200 or (note.item ->> 'name') ~ '[[:cntrl:]]'
                    or jsonb_typeof(note.item -> 'reason') is distinct from 'string'
                    or (note.item ->> 'reason') !~ '^[a-z_]{1,40}$') then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  select i.* into job from public.gallery_imports i where i.id = p_import for update;
  if not found then
    raise exception 'gallery_conflict' using errcode = 'P0001';
  end if;
  if job.status <> 'running' then
    return jsonb_build_object('status', job.status);
  end if;
  update public.gallery_imports i
     set status = p_result ->> 'status', found = (p_result ->> 'found')::integer, already = (p_result ->> 'already')::integer,
         skipped = (p_result ->> 'skipped')::integer, problem = p_result ->> 'problem', notes = p_result -> 'notes',
         finished_at = now(), seen_at = now()
   where i.id = p_import;
  return jsonb_build_object('status', p_result ->> 'status');
end $$;

revoke all on function public.gallery_importer_ok(text) from public, anon, authenticated;
revoke all on function public.gallery_import_ready() from public, anon, authenticated;
revoke all on function public.gallery_import_allowed(uuid, uuid) from public, anon, authenticated;
revoke all on function public.gallery_imports_json(uuid) from public, anon, authenticated;
revoke all on function public.request_gallery_import(uuid, text, text) from public, anon, authenticated;
revoke all on function public.list_gallery_imports(uuid) from public, anon, authenticated;
revoke all on function public.stop_gallery_import(uuid) from public, anon, authenticated;
revoke all on function public.gallery_import_waiting() from public, anon, authenticated;
revoke all on function public.claim_gallery_import(text) from public, anon, authenticated;
revoke all on function public.progress_gallery_import(text, uuid, integer, integer) from public, anon, authenticated;
revoke all on function public.reserve_gallery_import_photos(text, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.confirm_gallery_import_photos(text, uuid, jsonb, integer[]) from public, anon, authenticated;
revoke all on function public.finish_gallery_import(text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.request_gallery_import(uuid, text, text) to authenticated;
grant execute on function public.list_gallery_imports(uuid) to authenticated;
grant execute on function public.stop_gallery_import(uuid) to authenticated;
-- The importer has no account: it is let in by its token, which each of
-- its five calls checks first.
grant execute on function public.gallery_import_waiting() to anon, authenticated;
grant execute on function public.claim_gallery_import(text) to anon, authenticated;
grant execute on function public.progress_gallery_import(text, uuid, integer, integer) to anon, authenticated;
grant execute on function public.reserve_gallery_import_photos(text, uuid, jsonb) to anon, authenticated;
grant execute on function public.confirm_gallery_import_photos(text, uuid, jsonb, integer[]) to anon, authenticated;
grant execute on function public.finish_gallery_import(text, uuid, jsonb) to anon, authenticated;

-- =====================================================================
-- 30. THE DATABASE STARTS THE IMPORTER  (found on 2026-12-11 — additive after 0022)
-- =====================================================================

-- An import that was asked for waits until the importer runs. The importer
-- is a workflow of the club's repository, on a schedule of ten minutes.
-- GitHub runs that schedule hours late: on 2026-12-11 it did not run once
-- in the workflow's first two hours, and the repository's daily job had
-- run 2 to 22 hours after its time.
--
-- So the database starts the importer itself, at the moment an import is
-- asked for: one request to the address that starts the workflow, with a
-- token that may start it.
--   * The address is in the one row of gallery_import_trigger. The token
--     is in the Vault, under the name
--     'calblue_gallery_import_trigger_token'. Neither is in this file, no
--     API role can read either, and no function hands the token out.
--   * Until both are set, nothing is sent, and an import waits for the
--     schedule, as before.
--   * Asking for an import never fails because of this. A request that is
--     not answered, or is refused, is written down, and nothing more.
-- The request waits four seconds at most. It is made with the "http"
-- extension. The extension is put into a schema of its own, which no API
-- role may use: so no API role can send a request with it.
create schema gallery_http;
revoke all on schema gallery_http from public, anon, authenticated;
create extension http with schema gallery_http;

-- Where the importer is started. url is the address that takes the
-- request; ref is the branch whose workflow is run. asked_at says when
-- the database last asked, and answered with what HTTP status it was
-- answered: 0 when the address was not reached.
create table public.gallery_import_trigger (
  only_row   boolean primary key default true check (only_row),
  url        text not null check (url ~ '^https?://[!-~]+$' and char_length(url) <= 300),
  ref        text not null default 'main' check (ref ~ '^[A-Za-z0-9._/-]{1,100}$'),
  asked_at   timestamptz,
  answered   integer check (answered between 0 and 999),
  updated_at timestamptz not null default now()
);
alter table public.gallery_import_trigger enable row level security;
revoke all on table public.gallery_import_trigger from public, anon, authenticated;

-- Start the importer. Null while no address or no token is set: nothing
-- is sent then. Else the HTTP status of the answer, and 0 when there was
-- none. It raises nothing.
create function public.gallery_import_start() returns integer
language plpgsql security definer set search_path = '' as $$
declare target public.gallery_import_trigger; secret text; answer integer;
begin
  select t.* into target from public.gallery_import_trigger t;
  if not found then
    return null;
  end if;
  select v.decrypted_secret into secret from vault.decrypted_secrets v where v.name = 'calblue_gallery_import_trigger_token';
  if secret is null or secret = '' then
    return null;
  end if;
  begin
    perform gallery_http.http_set_curlopt('CURLOPT_TIMEOUT_MS', '4000');
    select h.status into answer
      from gallery_http.http(('POST', target.url,
             array[gallery_http.http_header('Authorization', 'Bearer ' || secret),
                   gallery_http.http_header('Accept', 'application/vnd.github+json'),
                   gallery_http.http_header('X-GitHub-Api-Version', '2022-11-28'),
                   gallery_http.http_header('User-Agent', 'calblue-gallery-import')],
             'application/json', jsonb_build_object('ref', target.ref)::text)::gallery_http.http_request) h;
  exception when others then
    answer := 0;
  end;
  answer := coalesce(answer, 0);
  update public.gallery_import_trigger t set asked_at = now(), answered = answer where t.only_row;
  return answer;
exception when others then
  return 0;
end $$;

-- For photographers: ask for the photos of a Drive folder to be put into
-- an album. Every rule is the one of section 29, word for word. New: once
-- the import is kept, the importer is started for it.
create or replace function public.request_gallery_import(p_album uuid, p_folder text, p_resource_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare album public.gallery_albums;
begin
  if auth.uid() is null or public.is_photographer() is not true then
    raise exception 'gallery_forbidden' using errcode = '42501';
  end if;
  if p_album is null or p_folder is null or p_folder !~ '^[A-Za-z0-9_-]{10,100}$'
     or (p_resource_key is not null and p_resource_key !~ '^[A-Za-z0-9_-]{1,100}$') then
    raise exception 'gallery_invalid' using errcode = '22023';
  end if;
  if public.gallery_import_ready() is not true then
    raise exception 'gallery_storage_missing' using errcode = 'P0001';
  end if;
  select a.* into album from public.gallery_albums a where a.id = p_album for update;
  -- Somebody else's draft is, for the caller, no album at all.
  if not found or (album.published_at is null and public.gallery_editor(album.created_by) is not true) then
    raise exception 'gallery_conflict' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.gallery_imports i where i.album_id = p_album and i.status in ('queued','running')) then
    raise exception 'gallery_import_busy' using errcode = 'P0001';
  end if;
  if (select count(*) from public.gallery_imports i
       where i.requested_by = auth.uid() and i.status in ('queued','running')) >= 3 then
    raise exception 'gallery_too_many_imports' using errcode = 'P0001';
  end if;
  -- The import is kept first. Then the importer is started for it; whether
  -- that works changes nothing of the import.
  insert into public.gallery_imports (album_id, requested_by, folder, resource_key)
  values (p_album, auth.uid(), p_folder, p_resource_key);
  perform public.gallery_import_start();
  return public.gallery_imports_json(p_album);
end $$;

revoke all on function public.gallery_import_start() from public, anon, authenticated;

-- =====================================================================
-- 31. WAITING FOR A TEAM  (the owner's ask of 2026-12-12 — additive after 0023)
-- =====================================================================

-- Until now a session had one waitlist. It opened when every place of the
-- session was taken, and a waiter was moved into whichever team had the free
-- place, of the kind the waiter may take (0013). In a pickup that other clubs
-- bring teams to, that left two holes:
--   * nobody could wait for a team that was full while another team had
--     room: a player of a club whose team was full could join another club's
--     team or stay away, and with the club's own teams full a member could
--     only join another club's team;
--   * a place that opened in one club's team could go to a waiter who had
--     come for another club's.
--
-- From this section on a waiter waits for a team:
--   * signing up for a team that has no place puts the player on that
--     team's waitlist, whether or not the session has room elsewhere;
--   * a place that opens in another club's team goes to the earliest waiter
--     of that team;
--   * the club's own teams share their waiting: a place that opens in any of
--     them goes to the earliest waiter of any of them. A member comes to play
--     for the club; which of its teams is the organiser's to settle;
--   * a waiter without a team (in a session without teams; from a sign-up
--     that names no team; from before this section) is moved as before: an
--     account into any team, the club's own first; a name into another
--     club's.
--
-- A waiting sign-up carries its team in game_registrations.session_team_id,
-- the column a seated one carries its team in. No table and no column is new.
-- What the functions answer keeps "team_id" for a seat alone, as the released
-- pages read it; the team a waiter waits for is "waiting_team_id".
--
-- A name without an account still takes a place, and now waits, only in
-- another club's team: sign_up_by_name (0013) is not in this section and
-- refuses the club's own teams before a seat is asked for. Admins add, move
-- and seat anyone as before; their functions are not in this section either.

-- The team in which a waiter would be seated now, or null while there is no
-- place for them. `p_team` is the team the waiter asked for:
--   * another club's team: that team, when it has a free place;
--   * one of the club's own: that team when it has a free place, else another
--     of the club's own that has one, the one with the most room first; never
--     for a name without an account;
--   * none: the team 0013 gives a player of that kind.
-- Volatile on purpose: it is asked again after each place is given.
create function public.session_wait_seat(p_session uuid, p_team uuid, p_named boolean) returns uuid
language sql volatile security definer set search_path = '' as $$
  select case
    when asked.id is null then public.session_team_for(p_session, p_named)
    when asked.outside then (
      select t.id from public.session_teams t
       where t.id = asked.id
         and (select count(*) from public.game_registrations r
               where r.session_team_id = t.id and r.status = 'registered'
                 and r.participation in ('player','keeper')) < t.capacity)
    when p_named then null
    else (
      select t.id
        from public.session_teams t
       cross join lateral (select count(*) as taken from public.game_registrations r
                            where r.session_team_id = t.id and r.status = 'registered'
                              and r.participation in ('player','keeper')) held
       where t.game_id = p_session and not t.outside and held.taken < t.capacity
       order by (t.id <> asked.id), t.capacity - held.taken desc, t.slot, t.created_at, t.id
       limit 1)
  end
  from (select p_team as team) given
  left join public.session_teams asked on asked.id = given.team and asked.game_id = p_session
$$;
revoke all on function public.session_wait_seat(uuid, uuid, boolean) from public, anon, authenticated;

-- A waiter's number in the line they stand in: one more than the waiters
-- before them who wait for the same places.
--   * a waiter of another club's team: that team's waiters, and those without
--     a team, who may take its place too;
--   * a waiter of one of the club's own teams: the waiters of any of the
--     club's own, and the accounts without a team;
--   * a waiter without a team: every waiter before them, as before this
--     section.
-- Null for a sign-up that is not waiting.
create function public.session_wait_position(p_registration uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select case when r.status = 'waitlisted' then (
    select count(*)::integer + 1
      from public.game_registrations w
      left join public.session_teams theirs on theirs.id = w.session_team_id
     where w.game_id = r.game_id and w.status = 'waitlisted'
       and w.participation in ('player','keeper')
       and (w.registered_at, w.id) < (r.registered_at, r.id)
       and case
             when mine.id is null then true
             when mine.outside then theirs.id is null or theirs.id = mine.id
             else (theirs.id is not null and not theirs.outside)
               or (theirs.id is null and not exists (
                     select 1 from public.session_guests sg where sg.player_id = w.player_id))
           end) end
    from public.game_registrations r
    left join public.session_teams mine on mine.id = r.session_team_id
   where r.id = p_registration
$$;
revoke all on function public.session_wait_position(uuid) from public, anon, authenticated;

-- Move one waiter in. The body is the released one of 0013 up to the part for
-- a session with teams, and after it. In that part each waiter is asked where
-- they would sit now, the earliest first; the first one who has a place is
-- moved into it.
create or replace function public.promote_from_waitlist(p_game uuid)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare cap int; taken int; promoted uuid; game_status text; queue_enabled boolean;
  waiter record; target uuid;
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'registration_requires_read_committed' using errcode = '0A000';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_game::text, 0));

  select capacity, status, waitlist_enabled into cap, game_status, queue_enabled
    from public.games where id = p_game;
  if not found or cap is null or not queue_enabled
     or game_status not in ('published','reg_closed') then
    return null;
  end if;

  select count(*) into taken
    from public.game_registrations
   where game_id = p_game and status = 'registered'
     and participation in ('player','keeper');

  if taken >= cap then
    return null;
  end if;

  -- In a session with teams a free place is a place in a team (0013). New in 0024: a waiter
  -- waits for a team, and is moved in when there is a place where they wait.
  if exists (select 1 from public.session_teams t where t.game_id = p_game) then
    perform public.session_fill_teams(p_game);
    for waiter in
      select r.id, r.session_team_id,
             exists (select 1 from public.session_guests sg where sg.player_id = r.player_id) as named
        from public.game_registrations r
       where r.game_id = p_game and r.status = 'waitlisted'
         and r.participation in ('player','keeper')
       order by r.registered_at, r.id
       for update of r skip locked
    loop
      target := public.session_wait_seat(p_game, waiter.session_team_id, waiter.named);
      if target is not null then
        update public.game_registrations
           set status = 'registered', session_team_id = target
         where id = waiter.id and game_id = p_game and status = 'waitlisted'
           and participation in ('player','keeper')
        returning id into promoted;
        return promoted;
      end if;
    end loop;
    return null;
  end if;

  select id into promoted from public.game_registrations
   where game_id = p_game and status = 'waitlisted'
     and participation in ('player','keeper')
   order by registered_at, id
   limit 1 for update skip locked;

  if promoted is not null then
    update public.game_registrations set status = 'registered'
     where id = promoted and game_id = p_game and status = 'waitlisted'
       and participation in ('player','keeper')
    returning id into promoted;
  end if;

  return promoted;   -- caller (or a notification trigger) tells the player
end $$;

-- Take a place, or a place in a line. The body is the released one of 0006
-- with three parts new: a waiter who asks for another team; a sign-up for a
-- team that has no place; and, after a seated player has moved to another
-- team, the place that was left is offered to whoever waits for it.
create or replace function public.session_seat(p_session uuid, p_player uuid, p_team uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare game public.games; player public.players; existing public.game_registrations;
  team public.session_teams; saved_id uuid; taken integer; team_taken integer;
  next_status text; chosen uuid; has_teams boolean; named boolean; seat_team uuid; was_outside boolean;
begin
  game := public.session_game(p_session);
  has_teams := exists (select 1 from public.session_teams t where t.game_id = p_session);
  if p_team is not null then
    select t.* into team from public.session_teams t where t.id = p_team and t.game_id = p_session;
    if not found then
      raise exception 'session_invalid' using errcode = '22023';
    end if;
  end if;
  named := exists (select 1 from public.session_guests sg where sg.player_id = p_player);
  select r.* into existing from public.game_registrations r
   where r.game_id = p_session and r.player_id = p_player for update;
  -- New in 0024: a waiter who asks for another team. Whoever waits already comes first; the
  -- waiter is then read again, since the line may just have moved them in.
  if existing.id is not null and existing.status = 'waitlisted' and p_team is not null
     and existing.session_team_id is distinct from p_team then
    if public.session_sign_up_open(p_session) is not true then
      raise exception 'session_closed' using errcode = 'P0001';
    end if;
    while public.promote_from_waitlist(p_session) is not null loop
      null;
    end loop;
    select r.* into existing from public.game_registrations r where r.id = existing.id for update;
    if existing.status = 'waitlisted' then
      -- Seated only while the session itself has room, as a newcomer is.
      select count(*) into taken from public.game_registrations r
       where r.game_id = p_session and r.status = 'registered'
         and r.participation in ('player','keeper');
      seat_team := case when game.capacity is null or taken < game.capacity
                        then public.session_wait_seat(p_session, p_team, named) end;
      if seat_team is not null then
        update public.game_registrations r set status = 'registered', session_team_id = seat_team
         where r.id = existing.id;
      else
        -- Another line. The place in it is kept where the old wait was for these places too
        -- (no team, or both teams the club's own); otherwise the waiter joins at its end.
        select t.outside into was_outside from public.session_teams t where t.id = existing.session_team_id;
        update public.game_registrations r set session_team_id = p_team,
            registered_at = case when existing.session_team_id is null
                                   or (was_outside is false and team.outside is false)
                                 then r.registered_at else clock_timestamp() end
         where r.id = existing.id;
      end if;
      return existing.id;
    end if;
  end if;
  if existing.id is not null and existing.status in ('registered','waitlisted') then
    if existing.status = 'registered' and p_team is not null
       and existing.session_team_id is distinct from p_team then
      if public.session_sign_up_open(p_session) is not true then
        raise exception 'session_closed' using errcode = 'P0001';
      end if;
      select count(*) into team_taken from public.game_registrations r
       where r.session_team_id = p_team and r.status = 'registered'
         and r.participation in ('player','keeper');
      if team_taken >= team.capacity then
        raise exception 'session_team_full' using errcode = 'P0001';
      end if;
      update public.game_registrations r set session_team_id = p_team where r.id = existing.id;
      -- New in 0024: the place that was left may be one that somebody waits for.
      while public.promote_from_waitlist(p_session) is not null loop
        null;
      end loop;
    end if;
    return existing.id;
  end if;
  if public.session_sign_up_open(p_session) is not true then
    raise exception 'session_closed' using errcode = 'P0001';
  end if;
  -- People already waiting come first: fill any free place from the queue
  -- before this caller is counted, so a newcomer cannot jump it.
  while public.promote_from_waitlist(p_session) is not null loop
    null;
  end loop;
  perform public.session_fill_teams(p_session);
  if game.capacity is null then
    next_status := 'registered';
  else
    select count(*) into taken from public.game_registrations r
     where r.game_id = p_session and r.status = 'registered'
       and r.participation in ('player','keeper') and r.player_id <> p_player;
    if taken < game.capacity then
      next_status := 'registered';
    elsif game.waitlist_enabled then
      next_status := 'waitlisted';
    else
      raise exception 'session_full' using errcode = 'P0001';
    end if;
  end if;
  -- New in 0024: a sign-up that names a team is seated where a waiter for that team would be
  -- seated now. With no place there it joins the team's line, though the session may have
  -- room elsewhere; where the session keeps no waitlist it is refused as before.
  if p_team is not null then
    seat_team := case when next_status = 'registered'
                      then public.session_wait_seat(p_session, p_team, named) end;
    if seat_team is not null then
      chosen := seat_team;
    elsif game.waitlist_enabled then
      next_status := 'waitlisted';
      chosen := p_team;
    else
      raise exception 'session_team_full' using errcode = 'P0001';
    end if;
  end if;
  select pl.* into player from public.players pl where pl.id = p_player;
  if existing.id is null then
    insert into public.game_registrations as r (game_id, player_id, status, participation,
      jersey_number, positions, registered_by, registered_at, session_team_id)
    values (p_session, p_player, next_status, 'player', player.preferred_number,
      player.default_positions, auth.uid(), clock_timestamp(), chosen)
    returning r.id into saved_id;
  else
    update public.game_registrations r set status = next_status, participation = 'player',
        jersey_number = player.preferred_number, positions = player.default_positions,
        attendance = 'unknown', checked_in_at = null, checked_in_by = null,
        registered_by = auth.uid(), registered_at = clock_timestamp(),
        cancelled_at = null, late_cancel = false, session_team_id = chosen
     where r.id = existing.id
    returning r.id into saved_id;
  end if;
  if has_teams and next_status = 'registered' and chosen is null then
    perform public.session_fill_teams(p_session);
  end if;
  return saved_id;
end $$;

-- What a sign-up call answers. New in 0024: the number is the one in the
-- waiter's own line, and "waiting_team_id" names the team that is waited for.
-- "team_id" stays the team of a seat.
create or replace function public.session_sign_up_result(p_registration uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('player_id', r.player_id, 'status', r.status,
    'waitlist_position', public.session_wait_position(r.id),
    'team_id', case when r.status = 'registered' then r.session_team_id end,
    'waiting_team_id', case when r.status = 'waitlisted' then r.session_team_id end,
    'late_cancel', r.late_cancel)
  from public.game_registrations r where r.id = p_registration
$$;

-- The viewer's own sign-ups in a session. The same two additions.
create or replace function public.session_my_sign_ups(p_session uuid, p_device_hash text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'player_id', r.player_id, 'display_name', pl.display_name, 'status', r.status,
      'waitlist_position', public.session_wait_position(r.id),
      'team_id', case when r.status = 'registered' then r.session_team_id end,
      'waiting_team_id', case when r.status = 'waitlisted' then r.session_team_id end,
      'attendance', r.attendance)
    order by pl.display_name, pl.id), '[]'::jsonb)
  from public.game_registrations r join public.players pl on pl.id = r.player_id
  where r.game_id = p_session and r.status in ('registered','waitlisted')
    and ((auth.uid() is not null
          and (pl.account_id = auth.uid() or pl.guardian_account_id = auth.uid()))
      or (p_device_hash is not null and exists (select 1 from public.session_guests sg
           where sg.player_id = pl.id and sg.device_hash = p_device_hash)))
$$;

-- A session's page. The body is the released one of 0010 with two additions:
-- each name on the waitlist carries the team that is waited for ("team_id",
-- null without one), and the organisers' roster carries it for a waiter as
-- "waiting_team_id". Nothing else differs, and its privileges stay as 0006
-- left them.
create or replace function public.session_detail(p_session uuid, p_device text default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare game public.games; staff boolean; attendees jsonb; waitlist jsonb; roster jsonb;
  phone_hash text := public.session_device_hash(p_device);
begin
  if p_session is null or (p_device is not null and phone_hash is null) then
    raise exception 'session_invalid' using errcode = '22023';
  end if;
  game := public.session_game(p_session);
  staff := auth.uid() is not null and (public.is_admin() or public.manages_game(p_session));
  select coalesce(jsonb_agg(jsonb_build_object('display_name', pl.display_name,
      'jersey_number', r.jersey_number, 'participation', r.participation,
      'team_id', r.session_team_id, 'photo_url', public.list_player_photo(pl.avatar, pl.photo_url),
      'chinese_name', pl.chinese_name)
      order by r.registered_at, r.id), '[]'::jsonb) into attendees
    from public.game_registrations r join public.players pl on pl.id = r.player_id
   where r.game_id = p_session and r.status = 'registered'
     and r.participation in ('player','keeper');
  select coalesce(jsonb_agg(jsonb_build_object('display_name', pl.display_name, 'photo_url', public.list_player_photo(pl.avatar, pl.photo_url),
      'chinese_name', pl.chinese_name, 'team_id', r.session_team_id)
      order by r.registered_at, r.id), '[]'::jsonb) into waitlist
    from public.game_registrations r join public.players pl on pl.id = r.player_id
   where r.game_id = p_session and r.status = 'waitlisted'
     and r.participation in ('player','keeper');
  if staff then
    select coalesce(jsonb_agg(jsonb_build_object('player_id', r.player_id,
        'display_name', pl.display_name, 'jersey_number', r.jersey_number,
        'positions', r.positions, 'participation', r.participation, 'status', r.status,
        'attendance', r.attendance, 'late_cancel', r.late_cancel,
        'registered_at', r.registered_at, 'billable', pl.payer_account_id is not null,
        'team_id', case when r.status = 'registered' then r.session_team_id end,
        'waiting_team_id', case when r.status = 'waitlisted' then r.session_team_id end,
        'photo_url', public.list_photo_url(pl.photo_url))
        order by r.registered_at, r.id), '[]'::jsonb) into roster
      from public.game_registrations r join public.players pl on pl.id = r.player_id
     where r.game_id = p_session;
  end if;
  return jsonb_build_object('session', public.session_summary(p_session),
    'viewer', jsonb_build_object('signed_in', auth.uid() is not null, 'can_check_in', staff,
      'is_admin', auth.uid() is not null and public.is_admin()),
    'my_sign_ups', public.session_my_sign_ups(p_session, phone_hash),
    'players', public.session_my_players(phone_hash),
    'attendees', attendees, 'waitlist', waitlist, 'roster', roster);
end $$;

-- =====================================================================
-- 32. THE DATABASE STARTS THE SITE'S BUILD FOR A PUBLISHED ALBUM  (the owner's report of 2026-12-13 — additive after 0024)
-- =====================================================================

-- A published album is in the gallery at once: the gallery reads it from
-- here when a page is opened. What is built with the site waits for the
-- site's next build: the album's card in the news, the link from its
-- game's result, its own page with the title and cover a chat app shows
-- for a link, its line in the sitemap. The site is built on every push
-- and on a schedule, and GitHub runs that schedule hours late: on
-- 2026-12-13 two albums were published at 01:33 and the build before was
-- of 21:59; that weekend's builds, hourly by the schedule, came 7 to 9
-- hours apart.
--
-- So the database starts the build itself when what the site writes of
-- a published album changes: it is published or taken down, deleted, or
-- its folder, title, competition, day, cover or credit changes.
--   * The address is in the one row of gallery_site_build. The token is
--     the one that starts the importer (section 30), from the Vault.
--     Neither is in this file, no API role can read either, and no
--     function hands the token out.
--   * Until both are set, nothing is sent, and an album waits for the
--     next build, as before.
--   * A change to an album never fails because of this. A request that
--     is not answered, or is refused, is written down, and nothing more.
--   * A build that was started less than a minute ago has not read the
--     albums yet (it runs the site's tests first): it will read this
--     change too, and is not asked for again. Nor is a build asked for
--     while another change is asking at that moment.
-- An album's photos are not in this: the number of photos the news names
-- follows at the next build of any kind.
create table public.gallery_site_build (
  only_row   boolean primary key default true check (only_row),
  url        text not null check (url ~ '^https?://[!-~]+$' and char_length(url) <= 300),
  ref        text not null default 'main' check (ref ~ '^[A-Za-z0-9._/-]{1,100}$'),
  asked_at   timestamptz,
  answered   integer check (answered between 0 and 999),
  updated_at timestamptz not null default now()
);
alter table public.gallery_site_build enable row level security;
revoke all on table public.gallery_site_build from public, anon, authenticated;

-- Start the site's build. Null when nothing is sent: no address or no
-- token is set, another change is asking at this moment, or a build was
-- started less than a minute ago. Else the HTTP status of the answer,
-- and 0 when there was none. It raises nothing.
create function public.gallery_site_build_start() returns integer
language plpgsql security definer set search_path = '' as $$
declare target public.gallery_site_build; secret text; answer integer;
begin
  select t.* into target from public.gallery_site_build t for update skip locked;
  if not found then
    return null;
  end if;
  if target.answered between 200 and 299 and target.asked_at > now() - interval '60 seconds' then
    return null;
  end if;
  select v.decrypted_secret into secret from vault.decrypted_secrets v where v.name = 'calblue_gallery_import_trigger_token';
  if secret is null or secret = '' then
    return null;
  end if;
  begin
    perform gallery_http.http_set_curlopt('CURLOPT_TIMEOUT_MS', '4000');
    select h.status into answer
      from gallery_http.http(('POST', target.url,
             array[gallery_http.http_header('Authorization', 'Bearer ' || secret),
                   gallery_http.http_header('Accept', 'application/vnd.github+json'),
                   gallery_http.http_header('X-GitHub-Api-Version', '2022-11-28'),
                   gallery_http.http_header('User-Agent', 'calblue-gallery-site-build')],
             'application/json', jsonb_build_object('ref', target.ref)::text)::gallery_http.http_request) h;
  exception when others then
    answer := 0;
  end;
  answer := coalesce(answer, 0);
  update public.gallery_site_build t set asked_at = now(), answered = answer where t.only_row;
  return answer;
exception when others then
  return 0;
end $$;

-- What the two triggers below run. It starts the build and lets the
-- album's change stand, whatever becomes of the request.
create function public.gallery_album_site_build() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public.gallery_site_build_start();
  return null;
exception when others then
  return null;
end $$;

revoke all on function public.gallery_site_build_start() from public, anon, authenticated;
revoke all on function public.gallery_album_site_build() from public, anon, authenticated;

-- An album a photographer added, public before the change or after it,
-- of which something the site writes is no longer the same.
create trigger gallery_albums_site_build after update on public.gallery_albums
  for each row when (not new.legacy and (old.published_at is not null or new.published_at is not null)
                     and (old.slug, old.title, old.competition, old.played_on, old.cover_number, old.credit, old.published_at is null)
                         is distinct from (new.slug, new.title, new.competition, new.played_on, new.cover_number, new.credit, new.published_at is null))
  execute function public.gallery_album_site_build();
create trigger gallery_albums_site_build_deleted after delete on public.gallery_albums
  for each row when (not old.legacy and old.published_at is not null)
  execute function public.gallery_album_site_build();

-- =====================================================================
-- 33. AN ADMIN CHANGES A PRESET  (the owner's ask of 2026-12-14 — additive after 0025)
-- =====================================================================

-- A preset could be kept from a session, replaced by another session under
-- its name, and deleted. To change one thing in it (a limit, a team, the
-- time) an admin started a draft from it, saved the draft, and kept the
-- draft as the preset again. This section adds the one call that changes a
-- preset where it stands.
--
--   * Only an admin, as for every call on presets.
--   * Only as the caller last saw it (its updated_at), like every change to
--     a session: two admins do not overwrite each other without knowing.
--   * The details are a session's details as save_pickup_game takes them,
--     and the two parsers of a session check them
--     (validate_pickup_game_details, session_team_details). What the preset
--     keeps of them is worked out as save_session_preset works it out from a
--     stored session: the weekday and the clock of the kick-off in the
--     session's time zone, the other times as minutes from the kick-off, and
--     each team's name, limit and whether another club brings it. With teams
--     the limit is the sum of theirs, as a session's is.
--   * The preset becomes what the details say, whole: the type and the teams
--     must be given. A preset keeps no date, no fee and no opponent: details
--     that carry a fee or an opponent are refused, not dropped.
--   * The name may change with the rest. A name another preset has is
--     refused, whatever its capitals.
--
-- No session is read or written. The preset keeps its id, who made it and
-- when.
-- Errors: preset_forbidden 42501, preset_invalid 22023 (pickup_invalid 22023
-- from the parsers), preset_conflict P0001 (changed since it was read),
-- preset_missing P0001, preset_exists P0001.
create function public.update_session_preset(p_preset uuid, p_expected_updated_at timestamptz, p_name text, p_details jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare label text := btrim(coalesce(p_name, '')); details public.games; kick_off timestamp;
  squads jsonb; team_total integer; gather numeric; lasting numeric; opens numeric; closes numeric;
  affected integer;
begin
  if auth.uid() is null or public.is_admin() is not true then
    raise exception 'preset_forbidden' using errcode = '42501';
  end if;
  if p_preset is null or p_expected_updated_at is null or not isfinite(p_expected_updated_at)
     or extract(year from p_expected_updated_at at time zone 'UTC') not between 1 and 9999
     or char_length(label) not between 1 and 60 or label ~ '[[:cntrl:]]'
     or jsonb_typeof(p_details) is distinct from 'object'
     or not (p_details ?& array['game_type','teams'])
     or p_details ? 'fee_override'
     or (p_details ? 'opponent' and jsonb_typeof(p_details -> 'opponent') <> 'null') then
    raise exception 'preset_invalid' using errcode = '22023';
  end if;
  details := public.validate_pickup_game_details(p_details);
  if details.team_id is not null and not exists (
      select 1 from public.teams t join public.clubs c on c.id = t.club_id
       where t.id = details.team_id and c.is_us) then
    raise exception 'preset_invalid' using errcode = '22023';
  end if;
  -- The teams: none is a session's own team (no id), and no two share a name.
  if exists (select 1 from public.session_team_details(p_details -> 'teams') d where d.id is not null)
     or (select count(*) <> count(distinct lower(d.name))
           from public.session_team_details(p_details -> 'teams') d) then
    raise exception 'preset_invalid' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('name', d.name, 'capacity', d.capacity,
             'outside', coalesce((listed.item ->> 'outside')::boolean, false)) order by d.slot), '[]'::jsonb),
         sum(d.capacity)::integer
    into squads, team_total
    from public.session_team_details(p_details -> 'teams') d
    join jsonb_array_elements(case when jsonb_typeof(p_details -> 'teams') = 'array'
                                   then p_details -> 'teams' else '[]'::jsonb end)
         with ordinality as listed(item, place) on listed.place = d.slot;
  kick_off := details.start_time at time zone details.timezone;
  gather := round(extract(epoch from (details.start_time - details.gather_time)) / 60);
  lasting := round(extract(epoch from (details.end_time - details.start_time)) / 60);
  opens := round(extract(epoch from (details.start_time - details.registration_opens_at)) / 60);
  closes := round(extract(epoch from (details.start_time - details.registration_closes_at)) / 60);
  -- What the app reads back: no time further than 5,000,000 minutes from the kick-off.
  if greatest(abs(gather), abs(lasting), abs(opens), abs(closes)) > 5000000 then
    raise exception 'preset_invalid' using errcode = '22023';
  end if;
  begin
    update public.session_presets p
       set name = label, game_type = details.game_type, team_id = details.team_id, venue_id = details.venue_id,
           title = details.title, field_label = details.field_label, timezone = details.timezone,
           weekday = extract(isodow from kick_off)::smallint, start_clock = date_trunc('minute', kick_off)::time,
           gather_minutes = gather::integer, duration_minutes = lasting::integer,
           opens_minutes = opens::integer, closes_minutes = closes::integer,
           capacity = coalesce(team_total, details.capacity), kit_color = details.kit_color, notes = details.notes,
           teams = squads, address = details.address
     where p.id = p_preset and p.updated_at = p_expected_updated_at;
    get diagnostics affected = row_count;
  exception when unique_violation then
    raise exception 'preset_exists' using errcode = 'P0001';
  end;
  if affected <> 1 then
    if exists (select 1 from public.session_presets p where p.id = p_preset) then
      raise exception 'preset_conflict' using errcode = 'P0001';
    end if;
    raise exception 'preset_missing' using errcode = 'P0001';
  end if;
  return public.session_preset_json(p_preset);
end $$;

revoke all on function public.update_session_preset(uuid, timestamptz, text, jsonb) from public, anon, authenticated;
grant execute on function public.update_session_preset(uuid, timestamptz, text, jsonb) to authenticated;

-- =====================================================================
-- 34. PERSONAL LEAVE FROM A SESSION  (additive after 0026)
-- =====================================================================

-- Current leave only, never backfilled. A registration is unique per game
-- and player. Keep the reason off the registration, views and audit rows.
-- The snapshot survives team changes; nobody can fetch this table via the API.
create table public.session_leaves (
  registration_id uuid primary key references public.game_registrations(id) on delete cascade,
  reason          text not null check (char_length(reason) between 1 and 120),
  cancelled_at    timestamptz not null default clock_timestamp(),
  team_name       text
);
alter table public.session_leaves enable row level security;
revoke all on table public.session_leaves from public, anon, authenticated, service_role;

-- 0003 also allows direct registration DML. Require checked RPCs for session
-- membership, including an admin changing a player to a non-playing role.
-- Fail closed if RLS hides the game. Other fixtures still use 0003's rules.
create function public.guard_session_membership() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if current_user is distinct from pg_catalog.pg_get_userbyid(
      (select relowner from pg_catalog.pg_class where oid = tg_relid))
     and not exists (select 1 from public.games g where g.id = new.game_id
                       and g.game_type in ('league','tournament','cup')) then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger greg_session_membership before insert or update of status, participation, cancelled_at, late_cancel
  on public.game_registrations for each row execute function public.guard_session_membership();
revoke all on function public.guard_session_membership() from public, anon, authenticated;

-- All routes back onto a list (including admin additions) forget the leave.
-- Also reject an unrecorded personal withdrawal at the transition itself,
-- even from a definer call that was already in flight during the upgrade.
create function public.sync_session_leave() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.status = 'cancelled' then
    delete from public.session_leaves where registration_id = old.id;
  elsif new.status = 'cancelled'
      and exists (select 1 from public.games g where g.id = new.game_id
                    and g.game_type in ('pickup','training','friendly'))
      and not exists (select 1 from public.session_leaves l where l.registration_id = new.id)
      and (public.is_admin() is not true or public.owns_player(new.player_id)) then
    raise exception 'session_invalid_reason' using errcode = '22023';
  end if;
  return null;
end $$;
create trigger greg_session_leave after update of status on public.game_registrations
  for each row when (old.status is distinct from new.status) execute function public.sync_session_leave();
revoke all on function public.sync_session_leave() from public, anon, authenticated;

-- Close both old personal paths in the very same transaction. Keep the
-- signed-in RPC only for administrative removal of someone else's player.
drop function public.cancel_sign_up_by_name(uuid, text, uuid);
create or replace function public.cancel_session_sign_up(p_session uuid, p_player uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or public.is_admin() is not true then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  if p_session is null or p_player is null then
    raise exception 'session_invalid' using errcode = '22023';
  end if;
  perform public.lock_billing();
  if not exists (select 1 from public.profiles p where p.id = auth.uid())
     or public.owns_player(p_player) then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_session::text, 0));
  return public.session_unseat(p_session, p_player);
end $$;

-- Null device selects account authority, never a fallback for bad phone
-- proof. Trim Unicode White_Space plus BOM and zero-width space explicitly:
-- the database locale's space class need not even recognise a full-width space.
create function public.leave_session(p_session uuid, p_player uuid, p_reason text, p_device text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare existing public.game_registrations; phone_hash text := public.session_device_hash(p_device);
  spaces constant text := U&'\0009\000A\000B\000C\000D\0020\0085\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\200B\2028\2029\202F\205F\3000\FEFF';
  cleaned text := btrim(p_reason, spaces);
begin
  if cleaned is null or char_length(cleaned) not between 1 and 120
     or translate(cleaned, spaces || U&'\200C\200D\2060', '') = '' then
    raise exception 'session_invalid_reason' using errcode = '22023';
  end if;
  if p_session is null or p_player is null or (p_device is not null and phone_hash is null) then
    raise exception 'session_invalid' using errcode = '22023';
  end if;
  perform public.lock_billing();
  if auth.uid() is not null and not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_session::text, 0));
  perform public.session_game(p_session);
  if p_device is null then
    if public.can_register_player(p_player) is not true then
      raise exception 'session_forbidden' using errcode = '42501';
    end if;
  elsif not exists (select 1 from public.session_guests sg
      where sg.player_id = p_player and sg.device_hash = phone_hash) then
    raise exception 'session_forbidden' using errcode = '42501';
  end if;
  select r.* into existing from public.game_registrations r
   where r.game_id = p_session and r.player_id = p_player for update;
  if not found or existing.participation not in ('player','keeper') then
    raise exception 'session_conflict' using errcode = 'P0001';
  end if;
  if existing.status = 'cancelled' then
    -- Retry only an actual personal leave, never a legacy or staff cancellation.
    if not exists (select 1 from public.session_leaves l where l.registration_id = existing.id) then
      raise exception 'session_conflict' using errcode = 'P0001';
    end if;
  else
    -- Capture either the seat or the requested team before unseat clears it.
    -- Any attendance, window or billing refusal rolls back this insert too.
    insert into public.session_leaves(registration_id, reason, team_name)
    values (existing.id, cleaned, (select t.name from public.session_teams t
                                   where t.id = existing.session_team_id and t.game_id = p_session));
  end if;
  return public.session_unseat(p_session, p_player);
end $$;
revoke all on function public.leave_session(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.leave_session(uuid, uuid, text, text) to anon, authenticated;

-- The page of 0024 with one more list. Compute ownership once, using the
-- same account, guardian and device proof that supplies the viewer's players.
create or replace function public.session_detail(p_session uuid, p_device text default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare game public.games; staff boolean; attendees jsonb; waitlist jsonb; roster jsonb;
  phone_hash text := public.session_device_hash(p_device);
  players jsonb; mine uuid[]; can_view boolean; leaves jsonb;
begin
  if p_session is null or (p_device is not null and phone_hash is null) then
    raise exception 'session_invalid' using errcode = '22023';
  end if;
  game := public.session_game(p_session);
  staff := auth.uid() is not null and (public.is_admin() or public.manages_game(p_session));
  players := public.session_my_players(phone_hash);
  mine := array(select (p.value ->> 'id')::uuid from jsonb_array_elements(players) p);
  can_view := staff or exists (
    select 1 from public.game_registrations r
     where r.game_id = p_session and r.player_id = any(mine) and r.participation in ('player','keeper')
       and (r.status in ('registered','waitlisted') or (r.status = 'cancelled' and exists (
         select 1 from public.session_leaves l where l.registration_id = r.id))));
  select coalesce(jsonb_agg(jsonb_build_object('display_name', pl.display_name,
      'chinese_name', pl.chinese_name, 'photo_url', public.list_player_photo(pl.avatar, pl.photo_url),
      'player_id', case when staff or r.player_id = any(mine) then r.player_id end,
      'team_name', case when staff or r.player_id = any(mine) then l.team_name end,
      'reason', case when can_view then l.reason end,
      'cancelled_at', case when can_view then l.cancelled_at end)
      order by l.cancelled_at desc, r.id), '[]'::jsonb) into leaves
    from public.game_registrations r join public.session_leaves l on l.registration_id = r.id
    join public.players pl on pl.id = r.player_id
   where r.game_id = p_session and r.status = 'cancelled' and r.participation in ('player','keeper');
  select coalesce(jsonb_agg(jsonb_build_object('display_name', pl.display_name,
      'jersey_number', r.jersey_number, 'participation', r.participation,
      'team_id', r.session_team_id, 'photo_url', public.list_player_photo(pl.avatar, pl.photo_url),
      'chinese_name', pl.chinese_name)
      order by r.registered_at, r.id), '[]'::jsonb) into attendees
    from public.game_registrations r join public.players pl on pl.id = r.player_id
   where r.game_id = p_session and r.status = 'registered'
     and r.participation in ('player','keeper');
  select coalesce(jsonb_agg(jsonb_build_object('display_name', pl.display_name, 'photo_url', public.list_player_photo(pl.avatar, pl.photo_url),
      'chinese_name', pl.chinese_name, 'team_id', r.session_team_id)
      order by r.registered_at, r.id), '[]'::jsonb) into waitlist
    from public.game_registrations r join public.players pl on pl.id = r.player_id
   where r.game_id = p_session and r.status = 'waitlisted'
     and r.participation in ('player','keeper');
  if staff then
    select coalesce(jsonb_agg(jsonb_build_object('player_id', r.player_id,
        'display_name', pl.display_name, 'jersey_number', r.jersey_number,
        'positions', r.positions, 'participation', r.participation, 'status', r.status,
        'attendance', r.attendance, 'late_cancel', r.late_cancel,
        'registered_at', r.registered_at, 'billable', pl.payer_account_id is not null,
        'team_id', case when r.status = 'registered' then r.session_team_id end,
        'waiting_team_id', case when r.status = 'waitlisted' then r.session_team_id end,
        'photo_url', public.list_photo_url(pl.photo_url))
        order by r.registered_at, r.id), '[]'::jsonb) into roster
      from public.game_registrations r join public.players pl on pl.id = r.player_id
     where r.game_id = p_session;
  end if;
  return jsonb_build_object('session', public.session_summary(p_session),
    'viewer', jsonb_build_object('signed_in', auth.uid() is not null, 'can_check_in', staff,
      'is_admin', auth.uid() is not null and public.is_admin()),
    'my_sign_ups', public.session_my_sign_ups(p_session, phone_hash),
    'players', players, 'leaves', leaves, 'can_view_leave_reasons', can_view,
    'attendees', attendees, 'waitlist', waitlist, 'roster', roster);
end $$;
