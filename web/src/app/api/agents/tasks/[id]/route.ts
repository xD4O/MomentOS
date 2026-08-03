import { NextRequest, NextResponse } from "next/server";
import { db, USER_ID } from "@/lib/db";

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
            created_at, started_at, finished_at
       FROM agent_tasks WHERE id = $1 AND user_id = $2`,
    [id, USER_ID]
  );
  if (!rows[0])
    return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json(rows[0]);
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
