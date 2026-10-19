import { NextRequest, NextResponse } from "next/server";
import { db, USER_ID } from "@/lib/db";
import { agentById, tiers } from "@/lib/agents";

export const runtime = "nodejs";

const MAX_PROMPT = 4000;
// A stuck loop asking the same thing forever would burn real money, so cap
// how many dispatches can be in flight at once.
const MAX_IN_FLIGHT = 3;
// How recent an answer has to be for a spoken "and what about…" to continue
// it rather than start over.
const FOLLOW_UP_WINDOW = "2 hours";
const UUID = /^[0-9a-f-]{36}$/i;

/**
 * Queue a question for an external agent and return immediately.
 *
 * Dispatches routinely take longer than a voice tool call may block, so this
 * never waits for the answer. The caller gets a task id; the result is
 * delivered separately once the worker has it.
 *
 * `followUp` continues an earlier exchange: a task id (from the answer panel,
 * which knows exactly which answer is being followed up), or `true` (from the
 * voice agent, which doesn't — it means the most recent answer, from the named
 * agent if one was given). A follow-up always goes to the agent that gave the
 * answer being followed, whatever `agent` says.
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  let id = String(body.agent ?? "");
  const prompt = String(body.prompt ?? "").trim();

  let parentId: string | null = null;
  if (typeof body.followUp === "string") {
    if (!UUID.test(body.followUp))
      return NextResponse.json({ error: "bad_follow_up" }, { status: 400 });
    const { rows } = await db.query(
      `SELECT id, agent, status FROM agent_tasks WHERE id = $1 AND user_id = $2`,
      [body.followUp, USER_ID]
    );
    if (!rows[0])
      return NextResponse.json({ error: "follow_up_not_found" }, { status: 404 });
    if (rows[0].status !== "done")
      return NextResponse.json(
        {
          error: "follow_up_unanswered",
          message: "That question hasn't been answered yet — wait for it first.",
        },
        { status: 409 }
      );
    parentId = rows[0].id;
    id = rows[0].agent;
  } else if (body.followUp === true) {
    const { rows } = await db.query(
      `SELECT id, agent FROM agent_tasks
        WHERE user_id = $1 AND status = 'done'
          AND ($2 = '' OR agent = $2)
          AND finished_at > now() - $3::interval
        ORDER BY finished_at DESC LIMIT 1`,
      [USER_ID, agentById(id) ? id : "", FOLLOW_UP_WINDOW]
    );
    // Nothing recent to continue: ask it fresh rather than refusing.
    if (rows[0]) {
      parentId = rows[0].id;
      id = rows[0].agent;
    }
  }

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
    `INSERT INTO agent_tasks (user_id, agent, prompt, source, parent_id)
     VALUES ($1, $2, $3, $4, $5) RETURNING id, created_at`,
    [USER_ID, id, prompt, body.source === "user" ? "user" : "agent", parentId]
  );
  return NextResponse.json(
    {
      taskId: rows[0].id,
      agent: id,
      label: def.label,
      status: "queued",
      followUpOf: parentId,
    },
    { status: 202 }
  );
}
