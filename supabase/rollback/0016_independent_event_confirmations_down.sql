-- Manual rollback for 0016. Restore the 0013 confirm_event_relevant body before dropping fields.
-- This intentionally preserves event_confirms; it contains the pre-existing current snapshot.

create or replace function public.confirm_event_relevant(p_event_id uuid)
returns public.road_events
language plpgsql
security definer
set search_path = public
as $$
declare
  v_type text;
  v_ttl_mins integer;
  v_row public.road_events;
  v_last timestamptz;
  v_is_admin boolean;
begin
  perform public.assert_real_user();
  select type into v_type from public.road_events where id = p_event_id;
  if v_type is null then raise exception 'Event not found'; end if;

  select coalesce(is_admin, false) into v_is_admin from public.profiles where id = auth.uid();
  if not coalesce(v_is_admin, false) then
    select confirmed_at into v_last from public.event_confirms
    where event_id = p_event_id and user_id = auth.uid();
    if v_last is not null and v_last > now() - interval '10 minutes' then
      select * into v_row from public.road_events where id = p_event_id;
      return v_row;
    end if;
  end if;

  insert into public.event_confirms (event_id, user_id, confirmed_at)
  values (p_event_id, auth.uid(), now())
  on conflict (event_id, user_id) do update set confirmed_at = now();

  v_ttl_mins := case v_type
    when 'camera' then null when 'police' then 120 when 'accident' then 180
    when 'repair' then 1440 when 'danger' then 360 when 'speed_zone' then 360
  end;

  update public.road_events
  set expires_at = case when v_ttl_mins is null then null else now() + (v_ttl_mins || ' minutes')::interval end,
      updated_at = now(), negative_streak = 0
  where id = p_event_id
  returning * into v_row;
  return v_row;
end;
$$;

grant execute on function public.confirm_event_relevant(uuid) to authenticated;
drop function if exists public.confirm_event_relevant(uuid, timestamptz);
drop trigger if exists event_confirmation_history_refresh_count on public.event_confirmation_history;
drop function if exists public.refresh_independent_confirmations_after_delete();

drop table if exists public.event_confirmation_history;
alter table public.road_events drop constraint if exists road_events_independent_confirmations_nonnegative;
alter table public.road_events drop column if exists independent_confirmations;
alter table public.road_events drop column if exists last_independent_confirmed_at;
