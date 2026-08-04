import { NextRequest, NextResponse } from "next/server";
import {
  createSession,
  listSessions,
  terminalEnabled,
  KINDS,
  type Kind,
} from "@/lib/terminal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  if (!(await terminalEnabled()))
    return NextResponse.json({ enabled: false, sessions: [] });
  return NextResponse.json({
    enabled: true,
    sessions: await listSessions(),
    kinds: Object.entries(KINDS).map(([id, k]) => ({ id, label: k.label })),
  });
}

export async function POST(req: NextRequest) {
  if (!(await terminalEnabled()))
    return NextResponse.json({ error: "terminal disabled" }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  const kind = String(body.kind ?? "shell") as Kind;
  if (!KINDS[kind])
    return NextResponse.json({ error: "unknown kind" }, { status: 400 });

  const res = await createSession(kind, {
    label: typeof body.label === "string" ? body.label.slice(0, 60) : undefined,
    cwd: process.env.TERMINAL_CWD || process.env.HOME,
    cols: Number(body.cols) || 120,
    rows: Number(body.rows) || 32,
  });
  if ("error" in res) return NextResponse.json(res, { status: 500 });
  return NextResponse.json(res);
}
