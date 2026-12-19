begin;

create table glowup_credits.generation_operations (
  user_id uuid not null references auth.users(id),
  operation_id uuid not null,
  credit_kind text not null check (credit_kind in ('narrative', 'visual', 'image')),
  input_hash text not null check (input_hash ~ '^[0-9a-f]{64}$'),
  worker_id uuid not null,
  state text not null check (state in ('pending', 'completed', 'refunded')),
  expires_at timestamptz not null default (clock_timestamp() + interval '6 minutes'),
  result_key text,
  result_expires_at timestamptz,
  primary key (user_id, operation_id),
  check (state <> 'completed' or (result_key is not null and result_expires_at is not null))
);

create index generation_operations_pending_idx
  on glowup_credits.generation_operations (expires_at, user_id, operation_id)
  where state = 'pending';

revoke all on glowup_credits.generation_operations from public, anon, authenticated;
grant select, insert, update, delete on glowup_credits.generation_operations to service_role;
alter table glowup_credits.generation_operations enable row level security;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('glowup-generation-results', 'glowup-generation-results', false, 8388608, array['application/json']);

-- A restrictive policy prevents an existing permissive policy from exposing this bucket.
create policy generation_results_service_only on storage.objects
  as restrictive for all to anon, authenticated
  using (bucket_id <> 'glowup-generation-results')
  with check (bucket_id <> 'glowup-generation-results');

create function public.glowup_generation_begin(
  p_user uuid, p_operation uuid, p_kind text, p_hash text, p_worker uuid
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare op glowup_credits.generation_operations%rowtype;
begin
  insert into glowup_credits.generation_operations
    (user_id, operation_id, credit_kind, input_hash, worker_id, state)
  values (p_user, p_operation, p_kind, p_hash, p_worker, 'pending')
  on conflict do nothing;
  if not found then
    select * into strict op from glowup_credits.generation_operations
      where user_id = p_user and operation_id = p_operation;
    if op.credit_kind <> p_kind or op.input_hash <> p_hash then
      return jsonb_build_object('state', 'conflict');
    end if;
    return jsonb_build_object('state',
      case when op.state = 'completed' and op.result_expires_at <= clock_timestamp()
        then 'result_expired' else op.state end,
      'key', case when op.result_expires_at > clock_timestamp() then op.result_key end);
  end if;

  update glowup_credits.balances
    set credits = credits - (p_kind = 'narrative')::int,
        visual_credits = visual_credits - (p_kind = 'visual')::int,
        image_credits = image_credits - (p_kind = 'image')::int
    where user_id = p_user
      and case p_kind when 'narrative' then credits > 0
                      when 'visual' then visual_credits > 0
                      when 'image' then image_credits > 0 end;
  if not found then
    delete from glowup_credits.generation_operations where user_id = p_user and operation_id = p_operation;
    return jsonb_build_object('state', 'insufficient');
  end if;
  return jsonb_build_object('state', 'started');
end;
$$;

create function public.glowup_generation_complete(p_user uuid, p_operation uuid, p_worker uuid)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  op glowup_credits.generation_operations%rowtype;
  object_name text := p_user::text || '/' || p_operation::text || '/' || p_worker::text || '.json';
begin
  select * into op from glowup_credits.generation_operations
    where user_id = p_user and operation_id = p_operation for update;
  if not found or op.worker_id is distinct from p_worker then return false; end if;
  if op.state = 'completed' then return op.result_key = object_name; end if;
  if op.state <> 'pending' or op.expires_at <= clock_timestamp() then return false; end if;
  if not exists (select 1 from storage.objects
    where bucket_id = 'glowup-generation-results' and name = object_name) then return false; end if;
  update glowup_credits.generation_operations
    set state = 'completed', result_key = object_name, result_expires_at = clock_timestamp() + interval '7 days'
    where user_id = p_user and operation_id = p_operation;
  return true;
end;
$$;

create function public.glowup_generation_refund(
  p_user uuid, p_operation uuid, p_worker uuid, p_expired_only boolean default false
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare op glowup_credits.generation_operations%rowtype;
begin
  select * into op from glowup_credits.generation_operations
    where user_id = p_user and operation_id = p_operation for update;
  if not found or op.state <> 'pending' then return false; end if;
  if p_expired_only then
    if op.expires_at > clock_timestamp() then return false; end if;
  elsif op.worker_id is distinct from p_worker then return false;
  end if;
  update glowup_credits.balances
    set credits = credits + (op.credit_kind = 'narrative')::int,
        visual_credits = visual_credits + (op.credit_kind = 'visual')::int,
        image_credits = image_credits + (op.credit_kind = 'image')::int
    where user_id = p_user;
  if not found then raise exception 'Missing credit balance'; end if;
  update glowup_credits.generation_operations set state = 'refunded'
    where user_id = p_user and operation_id = p_operation;
  return true;
end;
$$;

create function public.glowup_generation_recover(p_dry_run boolean default true)
returns integer language plpgsql security invoker set search_path = '' as $$
declare
  op glowup_credits.generation_operations%rowtype;
  total integer := 0;
begin
  if p_dry_run is distinct from false then
    select count(*) into total from glowup_credits.generation_operations
      where state = 'pending' and expires_at <= clock_timestamp();
    return total;
  end if;
  if not pg_try_advisory_xact_lock(678921) then return 0; end if;
  for op in select * from glowup_credits.generation_operations
    where state = 'pending' and expires_at <= clock_timestamp()
    order by expires_at, user_id, operation_id limit 20 for update skip locked
  loop
    if public.glowup_generation_refund(op.user_id, op.operation_id, null, true) then
      total := total + 1;
    end if;
  end loop;
  return total;
end;
$$;

revoke all on function public.glowup_generation_begin(uuid,uuid,text,text,uuid),
  public.glowup_generation_complete(uuid,uuid,uuid),
  public.glowup_generation_refund(uuid,uuid,uuid,boolean),
  public.glowup_generation_recover(boolean) from public, anon, authenticated;
grant execute on function public.glowup_generation_begin(uuid,uuid,text,text,uuid),
  public.glowup_generation_complete(uuid,uuid,uuid),
  public.glowup_generation_refund(uuid,uuid,uuid,boolean),
  public.glowup_generation_recover(boolean) to service_role;

commit;
