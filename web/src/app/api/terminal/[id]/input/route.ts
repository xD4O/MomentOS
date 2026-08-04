import { NextRequest, NextResponse } from "next/server";
import { sendBytes, validId, terminalEnabled } from "@/lib/terminal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Keystrokes.
 *
 * One POST per burst rather than per character — the client coalesces on a
 * frame boundary, so fast typing is a handful of requests rather than one per
 * letter, and a paste is a single request.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!(await terminalEnabled()))
    return NextResponse.json({ error: "terminal disabled" }, { status: 403 });
  const { id } = await params;
  if (!validId(id)) return NextResponse.json({ error: "bad id" }, { status: 400 });

  const body = await req.json().catch(() => ({}));
  const data = typeof body.data === "string" ? body.data : "";
  if (!data) return NextResponse.json({ error: "nothing to send" }, { status: 400 });
  return NextResponse.json({ sent: await sendBytes(id, data) });
}
