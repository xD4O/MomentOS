import { NextRequest, NextResponse } from "next/server";
import { db, USER_ID } from "@/lib/db";
import { agentById } from "@/lib/agents";

export const runtime = "nodejs";

/** One dispatch. Polled by the live console until the answer lands. */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id))
    return NextResponse.json({ error: "bad id" }, { status: 400 });
  const { rows } = await db.query(
    `SELECT id, agent, prompt, status, result, error, cost_usd, duration_ms,
            parent_id, created_at, started_at, finished_at
       FROM agent_tasks WHERE id = $1 AND user_id = $2`,
    [id, USER_ID]
  );
  if (!rows[0])
    return NextResponse.json({ error: "not found" }, { status: 404 });
  if (req.nextUrl.searchParams.get("thread") !== "1")
    return NextResponse.json(rows[0]);

  // ?thread=1: the whole conversation this task ends, oldest first, for the
  // answer panel. Depth-capped so a malformed cycle cannot recurse forever.
  const { rows: thread } = await db.query(
    `WITH RECURSIVE chain AS (
       SELECT id, parent_id, agent, prompt, status, result, error, created_at, 0 AS depth
         FROM agent_tasks WHERE id = $1 AND user_id = $2
       UNION ALL
       SELECT t.id, t.parent_id, t.agent, t.prompt, t.status, t.result, t.error,
              t.created_at, c.depth + 1
         FROM agent_tasks t JOIN chain c ON t.id = c.parent_id
        WHERE t.user_id = $2 AND c.depth < 30
     )
     SELECT id, agent, prompt, status, result, error, created_at
       FROM chain ORDER BY depth DESC`,
    [id, USER_ID]
  );
  return NextResponse.json({
    ...rows[0],
    label: agentById(rows[0].agent)?.label ?? rows[0].agent,
    thread,
  });
}

/** Cancel a dispatch that hasn't started yet. */
export async function DELETE(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const { id } = await ctx.params;
  const { rows } = await db.query(
    `UPDATE agent_tasks SET status = 'cancelled', finished_at = now()
      WHERE id = $1 AND user_id = $2 AND status = 'queued'
      RETURNING id`,
    [id, USER_ID]
  );
  return NextResponse.json({ cancelled: rows.length > 0 });
}
