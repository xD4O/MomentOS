import { NextRequest, NextResponse } from "next/server";
import { db, USER_ID } from "@/lib/db";
import { normalizeAgentModel } from "@/lib/elevenlabs";
import { parseWidgets } from "@/lib/widgets";

const THEMES = ["amber", "cryo", "botanic", "nebula"];
const VOICES = [
  "marin", "cedar", "alloy", "ash", "ballad", "coral", "echo", "sage",
  "shimmer", "verse",
];
const PROVIDERS = ["openai", "elevenlabs"];
// Agent-side models only. The _v2_5 ids are rejected by the agent endpoint for
// English agents even though plain text-to-speech accepts them. Flash is the
// low-latency pick; multilingual_v2 trades latency for fidelity.
const EL_MODELS = [
  "eleven_flash_v2",
  "eleven_turbo_v2",
  "eleven_multilingual_v2",
];

export async function GET() {
  const { rows } = await db.query(
    `SELECT settings->>'display_name' AS name,
            settings->>'timeline_widgets' AS timeline_widgets,
            coalesce(settings->>'vision_enabled', 'true') <> 'false' AS vision,
            coalesce(settings->>'theme', 'amber') AS theme,
            settings->>'accent' AS accent,
            settings->>'signal' AS signal,
            coalesce(settings->>'glow', 'subtle') AS glow,
            coalesce(settings->>'edge', 'on') AS edge,
            coalesce(settings->>'ground', 'void') AS ground,
            coalesce(settings->>'grid', 'off') AS grid,
            coalesce(settings->>'density', 'comfortable') AS density,
            coalesce(settings->>'void_field', 'stars') AS void_field,
            coalesce(settings->>'tempo', 'quick') AS tempo,
            coalesce(settings->>'pulse', 'standard') AS pulse,
            settings->>'voice' AS voice,
            settings->>'realtime_model' AS realtime_model,
            settings->>'openai_key' IS NOT NULL AS has_key_override,
            right(settings->>'openai_key', 4) AS key_tail,
            coalesce(settings->>'voice_provider', '') AS voice_provider,
            settings->>'eleven_key' IS NOT NULL AS has_eleven_key,
            right(settings->>'eleven_key', 4) AS eleven_key_tail,
            settings->>'eleven_voice' AS eleven_voice,
            settings->>'eleven_model' AS eleven_model,
            settings->>'eleven_agent_id' AS eleven_agent_id,
            settings->>'eleven_stability' AS eleven_stability,
            settings->>'eleven_similarity' AS eleven_similarity,
            settings->>'eleven_speed' AS eleven_speed,
            journal_started_on::text AS started
     FROM users WHERE id = $1`,
    [USER_ID]
  );
  const r = rows[0] ?? {};
  return NextResponse.json({
    ...r,
    voice: r.voice ?? process.env.REALTIME_VOICE ?? "marin",
    realtime_model:
      r.realtime_model ?? process.env.OPENAI_REALTIME_MODEL ?? "gpt-realtime",
    env_key_present: !!process.env.OPENAI_API_KEY,
    voices: VOICES,
    themes: THEMES,
    voice_provider:
      r.voice_provider || process.env.VOICE_PROVIDER || "openai",
    eleven_voice: r.eleven_voice ?? process.env.ELEVENLABS_VOICE_ID ?? "",
    eleven_model: normalizeAgentModel(
      r.eleven_model ?? process.env.ELEVENLABS_MODEL ?? "eleven_flash_v2"
    ),
    eleven_agent_id:
      r.eleven_agent_id ?? process.env.ELEVENLABS_AGENT_ID ?? "",
    eleven_stability: Number(r.eleven_stability ?? 0.5),
    eleven_similarity: Number(r.eleven_similarity ?? 0.75),
    eleven_speed: Number(r.eleven_speed ?? 1.0),
    eleven_env_key_present: !!process.env.ELEVENLABS_API_KEY,
    eleven_models: EL_MODELS,
  });
}

async function setSetting(key: string, value: string | null) {
  if (value === null) {
    await db.query(
      `UPDATE users SET settings = settings - $1 WHERE id = $2`,
      [key, USER_ID]
    );
  } else {
    await db.query(
      `UPDATE users SET settings = jsonb_set(settings, ARRAY[$1], to_jsonb($2::text))
       WHERE id = $3`,
      [key, value, USER_ID]
    );
  }
}

