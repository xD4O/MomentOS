/**
 * Which panels the timeline sidebar carries, and in what order.
 *
 * Stored as an ordered list of ids rather than a set of booleans: order is
 * half the point of a sidebar, since whatever sits at the top is what gets
 * read. Anything not in the list is off.
 *
 * A missing setting means "never chose" and gets the default arrangement —
 * not an empty sidebar, which is what an absent-means-nothing-enabled reading
 * would produce on every fresh install.
 */

export type WidgetId = "focus" | "then" | "orbit" | "systems" | "threads";

export const WIDGETS: { id: WidgetId; label: string; note: string }[] = [
  {
    id: "focus",
    label: "Focus",
    note: "What is slipping and what you keep circling, ranked by pressure rather than by date.",
  },
  {
    id: "then",
    label: "A month ago",
    note: "The entry from about a month back, and which of its topics have come up since.",
  },
  {
    id: "orbit",
    label: "Archive orbit",
    note: "The record count as an orbital track, with the period covered and coverage.",
  },
  {
    id: "systems",
    label: "Systems",
    note: "Transcription, indexing queue, media objects and agent spend.",
  },
  {
    id: "threads",
    label: "Open threads",
    note: "Unresolved loops, and the concepts that keep recurring.",
  },
];

export const DEFAULT_WIDGETS: WidgetId[] = ["focus", "then", "orbit", "systems", "threads"];

const VALID = new Set<string>(WIDGETS.map((w) => w.id));

/**
 * Read the stored arrangement, tolerating anything.
 *
 * Settings are edited by hand often enough on this box that a malformed value
 * has to degrade to the default rather than to a blank page. Unknown ids are
 * dropped so a widget removed from the code does not leave a hole, and
 * duplicates are collapsed so a bad write cannot render a panel twice.
 */
export function parseWidgets(raw: unknown): WidgetId[] {
  let list: unknown = raw;
  if (typeof raw === "string") {
    try {
      list = JSON.parse(raw);
    } catch {
      return DEFAULT_WIDGETS;
    }
  }
  if (!Array.isArray(list)) return DEFAULT_WIDGETS;
  const seen = new Set<string>();
  const out = list
    .filter((x): x is string => typeof x === "string")
    .filter((x) => VALID.has(x) && !seen.has(x) && (seen.add(x), true)) as WidgetId[];
  // An empty list is a real choice — a sidebar someone deliberately emptied —
  // but an unparseable one is not, and that case returned above.
  return out;
}
