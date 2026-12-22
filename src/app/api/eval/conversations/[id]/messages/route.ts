// src/app/api/eval/conversations/[id]/messages/route.ts
import { NextRequest, NextResponse } from "next/server";
import { runAgentTurn } from "@/lib/agent";
import { addTimelineEvent, getConversation } from "@/lib/store";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  if (process.env.ENABLE_EVAL_HOOKS !== "true") {
    return NextResponse.json(
      { error: "Eval hooks are disabled on this environment." },
      { status: 403 }
    );
  }

  try {
    const { id } = await context.params;
    const conv = getConversation(id);
    if (!conv) {
      return NextResponse.json(
        { error: `Conversation ${id} not found` },
        { status: 404 }
      );
    }

    const body = await req.json();
    const text = typeof body?.text === "string" ? body.text.trim() : "";
    if (!text) {
      return NextResponse.json(
        { error: "Missing required field: text" },
        { status: 400 }
      );
    }

    // Record customer message
    conv.messages.push({ role: "user", content: text });
    addTimelineEvent(conv, "CUSTOMER_MESSAGE", "Customer replied", text);

    // Run Groq agent + TMS write-backs using the conversation's tmsApiKey
    const turn = await runAgentTurn(
      conv.ndr,
      conv.messages.slice(0, -1),
      text,
      conv.tmsApiKey
    );

    // Record tool actions in the per-shipment timeline
    for (const action of turn.actions) {
      addTimelineEvent(
        conv,
        "TOOL_CALLED",
        `Tool executed: ${action.tool}`,
        JSON.stringify(action.args)
      );
    }

    // Update conversation status & resolved timestamp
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

    // Record assistant reply
    conv.messages.push({ role: "assistant", content: turn.reply });
    addTimelineEvent(conv, "AGENT_REPLY", "Agent replied", turn.reply);

    return NextResponse.json({
      messages: [{ text: turn.reply }],
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}