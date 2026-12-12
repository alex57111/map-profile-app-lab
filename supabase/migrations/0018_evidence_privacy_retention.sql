-- TASK-08: pseudonymous actor identities and independently retained raw payloads.
-- New migration after 0017. Never rewrite the historical 0017 migration.
begin;

create table public.event_actor_identity_map (
  auth_user_id uuid primary key references auth.users(id) on delete cascade,
  actor_key uuid not null unique default gen_random_uuid(),
  created_at timestamptz not null default now()
);
alter table public.event_actor_identity_map enable row level security;
revoke all on public.event_actor_identity_map from public, anon, authenticated, service_role;

-- Only still-existing accounts can receive a resolvable mapping. Orphaned UUIDs
-- are intentionally discarded when actor_id is removed below.
insert into public.event_actor_identity_map (auth_user_id)
select distinct ee.actor_id
from public.event_evidence ee
join auth.users u on u.id = ee.actor_id
where ee.actor_id is not null
on conflict (auth_user_id) do nothing;

alter table public.event_evidence add column actor_key uuid;

-- Temporarily lift the append-only trigger only inside this atomic migration
-- while existing rows are pseudonymized. The trigger is restored before commit.
drop trigger if exists event_evidence_append_only on public.event_evidence;

update public.event_evidence ee
set actor_key = m.actor_key
from public.event_actor_identity_map m
where ee.actor_id = m.auth_user_id;

create table public.event_evidence_payloads (
  evidence_id uuid primary key references public.event_evidence(id) on delete cascade,
  raw_payload jsonb not null default '{}'::jsonb,
  expires_at timestamptz not null,
  constraint event_evidence_payloads_size_check
    check (octet_length(raw_payload::text) <= 32768)
);
create index event_evidence_payloads_expires_idx
  on public.event_evidence_payloads (expires_at);
alter table public.event_evidence_payloads enable row level security;
revoke all on public.event_evidence_payloads from public, anon, authenticated, service_role;

-- Preserve valid legacy payloads. Oversized privileged legacy rows are replaced
-- by an explicit marker rather than allowing migration to bypass the new limit.
insert into public.event_evidence_payloads (evidence_id, raw_payload, expires_at)
select
  ee.id,
  case
    when octet_length(ee.raw_payload::text) <= 32768 then ee.raw_payload
    else jsonb_build_object('redacted', true, 'reason', 'legacy_payload_exceeded_32KiB')
  end,
  ee.received_at + interval '90 days'
from public.event_evidence ee;

create or replace function public.capture_driver_event_evidence()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_key uuid;
  v_evidence_id uuid;
begin
  insert into public.event_actor_identity_map (auth_user_id)
  values (new.author_id)
  on conflict (auth_user_id) do nothing;

  select actor_key into v_actor_key
  from public.event_actor_identity_map
  where auth_user_id = new.author_id;

  insert into public.event_evidence (
    road_event_id, source_kind, source_name, source_event_id, source_revision,
    actor_key, action, event_type, lat, lng, description, observed_at, received_at
  ) values (
    new.id, 'driver', 'driver_report', new.id::text, 'initial',
    v_actor_key, 'reported', new.type, new.lat, new.lng, new.description,
    new.created_at, now()
  )
  on conflict (source_name, source_event_id, source_revision) do nothing
  returning id into v_evidence_id;

  if v_evidence_id is not null then
    insert into public.event_evidence_payloads (evidence_id, raw_payload, expires_at)
    values (
      v_evidence_id,
      jsonb_build_object(
        'heading', new.heading,
        'end_lat', new.end_lat,
        'end_lng', new.end_lng,
        'zone_limit_kmh', new.zone_limit_kmh
      ),
      now() + interval '90 days'
    );
  end if;
  return new;
end;
$$;
revoke all on function public.capture_driver_event_evidence() from public, anon, authenticated, service_role;

create or replace function public.ingest_external_event_evidence(
  p_source_name text,
  p_source_event_id text,
  p_event_type text,
  p_lat double precision,
  p_lng double precision,
  p_description text default null,
  p_observed_at timestamptz default null,
  p_raw_payload jsonb default '{}'::jsonb,
  p_source_revision text default 'initial',
  p_road_event_id uuid default null
)
returns table (evidence_id uuid, inserted boolean)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_payload jsonb := coalesce(p_raw_payload, '{}'::jsonb);
begin
  if p_source_name is null or p_source_name !~ '^[a-z0-9][a-z0-9._:-]{0,127}$' then
    raise exception 'Invalid source name';
  end if;
  if p_source_event_id is null or char_length(p_source_event_id) not between 1 and 256 then
    raise exception 'Invalid source event ID';
  end if;
  if p_source_revision is null or char_length(p_source_revision) not between 1 and 128 then
    raise exception 'Invalid source revision';
  end if;
  if p_road_event_id is not null and not exists (select 1 from public.road_events where id = p_road_event_id) then
    raise exception 'Canonical road event not found';
  end if;
  if p_event_type not in ('camera', 'police', 'accident', 'repair', 'danger', 'speed_zone') then
    raise exception 'Unknown event type';
  end if;
  if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
    raise exception 'Invalid coordinates';
  end if;
  if p_description is not null and char_length(p_description) > 500 then
    raise exception 'Description too long';
  end if;
  if octet_length(v_payload::text) > 32768 then
    raise exception 'Source payload too large';
  end if;

  insert into public.event_evidence (
    road_event_id, source_kind, source_name, source_event_id, source_revision,
    action, event_type, lat, lng, description, observed_at, received_at
  ) values (
    p_road_event_id, 'external', p_source_name, p_source_event_id, p_source_revision,
    'imported', p_event_type, p_lat, p_lng, p_description,
    coalesce(p_observed_at, now()), now()
  )
  on conflict (source_name, source_event_id, source_revision) do nothing
  returning id into v_id;

  if v_id is not null then
    insert into public.event_evidence_payloads (evidence_id, raw_payload, expires_at)
    values (v_id, v_payload, now() + interval '90 days');
    return query select v_id, true;
    return;
  end if;

  select ee.id into v_id
  from public.event_evidence ee
  where ee.source_name = p_source_name
    and ee.source_event_id = p_source_event_id
    and ee.source_revision = p_source_revision;

  return query select v_id, false;
end;
$$;
revoke all on function public.ingest_external_event_evidence(text, text, text, double precision, double precision, text, timestamptz, jsonb, text, uuid) from public, anon, authenticated;
grant execute on function public.ingest_external_event_evidence(text, text, text, double precision, double precision, text, timestamptz, jsonb, text, uuid) to service_role;

-- Run daily alongside the existing 03:27 UTC retention job. Keep source identity
-- rows forever in this phase; only expired raw payload rows are deleted.
create or replace function public.purge_expired_event_evidence_payloads()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted integer;
begin
  delete from public.event_evidence_payloads where expires_at <= now();
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;
revoke all on function public.purge_expired_event_evidence_payloads() from public, anon, authenticated, service_role;

do $schedule$
begin
  if to_regclass('cron.job') is not null then
    if exists (select 1 from cron.job where jobname = 'event-evidence-payload-retention') then
      execute 'select cron.unschedule(''event-evidence-payload-retention'')';
    end if;
    execute 'select cron.schedule(''event-evidence-payload-retention'', ''27 3 * * *'', ''select public.purge_expired_event_evidence_payloads();'')';
  end if;
end;
$schedule$;

alter table public.event_evidence drop column actor_id;
alter table public.event_evidence drop column raw_payload;

create trigger event_evidence_append_only
before update or delete on public.event_evidence
for each row execute function public.prevent_event_evidence_mutation();

commit;
