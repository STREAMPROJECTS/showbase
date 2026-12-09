-- Additive. Apply after schema.sql, directory.sql and public-devices.sql (ADR 0026).
-- Requires the owner's approval. Until then SupabasePlatform answers 503 for player statistics.
-- Clients never touch these tables: every read and write goes through the three RPCs below.
-- Limits repeat statsLimits in contracts.ts; achievement thresholds repeat achievements.ts.
begin;
-- A signed-in player's page asks for a ticket and hands it to the organizer's Host.
-- The Host never sees the player's session; the ticket only names the player for this room.
create table public.sb_play_tickets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  room_code text not null check (room_code ~ '^[A-F0-9]{8}$'),
  created_at timestamptz not null default now()
);
create index sb_play_tickets_user on public.sb_play_tickets(user_id,room_code,created_at);
create index sb_play_tickets_age on public.sb_play_tickets(created_at);
-- Reported rounds and their counted players. Kept 25 hours: longer than any ticket that
-- could still count, so a repeated report is recognised and never counted twice.
create table public.sb_rounds (
  room_code text not null check (room_code ~ '^[A-F0-9]{8}$'),
  round text not null check (char_length(round) between 1 and 120 and round !~ '[[:cntrl:]]'),
  owner_id uuid not null references auth.users(id) on delete cascade,
  game_id text not null references public.sb_catalog(id),
  seconds integer not null check (seconds between 0 and 14400),
  players integer not null default 0 check (players>=0),
  created_at timestamptz not null default now(),
  primary key (room_code,round)
);
create index sb_rounds_owner on public.sb_rounds(owner_id,created_at);
create index sb_rounds_age on public.sb_rounds(created_at);
create table public.sb_round_players (
  room_code text not null,
  round text not null,
  ticket uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  won boolean not null,
  rank integer check (rank between 1 and 1000),
  seconds integer not null check (seconds between 0 and 14400),
  recorded_at timestamptz not null default now(),
  primary key (room_code,round,ticket),
  foreign key (room_code,round) references public.sb_rounds(room_code,round) on delete cascade
);
create index sb_round_players_user on public.sb_round_players(user_id);
-- Permanent totals per player and game, and the moment each achievement was first reached.
create table public.sb_player_stats (
  user_id uuid not null references auth.users(id) on delete cascade,
  game_id text not null references public.sb_catalog(id),
  games integer not null check (games>=0),
  wins integer not null check (wins between 0 and games),
  seconds bigint not null check (seconds>=0),
  best_rank integer check (best_rank between 1 and 1000),
  last_played timestamptz not null,
  primary key (user_id,game_id)
);
create table public.sb_achievements (
  user_id uuid not null references auth.users(id) on delete cascade,
  id text not null check (id in ('first-game','first-win','podium','regular','champion','marathon')),
  earned_at timestamptz not null default now(),
  primary key (user_id,id)
);
alter table public.sb_play_tickets enable row level security;
alter table public.sb_rounds enable row level security;
alter table public.sb_round_players enable row level security;
alter table public.sb_player_stats enable row level security;
alter table public.sb_achievements enable row level security;
revoke all on public.sb_play_tickets,public.sb_rounds,public.sb_round_players,
  public.sb_player_stats,public.sb_achievements from public,anon,authenticated;

-- Internal helpers run with the caller's rights and are not executable by clients.
-- Checks one reported player without ever raising on malformed input.
create function public.sb_stats_entry(p jsonb) returns boolean
language plpgsql immutable set search_path='' as $$
begin
  if jsonb_typeof(p) is distinct from 'object' then return false; end if;
  if jsonb_typeof(p->'ticket') is distinct from 'string'
    or (p->>'ticket') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return false; end if;
  if jsonb_typeof(p->'won') is distinct from 'boolean' then return false; end if;
  if jsonb_typeof(p->'seconds') is distinct from 'number' or (p->>'seconds') !~ '^[0-9]{1,5}$' then return false; end if;
  if (p->>'seconds')::integer>14400 then return false; end if;
  if p->'rank' is not null and jsonb_typeof(p->'rank')<>'null' then
    if jsonb_typeof(p->'rank')<>'number' or (p->>'rank') !~ '^[0-9]{1,4}$' then return false; end if;
    if (p->>'rank')::integer not between 1 and 1000 then return false; end if;
  end if;
  return true;
