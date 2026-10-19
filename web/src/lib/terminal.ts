import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { db, USER_ID } from "@/lib/db";
import { parseMenu, pickOption, type Menu } from "@/lib/terminalMenu";

/**
 * Terminal sessions, backed by tmux.
 *
 * tmux is the session store rather than an implementation detail: it already
 * solves the hard half of this feature. Sessions outlive the browser tab, the
 * page reload, and a restart of the web process, which is what "saved
 * sessions" has to mean — a terminal that dies when you navigate away is a
 * log viewer, not a terminal. It also means you can attach to the same session
 * from a real shell (`tmux attach -t mos-…`) and see exactly what the browser
 * sees.
 *
 * Sessions are started inside a transient systemd scope. Without that they
 * land in this web service's own cgroup, and `systemctl restart memento-web`
 * — which has KillMode=mixed — SIGKILLs the whole group and destroys every
 * session. That was measured, not assumed: three sessions before a restart,
 * zero after. The scope puts the tmux server somewhere the service cannot
 * take it with it.
 *
 * There is deliberately no PTY here and no native dependency. tmux owns the
 * terminal; we drive it from outside with three verbs — send bytes, read the
 * screen, resize. Everything goes through spawn() with an argv array and never
 * a shell string, so nothing typed into the browser can be interpreted as a
 * command by anything other than the shell it is meant for.
 */

const PREFIX = "mos-";
/** Only ever names we generated. Anything else is refused before it reaches tmux. */
const ID = /^mos-(shell|claude|codex|hermes)-[0-9a-f]{8}$/;

export type Kind = "shell" | "claude" | "codex" | "hermes";

export const KINDS: Record<Kind, { label: string; bin: string | null }> = {
  shell: { label: "Shell", bin: null },
  claude: { label: "Claude Code", bin: "claude" },
  codex: { label: "Codex", bin: "codex" },
  hermes: { label: "Hermes", bin: "hermes" },
};

export type Session = {
  id: string;
  kind: Kind;
  label: string;
  createdAt: number;
  lastActivity: number;
  attached: boolean;
  cols: number;
  rows: number;
};

function spawned(
  bin: string,
  args: string[],
  timeoutMs = 5000
): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    const p = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      resolve({ ok, out });
    };
    const timer = setTimeout(() => {
      p.kill("SIGKILL");
      finish(false);
    }, timeoutMs);
    p.stdout.on("data", (d) => (out += d.toString()));
    p.on("error", () => {
      clearTimeout(timer);
      finish(false);
    });
    p.on("close", (code) => {
      clearTimeout(timer);
      finish(code === 0);
    });
  });
}

const tmux = (args: string[], timeoutMs = 5000) =>
  spawned("tmux", args, timeoutMs);

export function validId(id: string): boolean {
  return ID.test(id);
}

export async function listSessions(): Promise<Session[]> {
  const { ok, out } = await tmux([
    "list-sessions",
    "-F",
    "#{session_name}\t#{session_created}\t#{session_attached}\t#{window_activity}\t#{window_width}\t#{window_height}\t#{@mos_label}",
  ]);
  // No server running is the ordinary empty case, not a failure.
  if (!ok) return [];
  return out
    .split("\n")
    .filter((l) => l.startsWith(PREFIX))
    .map((l) => l.split("\t"))
    .filter((f) => validId(f[0]))
    .map((f) => ({
      id: f[0],
      kind: f[0].split("-")[1] as Kind,
      label: f[6] || KINDS[f[0].split("-")[1] as Kind]?.label || f[0],
      createdAt: Number(f[1]) * 1000,
      lastActivity: Number(f[3]) * 1000,
      attached: f[2] === "1",
      cols: Number(f[4]) || 80,
      rows: Number(f[5]) || 24,
    }))
    .sort((a, b) => b.lastActivity - a.lastActivity);
}

