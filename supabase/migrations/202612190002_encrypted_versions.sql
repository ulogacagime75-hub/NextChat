-- Pending approval, fresh install after 202612190001. Requires pgcrypto in extensions.
-- Never expose nc_private or copy its signing key into a client or migration.
begin;
create table nc_private.signer (
  singleton boolean primary key check(singleton),
  secret bytea not null check(octet_length(secret)=32)
);
insert into nc_private.signer values (true,extensions.gen_random_bytes(32));
create table nc_private.key_pins (
  user_id uuid primary key references auth.users(id) on delete restrict,
  pin text not null
);
revoke all on nc_private.signer,nc_private.key_pins from public,anon,authenticated;
alter table nc_private.signer enable row level security;
alter table nc_private.key_pins enable row level security;

create table public.nc_chunks (
  user_id uuid not null references auth.users(id) on delete restrict,
  id text not null check(id ~ '^[A-Za-z0-9_-]{1,128}$'),
  tag text not null check(tag ~ '^[0-9a-f]{64}$'),
  payload text not null check(octet_length(payload) between 56 and 349580),
  staged_at timestamptz not null default clock_timestamp(),
  primary key(user_id,id,tag)
);
create table public.nc_versions (
  user_id uuid not null references auth.users(id) on delete restrict,
  id text not null check(id ~ '^[A-Za-z0-9_-]{1,128}$'),
  rev integer not null check(rev > 0),
  kind text not null check(kind in ('auto','manual')),
  payload text not null check(octet_length(payload) between 108 and 8192),
  tags text[] not null check(cardinality(tags) between 1 and 33),
  created_at timestamptz not null default clock_timestamp(),
  primary key(user_id,id,rev)
);
-- A referenced chunk can never be removed, even during garbage collection.
create table nc_private.links (
  user_id uuid not null, id text not null, rev integer not null, tag text not null,
  primary key(user_id,id,rev,tag),
  foreign key(user_id,id,rev) references public.nc_versions on delete cascade,
  foreign key(user_id,id,tag) references public.nc_chunks on delete restrict
);
create index nc_links_chunk on nc_private.links(user_id,id,tag);
alter table nc_private.links enable row level security;
revoke all on nc_private.links from public,anon,authenticated;

alter table public.nc_versions enable row level security;
alter table public.nc_chunks enable row level security;
revoke all on public.nc_versions,public.nc_chunks from public,anon,authenticated;
grant select on public.nc_versions,public.nc_chunks to authenticated;
create policy nc_own_versions on public.nc_versions for select to authenticated
 using (user_id=(select auth.uid()) and (select nc_private.session_active())
 and exists(select 1 from public.nc_members where user_id=(select auth.uid())));
create policy nc_own_chunks on public.nc_chunks for select to authenticated
 using (user_id=(select auth.uid()) and (select nc_private.session_active())
 and exists(select 1 from public.nc_members where user_id=(select auth.uid())));

-- Only the application can attest to a successful decrypt. All fields have
-- restricted alphabets. The proof includes the ordered ciphertext hashes.
create function nc_private.store_version(
 p_id text,p_rev integer,p_kind text,p_payload text,p_tags text[],p_data text[],
 p_until bigint,p_pin text,p_mac text
) returns table(id text,rev integer)
language plpgsql security definer set search_path='' as $$
declare
 u uuid := auth.uid();
 sid uuid := (auth.jwt()->>'session_id')::uuid;
 n int := cardinality(p_tags);
 stamp bigint;
 key_bytes bytea;
 hashes text[];
 proof text;
 previous int;
 spent bigint;
 stale text[];
