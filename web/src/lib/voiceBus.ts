"use client";

/**
 * Voice commands crossing from the always-on controller (mounted in the root
 * layout) to whichever view can act on them.
 *
 * Delivery is two-channel on purpose. "Begin a video entry" usually has to
 * navigate first, so the capture view is not mounted yet when the command is
 * issued — a plain event would be shouted into an empty room. The command is
 * therefore also parked in sessionStorage and claimed by the view once it
 * mounts. Views already on screen get it immediately via the event.
 *
 * Parked commands are single-use and time-boxed: a stale "begin recording"
 * surfacing on a later navigation would start a recording nobody asked for.
 */

export type VoiceCommand =
  | { kind: "begin"; target: "video" | "audio" | "text" | "entry" }
  | { kind: "end" }
  | { kind: "cancel" }
  // Asked for mid-conversation, these come from the assistant rather than the
  // local grammar: while a call is up the controller stops sending clips for
  // matching, so "lock my page" has to arrive as a tool call.
  | { kind: "lock" }
  | { kind: "disarm" };

const EVENT = "momentos:voice-command";
const PARKED_KEY = "momentos_parked_voice_command";
// long enough to cover a route change, far short of a second conversation
const PARKED_TTL_MS = 15_000;

export function emitVoiceCommand(command: VoiceCommand) {
  try {
    sessionStorage.setItem(
      PARKED_KEY,
      JSON.stringify({ command, at: Date.now() })
    );
  } catch {
    /* private mode — the live event below still covers a mounted view */
  }
  window.dispatchEvent(new CustomEvent<VoiceCommand>(EVENT, { detail: command }));
}

/** Claim a command issued just before this view mounted. Single-use. */
export function claimParkedCommand(): VoiceCommand | null {
  try {
    const raw = sessionStorage.getItem(PARKED_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(PARKED_KEY);
    const { command, at } = JSON.parse(raw);
    if (!at || Date.now() - at > PARKED_TTL_MS) return null;
    return command as VoiceCommand;
  } catch {
    return null;
  }
}

/** Consumed live, so nothing is left parked for a later view to re-fire. */
export function clearParkedCommand() {
  try {
    sessionStorage.removeItem(PARKED_KEY);
  } catch {
    /* nothing to clear */
  }
}

export function onVoiceCommand(fn: (c: VoiceCommand) => void): () => void {
  const handler = (e: Event) => {
    clearParkedCommand();
    fn((e as CustomEvent<VoiceCommand>).detail);
  };
  window.addEventListener(EVENT, handler);
  return () => window.removeEventListener(EVENT, handler);
}

/** Views the agent may route to by voice. */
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
} as const;

export type ViewName = keyof typeof VIEWS;

/**
 * What people actually say for a view.
 *
 * "agents" collides with the assistant itself — asked for the agents view it
 * would open the live one, reasoning that agents are what you talk to. The
 * aliases settle it, and cover the names the rail uses rather than the route.
 */
const ALIASES: Record<string, string> = {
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
};

export function viewPath(name: string): string | null {
  const key = String(name ?? "").trim().toLowerCase().replace(/^the /, "");
  const resolved = ALIASES[key] ?? key;
  return (VIEWS as Record<string, string>)[resolved] ?? null;
}
