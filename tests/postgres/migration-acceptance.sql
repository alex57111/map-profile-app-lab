\set ON_ERROR_STOP on

insert into auth.users (id) values
  ('00000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-000000000002'),
  ('00000000-0000-0000-0000-000000000003'),
  ('00000000-0000-0000-0000-000000000004')
on conflict (id) do nothing;

insert into public.profiles (id, is_admin) values
  ('00000000-0000-0000-0000-000000000001', false),
  ('00000000-0000-0000-0000-000000000002', false),
  ('00000000-0000-0000-0000-000000000003', true),
  ('00000000-0000-0000-0000-000000000004', false)
on conflict (id) do nothing;

select set_config('request.jwt.claims', '{"is_anonymous":false}', false);
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', false);

-- 0015: same idempotency key + same payload returns the original event.
do $$
declare
  first_id uuid;
  retry_id uuid;
begin
  select id into first_id from public.create_road_event(
    'camera', 51.5, 0.1, 'same request', null, null, null, null,
    '10000000-0000-0000-0000-000000000001'
  );
  select id into retry_id from public.create_road_event(
    'camera', 51.5, 0.1, 'same request', null, null, null, null,
    '10000000-0000-0000-0000-000000000001'
  );
  if first_id is distinct from retry_id then raise exception 'idempotent retry returned a different event'; end if;

  begin
    perform public.create_road_event(
      'camera', 51.6, 0.1, 'different payload', null, null, null, null,
      '10000000-0000-0000-0000-000000000001'
    );
    raise exception 'expected idempotency payload mismatch to fail';
  exception when others then
    if sqlerrm not like 'Idempotency key reused with different event data%' then raise; end if;
  end;
end;
$$;

-- 0016: author is excluded, admins are excluded, two distinct drivers count.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000002', false);
select * from public.confirm_event_relevant(
  (select id from public.road_events where client_request_id = '10000000-0000-0000-0000-000000000001'),
  now()
);
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000003', false);
select * from public.confirm_event_relevant(
  (select id from public.road_events where client_request_id = '10000000-0000-0000-0000-000000000001'),
  now()
);
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000004', false);
select * from public.confirm_event_relevant(
  (select id from public.road_events where client_request_id = '10000000-0000-0000-0000-000000000001'),
  now()
);

do $$
declare
  event_id uuid;
  n integer;
begin
  select id into event_id from public.road_events
  where client_request_id = '10000000-0000-0000-0000-000000000001';
  select independent_confirmations into n from public.road_events where id = event_id;
  if n <> 2 then raise exception 'expected two independent drivers, got %', n; end if;

  -- Demoting an administrator must not retroactively convert their old confirmation.
  update public.profiles set is_admin = false where id = '00000000-0000-0000-0000-000000000003';
  select independent_confirmations into n from public.road_events where id = event_id;
  if n <> 2 then raise exception 'admin demotion changed historical count: %', n; end if;

  -- Account deletion cascades history; trigger must refresh the materialized count.
  delete from auth.users where id = '00000000-0000-0000-0000-000000000002';
  select independent_confirmations into n from public.road_events where id = event_id;
  if n <> 1 then raise exception 'account deletion did not refresh count; got %', n; end if;
end;
$$;

-- 0017: prior canonical event is backfilled as legacy; new driver events get evidence.
do $$
declare
  n integer;
begin
  select count(*) into n from public.event_evidence
  where source_name = 'legacy_backfill' and source_event_id =
    '20000000-0000-0000-0000-000000000001';
  if n <> 1 then raise exception 'legacy backfill expected exactly one evidence row, got %', n; end if;
end;
$$;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', false);
select * from public.create_road_event(
  'police', 51.7, 0.2, 'new driver event', null, null, null, null,
  '10000000-0000-0000-0000-000000000002'
);

do $$
declare
  n integer;
begin
  select count(*) into n from public.event_evidence
  where source_name = 'driver_report'
    and source_event_id = (select id::text from public.road_events where client_request_id = '10000000-0000-0000-0000-000000000002');
  if n <> 1 then raise exception 'driver evidence trigger expected one row, got %', n; end if;
end;
$$;

-- External ingestion is granted to service_role and is idempotent on source identity.
set role service_role;
do $external$
declare
  first_id uuid;
  second_id uuid;
  first_inserted boolean;
  second_inserted boolean;
begin
  select evidence_id, inserted into first_id, first_inserted
  from public.ingest_external_event_evidence('test.feed', 'event-42', 'camera', 51.8, 0.3);
  select evidence_id, inserted into second_id, second_inserted
  from public.ingest_external_event_evidence('test.feed', 'event-42', 'camera', 51.8, 0.3);
  if first_id is distinct from second_id then raise exception 'duplicate external delivery changed evidence id'; end if;
  if not first_inserted or second_inserted then raise exception 'external duplicate flags are incorrect'; end if;
end;
$external$;
reset role;

-- A changed source revision is a new immutable observation, not a duplicate.
do $revision$
declare
  original_id uuid;
  revision_id uuid;
  n integer;
