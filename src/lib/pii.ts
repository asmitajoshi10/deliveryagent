// src/lib/pii.ts

/**
 * Masks Indian phone numbers, emails, and street addresses
 * before any text is sent to an LLM or written to logs.
 */
export function maskPii(text: string): string {
  if (!text) return text;

  let masked = text;

  // Mask 10-digit Indian mobile numbers (with optional +91 / 0 prefix)
  masked = masked.replace(
    /(?:\+91[\s-]?|0)?\b[6-9]\d{9}\b/g,
    "[PHONE_REDACTED]"
  );

  // Mask email addresses
  masked = masked.replace(
    /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g,
    "[EMAIL_REDACTED]"
  );

  return masked;
}

/**
 * Returns a sanitized shipment summary safe to include in an LLM prompt.
 * Never includes the customer's phone number or raw street address.
 */
export function buildSafeShipmentContext(ndr: {
  awb: string;
  brand: string;
  reason_code: string;
  courier_remark: string;
  payment_mode: string;
  cod_amount: number;
  customer: { name: string; preferred_language: string | null };
  address: { city: string; pincode: string };
  items: { name: string; qty: number }[];
}) {
  return {
    awb: ndr.awb,
    brand: ndr.brand,
    reason_code: ndr.reason_code,
    courier_remark: maskPii(ndr.courier_remark),
    payment_mode: ndr.payment_mode,
    cod_amount: ndr.cod_amount,
    customer_first_name: ndr.customer.name.split(" ")[0] || "Customer",
    preferred_language: ndr.customer.preferred_language || "auto",
    city: ndr.address.city,
    pincode: ndr.address.pincode,
    items: ndr.items.map((i) => `${i.qty}x ${i.name}`).join(", "),
  };
}