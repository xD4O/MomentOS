import { NextRequest, NextResponse } from "next/server";
import { elevenConfig, speak, ElevenError, DEFAULT_TTS_MODEL } from "@/lib/elevenlabs";

export const runtime = "nodejs";

const SAMPLE =
  "SOL two hundred and eleven. You mentioned the workshop again — that's the third time this month. What keeps pulling you back to it?";

/**
 * Audition a voice before committing to it. Proxied rather than linking
 * ElevenLabs' own preview_url so cloned voices (which have none) still play,
 * and so the sample is a line Memento would actually say.
 */
export async function POST(req: NextRequest) {
  const cfg = await elevenConfig();
  const body = await req.json().catch(() => ({}));
  // an unsaved key from the settings form, so you can audition before saving
  const key = (typeof body.key === "string" && body.key.trim()) || cfg.key;
  const voiceId = body.voiceId || cfg.voiceId;

  if (!key)
    return NextResponse.json({ error: "missing_key" }, { status: 501 });
  if (!voiceId)
    return NextResponse.json({ error: "missing_voice" }, { status: 400 });

  const text = String(body.text ?? SAMPLE).slice(0, 500);
  try {
    const audio = await speak(key, voiceId, text, {
      // previews use the high-fidelity model unless one is explicitly chosen
      model: body.model || DEFAULT_TTS_MODEL,
      stability: cfg.stability,
      similarity: cfg.similarity,
      speed: cfg.speed,
    });
    return new NextResponse(audio, {
      headers: {
        "Content-Type": "audio/mpeg",
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    const err = e as ElevenError;
    return NextResponse.json(
      { error: "elevenlabs_error", message: err.message },
      { status: err.status === 401 ? 401 : 502 }
    );
  }
}
