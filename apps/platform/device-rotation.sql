-- Apply after public-devices.sql and the fingerprint-scoped revocation endpoint.
begin;
create or replace function public.sb_manage_device(p_code text,p_device text,p_revoke boolean) returns boolean
language plpgsql security definer set search_path='' as $$
declare owner uuid := auth.uid(); entry public.sb_devices;
begin
  if owner is null or p_code is null or p_device is null or p_revoke is null or
     p_code !~ '^[A-F0-9]{8}$' or p_device !~ '^[a-f0-9]{64}$' then raise exception 'invalid device'; end if;
  perform pg_advisory_xact_lock(hashtextextended(owner::text,0));
  select * into entry from public.sb_devices where id=p_device for update;
  if found then
    if entry.owner_id<>owner or entry.room_code is distinct from p_code or (entry.revoked and not p_revoke)
      then raise exception 'device unavailable'; end if;
    if p_revoke then update public.sb_devices set revoked=true where id=p_device; end if;
    return true;
  end if;
  if p_revoke or (select count(*) from public.sb_devices where owner_id=owner and not revoked)>=8 then raise exception 'device limit'; end if;
  select * into entry from public.sb_devices where room_code=p_code for update;
  if found then
    if entry.owner_id<>owner or not entry.revoked then raise exception 'room reserved'; end if;
    delete from public.sb_room_presence where device_id=entry.id;
    update public.sb_devices set room_code=null where id=entry.id;
  end if;
  insert into public.sb_devices(id,owner_id,directory_user,room_code) values(p_device,owner,owner,p_code);
  return true;
end; $$;
commit;
