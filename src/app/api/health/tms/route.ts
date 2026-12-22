import { NextResponse } from "next/server";
import { listNdrEvents } from "@/lib/tms";

export async function GET() {
  try {
    const data = await listNdrEvents({ status: "open", page: 1, perPage: 2 });
    return NextResponse.json({ ok: true, raw: data });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : String(error) },
      { status: 500 }
    );
  }
}