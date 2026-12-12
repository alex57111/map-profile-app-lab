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
end;
$appendonly$;

\echo 'Migration acceptance assertions passed.'
