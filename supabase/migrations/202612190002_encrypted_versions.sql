-- Pending approval. Requires 202612190001. No migration of old rows.
begin;
create table public.nc_versions (
  user_id uuid not null default auth.uid() references public.nc_members(user_id) on delete restrict,
  id text not null check(id ~ '^[A-Za-z0-9_-]{1,128}$'),
  rev integer not null check(rev > 0),
  kind text not null check(kind in ('auto','manual')),
  payload text not null check(octet_length(payload) between 108 and 720000
    and length(payload)%4=0 and payload ~ '^[A-Za-z0-9+/]+={0,2}$'),
  created_at timestamptz not null default clock_timestamp(),
  primary key(user_id,id,rev)
);
alter table public.nc_versions enable row level security;
revoke all on public.nc_versions from public, anon, authenticated;
grant select,insert(id,rev,kind,payload) on public.nc_versions to authenticated;
create policy nc_own_versions on public.nc_versions for all to authenticated
  using (user_id=(select auth.uid()) and (select nc_private.session_active())
    and exists(select 1 from public.nc_members where user_id=(select auth.uid())))
  with check (user_id=(select auth.uid()) and (select nc_private.session_active())
    and exists(select 1 from public.nc_members where user_id=(select auth.uid())));

-- Keep a single ordered revision chain per account and chat. The unique key
-- arbitrates concurrent writers. A stale insert fails instead of replacing data.
create function nc_private.version_guard() returns trigger
language plpgsql security definer set search_path='' as $$
declare previous integer;
begin
  if new.user_id is distinct from auth.uid() or not nc_private.session_active()
    or not exists(select 1 from public.nc_members where user_id=new.user_id)
    then raise insufficient_privilege; end if;
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text,0));
  select coalesce(max(rev),0) into previous from public.nc_versions
    where user_id=new.user_id and id=new.id;
  if new.rev<>previous+1 then raise unique_violation using message='revision conflict'; end if;
  -- Prune only this owner's older revisions of the same kind. The insert
  -- and pruning roll back together on a constraint, conflict or quota error.
  delete from public.nc_versions where user_id=new.user_id and id=new.id and rev in (
    select rev from public.nc_versions where user_id=new.user_id and id=new.id
      and kind=new.kind order by rev desc offset (case when new.kind='manual' then 1 else 5 end)
  );
  if (select coalesce(sum(octet_length(payload)),0) from public.nc_versions
      where user_id=new.user_id) + octet_length(new.payload)>67108864
    then raise sqlstate 'PT413' using message='account storage limit'; end if;
  return new;
end $$;
revoke all on function nc_private.version_guard() from public, anon, authenticated;
create trigger nc_guard before insert on public.nc_versions for each row
 execute function nc_private.version_guard();

create function public.nc_heads(after_id text) returns table(id text, rev integer)
language sql stable security invoker set search_path='' as $$
 select v.id,max(v.rev) from public.nc_versions v
 where v.user_id=(select auth.uid()) and v.id>after_id
 group by v.id order by v.id limit 100
$$;
revoke all on function public.nc_heads(text) from public,anon,authenticated;
grant execute on function public.nc_heads(text) to authenticated;
commit;
