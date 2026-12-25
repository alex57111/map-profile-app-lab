-- TASK-04: idempotent event creation. Reviewable migration; not auto-applied.
-- Keep the 8-argument RPC for older clients; new clients pass argument 9.

alter table public.road_events add column if not exists client_request_id uuid;
create unique index if not exists road_events_author_request_id_uidx
  on public.road_events (author_id, client_request_id)
  where client_request_id is not null;

create or replace function public.create_road_event(
  p_type text, p_lat double precision, p_lng double precision,
  p_description text default null, p_heading double precision default null,
  p_end_lat double precision default null, p_end_lng double precision default null,
  p_zone_limit_kmh double precision default null
)
returns public.road_events
language plpgsql security definer set search_path = public
as $$
begin
  return public.create_road_event(
    p_type, p_lat, p_lng, p_description, p_heading,
    p_end_lat, p_end_lng, p_zone_limit_kmh, gen_random_uuid()
  );
end;
$$;

create or replace function public.create_road_event(
  p_type text, p_lat double precision, p_lng double precision,
  p_description text, p_heading double precision, p_end_lat double precision,
  p_end_lng double precision, p_zone_limit_kmh double precision, p_client_request_id uuid
)
returns public.road_events
language plpgsql security definer set search_path = public
as $$
declare
  v_row public.road_events;
  v_is_admin boolean;
begin
  perform public.assert_real_user();
  if p_client_request_id is null then raise exception 'Missing client request id'; end if;
  if p_type not in ('camera','police','accident','repair','danger','speed_zone') then raise exception 'Unknown event type: %', p_type; end if;
  if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then raise exception 'Invalid coordinates'; end if;
  if (p_end_lat is not null and p_end_lat not between -90 and 90) or (p_end_lng is not null and p_end_lng not between -180 and 180) then raise exception 'Invalid end coordinates'; end if;
  if p_heading is not null and p_heading not between 0 and 360 then raise exception 'Invalid heading'; end if;
  if p_zone_limit_kmh is not null and p_zone_limit_kmh not between 1 and 200 then raise exception 'Invalid zone limit'; end if;
  if p_description is not null and char_length(p_description) > 500 then raise exception 'Description too long'; end if;

  select coalesce(is_admin, false) into v_is_admin from public.profiles where id = auth.uid();

  -- Atomic unique insert serializes simultaneous retries with the same key.
  insert into public.road_events (
    author_id, client_request_id, type, lat, lng, description,
    positive_votes, negative_votes, expires_at, updated_at,
    heading, end_lat, end_lng, zone_limit_kmh
  )
  select auth.uid(), p_client_request_id, p_type, p_lat, p_lng, p_description,
    0, 0,
    case p_type
      when 'camera' then null
      when 'police' then now() + interval '120 minutes'
      when 'accident' then now() + interval '180 minutes'
      when 'repair' then now() + interval '1440 minutes'
      else now() + interval '360 minutes'
    end,
    now(), p_heading, p_end_lat, p_end_lng, p_zone_limit_kmh
  where coalesce(v_is_admin, false)
     or (select count(*) from public.road_events where author_id = auth.uid() and created_at > now() - interval '10 minutes') < 10
  on conflict (author_id, client_request_id) where client_request_id is not null do nothing
  returning * into v_row;

  if not found then
    select * into v_row from public.road_events
    where author_id = auth.uid() and client_request_id = p_client_request_id;
    if found then
      if v_row.type is distinct from p_type or v_row.lat is distinct from p_lat
         or v_row.lng is distinct from p_lng or v_row.description is distinct from p_description
         or v_row.heading is distinct from p_heading or v_row.end_lat is distinct from p_end_lat
         or v_row.end_lng is distinct from p_end_lng or v_row.zone_limit_kmh is distinct from p_zone_limit_kmh then
        raise exception 'Idempotency key reused with different event data';
      end if;
      return v_row;
    end if;
    raise exception 'Too many events';
  end if;
  return v_row;
end;
$$;

grant execute on function public.create_road_event(text, double precision, double precision, text, double precision, double precision, double precision, double precision, uuid) to authenticated;
grant execute on function public.create_road_event(text, double precision, double precision, text, double precision, double precision, double precision, double precision) to authenticated;
