import { NextRequest, NextResponse } from "next/server";
import { killSession, renameSession, resize, validId, terminalEnabled } from "@/lib/terminal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!(await terminalEnabled()))
    return NextResponse.json({ error: "terminal disabled" }, { status: 403 });
  const { id } = await params;
  if (!validId(id)) return NextResponse.json({ error: "bad id" }, { status: 400 });
  return NextResponse.json({ closed: await killSession(id) });
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!(await terminalEnabled()))
    return NextResponse.json({ error: "terminal disabled" }, { status: 403 });
  const { id } = await params;
  if (!validId(id)) return NextResponse.json({ error: "bad id" }, { status: 400 });

  const body = await req.json().catch(() => ({}));
  const done: string[] = [];
  if (typeof body.label === "string" && body.label.trim()) {
    await renameSession(id, body.label.trim());
    done.push("renamed");
  }
  // The browser owns the geometry: tmux should match the window it is being
  // watched in, or the wrapping is wrong for whoever is reading it.
  if (Number(body.cols) && Number(body.rows)) {
    await resize(id, Number(body.cols), Number(body.rows));
    done.push("resized");
  }
  return NextResponse.json({ ok: true, done });
}
