create extension if not exists pgcrypto;
create schema if not exists auth;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
end;
$$;

create table auth.users (
  id uuid primary key,
  is_anonymous boolean not null default false
);

create or replace function auth.uid()
returns uuid
language sql stable
as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;

create or replace function auth.jwt()
returns jsonb
language sql stable
as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb);
$$;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  is_admin boolean not null default false
);

create table public.road_events (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references auth.users(id) on delete cascade,
  type text not null,
  lat double precision not null,
  lng double precision not null,
  description text,
  positive_votes integer not null default 0,
  negative_votes integer not null default 0,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  negative_streak integer not null default 0,
  heading double precision,
  end_lat double precision,
  end_lng double precision,
  zone_limit_kmh double precision
);

create table public.event_confirms (
  event_id uuid not null references public.road_events(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  confirmed_at timestamptz not null default now(),
  primary key (event_id, user_id)
);

insert into auth.users (id) values ('00000000-0000-0000-0000-000000000001');
insert into public.profiles (id, is_admin) values ('00000000-0000-0000-0000-000000000001', false);
insert into public.road_events (
  id, author_id, type, lat, lng, description, created_at, updated_at
) values (
  '20000000-0000-0000-0000-000000000001',
  '00000000-0000-0000-0000-000000000001',
  'camera', 51.4, 0.09, 'pre-existing event for legacy backfill',
  now() - interval '1 hour', now() - interval '1 hour'
);

create or replace function public.assert_real_user()
returns void
language plpgsql
stable
as $$
begin
  if auth.uid() is null then raise exception 'Not authenticated'; end if;
  if coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'Telegram login required';
  end if;
end;
$$;
