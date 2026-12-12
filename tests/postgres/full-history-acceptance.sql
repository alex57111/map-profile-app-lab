\set ON_ERROR_STOP on

do $history$
declare
  v_count integer;
  v_event public.road_events;
  v_evidence integer;
  v_schedule text;
begin
  if to_regclass('public.event_evidence') is null
     or to_regclass('public.event_confirmation_history') is null
     or to_regclass('public.event_tg_posts') is null
     or to_regclass('public.user_presence') is null then
    raise exception 'Expected baseline and migration tables are missing';
  end if;

  select count(*) into v_count
  from public.event_evidence
  where road_event_id = '20000000-0000-0000-0000-000000000101'
    and source_kind = 'legacy';
  if v_count <> 1 then
    raise exception 'Expected one legacy evidence row after full-history backfill; got %', v_count;
  end if;

  select independent_confirmations into v_count
  from public.road_events
  where id = '20000000-0000-0000-0000-000000000101';
  if v_count <> 1 then
    raise exception 'Expected one independent non-admin confirmation; got %', v_count;
  end if;

  select count(*) into v_count
  from public.event_confirmation_history
  where event_id = '20000000-0000-0000-0000-000000000101';
  if v_count <> 2 then
    raise exception 'Expected both driver/admin confirmation records retained in history; got %', v_count;
  end if;

  if not exists (select 1 from cron.job where jobname = 'notify-event-sync')
     or not exists (select 1 from cron.job where jobname = 'cron-run-details-cleanup')
     or not exists (select 1 from cron.job where jobname = 'data-retention')
     or not exists (select 1 from cron.job where jobname = 'event-evidence-payload-retention') then
    raise exception 'Expected cron job definitions, including evidence payload retention, were not registered';
  end if;
  select schedule into v_schedule from cron.job where jobname='data-retention';
  if v_schedule <> '27 3 * * *' then
    raise exception 'Existing data-retention cadence changed unexpectedly: %', v_schedule;
  end if;
  select schedule into v_schedule from cron.job where jobname='event-evidence-payload-retention';
  if v_schedule <> '27 3 * * *' then
    raise exception 'Evidence payload cleanup cadence is not aligned with data-retention: %', v_schedule;
  end if;

  if exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='event_evidence'
      and column_name in ('actor_id', 'raw_payload')
  ) then
    raise exception 'Privacy migration left raw actor or payload columns in evidence ledger';
  end if;
  if not exists (
    select 1 from public.event_evidence ee
    join public.event_actor_identity_map m on m.actor_key=ee.actor_key
    where ee.source_name='legacy_backfill'
      and ee.source_event_id='20000000-0000-0000-0000-000000000101'
  ) then
    raise exception 'Legacy evidence actor mapping was not preserved pseudonymously';
  end if;
  if not exists (
    select 1 from public.event_evidence ee
    join public.event_evidence_payloads p on p.evidence_id=ee.id
    where ee.source_name='legacy_backfill'
      and ee.source_event_id='20000000-0000-0000-0000-000000000101'
  ) then
    raise exception 'Legacy raw payload was not moved to private payload table';
  end if;
  if not exists (
    select 1 from public.event_evidence
    where source_name='legacy_orphan_test'
      and source_event_id='orphan-actor' and actor_key is null
  ) then
    raise exception 'Orphan actor UUID was not removed during privacy migration';
  end if;

  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000102', false);
  perform set_config('request.jwt.claims', '{"is_anonymous":false}', false);
  v_event := public.create_road_event(
    'police', 51.5, 0.1, 'full-history driver report', null, null, null, null,
    '30000000-0000-0000-0000-000000000101'
  );
  select count(*) into v_evidence
  from public.event_evidence
  where road_event_id = v_event.id and source_kind = 'driver';
  if v_evidence <> 1 then
    raise exception 'New event did not produce exactly one driver evidence row';
  end if;
  if not exists (
    select 1 from public.event_evidence ee
    join public.event_evidence_payloads p on p.evidence_id=ee.id
    where ee.road_event_id=v_event.id and ee.actor_key is not null
  ) then
    raise exception 'New driver event did not produce opaque actor key and separate payload';
  end if;
end;
$history$;

\echo 'Full schema + migrations 0001-0018 compatibility assertions passed.'
