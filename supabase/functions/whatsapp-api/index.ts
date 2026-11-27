import { createClient } from "npm:@supabase/supabase-js@2.119.2";
import {
  getRequestId,
  getSupabaseSecretKey,
  jsonError,
  jsonResponse,
  readBearerToken,
  constantTimeEqual,
} from "../_shared/http.ts";

const GRAPH_API_VERSION = "v27.0";
const ALLOWED_MESSAGE_TYPES = new Set(["text", "image", "audio", "video", "document"]);

type SendMessageRequest = {
  to?: unknown;
  message_type?: unknown;
  payload?: unknown;
};

function supabaseAdmin() {
  const url = Deno.env.get("SUPABASE_URL");
  if (!url) throw new Error("SUPABASE_URL is not configured");

  return createClient(url, getSupabaseSecretKey(), {
    auth: { persistSession: false, autoRefreshToken: false },
    db: { schema: "wa_private" },
  });
}

function validatePayload(messageType: string, payload: unknown): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return "payload must be a JSON object";
  }

  const body = payload as Record<string, unknown>;

  if (messageType === "text") {
    if (typeof body.body !== "string" || body.body.trim().length === 0) {
      return "payload.body is required for text messages";
    }
    if (body.body.length > 4096) return "payload.body exceeds 4096 characters";
    return null;
  }

  const media = body[messageType];
  if (!media || typeof media !== "object" || Array.isArray(media)) {
    return `payload.${messageType} must be an object`;
  }

  const mediaObject = media as Record<string, unknown>;
  if (typeof mediaObject.id !== "string" && typeof mediaObject.link !== "string") {
    return `payload.${messageType}.id or payload.${messageType}.link is required`;
  }
  if (typeof mediaObject.link === "string") {
    try {
      const mediaUrl = new URL(mediaObject.link);
      if (mediaUrl.protocol !== "https:") return `payload.${messageType}.link must use HTTPS`;
    } catch {
      return `payload.${messageType}.link must be a valid HTTPS URL`;
    }
  }

  return null;
}

function toMetaPayload(to: string, messageType: string, payload: Record<string, unknown>) {
  if (messageType === "text") {
    return {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "text",
      text: {
        preview_url: payload.preview_url === true,
        body: payload.body,
      },
    };
  }

  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: messageType,
    [messageType]: payload[messageType],
  };
}

