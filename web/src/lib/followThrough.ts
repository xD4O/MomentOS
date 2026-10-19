/**
 * Follow-through: what was said against what was tracked and done.
 *
 * Action items are pulled out of entries by the model ("Fix transcription
 * bug"); pins are what got written down as reminders. Nothing links the two
 * except, sometimes, the entry a pin came from — so they are matched by
 * words as well. The matching is deliberately simple and explainable: shared
 * meaningful words over the shorter phrase. It is a mirror, not a grade, and
 * an occasional wrong pairing costs nothing but a line in a list.
 */

const STOP = new Set([
  "a", "an", "the", "to", "for", "of", "on", "in", "with", "and", "or", "my",
  "i", "me", "it", "this", "that", "is", "be", "do", "up", "about", "at", "by",
  "from", "into", "some", "more", "get", "go", "make", "need", "should", "will",
  "work", "working", "continue", "start", "finish", "complete", "goal",
]);

/** Meaningful word stems: "Fixing the transcripts" → fix, transcript. */
export function stems(s: string): Set<string> {
  return new Set(
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 1 && !STOP.has(w))
      .map((w) => w.replace(/(ing|ed|es|s)$/, "") || w)
  );
}

/** Same word, or one a 3+ letter abbreviation of the other: "doc" and "documentation". */
const sameWord = (x: string, y: string) =>
  x === y || (Math.min(x.length, y.length) >= 3 && (x.startsWith(y) || y.startsWith(x)));

/** Shared stems over the shorter phrase, 0..1. */
export function similarity(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const w of a) if ([...b].some((v) => sameWord(w, v))) shared++;
  return shared / Math.min(a.size, b.size);
}

export type Said = {
  id: string;
  label: string;
  entryId: string;
  at: Date;
  /** Seconds into the entry, for a link that plays from there. */
  t: number | null;
};

export type Pin = {
  id: string;
  text: string;
  status: "active" | "done" | "dismissed";
  entryId: string | null;
  createdAt: Date;
  updatedAt: Date;
  dueOn: string | null;
};

export type Unpinned = {
  label: string;
  /** How many times it came up. */
  times: number;
  first: Date;
  last: Date;
  /** The most recent mention, to link to. */
  entryId: string;
  t: number | null;
};

export type FollowThrough = {
  said: number;
  tracked: number;
  pins: { done: number; active: number; dismissed: number; overdue: number };
  /** Median days from pinned to done, using the last update as "done". */
  medianDaysToDone: number | null;
  unpinned: Unpinned[];
  oldestOpen: { id: string; text: string; days: number; overdueBy: number | null }[];
};

const DAY = 864e5;

const PAST = new Set(["overcame", "did", "was", "went", "made", "got", "had", "took", "finished", "completed"]);

/**
 * Whether an extracted action item is a thing still to do.
 *
 * The extraction model also returns things already done ("overcame
 * poverty", "Lease Renewal Complete") and remarks about the reminders
 * themselves ("set reminders"). Those are not intentions to follow through
 * on, and listing them as unpinned is noise.
 */
export function isIntention(label: string): boolean {
  const w = label.toLowerCase().replace(/[^a-z\s]/g, " ").trim().split(/\s+/);
  if (!w[0]) return false;
  if (PAST.has(w[0]) || (w[0].endsWith("ed") && w[0].length > 4)) return false;
  if (/\b(complete|done|finished)$/.test(w.join(" "))) return false;
  if (w.some((x) => x === "reminder" || x === "reminders")) return false;
  return true;
}

export function followThrough(allSaid: Said[], pins: Pin[], today = new Date()): FollowThrough {
  const said = allSaid.filter((x) => isIntention(x.label));
  const pinStems = pins.map((p) => ({ p, s: stems(p.text) }));

  // A thing said counts as tracked if a pin came from the same entry and
  // shares a word with it, or any pin says much the same thing.
  const trackedBy = (x: Said) => {
    const s = stems(x.label);
    return pinStems.some(
      ({ p, s: ps }) =>
        (p.entryId === x.entryId && similarity(s, ps) > 0) || similarity(s, ps) >= 0.6
    );
  };

  const untracked = said.filter((x) => !trackedBy(x));

  // The same intention said in different entries is one item said several
  // times — which is exactly the interesting part.
  const groups: { s: Set<string>; items: Said[] }[] = [];
  for (const x of [...untracked].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    const s = stems(x.label);
    const g = groups.find((g) => similarity(g.s, s) >= 0.6);
    if (g) {
      g.items.push(x);
      for (const w of s) g.s.add(w);
    } else groups.push({ s, items: [x] });
  }
  const unpinned = groups
    .map((g) => {
      const last = g.items[g.items.length - 1];
      return {
        label: last.label,
        times: g.items.length,
        first: g.items[0].at,
        last: last.at,
        entryId: last.entryId,
        t: last.t,
      };
    })
    .sort((a, b) => b.times - a.times || b.last.getTime() - a.last.getTime());

  const done = pins.filter((p) => p.status === "done");
  const days = done
    .map((p) => (p.updatedAt.getTime() - p.createdAt.getTime()) / DAY)
    .sort((a, b) => a - b);
  const median = days.length
    ? days.length % 2
      ? days[(days.length - 1) / 2]
      : (days[days.length / 2 - 1] + days[days.length / 2]) / 2
    : null;

  const todayStr = today.toLocaleDateString("en-CA");
  const active = pins.filter((p) => p.status === "active");
  const overdueBy = (p: Pin) =>
    p.dueOn && p.dueOn < todayStr
      ? Math.round((new Date(`${todayStr}T12:00:00`).getTime() - new Date(`${p.dueOn}T12:00:00`).getTime()) / DAY)
      : null;

  return {
    said: said.length,
    tracked: said.length - untracked.length,
    pins: {
      done: done.length,
      active: active.length,
      dismissed: pins.filter((p) => p.status === "dismissed").length,
      overdue: active.filter((p) => overdueBy(p) != null).length,
    },
    medianDaysToDone: median,
    unpinned,
    oldestOpen: active
      .map((p) => ({
        id: p.id,
        text: p.text,
        days: Math.floor((today.getTime() - p.createdAt.getTime()) / DAY),
        overdueBy: overdueBy(p),
      }))
      .sort((a, b) => b.days - a.days),
  };
}
