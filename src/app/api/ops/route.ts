// src/app/api/ops/route.ts
import { NextRequest, NextResponse } from "next/server";
import { listNdrEvents } from "@/lib/tms";
import {
  addTimelineEvent,
  createConversation,
  getConversation,
  listConversations,
  sendOneReminder,
} from "@/lib/store";
import { runAgentTurn } from "@/lib/agent";

export async function GET() {
  try {
    const conversations = listConversations();

    const metrics = {
      total: conversations.length,
      open: conversations.filter((c) => c.status === "open").length,
      resolved: conversations.filter((c) => c.status === "resolved").length,
      rto: conversations.filter((c) => c.status === "rto").length,
      opted_out: conversations.filter((c) => c.status === "opted_out").length,
      escalated: conversations.filter((c) => c.status === "escalated").length,
    };

    return NextResponse.json({ conversations, metrics });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const action = body?.action as string;

    // 1. Sync live NDR events from TMS sandbox into the store
    if (action === "sync") {
      const limit = Number(body?.limit ?? 15);
      const res = await listNdrEvents({ perPage: limit });
      const events = res.data ?? [];
      let created = 0;

      const existingAwbs = new Set(listConversations().map((c) => c.ndr.awb));
      for (const ndr of events) {
        if (!existingAwbs.has(ndr.awb)) {
          createConversation(ndr);
          existingAwbs.add(ndr.awb);
          created++;
        }
      }

      return NextResponse.json({
        ok: true,
        fetched: events.length,
        created,
        conversations: listConversations(),
      });
    }

    const conversationId = body?.conversationId as string;
    if (!conversationId) {
      return NextResponse.json(
        { error: "Missing conversationId" },
        { status: 400 }
      );
    }

    const conv = getConversation(conversationId);
    if (!conv) {
      return NextResponse.json(
        { error: `Conversation ${conversationId} not found` },
        { status: 404 }
      );
    }

    // 2. Send the single allowed reminder (enforces 1-reminder cap)
    if (action === "reminder") {
      const result = sendOneReminder(conversationId);
      if (!result.sent) {
        return NextResponse.json({ error: result.reason }, { status: 400 });
      }
      return NextResponse.json({ ok: true, conversation: conv });
    }

    // 3. Toggle human takeover mode
    if (action === "toggle_takeover") {
      const enabled = Boolean(body?.enabled);
      (conv as unknown as { humanTakeover?: boolean }).humanTakeover = enabled;
      addTimelineEvent(
        conv,
        enabled ? "ESCALATED" : "AGENT_REPLY",
        enabled ? "Human agent took over chat" : "AI agent resumed chat"
      );
      return NextResponse.json({ ok: true, conversation: conv });
    }

    // 4. Send a manual message as the human ops agent
    if (action === "human_reply") {
      const text = typeof body?.text === "string" ? body.text.trim() : "";
      if (!text) {
        return NextResponse.json({ error: "Empty message" }, { status: 400 });
      }
      (conv as unknown as { humanTakeover?: boolean }).humanTakeover = true;
      conv.messages.push({ role: "assistant", content: text });
      addTimelineEvent(conv, "AGENT_REPLY", "Human ops reply", text);
      return NextResponse.json({ ok: true, conversation: conv });
    }

    // 5. Simulate a customer message (for live testing inside Ops Console)
    if (action === "customer_reply") {
      const text = typeof body?.text === "string" ? body.text.trim() : "";
      if (!text) {
        return NextResponse.json({ error: "Empty message" }, { status: 400 });
      }
      conv.messages.push({ role: "user", content: text });
      addTimelineEvent(conv, "CUSTOMER_MESSAGE", "Customer replied", text);

      const isTakeover = Boolean(
        (conv as unknown as { humanTakeover?: boolean }).humanTakeover
      );
      if (isTakeover) {
        return NextResponse.json({
          ok: true,
          conversation: conv,
          note: "Human takeover active — AI paused.",
        });
      }

      const turn = await runAgentTurn(
        conv.ndr,
        conv.messages.slice(0, -1),
        text,
        conv.tmsApiKey
      );

      for (const a of turn.actions) {
        addTimelineEvent(
          conv,
          "TOOL_CALLED",
          `Tool executed: ${a.tool}`,
          JSON.stringify(a.args)
        );
      }

      conv.status = turn.status;
      if (turn.status === "resolved") {
        conv.resolvedAt = new Date().toISOString();
        addTimelineEvent(conv, "RESOLVED", "Shipment rescued / resolved");
      } else if (turn.status === "rto") {
        addTimelineEvent(conv, "RTO_CONFIRMED", "Marked for RTO");
      } else if (turn.status === "opted_out") {
        addTimelineEvent(conv, "OPTED_OUT", "Customer opted out (STOP)");
      } else if (turn.status === "escalated") {
        addTimelineEvent(conv, "ESCALATED", "Escalated to human support");
      }

      conv.messages.push({ role: "assistant", content: turn.reply });
      addTimelineEvent(conv, "AGENT_REPLY", "Agent replied", turn.reply);

      return NextResponse.json({ ok: true, conversation: conv });
    }

    return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}