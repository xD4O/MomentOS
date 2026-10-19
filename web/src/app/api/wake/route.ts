import { NextRequest, NextResponse } from "next/server";
import { db, USER_ID } from "@/lib/db";
import {
  DEFAULT_WAKE,
  matchCommand,
  matchWake,
  normalize,
  checkPassphrase,
} from "@/lib/alwayson";

export const runtime = "nodejs";

const ASR = `http://127.0.0.1:${process.env.WAKE_ASR_PORT ?? 8746}/asr`;

/**
 * One clip from the always-on listener.
 *
 * The clip is transcribed by the worker's local whisper (never a paid
 * provider — idle listening has to cost nothing and stay on this machine),
 * then matched here rather than in the browser, because the unlock phrase is
 * only ever compared against a hash server-side.
 */
export async function POST(req: NextRequest) {
  const audio = await req.arrayBuffer();
  if (!audio.byteLength || audio.byteLength > 8 * 1024 * 1024)
    return NextResponse.json({ error: "bad clip" }, { status: 400 });

  const { rows } = await db.query(
    `SELECT coalesce(settings->>'alwayson_wake', $2) AS wake,
            settings->>'alwayson_phrase_hash' AS phrase_hash,
            coalesce(settings->>'alwayson_enabled','false') = 'true' AS enabled
     FROM users WHERE id = $1`,
    [USER_ID, DEFAULT_WAKE]
  );
  const cfg = rows[0] ?? {};
  if (!cfg.enabled)
    return NextResponse.json({ error: "always-on disabled" }, { status: 409 });

  let text = "";
  try {
    const res = await fetch(ASR, {
      method: "POST",
      body: audio,
      headers: {
        "Content-Type": "application/octet-stream",
        // Biases the local model toward the configured phrase. Without it a
        // name whisper has no reason to expect ("jarvis", "friday") comes
        // back as whatever ordinary word it sounds like, and never matches.
        "X-Hotwords": normalize(cfg.wake ?? DEFAULT_WAKE).slice(0, 80),
      },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`asr ${res.status}`);
    text = String((await res.json()).text ?? "");
  } catch (e) {
    return NextResponse.json(
      {
        error: "asr_unavailable",
        message:
          "Local wake transcription is not answering. Is the Memento worker running?",
        detail: e instanceof Error ? e.message : String(e),
      },
      { status: 503 }
    );
  }

  if (!text.trim()) return NextResponse.json({ text: "", kind: "silence" });

  // Order matters: an unlock phrase should never be echoed back to the client,
  // and a stop command must win over anything conversational in the same clip.
  const stage = String(req.nextUrl.searchParams.get("stage") ?? "armed");
  if (stage === "locked") {
    // Disarm has to work from behind the lock too — otherwise the only way to
    // stop a locked-but-listening microphone is to speak the passphrase first,
    // which is precisely backwards.
    const cmd = matchCommand(text, cfg.wake ?? DEFAULT_WAKE);
    if (cmd?.kind === "disarm")
      return NextResponse.json({ kind: "command", command: cmd });
    const ok = checkPassphrase(text, cfg.phrase_hash);
    return NextResponse.json({ kind: ok ? "unlock" : "none" });
  }

  const command = matchCommand(text, cfg.wake ?? DEFAULT_WAKE);
  if (command) return NextResponse.json({ kind: "command", command, text });

  const { matched, utterance } = matchWake(text, cfg.wake ?? DEFAULT_WAKE);
  if (matched) return NextResponse.json({ kind: "wake", utterance, text });

  return NextResponse.json({ kind: "none", text });
}
