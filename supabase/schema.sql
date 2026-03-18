create extension if not exists "pgcrypto";

create table if not exists public.profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  email text,
  display_name text,
  avatar_url text,
  created_at timestamptz not null default timezone('utc'::text, now())
);

create table if not exists public.pomodoro_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  session_type text not null check (session_type in ('focus', 'shortBreak', 'longBreak')),
  duration_seconds integer not null check (duration_seconds > 0),
  completed_at timestamptz not null,
  created_at timestamptz not null default timezone('utc'::text, now())
);

create table if not exists public.pomodoro_settings (
  user_id uuid primary key references auth.users (id) on delete cascade,
  focus_seconds integer not null default 1500 check (focus_seconds > 0),
  short_break_seconds integer not null default 300 check (short_break_seconds > 0),
  long_break_seconds integer not null default 900 check (long_break_seconds > 0),
  updated_at timestamptz not null default timezone('utc'::text, now())
);

alter table public.profiles enable row level security;
alter table public.pomodoro_sessions enable row level security;
alter table public.pomodoro_settings enable row level security;

drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own"
on public.profiles for select
using (auth.uid() = user_id);

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own"
on public.profiles for insert
with check (auth.uid() = user_id);

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own"
on public.profiles for update
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

drop policy if exists "pomodoro_sessions_select_own" on public.pomodoro_sessions;
create policy "pomodoro_sessions_select_own"
on public.pomodoro_sessions for select
using (auth.uid() = user_id);

drop policy if exists "pomodoro_sessions_insert_own" on public.pomodoro_sessions;
create policy "pomodoro_sessions_insert_own"
on public.pomodoro_sessions for insert
with check (auth.uid() = user_id);

drop policy if exists "pomodoro_sessions_update_own" on public.pomodoro_sessions;
create policy "pomodoro_sessions_update_own"
on public.pomodoro_sessions for update
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

drop policy if exists "pomodoro_settings_select_own" on public.pomodoro_settings;
create policy "pomodoro_settings_select_own"
on public.pomodoro_settings for select
using (auth.uid() = user_id);

drop policy if exists "pomodoro_settings_insert_own" on public.pomodoro_settings;
create policy "pomodoro_settings_insert_own"
on public.pomodoro_settings for insert
with check (auth.uid() = user_id);

drop policy if exists "pomodoro_settings_update_own" on public.pomodoro_settings;
create policy "pomodoro_settings_update_own"
on public.pomodoro_settings for update
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (user_id, email, display_name, avatar_url)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name'),
    new.raw_user_meta_data ->> 'avatar_url'
  )
  on conflict (user_id) do update
  set
    email = excluded.email,
    display_name = coalesce(excluded.display_name, public.profiles.display_name),
    avatar_url = coalesce(excluded.avatar_url, public.profiles.avatar_url);

  insert into public.pomodoro_settings (user_id)
  values (new.id)
  on conflict (user_id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute procedure public.handle_new_user();
