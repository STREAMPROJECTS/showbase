-- Apply after twitch.sql. Reads and revocations are limited to the caller's own registrations.
begin;
create function public.sb_owner_devices() returns table(device text,code text,active boolean)
language sql stable security definer set search_path='' as $$
  select d.id,d.room_code,coalesce(p.expires_at>now(),false) or
    (coalesce(d.host_seen_until>now(),false) and exists(select 1 from auth.sessions s where s.id=d.host_session
      and s.user_id=d.owner_id and (s.not_after is null or s.not_after>now())))
  from public.sb_devices d left join public.sb_room_presence p on p.device_id=d.id
  where d.owner_id=(select auth.uid()) and not d.revoked
  order by d.room_code nulls last,d.id limit 8
$$;
create function public.sb_revoke_own_device(p_device text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare owner uuid := auth.uid(); room text;
begin
  if owner is null or p_device is null or p_device !~ '^[a-f0-9]{64}$' then raise exception 'device denied' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended(owner::text,0));
  update public.sb_devices set revoked=true where owner_id=owner and id=p_device returning room_code into room;
  if not found then raise exception 'device denied' using errcode='42501'; end if;
  return jsonb_build_object('code',room);
end; $$;
revoke all on function public.sb_owner_devices(), public.sb_revoke_own_device(text) from public,anon,authenticated;
grant execute on function public.sb_owner_devices(), public.sb_revoke_own_device(text) to authenticated;
commit;
