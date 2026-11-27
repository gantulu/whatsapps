-- WhatsApp MVP V1 — core schema source.
-- Generate a timestamped migration with: supabase migration new whatsapp_core
-- Then place this SQL in the generated migration file before applying it.

create schema if not exists wa_private;

revoke all on schema wa_private from public, anon, authenticated;
grant usage on schema wa_private to service_role;

create table if not exists wa_private.wa_settings (
  id smallint primary key default 1 check (id = 1),
  business_id text,
  waba_id text,
  phone_number_id text,
  display_phone_number text,
  verified_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into wa_private.wa_settings (id)
values (1)
on conflict (id) do nothing;

create table if not exists wa_private.wa_contact (
  id uuid primary key default gen_random_uuid(),
  wa_id text not null unique,
  profile_name text,
  username text,
  phone_number text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists wa_private.wa_messages (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid not null references wa_private.wa_contact(id) on delete restrict,
  meta_message_id text unique,
  direction text not null check (direction in ('inbound', 'outbound')),
  message_type text not null,
  payload jsonb not null default '{}'::jsonb,
  processing_status text,
  delivery_status text,
  media_id text,
  media_path text,
  mime_type text,
  file_size_bytes bigint check (file_size_bytes is null or file_size_bytes between 0 and 20971520),
  meta_event_at timestamptz,
  sent_at timestamptz,
  delivery_history jsonb not null default '[]'::jsonb,
  delivery_error jsonb,
  provider_response jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint wa_messages_direction_status_check check (
    (direction = 'inbound' and processing_status is not null and processing_status in ('received', 'processed', 'failed') and delivery_status is null)
    or
    (direction = 'outbound' and delivery_status is not null and delivery_status in ('pending', 'sent', 'delivered', 'read', 'failed') and processing_status is null)
  )
);

create index if not exists wa_contact_updated_at_idx
  on wa_private.wa_contact (updated_at desc);

create index if not exists wa_messages_contact_created_idx
  on wa_private.wa_messages (contact_id, created_at desc);

create index if not exists wa_messages_direction_created_idx
  on wa_private.wa_messages (direction, created_at desc);

create index if not exists wa_messages_delivery_status_idx
  on wa_private.wa_messages (delivery_status)
  where direction = 'outbound';

create index if not exists wa_messages_meta_event_at_idx
  on wa_private.wa_messages (meta_event_at desc);

create or replace function wa_private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists wa_contact_set_updated_at on wa_private.wa_contact;
create trigger wa_contact_set_updated_at
before update on wa_private.wa_contact
for each row execute function wa_private.set_updated_at();

drop trigger if exists wa_messages_set_updated_at on wa_private.wa_messages;
create trigger wa_messages_set_updated_at
before update on wa_private.wa_messages
for each row execute function wa_private.set_updated_at();

drop trigger if exists wa_settings_set_updated_at on wa_private.wa_settings;
create trigger wa_settings_set_updated_at
before update on wa_private.wa_settings
for each row execute function wa_private.set_updated_at();

alter table wa_private.wa_settings enable row level security;
alter table wa_private.wa_contact enable row level security;
alter table wa_private.wa_messages enable row level security;

revoke all on all tables in schema wa_private from public, anon, authenticated;
grant select, insert, update, delete on all tables in schema wa_private to service_role;
grant usage, select on all sequences in schema wa_private to service_role;
revoke all on all functions in schema wa_private from public, anon, authenticated;
grant execute on all functions in schema wa_private to service_role;

alter default privileges in schema wa_private
  revoke all on tables from public, anon, authenticated;
alter default privileges in schema wa_private
  grant select, insert, update, delete on tables to service_role;
alter default privileges in schema wa_private
  revoke execute on functions from public;
alter default privileges in schema wa_private
  grant execute on functions to service_role;
