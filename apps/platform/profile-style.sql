-- After schema.sql and social.sql (2026-12-10); safe to run again. The profile's look, as in Steam:
-- avatar, background, accent colour and a short bio. Presets only, no uploads. contracts.ts repeats
-- the allowed values.
begin;
alter table public.sb_profiles
  add column if not exists bio text not null default '' check (char_length(bio)<=140 and bio !~ '[[:cntrl:]]'),
  add column if not exists background text not null default 'violet'
    check (background in ('violet','sunset','ocean','forest','night','candy','gold','paper')),
  add column if not exists avatar text not null default 'twitch'
    check (avatar in ('twitch','fox','frog','cat','panda','octopus','unicorn','penguin','tiger','owl','duck',
      'bear','alien','robot','ghost','dice','pizza','cactus','rocket','crown')),
  add column if not exists accent text not null default 'lime'
    check (accent in ('lime','yellow','pink','sky','orange','mint'));
-- Each account edits only its own row (policy sb_profile_update from schema.sql).
grant update(bio,background,avatar,accent) on public.sb_profiles to authenticated;
-- Friends see the chosen avatar: the preset emoji in place of the Twitch picture. The ids and emoji
-- repeat profileAvatars in contracts.ts (tests/platform-supabase.mjs checks the card).
create or replace function public.sb_profile_picture(p_user uuid) returns text
language sql stable set search_path='' as $$
  select case p.avatar
    when 'fox' then '🦊' when 'frog' then '🐸' when 'cat' then '🐱' when 'panda' then '🐼'
    when 'octopus' then '🐙' when 'unicorn' then '🦄' when 'penguin' then '🐧' when 'tiger' then '🐯'
    when 'owl' then '🦉' when 'duck' then '🦆' when 'bear' then '🐻' when 'alien' then '👾'
    when 'robot' then '🤖' when 'ghost' then '👻' when 'dice' then '🎲' when 'pizza' then '🍕'
    when 'cactus' then '🌵' when 'rocket' then '🚀' when 'crown' then '👑' end
  from public.sb_profiles p where p.id=p_user
$$;
revoke all on function public.sb_profile_picture(uuid) from public,anon,authenticated;
-- social.sql's friend card, when it is installed (it is re-applied after social.sql on a new database).
do $$
begin
  if to_regprocedure('public.sb_social_card(uuid)') is not null then
    create or replace function public.sb_social_card(p_user uuid) returns jsonb
    language sql stable set search_path='' as $card$
      select jsonb_build_object('id',p_user,
        'name',coalesce((select p.name from public.sb_profiles p where p.id=p_user),'Участник'),
        'avatar',coalesce(public.sb_profile_picture(p_user),
          (select nullif(coalesce(i.identity_data->>'picture',i.identity_data->>'avatar_url'),'')
            from auth.identities i where i.user_id=p_user and i.provider='twitch'
            order by i.last_sign_in_at desc nulls last limit 1)))
    $card$;
  end if;
end
$$;
notify pgrst, 'reload schema';
commit;
