-- Additive. Apply once after public-devices.sql. Run with a role that can read Supabase Auth.
begin;
alter table public.sb_profiles add column twitch_discovery_id text unique
  check(twitch_discovery_id ~ '^[1-9][0-9]{0,21}$');
alter table public.sb_profiles add column twitch_revoked_at timestamptz;
alter table public.sb_devices add column host_seen_until timestamptz,
  add column host_session uuid;
create index sb_devices_owner_live on public.sb_devices(owner_id) where not revoked;

create function public.sb_discovery(p_enabled boolean) returns boolean
language plpgsql security definer set search_path='' as $$
declare twitch text;
begin
  if auth.uid() is null or p_enabled is null then raise exception 'denied' using errcode='42501'; end if;
  if p_enabled then
    select i.provider_id into strict twitch from auth.identities i
      join public.sb_profiles p on p.id=i.user_id where i.provider='twitch' and i.user_id=auth.uid()
        and (p.twitch_revoked_at is null or i.last_sign_in_at>p.twitch_revoked_at);
  end if;
  update public.sb_profiles set twitch_discovery_id=twitch where id=auth.uid();
  if not found then raise exception 'missing profile'; end if;
  return p_enabled;
end; $$;

create function public.sb_host_presence(p_device text,p_active boolean) returns boolean
language plpgsql security definer set search_path='' as $$
declare sid uuid := (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'session_id')::uuid;
begin
  if auth.uid() is null or sid is null or p_device is null or p_device !~ '^[a-f0-9]{64}$'
    or p_active is null then return false; end if;
  update public.sb_devices set host_seen_until=case when p_active then now()+interval '65 seconds' else now() end,
    host_session=case when p_active then sid else null end
    where id=encode(sha256(convert_to(p_device,'UTF8')),'hex') and owner_id=auth.uid() and not revoked
      and (p_active or host_session=sid)
      and exists(select 1 from auth.sessions s where s.id=sid and s.user_id=auth.uid());
  return found;
end; $$;
revoke all on function public.sb_discovery(boolean), public.sb_host_presence(text,boolean) from public,anon,authenticated;
grant execute on function public.sb_discovery(boolean), public.sb_host_presence(text,boolean) to authenticated;

-- One row per deployment. Provision only its SHA256 digest in secret_digest.
create table public.sb_twitch_cache(
 singleton boolean primary key check(singleton), secret_digest text check(secret_digest ~ '^[0-9a-f]{64}$'),
 lease uuid, lease_until timestamptz, fresh_until timestamptz, retry_after timestamptz,
 streams jsonb not null default '[]'::jsonb, app text
);
insert into public.sb_twitch_cache(singleton) values(true);
alter table public.sb_twitch_cache enable row level security;
revoke all on public.sb_twitch_cache from public,anon,authenticated;

create function public.sb_twitch_read(p_secret text,p_lease uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare cache public.sb_twitch_cache; channels jsonb; state text; claimed boolean;
begin
  select * into cache from public.sb_twitch_cache where singleton and secret_digest=encode(sha256(convert_to(p_secret,'UTF8')),'hex');
  if not found or p_lease is null then raise exception 'denied' using errcode='42501'; end if;
  select coalesce(jsonb_agg(to_jsonb(c)),'[]') into channels from (
    select distinct on(i.provider_id) i.provider_id as id,
      coalesce(i.identity_data->>'picture',i.identity_data->>'avatar_url','') as avatar,
      l.code as "roomCode", l.game_id as "gameId"
    from public.sb_profiles p join auth.identities i on i.user_id=p.id and i.provider='twitch' and i.provider_id=p.twitch_discovery_id
    join auth.users u on u.id=p.id and (u.banned_until is null or u.banned_until<=now())
    join public.sb_devices d on d.owner_id=p.id and not d.revoked
    left join public.sb_lobbies l on l.code=d.room_code
    where l.code is not null or (d.host_seen_until>now() and exists(
      select 1 from auth.sessions s where s.id=d.host_session and s.user_id=p.id and (s.not_after is null or s.not_after>now())))
    order by i.provider_id,l.code nulls last limit 100
  ) c;
  if jsonb_array_length(channels)=0 or cache.fresh_until>now() then state:='fresh';
  elsif cache.retry_after>now() then state:='backoff';
  else
    update public.sb_twitch_cache set lease=p_lease,lease_until=now()+interval '30 seconds'
    where singleton and (lease_until is null or lease_until<=now()) and (fresh_until is null or fresh_until<=now())
      and (retry_after is null or retry_after<=now());
    claimed:=found;
    state:=case when claimed then 'refresh' else 'busy' end;
  end if;
  return jsonb_build_object('state',state,'channels',channels,'streams',case when state='fresh' then cache.streams else '[]'::jsonb end,
    'app',case when state='refresh' then cache.app end);
end; $$;
create function public.sb_twitch_finish(p_secret text,p_lease uuid,p_streams jsonb,p_app text,p_delay integer) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 if p_delay is null or p_delay not between 0 and 3600 or jsonb_typeof(p_streams) is distinct from 'array'
    or jsonb_array_length(p_streams)>100 or octet_length(p_streams::text)>256000 or length(p_app)>4096 then return false; end if;
 update public.sb_twitch_cache set streams=case when p_delay=0 then p_streams else '[]'::jsonb end,app=p_app,
    fresh_until=case when p_delay=0 then now()+interval '60 seconds' end,
    retry_after=case when p_delay>0 then now()+p_delay*interval '1 second' end,lease=null,lease_until=null
 where singleton and secret_digest=encode(sha256(convert_to(p_secret,'UTF8')),'hex') and lease=p_lease and lease_until>now();
 return found;
end; $$;
revoke all on function public.sb_twitch_read(text,uuid), public.sb_twitch_finish(text,uuid,jsonb,text,integer) from public,anon,authenticated;
grant execute on function public.sb_twitch_read(text,uuid), public.sb_twitch_finish(text,uuid,jsonb,text,integer) to anon;
create function public.sb_twitch_revoke(p_secret text,p_user text,p_at timestamptz) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 if not exists(select 1 from public.sb_twitch_cache where singleton and secret_digest=encode(sha256(convert_to(p_secret,'UTF8')),'hex'))
 then raise exception 'denied' using errcode='42501'; end if;
 -- Retries and older deliveries cannot revoke a subsequent verified provider login.
 update public.sb_profiles p set twitch_revoked_at=p_at,twitch_discovery_id=null
 from auth.identities i where i.user_id=p.id and i.provider='twitch' and i.provider_id=p_user
 and (p.twitch_revoked_at is null or p.twitch_revoked_at<p_at)
 and (i.last_sign_in_at is null or i.last_sign_in_at<=p_at);
 return true;
end; $$;
revoke all on function public.sb_twitch_revoke(text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.sb_twitch_revoke(text,text,timestamptz) to anon;
commit;
