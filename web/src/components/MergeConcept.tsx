"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

type Option = { id: string; name: string; kind: string };

/** Fold a concept into another one that names the same thing. */
export default function MergeConcept({ id, name, options }: { id: string; name: string; options: Option[] }) {
  const router = useRouter();
  const [into, setInto] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const target = options.find((o) => o.id === into);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="label">Same thing as</span>
      <select
        className="mono px-2 py-1 text-sm outline-none"
        value={into}
        onChange={(e) => setInto(e.target.value)}
        style={{
          maxWidth: 260,
          background: "var(--panel-2)",
          border: "1px solid var(--line-dim)",
          color: "var(--text-bright)",
        }}
      >
        <option value="">choose…</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name} ({o.kind})
          </option>
        ))}
      </select>
      <button
        className="btn"
        disabled={!target || busy}
        onClick={async () => {
          if (!target || !confirm(`Merge "${name}" into "${target.name}"? Its entries move there.`)) return;
          setBusy(true);
          setErr(null);
          const res = await fetch(`/api/concepts/${id}/merge`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ into }),
          }).catch(() => null);
          if (res?.ok) router.replace(`/catalog/${into}`);
          else {
            setBusy(false);
            setErr("merge failed");
          }
        }}
      >
        {busy ? "merging…" : "merge"}
      </button>
      {err && <span className="label" style={{ color: "var(--red)" }}>{err}</span>}
    </div>
  );
}
