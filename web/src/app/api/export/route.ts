import { NextResponse } from "next/server";
import { PassThrough, Readable } from "node:stream";
import { ZipArchive } from "archiver";
import { db, USER_ID } from "@/lib/db";
import { s3, BUCKET } from "@/lib/s3";
import { localDay, stamp } from "@/lib/when";

export const runtime = "nodejs";

function extFor(mime: string | null) {
  if (!mime) return "bin";
  if (mime.includes("mp4")) return "mp4";
  if (mime.includes("webm")) return "webm";
  return mime.split("/")[1]?.split(";")[0] ?? "bin";
}

export async function GET() {
  const { rows: entries } = await db.query(
    `SELECT e.*,
       (SELECT json_agg(json_build_object(
          'idx', s.idx, 't_start', s.t_start, 't_end', s.t_end,
          'speaker', s.speaker, 'text', s.text) ORDER BY s.idx)
        FROM segments s WHERE s.entry_id = e.id) AS segments,
       (SELECT json_agg(json_build_object(
          'type', a.type, 'source', a.source, 'label', a.label,
          'note', a.note, 't_start', a.t_start))
        FROM annotations a WHERE a.entry_id = e.id AND a.deleted_at IS NULL) AS annotations,
       (SELECT json_agg(json_build_object('name', c.name, 'kind', c.kind))
        FROM entry_concepts ec JOIN concepts c ON c.id = ec.concept_id
        WHERE ec.entry_id = e.id) AS concepts
     FROM entries e
     WHERE e.user_id = $1 AND e.deleted_at IS NULL AND e.status <> 'sealed'
     ORDER BY e.recorded_at`,
    [USER_ID]
  );

  // Everything else that is yours: reminders, the profile the agent keeps,
  // open loops, day reports and debriefs, life-story progress, and the topic
  // list with the other names each topic has gone by. Embeddings are left out
  // (derived, and rebuildable from the text).
  const q = (sql: string) => db.query(sql, [USER_ID]).then((r) => r.rows);
  const [pins, profile, threads, days, weeks, story, topics, aims, coach] = await Promise.all([
    q(`SELECT id, kind, text, due_on::text, status, source, source_entry_id, created_at, updated_at
         FROM pins WHERE user_id = $1 AND deleted_at IS NULL ORDER BY created_at`),
    q(`SELECT category, fact, source, source_entry_id, created_at
         FROM profile_facts WHERE user_id = $1 AND deleted_at IS NULL ORDER BY category, created_at`),
    q(`SELECT title, detail, status, source_entry_id, created_at, updated_at
         FROM threads WHERE user_id = $1 AND deleted_at IS NULL ORDER BY created_at`),
    q(`SELECT day::text, summary, highlights, mood, entry_count
         FROM daily_summaries WHERE user_id = $1 ORDER BY day`),
    q(`SELECT week_start::text, summary, highlights, changes, patterns, mood, entry_count
         FROM weekly_summaries WHERE user_id = $1 ORDER BY week_start`),
    q(`SELECT chapter, prompt, status, entry_id, completed_at
         FROM story_topics WHERE user_id = $1 ORDER BY ord`),
    q(`SELECT name, kind, aliases, created_at
         FROM concepts WHERE user_id = $1 ORDER BY lower(name)`),
    q(`SELECT text, created_at, archived_at FROM coach_aims WHERE user_id = $1 ORDER BY created_at`),
    q(`SELECT week_start::text, tone, observation, evidence, experiment, checkin, model_outcome, user_outcome
         FROM coach_notes WHERE user_id = $1 AND status = 'ready' ORDER BY week_start`),
  ]);

  const archive = new ZipArchive({ zlib: { level: 1 } });
  const out = new PassThrough();
  archive.pipe(out);

  // Assemble asynchronously while the response streams
  (async () => {
    try {
      const manifest = entries.map((e) => {
        const { embedding: _e, ts: _t, ...rest } = e;
        return rest;
      });
      archive.append(JSON.stringify(manifest, null, 2), {
        name: "memento-export.json",
      });
      archive.append(
        JSON.stringify(
          { reminders: pins, profile, threads, day_reports: days, debriefs: weeks, life_story: story, topics,
            coach: { aims, notes: coach } },
          null,
          2
        ),
        { name: "memento-everything-else.json" }
      );

      for (const e of entries) {
        const sol = String(e.sol).padStart(3, "0");
        const base = `SOL${sol}-${localDay(e.recorded_at)}-${e.id.slice(0, 8)}`;
        const segs = (e.segments ?? []) as {
          t_start: number; speaker: string; text: string;
        }[];
        if (segs.length) {
          const txt = [
            `${e.title ?? "Untitled"}`,
            `SOL ${sol} · ${stamp(e.recorded_at)} · mood: ${e.mood ?? "-"}`,
            e.summary ? `\n${e.summary}\n` : "",
            ...segs.map(
              (s) =>
                `[${String(Math.floor(s.t_start / 60)).padStart(2, "0")}:${String(
                  Math.floor(s.t_start % 60)
                ).padStart(2, "0")}] ${s.speaker === "agent" ? "MEMENTO: " : ""}${s.text}`
            ),
          ].join("\n");
          archive.append(txt, { name: `transcripts/${base}.txt` });
        }
        if (e.media_uri) {
          const stream = await s3.getObject(BUCKET, e.media_uri);
          archive.append(stream, {
            name: `media/${base}.${extFor(e.media_mime)}`,
          });
        }
      }
      await archive.finalize();
    } catch (err) {
      archive.destroy(err as Error);
    }
  })();

  const today = localDay(new Date());
  return new NextResponse(Readable.toWeb(out) as never, {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="memento-export-${today}.zip"`,
    },
  });
}
