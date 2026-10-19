import Link from "next/link";
import { db, USER_ID } from "@/lib/db";

export const dynamic = "force-dynamic";

/**
 * The people in the log: how often and how lately each one comes up, the
 * last thing said about them, and any open reminder that names them.
 *
 * Mentions are found by name in what you said, not only in the entries the
 * model tagged with the person, since a name said in passing often is not
 * tagged. Names are matched whole ("Tanner", not "Tanners") and include a
 * person's aliases.
 */

type Person = {
  id: string;
  name: string;
  aliases: string[];
  tagged: number;
  since_last: number;
};

type Mention = { entry_id: string; t_start: number | null; text: string; since: number; entries: number };

const TITLE = /^(dr|mr|mrs|ms|prof)\.?\s+/i;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A Postgres regex matching any of a person's names as whole words. */
const pattern = (p: Person) =>
  `\\m(${[p.name, ...p.aliases].map((n) => esc(n.replace(TITLE, "").trim())).filter(Boolean).join("|")})\\M`;

const ago = (d: number) =>
  d < 1 ? "today" : d === 1 ? "yesterday" : d < 60 ? `${d} days ago` : `${Math.round(d / 30)} months ago`;

/** The part of a sentence around the name, so a long turn still reads. */
function around(text: string, names: string[]) {
  const lower = text.toLowerCase();
  const at = Math.max(0, ...names.map((n) => lower.indexOf(n.replace(TITLE, "").toLowerCase())));
  // Widen to whole words so the excerpt never starts or ends mid-word.
  let from = Math.max(0, at - 70);
  while (from > 0 && /\S/.test(text[from - 1])) from--;
  let to = Math.min(text.length, at + 110);
  while (to < text.length && /\S/.test(text[to])) to++;
  return `${from > 0 ? "…" : ""}${text.slice(from, to).trim()}${to < text.length ? "…" : ""}`;
}

export default async function PeoplePage() {
  const { rows: people } = await db.query<Person>(
    `SELECT c.id, c.name, c.aliases, count(DISTINCT e.id)::int AS tagged,
            (current_date - max(e.recorded_at)::date)::int AS since_last
       FROM concepts c
       JOIN entry_concepts ec ON ec.concept_id = c.id
       JOIN entries e ON e.id = ec.entry_id AND e.deleted_at IS NULL
      WHERE c.user_id = $1 AND c.kind = 'person'
      GROUP BY c.id`,
    [USER_ID]
  );

  const detail = await Promise.all(
    people.map(async (p) => {
      const re = pattern(p);
      const [said, pins] = await Promise.all([
        db.query<Mention>(
          `WITH m AS (
             SELECT s.entry_id, s.t_start, s.text, s.idx, e.recorded_at
               FROM segments s JOIN entries e ON e.id = s.entry_id
              WHERE e.user_id = $1 AND e.deleted_at IS NULL
                AND s.speaker = 'user' AND s.text ~* $2)
           SELECT entry_id, t_start, text,
                  (current_date - recorded_at::date)::int AS since,
                  (SELECT count(DISTINCT entry_id)::int FROM m) AS entries
             FROM m ORDER BY recorded_at DESC, idx DESC LIMIT 1`,
          [USER_ID, re]
        ),
        db.query<{ id: string; text: string; due_on: string | null }>(
          `SELECT id, text, due_on::text FROM pins
            WHERE user_id = $1 AND deleted_at IS NULL AND status = 'active' AND text ~* $2
            ORDER BY created_at`,
          [USER_ID, re]
        ),
      ]);
      const last = said.rows[0];
      return {
        ...p,
        last,
        entries: Math.max(p.tagged, last?.entries ?? 0),
        since: Math.min(p.since_last, last?.since ?? Infinity),
        pins: pins.rows,
      };
    })
  );
  detail.sort((a, b) => a.since - b.since || b.entries - a.entries);

  return (
    <div className="stage-pad">
      <div className="view-hd">
        <h1>People</h1>
        <span className="label">{detail.length} in the log · most recent first</span>
      </div>

      {detail.length === 0 && (
        <p style={{ color: "var(--dim)", maxWidth: "48ch" }}>
          No one yet. People show up here once you mention them in an entry.
        </p>
      )}

      <ul className="people-list panel">
        {detail.map((p) => (
          <li key={p.id} className={p.since > 30 ? "quiet" : undefined}>
            <div className="who">
              <Link href={`/catalog/${p.id}`} className="name">{p.name}</Link>
              <span className="label">
                {p.entries} entr{p.entries === 1 ? "y" : "ies"} · last {ago(p.since)}
              </span>
            </div>
            {p.last && (
              <Link
                className="said"
                href={`/entry/${p.last.entry_id}${p.last.t_start != null ? `?t=${Math.floor(p.last.t_start)}` : ""}`}
              >
                “{around(p.last.text, [p.name, ...p.aliases])}”
              </Link>
            )}
            {p.pins.length > 0 && (
              <div className="open">
                {p.pins.map((r) => (
                  <span key={r.id} className="chip amber" title="open reminder">
                    {r.text}
                    {r.due_on && ` · due ${r.due_on}`}
                  </span>
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
