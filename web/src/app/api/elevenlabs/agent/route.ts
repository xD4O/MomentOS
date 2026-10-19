import { NextResponse } from "next/server";
import { db, USER_ID } from "@/lib/db";
import { elevenConfig, provisionAgent, ElevenError, TOOLS_FINGERPRINT } from "@/lib/elevenlabs";

export const runtime = "nodejs";

/**
 * Provision (or re-provision) the Memento agent in the user's ElevenLabs
 * account and remember its id. Re-provisioning is the escape hatch for an
 * agent whose override flags were turned off in the dashboard — cheaper to
 * explain than "go and tick six checkboxes under Security".
 */
export async function POST() {
  const { key, voiceId, model } = await elevenConfig();
  if (!key)
    return NextResponse.json(
      {
        error: "missing_key",
        message: "Save an ElevenLabs API key first.",
      },
      { status: 501 }
    );
  try {
    const agentId = await provisionAgent(key, voiceId, model);
    await db.query(
      `UPDATE users
       SET settings = jsonb_set(
             jsonb_set(settings, ARRAY['eleven_agent_id'], to_jsonb($1::text)),
             ARRAY['eleven_tools_fp'], to_jsonb($3::text))
       WHERE id = $2`,
      [agentId, USER_ID, TOOLS_FINGERPRINT]
    );
    return NextResponse.json({ ok: true, agentId });
  } catch (e) {
    const err = e as ElevenError;
    return NextResponse.json(
      { error: "elevenlabs_error", message: err.message },
      { status: err.status === 401 ? 401 : 502 }
    );
  }
}
