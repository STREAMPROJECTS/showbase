-- After profile-view.sql (2026-12-17); safe to run again. Adds one function and changes no table.
-- A person's public profile, as Steam shows it to anyone with the link: the name, the picture, the look,
-- the clan and every game played or hosted with its achievements. By the owner's decision of 2026-12-17
-- profiles are public: anyone may read this one without signing in. Never the friend code, friends or
-- their number, the last time online, devices, e-mail or sign-in details. An unknown id answers null.
begin;
create or replace function public.sb_profile_public(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if p_user is null or not exists (select 1 from public.sb_profiles p where p.id=p_user) then return null; end if;
  return jsonb_build_object(
    'card',public.sb_social_card(p_user),
    'look',(select jsonb_build_object('bio',p.bio,'background',p.background,'accent',p.accent,'frame',p.frame,'title',p.title)
      from public.sb_profiles p where p.id=p_user),
    'squad',(select q.name from public.sb_squad_members m join public.sb_squads q on q.id=m.squad_id where m.user_id=p_user),
    -- The same cards as sb_profile_view() in profile-view.sql.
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
revoke all on function public.sb_profile_public(uuid) from public;
grant execute on function public.sb_profile_public(uuid) to anon,authenticated;
notify pgrst, 'reload schema';
commit;
