"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { onAnswer } from "@/lib/answerBus";

/**
 * Dispatched answers, docked on the right, with room to follow up.
 *
 * This replaces a centred toast that faded five seconds after the voice
 * stopped. That suited a forecast; it did not suit a version number, a
 * command or a paragraph of findings, which were gone before they were read
 * and could not be asked about without starting over. The panel stays until
 * it is closed, can be tucked to the edge, and a follow-up typed into it
 * continues the same conversation with the same agent.
 *
 * It lives in the root layout so it survives navigation, and remembers the
 * conversation it is showing for the life of the tab, so a reload does not
 * lose an answer that was still being read.
 */

type Turn = {
  id: string;
  agent: string;
  prompt: string;
  status: "queued" | "running" | "done" | "error" | "cancelled";
  result: string | null;
  error: string | null;
};

type View = "open" | "min" | "closed";

const STORE = "momentos:agent-panel";
const POLL_MS = 1500;

/** Word-by-word reveal for an answer that has just arrived. */
function reveal(text: string) {
  let i = 0;
  return text.split(/(\s+)/).map((tok, k) => {
    if (!tok) return null;
    if (/^\s+$/.test(tok)) return <span key={k}>{tok}</span>;
    const delay = Math.min(i++ * 16, 620);
    return (
      <span className="w" key={k} style={{ "--d": `${delay}ms` } as React.CSSProperties}>
        {tok}
      </span>
    );
  });
}

function settled(t: Turn) {
  return t.status === "done" || t.status === "error" || t.status === "cancelled";
}

