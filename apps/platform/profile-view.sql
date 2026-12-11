-- After social.sql, stats-games.sql and profile-style.sql (2026-12-11); safe to run again. Adds one function and
-- changes no table. Another person's profile as Steam shows it to friends: the look, every game played or hosted
-- with its achievements, friends and clan. Only the person, their friends and members of the same clan may read
-- it; anyone else gets 42501. Never the friend code, devices or sign-in details.
begin;
create or replace function public.sb_profile_view(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare me uuid := auth.uid();
begin
  if me is null or p_user is null then raise exception 'denied' using errcode='42501'; end if;
  if p_user<>me
    and not exists (select 1 from public.sb_friendships f where f.user_a=least(me,p_user) and f.user_b=greatest(me,p_user))
    and not exists (select 1 from public.sb_squad_members a join public.sb_squad_members b on b.squad_id=a.squad_id
      where a.user_id=me and b.user_id=p_user)
  then raise exception 'denied' using errcode='42501'; end if;
  if not exists (select 1 from public.sb_profiles p where p.id=p_user) then raise exception 'denied' using errcode='42501'; end if;
  return jsonb_build_object(
    'card',public.sb_social_card(p_user),
    'look',(select jsonb_build_object('bio',p.bio,'background',p.background,'accent',p.accent,'frame',p.frame,'title',p.title)
      from public.sb_profiles p where p.id=p_user),
    'lastSeen',(select floor(extract(epoch from s.last_seen)*1000)::bigint from public.sb_social_profiles s where s.user_id=p_user),
    'friends',(select count(*) from public.sb_friendships f where f.user_a=p_user or f.user_b=p_user),
    'squad',(select q.name from public.sb_squad_members m join public.sb_squads q on q.id=m.squad_id where m.user_id=p_user),
    'library',coalesce((select jsonb_agg(l.game_id order by l.game_id) from public.sb_library l where l.user_id=p_user),'[]'::jsonb),
    -- The same cards as sb_profile_stats() in stats-games.sql, for p_user.
    'games',coalesce((select jsonb_agg(jsonb_build_object('gameId',x.game_id,'title',g.title,
        'games',coalesce(s.games,0),'wins',coalesce(s.wins,0),'seconds',coalesce(s.seconds,0),'bestRank',s.best_rank,
        'hosted',coalesce(h.rounds,0),'bestCrowd',coalesce(h.best_crowd,0),
        'lastPlayed',floor(extract(epoch from greatest(s.last_played,h.last_hosted))*1000)::bigint)
        order by greatest(s.last_played,h.last_hosted) desc,x.game_id)
      from (select p.game_id from public.sb_player_stats p where p.user_id=p_user
        union select o.game_id from public.sb_host_stats o where o.user_id=p_user) x
      join public.sb_catalog g on g.id=x.game_id
      left join public.sb_player_stats s on s.user_id=p_user and s.game_id=x.game_id
      left join public.sb_host_stats h on h.user_id=p_user and h.game_id=x.game_id),'[]'::jsonb),
    'achievements',coalesce((select jsonb_agg(jsonb_build_object('gameId',a.game_id,'id',a.id,
        'earnedAt',floor(extract(epoch from a.earned_at)*1000)::bigint) order by a.earned_at,a.game_id,a.id)
      from public.sb_game_achievements a where a.user_id=p_user),'[]'::jsonb));
end; $$;
revoke all on function public.sb_profile_view(uuid) from public,anon;
grant execute on function public.sb_profile_view(uuid) to authenticated;
notify pgrst, 'reload schema';
commit;
