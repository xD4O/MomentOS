import { db, USER_ID } from "@/lib/db";

export const dynamic = "force-dynamic";

/**
 * One row per completed week, opened one at a time.
 *
 * It used to be every week in full, stacked, each with its own video player:
 * fifteen weeks made a page you scrolled for a minute to reach July. A week's
 * numbers fit on its row, so the list can be scanned for the week worth
 * opening; the newest is open to begin with.
 */

type Debrief = {
  week_start: string;
  week_end: string;
  summary: string | null;
  highlights: string[] | null;
  patterns: string | null;
  changes: string | null;
  mood: string | null;
  entry_count: number;
  mission_week: number;
  recap_uri: string | null;
  spend: number;
  minutes: number;
  valence: number | null;
  energy: number | null;
  pinned: number;
  done: number;
};

const fmtRange = (a: string, b: string) => {
  const d = (s: string) => new Date(`${s}T12:00:00`);
  const sameMonth = a.slice(0, 7) === b.slice(0, 7);
  const left = d(a).toLocaleDateString("en", { month: "short", day: "numeric" });
  const right = d(b).toLocaleDateString("en", sameMonth ? { day: "numeric" } : { month: "short", day: "numeric" });
  return `${left} – ${right}`;
};

function Valence({ v }: { v: number | null }) {
  if (v == null) return null;
  const word = v >= 0.75 ? "good" : v <= -0.75 ? "low" : v < -0.25 ? "dipped" : "even";
  const tone = word === "good" ? "cyan" : word === "even" ? "dim" : "red";
  return <span className={`chip ${tone}`} title={`positivity ${v.toFixed(1)} on −2…2`}>{word}</span>;
}

export default async function DebriefsPage() {
  const { rows } = await db.query<Debrief>(
    `SELECT w.week_start::text, (w.week_start + 6)::text AS week_end,
            w.summary, w.highlights, w.patterns, w.changes, w.mood, w.entry_count,
            w.recap_uri,
            coalesce(round(sum(e.cost_usd)::numeric, 2), 0)::float AS spend,
            coalesce(round(sum(e.duration_s) / 60.0), 0)::int AS minutes,
            avg(e.valence)::float AS valence,
            avg(e.energy)::float AS energy,
            (SELECT count(*)::int FROM pins p
              WHERE p.user_id = w.user_id AND p.deleted_at IS NULL
                AND date_trunc('week', p.created_at)::date = w.week_start) AS pinned,
            (SELECT count(*)::int FROM pins p
              WHERE p.user_id = w.user_id AND p.deleted_at IS NULL AND p.status = 'done'
                AND date_trunc('week', p.updated_at)::date = w.week_start) AS done,
            ((w.week_start - date_trunc('week', u.journal_started_on)::date) / 7 + 1)::int
              AS mission_week
       FROM weekly_summaries w
       JOIN users u ON u.id = w.user_id
       LEFT JOIN entries e ON e.user_id = w.user_id AND e.deleted_at IS NULL
            AND date_trunc('week', e.recorded_at)::date = w.week_start
      WHERE w.user_id = $1
      GROUP BY w.user_id, w.week_start, u.journal_started_on
      ORDER BY w.week_start DESC
      LIMIT 52`,
    [USER_ID]
  );

  return (
    <div className="stage-pad">
      <div className="view-hd">
        <h1>Mission Debriefs</h1>
        <span className="label">one per completed week</span>
      </div>

      {rows.length === 0 && (
        <div className="panel px-6 py-12 text-center">
          <p className="mono" style={{ color: "var(--text-bright)", letterSpacing: ".1em" }}>
            NO COMPLETED WEEKS ON RECORD
          </p>
          <p className="mt-3" style={{ color: "var(--dim)", maxWidth: "48ch", margin: "0 auto" }}>
            The first debrief compiles automatically once your first full
            mission week (Monday–Sunday) is behind you.
          </p>
        </div>
      )}

      <div className="panel debrief-list">
        {rows.map((w, i) => (
          <details key={w.week_start} className="debrief" open={i === 0}>
            <summary>
              <span className="db-wk">W{String(w.mission_week).padStart(2, "0")}</span>
              <span className="db-range">{fmtRange(w.week_start, w.week_end)}</span>
              <span className="db-lede">{w.summary?.split(/(?<=[.!?])\s/)[0] ?? "—"}</span>
              <span className="db-nums">
                <span>{w.entry_count} entr{w.entry_count === 1 ? "y" : "ies"}</span>
                <span>{w.minutes} min</span>
                {w.pinned > 0 && <span>{w.pinned} pinned</span>}
                {w.done > 0 && <span>{w.done} done</span>}
                <Valence v={w.valence} />
              </span>
            </summary>

            <div className="db-body">
              {w.summary && <p className="db-summary">{w.summary}</p>}

              {!!w.highlights?.length && (
                <ul className="mt-3 flex flex-col gap-1">
                  {w.highlights.map((h, k) => (
                    <li key={k} className="hl">
                      <span className="gx">▸</span>
                      <span className="t">{h}</span>
                    </li>
                  ))}
                </ul>
              )}

              {w.changes && (
                <p className="patterns mt-3">
                  <span className="label mr-2" style={{ color: "var(--cyan)" }}>Changed</span>
                  {w.changes}
                </p>
              )}
              {w.patterns && (
                <p className="patterns mt-2">
                  <span className="label mr-2" style={{ color: "var(--amber)" }}>Noticed</span>
                  {w.patterns}
                </p>
              )}

              <p className="label mt-3">
                {w.mood && <>mood {w.mood} · </>}
                {w.energy != null && <>energy {w.energy.toFixed(1)}/5 · </>}
                {w.done} reminders done, {w.pinned} added
                {w.spend > 0 && <> · ≈${w.spend.toFixed(2)} agent time</>}
              </p>

              {w.recap_uri && (
                <div className="mt-3 overflow-hidden" style={{ border: "1px solid var(--line-dim)", maxWidth: 640 }}>
                  <video
                    src={`/api/recaps/${w.week_start}`}
                    controls
                    playsInline
                    preload="none"
                    className="w-full"
                    style={{ maxHeight: 360, background: "#000" }}
                  />
                </div>
              )}
            </div>
          </details>
        ))}
      </div>
    </div>
  );
}
