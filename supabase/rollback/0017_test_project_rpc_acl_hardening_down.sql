-- Restore the pre-migration ACLs.
grant execute on function public.create_road_event(
  text, double precision, double precision, text, double precision,
  double precision, double precision, double precision
) to public, anon, authenticated;
grant execute on function public.become_admin(text) to public, anon, authenticated;
grant execute on function public.leave_admin() to public, anon, authenticated;
grant execute on function public.handle_new_user() to public, anon, authenticated;
