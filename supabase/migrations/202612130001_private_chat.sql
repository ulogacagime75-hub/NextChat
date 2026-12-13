-- Run once in a separate test project. Only the administrator assigns slots.
begin;
create table public.nc_members (
  slot smallint primary key check (slot in (1, 2)),
  user_id uuid not null unique references auth.users(id) on delete restrict
);
alter table public.nc_members enable row level security;
revoke all on public.nc_members from public, anon, authenticated;
grant select on public.nc_members to authenticated;
create policy read_own_membership on public.nc_members for select to authenticated
  using (user_id = (select auth.uid())
    and (select auth.jwt()->>'is_anonymous') = 'false');

-- Reject arbitrary store dumps, credentials, metadata, attachments and tool results.
create function public.nc_text_messages(items jsonb) returns boolean
language sql immutable strict set search_path = '' as $$
  select case when jsonb_typeof(items) <> 'array' then false else
    not exists (
      select 1 from jsonb_array_elements(items) as e(m)
      where jsonb_typeof(m) <> 'object'
        or not (m ?& array['id','role','content','date'])
        or m - array['id','role','content','date'] <> '{}'::jsonb
        or jsonb_typeof(m->'id') <> 'string'
        or jsonb_typeof(m->'date') <> 'string'
        or jsonb_typeof(m->'content') <> 'string'
        or jsonb_typeof(m->'role') <> 'string'
        or m->>'role' not in ('user','assistant')
    ) end;
$$;
revoke all on function public.nc_text_messages(jsonb) from public, anon;
grant execute on function public.nc_text_messages(jsonb) to authenticated;

create table public.nc_sessions (
  user_id uuid not null default auth.uid() references auth.users(id) on delete restrict,
  id text not null check (length(id) between 1 and 128),
  topic text not null,
  messages jsonb not null default '[]' check (public.nc_text_messages(messages)),
  primary key (user_id, id)
);
alter table public.nc_sessions enable row level security;
revoke all on public.nc_sessions from public, anon, authenticated;
grant select, insert, delete on public.nc_sessions to authenticated;
grant update (topic, messages) on public.nc_sessions to authenticated;
create policy own_sessions on public.nc_sessions for all to authenticated
  using (user_id = (select auth.uid()) and exists (select 1 from public.nc_members where user_id = (select auth.uid())))
  with check (user_id = (select auth.uid()) and exists (select 1 from public.nc_members where user_id = (select auth.uid())));
commit;
