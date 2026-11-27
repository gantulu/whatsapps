# Database migrations

The reviewed SQL source files are currently stored in `../sql/`.

Create timestamped migration files with the Supabase CLI (do not invent migration timestamps):

```bash
supabase migration new whatsapp_core
supabase migration new whatsapp_webhook_lifecycle
supabase migration new whatsapp_private_media
```

Copy the matching SQL source into each CLI-generated migration file:

1. `../sql/001_core_schema.sql`
2. `../sql/002_webhook_idempotency.sql`
3. `../sql/003_private_media_storage.sql`

Then run local migration and database verification before any hosted application.
