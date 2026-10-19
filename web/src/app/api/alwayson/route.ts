import { NextRequest, NextResponse } from "next/server";
import { db, USER_ID } from "@/lib/db";
import { hashPassphrase } from "@/lib/passphrase";
import { DEFAULT_WAKE, normalize, wakeName } from "@/lib/alwayson";

export const runtime = "nodejs";

const PHRASE_WORDS = 3;

async function setSetting(key: string, value: string | null) {
  if (value === null)
    await db.query(`UPDATE users SET settings = settings - $1 WHERE id = $2`, [
      key,
      USER_ID,
    ]);
  else
    await db.query(
      `UPDATE users SET settings = jsonb_set(settings, ARRAY[$1], to_jsonb($2::text))
       WHERE id = $3`,
      [key, value, USER_ID]
    );
}

export async function GET() {
  const { rows } = await db.query(
    `SELECT coalesce(settings->>'alwayson_enabled','false') = 'true' AS enabled,
            coalesce(settings->>'alwayson_wake', $2) AS wake,
            settings ? 'alwayson_phrase_hash' AS phrase_set,
            coalesce(settings->>'alwayson_idle_s', '900')::int AS idle_s,
            coalesce(settings->>'alwayson_warn_s', '30')::int AS warn_s
     FROM users WHERE id = $1`,
    [USER_ID, DEFAULT_WAKE]
  );
  return NextResponse.json(rows[0] ?? {});
}

export async function PATCH(req: NextRequest) {
  const body = await req.json().catch(() => ({}));

  // The unlock phrase gates arming, so it must exist before always-on can be
  // turned on — otherwise a lock-out would have no way back in by voice.
  if (typeof body.phrase === "string") {
    const p = normalize(body.phrase);
    if (p === "") {
      await setSetting("alwayson_phrase_hash", null);
      await setSetting("alwayson_enabled", "false");
      return NextResponse.json({ ok: true, cleared: true });
    }
    const words = p.split(" ").filter(Boolean);
    if (words.length !== PHRASE_WORDS)
      return NextResponse.json(
        { error: `The unlock phrase must be exactly ${PHRASE_WORDS} words.` },
        { status: 400 }
      );
    if (words.some((w) => w.length < 3))
      return NextResponse.json(
        {
          error:
            "Use words of three letters or more — short words are the ones the wake model mishears.",
        },
        { status: 400 }
      );
    // stored normalized: it is compared against a normalized transcript
    await setSetting("alwayson_phrase_hash", hashPassphrase(words.join(" ")));
    return NextResponse.json({ ok: true });
  }

  if (typeof body.enabled === "boolean") {
    if (body.enabled) {
      const { rows } = await db.query(
        `SELECT settings ? 'alwayson_phrase_hash' AS ok FROM users WHERE id = $1`,
        [USER_ID]
      );
      if (!rows[0]?.ok)
        return NextResponse.json(
          { error: "Set a 3-word unlock phrase before enabling always-on." },
          { status: 400 }
        );
    }
    await setSetting("alwayson_enabled", String(body.enabled));
    return NextResponse.json({ ok: true });
  }

  if (typeof body.wake === "string") {
    const w = normalize(body.wake);
    if (w.split(" ").filter(Boolean).length < 2)
      return NextResponse.json(
        { error: "Use at least two words — one-word wake phrases misfire constantly." },
        { status: 400 }
      );
    await setSetting("alwayson_wake", w);
    const name = wakeName(w);
    const note =
      name.length === 1 && name[0].length < 6
        ? `“${name[0]}” is too common a word to answer to on its own, so say the whole phrase.`
        : null;
    return NextResponse.json({ ok: true, wake: w, note });
  }

  for (const [field, key, lo, hi] of [
    ["idleSeconds", "alwayson_idle_s", 60, 7200],
    ["warnSeconds", "alwayson_warn_s", 5, 300],
  ] as const) {
    if (typeof body[field] === "number") {
      const v = Math.round(body[field]);
      if (!Number.isFinite(v) || v < lo || v > hi)
        return NextResponse.json(
          { error: `${field} must be between ${lo} and ${hi}` },
          { status: 400 }
        );
      await setSetting(key, String(v));
      return NextResponse.json({ ok: true });
    }
  }

  return NextResponse.json({ error: "nothing to update" }, { status: 400 });
}
