"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { VIEWS, emitVoiceCommand, viewPath } from "@/lib/voiceBus";
import { resolveMonth } from "@/lib/views";
import { terminalKind } from "@/lib/terminalKinds";
import { emitAnswer } from "@/lib/answerBus";

const AvatarLive = dynamic(() => import("@/components/AvatarLive"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full items-center justify-center">
      <span className="label pulse">Materializing avatar…</span>
    </div>
  ),
});

type Mode = "idle" | "connecting" | "live" | "ending" | "nokey" | "error";
type Turn = { speaker: "user" | "agent"; text: string; t: number };
type RecMode = "video" | "audio" | "off";
type Presence = "waveform" | "ring" | "avatar";
type SessionMode = "converse" | "listen";
type Provider = "openai" | "elevenlabs";

/** Minimal surface of @elevenlabs/client's Conversation that we drive. */
type ElevenConversation = {
  endSession: () => Promise<void>;
  getInputVolume: () => number;
  getOutputVolume: () => number;
  /** adds context silently — does NOT prompt a reply */
  sendContextualUpdate: (text: string) => void;
  /** prompts a reply, which is the only way to make the agent speak unbidden */
  sendUserMessage: (text: string) => void;
};

/** Wall clock, behind a call the React compiler won't read as render-impure. */
const now = () => Date.now();

/** Diagnostics hook — `__memento_pc` in the console during a live session. */
function exposeDebugHandle(pc: RTCPeerConnection) {
  (globalThis as unknown as { __memento_pc?: RTCPeerConnection }).__memento_pc = pc;
}

/** What the agent is told after answering, or failing to answer, a terminal menu. */
function menuResult(r: {
  question?: string;
  options?: string[];
  chosen?: string | null;
  error?: string;
}) {
  if (r.chosen)
    return {
      chosen: r.chosen,
      asked: r.question,
      note: "Confirmed. Say which option you picked in a few words.",
    };
  if (r.error) return { error: r.error, asked: r.question, options: r.options };
  return {
    error: "unclear_choice",
    asked: r.question,
    options: r.options,
    note: "It is waiting on one of these and nothing was confirmed. Read the options out and ask which one, then call terminal_choose.",
  };
}

/**
 * The tools the agent can call. Both providers dispatch to the same handlers —
 * only the transport differs, so the behaviour can't drift.
 *
 * `nav` is injected rather than imported because routing belongs to the
 * component; the tool layer stays free of React.
 */
async function runTool(
  name: string,
  args: Record<string, unknown>,
  nav?: (view: string, raw?: boolean) => boolean,
  onDispatch?: (taskId: string, label: string) => void
) {
  try {
    if (name === "show_view") {
      const view = String(args.view ?? "");
      if (!nav) return { error: "navigation unavailable" };

      // "The previous month" is only meaningful against the one on screen, so
      // the month is resolved here rather than by the model — which cannot see
      // the calendar and would otherwise be counting back from today.
      const monthSpec = String(args.month ?? "").trim();
      if (monthSpec && viewPath(view) === "/calendar") {
        const month = resolveMonth(monthSpec, displayedMonth());
        if (!month)
          return { error: `could not read "${monthSpec}" as a month` };
        nav(`/calendar?month=${month}`, true);
        return { shown: "calendar", month };
      }

      return nav(view)
        ? { shown: view }
        : { error: `unknown view "${view}"`, known: Object.keys(VIEWS) };
    }
    if (name === "ask_agent") {
      const res = await fetch("/api/agents/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agent: String(args.agent ?? ""),
          prompt: String(args.question ?? ""),
          followUp: args.follow_up === true,
        }),
      });
      const d = await res.json();
      if (!res.ok) return { error: d.error, message: d.message };
      // A ticket, not an answer — the result is injected when it lands.
      onDispatch?.(d.taskId, d.label ?? d.agent);
      return {
        dispatched: true,
        agent: d.label ?? d.agent,
        note: "Answer will arrive shortly; acknowledge briefly and continue.",
      };
    }
    if (name === "open_entry") {
      const id = String(args.entryId ?? "");
      if (!/^[0-9a-f-]{36}$/i.test(id))
        return { error: "need the entry_id from a search_journal result" };
      if (!nav) return { error: "navigation unavailable" };
      const at = Number(args.atSeconds);
      nav(
        Number.isFinite(at) && at > 0
          ? `/entry/${id}?t=${Math.floor(at)}`
          : `/entry/${id}`,
        true
      );
      return { opened: id };
    }
    if (name === "log_conversation") {
      const on = args.keep !== false;
      keepConversation(on);
      return on
        ? { logging: true, note: "This conversation will be saved as an entry when it ends." }
        : { logging: false, note: "This conversation will not be saved." };
    }
    if (name === "list_pins") {
      const res = await fetch("/api/pins");
      if (!res.ok) return { error: "pins unavailable" };
      const all = await res.json();
      const rows = (Array.isArray(all) ? all : all.pins ?? []) as Record<
        string,
        unknown
      >[];
      // ids included so a follow-up can act on one; the assistant must never
      // invent one
      return {
        pins: rows
          .filter((p) => args.includeClosed === true || p.status === "active")
          .slice(0, 40)
          .map((p) => ({
            id: p.id,
            text: p.text,
            kind: p.kind,
            status: p.status,
            due: p.due_on ?? null,
          })),
      };
    }
    if (name === "update_pin") {
      const id = String(args.pinId ?? "");
      if (!/^[0-9a-f-]{36}$/i.test(id))
        return { error: "need the id from a list_pins result" };
      const action = String(args.action ?? "");
      if (action === "delete") {
        const res = await fetch(`/api/pins/${id}`, { method: "DELETE" });
        return res.ok ? { deleted: true } : { error: "delete failed" };
      }
      const body: Record<string, unknown> = {};
      if (action === "done" || action === "dismissed" || action === "active")
        body.status = action;
      if (typeof args.due === "string") body.due = args.due || null;
      if (Object.keys(body).length === 0)
        return { error: "action must be done, dismissed, active or delete" };
      const res = await fetch(`/api/pins/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      return res.ok ? { updated: action || "rescheduled" } : { error: "update failed" };
    }
    if (name === "open_terminal") {
      const list = await fetch("/api/terminal").then((r) => r.json()).catch(() => null);
      if (!list || list.enabled === false)
        return {
          error: "terminal_off",
          note: "The terminal is switched off. It has to be enabled on the terminal page first — say so rather than trying again.",
        };

      const sessions = (list.sessions ?? []) as { id: string; label: string; kind: string }[];
      const wanted = terminalKind(args.kind);

      if (wanted) {
        const res = await fetch("/api/terminal", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ kind: wanted }),
        });
        const made = await res.json();
        if (made.error) return { error: made.error };
        nav?.(`/terminal?s=${made.id}`, true);
        return {
          opened: made.id,
          kind: wanted,
          note: "Started and on screen. It takes a moment to come up before it will accept typing.",
        };
      }

      const target = String(args.sessionId ?? "") || sessions[0]?.id;
      nav?.(target ? `/terminal?s=${target}` : "/terminal", true);
      return {
        shown: "terminal",
        attached: target ?? null,
        sessions: sessions.map((x) => ({ id: x.id, label: x.label, kind: x.kind })),
      };
    }
    if (name === "rename_terminal") {
      const label = String(args.label ?? "").trim();
      if (!label) return { error: "need a name" };
      const id = String(args.sessionId ?? "") || activeTerminal();
      if (!id) return { error: "no session", note: "Open a terminal session first." };
      const res = await fetch(`/api/terminal/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label }),
      });
      return res.ok ? { renamed: label } : { error: "could not rename that session" };
    }
    if (name === "terminal_choose") {
      const answer = String(args.answer ?? "");
      if (!answer) return { error: "no answer given" };
      const id = String(args.sessionId ?? "") || activeTerminal();
      if (!id) return { error: "no session", note: "Open or start a terminal session first." };
      const r = await fetch(`/api/terminal/${id}/choose`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answer }),
      })
        .then((x) => x.json())
        .catch(() => null);
      if (!r || r.error === "terminal disabled") return { error: r?.error ?? "could not reach that session" };
      if (!r.menu)
        return {
          error: "no_menu",
          note: "Nothing on that screen is waiting for a choice. It may already have been answered — read_terminal shows what is there.",
        };
      return menuResult(r);
    }
    if (name === "read_terminal") {
      const id = String(args.sessionId ?? "") || activeTerminal();
      if (!id) return { error: "no session", note: "Open or start a terminal session first." };
      const r = await fetch(`/api/terminal/${id}/choose`).then((x) => x.json()).catch(() => null);
      if (!r || r.error) return { error: r?.error ?? "could not reach that session" };
      return r.menu
        ? { ...r, note: "It is waiting on a choice. Say what it is asking in a sentence; answer with terminal_choose once they decide." }
        : r;
    }
    if (name === "terminal_type") {
      const text = String(args.text ?? "");
      if (!text) return { error: "nothing to type" };
      const id = String(args.sessionId ?? "") || activeTerminal();
      if (!id)
        return { error: "no session", note: "Open or start a terminal session first." };

      // Enter is a separate decision from typing. In a shell the difference is
      // between showing them a command and running it, so the caller has to
      // ask for it — see the prompt.
      const submit = args.submit === true;

      // A menu on screen is answered by option, not by typing: the letters of
      // "yes" are ignored and Enter confirms whatever is highlighted — on
      // Claude Code's trust question, "No, exit". So a short answer typed
      // into a menu is treated as the choice it was meant to be, and anything
      // else is refused rather than sent to confirm the wrong thing.
      if (text.length <= 80) {
        const r = await fetch(`/api/terminal/${id}/choose`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ answer: text }),
        })
          .then((x) => x.json())
          .catch(() => null);
        if (r?.menu) return menuResult(r);
      }

      const res = await fetch(`/api/terminal/${id}/input`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data: submit ? `${text}\r` : text }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        return { error: d.error ?? "could not reach that session" };
      }
      return {
        typed: text,
        submitted: submit,
        note: submit
          ? "Sent."
          : "Typed but not run — it is sitting at the prompt for them to see.",
      };
    }
    if (name === "lock_console") {
      const mode = args.mode === "disarm" ? "disarm" : "lock";
      emitVoiceCommand({ kind: mode });
      return mode === "lock"
        ? { locked: true, note: "Console locked; the unlock phrase is needed." }
        : { disarmed: true, note: "Microphone released." };
    }
    if (name === "review_understanding") {
      const res = await fetch("/api/agent/understanding");
      return res.ok ? await res.json() : { error: "unavailable" };
    }
    if (name === "read_calendar") {
      const date = String(args.date ?? "");
      const res = await fetch("/api/agent/calendar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date: args.date ?? null }),
      });
      if (!res.ok) return { error: "calendar unavailable" };
      const data = await res.json();
      // Show it as well as describe it — hearing about a date while looking at
      // something else is half an answer. A day selects; a month just turns
      // the page, because "show me September" names no day.
      const month = String(args.month ?? "");
      if (/^\d{4}-\d{2}-\d{2}$/.test(date))
        nav?.(`/calendar?day=${date}&month=${date.slice(0, 7)}`, true);
      else if (/^\d{4}-\d{2}$/.test(month)) nav?.(`/calendar?month=${month}`, true);
      return data;
    }
    if (name === "create_pin") {
      const res = await fetch("/api/pins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: args.text ?? "",
          due: args.due ?? null,
          source: "agent",
        }),
      });
      const pin = await res.json();
      return res.ok
        ? { pinned: true, kind: pin.kind, due: pin.due ?? null }
        : { error: "pin failed" };
    }
    const res = await fetch("/api/agent/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: args.query ?? "" }),
    });
    return (await res.json()).results ?? [];
  } catch {
    return { error: "tool unavailable" };
  }
}

