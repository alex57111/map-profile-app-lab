-- Temporary private-beta access gate for the Lab Supabase project.
-- Exactly one verified Telegram account is allowed; the user ID is matched to
-- the existing Supabase auth user by immutable Telegram numeric ID.
-- This migration does not change public road-event read visibility.

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to service_role, authenticated;

create table if not exists private.telegram_access_allowlist (
  supabase_user_id uuid primary key references auth.users(id) on delete cascade,
  telegram_user_id bigint not null unique,
  role text not null check (role in ('super_admin')),
  enabled boolean not null default true,
  created_at timestamptz not null default now()
);
alter table private.telegram_access_allowlist enable row level security;
revoke all on table private.telegram_access_allowlist from public, anon, authenticated;
grant all on table private.telegram_access_allowlist to service_role;

do $$
declare
  v_user_id uuid;
begin
  select u.id into v_user_id
  from auth.users as u
  where lower(u.email) = 'tg6860457401@telegram-miniapp.local'
    and coalesce(u.is_anonymous, false) = false
    and u.raw_user_meta_data->>'telegram_id' = '6860457401'
    and lower(u.raw_user_meta_data->>'username') = 'svzer09'
  order by u.created_at desc
  limit 1;

  if v_user_id is null then
    raise exception 'Expected verified Telegram account @SVzer09 (6860457401) was not found; refusing to install allowlist';
  end if;

  insert into private.telegram_access_allowlist (supabase_user_id, telegram_user_id, role, enabled)
  values (v_user_id, 6860457401, 'super_admin', true)
  on conflict (supabase_user_id) do update
    set telegram_user_id = excluded.telegram_user_id,
        role = excluded.role,
        enabled = true;

  update public.profiles
  set is_admin = true
  where id = v_user_id;
end;
$$;

create or replace function private.has_app_access()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null and exists (
    select 1
    from private.telegram_access_allowlist as a
    where a.supabase_user_id = auth.uid()
      and a.enabled
      and a.role = 'super_admin'
  );
$$;
revoke all on function private.has_app_access() from public, anon;
grant execute on function private.has_app_access() to authenticated;

create or replace function public.is_telegram_user_allowed(p_telegram_user_id bigint)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1
    from private.telegram_access_allowlist as a
    where a.telegram_user_id = p_telegram_user_id
      and a.enabled
      and a.role = 'super_admin'
  );
$function$;
revoke all on function public.is_telegram_user_allowed(bigint) from public, anon, authenticated;
grant execute on function public.is_telegram_user_allowed(bigint) to service_role;

create or replace function public.assert_real_user()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  if coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'Telegram login required';
  end if;
  if not private.has_app_access() then
    raise exception 'Access restricted to the approved Telegram account';
  end if;
end;
$$;
revoke all on function public.assert_real_user() from public, anon;
grant execute on function public.assert_real_user() to authenticated;

drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own on public.profiles
for select to authenticated
using (id = auth.uid() and private.has_app_access());

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
for update to authenticated
using (id = auth.uid() and private.has_app_access())
with check (id = auth.uid() and private.has_app_access());

create or replace function public.become_admin(p_password text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hash text;
begin
  perform public.assert_real_user();
  select c.password_hash into v_hash from public.admin_config as c where c.id = 1;
  if v_hash is null
     or p_password is null
     or extensions.crypt(lower(btrim(p_password)), v_hash) is distinct from v_hash then
    raise exception 'Invalid request';
  end if;
  update public.profiles as p set is_admin = true where p.id = auth.uid();
end;
$$;
revoke all on function public.become_admin(text) from public, anon;
grant execute on function public.become_admin(text) to authenticated;

-- The allowlisted super-admin role is permanent during the private beta.
create or replace function public.leave_admin()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_real_user();
  update public.profiles set is_admin = true where id = auth.uid();
end;
$$;
revoke all on function public.leave_admin() from public, anon;
grant execute on function public.leave_admin() to authenticated;

create or replace function public.get_online_users()
returns table (
  user_id uuid,
  display_name text,
  lat double precision,
  lng double precision,
  heading double precision,
  speed double precision,
  updated_at timestamptz,
  is_self boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.assert_real_user();
  return query
    select p.user_id, pf.display_name, p.lat, p.lng, p.heading, p.speed,
           p.updated_at, (p.user_id = auth.uid())
    from public.user_presence as p
    left join public.profiles as pf on pf.id = p.user_id
    where p.updated_at > now() - interval '30 seconds';
end;
$$;
revoke all on function public.get_online_users() from public, anon;
grant execute on function public.get_online_users() to authenticated;

create or replace function public.get_test_online_users(p_session_id uuid)
returns table (
  user_id uuid,
  session_id uuid,
  display_name text,
  lat double precision,
  lng double precision,
  heading double precision,
  speed double precision,
  updated_at timestamptz,
  is_self boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.assert_real_user();
  if p_session_id is null then return; end if;
  return query
    select p.user_id, p.session_id, pf.display_name, p.lat, p.lng, p.heading, p.speed,
           p.updated_at, (p.user_id = auth.uid() and p.session_id = p_session_id)
    from public.test_user_presence as p
    left join public.profiles as pf on pf.id = p.user_id
    where p.updated_at > now() - interval '30 seconds';
end;
$$;
revoke all on function public.get_test_online_users(uuid) from public, anon;
grant execute on function public.get_test_online_users(uuid) to authenticated;

create or replace function public.report_test_presence(
  p_lat double precision,
  p_lng double precision,
  p_heading double precision default 0,
  p_speed double precision default 0,
  p_session_id uuid default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_real_user();
  if p_session_id is null
     or p_lat is null or p_lng is null
     or p_lat not between -90 and 90
     or p_lng not between -180 and 180
     or p_heading is null or p_heading not between 0 and 360
     or p_speed is null or p_speed < 0 or p_speed > 100 then
    raise exception 'Invalid test presence payload';
  end if;
  insert into public.test_user_presence (user_id, session_id, lat, lng, heading, speed, updated_at)
  values (auth.uid(), p_session_id, p_lat, p_lng, p_heading, p_speed, now())
  on conflict (user_id, session_id) do update
    set lat = excluded.lat, lng = excluded.lng, heading = excluded.heading,
        speed = excluded.speed, updated_at = excluded.updated_at;
  delete from public.test_user_presence where updated_at < now() - interval '1 hour';
end;
$$;
revoke all on function public.report_test_presence(double precision, double precision, double precision, double precision, uuid) from public, anon;
grant execute on function public.report_test_presence(double precision, double precision, double precision, double precision, uuid) to authenticated;

create or replace function public.remove_presence()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_real_user();
  delete from public.user_presence where user_id = auth.uid();
end;
$$;
revoke all on function public.remove_presence() from public, anon;
grant execute on function public.remove_presence() to authenticated;

create or replace function public.remove_test_presence(p_session_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.assert_real_user();
  if p_session_id is null then return; end if;
  delete from public.test_user_presence
  where user_id = auth.uid() and session_id = p_session_id;
end;
$$;
revoke all on function public.remove_test_presence(uuid) from public, anon;
grant execute on function public.remove_test_presence(uuid) to authenticated;
