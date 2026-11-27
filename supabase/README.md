# Supabase Backend — WhatsApp Cloud API MVP V1

Backend MVP is intentionally focused on the core messaging flow:

1. Receive and verify Meta WhatsApp webhooks.
2. Persist inbound messages, contacts, webhook events, and delivery status.
3. Send text and media messages through Meta Graph API v27.0.
4. Keep Meta credentials and database access on the server.

## Repository structure

```text
supabase/
├── config.jsonc
├── functions/
│   ├── _shared/
│   │   └── http.ts
│   ├── whatsapp-api/
│   │   └── index.ts
│   ├── whatsapp-webhook/
│   │   └── index.ts
│   └── .env.example
├── migrations/
│   └── README.md
└── sql/
    ├── 001_core_schema.sql
    ├── 002_webhook_idempotency.sql
    └── 003_private_media_storage.sql
```

## Edge Functions

### `whatsapp-webhook`

- `GET`: Meta webhook verification using `META_VERIFY_TOKEN`.
- `POST`: verifies `X-Hub-Signature-256` against the raw request body using `META_APP_SECRET`.
- Persists inbound messages and status events.
- Deduplicates webhook deliveries and retries events that were recorded but not processed.
- Keeps Meta event timestamps separate from database timestamps.
- Uses monotonic delivery-state updates so late events do not regress delivered/read messages.

### `whatsapp-api`

- Endpoint: `POST /api/v1/messages` (under the `whatsapp-api` Edge Function route).
- Supports `text`, `image`, `audio`, `video`, and `document`.
- Uses the global API response envelope: `data`, `meta.request_id`, and `error`.
- Accepts either a WhatsApp phone-number identifier or an opaque BSUID in `to`.
- Requires a server-side `USER_ACCESS_TOKEN` as a Bearer token.

Example request:

```http
POST /functions/v1/whatsapp-api/api/v1/messages
Authorization: Bearer <USER_ACCESS_TOKEN>
Content-Type: application/json
```

```json
{
  "to": "15551234567",
  "message_type": "text",
  "payload": {
    "body": "Hello from WhatsApp Cloud API"
  }
}
```

Media sends currently accept an existing Meta media ID or an HTTPS media link. The private Storage bucket is provisioned by the SQL source, but a first-party media upload/download endpoint is not included in this MVP slice. Media request payloads use the Meta media object under the matching key, for example:

```json
{
  "to": "15551234567",
  "message_type": "image",
  "payload": {
    "image": {
      "id": "<META_MEDIA_ID>",
      "caption": "Image caption"
    }
  }
}
```

The send API is currently server-to-server. Do not put `USER_ACCESS_TOKEN`, `META_ACCESS_TOKEN`, or any Supabase secret key in browser code. Browser dashboard authentication, HttpOnly cookie handling, CSRF enforcement, and exact-origin allowlisting remain a separate integration layer and must be completed before exposing this API directly to a browser.

## Database and Storage

The SQL source files define:

- `wa_private.wa_settings`: singleton business/WABA/phone-number configuration; no access tokens are stored here.
- `wa_private.wa_contact`: opaque `wa_id` identity (BSUID-compatible), profile name, username, and optional phone number.
- `wa_private.wa_messages`: inbound/outbound messages, JSONB payload, provider identifiers, processing/delivery status, media metadata, and delivery history.
- `wa_private.wa_webhook_events`: webhook idempotency, processing state, raw event payload, and Meta event timestamp.
- Private Storage bucket `whatsapp-media`, maximum 20 MiB per object.

All WhatsApp tables use RLS and deny `anon` / `authenticated` access. The `wa_private` schema is exposed to PostgREST for server-side Edge Function access only; grants are restricted to `service_role`. The Storage bucket is private and has no public-client policy.

Webhook event retention is 90 days. The SQL includes a purge function; scheduling that function is an operational follow-up.

## Environment variables

Set these in the local `supabase/functions/.env` file and in the hosted Edge Function secrets:

- `USER_ACCESS_TOKEN`
- `META_ACCESS_TOKEN`
- `META_APP_SECRET`
- `META_VERIFY_TOKEN`
- `META_PHONE_NUMBER_ID` (fallback when `wa_settings.phone_number_id` is not populated)

Never commit real values. `supabase/functions/.env.example` contains names only.

## Migration status

The SQL files under `sql/` are reviewed schema sources, not yet timestamped Supabase migration files. Generate migration files using the installed Supabase CLI before applying them:

```bash
supabase migration new whatsapp_core
supabase migration new whatsapp_webhook_lifecycle
supabase migration new whatsapp_private_media
```

Copy the corresponding SQL source into each generated migration file, then review and apply locally before deploying. No hosted database migration, secret update, Storage operation, or Edge Function deployment has been performed by this repository change.

## Local verification

1. Install the Supabase CLI and Docker.
2. Generate the three migration files as described above.
3. Configure `supabase/functions/.env` using the example file.
4. Run `supabase start` and apply migrations locally.
5. Serve both functions and test webhook verification, invalid signatures, inbound deduplication, status ordering, text sends, and media sends.
6. Run database advisors and inspect Edge Function logs before any hosted deployment.

## Official references

See the repository root [documentation.md](../documentation.md) for Meta WhatsApp Business Platform and Supabase documentation.
