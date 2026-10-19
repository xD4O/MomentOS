import Link from "next/link";
import { db, USER_ID } from "@/lib/db";

export const dynamic = "force-dynamic";

const KIND_ORDER = ["person", "place", "project", "idea", "theme", "emotion", "other"];
const KIND_LABEL: Record<string, string> = {
  person: "People",
  place: "Places",
  project: "Projects",
  idea: "Ideas",
  theme: "Themes",
  emotion: "Emotions",
  other: "Other",
};

type Row = {
  id: string;
  name: string;
  kind: string;
  entry_count: number;
  /** Days since it was first and last mentioned. */
  since_first: number;
  since_last: number;
};

/** How long without a mention before a recurring topic counts as gone quiet. */
const QUIET_DAYS = 21;

const ago = (d: number) => {
  return d < 1 ? "today" : d === 1 ? "yesterday" : d < 60 ? `${d}d ago` : `${Math.round(d / 30)}mo ago`;
};

export default async function CatalogPage() {
  const { rows } = await db.query<Row>(
    `SELECT c.id, c.name, c.kind, count(ec.entry_id)::int AS entry_count,
            (current_date - min(e.recorded_at)::date)::int AS since_first,
            (current_date - max(e.recorded_at)::date)::int AS since_last
     FROM concepts c
     JOIN entry_concepts ec ON ec.concept_id = c.id
     JOIN entries e ON e.id = ec.entry_id AND e.deleted_at IS NULL
     WHERE c.user_id = $1
     GROUP BY c.id
     ORDER BY count(ec.entry_id) DESC, c.name`,
    [USER_ID]
  );

  const byKind = new Map<string, Row[]>();
  for (const r of rows) {
    if (!byKind.has(r.kind)) byKind.set(r.kind, []);
    byKind.get(r.kind)!.push(r);
  }

  // Coming and going: what started showing up lately, and what used to come
  // up but has not for a while — finished, parked, or just forgotten.
  const fresh = rows
    .filter((r) => r.since_first <= QUIET_DAYS)
    .sort((a, b) => b.entry_count - a.entry_count || a.since_last - b.since_last)
    .slice(0, 12);
  const quiet = rows
    .filter((r) => r.entry_count >= 2 && r.since_last > QUIET_DAYS)
    .sort((a, b) => b.entry_count - a.entry_count || a.since_last - b.since_last)
    .slice(0, 12);

  return (
    <div className="stage-pad">
      <div className="view-hd">
        <h1>Concept Catalog</h1>
        <span className="sub">
          {rows.length} concepts flagged across the log
        </span>
      </div>

      {rows.length === 0 && (
        <p style={{ color: "var(--dim)", maxWidth: "48ch" }}>
          Nothing cataloged yet. Concepts appear here automatically as entries
          are indexed — the people, projects, and ideas your log keeps
          returning to.
        </p>
      )}

      {(fresh.length > 0 || quiet.length > 0) && (
        <div className="chart-pair mb-8">
          <section className="panel" style={{ padding: "14px 16px 16px" }}>
            <div className="panel-hd">
              <span className="label">New in the last {QUIET_DAYS} days</span>
            </div>
            {fresh.length === 0 ? (
              <p className="label">nothing new</p>
            ) : (
              <div className="tag-cloud">
                {fresh.map((c) => (
                  <Link key={c.id} href={`/catalog/${c.id}`} className={`tag k-${c.kind}`} title={`first mentioned ${ago(c.since_first)}`}>
                    {c.name}
                    <span className="n">{c.entry_count}</span>
                  </Link>
                ))}
              </div>
            )}
          </section>
          <section className="panel" style={{ padding: "14px 16px 16px" }}>
            <div className="panel-hd">
              <span className="label">Gone quiet</span>
              <span className="spacer" />
              <span className="label">came up 2+ times, not in {QUIET_DAYS} days</span>
            </div>
            {quiet.length === 0 ? (
              <p className="label">nothing has gone quiet</p>
            ) : (
              <div className="tag-cloud">
                {quiet.map((c) => (
                  <Link key={c.id} href={`/catalog/${c.id}`} className={`tag k-${c.kind}`} title={`${c.entry_count} entries`}>
                    {c.name}
                    <span className="n">{ago(c.since_last)}</span>
                  </Link>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      <div className="flex flex-col gap-8">
        {KIND_ORDER.filter((k) => byKind.has(k)).map((kind) => (
          <section key={kind} className="panel" style={{ padding: "14px 16px 16px" }}>
            <div className="panel-hd">
              <span className="label">{KIND_LABEL[kind]}</span>
              <span className="spacer" />
              <span className="label">{byKind.get(kind)!.length}</span>
            </div>
            <div className="tag-cloud">
              {byKind.get(kind)!.map((c) => (
                <Link
                  key={c.id}
                  href={`/catalog/${c.id}`}
                  className={`tag k-${c.kind}`}
                >
                  {c.name}
                  <span className="n">{c.entry_count}</span>
                </Link>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