export async function createSession(
  kind: Kind,
  opts: { cwd?: string; label?: string; cols?: number; rows?: number } = {}
): Promise<Session | { error: string }> {
  if (!KINDS[kind]) return { error: "unknown kind" };
  const id = `${PREFIX}${kind}-${randomBytes(4).toString("hex")}`;
  const bin = KINDS[kind].bin;

  /**
   * Run through a login shell so the agent CLIs are on PATH — they live in
   * ~/.local/bin, which a systemd user service does not inherit.
   *
   * And when the agent exits, drop to a shell rather than letting the pane
   * die: a session that vanishes the moment a CLI quits loses whatever it
   * printed on the way out, which is usually the part you wanted.
   */
  const script = bin
    ? `${bin}; printf '\\n[%s exited — shell]\\n' ${JSON.stringify(bin)}; exec bash -l`
    : "exec bash -l";

  const args = [
    "new-session",
    "-d",
    "-s",
    id,
    "-x",
    String(Math.min(Math.max(opts.cols ?? 120, 20), 400)),
    "-y",
    String(Math.min(Math.max(opts.rows ?? 32, 5), 200)),
  ];
  if (opts.cwd) args.push("-c", opts.cwd);
  args.push("bash", "-lc", script);

  // Started through systemd-run so the tmux server lives in its own scope
  // rather than in this service's cgroup — see the note at the top. Only the
  // first session actually spawns a server; the rest reach it over its socket
  // and the scope they were launched from falls away harmlessly.
  const { ok } = await spawned("systemd-run", [
    "--user",
    "--scope",
    "--quiet",
    "tmux",
    ...args,
  ]);
  if (!ok) {
    // No systemd-run (a container, another init) — still start the session,
    // and accept that a restart of this service will take it down.
    const plain = await tmux(args);
    if (!plain.ok) return { error: "tmux could not start a session" };
  }

  // Metadata lives in tmux too, so a session is fully self-describing and
  // survives anything that happens to the database.
  await tmux(["set-option", "-t", id, "@mos_label", opts.label || KINDS[kind].label]);
  // Keep the pane after the process exits rather than tearing the session down.
  await tmux(["set-option", "-t", id, "remain-on-exit", "on"]);

  const found = (await listSessions()).find((s) => s.id === id);
  return found ?? { error: "session did not come up" };
}

export async function killSession(id: string): Promise<boolean> {
  if (!validId(id)) return false;
  return (await tmux(["kill-session", "-t", id])).ok;
}

export async function renameSession(id: string, label: string): Promise<boolean> {
  if (!validId(id)) return false;
  return (await tmux(["set-option", "-t", id, "@mos_label", label.slice(0, 60)])).ok;
}

export type Screen = {
  alive: boolean;
  lines: string[];
  cx: number;
  cy: number;
  cols: number;
  rows: number;
  /** How many lines tmux is holding above the visible pane. */
  history: number;
  /** How far back this frame is. 0 is live. */
  offset: number;
};

/**
 * The visible screen, with colour.
 *
 * `-e` keeps the escape sequences so xterm renders what tmux rendered, which
 * is what makes full-screen agent UIs work at all — tmux has already done the
 * hard job of interpreting them into a grid.
 */
export async function capture(id: string, offset = 0): Promise<Screen | null> {
  if (!validId(id)) return null;

  const meta0 = await tmux([
    "display-message",
    "-p",
    "-t",
    id,
    "#{cursor_x}\t#{cursor_y}\t#{window_width}\t#{window_height}\t#{pane_dead}\t#{history_size}",
  ]);
  if (!meta0.ok) return null;
  const f = meta0.out.trim().split("\t");
  const rows = Number(f[3]) || 24;
  const history = Number(f[5]) || 0;
  const back = Math.min(Math.max(Math.round(offset), 0), history);

  /**
   * Scrolled frames are a window into tmux's own history, taken with -S/-E
   * rather than by putting the pane into copy mode. Copy mode is visible state
   * on the session — anyone attached from a real shell would see the view
   * jump, and it changes how the running program is fed keys. Reading a window
   * leaves the pane exactly as it was; `pane_in_mode` stays 0 throughout.
   */
  const pane = await tmux(
    back > 0
      ? ["capture-pane", "-p", "-e", "-t", id, "-S", `-${back}`, "-E", String(rows - 1 - back)]
      : ["capture-pane", "-p", "-e", "-t", id]
  );
  if (!pane.ok) return null;
  return {
    alive: f[4] !== "1",
    // capture-pane ends with a newline; the trailing empty string is not a row
    lines: pane.out.replace(/\n$/, "").split("\n"),
    // A scrolled frame has no live cursor to show — parking it at the top
    // left keeps it out of the middle of history someone is reading.
    cx: back > 0 ? 0 : Number(f[0]) || 0,
    cy: back > 0 ? 0 : Number(f[1]) || 0,
    cols: Number(f[2]) || 80,
    rows,
    history,
    offset: back,
  };
}

