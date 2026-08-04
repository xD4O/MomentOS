import Link from "next/link";
import { rl } from "@/lib/reveal";

/**
 * What is pressing, ranked by pressure rather than by date.
 *
 * The obvious version of this panel buckets by calendar week. That was tried
 * against the real board and rejected: only a small minority of active pins
 * carry a due date at all, so a "this week" column renders two rows and reads
 * as broken. Dates are not the signal here — they are barely present.
 *
 * What is present is repetition. A subject raised again and again in a week
 * and never written down is under more pressure than a note filed with a date
 * nobody meant. So there are two ranks: things with a date that is slipping,
 * and things being circled with no date at all.
 *
 * Every row says why it is here — "17d late", "3× this week". That constraint
 * is the whole design. A panel that asserts what matters without showing its
 * working is the same thing as the proactive nagging that was removed from
 * this project once already; one that shows its working can be disagreed with.
 */

export type DuePin = {
  id: string;
  text: string;
  due_on: string;
  late: number;
  mentions: number;
};
export type Circling = { id: string; name: string; n: number; last: string };
export type Backlog = { undated: number; actions: number };

function when(late: number): { label: string; tone: string } {
  if (late > 0) return { label: `${late}d late`, tone: "var(--crit)" };
  if (late === 0) return { label: "today", tone: "var(--signal)" };
  if (late === -1) return { label: "tomorrow", tone: "var(--amber)" };
  return { label: `in ${-late}d`, tone: "var(--amber)" };
}

export default function Focus({
  due,
  circling,
  backlog,
}: {
  due: DuePin[];
  circling: Circling[];
  backlog: Backlog;
}) {
  const empty = due.length === 0 && circling.length === 0;
  // The cascade continues across the bands rather than restarting, so the
  // panel deals out as one list.
  let i = 0;

  return (
    <section
      className="reveal panel warm focus"
      style={{ padding: "14px 16px 16px" }}
      key={`${due.map((d) => d.id).join()}|${circling.map((c) => c.id).join()}`}
    >
      <div className="panel-hd warm">
        <span className="label">Focus</span>
        <span className="spacer" />
        <span className="label" style={{ color: "var(--cyan)" }}>
          7-day horizon
        </span>
      </div>

      {empty && (
        <p className="rl label" style={{ whiteSpace: "normal", ...rl(i++) }}>
          Nothing dated is close and nothing is being circled. The quiet is
          real, not a gap in the data.
        </p>
      )}

      {due.map((p) => {
        const w = when(p.late);
        return (
          <Link key={p.id} href="/pins" className="rl focus-row" style={rl(i++)}>
            <span className="focus-why" style={{ color: w.tone }}>
              {w.label}
            </span>
            <span className="focus-body">
              <span className="focus-txt">{p.text}</span>
              {p.mentions > 0 && (
                <span className="focus-sub">
                  ↑{p.mentions}× this week — you keep coming back to it
                </span>
              )}
            </span>
          </Link>
        );
      })}

      {circling.length > 0 && (
        <>
          <div
            className="label focus-band"
            style={{ ...rl(i++) }}
          >
            Circling · said often, never dated
          </div>
          {circling.map((c) => (
            <Link
              key={c.id}
              href={`/catalog/${c.id}`}
              className="rl focus-row"
              style={rl(i++)}
            >
              <span className="focus-why" style={{ color: "var(--cyan)" }}>
                {c.n}× this week
              </span>
              <span className="focus-body">
                <span className="focus-txt">{c.name}</span>
                <span className="focus-sub">no date on it — last {c.last}</span>
              </span>
            </Link>
          ))}
        </>
      )}

      {(backlog.undated > 0 || backlog.actions > 0) && (
        <Link href="/pins" className="rl focus-foot" style={rl(i++)}>
          <span className="label">
            {backlog.undated} undated · {backlog.actions} action item
            {backlog.actions === 1 ? "" : "s"} extracted
          </span>
          <span className="focus-arrow">→</span>
        </Link>
      )}
    </section>
  );
}
