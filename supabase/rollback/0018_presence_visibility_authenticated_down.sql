-- Restore admin-only presence visibility.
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
  if auth.uid() is null
     or not exists (select 1 from public.profiles pr where pr.id = auth.uid() and pr.is_admin) then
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
  if auth.uid() is null
     or p_session_id is null
     or not exists (select 1 from public.profiles pr where pr.id = auth.uid() and pr.is_admin) then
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