/**
 * The live session, held outside the component tree.
 *
 * Routing by voice unmounts this page — `show_view` navigates, React tears the
 * component down, and its cleanup used to end the call. So asking to see the
 * timeline worked and silenced the assistant on the way there.
 *
 * The connection therefore lives here, not in refs. The page attaches to it for
 * display and detaches on unmount; only an explicit end, or the always-on
 * controller locking, actually closes it.
 */
type HeldSession = {
  provider: Provider;
  conv: ElevenConversation | null;
  pc: RTCPeerConnection | null;
  dc: RTCDataChannel | null;
  /** detached: an <audio> in the tree would die with the page */
  audio: HTMLAudioElement | null;
  mic: MediaStream | null;
  cam: MediaStream | null;
  audioCtx: AudioContext | null;
  recorder: MediaRecorder | null;
  recChunks: Blob[];
  turns: Turn[];
  startedAt: number;
  cost: number;
  rates: { audioIn: number; audioOut: number; textIn: number; textOut: number };
};

let held: HeldSession | null = null;

/** Assignments live here so the component never writes module state directly. */
function holdSession(h: HeldSession) {
  held = h;
}
function releaseHeld() {
  held = null;
}

export function isSessionLive() {
  return held !== null;
}

/** Real teardown. The only thing that ends a call. */
export function closeHeldSession() {
  if (!held) return;
  if (dispatchPoll) clearInterval(dispatchPoll);
  dispatchPoll = null;
  pendingDispatch.clear();
  const h = held;
  releaseHeld();
  h.conv?.endSession().catch(() => {});
  try {
    h.dc?.close();
    h.pc?.close();
  } catch {
    /* already gone */
  }
  h.mic?.getTracks().forEach((t) => t.stop());
  h.cam?.getTracks().forEach((t) => t.stop());
  if (h.audio) {
    h.audio.pause();
    h.audio.srcObject = null;
  }
  h.audioCtx?.close().catch(() => {});
}

/**
 * Dispatches waiting on an answer, for calls with no page attached.
 *
 * The page had this loop; a headless call did not, so asking Hermes something
 * dispatched fine, completed fine, and was never spoken — the answer arrived
 * with nobody listening for it.
 */
/**
 * Marks a message we injected rather than one that was spoken. Prompting the
 * assistant requires a user message, and a relayed answer should not end up in
 * the transcript looking like the journaler said it.
 */
/**
 * Which terminal session is in front, if any.
 *
 * The page publishes it as it attaches, so "type this in there" has something
 * to mean. Off the terminal page there is no answer and the caller falls back
 * to whichever session was last active, which is what someone asking from
 * another view almost always means.
 */
function activeTerminal(): string | null {
  try {
    if (location.pathname.startsWith("/terminal")) {
      const q = new URLSearchParams(location.search).get("s");
      if (q) return q;
    }
    return sessionStorage.getItem("momentos_active_terminal");
  } catch {
    return null;
  }
}

