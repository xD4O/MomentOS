import Link from "next/link";
import { localDay } from "@/lib/when";
import { db, USER_ID } from "@/lib/db";
import MergeConcept from "@/components/MergeConcept";
import { DayBars } from "@/components/charts";
import { CHART } from "@/lib/mood";

export const dynamic = "force-dynamic";

export default async function ConceptPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const concept = (
    await db.query(
      `SELECT name, kind, aliases FROM concepts WHERE id = $1 AND user_id = $2`,
      [id, USER_ID]
    )
  ).rows[0];

  if (!concept)
    return (
      <div className="stage-pad">
        <p className="mono" style={{ color: "var(--red)" }}>CONCEPT NOT FOUND</p>
      </div>
    );

  const { rows: entries } = await db.query(
    `SELECT e.id, e.sol, e.title, e.summary, e.recorded_at, e.thumb_uri, e.kind,
            ec.salience
     FROM entry_concepts ec
     JOIN entries e ON e.id = ec.entry_id
     WHERE ec.concept_id = $1 AND e.user_id = $2 AND e.deleted_at IS NULL
     ORDER BY e.recorded_at DESC`,
    [id, USER_ID]
  );

  // One bar per journal week: when it came up, and whether it still does.
  const { rows: weeks } = await db.query<{ day: string; value: number }>(
    `SELECT g.w::date::text AS day,
            (SELECT count(*)::int FROM entry_concepts ec
               JOIN entries e ON e.id = ec.entry_id AND e.deleted_at IS NULL
              WHERE ec.concept_id = $1
                AND date_trunc('week', e.recorded_at)::date = g.w::date) AS value
       FROM users u,
            generate_series(date_trunc('week', u.journal_started_on),
                            date_trunc('week', current_date), '7 days') g(w)
      WHERE u.id = $2
      ORDER BY 1`,
    [id, USER_ID]
  );
  const KIND_COLOR: Record<string, string> = {
    project: CHART.amber, person: CHART.cyan, idea: CHART.violet, theme: CHART.violet, place: CHART.green,
  };

  const { rows: others } = await db.query<{ id: string; name: string; kind: string }>(
    `SELECT id, name, kind FROM concepts WHERE user_id = $1 AND id <> $2 ORDER BY lower(name)`,
    [USER_ID, id]
  );
  const dates = entries.map((e) => new Date(e.recorded_at).getTime());
  const day = (t: number) =>
    new Date(t).toLocaleDateString("en", { month: "short", day: "numeric", year: "numeric" });

  return (
    <div className="stage-pad">
      <div className="mb-3 flex items-baseline gap-4 border-b pb-3" style={{ borderColor: "var(--line)" }}>
        <Link href="/catalog" className="label">
          ← Catalog
        </Link>
        <span className="mono" style={{ color: "var(--text-bright)", letterSpacing: ".08em" }}>
          {concept.name}
        </span>
        <span className="chip cyan">{concept.kind}</span>
        <span className="label ml-auto">
          {entries.length} {entries.length === 1 ? "entry" : "entries"}
        </span>
      </div>

      <div className="mb-6 flex flex-wrap items-center gap-x-6 gap-y-2">
        {dates.length > 0 && (
          <span className="label">
            {dates.length > 1
              ? `first ${day(Math.min(...dates))} · last ${day(Math.max(...dates))}`
              : day(dates[0])}
          </span>
        )}
        <Link href={`/search?q=${encodeURIComponent(concept.name)}`} className="label">
          search transcripts →
        </Link>
        {concept.aliases.length > 0 && (
          <span className="label" style={{ whiteSpace: "normal" }}>
            also called {concept.aliases.join(", ")}
          </span>
        )}
        <span className="ml-auto">
          <MergeConcept id={id} name={concept.name} kind={concept.kind} options={others} />
        </span>
      </div>

      {entries.length > 1 && (
        <section className="panel mb-6" style={{ padding: "14px 16px 12px" }}>
          <div className="panel-hd">
            <span className="label">Entries per week</span>
          </div>
          <DayBars data={weeks} color={KIND_COLOR[concept.kind] ?? "#8A93A6"} unit="entries that week" />
        </section>
      )}

      <ul className="flex flex-col gap-2">
        {entries.map((e) => (
          <li key={e.id}>
            <Link
              href={`/entry/${e.id}`}
              className="panel flex items-center gap-4 px-3 py-2.5 transition-colors hover:border-[var(--line)]"
            >
              <span
                className="flex h-12 w-20 shrink-0 items-center justify-center overflow-hidden"
                style={{ background: "var(--panel-2)", border: "1px solid var(--line-dim)" }}
              >
                {e.thumb_uri ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={`/api/entries/${e.id}/thumb`} alt="" className="h-full w-full object-cover" />
                ) : (
                  <span className="mono" style={{ color: "var(--dim)" }}>
                    {e.kind === "audio_log" ? "◉" : "▛"}
                  </span>
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-3">
                  <span className="mono text-xs" style={{ color: "var(--amber)", letterSpacing: ".15em" }}>
                    SOL {String(e.sol).padStart(3, "0")}
                  </span>
                  <span className="truncate" style={{ color: "var(--text-bright)" }}>
                    {e.title ?? "Untitled entry"}
                  </span>
                </span>
                {e.summary && (
                  <span className="mt-0.5 block truncate text-sm" style={{ color: "var(--dim)" }}>
                    {e.summary}
                  </span>
                )}
              </span>
              <span className="label">
                {localDay(e.recorded_at)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
