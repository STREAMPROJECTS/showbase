-- After schema.sql, social.sql and stats-games.sql (2026-12-10); safe to run again. The profile's look, as in
-- Steam: avatar (Twitch, an uploaded picture or a preset), background, frame, accent colour, a title and a short
-- bio. Achievements in any game unlock extra backgrounds, frames and titles. contracts.ts repeats the values.
begin;
alter table public.sb_profiles
  add column if not exists bio text not null default '',
  add column if not exists background text not null default 'violet',
  add column if not exists avatar text not null default 'twitch',
  add column if not exists accent text not null default 'lime',
  add column if not exists frame text not null default 'none',
  add column if not exists title text not null default '',
  add column if not exists avatar_version integer not null default 0;
-- Named checks, replaced on every run so a new preset needs only this file.
alter table public.sb_profiles
  drop constraint if exists sb_profiles_bio_check,
  drop constraint if exists sb_profiles_background_check,
  drop constraint if exists sb_profiles_avatar_check,
  drop constraint if exists sb_profiles_accent_check,
  drop constraint if exists sb_profiles_frame_check,
  drop constraint if exists sb_profiles_title_check,
  drop constraint if exists sb_profiles_avatar_version_check,
  add constraint sb_profiles_bio_check check (char_length(bio)<=140 and bio !~ '[[:cntrl:]]'),
  add constraint sb_profiles_background_check check (background in ('violet','sunset','ocean','forest','night',
    'candy','gold','paper','confetti','neon','stage','lava','aurora','arena')),
  add constraint sb_profiles_avatar_check check (avatar in ('twitch','custom','fox','frog','cat','panda','octopus',
    'unicorn','penguin','tiger','owl','duck','bear','alien','robot','ghost','dice','pizza','cactus','rocket','crown')),
  add constraint sb_profiles_accent_check check (accent in ('lime','yellow','pink','sky','orange','mint')),
  add constraint sb_profiles_frame_check check (frame in ('none','double','laurel','stars','mic','flame')),
  add constraint sb_profiles_title_check check (title in ('','first-game','first-win','podium','regular','champion',
    'marathon','host-first','host-regular','host-crowd','host-arena')),
  add constraint sb_profiles_avatar_version_check check (avatar_version>=0);
-- Each account edits only its own row (policy sb_profile_update from schema.sql). The picture version is
-- the server's: it grows with each upload.
grant update(bio,background,avatar,accent,frame,title) on public.sb_profiles to authenticated;

-- Uploaded avatars: one small still picture per account, checked by the platform (avatar.ts) before it
-- arrives here. Pictures are public, like Twitch avatars: anyone who knows the account id may load one.
create table if not exists public.sb_avatars (
  user_id uuid primary key references auth.users(id) on delete cascade,
  type text not null check (type in ('image/webp','image/jpeg','image/png')),
  data text not null check (char_length(data) between 1 and 87384),
  updated_at timestamptz not null default now()
);
alter table public.sb_avatars enable row level security;
revoke all on public.sb_avatars from public,anon,authenticated;
grant select,insert,update(user_id,type,data,updated_at) on public.sb_avatars to authenticated;
drop policy if exists sb_avatar_own on public.sb_avatars;
create policy sb_avatar_own on public.sb_avatars for all to authenticated
  using (user_id=(select auth.uid())) with check (user_id=(select auth.uid()));

-- Every upload makes the picture the avatar under a new version, so cached copies never go stale.
create or replace function public.sb_avatar_uploaded() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  update public.sb_profiles set avatar='custom', avatar_version=avatar_version+1 where id=new.user_id;
  return null;
end
$$;
revoke all on function public.sb_avatar_uploaded() from public,anon,authenticated;
drop trigger if exists sb_avatar_uploaded on public.sb_avatars;
create trigger sb_avatar_uploaded after insert or update on public.sb_avatars
  for each row execute function public.sb_avatar_uploaded();

create or replace function public.sb_avatar(p_user uuid) returns table(type text, data text)
language sql stable security definer set search_path='' as $$
  select a.type,a.data from public.sb_avatars a where a.user_id=p_user
$$;
revoke all on function public.sb_avatar(uuid) from public;
grant execute on function public.sb_avatar(uuid) to anon,authenticated;

-- Rewards: a background, a frame or a title needs its achievement in any game. Only a changed value is
-- checked, so a look stays once chosen. The ids repeat rewardBackgrounds and rewardFrames in contracts.ts.
create or replace function public.sb_profile_look() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  need text;
begin
  if new.background is distinct from old.background then
    need := case new.background when 'confetti' then 'first-game' when 'neon' then 'first-win'
      when 'stage' then 'host-first' when 'lava' then 'marathon' when 'aurora' then 'regular'
      when 'arena' then 'host-crowd' end;
    if need is not null then
      if not exists(select 1 from public.sb_game_achievements a where a.user_id=new.id and a.id=need) then
        raise exception 'locked:%', need using errcode='42501';
      end if;
    end if;
  end if;
  if new.frame is distinct from old.frame then
    need := case new.frame when 'laurel' then 'podium' when 'stars' then 'champion' when 'mic' then 'host-regular'
      when 'flame' then 'host-arena' end;
    if need is not null then
      if not exists(select 1 from public.sb_game_achievements a where a.user_id=new.id and a.id=need) then
        raise exception 'locked:%', need using errcode='42501';
      end if;
    end if;
  end if;
  -- Lookups sit in inner statements: PL/pgSQL plans a whole condition, and only a reward needs the
  -- statistics tables of stats-games.sql.
  if new.title is distinct from old.title and new.title<>'' then
    if not exists(select 1 from public.sb_game_achievements a where a.user_id=new.id and a.id=new.title) then
      raise exception 'locked:%', new.title using errcode='42501';
    end if;
  end if;
  if new.avatar='custom' and new.avatar is distinct from old.avatar then
    if not exists(select 1 from public.sb_avatars v where v.user_id=new.id) then
      raise exception 'no picture' using errcode='42501';
    end if;
  end if;
  return new;
end
$$;
revoke all on function public.sb_profile_look() from public,anon,authenticated;
drop trigger if exists sb_profile_look on public.sb_profiles;
create trigger sb_profile_look before update on public.sb_profiles
  for each row execute function public.sb_profile_look();

-- Friends see the chosen avatar: a preset emoji, "custom:<version>" for an uploaded picture (the platform
-- turns it into the picture's address) or nothing, and then the Twitch picture.
create or replace function public.sb_profile_picture(p_user uuid) returns text
language sql stable set search_path='' as $$
  select case p.avatar
    when 'custom' then case when p.avatar_version>0 then 'custom:'||p.avatar_version end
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
