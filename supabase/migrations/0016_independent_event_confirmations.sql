-- TASK-05: server-side count of independent driver confirmations + append-only accepted history.
-- Existing event_confirms remains the current per-user snapshot. Existing data is backfilled.
-- This migration is reviewed in a PR only; it is not applied automatically.

alter table public.road_events
  add column if not exists independent_confirmations integer not null default 0,
  add column if not exists last_independent_confirmed_at timestamptz;

alter table public.road_events
  drop constraint if exists road_events_independent_confirmations_nonnegative;
alter table public.road_events
  add constraint road_events_independent_confirmations_nonnegative
  check (independent_confirmations >= 0);

create table if not exists public.event_confirmation_history (
  id bigint generated always as identity primary key,
  event_id uuid not null references public.road_events(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  observed_at timestamptz not null default now(),
  received_at timestamptz not null default now(),
  is_admin boolean not null default false
);
create index if not exists event_confirmation_history_event_time_idx
  on public.event_confirmation_history (event_id, received_at desc);
alter table public.event_confirmation_history enable row level security;
revoke all on public.event_confirmation_history from public, anon, authenticated;

-- Historical rows can only be reconstructed from the current snapshot; older overwritten
-- confirmation timestamps were not retained by the previous schema. Capture the role at
-- migration time so later profile-role changes cannot rewrite historical trust attribution.
insert into public.event_confirmation_history (event_id, user_id, observed_at, received_at, is_admin)
select ec.event_id, ec.user_id, ec.confirmed_at, ec.confirmed_at, coalesce(p.is_admin, false)
from public.event_confirms ec
join public.road_events re on re.id = ec.event_id and re.author_id <> ec.user_id
left join public.profiles p on p.id = ec.user_id;

-- The history is the durable source for independent-driver counts. Count distinct users,
-- not confirmation rows: one driver may confirm again after the 10-minute cooldown.
update public.road_events re
set independent_confirmations = (
      select count(distinct h.user_id)::integer
      from public.event_confirmation_history h
      where h.event_id = re.id
        and h.user_id <> re.author_id
        and not h.is_admin
    ),
    last_independent_confirmed_at = (
      select max(h.received_at)
      from public.event_confirmation_history h
      where h.event_id = re.id
        and h.user_id <> re.author_id
        and not h.is_admin
    );

-- Account deletion cascades through event_confirmation_history. Keep the
-- denormalized event counter and latest timestamp consistent with the surviving history.
create or replace function public.refresh_independent_confirmations_after_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.road_events re
  set independent_confirmations = (
        select count(distinct h.user_id)::integer
        from public.event_confirmation_history h
        where h.event_id = old.event_id
          and h.user_id <> re.author_id
          and not h.is_admin
      ),
      last_independent_confirmed_at = (
        select max(h.received_at)
        from public.event_confirmation_history h
        where h.event_id = old.event_id
          and h.user_id <> re.author_id
          and not h.is_admin
      )
  where re.id = old.event_id;

  return old;
end;
$$;
revoke all on function public.refresh_independent_confirmations_after_delete() from public, anon, authenticated;

drop trigger if exists event_confirmation_history_refresh_count on public.event_confirmation_history;
create trigger event_confirmation_history_refresh_count
after delete on public.event_confirmation_history
for each row execute function public.refresh_independent_confirmations_after_delete();

-- Backward-compatible wrapper for existing one-argument clients.
create or replace function public.confirm_event_relevant(p_event_id uuid)
returns public.road_events
language plpgsql
security definer
set search_path = public
as $$
begin
  return public.confirm_event_relevant(p_event_id, now());
end;
$$;

-- New clients pass the local observation time; the database records receipt time separately.
create or replace function public.confirm_event_relevant(p_event_id uuid, p_observed_at timestamptz)
returns public.road_events
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event public.road_events;
  v_row public.road_events;
  v_type text;
  v_ttl_mins integer;
  v_last timestamptz;
  v_is_admin boolean;
  v_confirm_count integer;
  v_last_independent timestamptz;
  v_observed_at timestamptz;
begin
  perform public.assert_real_user();

  select * into v_event from public.road_events where id = p_event_id for update;
  if not found then raise exception 'Event not found'; end if;

  select coalesce(is_admin, false) into v_is_admin
  from public.profiles where id = auth.uid();

  select confirmed_at into v_last
  from public.event_confirms where event_id = p_event_id and user_id = auth.uid();

  -- Non-admin repeats within the existing 10-minute window are a no-op.
  if not coalesce(v_is_admin, false)
     and v_last is not null
     and v_last > now() - interval '10 minutes' then
    return v_event;
  end if;

  -- Client clock is advisory only. Reject extreme skew by falling back to server time.
  v_observed_at := p_observed_at;
  if v_observed_at is null
     or v_observed_at < now() - interval '10 minutes'
     or v_observed_at > now() + interval '2 minutes' then
    v_observed_at := now();
  end if;

  -- The author may refresh TTL, but is never counted as an independent driver.
  -- An admin retains TTL-refresh ability; a repeat within 10 minutes does not
  -- rewrite trust time or increase the independent count.
  if v_event.author_id <> auth.uid() then
    -- Admin actions remain auditable and may refresh TTL, but never enter the
    -- driver snapshot used for independent confirmation counts.
    if not coalesce(v_is_admin, false) then
      insert into public.event_confirms (event_id, user_id, confirmed_at)
      values (p_event_id, auth.uid(), now())
      on conflict (event_id, user_id) do update set confirmed_at = excluded.confirmed_at;
    end if;

    insert into public.event_confirmation_history (event_id, user_id, observed_at, received_at, is_admin)
    values (p_event_id, auth.uid(), v_observed_at, now(), coalesce(v_is_admin, false));
  end if;

  select count(distinct h.user_id)::integer, max(h.received_at)
    into v_confirm_count, v_last_independent
  from public.event_confirmation_history h
  where h.event_id = p_event_id
    and h.user_id <> v_event.author_id
    and not h.is_admin;

  v_type := v_event.type;
  v_ttl_mins := case v_type
    when 'camera' then null
    when 'police' then 120
    when 'accident' then 180
    when 'repair' then 1440
    when 'danger' then 360
    when 'speed_zone' then 360
  end;

  update public.road_events
  set independent_confirmations = v_confirm_count,
      last_independent_confirmed_at = v_last_independent,
      expires_at = case when v_ttl_mins is null then null else now() + (v_ttl_mins || ' minutes')::interval end,
      updated_at = now(),
      negative_streak = 0
  where id = p_event_id
  returning * into v_row;

  return v_row;
end;
$$;

grant execute on function public.confirm_event_relevant(uuid) to authenticated;
grant execute on function public.confirm_event_relevant(uuid, timestamptz) to authenticated;
