// src/lib/store.ts
import { NdrEvent } from "@/lib/tms";
import { ChatMessage } from "@/lib/agent";

export type TimelineEventType =
  | "NDR_RECEIVED"
  | "CONVERSATION_STARTED"
  | "CUSTOMER_MESSAGE"
  | "AGENT_REPLY"
  | "REMINDER_SENT"
  | "TOOL_CALLED"
  | "HUMAN_TAKEOVER"
  | "HUMAN_REPLY"
  | "OPTED_OUT"
  | "ESCALATED"
  | "RESOLVED"
  | "RTO_CONFIRMED";

export interface TimelineEvent {
  id: string;
  type: TimelineEventType;
  label: string;
  detail?: string;
  timestamp: string;
}

export interface ConversationRecord {
  id: string;
  awb: string;
  tmsApiKey?: string;
  ndr: NdrEvent;
  messages: ChatMessage[];
  timeline: TimelineEvent[];
  status: "open" | "resolved" | "rto" | "opted_out" | "escalated";
  humanTakeover: boolean;
  reminderSent: boolean;
  createdAt: string;
  updatedAt: string;
  resolvedAt?: string;
}

// Persist across Next.js hot reloads in dev
const globalStore = globalThis as unknown as {
  __ndrConversations?: Map<string, ConversationRecord>;
};

const conversations =
  globalStore.__ndrConversations ??
  (globalStore.__ndrConversations = new Map<string, ConversationRecord>());

function makeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function addTimelineEvent(
  conv: ConversationRecord,
  type: TimelineEventType,
  label: string,
  detail?: string
): void {
  conv.timeline.push({
    id: makeId("evt"),
    type,
    label,
    detail,
    timestamp: new Date().toISOString(),
  });
  conv.updatedAt = new Date().toISOString();
}

/**
 * Generates a proactive opening message tailored to the exact NDR reason_code.
 */
export function buildOpeningMessage(ndr: NdrEvent): string {
  const firstName = ndr.customer.name.split(" ")[0] || "Customer";
  const orderRef = `${ndr.brand} order (${ndr.awb})`;

  switch (ndr.reason_code) {
    case "CUSTOMER_NOT_REACHABLE":
      return `Hi ${firstName}, we tried delivering your ${orderRef} today but couldn't reach you. When would you like us to re-attempt delivery (today to next 3 days, excluding Sunday — morning, afternoon, or evening)?`;
    case "WRONG_ADDRESS":
    case "ADDRESS_NOT_FOUND":
    case "INCOMPLETE_ADDRESS":
      return `Hi ${firstName}, our rider couldn't locate the address for your ${orderRef}. Could you share your house/flat number, a nearby landmark, city, and 6-digit pincode so we can deliver it correctly?`;
    case "COD_NOT_READY":
    case "PAYMENT_PENDING":
      return `Hi ${firstName}, we attempted your ${orderRef} (COD ₹${ndr.cod_amount}), but payment wasn't ready. Would you like to switch to prepaid via a secure payment link, or pick a new delivery slot?`;
    case "CUSTOMER_REFUSED":
      return `Hi ${firstName}, it looks like delivery for your ${orderRef} was refused. Just checking — would you still like this order delivered (we can reschedule), or should we cancel and return it to the sender?`;
    default:
      return `Hi ${firstName}, we couldn't complete delivery for your ${orderRef} today. Reply here to reschedule a slot, update your address, or let us know how you'd like to proceed. (Reply STOP to opt out.)`;
  }
}

export function createConversation(
  ndr: NdrEvent,
  tmsApiKey?: string
): ConversationRecord {
  const id = makeId("conv");
  const now = new Date().toISOString();
  const opening = buildOpeningMessage(ndr);

  const conv: ConversationRecord = {
    id,
    awb: ndr.awb,
    tmsApiKey,
    ndr,
    messages: [{ role: "assistant", content: opening }],
    timeline: [
      {
        id: makeId("evt"),
        type: "NDR_RECEIVED",
        label: `NDR received (${ndr.reason_code})`,
        detail: `Attempt #${ndr.attempt_no} · ${ndr.payment_mode} ₹${ndr.cod_amount}`,
        timestamp: ndr.attempted_at || now,
      },
      {
        id: makeId("evt"),
        type: "CONVERSATION_STARTED",
        label: "Proactive rescue message sent",
        detail: opening,
        timestamp: now,
      },
    ],
    status: "open",
    humanTakeover: false,
    reminderSent: false,
    createdAt: now,
    updatedAt: now,
  };

  conversations.set(id, conv);
  return conv;
}

export function getConversation(id: string): ConversationRecord | undefined {
  return conversations.get(id);
}

export function getConversationByAwb(
  awb: string
): ConversationRecord | undefined {
  for (const conv of conversations.values()) {
    if (conv.awb === awb) return conv;
  }
  return undefined;
}

export function listConversations(): ConversationRecord[] {
  return Array.from(conversations.values()).sort(
    (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
  );
}

/**
 * Sends at most ONE reminder if the customer hasn't replied yet.
 */
export function sendOneReminder(id: string): {
  sent: boolean;
  message?: string;
  reason?: string;
} {
  const conv = conversations.get(id);
  if (!conv) return { sent: false, reason: "Conversation not found." };
  if (conv.status !== "open") {
    return { sent: false, reason: `Conversation is already ${conv.status}.` };
  }
  if (conv.reminderSent) {
    return { sent: false, reason: "One reminder has already been sent." };
  }

  const firstName = conv.ndr.customer.name.split(" ")[0] || "Customer";
  const reminder = `Quick reminder, ${firstName}: we're holding your ${conv.ndr.brand} order (${conv.awb}). Reply with a preferred slot or updated address so we can re-attempt delivery. (Reply STOP to opt out.)`;

  conv.reminderSent = true;
  conv.messages.push({ role: "assistant", content: reminder });
  addTimelineEvent(conv, "REMINDER_SENT", "Follow-up reminder sent (1/1)", reminder);

  return { sent: true, message: reminder };
}

export function getOpsMetrics() {
  const all = Array.from(conversations.values());
  const contacted = all.length;
  const resolved = all.filter((c) => c.status === "resolved").length;
  const rto = all.filter((c) => c.status === "rto").length;
  const optedOut = all.filter((c) => c.status === "opted_out").length;
  const rescuedPct =
    contacted > 0 ? Math.round((resolved / contacted) * 100) : 0;

  const resolveTimes = all
    .filter((c) => c.resolvedAt)
    .map((c) => Date.parse(c.resolvedAt!) - Date.parse(c.createdAt));
  const avgResolveSeconds =
    resolveTimes.length > 0
      ? Math.round(
          resolveTimes.reduce((a, b) => a + b, 0) / resolveTimes.length / 1000
        )
      : 0;

  return {
    contacted,
    resolved,
    rto,
    optedOut,
    rescuedPct,
    avgResolveSeconds,
  };
}