/**
 * Which month the calendar is showing, or null if it is not on screen.
 *
 * The calendar keeps this in the URL precisely so it can be read from here:
 * paging with the arrows rewrites the query, so "go back one more" counts from
 * where they actually are rather than from today.
 */
function displayedMonth(): string | null {
  try {
    if (!location.pathname.startsWith("/calendar")) return null;
    const m = new URLSearchParams(location.search).get("month");
    return m && /^\d{4}-\d{2}$/.test(m) ? m : null;
  } catch {
    return null;
  }
}

const RELAY = "[relay]";

const pendingDispatch = new Map<string, string>();
let dispatchPoll: ReturnType<typeof setInterval> | null = null;

function watchDispatch(taskId: string, label: string) {
  pendingDispatch.set(taskId, label);
  if (dispatchPoll) return;
  dispatchPoll = setInterval(async () => {
    if (!held || pendingDispatch.size === 0) {
      if (dispatchPoll) clearInterval(dispatchPoll);
      dispatchPoll = null;
      pendingDispatch.clear();
      return;
    }
    for (const [id, name] of [...pendingDispatch]) {
      try {
        const res = await fetch(`/api/agents/tasks/${id}`);
        if (!res.ok) continue;
        const t = await res.json();
        if (t.status !== "done" && t.status !== "error") continue;
        pendingDispatch.delete(id);
        // A contextual update only *adds* context — it never prompts a reply,
        // which is why the answer used to sit there until you asked for it.
        // A user message does prompt one, so the answer speaks itself.
        held?.conv?.sendUserMessage(
          t.status === "done"
            ? `${RELAY} ${name} answered: ${t.result}\n\nTell me this now, in your own words, briefly.`
            : `${RELAY} ${name} could not answer: ${t.error ?? "unknown error"}. Say so plainly; do not invent an answer.`
        );
        // Show it as well as say it. The spoken version is the assistant's
        // paraphrase; this is what the agent actually returned, which is the
        // half worth reading when it contains a number or a command.
        emitAnswer({
          id,
          agent: name,
          ok: t.status === "done",
          text:
            t.status === "done"
              ? String(t.result ?? "").trim()
              : String(t.error ?? "No answer came back."),
        });
      } catch {
        /* transient — retried next tick */
      }
    }
  }, 2000);
}

/**
 * The handler map both providers hand to the SDK.
 *
 * Built once rather than written twice. Every tool here has been declared on
 * the agent and implemented in runTool, and the map was still hand-maintained
 * in two places — so `open_terminal` and `terminal_type` were declared,
 * implemented, and reachable by neither path. The model called them, nothing
 * answered, and it reported that it could not do the thing it had just been
 * told it could.
 *
 * That is the third bug of this exact shape in this file. A tool added to
 * TOOLS below is now live on both paths or on neither.
 */
const TOOLS: { name: string; nav?: boolean; dispatch?: boolean }[] = [
  { name: "search_journal" },
  { name: "create_pin" },
  { name: "show_view", nav: true },
  { name: "open_entry", nav: true },
  { name: "read_calendar", nav: true },
  { name: "review_understanding" },
  { name: "log_conversation" },
  { name: "list_pins" },
  { name: "update_pin" },
  { name: "lock_console" },
  { name: "open_terminal", nav: true },
  { name: "terminal_type" },
  { name: "terminal_choose" },
  { name: "read_terminal" },
  { name: "rename_terminal" },
  { name: "ask_agent", nav: true, dispatch: true },
];

function clientToolMap(
  nav: (view: string, raw?: boolean) => boolean,
  onDispatch: (taskId: string, label: string) => void
): Record<string, (a: Record<string, unknown>) => Promise<string>> {
  return Object.fromEntries(
    TOOLS.map((t) => [
      t.name,
      async (a: Record<string, unknown>) =>
        JSON.stringify(
          await runTool(
            t.name,
            a,
            t.nav ? nav : undefined,
            t.dispatch ? onDispatch : undefined
          )
        ),
    ])
  );
}

/** Live levels, for anything that wants to visualise the call. */
export function heldLevels(): { user: number; agent: number } {
  if (!held?.conv) return { user: 0, agent: 0 };
  try {
    return { user: held.conv.getInputVolume(), agent: held.conv.getOutputVolume() };
  } catch {
    return { user: 0, agent: 0 };
  }
}

export function heldTurns(): Turn[] {
  return held?.turns ?? [];
}

/**
 * Start a call without a page to host it.
 *
 * The always-on controller lives in the layout, so waking has nowhere to render
 * — and dragging you to the live view just to talk was the wrong answer. This
 * opens the call in place; the live view is then somewhere you go on purpose,
 * not somewhere you get sent.
 *
 * Deliberately audio-only: session video recording belongs to the live view,
 * where a camera preview exists to show what is being captured. This path
 * shares the holder and the tool dispatcher with it, so behaviour cannot drift
 * on the parts that matter.
 */
export async function startHeldSession(opts: {
  navigate: (path: string, raw?: boolean) => boolean;
  onTurn?: (t: Turn) => void;
  utterance?: string;
}): Promise<{ ok: true } | { ok: false; error: string; needsSetup?: boolean }> {
  if (held) return { ok: true };
  try {
    const minted = await fetch("/api/agent/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "converse" }),
    });
    if (minted.status === 501) {
      const d = await minted.json();
      return { ok: false, error: d.message ?? "not configured", needsSetup: true };
    }
    if (!minted.ok) return { ok: false, error: `session mint failed (${minted.status})` };
    const session = await minted.json();
    if (session.provider !== "elevenlabs")
      // The OpenAI path needs the page's data channel plumbing; sending you
      // there is honest rather than silently doing nothing.
      return { ok: false, error: "openai_needs_live_view" };

    const mic = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
    });
    const { Conversation } = await import("@elevenlabs/client");
    const turns: Turn[] = [];
    const startedAt = now();
    const conv = (await Conversation.startSession({
      conversationToken: session.token,
      connectionType: "webrtc",
      overrides: session.overrides,
      clientTools: clientToolMap(opts.navigate, watchDispatch),
      onMessage: ({ message, role }) => {
        if (!message?.trim()) return;
        if (message.startsWith(RELAY)) return; // our own prompt, not a turn
        const t = {
          speaker: role === "user" ? ("user" as const) : ("agent" as const),
          text: message.trim(),
          t: Math.max(0, (now() - startedAt) / 1000),
        };
        turns.push(t);
        opts.onTurn?.(t);
      },
      onDisconnect: (details) => {
        if (details.reason !== "user" && held) void endHeldSession();
      },
    })) as unknown as ElevenConversation;

    holdSession({
      provider: "elevenlabs",
      conv,
      pc: null,
      dc: null,
      audio: null,
      mic,
      cam: null,
      audioCtx: null,
      recorder: null,
      recChunks: [],
      turns,
      startedAt,
      cost: 0,
      rates: { audioIn: 32, audioOut: 64, textIn: 4, textOut: 16 },
    });

    if (opts.utterance?.trim())
      setTimeout(
        () =>
          // sendUserMessage, not a contextual update: this has to be answered,
          // not merely known. A silent update would leave them greeted and
          // their actual question dropped.
          conv.sendUserMessage(
            `${RELAY} The journaler opened this session by saying: "${opts.utterance}". Answer that directly now rather than greeting them.`
          ),
        900
      );
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Whether this conversation should become a journal entry.
 *
 * Off unless asked. Talking to the assistant is not the same as journaling —
 * transcribing every passing question into the archive buries the entries that
 * were actually meant, and nobody asked for a record of "what's the weather".
 */
