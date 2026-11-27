export type ApiError = {
  code: string;
  message: string;
  details: unknown[];
};

export function jsonResponse(
  data: unknown,
  status = 200,
  requestId: string = crypto.randomUUID(),
): Response {
  return Response.json(
    {
      data,
      meta: { request_id: requestId },
      error: null,
    },
    {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "x-request-id": requestId,
      },
    },
  );
}

export function errorResponse(
  status: number,
  code: string,
  message: string,
  details: unknown[] = [],
  requestId: string = crypto.randomUUID(),
): Response {
  return Response.json(
    {
      data: null,
      meta: { request_id: requestId },
      error: { code, message, details },
    },
    {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "x-request-id": requestId,
      },
    },
  );
}

export function getRequestId(request: Request): string {
  const supplied = request.headers.get("x-request-id");
  return supplied && /^[a-zA-Z0-9._:-]{1,128}$/.test(supplied)
    ? supplied
    : crypto.randomUUID();
}

export function jsonError(
  request: Request,
  status: number,
  code: string,
  message: string,
  details: unknown[] = [],
  requestId = getRequestId(request),
): Response {
  return errorResponse(status, code, message, details, requestId);
}

export function readBearerToken(request: Request): string | null {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match?.[1] ?? null;
}

export function constantTimeEqual(left: string, right: string): boolean {
  const encoder = new TextEncoder();
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  let difference = a.length ^ b.length;
  const length = Math.max(a.length, b.length);

  for (let index = 0; index < length; index += 1) {
    difference |= (a[index] ?? 0) ^ (b[index] ?? 0);
  }

  return difference === 0;
}

export function getSupabaseSecretKey(): string {
  const secretMap = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (secretMap) {
    try {
      const parsed = JSON.parse(secretMap) as Record<string, string>;
      if (parsed.default) return parsed.default;
    } catch {
      // Fall back to the legacy variable below.
    }
  }

  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) return legacy;

  throw new Error("Supabase secret key is not configured");
}
