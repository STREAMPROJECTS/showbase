-- After profile-public.sql (2026-12-23); safe to run again. Adds one function and changes no table.
-- A person deletes the own account from the profile page of the site: nobody else's can be named, there is no
-- parameter. The clan goes on: the person leaves it by the rules of sb_squads(), so the oldest member leads it.
-- Everything else about the person refers to auth.users with «on delete cascade» and goes with the account, except
-- what is named below: the devices, whose publishing account has no such rule, and two tables of the sign-in service
-- that keep the e-mail, the name and the tokens of Twitch without a reference.
begin;
create or replace function public.sb_delete_account() returns void
language plpgsql security definer set search_path='' as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'denied' using errcode='42501'; end if;
  perform public.sb_squads('leave',null,null,null,null,null);
  delete from public.sb_devices where owner_id=me;
  update public.sb_devices set directory_user=null where directory_user=me;
  delete from auth.flow_state where user_id=me;
  delete from auth.audit_log_entries where payload->>'actor_id'=me::text;
  delete from auth.users where id=me;
end; $$;
revoke all on function public.sb_delete_account() from public,anon;
grant execute on function public.sb_delete_account() to authenticated;
notify pgrst, 'reload schema';
commit;
