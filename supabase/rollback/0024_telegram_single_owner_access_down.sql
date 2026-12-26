-- Rollback for 0024_telegram_single_owner_access.sql.
-- Restores the prior Lab access model and removes the private-beta allowlist.

create or replace function public.assert_real_user()
returns void
language plpgsql
stable
security invoker
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  if coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'Telegram login required';
  end if;
end;
$$;
revoke all on function public.assert_real_user() from public, anon;
grant execute on function public.assert_real_user() to authenticated;

drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own on public.profiles
for select to authenticated using (id = auth.uid());

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
for update to authenticated
using (id = auth.uid()) with check (id = auth.uid());

create or replace function public.become_admin(p_password text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hash text;
begin
  if auth.uid() is null then raise exception 'Not authenticated'; end if;
  if coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then raise exception 'Telegram login required'; end if;
  select c.password_hash into v_hash from public.admin_config as c where c.id = 1;
  if v_hash is null or p_password is null
     or extensions.crypt(lower(btrim(p_password)), v_hash) is distinct from v_hash then
    raise exception 'Invalid request';
  end if;
  update public.profiles as p set is_admin = true where p.id = auth.uid();
end;
$$;
revoke all on function public.become_admin(text) from public, anon;
grant execute on function public.become_admin(text) to authenticated;

create or replace function public.leave_admin()
returns void
language plpgsql
security definer
set search_path = 'public'
as $$
begin
  if auth.uid() is null then raise exception 'Not authenticated'; end if;
  update public.profiles set is_admin = false where id = auth.uid();
end;
$$;
revoke all on function public.leave_admin() from public, anon;
grant execute on function public.leave_admin() to authenticated;

create or replace function public.get_online_users()
returns table (
  user_id uuid, display_name text, lat double precision, lng double precision,
  heading double precision, speed double precision, updated_at timestamptz, is_self boolean
)
language plpgsql stable security definer set search_path = 'public'
as $$
begin
  if auth.uid() is null then return; end if;
  return query
    select p.user_id, pf.display_name, p.lat, p.lng, p.heading, p.speed,
           p.updated_at, (p.user_id = auth.uid())
    from public.user_presence p
    left join public.profiles pf on pf.id = p.user_id
    where p.updated_at > now() - interval '30 seconds';
end;
$$;
revoke all on function public.get_online_users() from public, anon;
grant execute on function public.get_online_users() to authenticated;

create or replace function public.get_test_online_users(p_session_id uuid)
returns table (
  user_id uuid, session_id uuid, display_name text, lat double precision, lng double precision,
  heading double precision, speed double precision, updated_at timestamptz, is_self boolean
)
language plpgsql stable security definer set search_path = 'public'
as $$
begin
  if auth.uid() is null or p_session_id is null then return; end if;
  return query
    select p.user_id, p.session_id, pf.display_name, p.lat, p.lng, p.heading, p.speed,
           p.updated_at, (p.user_id = auth.uid() and p.session_id = p_session_id)
    from public.test_user_presence p
    left join public.profiles pf on pf.id = p.user_id
    where p.updated_at > now() - interval '30 seconds';
end;
$$;
revoke all on function public.get_test_online_users(uuid) from public, anon;
grant execute on function public.get_test_online_users(uuid) to authenticated;

create or replace function public.report_test_presence(
  p_lat double precision, p_lng double precision,
  p_heading double precision default 0, p_speed double precision default 0,
  p_session_id uuid default null
)
returns void language plpgsql security definer set search_path = 'public'
as $$
begin
  if auth.uid() is null then raise exception 'Not authenticated'; end if;
  if p_session_id is null or p_lat is null or p_lng is null
     or p_lat not between -90 and 90 or p_lng not between -180 and 180
     or p_heading is null or p_heading not between 0 and 360
     or p_speed is null or p_speed < 0 or p_speed > 100 then
    raise exception 'Invalid test presence payload';
  end if;
  insert into public.test_user_presence (user_id, session_id, lat, lng, heading, speed, updated_at)
  values (auth.uid(), p_session_id, p_lat, p_lng, p_heading, p_speed, now())
  on conflict (user_id, session_id) do update
    set lat = excluded.lat, lng = excluded.lng, heading = excluded.heading,
        speed = excluded.speed, updated_at = now();
  delete from public.test_user_presence where updated_at < now() - interval '1 hour';
end;
$$;
revoke all on function public.report_test_presence(double precision, double precision, double precision, double precision, uuid) from public, anon;
grant execute on function public.report_test_presence(double precision, double precision, double precision, double precision, uuid) to authenticated;

create or replace function public.remove_presence()
returns void language plpgsql security definer set search_path = 'public'
as $$
begin
  if auth.uid() is null then return; end if;
  delete from public.user_presence where user_id = auth.uid();
end;
$$;
revoke all on function public.remove_presence() from public, anon;
grant execute on function public.remove_presence() to authenticated;

create or replace function public.remove_test_presence(p_session_id uuid)
returns void language plpgsql security definer set search_path = 'public'
as $$
begin
  if auth.uid() is null or p_session_id is null then return; end if;
  delete from public.test_user_presence where user_id = auth.uid() and session_id = p_session_id;
end;
$$;
revoke all on function public.remove_test_presence(uuid) from public, anon;
grant execute on function public.remove_test_presence(uuid) to authenticated;

drop function if exists private.has_app_access();
drop function if exists public.is_telegram_user_allowed(bigint);
drop table if exists private.telegram_access_allowlist;
drop schema if exists private;
