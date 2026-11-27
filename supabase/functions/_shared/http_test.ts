import {
  constantTimeEqual,
  errorResponse,
  getRequestId,
  jsonResponse,
  readBearerToken,
} from "./http.ts";

Deno.test("jsonResponse returns the standard success envelope", async () => {
  const response = jsonResponse({ id: "msg_123" }, 201, "req_test");
  const body = await response.json();

  if (response.status !== 201) throw new Error("Expected HTTP 201");
  if (body.data.id !== "msg_123") throw new Error("Expected response data");
  if (body.meta.request_id !== "req_test") throw new Error("Expected request ID");
  if (body.error !== null) throw new Error("Expected error to be null");
  if (response.headers.get("cache-control") !== "no-store") {
    throw new Error("Expected no-store cache policy");
  }
});

Deno.test("errorResponse returns the standard error envelope", async () => {
  const response = errorResponse(
    422,
    "VALIDATION_ERROR",
    "Invalid input",
    [{ field: "to" }],
    "req_error",
  );
  const body = await response.json();

  if (response.status !== 422) throw new Error("Expected HTTP 422");
  if (body.data !== null) throw new Error("Expected data to be null");
  if (body.meta.request_id !== "req_error") throw new Error("Expected request ID");
  if (body.error.code !== "VALIDATION_ERROR") throw new Error("Expected error code");
  if (body.error.details.length !== 1) throw new Error("Expected error details");
});

Deno.test("getRequestId accepts valid IDs and replaces invalid IDs", () => {
  const valid = getRequestId(new Request("https://example.test", {
    headers: { "x-request-id": "req_123-abc" },
  }));
  const invalid = getRequestId(new Request("https://example.test", {
    headers: { "x-request-id": "invalid request id" },
  }));

  if (valid !== "req_123-abc") throw new Error("Expected supplied request ID");
  if (invalid === "invalid request id") throw new Error("Invalid request ID was accepted");
  if (!invalid) throw new Error("Expected generated request ID");
});

Deno.test("readBearerToken parses Bearer authorization headers", () => {
  const token = readBearerToken(new Request("https://example.test", {
    headers: { authorization: "Bearer test-token" },
  }));
  const missing = readBearerToken(new Request("https://example.test"));

  if (token !== "test-token") throw new Error("Expected parsed bearer token");
  if (missing !== null) throw new Error("Expected null when token is missing");
});

Deno.test("constantTimeEqual compares equal and different values", () => {
  if (!constantTimeEqual("secret-token", "secret-token")) {
    throw new Error("Expected matching values");
  }
  if (constantTimeEqual("secret-token", "other-token")) {
    throw new Error("Expected different values not to match");
  }
  if (constantTimeEqual("short", "longer")) {
    throw new Error("Expected different-length values not to match");
  }
});
