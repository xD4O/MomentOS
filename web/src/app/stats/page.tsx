import { db, USER_ID } from "@/lib/db";
import { CalendarHeat, DayBars, HBars, HourHeat, TrendDots } from "@/components/charts";
import { CHART } from "@/lib/mood";
import { followThrough, type Pin, type Said } from "@/lib/followThrough";
import PinIt from "@/components/PinIt";

export const dynamic = "force-dynamic";

/**
 * Telemetry, over the whole journal rather than the last thirty days.
 *
 * Thirty days of a journal kept every second or third day was two thin bars
 * and a blank half-screen, under a large "0 day streak". Streaks score daily
 * practice, which this journal is not; rhythm is measured in weeks instead,
 * and gaps are shown as empty squares rather than as a reset counter.
 */

/** Heatmaps and weekly charts stop at a year so the page does not grow without end. */
const MAX_WEEKS = 53;

type Day = { day: string; entries: number; minutes: number; future: boolean };
type Week = { week: string; entries: number; minutes: number };

export default async function StatsPage() {
  const [daysQ, weeksQ, hoursQ, affectQ, affectWeeksQ, moodsQ, tiles, topConcepts, saidQ, pinsQ] =
    await Promise.all([
      // Monday of the start week through Sunday of this one, so the calendar
      // is whole columns.
      db.query<Day>(
        `WITH span AS (
           SELECT greatest(date_trunc('week', u.journal_started_on)::date,
                           date_trunc('week', current_date)::date - ($2::int - 1) * 7) AS a,
                  date_trunc('week', current_date)::date + 6 AS b
             FROM users u WHERE u.id = $1)
         SELECT g.d::date::text AS day,
                count(e.id)::int AS entries,
                COALESCE(round((sum(e.duration_s) / 60.0)::numeric))::int AS minutes,
                g.d::date > current_date AS future
           FROM span, generate_series(span.a, span.b, '1 day') g(d)
           LEFT JOIN entries e ON e.user_id = $1 AND e.deleted_at IS NULL
                AND e.status <> 'sealed' AND e.recorded_at::date = g.d::date
          GROUP BY g.d ORDER BY g.d`,
        [USER_ID, MAX_WEEKS]
      ),
      db.query<Week>(
        `WITH span AS (
           SELECT greatest(date_trunc('week', u.journal_started_on)::date,
                           date_trunc('week', current_date)::date - ($2::int - 1) * 7) AS a
             FROM users u WHERE u.id = $1)
         SELECT g.w::date::text AS week,
                count(e.id)::int AS entries,
                COALESCE(round((sum(e.duration_s) / 60.0)::numeric))::int AS minutes
           FROM span, generate_series(span.a, date_trunc('week', current_date)::date, '7 days') g(w)
           LEFT JOIN entries e ON e.user_id = $1 AND e.deleted_at IS NULL
                AND e.status <> 'sealed'
                AND date_trunc('week', e.recorded_at)::date = g.w::date
          GROUP BY g.w ORDER BY g.w`,
        [USER_ID, MAX_WEEKS]
      ),
      db.query<{ dow: number; hour: number; n: number }>(
        `SELECT extract(isodow FROM recorded_at)::int AS dow,
                extract(hour FROM recorded_at)::int AS hour,
                count(*)::int AS n
           FROM entries
          WHERE user_id = $1 AND deleted_at IS NULL AND status <> 'sealed'
          GROUP BY 1, 2`,
        [USER_ID]
      ),
      db.query<{ t: Date; valence: number; energy: number; mood: string | null; title: string | null }>(
        `SELECT recorded_at AS t, valence, energy, mood, title
           FROM entries
          WHERE user_id = $1 AND deleted_at IS NULL AND valence IS NOT NULL
          ORDER BY recorded_at`,
        [USER_ID]
      ),
      db.query<{ t: Date; valence: number; energy: number; n: number }>(
        `SELECT date_trunc('week', recorded_at) + interval '3 days 12 hours' AS t,
                avg(valence)::float AS valence, avg(energy)::float AS energy,
                count(*)::int AS n
           FROM entries
          WHERE user_id = $1 AND deleted_at IS NULL AND valence IS NOT NULL
          GROUP BY date_trunc('week', recorded_at) ORDER BY 1`,
        [USER_ID]
      ),
      db.query<{ mood: string; n: number }>(
        `SELECT mood, count(*)::int AS n FROM entries
          WHERE user_id = $1 AND deleted_at IS NULL AND affect_at IS NOT NULL
            AND mood IS NOT NULL
          GROUP BY mood ORDER BY n DESC, mood LIMIT 8`,
        [USER_ID]
      ),
      db.query(
        `SELECT (SELECT (current_date - journal_started_on) + 1 FROM users WHERE id = $1) AS sol,
                (SELECT count(*)::int FROM entries WHERE user_id = $1 AND deleted_at IS NULL) AS entries,
                (SELECT COALESCE(round(sum(duration_s) / 60.0)::int, 0) FROM entries
                   WHERE user_id = $1 AND deleted_at IS NULL) AS minutes,
                (SELECT count(*)::int FROM concepts WHERE user_id = $1) AS concepts,
                (SELECT COALESCE(round(sum(cost_usd)::numeric, 2), 0)::float FROM entries
                   WHERE user_id = $1 AND deleted_at IS NULL) AS cost,
                (SELECT count(*)::int FROM entries
                   WHERE user_id = $1 AND deleted_at IS NULL AND status = 'indexed'
                     AND affect_at IS NULL) AS unscored`,
        [USER_ID]
      ),
      db.query(
        `SELECT c.id, c.name, count(*)::int AS n
           FROM concepts c JOIN entry_concepts ec ON ec.concept_id = c.id
           JOIN entries e ON e.id = ec.entry_id AND e.deleted_at IS NULL
          WHERE c.user_id = $1
          GROUP BY c.id ORDER BY n DESC, c.name LIMIT 8`,
        [USER_ID]
      ),
      db.query(
        `SELECT a.id, a.label, a.entry_id, e.recorded_at, a.t_start
           FROM annotations a JOIN entries e ON e.id = a.entry_id
          WHERE e.user_id = $1 AND e.deleted_at IS NULL AND a.deleted_at IS NULL
            AND a.type = 'action_item'`,
        [USER_ID]
      ),
      db.query(
        `SELECT id, text, status, source_entry_id, created_at, updated_at, due_on::text
           FROM pins WHERE user_id = $1 AND deleted_at IS NULL`,
        [USER_ID]
      ),
    ]);

  const ft = followThrough(
    saidQ.rows.map(
      (r): Said => ({ id: r.id, label: r.label, entryId: r.entry_id, at: new Date(r.recorded_at), t: r.t_start })
    ),
    pinsQ.rows.map(
      (r): Pin => ({
        id: r.id,
        text: r.text,
        status: r.status,
        entryId: r.source_entry_id,
        createdAt: new Date(r.created_at),
        updatedAt: new Date(r.updated_at),
        dueOn: r.due_on,
      })
    )
  );

  const days = daysQ.rows;
  const weeks = weeksQ.rows;
  const t = tiles.rows[0];

  // Rhythm: weeks with at least one entry among the last four, this one
  // included. It forgives a quiet week, which a daily streak never does.
  const last4 = weeks.slice(-4);
  const activeLast4 = last4.filter((w) => w.entries > 0).length;
  const activeWeeks = weeks.filter((w) => w.entries > 0).length;
  const perWeek = weeks.length ? t.entries / weeks.length : 0;

  const tileData = [
    { v: `SOL ${String(t.sol).padStart(3, "0")}`, l: "mission day", tone: "" },
    { v: `${activeLast4} / ${last4.length}`, l: "weeks active · last 4", tone: " sig" },
    { v: perWeek.toFixed(1), l: "entries per week", tone: "" },
    { v: String(t.entries), l: "entries", tone: "" },
    { v: `${t.minutes}m`, l: "logged time", tone: " ice" },
    { v: `$${t.cost.toFixed(2)}`, l: "session spend", tone: "" },
  ];

  const busiest = [...hoursQ.rows].sort((a, b) => b.n - a.n)[0];
  const byDow = [1, 2, 3, 4, 5, 6, 7].map((d) => ({
    d,
    n: hoursQ.rows.filter((c) => c.dow === d).reduce((s, c) => s + c.n, 0),
  }));
  const topDow = [...byDow].sort((a, b) => b.n - a.n).slice(0, 3).filter((x) => x.n > 0);
  const DOWN = ["", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays", "Sundays"];
  const evening = hoursQ.rows.filter((c) => c.hour >= 18 || c.hour < 3).reduce((s, c) => s + c.n, 0);
  const total = hoursQ.rows.reduce((s, c) => s + c.n, 0);

  const fmtDay = (d: Date) =>
    d.toLocaleDateString("en", { month: "short", day: "numeric" });
  const affectPoints = (key: "valence" | "energy") =>
    affectQ.rows.map((r) => ({
      t: new Date(r.t).getTime(),
      v: r[key],
      label: `${r.title ?? "Untitled"}\n${fmtDay(new Date(r.t))} · ${r.mood ?? ""} · ${
        key === "valence" ? `positivity ${r.valence > 0 ? "+" : ""}${r.valence}` : `energy ${r.energy}/5`
      }`,
    }));
  const affectWeeks = (key: "valence" | "energy") =>
    affectWeeksQ.rows.map((w) => ({ t: new Date(w.t).getTime(), v: w[key], n: w.n }));

  return (
    <div className="stage-pad">
      <div className="view-hd">
        <h1>Mission Stats</h1>
        <span className="label">
          whole journal · {activeWeeks} of {weeks.length} weeks active
        </span>
      </div>

      <div className="tiles">
        {tileData.map((x) => (
          <div key={x.l} className="panel tile">
            <div className={`v${x.tone}`}>{x.v}</div>
            <div className="label k">{x.l}</div>
          </div>
        ))}
      </div>

      <div className="chart-row">
        <section className="panel" style={{ padding: "14px 16px 16px", gridColumn: "1 / -1" }}>
          <div className="label mb-3" style={{ color: "var(--amber)" }}>
            Every day since Sol 001
          </div>
          <CalendarHeat days={days} color={CHART.cyan} />
        </section>

<div className="chart-pair">
        <section className="panel" style={{ padding: "14px 16px 16px" }}>
          <div className="label mb-3" style={{ color: "var(--amber)" }}>
            Entries per week
          </div>
          <DayBars
            data={weeks.map((w) => ({ day: w.week, value: w.entries }))}
            color={CHART.amber}
            unit="entries · week of"
          />
        </section>

        <section className="panel" style={{ padding: "14px 16px 16px" }}>
          <div className="label mb-3" style={{ color: "var(--amber)" }}>
            Minutes logged per week
          </div>
          <DayBars
            data={weeks.map((w) => ({ day: w.week, value: w.minutes }))}
            color={CHART.cyan}
            unit="min · week of"
          />
        </section>
        </div>

        <section className="panel" style={{ padding: "14px 16px 16px", gridColumn: "1 / -1" }}>
          <div className="label mb-1" style={{ color: "var(--amber)" }}>
            Follow-through
          </div>
          <p className="mb-4 text-sm" style={{ color: "var(--dim)" }}>
            {ft.said > 0 && (
              <>
                {`${ft.tracked} of ${ft.said} things you said you'd do became reminders · `}
              </>
            )}
            {ft.pins.done} done, {ft.pins.active} open
            {ft.medianDaysToDone != null && <> · usually about {Math.max(1, Math.round(ft.medianDaysToDone))} days from pinned to done</>}
            {ft.pins.overdue > 0 && <> · <span style={{ color: "var(--red, #E5484D)" }}>{ft.pins.overdue} overdue</span></>}
          </p>
          <div className="chart-pair">
            <div>
              <div className="label mb-2">Said, never pinned</div>
              {ft.unpinned.length === 0 ? (
                <p className="text-sm" style={{ color: "var(--dim)" }}>Everything you said you&apos;d do is tracked.</p>
              ) : (
                <ul className="ft-list">
                  {ft.unpinned.slice(0, 6).map((u) => (
                    <li key={u.entryId + u.label}>
                      <a href={`/entry/${u.entryId}${u.t != null ? `?t=${Math.floor(u.t)}` : ""}`}>
                        {u.label}
                      </a>
                      <span className="stamp">
                        {u.times > 1 && <span className="chip cyan">said {u.times}×</span>}{" "}
                        {u.last.toLocaleDateString("en", { month: "short", day: "numeric" })}
                      </span>
                      <PinIt text={u.label} entryId={u.entryId} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <div className="label mb-2">Open the longest</div>
              <ul className="ft-list">
                {ft.oldestOpen.slice(0, 6).map((o) => (
                  <li key={o.id}>
                    <a href="/pins">{o.text}</a>
                    <span className="stamp">
                      {o.overdueBy != null && <span className="chip red">{o.overdueBy}d overdue</span>}{" "}
                      {o.days} days
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        <section className="panel" style={{ padding: "14px 16px 16px", gridColumn: "1 / -1" }}>
          <div className="label mb-1" style={{ color: "var(--amber)" }}>
            When you log
          </div>
          {total > 0 && (
            <p className="mb-3 text-sm" style={{ color: "var(--dim)" }}>
              Mostly {topDow.map((x) => DOWN[x.d]).join(", ")}
              {" · "}
              {Math.round((evening / total) * 100)}% after 6 pm
              {busiest && <> · busiest hour {busiest.hour === 0 ? "12 am" : busiest.hour < 12 ? `${busiest.hour} am` : busiest.hour === 12 ? "12 pm" : `${busiest.hour - 12} pm`}</>}
            </p>
          )}
          <HourHeat cells={hoursQ.rows} color={CHART.violet} />
        </section>

<div className="chart-pair">
        <section className="panel" style={{ padding: "14px 16px 16px" }}>
          <div className="label mb-3" style={{ color: "var(--amber)" }}>
            How you sounded · positivity
          </div>
          <TrendDots
            points={affectPoints("valence")}
            weeks={affectWeeks("valence")}
            min={-2}
            max={2}
            color={CHART.cyan}
            ticks={[[2, "good"], [0, "even"], [-2, "low"]]}
          />
        </section>

        <section className="panel" style={{ padding: "14px 16px 16px" }}>
          <div className="label mb-3" style={{ color: "var(--amber)" }}>
            How you sounded · energy
          </div>
          <TrendDots
            points={affectPoints("energy")}
            weeks={affectWeeks("energy")}
            min={1}
            max={5}
            color={CHART.amber}
            ticks={[[5, "high"], [3, "ordinary"], [1, "drained"]]}
          />
        </section>
        </div>

<div className="chart-pair">
        <section className="panel" style={{ padding: "14px 16px 16px" }}>
          <div className="label mb-3" style={{ color: "var(--amber)" }}>
            Words for it
          </div>
          <HBars
            data={moodsQ.rows.map((m) => ({ label: m.mood, value: m.n }))}
            color={CHART.green}
          />
          <p className="label mt-3" style={{ color: "var(--dim)", fontSize: ".58rem" }}>
            Read from your own words only, not the assistant&apos;s
            {t.unscored > 0 && <> · {t.unscored} entr{t.unscored === 1 ? "y" : "ies"} still being read</>}
          </p>
        </section>

        <section className="panel" style={{ padding: "14px 16px 16px" }}>
          <div className="label mb-3" style={{ color: "var(--amber)" }}>
            What the log keeps returning to
          </div>
          <HBars
            data={topConcepts.rows.map((c) => ({
              label: c.name,
              value: c.n,
              href: `/catalog/${c.id}`,
            }))}
            color={CHART.violet}
            onClickHref
          />
        </section>
        </div>
      </div>

      <details className="mt-6">
        <summary className="label" style={{ cursor: "pointer" }}>
          data table
        </summary>
        <div className="tablewrap mt-2" style={{ overflowX: "auto" }}>
          <table style={{ borderCollapse: "collapse", fontSize: ".82rem" }}>
            <thead>
              <tr>
                {["week of", "entries", "minutes", "positivity", "energy"].map((h) => (
                  <th key={h} className="label px-3 py-1 text-left">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...weeks].reverse().map((w) => {
                const a = affectWeeksQ.rows.find(
                  (x) => new Date(x.t).toISOString().slice(0, 10) >= w.week &&
                    new Date(x.t).getTime() - new Date(`${w.week}T00:00:00`).getTime() < 7 * 864e5
                );
                return (
                  <tr key={w.week}>
                    <td className="mono px-3 py-0.5" style={{ color: "var(--dim)" }}>{w.week}</td>
                    <td className="mono px-3 py-0.5">{w.entries}</td>
                    <td className="mono px-3 py-0.5">{w.minutes}</td>
                    <td className="mono px-3 py-0.5">{a ? a.valence.toFixed(1) : "—"}</td>
                    <td className="mono px-3 py-0.5">{a ? a.energy.toFixed(1) : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
