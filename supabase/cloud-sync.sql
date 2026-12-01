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
