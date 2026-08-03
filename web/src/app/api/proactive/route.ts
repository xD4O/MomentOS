import { NextRequest, NextResponse } from "next/server";
import { db, USER_ID } from "@/lib/db";
import {
  bestCandidate,
  governorBlock,
  logNudge,
  nudgeConfig,
} from "@/lib/nudges";

export const runtime = "nodejs";

/**
 * Peek: what would be raised, and if nothing, why. Side-effect free, so the
 * settings panel can show the current state without consuming a nudge.
 */
export async function GET() {
  const cfg = await nudgeConfig();
  const blocked = await governorBlock(cfg, new Date().getHours());
  const candidate = blocked ? null : await bestCandidate(cfg);
  return NextResponse.json({ config: cfg, blocked, candidate });
}

/**
 * Claim: return a nudge and log it in the same breath.
 *
 * Logging is what the rate limit and de-duplication both read, so a nudge that
 * were handed out without being recorded could be raised again immediately.
 */
export async function POST() {
  const cfg = await nudgeConfig();
  const blocked = await governorBlock(cfg, new Date().getHours());
  if (blocked) return NextResponse.json({ nudge: null, blocked });

  const candidate = await bestCandidate(cfg);
  if (!candidate)
    return NextResponse.json({ nudge: null, blocked: "nothing worth raising" });

  const id = await logNudge(candidate);
  return NextResponse.json({ nudge: { ...candidate, id } });
}

/** Record how a nudge landed, so a dismissal can inform later ones. */
export async function PATCH(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const id = String(body.id ?? "");
  const outcome = String(body.outcome ?? "");
  if (!["delivered", "dismissed", "acted"].includes(outcome))
    return NextResponse.json({ error: "bad outcome" }, { status: 400 });
  await db.query(
    `UPDATE nudge_log SET outcome = $1 WHERE id = $2 AND user_id = $3`,
    [outcome, id, USER_ID]
  );
  return NextResponse.json({ ok: true });
}
