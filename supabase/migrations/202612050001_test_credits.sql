begin;

create schema glowup_credits;

create table glowup_credits.balances (
  user_id uuid primary key references auth.users(id) on delete cascade,
  credits integer not null check (credits >= 0)
);

create table glowup_credits.purchases (
  stripe_session_id text primary key check (left(stripe_session_id, 8) = 'cs_test_'),
  user_id uuid not null references auth.users(id) on delete cascade
);

create table glowup_credits.ai_usage (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  refunded boolean not null default false
);

create function public.glowup_credit_test_purchase(p_user_id uuid, p_stripe_session_id text)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  insert into glowup_credits.purchases (stripe_session_id, user_id)
  values (p_stripe_session_id, p_user_id)
  on conflict (stripe_session_id) do nothing;
  if not found then return false; end if;

  insert into glowup_credits.balances as balance (user_id, credits)
  values (p_user_id, 5)
  on conflict (user_id) do update set credits = balance.credits + excluded.credits;
  return true;
end;
$$;

create function public.glowup_reserve_credit(p_user_id uuid, p_request_id uuid)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  update glowup_credits.balances
  set credits = credits - 1
  where user_id = p_user_id and credits > 0;
  if not found then return false; end if;

  insert into glowup_credits.ai_usage (id, user_id)
  values (p_request_id, p_user_id);
  return true;
end;
$$;

create function public.glowup_refund_credit(p_user_id uuid, p_request_id uuid)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  update glowup_credits.ai_usage set refunded = true
  where id = p_request_id and user_id = p_user_id and refunded = false;
  if not found then return false; end if;

  update glowup_credits.balances set credits = credits + 1
  where user_id = p_user_id;
  if not found then raise exception 'Missing credit balance'; end if;
  return true;
end;
$$;

create function public.glowup_credit_balance(p_user_id uuid)
returns integer language sql security invoker set search_path = '' as $$
  select coalesce((select credits from glowup_credits.balances where user_id = p_user_id), 0);
$$;

revoke all on schema glowup_credits from public, anon, authenticated;
grant usage on schema glowup_credits to service_role;
grant select, insert, update on all tables in schema glowup_credits to service_role;

revoke all on function public.glowup_credit_test_purchase(uuid, text),
  public.glowup_reserve_credit(uuid, uuid), public.glowup_refund_credit(uuid, uuid),
  public.glowup_credit_balance(uuid) from public, anon, authenticated;
grant execute on function public.glowup_credit_test_purchase(uuid, text),
  public.glowup_reserve_credit(uuid, uuid), public.glowup_refund_credit(uuid, uuid),
  public.glowup_credit_balance(uuid) to service_role;

commit;
