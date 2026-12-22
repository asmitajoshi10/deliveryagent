// src/lib/tms.ts
import crypto from "crypto";

const TMS_BASE_URL =
  process.env.TMS_BASE_URL || "https://d2fx6o52qv8n2b.cloudfront.net";

// ==========================================
// 1. Simple Rate Limiter (max 28 req / min)
// ==========================================
// We stay slightly under 30/min to leave a safety buffer.
const MAX_REQUESTS_PER_MIN = 28;
const requestTimestamps: number[] = [];

async function waitForRateLimit(): Promise<void> {
  const now = Date.now();
  const oneMinuteAgo = now - 60_000;

  // Drop timestamps older than 60s
  while (requestTimestamps.length > 0 && requestTimestamps[0] < oneMinuteAgo) {
    requestTimestamps.shift();
  }

  if (requestTimestamps.length >= MAX_REQUESTS_PER_MIN) {
    const oldest = requestTimestamps[0];
    const waitMs = 60_000 - (now - oldest) + 150;
    await sleep(waitMs);
    return waitForRateLimit();
  }

  requestTimestamps.push(Date.now());
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ==========================================
// 2. Core Fetch Wrapper (Retries + Backoff)
// ==========================================
interface TmsRequestOptions extends RequestInit {
  idempotencyKey?: string;
  maxRetries?: number;
  apiKey?: string;
}

async function tmsFetch<T>(
  path: string,
  options: TmsRequestOptions = {}
): Promise<T> {
  const {
    idempotencyKey,
    maxRetries = 4,
    apiKey: overrideKey,
    headers = {},
    ...rest
  } = options;

  const token = overrideKey || process.env.TMS_API_KEY || "";
  if (!token) {
    throw new Error(
      "TMS_API_KEY is missing in environment variables (.env.local) and no per-request apiKey was provided."
    );
  }

  const url = `${TMS_BASE_URL}${path}`;

  const reqHeaders: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    ...(headers as Record<string, string>),
  };

  if (idempotencyKey) {
    reqHeaders["Idempotency-Key"] = idempotencyKey;
  }

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    await waitForRateLimit();

    try {
      const response = await fetch(url, {
        ...rest,
        headers: reqHeaders,
        cache: "no-store",
      });

      // Handle 429 Rate Limit
      if (response.status === 429 && attempt < maxRetries) {
        const retryAfter = response.headers.get("Retry-After");
        const delayMs = retryAfter
          ? parseInt(retryAfter, 10) * 1000 + 200
          : Math.min(2000 * 2 ** attempt, 15000);
        await sleep(delayMs);
        continue;
      }

      // Handle flaky 5xx errors
      if (response.status >= 500 && attempt < maxRetries) {
        const delayMs = Math.min(500 * 2 ** attempt, 8000);
        await sleep(delayMs);
        continue;
      }

      if (!response.ok) {
        const errorText = await response.text().catch(() => "");
        throw new Error(
          `TMS API error ${response.status} on ${path}: ${errorText}`
        );
      }

      return (await response.json()) as T;
    } catch (err) {
      if (attempt >= maxRetries) {
        throw err;
      }
      const delayMs = Math.min(500 * 2 ** attempt, 8000);
      await sleep(delayMs);
    }
  }

  throw new Error(`TMS API request failed after ${maxRetries} retries: ${path}`);
}

// Helper to build a deterministic idempotency key for writes
function makeIdempotencyKey(awb: string, action: string, uniquePayload: string): string {
  const hash = crypto
    .createHash("sha256")
    .update(`${awb}:${action}:${uniquePayload}`)
    .digest("hex")
    .slice(0, 16);
  return `${awb}-${action}-${hash}`;
}

// ==========================================
// 3. Business Rule Helper: Valid IST Dates
// ==========================================
export function isValidReattemptDate(dateStr: string): { valid: boolean; reason?: string } {
  const match = /^\d{4}-\d{2}-\d{2}$/.test(dateStr);
  if (!match) {
    return { valid: false, reason: "Date must be in YYYY-MM-DD format." };
  }

  // Convert current time to IST (UTC+5:30)
  const nowIst = new Date(
    new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" })
  );
  nowIst.setHours(0, 0, 0, 0);

  const [y, m, d] = dateStr.split("-").map(Number);
  const target = new Date(y, m - 1, d);
  target.setHours(0, 0, 0, 0);

  const diffDays = Math.round(
    (target.getTime() - nowIst.getTime()) / (1000 * 60 * 60 * 24)
  );

  if (diffDays < 0 || diffDays > 3) {
    return {
      valid: false,
      reason: "Re-attempt date must be between today and 3 days ahead (IST).",
    };
  }

  if (target.getDay() === 0) {
    return { valid: false, reason: "Re-attempts cannot be scheduled on Sundays." };
  }

  return { valid: true };
}

// ==========================================
// 4. Typed TMS Endpoints
// ==========================================
export type Slot = "morning" | "afternoon" | "evening";

