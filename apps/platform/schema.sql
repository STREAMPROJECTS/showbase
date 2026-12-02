-- Apply once to a fresh, approved Supabase project using its migration role.
-- All device, directory and catalog writes belong to the trusted control plane.
begin;
create table public.sb_catalog (
  id text primary key check(id ~ '^[a-z0-9.-]{1,80}$'),
  title text not null, tagline text not null, description text not null,
  status text not null check(status in ('available','development','soon')),
  category text not null, version text not null, cover text not null,
  developer text not null, players text not null, sort_order integer not null,
  free boolean not null default false
);
create table public.sb_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 40 and name !~ '[[:cntrl:]]')
);
create table public.sb_library (
  user_id uuid not null references auth.users(id) on delete cascade,
  game_id text not null references public.sb_catalog(id),
  primary key(user_id,game_id)
);
create table public.sb_devices (
  id text primary key check(id ~ '^[a-f0-9]{64}$'),
  owner_id uuid not null references auth.users(id) on delete cascade,
  revoked boolean not null default false
);
create table public.sb_room_presence (
  code text primary key check(code ~ '^[A-F0-9]{8}$'),
  device_id text not null unique references public.sb_devices(id) on delete cascade,
  game_id text not null references public.sb_catalog(id), title text not null check(char_length(title) between 1 and 100),
  public_listing boolean not null default false, expires_at timestamptz not null
);
alter table public.sb_catalog enable row level security;
alter table public.sb_profiles enable row level security;
alter table public.sb_library enable row level security;
alter table public.sb_devices enable row level security;
alter table public.sb_room_presence enable row level security;
revoke all on public.sb_catalog,public.sb_profiles,public.sb_library,public.sb_devices,public.sb_room_presence from public,anon,authenticated;
grant select on public.sb_catalog to anon,authenticated;
grant select,update(name) on public.sb_profiles to authenticated;
grant select,insert on public.sb_library to authenticated;
create policy sb_catalog_read on public.sb_catalog for select to anon,authenticated using (true);
create policy sb_profile_read on public.sb_profiles for select to authenticated using(id=(select auth.uid()));
create policy sb_profile_update on public.sb_profiles for update to authenticated using(id=(select auth.uid())) with check(id=(select auth.uid()));
create policy sb_library_read on public.sb_library for select to authenticated using(user_id=(select auth.uid()));
create policy sb_library_claim_free on public.sb_library for insert to authenticated with check(
  user_id=(select auth.uid()) and exists (
    select 1 from public.sb_catalog g where g.id=game_id and g.status='available' and g.free
  )
);

-- Deliberately owner-executed projection. No client can query the source tables,
-- choose an endpoint, list private rooms, enroll a device, or extend a lease.
create view public.sb_lobbies with(security_barrier=true) as
  select p.code,p.title,p.game_id from public.sb_room_presence p
  join public.sb_devices d on d.id=p.device_id join public.sb_catalog g on g.id=p.game_id
  where not d.revoked and p.public_listing and p.expires_at>now() and g.status='available';
revoke all on public.sb_lobbies from public,anon,authenticated;
grant select on public.sb_lobbies to anon,authenticated;
create function public.sb_create_profile() returns trigger language plpgsql security definer set search_path='' as $$
begin
  insert into public.sb_profiles (id,name) values(new.id,
    coalesce(nullif(left(trim(regexp_replace(new.raw_user_meta_data->>'name','[[:cntrl:]]','','g')),40),''),'Участник'));
  return new;
end;
$$;
revoke all on function public.sb_create_profile() from public,anon,authenticated;
create trigger sb_new_profile after insert on auth.users for each row execute function public.sb_create_profile();
insert into public.sb_profiles(id,name)
select id,coalesce(nullif(left(trim(regexp_replace(raw_user_meta_data->>'name','[[:cntrl:]]','','g')),40),''),'Участник') from auth.users;
commit;
