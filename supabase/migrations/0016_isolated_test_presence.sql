-- Isolated GPS Simulator presence. Test coordinates never enter user_presence.
-- One row per authenticated user + app session, so two devices on one Telegram
-- account can still be tested independently. Apply only to the isolated project.

create table if not exists public.test_user_presence (
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid not null,
  lat double precision not null,
  lng double precision not null,
  heading double precision not null default 0,
  speed double precision not null default 0,
  updated_at timestamptz not null default now(),
  constraint test_user_presence_lat_check check (lat between -90 and 90),
  constraint test_user_presence_lng_check check (lng between -180 and 180)
);

alter table public.test_user_presence add column if not exists session_id uuid;
update public.test_user_presence set session_id = gen_random_uuid() where session_id is null;
alter table public.test_user_presence alter column session_id set not null;
alter table public.test_user_presence drop constraint if exists test_user_presence_pkey;
alter table public.test_user_presence add constraint test_user_presence_pkey primary key (user_id, session_id);

create index if not exists test_user_presence_updated_at_idx
  on public.test_user_presence (updated_at);

alter table public.test_user_presence enable row level security;
revoke all on public.test_user_presence from anon, authenticated;

drop function if exists public.get_test_online_users();
drop function if exists public.remove_test_presence();
drop function if exists public.report_test_presence(double precision, double precision, double precision, double precision);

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
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;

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
    set lat = excluded.lat,
        lng = excluded.lng,
        heading = excluded.heading,
        speed = excluded.speed,
        updated_at = now();

  if random() < 0.05 then
    delete from public.test_user_presence
    where updated_at < now() - interval '1 hour';
  end if;
end;
$$;

create or replace function public.remove_test_presence(p_session_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or p_session_id is null then return; end if;
  delete from public.test_user_presence
  where user_id = auth.uid() and session_id = p_session_id;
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
#variable_conflict use_column
begin
  if auth.uid() is null
     or p_session_id is null
     or not exists (
       select 1 from public.profiles pr
       where pr.id = auth.uid() and pr.is_admin
     ) then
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

revoke execute on function public.report_test_presence(double precision, double precision, double precision, double precision, uuid) from public, anon;
revoke execute on function public.remove_test_presence(uuid) from public, anon;
revoke execute on function public.get_test_online_users(uuid) from public, anon;
grant execute on function public.report_test_presence(double precision, double precision, double precision, double precision, uuid) to authenticated;
grant execute on function public.remove_test_presence(uuid) to authenticated;
grant execute on function public.get_test_online_users(uuid) to authenticated;
