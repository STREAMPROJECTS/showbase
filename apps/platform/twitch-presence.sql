-- After twitch.sql. Keep directory consent, the Host lease and a public room independent.
begin;
alter table public.sb_twitch_cache
  add column lease_channels text[] not null default '{}',
  add column checked_channels text[] not null default '{}';
create or replace function public.sb_discovery(p_enabled boolean) returns boolean
language plpgsql security definer set search_path='' as $$
declare twitch text;
begin
  if auth.uid() is null or p_enabled is null then raise exception 'denied' using errcode='42501'; end if;
  perform 1 from public.sb_profiles where id=auth.uid() for update;
  if p_enabled then
    select i.provider_id into strict twitch from auth.identities i
      join public.sb_profiles p on p.id=i.user_id where i.provider='twitch' and i.user_id=auth.uid()
        and (p.twitch_revoked_at is null or i.last_sign_in_at>p.twitch_revoked_at);
  end if;
  if exists(select 1 from public.sb_profiles where id=auth.uid() and twitch_discovery_id is distinct from twitch) then
    update public.sb_devices set host_seen_until=null,host_session=null where owner_id=auth.uid();
  end if;
  update public.sb_profiles set twitch_discovery_id=twitch where id=auth.uid();
  if not found then raise exception 'missing profile'; end if;
  return p_enabled;
end; $$;

create or replace function public.sb_host_presence(p_device text,p_active boolean) returns boolean
language plpgsql security definer set search_path='' as $$
declare sid uuid := (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'session_id')::uuid;
begin
  if auth.uid() is null or sid is null or p_device is null or p_device !~ '^[a-f0-9]{64}$'
    or p_active is null then return false; end if;
  if p_active then
    perform 1 from public.sb_profiles where id=auth.uid() and twitch_discovery_id is not null for share;
    if not found then return false; end if;
  end if;
  update public.sb_devices set host_seen_until=case when p_active then now()+interval '65 seconds' else now() end,
    host_session=case when p_active then sid else null end
    where id=encode(sha256(convert_to(p_device,'UTF8')),'hex') and owner_id=auth.uid() and not revoked
      and (p_active or host_session=sid)
      and exists(select 1 from auth.sessions s where s.id=sid and s.user_id=auth.uid());
  return found;
end; $$;
create or replace function public.sb_twitch_read(p_secret text,p_lease uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare cache public.sb_twitch_cache; channels jsonb; state text; claimed boolean;
begin
  select * into cache from public.sb_twitch_cache where singleton and secret_digest=encode(sha256(convert_to(p_secret,'UTF8')),'hex');
  if not found or p_lease is null then raise exception 'denied' using errcode='42501'; end if;
  select coalesce(jsonb_agg(to_jsonb(c)),'[]') into channels from (
    select distinct on(i.provider_id) i.provider_id as id,
      coalesce(i.identity_data->>'preferred_username',i.identity_data->>'user_name','') as login,
      coalesce(i.identity_data->>'full_name',i.identity_data->>'name','') as name,
      coalesce(i.identity_data->>'picture',i.identity_data->>'avatar_url','') as avatar,
      l.code as "roomCode", l.game_id as "gameId"
    from public.sb_profiles p join auth.identities i on i.user_id=p.id and i.provider='twitch' and i.provider_id=p.twitch_discovery_id
    join auth.users u on u.id=p.id and (u.banned_until is null or u.banned_until<=now())
    join public.sb_devices d on d.owner_id=p.id and not d.revoked
    left join public.sb_lobbies l on l.code=d.room_code
    where d.host_seen_until>now() and exists(
      select 1 from auth.sessions s where s.id=d.host_session and s.user_id=p.id and (s.not_after is null or s.not_after>now()))
    order by i.provider_id,l.code nulls last limit 100
  ) c;
  if jsonb_array_length(channels)=0 or cache.fresh_until>now() then state:='fresh';
  elsif cache.retry_after>now() then state:='backoff';
  else
    update public.sb_twitch_cache set lease=p_lease,lease_until=now()+interval '30 seconds',
      lease_channels=array(select ch->>'id' from jsonb_array_elements(channels) ch)
    where singleton and (lease_until is null or lease_until<=now()) and (fresh_until is null or fresh_until<=now())
      and (retry_after is null or retry_after<=now());
    claimed:=found;
    state:=case when claimed then 'refresh' else 'busy' end;
  end if;
  return jsonb_build_object('state',state,'channels',channels,'streams',case when state='fresh' then cache.streams else '[]'::jsonb end,
    'checked',case when state='fresh' then to_jsonb(cache.checked_channels) else '[]'::jsonb end,
    'app',case when state='refresh' then cache.app end);
end; $$;
create or replace function public.sb_twitch_finish(p_secret text,p_lease uuid,p_streams jsonb,p_app text,p_delay integer) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 if p_delay is null or p_delay not between 0 and 3600 or jsonb_typeof(p_streams) is distinct from 'array'
    or jsonb_array_length(p_streams)>100 or octet_length(p_streams::text)>256000 or length(p_app)>4096 then return false; end if;
 update public.sb_twitch_cache set streams=case when p_delay=0 then p_streams else '[]'::jsonb end,app=p_app,
    checked_channels=case when p_delay=0 then lease_channels else '{}'::text[] end,lease_channels='{}',
    fresh_until=case when p_delay=0 then now()+interval '60 seconds' end,
    retry_after=case when p_delay>0 then now()+p_delay*interval '1 second' end,lease=null,lease_until=null
 where singleton and secret_digest=encode(sha256(convert_to(p_secret,'UTF8')),'hex') and lease=p_lease and lease_until>now();
 return found;
end; $$;
commit;
