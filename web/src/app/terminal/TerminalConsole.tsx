"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import type { Terminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import { rl } from "@/lib/reveal";
import { buildFrame } from "@/lib/screenFrame";
import "@xterm/xterm/css/xterm.css";

type Kind = "shell" | "claude" | "codex" | "hermes";
type Session = {
  id: string;
  kind: Kind;
  label: string;
  createdAt: number;
  lastActivity: number;
  attached: boolean;
  cols: number;
  rows: number;
};
type Screen = {
  alive: boolean;
  lines: string[];
  cx: number;
  cy: number;
  cols: number;
  rows: number;
  history: number;
  offset: number;
};

const KIND_GX: Record<Kind, string> = {
  shell: "❯",
  claude: "◈",
  codex: "◉",
  hermes: "✧",
};

function ago(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}

export default function TerminalConsole() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [kinds, setKinds] = useState<{ id: Kind; label: string }[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [full, setFull] = useState(false);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const esRef = useRef<EventSource | null>(null);
  /** Keystrokes waiting for the next flush — see the writer below. */
  const outbox = useRef<string>("");
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeRef = useRef<string | null>(null);
  const params = useSearchParams();
  /** How far above the live screen the view is sitting. 0 is live. */
  const [scroll, setScroll] = useState(0);
  const scrollRef = useRef(0);
  const historyRef = useRef(0);
  /**
   * attach and scrollTo each need the other. Declared here, above both, so the
   * closures that read them are not reaching for a binding that does not exist
   * yet — the compiler rules in this project reject that outright.
   */
  const attachRef = useRef<((id: string) => Promise<void>) | null>(null);
  const scrollToRef = useRef<((n: number) => Promise<void>) | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/terminal");
      const d = await res.json();
      setEnabled(!!d.enabled);
      setSessions(d.sessions ?? []);
      if (d.kinds) setKinds(d.kinds);
    } catch {
      setEnabled(false);
    }
  }, []);

  useEffect(() => {
    // Kicked off a timer rather than called straight from the effect body:
    // the first load sets state, and doing that synchronously here is the
    // cascading-render pattern the compiler rules reject.
    const kick = setTimeout(load, 0);
    const iv = setInterval(load, 8000);
    return () => {
      clearTimeout(kick);
      clearInterval(iv);
    };
  }, [load]);

  /**
   * Keystrokes are coalesced onto a frame boundary.
   *
   * Every character its own request would be one round trip per letter; held
   * for a frame, a burst of typing becomes a single POST and a paste becomes
   * one regardless of length. The delay is below what anyone perceives, and
   * the screen only repaints on the next capture anyway.
   */
  const flush = useCallback(() => {
    flushTimer.current = null;
    const data = outbox.current;
    const id = activeRef.current;
    outbox.current = "";
    if (!data || !id) return;
    void fetch(`/api/terminal/${id}/input`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data }),
    }).catch(() => setStatus("input did not reach the session"));
  }, []);

  const attach = useCallback(
    async (id: string) => {
      activeRef.current = id;
      setActive(id);
      scrollRef.current = 0;
      setScroll(0);
      // Published so "type this in there" has something to mean — the voice
      // tools read it rather than guessing at the most recent session.
      try {
        sessionStorage.setItem("momentos_active_terminal", id);
        // localStorage as well, so a reload — or coming back tomorrow —
        // reopens what you were looking at rather than an empty stage.
        localStorage.setItem("momentos_last_terminal", id);
      } catch {
        /* private mode — the tools fall back to the most recent session */
      }
      esRef.current?.close();

      const host = hostRef.current;
      if (!host) return;

      if (!termRef.current) {
        const [{ Terminal: Term }, { FitAddon: Fit }] = await Promise.all([
          import("@xterm/xterm"),
          import("@xterm/addon-fit"),
        ]);
        const term = new Term({
          convertEol: false,
          cursorBlink: true,
          fontFamily:
            'var(--font-geist-mono), ui-monospace, SFMono-Regular, Menlo, monospace',
          fontSize: 13,
          lineHeight: 1.25,
          allowProposedApi: true,
          theme: {
            background: "#04060a",
            foreground: "#9fb2c4",
            cursor: "#ff9d3d",
            cursorAccent: "#04060a",
            selectionBackground: "rgba(127,212,232,.25)",
            black: "#0b131c",
            red: "#ff5a5f",
            green: "#6ee7a8",
            yellow: "#ff9d3d",
            blue: "#7fd4e8",
            magenta: "#a98cff",
            cyan: "#2e93ad",
            white: "#e6eef6",
          },
        });
        const fit = new Fit();
        term.loadAddon(fit);
        term.open(host);
        term.onData((d) => {
          // Typing returns you to the bottom, the way every terminal does —
          // otherwise keystrokes vanish into a session you cannot see.
          if (scrollRef.current > 0) {
            void scrollToRef.current?.(0);
            return;
          }
          outbox.current += d;
          if (!flushTimer.current) flushTimer.current = setTimeout(flush, 16);
        });
        termRef.current = term;
        fitRef.current = fit;
      }

      const term = termRef.current;
      term?.reset();
      term?.focus();

      const es = new EventSource(`/api/terminal/${id}/stream`);
      esRef.current = es;

      es.addEventListener("screen", (e) => {
        const s: Screen = JSON.parse((e as MessageEvent).data);
        const t = termRef.current;
        if (!t) return;
        // Keep the emulator's grid the same shape as the frame. Without this
        // a mismatch wraps every long line in the wrong place, which reads as
        // the terminal being broken rather than as a size disagreement.
        if (t.cols !== s.cols || t.rows !== s.rows) {
          try {
            t.resize(s.cols, s.rows);
          } catch {
            /* xterm refuses absurd sizes; the next frame tries again */
          }
        }
        historyRef.current = s.history;
        t.write(buildFrame(s));
        setStatus(s.alive ? "" : "process exited — the shell is still here");
      });

      es.addEventListener("gone", () => {
        setStatus("session ended");
        es.close();
        activeRef.current = null;
        setActive(null);
        void load();
      });

      es.onerror = () => setStatus("stream interrupted — retrying");
    },
    [flush, load]
  );

  /**
   * Move the view up into tmux's history, or back down to live.
   *
   * While scrolled the live stream is closed: the session keeps producing
   * output at the bottom, and having the page yank you back to it mid-read is
   * the thing that makes web terminals unusable. Returning to 0 reopens it.
   */
  const scrollTo = useCallback(
    async (next: number) => {
      const id = activeRef.current;
      if (!id) return;
      const want = Math.min(Math.max(next, 0), historyRef.current);
      if (want === scrollRef.current) return;
      scrollRef.current = want;
      setScroll(want);

      if (want === 0) {
        void attachRef.current?.(id);
        return;
      }
      esRef.current?.close();
      esRef.current = null;
      try {
        const res = await fetch(`/api/terminal/${id}/history?offset=${want}`);
        if (!res.ok) return;
        const s: Screen = await res.json();
        historyRef.current = s.history;
        termRef.current?.write(buildFrame(s));
      } catch {
        /* transient — the next wheel tick tries again */
      }
    },
    []
  );

  /** Match tmux's geometry to the window actually displaying it. */
  const syncSize = useCallback(() => {
    const id = activeRef.current;
    const fit = fitRef.current;
    const term = termRef.current;
    if (!id || !fit || !term) return;
    try {
      fit.fit();
    } catch {
      return;
    }
    void fetch(`/api/terminal/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cols: term.cols, rows: term.rows }),
    }).catch(() => {});
  }, []);

  // attach and scrollTo need each other; the ref breaks the cycle without
  // reordering the declarations, which the compiler rules object to.
  useEffect(() => {
    attachRef.current = attach;
    scrollToRef.current = scrollTo;
  }, [attach, scrollTo]);

  useEffect(() => {
    const on = () => syncSize();
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, [syncSize]);

  useEffect(() => {
    if (active) setTimeout(syncSize, 60);
  }, [active, full, syncSize]);

  /**
   * `?s=<id>` attaches on arrival.
   *
   * This is how the assistant hands a session over: it starts one, routes
   * here, and the page picks up where the tool left off. Guarded on the id
   * actually existing, so a stale link does not sit on a dead stream.
   */
  /**
   * Come back to what you were looking at.
   *
   * `?s=` wins when the assistant has handed a session over; otherwise the
   * last one attached from this browser, if it is still running. Both are
   * ignored once something is attached, so this never steals focus mid-use.
   */
  useEffect(() => {
    const want =
      params.get("s") ||
      (() => {
        try {
          return localStorage.getItem("momentos_last_terminal");
        } catch {
          return null;
        }
      })();
    if (!want || want === activeRef.current) return;
    if (!sessions.some((x) => x.id === want)) return;
    // Off a timer for the same reason as the initial load: attaching sets
    // state, and doing that synchronously in an effect body is the cascading
    // render the compiler rules reject.
    const t = setTimeout(() => void attach(want), 0);
    return () => clearTimeout(t);
  }, [params, sessions, attach]);

  useEffect(() => {
    return () => {
      esRef.current?.close();
      if (flushTimer.current) clearTimeout(flushTimer.current);
    };
  }, []);

  const create = async (kind: Kind) => {
    setBusy(true);
    setStatus("");
    try {
      const res = await fetch("/api/terminal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind,
          cols: termRef.current?.cols ?? 120,
          rows: termRef.current?.rows ?? 32,
        }),
      });
      const d = await res.json();
      if (d.error) {
        setStatus(d.error);
        return;
      }
      await load();
      await attach(d.id);
    } finally {
      setBusy(false);
    }
  };

  const close = async (id: string) => {
    await fetch(`/api/terminal/${id}`, { method: "DELETE" });
    if (activeRef.current === id) {
      esRef.current?.close();
      activeRef.current = null;
      setActive(null);
      termRef.current?.reset();
    }
    await load();
  };

  const enable = async () => {
    setBusy(true);
    await fetch("/api/account", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ terminalEnabled: true }),
    });
    await load();
    setBusy(false);
  };

  if (enabled === null)
    return (
      <div className="stage-pad">
        <span className="label pulse">Checking…</span>
      </div>
    );

  if (!enabled)
    return (
      <div className="stage-pad">
        <div className="view-hd">
          <h1>Terminal</h1>
          <span className="label">off by default</span>
        </div>
        <div className="panel mt-4 max-w-2xl px-5 py-4">
          <p className="mb-3 text-sm" style={{ color: "var(--text-bright)" }}>
            This runs real commands on this machine, as you — wider than the
            agents, which only answer questions and cannot change anything.
          </p>
          <p className="mb-4 text-sm">
            It stays off until you switch it on, so a stolen session cookie is
            not also a shell. Sessions you start will survive reloads and
            restarts until you close them.
          </p>
          <button className="btn" onClick={enable} disabled={busy}>
            ❯ Enable terminal
          </button>
        </div>
      </div>
    );

  return (
    <div className={full ? "term-page full" : "term-page"}>
      <div className="view-hd">
        <h1>Terminal</h1>
        <span className="label">
          {sessions.length} session{sessions.length === 1 ? "" : "s"} · they
          outlive this tab
        </span>
      </div>

      <div className="term-new">
        {kinds.map((k, i) => (
          <button
            key={k.id}
            className="rl btn"
            style={rl(i)}
            disabled={busy}
            onClick={() => create(k.id)}
          >
            {KIND_GX[k.id] ?? "❯"} New {k.label}
          </button>
        ))}
        <span className="spacer" />
        {active && (
          <button className="btn" onClick={() => setFull((v) => !v)}>
            {full ? "⤡ Exit full view" : "⤢ Full view"}
          </button>
        )}
      </div>

      <div className="term-shell">
        <aside className="reveal term-list" key={sessions.map((s) => s.id).join()}>
          {sessions.length === 0 && (
            <p className="label" style={{ whiteSpace: "normal", padding: "8px 2px" }}>
              Nothing running. Start one above — it will still be here when you
              come back.
            </p>
          )}
          {sessions.map((s, i) => (
            <div
              key={s.id}
              className={s.id === active ? "rl term-tab on" : "rl term-tab"}
              style={rl(i)}
            >
              <button className="term-tab-main" onClick={() => attach(s.id)}>
                <span className="gx">{KIND_GX[s.kind] ?? "❯"}</span>
                <span className="nm">{s.label}</span>
                <span className="label">
                  {s.id.slice(-8)} · {s.cols}×{s.rows} · {ago(s.lastActivity)}
                </span>
              </button>
              <button
                className="term-tab-x"
                onClick={() => close(s.id)}
                title="Close session"
                aria-label="Close session"
              >
                ✕
              </button>
            </div>
          ))}
        </aside>

        <div className="term-stage panel">
          <div className="term-bar">
            <span className="label">
              {active ? sessions.find((s) => s.id === active)?.label : "No session"}
            </span>
            {active && (
              <span
                className="label mono"
                style={{ color: "var(--dim)" }}
                title="tmux session name — attach from a real shell with: tmux attach -t <name>"
              >
                {active}
              </span>
            )}
            <span className="spacer" />
            {scroll > 0 && (
              <button
                className="chip cyan"
                style={{ cursor: "pointer", background: "none" }}
                onClick={() => void scrollTo(0)}
                title="Back to the live screen"
              >
                ↑ {scroll} back · jump to live ↓
              </button>
            )}
            {status && (
              <span className="label" style={{ color: "var(--amber)" }}>
                {status}
              </span>
            )}
          </div>
          <div
            ref={hostRef}
            className="term-host"
            onClick={() => termRef.current?.focus()}
            onWheel={(e) => {
              if (!activeRef.current) return;
              // three lines a notch, the usual step
              const step = e.deltaY < 0 ? 3 : -3;
              void scrollTo(scrollRef.current + step);
            }}
          />
          {!active && (
            <p className="label term-empty">
              Pick a session on the left, or start one above.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
