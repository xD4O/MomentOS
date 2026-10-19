import Link from "next/link";
import { db, USER_ID } from "@/lib/db";
import { stamp } from "@/lib/when";
import ArchiveOrbit from "@/components/ArchiveOrbit";
import { rl } from "@/lib/reveal";
import { Fragment, type ReactNode } from "react";
import { parseWidgets, type WidgetId } from "@/lib/widgets";
import Focus, {
  type DuePin,
  type Circling,
  type Backlog,
} from "@/components/Focus";

export const dynamic = "force-dynamic";

type Row = {
  id: string;
  kind: string;
  status: string;
  recorded_at: Date;
  sol: number;
  duration_s: number | null;
  title: string | null;
  summary: string | null;
  thumb_uri: string | null;
};

type Stats = {
  records: number;
  sol: number | null;
  min_sol: number | null;
  max_sol: number | null;
  logged_days: number;
  pending: number;
  errored: number;
  media_objects: number;
  spend: number;
  capsules: number;
  open_threads: number;
  widgets: string | null;
};

type Thread = { id: string; title: string; detail: string | null; age: number };
type Concept = { id: string; name: string; n: number };

const GLYPH: Record<string, string> = {
  video_log: "▛",
  audio_log: "◉",
  live_session: "◈",
};

function fmtDuration(s: number | null) {
  if (s == null) return "--:--";
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(
    Math.floor(s % 60)
  ).padStart(2, "0")}`;
}

const fmtWhen = (d: Date) => stamp(d);

function StatusChip({ status }: { status: string }) {
  if (status === "indexed") return <span className="chip dim">indexed</span>;
  if (status === "error") return <span className="chip red">error</span>;
  if (status === "created") return <span className="chip dim">awaiting upload</span>;
  return <span className="chip pulse">{status}</span>;
}

/**
 * Entries per page. The list used to load the newest 200 and run on for as
 * long as there were records, so the page grew with the journal and the
 * telemetry beside it was left behind a long way up. Ten is a sitting's
 * worth; older ones are a page turn away rather than a long scroll.
 */
const PAGE_SIZE = 10;

function pageHref(n: number) {
  return n <= 1 ? "/" : `/?page=${n}`;
}

/** Newer on the left, as the list reads newest first. */
function Pager({ page, pages }: { page: number; pages: number }) {
  return (
    <nav className="pager" aria-label="Timeline pages">
      {page > 1 ? (
        <Link className="btn" href={pageHref(page - 1)} rel="prev">
          ← Newer
        </Link>
      ) : (
        <span className="btn" aria-disabled="true">← Newer</span>
      )}
      <span className="stamp">
        Page {page} / {pages}
      </span>
      {page < pages ? (
        <Link className="btn" href={pageHref(page + 1)} rel="next">
          Older →
        </Link>
      ) : (
        <span className="btn" aria-disabled="true">Older →</span>
      )}
    </nav>
  );
}

type Then = {
  id: string;
  sol: number;
  title: string | null;
  summary: string | null;
  mood: string | null;
  ago: number;
  topics: { id: string; name: string; since: number }[];
};

export default async function Timeline({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const { page: pageParam } = await searchParams;
  const page = Math.max(1, Math.floor(Number(pageParam)) || 1);
  const [entries, statsQ, threadsQ, conceptsQ, dueQ, circlingQ, backlogQ, thenQ] =
    await Promise.all([
    db.query<Row>(
      `SELECT e.id, e.kind, e.status, e.recorded_at, e.sol, e.duration_s,
              e.title, e.summary, e.thumb_uri
         FROM entries e
        WHERE e.user_id = $1 AND e.deleted_at IS NULL AND e.archived_at IS NULL
          AND e.status <> 'sealed'
        ORDER BY e.recorded_at DESC, e.id DESC
        LIMIT $2 OFFSET $3`,
      [USER_ID, PAGE_SIZE, (page - 1) * PAGE_SIZE]
    ),
    db.query<Stats>(
      `SELECT (SELECT count(*)::int FROM entries
                WHERE user_id = $1 AND deleted_at IS NULL AND archived_at IS NULL
                  AND status <> 'sealed') AS records,
              (SELECT (current_date - journal_started_on) + 1 FROM users WHERE id = $1) AS sol,
              (SELECT min(sol) FROM entries WHERE user_id = $1 AND deleted_at IS NULL) AS min_sol,
              (SELECT max(sol) FROM entries WHERE user_id = $1 AND deleted_at IS NULL) AS max_sol,
              (SELECT count(DISTINCT recorded_at::date)::int FROM entries
                WHERE user_id = $1 AND deleted_at IS NULL) AS logged_days,
              (SELECT count(*)::int FROM entries
                WHERE user_id = $1 AND deleted_at IS NULL
                  AND status IN ('created', 'uploaded', 'transcribing')) AS pending,
              (SELECT count(*)::int FROM entries
                WHERE user_id = $1 AND deleted_at IS NULL AND status = 'error') AS errored,
              (SELECT count(*)::int FROM entries
                WHERE user_id = $1 AND deleted_at IS NULL AND media_uri IS NOT NULL) AS media_objects,
              (SELECT COALESCE(round(sum(cost_usd)::numeric, 2), 0)::float FROM entries
                WHERE user_id = $1 AND deleted_at IS NULL) AS spend,
              (SELECT count(*)::int FROM entries
                WHERE user_id = $1 AND deleted_at IS NULL AND status = 'sealed') AS capsules,
              (SELECT count(*)::int FROM threads
                WHERE user_id = $1 AND deleted_at IS NULL AND status = 'open') AS open_threads,
              (SELECT settings->>'timeline_widgets' FROM users WHERE id = $1) AS widgets`,
      [USER_ID]
    ),
    db.query<Thread>(
      `SELECT id, title, detail, (current_date - updated_at::date) AS age
         FROM threads
        WHERE user_id = $1 AND deleted_at IS NULL AND status = 'open'
        ORDER BY updated_at DESC LIMIT 4`,
      [USER_ID]
    ),
    db.query<Concept>(
      `SELECT c.id, c.name, count(*)::int AS n
         FROM concepts c
         JOIN entry_concepts ec ON ec.concept_id = c.id
         JOIN entries e ON e.id = ec.entry_id AND e.deleted_at IS NULL
        WHERE c.user_id = $1
        GROUP BY c.id, c.name
        ORDER BY n DESC, c.name
        LIMIT 5`,
      [USER_ID]
    ),
    /**
     * Dated and slipping, inside the horizon.
     *
     * The mention count is carried on the row rather than being a separate
     * band: a subject that is both overdue and the thing you keep raising is
     * one item under two pressures, not two items.
     */
    db.query<DuePin>(
      `SELECT p.id, p.text, p.due_on, (current_date - p.due_on) AS late,
              (SELECT count(DISTINCT e.id)::int
                 FROM concepts c
                 JOIN entry_concepts ec ON ec.concept_id = c.id
                 JOIN entries e ON e.id = ec.entry_id
                WHERE c.user_id = p.user_id
                  AND e.deleted_at IS NULL
                  AND e.recorded_at > now() - interval '7 days'
                  AND char_length(c.name) >= 3
                  AND position(
                        ' ' || btrim(regexp_replace(lower(c.name), '[^a-z0-9]+', ' ', 'g')) || ' '
                        IN ' ' || regexp_replace(lower(p.text), '[^a-z0-9]+', ' ', 'g') || ' '
                      ) > 0) AS mentions
         FROM pins p
        WHERE p.user_id = $1 AND p.deleted_at IS NULL AND p.status = 'active'
          AND p.due_on IS NOT NULL AND p.due_on <= current_date + 7
        ORDER BY p.due_on ASC
        LIMIT 5`,
      [USER_ID]
    ),
    /**
     * Circling: raised twice or more this week with nothing dated against it.
     *
     * The NOT EXISTS is what keeps this band honest — anything already tracked
     * with a date belongs above, and listing it twice would turn the panel
     * into a repetition of itself.
     */
    db.query<Circling>(
      `SELECT c.id, c.name, count(DISTINCT e.id)::int AS n,
              to_char(max(e.recorded_at), 'Mon DD') AS last
         FROM concepts c
         JOIN entry_concepts ec ON ec.concept_id = c.id
         JOIN entries e ON e.id = ec.entry_id
        WHERE c.user_id = $1 AND e.deleted_at IS NULL
          AND e.recorded_at > now() - interval '7 days'
          AND NOT EXISTS (
                SELECT 1 FROM pins p
                 WHERE p.user_id = $1 AND p.deleted_at IS NULL
                   AND p.status = 'active' AND p.due_on IS NOT NULL
                   AND char_length(c.name) >= 3
                   AND position(
                         ' ' || btrim(regexp_replace(lower(c.name), '[^a-z0-9]+', ' ', 'g')) || ' '
                         IN ' ' || regexp_replace(lower(p.text), '[^a-z0-9]+', ' ', 'g') || ' '
                       ) > 0)
        GROUP BY c.id, c.name
       HAVING count(DISTINCT e.id) >= 2
        ORDER BY count(DISTINCT e.id) DESC, max(e.recorded_at) DESC
        LIMIT 4`,
      [USER_ID]
    ),
    db.query<Backlog>(
      `SELECT (SELECT count(*)::int FROM pins
                WHERE user_id = $1 AND deleted_at IS NULL
                  AND status = 'active' AND due_on IS NULL) AS undated,
              (SELECT count(*)::int FROM annotations a
                 JOIN entries e ON e.id = a.entry_id
                WHERE e.user_id = $1 AND a.deleted_at IS NULL
                  AND a.type = 'action_item') AS actions`,
      [USER_ID]
    ),
    // A month ago: the entry closest to 30 days back (else to a week back),
    // with each of its topics and how often it has come up since.
    db.query<Then>(
      `WITH pick AS (
         SELECT e.id, e.sol, e.title, e.summary, e.mood, e.recorded_at,
                (current_date - e.recorded_at::date)::int AS ago
           FROM entries e
          WHERE e.user_id = $1 AND e.deleted_at IS NULL AND e.archived_at IS NULL
            AND e.status = 'indexed'
            AND (current_date - e.recorded_at::date) BETWEEN 5 AND 45
          ORDER BY ((current_date - e.recorded_at::date) BETWEEN 21 AND 45) DESC,
                   abs((current_date - e.recorded_at::date) - 30),
                   abs((current_date - e.recorded_at::date) - 7)
          LIMIT 1)
       SELECT p.*, coalesce((
         SELECT json_agg(json_build_object('id', c.id, 'name', c.name, 'since', (
                  SELECT count(*)::int FROM entry_concepts ec2
                    JOIN entries e2 ON e2.id = ec2.entry_id AND e2.deleted_at IS NULL
                   WHERE ec2.concept_id = c.id AND e2.recorded_at > p.recorded_at))
                ORDER BY ec.salience DESC)
           FROM entry_concepts ec JOIN concepts c ON c.id = ec.concept_id
          WHERE ec.entry_id = p.id), '[]') AS topics
       FROM pick p`,
      [USER_ID]
    ),
  ]);

  const rows = entries.rows;
  const s = statsQ.rows[0];
  const threads = threadsQ.rows;
  const concepts = conceptsQ.rows;
  const topN = concepts[0]?.n ?? 1;
  const pages = Math.max(1, Math.ceil((s?.records ?? 0) / PAGE_SIZE));
  const coverage = s?.sol ? Math.round((s.logged_days / s.sol) * 100) : 0;

  /**
   * The sidebar's panels, keyed so the stored arrangement can order them.
   * Rendering is a lookup rather than a fixed sequence — see lib/widgets.
   */
  const widgets = parseWidgets(s?.widgets);

  const panels: Record<WidgetId, ReactNode> = {
    focus: (
    <Focus
      due={dueQ.rows}
      circling={circlingQ.rows}
      backlog={backlogQ.rows[0] ?? { undated: 0, actions: 0 }}
    />
    ),
    orbit: (
    <section className="panel" style={{ padding: "14px 16px 16px" }}>
      <div className="panel-hd">
        <span className="label">Archive orbit</span>
        <span className="spacer" />
        <span className="label" style={{ color: "var(--cyan)" }}>
          {s?.records ?? 0} rec
        </span>
      </div>
      <ArchiveOrbit records={s?.records ?? 0} />
      <div className="kv">
        <span className="label">Period covered</span>
        <span className="v">{s?.sol ?? 0}d</span>
      </div>
      <div className="kv">
        <span className="label">Coverage</span>
        <span className="v ice">{coverage}%</span>
      </div>
      <div className="meter" style={{ marginTop: 6 }}>
        <i style={{ width: `${Math.min(100, coverage)}%` }} />
      </div>
    </section>
    ),
    systems: (
    <section className="panel" style={{ padding: "14px 16px 16px" }}>
      <div className="panel-hd">
        <span className="label">Systems</span>
      </div>
      <div className="kv">
        <span className="label">Transcription</span>
        {s?.errored ? (
          <span className="v crit">{s.errored} failed</span>
        ) : (
          <span className="v ok">Nominal</span>
        )}
      </div>
      <div className="kv">
        <span className="label">Indexing queue</span>
        {s?.pending ? (
          <span className="v sig">{s.pending} pending</span>
        ) : (
          <span className="v">Clear</span>
        )}
      </div>
      <div className="kv">
        <span className="label">Media objects</span>
        <span className="v">{s?.media_objects ?? 0}</span>
      </div>
      <div className="kv">
        <span className="label">Agent spend</span>
        <span className="v">${(s?.spend ?? 0).toFixed(2)}</span>
      </div>
    </section>
    ),
    then: (() => {
      const t = thenQ.rows[0];
      if (!t) return null;
      const kept = t.topics.filter((c) => c.since > 0);
      const dropped = t.topics.filter((c) => c.since === 0);
      return (
        <section className="panel then" style={{ padding: "14px 16px 16px" }}>
          <div className="panel-hd">
            <span className="label">{t.ago >= 21 ? "A month ago" : "A week ago"}</span>
            <span className="spacer" />
            <span className="label">
              {t.ago} days · SOL {String(t.sol).padStart(3, "0")}
            </span>
          </div>
          <Link href={`/entry/${t.id}`} className="then-entry">
            <span className="nm">{t.title ?? "Untitled entry"}</span>
            {t.summary && <span className="why">{t.summary}</span>}
          </Link>
          {kept.length > 0 && (
            <p className="then-topics">
              <span className="label">Still coming up</span>{" "}
              {kept.map((c, i) => (
                <Fragment key={c.id}>
                  {i > 0 && ", "}
                  <Link href={`/catalog/${c.id}`}>{c.name}</Link>
                  <span className="label"> ×{c.since}</span>
                </Fragment>
              ))}
            </p>
          )}
          {dropped.length > 0 && (
            <p className="then-topics">
              <span className="label">Not since</span>{" "}
              {dropped.map((c, i) => (
                <Fragment key={c.id}>
                  {i > 0 && ", "}
                  <Link href={`/catalog/${c.id}`}>{c.name}</Link>
                </Fragment>
              ))}
            </p>
          )}
        </section>
      );
    })(),
    threads: (
    <section
      className="reveal panel"
      style={{ padding: "14px 16px 16px" }}
      key={threads[0]?.id ?? "none"}
    >
      <div className="panel-hd">
        <span className="label">Open threads</span>
        <span className="spacer" />
        <span className="label">{s?.open_threads ?? 0} active</span>
      </div>

      {threads.length === 0 && (
        <p className="label" style={{ whiteSpace: "normal", paddingBottom: 8 }}>
          No open loops. The agent opens one when you leave something unfinished.
        </p>
      )}
      {threads.map((t, i) => (
        <Link key={t.id} href="/profile" className="rl thread" style={rl(i)}>
          <span className="top">
            <span className="nm">{t.title}</span>
            <span className="ct">{t.age}d</span>
          </span>
          {t.detail && <span className="why">{t.detail}</span>}
        </Link>
      ))}

      {concepts.length > 0 && (
        <>
          <div
            className="label"
            style={{ paddingTop: 12, marginTop: 4, borderTop: "1px solid var(--hair)" }}
          >
            Recurring
          </div>
          {concepts.map((c, i) => (
            <Link
              key={c.id}
              href={`/catalog/${c.id}`}
              className="rl thread"
              style={rl(threads.length + i)}
            >
              <span className="top">
                <span className="nm">{c.name}</span>
                <span className="ct">{c.n}</span>
              </span>
              <span className="meter">
                <i style={{ width: `${Math.round((c.n / topN) * 100)}%` }} />
              </span>
            </Link>
          ))}
        </>
      )}
    </section>
    ),
  };

  return (
    <div className="stage-pad">
      <div className="view-hd">
        <h1>Mission Timeline</h1>
        <span className="sub">
          {s?.records ?? 0} record{s?.records === 1 ? "" : "s"} on file
          {s?.min_sol != null && s?.max_sol != null && (
            <> · Sol {String(s.min_sol).padStart(3, "0")} → Sol {String(s.max_sol).padStart(3, "0")}</>
          )}
        </span>
        <span className="spacer" />
        {!!s?.capsules && (
          <span className="chip cyan">
            ◍ {s.capsules} capsule{s.capsules > 1 ? "s" : ""} in transit
          </span>
        )}
        <a className="btn" href="/api/export">
          ↓ Export archive
        </a>
      </div>

      <div className="split">
        {rows.length === 0 && page > 1 ? (
          <div className="panel flex flex-col items-center gap-5 px-6 py-16 text-center">
            <p style={{ color: "var(--dim)" }}>
              Page {page} is past the end of the log — there are {pages} page
              {pages === 1 ? "" : "s"}.
            </p>
            <Link className="btn" href="/">
              ← Newest entries
            </Link>
          </div>
        ) : rows.length === 0 ? (
          <div className="panel flex flex-col items-center gap-5 px-6 py-16 text-center">
            <p className="mono" style={{ color: "var(--text-bright)", letterSpacing: ".1em" }}>
              NO ENTRIES ON RECORD
            </p>
            <p style={{ color: "var(--dim)", maxWidth: "42ch" }}>
              The log is empty. Record your first entry — one honest minute is
              enough to start the mission.
            </p>
            <Link className="btn" href="/record">
              ● Begin Entry 001
            </Link>
          </div>
        ) : (
          <div
            className="reveal panel"
            style={{ padding: "4px 16px 6px" }}
            key={rows[0]?.id ?? "none"}
          >
            {rows.map((e, i) => (
              <Link key={e.id} href={`/entry/${e.id}`} className="rl rec" style={rl(i)}>
                <span className="rec-tick">
                  <span className="bar" />
                  <span className="rec-sol">{String(e.sol).padStart(3, "0")}</span>
                </span>

                <span className={`plate k-${e.kind}`}>
                  {e.thumb_uri ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={`/api/entries/${e.id}/thumb`} alt="" />
                  ) : (
                    <span className="glyph">{GLYPH[e.kind] ?? "▛"}</span>
                  )}
                </span>

                <span className="rec-body">
                  <span className="rec-title">{e.title ?? "Untitled entry"}</span>
                  {e.summary && <span className="rec-snip">{e.summary}</span>}
                </span>

                <span className="rec-meta">
                  <span className="stamp">{fmtWhen(new Date(e.recorded_at))}</span>
                  <span className="stamp dur">{fmtDuration(e.duration_s)}</span>
                  <StatusChip status={e.status} />
                </span>
              </Link>
            ))}
            {pages > 1 && <Pager page={page} pages={pages} />}
          </div>
        )}

        <aside className="tel">
          {widgets.map((w) => (
            <Fragment key={w}>{panels[w]}</Fragment>
          ))}
        </aside>
      </div>
    </div>
  );
}
