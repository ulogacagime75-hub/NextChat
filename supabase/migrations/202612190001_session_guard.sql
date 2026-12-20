-- Test project only, pending explicit approval. Run as the migration owner.
begin;
do $$
begin
  if to_regprocedure('public.rls_auto_enable()') is not null then
    if not exists (
      select 1 from pg_proc where oid = to_regprocedure('public.rls_auto_enable()')
        and prorettype = 'event_trigger'::regtype
    ) then raise exception 'Unexpected rls_auto_enable signature'; end if;
    revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
  end if;
end $$;

create schema nc_private;
revoke all on schema nc_private from public, anon, authenticated;
grant usage on schema nc_private to authenticated;

-- No parameters and no session identifiers are returned. This schema must
-- remain outside PostgREST's exposed schemas.
create function nc_private.session_active() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from auth.sessions s
    where s.user_id = auth.uid()
      and s.id = nullif(auth.jwt()->>'session_id','')::uuid
      and (s.not_after is null or s.not_after > clock_timestamp())
      and auth.jwt()->>'is_anonymous' = 'false'
      and (auth.jwt()->>'exp')::bigint > extract(epoch from clock_timestamp())
  )
$$;
revoke all on function nc_private.session_active() from public, anon, authenticated;
grant execute on function nc_private.session_active() to authenticated;

create policy nc_live_membership on public.nc_members as restrictive
  for select to authenticated using ((select nc_private.session_active()));
create policy nc_live_chat on public.nc_sessions as restrictive
  for all to authenticated using ((select nc_private.session_active()))
  with check ((select nc_private.session_active()));
commit;
