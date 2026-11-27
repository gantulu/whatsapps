import { createClient } from "npm:@supabase/supabase-js@2";
import { getSupabaseSecretKey, jsonResponse } from "../_shared/http.ts";

type JsonObject = Record<string, unknown>;

function supabaseAdmin() {
  const url = Deno.env.get("SUPABASE_URL");
  if (!url) throw new Error("SUPABASE_URL is not configured");

  return createClient(url, getSupabaseSecretKey(), {
    auth: { persistSession: false, autoRefreshToken: false },
    db: { schema: "wa_private" },
  });
}

function asObject(value: unknown): JsonObject | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as JsonObject
    : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function unixTimestamp(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return new Date(seconds * 1000).toISOString();
}

async function verifySignature(rawBody: string, signature: string | null): Promise<boolean> {
  const appSecret = Deno.env.get("META_APP_SECRET");
  if (!appSecret || !signature?.startsWith("sha256=")) return false;

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(appSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = new Uint8Array(await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(rawBody),
  ));
  const expected = "sha256=" + Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  const encoder = new TextEncoder();
  const a = encoder.encode(expected);
  const b = encoder.encode(signature.toLowerCase());
  let difference = a.length ^ b.length;
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    difference |= (a[index] ?? 0) ^ (b[index] ?? 0);
  }
  return difference === 0;
}

function eventKeyForMessage(message: JsonObject): string | null {
  return typeof message.id === "string" ? `message:${message.id}` : null;
}

function eventKeyForStatus(status: JsonObject): string | null {
  if (typeof status.id !== "string" || typeof status.status !== "string") return null;
  return `status:${status.id}:${status.status}:${String(status.timestamp ?? "")}`;
}

async function storeEvent(
  admin: ReturnType<typeof supabaseAdmin>,
  eventKey: string,
  eventType: string,
  payload: JsonObject,
  eventTimestamp: string | null,
): Promise<boolean> {
  const { error } = await admin.from("wa_webhook_events").insert({
    event_key: eventKey,
    event_type: eventType,
    payload,
    meta_event_at: eventTimestamp,
  });

  if (!error) return true;
  if (error.code === "23505") return false;
  throw error;
}

async function processInbound(
  admin: ReturnType<typeof supabaseAdmin>,
  message: JsonObject,
  contactRows: unknown[],
): Promise<void> {
  const waId = typeof message.from === "string" ? message.from : null;
  if (!waId) return;

  const matchingContact = contactRows
    .map(asObject)
    .find((contact) => contact && contact.wa_id === waId);
  const profile = asObject(matchingContact?.profile);
  const profileName = typeof profile?.name === "string" ? profile.name : null;

  const { data: contact, error: contactError } = await admin
    .from("wa_contact")
    .upsert({ wa_id: waId, profile_name: profileName }, { onConflict: "wa_id" })
    .select("id")
    .single();
  if (contactError || !contact) throw contactError ?? new Error("Contact upsert failed");

  const metaMessageId = typeof message.id === "string" ? message.id : null;
  const { error } = await admin.from("wa_messages").insert({
    contact_id: contact.id,
    meta_message_id: metaMessageId,
    direction: "inbound",
    message_type: typeof message.type === "string" ? message.type : "unknown",
    payload: message,
    processing_status: "received",
    meta_event_at: unixTimestamp(message.timestamp),
  });

  if (error && error.code !== "23505") throw error;
  if (!error) {
    await admin.from("wa_messages")
      .update({ processing_status: "processed" })
      .eq("meta_message_id", metaMessageId);
  }
}

const DELIVERY_RANK: Record<string, number> = {
  pending: 0,
  sent: 1,
  delivered: 2,
  read: 3,
  failed: 4,
};

async function processStatus(
  admin: ReturnType<typeof supabaseAdmin>,
  status: JsonObject,
): Promise<void> {
  if (typeof status.id !== "string" || typeof status.status !== "string") return;

  const nextStatus = status.status;
  if (!["sent", "delivered", "read", "failed"].includes(nextStatus)) return;

  const { data: message, error } = await admin.from("wa_messages")
    .select("id, delivery_status, delivery_history")
    .eq("meta_message_id", status.id)
    .maybeSingle();

  if (error || !message) return;

  const currentRank = DELIVERY_RANK[message.delivery_status] ?? -1;
  const nextRank = DELIVERY_RANK[nextStatus] ?? -1;
  const history = Array.isArray(message.delivery_history) ? message.delivery_history : [];
  const nextHistory = [
    ...history,
    {
      status: nextStatus,
      meta_event_at: unixTimestamp(status.timestamp),
      received_at: new Date().toISOString(),
      errors: status.errors ?? null,
    },
  ];

  const update: JsonObject = { delivery_history: nextHistory };
  if (nextRank > currentRank) {
    update.delivery_status = nextStatus;
    update.delivery_error = nextStatus === "failed" ? (status.errors ?? null) : null;
  }

  await admin.from("wa_messages").update(update).eq("id", message.id);
}

Deno.serve(async (request: Request) => {
  if (request.method === "GET") {
    const url = new URL(request.url);
    const mode = url.searchParams.get("hub.mode") ?? url.searchParams.get("hub_mode");
    const token = url.searchParams.get("hub.verify_token") ?? url.searchParams.get("hub_verify_token");
    const challenge = url.searchParams.get("hub.challenge") ?? url.searchParams.get("hub_challenge");
    const expected = Deno.env.get("META_VERIFY_TOKEN");

    if (mode === "subscribe" && expected && token === expected && challenge) {
      return new Response(challenge, { status: 200, headers: { "content-type": "text/plain" } });
    }
    return new Response("Forbidden", { status: 403 });
  }

  if (request.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405 });
  }

  const rawBody = await request.text();
  const valid = await verifySignature(rawBody, request.headers.get("x-hub-signature-256"));
  if (!valid) return new Response("Invalid signature", { status: 401 });

  let payload: JsonObject;
  try {
    payload = JSON.parse(rawBody) as JsonObject;
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }

  const admin = supabaseAdmin();
  const entries = asArray(payload.entry);

  try {
    for (const rawEntry of entries) {
      const entry = asObject(rawEntry);
      if (!entry) continue;

      for (const rawChange of asArray(entry.changes)) {
        const change = asObject(rawChange);
        const value = asObject(change?.value);
        if (!value) continue;

        const contacts = asArray(value.contacts);
        const messages = asArray(value.messages);
        const statuses = asArray(value.statuses);
        const entryTimestamp = unixTimestamp(entry.time);

        for (const rawMessage of messages) {
          const message = asObject(rawMessage);
          if (!message) continue;
          const eventKey = eventKeyForMessage(message);
          if (!eventKey) continue;

          const isNew = await storeEvent(admin, eventKey, "message.inbound", message, unixTimestamp(message.timestamp) ?? entryTimestamp);
          if (isNew) await processInbound(admin, message, contacts);
        }

        for (const rawStatus of statuses) {
          const status = asObject(rawStatus);
          if (!status) continue;
          const eventKey = eventKeyForStatus(status);
          if (!eventKey) continue;

          const isNew = await storeEvent(admin, eventKey, "message.status", status, unixTimestamp(status.timestamp) ?? entryTimestamp);
          if (isNew) await processStatus(admin, status);
        }
      }
    }
  } catch (error) {
    console.error("WhatsApp webhook processing failed", error);
    return new Response("Webhook processing failed", { status: 500 });
  }

  return jsonResponse({ received: true });
});
