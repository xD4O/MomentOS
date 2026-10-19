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
  // The rail's own labels, where they differ from the route. These are what
  // people read on screen and therefore what they say.
  stat: "stats",
  statistics: "stats",
  metrics: "stats",
  dashboard: "stats",
  "star map": "starmap",
  stars: "starmap",
  constellation: "starmap",
  "life story": "story",
  debrief: "debriefs",
  "weekly debrief": "debriefs",
  "weekly debriefs": "debriefs",
  recorder: "record",
  capture: "record",
  recording: "record",
  pin: "pins",
  notes: "pins",
  "about me": "profile",
  preferences: "settings",
  options: "settings",
  config: "settings",
  agent: "agents",
};

/**
 * The name on the rail for each view, where it isn't the view's own name.
 * Told to the model alongside the list: it was offered "stats" while the
 * person was looking at a button that says "Telemetry".
 */
const RAIL_LABELS: Partial<Record<ViewName, string>> = {
  stats: "telemetry",
};

// Words that frame a request rather than name a view: "go to the telemetry
// page" names one thing, and it is "telemetry".
const FILLER = new Set([
  "the", "my", "a", "an", "to", "go", "open", "show", "me", "pull", "up",
  "bring", "take", "navigate", "switch", "please", "page", "view", "screen",
  "tab", "section", "panel", "module", "window",
]);

/** Levenshtein within a bound — enough to absorb a mistranscription. */
function near(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++)
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    prev = cur;
  }
  return prev[b.length] <= max;
}

/**
 * Resolve whatever was said into a route, or null.
 *
 * Exact names and aliases first. Then the same with the framing words taken
 * out, since the model passes through what it heard — "telemetry page", "the
 * calendar view" — about as often as the bare name. Then single words inside
 * the phrase, then a one-edit fuzzy match for mistranscriptions ("telemtry").
 * The fuzzy step only applies to words of five letters or more: below that,
 * one edit covers too much of the dictionary ("pins" and "pens", "log" and
 * "dog") to mean anything.
 */
export function viewPath(name: string): string | null {
  const views = VIEWS as Record<string, string>;
  const lookup = (k: string) => {
    const resolved = VIEW_ALIASES[k] ?? k;
    return views[resolved] ?? null;
  };

  const flat = String(name ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!flat) return null;

  const direct = lookup(flat);
  if (direct) return direct;

  const words = flat.split(" ").filter((w) => !FILLER.has(w));
  const core = words.join(" ");
  if (core) {
    const hit = lookup(core);
    if (hit) return hit;
  }

  for (const w of words) {
    const hit = lookup(w);
    if (hit) return hit;
  }

  const names = [...Object.keys(VIEWS), ...Object.keys(VIEW_ALIASES)];
  for (const w of [core, ...words]) {
    if (w.length < 5) continue;
    const close = names.find((n) => n.length >= 5 && near(w, n, 1));
    if (close) return lookup(close);
  }
  return null;
}

/** The one sentence both providers are told. Derived, never transcribed. */
export const VIEW_LIST =
  (Object.keys(VIEWS) as ViewName[])
    .map((v) => (RAIL_LABELS[v] ? `${v} (shown as "${RAIL_LABELS[v]}")` : v))
    .join(", ") +
  '. Pass the view name; the name shown on the rail, like "telemetry", also works.';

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