end; $$;
-- Grants every achievement whose threshold the player's totals have crossed.
create function public.sb_stats_award(p_user uuid) returns void
language sql set search_path='' as $$
  insert into public.sb_achievements(user_id,id)
  select p_user,a.id
  from (select coalesce(sum(s.games),0) as g,coalesce(sum(s.wins),0) as w,coalesce(sum(s.seconds),0) as t,
      min(s.best_rank) as r from public.sb_player_stats s where s.user_id=p_user) x
  cross join lateral (values ('first-game',x.g>=1),('first-win',x.w>=1),('podium',x.r<=3),
    ('regular',x.g>=10),('champion',x.w>=10),('marathon',x.t>=3600)) as a(id,reached)
  where a.reached
  on conflict do nothing
$$;
revoke all on function public.sb_stats_entry(jsonb),public.sb_stats_award(uuid) from public,anon,authenticated;

-- Reuses the caller's ticket for the room while it is younger than 12 hours.
-- A ticket counts for 24 hours, so a handed-out ticket stays valid for at least 12 more.
create function public.sb_issue_ticket(p_room text) returns uuid
language plpgsql security definer set search_path='' as $$
declare me uuid := auth.uid(); issued uuid;
begin
  if me is null then raise exception 'denied' using errcode='42501'; end if;
  if p_room is null or p_room !~ '^[A-F0-9]{8}$' then raise exception 'invalid'; end if;
  perform pg_advisory_xact_lock(hashtextextended('sb_tickets:'||me::text,0));
  select t.id into issued from public.sb_play_tickets t
  where t.user_id=me and t.room_code=p_room and t.created_at>now()-interval '12 hours'
  order by t.created_at desc limit 1;
  if issued is not null then return issued; end if;
  -- Expired tickets can never count again: prune the caller's and a bounded batch of others.
  delete from public.sb_play_tickets where user_id=me and created_at<=now()-interval '24 hours';
  delete from public.sb_play_tickets where id in (select x.id from public.sb_play_tickets x
    where x.created_at<=now()-interval '24 hours' limit 100);
  if (select count(*) from public.sb_play_tickets where user_id=me)>=100 then raise exception 'ticket_limit'; end if;
  insert into public.sb_play_tickets(user_id,room_code) values(me,p_room) returning id into issued;
  return issued;
end; $$;
-- The caller must own the room's live device registration. Tickets that are unknown, expired,
-- issued for another room or already counted for this round are skipped without an error.
-- Returns the number of newly counted players.
create function public.sb_record_results(p_room text,p_device text,p_game text,p_round text,
  p_seconds integer,p_players jsonb) returns integer
language plpgsql security definer set search_path='' as $$
declare me uuid := auth.uid(); existing public.sb_rounds; known boolean; fresh integer;
  recent_rounds bigint; recent_players bigint; lock_key bigint; entry record; counted integer := 0;
