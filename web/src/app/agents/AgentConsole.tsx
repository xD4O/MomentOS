"use client";

import { useEffect, useRef, useState } from "react";
import { rl } from "@/lib/reveal";
import { emitAnswer } from "@/lib/answerBus";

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

const PICK = "momentos:agent-pick";

/** Time of day for today's dispatches; older ones carry their date too. */
function clock(iso: string) {
  const d = new Date(iso);
  const time = d.toTimeString().slice(0, 8);
  if (d.toDateString() === new Date().toDateString()) return time;
  return `${d.toLocaleDateString("en", { month: "short", day: "2-digit" })} ${time.slice(0, 5)}`;
}

/** Terminal-style output, pinned to the tail while the run is still going. */
function LogPane({ text, following }: { text: string; following: boolean }) {
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (following && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [text, following]);
  return (
    <pre
      ref={ref}
      className="px-2 py-2"
      style={{
        whiteSpace: "pre-wrap",
        wordBreak: "break-word",
        color: "var(--text)",
        background: "var(--panel-2)",
        border: "1px solid var(--line-dim)",
        maxHeight: "22rem",
        overflowY: "auto",
        lineHeight: 1.5,
      }}
    >
      {text}
      {following && <span className="pulse"> ▍</span>}
    </pre>
  );
}

