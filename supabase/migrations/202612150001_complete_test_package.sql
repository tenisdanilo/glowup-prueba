begin;

alter table glowup_credits.purchases
  drop constraint purchases_package_code_check,
  add constraint purchases_package_code_check
    check (package_code in ('guionista', 'creador_visual', 'proyecto_completo'));

create or replace function public.glowup_credit_test_package(
  p_user_id uuid,
  p_stripe_session_id text,
  p_package_code text
)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  narrative_grant integer;
  visual_grant integer;
  image_grant integer;
begin
  case p_package_code
    when 'guionista' then
      narrative_grant := 5;
      visual_grant := 0;
      image_grant := 0;
    when 'creador_visual' then
      narrative_grant := 0;
      visual_grant := 5;
      image_grant := 0;
    when 'proyecto_completo' then
      narrative_grant := 0;
      visual_grant := 1;
      image_grant := 12;
    else
      raise exception 'Unknown test package';
  end case;

  insert into glowup_credits.purchases (stripe_session_id, user_id, package_code)
  values (p_stripe_session_id, p_user_id, p_package_code)
  on conflict (stripe_session_id) do nothing;
  if not found then return false; end if;

  insert into glowup_credits.balances as balance (user_id, credits, visual_credits, image_credits)
  values (p_user_id, narrative_grant, visual_grant, image_grant)
  on conflict (user_id) do update
  set credits = balance.credits + excluded.credits,
      visual_credits = balance.visual_credits + excluded.visual_credits,
      image_credits = balance.image_credits + excluded.image_credits;
  return true;
end;
$$;

commit;
