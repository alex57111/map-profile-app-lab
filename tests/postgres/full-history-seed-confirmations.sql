\set ON_ERROR_STOP on
insert into public.event_confirms(event_id, user_id, confirmed_at) values
  ('20000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000102', now() - interval '20 minutes'),
  ('20000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000103', now() - interval '15 minutes');
