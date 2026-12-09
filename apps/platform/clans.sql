-- After social.sql, on databases created before clans (2026-12-10).
-- Squads become clans in the interface: up to 200 members, 50 open invitations, names unique regardless of case.
-- The function body must stay identical to the one in social.sql; tests/social.test.ts compares them.
begin;
create unique index if not exists sb_squads_name on public.sb_squads(lower(name));
create or replace function public.sb_squads(p_action text,p_name text,p_user uuid,p_squad uuid,p_code text,p_game text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare me uuid := public.sb_social_touch(); mine uuid; squad public.sb_squads; heir uuid;
begin
  select m.squad_id into mine from public.sb_squad_members m where m.user_id=me;
  if p_action='create' then
    if mine is not null then raise exception 'in_squad'; end if;
    if p_name is null or char_length(btrim(p_name)) not between 1 and 32
      or p_name ~ '[[:cntrl:]‪-‮⁦-⁩]' then raise exception 'invalid'; end if;
    begin
      insert into public.sb_squads(name,leader_id) values(btrim(p_name),me) returning id into mine;
    exception when unique_violation then raise exception 'name_taken';
    end;
    insert into public.sb_squad_members(user_id,squad_id) values(me,mine);
  elsif p_action in ('join','decline') then
    if p_squad is null then raise exception 'invalid'; end if;
    if p_action='decline' then
      delete from public.sb_squad_invites where squad_id=p_squad and user_id=me;
    elsif mine is distinct from p_squad then
      if mine is not null then raise exception 'in_squad'; end if;
      perform 1 from public.sb_squads where id=p_squad for update;
      if not found or not exists(select 1 from public.sb_squad_invites where squad_id=p_squad and user_id=me) then
        raise exception 'no_invite';
      end if;
      if (select count(*) from public.sb_squad_members where squad_id=p_squad)>=200 then raise exception 'squad_full'; end if;
      delete from public.sb_squad_invites where squad_id=p_squad and user_id=me;
      insert into public.sb_squad_members(user_id,squad_id) values(me,p_squad);
    end if;
  elsif p_action='leave' then
    if mine is not null then
      select * into squad from public.sb_squads where id=mine for update;
      delete from public.sb_squad_members where user_id=me and squad_id=mine;
      if found then
        -- The oldest remaining member inherits leadership; the last one closes the squad.
        select m.user_id into heir from public.sb_squad_members m where m.squad_id=mine
        order by m.joined_at,m.user_id limit 1;
        if heir is null then delete from public.sb_squads where id=mine;
        elsif squad.leader_id=me then update public.sb_squads set leader_id=heir where id=mine;
        end if;
      end if;
    end if;
  elsif p_action in ('invite','kick','lobby') then
    if mine is null then raise exception 'no_squad'; end if;
    select * into squad from public.sb_squads where id=mine for update;
    if not found or not exists(select 1 from public.sb_squad_members where user_id=me and squad_id=mine) then
      raise exception 'no_squad';
    end if;
    if p_action='invite' then
      if p_user is null or p_user=me then raise exception 'invalid'; end if;
      if not exists(select 1 from public.sb_friendships where user_a=least(me,p_user) and user_b=greatest(me,p_user)) then
        raise exception 'not_friend';
      end if;
      if not exists(select 1 from public.sb_squad_members where user_id=p_user and squad_id=mine)
        and not exists(select 1 from public.sb_squad_invites where squad_id=mine and user_id=p_user) then
        if (select count(*) from public.sb_squad_members where squad_id=mine)>=200 then raise exception 'squad_full'; end if;
        if (select count(*) from public.sb_squad_invites where squad_id=mine)>=50 then raise exception 'invite_limit'; end if;
        insert into public.sb_squad_invites(squad_id,user_id,from_id) values(mine,p_user,me);
      end if;
    elsif squad.leader_id<>me then
      raise exception 'not_leader';
    elsif p_action='kick' then
      if p_user is null or p_user=me then raise exception 'invalid'; end if;
      delete from public.sb_squad_members where user_id=p_user and squad_id=mine;
    else
      -- A null code clears the share; null values never match the checks below.
      if p_code !~ '^[0-9A-F]{8}$' or p_game !~ '^[a-z0-9.-]{1,80}$' then raise exception 'invalid'; end if;
      update public.sb_squads set lobby_code=p_code,lobby_game=case when p_code is null then null else p_game end,
        lobby_at=case when p_code is null then null else now() end where id=mine;
    end if;
  else
    raise exception 'invalid';
  end if;
  return public.sb_social_view(me);
end; $$;
revoke all on function public.sb_squads(text,text,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.sb_squads(text,text,uuid,uuid,text,text) to authenticated;
commit;
