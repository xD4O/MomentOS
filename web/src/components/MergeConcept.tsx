"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

type Option = { id: string; name: string; kind: string };

const KINDS = ["person", "place", "project", "idea", "theme", "emotion", "other"];

const selectStyle = {
  background: "var(--panel-2)",
  border: "1px solid var(--line-dim)",
  color: "var(--text-bright)",
} as const;

/**
 * Corrections to a concept the model got wrong: what kind it is, that it is
 * the same thing as another one, or that it is not a concept at all.
 */
export default function MergeConcept({
  id,
  name,
  kind,
  options,
}: {
  id: string;
  name: string;
  kind: string;
  options: Option[];
}) {
  const router = useRouter();
  const [into, setInto] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const target = options.find((o) => o.id === into);

  const call = async (url: string, init: RequestInit) => {
    setBusy(true);
    setErr(null);
    const res = await fetch(url, init).catch(() => null);
    setBusy(false);
    if (!res?.ok) setErr("failed");
    return !!res?.ok;
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="label">Kind</span>
      <select
        className="mono px-2 py-1 text-sm outline-none"
        value={kind}
        disabled={busy}
        style={selectStyle}
        onChange={async (e) => {
          if (await call(`/api/concepts/${id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ kind: e.target.value }),
          })) router.refresh();
        }}
      >
        {KINDS.map((k) => (
          <option key={k} value={k}>{k}</option>
        ))}
      </select>
      <span className="label ml-2">Same thing as</span>
      <select
        className="mono px-2 py-1 text-sm outline-none"
        value={into}
        onChange={(e) => setInto(e.target.value)}
        style={{ ...selectStyle, maxWidth: 260 }}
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
          if (await call(`/api/concepts/${id}/merge`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ into }),
          })) router.replace(`/catalog/${into}`);
        }}
      >
        merge
      </button>
      <button
        className="btn ml-2"
        disabled={busy}
        title="Remove this topic; the entries stay"
        onClick={async () => {
          if (!confirm(`Remove "${name}" as a topic? Entries are not affected.`)) return;
          if (await call(`/api/concepts/${id}`, { method: "DELETE" })) router.replace("/catalog");
        }}
      >
        not a topic
      </button>
      {err && <span className="label" style={{ color: "var(--red)" }}>{err}</span>}
    </div>
  );
}
