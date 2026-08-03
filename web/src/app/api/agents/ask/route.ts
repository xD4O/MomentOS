import { NextRequest, NextResponse } from "next/server";
import { db, USER_ID } from "@/lib/db";
import { agentById, tiers } from "@/lib/agents";

export const runtime = "nodejs";

const MAX_PROMPT = 4000;
// A stuck loop asking the same thing forever would burn real money, so cap
// how many dispatches can be in flight at once.
const MAX_IN_FLIGHT = 3;

/**
 * Queue a question for an external agent and return immediately.
 *
 * Dispatches routinely take longer than a voice tool call may block, so this
 * never waits for the answer. The caller gets a task id; the result is
 * delivered separately once the worker has it.
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const id = String(body.agent ?? "");
  const prompt = String(body.prompt ?? "").trim();

  const def = agentById(id);
  if (!def)
    return NextResponse.json({ error: "unknown_agent" }, { status: 400 });
  if (!prompt)
    return NextResponse.json({ error: "empty_prompt" }, { status: 400 });
  if (prompt.length > MAX_PROMPT)
    return NextResponse.json({ error: "prompt_too_long" }, { status: 413 });

  const t = await tiers();
  if (t[id] !== "ask")
    return NextResponse.json(
      {
        error: "agent_disabled",
        message: `${def.label} is switched off. Enable it in Settings → Agents.`,
      },
      { status: 403 }
    );

  const { rows: busy } = await db.query(
    `SELECT count(*)::int AS n FROM agent_tasks
      WHERE user_id = $1 AND status IN ('queued','running')`,
    [USER_ID]
  );
  if ((busy[0]?.n ?? 0) >= MAX_IN_FLIGHT)
    return NextResponse.json(
      {
        error: "too_many_in_flight",
        message: "Already working on several questions — try again shortly.",
      },
      { status: 429 }
    );

  const { rows } = await db.query(
    `INSERT INTO agent_tasks (user_id, agent, prompt, source)
     VALUES ($1, $2, $3, $4) RETURNING id, created_at`,
    [USER_ID, id, prompt, body.source === "user" ? "user" : "agent"]
  );
  return NextResponse.json(
    { taskId: rows[0].id, agent: id, label: def.label, status: "queued" },
    { status: 202 }
  );
}