begin
  select id into original_id from public.event_evidence
  where source_name = 'test.feed' and source_event_id = 'event-42'
    and source_revision = 'initial';
  select evidence_id into revision_id
  from public.ingest_external_event_evidence(
    'test.feed', 'event-42', 'camera', 51.8, 0.3,
    null, null, '{"revision":2}'::jsonb, 'r2'
  );
  if original_id is null or revision_id is null or original_id = revision_id then
    raise exception 'new source revision did not create a distinct evidence row';
  end if;
  select count(*) into n from public.event_evidence
  where source_name = 'test.feed' and source_event_id = 'event-42';
  if n <> 2 then raise exception 'expected two source revisions, got %', n; end if;
end;
$revision$;
reset role;

-- Validate external input boundaries and client table privileges.
do $validation$
begin
  begin
    perform * from public.ingest_external_event_evidence('Bad Source', 'bad-1', 'camera', 51, 0);
    raise exception 'expected invalid source name to fail';
  exception when others then
    if sqlerrm not like 'Invalid source name%' then raise; end if;
  end;
  begin
    perform * from public.ingest_external_event_evidence('test.feed', '', 'camera', 51, 0);
    raise exception 'expected empty source event ID to fail';
  exception when others then
    if sqlerrm not like 'Invalid source event ID%' then raise; end if;
  end;
  begin
    perform * from public.ingest_external_event_evidence(
      'test.feed', 'bad-revision', 'camera', 51, 0, null, null, '{}'::jsonb, repeat('r', 129)
    );
    raise exception 'expected oversized source revision to fail';
  exception when others then
    if sqlerrm not like 'Invalid source revision%' then raise; end if;
  end;
  begin
    perform * from public.ingest_external_event_evidence('test.feed', 'bad-type', 'unknown', 51, 0);
    raise exception 'expected unknown event type to fail';
  exception when others then
    if sqlerrm not like 'Unknown event type%' then raise; end if;
  end;
  begin
    perform * from public.ingest_external_event_evidence('test.feed', 'bad-description', 'camera', 51, 0, repeat('d', 501));
    raise exception 'expected oversized description to fail';
  exception when others then
    if sqlerrm not like 'Description too long%' then raise; end if;
  end;
  begin
    perform * from public.ingest_external_event_evidence('test.feed', 'bad-2', 'camera', 91, 0);
    raise exception 'expected invalid coordinates to fail';
  exception when others then
    if sqlerrm not like 'Invalid coordinates%' then raise; end if;
  end;
  begin
    perform * from public.ingest_external_event_evidence(
      'test.feed', 'bad-3', 'camera', 51, 0, null, null,
      jsonb_build_object('blob', repeat('x', 33000))
    );
    raise exception 'expected oversized payload to fail';
  exception when others then
    if sqlerrm not like 'Source payload too large%' then raise; end if;
  end;
  if has_table_privilege('anon', 'public.event_evidence', 'SELECT')
     or has_table_privilege('anon', 'public.event_evidence', 'INSERT')
     or has_table_privilege('anon', 'public.event_evidence', 'UPDATE')
     or has_table_privilege('anon', 'public.event_evidence', 'DELETE')
     or has_table_privilege('authenticated', 'public.event_evidence', 'SELECT')
     or has_table_privilege('authenticated', 'public.event_evidence', 'INSERT')
     or has_table_privilege('authenticated', 'public.event_evidence', 'UPDATE')
     or has_table_privilege('authenticated', 'public.event_evidence', 'DELETE') then
    raise exception 'client roles unexpectedly have direct privileges on event_evidence';
  end if;
end;
$validation$;

-- Run as the table owner so this assertion reaches the append-only trigger, not GRANT denial.
do $appendonly$
begin
  begin
    update public.event_evidence set description = 'mutated'
    where source_name = 'test.feed' and source_event_id = 'event-42';
    raise exception 'expected append-only update to fail';
  exception when others then
    if sqlerrm not like 'event_evidence is append-only%' then raise; end if;
  end;
  begin
    delete from public.event_evidence
    where source_name = 'test.feed' and source_event_id = 'event-42';
    raise exception 'expected append-only delete to fail';
  exception when others then
    if sqlerrm not like 'event_evidence is append-only%' then raise; end if;
  end;
end;
$appendonly$;

