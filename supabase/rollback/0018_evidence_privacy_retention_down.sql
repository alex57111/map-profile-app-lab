-- Manual, intentionally lossy rollback for migration 0018.
-- WARNING: account deletion may already have erased actor mappings, and the
-- 90-day worker may already have deleted payloads. Those values cannot return.
-- Export both private tables before rollback. Explicit acknowledgement required:
-- SET app.allow_lossy_event_evidence_rollback = 'yes'; in this same SQL session.

do $guard$
begin
  if current_setting('app.allow_lossy_event_evidence_rollback', true) is distinct from 'yes' then
    raise exception 'Lossy rollback blocked. Export evidence first, then SET app.allow_lossy_event_evidence_rollback = yes';
  end if;
end;
$guard$;

begin;

do $unschedule$
begin
  if to_regclass('cron.job') is not null then
    if exists (select 1 from cron.job where jobname = 'event-evidence-payload-retention') then
      execute 'select cron.unschedule(''event-evidence-payload-retention'')';
    end if;
  end if;
end;
$unschedule$;

alter table public.event_evidence add column actor_id uuid;
alter table public.event_evidence add column raw_payload jsonb not null default '{}'::jsonb;

-- Temporarily lift append-only only for this explicitly acknowledged rollback.
drop trigger if exists event_evidence_append_only on public.event_evidence;

update public.event_evidence ee
set actor_id = m.auth_user_id
from public.event_actor_identity_map m
where ee.actor_key = m.actor_key;

update public.event_evidence ee
set raw_payload = p.raw_payload
from public.event_evidence_payloads p
where p.evidence_id = ee.id;

drop function if exists public.purge_expired_event_evidence_payloads();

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

alter table public.event_evidence drop column actor_key;
create trigger event_evidence_append_only
before update or delete on public.event_evidence
for each row execute function public.prevent_event_evidence_mutation();

drop table public.event_evidence_payloads;
drop table public.event_actor_identity_map;

commit;
