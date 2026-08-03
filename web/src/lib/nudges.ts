import { db, USER_ID } from "@/lib/db";

/**
 * Proactive nudges: the assistant raising something unprompted.
 *
 * The candidates are the easy half. The governor below is the feature — an
 * assistant that interrupts whenever it has *something* to say is one you turn
 * off within a week, so the default posture is silence and every gate must
 * pass before a word is spoken.
 */

export type Nudge = {
  kind: "pin_overdue" | "pin_due" | "no_entry" | "stale_thread" | "story";
  subjectId: string | null;
  /** what the assistant is told to raise, in its own words */
  text: string;
};

export type NudgeConfig = {
  enabled: boolean;
  /** minutes between nudges */
  gapMin: number;
  maxPerDay: number;
  /** local hours, inclusive start / exclusive end, outside which we stay quiet */
  quietFrom: number;
  quietTo: number;
  /** don't raise "you haven't logged today" before this hour */
  noEntryAfter: number;
};

export async function nudgeConfig(): Promise<NudgeConfig> {
  const { rows } = await db.query(
    `SELECT coalesce(settings->>'nudge_enabled','false') = 'true' AS enabled,
            coalesce((settings->>'nudge_gap_min')::int, 90)      AS gap_min,
            coalesce((settings->>'nudge_max_per_day')::int, 4)   AS max_per_day,
            coalesce((settings->>'nudge_quiet_from')::int, 22)   AS quiet_from,
            coalesce((settings->>'nudge_quiet_to')::int, 8)      AS quiet_to,
            coalesce((settings->>'nudge_no_entry_after')::int, 20) AS no_entry_after
       FROM users WHERE id = $1`,
    [USER_ID]
  );
  const r = rows[0] ?? {};
  return {
    enabled: !!r.enabled,
    gapMin: r.gap_min ?? 90,
    maxPerDay: r.max_per_day ?? 4,
    quietFrom: r.quiet_from ?? 22,
    quietTo: r.quiet_to ?? 8,
    noEntryAfter: r.no_entry_after ?? 20,
  };
}

/** Quiet hours may wrap midnight, so this is not a simple range test. */
export function inQuietHours(hour: number, from: number, to: number): boolean {
  if (from === to) return false;
  return from < to ? hour >= from && hour < to : hour >= from || hour < to;
}

/**
 * Why we are staying quiet, or null if a nudge may be raised.
 * Returned rather than thrown so the console can show the reason.
 */
export async function governorBlock(
  cfg: NudgeConfig,
  nowHour: number
): Promise<string | null> {
  if (!cfg.enabled) return "proactive nudges are off";
  if (inQuietHours(nowHour, cfg.quietFrom, cfg.quietTo))
    return `quiet hours (${cfg.quietFrom}:00–${cfg.quietTo}:00)`;

  const { rows } = await db.query(
    `SELECT count(*) FILTER (WHERE delivered_at > now() - ($2 || ' minutes')::interval)::int AS recent,
            count(*) FILTER (WHERE delivered_at::date = current_date)::int AS today
       FROM nudge_log WHERE user_id = $1`,
    [USER_ID, String(cfg.gapMin)]
  );
  if ((rows[0]?.recent ?? 0) > 0) return `one was raised within ${cfg.gapMin} min`;
  if ((rows[0]?.today ?? 0) >= cfg.maxPerDay)
    return `daily limit reached (${cfg.maxPerDay})`;
  return null;
}

/**
 * The highest-priority thing worth raising, or null.
 *
 * Ordered by how much the journaler would mind missing it: a reminder they
 * asked for outranks anything the assistant merely noticed. Each candidate
 * excludes subjects raised recently, so nothing nags.
 */
export async function bestCandidate(cfg: NudgeConfig): Promise<Nudge | null> {
  // 1. Overdue reminders — they asked to be told, and it has already slipped.
  const overdue = await db.query(
    `SELECT p.id, p.text, (current_date - p.due_on) AS days_late
       FROM pins p
      WHERE p.user_id = $1 AND p.status = 'active' AND p.deleted_at IS NULL
        AND p.due_on IS NOT NULL AND p.due_on < current_date
        AND NOT EXISTS (
          SELECT 1 FROM nudge_log n
           WHERE n.user_id = $1 AND n.subject_id = p.id
             AND n.delivered_at > now() - interval '20 hours')
      ORDER BY p.due_on LIMIT 1`,
    [USER_ID]
  );
  if (overdue.rows[0]) {
    const p = overdue.rows[0];
    return {
      kind: "pin_overdue",
      subjectId: p.id,
      text: `A reminder they set is overdue by ${p.days_late} day${p.days_late === 1 ? "" : "s"}: "${p.text}". Raise it gently and ask whether it still matters.`,
    };
  }

  // 2. Due today.
  const due = await db.query(
    `SELECT p.id, p.text FROM pins p
      WHERE p.user_id = $1 AND p.status = 'active' AND p.deleted_at IS NULL
        AND p.due_on = current_date
        AND NOT EXISTS (
          SELECT 1 FROM nudge_log n
           WHERE n.user_id = $1 AND n.subject_id = p.id
             AND n.delivered_at > now() - interval '20 hours')
      LIMIT 1`,
    [USER_ID]
  );
  if (due.rows[0])
    return {
      kind: "pin_due",
      subjectId: due.rows[0].id,
      text: `A reminder they set is due today: "${due.rows[0].text}". Mention it briefly.`,
    };

  // 3. Nothing logged today, and it is late enough to be worth saying so.
  const hour = new Date().getHours();
  if (hour >= cfg.noEntryAfter) {
    const { rows } = await db.query(
      `SELECT (SELECT count(*)::int FROM entries
                WHERE user_id = $1 AND deleted_at IS NULL
                  AND recorded_at::date = current_date) AS today,
              (SELECT count(*)::int FROM nudge_log
                WHERE user_id = $1 AND kind = 'no_entry'
                  AND delivered_at::date = current_date) AS raised`,
      [USER_ID]
    );
    if ((rows[0]?.today ?? 0) === 0 && (rows[0]?.raised ?? 0) === 0)
      return {
        kind: "no_entry",
        subjectId: null,
        text: "Nothing has been logged today. Offer, lightly, to take an entry — and let it go if they aren't interested.",
      };
  }

  // 4. An open thread nobody has touched in a while.
  const stale = await db.query(
    `SELECT t.id, t.title, (current_date - t.updated_at::date) AS age
       FROM threads t
      WHERE t.user_id = $1 AND t.status = 'open' AND t.deleted_at IS NULL
        AND t.updated_at < now() - interval '10 days'
        AND NOT EXISTS (
          SELECT 1 FROM nudge_log n
           WHERE n.user_id = $1 AND n.subject_id = t.id
             AND n.delivered_at > now() - interval '14 days')
      ORDER BY t.updated_at LIMIT 1`,
    [USER_ID]
  );
  if (stale.rows[0]) {
    const t = stale.rows[0];
    return {
      kind: "stale_thread",
      subjectId: t.id,
      text: `An open thread has gone quiet for ${t.age} days: "${t.title}". Ask about it once, conversationally — do not press if they move on.`,
    };
  }

  return null;
}

export async function logNudge(n: Nudge): Promise<string> {
  const { rows } = await db.query(
    `INSERT INTO nudge_log (user_id, kind, subject_id, text)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [USER_ID, n.kind, n.subjectId, n.text]
  );
  return rows[0].id;
}
