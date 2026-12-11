-- Rollback 0015 only after reverting the client to the 8-argument RPC.
-- Restores the 0013 implementation before removing the idempotency overload.

create or replace function public.create_road_event(
  p_type text,
  p_lat double precision,
  p_lng double precision,
  p_description text default null,
  p_heading double precision default null,
  p_end_lat double precision default null,
  p_end_lng double precision default null,
  p_zone_limit_kmh double precision default null
)
returns public.road_events
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ttl_mins integer;
  v_row public.road_events;
  v_is_admin boolean;
begin
  perform public.assert_real_user();
  if p_type not in ('camera','police','accident','repair','danger','speed_zone') then
    raise exception 'Unknown event type: %', p_type;
  end if;
  if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
    raise exception 'Invalid coordinates';
  end if;
  if (p_end_lat is not null and p_end_lat not between -90 and 90)
     or (p_end_lng is not null and p_end_lng not between -180 and 180) then
    raise exception 'Invalid end coordinates';
  end if;
  if p_heading is not null and p_heading not between 0 and 360 then raise exception 'Invalid heading'; end if;
  if p_zone_limit_kmh is not null and p_zone_limit_kmh not between 1 and 200 then raise exception 'Invalid zone limit'; end if;
  if p_description is not null and char_length(p_description) > 500 then raise exception 'Description too long'; end if;

  select coalesce(is_admin, false) into v_is_admin from public.profiles where id = auth.uid();
  if not coalesce(v_is_admin, false)
     and (select count(*) from public.road_events where author_id = auth.uid() and created_at > now() - interval '10 minutes') >= 10 then
    raise exception 'Too many events';
  end if;

  v_ttl_mins := case p_type
    when 'camera' then null
    when 'police' then 120
    when 'accident' then 180
    when 'repair' then 1440
    when 'danger' then 360
    when 'speed_zone' then 360
  end;

  insert into public.road_events (
    author_id, type, lat, lng, description, positive_votes, negative_votes,
    expires_at, updated_at, heading, end_lat, end_lng, zone_limit_kmh
  ) values (
    auth.uid(), p_type, p_lat, p_lng, p_description, 0, 0,
    case when v_ttl_mins is null then null else now() + (v_ttl_mins || ' minutes')::interval end,
    now(), p_heading, p_end_lat, p_end_lng, p_zone_limit_kmh
  ) returning * into v_row;
  return v_row;
end;
$$;

grant execute on function public.create_road_event(
  text, double precision, double precision, text,
  double precision, double precision, double precision, double precision
) to authenticated;

drop function if exists public.create_road_event(
  text, double precision, double precision, text,
  double precision, double precision, double precision, double precision, uuid
);
drop index if exists public.road_events_author_request_id_uidx;
alter table public.road_events drop column if exists client_request_id;
