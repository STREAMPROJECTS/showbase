-- Additive. Apply after schema.sql with a role that can read Supabase Auth (ADR 0025).
-- Requires the owner's approval. Until then SupabasePlatform answers 503 for friends and squads.
-- Clients never touch these tables: every read and write goes through the three RPCs below.
begin;
create table public.sb_social_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  friend_code text not null unique check (friend_code ~ '^[0-9A-HJKMNP-TV-Z]{8}$'),
  last_seen timestamptz,
  code_misses integer not null default 0 check (code_misses>=0),
  code_window timestamptz
);
create table public.sb_friend_requests (
  from_id uuid not null references auth.users(id) on delete cascade,
  to_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default clock_timestamp(),
  primary key (from_id,to_id), check (from_id<>to_id)
);
create index sb_friend_requests_to on public.sb_friend_requests(to_id);
-- One row per pair, smaller identifier first.
create table public.sb_friendships (
  user_a uuid not null references auth.users(id) on delete cascade,
  user_b uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default clock_timestamp(),
  primary key (user_a,user_b), check (user_a<user_b)
);
create index sb_friendships_b on public.sb_friendships(user_b);
create table public.sb_squads (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 32 and name !~ '[[:cntrl:]‪-‮⁦-⁩]'),
  leader_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default clock_timestamp(),
  lobby_code text check (lobby_code ~ '^[0-9A-F]{8}$'),
  lobby_game text check (lobby_game ~ '^[a-z0-9.-]{1,80}$'),
  lobby_at timestamptz,
  check ((lobby_code is null)=(lobby_at is null) and (lobby_code is not null or lobby_game is null))
);
-- The primary key keeps every user in at most one squad.
create table public.sb_squad_members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  squad_id uuid not null references public.sb_squads(id) on delete cascade,
  joined_at timestamptz not null default clock_timestamp()
);
create index sb_squad_members_squad on public.sb_squad_members(squad_id,joined_at);
-- Clan names do not repeat between people, whatever the letter case.
create unique index sb_squads_name on public.sb_squads(lower(name));
create table public.sb_squad_invites (
  squad_id uuid not null references public.sb_squads(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  from_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default clock_timestamp(),
  primary key (squad_id,user_id), check (user_id<>from_id)
);
create index sb_squad_invites_user on public.sb_squad_invites(user_id);
alter table public.sb_social_profiles enable row level security;
alter table public.sb_friend_requests enable row level security;
alter table public.sb_friendships enable row level security;
alter table public.sb_squads enable row level security;
alter table public.sb_squad_members enable row level security;
alter table public.sb_squad_invites enable row level security;
revoke all on public.sb_social_profiles,public.sb_friend_requests,public.sb_friendships,
  public.sb_squads,public.sb_squad_members,public.sb_squad_invites from public,anon,authenticated;

-- Internal helpers run with the caller's rights and are not executable by clients.
-- Eight symbols of Crockford base32 from 40 random bits of gen_random_uuid().
create function public.sb_social_code() returns text
language plpgsql volatile set search_path='' as $$
declare seed bytea := decode(substr(replace(gen_random_uuid()::text,'-',''),1,10),'hex');
  bits bigint := 0; code text := '';
begin
  for i in 0..4 loop bits := (bits<<8) | get_byte(seed,i); end loop;
  for i in 0..7 loop
    code := code || substr('0123456789ABCDEFGHJKMNPQRSTVWXYZ',((bits>>(35-5*i)) & 31)::integer+1,1);
  end loop;
  return code;
end; $$;
-- Every social call refreshes presence and creates the stable friend code on first use.
create function public.sb_social_touch() returns uuid
language plpgsql set search_path='' as $$
declare me uuid := auth.uid(); attempt integer := 0;
begin
  if me is null then raise exception 'denied' using errcode='42501'; end if;
  update public.sb_social_profiles set last_seen=now() where user_id=me;
  if found then return me; end if;
  loop
    begin
      insert into public.sb_social_profiles(user_id,friend_code,last_seen) values(me,public.sb_social_code(),now())
      on conflict(user_id) do update set last_seen=excluded.last_seen;
      return me;
    exception when unique_violation then
      attempt := attempt+1;
      if attempt>=5 then raise; end if;
    end;
  end loop;
end; $$;
create function public.sb_social_friends(p_user uuid) returns bigint
language sql stable set search_path='' as $$
  select (select count(*) from public.sb_friendships where user_a=p_user)
    +(select count(*) from public.sb_friendships where user_b=p_user)
$$;
-- Only the display name and an optional Twitch avatar leave the database.
create function public.sb_social_card(p_user uuid) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object('id',p_user,
    'name',coalesce((select p.name from public.sb_profiles p where p.id=p_user),'Участник'),
    'avatar',(select nullif(coalesce(i.identity_data->>'picture',i.identity_data->>'avatar_url'),'')
      from auth.identities i where i.user_id=p_user and i.provider='twitch'
      order by i.last_sign_in_at desc nulls last limit 1))
$$;
create function public.sb_social_view(p_me uuid) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object(
    'me',public.sb_social_card(p_me)||jsonb_build_object('friendCode',
      (select sp.friend_code from public.sb_social_profiles sp where sp.user_id=p_me)),
    'friends',coalesce((select jsonb_agg(public.sb_social_card(f.id)||jsonb_build_object(
        'status',case when sp.last_seen>=now()-interval '90 seconds' then 'online' else 'offline' end,
        'lastSeen',floor(extract(epoch from sp.last_seen)*1000)::bigint,
        'squadId',m.squad_id) order by sp.last_seen desc nulls last,f.id)
      from (select case when x.user_a=p_me then x.user_b else x.user_a end as id
        from public.sb_friendships x where x.user_a=p_me or x.user_b=p_me) f
      left join public.sb_social_profiles sp on sp.user_id=f.id
      left join public.sb_squad_members m on m.user_id=f.id),'[]'::jsonb),
    'incoming',coalesce((select jsonb_agg(public.sb_social_card(r.from_id)||jsonb_build_object(
        'at',floor(extract(epoch from r.created_at)*1000)::bigint) order by r.created_at desc,r.from_id)
      from public.sb_friend_requests r where r.to_id=p_me),'[]'::jsonb),
    'outgoing',coalesce((select jsonb_agg(public.sb_social_card(r.to_id)||jsonb_build_object(
        'at',floor(extract(epoch from r.created_at)*1000)::bigint) order by r.created_at desc,r.to_id)
      from public.sb_friend_requests r where r.from_id=p_me),'[]'::jsonb),
    'squad',(select jsonb_build_object('id',s.id,'name',s.name,'leaderId',s.leader_id,
        'createdAt',floor(extract(epoch from s.created_at)*1000)::bigint,
        'members',(select jsonb_agg(public.sb_social_card(x.user_id)||jsonb_build_object(
            'status',case when sp.last_seen>=now()-interval '90 seconds' then 'online' else 'offline' end,
            'leader',x.user_id=s.leader_id) order by x.joined_at,x.user_id)
          from public.sb_squad_members x left join public.sb_social_profiles sp on sp.user_id=x.user_id
          where x.squad_id=s.id),
        'invited',coalesce((select jsonb_agg(jsonb_build_object('id',i.user_id,
            'name',coalesce(p.name,'Участник')) order by i.created_at,i.user_id)
          from public.sb_squad_invites i left join public.sb_profiles p on p.id=i.user_id
          where i.squad_id=s.id),'[]'::jsonb),
        'lobby',case when s.lobby_code is null then null else jsonb_build_object('code',s.lobby_code,
          'gameId',s.lobby_game,'sharedAt',floor(extract(epoch from s.lobby_at)*1000)::bigint) end)
      from public.sb_squad_members own join public.sb_squads s on s.id=own.squad_id
      where own.user_id=p_me),
    'squadInvites',coalesce((select jsonb_agg(jsonb_build_object('squadId',s.id,'name',s.name,
        'from',jsonb_build_object('id',i.from_id,'name',coalesce(p.name,'Участник')),
        'at',floor(extract(epoch from i.created_at)*1000)::bigint) order by i.created_at desc,s.id)
      from public.sb_squad_invites i join public.sb_squads s on s.id=i.squad_id
      left join public.sb_profiles p on p.id=i.from_id where i.user_id=p_me),'[]'::jsonb))
$$;
create function public.sb_social_befriend(p_me uuid,p_other uuid) returns void
language plpgsql set search_path='' as $$
begin
  if public.sb_social_friends(p_me)>=200 then raise exception 'friend_limit'; end if;
  if public.sb_social_friends(p_other)>=200 then raise exception 'their_friend_limit'; end if;
  insert into public.sb_friendships(user_a,user_b) values(least(p_me,p_other),greatest(p_me,p_other))
  on conflict do nothing;
  delete from public.sb_friend_requests
  where (from_id=p_me and to_id=p_other) or (from_id=p_other and to_id=p_me);
end; $$;
revoke all on function public.sb_social_code(),public.sb_social_touch(),public.sb_social_friends(uuid),
  public.sb_social_card(uuid),public.sb_social_view(uuid),public.sb_social_befriend(uuid,uuid)
  from public,anon,authenticated;

-- Failures raise the keys listed in contracts.ts. An unknown code is returned instead,
-- so that its miss counter commits.
-- The view is STABLE and reads the snapshot of its own statement, so every RPC
-- touches and changes in earlier statements before building it.
create function public.sb_social() returns jsonb
language plpgsql security definer set search_path='' as $$
declare me uuid := public.sb_social_touch();
begin
  return public.sb_social_view(me);
end; $$;
create function public.sb_friends(p_action text,p_code text,p_user uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare me uuid := public.sb_social_touch(); other uuid; profile public.sb_social_profiles; recent boolean;
begin
  if p_action='request' then
    select * into strict profile from public.sb_social_profiles where user_id=me;
    recent := coalesce(profile.code_window>now()-interval '10 minutes',false);
    if recent and profile.code_misses>=10 then raise exception 'too_many_codes'; end if;
    if p_code is null or p_code !~ '^[0-9A-HJKMNP-TV-Z]{8}$' then raise exception 'invalid'; end if;
    select sp.user_id into other from public.sb_social_profiles sp join auth.users u on u.id=sp.user_id
    where sp.friend_code=p_code and (u.banned_until is null or u.banned_until<=now());
    if other is null then
      update public.sb_social_profiles set code_misses=case when recent then code_misses+1 else 1 end,
        code_window=case when recent then code_window else now() end where user_id=me;
      return jsonb_build_object('error','code_not_found');
    end if;
    if other=me then raise exception 'self'; end if;
  elsif p_action in ('accept','decline','cancel','remove') and p_user is not null and p_user<>me then
    other := p_user;
  else
    raise exception 'invalid';
  end if;
  -- Per-user locks in a fixed order serialize both sides of the pair and their limits.
  perform pg_advisory_xact_lock(hashtextextended('sb_social:'||least(me,other)::text,0));
  perform pg_advisory_xact_lock(hashtextextended('sb_social:'||greatest(me,other)::text,0));
  if p_action='request' then
    if exists(select 1 from public.sb_friendships where user_a=least(me,other) and user_b=greatest(me,other)) then
      raise exception 'already_friends';
    end if;
    if exists(select 1 from public.sb_friend_requests where from_id=other and to_id=me) then
      perform public.sb_social_befriend(me,other);
    elsif not exists(select 1 from public.sb_friend_requests where from_id=me and to_id=other) then
      if (select count(*) from public.sb_friend_requests where from_id=me)>=50 then raise exception 'outgoing_limit'; end if;
      if public.sb_social_friends(me)>=200 then raise exception 'friend_limit'; end if;
      if (select count(*) from public.sb_friend_requests where to_id=other)>=100 then raise exception 'incoming_limit'; end if;
      insert into public.sb_friend_requests(from_id,to_id) values(me,other);
    end if;
  elsif p_action='accept' then
    if not exists(select 1 from public.sb_friendships where user_a=least(me,other) and user_b=greatest(me,other)) then
      if not exists(select 1 from public.sb_friend_requests where from_id=other and to_id=me) then
        raise exception 'no_request';
      end if;
      perform public.sb_social_befriend(me,other);
    end if;
  elsif p_action='decline' then
    delete from public.sb_friend_requests where from_id=other and to_id=me;
  elsif p_action='cancel' then
    delete from public.sb_friend_requests where from_id=me and to_id=other;
  else
    -- Squad membership is independent of the friendship.
    delete from public.sb_friendships where user_a=least(me,other) and user_b=greatest(me,other);
  end if;
  return public.sb_social_view(me);
end; $$;
-- Any member may invite their own friends. Only the leader kicks and shares the lobby.
create function public.sb_squads(p_action text,p_name text,p_user uuid,p_squad uuid,p_code text,p_game text) returns jsonb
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
revoke all on function public.sb_social(),public.sb_friends(text,text,uuid),
  public.sb_squads(text,text,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.sb_social(),public.sb_friends(text,text,uuid),
  public.sb_squads(text,text,uuid,uuid,text,text) to authenticated;
commit;
