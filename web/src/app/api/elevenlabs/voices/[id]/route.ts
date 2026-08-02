import { NextRequest, NextResponse } from "next/server";
import { elevenConfig, getVoice, ElevenError } from "@/lib/elevenlabs";

export const runtime = "nodejs";

/**
 * Put a name against a voice id. Backs the paste-an-id field in Settings —
 * an id you pasted is authoritative either way, so a failure to resolve is
 * reported as `unresolved` rather than an error the user has to clear.
 */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const { id } = await ctx.params;
  const { key } = await elevenConfig();
  // an unsaved key from the settings form, so lookup works before saving
  const override = req.nextUrl.searchParams.get("key");
  const useKey = override?.trim() || key;

  if (!useKey)
    return NextResponse.json({ error: "missing_key" }, { status: 501 });
  if (!/^[A-Za-z0-9]{16,64}$/.test(id))
    return NextResponse.json(
      { unresolved: true, reason: "That doesn't look like a voice ID." },
      { status: 200 }
    );

  try {
    return NextResponse.json({ voice: await getVoice(useKey, id) });
  } catch (e) {
    const err = e as ElevenError;
    if (err.status === 401)
      return NextResponse.json(
        { error: "elevenlabs_error", message: err.message },
        { status: 401 }
      );
    // 404 and friends: the id may still be a valid public voice at synth time
    return NextResponse.json(
      { unresolved: true, reason: "No voice with that ID on this account." },
      { status: 200 }
    );
  }
}
