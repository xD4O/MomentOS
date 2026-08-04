import { NextRequest, NextResponse } from "next/server";
import { capture, validId, terminalEnabled } from "@/lib/terminal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * One frame from somewhere above the live screen.
 *
 * Separate from the stream because scrolling is client state: the live stream
 * keeps pushing the bottom of the session, and while someone is reading
 * history they want the view to hold still. The stream is closed while
 * scrolled and this is fetched per position instead.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!(await terminalEnabled()))
    return NextResponse.json({ error: "terminal disabled" }, { status: 403 });
  const { id } = await params;
  if (!validId(id)) return NextResponse.json({ error: "bad id" }, { status: 400 });

  const offset = Number(req.nextUrl.searchParams.get("offset") ?? 0);
  const screen = await capture(id, Number.isFinite(offset) ? offset : 0);
  if (!screen) return NextResponse.json({ error: "gone" }, { status: 404 });
  return NextResponse.json(screen);
}
