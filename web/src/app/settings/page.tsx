"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import About from "@/components/About";
import { emitAlwaysOnConfig } from "@/lib/voiceBus";
import {
  WIDGETS,
  DEFAULT_WIDGETS,
  parseWidgets,
  type WidgetId,
} from "@/lib/widgets";

export default function SettingsPage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [nameMsg, setNameMsg] = useState<string | null>(null);
  const [vision, setVision] = useState(true);
  const [widgets, setWidgets] = useState<WidgetId[]>(DEFAULT_WIDGETS);
  const [theme, setTheme] = useState("amber");
  const [accent, setAccent] = useState("");
  const [accentMsg, setAccentMsg] = useState<string | null>(null);
  const [signal, setSignal] = useState("");
  const [look, setLook] = useState({
    glow: "subtle",
    edge: "on",
    ground: "void",
    grid: "off",
    density: "comfortable",
    void_field: "stars",
    tempo: "quick",
    pulse: "standard",
  });
  const [voice, setVoice] = useState("marin");
  const [voices, setVoices] = useState<string[]>([]);
  const [model, setModel] = useState("");
  const [keyInput, setKeyInput] = useState("");
  const [keyStatus, setKeyStatus] = useState<string>("");
  const [voiceMsg, setVoiceMsg] = useState<string | null>(null);

  // ElevenLabs
  type ElVoice = { voice_id: string; name: string; category: string | null };
  const [provider, setProvider] = useState<"openai" | "elevenlabs">("openai");
  const [elKeyInput, setElKeyInput] = useState("");
  const [elKeyStatus, setElKeyStatus] = useState("");
  const [elVoices, setElVoices] = useState<ElVoice[]>([]);
  const [elVoice, setElVoice] = useState("");
  const [elModel, setElModel] = useState("eleven_flash_v2");
  const [elModels, setElModels] = useState<string[]>([]);
  const [elAgent, setElAgent] = useState("");
  const [elTuning, setElTuning] = useState({
    stability: 0.5,
    similarity: 0.75,
    speed: 1.0,
  });
  const [elMsg, setElMsg] = useState<string | null>(null);
  const [elBusy, setElBusy] = useState<string | null>(null);
  const [elVoiceLookup, setElVoiceLookup] = useState<{
    id: string;
    name: string | null;
    mapped: boolean;
  } | null>(null);
  const previewRef = useRef<HTMLAudioElement | null>(null);
  const resolveSeqRef = useRef(0);

  // Always-on
  const [ao, setAo] = useState({
    enabled: false,
    wake: "hey memento",
    phrase_set: false,
    idle_s: 900,
    warn_s: 30,
  });
  const [aoPhrase, setAoPhrase] = useState("");
  const [aoMsg, setAoMsg] = useState<string | null>(null);
  const [aoBusy, setAoBusy] = useState(false);
  /** The wake phrase as last stored, so a rejected edit can be put back. */
  const savedWakeRef = useRef("hey memento");

  // Proactive nudges
  const [nudge, setNudge] = useState({
    enabled: false, gapMin: 90, maxPerDay: 4,
    quietFrom: 22, quietTo: 8, noEntryAfter: 20,
  });
  const [nudgeBlocked, setNudgeBlocked] = useState<string | null>(null);
  const [nudgeMsg, setNudgeMsg] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/proactive")
      .then((r) => r.json())
      .then((d) => {
        if (d.config) setNudge(d.config);
        setNudgeBlocked(d.blocked ?? null);
      })
      .catch(() => {});
  }, []);

  const saveNudge = async (patch: Record<string, unknown>) => {
    const next = { ...nudge, ...patch };
    setNudge(next);
    const res = await fetch("/api/account", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nudges: next }),
    });
    setNudgeMsg(res.ok ? "Saved." : "Save failed.");
  };

  // Agents
  type AgentRow = { id: string; label: string; hint: string; tier: "off" | "ask" };
  const [agents, setAgents] = useState<AgentRow[]>([]);
  const [agentMsg, setAgentMsg] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/agents")
      .then((r) => r.json())
      .then((d) => setAgents(d.agents ?? []))
      .catch(() => {});
  }, []);

  const toggleAgent = async (id: string, tier: "off" | "ask") => {
    const res = await fetch("/api/agents", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agent: id, tier }),
    });
    if (!res.ok) {
      setAgentMsg((await res.json()).error ?? "Could not change that.");
      return;
    }
    setAgents((prev) => prev.map((a) => (a.id === id ? { ...a, tier } : a)));
    setAgentMsg(
      tier === "ask"
        ? "Enabled — the voice agent can now ask it questions."
        : "Disabled."
    );
  };

  useEffect(() => {
    fetch("/api/alwayson")
      .then((r) => r.json())
      .then((d) => {
        if (typeof d.wake === "string") savedWakeRef.current = d.wake;
        setAo((prev) => ({ ...prev, ...d }));
      })
      .catch(() => {});
  }, []);

  const aoPatch = (body: Record<string, unknown>) =>
    fetch("/api/alwayson", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  /**
   * Save one field as soon as it is set.
   *
   * The agents panel writes on click while this one used to wait for a button,
   * so a typed wake phrase looked saved and vanished on refresh. Nothing here
   * is destructive enough to need confirming — the unlock phrase is the one
   * exception and stays behind an explicit save below.
   */
  const saveAoField = async (patch: Record<string, unknown>) => {
    const res = await aoPatch(patch);
    if (!res.ok) {
      setAoMsg((await res.json()).error ?? "Save failed.");
      return false;
    }
    setAoMsg("Saved.");
    emitAlwaysOnConfig();
    return true;
  };

  /**
   * The wake phrase is the one field here that can be refused (one word, say).
   * It used to keep showing the refused text, which looked saved until a
   * reload brought the old phrase back — so a refusal now puts the stored
   * phrase back in the field and says plainly that nothing changed.
   */
  const saveWake = async (raw: string) => {
    const next = raw.trim();
    if (next.toLowerCase() === savedWakeRef.current.toLowerCase()) return;
    const res = await aoPatch({ wake: next });
    if (!res.ok) {
      const why = (await res.json().catch(() => ({}))).error ?? "Save failed.";
      setAo((p) => ({ ...p, wake: savedWakeRef.current }));
      setAoMsg(`Not saved — still “${savedWakeRef.current}”. ${why}`);
      return;
    }
    const d = await res.json().catch(() => ({}));
    const stored: string = d.wake ?? next.toLowerCase();
    savedWakeRef.current = stored;
    setAo((p) => ({ ...p, wake: stored }));
    setAoMsg(`Saved. Say “${stored}” to wake it.${d.note ? " " + d.note : ""}`);
    emitAlwaysOnConfig();
  };

  const saveAlwaysOn = async () => {
    setAoBusy(true);
    setAoMsg(null);
    try {
      for (const body of [
        { wake: ao.wake },
        { idleSeconds: ao.idle_s },
        { warnSeconds: ao.warn_s },
        ...(aoPhrase.trim() ? [{ phrase: aoPhrase.trim() }] : []),
      ]) {
        const res = await aoPatch(body);
        if (!res.ok) {
          setAoMsg((await res.json()).error ?? "Save failed.");
          return;
        }
      }
      if (aoPhrase.trim()) {
        setAo((p) => ({ ...p, phrase_set: true }));
        setAoPhrase("");
      }
      setAoMsg("Saved.");
      savedWakeRef.current = ao.wake.trim().toLowerCase();
      emitAlwaysOnConfig();
    } finally {
      setAoBusy(false);
    }
  };

  const toggleAlwaysOn = async () => {
    const res = await aoPatch({ enabled: !ao.enabled });
    if (!res.ok) {
      setAoMsg((await res.json()).error ?? "Could not change that.");
      return;
    }
    setAo((p) => ({ ...p, enabled: !p.enabled }));
    emitAlwaysOnConfig();
    setAoMsg(
      !ao.enabled
        ? "Always-on is on — arm the microphone from the pill at bottom right."
        : "Always-on is off."
    );
  };

  const THEME_META: Record<string, { label: string; swatch: string }> = {
    amber: { label: "Ares Ice", swatch: "#7FD4E8" },
    amberhot: { label: "Terminal Amber", swatch: "#FF9D3D" },
    cryo: { label: "Cryo Cyan", swatch: "#59D2DE" },
    botanic: { label: "Botanic", swatch: "#6EE7A8" },
    nebula: { label: "Nebula", swatch: "#A98CFF" },
  };
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [passMsg, setPassMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/account")
      .then((r) => r.json())
      .then((d) => {
        setName(d.name ?? "");
        setVision(d.vision !== false);
        setWidgets(
          d.timeline_widgets == null
            ? DEFAULT_WIDGETS
            : parseWidgets(d.timeline_widgets)
        );
        setTheme(d.theme ?? "amber");
        setAccent(d.accent ?? "");
        setSignal(d.signal ?? "");
        setLook({
          glow: d.glow ?? "subtle",
          edge: d.edge ?? "on",
          ground: d.ground ?? "void",
          grid: d.grid ?? "off",
          density: d.density ?? "comfortable",
          void_field: d.void_field ?? "stars",
          tempo: d.tempo ?? "quick",
          pulse: d.pulse ?? "standard",
        });
        setVoice(d.voice ?? "marin");
        setVoices(d.voices ?? []);
        setModel(d.realtime_model ?? "");
        setKeyStatus(
          d.has_key_override
            ? `override active (…${d.key_tail})`
            : d.env_key_present
              ? "using server .env key"
              : "no key configured"
        );
        setProvider(d.voice_provider === "elevenlabs" ? "elevenlabs" : "openai");
        setElVoice(d.eleven_voice ?? "");
        setElModel(d.eleven_model ?? "eleven_flash_v2");
        setElModels(d.eleven_models ?? []);
        setElAgent(d.eleven_agent_id ?? "");
        setElTuning({
          stability: d.eleven_stability ?? 0.5,
          similarity: d.eleven_similarity ?? 0.75,
          speed: d.eleven_speed ?? 1.0,
        });
        setElKeyStatus(
          d.has_eleven_key
            ? `override active (…${d.eleven_key_tail})`
            : d.eleven_env_key_present
              ? "using server .env key"
              : "no key configured"
        );
      });
  }, []);

  // Voices are fetched server-side (the key never reaches the browser), so
  // this only fires once a key exists.
  const loadVoices = async () => {
    setElBusy("voices");
    setElMsg(null);
    try {
      const res = await fetch("/api/elevenlabs/voices");
      const d = await res.json();
      if (!res.ok) {
        setElMsg(d.message ?? "Could not load voices.");
        return;
      }
      setElVoices(d.voices ?? []);
      if (!elVoice && d.voices?.length) setElVoice(d.voices[0].voice_id);
      setElMsg(`${d.voices?.length ?? 0} voices loaded.`);
    } finally {
      setElBusy(null);
    }
  };

  /**
   * Put a name against whatever id is in the field. The id is authoritative
   * either way — this is a label, not a gate — so an unresolved id is a note,
   * not an error.
   *
   * A loaded voice resolves during render; only an id that isn't in the
   * library costs a round trip. The fetched result carries its id so a stale
   * name can never be shown against a newer one.
   */
  const knownName =
    elVoices.find((v) => v.voice_id === elVoice.trim())?.name ?? null;
  const lookedUp = elVoiceLookup?.id === elVoice.trim() ? elVoiceLookup : null;
  const elVoiceName = knownName ?? lookedUp?.name ?? null;
  const elVoiceMapped = !knownName && !!lookedUp?.mapped;

  useEffect(() => {
    const id = elVoice.trim();
    if (!id || elVoices.some((v) => v.voice_id === id)) return;
    // let typing settle before asking the server
    const seq = ++resolveSeqRef.current;
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/elevenlabs/voices/${encodeURIComponent(id)}`);
        const d = await res.json();
        // a slower earlier lookup must not overwrite a newer one
        if (seq !== resolveSeqRef.current) return;
        setElVoiceLookup({
          id,
          name: d.voice?.name ?? (d.unresolved ? `⚠ ${d.reason}` : null),
          // a legacy public id that ElevenLabs points at another voice record
          mapped: !!d.voice?.canonical_id,
        });
      } catch {
        /* offline — the id still saves */
      }
    }, 400);
    return () => clearTimeout(t);
  }, [elVoice, elVoices]);

  const patch = (body: Record<string, unknown>) =>
    fetch("/api/account", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  const pickProvider = async (p: "openai" | "elevenlabs") => {
    setProvider(p);
    await patch({ voiceProvider: p });
    setElMsg(
      p === "elevenlabs"
        ? "ElevenLabs is now driving live sessions."
        : "Back to OpenAI Realtime for live sessions."
    );
  };

  const previewVoice = async () => {
    if (!elVoice) {
      setElMsg("Pick a voice first.");
      return;
    }
    setElBusy("preview");
    setElMsg(null);
    try {
      const res = await fetch("/api/elevenlabs/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          voiceId: elVoice,
          // lets you audition before committing the key to the database
          key: elKeyInput.trim() || undefined,
        }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setElMsg(d.message ?? "Preview failed.");
        return;
      }
      const url = URL.createObjectURL(await res.blob());
      previewRef.current?.pause();
      const audio = new Audio(url);
      previewRef.current = audio;
      audio.onended = () => URL.revokeObjectURL(url);
      await audio.play();
    } finally {
      setElBusy(null);
    }
  };

  const provisionAgent = async () => {
    setElBusy("agent");
    setElMsg(null);
    try {
      const res = await fetch("/api/elevenlabs/agent", { method: "POST" });
      const d = await res.json();
      if (!res.ok) {
        setElMsg(d.message ?? "Provisioning failed.");
        return;
      }
      setElAgent(d.agentId);
      setElMsg(`Agent ready (${d.agentId.slice(0, 16)}…).`);
    } finally {
      setElBusy(null);
    }
  };

  /**
   * Same rule as the always-on panel: a control that looks applied should be
   * applied. Only the API key waits for an explicit action, because it is a
   * credential typed into a masked field and committing a partial one on blur
   * would just break the integration.
   */
  const saveElField = async (body: Record<string, unknown>) => {
    const res = await patch(body);
    if (!res.ok) {
      setElMsg((await res.json()).error ?? "Save failed.");
      return;
    }
    setElMsg("Saved — takes effect on the next session.");
  };

  const saveEleven = async () => {
    setElBusy("save");
    setElMsg(null);
    try {
      if (elKeyInput.trim() !== "") {
        // Caught here rather than after a round trip: ElevenLabs only accepts
        // keys beginning "sk_" now, and the failure it returns for an old one
        // is a 400 that reads like a bug in this app rather than a stale key.
        if (!elKeyInput.trim().startsWith("sk_")) {
          setElMsg(
            'That looks like an old-format key. ElevenLabs now only accepts keys beginning "sk_" — create a new one under Profile → API Keys.'
          );
          return;
        }
        const res = await patch({ elevenKey: elKeyInput.trim() });
        if (!res.ok) {
          setElMsg((await res.json()).error ?? "Key rejected.");
          return;
        }
        setElKeyStatus(`override active (…${elKeyInput.trim().slice(-4)})`);
        setElKeyInput("");
      }
      await patch({ elevenVoice: elVoice });
      await patch({ elevenModel: elModel });
      await patch({ elevenStability: elTuning.stability });
      await patch({ elevenSimilarity: elTuning.similarity });
      await patch({ elevenSpeed: elTuning.speed });
      setElMsg("Saved — takes effect on the next session.");
    } finally {
      setElBusy(null);
    }
  };

  const saveAccent = async (hex: string) => {
    setAccent(hex);
    document.documentElement.style.setProperty("--amber", hex);
    document.documentElement.style.setProperty("--amber-dim", hex + "8c");
    document.documentElement.style.setProperty("--line", hex + "52");
    const res = await fetch("/api/account", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accent: hex }),
    });
    const d = await res.json().catch(() => ({}));
    setAccentMsg(res.ok ? "Saved — applies everywhere." : (d.error ?? "Save failed."));
  };

  const clearAccent = async () => {
    setAccent("");
    for (const p of ["--amber", "--amber-dim", "--line"])
      document.documentElement.style.removeProperty(p);
    await fetch("/api/account", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accent: "" }),
    });
    setAccentMsg("Back to the preset.");
  };

  // Applied to <html> immediately so the change is visible while it saves.
  // storage key -> the attribute the stylesheet actually reads
  const ATTR: Record<string, string> = { void_field: "void" };

  const setLookOption = async (key: string, value: string) => {
    setLook((prev) => ({ ...prev, [key]: value }));
    document.documentElement.setAttribute(`data-${ATTR[key] ?? key}`, value);
    await fetch("/api/account", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [key]: value }),
    });
    // the starfield is built server-side from its mode, so swapping between
    // stars and deep needs the tree re-rendered, not just an attribute flip
    if (key === "void_field") router.refresh();
  };

  const saveSignal = async (hex: string) => {
    setSignal(hex);
    document.documentElement.style.setProperty("--cyan", hex);
    document.documentElement.style.setProperty("--hair-warm", hex + "38");
    await fetch("/api/account", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ signal: hex }),
    });
    setAccentMsg("Saved — applies everywhere.");
  };

  const clearSignal = async () => {
    setSignal("");
    for (const v of ["--cyan", "--hair-warm"])
      document.documentElement.style.removeProperty(v);
    await fetch("/api/account", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ signal: "" }),
    });
    setAccentMsg("Signal hue reset.");
  };

  const OPTIONS: { key: string; label: string; hint: string; choices: [string, string][] }[] = [
    { key: "glow", label: "Glow", hint: "How much light the edges throw",
      choices: [["off", "Off"], ["subtle", "Subtle"], ["normal", "Normal"], ["bright", "Bright"]] },
    { key: "edge", label: "Edge motion", hint: "The light that travels the border on hover",
      choices: [["off", "Off"], ["static", "Static"], ["on", "Travelling"]] },
    { key: "ground", label: "Ground", hint: "Base tone behind every panel",
      choices: [["void", "Void"], ["slate", "Slate"], ["carbon", "Carbon"], ["oxide", "Oxide"]] },
    { key: "grid", label: "Grid", hint: "The engineering grid behind the console",
      choices: [["off", "Off"], ["on", "Normal"], ["bold", "Bold"]] },
    { key: "density", label: "Density", hint: "Spacing across every page",
      choices: [["comfortable", "Comfortable"], ["compact", "Compact"]] },
    { key: "void_field", label: "Void", hint: "Parallax starfield behind the console",
      choices: [["off", "Flat"], ["stars", "Stars"], ["deep", "Deep"]] },
    { key: "tempo", label: "Tempo", hint: "How fast the hover glow pulses and the light travels",
      choices: [["calm", "Calm"], ["normal", "Normal"], ["quick", "Quick"]] },
    { key: "pulse", label: "Pulse", hint: "Shape of the glow's rise and fall",
      choices: [["standard", "Standard"], ["smooth", "Smooth"]] },
  ];

  const GROUNDS: [string, string, string][] = [
    ["void", "Void", "#04060a"],
    ["slate", "Slate", "#070b14"],
    ["carbon", "Carbon", "#08090b"],
    ["oxide", "Oxide", "#0a0705"],
  ];
  const FIXED: [string, string][] = [
    ["Alert", "#ff5a5f"],
    ["Healthy", "#6ee7a8"],
    ["Capsule", "#a98cff"],
  ];

  const pickTheme = async (t: string) => {
    setTheme(t);
    document.documentElement.setAttribute("data-theme", t === "amber" ? "" : t);
    await fetch("/api/account", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ theme: t }),
    });
  };

  const saveVoice = async () => {
    setVoiceMsg(null);
    const calls: Promise<Response>[] = [
      fetch("/api/account", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ voice }),
      }),
      fetch("/api/account", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ realtimeModel: model }),
      }),
    ];
    if (keyInput.trim() !== "" || keyInput === "") {
      // empty string only clears when the user typed then erased — send only if touched
    }
    const results = await Promise.all(calls);
    let keyNote = "";
    if (keyInput.trim() !== "") {
      const res = await fetch("/api/account", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ openaiKey: keyInput.trim() }),
      });
      const d = await res.json();
      if (!res.ok) {
        setVoiceMsg(d.error ?? "Key rejected.");
        return;
      }
      keyNote = " · key saved";
      setKeyInput("");
      setKeyStatus(`override active (…${keyInput.trim().slice(-4)})`);
    }
    setVoiceMsg(
      results.every((r) => r.ok)
        ? `Saved — takes effect on the next session.${keyNote}`
        : "Save failed."
    );
  };

  const clearKey = async () => {
    await fetch("/api/account", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ openaiKey: "" }),
    });
    setKeyStatus("using server .env key");
    setVoiceMsg("Key override cleared — back to the server .env key.");
  };

  /**
   * Saves on change, like everything else on this page.
   *
   * The order is the payload, not a set of flags — moving a panel up is the
   * same kind of edit as switching one off, and both take effect on the next
   * timeline load.
   */
  const saveWidgets = async (next: WidgetId[]) => {
    setWidgets(next);
    await fetch("/api/account", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ timelineWidgets: next }),
    });
  };

  const toggleWidget = (id: WidgetId) =>
    saveWidgets(
      widgets.includes(id)
        ? widgets.filter((w) => w !== id)
        : // switched back on, a panel returns to its place in the default
          // arrangement rather than to the bottom
          DEFAULT_WIDGETS.filter((w) => w === id || widgets.includes(w))
    );

  const moveWidget = (id: WidgetId, delta: number) => {
    const i = widgets.indexOf(id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= widgets.length) return;
    const next = [...widgets];
    [next[i], next[j]] = [next[j], next[i]];
    void saveWidgets(next);
  };

  const toggleVision = async () => {
    const next = !vision;
    setVision(next);
    await fetch("/api/account", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ visionEnabled: next }),
    });
  };

  const saveName = async () => {
    const res = await fetch("/api/account", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ displayName: name }),
    });
    setNameMsg(res.ok ? "Saved — the HUD uses this name." : "Save failed.");
    setTimeout(() => setNameMsg(null), 4000);
  };

  const changePass = async () => {
    if (busy) return;
    if (next !== confirm) {
      setPassMsg({ ok: false, text: "New passphrases don't match." });
      return;
    }
    setBusy(true);
    setPassMsg(null);
    try {
      const res = await fetch("/api/auth/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ current, next }),
      });
      const d = await res.json();
      if (res.ok) {
        setPassMsg({ ok: true, text: "Passphrase changed. Existing sessions stay signed in." });
        setCurrent(""); setNext(""); setConfirm("");
      } else {
        setPassMsg({ ok: false, text: d.error ?? "Change failed." });
      }
    } finally {
      setBusy(false);
    }
  };

  const field = {
    background: "var(--panel-2)",
    border: "1px solid var(--line-dim)",
    color: "var(--text-bright)",
  } as const;

  return (
    <div className="stage-pad">
      <div className="view-hd">
        <h1>Terminal Settings</h1>
        <span className="sub">Local to this machine</span>
      </div>

      <section className="panel mb-6 px-5 py-4">
        <div className="label mb-3" style={{ color: "var(--amber)" }}>
          Operator Name
        </div>
        <div className="flex gap-2">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="mono flex-1 px-3 py-2 text-sm outline-none"
            style={field}
            placeholder="shown on the HUD: LOG ENTRY > NAME"
            aria-label="Display name"
          />
          <button className="btn" onClick={saveName}>
            Save
          </button>
        </div>
        {nameMsg && <p className="label mt-2">{nameMsg}</p>}
      </section>

      <section className="panel mb-6 px-5 py-4">
        <div className="label mb-3" style={{ color: "var(--amber)" }}>
          Theme
        </div>

        <div className="swatch-row">
          {Object.entries(THEME_META).map(([key, meta]) => (
            <button
              key={key}
              onClick={() => pickTheme(key)}
              className="swatch"
              aria-pressed={theme === key}
              style={{ borderColor: theme === key ? meta.swatch : "var(--line-dim)" }}
            >
              <i style={{ background: meta.swatch }} />
              {meta.label}
              {theme === key ? " ✓" : ""}
            </button>
          ))}
        </div>

        <div className="mt-5 border-t pt-4" style={{ borderColor: "var(--line-dim)" }}>
          <div className="label mb-1">Palette</div>
          <p className="label mb-3" style={{ whiteSpace: "normal", opacity: 0.7 }}>
            Click a tile to change it. The last three are fixed so status always reads the same.
          </p>

          <div className="pal">
            <div className="pal-tile" title="Accent — wordmark, streak, Live, Record, glows">
              <span className="sw" style={{ background: accent || "var(--amber)" }} />
              <span className="meta">
                <span className="nm">Accent</span>
                <span className="hex">{accent || "preset"}</span>
              </span>
              <input
                type="color"
                value={accent || "#7fd4e8"}
                onChange={(e) => saveAccent(e.target.value)}
                aria-label="Accent colour"
              />
            </div>

            <div className="pal-tile" title="Signal — capsules, pins, time-capsule actions">
              <span className="sw" style={{ background: signal || "var(--cyan)" }} />
              <span className="meta">
                <span className="nm">Signal</span>
                <span className="hex">{signal || "preset"}</span>
              </span>
              <input
                type="color"
                value={signal || "#ff9d3d"}
                onChange={(e) => saveSignal(e.target.value)}
                aria-label="Signal colour"
              />
            </div>

            {GROUNDS.map(([value, label, hex]) => (
              <button
                key={value}
                className={look.ground === value ? "pal-tile on" : "pal-tile"}
                onClick={() => setLookOption("ground", value)}
                title={`Ground — ${label}`}
              >
                <span className="sw" style={{ background: hex }} />
                <span className="meta">
                  <span className="nm">{label}</span>
                  <span className="hex">{look.ground === value ? "ground ✓" : "ground"}</span>
                </span>
              </button>
            ))}

            {FIXED.map(([label, hex]) => (
              <div key={label} className="pal-tile locked" title={`${label} — fixed`}>
                <span className="sw" style={{ background: hex }} />
                <span className="meta">
                  <span className="nm">{label}</span>
                  <span className="hex">fixed</span>
                </span>
              </div>
            ))}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-3">
            {(accent || signal) && (
              <button
                className="chip dim"
                style={{ cursor: "pointer" }}
                onClick={async () => {
                  await clearAccent();
                  await clearSignal();
                }}
              >
                reset colours to preset
              </button>
            )}
            {accentMsg && <span className="label">{accentMsg}</span>}
          </div>
        </div>

        <div className="mt-5 border-t pt-4" style={{ borderColor: "var(--line-dim)" }}>
          <div className="opt-grid">
            {OPTIONS.filter((o) => o.key !== "ground").map((o) => (
              <div key={o.key}>
                <div className="label mb-1">{o.label}</div>
                <p className="label mb-2" style={{ whiteSpace: "normal", opacity: 0.7 }}>
                  {o.hint}
                </p>
                <div className="flex flex-wrap gap-2">
                  {o.choices.map(([value, text]) => (
                    <button
                      key={value}
                      className={look[o.key as keyof typeof look] === value ? "chip" : "chip dim"}
                      style={{ cursor: "pointer", padding: ".35em .8em" }}
                      onClick={() => setLookOption(o.key, value)}
                    >
                      {text}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="panel mb-6 px-5 py-4">
        <div className="label mb-3" style={{ color: "var(--amber)" }}>
          Voice Agent
        </div>

        <div className="mb-4">
          <div className="label mb-1">Provider</div>
          <p className="label mb-2" style={{ whiteSpace: "normal", opacity: 0.7 }}>
            Who runs the live conversation. OpenAI is speech-to-speech and lower
            latency; ElevenLabs gives you your own cloned or picked voice.
          </p>
          <div className="flex flex-wrap gap-2">
            {([
              ["openai", "OpenAI Realtime"],
              ["elevenlabs", "ElevenLabs Agents"],
            ] as const).map(([value, text]) => (
              <button
                key={value}
                className={provider === value ? "chip" : "chip dim"}
                style={{ cursor: "pointer", padding: ".35em .8em" }}
                onClick={() => pickProvider(value)}
              >
                {text}
              </button>
            ))}
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className="label">voice</span>
            <select
              value={voice}
              onChange={(e) => setVoice(e.target.value)}
              className="mono px-3 py-2 text-sm outline-none"
              style={field}
            >
              {voices.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="label">realtime model</span>
            <input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="gpt-realtime"
              className="mono px-3 py-2 text-sm outline-none"
              style={field}
            />
          </label>
        </div>
        <label className="mt-3 flex flex-col gap-1">
          <span className="label">openai api key · {keyStatus}</span>
          <div className="flex gap-2">
            <input
              type="password"
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              placeholder="sk-… (leave blank to keep current)"
              autoComplete="off"
              className="mono flex-1 px-3 py-2 text-sm outline-none"
              style={field}
            />
            {keyStatus.startsWith("override") && (
              <button className="chip dim" style={{ cursor: "pointer" }} onClick={clearKey}>
                clear override
              </button>
            )}
          </div>
        </label>
        <div className="mt-3 flex items-center gap-3">
          <button className="btn" onClick={saveVoice}>
            ▸ Save Voice Settings
          </button>
          {voiceMsg && <span className="label">{voiceMsg}</span>}
        </div>
        <p className="label mt-3" style={{ whiteSpace: "normal", maxWidth: "56ch" }}>
          The key is stored in your local database and used only by this server to
          mint ephemeral session tokens — it is never sent to the browser.
        </p>

        <div className="mt-5 border-t pt-4" style={{ borderColor: "var(--line-dim)" }}>
          <div className="label mb-1" style={{ color: "var(--cyan)" }}>
            ElevenLabs
          </div>
          <p className="label mb-3" style={{ whiteSpace: "normal", opacity: 0.7, maxWidth: "56ch" }}>
            Used for live sessions when ElevenLabs is the selected provider, and
            for recap narration whenever a key is set.
          </p>

          <label className="flex flex-col gap-1">
            <span className="label">api key · {elKeyStatus}</span>
            <div className="flex gap-2">
              <input
                type="password"
                value={elKeyInput}
                onChange={(e) => setElKeyInput(e.target.value)}
                placeholder="sk_… (leave blank to keep current)"
                autoComplete="off"
                className="mono flex-1 px-3 py-2 text-sm outline-none"
                style={field}
              />
              {elKeyStatus.startsWith("override") && (
                <button
                  className="chip dim"
                  style={{ cursor: "pointer" }}
                  onClick={async () => {
                    await patch({ elevenKey: "" });
                    setElKeyStatus("using server .env key");
                    setElMsg("Key override cleared — back to the server .env key.");
                  }}
                >
                  clear override
                </button>
              )}
            </div>
          </label>

          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1">
              <span className="label">
                voice id
                {elVoiceName && (
                  <span
                    style={{
                      color: elVoiceName.startsWith("⚠")
                        ? "var(--crit)"
                        : "var(--amber)",
                    }}
                    title={
                      elVoiceMapped
                        ? "A legacy public voice ID. ElevenLabs points it at your account's own copy of that voice, which is the name shown. Synthesis works either way."
                        : undefined
                    }
                  >
                    {" · "}
                    {elVoiceName}
                    {elVoiceMapped ? " ↦" : ""}
                  </span>
                )}
              </span>
              <div className="flex gap-2">
                <input
                  value={elVoice}
                  onChange={(e) => setElVoice(e.target.value.trim())}
                  onBlur={(e) => saveElField({ elevenVoice: e.target.value.trim() })}
                  placeholder="paste a voice ID, or pick below"
                  spellCheck={false}
                  autoComplete="off"
                  className="mono flex-1 px-3 py-2 text-sm outline-none"
                  style={field}
                />
                <button
                  className="chip"
                  style={{ cursor: "pointer" }}
                  onClick={previewVoice}
                  disabled={elBusy === "preview"}
                  title="Hear this voice say a line of Memento's"
                aria-label="Hear this voice say a line of Memento's"
                >
                  {elBusy === "preview" ? "…" : "▶"}
                </button>
              </div>
              <div className="mt-1 flex gap-2">
                <select
                  value={elVoices.some((v) => v.voice_id === elVoice) ? elVoice : ""}
                  onChange={(e) => {
                    if (!e.target.value) return;
                    setElVoice(e.target.value);
                    void saveElField({ elevenVoice: e.target.value });
                  }}
                  className="mono flex-1 px-3 py-2 text-sm outline-none"
                  style={field}
                >
                  <option value="">
                    {elVoices.length
                      ? `— ${elVoices.length} voices on your account —`
                      : "— load voices —"}
                  </option>
                  {elVoices.map((v) => (
                    <option key={v.voice_id} value={v.voice_id}>
                      {v.name}
                      {v.category ? ` · ${v.category}` : ""}
                    </option>
                  ))}
                </select>
                <button
                  className="chip dim"
                  style={{ cursor: "pointer" }}
                  onClick={loadVoices}
                  disabled={elBusy === "voices"}
                  title="Fetch the voices on your ElevenLabs account"
                aria-label="Fetch the voices on your ElevenLabs account"
                >
                  {elBusy === "voices" ? "…" : "↻"}
                </button>
              </div>
            </label>

            <label className="flex flex-col gap-1">
              <span className="label">model</span>
              <select
                value={elModel}
                onChange={(e) => {
                  setElModel(e.target.value);
                  void saveElField({ elevenModel: e.target.value });
                }}
                className="mono px-3 py-2 text-sm outline-none"
                style={field}
              >
                {elModels.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            {(
              [
                ["stability", "stability", 0, 1, 0.05],
                ["similarity", "similarity", 0, 1, 0.05],
                ["speed", "speed", 0.7, 1.2, 0.05],
              ] as const
            ).map(([key, label, min, max, step]) => (
              <label key={key} className="flex flex-col gap-1">
                <span className="label">
                  {label} · {elTuning[key].toFixed(2)}
                </span>
                <input
                  type="range"
                  min={min}
                  max={max}
                  step={step}
                  value={elTuning[key]}
                  onChange={(e) =>
                    setElTuning((t) => ({ ...t, [key]: Number(e.target.value) }))
                    }
                    // committed on release, not on every pixel of the drag
                    onPointerUp={(e) =>
                      saveElField({
                        [`eleven${key[0].toUpperCase()}${key.slice(1)}`]: Number(
                          (e.target as HTMLInputElement).value
                        ),
                      })
                    }
                  style={{ accentColor: "var(--amber)" }}
                />
              </label>
            ))}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button className="btn" onClick={saveEleven} disabled={elBusy === "save"}>
              {elBusy === "save" ? "Saving…" : "▸ Save API Key"}
            </button>
            <button
              className="chip dim"
              style={{ cursor: "pointer" }}
              onClick={provisionAgent}
              disabled={elBusy === "agent"}
              title="Creates the Memento agent in your ElevenLabs account with client overrides enabled"
            >
              {elBusy === "agent"
                ? "provisioning…"
                : elAgent
                  ? "re-provision agent"
                  : "provision agent"}
            </button>
            {elAgent && (
              <span className="label" title={elAgent}>
                agent {elAgent.slice(0, 14)}…
              </span>
            )}
            {elMsg && <span className="label">{elMsg}</span>}
          </div>

          {provider === "elevenlabs" && !elAgent && (
            <p className="label mt-3" style={{ whiteSpace: "normal", color: "var(--crit)" }}>
              No agent provisioned yet — live sessions will refuse to start until
              you hit Provision Agent.
            </p>
          )}
          <p className="label mt-3" style={{ whiteSpace: "normal", maxWidth: "56ch", opacity: 0.7 }}>
            ElevenLabs plays the agent through its own audio graph, so on that
            provider a session recording captures your side only. The transcript
            is saved in full either way.
          </p>
        </div>
      </section>

      <section className="panel mb-6 px-5 py-4">
        <div className="label mb-3" style={{ color: "var(--amber)" }}>
          Proactive Nudges
        </div>
        <p className="label mb-3" style={{ whiteSpace: "normal", opacity: 0.7, maxWidth: "58ch" }}>
          Let the assistant raise something on its own — an overdue reminder, a
          day with nothing logged, a thread gone quiet. Only while listening and
          only when it can hear you are there.
        </p>

        <div className="mb-3 flex flex-wrap items-center gap-3">
          <button
            className={nudge.enabled ? "chip" : "chip dim"}
            style={{ cursor: "pointer", minWidth: "5.5em" }}
            onClick={() => saveNudge({ enabled: !nudge.enabled })}
          >
            {nudge.enabled ? "on" : "off"}
          </button>
          {nudgeBlocked && (
            <span className="label" style={{ opacity: 0.7 }}>
              right now: quiet — {nudgeBlocked}
            </span>
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          {([
            ["gapMin", "minutes between nudges", 15, 480],
            ["maxPerDay", "most per day", 1, 20],
            ["quietFrom", "quiet from (hour)", 0, 23],
            ["quietTo", "quiet until (hour)", 0, 23],
            ["noEntryAfter", "\"nothing logged\" only after (hour)", 0, 23],
          ] as const).map(([key, label, min, max]) => (
            <label key={key} className="flex flex-col gap-1">
              <span className="label">{label}</span>
              <input
                type="number"
                min={min}
                max={max}
                value={nudge[key]}
                onChange={(e) => saveNudge({ [key]: Number(e.target.value) })}
                className="mono px-3 py-2 text-sm outline-none"
                style={field}
              />
            </label>
          ))}
        </div>
        {nudgeMsg && <p className="label mt-2">{nudgeMsg}</p>}
        <p className="label mt-3" style={{ whiteSpace: "normal", maxWidth: "58ch", opacity: 0.7 }}>
          Silence is the default at every gate. Each reminder is raised once,
          threads at most fortnightly, and nothing at all outside your hours.
        </p>
      </section>

      <section className="panel mb-6 px-5 py-4">
        <div className="label mb-3" style={{ color: "var(--amber)" }}>
          Agents
        </div>
        <p className="label mb-3" style={{ whiteSpace: "normal", opacity: 0.7, maxWidth: "58ch" }}>
          Let the voice agent hand a question to a coding agent on this machine
          and read the answer back. Each runs read-only, and only the question
          is sent — never your journal.
        </p>

        <div className="flex flex-col gap-2">
          {agents.map((a) => (
            <div
              key={a.id}
              className="flex flex-wrap items-center gap-3 border-t pt-2"
              style={{ borderColor: "var(--line-dim)" }}
            >
              <button
                className={a.tier === "ask" ? "chip" : "chip dim"}
                style={{ cursor: "pointer", minWidth: "5.5em" }}
                onClick={() => toggleAgent(a.id, a.tier === "ask" ? "off" : "ask")}
              >
                {a.tier === "ask" ? "on" : "off"}
              </button>
              <span className="mono text-sm" style={{ color: "var(--text-bright)" }}>
                {a.label}
              </span>
              <span className="label" style={{ whiteSpace: "normal", opacity: 0.6, flex: "1 1 22ch" }}>
                {a.hint}
              </span>
            </div>
          ))}
        </div>
        {agentMsg && <p className="label mt-3">{agentMsg}</p>}
        <p className="label mt-3" style={{ whiteSpace: "normal", maxWidth: "58ch", opacity: 0.7 }}>
          Off by default on purpose. An always-on microphone that can reach a
          coding agent is a real privilege jump — the voice channel is lower
          trust than a terminal, and anything within earshot can speak into it.
        </p>
      </section>

      <section className="panel mb-6 px-5 py-4">
        <div className="label mb-3" style={{ color: "var(--amber)" }}>
          Always-On Listening
        </div>
        <p className="label mb-3" style={{ whiteSpace: "normal", opacity: 0.7, maxWidth: "58ch" }}>
          Idle listening runs entirely on this machine — a local model gates
          every clip, and nothing reaches a paid provider until the wake word
          actually matches.
        </p>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className="label">wake phrase</span>
            <input
              value={ao.wake}
              onChange={(e) => setAo({ ...ao, wake: e.target.value })}
              onBlur={(e) => saveWake(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
              placeholder="hey memento"
              className="mono px-3 py-2 text-sm outline-none"
              style={field}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="label">
              unlock phrase · {ao.phrase_set ? "set" : "not set"}
            </span>
            <input
              type="password"
              value={aoPhrase}
              onChange={(e) => setAoPhrase(e.target.value)}
              placeholder="three words, spoken to unlock"
              autoComplete="off"
              className="mono px-3 py-2 text-sm outline-none"
              style={field}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="label">lock after (seconds idle)</span>
            <input
              type="number"
              min={60}
              max={7200}
              value={ao.idle_s}
              onChange={(e) => setAo({ ...ao, idle_s: Number(e.target.value) })}
              onBlur={(e) => saveAoField({ idleSeconds: Number(e.target.value) })}
              className="mono px-3 py-2 text-sm outline-none"
              style={field}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="label">spoken warning (seconds before)</span>
            <input
              type="number"
              min={5}
              max={300}
              value={ao.warn_s}
              onChange={(e) => setAo({ ...ao, warn_s: Number(e.target.value) })}
              onBlur={(e) => saveAoField({ warnSeconds: Number(e.target.value) })}
              className="mono px-3 py-2 text-sm outline-none"
              style={field}
            />
          </label>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button className="btn" onClick={saveAlwaysOn} disabled={aoBusy}>
            {aoBusy ? "Saving…" : "▸ Set Unlock Phrase"}
          </button>
          <button
            className={ao.enabled ? "chip" : "chip dim"}
            style={{ cursor: "pointer" }}
            onClick={toggleAlwaysOn}
            title={
              ao.phrase_set
                ? undefined
                : "Set an unlock phrase first — without one a lock-out has no way back in by voice."
            }
          >
            {ao.enabled ? "enabled ✓" : "disabled"}
          </button>
          {aoMsg && <span className="label">{aoMsg}</span>}
        </div>

        <p className="label mt-3" style={{ whiteSpace: "normal", maxWidth: "58ch", opacity: 0.7 }}>
          The unlock phrase is stored as a hash and only ever compared here. It
          is spoken aloud, so it guards against the microphone being tripped by
          a television or a passing conversation — not against someone standing
          in the room who can hear you say it.
        </p>
      </section>

      <section className="panel mb-6 px-5 py-4">
        <div className="label mb-3" style={{ color: "var(--amber)" }}>
          Vision Analysis
        </div>
        <label className="flex cursor-pointer items-center gap-3 text-sm" style={{ color: "var(--text)" }}>
          <input
            type="checkbox"
            checked={vision}
            onChange={toggleVision}
            style={{ accentColor: "var(--amber)" }}
          />
          Let the indexing pass look at video frames (where you are, the light, how you look). Clothing, furniture and equipment are never described.
          Runs entirely on the DGX; appears as the Visual Log line on entries.
        </label>
      </section>

      <section className="panel px-5 py-4">
        <div className="label mb-3" style={{ color: "var(--amber)" }}>
          Timeline Widgets
        </div>
        <p className="label mb-3" style={{ whiteSpace: "normal" }}>
          Which panels sit beside the log, and in what order. The top one is the
          one you actually read.
        </p>
        <div className="flex flex-col">
          {WIDGETS.map((w) => {
            const on = widgets.includes(w.id);
            const at = widgets.indexOf(w.id);
            return (
              <div key={w.id} className="wdg-row">
                <label className="wdg-main">
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() => toggleWidget(w.id)}
                    style={{ accentColor: "var(--amber)" }}
                  />
                  <span>
                    <span className="wdg-name">{w.label}</span>
                    <span className="wdg-note">{w.note}</span>
                  </span>
                </label>
                <span className="wdg-move">
                  <button
                    className="wdg-btn"
                    disabled={!on || at <= 0}
                    onClick={() => moveWidget(w.id, -1)}
                    title="Move up"
                    aria-label={`Move ${w.label} up`}
                  >
                    ▲
                  </button>
                  <button
                    className="wdg-btn"
                    disabled={!on || at < 0 || at >= widgets.length - 1}
                    onClick={() => moveWidget(w.id, 1)}
                    title="Move down"
                    aria-label={`Move ${w.label} down`}
                  >
                    ▼
                  </button>
                </span>
              </div>
            );
          })}
        </div>
        {widgets.length === 0 && (
          <p className="label mt-3" style={{ color: "var(--amber)", whiteSpace: "normal" }}>
            All off — the log will run full width.
          </p>
        )}
      </section>

      <section className="panel px-5 py-4">
        <div className="label mb-3" style={{ color: "var(--amber)" }}>
          Change Passphrase
        </div>
        <div className="flex flex-col gap-2">
          <input
            type="password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            placeholder="current passphrase"
            aria-label="Current passphrase"
            autoComplete="current-password"
            className="mono px-3 py-2 text-sm outline-none"
            style={field}
          />
          <input
            type="password"
            value={next}
            onChange={(e) => setNext(e.target.value)}
            placeholder="new passphrase (min 8 characters)"
            aria-label="New passphrase"
            autoComplete="new-password"
            className="mono px-3 py-2 text-sm outline-none"
            style={field}
          />
          <input
            type="password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && changePass()}
            placeholder="repeat new passphrase"
            aria-label="Repeat new passphrase"
            autoComplete="new-password"
            className="mono px-3 py-2 text-sm outline-none"
            style={field}
          />
          <button className="btn mt-1 self-start" onClick={changePass} disabled={busy}>
            {busy ? "Changing…" : "▸ Change Passphrase"}
          </button>
          {passMsg && (
            <p className="text-sm" style={{ color: passMsg.ok ? "var(--amber)" : "var(--crit)" }}>
              {passMsg.text}
            </p>
          )}
        </div>
        <p className="label mt-4" style={{ whiteSpace: "normal", maxWidth: "52ch" }}>
          Stored as a scrypt hash on your own hardware. If you forget it, reset from
          the DGX shell — see README → Security.
        </p>
      </section>

      <div className="mt-6">
        <About />
      </div>
    </div>
  );
}
