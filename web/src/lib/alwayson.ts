import { verifyAgainst } from "@/lib/passphrase";

/**
 * Always-on command grammar.
 *
 * These phrases are matched here rather than by the conversational model on
 * purpose: "stop the recording" has to work when the network is down or the
 * agent is mid-sentence, so it must never depend on a round trip.
 *
 * Matching is deliberately loose. Wake clips are transcribed by a tiny local
 * whisper model, and it mishears — measured on this box, "Memento, end video
 * entry" came back as "Memento and Video Entry". An exact matcher would have
 * left you unable to stop a recording by voice, so every action word carries
 * its observed confusions.
 */

export const DEFAULT_WAKE = "hey memento";

/** lowercase, strip punctuation, collapse whitespace, spell out digits-free */
export function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Observed and phonetically-likely mishearings. "and" for "end" is measured,
// not hypothetical — see the note above.
const ACTIONS: Record<string, string[]> = {
  begin: ["begin", "began", "beginning", "start", "started"],
  end: ["end", "and", "ends", "finish", "finished", "stop", "stopped"],
  lock: ["lock", "locked", "log", "lockup", "lock up"],
  // Matched fuzzily below rather than from this list; kept for the addressed
  // form ("Memento, disarm"). Imperatives only — "disarming" and "disarmed"
  // are ordinary adjectives and must not switch off the microphone.
  disarm: ["disarm", "disarms"],
  cancel: ["cancel", "cancelled", "discard", "scrap"],
};

const OBJECTS: Record<string, string[]> = {
  video: ["video", "video entry", "video log"],
  audio: ["audio", "audio entry", "audio log", "voice entry"],
  text: ["text", "text entry", "written entry", "writing"],
  entry: ["entry", "entries", "recording", "record", "session"],
};

export type Command =
  | { kind: "begin"; target: "video" | "audio" | "text" | "entry" }
  | { kind: "end" }
  | { kind: "cancel" }
  | { kind: "lock" }
  | { kind: "disarm" };

function wordsOf(text: string): string[] {
  return normalize(text).split(" ").filter(Boolean);
}

/** Levenshtein, bailing out as soon as it exceeds `max`. */
function within(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  if (a === b) return true;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      best = Math.min(best, cur[j]);
    }
    if (best > max) return false;
    prev = cur;
  }
  return prev[b.length] <= max;
}

/**
 * Does this token name the assistant?
 *
 * The wake model mishears the assistant's name — measured here, "Hey Memento"
 * came back as "Hey, Momento", which an exact matcher rejected and which would
 * have made the wake word simply not work. One edit of slack absorbs that
 * whole family (momento, mementos, memente).
 *
 * The bound is deliberately 1 and not 2: "moment" sits exactly two edits from
 * "memento", and at that threshold every "give me a moment" in the room would
 * wake the microphone.
 */
export function nameMatches(word: string, name = "memento"): boolean {
  return within(word, normalize(name), word.length <= 4 ? 0 : 1);
}

// A leading greeting is not part of the name: "hey jarvis" is addressed to
// "jarvis", and the greeting is the word the wake model drops most often.
const GREETINGS = new Set(["hey", "hi", "hello", "ok", "okay", "yo", "oi"]);

/** The words of a wake phrase that name the assistant: "hey jarvis" -> ["jarvis"]. */
export function wakeName(wake = DEFAULT_WAKE): string[] {
  const all = normalize(wake).split(" ").filter(Boolean);
  const rest = GREETINGS.has(all[0] ?? "") ? all.slice(1) : all;
  return rest.length ? rest : all.length ? all : ["memento"];
}

/**
 * What a clip has to contain to count as addressing the assistant.
 *
 * The name on its own, when it is distinctive enough to stand alone —
 * "memento", "jarvis", "computer". A single short name is not: set the phrase
 * to "hey there" and the name alone is "there", which one edit away also
 * matches "where", "these" and "here", so every other sentence in the room
 * would open the microphone. Those need the whole phrase.
 */
function addressedBy(wake: string): string[] {
  const name = wakeName(wake);
  if (name.length > 1 || name[0].length >= 6) return name;
  return normalize(wake).split(" ").filter(Boolean);
}

/**
 * Index just past the first place `target` occurs in `words`, or -1.
 * `lastStart` limits how far into the clip it may begin.
 */
function findPhrase(words: string[], target: string[], lastStart = Infinity): number {
  for (let i = 0; i + target.length <= words.length && i <= lastStart; i++)
    if (target.every((t, k) => nameMatches(words[i + k], t))) return i + target.length;
  return -1;
}

function actionAt(words: string[], i: number): string | null {
  for (const [canon, variants] of Object.entries(ACTIONS)) {
    // check two-word variants first ("lock up") so they win over "lock"
    const two = `${words[i]} ${words[i + 1] ?? ""}`.trim();
    if (variants.includes(two)) return canon;
    if (variants.includes(words[i])) return canon;
  }
  return null;
}

