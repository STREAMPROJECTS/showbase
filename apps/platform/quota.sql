-- Apply after twitch.sql and provision the same server-only BFF key digest.
begin;
create table public.sb_quota_windows (
  category text not null, slot smallint not null check (slot between 0 and 4095),
  used integer not null, deadline timestamptz not null, primary key (category,slot)
);
alter table public.sb_quota_windows enable row level security;
revoke all on public.sb_quota_windows from public,anon,authenticated;
create function public.sb_consume_quota(p_secret text,p_group text,p_slot integer) returns boolean
language plpgsql security definer set search_path='' as $$
declare max_requests integer; stamp timestamptz := clock_timestamp();
begin
  if not exists (select 1 from public.sb_twitch_cache where singleton and
    secret_digest=encode(sha256(convert_to(p_secret,'UTF8')),'hex')) then
    raise exception 'denied' using errcode='42501';
  end if;
  max_requests := case p_group when 'auth' then 20 when 'exchange' then 60 when 'device' then 20
    when 'presence' then 120 when 'join' then 60 when 'streams' then 120
    when 'read' then 120 when 'account' then 40 end;
  if max_requests is null or p_slot is null or p_slot not between 0 and 4095 then return false; end if;
  insert into public.sb_quota_windows as w values(p_group,p_slot,1,stamp+interval '1 minute')
  on conflict(category,slot) do update set
    used=case when w.deadline<=stamp then 1 else w.used+1 end,
    deadline=case when w.deadline<=stamp then excluded.deadline else w.deadline end
  where w.deadline<=stamp or w.used<max_requests;
  return found;
end; $$;
revoke all on function public.sb_consume_quota(text,text,integer) from public,authenticated;
grant execute on function public.sb_consume_quota(text,text,integer) to anon;
commit;
