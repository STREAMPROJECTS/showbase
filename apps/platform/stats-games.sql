-- After stats.sql (2026-12-10). Statistics and achievements per game, as in Steam, and the organizer's
-- own card in each game: rounds run and the biggest crowd. Additive: sb_achievements keeps its rows
-- and is no longer written. achievements.ts repeats the thresholds below.
begin;
create table public.sb_game_achievements (
  user_id uuid not null references auth.users(id) on delete cascade,
  game_id text not null references public.sb_catalog(id),
  id text not null check (id in ('first-game','first-win','podium','regular','champion','marathon',
    'host-first','host-regular','host-crowd','host-arena')),
  earned_at timestamptz not null default now(),
  primary key (user_id,game_id,id)
);
create table public.sb_host_stats (
  user_id uuid not null references auth.users(id) on delete cascade,
  game_id text not null references public.sb_catalog(id),
  rounds integer not null check (rounds>=0),
  best_crowd integer not null check (best_crowd>=0),
  last_hosted timestamptz not null,
  primary key (user_id,game_id)
);
alter table public.sb_game_achievements enable row level security;
alter table public.sb_host_stats enable row level security;
revoke all on public.sb_game_achievements,public.sb_host_stats from public,anon,authenticated;

-- Grants every achievement of one game whose threshold the account's totals in that game have crossed.
create function public.sb_game_award(p_user uuid,p_game text) returns void
language sql set search_path='' as $$
  insert into public.sb_game_achievements(user_id,game_id,id)
  select p_user,p_game,a.id
  from (select coalesce(s.games,0) as g,coalesce(s.wins,0) as w,coalesce(s.seconds,0) as t,s.best_rank as r,
      coalesce(h.rounds,0) as hr,coalesce(h.best_crowd,0) as hc
    from (select 1) one
    left join public.sb_player_stats s on s.user_id=p_user and s.game_id=p_game
    left join public.sb_host_stats h on h.user_id=p_user and h.game_id=p_game) x
  cross join lateral (values ('first-game',x.g>=1),('first-win',x.w>=1),('podium',coalesce(x.r<=3,false)),
    ('regular',x.g>=10),('champion',x.w>=10),('marathon',x.t>=3600),
    ('host-first',x.hr>=1),('host-regular',x.hr>=10),('host-crowd',x.hc>=10),('host-arena',x.hc>=50)) as a(id,reached)
  where a.reached
  on conflict do nothing
$$;
revoke all on function public.sb_game_award(uuid,text) from public,anon,authenticated;

-- Players keep what they earned: each game's achievements, dated as before where the date is known.
insert into public.sb_game_achievements(user_id,game_id,id,earned_at)
select s.user_id,s.game_id,a.id,coalesce(old.earned_at,s.last_played)
from public.sb_player_stats s
cross join lateral (values ('first-game',s.games>=1),('first-win',s.wins>=1),('podium',coalesce(s.best_rank<=3,false)),
  ('regular',s.games>=10),('champion',s.wins>=10),('marathon',s.seconds>=3600)) as a(id,reached)
left join public.sb_achievements old on old.user_id=s.user_id and old.id=a.id
where a.reached
on conflict do nothing;
-- Organizer cards start from the rounds still kept (the last 25 hours).
insert into public.sb_host_stats(user_id,game_id,rounds,best_crowd,last_hosted)
select r.owner_id,r.game_id,count(*),max(r.players),max(r.created_at) from public.sb_rounds r
where r.players>0 group by r.owner_id,r.game_id
on conflict do nothing;
select public.sb_game_award(h.user_id,h.game_id) from public.sb_host_stats h;

create or replace function public.sb_record_results(p_room text,p_device text,p_game text,p_round text,
  p_seconds integer,p_players jsonb) returns integer
language plpgsql security definer set search_path='' as $$
declare me uuid := auth.uid(); existing public.sb_rounds; known boolean; fresh integer;
  recent_rounds bigint; recent_players bigint; lock_key bigint; entry record; counted integer := 0; crowd integer;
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
      perform public.sb_game_award(entry.user_id,p_game);
    end if;
  end loop;
  update public.sb_rounds set players=players+counted where room_code=p_room and round=p_round
  returning players into crowd;
  -- The organizer's own card for this game: rounds run and the biggest crowd.
  insert into public.sb_host_stats as h(user_id,game_id,rounds,best_crowd,last_hosted)
  values(me,p_game,case when known then 0 else 1 end,crowd,now())
  on conflict(user_id,game_id) do update set rounds=h.rounds+excluded.rounds,
    best_crowd=greatest(h.best_crowd,excluded.best_crowd),last_hosted=excluded.last_hosted;
  perform public.sb_game_award(me,p_game);
  return counted;
end; $$;
-- Only the caller's own cards: every game played or hosted, latest first. Times are epoch milliseconds.
create or replace function public.sb_profile_stats() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'denied' using errcode='42501'; end if;
  return jsonb_build_object(
    'games',coalesce((select jsonb_agg(jsonb_build_object('gameId',x.game_id,'title',g.title,
        'games',coalesce(s.games,0),'wins',coalesce(s.wins,0),'seconds',coalesce(s.seconds,0),'bestRank',s.best_rank,
        'hosted',coalesce(h.rounds,0),'bestCrowd',coalesce(h.best_crowd,0),
        'lastPlayed',floor(extract(epoch from greatest(s.last_played,h.last_hosted))*1000)::bigint)
        order by greatest(s.last_played,h.last_hosted) desc,x.game_id)
      from (select p.game_id from public.sb_player_stats p where p.user_id=me
        union select o.game_id from public.sb_host_stats o where o.user_id=me) x
      join public.sb_catalog g on g.id=x.game_id
      left join public.sb_player_stats s on s.user_id=me and s.game_id=x.game_id
      left join public.sb_host_stats h on h.user_id=me and h.game_id=x.game_id),'[]'::jsonb),
    'achievements',coalesce((select jsonb_agg(jsonb_build_object('gameId',a.game_id,'id',a.id,
        'earnedAt',floor(extract(epoch from a.earned_at)*1000)::bigint) order by a.earned_at,a.game_id,a.id)
      from public.sb_game_achievements a where a.user_id=me),'[]'::jsonb));
end; $$;
commit;
