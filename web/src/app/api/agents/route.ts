import { NextRequest, NextResponse } from "next/server";
import { AGENTS, agentById, tiers, setTier, type Tier } from "@/lib/agents";
import { db, USER_ID } from "@/lib/db";

export const runtime = "nodejs";

/** The registry, each agent's tier, and recent dispatch history. */
export async function GET() {
  const t = await tiers();
  const { rows } = await db.query(
    `SELECT id, agent, prompt, status, result, error, cost_usd,
            duration_ms, created_at, finished_at
       FROM agent_tasks
      WHERE user_id = $1
      ORDER BY created_at DESC
      LIMIT 40`,
    [USER_ID]
  );
  return NextResponse.json({
    agents: AGENTS.map((a) => ({
      id: a.id,
      label: a.label,
      hint: a.hint,
      kind: a.kind,
      tier: t[a.id],
    })),
    tasks: rows,
  });
}

export async function PATCH(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const id = String(body.agent ?? "");
  const tier = String(body.tier ?? "") as Tier;
  if (!agentById(id))
    return NextResponse.json({ error: "unknown agent" }, { status: 400 });
  if (tier !== "off" && tier !== "ask")
    return NextResponse.json(
      { error: "tier must be off or ask" },
      { status: 400 }
    );
  await setTier(id, tier);
  return NextResponse.json({ ok: true });
}
