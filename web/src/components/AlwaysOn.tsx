"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  emitVoiceCommand,
  onAlwaysOnConfig,
  onVoiceCommand,
  viewPath,
} from "@/lib/voiceBus";
import {
  closeHeldSession,
  endHeldSession,
  heldLevels,
  isSessionLive,
  startHeldSession,
} from "@/app/live/LiveConsole";

/**
 * The always-on spine.
 *
 * Mounted in the root layout so it survives navigation — voice commands route
 * the app, and a controller that remounted on every route change would drop
 * the mic mid-sentence.
 *
 * Idle listening never touches a paid provider: audio is gated locally by an
 * energy VAD, and only speech-shaped bursts are sent to the worker's local
 * whisper. Nothing leaves this machine until the wake word actually matches.
 */

type Stage = "off" | "locked" | "armed" | "engaged" | "recording";

type Config = {
  enabled: boolean;
  wake: string;
  phrase_set: boolean;
  idle_s: number;
  warn_s: number;
};

// Energy VAD. Deliberately permissive — whisper is the real filter, and a
// missed wake word is far more annoying than a wasted local transcription.
const SPEECH_RMS = 0.012;
const SILENCE_MS = 700;
const MIN_SPEECH_MS = 350;
const MAX_CLIP_MS = 9000;

// How often to ask whether anything is worth raising. The server governor does
// the real rate limiting; this only decides how promptly a due nudge surfaces.
const NUDGE_POLL_MS = 60_000;
// Somebody must have spoken within this window for the room to count as
// occupied — otherwise a nudge is delivered to an empty chair and still spends
// its slot against the daily limit.
const PRESENCE_WINDOW_MS = 15 * 60_000;

/** Browser voice. Always available, never blocked on a network round trip. */
function sayLocally(text: string) {
  try {
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1.05;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
  } catch {
    /* no speech synthesis — the status pill still shows the state */
  }
}

// Announcements repeat forever, so the audio is fetched once and replayed from
// memory. The server caches too; this saves even the round trip.
const voiceCache = new Map<string, string>();
let current: HTMLAudioElement | null = null;

/**
 * Speak a system announcement in the configured voice, falling back to the
 * browser's.
 *
 * The fallback is not a nicety. "Locking in 30 seconds" is the warning that
 * stops you being shut out of your own microphone, so it has to survive an
 * expired key, a rate limit, or no network at all — and it must never wait on
 * one to find out.
 */
function say(text: string) {
  const play = (src: string) => {
    try {
      current?.pause();
      const a = new Audio(src);
      current = a;
      void a.play().catch(() => sayLocally(text));
    } catch {
      sayLocally(text);
    }
  };

  const cached = voiceCache.get(text);
  if (cached) return play(cached);

  // Say it locally first so nothing is ever delayed by synthesis; the fetched
  // audio is stored for every later occurrence.
  sayLocally(text);
  void fetch("/api/announce", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  })
    .then((r) => (r.ok ? r.blob() : null))
    .then((b) => {
      if (b) voiceCache.set(text, URL.createObjectURL(b));
    })
    .catch(() => {});
}

/** Warm the phrases the console will need, so the first one is not the robot. */
function primeVoice(phrases: string[]) {
  for (const text of phrases) {
    if (voiceCache.has(text)) continue;
    void fetch("/api/announce", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    })
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => {
        if (b) voiceCache.set(text, URL.createObjectURL(b));
      })
      .catch(() => {});
  }
}

