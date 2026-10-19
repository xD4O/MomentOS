"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

type Mode = "writing" | "saving" | "error";

const DRAFT_KEY = "memento_compose_draft";

function countWords(s: string) {
  const t = s.trim();
  return t ? t.split(/\s+/).length : 0;
}

export default function ComposeConsole({
  sol,
  entryNo,
  userName = "USER",
}: {
  sol: number;
  entryNo: number;
  userName?: string;
}) {
  const router = useRouter();
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState("");
  const [mode, setMode] = useState<Mode>("writing");
  const [message, setMessage] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);

  // A half-written entry surviving a reload matters more here than anywhere
  // else in the app — there is no recording to fall back on.
  useEffect(() => {
    const saved = localStorage.getItem(DRAFT_KEY);
    if (saved) {
      // Reading a draft out of localStorage on mount is the case the rule's
      // own docs exempt — syncing from an external store React can't see.
      // It cannot move into render: the server has no localStorage, and
      // seeding state from it would mismatch on hydration.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setText(saved);
      setRestored(true);
    }
    areaRef.current?.focus();
  }, []);

  useEffect(() => {
    if (text) localStorage.setItem(DRAFT_KEY, text);
    else localStorage.removeItem(DRAFT_KEY);
  }, [text]);

  const words = countWords(text);
  const paragraphs = text.split(/\n\s*\n/).filter((p) => p.trim()).length;

  const save = async () => {
    if (!text.trim() || mode === "saving") return;
    setMode("saving");
    setMessage(null);
    try {
      const res = await fetch("/api/entries/text", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      const d = await res.json();
      if (!res.ok) {
        setMessage(d.error ?? "Save failed.");
        setMode("error");
        return;
      }
      // only drop the draft once the entry is durably stored
      localStorage.removeItem(DRAFT_KEY);
      router.push(`/entry/${d.id}`);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
      setMode("error");
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      save();
    }
  };

  return (
    <main className="mx-auto max-w-3xl px-5 pb-24 pt-8">
      <div className="mb-4 flex flex-wrap items-center gap-4">
        <span className="label" style={{ color: "var(--amber)" }}>
          Written Entry
        </span>
        <span className="label">SOL {String(sol).padStart(3, "0")}</span>
        <span className="label">ENTRY {String(entryNo).padStart(4, "0")}</span>
        <span className="label">{userName}</span>
        <span className="ml-auto flex items-center gap-3">
          <span className="mono text-xs" style={{ color: "var(--dim)" }}>
            {words} {words === 1 ? "word" : "words"}
            {paragraphs > 1 ? ` · ${paragraphs} segments` : ""}
          </span>
        </span>
      </div>

      <section className="panel px-5 py-4">
        <textarea
          ref={areaRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          rows={18}
          spellCheck
          aria-label="Journal entry"
          placeholder="What happened today?

Leave a blank line between thoughts — each block is indexed on its own, the same way a spoken entry is split into turns."
          className="mono w-full resize-y px-3 py-3 text-sm outline-none"
          style={{
            background: "var(--panel-2)",
            border: "1px solid var(--line-dim)",
            color: "var(--text-bright)",
            lineHeight: 1.7,
          }}
        />

        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button
            className="btn"
            onClick={save}
            disabled={!text.trim() || mode === "saving"}
          >
            {mode === "saving" ? "Logging…" : "▸ Log Entry"}
          </button>
          <span className="label" style={{ opacity: 0.7 }}>
            ⌘/Ctrl + Enter
          </span>
          {restored && text && (
            <span className="chip dim">draft restored</span>
          )}
          {text.trim() && (
            <button
              className="chip dim"
              style={{ cursor: "pointer" }}
              onClick={() => {
                setText("");
                setRestored(false);
                areaRef.current?.focus();
              }}
            >
              clear
            </button>
          )}
          {message && (
            <span className="label" style={{ color: "var(--crit)" }}>
              {message}
            </span>
          )}
        </div>

        <p className="label mt-4" style={{ whiteSpace: "normal", maxWidth: "60ch", opacity: 0.7 }}>
          Written entries are indexed exactly like spoken ones — title, summary,
          mood, concepts and the reflection pass all run against the text. They
          just skip transcription.
        </p>
      </section>
    </main>
  );
}
