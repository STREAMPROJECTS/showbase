-- Minimal roles / auth helper required by the local Realtime migrations.
create role postgres superuser;
create role dashboard_user;
create role supabase_auth_admin;
create role supabase_storage_admin;
create role supabase_read_only_user;
create role anon;
create role authenticated;
create role service_role bypassrls;
create role authenticator noinherit;
create role supabase_realtime_admin;
create schema _realtime;
create schema realtime;
create schema extensions;
create extension if not exists pgcrypto with schema extensions;
create schema auth;
create function auth.jwt() returns jsonb language sql stable as
$$ select coalesce(nullif(current_setting('request.jwt.claims', true),''),'{}')::jsonb $$;
grant usage on schema auth to authenticated, anon;
create publication supabase_realtime;
