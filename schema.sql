-- =============================================================================
-- Stride — Cloud Multi-User PostgreSQL Schema & Row Level Security (RLS)
-- Execute this script in your Supabase Dashboard -> SQL Editor
-- =============================================================================

-- Enable pgcrypto / uuid generation if not already active
create extension if not exists "pgcrypto";

-- =============================================================================
-- 1. Shared updated_at Trigger Function
-- =============================================================================

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- =============================================================================
-- 2. Profiles Table
-- =============================================================================

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

-- =============================================================================
-- 3. Challenges Table
-- =============================================================================

create table if not exists public.challenges (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  challenge_name text not null check (char_length(trim(challenge_name)) >= 2 and char_length(challenge_name) <= 120),
  description text not null default '',
  start_date date not null,
  end_date date not null,
  duration integer not null check (duration >= 1 and duration <= 1095),
  category text not null default 'Personal Growth',
  icon text not null default '🎯',
  image text not null default '',
  status text not null default 'active' check (status in ('active', 'paused', 'completed', 'upcoming')),
  is_paused boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint chk_challenges_dates check (end_date >= start_date)
);

create index if not exists idx_challenges_user_id on public.challenges(user_id);
create index if not exists idx_challenges_user_created on public.challenges(user_id, created_at desc);

drop trigger if exists trg_challenges_updated_at on public.challenges;
create trigger trg_challenges_updated_at
  before update on public.challenges
  for each row execute function public.set_updated_at();

-- =============================================================================
-- 4. Daily Completion Records Table
-- =============================================================================

create table if not exists public.daily_completions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  challenge_id uuid not null references public.challenges(id) on delete cascade,
  challenge_date date not null,
  day_number integer not null check (day_number >= 1),
  completion_status boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint uq_daily_completions_user_challenge_date unique (user_id, challenge_id, challenge_date)
);

create index if not exists idx_daily_completions_user_id on public.daily_completions(user_id);
create index if not exists idx_daily_completions_challenge_id on public.daily_completions(challenge_id);

drop trigger if exists trg_daily_completions_updated_at on public.daily_completions;
create trigger trg_daily_completions_updated_at
  before update on public.daily_completions
  for each row execute function public.set_updated_at();

-- =============================================================================
-- 5. Daily Reflections Table
-- =============================================================================

create table if not exists public.daily_reflections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  challenge_id uuid not null references public.challenges(id) on delete cascade,
  day_number integer not null check (day_number >= 1),
  challenge_date date not null,
  experience text not null default '',
  accomplishments text not null default '',
  difficulties text not null default '',
  lessons_learned text not null default '',
  difficulty_rating integer not null default 0 check (difficulty_rating >= 0 and difficulty_rating <= 5),
  mood text not null default '' check (mood in ('', '😞', '😕', '😐', '🙂', '😄')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint uq_daily_reflections_user_challenge_day unique (user_id, challenge_id, day_number)
);

create index if not exists idx_daily_reflections_user_id on public.daily_reflections(user_id);
create index if not exists idx_daily_reflections_challenge_id on public.daily_reflections(challenge_id);

drop trigger if exists trg_daily_reflections_updated_at on public.daily_reflections;
create trigger trg_daily_reflections_updated_at
  before update on public.daily_reflections
  for each row execute function public.set_updated_at();

-- =============================================================================
-- 6. User Preferences Table
-- =============================================================================

