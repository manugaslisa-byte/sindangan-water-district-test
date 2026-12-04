create table if not exists public.staff_profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  username text not null unique
    constraint staff_profiles_username_check
    check (username = lower(username) and username ~ '^[a-z0-9._-]{4,30}$'),
  full_name text not null,
  role text not null check (role in ('admin', 'cashier', 'reader', 'teller')),
  assigned_zones text[] not null default '{}',
  active boolean not null default true,
  password_changed_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.staff_profiles
  add column if not exists password_changed_at timestamptz;

alter table public.staff_profiles
  add column if not exists assigned_zones text[] not null default '{}';

alter table public.staff_profiles
  drop constraint if exists staff_profiles_username_check;

alter table public.staff_profiles
  add constraint staff_profiles_username_check
  check (username = lower(username) and username ~ '^[a-z0-9._-]{4,30}$');

alter table public.staff_profiles enable row level security;

drop policy if exists "staff can read their own profile" on public.staff_profiles;
create policy "staff can read their own profile"
  on public.staff_profiles
  for select
  to authenticated
  using (user_id = (select auth.uid()));

revoke all on table public.staff_profiles from anon, authenticated;
grant select on table public.staff_profiles to authenticated;
grant all on table public.staff_profiles to service_role;

create table if not exists public.billing_state (
  singleton boolean primary key default true check (singleton),
  payload jsonb not null,
  revision bigint not null default 1 check (revision > 0),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id)
);

alter table public.billing_state enable row level security;

revoke all on table public.billing_state from anon, authenticated;
grant all on table public.billing_state to service_role;

notify pgrst, 'reload schema';