-- 0018: actor pseudonymization, split payload retention, and dedup after expiry.
do $privacy$
declare
  v_driver_id uuid;
  v_driver_actor_key uuid;
  v_external_id uuid;
  v_retry_id uuid;
  v_inserted boolean;
  v_count integer;
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='event_evidence'
      and column_name in ('actor_id', 'raw_payload')
  ) then
    raise exception 'raw actor UUID or payload column remains in evidence ledger';
  end if;

  select actor_key into v_driver_actor_key
  from public.event_evidence
  where source_name='legacy_backfill'
    and source_event_id='20000000-0000-0000-0000-000000000001';
  if v_driver_actor_key is null then
    raise exception 'active legacy actor was not pseudonymized';
  end if;
  if not exists (
    select 1 from public.event_actor_identity_map
    where auth_user_id='00000000-0000-0000-0000-000000000001'
      and actor_key=v_driver_actor_key
  ) then
    raise exception 'actor mapping does not resolve active legacy actor';
  end if;

  if not exists (
    select 1 from public.event_evidence
    where source_name='legacy_orphan_test'
      and source_event_id='orphan-actor' and actor_key is null
  ) then
    raise exception 'orphan actor UUID was not discarded';
  end if;

  if not exists (
    select 1 from public.event_evidence ee
    join public.event_evidence_payloads p on p.evidence_id=ee.id
    where ee.source_name='legacy_large_payload_test'
      and ee.source_event_id='large-payload'
      and p.raw_payload->>'redacted'='true'
      and p.raw_payload->>'reason'='legacy_payload_exceeded_32KiB'
  ) then
    raise exception 'oversized legacy payload was not replaced by a redaction marker';
  end if;

  select id, actor_key into v_driver_id, v_driver_actor_key
  from public.event_evidence
  where source_name='driver_report'
    and source_event_id=(select id::text from public.road_events
      where client_request_id='10000000-0000-0000-0000-000000000002');
  if v_driver_id is null or v_driver_actor_key is null then
    raise exception 'new driver evidence has no opaque actor key';
  end if;

  if not exists (
    select 1 from public.event_evidence ee
    join public.event_evidence_payloads p on p.evidence_id=ee.id
    where ee.source_name='legacy_backfill'
      and ee.source_event_id='20000000-0000-0000-0000-000000000001'
      and p.expires_at = ee.received_at + interval '90 days'
  ) then
    raise exception 'legacy payload retention deadline is not 90 days from received_at';
  end if;
  if not exists (select 1 from public.event_evidence_payloads where evidence_id=v_driver_id) then
    raise exception 'new driver evidence payload was not stored separately';
  end if;

  select id into v_external_id from public.event_evidence
  where source_name='test.feed' and source_event_id='event-42' and source_revision='initial';
  if v_external_id is null or not exists (
    select 1 from public.event_evidence_payloads where evidence_id=v_external_id
  ) then
    raise exception 'external payload was not stored in the child table';
  end if;

  update public.event_evidence_payloads
  set expires_at=now() - interval '1 second'
  where evidence_id=v_external_id;
  perform public.purge_expired_event_evidence_payloads();

  if exists (select 1 from public.event_evidence_payloads where evidence_id=v_external_id) then
    raise exception 'expired payload was not deleted';
  end if;
  if not exists (select 1 from public.event_evidence where id=v_external_id) then
    raise exception 'payload expiry deleted the evidence identity row';
  end if;

  select evidence_id, inserted into v_retry_id, v_inserted
  from public.ingest_external_event_evidence('test.feed','event-42','camera',51.8,0.3);
  if v_retry_id is distinct from v_external_id or v_inserted then
    raise exception 'redelivery after payload expiry did not preserve original identity';
  end if;
  if exists (select 1 from public.event_evidence_payloads where evidence_id=v_external_id) then
    raise exception 'redelivery unexpectedly recreated an expired payload';
  end if;

  if has_table_privilege('anon','public.event_actor_identity_map','SELECT')
     or has_table_privilege('authenticated','public.event_actor_identity_map','SELECT')
     or has_table_privilege('service_role','public.event_actor_identity_map','SELECT')
     or has_table_privilege('anon','public.event_evidence_payloads','SELECT')
     or has_table_privilege('authenticated','public.event_evidence_payloads','SELECT')
     or has_table_privilege('service_role','public.event_evidence_payloads','SELECT')
     or has_function_privilege('anon','public.purge_expired_event_evidence_payloads()','EXECUTE')
     or has_function_privilege('authenticated','public.purge_expired_event_evidence_payloads()','EXECUTE')
     or has_function_privilege('service_role','public.purge_expired_event_evidence_payloads()','EXECUTE') then
    raise exception 'client/service roles unexpectedly have direct privacy-table or purge access';
  end if;

  begin
    insert into public.event_evidence_payloads (evidence_id, raw_payload, expires_at)
    values (v_external_id, jsonb_build_object('blob', repeat('x', 33000)), now()+interval '1 day');
    raise exception 'expected payload table size constraint to fail';
  exception when check_violation then
    null;
  end;

  -- Account deletion erases the mapping but preserves the opaque actor key and evidence.
  delete from auth.users where id='00000000-0000-0000-0000-000000000001';
  if exists (select 1 from public.event_actor_identity_map where auth_user_id='00000000-0000-0000-0000-000000000001') then
    raise exception 'account deletion did not remove actor mapping';
  end if;
  if not exists (select 1 from public.event_evidence where id=v_driver_id and actor_key=v_driver_actor_key) then
    raise exception 'account deletion removed evidence or its opaque actor key';
  end if;
end;
$privacy$;

\echo 'Migration acceptance assertions passed.'
