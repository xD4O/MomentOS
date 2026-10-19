import { NextRequest, NextResponse } from "next/server";
import { db, USER_ID } from "@/lib/db";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OUTCOMES = ["done", "partly", "not", "skip"];

/** Aims, tone, and the coaching notes, newest first. Evidence whose entry has
 *  since been deleted is dropped rather than linked to nothing. */
export async function GET() {
  const [aims, tone, notes] = await Promise.all([
    db.query(
      `SELECT id, text FROM coach_aims WHERE user_id = $1 AND archived_at IS NULL ORDER BY created_at`,
      [USER_ID]
    ),
    db.query(`SELECT coalesce(settings->>'coach_tone', 'direct') AS tone FROM users WHERE id = $1`, [USER_ID]),
    db.query(
      `SELECT n.id, n.week_start::text, n.status, n.tone, n.observation, n.experiment, n.checkin,
              n.model_outcome, n.user_outcome, n.updated_at,
              coalesce((SELECT json_agg(ev) FROM jsonb_array_elements(n.evidence) ev
                         JOIN entries e ON e.id = (ev->>'entry_id')::uuid AND e.deleted_at IS NULL), '[]') AS evidence
         FROM coach_notes n
        WHERE n.user_id = $1 AND (n.status <> 'failed' OR n.observation IS NOT NULL)
        ORDER BY n.week_start DESC LIMIT 12`,
      [USER_ID]
    ),
  ]);
  return NextResponse.json({ aims: aims.rows, tone: tone.rows[0]?.tone ?? "direct", notes: notes.rows });
}

/**
 * One endpoint for the page's few actions:
 *   add_aim {text} · edit_aim {id, text} · archive_aim {id}
 *   tone {tone: direct|gentle} · run (write this week's note now)
 *   outcome {id, outcome: done|partly|not|skip}
 */
export async function POST(req: NextRequest) {
  const b = await req.json().catch(() => ({}));
  const text = String(b.text ?? "").trim().slice(0, 200);
  const id = String(b.id ?? "");
  switch (b.action) {
    case "add_aim":
      if (!text) break;
      await db.query(`INSERT INTO coach_aims (user_id, text) VALUES ($1, $2)`, [USER_ID, text]);
      return NextResponse.json({ ok: true });
    case "edit_aim":
      if (!text || !UUID.test(id)) break;
      await db.query(`UPDATE coach_aims SET text = $3 WHERE id = $1 AND user_id = $2`, [id, USER_ID, text]);
      return NextResponse.json({ ok: true });
    case "archive_aim":
      if (!UUID.test(id)) break;
      await db.query(`UPDATE coach_aims SET archived_at = now() WHERE id = $1 AND user_id = $2`, [id, USER_ID]);
      return NextResponse.json({ ok: true });
    case "tone":
      if (b.tone !== "direct" && b.tone !== "gentle") break;
      await db.query(
        `UPDATE users SET settings = jsonb_set(coalesce(settings, '{}'), '{coach_tone}', to_jsonb($2::text)) WHERE id = $1`,
        [USER_ID, b.tone]
      );
      return NextResponse.json({ ok: true });
    case "run":
      // The worker picks requested notes up within a few seconds.
      await db.query(
        `INSERT INTO coach_notes (user_id, week_start, status)
         VALUES ($1, date_trunc('week', current_date)::date, 'requested')
         ON CONFLICT (user_id, week_start) DO UPDATE SET status = 'requested', updated_at = now()`,
        [USER_ID]
      );
      return NextResponse.json({ ok: true });
    case "outcome":
      if (!UUID.test(id) || !OUTCOMES.includes(b.outcome)) break;
      await db.query(
        `UPDATE coach_notes SET user_outcome = $3, updated_at = now() WHERE id = $1 AND user_id = $2`,
        [id, USER_ID, b.outcome]
      );
      return NextResponse.json({ ok: true });
  }
  return NextResponse.json({ error: "bad request" }, { status: 400 });
}
