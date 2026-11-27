-- WhatsApp MVP V1 — webhook idempotency and delivery lifecycle source.
-- Generate a timestamped migration with: supabase migration new whatsapp_webhook_lifecycle

create table if not exists wa_private.wa_webhook_events (
  id uuid primary key default gen_random_uuid(),
  event_key text not null unique,
  event_type text not null,
  payload jsonb not null,
  meta_event_at timestamptz,
  processing_status text not null default 'received'
    check (processing_status in ('received', 'processed', 'failed')),
  processing_error jsonb,
  created_at timestamptz not null default now(),
  processed_at timestamptz
);

create index if not exists wa_webhook_events_created_at_idx
  on wa_private.wa_webhook_events (created_at);

create index if not exists wa_webhook_events_unprocessed_idx
  on wa_private.wa_webhook_events (created_at)
  where processing_status <> 'processed';

alter table wa_private.wa_webhook_events enable row level security;
revoke all on wa_private.wa_webhook_events from public, anon, authenticated;
grant select, insert, update, delete on wa_private.wa_webhook_events to service_role;

create or replace function wa_private.apply_message_delivery_status(
  p_meta_message_id text,
  p_status text,
  p_meta_event_at timestamptz,
  p_errors jsonb default null
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  current_status text;
  current_history jsonb;
  current_rank integer;
  next_rank integer;
begin
  if p_status not in ('sent', 'delivered', 'read', 'failed') then
    return false;
  end if;

  select delivery_status, delivery_history
    into current_status, current_history
  from wa_private.wa_messages
  where meta_message_id = p_meta_message_id
    and direction = 'outbound'
  for update;

  if not found then
    return false;
  end if;

  current_rank := case current_status
    when 'pending' then 0
    when 'sent' then 1
    when 'failed' then 2
    when 'delivered' then 3
    when 'read' then 4
    else -1
  end;

  next_rank := case p_status
    when 'sent' then 1
    when 'failed' then 2
    when 'delivered' then 3
    when 'read' then 4
    else -1
  end;

  update wa_private.wa_messages
  set
    delivery_history = coalesce(current_history, '[]'::jsonb) ||
      jsonb_build_array(jsonb_build_object(
        'status', p_status,
        'meta_event_at', p_meta_event_at,
        'received_at', now(),
        'errors', p_errors
      )),
    delivery_status = case
      when next_rank > current_rank then p_status
      else current_status
    end,
    delivery_error = case
      when next_rank > current_rank and p_status = 'failed' then p_errors
      when next_rank > current_rank and p_status in ('delivered', 'read') then null
      else delivery_error
    end
  where meta_message_id = p_meta_message_id
    and direction = 'outbound';

  return true;
end;
$$;

revoke all on function wa_private.apply_message_delivery_status(text, text, timestamptz, jsonb)
  from public, anon, authenticated;
grant execute on function wa_private.apply_message_delivery_status(text, text, timestamptz, jsonb)
  to service_role;

create or replace function wa_private.purge_expired_webhook_events()
returns bigint
language plpgsql
security invoker
set search_path = ''
as $$
declare
  deleted_count bigint;
begin
  delete from wa_private.wa_webhook_events
  where created_at < now() - interval '90 days';

  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;

revoke all on function wa_private.purge_expired_webhook_events() from public, anon, authenticated;
grant execute on function wa_private.purge_expired_webhook_events() to service_role;
