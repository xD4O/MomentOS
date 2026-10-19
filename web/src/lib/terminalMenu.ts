/**
 * Reading and answering the pick-one menus that agent CLIs put on screen.
 *
 * "Do you trust this folder?" is the first thing Claude Code asks in a new
 * directory, and its cursor starts on "No, exit". Answered the obvious way —
 * type "yes", press Enter — the letters are ignored, Enter confirms the
 * highlighted option, and the session quits. Escape quits too. So a spoken
 * "yes" has to become arrow keys onto the right line, a check that the right
 * line really is highlighted, and only then Enter.
 *
 * Pure text in, decisions out: no tmux here, so it can be tested on captured
 * screens and imported anywhere.
 */

export type MenuOption = {
  label: string;
  /** The number printed before it, when the menu numbers its options. */
  number: number | null;
};

export type Menu = {
  options: MenuOption[];
  selected: number;
  /** The few lines above the options — usually the question being asked. */
  question: string;
};

// The highlight markers Claude Code, Codex and Ink-based CLIs draw. A bare
// ">" is not one: Codex starts its trust screen with "> You are in …".
const MARKERS = "❯›▸▶➤";
const NUMBERED = /^(\d{1,2})[.)]\s+/;

const lead = (s: string) => s.length - s.trimStart().length;

/**
 * Find the menu on screen, if there is one.
 *
 * The bottom-most highlighted line wins, since that is the live dialog rather
 * than something left in the scrollback. Its siblings are the lines that start
 * in the same column; more deeply indented lines are wrapped descriptions and
 * are skipped; a blank line or anything further left ends the menu. A single
 * line is not a menu — Claude Code's own input prompt is drawn with "❯".
 */
export function parseMenu(lines: string[]): Menu | null {
  let at = -1;
  let markCol = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    const c = lead(l);
    if (MARKERS.includes(l[c] ?? "") && l[c + 1] === " " && l.slice(c + 1).trim()) {
      at = i;
      markCol = c;
      break;
    }
  }
  if (at < 0) return null;

  const contentCol = markCol + 1 + lead(lines[at].slice(markCol + 1));
  const selectedText = lines[at].slice(contentCol).trimEnd();
  const numbered = NUMBERED.test(selectedText);

  const isOption = (l: string) => {
    if (!l.trim() || lead(l) !== contentCol) return false;
    const text = l.slice(contentCol);
    return !numbered || NUMBERED.test(text);
  };
  const isContinuation = (l: string) => !!l.trim() && lead(l) > contentCol;

  const rows: { line: number; text: string }[] = [{ line: at, text: selectedText }];
  for (let j = at - 1; j >= 0; j--) {
    if (isOption(lines[j])) rows.unshift({ line: j, text: lines[j].slice(contentCol).trimEnd() });
    else if (!isContinuation(lines[j])) break;
  }
  for (let j = at + 1; j < lines.length; j++) {
    if (isOption(lines[j])) rows.push({ line: j, text: lines[j].slice(contentCol).trimEnd() });
    else if (!isContinuation(lines[j])) break;
  }
  if (rows.length < 2) return null;

  const options = rows.map((r) => {
    const m = r.text.match(NUMBERED);
    return {
      label: m ? r.text.slice(m[0].length).trim() : r.text.trim(),
      number: m ? Number(m[1]) : null,
    };
  });

  const top = rows[0].line;
  const question = lines
    .slice(Math.max(0, top - 12), top)
    .map((l) => l.trim())
    .filter((l) => l && l !== "Security guide")
    .slice(-6)
    .join(" ")
    .slice(-500);

  return { options, selected: rows.findIndex((r) => r.line === at), question };
}

const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);

const YES = new Set([
  "yes", "yeah", "yep", "yup", "sure", "ok", "okay", "trust", "allow", "approve",
  "accept", "continue", "proceed", "confirm",
]);
const NO = new Set([
  "no", "nope", "nah", "dont", "deny", "decline", "exit", "quit", "cancel",
  "reject", "stop",
]);

/** Whichever of yes or no is said first: "don't trust" is no, "yes, don't ask again" is yes. */
function polarity(w: string[]): "yes" | "no" | null {
  for (const x of w) {
    if (YES.has(x)) return "yes";
    if (NO.has(x)) return "no";
  }
  return null;
}

const ORDINALS: Record<string, number> = {
  one: 1, first: 1, two: 2, second: 2, three: 3, third: 3, four: 4, fourth: 4,
  five: 5, fifth: 5,
};
// Words that carry no choice: "the", "option", "folder" in "trust the folder".
const FILLER = new Set([
  "the", "a", "an", "i", "it", "this", "that", "one", "option", "number", "pick",
  "choose", "select", "go", "with", "please", "and", "to", "of", "for",
]);

/**
 * Which option was meant, or null when it is not clear.
 *
 * In order: a number ("2", "the second one"); the label itself; then yes or
 * no, which picks the first option on that side — the plain "Yes" rather than
 * "Yes, and don't ask again", unless the extra words were said too. Last, a
 * unique best overlap of meaningful words. Null rather than a guess: a wrong
 * Enter on these menus can quit the session or grant a permission.
 */
export function pickOption(options: MenuOption[], answer: string): number | null {
  const said = words(answer);
  if (!said.length) return null;

  const num =
    said.length <= 3
      ? said.map((w) => (/^\d+$/.test(w) ? Number(w) : ORDINALS[w])).find((n) => n != null)
      : undefined;
  if (num != null && said.every((w) => FILLER.has(w) || /^\d+$/.test(w) || ORDINALS[w])) {
    const byNumber = options.findIndex((o) => o.number === num);
    if (byNumber >= 0) return byNumber;
    if (num >= 1 && num <= options.length) return num - 1;
  }

  const flat = said.join(" ");
  const labels = options.map((o) => words(o.label));
  const exact = labels.findIndex((l) => l.join(" ") === flat);
  if (exact >= 0) return exact;

  const meaningful = (w: string[]) => w.filter((x) => !FILLER.has(x));
  const overlap = (l: string[]) => {
    const set = new Set(l);
    return new Set(meaningful(said).filter((w) => set.has(w))).size;
  };

  const side = polarity(said);
  if (side) {
    const same = labels.map((l, i) => ({ i, l })).filter(({ l }) => polarity(l) === side);
    if (same.length) {
      // First on that side, unless another on the same side matches more of
      // what was said.
      let best = same[0];
      for (const c of same) if (overlap(c.l) > overlap(best.l)) best = c;
      return best.i;
    }
  }

  const scores = labels.map(overlap);
  const top = Math.max(...scores);
  if (top >= 1 && scores.filter((s) => s === top).length === 1) return scores.indexOf(top);
  return null;
}