begin
  if me is null then raise exception 'denied' using errcode='42501'; end if;
  if p_room is null or p_room !~ '^[A-F0-9]{8}$' or p_device is null or p_device !~ '^[a-f0-9]{64}$'
    or p_game is null or p_round is null or char_length(p_round) not between 1 and 120 or p_round ~ '[[:cntrl:]]'
    or p_seconds is null or p_seconds not between 0 and 14400
    or p_players is null or jsonb_typeof(p_players) is distinct from 'array' then raise exception 'invalid'; end if;
  if jsonb_array_length(p_players) not between 1 and 80 then raise exception 'invalid'; end if;
  if exists(select 1 from jsonb_array_elements(p_players) e(v) where not public.sb_stats_entry(e.v)) then
    raise exception 'invalid';
  end if;
  if not exists(select 1 from public.sb_devices d where d.id=p_device and d.room_code=p_room
    and d.owner_id=me and not d.revoked) then raise exception 'device'; end if;
  if not exists(select 1 from public.sb_catalog g where g.id=p_game) then raise exception 'game'; end if;
  -- One report per organizer at a time keeps the hourly cap and the round row consistent.
  perform pg_advisory_xact_lock(hashtextextended('sb_results:'||me::text,0));
  -- Every new round arrives with a report, so ten pruned rounds per report keep up
  -- while bounding the rows (round players cascade) deleted in one request.
  delete from public.sb_rounds where (room_code,round) in (select r.room_code,r.round from public.sb_rounds r
    where r.created_at<now()-interval '25 hours' limit 10);
  select * into existing from public.sb_rounds where room_code=p_room and round=p_round;
  known := found;
  if known and existing.owner_id<>me then raise exception 'device'; end if;
  if known and existing.game_id<>p_game then raise exception 'round_mismatch'; end if;
  select count(distinct t.id) into fresh from jsonb_array_elements(p_players) e(v)
  join public.sb_play_tickets t on t.id=lower(e.v->>'ticket')::uuid and t.room_code=p_room
    and t.created_at>now()-interval '24 hours'
  where not exists(select 1 from public.sb_round_players rp
    where rp.room_code=p_room and rp.round=p_round and rp.ticket=t.id);
  if fresh=0 then return 0; end if;
  select count(*),coalesce(sum(r.players),0) into recent_rounds,recent_players from public.sb_rounds r
  where r.owner_id=me and r.created_at>now()-interval '1 hour';
  if (not known and recent_rounds>=240) or recent_players+fresh>30000 then raise exception 'organizer_limit'; end if;
  if not known then
    insert into public.sb_rounds(room_code,round,owner_id,game_id,seconds) values(p_room,p_round,me,p_game,p_seconds);
  end if;
  -- Per-player locks in a fixed order keep totals and achievement times exact when
  -- two organizers report the same player at once.
  for lock_key in select distinct hashtextextended('sb_player:'||t.user_id::text,0)
    from jsonb_array_elements(p_players) e(v)
    join public.sb_play_tickets t on t.id=lower(e.v->>'ticket')::uuid and t.room_code=p_room
      and t.created_at>now()-interval '24 hours'
    order by 1
  loop
    perform pg_advisory_xact_lock(lock_key);
  end loop;
  for entry in select distinct on (t.id) t.id as ticket,t.user_id,(e.v->>'won')::boolean as won,
      (e.v->>'rank')::integer as rank,least((e.v->>'seconds')::integer,p_seconds) as seconds
    from jsonb_array_elements(p_players) with ordinality as e(v,n)
    join public.sb_play_tickets t on t.id=lower(e.v->>'ticket')::uuid and t.room_code=p_room
      and t.created_at>now()-interval '24 hours'
    order by t.id,e.n
  loop
    insert into public.sb_round_players(room_code,round,ticket,user_id,won,rank,seconds)
    values(p_room,p_round,entry.ticket,entry.user_id,entry.won,entry.rank,entry.seconds)
    on conflict do nothing;
    if found then
      counted := counted+1;
      insert into public.sb_player_stats as s(user_id,game_id,games,wins,seconds,best_rank,last_played)
      values(entry.user_id,p_game,1,case when entry.won then 1 else 0 end,entry.seconds,entry.rank,now())
      on conflict(user_id,game_id) do update set games=s.games+1,wins=s.wins+excluded.wins,
        seconds=s.seconds+excluded.seconds,best_rank=least(s.best_rank,excluded.best_rank),
        last_played=excluded.last_played;
      perform public.sb_stats_award(entry.user_id);
    end if;
  end loop;
  update public.sb_rounds set players=players+counted where room_code=p_room and round=p_round;
  return counted;
end; $$;
-- Only the caller's own totals and achievements. Times are epoch milliseconds.
create function public.sb_profile_stats() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'denied' using errcode='42501'; end if;
  return jsonb_build_object(
    'games',coalesce((select jsonb_agg(jsonb_build_object('gameId',s.game_id,'title',g.title,
        'games',s.games,'wins',s.wins,'seconds',s.seconds,'bestRank',s.best_rank,
        'lastPlayed',floor(extract(epoch from s.last_played)*1000)::bigint) order by s.last_played desc,s.game_id)
      from public.sb_player_stats s join public.sb_catalog g on g.id=s.game_id where s.user_id=me),'[]'::jsonb),
    'achievements',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,
        'earnedAt',floor(extract(epoch from a.earned_at)*1000)::bigint) order by a.earned_at,a.id)
      from public.sb_achievements a where a.user_id=me),'[]'::jsonb));
end; $$;
revoke all on function public.sb_issue_ticket(text),
  public.sb_record_results(text,text,text,text,integer,jsonb),public.sb_profile_stats() from public,anon,authenticated;
grant execute on function public.sb_issue_ticket(text),
  public.sb_record_results(text,text,text,text,integer,jsonb),public.sb_profile_stats() to authenticated;
commit;
