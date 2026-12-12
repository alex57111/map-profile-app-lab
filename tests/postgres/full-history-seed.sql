\set ON_ERROR_STOP on
insert into auth.users(id, is_anonymous) values
  ('00000000-0000-0000-0000-000000000101', false),
  ('00000000-0000-0000-0000-000000000102', false),
  ('00000000-0000-0000-0000-000000000103', false);

update public.profiles
set is_admin = true
where id = '00000000-0000-0000-0000-000000000103';

insert into public.road_events(
  id, author_id, type, lat, lng, description, created_at, updated_at
) values (
  '20000000-0000-0000-0000-000000000101',
  '00000000-0000-0000-0000-000000000101',
  'camera', 51.4, 0.09, 'full-history legacy event', now() - interval '1 hour', now() - interval '1 hour'
);