Deno.serve(async (request: Request) => {
  const requestId = getRequestId(request);

  if (request.method !== "POST") {
    return jsonError(request, 405, "METHOD_NOT_ALLOWED", "Only POST is supported", [], requestId);
  }

  const expectedToken = Deno.env.get("USER_ACCESS_TOKEN");
  const suppliedToken = readBearerToken(request);
  if (!expectedToken || !suppliedToken || !constantTimeEqual(suppliedToken, expectedToken)) {
    return jsonError(request, 401, "UNAUTHORIZED", "A valid API access token is required", [], requestId);
  }

  const url = new URL(request.url);
  if (!url.pathname.endsWith("/api/v1/messages")) {
    return jsonError(request, 404, "NOT_FOUND", "Endpoint not found", [], requestId);
  }

  let body: SendMessageRequest;
  try {
    body = await request.json();
  } catch {
    return jsonError(request, 400, "INVALID_JSON", "Request body must be valid JSON", [], requestId);
  }

  const to = typeof body.to === "string" ? body.to.trim() : "";
  const messageType = typeof body.message_type === "string" ? body.message_type : "";
  if (!to || to.length > 256) {
    return jsonError(request, 422, "VALIDATION_ERROR", "to is required and must be a valid WhatsApp recipient identifier", [], requestId);
  }
  if (!ALLOWED_MESSAGE_TYPES.has(messageType)) {
    return jsonError(request, 422, "VALIDATION_ERROR", "message_type must be text, image, audio, video, or document", [], requestId);
  }

  const payloadError = validatePayload(messageType, body.payload);
  if (payloadError) {
    return jsonError(request, 422, "VALIDATION_ERROR", "Request validation failed", [
      { field: "payload", message: payloadError },
    ], requestId);
  }

  const accessToken = Deno.env.get("META_ACCESS_TOKEN");
  const admin = supabaseAdmin();
  const { data: settings, error: settingsError } = await admin
    .from("wa_settings")
    .select("phone_number_id")
    .eq("id", 1)
    .maybeSingle();
  if (settingsError) {
    console.error("WhatsApp settings lookup failed", { request_id: requestId, error: settingsError.message });
    return jsonError(request, 500, "DATABASE_ERROR", "Could not load WhatsApp settings", [], requestId);
  }

  const phoneNumberId = settings?.phone_number_id ?? Deno.env.get("META_PHONE_NUMBER_ID");
  if (!accessToken || !phoneNumberId) {
    return jsonError(request, 503, "WHATSAPP_NOT_CONFIGURED", "WhatsApp Cloud API credentials are not configured", [], requestId);
  }
  const messagePayload = body.payload as Record<string, unknown>;

  const { data: contact, error: contactError } = await admin
    .from("wa_contact")
    .upsert({ wa_id: to }, { onConflict: "wa_id" })
    .select("id, wa_id")
    .single();

  if (contactError || !contact) {
    console.error("Contact upsert failed", { request_id: requestId, error: contactError?.message });
    return jsonError(request, 500, "DATABASE_ERROR", "Could not prepare message recipient", [], requestId);
  }

  const { data: message, error: insertError } = await admin
    .from("wa_messages")
    .insert({
      contact_id: contact.id,
      direction: "outbound",
      message_type: messageType,
      payload: messagePayload,
      delivery_status: "pending",
    })
    .select("id")
    .single();

  if (insertError || !message) {
    console.error("Message insert failed", { request_id: requestId, error: insertError?.message });
    return jsonError(request, 500, "DATABASE_ERROR", "Could not create outgoing message", [], requestId);
  }

  let metaResponse: Response;
  let metaResult: Record<string, unknown>;
  try {
    metaResponse = await fetch(
      `https://graph.facebook.com/${GRAPH_API_VERSION}/${phoneNumberId}/messages`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${accessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(toMetaPayload(to, messageType, messagePayload)),
        signal: AbortSignal.timeout(25_000),
      },
    );
    metaResult = await metaResponse.json() as Record<string, unknown>;
  } catch (error) {
    await admin.from("wa_messages").update({
      delivery_status: "failed",
      delivery_error: { message: error instanceof Error ? error.message : "Meta request failed" },
    }).eq("id", message.id);

    return jsonError(request, 502, "META_API_UNAVAILABLE", "Could not reach Meta WhatsApp Cloud API", [], requestId);
  }

  if (!metaResponse.ok) {
    await admin.from("wa_messages").update({
      delivery_status: "failed",
      delivery_error: metaResult,
    }).eq("id", message.id);

    return jsonError(request, 502, "META_API_ERROR", "Meta rejected the WhatsApp message", [
      { provider_response: metaResult },
    ], requestId);
  }

  const messages = Array.isArray(metaResult.messages) ? metaResult.messages : [];
  const firstMessage = messages[0] as Record<string, unknown> | undefined;
  const metaMessageId = typeof firstMessage?.id === "string" ? firstMessage.id : null;

  const { error: updateError } = await admin.from("wa_messages").update({
    meta_message_id: metaMessageId,
    delivery_status: "sent",
    sent_at: new Date().toISOString(),
    provider_response: metaResult,
  }).eq("id", message.id);

  if (updateError) {
    console.error("Message accepted by Meta but database update failed", {
      request_id: requestId,
      message_id: message.id,
      error: updateError.message,
    });
  }

  return jsonResponse({
    message_id: message.id,
    meta_message_id: metaMessageId,
    to,
    message_type: messageType,
    delivery_status: "sent",
  }, 201, requestId);
});
