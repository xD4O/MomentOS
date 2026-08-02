import { NextResponse } from "next/server";
import { elevenConfig, listVoices, ElevenError } from "@/lib/elevenlabs";

export const runtime = "nodejs";

/** The account's voices, fetched server-side so the key stays here. */
export async function GET() {
  const { key } = await elevenConfig();
  if (!key)
    return NextResponse.json(
      {
        error: "missing_key",
        message:
          "No ElevenLabs API key configured. Add one in Settings (Voice Agent) or set ELEVENLABS_API_KEY in memento/.env.",
      },
      { status: 501 }
    );
  try {
    return NextResponse.json({ voices: await listVoices(key) });
  } catch (e) {
    const err = e as ElevenError;
    return NextResponse.json(
      { error: "elevenlabs_error", message: err.message },
      { status: err.status === 401 ? 401 : 502 }
    );
  }
}