begin
 if u is null or sid is null or not nc_private.session_active()
   or not exists(select 1 from public.nc_members m where m.user_id=u)
   or current_setting('transaction_isolation') <> 'read committed'
   then raise insufficient_privilege; end if;
 if (p_id ~ '^[A-Za-z0-9_-]{1,128}$' and p_rev>=0 and p_until>0
    and p_mac ~ '^[a-f0-9]{64}$' and p_pin ~ '^[a-f0-9]{64}$'
    and array_ndims(p_tags)=1 and array_ndims(p_data)=1
    and array_lower(p_tags,1)=1 and array_lower(p_data,1)=1
    and n between 1 and 33 and cardinality(p_data)=n
    and not exists(select from unnest(p_tags) t where t is null or t !~ '^[a-f0-9]{64}$')
    and not exists(select from unnest(p_data) d where d is null)) is not true
    then raise insufficient_privilege; end if;
 if p_kind='stage' and p_rev=0 and p_payload='' and n<=4 then
   if exists(select from unnest(p_data) d where octet_length(d) not between 56 and 349580)
     then raise insufficient_privilege; end if;
   hashes:=array(select encode(sha256(convert_to(d,'UTF8')),'hex') from unnest(p_data) d);
 elsif p_kind in ('auto','manual') and p_rev>0 and octet_length(p_payload) between 108 and 8192
   and not exists(select from unnest(p_data) d where d !~ '^[a-f0-9]{64}$') then
   hashes:=p_data;
 else raise insufficient_privilege; end if;
 proof:=concat_ws('|','nc2',u,sid,p_until,p_pin,p_id,p_rev,p_kind,
   encode(sha256(convert_to(p_payload,'UTF8')),'hex'),array_to_string(p_tags,','),array_to_string(hashes,','));
 select secret into strict key_bytes from nc_private.signer;
 if sha256(extensions.hmac(convert_to(proof,'UTF8'),key_bytes,'sha256')) <> sha256(decode(p_mac,'hex'))
   then raise insufficient_privilege; end if;

 -- Serialize all accounts' own quota decisions. Recheck after waiting, using
 -- a new READ COMMITTED snapshot in this volatile function.
 perform pg_advisory_xact_lock(hashtextextended(u::text,0));
 stamp:=floor(extract(epoch from clock_timestamp()));
 if p_until not between stamp and stamp+90 or not nc_private.session_active()
   or not exists(select from public.nc_members m where m.user_id=u)
   then raise insufficient_privilege; end if;
 insert into nc_private.key_pins values (u,p_pin) on conflict do nothing;
 if not exists(select from nc_private.key_pins k where k.user_id=u and k.pin=p_pin)
   then raise sqlstate 'PT422' using message='vault mismatch'; end if;
 if p_kind='stage' then
   -- No head or history changes. Expire only unreferenced abandoned uploads.
   delete from public.nc_chunks c where c.user_id=u and c.staged_at<clock_timestamp()-interval '24 hours'
     and not exists(select from nc_private.links l where (l.user_id,l.id,l.tag)=(u,c.id,c.tag));
   insert into public.nc_chunks(user_id,id,tag,payload)
     select u,p_id,t,d from unnest(p_tags,p_data) as x(t,d)
     on conflict do nothing;
   select coalesce(sum(octet_length(c.payload)+128),0) into spent from public.nc_chunks c
    where c.user_id=u and not exists(select from nc_private.links l where (l.user_id,l.id,l.tag)=(u,c.id,c.tag));
   if spent>12582912 then raise sqlstate 'PT413' using message='staging limit'; end if;
 else
   select coalesce(max(v.rev),0) into previous from public.nc_versions v where v.user_id=u and v.id=p_id;
   if p_rev<>previous+1 then raise unique_violation using message='revision conflict'; end if;
   if exists(select from unnest(p_tags,hashes) as x(t,h)
       left join public.nc_chunks c on c.user_id=u and c.id=p_id and c.tag=x.t
       where c.tag is null or encode(sha256(convert_to(c.payload,'UTF8')),'hex')<>x.h)
     then raise sqlstate 'PT422' using message='incomplete version'; end if;
   insert into public.nc_versions(user_id,id,rev,kind,payload,tags)
     values(u,p_id,p_rev,p_kind,p_payload,p_tags);
   insert into nc_private.links select distinct u,p_id,p_rev,t from unnest(p_tags) t;
   -- Prune only after checking the new head. Any later failure rolls back
   -- insertion, old revisions, links and cleanup as one unit.
   with removed as (
     delete from public.nc_versions v where v.user_id=u and v.id=p_id and v.rev in (
       select r.rev from public.nc_versions r where r.user_id=u and r.id=p_id and r.kind=p_kind
       order by r.rev desc offset (case when p_kind='manual' then 2 else 6 end)
     ) returning v.tags
   ) select array(select unnest(tags) from removed) into stale;
   delete from public.nc_chunks c where c.user_id=u and c.id=p_id and c.tag=any(stale)
    and not exists(select from nc_private.links l where (l.user_id,l.id,l.tag)=(u,c.id,c.tag));
   select coalesce(sum(octet_length(c.payload)+128),0) into spent from public.nc_chunks c
    where c.user_id=u and exists(select from nc_private.links l where (l.user_id,l.id,l.tag)=(u,c.id,c.tag));
   spent:=spent+(select coalesce(sum(octet_length(v.payload)+pg_column_size(v.tags)+128),0)
     from public.nc_versions v where v.user_id=u);
   if spent>67108864 then raise sqlstate 'PT413' using message='account storage limit'; end if;
 end if;
 return query select p_id,p_rev;
end $$;
revoke all on function nc_private.store_version(text,integer,text,text,text[],text[],bigint,text,text) from public,anon,authenticated;
grant execute on function nc_private.store_version(text,integer,text,text,text[],text[],bigint,text,text) to authenticated;

create function public.nc_store(
 p_id text,p_rev integer,p_kind text,p_payload text,p_tags text[],p_data text[],
 p_until bigint,p_pin text,p_mac text
) returns table(id text,rev integer)
language sql security invoker set search_path='' as $$
 select * from nc_private.store_version($1,$2,$3,$4,$5,$6,$7,$8,$9)
$$;
revoke all on function public.nc_store(text,integer,text,text,text[],text[],bigint,text,text) from public,anon,authenticated;
grant execute on function public.nc_store(text,integer,text,text,text[],text[],bigint,text,text) to authenticated;
create function public.nc_heads(after_id text) returns table(id text, rev integer)
language sql stable security invoker set search_path='' as $$
 select v.id,max(v.rev) from public.nc_versions v
 where v.user_id=(select auth.uid()) and v.id>after_id
 group by v.id order by v.id limit 100
$$;
revoke all on function public.nc_heads(text) from public,anon,authenticated;
grant execute on function public.nc_heads(text) to authenticated;
commit;
