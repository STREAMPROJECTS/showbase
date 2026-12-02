-- Apply after directory.sql. Gateways can refresh transport metadata for an enrolled room.
begin;
create table public.sb_gateway_credentials (id boolean primary key check(id), digest text not null);
alter table public.sb_gateway_credentials enable row level security;
revoke all on public.sb_gateway_credentials from public,anon,authenticated;
create function public.sb_manage_device(p_code text,p_device text,p_revoke boolean) returns boolean
language plpgsql security definer set search_path='' as $$
declare owner uuid := auth.uid(); entry public.sb_devices;
begin
 if owner is null or p_code !~ '^[A-F0-9]{8}$' or p_device !~ '^[a-f0-9]{64}$' or p_revoke is null then raise exception 'invalid device'; end if;
 perform pg_advisory_xact_lock(hashtextextended(owner::text,0));
 select * into entry from public.sb_devices where id=p_device for update;
 if found then
  if entry.owner_id<>owner or entry.room_code is distinct from p_code or (entry.revoked and not p_revoke) then raise exception 'device unavailable'; end if;
  if p_revoke then update public.sb_devices set revoked=true where id=p_device; end if;
  return true;
 end if;
 if p_revoke or (select count(*) from public.sb_devices where owner_id=owner and not revoked)>=8 then raise exception 'device limit'; end if;
 insert into public.sb_devices(id,owner_id,directory_user,room_code) values(p_device,owner,owner,p_code);
 return true;
end; $$;
revoke all on function public.sb_manage_device(text,text,boolean) from public,anon;
grant execute on function public.sb_manage_device(text,text,boolean) to authenticated;

create function public.sb_gateway_room(p_secret text,p_code text,p_device text,p_lease uuid,p_event text,p_game text) returns boolean
language plpgsql security definer set search_path='' as $$
declare dev public.sb_devices; current_lease public.sb_room_presence; game_title text;
begin
 if not exists(select 1 from public.sb_gateway_credentials where id and digest=encode(sha256(convert_to(p_secret,'UTF8')),'hex')) then raise exception 'gateway denied' using errcode='42501'; end if;
 select * into dev from public.sb_devices where room_code=p_code and not revoked for update;
 if not found or (p_device is not null and p_device<>dev.id) then return false; end if;
 if p_event='check' then return true; end if;
 if p_lease is null or p_device is null then return false; end if;
 select * into current_lease from public.sb_room_presence where device_id=p_device;
 if p_event='close' then
  update public.sb_room_presence set public_listing=false,expires_at=now() where device_id=p_device and lease_id=p_lease;
  return true;
 end if;
 if p_event<>'publish' then return false; end if;
 select title into strict game_title from public.sb_catalog where id=p_game and status='available';
 if current_lease.lease_id is distinct from p_lease and current_lease.public_listing and current_lease.expires_at>now() then return false; end if;
 insert into public.sb_room_presence(code,device_id,game_id,title,public_listing,expires_at,lease_id)
 values(p_code,p_device,p_game,game_title,true,now()+interval '45 seconds',p_lease)
 on conflict(device_id) do update set game_id=excluded.game_id,title=excluded.title,public_listing=true,expires_at=excluded.expires_at,lease_id=excluded.lease_id;
 return true;
end; $$;
revoke all on function public.sb_gateway_room(text,text,text,uuid,text,text) from public,authenticated;
grant execute on function public.sb_gateway_room(text,text,text,uuid,text,text) to anon;
commit;