/**
 * Type into the session.
 *
 * Sent as hex rather than as text or as tmux key names, which sidesteps a
 * mapping table entirely: arrow keys, Ctrl-C, Escape, tab completion and
 * multi-byte characters are all just bytes, and tmux delivers them verbatim.
 */
export async function sendBytes(id: string, data: string): Promise<boolean> {
  if (!validId(id) || !data) return false;
  const bytes = Buffer.from(data, "utf8");
  if (bytes.length > 4096) return false;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0"));
  return (await tmux(["send-keys", "-t", id, "-H", ...hex])).ok;
}

/** The visible screen as plain text, for reading rather than rendering. */
export async function screenText(id: string): Promise<string[] | null> {
  if (!validId(id)) return null;
  const pane = await tmux(["capture-pane", "-p", "-J", "-t", id]);
  return pane.ok ? pane.out.replace(/\n$/, "").split("\n") : null;
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type Choice =
  | { menu: false }
  | { menu: true; question: string; options: string[]; chosen: null }
  | { menu: true; question: string; options: string[]; chosen: string }
  | { menu: true; question: string; options: string[]; error: string };

/**
 * Answer a pick-one menu on screen — see lib/terminalMenu.ts for why typing
 * "yes" into one is not an answer.
 *
 * The highlight is moved one step at a time and re-read after each, and Enter
 * is pressed only once the line under the cursor is the one that was meant.
 * If the screen changes underneath — a dialog that wraps, redraws, or goes
 * away — nothing is confirmed.
 */
export async function chooseOption(id: string, answer: string): Promise<Choice | null> {
  const first = await screenText(id);
  if (!first) return null;
  const menu = parseMenu(first);
  if (!menu) return { menu: false };

  const base = { menu: true as const, question: menu.question, options: menu.options.map((o) => o.label) };
  const target = pickOption(menu.options, answer);
  if (target == null) return { ...base, chosen: null };
  const want = menu.options[target].label;

  let now: Menu | null = menu;
  for (let step = 0; step <= menu.options.length + 1; step++) {
    if (!now || now.options.length !== menu.options.length)
      return { ...base, error: "the menu changed before it could be answered" };
    if (now.selected === target) break;
    await sendBytes(id, now.selected < target ? "\x1b[B" : "\x1b[A");
    await pause(80);
    const lines = await screenText(id);
    now = lines ? parseMenu(lines) : null;
  }
  if (!now || now.selected !== target || now.options[target]?.label !== want)
    return { ...base, error: "could not move the highlight onto that option" };

  await sendBytes(id, "\r");
  return { ...base, chosen: want };
}

export async function resize(id: string, cols: number, rows: number): Promise<boolean> {
  if (!validId(id)) return false;
  const c = Math.min(Math.max(Math.round(cols), 20), 400);
  const r = Math.min(Math.max(Math.round(rows), 5), 200);
  return (await tmux(["resize-window", "-t", id, "-x", String(c), "-y", String(r)])).ok;
}

/**
 * Is the terminal switched on?
 *
 * This is the widest capability the application has — wider than the agents,
 * which are read-only and only answer questions. This one runs anything, as
 * you. So it stays off until deliberately enabled, for the same reason the
 * agents do: a stolen session cookie should not also be a shell. The switch
 * lives on the page itself, so turning it on is one click rather than a hunt.
 */
export async function terminalEnabled(): Promise<boolean> {
  const { rows } = await db.query(
    `SELECT coalesce(settings->>'terminal_enabled','false') = 'true' AS on
       FROM users WHERE id = $1`,
    [USER_ID]
  );
  return rows[0]?.on === true;
}
