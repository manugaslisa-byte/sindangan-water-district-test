create or replace function public.save_billing_state(
  p_payload jsonb,
  p_expected_revision bigint,
  p_actor uuid
)
returns table(payload jsonb, revision bigint)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if jsonb_typeof(p_payload) <> 'object' or p_expected_revision < 0 then
    raise exception 'Invalid billing state';
  end if;

  return query
  insert into public.billing_state (singleton, payload, revision, updated_by)
  values (true, p_payload, 1, p_actor)
  on conflict (singleton) do update
    set payload = excluded.payload,
        revision = billing_state.revision + 1,
        updated_at = now(),
        updated_by = excluded.updated_by
    where billing_state.revision = p_expected_revision
  returning billing_state.payload, billing_state.revision;
end;
$$;

revoke all on function public.save_billing_state(jsonb, bigint, uuid) from public, anon, authenticated;
grant execute on function public.save_billing_state(jsonb, bigint, uuid) to service_role;

alter table public.staff_profiles
  add column if not exists assigned_zones text[] not null default '{}';

alter table public.staff_profiles
  drop constraint if exists staff_profiles_username_check;

alter table public.staff_profiles
  add constraint staff_profiles_username_check
  check (username = lower(username) and username ~ '^[a-z0-9._-]{4,30}$');

create table if not exists public.billing_number_sequences (
  kind text primary key check (kind in ('bill', 'receipt')),
  next_number bigint not null check (next_number > 0),
  updated_at timestamptz not null default now()
);

create table if not exists public.billing_number_reservations (
  reservation_id bigint generated always as identity primary key,
  kind text not null check (kind in ('bill', 'receipt')),
  device_id text not null check (char_length(device_id) between 8 and 100),
  user_id uuid not null references auth.users (id),
  start_number bigint not null check (start_number > 0),
  end_number bigint not null check (end_number >= start_number),
  created_at timestamptz not null default now()
);

alter table public.billing_number_sequences enable row level security;
alter table public.billing_number_reservations enable row level security;
revoke all on table public.billing_number_sequences from public, anon, authenticated;
revoke all on table public.billing_number_reservations from public, anon, authenticated;
grant all on table public.billing_number_sequences to service_role;
grant all on table public.billing_number_reservations to service_role;

create or replace function public.reserve_billing_number_range(
  p_kind text,
  p_count integer,
  p_device_id text,
  p_actor uuid
)
returns table(start_number bigint, end_number bigint)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_payload jsonb;
  v_record jsonb;
  v_next bigint;
  v_start bigint;
  v_end bigint;
  v_minimum bigint := 1;
  v_counter_key text;
  v_records_key text;
  v_record_key text;
  v_raw_number text;
begin
  if p_kind is null
    or p_kind not in ('bill', 'receipt')
    or p_count is null
    or p_count < 1
    or p_count > 1000
    or p_device_id is null
    or char_length(p_device_id) < 8
    or char_length(p_device_id) > 100
    or p_actor is null then
    raise exception 'Invalid number reservation request';
  end if;

  select bs.payload
    into v_payload
    from public.billing_state as bs
    where bs.singleton = true
    for update;

  if v_payload is null or jsonb_typeof(v_payload->'config') is distinct from 'object' then
    raise exception 'Billing state is not initialized';
  end if;

  if p_kind = 'bill' then
    v_counter_key := 'nextBill';
    v_records_key := 'bills';
    v_record_key := 'no';
  else
    v_counter_key := 'nextReceipt';
    v_records_key := 'payments';
    v_record_key := 'or';
  end if;

  v_raw_number := v_payload->'config'->>v_counter_key;
  if v_raw_number ~ '^[0-9]{1,15}$' then
    v_minimum := greatest(v_minimum, v_raw_number::bigint);
  end if;

  if jsonb_typeof(v_payload->v_records_key) = 'array' then
    for v_record in
      select value
        from jsonb_array_elements(v_payload->v_records_key)
    loop
      v_raw_number := v_record->>v_record_key;
      if v_raw_number ~ '^[0-9]{1,15}$' then
        v_minimum := greatest(v_minimum, v_raw_number::bigint + 1);
      end if;
    end loop;
  end if;

  insert into public.billing_number_sequences (kind, next_number)
  values (p_kind, v_minimum)
  on conflict (kind) do nothing;

  select s.next_number
    into v_next
    from public.billing_number_sequences as s
    where s.kind = p_kind
    for update;

  v_start := greatest(v_next, v_minimum);
  v_end := v_start + p_count - 1;

  update public.billing_number_sequences
    set next_number = v_end + 1,
        updated_at = now()
    where kind = p_kind;

  insert into public.billing_number_reservations (
    kind, device_id, user_id, start_number, end_number
  ) values (
    p_kind, p_device_id, p_actor, v_start, v_end
  );

  return query select v_start, v_end;
end;
$$;

revoke all on function public.reserve_billing_number_range(text, integer, text, uuid)
  from public, anon, authenticated;
grant execute on function public.reserve_billing_number_range(text, integer, text, uuid)
  to service_role;

notify pgrst, 'reload schema';
