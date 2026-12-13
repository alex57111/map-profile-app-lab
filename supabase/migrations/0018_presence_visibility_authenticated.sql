-- Online drivers are visible to authenticated app users, not only admins.
-- Both real and simulated presence remain opt-in by active map + good GPS fix.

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
set search_path = public
as $$
begin
  if auth.uid() is null then
    return;
  end if;

  return query
    select p.user_id, pf.display_name, p.lat, p.lng, p.heading, p.speed,
           p.updated_at, (p.user_id = auth.uid())
    from public.user_presence p
    left join public.profiles pf on pf.id = p.user_id
    where p.updated_at > now() - interval '30 seconds';
end;
$$;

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
set search_path = public
as $$
begin
  if auth.uid() is null or p_session_id is null then
    return;
  end if;

  return query
    select p.user_id, p.session_id, pf.display_name, p.lat, p.lng, p.heading, p.speed,
           p.updated_at, (p.user_id = auth.uid() and p.session_id = p_session_id)
    from public.test_user_presence p
    left join public.profiles pf on pf.id = p.user_id
    where p.updated_at > now() - interval '30 seconds';
end;
$$;

revoke execute on function public.get_online_users() from public, anon;
grant execute on function public.get_online_users() to authenticated;
revoke execute on function public.get_test_online_users(uuid) from public, anon;
grant execute on function public.get_test_online_users(uuid) to authenticated;
