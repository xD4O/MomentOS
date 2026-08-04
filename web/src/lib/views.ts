/**
 * The views the agent may route to, and how people ask for them.
 *
 * This lives apart from the voice bus so the server can import it too. The
 * tool description handed to both providers is *derived* from this table
 * rather than written alongside it: it was hand-copied once, `agents` was
 * dropped in the copying, and asking for the agents view silently did nothing
 * for weeks — the router resolved the name perfectly, the model had simply
 * never been told it was allowed.
 */

export const VIEWS = {
  live: "/live",
  record: "/record",
  write: "/compose",
  timeline: "/",
  search: "/search",
  calendar: "/calendar",
  pins: "/pins",
  catalog: "/catalog",
  agents: "/agents",
  debriefs: "/debriefs",
  stats: "/stats",
  story: "/story",
  starmap: "/starmap",
  vault: "/vault",
  profile: "/profile",
  settings: "/settings",
  terminal: "/terminal",
} as const;

export type ViewName = keyof typeof VIEWS;

/**
 * What people actually say for a view.
 *
 * "agents" collides with the assistant itself — asked for the agents view it
 * would open the live one, reasoning that agents are what you talk to. The
 * aliases settle it, and cover the names the rail uses rather than the route.
 */
export const VIEW_ALIASES: Record<string, string> = {
  "agent console": "agents",
  "agent view": "agents",
  console: "agents",
  dispatches: "agents",
  analysis: "agents",
  home: "timeline",
  entries: "timeline",
  log: "timeline",
  journal: "timeline",
  telemetry: "stats",
  compose: "write",
  writing: "write",
  reminders: "pins",
  conversation: "live",
  "live session": "live",
  shell: "terminal",
  tmux: "terminal",
};

export function viewPath(name: string): string | null {
  const key = String(name ?? "").trim().toLowerCase().replace(/^the /, "");
  const resolved = VIEW_ALIASES[key] ?? key;
  return (VIEWS as Record<string, string>)[resolved] ?? null;
}

/** The one sentence both providers are told. Derived, never transcribed. */
export const VIEW_LIST = Object.keys(VIEWS).join(", ");

const MONTH_NAMES = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];

/**
 * Turn what was said about a month into `YYYY-MM`.
 *
 * `displayed` is whatever month the calendar is currently showing, which is
 * the only thing "the previous month" can mean when someone is looking at it.
 * Absolute forms are accepted in several shapes because the model reaches for
 * whichever one the sentence suggested, and being strict here costs a turn.
 */
export function resolveMonth(
  spec: string,
  displayed?: string | null,
  today = new Date()
): string | null {
  const s = String(spec ?? "").trim().toLowerCase();
  if (!s) return null;

  const stamp = (y: number, m0: number) => {
    const d = new Date(y, m0, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  };

  // The anchor for anything relative: what they can see, else now.
  const base =
    displayed && /^\d{4}-\d{2}$/.test(displayed)
      ? new Date(Number(displayed.slice(0, 4)), Number(displayed.slice(5, 7)) - 1, 1)
      : new Date(today.getFullYear(), today.getMonth(), 1);

  if (/^\d{4}-\d{2}$/.test(s)) return s;

  if (/\b(prev|previous|last|before|back|earlier)\b/.test(s))
    return stamp(base.getFullYear(), base.getMonth() - 1);
  if (/\b(next|following|forward|after|ahead)\b/.test(s))
    return stamp(base.getFullYear(), base.getMonth() + 1);
  if (/\b(this|current|now)\b/.test(s))
    return stamp(today.getFullYear(), today.getMonth());

  // "july", "july 2026", "2026 july"
  const named = MONTH_NAMES.findIndex((m) => s.includes(m.slice(0, 3)));
  if (named >= 0) {
    const year = s.match(/\b(20\d{2})\b/);
    if (year) return stamp(Number(year[1]), named);
    // A bare month name means the nearest one — asking for "December" in
    // January means the one just gone, not eleven months away.
    const here = stamp(today.getFullYear(), named);
    const back = stamp(today.getFullYear() - 1, named);
    const fwd = stamp(today.getFullYear() + 1, named);
    const dist = (v: string) =>
      Math.abs(
        (Number(v.slice(0, 4)) * 12 + Number(v.slice(5, 7))) -
          (today.getFullYear() * 12 + today.getMonth() + 1)
      );
    return [here, back, fwd].sort((a, b) => dist(a) - dist(b))[0];
  }

  return null;
}