export async function PATCH(req: NextRequest) {
  const body = await req.json().catch(() => ({}));

  // Stored as an ordered list: order is half the point of a sidebar. Parsed
  // before writing so a malformed arrangement never reaches the timeline.
  if (Array.isArray(body.timelineWidgets)) {
    await setSetting(
      "timeline_widgets",
      JSON.stringify(parseWidgets(body.timelineWidgets))
    );
    return NextResponse.json({ ok: true });
  }

  // Off by default and only ever set deliberately: this one is a shell.
  if (typeof body.terminalEnabled === "boolean") {
    await setSetting("terminal_enabled", String(body.terminalEnabled));
    return NextResponse.json({ ok: true });
  }

  if (typeof body.visionEnabled === "boolean") {
    await setSetting("vision_enabled", String(body.visionEnabled));
    return NextResponse.json({ ok: true });
  }
  if (typeof body.theme === "string") {
    if (!THEMES.includes(body.theme))
      return NextResponse.json({ error: "unknown theme" }, { status: 400 });
    await setSetting("theme", body.theme);
    return NextResponse.json({ ok: true });
  }
  // Custom accent: a single hex colour that overrides the preset's primary.
  // Anything else is rejected outright — this value lands in a style attribute.
  if (typeof body.accent === "string") {
    const a = body.accent.trim();
    if (a === "") {
      await setSetting("accent", null);
    } else if (/^#[0-9a-fA-F]{6}$/.test(a)) {
      await setSetting("accent", a.toLowerCase());
    } else {
      return NextResponse.json(
        { error: "accent must be a #rrggbb hex colour" },
        { status: 400 }
      );
    }
    return NextResponse.json({ ok: true });
  }

  // Appearance enums — each validated against its whitelist so only known
  // values ever reach a data attribute.
  const ENUMS: Record<string, string[]> = {
    glow: ["off", "subtle", "normal", "bright"],
    edge: ["off", "static", "on"],
    ground: ["void", "slate", "carbon", "oxide"],
    grid: ["off", "on", "bold"],
    density: ["comfortable", "compact"],
    void_field: ["off", "stars", "deep"],
    tempo: ["calm", "normal", "quick"],
    pulse: ["standard", "smooth"],
  };
  for (const [key, allowed] of Object.entries(ENUMS)) {
    const v = body[key];
    if (typeof v === "string") {
      if (!allowed.includes(v))
        return NextResponse.json(
          { error: `${key} must be one of ${allowed.join(", ")}` },
          { status: 400 }
        );
      await setSetting(key, v);
      return NextResponse.json({ ok: true });
    }
  }

  // Secondary accent — the "signal" hue used for attention states.
  if (typeof body.signal === "string") {
    const v = body.signal.trim();
    if (v === "") await setSetting("signal", null);
    else if (/^#[0-9a-fA-F]{6}$/.test(v)) await setSetting("signal", v.toLowerCase());
    else
      return NextResponse.json(
        { error: "signal must be a #rrggbb hex colour" },
        { status: 400 }
      );
    return NextResponse.json({ ok: true });
  }

  if (typeof body.voice === "string") {
    if (!VOICES.includes(body.voice))
      return NextResponse.json({ error: "unknown voice" }, { status: 400 });
    await setSetting("voice", body.voice);
    return NextResponse.json({ ok: true });
  }
  if (typeof body.realtimeModel === "string") {
    const m = body.realtimeModel.trim().slice(0, 60);
    await setSetting("realtime_model", m || null);
    return NextResponse.json({ ok: true });
  }
  if (typeof body.openaiKey === "string") {
    const k = body.openaiKey.trim();
    if (k === "") {
      await setSetting("openai_key", null); // fall back to .env
      return NextResponse.json({ ok: true, cleared: true });
    }
    if (!/^sk-[A-Za-z0-9_-]{20,}$/.test(k))
      return NextResponse.json(
        { error: "That doesn't look like an OpenAI key (sk-…)." },
        { status: 400 }
      );
    await setSetting("openai_key", k);
    return NextResponse.json({ ok: true });
  }

  // ── Proactive nudges ────────────────────────────────────────────────────
  if (body.nudges && typeof body.nudges === "object") {
    const n = body.nudges as Record<string, unknown>;
    const NUM: Record<string, [string, number, number]> = {
      gapMin: ["nudge_gap_min", 15, 480],
      maxPerDay: ["nudge_max_per_day", 1, 20],
      quietFrom: ["nudge_quiet_from", 0, 23],
      quietTo: ["nudge_quiet_to", 0, 23],
      noEntryAfter: ["nudge_no_entry_after", 0, 23],
    };
    for (const [field, [key, lo, hi]] of Object.entries(NUM)) {
      const v = n[field];
      if (v === undefined) continue;
      const num = Math.round(Number(v));
      if (!Number.isFinite(num) || num < lo || num > hi)
        return NextResponse.json(
          { error: `${field} must be between ${lo} and ${hi}` },
          { status: 400 }
        );
      await setSetting(key, String(num));
    }
    if (typeof n.enabled === "boolean")
      await setSetting("nudge_enabled", String(n.enabled));
    return NextResponse.json({ ok: true });
  }

  // ── ElevenLabs ──────────────────────────────────────────────────────────
  if (typeof body.voiceProvider === "string") {
    if (!PROVIDERS.includes(body.voiceProvider))
      return NextResponse.json({ error: "unknown provider" }, { status: 400 });
    await setSetting("voice_provider", body.voiceProvider);
    return NextResponse.json({ ok: true });
  }
  if (typeof body.elevenKey === "string") {
    const k = body.elevenKey.trim();
    if (k === "") {
      await setSetting("eleven_key", null); // fall back to .env
      return NextResponse.json({ ok: true, cleared: true });
    }
    // Deliberately loose: ElevenLabs has shipped both `sk_…` and bare-hex keys,
    // and locking out a valid key is worse than letting the API reject it.
    if (/\s/.test(k) || k.length < 20)
      return NextResponse.json(
        { error: "That doesn't look like an ElevenLabs key." },
        { status: 400 }
      );
    await setSetting("eleven_key", k);
    return NextResponse.json({ ok: true });
  }
  if (typeof body.elevenVoice === "string") {
    const v = body.elevenVoice.trim();
    // A pasted id is authoritative — we only reject shapes that cannot be one,
    // so a public voice that isn't in the account library still saves.
    if (v !== "" && !/^[A-Za-z0-9_-]{16,64}$/.test(v))
      return NextResponse.json(
        { error: "That doesn't look like a voice ID." },
        { status: 400 }
      );
    await setSetting("eleven_voice", v || null);
    return NextResponse.json({ ok: true });
  }
  if (typeof body.elevenModel === "string") {
    // normalize first, so a retired _v2_5 id is healed rather than rejected
    const m = normalizeAgentModel(body.elevenModel.trim());
    if (m !== "" && !EL_MODELS.includes(m))
      return NextResponse.json({ error: "unknown model" }, { status: 400 });
    await setSetting("eleven_model", m || null);
    return NextResponse.json({ ok: true });
  }
  if (typeof body.elevenAgentId === "string") {
    const a = body.elevenAgentId.trim().slice(0, 80);
    await setSetting("eleven_agent_id", a || null);
    return NextResponse.json({ ok: true });
  }
  // Voice character sliders. Ranges are ElevenLabs': 0–1 for the two blends,
  // 0.7–1.2 for speed.
  const SLIDERS: Record<string, [number, number]> = {
    elevenStability: [0, 1],
    elevenSimilarity: [0, 1],
    elevenSpeed: [0.7, 1.2],
  };
  for (const [field, [lo, hi]] of Object.entries(SLIDERS)) {
    const v = body[field];
    if (typeof v === "number") {
      if (!Number.isFinite(v) || v < lo || v > hi)
        return NextResponse.json(
          { error: `${field} must be between ${lo} and ${hi}` },
          { status: 400 }
        );
      const key = field
        .replace(/^eleven/, "eleven_")
        .toLowerCase();
      await setSetting(key, String(v));
      return NextResponse.json({ ok: true });
    }
  }

  const name = String(body.displayName ?? "").trim().slice(0, 40);
  if (!name)
    return NextResponse.json({ error: "name required" }, { status: 400 });
  await setSetting("display_name", name);
  return NextResponse.json({ ok: true });
}
