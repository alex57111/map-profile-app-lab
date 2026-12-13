-- Roll back isolated GPS Simulator presence without touching real user_presence.
drop function if exists public.get_test_online_users(uuid);
drop function if exists public.remove_test_presence(uuid);
drop function if exists public.report_test_presence(double precision, double precision, double precision, double precision, uuid);
drop table if exists public.test_user_presence;
