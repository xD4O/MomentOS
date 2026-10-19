import { NextRequest, NextResponse } from "next/server";
import { chooseOption, screenText, validId, terminalEnabled } from "@/lib/terminal";
import { parseMenu } from "@/lib/terminalMenu";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Menus on screen — what is being asked, and answering it.
 *
 * GET reads the session: the last lines of the screen and any pick-one menu,
 * so the voice agent can say what an agent CLI is asking. POST answers that
 * menu by option rather than by keystrokes; see lib/terminalMenu.ts.
 */
async function guard(params: Promise<{ id: string }>) {
  if (!(await terminalEnabled()))
    return { res: NextResponse.json({ error: "terminal disabled" }, { status: 403 }) };
  const { id } = await params;
  if (!validId(id)) return { res: NextResponse.json({ error: "bad id" }, { status: 400 }) };
  return { id };
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const g = await guard(params);
  if (g.res) return g.res;
  const lines = await screenText(g.id);
  if (!lines) return NextResponse.json({ error: "gone" }, { status: 404 });
  const menu = parseMenu(lines);
  return NextResponse.json({
    screen: lines.filter((l) => l.trim()).slice(-24).join("\n"),
    menu: menu
      ? {
          question: menu.question,
          options: menu.options.map((o) => o.label),
          highlighted: menu.options[menu.selected]?.label,
        }
      : null,
  });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const g = await guard(params);
  if (g.res) return g.res;
  const body = await req.json().catch(() => ({}));
  const answer = typeof body.answer === "string" ? body.answer.slice(0, 200) : "";
  if (!answer.trim()) return NextResponse.json({ error: "no answer" }, { status: 400 });
  const r = await chooseOption(g.id, answer);
  if (!r) return NextResponse.json({ error: "gone" }, { status: 404 });
  return NextResponse.json(r);
}