export default function AgentConsole() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [logs, setLogs] = useState<Record<string, string>>({});
  const offsets = useRef<Record<string, number>>({});
  const [live, setLive] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Typing a question here, rather than only by voice.
  const [pick, setPick] = useState<string>(() => {
    try {
      return localStorage.getItem(PICK) ?? "";
    } catch {
      return "";
    }
  });
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** Asked from this page and not yet answered — handed to the panel when they are. */
  const asked = useRef<Set<string>>(new Set());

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

  /**
   * Tail the output of anything running, plus anything you have expanded.
   * Offsets are per task, so reopening a finished run shows its whole log
   * without re-fetching what is already on screen.
   */
  useEffect(() => {
    const watch = tasks
      .filter((t) => t.status === "running" || open.has(t.id))
      .map((t) => t.id);
    if (watch.length === 0) return;
    let stop = false;
    const tick = async () => {
      for (const id of watch) {
        try {
          const at = offsets.current[id] ?? 0;
          const r = await fetch(`/api/agents/tasks/${id}/log?offset=${at}`);
          if (!r.ok || stop) continue;
          const d = await r.json();
          if (!d.chunk) continue;
          offsets.current[id] = d.offset;
          setLogs((prev) => ({ ...prev, [id]: (prev[id] ?? "") + d.chunk }));
        } catch {
          /* transient */
        }
      }
    };
    void tick();
    const iv = setInterval(tick, 700);
    return () => {
      stop = true;
      clearInterval(iv);
    };
  }, [tasks, open]);

  // An answer to something typed here goes to the answer panel as well, which
  // is where a follow-up can be asked.
  useEffect(() => {
    for (const t of tasks) {
      if (!asked.current.has(t.id)) continue;
      if (t.status !== "done" && t.status !== "error") continue;
      asked.current.delete(t.id);
      emitAnswer({
        id: t.id,
        agent: agents.find((a) => a.id === t.agent)?.label ?? t.agent,
        ok: t.status === "done",
        text: String((t.status === "done" ? t.result : t.error) ?? "").trim(),
      });
    }
  }, [tasks, agents]);

  const enabled = agents.filter((a) => a.tier === "ask");
  // The remembered choice, if it is still switched on; otherwise the first
  // agent that is.
  const chosen = enabled.find((a) => a.id === pick) ?? enabled[0] ?? null;

  const choose = (id: string) => {
    setPick(id);
    try {
      localStorage.setItem(PICK, id);
    } catch {
      /* only a convenience */
    }
  };

  const ask = async () => {
    const prompt = draft.trim();
    if (!prompt || !chosen || sending) return;
    setSending(true);
    setProblem(null);
    try {
      const res = await fetch("/api/agents/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent: chosen.id, prompt, source: "user" }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setProblem(d.message ?? d.error ?? "Could not send that.");
        return;
      }
      setDraft("");
      asked.current.add(d.taskId);
      // Open it, so its output streams in as the agent works.
      setOpen((prev) => new Set(prev).add(d.taskId));
      setLive(true);
      const fresh = await (await fetch("/api/agents")).json().catch(() => null);
      if (fresh?.tasks) setTasks(fresh.tasks);
      scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    } finally {
      setSending(false);
    }
  };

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

      <div className="reveal mb-4 flex flex-wrap items-center gap-3">
        {agents.map((a, i) => (
          <span
            key={a.id}
            className={a.tier === "ask" ? "rl chip" : "rl chip dim"}
            style={rl(i)}
          >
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
          className="reveal mono text-xs"
          style={{ maxHeight: "62vh", overflowY: "auto" }}
        >
          {tasks.length === 0 && (
            <p className="label" style={{ padding: "1.25rem", whiteSpace: "normal" }}>
              Nothing dispatched yet. Enable an agent in Settings, then type a
              question below or ask the voice agent something outside the
              journal — the weather, a question about a repo, what another
              agent has been doing.
            </p>
          )}
          {tasks.map((t, i) => {
            const body = t.status === "error" ? t.error : t.result;
            const liveLog = logs[t.id];
            const isOpen = open.has(t.id);
            const expandable = !!(body || liveLog || t.status === "running");
            return (
              <div
                key={t.id}
                className="rl border-t px-4 py-2"
                style={{ borderColor: "var(--line-dim)", ...rl(i) }}
              >
                <button
                  onClick={() => toggle(t.id)}
                  className="flex w-full flex-wrap items-baseline gap-3 text-left"
                  style={{ cursor: expandable ? "pointer" : "default", background: "none" }}
                >
                  <span style={{ color: "var(--dim)", minWidth: "7.5em" }}>{clock(t.created_at)}</span>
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
                  {expandable && (
                    <span style={{ color: "var(--dim)" }}>{isOpen ? "▾" : "▸"}</span>
                  )}
                </button>
                {isOpen && (liveLog || body) && (
                  <div className="mt-2">
                    {liveLog && (
                      <LogPane text={liveLog} following={t.status === "running"} />
                    )}
                    {body && (
                      <pre
                        className="mt-2 px-1 pb-1"
                        style={{
                          whiteSpace: "pre-wrap",
                          wordBreak: "break-word",
                          color:
                            t.status === "error" ? "var(--crit)" : "var(--amber)",
                          maxHeight: "16rem",
                          overflowY: "auto",
                        }}
                      >
                        {body}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <form
        className="panel mt-4 px-4 py-3"
        onSubmit={(e) => {
          e.preventDefault();
          void ask();
        }}
      >
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <span className="label mr-1">ask</span>
          {agents.map((a) => {
            const on = a.tier === "ask";
            const active = chosen?.id === a.id;
            return (
              <button
                key={a.id}
                type="button"
                className={active ? "chip cyan" : "chip dim"}
                style={{ cursor: on ? "pointer" : "not-allowed", opacity: on ? 1 : 0.45 }}
                disabled={!on}
                aria-pressed={active}
                onClick={() => choose(a.id)}
                title={on ? a.hint : `${a.label} is off — enable it in Settings → Agents`}
              >
                {a.label}
              </button>
            );
          })}
        </div>
        <div className="flex items-end gap-3">
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void ask();
              }
            }}
            rows={2}
            maxLength={4000}
            disabled={!chosen}
            aria-label="Question for the agent"
            placeholder={
              chosen
                ? `Ask ${chosen.label}… (Enter to send, Shift+Enter for a new line)`
                : "No agent is switched on — enable one in Settings → Agents"
            }
            className="min-w-0 flex-1 px-3 py-2 text-sm outline-none"
            style={{
              resize: "vertical",
              color: "var(--text-bright)",
              background: "var(--panel-2)",
              border: "1px solid var(--line-dim)",
            }}
          />
          <button
            className="btn"
            type="submit"
            disabled={!chosen || !draft.trim() || sending}
          >
            {sending ? "Sending…" : "Ask"}
          </button>
        </div>
        {problem && (
          <p className="mt-2 text-xs" style={{ color: "var(--crit)" }}>
            {problem}
          </p>
        )}
      </form>

      <p className="label mt-4" style={{ whiteSpace: "normal", maxWidth: "60ch", opacity: 0.7 }}>
        Agents run read-only and receive only the question — never your journal.
        Dispatches outlive the moment they were asked for, so answers are read
        back into the conversation whenever they land.
      </p>
    </div>
  );
}
