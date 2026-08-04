/**
 * What someone calls a terminal session out loud.
 *
 * Kept apart from `lib/terminal.ts` because that module reaches for
 * child_process and the database, and this half has to run in the browser
 * where the voice tools live.
 *
 * Deliberately loose: nobody says "codex" cleanly every time, and "Claude
 * Code" arrives as "claude", "code", or both. Anything unrecognised returns
 * null rather than guessing — starting the wrong kind of session is worse
 * than asking which one was meant.
 */
export type TerminalKind = "shell" | "claude" | "codex" | "hermes";

export function terminalKind(raw: unknown): TerminalKind | null {
  const k = String(raw ?? "").trim().toLowerCase();
  if (!k) return null;
  // codex before claude: "codex" contains neither, but "claude code" contains
  // "code", and a bare "code" should mean Claude Code rather than Codex.
  if (k.includes("codex")) return "codex";
  if (k.includes("claude") || k.includes("code")) return "claude";
  if (k.includes("hermes") || k.includes("hermies")) return "hermes";
  if (k.includes("shell") || k.includes("bash") || k.includes("terminal"))
    return "shell";
  return null;
}
