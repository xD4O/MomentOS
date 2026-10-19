"use client";

import { useState } from "react";

/** Turn something said into a reminder, from wherever it is listed. */
export default function PinIt({ text, entryId }: { text: string; entryId: string }) {
  const [state, setState] = useState<"idle" | "busy" | "done" | "error">("idle");
  if (state === "done") return <span className="chip dim">pinned</span>;
  return (
    <button
      className="btn"
      style={{ padding: "2px 10px", fontSize: ".62rem" }}
      disabled={state === "busy"}
      title="Add this to your reminders"
      onClick={async () => {
        setState("busy");
        const res = await fetch("/api/pins", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, entryId, kind: "reminder" }),
        }).catch(() => null);
        setState(res?.ok ? "done" : "error");
      }}
    >
      {state === "error" ? "retry" : "+ pin it"}
    </button>
  );
}
