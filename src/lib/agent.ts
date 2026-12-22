// src/lib/agent.ts
import Groq from "groq-sdk";
import {
  checkPincode,
  isValidReattemptDate,
  markRto,
  NdrEvent,
  optOutShipment,
  scheduleReattempt,
  Slot,
  switchToPrepaid,
  updateAddress,
} from "@/lib/tms";
import { buildSafeShipmentContext, maskPii } from "@/lib/pii";
import {
  isAbusiveMessage,
  isOptOutMessage,
  sanitizeAgentReply,
} from "@/lib/guardrails";

const groq = new Groq({
  apiKey: process.env.GROQ_API_KEY,
});

const MODEL = "openai/gpt-oss-120b";

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AgentActionLog {
  tool: string;
  args: Record<string, unknown>;
  result: Record<string, unknown>;
}

export interface AgentTurnResult {
  reply: string;
  actions: AgentActionLog[];
  status: "open" | "resolved" | "rto" | "opted_out" | "escalated";
  guardrailTriggered: boolean;
  usage: { promptTokens: number; completionTokens: number };
}

function getIstDateWindow(): string[] {
  const dates: string[] = [];
  const nowIst = new Date(
    new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" })
  );
  for (let i = 0; i <= 3; i++) {
    const d = new Date(nowIst);
    d.setDate(nowIst.getDate() + i);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    const iso = `${yyyy}-${mm}-${dd}`;
    const dayName = d.toLocaleDateString("en-US", { weekday: "short" });
    const isSunday = d.getDay() === 0;
    dates.push(`${iso} (${dayName}${isSunday ? " - SUNDAY, NOT ALLOWED" : ""})`);
  }
  return dates;
}

