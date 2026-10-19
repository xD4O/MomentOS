"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";

type Evidence = { entry_id: string; t: number | null; quote: string; day: string };
type Note = {
  id: string;
  week_start: string;
  status: "requested" | "ready" | "failed";
  tone: "direct" | "gentle";
  observation: string | null;
  experiment: string | null;
  checkin: string | null;
  model_outcome: string | null;
  user_outcome: string | null;
  evidence: Evidence[];
};
type Aim = { id: string; text: string };
type Data = { aims: Aim[]; tone: "direct" | "gentle"; notes: Note[] };

const OUTCOME_LABEL: Record<string, string> = { done: "did it", partly: "partly", not: "didn't", skip: "skip" };

const week = (d: string) =>
  `Week of ${new Date(`${d}T12:00:00`).toLocaleDateString("en", { month: "short", day: "numeric" })}`;

const fetchCoach = async (): Promise<Data> => (await fetch("/api/coach", { cache: "no-store" })).json();

const post = (body: object) =>
  fetch("/api/coach", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** One quoted moment, linked to where it was said. */
function Quote({ e }: { e: Evidence }) {
  return (
    <Link href={`/entry/${e.entry_id}${e.t != null ? `?t=${Math.floor(e.t)}` : ""}`} className="coach-quote">
      <span className="label">{e.day}</span> “{e.quote.length > 220 ? `${e.quote.slice(0, 220)}…` : e.quote}”
    </Link>
  );
}

function NoteCard({ n, latest, onOutcome }: { n: Note; latest: boolean; onOutcome: (o: string) => void }) {
  if (n.status === "requested")
    return (
      <section className="panel coach-note">
        <p className="label pulse">Reading your entries and writing this week&apos;s note… about a minute.</p>
      </section>
    );
  if (n.status === "failed")
    return (
      <section className="panel coach-note">
        <p className="label" style={{ whiteSpace: "normal" }}>{n.observation ?? "This note could not be written."}</p>
      </section>
    );
  return (
    <section className={`panel coach-note${latest ? " latest" : ""}`}>
      <div className="panel-hd">
        <span className="label">{week(n.week_start)}</span>
        <span className="spacer" />
        <span className="label">{n.tone}</span>
      </div>
      {n.checkin && (
        <p className="coach-checkin">
          <span className="label mr-2">Last week</span>
          {n.checkin}
        </p>
      )}
      <p className="coach-obs">{n.observation}</p>
      {n.evidence.length > 0 && (
        <div className="coach-evidence">
          {n.evidence.map((e, i) => <Quote key={i} e={e} />)}
        </div>
      )}
      {n.experiment && (
        <div className="coach-exp">
          <span className="label">{latest ? "This week, try" : "The experiment"}</span>
          <p>{n.experiment}</p>
          <div className="flex flex-wrap items-center gap-2">
            <span className="label">How did it go?</span>
            {Object.entries(OUTCOME_LABEL).map(([k, label]) => (
              <button
                key={k}
                className={`chip ${n.user_outcome === k ? "cyan" : "dim"}`}
                style={{ cursor: "pointer", background: "none" }}
                aria-pressed={n.user_outcome === k}
                onClick={() => onOutcome(k)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

export default function CoachPage() {
  const [data, setData] = useState<Data | null>(null);
  const [newAim, setNewAim] = useState("");
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);

  const load = useCallback(async () => setData(await fetchCoach()), []);

  useEffect(() => {
    let live = true;
    fetchCoach().then((d) => live && setData(d));
    return () => {
      live = false;
    };
  }, []);

  // While a note is being written, check back every few seconds.
  const writing = data?.notes.some((n) => n.status === "requested");
  useEffect(() => {
    if (!writing) return;
    const t = setInterval(() => fetchCoach().then(setData), 4000);
    return () => clearInterval(t);
  }, [writing]);

  const act = async (body: object) => {
    await post(body);
    await load();
  };

  if (!data) return <div className="stage-pad"><p className="label">Loading…</p></div>;
  const [latest, ...older] = data.notes;

  return (
    <div className="stage-pad">
      <div className="view-hd">
        <h1>Coach</h1>
        <span className="label">one note a week, from your own words, toward your aims</span>
        <span className="ml-auto flex items-center gap-2">
          {(["direct", "gentle"] as const).map((t) => (
            <button
              key={t}
              className={`chip ${data.tone === t ? "cyan" : "dim"}`}
              style={{ cursor: "pointer", background: "none" }}
              aria-pressed={data.tone === t}
              onClick={() => act({ action: "tone", tone: t })}
            >
              {t}
            </button>
          ))}
          <button className="btn" disabled={writing} onClick={() => act({ action: "run" })}>
            {writing ? "writing…" : "write this week's note"}
          </button>
        </span>
      </div>

      <div className="coach-grid">
        <div className="flex flex-col gap-4">
          {latest ? (
            <NoteCard n={latest} latest onOutcome={(o) => act({ action: "outcome", id: latest.id, outcome: o })} />
          ) : (
            <section className="panel coach-note">
              <p style={{ color: "var(--dim)" }}>
                No notes yet. The first one is written after your first full week with aims set, or now with
                “write this week&apos;s note”.
              </p>
            </section>
          )}
          {older.length > 0 && (
            <details className="panel coach-history">
              <summary className="panel-hd" style={{ cursor: "pointer" }}>
                <span className="label">Earlier notes · {older.length}</span>
              </summary>
              <div className="flex flex-col gap-3 py-2">
                {older.map((n) => (
                  <NoteCard key={n.id} n={n} latest={false} onOutcome={(o) => act({ action: "outcome", id: n.id, outcome: o })} />
                ))}
              </div>
            </details>
          )}
        </div>

        <aside className="flex flex-col gap-4">
          <section className="panel" style={{ padding: "14px 16px 16px" }}>
            <div className="panel-hd">
              <span className="label">Your aims</span>
              <span className="spacer" />
              <span className="label">{data.aims.length}</span>
            </div>
            <ul className="coach-aims">
              {data.aims.map((a) => (
                <li key={a.id}>
                  {editing?.id === a.id ? (
                    <input
                      autoFocus
                      aria-label="Edit aim"
                      value={editing.text}
                      onChange={(e) => setEditing({ id: a.id, text: e.target.value })}
                      onKeyDown={async (e) => {
                        if (e.key === "Enter" && editing.text.trim()) {
                          await act({ action: "edit_aim", id: a.id, text: editing.text });
                          setEditing(null);
                        }
                        if (e.key === "Escape") setEditing(null);
                      }}
                      onBlur={() => setEditing(null)}
                      className="mono min-w-0 flex-1 px-2 py-1 text-sm outline-none"
                      style={{ background: "var(--panel-2)", border: "1px solid var(--line-dim)", color: "var(--text-bright)" }}
                    />
                  ) : (
                    <button className="aim-text" title="Edit" onClick={() => setEditing({ id: a.id, text: a.text })}>
                      {a.text}
                    </button>
                  )}
                  <button
                    className="chip dim"
                    style={{ cursor: "pointer", background: "none" }}
                    title="Retire this aim"
                    aria-label={`Retire aim: ${a.text}`}
                    onClick={() => act({ action: "archive_aim", id: a.id })}
                  >
                    ✕
                  </button>
                </li>
              ))}
            </ul>
            <div className="mt-3 flex gap-2">
              <input
                value={newAim}
                aria-label="New aim"
                placeholder="Something you want to get better at…"
                onChange={(e) => setNewAim(e.target.value)}
                onKeyDown={async (e) => {
                  if (e.key === "Enter" && newAim.trim()) {
                    await act({ action: "add_aim", text: newAim });
                    setNewAim("");
                  }
                }}
                className="mono min-w-0 flex-1 px-3 py-1.5 text-sm outline-none"
                style={{ background: "var(--panel-2)", border: "1px solid var(--line-dim)", color: "var(--text-bright)" }}
              />
              <button
                className="btn"
                disabled={!newAim.trim()}
                onClick={async () => {
                  await act({ action: "add_aim", text: newAim });
                  setNewAim("");
                }}
              >
                add
              </button>
            </div>
          </section>
          <p className="label" style={{ whiteSpace: "normal", lineHeight: 1.6 }}>
            The coach only reads what you said, counts before it claims a pattern, and quotes the moments it
            leans on. It is not therapy. If things feel heavy, talk to someone you trust; in the US you can call
            or text 988.
          </p>
        </aside>
      </div>
    </div>
  );
}