export default function AlwaysOn() {
  const router = useRouter();
  const [cfg, setCfg] = useState<Config | null>(null);
  const [stage, setStage] = useState<Stage>("off");
  const [heard, setHeard] = useState<string | null>(null);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** null when no call; otherwise who currently holds the floor */
  const [halo, setHalo] = useState<"speaking" | "listening" | null>(null);

  const stageRef = useRef<Stage>("off");
  const streamRef = useRef<MediaStream | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const recRef = useRef<MediaRecorder | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastVoiceRef = useRef<number>(0);
  const idleTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const warnedRef = useRef(false);

  /**
   * disarm() is declared below this, and the compiler rejects reaching a
   * binding further down — so the handler reads it through a ref that is kept
   * pointed at the current one.
   */
  const disarmRef = useRef<() => void>(() => {});

  const setStageBoth = useCallback((s: Stage) => {
    stageRef.current = s;
    setStage(s);
  }, []);

  // Re-read whenever Settings says something changed, and when the tab comes
  // back into view (a change made in another tab).
  const [cfgRev, setCfgRev] = useState(0);
  useEffect(() => {
    const bump = () => setCfgRev((n) => n + 1);
    const onVisible = () => {
      if (document.visibilityState === "visible") bump();
    };
    const off = onAlwaysOnConfig(bump);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      off();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  useEffect(() => {
    fetch("/api/alwayson")
      .then((r) => r.json())
      .then((d: Config) => {
        setCfg(d);
        // Warm the vocabulary now, long before anything needs saying, so even
        // the first announcement lands in your voice. The server caches the
        // audio, so this costs one synthesis per phrase for the life of the
        // install rather than one per page load.
        if (d?.enabled)
          primeVoice([
            "Listening.",
            "Locked.",
            "Unlocked. Listening.",
            `Locking in ${d.warn_s ?? 30} seconds.`,
          ]);
      })
      .catch(() => {});
  }, [cfgRev]);

  // Switched off in Settings while armed: the pill disappears below, so the
  // microphone has to go with it rather than keep listening with nothing on
  // screen to say so.
  useEffect(() => {
    if (cfg && !cfg.enabled && stageRef.current !== "off") disarmRef.current();
  }, [cfg]);

  /** Ship one speech burst to the local matcher and act on the verdict. */
  const submitClip = useCallback(
    async (blob: Blob) => {
      const s = stageRef.current;
      if (s === "off" || s === "engaged") return;
      try {
        const res = await fetch(`/api/wake?stage=${s === "locked" ? "locked" : "armed"}`, {
          method: "POST",
          body: blob,
          headers: { "Content-Type": "application/octet-stream" },
        });
        if (!res.ok) {
          if (res.status === 503) setError("Local wake transcription is offline.");
          return;
        }
        const d = await res.json();
        setError(null);

        if (s === "locked") {
          if (d.kind === "command" && d.command?.kind === "disarm") {
            say("Disarmed.");
            disarmRef.current();
            return;
          }
          if (d.kind === "unlock") {
            warnedRef.current = false;
            lastVoiceRef.current = Date.now();
            setStageBoth("armed");
            say("Unlocked. Listening.");
          }
          return;
        }

        if (d.text) setHeard(d.text.slice(0, 90));

        if (d.kind === "command") {
          const c = d.command;
          if (c.kind === "disarm") {
            say("Disarmed.");
            disarmRef.current();
            return;
          }
          if (c.kind === "lock") {
            void endHeldSession();
            setStageBoth("locked");
            say("Locked.");
            return;
          }
          if (c.kind === "begin") {
            // Typed entries have nothing to drive — just open the view.
            if (c.target === "text") {
              router.push("/compose");
              return;
            }
            // Navigate first; the capture view claims the parked command when
            // it mounts. Leaving /live unmounts the console, which ends the
            // paid session — so the agent cannot talk over the entry.
            setStageBoth("recording");
            emitVoiceCommand(c);
            router.push("/record");
            return;
          }
          if (c.kind === "end" || c.kind === "cancel") {
            emitVoiceCommand(c);
            setStageBoth("armed");
            return;
          }
          return;
        }

        if (d.kind === "wake") {
          warnedRef.current = false;
          lastVoiceRef.current = Date.now();
          setStageBoth("engaged");
          // Start where you are. Being dragged to the live view to hold a
          // conversation was never the point of hands-free.
          const r = await startHeldSession({
            navigate: (target, raw) => {
              // A named view has to be resolved to a path. Pushing the bare
              // name navigates *relative* to wherever you are — from an entry
              // page "timeline" became /entry/timeline.
              const path = raw ? target : viewPath(target);
              if (!path) return false;
              router.push(path);
              return true;
            },
            utterance: d.utterance ?? "",
          });
          if (!r.ok) {
            setStageBoth("armed");
            if (r.error === "openai_needs_live_view") {
              // that provider still needs the page's plumbing
              sessionStorage.setItem("memento_wake_utterance", d.utterance ?? "");
              setStageBoth("engaged");
              router.push("/live?wake=1");
            } else {
              setError(r.error);
              say("I couldn't open a session.");
            }
          }
        }
      } catch {
        /* transient — the next burst tries again */
      }
    },
    [router, setStageBoth]
  );

  /** Energy-gated capture: one MediaRecorder per speech burst. */
  const listenLoop = useCallback(() => {
    const ctx = ctxRef.current;
    const stream = streamRef.current;
    if (!ctx || !stream) return;
    const src = ctx.createMediaStreamSource(stream);
    const an = ctx.createAnalyser();
    an.fftSize = 1024;
    src.connect(an);
    const buf = new Float32Array(an.fftSize);

    let speaking = false;
    let startedAt = 0;
    let chunks: Blob[] = [];

    const stopBurst = () => {
      const rec = recRef.current;
      if (!rec || rec.state === "inactive") return;
      rec.stop();
      recRef.current = null;
    };

    const tick = () => {
      if (stageRef.current === "off") return;
      an.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const rms = Math.sqrt(sum / buf.length);
      const now = Date.now();

      // The live session owns the mic while engaged; don't double-capture.
      if (stageRef.current === "engaged") {
        if (speaking) {
          speaking = false;
          stopBurst();
        }
        rafRef.current = requestAnimationFrame(tick);
        return;
      }

      if (rms > SPEECH_RMS) {
        lastVoiceRef.current = now;
        if (!speaking) {
          speaking = true;
          startedAt = now;
          chunks = [];
          try {
            const rec = new MediaRecorder(stream);
            rec.ondataavailable = (e) => {
              if (e.data.size > 0) chunks.push(e.data);
            };
            rec.onstop = () => {
              const ms = Date.now() - startedAt;
              const blob = new Blob(chunks, { type: rec.mimeType });
              if (ms >= MIN_SPEECH_MS && blob.size > 2000) void submitClip(blob);
            };
            rec.start();
            recRef.current = rec;
          } catch {
            speaking = false;
          }
        } else if (now - startedAt > MAX_CLIP_MS) {
          speaking = false;
          stopBurst();
        }
      } else if (speaking && now - lastVoiceRef.current > SILENCE_MS) {
        speaking = false;
        stopBurst();
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [submitClip]);

  /**
   * The one unavoidable gesture: browsers will not open a mic or resume an
   * AudioContext without one. Permission is remembered per origin, so this is
   * once per page load, not once per session — install it as a PWA and leave
   * the window open and it becomes once, ever.
   */
  const arm = async () => {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      streamRef.current = stream;
      const ctx = new AudioContext();
      await ctx.resume();
      ctxRef.current = ctx;
      warnedRef.current = false;
      lastVoiceRef.current = Date.now();
      setStageBoth("armed");
      listenLoop();
      say("Listening.");
    } catch (e) {
      setError(
        e instanceof DOMException && e.name === "NotAllowedError"
          ? "Microphone permission denied."
          : `Could not open the microphone: ${e instanceof Error ? e.message : e}`
      );
    }
  };

  const disarm = useCallback(() => {
    closeHeldSession();
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    if (idleTimerRef.current) clearInterval(idleTimerRef.current);
    idleTimerRef.current = null;
    if (recRef.current && recRef.current.state !== "inactive")
      recRef.current.stop();
    recRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    ctxRef.current?.close().catch(() => {});
    ctxRef.current = null;
    setStageBoth("off");
    setCountdown(null);
  }, [setStageBoth]);

  useEffect(() => {
    disarmRef.current = disarm;
  });

  useEffect(() => disarm, [disarm]);

  /**
   * Lock and disarm asked for mid-conversation.
   *
   * While a call is up the controller stops sending clips for local matching,
   * so these cannot come from the grammar — the assistant raises them as a
   * tool call and they arrive here on the bus.
   */
  useEffect(() => {
    return onVoiceCommand((c) => {
      if (c.kind === "lock") {
        void endHeldSession();
        setStageBoth("locked");
        say("Locked.");
      } else if (c.kind === "disarm") {
        say("Disarmed.");
        disarmRef.current();
      }
    });
  }, [setStageBoth]);

  /**
   * The halo: the page edges glow while a call is up — signal colour when the
   * assistant is speaking, accent when it is your turn.
   *
   * This is the whole feedback surface now that waking no longer navigates
   * anywhere. Without it a live microphone would be invisible, which is not a
   * state anything should be in silently.
   */
  useEffect(() => {
    if (stage !== "engaged") return;
    let raf = 0;
    let last: "speaking" | "listening" | null = null;
    const tick = () => {
      const { user, agent } = heldLevels();
      // default to listening: a live microphone with nobody talking is still
      // a live microphone, and should look like one
      const next =
        agent > 0.02 ? "speaking" : user > 0.02 ? "listening" : last ?? "listening";
      if (next !== last) {
        last = next;
        setHalo(next);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [stage]);

  /**
   * Proactive nudges.
   *
   * Only while armed — never mid-conversation, never while recording, never
   * locked. Presence is required too: the server's governor cannot tell an
   * empty room from a quiet one, and a reminder spoken to nobody is both
   * wasted and, once it counts against the daily limit, actively harmful.
   * Recent speech is the evidence that somebody is here to hear it.
   */
  useEffect(() => {
    if (stage !== "armed") return;
    const iv = setInterval(async () => {
      if (stageRef.current !== "armed") return;
      const quietFor = Date.now() - lastVoiceRef.current;
      if (quietFor > PRESENCE_WINDOW_MS) return; // nobody in the room
      try {
        const res = await fetch("/api/proactive", { method: "POST" });
        if (!res.ok) return;
        const d = await res.json();
        if (!d.nudge) return;
        // Hand it to the live console the same way a wake utterance travels.
        sessionStorage.setItem(
          "momentos_pending_nudge",
          JSON.stringify({ id: d.nudge.id, text: d.nudge.text })
        );
        warnedRef.current = false;
        lastVoiceRef.current = Date.now();
        setStageBoth("engaged");
        router.push("/live?wake=1");
      } catch {
        /* transient — retried next tick */
      }
    }, NUDGE_POLL_MS);
    return () => clearInterval(iv);
  }, [stage, router, setStageBoth]);

  /** Idle → spoken warning → lock. Speech of any kind resets the clock. */
  useEffect(() => {
    // countdown is only rendered while armed, so no state reset is needed here.
    // Recording is exempt: a quiet stretch mid-entry must not lock the console
    // and strand the user unable to say "stop" without unlocking first.
    if (!cfg || stage === "off" || stage === "locked" || stage === "recording")
      return;
    const id = setInterval(() => {
      const idleMs = Date.now() - lastVoiceRef.current;
      const left = Math.round(cfg.idle_s - idleMs / 1000);
      if (left <= cfg.warn_s && left > 0) {
        setCountdown(left);
        if (!warnedRef.current) {
          warnedRef.current = true;
          say(`Locking in ${cfg.warn_s} seconds.`);
        }
      } else {
        setCountdown(null);
        if (left > cfg.warn_s) warnedRef.current = false;
      }
      if (left <= 0) {
        void endHeldSession();
        setStageBoth("locked");
        setCountdown(null);
        say("Locked.");
      }
    }, 1000);
    idleTimerRef.current = id;
    return () => clearInterval(id);
  }, [cfg, stage, setStageBoth]);

  if (!cfg?.enabled) return null;

  const TONE: Record<Stage, string> = {
    off: "var(--dim)",
    locked: "var(--crit)",
    armed: "var(--amber)",
    engaged: "var(--cyan)",
    recording: "var(--crit)",
  };

  return (
    <>
      {stage === "engaged" && halo && (
        <div className="voice-halo" data-halo={halo} aria-hidden />
      )}
    <span className="alwayson-pill" role="status" aria-live="polite">
      <span className="beacon" style={{ background: TONE[stage] }} aria-hidden />
      <span className="label" style={{ color: TONE[stage] }}>
        {stage === "off" && "always-on ready"}
        {stage === "locked" && "locked — say your phrase"}
        {stage === "armed" && (countdown ? `locking in ${countdown}s` : "listening")}
        {stage === "engaged" && (isSessionLive() ? "live" : "connecting…")}
        {stage === "recording" && "recording"}
      </span>
      {stage === "off" && (
        <button className="chip" style={{ cursor: "pointer" }} onClick={arm}>
          arm
        </button>
      )}
      {stage !== "off" && (
        <button className="chip dim" style={{ cursor: "pointer" }} onClick={disarm}>
          stop
        </button>
      )}
      {heard && stage === "armed" && (
        <span className="label" style={{ opacity: 0.55 }} title={heard}>
          “{heard.length > 34 ? heard.slice(0, 34) + "…" : heard}”
        </span>
      )}
      {error && (
        <span className="label" style={{ color: "var(--crit)" }}>
          {error}
        </span>
      )}
    </span>
    </>
  );
}
