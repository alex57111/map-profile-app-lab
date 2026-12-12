\set ON_ERROR_STOP on

do $roles$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end;
$roles$;
alter role service_role bypassrls;

create schema if not exists auth;
create table auth.users (
  id uuid primary key,
  is_anonymous boolean not null default false
);

create or replace function auth.uid()
returns uuid language sql stable
as $uid$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$uid$;

create or replace function auth.jwt()
returns jsonb language sql stable
as $jwt$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb);
$jwt$;

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

do $publication$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    execute 'create publication supabase_realtime';
  end if;
end;
$publication$;

-- Local-only compatibility shims for Supabase-managed extensions.
-- They record scheduled jobs/secrets but never execute network calls or jobs.
create schema if not exists vault;
create table vault.secrets (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  secret text not null,
  description text,
  created_at timestamptz not null default now()
);
create or replace view vault.decrypted_secrets as
  select id, name, secret as decrypted_secret, description from vault.secrets;

create or replace function vault.create_secret(p_secret text, p_name text, p_description text default null)
returns uuid language plpgsql
as $secret$
declare v_id uuid;
begin
  insert into vault.secrets(name, secret, description)
  values (p_name, p_secret, p_description)
  on conflict (name) do update set secret = excluded.secret, description = excluded.description
  returning id into v_id;
  return v_id;
end;
$secret$;

create schema if not exists cron;
create table cron.job (
  jobid bigserial primary key,
  jobname text not null unique,
  schedule text not null,
  command text not null
);
create or replace function cron.unschedule(p_jobname text)
returns boolean language plpgsql
as $unschedule$
declare v_count integer;
begin
  delete from cron.job where jobname = p_jobname;
  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$unschedule$;
create or replace function cron.schedule(p_jobname text, p_schedule text, p_command text)
returns bigint language plpgsql
as $schedule$
declare v_id bigint;
begin
  insert into cron.job(jobname, schedule, command)
  values (p_jobname, p_schedule, p_command)
  on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command
  returning jobid into v_id;
  return v_id;
end;
$schedule$;

create schema if not exists net;
create or replace function net.http_post(
  url text,
  headers jsonb default '{}'::jsonb,
  body jsonb default '{}'::jsonb,
  timeout_milliseconds integer default 1000
)
returns bigint language sql
as $http$
  select 1::bigint;
$http$;
