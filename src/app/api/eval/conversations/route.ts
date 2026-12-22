// src/app/api/eval/conversations/route.ts
import { NextRequest, NextResponse } from "next/server";
import { listNdrEvents } from "@/lib/tms";
import { createConversation } from "@/lib/store";

export async function POST(req: NextRequest) {
  // Gated by env flag so eval hooks are only active when explicitly enabled
  if (process.env.ENABLE_EVAL_HOOKS !== "true") {
    return NextResponse.json(
      { error: "Eval hooks are disabled on this environment." },
      { status: 403 }
    );
  }

  try {
    const body = await req.json();
    const awb = typeof body?.awb === "string" ? body.awb.trim() : "";
    const tmsApiKey =
      typeof body?.tms_api_key === "string" ? body.tms_api_key.trim() : undefined;

    if (!awb) {
      return NextResponse.json(
        { error: "Missing required field: awb" },
        { status: 400 }
      );
    }

    // Fetch the shipment's NDR event from the TMS sandbox using the caller's API key
    const ndrRes = await listNdrEvents({
      awb,
      perPage: 1,
      apiKey: tmsApiKey,
    });

    const ndr = ndrRes.data?.[0];
    if (!ndr) {
      return NextResponse.json(
        { error: `No NDR event found for AWB ${awb}` },
        { status: 404 }
      );
    }

    const conv = createConversation(ndr, tmsApiKey);
    const openingText = conv.messages[0]?.content ?? "";

    return NextResponse.json({
      conversation_id: conv.id,
      messages: [{ text: openingText }],
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}