export default function AgentPanel() {
  const [thread, setThread] = useState<Turn[]>([]);
  const [label, setLabel] = useState("");
  const [view, setView] = useState<View>("closed");
  const [unread, setUnread] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [tail, setTail] = useState("");
  /** Ids whose answer arrived while watched, and so get the reveal. */
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const viewRef = useRef<View>("closed");
  const bodyRef = useRef<HTMLDivElement | null>(null);

  const show = useCallback((v: View) => {
    viewRef.current = v;
    setView(v);
    if (v === "open") setUnread(false);
  }, []);

  /** Load the whole conversation that `id` ends. */
  const load = useCallback(async (id: string) => {
    const res = await fetch(`/api/agents/tasks/${id}?thread=1`);
    if (!res.ok) return null;
    const d = await res.json();
    setThread(d.thread ?? []);
    setLabel(d.label ?? d.agent ?? "");
    return d;
  }, []);

  // Restore what this tab was showing.
  useEffect(() => {
    let saved: { last?: string; view?: View } | null = null;
    try {
      saved = JSON.parse(sessionStorage.getItem(STORE) ?? "null");
    } catch {
      /* storage blocked — start empty */
    }
    const id = saved?.last;
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return;
    const want = saved?.view === "open" || saved?.view === "min" ? saved.view : "closed";
    fetch(`/api/agents/tasks/${id}?thread=1`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return;
        setThread(d.thread ?? []);
        setLabel(d.label ?? d.agent ?? "");
        show(want);
      })
      .catch(() => {});
  }, [show]);

  const last = thread[thread.length - 1];
  // What a follow-up continues: the newest answered turn. A failed question at
  // the end of the thread should not strand the conversation before it.
  const anchor = [...thread].reverse().find((t) => t.status === "done");

  useEffect(() => {
    try {
      if (last) sessionStorage.setItem(STORE, JSON.stringify({ last: last.id, view }));
      else sessionStorage.removeItem(STORE);
    } catch {
      /* not essential */
    }
  }, [last, view]);

  // Tell the page the panel is open, so wide layouts can make room for it
  // rather than sit underneath it (see .stage in globals.css).
  const docked = view === "open" && thread.length > 0;
  useEffect(() => {
    const root = document.documentElement;
    if (docked) root.dataset.agentPanel = "open";
    else delete root.dataset.agentPanel;
    return () => {
      delete root.dataset.agentPanel;
    };
  }, [docked]);

  // A dispatched answer, from the voice agent on either path.
  useEffect(
    () =>
      onAnswer((a) => {
        void load(a.id).then((d) => {
          if (!d) return;
          setFresh((f) => new Set(f).add(a.id));
          setProblem(null);
          // Tucked away stays tucked away, with a mark that something came
          // in; anything else opens, since the answer is why it exists.
          if (viewRef.current === "min") setUnread(true);
          else show("open");
        });
      }),
    [load, show]
  );

  // Watch a follow-up typed here until it settles. The voice path has its own
  // watcher; this one is for answers nobody is going to speak.
  const pending = last && !settled(last) ? last.id : null;
  useEffect(() => {
    if (!pending) return;
    let offset = 0;
    const iv = setInterval(async () => {
      try {
        const lg = await fetch(`/api/agents/tasks/${pending}/log?offset=${offset}`).then((r) =>
          r.json()
        );
        offset = lg.offset ?? offset;
        const lines = String(lg.chunk ?? "").trim().split("\n").filter(Boolean);
        if (lines.length) setTail(lines[lines.length - 1].slice(0, 140));
        if (!lg.done) return;
        clearInterval(iv);
        setTail("");
        await load(pending);
        setFresh((f) => new Set(f).add(pending));
        if (viewRef.current !== "open") setUnread(true);
      } catch {
        /* transient — next tick */
      }
    }, POLL_MS);
    return () => clearInterval(iv);
  }, [pending, load]);

  // Keep the newest exchange in view.
  useEffect(() => {
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [thread, tail, view]);

  const send = async () => {
    const text = draft.trim();
    if (!text || !anchor || !settled(last) || sending) return;
    setSending(true);
    setProblem(null);
    try {
      const res = await fetch("/api/agents/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ followUp: anchor.id, prompt: text, source: "user" }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setProblem(d.message ?? d.error ?? "Could not send that.");
        return;
      }
      setDraft("");
      setThread((t) => [
        ...t,
        {
          id: d.taskId,
          agent: d.agent,
          prompt: text,
          status: "queued",
          result: null,
          error: null,
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  if (!last) return null;

  if (view === "closed") return null;

  if (view === "min")
    return (
      <button
        className="agent-tab"
        data-unread={unread ? "1" : "0"}
        onClick={() => show("open")}
        title={`Show ${label}'s answer`}
      >
        <span aria-hidden="true">⧉</span>
        <span className="agent-tab-lbl">{label}</span>
        {unread && <span className="agent-tab-dot" aria-label="new answer" />}
      </button>
    );

  const canFollow = !!anchor && settled(last);

  return (
    <aside className="agent-panel" aria-label={`Answer from ${label}`}>
      <div className="agent-panel-hd">
        <span className="label">{label}</span>
        <span className="agent-panel-sub">
          {thread.length > 1 ? `${thread.length} questions` : "answer"}
        </span>
        <button className="agent-panel-btn" onClick={() => show("min")} title="Minimise">
          –
        </button>
        <button
          className="agent-panel-btn"
          onClick={() => show("closed")}
          title="Close — the next answer opens it again"
        >
          ✕
        </button>
      </div>

      <div className="agent-panel-body" ref={bodyRef}>
        {thread.map((t) => (
          <div key={t.id} className="agent-turn">
            <p className="agent-q">
              <span className="agent-who">YOU</span>
              {t.prompt}
            </p>
            {t.status === "done" && (
              <div className="agent-a" data-fresh={fresh.has(t.id) ? "1" : "0"}>
                {fresh.has(t.id) ? reveal(String(t.result ?? "").trim()) : t.result}
              </div>
            )}
            {(t.status === "error" || t.status === "cancelled") && (
              <div className="agent-a" data-ok="0">
                {t.error ?? (t.status === "cancelled" ? "Cancelled." : "No answer came back.")}
              </div>
            )}
            {!settled(t) && (
              <div className="agent-wait">
                <span className="pulse">{t.status === "queued" ? "queued…" : "working…"}</span>
                {tail && t.id === last.id && <span className="agent-tail">{tail}</span>}
              </div>
            )}
          </div>
        ))}
      </div>

      <form
        className="agent-panel-ft"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        {problem && <p className="agent-problem">{problem}</p>}
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
          rows={2}
          maxLength={4000}
          disabled={!canFollow}
          placeholder={
            canFollow
              ? `Follow up with ${label}…`
              : settled(last)
                ? "Nothing answered yet to follow up — ask again by voice"
                : "Waiting for the answer…"
          }
        />
        <button className="btn" type="submit" disabled={!canFollow || !draft.trim() || sending}>
          Send
        </button>
      </form>
    </aside>
  );
}
