-- After schema.sql. Assign each device to a room and a dedicated publisher Auth user out of band.
begin;
alter table public.sb_devices add column directory_user uuid references auth.users(id), add column room_code text unique check(room_code ~ '^[A-F0-9]{8}$');
alter table public.sb_room_presence add column lease_id uuid;

create or replace view public.sb_lobbies with(security_barrier=true) as
  select p.code,p.title,p.game_id from public.sb_room_presence p
  join public.sb_devices d on d.id=p.device_id join public.sb_catalog g on g.id=p.game_id
  where d.directory_user is not null and d.room_code=p.code and not d.revoked and p.public_listing and p.expires_at>now() and g.status='available';

create function public.sb_directory_lease(p_device text,p_code text,p_game text,p_lease uuid,p_event text) returns void
language plpgsql security definer set search_path='' as $$
declare
 claims jsonb := nullif(current_setting('request.jwt.claims',true),'')::jsonb;
 deadline timestamptz := now()+interval '45 seconds';
 assigned public.sb_devices;
 existing public.sb_room_presence;
 game_title text;
begin
 if coalesce(claims->>'role','') <> 'authenticated'
    or coalesce(claims->'app_metadata'->>'showbase_directory','') <> 'publisher'
    or nullif(claims->>'exp','') is null or nullif(claims->>'iat','') is null
    or (claims->>'exp')::bigint <= extract(epoch from now())
    or (claims->>'iat')::bigint > extract(epoch from now())+30
    or (claims->>'exp')::bigint - (claims->>'iat')::bigint not between 1 and 3600
 then raise exception 'directory publisher denied' using errcode='42501'; end if;
 select * into assigned from public.sb_devices where id=p_device and room_code=p_code and directory_user=auth.uid() for update;
 if not found then raise exception 'unassigned device or room' using errcode='42501'; end if;
 if p_event='revoke' then
   update public.sb_devices set revoked=true where id=p_device;
   update public.sb_room_presence set public_listing=false,expires_at=now() where device_id=p_device;
   return;
 end if;
 if assigned.revoked or p_lease is null or p_event not in ('publish','close') or p_event is null then raise exception 'directory denied' using errcode='42501'; end if;
 select title into strict game_title from public.sb_catalog where id=p_game and status='available';
 select * into existing from public.sb_room_presence where device_id=p_device;
 if p_event='close' then
   if existing.device_id is null then
     insert into public.sb_room_presence(code,device_id,game_id,title,public_listing,expires_at,lease_id) values(p_code,p_device,p_game,game_title,false,now(),p_lease);
   elsif existing.lease_id=p_lease then
     update public.sb_room_presence set public_listing=false,expires_at=now() where device_id=p_device;
   end if;
   return;
 end if;
 if existing.lease_id=p_lease and not existing.public_listing then raise exception 'closed lease' using errcode='42501'; end if;
 if existing.lease_id is distinct from p_lease and existing.public_listing and existing.expires_at>now() then raise exception 'previous lease active' using errcode='55000'; end if;
 insert into public.sb_room_presence(code,device_id,game_id,title,public_listing,expires_at,lease_id)
 values(p_code,p_device,p_game,game_title,true,least(deadline,to_timestamp((claims->>'exp')::bigint)),p_lease)
 on conflict(device_id) do update set code=excluded.code,game_id=excluded.game_id,title=excluded.title,public_listing=true,expires_at=excluded.expires_at,lease_id=excluded.lease_id;
end;
$$;
revoke all on function public.sb_directory_lease(text,text,text,uuid,text) from public,anon;
grant execute on function public.sb_directory_lease(text,text,text,uuid,text) to authenticated;
commit;
