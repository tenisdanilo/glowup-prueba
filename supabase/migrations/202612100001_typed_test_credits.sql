begin;

-- Keep the existing narrative balance, Stripe session keys and usage rows.
alter table glowup_credits.balances
  add column visual_credits integer not null default 0 check (visual_credits >= 0),
  add column image_credits integer not null default 0 check (image_credits >= 0);

alter table glowup_credits.purchases
  add column package_code text not null default 'guionista'
  check (package_code in ('guionista', 'creador_visual'));

alter table glowup_credits.ai_usage
  add column credit_kind text not null default 'narrative'
  check (credit_kind in ('narrative', 'visual', 'image'));

create function public.glowup_credit_test_package(p_user_id uuid, p_stripe_session_id text, p_package_code text)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  if p_package_code is null or p_package_code not in ('guionista', 'creador_visual') then
    raise exception 'Unknown test package';
  end if;

  insert into glowup_credits.purchases (stripe_session_id, user_id, package_code)
  values (p_stripe_session_id, p_user_id, p_package_code)
  on conflict (stripe_session_id) do nothing;
  if not found then return false; end if;

  insert into glowup_credits.balances as balance (user_id, credits, visual_credits)
  values (p_user_id, 5 * (p_package_code = 'guionista')::int, 5 * (p_package_code = 'creador_visual')::int)
  on conflict (user_id) do update
  set credits = balance.credits + excluded.credits,
      visual_credits = balance.visual_credits + excluded.visual_credits;
  return true;
end;
$$;

create or replace function public.glowup_credit_test_purchase(p_user_id uuid, p_stripe_session_id text)
returns boolean language sql security invoker set search_path = '' as $$
  select public.glowup_credit_test_package(p_user_id, p_stripe_session_id, 'guionista');
$$;

create function public.glowup_reserve_typed_credit(p_user_id uuid, p_request_id uuid, p_credit_kind text)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  if p_credit_kind is null or p_credit_kind not in ('narrative', 'visual', 'image') then
    raise exception 'Unknown credit kind';
  end if;

  update glowup_credits.balances
  set credits = credits - (p_credit_kind = 'narrative')::int,
      visual_credits = visual_credits - (p_credit_kind = 'visual')::int,
      image_credits = image_credits - (p_credit_kind = 'image')::int
  where user_id = p_user_id
    and case p_credit_kind
      when 'narrative' then credits > 0
      when 'visual' then visual_credits > 0
      when 'image' then image_credits > 0
    end;
  if not found then return false; end if;

  insert into glowup_credits.ai_usage (id, user_id, credit_kind)
  values (p_request_id, p_user_id, p_credit_kind);
  return true;
end;
$$;

create or replace function public.glowup_reserve_credit(p_user_id uuid, p_request_id uuid)
returns boolean language sql security invoker set search_path = '' as $$
  select public.glowup_reserve_typed_credit(p_user_id, p_request_id, 'narrative');
$$;

create or replace function public.glowup_refund_credit(p_user_id uuid, p_request_id uuid)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  kind text;
begin
  update glowup_credits.ai_usage set refunded = true
  where id = p_request_id and user_id = p_user_id and refunded = false
  returning credit_kind into kind;
  if not found then return false; end if;

  update glowup_credits.balances
  set credits = credits + (kind = 'narrative')::int,
      visual_credits = visual_credits + (kind = 'visual')::int,
      image_credits = image_credits + (kind = 'image')::int
  where user_id = p_user_id;
  if not found then raise exception 'Missing credit balance'; end if;
  return true;
end;
$$;

create function public.glowup_typed_credit_balance(p_user_id uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select jsonb_build_object(
    'narrative', coalesce(b.credits, 0),
    'visual', coalesce(b.visual_credits, 0),
    'image', coalesce(b.image_credits, 0)
  )
  from (select p_user_id as user_id) u
  left join glowup_credits.balances b using (user_id);
$$;

revoke all on function public.glowup_credit_test_package(uuid, text, text),
  public.glowup_reserve_typed_credit(uuid, uuid, text),
  public.glowup_typed_credit_balance(uuid) from public, anon, authenticated;
grant execute on function public.glowup_credit_test_package(uuid, text, text),
  public.glowup_reserve_typed_credit(uuid, uuid, text),
  public.glowup_typed_credit_balance(uuid) to service_role;

commit;
