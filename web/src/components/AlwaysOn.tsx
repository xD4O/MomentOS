"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { emitVoiceCommand } from "@/lib/voiceBus";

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

function say(text: string) {
  try {
    // System announcements use the browser voice, not the paid provider:
    // instant, free, and it still works with the network down.
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1.05;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
  } catch {
    /* no speech synthesis — the status pill still shows the state */
  }
}

export default function AlwaysOn() {
  const router = useRouter();
  const [cfg, setCfg] = useState<Config | null>(null);
  const [stage, setStage] = useState<Stage>("off");
  const [heard, setHeard] = useState<string | null>(null);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const stageRef = useRef<Stage>("off");
  const streamRef = useRef<MediaStream | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const recRef = useRef<MediaRecorder | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastVoiceRef = useRef<number>(0);
  const idleTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const warnedRef = useRef(false);

  const setStageBoth = useCallback((s: Stage) => {
    stageRef.current = s;
    setStage(s);
  }, []);

  useEffect(() => {
    fetch("/api/alwayson")
      .then((r) => r.json())
      .then((d: Config) => setCfg(d))
      .catch(() => {});
  }, []);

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
          if (c.kind === "lock") {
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
          // hand the rest of the utterance to the live console so "hey memento,
          // what's the weather" doesn't have to be said twice
          sessionStorage.setItem("memento_wake_utterance", d.utterance ?? "");
          router.push("/live?wake=1");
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

  useEffect(() => disarm, [disarm]);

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
    <div className="alwayson-pill" role="status" aria-live="polite">
      <span className="beacon" style={{ background: TONE[stage] }} aria-hidden />
      <span className="label" style={{ color: TONE[stage] }}>
        {stage === "off" && "always-on ready"}
        {stage === "locked" && "locked — say your phrase"}
        {stage === "armed" && (countdown ? `locking in ${countdown}s` : "listening")}
        {stage === "engaged" && "live"}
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
    </div>
  );
}
