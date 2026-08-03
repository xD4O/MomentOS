import { NextRequest, NextResponse } from "next/server";
import { elevenConfig, speak } from "@/lib/elevenlabs";

export const runtime = "nodejs";

/**
 * Short spoken announcements — "Listening", "Locking in 30 seconds".
 *
 * These come from a fixed, tiny vocabulary that repeats for the life of the
 * install, so each one is synthesized once and served from memory afterwards.
 * That matters twice over: an announcement has to be immediate to be useful,
 * and paying per syllable every time the console arms would be absurd.
 *
 * The cache is per-process and deliberately unbounded-but-capped: the phrase
 * set is small and closed, so eviction would only ever cost a re-synthesis.
 */
const cache = new Map<string, Buffer>();
const MAX_ENTRIES = 64;
const MAX_CHARS = 120;

// Flash: an announcement is three words and wants to land instantly. The
// higher-fidelity model's extra latency is exactly what you'd notice here.
const ANNOUNCE_MODEL = "eleven_flash_v2_5";

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const text = String(body.text ?? "").trim().slice(0, MAX_CHARS);
  if (!text) return NextResponse.json({ error: "empty" }, { status: 400 });

  const cfg = await elevenConfig();
  // No key or no voice is not an error — the caller falls back to the browser
  // voice, which is the point of it being a fallback.
  if (!cfg.key || !cfg.voiceId)
    return NextResponse.json({ error: "not_configured" }, { status: 501 });

  const key = `${cfg.voiceId}:${ANNOUNCE_MODEL}:${text}`;
  const hit = cache.get(key);
  if (hit)
    return new NextResponse(new Uint8Array(hit), {
      headers: { "Content-Type": "audio/mpeg", "X-Cache": "hit" },
    });

  try {
    const audio = await speak(cfg.key, cfg.voiceId, text, {
      model: ANNOUNCE_MODEL,
      stability: cfg.stability,
      similarity: cfg.similarity,
      speed: cfg.speed,
    });
    const buf = Buffer.from(audio);
    if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value!);
    cache.set(key, buf);
    return new NextResponse(new Uint8Array(buf), {
      headers: { "Content-Type": "audio/mpeg", "X-Cache": "miss" },
    });
  } catch {
    // Never surface this loudly: a failed announcement must not stop the
    // console from locking, arming, or hearing you.
    return NextResponse.json({ error: "synthesis_failed" }, { status: 502 });
  }
}
