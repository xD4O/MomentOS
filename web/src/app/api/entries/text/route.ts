import { NextRequest, NextResponse } from "next/server";
import { db, USER_ID } from "@/lib/db";

export const runtime = "nodejs";

// Paragraphs become segments so a typed entry is chunked the same way a spoken
// one is — search, embeddings, and the entry view all work on segments, and a
// single 2000-word blob would embed as one useless vector.
function toSegments(text: string): string[] {
  const paras = text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  return paras.length ? paras : [text.trim()];
}

/**
 * A typed journal entry. No media, so the worker's `media_uri IS NULL` branch
 * indexes it without transcription — same embeddings, title, mood, concepts
 * and reflection pass every other entry gets.
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const text = String(body.text ?? "").trim();
  if (!text)
    return NextResponse.json({ error: "empty entry" }, { status: 400 });
  if (text.length > 100_000)
    return NextResponse.json({ error: "entry too long" }, { status: 413 });

  // Backdating is allowed (writing up yesterday), the future is not.
  let recordedAt = new Date();
  if (body.recordedAt) {
    const d = new Date(body.recordedAt);
    if (!Number.isNaN(d.valueOf()) && d.valueOf() <= Date.now() + 60_000)
      recordedAt = d;
  }

  const segments = toSegments(text);

  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const entry = await client.query(
      `INSERT INTO entries (user_id, kind, status, recorded_at, sol)
       VALUES ($1, 'text_log', 'uploaded', $2,
               (SELECT (current_date - journal_started_on) + 1
                FROM users WHERE id = $1))
       RETURNING id, sol`,
      [USER_ID, recordedAt]
    );
    const { id, sol } = entry.rows[0];

    // Typed entries have no timeline; give each paragraph a nominal span so
    // the entry view and segment ordering behave like any other entry.
    for (let i = 0; i < segments.length; i++) {
      await client.query(
        `INSERT INTO segments (entry_id, idx, t_start, t_end, speaker, text)
         VALUES ($1, $2, $3, $4, 'user', $5)`,
        [id, i, i * 5, (i + 1) * 5, segments[i]]
      );
    }
    await client.query("COMMIT");
    return NextResponse.json(
      { id, sol, segments: segments.length },
      { status: 201 }
    );
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}
