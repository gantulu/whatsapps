-- WhatsApp MVP V1 — private Storage bucket source.
-- Generate a timestamped migration with: supabase migration new whatsapp_private_media

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'whatsapp-media',
  'whatsapp-media',
  false,
  20971520,
  array[
    'image/jpeg',
    'image/png',
    'image/webp',
    'audio/aac',
    'audio/mp4',
    'audio/mpeg',
    'audio/amr',
    'audio/ogg',
    'audio/opus',
    'video/mp4',
    'video/3gpp',
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'text/plain'
  ]
)
on conflict (id) do update
set
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "whatsapp_media_service_role_all" on storage.objects;
create policy "whatsapp_media_service_role_all"
on storage.objects
for all
to service_role
using (bucket_id = 'whatsapp-media')
with check (bucket_id = 'whatsapp-media');

-- No anon/authenticated policy is created. The bucket remains private.
