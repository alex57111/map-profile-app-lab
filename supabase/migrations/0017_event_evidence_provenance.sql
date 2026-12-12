-- TASK-06 / phase 1: immutable provenance for driver reports and external source messages.
-- road_events remains the canonical, client-facing projection.
-- This migration is PR-only; it is NOT applied to Supabase automatically.

create table if not exists public.event_evidence (
  id uuid primary key default gen_random_uuid(),
  road_event_id uuid,
  source_kind text not null check (source_kind in ('driver', 'external', 'legacy')),
  source_name text not null,
  source_event_id text not null,
  source_revision text not null default 'initial',
  actor_id uuid,
  action text not null check (action in ('reported', 'imported')),
  event_type text not null check (event_type in ('camera', 'police', 'accident', 'repair', 'danger', 'speed_zone')),
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  description text,
  observed_at timestamptz not null,
  received_at timestamptz not null default now(),
  raw_payload jsonb not null default '{}'::jsonb,
  constraint event_evidence_description_length check (description is null or char_length(description) <= 500),
  constraint event_evidence_source_name_length check (char_length(source_name) between 1 and 128),
  constraint event_evidence_source_event_id_length check (char_length(source_event_id) between 1 and 256),
  constraint event_evidence_source_revision_length check (char_length(source_revision) between 1 and 128)
);

-- Identity is scoped to a stable feed/source name, not merely the vendor name.
-- This is the final concurrency-safe duplicate guard; no SELECT-then-INSERT race.
create unique index if not exists event_evidence_source_identity_uidx
  on public.event_evidence (source_name, source_event_id, source_revision);
create index if not exists event_evidence_road_event_idx
  on public.event_evidence (road_event_id, received_at desc);
create index if not exists event_evidence_received_at_idx
  on public.event_evidence (received_at desc);

alter table public.event_evidence enable row level security;
revoke all on public.event_evidence from public, anon, authenticated;

-- Evidence is immutable. Corrections are new evidence records, not UPDATE/DELETE.
create or replace function public.prevent_event_evidence_mutation()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  raise exception 'event_evidence is append-only; insert a new evidence record';
end;
$$;
revoke all on function public.prevent_event_evidence_mutation() from public, anon, authenticated;

drop trigger if exists event_evidence_append_only on public.event_evidence;
create trigger event_evidence_append_only
before update or delete on public.event_evidence
for each row execute function public.prevent_event_evidence_mutation();

-- Backfill only what the current road_events row can prove.
-- Historical source identity is explicitly marked as legacy, not guessed.
-- Every new driver-created canonical event gets its immutable source record.
create or replace function public.capture_driver_event_evidence()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.event_evidence (
    road_event_id, source_kind, source_name, source_event_id, source_revision, actor_id, action,
    event_type, lat, lng, description, observed_at, received_at, raw_payload
  ) values (
    new.id, 'driver', 'driver_report', new.id::text, 'initial', new.author_id, 'reported',
    new.type, new.lat, new.lng, new.description, new.created_at, now(),
    jsonb_build_object(
      'heading', new.heading,
      'end_lat', new.end_lat,
      'end_lng', new.end_lng,
      'zone_limit_kmh', new.zone_limit_kmh
    )
  )
  on conflict (source_name, source_event_id, source_revision) do nothing;
  return new;
end;
$$;
revoke all on function public.capture_driver_event_evidence() from public, anon, authenticated;

drop trigger if exists road_events_capture_evidence on public.road_events;
create trigger road_events_capture_evidence
after insert on public.road_events
for each row execute function public.capture_driver_event_evidence();


do $backfill$
begin
  lock table public.road_events in share row exclusive mode;
  insert into public.event_evidence (
    road_event_id, source_kind, source_name, source_event_id, source_revision, actor_id, action,
    event_type, lat, lng, description, observed_at, received_at, raw_payload
  )
  select
    re.id, 'legacy', 'legacy_backfill', re.id::text, 'initial', re.author_id, 'reported',
    re.type, re.lat, re.lng, re.description, re.created_at, re.created_at,
    jsonb_build_object(
      'legacy_backfill', true,
      'created_at', re.created_at,
      'heading', re.heading,
      'end_lat', re.end_lat,
      'end_lng', re.end_lng,
      'zone_limit_kmh', re.zone_limit_kmh
    )
  from public.road_events re
  on conflict (source_name, source_event_id, source_revision) do nothing;
end;
$backfill$;

-- External-source ingestion is service-role only. The caller must supply a stable
-- source_event_id; feeds without native IDs must generate a deterministic fingerprint.
-- Duplicate delivery returns the original evidence ID and never overwrites its payload.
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
  if octet_length(coalesce(p_raw_payload, '{}'::jsonb)::text) > 32768 then
    raise exception 'Source payload too large';
  end if;

  insert into public.event_evidence (
    road_event_id, source_kind, source_name, source_event_id, source_revision, action, event_type,
    lat, lng, description, observed_at, received_at, raw_payload
  ) values (
    p_road_event_id, 'external', p_source_name, p_source_event_id, p_source_revision, 'imported', p_event_type,
    p_lat, p_lng, p_description, coalesce(p_observed_at, now()), now(),
    coalesce(p_raw_payload, '{}'::jsonb)
  )
  on conflict (source_name, source_event_id, source_revision) do nothing
  returning id into v_id;

  if v_id is not null then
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
