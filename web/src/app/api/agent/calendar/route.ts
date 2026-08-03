import { NextRequest, NextResponse } from "next/server";
import { db, USER_ID } from "@/lib/db";

export const runtime = "nodejs";

/**
 * What the journal holds around a date — for questions the calendar answers
 * better than the transcript does: "what's on for today", "what did I log on
 * Tuesday", "anything due this week".
 *
 * Entry ids come back so a follow-up can open one.
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const raw = String(body.date ?? "").trim();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null;

  if (date) {
    const [entries, day, pins] = await Promise.all([
      db.query(
        `SELECT id, kind, sol, title, summary, mood,
                to_char(recorded_at, 'HH24:MI') AS at
           FROM entries
          WHERE user_id = $1 AND deleted_at IS NULL
            AND recorded_at::date = $2::date
          ORDER BY recorded_at`,
        [USER_ID, date]
      ),
      db.query(
        `SELECT summary, mood, entry_count FROM daily_summaries
          WHERE user_id = $1 AND day = $2::date`,
        [USER_ID, date]
      ),
      db.query(
        `SELECT id, text, kind, status FROM pins
          WHERE user_id = $1 AND deleted_at IS NULL AND due_on = $2::date`,
        [USER_ID, date]
      ),
    ]);
    return NextResponse.json({
      date,
      summary: day.rows[0]?.summary ?? null,
      mood: day.rows[0]?.mood ?? null,
      entries: entries.rows,
      pins: pins.rows,
    });
  }

  // No date: the shape of the near term rather than one day's detail.
  const [recent, upcoming, today] = await Promise.all([
    db.query(
      `SELECT recorded_at::date::text AS day, count(*)::int AS entries
         FROM entries
        WHERE user_id = $1 AND deleted_at IS NULL
          AND recorded_at >= current_date - 13
        GROUP BY 1 ORDER BY 1 DESC`,
      [USER_ID]
    ),
    db.query(
      `SELECT id, text, due_on::text AS due, (due_on < current_date) AS overdue
         FROM pins
        WHERE user_id = $1 AND deleted_at IS NULL AND status = 'active'
          AND due_on IS NOT NULL AND due_on <= current_date + 7
        ORDER BY due_on LIMIT 12`,
      [USER_ID]
    ),
    db.query(
      `SELECT id, sol, title, summary, to_char(recorded_at,'HH24:MI') AS at
         FROM entries
        WHERE user_id = $1 AND deleted_at IS NULL
          AND recorded_at::date = current_date
        ORDER BY recorded_at`,
      [USER_ID]
    ),
  ]);
  return NextResponse.json({
    today: today.rows,
    last_fortnight: recent.rows,
    due_or_overdue: upcoming.rows,
  });
}
