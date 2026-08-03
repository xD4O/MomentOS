import { NextResponse } from "next/server";
import { db, USER_ID } from "@/lib/db";

export const runtime = "nodejs";

/** The categories the rapport model is built from, and what each one is for. */
const CATEGORIES: Record<string, string> = {
  value: "what matters to them",
  goal: "what they are working towards",
  person: "the people in their life",
  preference: "how they like things done",
  sensitivity: "what to tread carefully around",
  context: "circumstances and background",
};

/**
 * An honest audit of how well the journal knows this person.
 *
 * Built from evidence rather than impression, because "what don't you know
 * about me" invites exactly the kind of confident, generic answer that would
 * be worthless. Every figure here is countable, so the assistant can be
 * specific about both what it has and what it is missing — and a gap in the
 * record is a gap in the record, not a shortcoming of the person.
 */
export async function GET() {
  const [facts, threads, story, concepts, cadence, moods, quiet] =
    await Promise.all([
      db.query(
        `SELECT category, count(*)::int AS n,
                max(created_at)::date::text AS newest
           FROM profile_facts
          WHERE user_id = $1 AND deleted_at IS NULL
          GROUP BY category`,
        [USER_ID]
      ),
      db.query(
        `SELECT title, (current_date - updated_at::date) AS quiet_days
           FROM threads
          WHERE user_id = $1 AND status = 'open' AND deleted_at IS NULL
          ORDER BY updated_at LIMIT 8`,
        [USER_ID]
      ),
      db.query(
        `SELECT count(*) FILTER (WHERE status = 'done')::int AS done,
                count(*)::int AS total,
                -- distinct: three pending topics from one chapter read as a
                -- bug rather than as "Family is what's next"
                (SELECT array_agg(DISTINCT chapter)
                   FROM story_topics st2
                  WHERE st2.user_id = $1 AND st2.status = 'pending') AS next_chapters
           FROM story_topics WHERE user_id = $1`,
        [USER_ID]
      ),
      db.query(
        `SELECT c.name, c.kind, count(*)::int AS mentions,
                max(e.recorded_at)::date::text AS last_seen
           FROM concepts c
           JOIN entry_concepts ec ON ec.concept_id = c.id
           JOIN entries e ON e.id = ec.entry_id AND e.deleted_at IS NULL
          WHERE c.user_id = $1
          GROUP BY c.id ORDER BY count(*) DESC LIMIT 10`,
        [USER_ID]
      ),
      db.query(
        `SELECT count(*)::int AS entries,
                min(recorded_at)::date::text AS first_entry,
                round(count(*)::numeric
                      / GREATEST(1, (current_date - min(recorded_at)::date) / 7.0), 1)
                  AS per_week
           FROM entries
          WHERE user_id = $1 AND deleted_at IS NULL AND status = 'indexed'`,
        [USER_ID]
      ),
      db.query(
        `SELECT mood, count(*)::int AS n FROM entries
          WHERE user_id = $1 AND deleted_at IS NULL AND mood IS NOT NULL
          GROUP BY mood ORDER BY count(*) DESC LIMIT 6`,
        [USER_ID]
      ),
      // Mentioned once and never returned to — the most likely place a real
      // thread of someone's life is going unexplored.
      db.query(
        `SELECT c.name FROM concepts c
           JOIN entry_concepts ec ON ec.concept_id = c.id
          WHERE c.user_id = $1 AND c.kind IN ('person','project','theme')
          GROUP BY c.id HAVING count(*) = 1
          ORDER BY max(c.created_at) DESC LIMIT 8`,
        [USER_ID]
      ),
    ]);

  const byCat = Object.fromEntries(facts.rows.map((r) => [r.category, r]));
  const coverage = Object.entries(CATEGORIES).map(([cat, meaning]) => ({
    category: cat,
    meaning,
    known: byCat[cat]?.n ?? 0,
    last_learned: byCat[cat]?.newest ?? null,
  }));

  return NextResponse.json({
    coverage,
    // named explicitly so the assistant reports absence as absence
    nothing_known_about: coverage.filter((c) => c.known === 0).map((c) => c.category),
    best_known: coverage.filter((c) => c.known >= 3).map((c) => c.category),
    open_threads: threads.rows,
    story: story.rows[0] ?? null,
    recurring_concepts: concepts.rows,
    mentioned_once: quiet.rows.map((r) => r.name),
    cadence: cadence.rows[0] ?? null,
    moods: moods.rows,
  });
}
