// src/app/api/agent/test/route.ts
import { NextResponse } from "next/server";
import { listNdrEvents } from "@/lib/tms";
import { ChatMessage, runAgentTurn } from "@/lib/agent";

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      message?: string;
      history?: ChatMessage[];
      awb?: string;
    };

    const userMessage = body.message?.trim();
    if (!userMessage) {
      return NextResponse.json(
        { ok: false, error: "Please provide a 'message' field." },
        { status: 400 }
      );
    }

    // Grab the requested NDR event (or the first open one from your sandbox)
    const list = await listNdrEvents({
      status: "open",
      page: 1,
      perPage: 1,
      awb: body.awb,
    });
    const ndr = list.data?.[0];

    if (!ndr) {
      return NextResponse.json(
        { ok: false, error: "No open NDR event found." },
        { status: 404 }
      );
    }

    const result = await runAgentTurn(
      ndr,
      body.history || [],
      userMessage
    );

    return NextResponse.json({
      ok: true,
      awb: ndr.awb,
      reason_code: ndr.reason_code,
      payment_mode: ndr.payment_mode,
      ...result,
    });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : String(error) },
      { status: 500 }
    );
  }
}