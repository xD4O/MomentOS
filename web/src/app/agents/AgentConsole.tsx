"use client";

import { useEffect, useRef, useState } from "react";

type Task = {
  id: string;
  agent: string;
  prompt: string;
  status: "queued" | "running" | "done" | "error" | "cancelled";
  result: string | null;
  error: string | null;
  cost_usd: number | null;
  duration_ms: number | null;
  created_at: string;
};
type Agent = { id: string; label: string; hint: string; tier: "off" | "ask" };

const TONE: Record<Task["status"], string> = {
  queued: "var(--dim)",
  running: "var(--cyan)",
  done: "var(--amber)",
  error: "var(--crit)",
  cancelled: "var(--dim)",
};

function clock(iso: string) {
  return new Date(iso).toTimeString().slice(0, 8);
}

export default function AgentConsole() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [live, setLive] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let stop = false;
    const load = async () => {
      try {
        const d = await (await fetch("/api/agents")).json();
        if (stop) return;
        setAgents(d.agents ?? []);
        setTasks(d.tasks ?? []);
      } catch {
        /* transient */
      }
    };
    void load();
    // Poll only while something is in flight, so an idle console is quiet.
    const iv = setInterval(() => {
      if (live) void load();
    }, 2000);
    return () => {
      stop = true;
      clearInterval(iv);
    };
  }, [live]);

  const inFlight = tasks.filter(
    (t) => t.status === "queued" || t.status === "running"
  ).length;

  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="stage-pad">
      <div className="view-hd">
        <h1>Agent Console</h1>
        <span className="sub">Every dispatch, as it happens</span>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        {agents.map((a) => (
          <span key={a.id} className={a.tier === "ask" ? "chip" : "chip dim"}>
            {a.label} · {a.tier === "ask" ? "on" : "off"}
          </span>
        ))}
        {inFlight > 0 && (
          <span className="chip cyan">
            <span className="rec-dot mr-2 inline-block" />
            {inFlight} in flight
          </span>
        )}
        <button
          className={live ? "chip" : "chip dim"}
          style={{ cursor: "pointer", marginLeft: "auto" }}
          onClick={() => setLive((v) => !v)}
        >
          {live ? "live ⏸" : "paused ▶"}
        </button>
      </div>

      <section className="panel px-0 py-0" style={{ overflow: "hidden" }}>
        <div
          ref={scrollRef}
          className="mono text-xs"
          style={{ maxHeight: "62vh", overflowY: "auto" }}
        >
          {tasks.length === 0 && (
            <p className="label" style={{ padding: "1.25rem", whiteSpace: "normal" }}>
              Nothing dispatched yet. Enable an agent in Settings, then ask the
              voice agent something outside the journal — the weather, a
              question about a repo, what another agent has been doing.
            </p>
          )}
          {tasks.map((t) => {
            const body = t.status === "error" ? t.error : t.result;
            const isOpen = open.has(t.id);
            return (
              <div
                key={t.id}
                className="border-t px-4 py-2"
                style={{ borderColor: "var(--line-dim)" }}
              >
                <button
                  onClick={() => toggle(t.id)}
                  className="flex w-full flex-wrap items-baseline gap-3 text-left"
                  style={{ cursor: body ? "pointer" : "default", background: "none" }}
                >
                  <span style={{ color: "var(--dim)" }}>{clock(t.created_at)}</span>
                  <span style={{ color: "var(--text-bright)", minWidth: "7em" }}>
                    {t.agent}
                  </span>
                  <span style={{ color: TONE[t.status] }}>
                    {t.status === "running" ? "▸ running" : t.status}
                  </span>
                  <span
                    style={{
                      color: "var(--text)",
                      flex: "1 1 20ch",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                    title={t.prompt}
                  >
                    {t.prompt}
                  </span>
                  {t.duration_ms != null && (
                    <span style={{ color: "var(--dim)" }}>
                      {(t.duration_ms / 1000).toFixed(1)}s
                    </span>
                  )}
                  {t.cost_usd != null && (
                    <span style={{ color: "var(--dim)" }}>
                      ${t.cost_usd.toFixed(3)}
                    </span>
                  )}
                  {body && (
                    <span style={{ color: "var(--dim)" }}>{isOpen ? "▾" : "▸"}</span>
                  )}
                </button>
                {isOpen && body && (
                  <pre
                    className="mt-2 px-1 pb-1"
                    style={{
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-word",
                      color: t.status === "error" ? "var(--crit)" : "var(--text)",
                      maxHeight: "22rem",
                      overflowY: "auto",
                    }}
                  >
                    {body}
                  </pre>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <p className="label mt-4" style={{ whiteSpace: "normal", maxWidth: "60ch", opacity: 0.7 }}>
        Agents run read-only and receive only the question — never your journal.
        Dispatches outlive the moment they were asked for, so answers are read
        back into the conversation whenever they land.
      </p>
    </div>
  );
}