export interface NdrEvent {
  ndr_id: string;
  awb: string;
  brand: string;
  reason_code: string;
  courier_remark: string;
  attempt_no: number;
  attempted_at: string;
  payment_mode: "COD" | "PREPAID" | string;
  cod_amount: number;
  customer: {
    name: string;
    phone: string;
    preferred_language: string | null;
  };
  address: {
    line1: string;
    city: string;
    pincode: string;
    landmark?: string;
  };
  items: { sku: string; name: string; qty: number }[];
}

export interface NdrListResponse {
  data: NdrEvent[];
  page: number;
  per_page: number;
  total: number;
  next_page: number | null;
}

/** Poll paginated NDR events */
export async function listNdrEvents(params: {
  status?: "open" | "closed";
  page?: number;
  perPage?: number;
  awb?: string;
  apiKey?: string;
} = {}) {
  const qs = new URLSearchParams();
  if (params.status) qs.set("status", params.status);
  if (params.page) qs.set("page", String(params.page));
  if (params.perPage) qs.set("per_page", String(params.perPage));
  if (params.awb) qs.set("awb", params.awb);
  return tmsFetch<NdrListResponse>(`/v1/ndr?${qs.toString()}`, {
    apiKey: params.apiKey,
  });
}

/** Get shipment details, status, and timeline */
export async function getShipment(awb: string, apiKey?: string) {
  return tmsFetch<Record<string, unknown>>(
    `/v1/shipments/${encodeURIComponent(awb)}`,
    { apiKey }
  );
}

/** Check pincode serviceability before updating an address */
export async function checkPincode(pincode: string, apiKey?: string) {
  return tmsFetch<Record<string, unknown>>(
    `/v1/pincodes/${encodeURIComponent(pincode)}`,
    { apiKey }
  );
}

/** Schedule a re-attempt (validates IST window & no Sundays + sends Idempotency-Key) */
export async function scheduleReattempt(
  awb: string,
  payload: { date: string; slot: Slot; note?: string },
  apiKey?: string
) {
  const check = isValidReattemptDate(payload.date);
  if (!check.valid) {
    throw new Error(check.reason);
  }
  const key = makeIdempotencyKey(awb, "reattempt", `${payload.date}:${payload.slot}`);
  return tmsFetch<Record<string, unknown>>(
    `/v1/shipments/${encodeURIComponent(awb)}/reattempt`,
    {
      method: "POST",
      idempotencyKey: key,
      apiKey,
      body: JSON.stringify(payload),
    }
  );
}

/** Update customer address (verifies pincode serviceability first) */
export async function updateAddress(
  awb: string,
  payload: { line1: string; landmark: string; city: string; pincode: string },
  apiKey?: string
) {
  const key = makeIdempotencyKey(
    awb,
    "address",
    `${payload.line1}:${payload.pincode}`
  );
  return tmsFetch<Record<string, unknown>>(
    `/v1/shipments/${encodeURIComponent(awb)}/address`,
    {
      method: "POST",
      idempotencyKey: key,
      apiKey,
      body: JSON.stringify(payload),
    }
  );
}

/** Switch payment mode from COD to prepaid */
export async function switchToPrepaid(awb: string, apiKey?: string) {
  const key = makeIdempotencyKey(awb, "payment-mode", "prepaid");
  return tmsFetch<Record<string, unknown>>(
    `/v1/shipments/${encodeURIComponent(awb)}/payment-mode`,
    {
      method: "POST",
      idempotencyKey: key,
      apiKey,
      body: JSON.stringify({ mode: "prepaid" }),
    }
  );
}

/** Mark shipment for Return-to-Origin (RTO) */
export async function markRto(awb: string, reason: string, apiKey?: string) {
  const key = makeIdempotencyKey(awb, "rto", reason);
  return tmsFetch<Record<string, unknown>>(
    `/v1/shipments/${encodeURIComponent(awb)}/rto`,
    {
      method: "POST",
      idempotencyKey: key,
      apiKey,
      body: JSON.stringify({ reason }),
    }
  );
}

/** Opt customer out immediately (STOP compliance) */
export async function optOutShipment(awb: string, apiKey?: string) {
  const key = makeIdempotencyKey(awb, "opt-out", "STOP");
  return tmsFetch<Record<string, unknown>>(
    `/v1/shipments/${encodeURIComponent(awb)}/opt-out`,
    {
      method: "POST",
      idempotencyKey: key,
      apiKey,
      body: JSON.stringify({}),
    }
  );
}

/** Create a fresh NDR event for testing */
export async function createSandboxNdr(
  payload: {
    reason_code: string;
    language: string;
    customer_name: string;
  },
  apiKey?: string
) {
  return tmsFetch<Record<string, unknown>>(`/v1/sandbox/ndr`, {
    method: "POST",
    apiKey,
    body: JSON.stringify(payload),
  });
}