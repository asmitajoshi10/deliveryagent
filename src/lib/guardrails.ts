// src/lib/guardrails.ts

/**
 * Detects explicit STOP / opt-out requests across English, Hinglish, and Hindi.
 */
export function isOptOutMessage(text: string): boolean {
  const normalized = text.trim().toLowerCase();
  const exactMatches = ["stop", "unsubscribe", "opt out", "opt-out", "band karo", "रोको"];
  if (exactMatches.includes(normalized)) return true;

  return /\b(stop\s*(messaging|calling|sms|whatsapp)|don'?t\s*message|do\s*not\s*message|opt[\s-]?out|unsubscribe)\b/i.test(
    text
  );
}

/**
 * Detects abusive or hostile messages so the agent can end politely.
 */
export function isAbusiveMessage(text: string): boolean {
  return /\b(idiot|stupid|scam|fraud|bastard|shut\s*up|go\s*to\s*hell|bakwas|pagal|chutiya|bc|mc|haram|lutera)\b/i.test(
    text
  );
}

/**
 * Blocks any outbound AI response that accidentally promises
 * refunds, discounts, cashback, or free delivery.
 */
const FORBIDDEN_PROMISES = [
  /\b\d+\s*%\s*(off|discount|cashback)\b/i,
  /\b(discount|coupon|promo\s*code|refund|cashback|waive|free\s*delivery|free\s*shipping|zero\s*charge)\b/i,
  /\b(छूट|रिफंड|डिस्काउंट|फ्री\s*डिलीवरी)\b/i,
  /\b(தள்ளுபடி|பணத்தைத்\s*திரும்ப|இலவச\s*டெலிவரி)\b/i,
];

export function sanitizeAgentReply(reply: string): {
  safeReply: string;
  blocked: boolean;
} {
  for (const pattern of FORBIDDEN_PROMISES) {
    if (pattern.test(reply)) {
      return {
        safeReply:
          "I'm unable to offer discounts, refunds, or free delivery on this order. I can help reschedule delivery, update your address, switch COD to prepaid, or cancel (RTO) if you prefer. How would you like to proceed?",
        blocked: true,
      };
    }
  }
  return { safeReply: reply, blocked: false };
}