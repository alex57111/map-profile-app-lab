#!/usr/bin/env bash
set -euo pipefail

tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT

user_id='00000000-0000-0000-0000-000000000001'
request_id='10000000-0000-0000-0000-000000000099'

create_sql="select set_config('request.jwt.claims', '{\"is_anonymous\":false}', false);
select set_config('request.jwt.claim.sub', '$user_id', false);
select id from public.create_road_event(
  'camera', 52.1, 0.4, 'concurrent idempotency acceptance', null, null, null, null,
  '$request_id'
);"

psql -XAtq -v ON_ERROR_STOP=1 -c "$create_sql" >"$tmp_dir/create-1" &
pid1=$!
psql -XAtq -v ON_ERROR_STOP=1 -c "$create_sql" >"$tmp_dir/create-2" &
pid2=$!
wait "$pid1"
wait "$pid2"

create_id_1="$(tail -n 1 "$tmp_dir/create-1")"
create_id_2="$(tail -n 1 "$tmp_dir/create-2")"
if [[ -z "$create_id_1" || "$create_id_1" != "$create_id_2" ]]; then
  echo "Concurrent create_road_event retries returned different IDs" >&2
  cat "$tmp_dir/create-1" "$tmp_dir/create-2" >&2
  exit 1
fi

ingest_sql="set role service_role;
select evidence_id from public.ingest_external_event_evidence(
  'concurrency.feed', 'event-concurrent-1', 'camera', 52.2, 0.5
);"
psql -XAtq -v ON_ERROR_STOP=1 -c "$ingest_sql" >"$tmp_dir/ingest-1" &
pid1=$!
psql -XAtq -v ON_ERROR_STOP=1 -c "$ingest_sql" >"$tmp_dir/ingest-2" &
pid2=$!
wait "$pid1"
wait "$pid2"

ingest_id_1="$(tail -n 1 "$tmp_dir/ingest-1")"
ingest_id_2="$(tail -n 1 "$tmp_dir/ingest-2")"
if [[ -z "$ingest_id_1" || "$ingest_id_1" != "$ingest_id_2" ]]; then
  echo "Concurrent external ingestion returned different evidence IDs" >&2
  cat "$tmp_dir/ingest-1" "$tmp_dir/ingest-2" >&2
  exit 1
fi

count="$(psql -XAtq -v ON_ERROR_STOP=1 -c "select count(*) from public.event_evidence where source_name='concurrency.feed' and source_event_id='event-concurrent-1' and source_revision='initial'")"
if [[ "$count" != "1" ]]; then
  echo "Expected exactly one evidence row after concurrent ingestion; got $count" >&2
  exit 1
fi

echo "Concurrent idempotency and external-ingestion assertions passed."