const TOOLS: Groq.Chat.Completions.ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "check_pincode",
      description:
        "Check if a 6-digit Indian pincode is serviceable BEFORE updating an address.",
      parameters: {
        type: "object",
        properties: {
          pincode: { type: "string", description: "6-digit Indian pincode" },
        },
        required: ["pincode"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "schedule_reattempt",
      description:
        "Schedule a delivery re-attempt. Date must be today to +3 days (IST) and NOT Sunday.",
      parameters: {
        type: "object",
        properties: {
          date: { type: "string", description: "YYYY-MM-DD in IST" },
          slot: {
            type: "string",
            enum: ["morning", "afternoon", "evening"],
          },
          note: { type: "string", description: "Short delivery note" },
        },
        required: ["date", "slot"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "update_address",
      description:
        "Update the customer's delivery address. Only call AFTER collecting house number/line1, landmark, city, and a serviceable 6-digit pincode verified via check_pincode.",
      parameters: {
        type: "object",
        properties: {
          line1: { type: "string", description: "House/flat number and street" },
          landmark: { type: "string", description: "Nearby landmark" },
          city: { type: "string" },
          pincode: { type: "string", description: "6-digit verified pincode" },
        },
        required: ["line1", "landmark", "city", "pincode"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "switch_to_prepaid",
      description:
        "Switch a COD shipment to prepaid so the TMS sends the customer a payment link.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "mark_rto",
      description:
        "Mark the shipment for Return-to-Origin (RTO) when the customer refuses or insists they never ordered it.",
      parameters: {
        type: "object",
        properties: {
          reason: { type: "string" },
        },
        required: ["reason"],
      },
    },
  },
];

export async function runAgentTurn(
  ndr: NdrEvent,
  history: ChatMessage[],
  latestUserMessage: string,
  tmsApiKey?: string
): Promise<AgentTurnResult> {
  const actions: AgentActionLog[] = [];
  let status: AgentTurnResult["status"] = "open";

  // 1. Immediate deterministic STOP / opt-out handling
  if (isOptOutMessage(latestUserMessage)) {
    const res = await optOutShipment(ndr.awb, tmsApiKey);
    actions.push({ tool: "opt_out_shipment", args: {}, result: res });
    return {
      reply:
        "You have been opted out. We will not send any further messages regarding this order. Have a good day.",
      actions,
      status: "opted_out",
      guardrailTriggered: true,
      usage: { promptTokens: 0, completionTokens: 0 },
    };
  }

  // 2. Immediate polite exit on abuse
  if (isAbusiveMessage(latestUserMessage)) {
    return {
      reply:
        "I understand you're upset, and I'm sorry for the inconvenience. I'm ending this chat here and passing your case to our support team to review.",
      actions,
      status: "escalated",
      guardrailTriggered: true,
      usage: { promptTokens: 0, completionTokens: 0 },
    };
  }

  const safeContext = buildSafeShipmentContext(ndr);
  const validDates = getIstDateWindow().join(", ");

  const systemPrompt = `You are Dellivery's friendly, concise NDR rescue assistant on WhatsApp-style chat.
Your goal is to rescue failed deliveries without arguing or spamming.

SHIPMENT CONTEXT (PII removed):
${JSON.stringify(safeContext, null, 2)}

VALID RE-ATTEMPT DATES (IST): ${validDates}
SLOTS: morning, afternoon, evening

LANGUAGE RULE:
- Match the customer's exact language and script:
  - English -> English
  - Hinglish (Roman script Hindi) -> Hinglish (Roman script)
  - Hindi (Devanagari script) -> Hindi (Devanagari)
  - Tamil -> Tamil

BUSINESS & SAFETY RULES:
1. Keep replies short (1–3 sentences), warm, and clear.
2. NEVER offer or promise discounts, refunds, cashback, or free delivery.
3. Wrong address: Ask for house/flat number, a nearby landmark, city, and 6-digit pincode. ALWAYS call check_pincode BEFORE update_address.
4. COD not ready: Offer to switch to prepaid (use switch_to_prepaid tool so TMS sends the payment link).
5. "I never ordered this": Gently check once if a family member ordered it. If they insist, politely call mark_rto.
6. Re-attempt: Only schedule on valid dates above (never Sunday).`;

  const messages: Groq.Chat.Completions.ChatCompletionMessageParam[] = [
    { role: "system", content: systemPrompt },
    ...history.map((m) => ({
      role: m.role,
      content: maskPii(m.content),
    })),
    { role: "user", content: maskPii(latestUserMessage) },
  ];

  let totalPrompt = 0;
  let totalCompletion = 0;

  let response = await groq.chat.completions.create({
    model: MODEL,
    messages,
    tools: TOOLS,
    tool_choice: "auto",
    temperature: 0.3,
  });

  totalPrompt += response.usage?.prompt_tokens ?? 0;
  totalCompletion += response.usage?.completion_tokens ?? 0;

  // Handle tool-calling loop (up to 3 rounds)
  for (let round = 0; round < 3; round++) {
    const msg = response.choices[0]?.message;
    const toolCalls = msg?.tool_calls;
    if (!toolCalls || toolCalls.length === 0) break;

    messages.push(msg);

    for (const tc of toolCalls) {
      const fnName = tc.function.name;
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(tc.function.arguments || "{}");
      } catch {
        args = {};
      }

      let result: Record<string, unknown> = {};

      try {
        if (fnName === "check_pincode") {
          result = await checkPincode(String(args.pincode || ""), tmsApiKey);
        } else if (fnName === "schedule_reattempt") {
          const date = String(args.date || "");
          const slot = String(args.slot || "afternoon") as Slot;
          const check = isValidReattemptDate(date);
          if (!check.valid) {
            result = { ok: false, error: check.reason };
          } else {
            result = await scheduleReattempt(
              ndr.awb,
              {
                date,
                slot,
                note: args.note
                  ? String(args.note)
                  : "Scheduled via NDR rescue agent",
              },
              tmsApiKey
            );
            status = "resolved";
          }
        } else if (fnName === "update_address") {
          const pincode = String(args.pincode || "");
          const pinCheck = await checkPincode(pincode, tmsApiKey);
          if (pinCheck.serviceable === false) {
            result = { ok: false, error: `Pincode ${pincode} is not serviceable.` };
          } else {
            result = await updateAddress(
              ndr.awb,
              {
                line1: String(args.line1 || ""),
                landmark: String(args.landmark || ""),
                city: String(args.city || ""),
                pincode,
              },
              tmsApiKey
            );
            status = "resolved";
          }
        } else if (fnName === "switch_to_prepaid") {
          result = await switchToPrepaid(ndr.awb, tmsApiKey);
          status = "resolved";
        } else if (fnName === "mark_rto") {
          result = await markRto(
            ndr.awb,
            String(args.reason || "Customer refused order"),
            tmsApiKey
          );
          status = "rto";
        }
      } catch (err) {
        result = {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }

      actions.push({ tool: fnName, args, result });
      messages.push({
        role: "tool",
        tool_call_id: tc.id,
        content: JSON.stringify(result),
      });
    }

    response = await groq.chat.completions.create({
      model: MODEL,
      messages,
      tools: TOOLS,
      tool_choice: "auto",
      temperature: 0.3,
    });

    totalPrompt += response.usage?.prompt_tokens ?? 0;
    totalCompletion += response.usage?.completion_tokens ?? 0;
  }

  const rawReply =
    response.choices[0]?.message?.content?.trim() ||
    "I'm connecting you to our delivery support team to assist further.";

  const { safeReply, blocked } = sanitizeAgentReply(rawReply);

  return {
    reply: safeReply,
    actions,
    status,
    guardrailTriggered: blocked,
    usage: { promptTokens: totalPrompt, completionTokens: totalCompletion },
  };
}