let keepAsEntry = false;

export function keepConversation(on: boolean) {
  keepAsEntry = on;
}
export function isKeepingConversation() {
  return keepAsEntry;
}

/**
 * End a call, and land the transcript only if it was meant to be kept.
 */
export async function endHeldSession(): Promise<string | null> {
  const h = held;
  if (!h) return null;
  const turns = [...h.turns];
  const startedAt = h.startedAt;
  const keep = keepAsEntry;
  keepAsEntry = false;
  closeHeldSession();
  if (!keep || turns.length === 0) return null;
  try {
    const res = await fetch("/api/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        startedAt: new Date(startedAt).toISOString(),
        turns,
        hasMedia: false,
      }),
    });
    if (!res.ok) return null;
    return (await res.json()).id ?? null;
  } catch {
    return null;
  }
}

// Presence surfaces, cycled in this order:
//   waveform — layered contours that deform per-angle on speech
//   ring     — concentric rings that swell with level
//   avatar   — AvatarForcing delayed-replay preview (renders each reply on the
//              DGX at ~5x realtime — a taste test, not lip-sync)
const AVATAR_ENABLED = true;
const PRESENCE_ORDER: Presence[] = ["waveform", "ring", "avatar"];

function fmtTimer(totalS: number) {
  const m = Math.floor(totalS / 60);
  const s = totalS % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export default function LiveConsole({ sol }: { sol: number }) {
  const router = useRouter();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  // Detached on purpose: an <audio> rendered by this page stops playing the
  // moment the page unmounts, which is exactly what voice routing does.
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const micRef = useRef<MediaStream | null>(null);
  const startRef = useRef<number>(0);
  const turnsRef = useRef<Turn[]>([]);
  const levelsRef = useRef({ agent: 0, user: 0 });
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recChunksRef = useRef<Blob[]>([]);
  const camRef = useRef<MediaStream | null>(null);
  const mixDestRef = useRef<MediaStreamAudioDestinationNode | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const pipRef = useRef<HTMLVideoElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const [mode, setMode] = useState<Mode>("idle");
  const [recMode, setRecMode] = useState<RecMode>("video");
  const [presence, setPresence] = useState<Presence>("waveform");
  const [sessionMode, setSessionMode] = useState<SessionMode>("converse");
  const sessionModeRef = useRef<SessionMode>("converse");
  const [seconds, setSeconds] = useState(0);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [cost, setCost] = useState(0);
  const [avatarClip, setAvatarClip] = useState<string | null>(null);
  const [avatarPending, setAvatarPending] = useState(0);
  const agentRecRef = useRef<MediaRecorder | null>(null);
  const agentChunksRef = useRef<Blob[]>([]);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const presenceRef = useRef<Presence>("waveform");
  const costRef = useRef(0);
  const ratesRef = useRef({ audioIn: 32, audioOut: 64, textIn: 4, textOut: 16 });
  const convRef = useRef<ElevenConversation | null>(null);
  const levelRafRef = useRef<number | null>(null);
  const costTickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [provider, setProvider] = useState<Provider>("openai");
  const providerRef = useRef<Provider>("openai");

  useEffect(() => {
    const stored = localStorage.getItem("memento_presence");
    if (stored && (PRESENCE_ORDER as string[]).includes(stored)) {
      const p = stored as Presence;
      if (p === "avatar" && !AVATAR_ENABLED) return;
      setPresence(p);
      presenceRef.current = p;
    }
  }, []);

  const togglePresence = () => {
    const cycle = AVATAR_ENABLED
      ? PRESENCE_ORDER
      : PRESENCE_ORDER.filter((p) => p !== "avatar");
    const next = cycle[(cycle.indexOf(presence) + 1) % cycle.length];
    setPresence(next);
    presenceRef.current = next;
    localStorage.setItem("memento_presence", next);
  };

  // keep the transcript pinned to the latest turn
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns]);

  /**
   * Route the console by voice. Returns false for an unknown view so the tool
   * can hand the agent the valid names back instead of failing silently — the
   * model then usually picks the right one on its next turn.
   */
  const navigate = (view: string, raw = false): boolean => {
    // raw: an already-resolved path such as /entry/<id>, which cannot be a
    // named view because it is per-record
    const path = raw ? view : viewPath(view);
    if (!path) return false;
    router.push(path);
    return true;
  };

  const pushTurn = (speaker: Turn["speaker"], text: string) => {
    if (!text.trim()) return;
    const t = Math.max(0, (now() - startRef.current) / 1000);
    const turn = { speaker, text: text.trim(), t };
    turnsRef.current.push(turn);
    setTurns([...turnsRef.current]);
  };

  /**
   * Answers that arrive after the tool call has already returned.
   *
   * A dispatch outlives the tool call that started it, so the answer has to be
   * pushed back into a conversation that has moved on. Both providers support
   * injecting context without faking a user turn: ElevenLabs has
   * a prompting user message, and the Realtime API takes a system message
   * followed by an explicit response.create.
   */
  const pendingRef = useRef<Map<string, string>>(new Map());
  const [pendingCount, setPendingCount] = useState(0);

  const trackDispatch = (taskId: string, label: string) => {
    pendingRef.current.set(taskId, label);
    setPendingCount(pendingRef.current.size);
  };

  /**
   * Put something in front of the assistant and have it respond.
   *
   * Every caller here wants speech — a dispatched answer, a nudge, the rest of
   * a wake utterance. On ElevenLabs a contextual update would be silent: it
   * adds context and never asks for a reply, so the words would wait for the
   * journaler to speak first. A user message prompts one; the marker keeps it
   * out of the transcript, since it is ours.
   */
  const injectContext = (text: string) => {
    if (providerRef.current === "elevenlabs") {
      convRef.current?.sendUserMessage(`${RELAY} ${text}`);
      return;
    }
    const dc = dcRef.current;
    if (!dc || dc.readyState !== "open") return;
    dc.send(
      JSON.stringify({
        type: "conversation.item.create",
        item: {
          type: "message",
          role: "system",
          content: [{ type: "input_text", text }],
        },
      })
    );
    dc.send(JSON.stringify({ type: "response.create" }));
  };

  /**
   * A nudge that opened this session waits here until the transport is up —
   * injecting before the session is live would be shouted into a closed pipe.
   * It is delivered as context, not as a scripted line, so the assistant
   * raises it in its own words and it flows into conversation.
   */
  /**
   * The rest of what was said with the wake word — "hey memento, what's on for
   * today" — handed over once the transport is up, so it does not have to be
   * repeated.
   */
  useEffect(() => {
    if (mode !== "live") return;
    const utterance = sessionStorage.getItem("memento_wake_utterance");
    if (!utterance) return;
    sessionStorage.removeItem("memento_wake_utterance");
    if (!utterance.trim()) return;
    const t = setTimeout(() => {
      injectContext(
        `The journaler opened this session by saying: "${utterance}". Respond to that directly rather than greeting them first.`
      );
      pushTurn("user", utterance);
    }, 900);
    return () => clearTimeout(t);
  }, [mode]);

  useEffect(() => {
    if (mode !== "live") return;
    const raw = sessionStorage.getItem("momentos_pending_nudge");
    if (!raw) return;
    sessionStorage.removeItem("momentos_pending_nudge");
    let nudge: { id: string; text: string };
    try {
      nudge = JSON.parse(raw);
    } catch {
      return;
    }
    // a beat, so the greeting isn't stepped on
    const t = setTimeout(() => {
      injectContext(
        `Something to raise with the journaler now, unprompted: ${nudge.text}\n\nOpen with it naturally in one or two sentences, then let the conversation go where they take it.`
      );
      void fetch("/api/proactive", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: nudge.id, outcome: "delivered" }),
      });
    }, 1200);
    return () => clearTimeout(t);
  }, [mode]);

  useEffect(() => {
    if (mode !== "live" || pendingCount === 0) return;
    const iv = setInterval(async () => {
      for (const [taskId, label] of [...pendingRef.current]) {
        try {
          const res = await fetch(`/api/agents/tasks/${taskId}`);
          if (!res.ok) continue;
          const t = await res.json();
          if (t.status !== "done" && t.status !== "error") continue;
          pendingRef.current.delete(taskId);
          setPendingCount(pendingRef.current.size);
          injectContext(
            t.status === "done"
              ? `${label} answered the question you dispatched: ${t.result}\n\nRelay this to the journaler in your own words, briefly and conversationally.`
              : `${label} could not answer: ${t.error ?? "unknown error"}. Tell the journaler plainly, and do not invent an answer.`
          );
          pushTurn("agent", `[${label}] ${String(t.result ?? t.error ?? "").slice(0, 300)}`);
          // Same toast as the headless path — the live view has a transcript,
          // but the answer is worth reading without hunting for it.
          emitAnswer({
            id: taskId,
            agent: label,
            ok: t.status === "done",
            text:
              t.status === "done"
                ? String(t.result ?? "").trim()
                : String(t.error ?? "No answer came back."),
          });
        } catch {
          /* transient — retried on the next tick */
        }
      }
    }, 2000);
    return () => clearInterval(iv);
  }, [mode, pendingCount]);


  const attachAnalyser = (
    ctx: AudioContext,
    stream: MediaStream,
    key: "agent" | "user"
  ) => {
    const src = ctx.createMediaStreamSource(stream);
    const an = ctx.createAnalyser();
    an.fftSize = 256;
    src.connect(an);
    const buf = new Uint8Array(an.frequencyBinCount);
    const sample = () => {
      an.getByteFrequencyData(buf);
      levelsRef.current[key] =
        buf.reduce((a, b) => a + b, 0) / buf.length / 255;
      requestAnimationFrame(sample);
    };
    sample();
  };

  // Presence surfaces, both driven by the live analyser levels. The speaker
  // sets the hue — signal amber when the agent talks, ice when you do.
  //   waveform: three contours deforming per-angle on a slow sum of sines
  //   ring:     concentric rings that swell with level
  useEffect(() => {
    if (presence !== "waveform" && presence !== "ring") return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx2d = canvas.getContext("2d");
    if (!ctx2d) return;

    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const css = getComputedStyle(document.documentElement);
    // semantic hues, literal hex and never theme-swapped
    const SIGNAL = css.getPropertyValue("--signal").trim() || "#ff9d3d";
    const ICE = css.getPropertyValue("--ice").trim() || "#7fd4e8";
    const rgba = (hex: string, a: number) => {
      const n = parseInt(hex.slice(1), 16);
      return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
    };

    let raf = 0;
    let phase = 0;
    let smooth = 0;

    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      if (rect.width && rect.height) {
        const pw = Math.round(rect.width * dpr);
        const ph = Math.round(rect.height * dpr);
        if (canvas.width !== pw || canvas.height !== ph) {
          canvas.width = pw;
          canvas.height = ph;
        }
        ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);

        const w = rect.width;
        const h = rect.height;
        const cx = w / 2;
        const cy = h / 2;
        const base = Math.min(w, h) * 0.17;

        const { agent, user } = levelsRef.current;
        const agentLed = agent >= user;
        const lead = agentLed ? SIGNAL : ICE;
        const outer = agentLed ? ICE : SIGNAL;

        // Smooth the analyser so the surface glides with speech instead of
        // strobing on every frame. Attack fast, release slow.
        const target = Math.min(1, Math.max(agent, user));
        const k = target > smooth ? 0.35 : 0.08;
        smooth += (target - smooth) * k;
        const level = smooth;

        ctx2d.clearRect(0, 0, w, h);

        // graticule, shared by both surfaces
        ctx2d.strokeStyle = rgba(ICE, 0.07);
        ctx2d.lineWidth = 1;
        for (let g = 1; g <= 4; g++) {
          ctx2d.beginPath();
          ctx2d.arc(cx, cy, base * (0.6 + g * 0.62), 0, Math.PI * 2);
          ctx2d.stroke();
        }
        ctx2d.beginPath();
        ctx2d.moveTo(cx - w, cy);
        ctx2d.lineTo(cx + w, cy);
        ctx2d.moveTo(cx, cy - h);
        ctx2d.lineTo(cx, cy + h);
        ctx2d.stroke();

        if (presence === "waveform") {
          // Deforming contours. Swell is capped so the outer contour stays
          // inside the panel at full volume and the inner one never collapses
          // into the core glow.
          const pts = 180;
          const swell = 1 + level * 2.2;
          for (let layer = 0; layer < 3; layer++) {
            ctx2d.beginPath();
            for (let i = 0; i <= pts; i++) {
              const a = (i / pts) * Math.PI * 2;
              const amp =
                (Math.sin(a * 3 + phase * 1.7 + layer) * 0.038 +
                  Math.sin(a * 7 - phase * 2.3 + layer * 2) * 0.021 +
                  Math.sin(a * 11 + phase * 1.1) * 0.012) *
                swell;
              const r = base * (1 + layer * 0.34) * (1 + amp * (1 + layer * 0.5));
              const x = cx + Math.cos(a) * r;
              const y = cy + Math.sin(a) * r;
              if (i === 0) ctx2d.moveTo(x, y);
              else ctx2d.lineTo(x, y);
            }
            ctx2d.closePath();
            ctx2d.strokeStyle =
              layer === 0 ? rgba(lead, 0.85) : rgba(outer, 0.36 - layer * 0.11);
            ctx2d.lineWidth = layer === 0 ? 1.6 : 1;
            ctx2d.stroke();
          }
        } else {
          // Concentric rings — the original surface, now smoothed and DPR-aware.
          const gap = base * 0.34;
          for (let r0 = 0; r0 < 3; r0++) {
            const wobble =
              (reduce ? 0 : Math.sin(phase * 1.6 + r0 * 2.1) * base * 0.03) +
              level * base * 0.62 * (1 - r0 * 0.25);
            ctx2d.beginPath();
            ctx2d.arc(cx, cy, base + r0 * gap + wobble, 0, Math.PI * 2);
            ctx2d.strokeStyle =
              r0 === 0 ? rgba(lead, 0.85) : rgba(outer, 0.4 - r0 * 0.12);
            ctx2d.lineWidth = r0 === 0 ? 2 : 1;
            ctx2d.stroke();
          }
        }

        // core — breathes idle, blooms on speech
        const pulse = (reduce ? 1 : 1 + Math.sin(phase * 1.1) * 0.16) + level * 0.5;
        const cr = base * 0.5 * pulse;
        const core = ctx2d.createRadialGradient(cx, cy, 0, cx, cy, cr);
        core.addColorStop(0, rgba(agentLed ? "#ffc478" : "#c8f0fa", 0.9));
        core.addColorStop(1, rgba(lead, 0));
        ctx2d.fillStyle = core;
        ctx2d.beginPath();
        ctx2d.arc(cx, cy, cr, 0, Math.PI * 2);
        ctx2d.fill();
      }

      // waveform drifts at roughly half the old rate; the ring keeps its own
      if (!reduce) phase += presence === "waveform" ? 0.0045 : 0.009;
      raf = requestAnimationFrame(draw);
    };

    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [presence]);

  const stopRecorder = (): Promise<Blob | null> =>
    new Promise((resolve) => {
      const rec = recorderRef.current;
      if (!rec || rec.state === "inactive") return resolve(null);
      rec.onstop = () =>
        resolve(new Blob(recChunksRef.current, { type: rec.mimeType }));
      rec.stop();
    });

  /** Stop only what belongs to the page. The call keeps running. */
  const detachUi = () => {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
    if (levelRafRef.current) cancelAnimationFrame(levelRafRef.current);
    levelRafRef.current = null;
    if (costTickRef.current) clearInterval(costTickRef.current);
    costTickRef.current = null;
  };

  const cleanup = () => {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
    if (levelRafRef.current) cancelAnimationFrame(levelRafRef.current);
    levelRafRef.current = null;
    if (costTickRef.current) clearInterval(costTickRef.current);
    costTickRef.current = null;
    // null it first: the SDK fires onDisconnect on teardown, and the handler
    // uses this ref to tell a hangup apart from our own cleanup
    const conv = convRef.current;
    convRef.current = null;
    conv?.endSession().catch(() => {});
    releaseHeld();
    dcRef.current?.close();
    pcRef.current?.close();
    micRef.current?.getTracks().forEach((t) => t.stop());
    camRef.current?.getTracks().forEach((t) => t.stop());
    audioCtxRef.current?.close().catch(() => {});
    dcRef.current = null;
    pcRef.current = null;
    micRef.current = null;
    camRef.current = null;
    recorderRef.current = null;
    audioCtxRef.current = null;
    mixDestRef.current = null;
  };

  // Detach, never end: navigating away — including the assistant routing the
  // console by voice — must not hang up on the person talking.
  useEffect(() => detachUi, []);

  const begin = async () => {
    setMessage(null);
    setMode("connecting");
    try {
      sessionModeRef.current = sessionMode;
      const minted = await fetch("/api/agent/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: sessionMode }),
      });
      if (minted.status === 501) {
        setMode("nokey");
        setMessage((await minted.json()).message);
        return;
      }
      if (!minted.ok)
        throw new Error(`session mint failed: ${(await minted.json()).detail ?? minted.status}`);
      const session = await minted.json();
      const { clientSecret, model, sdpBase, rates } = session;
      const which: Provider =
        session.provider === "elevenlabs" ? "elevenlabs" : "openai";
      setProvider(which);
      providerRef.current = which;
      if (rates) ratesRef.current = rates;

      // The ElevenLabs SDK opens its own mic internally; this capture is for
      // the session recording (and the user-side level on the OpenAI path).
      const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
      micRef.current = mic;
      const audioCtx = new AudioContext();
      audioCtxRef.current = audioCtx;
      if (which === "openai") attachAnalyser(audioCtx, mic, "user");

      // Session recording: mix mic + agent audio into one track, plus camera.
      let recStream: MediaStream | null = null;
      if (recMode !== "off") {
        const dest = audioCtx.createMediaStreamDestination();
        mixDestRef.current = dest;
        audioCtx.createMediaStreamSource(mic).connect(dest);
        const tracks: MediaStreamTrack[] = [...dest.stream.getAudioTracks()];
        if (recMode === "video") {
          try {
            const cam = await navigator.mediaDevices.getUserMedia({
              video: { width: { ideal: 1280 }, height: { ideal: 720 } },
            });
            camRef.current = cam;
            if (pipRef.current) pipRef.current.srcObject = cam;
            tracks.unshift(cam.getVideoTracks()[0]);
          } catch {
            // no camera — degrade to audio-only recording
          }
        }
        recStream = new MediaStream(tracks);
      }

      if (which === "elevenlabs") {
        // Loaded on demand — it pulls in LiveKit, and the OpenAI path
        // shouldn't pay for a bundle it never touches.
        const { Conversation } = await import("@elevenlabs/client");
        const conv = (await Conversation.startSession({
          conversationToken: session.token,
          connectionType: "webrtc",
          overrides: session.overrides,
          clientTools: clientToolMap(navigate, trackDispatch),
          onMessage: ({ message, role }) => {
            if (message?.startsWith(RELAY)) return; // our own prompt
            pushTurn(role === "user" ? "user" : "agent", message);
          },
          onError: (msg: string) => setMessage(msg),
          onDisconnect: (details) => {
            // An agent- or error-initiated hangup still has to land the entry.
            // cleanup() clears convRef first, so our own teardown won't
            // re-enter end() here.
            if (details.reason !== "user" && convRef.current) void end();
          },
        })) as unknown as ElevenConversation;
        convRef.current = conv;

        // The SDK owns both audio graphs, so the presence surfaces read its
        // volume meters instead of our own analysers.
        const sampleLevels = () => {
          levelsRef.current.user = conv.getInputVolume();
          levelsRef.current.agent = conv.getOutputVolume();
          levelRafRef.current = requestAnimationFrame(sampleLevels);
        };
        levelRafRef.current = requestAnimationFrame(sampleLevels);

        // Billed per minute rather than per token; 0 means the rate is unset
        // and the readout stays hidden rather than claiming $0.00.
        const perMin = Number(session.ratePerMinute ?? 0);
        if (perMin > 0)
          costTickRef.current = setInterval(() => {
            costRef.current =
              ((now() - startRef.current) / 60000) * perMin;
            setCost(costRef.current);
          }, 5000);
      } else {
      const pc = new RTCPeerConnection();
      pcRef.current = pc;
      exposeDebugHandle(pc);
      pc.addTrack(mic.getTracks()[0], mic);

      pc.ontrack = (ev) => {
        if (!audioElRef.current) audioElRef.current = new Audio();
        audioElRef.current.autoplay = true;
        audioElRef.current.srcObject = ev.streams[0];
        void audioElRef.current.play().catch(() => {});
        remoteStreamRef.current = ev.streams[0];
        attachAnalyser(audioCtx, ev.streams[0], "agent");
        if (mixDestRef.current)
          audioCtx
            .createMediaStreamSource(ev.streams[0])
            .connect(mixDestRef.current);
      };

      const startAgentClip = () => {
        if (presenceRef.current !== "avatar" || !remoteStreamRef.current) return;
        if (agentRecRef.current?.state === "recording") return;
        try {
          const rec = new MediaRecorder(remoteStreamRef.current);
          agentChunksRef.current = [];
          rec.ondataavailable = (e) => {
            if (e.data.size > 0) agentChunksRef.current.push(e.data);
          };
          rec.start(250);
          agentRecRef.current = rec;
        } catch {
          /* capture unsupported — avatar stays on the still */
        }
      };
      const finishAgentClip = () => {
        const rec = agentRecRef.current;
        if (!rec || rec.state !== "recording") return;
        rec.onstop = async () => {
          const blob = new Blob(agentChunksRef.current, { type: rec.mimeType });
          if (blob.size < 4000 || presenceRef.current !== "avatar") return;
          setAvatarPending((n) => n + 1);
          try {
            const res = await fetch("/api/avatar/render", {
              method: "POST",
              headers: { "Content-Type": blob.type },
              body: blob,
            });
            if (res.ok && res.status === 200) {
              const clip = await res.blob();
              setAvatarClip((old) => {
                if (old) URL.revokeObjectURL(old);
                return URL.createObjectURL(clip);
              });
            }
          } catch {
            /* renderer busy or down — still image remains */
          } finally {
            setAvatarPending((n) => Math.max(0, n - 1));
          }
        };
        rec.stop();
        agentRecRef.current = null;
      };

      const dc = pc.createDataChannel("oai-events");
      dcRef.current = dc;
      dc.onmessage = async (ev) => {
        const e = JSON.parse(ev.data);
        console.debug("[realtime]", e.type);
        if (e.type === "output_audio_buffer.started") startAgentClip();
        if (
          e.type === "output_audio_buffer.stopped" ||
          e.type === "output_audio_buffer.cleared" ||
          e.type === "response.output_audio.done" ||
          e.type === "response.audio.done"
        )
          finishAgentClip();
        if (e.type === "conversation.item.input_audio_transcription.completed") {
          pushTurn("user", e.transcript ?? "");
          // listen mode wake word: only speak when addressed by name
          if (
            sessionModeRef.current === "listen" &&
            /\bmemento\b/i.test(e.transcript ?? "")
          )
            dc.send(JSON.stringify({ type: "response.create" }));
        }
        // agent transcript event name differs between beta and GA APIs
        if (
          e.type === "response.audio_transcript.done" ||
          e.type === "response.output_audio_transcript.done"
        )
          pushTurn("agent", e.transcript ?? "");
        if (e.type === "response.done" && e.response?.usage) {
          const u = e.response.usage;
          const r = ratesRef.current;
          const inDet = u.input_token_details ?? {};
          const outDet = u.output_token_details ?? {};
          const delta =
            ((inDet.audio_tokens ?? 0) * r.audioIn +
              ((inDet.text_tokens ?? 0) + (inDet.cached_tokens ?? 0) * 0) *
                r.textIn +
              (outDet.audio_tokens ?? 0) * r.audioOut +
              (outDet.text_tokens ?? 0) * r.textOut) /
            1_000_000;
          costRef.current += delta;
          setCost(costRef.current);
        }
        if (e.type === "response.function_call_arguments.done") {
          let args: Record<string, unknown> = {};
          try {
            args = JSON.parse(e.arguments ?? "{}");
          } catch {
            /* malformed arguments — runTool still returns a usable shape */
          }
          const output = await runTool(e.name, args, navigate, trackDispatch);
          dc.send(
            JSON.stringify({
              type: "conversation.item.create",
              item: {
                type: "function_call_output",
                call_id: e.call_id,
                output: JSON.stringify(output),
              },
            })
          );
          dc.send(JSON.stringify({ type: "response.create" }));
        }
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const sdpRes = await fetch(
        `${sdpBase ?? "https://api.openai.com/v1/realtime/calls"}?model=${encodeURIComponent(model)}`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${clientSecret}`,
            "Content-Type": "application/sdp",
          },
          body: offer.sdp,
        }
      );
      if (!sdpRes.ok) throw new Error(`WebRTC handshake failed: ${sdpRes.status}`);
      await pc.setRemoteDescription({ type: "answer", sdp: await sdpRes.text() });
      }

      startRef.current = now();
      costRef.current = 0;
      setCost(0);
      if (recStream) {
        const hasVideo = recStream.getVideoTracks().length > 0;
        const mimeCandidates = hasVideo
          ? ["video/mp4", "video/webm;codecs=vp8,opus", "video/webm"]
          : ["audio/mp4", "audio/webm;codecs=opus", "audio/webm"];
        const mime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m));
        const rec = new MediaRecorder(
          recStream,
          mime ? { mimeType: mime } : undefined
        );
        recChunksRef.current = [];
        rec.ondataavailable = (ev) => {
          if (ev.data.size > 0) recChunksRef.current.push(ev.data);
        };
        rec.start(1000);
        recorderRef.current = rec;
      }
      turnsRef.current = [];
      setTurns([]);
      setSeconds(0);
      timerRef.current = setInterval(
        () => setSeconds(Math.floor((now() - startRef.current) / 1000)),
        1000
      );
      holdSession({
        provider: which,
        conv: convRef.current,
        pc: pcRef.current,
        dc: dcRef.current,
        audio: audioElRef.current,
        mic: micRef.current,
        cam: camRef.current,
        audioCtx: audioCtxRef.current,
        recorder: recorderRef.current,
        recChunks: recChunksRef.current,
        turns: turnsRef.current,
        startedAt: startRef.current,
        cost: costRef.current,
        rates: ratesRef.current,
      });
      setMode("live");
    } catch (e) {
      cleanup();
      setMessage(e instanceof Error ? e.message : String(e));
      setMode("error");
    }
  };

  const end = async () => {
    setMode("ending");
    const recording = await stopRecorder();
    cleanup();
    const turnsToSave = turnsRef.current;
    if (turnsToSave.length === 0) {
      setMode("idle");
      setMessage("Session ended — nothing was said, so no entry was logged.");
      return;
    }
    try {
      const res = await fetch("/api/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          startedAt: new Date(startRef.current).toISOString(),
          turns: turnsToSave,
          hasMedia: !!recording && recording.size > 0,
          costUsd: Number(costRef.current.toFixed(4)),
        }),
      });
      const { id } = await res.json();
      if (recording && recording.size > 0) {
        const put = await fetch(`/api/entries/${id}/media`, {
          method: "PUT",
          headers: { "Content-Type": recording.type },
          body: recording,
        });
        // recording upload failed → index the transcript anyway
        if (!put.ok) await fetch(`/api/entries/${id}/enqueue`, { method: "POST" });
      }
      router.push(`/entry/${id}`);
    } catch (e) {
      setMessage(`Failed to save session: ${e instanceof Error ? e.message : e}`);
      setMode("error");
    }
  };

  /**
   * Re-attach to a call already in progress.
   *
   * Returning to this page mid-conversation — after the assistant routed you
   * somewhere and back — should show the live session, not an idle console
   * offering to start another one.
   */
  useEffect(() => {
    if (!held) return;
    const h = held;
    convRef.current = h.conv;
    pcRef.current = h.pc;
    dcRef.current = h.dc;
    audioElRef.current = h.audio;
    micRef.current = h.mic;
    camRef.current = h.cam;
    audioCtxRef.current = h.audioCtx;
    recorderRef.current = h.recorder;
    recChunksRef.current = h.recChunks;
    turnsRef.current = h.turns;
    startRef.current = h.startedAt;
    costRef.current = h.cost;
    ratesRef.current = h.rates;
    providerRef.current = h.provider;
    // Restoring from a store React cannot see. It cannot move into render:
    // there is nothing to derive from, only a live connection to adopt.
    /* eslint-disable react-hooks/set-state-in-effect */
    setProvider(h.provider);
    setTurns([...h.turns]);
    setCost(h.cost);
    setMode("live");
    setSeconds(Math.floor((now() - h.startedAt) / 1000));
    /* eslint-enable react-hooks/set-state-in-effect */
    timerRef.current = setInterval(
      () => setSeconds(Math.floor((now() - h.startedAt) / 1000)),
      1000
    );
    if (h.provider === "elevenlabs" && h.conv) {
      const conv = h.conv;
      const sample = () => {
        levelsRef.current.user = conv.getInputVolume();
        levelsRef.current.agent = conv.getOutputVolume();
        levelRafRef.current = requestAnimationFrame(sample);
      };
      levelRafRef.current = requestAnimationFrame(sample);
    }
  }, []);

  /**
   * Auto-start when the always-on controller sent us here.
   *
   * It navigates with ?wake=1 and parks the rest of the utterance, so waking
   * lands in a running session rather than on an idle page waiting to be
   * clicked — which is the whole point of hands-free. Without this the wake
   * word appeared to do nothing at all.
   */
  const beginRef = useRef<() => void>(() => {});
  useEffect(() => {
    beginRef.current = () => void begin();
  });
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (new URLSearchParams(window.location.search).get("wake") !== "1") return;
    if (held) return; // already talking; the effect above re-attached
    // strip it so a refresh doesn't silently reopen a paid session
    window.history.replaceState({}, "", window.location.pathname);
    beginRef.current();
  }, []);

  return (
    <main className="mx-auto max-w-5xl px-5 pb-24 pt-8">
      <div className="mb-4 flex flex-wrap items-center gap-4">
        <span className="label" style={{ color: "var(--amber)" }}>
          Live Session
        </span>
        <span className="label">SOL {String(sol).padStart(3, "0")}</span>
        {mode === "idle" && (
          <>
            <button
              className="chip cyan"
              style={{ cursor: "pointer", background: "none" }}
              onClick={() =>
                setRecMode(
                  recMode === "video" ? "audio" : recMode === "audio" ? "off" : "video"
                )
              }
              title="Cycle session recording mode"
            >
              rec: {recMode} ⇄
            </button>
            <button
              className="chip"
              style={{ cursor: "pointer", background: "none" }}
              onClick={() =>
                setSessionMode(sessionMode === "converse" ? "listen" : "converse")
              }
              title="Listen mode: Memento stays silent and transcribes; say its name to get a response"
            >
              mode: {sessionMode} ⇄
            </button>
          </>
        )}
        {mode === "live" && sessionModeRef.current === "listen" && (
          <span className="chip cyan">◉ listen mode — say “Memento” to talk</span>
        )}
        {AVATAR_ENABLED && (
          <button
            className="chip"
            style={{ cursor: "pointer", background: "none" }}
            onClick={togglePresence}
            title="Switch the agent's visual presence"
          >
            presence: {presence} ⇄
          </button>
        )}
        {mode === "live" && provider === "elevenlabs" && (
          <span className="chip cyan">via ElevenLabs</span>
        )}
        {mode === "live" && recMode !== "off" && (
          <span
            className="chip dim"
            title={
              provider === "elevenlabs"
                ? "ElevenLabs plays the agent through its own audio graph, so the recording captures your side only. The full transcript is still saved."
                : undefined
            }
          >
            recording {recMode}
            {provider === "elevenlabs" ? " · your side" : ""}
          </span>
        )}
        {mode === "live" && (
          <span className="chip red">
            <span className="rec-dot mr-2 inline-block" />
            LIVE
          </span>
        )}
        <span className="ml-auto flex items-center gap-4">
          {(mode === "live" || cost > 0) && (
            <span className="mono text-xs" style={{ color: "var(--dim)" }} title="estimated API cost this session">
              ≈${cost.toFixed(2)}
            </span>
          )}
          <span className="mono text-sm" style={{ color: "var(--dim)" }}>
            {fmtTimer(seconds)}
          </span>
        </span>
      </div>

      {/*
        minmax(0, …) rather than bare fr: a bare fr track will not shrink below
        its content's min-content width, so one long unbroken token in the
        transcript — a URL in a relayed answer — widened that column and
        squeezed the session panel, whose aspect ratio then changed its height.
      */}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <div
          className="panel relative flex flex-col items-center justify-center"
          style={{ aspectRatio: "16/10" }}
        >
          {presence === "avatar" ? (
            <div className="absolute inset-0">
              <AvatarLive clipUrl={avatarClip} pendingCount={avatarPending} />
            </div>
          ) : (
            <canvas
              ref={canvasRef}
              width={640}
              height={400}
              className="absolute inset-0 h-full w-full"
            />
          )}
          <audio ref={audioRef} autoPlay className="hidden" />
          <video
            ref={pipRef}
            autoPlay
            muted
            playsInline
            className="absolute bottom-3 right-3 w-1/4"
            style={{
              transform: "scaleX(-1)",
              border: "1px solid var(--line-dim)",
              display: camRef.current && mode === "live" ? "block" : "none",
            }}
          />
          <div className="absolute bottom-4 flex items-center gap-3">
            {mode === "idle" && (
              <button className="btn" onClick={begin}>
                ◉ Begin Session
              </button>
            )}
            {mode === "connecting" && (
              <span className="label pulse">Opening the channel…</span>
            )}
            {mode === "live" && (
              <button className="btn danger" onClick={end}>
                ■ End &amp; Log Session
              </button>
            )}
            {mode === "ending" && (
              <span className="label pulse">Committing session to the log…</span>
            )}
            {(mode === "error" || mode === "nokey") && (
              <button className="btn" onClick={begin}>
                ↻ Retry
              </button>
            )}
          </div>
        </div>

        {/*
          The transcript never sizes its own box. It used to grow with every
          turn between a min and a max height, so the panel visibly stretched
          as the conversation went on and the grid row (and the session panel
          beside it) moved with it. The content now sits absolutely inside a
          box whose height comes from the row — set by the session panel's
          aspect ratio — or from a fixed height when the columns stack.
        */}
        <div className="panel relative h-[55vh] min-h-64 lg:h-auto">
          <div className="absolute inset-0 flex flex-col">
          <div
            className="label shrink-0 px-4 py-2.5"
            style={{ borderBottom: "1px solid var(--line-dim)", color: "var(--amber)" }}
          >
            Session Transcript
          </div>
          <div
            ref={scrollRef}
            className="min-h-0 flex-1 overflow-y-auto px-4 py-3"
            style={{ overflowWrap: "anywhere" }}
          >
            {turns.length === 0 && (
              <p className="label">
                {mode === "live"
                  ? "Say hello — Memento is listening."
                  : "The conversation will appear here."}
              </p>
            )}
            {turns.map((t, i) => (
              <p key={i} className="mb-2 text-sm">
                <span className="mono mr-2 text-xs" style={{ color: "var(--dim)" }}>
                  {fmtTimer(Math.floor(t.t))}
                </span>
                <span
                  className="mono mr-2 text-xs"
                  style={{
                    color: t.speaker === "agent" ? "var(--amber)" : "var(--cyan)",
                    letterSpacing: ".12em",
                  }}
                >
                  {t.speaker === "agent" ? "MEMENTO" : "YOU"}
                </span>
                <span style={{ color: "var(--text)" }}>{t.text}</span>
              </p>
            ))}
          </div>
          </div>
        </div>
      </div>

      {message && (
        <p
          className="mt-4 max-w-prose text-sm"
          style={{ color: mode === "nokey" ? "var(--amber)" : "var(--red)" }}
        >
          {message}
        </p>
      )}
    </main>
  );
}