function objectAfter(words: string[], i: number): string | null {
  const rest = words.slice(i).join(" ");
  for (const [canon, variants] of Object.entries(OBJECTS)) {
    if (canon === "entry") continue; // generic: only if nothing specific hits
    if (variants.some((v) => rest.includes(v))) return canon;
  }
  return OBJECTS.entry.some((v) => rest.includes(v)) ? "entry" : null;
}

/**
 * A safety-critical command, or null. Requires the assistant's name somewhere
 * in the clip so ordinary conversation about "starting" something can't
 * trigger a recording.
 */
export function matchCommand(text: string, wake = DEFAULT_WAKE): Command | null {
  const words = wordsOf(text);

  /**
   * "Disarm" is the one command that does not need the assistant's name.
   *
   * Every other command starts something, so requiring the name guards against
   * a stray sentence acting on your behalf. This one only ever *stops* the
   * microphone — the worst a false positive can do is switch off something you
   * wanted on, which you undo with a click. Needing to address the assistant
   * by name to make it stop listening is the wrong way round.
   */
  const flat = normalize(text);
  // Locking is a stopping action too, so like disarm it does not need the
  // assistant's name — but "lock" alone is far too ordinary a word ("lock the
  // door", "locked in"), so only these explicit phrasings count.
  if (
    /\block (the|my) (page|screen|console)\b/.test(flat) ||
    flat.includes("lock it up")
  )
    return { kind: "lock" };
  // One edit of slack, for the same reason the assistant's name gets it:
  // measured here, "Disarm" was transcribed "Dissarm". At one edit the only
  // dictionary neighbour is "disarms", which is wanted anyway. Two would admit
  // "discard" and "diary" — a cancel command and a journalling word.
  if (
    words.some((w) => within(w, "disarm", 1)) ||
    flat.includes("stand down") ||
    flat.includes("stop listening") ||
    /\bturn (off|of) (the )?(voice|voice agent|agent|mic|microphone)\b/.test(flat)
  )
    return { kind: "disarm" };

  // Commands are addressed by whatever the assistant is called here, not by a
  // hardcoded "memento" — a renamed wake phrase used to leave every command
  // still answering only to the old name.
  const after = findPhrase(words, addressedBy(wake));
  if (after === -1) return null;

  for (let i = after; i < words.length; i++) {
    const action = actionAt(words, i);
    if (!action) continue;
    const obj = objectAfter(words, i + 1);
    if (action === "lock") return { kind: "lock" };
    if (action === "disarm") return { kind: "disarm" };
    // an action word with no object is just conversation ("memento, and then…")
    if (!obj) continue;
    if (action === "begin")
      return { kind: "begin", target: obj as "video" | "audio" | "text" | "entry" };
    if (action === "end") return { kind: "end" };
    if (action === "cancel") return { kind: "cancel" };
  }
  return null;
}

/**
 * Did this clip wake us? Returns the rest of the utterance so "hey memento,
 * what's the weather" carries the question into the session instead of making
 * you say it twice.
 */
export function matchWake(
  text: string,
  wake = DEFAULT_WAKE
): { matched: boolean; utterance: string } {
  const words = wordsOf(text);
  // The name carries the wake rather than the whole phrase where it can: a
  // dropped "hey" is the single most common transcription of "hey memento",
  // and requiring the prefix would reject it. See addressedBy for when it
  // can't.
  const full = normalize(wake).split(" ").filter(Boolean);
  const name = addressedBy(wake);
  let after = findPhrase(words, full);
  if (after === -1 && name.length < full.length) {
    // "memento" was measured against real speech in this room and is matched
    // anywhere. Any other name is usually an ordinary word too — "see you
    // friday" must not wake "hey friday" — so without its greeting it counts
    // only where someone addressing it would put it: at the start, allowing
    // one word of hesitation before it.
    const isDefault = normalize(wake) === DEFAULT_WAKE;
    after = findPhrase(words, name, isDefault ? Infinity : 1);
  }
  if (after === -1) return { matched: false, utterance: "" };
  return { matched: true, utterance: words.slice(after).join(" ") };
}

/**
 * Check a spoken unlock phrase against the stored hash.
 *
 * The phrase is hashed, so this cannot fuzzy-match; instead every 3-word
 * window of the clip is tried, which absorbs the leading noise a spoken
 * unlock usually carries ("uh, correct horse battery"). Windows are capped so
 * a long clip can't turn one unlock into a scrypt denial-of-service.
 */
export function checkPassphrase(
  text: string,
  storedHash: string | null,
  wordCount = 3
): boolean {
  if (!storedHash) return false;
  const words = wordsOf(text);
  if (words.length < wordCount) return false;
  const windows = Math.min(words.length - wordCount + 1, 12);
  for (let i = 0; i < windows; i++) {
    const candidate = words.slice(i, i + wordCount).join(" ");
    try {
      if (verifyAgainst(storedHash, candidate)) return true;
    } catch {
      /* malformed stored hash — treat as no match */
    }
  }
  return false;
}