create table if not exists public.user_preferences (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  theme text not null default 'light' check (theme in ('light', 'dark')),
  migrated_local_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_user_preferences_updated_at on public.user_preferences;
create trigger trg_user_preferences_updated_at
  before update on public.user_preferences
  for each row execute function public.set_updated_at();

-- =============================================================================
-- 7. Automatic Profile & Preferences Creation on User Signup
-- =============================================================================

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, full_name)
  values (
    new.id,
    coalesce(nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''), split_part(coalesce(new.email, ''), '@', 1))
  )
  on conflict (id) do nothing;

  insert into public.user_preferences (user_id, theme)
  values (new.id, 'light')
  on conflict (user_id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- =============================================================================
-- 8. Row Level Security (RLS) Policies & Role Privileges
-- =============================================================================

-- Grant schema usage and table privileges to authenticated users.
-- RLS policies below enforce strict per-user ownership via auth.uid().
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on table
  public.profiles,
  public.challenges,
  public.daily_completions,
  public.daily_reflections,
  public.user_preferences
to authenticated;

alter table public.profiles enable row level security;
alter table public.challenges enable row level security;
alter table public.daily_completions enable row level security;
alter table public.daily_reflections enable row level security;
alter table public.user_preferences enable row level security;

-- Profiles: users can read/insert/update only their own profile
drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own"
  on public.profiles for select
  to authenticated
  using (auth.uid() = id);

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own"
  on public.profiles for insert
  to authenticated
  with check (auth.uid() = id);

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own"
  on public.profiles for update
  to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

drop policy if exists "profiles_delete_own" on public.profiles;
create policy "profiles_delete_own"
  on public.profiles for delete
  to authenticated
  using (auth.uid() = id);

-- Challenges: strict ownership by user_id = auth.uid()
drop policy if exists "challenges_select_own" on public.challenges;
create policy "challenges_select_own"
  on public.challenges for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "challenges_insert_own" on public.challenges;
create policy "challenges_insert_own"
  on public.challenges for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "challenges_update_own" on public.challenges;
create policy "challenges_update_own"
  on public.challenges for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "challenges_delete_own" on public.challenges;
create policy "challenges_delete_own"
  on public.challenges for delete
  to authenticated
  using (auth.uid() = user_id);

-- Daily Completions: verify user_id AND ownership of parent challenge
drop policy if exists "daily_completions_select_own" on public.daily_completions;
create policy "daily_completions_select_own"
  on public.daily_completions for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "daily_completions_insert_own" on public.daily_completions;
create policy "daily_completions_insert_own"
  on public.daily_completions for insert
  to authenticated
  with check (
    auth.uid() = user_id
    and exists (
      select 1 from public.challenges c
      where c.id = challenge_id and c.user_id = auth.uid()
    )
  );

drop policy if exists "daily_completions_update_own" on public.daily_completions;
create policy "daily_completions_update_own"
  on public.daily_completions for update
  to authenticated
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and exists (
      select 1 from public.challenges c
      where c.id = challenge_id and c.user_id = auth.uid()
    )
  );

drop policy if exists "daily_completions_delete_own" on public.daily_completions;
create policy "daily_completions_delete_own"
  on public.daily_completions for delete
  to authenticated
  using (auth.uid() = user_id);

-- Daily Reflections: verify user_id AND ownership of parent challenge
drop policy if exists "daily_reflections_select_own" on public.daily_reflections;
create policy "daily_reflections_select_own"
  on public.daily_reflections for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "daily_reflections_insert_own" on public.daily_reflections;
create policy "daily_reflections_insert_own"
  on public.daily_reflections for insert
  to authenticated
  with check (
    auth.uid() = user_id
    and exists (
      select 1 from public.challenges c
      where c.id = challenge_id and c.user_id = auth.uid()
    )
  );

drop policy if exists "daily_reflections_update_own" on public.daily_reflections;
create policy "daily_reflections_update_own"
  on public.daily_reflections for update
  to authenticated
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and exists (
      select 1 from public.challenges c
      where c.id = challenge_id and c.user_id = auth.uid()
    )
  );

drop policy if exists "daily_reflections_delete_own" on public.daily_reflections;
create policy "daily_reflections_delete_own"
  on public.daily_reflections for delete
  to authenticated
  using (auth.uid() = user_id);

-- User Preferences: strict ownership by user_id = auth.uid()
drop policy if exists "user_preferences_select_own" on public.user_preferences;
create policy "user_preferences_select_own"
  on public.user_preferences for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "user_preferences_insert_own" on public.user_preferences;
create policy "user_preferences_insert_own"
  on public.user_preferences for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "user_preferences_update_own" on public.user_preferences;
create policy "user_preferences_update_own"
  on public.user_preferences for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "user_preferences_delete_own" on public.user_preferences;
create policy "user_preferences_delete_own"
  on public.user_preferences for delete
  to authenticated
  using (auth.uid() = user_id);

-- =============================================================================
-- 9. Enable Supabase Realtime for Cross-Device Sync
-- =============================================================================

alter table public.challenges replica identity full;
alter table public.daily_completions replica identity full;
alter table public.daily_reflections replica identity full;
alter table public.user_preferences replica identity full;
alter table public.profiles replica identity full;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'challenges'
  ) then
    alter publication supabase_realtime add table public.challenges;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'daily_completions'
  ) then
    alter publication supabase_realtime add table public.daily_completions;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'daily_reflections'
  ) then
    alter publication supabase_realtime add table public.daily_reflections;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'user_preferences'
  ) then
    alter publication supabase_realtime add table public.user_preferences;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'profiles'
  ) then
    alter publication supabase_realtime add table public.profiles;
  end if;
end $$;
