"""Memento transcription worker.

Polls Postgres for entries with status='uploaded' (SKIP LOCKED so multiple
workers are safe), pulls media from MinIO, extracts 16k mono audio with
ffmpeg, transcribes with faster-whisper (word timestamps), writes segments,
and advances entry status: uploaded -> transcribing -> indexed | error.

Transcripts are derived data: safe to re-run on any entry by resetting its
status to 'uploaded'.
"""

import gc
import os
import signal
import subprocess
import re
import sys
import tempfile
import time
import json
from pathlib import Path

import psycopg
from dotenv import load_dotenv
from minio import Minio

load_dotenv(Path(__file__).resolve().parent.parent / ".env")

DB_URL = os.environ["DATABASE_URL"]
S3 = Minio(
    f"{os.environ['S3_ENDPOINT_HOST']}:{os.environ['S3_ENDPOINT_PORT']}",
    access_key=os.environ["S3_ACCESS_KEY"],
    secret_key=os.environ["S3_SECRET_KEY"],
    secure=False,
)
BUCKET = os.environ["S3_BUCKET"]
MODEL_NAME = os.environ.get("WHISPER_MODEL", "small")
DEVICE = os.environ.get("WHISPER_DEVICE", "auto")
COMPUTE = os.environ.get("WHISPER_COMPUTE", "int8")
POLL_S = float(os.environ.get("WORKER_POLL_S", "2"))
OLLAMA_URL = os.environ.get("OLLAMA_URL", "http://localhost:11434")
OLLAMA_MODEL = os.environ.get("OLLAMA_MODEL", "qwen2.5:7b")
# first attempt for title/summary/mood; the retry doubles it
LLM_META_TIMEOUT = int(os.environ.get("LLM_META_TIMEOUT", "300"))
# Weekly debriefs run once a week and are read closely, so they can afford a
# stronger model than per-entry metadata: the 7B wrote the same praise-heavy
# paragraph every week and ignored instructions not to.
DEBRIEF_MODEL = os.environ.get("DEBRIEF_MODEL", OLLAMA_MODEL)
DEBRIEF_BANNED = re.compile(
    r"\b(the journaler|the user|recurring theme|dedication|commitment to)\b", re.I)
EMBED_MODEL = os.environ.get("EMBED_MODEL", "nomic-embed-text")
VISION_MODEL = os.environ.get("VISION_MODEL", "qwen2.5vl:7b")
USER_ID = os.environ.get("MEMENTO_USER_ID", "00000000-0000-0000-0000-000000000001")

CONCEPT_KINDS = {"person", "place", "project", "idea", "theme", "emotion", "other"}

_running = True


def _stop(*_):
    global _running
    _running = False


signal.signal(signal.SIGINT, _stop)
signal.signal(signal.SIGTERM, _stop)


def load_model():
    from faster_whisper import WhisperModel

    tried = []
    for device, compute in ([(DEVICE, COMPUTE)] if DEVICE != "auto"
                            else [("cuda", "float16"), ("cpu", "int8")]):
        try:
            model = WhisperModel(MODEL_NAME, device=device, compute_type=compute)
            print(f"[worker] model={MODEL_NAME} device={device} compute={compute}", flush=True)
            return model
        except Exception as e:  # noqa: BLE001 — fall through to next device
            tried.append(f"{device}/{compute}: {e}")
    raise RuntimeError("no usable whisper backend: " + " | ".join(tried))


def claim_entry(conn):
    row = conn.execute(
        """
        UPDATE entries SET status = 'transcribing'
        WHERE id = (
          SELECT id FROM entries
          WHERE status = 'uploaded' AND deleted_at IS NULL
          ORDER BY created_at
          FOR UPDATE SKIP LOCKED
          LIMIT 1
        )
        RETURNING id, media_uri, kind
        """
    ).fetchone()
    conn.commit()
    return row


def extract_audio(src: Path, dst: Path):
    subprocess.run(
        ["ffmpeg", "-nostdin", "-y", "-i", str(src),
         "-vn", "-ac", "1", "-ar", "16000", "-f", "wav", str(dst)],
        check=True, capture_output=True,
    )


def media_duration(src: Path) -> float | None:
    try:
        out = subprocess.run(
            ["ffprobe", "-v", "quiet", "-print_format", "json",
             "-show_format", str(src)],
            check=True, capture_output=True, text=True,
        ).stdout
        return float(json.loads(out)["format"]["duration"])
    except Exception:
        return None


def clean_vision(v: dict) -> dict:
    """Keep the visual-log keys, with the model's "null" strings made real.

    The visual log once described clothing and the gaming chair in every
    entry. That reads back as surveillance and says nothing about the day, so
    only where, the light and visible energy are kept. Asking the 7B vision
    model for company or "anything unusual" was tried: it saw company in
    nearly every solo entry and called a headset unusual.
    """
    def word(x, n=40):
        x = str(x).strip() if x is not None else ""
        return None if x.lower() in ("", "null", "none", "n/a", "unknown") else x[:n]

    light = (word(v.get("light")) or "").lower()
    return {
        "place": (word(v.get("place")) or "").lower() or None,
        "light": light if light in ("daylight", "evening", "dark") else None,
        "energy": (word(v.get("energy"), 24) or "").lower() or None,
    }


def analyze_vision(conn, entry_id, media: Path, duration: float | None, tmpdir: str):
    """Visual log: a VLM looks at three frames and notes the place, the light
    and visible energy. Opt-out via users.settings.vision_enabled=false.
    Best-effort."""
    import base64
    import urllib.request

    enabled = conn.execute(
        "SELECT coalesce(settings->>'vision_enabled', 'true') FROM users WHERE id = %s",
        (USER_ID,),
    ).fetchone()[0]
    if enabled == "false":
        return

    dur = duration or 10
    frames = []
    for i, frac in enumerate((0.2, 0.5, 0.8)):
        fp = Path(tmpdir) / f"frame{i}.jpg"
        try:
            subprocess.run(
                ["ffmpeg", "-nostdin", "-y", "-ss", str(dur * frac), "-i", str(media),
                 "-frames:v", "1", "-vf", "scale=640:-2", "-q:v", "5", str(fp)],
                check=True, capture_output=True,
            )
            if fp.exists() and fp.stat().st_size > 0:
                frames.append(base64.b64encode(fp.read_bytes()).decode())
        except Exception:  # noqa: BLE001
            continue
    if not frames:
        return

    prompt = (
        "These are frames from one personal video-journal entry, in time order. "
        "Return JSON with exactly these keys:\n"
        '  "place": where it was recorded, two or three lowercase words '
        '(e.g. "home office", "car", "kitchen", "outdoors", "hotel room").\n'
        '  "light": one of "daylight", "evening", "dark".\n'
        '  "energy": one lowercase word for how the person looks '
        '(e.g. rested, tired, animated, flat, tense); null if no person is visible.\n'
        "Never describe clothing, hair, glasses, furniture, equipment or decor. "
        "If the frames are blank, black or featureless, return null for every "
        "key — do not guess."
    )
    try:
        body = json.dumps({
            "model": VISION_MODEL,
            "messages": [{"role": "user", "content": prompt, "images": frames}],
            "format": "json", "stream": False,
            "options": {"temperature": 0.2},
        }).encode()
        req = urllib.request.Request(
            f"{OLLAMA_URL}/api/chat", data=body,
            headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=300) as resp:
            vision = json.loads(json.loads(resp.read())["message"]["content"])
        clean = clean_vision(vision)
        conn.execute(
            "UPDATE entries SET vision = %s WHERE id = %s",
            (json.dumps(clean), entry_id),
        )
        conn.commit()
        print(f"[worker] vision {entry_id}: {clean.get('place')}, "
              f"{clean.get('energy')}", flush=True)
    except Exception as e:  # noqa: BLE001
        print(f"[worker] vision skipped for {entry_id}: {e}", flush=True)


def make_thumbnail(media: Path, duration: float | None, tmpdir: str) -> Path | None:
    """Grab a frame a little way in (frame 0 is often black or mid-blink)."""
    seek = min(2.0, (duration or 0) / 2) if duration else 0
    thumb = Path(tmpdir) / "thumb.jpg"
    try:
        subprocess.run(
            ["ffmpeg", "-nostdin", "-y", "-ss", str(seek), "-i", str(media),
             "-frames:v", "1", "-vf", "scale=480:-2", "-q:v", "4", str(thumb)],
            check=True, capture_output=True,
        )
        return thumb if thumb.exists() and thumb.stat().st_size > 0 else None
    except Exception:
        return None


def embed_texts(texts: list[str]) -> list[list[float]] | None:
    """Embed a batch of texts with Ollama. Best-effort: None on failure."""
    import urllib.request

    if not texts:
        return []
    out: list[list[float]] = []
    try:
        for i in range(0, len(texts), 64):
            body = json.dumps({"model": EMBED_MODEL, "input": texts[i:i + 64]}).encode()
            req = urllib.request.Request(
                f"{OLLAMA_URL}/api/embed", data=body,
                headers={"Content-Type": "application/json"},
            )
            with urllib.request.urlopen(req, timeout=300) as resp:
                out.extend(json.loads(resp.read())["embeddings"])
        return out
    except Exception as e:  # noqa: BLE001 — search degrades to FTS without these
        print(f"[worker] embeddings skipped: {e}", flush=True)
        return None


_CONCEPT_JUNK = re.compile(r"^(sol ?\d+|test|someone|day|app|video|first entry|live session)$", re.I)


def concept_key(name: str) -> str:
    """A loose key for spotting the same concept under a slightly different
    name: case, punctuation, a leading article or title, and a trailing
    "app" or "project" are ignored ("The Deep Fake Detection project" and
    "deep fake detection" share one)."""
    k = re.sub(r"[^a-z0-9 ]", " ", name.lower())
    k = re.sub(r"^(the|a|an|dr|mr|mrs|ms) ", "", " ".join(k.split()))
    k = re.sub(r" (app|project)$", "", k)
    return k.strip()


def known_concepts(conn) -> dict[str, tuple[str, str]]:
    """Every name and alias of the user's concepts, by concept_key, mapped
    to (id, canonical name)."""
    out: dict[str, tuple[str, str]] = {}
    for cid, name, aliases in conn.execute(
        "SELECT id, name, aliases FROM concepts WHERE user_id = %s", (USER_ID,)
    ).fetchall():
        for n in [name, *aliases]:
            out.setdefault(concept_key(n), (cid, name))
    return out


def top_concept_names(conn, limit: int = 60) -> list[str]:
    """The most-mentioned concept names, offered to the metadata model so it
    reuses them instead of coining a variant."""
    return [r[0] for r in conn.execute(
        """SELECT c.name FROM concepts c
             JOIN entry_concepts ec ON ec.concept_id = c.id
            WHERE c.user_id = %s
            GROUP BY c.id ORDER BY count(*) DESC, max(c.created_at) DESC
            LIMIT %s""",
        (USER_ID, limit),
    ).fetchall()]


def save_concepts(conn, entry_id, concepts: list[dict]):
    conn.execute("DELETE FROM entry_concepts WHERE entry_id = %s", (entry_id,))
    known = known_concepts(conn)
    for i, c in enumerate(concepts):
        name = str(c.get("name", "")).strip()[:80]
        kind = str(c.get("kind", "idea")).strip().lower()
        if not name or kind not in CONCEPT_KINDS or _CONCEPT_JUNK.match(name):
            continue
        key = concept_key(name)
        hit = known.get(key)
        if not hit:
            # "SANS training course" is the known "SANS training": a new name
            # that starts with a known name of two or more words.
            hit = next((v for k, v in known.items()
                        if k.count(" ") >= 1 and key.startswith(k + " ")), None)
        if hit:
            cid = hit[0]
        else:
            cid = conn.execute(
                """INSERT INTO concepts (user_id, name, kind) VALUES (%s, %s, %s)
                   ON CONFLICT (user_id, lower(name)) DO UPDATE SET name = concepts.name
                   RETURNING id""",
                (USER_ID, name, kind),
            ).fetchone()[0]
            known[key] = (cid, name)
        conn.execute(
            """INSERT INTO entry_concepts (entry_id, concept_id, salience)
               VALUES (%s, %s, %s) ON CONFLICT DO NOTHING""",
            (entry_id, cid, max(0.3, 1.0 - 0.08 * i)),
        )


def merge_concepts(conn, keep_id, drop_ids: list) -> None:
    """Fold concepts into one: their entries move over, their names become
    aliases of the one kept, and they are deleted."""
    for d in drop_ids:
        if str(d) == str(keep_id):
            continue
        conn.execute(
            """INSERT INTO entry_concepts (entry_id, concept_id, salience)
               SELECT entry_id, %s, salience FROM entry_concepts WHERE concept_id = %s
               ON CONFLICT (entry_id, concept_id) DO UPDATE
                 SET salience = greatest(entry_concepts.salience, EXCLUDED.salience)""",
            (keep_id, d),
        )
        conn.execute(
            """UPDATE concepts k
                  SET aliases = (SELECT array_agg(DISTINCT a) FROM unnest(
                                   k.aliases || d.name || d.aliases) a
                                 WHERE lower(a) <> lower(k.name))
                 FROM concepts d WHERE k.id = %s AND d.id = %s""",
            (keep_id, d),
        )
        conn.execute("DELETE FROM concepts WHERE id = %s AND user_id = %s", (d, USER_ID))


import datetime as _dt
import re as _re

_WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday",
             "saturday", "sunday"]


def resolve_due(phrase: str | None, today: _dt.date) -> str | None:
    """Deterministic relative-date resolution — LLMs extract the phrase,
    code does the calendar math."""
    if not phrase:
        return None
    p = phrase.lower()
    m = _re.search(r"\d{4}-\d{2}-\d{2}", p)
    if m:
        return m.group(0)
    if "today" in p or "tonight" in p or "this evening" in p:
        return today.isoformat()
    if "tomorrow" in p:
        return (today + _dt.timedelta(days=1)).isoformat()
    if "next week" in p:
        return (today + _dt.timedelta(days=(7 - today.weekday()) or 7)).isoformat()
    if "weekend" in p:
        ahead = (5 - today.weekday()) % 7  # next Saturday (or today if Sat)
        return (today + _dt.timedelta(days=ahead)).isoformat()
    m = _re.search(r"in (\d{1,2}) days?", p)
    if m:
        return (today + _dt.timedelta(days=int(m.group(1)))).isoformat()
    for i, day in enumerate(_WEEKDAYS):
        if day in p:
            ahead = (i - today.weekday()) % 7 or 7  # next occurrence, not today
            if "next" in p and ahead <= 7:
                pass  # "next Monday" ≈ upcoming Monday; good enough
            return (today + _dt.timedelta(days=ahead)).isoformat()
    return None


# Rephrasings of a known fact sit within 0.15 of it under nomic-embed-text;
# distinct facts about the same subject start around 0.20.
FACT_DUP_DISTANCE = 0.18

_PIN_STOP = {
    "a", "an", "the", "to", "for", "of", "on", "in", "with", "and", "or", "my",
    "i", "me", "it", "this", "that", "is", "be", "do", "up", "about", "at", "by",
    "from", "into", "some", "more", "get", "go", "make", "need", "should", "will",
    "goal", "reminder", "remind", "note", "save",
}


def _pin_stems(s: str) -> set[str]:
    words = re.sub(r"[^a-z0-9\s]", " ", s.lower()).split()
    return {re.sub(r"(ing|ed|es|s)$", "", w) or w
            for w in words if len(w) > 1 and w not in _PIN_STOP}


_FACT_FILLER = re.compile(r"\b(the )?(journaler|user)('s)?\b|\b(is|are|currently|now|also)\b", re.I)


def same_fact(a: str, b: str) -> bool:
    """Whether a proposed profile fact restates a known one, ignoring the
    "The journaler is currently" the model wraps around most of them."""
    return same_pin(_FACT_FILLER.sub(" ", a), _FACT_FILLER.sub(" ", b))


def same_pin(a: str, b: str) -> bool:
    """Whether two reminders say the same thing in different words ("Goal:
    Sell Memento to afford the Tesla Roadster." and "sell Memento to afford
    the Tesla Roadster"). Embeddings are too noisy on texts this short."""
    x, y = _pin_stems(a), _pin_stems(b)
    if len(x) < 2 or len(y) < 2:
        return a.strip().lower() == b.strip().lower()
    return len(x & y) / min(len(x), len(y)) >= 0.75


def reflect_entry(conn, entry_id, transcript: str):
    """Rapport pass (plan §5): after indexing, update open threads and the
    profile from what was said. Best-effort; every output is user-editable."""
    import urllib.request

    if len(transcript.split()) < 10:
        return
    open_threads = conn.execute(
        """SELECT id, title, coalesce(detail,'') FROM threads
           WHERE user_id = %s AND status = 'open' AND deleted_at IS NULL
           ORDER BY updated_at DESC LIMIT 15""",
        (USER_ID,),
    ).fetchall()
    facts = conn.execute(
        """SELECT category, fact FROM profile_facts
           WHERE user_id = %s AND deleted_at IS NULL
           ORDER BY created_at DESC LIMIT 40""",
        (USER_ID,),
    ).fetchall()

    story_topics = conn.execute(
        """SELECT id, chapter, prompt FROM story_topics
           WHERE user_id = %s AND status = 'pending' ORDER BY ord LIMIT 5""",
        (USER_ID,),
    ).fetchall()
    story_lines = "\n".join(
        f"S{i}: [{t[1]}] {t[2]}" for i, t in enumerate(story_topics)) or "none"
    thread_lines = "\n".join(
        f"T{i}: {t[1]} — {t[2]}" for i, t in enumerate(open_threads)) or "none"
    fact_lines = "\n".join(f"- [{c}] {f}" for c, f in facts) or "none"
    today = conn.execute(
        "SELECT current_date::text, to_char(current_date, 'Day')"
    ).fetchone()
    week = conn.execute(
        """SELECT string_agg(to_char(d, 'Day FMYYYY-MM-DD'), ', ')
           FROM generate_series(current_date, current_date + 10, '1 day') d"""
    ).fetchone()[0]

    prompt = (
        "You maintain continuity for a personal journal's companion agent. "
        f"Today is {today[0]} ({today[1].strip()}). Upcoming dates for "
        f"resolving relative day names: {week}. "
        "Given a new journal entry transcript, the currently OPEN THREADS "
        "(unresolved loops worth following up), and the KNOWN PROFILE, return JSON. "
        "If the transcript has 'You:' and 'Assistant:' lines, facts, open loops "
        "and pins come ONLY from what 'You' said; the assistant's lines are just "
        "context (its weather reports and summaries say nothing about the "
        "journaler). When the assistant confirms it saved something ('Reminder "
        "set', 'pinned', 'noted'), that pin already exists: do not add it again.\n"
        '  "resolve": array of thread ids (e.g. ["T0"]) that this entry clearly '
        "resolves or makes obsolete. Empty if none.\n"
        '  "open": up to 2 NEW objects {"title" (max 8 words), "detail" (one '
        "sentence)} — only genuine open loops: stated intentions, pending "
        "decisions, awaited events. Not routine activities. Empty if none.\n"
        '  "facts": up to 3 NEW objects {"category", "fact"} — durable things '
        "about the journaler worth remembering across months (category one of: "
        "value, goal, person, preference, sensitivity, context). One short "
        "sentence each. NEVER repeat or rephrase a known fact. Empty if none.\n"
        '  "pins": up to 2 objects {"kind", "text", "due_phrase"} — ONLY things '
        "the journaler explicitly asked to remember, pin, note down, or do by "
        'a time ("remind me…", "don\'t forget…", "I need to X by Friday"). '
        'kind: "reminder" if time-bound else "note". due_phrase: the EXACT '
        'time words they used, verbatim (e.g. "on Monday", "tomorrow", '
        '"this weekend"), or null if no time was given. Do NOT invent pins '
        "from mere topics. Empty if none.\n"
        '  "story_covered": array of story-topic ids (e.g. ["S0"]) that this '
        "entry SUBSTANTIALLY tells — several sentences of genuine storytelling "
        "on that topic, not a passing mention. Empty if none.\n\n"
        f"PENDING STORY TOPICS:\n{story_lines}\n\n"
        f"OPEN THREADS:\n{thread_lines}\n\nKNOWN PROFILE:\n{fact_lines}\n\n"
        f"NEW ENTRY:\n{transcript[:10000]}"
    )
    try:
        body = json.dumps({
            "model": OLLAMA_MODEL,
            "messages": [{"role": "user", "content": prompt}],
            "format": "json", "stream": False,
            "options": {"temperature": 0.2},
        }).encode()
        req = urllib.request.Request(
            f"{OLLAMA_URL}/api/chat", data=body,
            headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=180) as resp:
            out = json.loads(json.loads(resp.read())["message"]["content"])
    except Exception as e:  # noqa: BLE001
        print(f"[worker] reflection skipped for {entry_id}: {e}", flush=True)
        return

    resolved = 0
    for ref in out.get("resolve") or []:
        try:
            idx = int(str(ref).strip().lstrip("Tt"))
            tid = open_threads[idx][0]
        except (ValueError, IndexError):
            continue
        conn.execute(
            """UPDATE threads SET status='resolved', updated_at=now()
               WHERE id = %s AND status = 'open'""",
            (tid,),
        )
        resolved += 1

    opened = 0
    for t in (out.get("open") or [])[:2]:
        title = str(t.get("title", "")).strip()[:120]
        if not title:
            continue
        # Against every loop open before this pass too, so resolving a loop
        # and reopening it reworded ("GenTech AI Startup Progress") is a no-op.
        current = [r[0] for r in conn.execute(
            """SELECT title FROM threads WHERE user_id=%s AND status='open'
               AND deleted_at IS NULL""",
            (USER_ID,),
        ).fetchall()]
        if any(same_pin(title, x) for x in current + [t[1] for t in open_threads]):
            continue
        conn.execute(
            """INSERT INTO threads (user_id, title, detail, source_entry_id)
               VALUES (%s, %s, %s, %s)""",
            (USER_ID, title, str(t.get("detail", "")).strip()[:500] or None,
             entry_id),
        )
        opened += 1

    # Facts saved while embedding was unavailable have none, and the
    # near-duplicate check below cannot see them; fill them in first.
    missing = conn.execute(
        """SELECT id, fact FROM profile_facts
           WHERE user_id = %s AND deleted_at IS NULL AND embedding IS NULL""",
        (USER_ID,),
    ).fetchall()
    if missing:
        embs = embed_texts([m[1] for m in missing])
        for (fid, _), e in zip(missing, embs or []):
            conn.execute("UPDATE profile_facts SET embedding = %s::vector WHERE id = %s",
                         (json.dumps(e), fid))

    added = 0
    for f in (out.get("facts") or [])[:3]:
        fact = str(f.get("fact", "")).strip()[:300]
        cat = str(f.get("category", "context")).strip().lower()
        if not fact or cat not in (
                "value", "goal", "person", "preference", "sensitivity", "context"):
            continue
        # semantic dedup: LLMs rephrase known facts despite instructions
        emb = embed_texts([fact])
        vec = json.dumps(emb[0]) if emb else None
        if vec:
            dup = conn.execute(
                """SELECT 1 FROM profile_facts
                   WHERE user_id=%s AND deleted_at IS NULL AND embedding IS NOT NULL
                     AND embedding <=> %s::vector < %s LIMIT 1""",
                (USER_ID, vec, FACT_DUP_DISTANCE),
            ).fetchone()
        else:
            dup = conn.execute(
                """SELECT 1 FROM profile_facts WHERE user_id=%s AND deleted_at IS NULL
                   AND lower(fact) = lower(%s)""",
                (USER_ID, fact),
            ).fetchone()
        if not dup:
            # Embeddings put even a near-copy ("Demonstrating Memento to a
            # colleague…" against "Journaler is currently demonstrating
            # Memento to a colleague…") at ~0.19, so words are checked too.
            dup = any(same_fact(fact, r[0]) for r in conn.execute(
                "SELECT fact FROM profile_facts WHERE user_id=%s AND deleted_at IS NULL",
                (USER_ID,),
            ).fetchall())
        if dup:
            continue
        conn.execute(
            """INSERT INTO profile_facts
                 (user_id, category, fact, source_entry_id, embedding)
               VALUES (%s, %s, %s, %s, %s::vector)""",
            (USER_ID, cat, fact, entry_id, vec),
        )
        added += 1

    pinned = 0
    today_date = _dt.date.fromisoformat(today[0])
    for p in (out.get("pins") or [])[:2]:
        text = str(p.get("text", "")).strip()[:200]
        if not text:
            continue
        due = resolve_due(str(p.get("due_phrase") or ""), today_date)
        kind = "reminder" if (due or str(p.get("kind")) == "reminder") else "note"
        active = [r[0] for r in conn.execute(
            """SELECT text FROM pins WHERE user_id=%s AND deleted_at IS NULL
               AND status='active'""",
            (USER_ID,),
        ).fetchall()]
        if any(same_pin(text, a) for a in active):
            continue
        conn.execute(
            """INSERT INTO pins (user_id, kind, text, due_on, source_entry_id)
               VALUES (%s, %s, %s, %s, %s)""",
            (USER_ID, kind, text, due, entry_id),
        )
        pinned += 1

    stories = 0
    for ref in out.get("story_covered") or []:
        try:
            idx = int(str(ref).strip().lstrip("Ss"))
            sid = story_topics[idx][0]
        except (ValueError, IndexError):
            continue
        conn.execute(
            """UPDATE story_topics SET status='done', entry_id=%s, completed_at=now()
               WHERE id = %s AND status = 'pending'""",
            (entry_id, sid),
        )
        stories += 1

    conn.commit()
    if resolved or opened or added or pinned or stories:
        print(f"[worker] reflection {entry_id}: +{opened} threads, "
              f"{resolved} resolved, +{added} facts, +{pinned} pins, "
              f"+{stories} story topics", flush=True)


def unseal_due_capsules(conn):
    """Time capsules whose delivery date has arrived enter the normal
    pipeline — they get transcribed, indexed, and appear in the timeline."""
    rows = conn.execute(
        """UPDATE entries SET status = 'uploaded'
           WHERE status = 'sealed' AND deliver_on <= current_date
             AND deleted_at IS NULL
           RETURNING id, sol""",
    ).fetchall()
    conn.commit()
    for eid, sol in rows:
        print(f"[worker] time capsule from SOL {sol} unsealed: {eid}", flush=True)


def day_mood(moods: list) -> str | None:
    """A day's mood from its entries' own (scored from the person's words):
    the most common one other than "even", latest first on a tie, else "even".

    It used to be the day-report model's word, which read the entries' old
    moods and the assistant's half of live sessions and so said "focused"
    for nearly every day.
    """
    ms = [str(m).strip().lower() for m in moods if m and str(m).strip()]
    if not ms:
        return None
    marked = [m for m in ms if m not in ("even", "neutral")]
    if not marked:
        return "even"
    return max(reversed(marked), key=marked.count)


def compile_daily_summaries(conn):
    """End-of-day reports: for every completed day whose entry set changed
    since the last compile, ask the LLM for a day summary. Days that lost all
    entries lose their summary."""
    import urllib.request

    conn.execute(
        """DELETE FROM daily_summaries s
           WHERE s.user_id = %s AND NOT EXISTS (
             SELECT 1 FROM entries e
             WHERE e.user_id = s.user_id AND e.deleted_at IS NULL
               AND e.status = 'indexed' AND e.recorded_at::date = s.day)""",
        (USER_ID,),
    )
    conn.commit()

    due = conn.execute(
        """SELECT d.day, d.cnt FROM (
             SELECT recorded_at::date AS day, count(*) AS cnt
             FROM entries
             WHERE user_id = %s AND deleted_at IS NULL AND status = 'indexed'
             GROUP BY 1) d
           LEFT JOIN daily_summaries s ON s.user_id = %s AND s.day = d.day
           WHERE d.day < current_date
             AND (s.day IS NULL OR s.entry_count <> d.cnt)
           ORDER BY d.day""",
        (USER_ID, USER_ID),
    ).fetchall()

    for day, cnt in due:
        rows = conn.execute(
            """SELECT to_char(e.recorded_at, 'HH24:MI'), e.kind, e.title,
                      e.summary, e.mood,
                      (SELECT string_agg(a.label, '; ')
                       FROM annotations a
                       WHERE a.entry_id = e.id AND a.deleted_at IS NULL),
                      e.vision->>'place', e.vision->>'energy'
               FROM entries e
               WHERE e.user_id = %s AND e.deleted_at IS NULL
                 AND e.status = 'indexed' AND e.recorded_at::date = %s
               ORDER BY e.recorded_at""",
            (USER_ID, day),
        ).fetchall()
        lines = "\n".join(
            f"- {t} [{k}] {title or 'untitled'} — {summ or 'no summary'}"
            f"{f' (mood: {mood})' if mood else ''}"
            f"{f' | flags: {flags}' if flags else ''}"
            f"{f' | recorded in: {scene}' if scene else ''}"
            f"{f', looked {energy}' if energy else ''}"
            for t, k, title, summ, mood, flags, scene, energy in rows
        )
        prompt = (
            "You compile the end-of-day report for a personal video journal. "
            f"Below are the journal entries logged on {day}. Return JSON with:\n"
            '  "summary": 2-4 sentences narrating the day in neutral log style '
            "(what happened, what was on the journaler's mind). No preamble.\n"
            '  "highlights": up to 4 short strings, the most notable moments/decisions.\n'
            '  "mood": one lowercase word for the day overall.\n\n'
            f"Entries:\n{lines[:8000]}"
        )
        meta = None
        try:
            body = json.dumps({
                "model": OLLAMA_MODEL,
                "messages": [{"role": "user", "content": prompt}],
                "format": "json", "stream": False,
                "options": {"temperature": 0.3},
            }).encode()
            req = urllib.request.Request(
                f"{OLLAMA_URL}/api/chat", data=body,
                headers={"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=180) as resp:
                meta = json.loads(json.loads(resp.read())["message"]["content"])
        except Exception as e:  # noqa: BLE001 — retried on next pass
            print(f"[worker] day summary {day} skipped: {e}", flush=True)
            continue
        highlights = meta.get("highlights")
        conn.execute(
            """INSERT INTO daily_summaries
                 (user_id, day, summary, highlights, mood, entry_count, updated_at)
               VALUES (%s, %s, %s, %s, %s, %s, now())
               ON CONFLICT (user_id, day) DO UPDATE SET
                 summary = EXCLUDED.summary, highlights = EXCLUDED.highlights,
                 mood = EXCLUDED.mood, entry_count = EXCLUDED.entry_count,
                 updated_at = now()""",
            (USER_ID, day, str(meta.get("summary", "")).strip()[:2000] or None,
             json.dumps(highlights if isinstance(highlights, list) else []),
             day_mood([r[4] for r in rows])
             or str(meta.get("mood", "")).strip().lower()[:24] or None, cnt),
        )
        conn.commit()
        print(f"[worker] day report compiled for {day} ({cnt} entries)", flush=True)


FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf"


def _norm_clip(src: Path, start: float, dur: float, out: Path) -> bool:
    try:
        subprocess.run(
            ["ffmpeg", "-nostdin", "-y", "-ss", str(max(0, start)), "-t", str(dur),
             "-i", str(src),
             "-vf", "scale=1280:720:force_original_aspect_ratio=decrease,"
                    "pad=1280:720:(ow-iw)/2:(oh-ih)/2,fps=30,format=yuv420p",
             "-c:v", "libx264", "-preset", "veryfast", "-crf", "26",
             "-c:a", "aac", "-ar", "44100", "-ac", "2", str(out)],
            check=True, capture_output=True, timeout=180,
        )
        return out.exists() and out.stat().st_size > 1000
    except Exception:  # noqa: BLE001
        return False


def _eleven_tts(text: str, out: Path, key: str, voice_id: str,
                settings: dict) -> bool:
    """Voiceover via ElevenLabs. Same contract as _tts: True on a usable file.
    Uses the higher-fidelity multilingual model rather than the realtime one —
    a recap is rendered overnight, so latency is worth nothing here."""
    import urllib.request
    try:
        body = json.dumps({
            "text": text[:2000],
            "model_id": os.environ.get("ELEVENLABS_TTS_MODEL",
                                       "eleven_multilingual_v2"),
            "voice_settings": {
                "stability": float(settings.get("stability") or 0.5),
                "similarity_boost": float(settings.get("similarity") or 0.75),
                "speed": float(settings.get("speed") or 1.0),
            },
        }).encode()
        req = urllib.request.Request(
            f"https://api.elevenlabs.io/v1/text-to-speech/{voice_id}",
            data=body,
            headers={"xi-api-key": key, "Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=120) as resp:
            out.write_bytes(resp.read())
        return out.stat().st_size > 1000
    except Exception as e:  # noqa: BLE001
        print(f"[worker] elevenlabs voiceover failed: {e}", flush=True)
        return False


def _tts(text: str, out: Path, voice: str = "marin",
         eleven: dict | None = None) -> bool:
    """Voiceover for the recap; ships silent-narration if unavailable.
    ElevenLabs wins when a key and voice are configured — that is an explicit
    choice of narrator — otherwise OpenAI TTS, whose voice priority is
    TTS_VOICE env override > the agent's configured voice, so the narrator
    sounds like the Memento you talk to."""
    import urllib.request
    if not text:
        return False
    if eleven and eleven.get("key") and eleven.get("voice_id"):
        if _eleven_tts(text, out, eleven["key"], eleven["voice_id"], eleven):
            return True
        # fall through to OpenAI rather than shipping a silent recap
    key = os.environ.get("OPENAI_API_KEY")
    if not key:
        return False
    try:
        body = json.dumps({
            "model": os.environ.get("TTS_MODEL", "gpt-4o-mini-tts"),
            "voice": os.environ.get("TTS_VOICE") or voice,
            "input": text[:2000],
        }).encode()
        req = urllib.request.Request(
            "https://api.openai.com/v1/audio/speech", data=body,
            headers={"Authorization": f"Bearer {key}",
                     "Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=120) as resp:
            out.write_bytes(resp.read())
        return out.stat().st_size > 1000
    except Exception as e:  # noqa: BLE001
        print(f"[worker] recap voiceover skipped: {e}", flush=True)
        return False


def _narrate(vo_mp3: Path, tmpdir: str) -> Path | None:
    """Offline AvatarForcing: the narrator face speaks the voiceover.
    Slow (~5x realtime on GB10) but the recap compiles overnight. Best-effort —
    any failure falls back to the voiceover-over-clips mix."""
    af_dir = os.environ.get("AVATARFORCING_DIR")
    ref = os.environ.get("NARRATOR_REF")
    if not af_dir or not ref or not Path(ref).exists():
        return None
    vo_wav = Path(tmpdir) / "narrator-vo.wav"
    out = Path(tmpdir) / "narrator.mp4"
    try:
        subprocess.run(
            ["ffmpeg", "-nostdin", "-y", "-i", str(vo_mp3),
             "-t", "29", "-ac", "1", "-ar", "16000", str(vo_wav)],
            check=True, capture_output=True, timeout=60,
        )
        dur = media_duration(vo_wav) or 29
        # the model requires user streams; a silent, motionless "listener"
        # (viewer) makes it a pure narrator
        silent = Path(tmpdir) / "narrator-silent.wav"
        subprocess.run(
            ["ffmpeg", "-nostdin", "-y", "-f", "lavfi",
             "-i", "anullsrc=r=16000:cl=mono", "-t", str(dur), str(silent)],
            check=True, capture_output=True, timeout=60,
        )
        still_dir = Path(tmpdir) / "narrator-user"
        still_dir.mkdir(exist_ok=True)
        src_frames = sorted(Path(af_dir, "data", "user").glob("*.jpg"))
        if not src_frames:
            return None
        n_frames = int(dur * 25) + 30
        for i in range(n_frames):
            (still_dir / f"{i:05d}.jpg").write_bytes(src_frames[0].read_bytes())
        subprocess.run(
            [f"{af_dir}/.venv/bin/python", "inference.py",
             "--avatar_ref_path", ref,
             "--avatar_audio_path", str(vo_wav),
             "--user_audio_path", str(silent),
             "--user_video_path", str(still_dir),
             "--res_video_path", str(out),
             "--nfe", "10"],
            check=True, capture_output=True, timeout=1800, cwd=af_dir,
        )
        return out if out.exists() and out.stat().st_size > 10000 else None
    except Exception as e:  # noqa: BLE001
        print(f"[worker] narrator skipped: {e}", flush=True)
        return None


def generate_weekly_recap(conn, week_start, summary: str, mood: str | None):
    """'Previously on…' — cut the week's flagged moments into a narrated video."""
    mission_week = conn.execute(
        """SELECT ((%s::date - date_trunc('week', journal_started_on)::date) / 7 + 1)
           FROM users WHERE id = %s""",
        (week_start, USER_ID),
    ).fetchone()[0]

    clips = conn.execute(
        """SELECT e.id, e.media_uri, a.t_start, coalesce(a.t_end, a.t_start + 5)
           FROM annotations a
           JOIN entries e ON e.id = a.entry_id
           WHERE e.user_id = %s AND e.deleted_at IS NULL AND e.status = 'indexed'
             AND e.media_mime LIKE 'video%%' AND a.deleted_at IS NULL
             AND a.t_start IS NOT NULL
             AND date_trunc('week', e.recorded_at)::date = %s
           ORDER BY e.recorded_at, a.t_start LIMIT 6""",
        (USER_ID, week_start),
    ).fetchall()
    if len(clips) < 2:
        clips = conn.execute(
            """SELECT e.id, e.media_uri, s.t_start, s.t_start + 6
               FROM entries e
               JOIN segments s ON s.entry_id = e.id AND s.idx = 0
               WHERE e.user_id = %s AND e.deleted_at IS NULL AND e.status='indexed'
                 AND e.media_mime LIKE 'video%%'
                 AND date_trunc('week', e.recorded_at)::date = %s
               ORDER BY e.recorded_at LIMIT 5""",
            (USER_ID, week_start),
        ).fetchall()
    if not clips:
        return

    with tempfile.TemporaryDirectory(prefix="memento-recap-") as td:
        tdp = Path(td)
        # intro card
        intro = tdp / "00-intro.mp4"
        title = f"MISSION WEEK {int(mission_week):02d}"
        sub = f"{week_start} - MEMENTO TERMINAL"
        subprocess.run(
            ["ffmpeg", "-nostdin", "-y",
             "-f", "lavfi", "-i", "color=c=0x07090d:s=1280x720:r=30:d=2.6",
             "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo",
             "-vf",
             f"drawtext=fontfile={FONT}:text='{title}':fontcolor=0xFFB454:"
             "fontsize=64:x=(w-text_w)/2:y=(h-text_h)/2-30,"
             f"drawtext=fontfile={FONT}:text='{sub}':fontcolor=0x647080:"
             "fontsize=24:x=(w-text_w)/2:y=(h)/2+50",
             "-t", "2.6", "-c:v", "libx264", "-preset", "veryfast",
             "-c:a", "aac", "-shortest", str(intro)],
            check=True, capture_output=True, timeout=120,
        )
        parts = [intro]

        media_cache: dict[str, Path] = {}
        for i, (eid, media_uri, t0, t1) in enumerate(clips):
            if media_uri not in media_cache:
                mp = tdp / f"src-{len(media_cache)}"
                S3.fget_object(BUCKET, media_uri, str(mp))
                media_cache[media_uri] = mp
            dur = min(8.0, max(3.0, float(t1) - float(t0) + 1.0))
            out = tdp / f"{i + 1:02d}-clip.mp4"
            if _norm_clip(media_cache[media_uri], float(t0) - 0.5, dur, out):
                parts.append(out)
        if len(parts) < 2:
            return

        concat_list = tdp / "list.txt"
        concat_list.write_text("".join(f"file '{p}'\n" for p in parts))
        base = tdp / "base.mp4"
        subprocess.run(
            ["ffmpeg", "-nostdin", "-y", "-f", "concat", "-safe", "0",
             "-i", str(concat_list), "-c", "copy", str(base)],
            check=True, capture_output=True, timeout=180,
        )

        final = tdp / "recap.mp4"
        vo = tdp / "vo.mp3"
        script = f"Mission week {int(mission_week)}. {summary}"
        if mood:
            script += f" Overall mood: {mood}."
        agent_voice, el_key, el_voice, el_stab, el_sim, el_speed = conn.execute(
            """SELECT coalesce(settings->>'voice', %s),
                      settings->>'eleven_key',
                      settings->>'eleven_voice',
                      settings->>'eleven_stability',
                      settings->>'eleven_similarity',
                      settings->>'eleven_speed'
               FROM users WHERE id = %s""",
            (os.environ.get("REALTIME_VOICE", "marin"), USER_ID),
        ).fetchone()
        eleven = {
            "key": el_key or os.environ.get("ELEVENLABS_API_KEY"),
            "voice_id": el_voice or os.environ.get("ELEVENLABS_VOICE_ID"),
            "stability": el_stab,
            "similarity": el_sim,
            "speed": el_speed,
        }
        if _tts(script, vo, voice=agent_voice, eleven=eleven):
            narrator = _narrate(vo, td)
            if narrator:
                # narrator opens the recap speaking the summary, then the clips
                norm_narr = tdp / "00b-narrator.mp4"
                if _norm_clip(narrator, 0, 30, norm_narr):
                    concat2 = tdp / "list2.txt"
                    concat2.write_text(
                        f"file '{parts[0]}'\nfile '{norm_narr}'\n"
                        + "".join(f"file '{p}'\n" for p in parts[1:])
                    )
                    subprocess.run(
                        ["ffmpeg", "-nostdin", "-y", "-f", "concat", "-safe", "0",
                         "-i", str(concat2), "-c", "copy", str(final)],
                        check=True, capture_output=True, timeout=180,
                    )
                else:
                    narrator = None
            if not narrator:
                subprocess.run(
                    ["ffmpeg", "-nostdin", "-y", "-i", str(base), "-i", str(vo),
                     "-filter_complex",
                     "[0:a]volume=0.3[a0];[a0][1:a]amix=inputs=2:duration=first:"
                     "dropout_transition=3[a]",
                     "-map", "0:v", "-map", "[a]", "-c:v", "copy", "-c:a", "aac",
                     str(final)],
                    check=True, capture_output=True, timeout=180,
                )
        else:
            final = base

        recap_uri = f"{USER_ID}/recaps/week-{week_start}.mp4"
        S3.fput_object(BUCKET, recap_uri, str(final), content_type="video/mp4")
        conn.execute(
            """UPDATE weekly_summaries SET recap_uri = %s
               WHERE user_id = %s AND week_start = %s""",
            (recap_uri, USER_ID, week_start),
        )
        conn.commit()
        print(f"[worker] recap video generated for week of {week_start} "
              f"({len(parts) - 1} clips)", flush=True)


def week_facts(conn, week_start) -> str:
    """The week in numbers, against the week before, for the debrief prompt.

    Without these the model had only titles to go on and wrote the same
    paragraph every week — "a recurring theme of focused work". Numbers and
    named subjects give it something specific to say, and the comparison gives
    it something to notice.
    """
    def nums(start):
        return conn.execute(
            """SELECT count(*), coalesce(round(sum(duration_s) / 60.0), 0)::int,
                      round(avg(valence), 1), round(avg(energy), 1)
                 FROM entries
                WHERE user_id = %s AND deleted_at IS NULL AND status = 'indexed'
                  AND date_trunc('week', recorded_at)::date = %s""",
            (USER_ID, start),
        ).fetchone()

    def subjects(start):
        return [r[0] for r in conn.execute(
            """SELECT c.name FROM concepts c
                 JOIN entry_concepts ec ON ec.concept_id = c.id
                 JOIN entries e ON e.id = ec.entry_id
                WHERE c.user_id = %s AND e.deleted_at IS NULL
                  AND date_trunc('week', e.recorded_at)::date = %s
                GROUP BY c.name ORDER BY count(*) DESC, c.name LIMIT 12""",
            (USER_ID, start),
        ).fetchall()]

    prev = conn.execute("SELECT %s::date - 7", (week_start,)).fetchone()[0]
    n, p = nums(week_start), nums(prev)
    now_s, prev_s = subjects(week_start), subjects(prev)
    first_seen = [r[0] for r in conn.execute(
        """SELECT c.name FROM concepts c
             JOIN entry_concepts ec ON ec.concept_id = c.id
             JOIN entries e ON e.id = ec.entry_id AND e.deleted_at IS NULL
            WHERE c.user_id = %s
            GROUP BY c.name
           HAVING date_trunc('week', min(e.recorded_at))::date = %s
            LIMIT 8""",
        (USER_ID, week_start),
    ).fetchall()]
    pinned, done = conn.execute(
        """SELECT count(*) FILTER (WHERE date_trunc('week', created_at)::date = %s),
                  count(*) FILTER (WHERE status = 'done'
                                     AND date_trunc('week', updated_at)::date = %s)
             FROM pins WHERE user_id = %s AND deleted_at IS NULL""",
        (week_start, week_start, USER_ID),
    ).fetchone()

    def fmt(x):
        return "n/a" if x is None else f"{x:+}" if isinstance(x, int) else str(x)

    return "\n".join([
        f"- entries: {n[0]} (week before: {p[0]}); minutes: {n[1]} (week before: {p[1]})",
        f"- positivity, -2..2, average: {fmt(n[2])} (week before: {fmt(p[2])})",
        f"- energy, 1..5, average: {fmt(n[3])} (week before: {fmt(p[3])})",
        f"- reminders added: {pinned}; reminders completed: {done}",
        f"- subjects this week: {', '.join(now_s) or 'none'}",
        f"- subjects first mentioned this week: {', '.join(first_seen) or 'none'}",
        f"- subjects from the week before not mentioned this week: "
        f"{', '.join(x for x in prev_s if x not in now_s) or 'none'}",
    ])


def compile_weekly_summaries(conn, include_week: str | None = None,
                             recap: bool = True):
    """Mission Week debriefs: for each completed week whose entry set changed,
    synthesize the week from its day reports, entry titles and numbers.
    include_week (YYYY-MM-DD Monday) forces one week regardless of completion —
    test hook. recap=False skips the narrated video, for rewriting old weeks."""
    import urllib.request

    due = conn.execute(
        """SELECT w.week_start, w.cnt FROM (
             SELECT date_trunc('week', recorded_at)::date AS week_start,
                    count(*) AS cnt
             FROM entries
             WHERE user_id = %s AND deleted_at IS NULL AND status = 'indexed'
             GROUP BY 1) w
           LEFT JOIN weekly_summaries s
             ON s.user_id = %s AND s.week_start = w.week_start
           WHERE (w.week_start + 7 <= current_date OR w.week_start = %s)
             AND (s.week_start IS NULL OR s.entry_count <> w.cnt)
           ORDER BY w.week_start""",
        (USER_ID, USER_ID, include_week),
    ).fetchall()

    for week_start, cnt in due:
        days = conn.execute(
            """SELECT day::text, mood, summary FROM daily_summaries
               WHERE user_id = %s AND day >= %s AND day < %s + 7
               ORDER BY day""",
            (USER_ID, week_start, week_start),
        ).fetchall()
        titles = conn.execute(
            """SELECT to_char(recorded_at, 'Dy'), title, mood FROM entries
               WHERE user_id = %s AND deleted_at IS NULL AND status='indexed'
                 AND date_trunc('week', recorded_at)::date = %s
               ORDER BY recorded_at""",
            (USER_ID, week_start),
        ).fetchall()
        day_lines = "\n".join(
            f"- {d} ({m or '-'}): {s}" for d, m, s in days) or "no day reports"
        title_lines = "\n".join(
            f"- {dy}: {t or 'untitled'}{f' [{m}]' if m else ''}"
            for dy, t, m in titles)

        prompt = (
            "You write the weekly debrief in someone's personal video journal. "
            "They will read it themselves, so write TO them, in the second "
            "person (\"you\"). Never call them \"the journaler\" or \"the user\". "
            f"Week starting {week_start} (Monday).\n\n"
            "Be specific: name the actual projects, people and events, and use "
            "the numbers below where they say something. Say what was different "
            "from the week before. Do NOT praise, motivate or moralise, and do "
            "not use stock phrases such as \"recurring theme\", \"focused work\", "
            "\"dedication\", \"commitment to growth\", \"balancing\" or "
            "\"worth maintaining\". If the week was thin, say so in one plain "
            "sentence instead of padding.\n\n"
            "Return JSON:\n"
            '  "summary": 2-4 sentences: what the week was actually about.\n'
            '  "highlights": up to 5 short strings, the specific moments that mattered.\n'
            '  "changes": 1-2 sentences on what changed from the week before '
            "(new subjects, dropped ones, more or less logging, mood shift). "
            "Empty string if nothing notable.\n"
            '  "patterns": 1 sentence on something repeated that they might not '
            "have noticed, with the evidence. Empty string if there is nothing "
            "real to say.\n"
            '  "mood": one lowercase word for the week, consistent with the '
            "positivity and energy numbers.\n\n"
            f"NUMBERS:\n{week_facts(conn, week_start)}\n\n"
            f"DAY REPORTS:\n{day_lines}\n\nENTRIES:\n{title_lines[:4000]}"
        )
        # The model drifts back into the voice it was told to drop often
        # enough that one retry is worth it; the second answer stands.
        meta = None
        for attempt in range(2):
            try:
                body = json.dumps({
                    "model": DEBRIEF_MODEL,
                    "messages": [{"role": "user", "content": prompt}],
                    "format": "json", "stream": False,
                    "options": {"temperature": 0.3 + 0.2 * attempt},
                }).encode()
                req = urllib.request.Request(
                    f"{OLLAMA_URL}/api/chat", data=body,
                    headers={"Content-Type": "application/json"})
                with urllib.request.urlopen(req, timeout=240) as resp:
                    meta = json.loads(json.loads(resp.read())["message"]["content"])
            except Exception as e:  # noqa: BLE001 — retried next pass
                print(f"[worker] weekly debrief {week_start} attempt {attempt + 1} "
                      f"failed: {e}", flush=True)
                continue
            text = " ".join(str(meta.get(k, "")) for k in ("summary", "changes", "patterns"))
            if not DEBRIEF_BANNED.search(text):
                break
        if meta is None:
            continue
        highlights = meta.get("highlights")
        conn.execute(
            """INSERT INTO weekly_summaries
                 (user_id, week_start, summary, highlights, patterns, changes,
                  mood, entry_count, updated_at)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, now())
               ON CONFLICT (user_id, week_start) DO UPDATE SET
                 summary = EXCLUDED.summary, highlights = EXCLUDED.highlights,
                 patterns = EXCLUDED.patterns, changes = EXCLUDED.changes,
                 mood = EXCLUDED.mood,
                 entry_count = EXCLUDED.entry_count, updated_at = now()""",
            (USER_ID, week_start,
             str(meta.get("summary", "")).strip()[:3000] or None,
             json.dumps(highlights if isinstance(highlights, list) else []),
             str(meta.get("patterns", "")).strip()[:1000] or None,
             str(meta.get("changes", "")).strip()[:1000] or None,
             str(meta.get("mood", "")).strip().lower()[:24] or None, cnt),
        )
        conn.commit()
        if not recap:
            continue
        print(f"[worker] weekly debrief compiled for week of {week_start} "
              f"({cnt} entries)", flush=True)
        try:
            generate_weekly_recap(
                conn, week_start,
                str(meta.get("summary", "")).strip(),
                str(meta.get("mood", "")).strip() or None,
            )
        except Exception as e:  # noqa: BLE001 — recap is a bonus, never blocks
            conn.rollback()
            print(f"[worker] recap generation failed for {week_start}: {e}",
                  flush=True)


# Whisper fills silence with broadcast sign-offs ("MBC 뉴스 …") from its
# training data; a quote in a script the journal is never spoken in is one.
_FOREIGN_SCRIPT = re.compile(r"[\u0400-\u04ff\u0600-\u06ff\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]")
FLAG_CAPS = {"action_item": 3, "insight": 1}


def is_real_insight(label: str, quote: str) -> bool:
    """A second opinion on a proposed insight, from the stronger debrief model.

    Asked to find an insight, the metadata model always finds one: a car's
    down payment, a plan to demo, the weather. A narrow yes/no question is
    one it can answer. Any failure keeps nothing, since a missing insight
    costs less than a wrong one.
    """
    import urllib.request

    prompt = (
        "A journaling app wants to save this as an INSIGHT, to show the person "
        "again in a month.\n"
        f"Label: {label}\nTheir words: \"{quote}\"\n\n"
        "It is an insight only if it is a conclusion the person reached about "
        "their own life, work, habits, relationships or feelings (e.g. "
        "\"mornings work better for me\", \"I take on too much when I'm "
        "stressed\"). It is NOT an insight if it is a fact, a price, a plan or "
        "task, a question, a product or feature idea, small talk, or a "
        "description of something else.\n"
        'Return JSON: {"insight": true} or {"insight": false}.'
    )
    body = json.dumps({
        "model": DEBRIEF_MODEL,
        "messages": [{"role": "user", "content": prompt}],
        "format": "json", "stream": False, "think": False,
        "options": {"temperature": 0},
    }).encode()
    try:
        req = urllib.request.Request(
            f"{OLLAMA_URL}/api/chat", data=body,
            headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=LLM_META_TIMEOUT) as resp:
            out = json.loads(json.loads(resp.read())["message"]["content"])
        return out.get("insight") is True
    except Exception as e:  # noqa: BLE001
        print(f"[worker] insight check failed: {e}", flush=True)
        return False


def save_agent_flags(conn, entry_id, flags: list[dict]):
    """Store LLM-proposed action items / insights as agent annotations,
    anchored to the segment containing the supporting quote.

    A flag is kept only when its quote is found, word for word, in something
    the person said. Without that check, live sessions produced "insights"
    out of the assistant's own lines ("It sounds like a really exciting
    project…", the weather report) and quotes the model made up. Insights
    are capped at one per entry: the model offers one whenever asked, and a
    second is almost always filler.
    """
    conn.execute(
        "DELETE FROM annotations WHERE entry_id = %s AND source = 'agent'",
        (entry_id,),
    )
    kept = {k: 0 for k in FLAG_CAPS}
    for f in flags[:6]:
        ftype = str(f.get("type", "")).strip()
        label = str(f.get("label", "")).strip()[:120]
        quote = str(f.get("quote", "")).strip().strip('"\'')[:200]
        if ftype not in FLAG_CAPS or not label or kept[ftype] >= FLAG_CAPS[ftype]:
            continue
        if len(quote.split()) < 3 or _FOREIGN_SCRIPT.search(quote):
            continue
        seg = conn.execute(
            """SELECT id, t_start, t_end FROM segments
               WHERE entry_id = %s AND speaker = 'user'
                 AND position(lower(%s) in lower(text)) > 0
               ORDER BY idx LIMIT 1""",
            (entry_id, quote[:80]),
        ).fetchone()
        if not seg:
            continue
        if ftype == "insight" and not is_real_insight(label, quote):
            continue
        conn.execute(
            """INSERT INTO annotations
               (entry_id, segment_id, t_start, t_end, type, source, label, note)
               VALUES (%s, %s, %s, %s, %s, 'agent', %s, %s)""",
            (entry_id, seg[0], seg[1], seg[2], ftype, label, quote),
        )
        kept[ftype] += 1


def llm_metadata(transcript: str, known: list[str] | None = None) -> dict | None:
    """Ask the local LLM for title/summary/mood. Best-effort: None on any failure."""
    import urllib.request

    if len(transcript.split()) < 5:
        return None
    prompt = (
        "You title entries in a personal video journal. Read the transcript and "
        "return JSON with exactly these keys:\n"
        '  "title": max 9 words. Concrete and specific to THIS entry, in the '
        "journaler's own terms. No quotes, no clickbait, no generic phrases like "
        "'Daily Reflections'.\n"
        '  "summary": one sentence, max 25 words, third person not used — write '
        "as neutral notes (e.g. 'Rough day at work; considering the job offer').\n"
        '  "mood": one lowercase word for the emotional tone (e.g. upbeat, tired, '
        "anxious, focused, mixed).\n"
        '  "concepts": up to 8 objects {"name", "kind"} for the specific people, '
        "places, projects, ideas, themes or emotions that this entry is actually "
        "about — things worth finding this entry by later. kind must be one of: "
        "person, place, project, idea, theme, emotion, other. Use the exact names "
        "the journaler used, except: if one of the KNOWN NAMES below is the same "
        "person, place or thing, use that known name exactly (e.g. a known "
        "'Memento' for 'the Memento app'). Order by importance. Skip generic "
        "filler like 'daily life'.\n"
        '  "flags": up to 4 objects {"type", "label", "quote"}. type is '
        '"action_item" (something the journaler said they will, must, or should '
        'do) or "insight" (a conclusion the journaler reached about their own '
        "life, work or habits, worth reading again in a month). At most ONE "
        "insight, and only if there is a real one: facts, prices, plans, "
        "questions, ideas being brainstormed and small talk are not insights. "
        "label: max 8 words. quote: a short EXACT phrase copied verbatim from the "
        "journaler's own words that supports it. If the transcript has 'You:' "
        "and 'Assistant:' lines, flags come ONLY from 'You:' lines, never from "
        "what the assistant said. Empty array if none — do not invent.\n\n"
        + (f"KNOWN NAMES: {'; '.join(known)}\n\n" if known else "")
        + f"Transcript:\n{transcript[:12000]}"
    )
    body = json.dumps({
        "model": OLLAMA_MODEL,
        "messages": [{"role": "user", "content": prompt}],
        "format": "json",
        "stream": False,
        "options": {"temperature": 0.3},
    }).encode()
    # One timeout here costs the entry its title, summary AND mood at once, and
    # the caller falls back to the first eight words of the transcript — which
    # reads as "the app didn't name my video". The model is usually just busy
    # (avatar renders share the GPU), so retry with a longer ceiling instead of
    # giving up on the first miss.
    attempts = [LLM_META_TIMEOUT, LLM_META_TIMEOUT * 2]
    for i, timeout in enumerate(attempts, 1):
        try:
            req = urllib.request.Request(
                f"{OLLAMA_URL}/api/chat", data=body,
                headers={"Content-Type": "application/json"},
            )
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = json.loads(resp.read())
            meta = json.loads(data["message"]["content"])
            title = str(meta.get("title", "")).strip()[:120]
            concepts = meta.get("concepts")
            flags = meta.get("flags")
            return {
                "title": title or None,
                "summary": str(meta.get("summary", "")).strip()[:300] or None,
                "mood": str(meta.get("mood", "")).strip().lower()[:24] or None,
                "concepts": concepts if isinstance(concepts, list) else [],
                "flags": flags if isinstance(flags, list) else [],
            }
        except Exception as e:  # noqa: BLE001 — metadata is best-effort
            last = i == len(attempts)
            print(
                f"[worker] llm metadata attempt {i}/{len(attempts)} failed "
                f"({timeout}s): {e}" + ("" if last else " — retrying"),
                flush=True,
            )
            if last:
                print(
                    "[worker] llm metadata skipped; entry keeps its fallback "
                    "title and will be picked up by retitle_pending()",
                    flush=True,
                )
                return None
            time.sleep(15)
    return None


def llm_affect(text: str) -> dict | None:
    """How the journaler seemed, from their own words. None on any failure.

    Separate from llm_metadata on purpose: that call reads the whole
    transcript, and in a live session half of it is the assistant, whose
    steady, task-like turns pulled the mood toward "focused" whatever the
    person was actually like. This one is only ever given what they said.
    """
    import urllib.request

    prompt = (
        "Below is what one person said in a personal journal entry. Rate how "
        "THEY seemed — their own state, not the topics they covered. Talking "
        "about work or tasks is not evidence of being focused, and planning is "
        "not evidence of being positive. Go by tone, word choice and what they "
        "say about how they feel. Return JSON with exactly these keys:\n"
        '  "valence": integer -2..2. -2 clearly low or distressed, -1 somewhat '
        "down or strained, 0 even or unclear, 1 somewhat good, 2 clearly good.\n"
        '  "energy": integer 1..5. 1 drained, 2 low, 3 ordinary, 4 lively, '
        "5 very high.\n"
        '  "mood": one lowercase word for their state (e.g. upbeat, tired, '
        "anxious, calm, restless, proud, flat, hopeful). Use \"focused\" only if "
        "they say they are concentrating. If it is unclear, use \"even\".\n\n"
        f"What they said:\n{text[:8000]}"
    )
    body = json.dumps({
        "model": OLLAMA_MODEL,
        "messages": [{"role": "user", "content": prompt}],
        "format": "json",
        "stream": False,
        "options": {"temperature": 0.1},
    }).encode()
    try:
        req = urllib.request.Request(
            f"{OLLAMA_URL}/api/chat", data=body,
            headers={"Content-Type": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=LLM_META_TIMEOUT) as resp:
            meta = json.loads(json.loads(resp.read())["message"]["content"])
        v, e = int(meta.get("valence")), int(meta.get("energy"))
        if not (-2 <= v <= 2 and 1 <= e <= 5):
            return None
        mood = str(meta.get("mood", "")).strip().lower()[:24] or None
        return {"valence": v, "energy": e, "mood": mood}
    except Exception as ex:  # noqa: BLE001 — affect is best-effort
        print(f"[worker] affect scoring failed: {ex}", flush=True)
        return None


def score_affect_pending(conn, limit: int = 3) -> int:
    """Score affect for indexed entries that have none yet.

    Runs in the idle loop rather than in each indexing path, so it covers new
    entries and the backlog alike. Entries with too little of the person's own
    speech are marked scored with no values, so they are not retried forever.
    """
    rows = conn.execute(
        """SELECT e.id,
                  string_agg(s.text, ' ' ORDER BY s.idx)
                    FILTER (WHERE s.speaker = 'user') AS said
             FROM entries e LEFT JOIN segments s ON s.entry_id = e.id
            WHERE e.user_id = %s AND e.deleted_at IS NULL
              AND e.status = 'indexed' AND e.affect_at IS NULL
            GROUP BY e.id
            ORDER BY max(e.recorded_at) DESC
            LIMIT %s""",
        (USER_ID, limit),
    ).fetchall()
    done = 0
    for entry_id, said in rows:
        if not said or len(said.split()) < 12:
            conn.execute("UPDATE entries SET affect_at = now() WHERE id = %s", (entry_id,))
            conn.commit()
            continue
        a = llm_affect(said)
        if not a:
            continue
        conn.execute(
            """UPDATE entries
                  SET valence = %s, energy = %s, mood = COALESCE(%s, mood),
                      affect_at = now()
                WHERE id = %s""",
            (a["valence"], a["energy"], a["mood"], entry_id),
        )
        conn.commit()
        done += 1
    return done


def retitle_pending(conn, limit: int = 20) -> int:
    """Re-run metadata for indexed entries whose LLM pass never landed.

    A NULL summary on an indexed entry is the reliable tell: title, summary and
    mood all come from the same call, so if summary is missing the entry is
    wearing a first-eight-words fallback title. Safe to run repeatedly.
    """
    rows = conn.execute(
        """SELECT e.id,
                  string_agg(s.text, ' ' ORDER BY s.idx) AS transcript
             FROM entries e JOIN segments s ON s.entry_id = e.id
            WHERE e.user_id = %s AND e.deleted_at IS NULL
              AND e.status = 'indexed' AND e.summary IS NULL
            GROUP BY e.id
            LIMIT %s""",
        (USER_ID, limit),
    ).fetchall()

    fixed = 0
    for entry_id, transcript in rows:
        if not transcript or len(transcript.split()) < 5:
            continue
        meta = llm_metadata(transcript)
        if not meta or not (meta.get("title") or meta.get("summary")):
            print(f"[worker] retitle: still failing for {entry_id}", flush=True)
            continue
        conn.execute(
            """UPDATE entries
                  SET title = COALESCE(%s, title),
                      summary = COALESCE(%s, summary),
                      mood = COALESCE(%s, mood)
                WHERE id = %s""",
            (meta.get("title"), meta.get("summary"), meta.get("mood"), entry_id),
        )
        conn.commit()
        fixed += 1
        print(f"[worker] retitled {entry_id}: {meta.get('title')!r}", flush=True)
    return fixed


def process_live_session(conn, entry_id, media_uri):
    """Live sessions arrive with speaker-attributed segments already present
    (from the Realtime API) — never re-transcribe. Embed + metadata, and if a
    session recording was uploaded, add its thumbnail and true duration."""
    seg = conn.execute(
        """SELECT idx, t_start, t_end, text, speaker FROM segments
           WHERE entry_id = %s ORDER BY idx""",
        (entry_id,),
    ).fetchall()
    texts = [s[3] for s in seg]
    embeddings = embed_texts(texts)
    full_text = " ".join(texts)
    fallback_title = " ".join(full_text.split()[:8]) + (
        "…" if len(full_text.split()) > 8 else "")
    # Labelled turns, so the models can tell the person from the assistant.
    labelled = "\n".join(
        f"{'You' if s[4] == 'user' else 'Assistant'}: {s[3]}" for s in seg)
    meta = llm_metadata(labelled, top_concept_names(conn)) or {}
    duration = seg[-1][2] if seg else None

    thumb_uri = None
    if media_uri:
        mime = conn.execute(
            "SELECT media_mime FROM entries WHERE id = %s", (entry_id,)
        ).fetchone()[0] or ""
        with tempfile.TemporaryDirectory(prefix="memento-") as td:
            media = Path(td) / "media"
            S3.fget_object(BUCKET, media_uri, str(media))
            duration = media_duration(media) or duration
            if mime.startswith("video"):
                thumb = make_thumbnail(media, duration, td)
                if thumb:
                    thumb_uri = media_uri.rsplit("/", 1)[0] + "/thumb.jpg"
                    S3.fput_object(BUCKET, thumb_uri, str(thumb),
                                   content_type="image/jpeg")
                analyze_vision(conn, entry_id, media, duration, td)

    with conn.cursor() as cur:
        if embeddings:
            cur.executemany(
                """UPDATE segments SET embedding = %s::vector
                   WHERE entry_id = %s AND idx = %s""",
                [(json.dumps(v), entry_id, s[0])
                 for v, s in zip(embeddings, seg)],
            )
        cur.execute(
            """UPDATE entries
               SET status = 'indexed',
                   duration_s = %s,
                   title = COALESCE(%s, NULLIF(%s, ''), title),
                   summary = COALESCE(%s, summary),
                   mood = COALESCE(%s, mood),
                   thumb_uri = COALESCE(%s, thumb_uri),
                   error = NULL
               WHERE id = %s""",
            (duration, meta.get("title"), fallback_title,
             meta.get("summary"), meta.get("mood"), thumb_uri, entry_id),
        )
    save_concepts(conn, entry_id, meta.get("concepts") or [])
    save_agent_flags(conn, entry_id, meta.get("flags") or [])
    conn.commit()
    reflect_entry(conn, entry_id, labelled)
    score_affect_pending(conn, limit=1)  # this entry: mood from their own words now
    print(f"[worker] indexed live session {entry_id}: {len(seg)} turns, "
          f"media={'yes' if media_uri else 'no'}, "
          f"emb={'yes' if embeddings else 'no'}", flush=True)


def process(conn, model, entry_id, media_uri, kind):
    """`model` is unused: the transcription model is loaded per entry and freed
    as soon as the transcript exists. On unified-memory hardware the GPU shares
    one pool with everything else, so holding whisper resident between entries
    starves Ollama of the headroom it needs to load the embedding model — which
    fails as a bare 500 from /api/embed, nowhere near the real cause."""
    del model
    if kind == "live_session" or media_uri is None:
        process_live_session(conn, entry_id, media_uri)
        return
    with tempfile.TemporaryDirectory(prefix="memento-") as td:
        media = Path(td) / "media"
        wav = Path(td) / "audio.wav"
        S3.fget_object(BUCKET, media_uri, str(media))
        duration = media_duration(media)
        extract_audio(media, wav)

        asr = load_model()
        seg_iter, _info = asr.transcribe(
            str(wav), word_timestamps=True, vad_filter=True
        )

        rows = []
        for i, seg in enumerate(seg_iter):
            words = [
                {"w": w.word, "s": round(w.start, 3), "e": round(w.end, 3)}
                for w in (seg.words or [])
            ]
            rows.append((entry_id, i, seg.start, seg.end, seg.text.strip(),
                         json.dumps(words)))

        # Hand the GPU back before anything touches Ollama. transcribe() is
        # lazy, so this has to come after the loop above has drained it.
        del asr, seg_iter
        gc.collect()

        # Thumbnail (video entries only) — derived data, stored next to the original
        thumb_uri = None
        kind = conn.execute(
            "SELECT kind FROM entries WHERE id = %s", (entry_id,)
        ).fetchone()[0]
        if kind == "video_log":
            thumb = make_thumbnail(media, duration, td)
            if thumb:
                thumb_uri = media_uri.rsplit("/", 1)[0] + "/thumb.jpg"
                S3.fput_object(BUCKET, thumb_uri, str(thumb),
                               content_type="image/jpeg")
            analyze_vision(conn, entry_id, media, duration, td)

        full_text = " ".join(r[4] for r in rows)
        fallback_title = " ".join(full_text.split()[:8]) + (
            "…" if len(full_text.split()) > 8 else "")
        meta = llm_metadata(full_text, top_concept_names(conn)) or {}

        embeddings = embed_texts([r[4] for r in rows])

        with conn.cursor() as cur:
            cur.execute("DELETE FROM segments WHERE entry_id = %s", (entry_id,))
            cur.executemany(
                """INSERT INTO segments (entry_id, idx, t_start, t_end, text, words)
                   VALUES (%s, %s, %s, %s, %s, %s)""",
                rows,
            )
            if embeddings:
                cur.executemany(
                    """UPDATE segments SET embedding = %s::vector
                       WHERE entry_id = %s AND idx = %s""",
                    [(json.dumps(v), entry_id, r[1])
                     for v, r in zip(embeddings, rows)],
                )
            cur.execute(
                """UPDATE entries
                   SET status = 'indexed', duration_s = %s,
                       title = COALESCE(%s, NULLIF(%s, ''), title),
                       summary = COALESCE(%s, summary),
                       mood = COALESCE(%s, mood),
                       thumb_uri = COALESCE(%s, thumb_uri),
                       error = NULL
                   WHERE id = %s""",
                (duration, meta.get("title"), fallback_title,
                 meta.get("summary"), meta.get("mood"), thumb_uri, entry_id),
            )
        save_concepts(conn, entry_id, meta.get("concepts") or [])
        save_agent_flags(conn, entry_id, meta.get("flags") or [])
        conn.commit()
        reflect_entry(conn, entry_id, full_text)
        score_affect_pending(conn, limit=1)  # this entry: mood from their own words now
        print(f"[worker] indexed {entry_id}: {len(rows)} segments, "
              f"{duration and round(duration, 1)}s, "
              f"title={'llm' if meta.get('title') else 'fallback'}, "
              f"thumb={'yes' if thumb_uri else 'no'}, "
              f"emb={'yes' if embeddings else 'no'}, "
              f"concepts={len(meta.get('concepts') or [])}", flush=True)


SUMMARY_CHECK_S = float(os.environ.get("SUMMARY_CHECK_S", "300"))


# ── Agent dispatch ────────────────────────────────────────────────────────
# Questions handed to an external coding agent. These take tens of seconds to
# minutes, so they never run inline with a request — they are queued in
# agent_tasks and drained here.
#
# The registry mirrors web/src/lib/agents.ts. Argv is a list, never a shell
# string, so a spoken question cannot become a command.
AGENT_ARGV = {
    "claude_code": ["claude", "-p", "{prompt}",
                    "--output-format", "stream-json", "--verbose"],
    "codex": ["codex", "exec", "{prompt}", "--json",
              "-s", "read-only", "--skip-git-repo-check"],
    "hermes": ["hermes", "-z", "{prompt}"],
}
AGENT_PARSE = {"claude_code": "claude_json", "codex": "codex_jsonl",
               "hermes": "text"}
# Continuing a provider-side session, for follow-ups. Claude Code and Codex
# report a session id in their structured output and can resume it. Codex's
# `exec resume` has no -s flag, so the read-only sandbox is set through config
# instead — dropping it would let a follow-up write where the first question
# could not. Hermes's one-shot mode prints no session id, so it is absent here
# and always gets the earlier exchange replayed into the prompt instead.
AGENT_RESUME = {
    "claude_code": ["claude", "-p", "{prompt}", "--resume", "{thread}",
                    "--output-format", "stream-json", "--verbose"],
    "codex": ["codex", "exec", "resume", "{thread}", "{prompt}", "--json",
              "-c", 'sandbox_mode="read-only"', "--skip-git-repo-check"],
}
# How much of an earlier exchange to replay when a session can't be resumed.
REPLAY_TURNS = 4
REPLAY_CHARS = 2000
AGENT_TIMEOUT_S = int(os.environ.get("AGENT_TIMEOUT_S", "300"))


def _render_claude(ev: dict) -> tuple[list[str], str | None, float | None, str | None]:
    """A stream-json event -> display lines, and the final answer when it lands."""
    lines: list[str] = []
    t = ev.get("type")
    if t == "assistant":
        for c in ev.get("message", {}).get("content", []):
            if c.get("type") == "text" and c.get("text", "").strip():
                lines.append(c["text"].strip())
            elif c.get("type") == "tool_use":
                arg = ev and c.get("input") or {}
                brief = (arg.get("command") or arg.get("file_path")
                         or arg.get("pattern") or arg.get("prompt") or "")
                lines.append(f"▸ {c.get('name')}({str(brief)[:90]})")
    elif t == "user":
        for c in ev.get("message", {}).get("content", []):
            if c.get("type") == "tool_result":
                body = c.get("content")
                if isinstance(body, list):
                    body = " ".join(b.get("text", "") for b in body if isinstance(b, dict))
                lines.append(f"  ← {str(body or '').strip()[:180]}")
    elif t == "result":
        return lines, str(ev.get("result") or "").strip(), ev.get("total_cost_usd"), \
               ev.get("session_id")
    return lines, None, None, None


def _render_codex(ev: dict) -> tuple[list[str], str | None, float | None, str | None]:
    lines: list[str] = []
    t = ev.get("type")
    if t == "thread.started":
        return [f"▸ thread {ev.get('thread_id','')}"], None, None, ev.get("thread_id")
    item = ev.get("item") or {}
    if t == "item.completed":
        kind = item.get("type")
        if kind == "agent_message":
            text = (item.get("text") or "").strip()
            # the last agent_message is the answer, but show each as it lands
            return [text] if text else [], text or None, None, None
        brief = item.get("command") or item.get("title") or kind or ""
        lines.append(f"▸ {str(brief)[:110]}")
    elif t == "turn.completed":
        u = ev.get("usage") or {}
        lines.append(f"  ← {u.get('input_tokens', 0)} in / {u.get('output_tokens', 0)} out")
    return lines, None, None, None


class _LogBuffer:
    """Batches appends. One UPDATE per line would rewrite the row hundreds of
    times for a single dispatch; half a second of latency is imperceptible in a
    log you are watching scroll."""

    FLUSH_S = 0.5
    FLUSH_LINES = 25

    def __init__(self, conn, task_id):
        self.conn, self.task_id = conn, task_id
        self.buf: list[str] = []
        self.last = time.monotonic()

    def add(self, line: str):
        self.buf.append(line[:2000])
        if (len(self.buf) >= self.FLUSH_LINES
                or time.monotonic() - self.last > self.FLUSH_S):
            self.flush()

    def flush(self):
        if not self.buf:
            return
        chunk = "\n".join(self.buf) + "\n"
        self.buf.clear()
        self.last = time.monotonic()
        try:
            self.conn.execute(
                "UPDATE agent_tasks SET log = left(log || %s, 200000) WHERE id = %s",
                (chunk, self.task_id))
            self.conn.commit()
        except Exception:  # noqa: BLE001 — a dropped log line must not kill the run
            self.conn.rollback()


def _stream_agent(argv, cwd, mode, buf, timeout_s):
    """Run the agent, streaming its output into `buf` as it works.

    Popen rather than run(): capture_output blocks until exit and discards the
    progression, which is the whole point of a live view. A watchdog kills the
    process on timeout, since a hung agent produces no lines to time out on.
    """
    import threading  # noqa: PLC0415

    proc = subprocess.Popen(
        argv, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        stdin=subprocess.DEVNULL, text=True, bufsize=1, cwd=cwd)
    killed = threading.Event()

    def _kill():
        killed.set()
        proc.kill()

    watchdog = threading.Timer(timeout_s, _kill)
    watchdog.start()

    answer, cost, thread = "", None, None
    try:
        for raw in proc.stdout:  # type: ignore[union-attr]
            line = raw.rstrip("\n")
            if not line.strip():
                continue
            if mode == "text" or not line.lstrip().startswith("{"):
                buf.add(line)
                if mode == "text":
                    answer = (answer + "\n" + line).strip()
                continue
            try:
                ev = json.loads(line)
            except json.JSONDecodeError:
                buf.add(line)
                continue
            render = _render_claude if mode == "claude_json" else _render_codex
            lines, ans, c, th = render(ev)
            for l in lines:
                buf.add(l)
            if ans:
                answer = ans
            if c is not None:
                cost = c
            if th:
                thread = th
    finally:
        watchdog.cancel()
        proc.wait()
        buf.flush()

    if killed.is_set():
        raise subprocess.TimeoutExpired(argv, timeout_s)
    if proc.returncode != 0:
        raise RuntimeError(f"exit {proc.returncode} — see the log for detail")
    return answer.strip(), cost, thread


def claim_agent_task(conn):
    row = conn.execute(
        """
        UPDATE agent_tasks SET status = 'running', started_at = now()
        WHERE id = (
          SELECT id FROM agent_tasks WHERE status = 'queued'
          ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1
        )
        RETURNING id, agent, prompt, parent_id
        """
    ).fetchone()
    conn.commit()
    return row


def _earlier_exchange(conn, parent_id):
    """The conversation a follow-up continues, oldest first: (prompt, result,
    thread_id) per answered turn."""
    return conn.execute(
        """
        WITH RECURSIVE chain AS (
          SELECT id, parent_id, prompt, result, thread_id, 0 AS depth
            FROM agent_tasks WHERE id = %s
          UNION ALL
          SELECT t.id, t.parent_id, t.prompt, t.result, t.thread_id, c.depth + 1
            FROM agent_tasks t JOIN chain c ON t.id = c.parent_id
           WHERE c.depth < 30
        )
        SELECT prompt, result, thread_id FROM chain ORDER BY depth DESC
        """,
        (parent_id,),
    ).fetchall()


def _replayed(prompt, history):
    """A follow-up as a self-contained prompt, for an agent with no session to
    resume. Only the last few turns, trimmed: enough for "and the one before
    that?" to mean something, not a transcript."""
    parts = ["This continues an earlier exchange with you.", ""]
    for q, a, _ in history[-REPLAY_TURNS:]:
        parts += [f"Question: {q}", f"Your answer: {(a or '')[:REPLAY_CHARS]}", ""]
    parts.append(f"Follow-up question: {prompt}")
    return "\n".join(parts)


def run_agent_task(conn, task_id, agent, prompt, parent_id=None):
    argv_tpl = AGENT_ARGV.get(agent)
    if not argv_tpl:
        raise RuntimeError(f"unknown agent {agent!r}")
    history = _earlier_exchange(conn, parent_id) if parent_id else []
    resume_id = history[-1][2] if history else None

    def build(tpl, text):
        return [text if a == "{prompt}" else resume_id if a == "{thread}" else a
                for a in tpl]

    if history and resume_id and agent in AGENT_RESUME:
        argv = build(AGENT_RESUME[agent], prompt)
    elif history:
        argv = build(argv_tpl, _replayed(prompt, history))
    else:
        argv = build(argv_tpl, prompt)
    cwd = str(Path(__file__).resolve().parent.parent)
    buf = _LogBuffer(conn, task_id)
    buf.add(f"$ {' '.join(argv[:3] if 'resume' in argv[:3] else argv[:2])} …"
            + (" (follow-up)" if history else ""))
    t0 = time.monotonic()
    mode = AGENT_PARSE.get(agent, "text")
    try:
        answer, cost, thread = _stream_agent(argv, cwd, mode, buf, AGENT_TIMEOUT_S)
    except RuntimeError:
        # A provider session can expire or be pruned. Rather than fail the
        # follow-up, ask again with the earlier exchange spelled out.
        if not (history and resume_id and agent in AGENT_RESUME):
            raise
        buf.add("▸ session could not be resumed — replaying the earlier exchange")
        argv = build(argv_tpl, _replayed(prompt, history))
        answer, cost, thread = _stream_agent(argv, cwd, mode, buf, AGENT_TIMEOUT_S)
    ms = int((time.monotonic() - t0) * 1000)
    if not answer:
        raise RuntimeError("agent returned nothing")
    conn.execute(
        """UPDATE agent_tasks
              SET status='done', result=%s, cost_usd=%s, thread_id=%s,
                  duration_ms=%s, finished_at=now()
            WHERE id=%s""",
        (answer[:20000], cost, thread, ms, task_id),
    )
    conn.commit()
    print(f"[worker] agent {agent} done in {ms}ms ({len(answer)} chars)", flush=True)


# ── Coach ────────────────────────────────────────────────────────────────
#
# Once a week (or when asked from the Coach page) a short note: one
# observation backed by quoted moments, one experiment for the week ahead,
# and a check-in on the last one. Everything countable is counted here; the
# model only words it and chooses which offered moments back it up, and any
# moment it cites that was not offered is dropped. Patterns are only claimed
# from enough entries to mean something.

COACH_MIN_N = 3          # entries on each side before a mood/energy shift is mentioned
COACH_MIN_SHIFT = 0.5    # on the -2..2 / 1..5 scales
COACH_POOL = 45          # quoted moments offered to the model
_LOW_MOODS = {"anxious", "low", "sad", "down", "distressed", "strained", "overwhelmed", "hopeless"}
_COACH_BANNED = re.compile(
    r"\b(the journaler|the user|journey|it'?s important to|remember to|self-care routine|"
    r"great job|keep up the good work|you'?ve got this|most useful thing|stuck loop|"
    r"aims_last|their_latest|stale_reminders|stuck_loops)\b", re.I)


def _stuck_loops(conn) -> list[dict]:
    """Reminders that keep being pinned again: the same thing in different
    words three or more times. "Done" marks are counted but not trusted,
    since a reminder marked done and pinned again was not done."""
    pins = conn.execute(
        """SELECT text, status, created_at, (current_date - created_at::date), updated_at
             FROM pins WHERE user_id = %s AND deleted_at IS NULL ORDER BY created_at""",
        (USER_ID,),
    ).fetchall()
    groups: list[dict] = []
    for text, status, day, age, upd in pins:
        s = _pin_stems(text)
        g = next((g for g in groups if len(s & g["s"]) >= 2 and
                  len(s & g["s"]) / max(1, min(len(s), len(g["s"]))) >= 0.5), None)
        if g is None:
            g = {"s": set(s), "items": []}
            groups.append(g)
        g["items"].append((text, status, day, age, upd))
    out = []
    for g in groups:
        if len(g["items"]) < 3:
            continue
        items = g["items"]
        # Pinned again after an earlier one was marked done: the done mark
        # was not the thing getting done.
        repinned = sum(1 for i, a in enumerate(items) if a[1] == "done"
                       and any(b[2] > a[4] for b in items[i + 1:]))
        still_open = sum(1 for i in items if i[1] == "active")
        if not still_open and not repinned:
            continue  # done, and it stayed done
        out.append({
            "about": min((t for t, *_ in items), key=len)[:90],
            "times_pinned": len(items),
            "marked_done": sum(1 for i in items if i[1] == "done"),
            "still_open": still_open,
            "pinned_again_after_done": repinned,
            "first_pinned_days_ago": items[0][3],
            "last_pinned_days_ago": items[-1][3],
            "stems": sorted(g["s"]),
        })
    return sorted(out, key=lambda x: -x["times_pinned"])[:5]


# Irregular forms a stem prefix will not catch ("sold" for "sell").
_FORMS = {"sell": ["sell", "sold"], "buy": ["buy", "bought"], "teach": ["teach", "taught"],
          "think": ["think", "thought"], "run": ["run", "ran"], "write": ["writ", "wrote"],
          "meet": ["meet", "met"], "spend": ["spend", "spent"], "leav": ["leav", "left"]}

# Generic task verbs: useless for finding what a reminder is about.
_TASK_VERBS = {"pick", "review", "continue", "finish", "start", "complete", "update",
               "discuss", "check", "make", "read", "create", "find", "finalize", "add",
               "work", "plan", "reflect", "follow", "book", "call", "send", "write", "test"}


def loop_status(about: str, said: str) -> dict | None:
    """Whether their latest words already close a stuck loop, asked as one
    narrow question: the note-writing model reads past this when it is one
    rule among many (it prescribed "pick the SANS course" to someone who had
    said "I already picked out a SANS training")."""
    import urllib.request

    prompt = (
        f"A reminder says: \"{about}\"\n"
        f"The person's most recent words about it: \"{said}\"\n\n"
        "Do their words show that what the reminder asks for is ALREADY done? "
        "And did they say what comes next? Return JSON: "
        '{"already_done": true|false, "next_step": "<the next step in their words, or null>"}'
    )
    try:
        req = urllib.request.Request(
            f"{OLLAMA_URL}/api/chat",
            data=json.dumps({"model": DEBRIEF_MODEL,
                             "messages": [{"role": "user", "content": prompt}],
                             "format": "json", "stream": False, "think": False,
                             "options": {"temperature": 0}}).encode(),
            headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=LLM_META_TIMEOUT) as resp:
            out = json.loads(json.loads(resp.read())["message"]["content"])
        nxt = out.get("next_step")
        return {"already_done": out.get("already_done") is True,
                "next_step": str(nxt).strip()[:160] if nxt and str(nxt).lower() != "null" else None}
    except Exception as e:  # noqa: BLE001
        print(f"[worker] loop check failed: {e}", flush=True)
        return None


def coach_facts(conn, week_start) -> dict | None:
    """Everything the note may say, counted. None when there is nothing to
    coach on (no aims, or no entries this week and no experiment to check)."""
    import datetime as dt

    week_start = dt.date.fromisoformat(str(week_start))
    week_end = week_start + dt.timedelta(days=7)
    aims = [r[0] for r in conn.execute(
        "SELECT text FROM coach_aims WHERE user_id = %s AND archived_at IS NULL ORDER BY created_at",
        (USER_ID,)).fetchall()]
    if not aims:
        return None
    prev = conn.execute(
        """SELECT week_start::text, experiment, coalesce(user_outcome, '') FROM coach_notes
            WHERE user_id = %s AND status = 'ready' AND week_start < %s AND experiment IS NOT NULL
            ORDER BY week_start DESC LIMIT 1""",
        (USER_ID, week_start)).fetchone()

    def affect(a, b):
        r = conn.execute(
            """SELECT count(*) FILTER (WHERE valence IS NOT NULL), avg(valence)::float, avg(energy)::float,
                      count(*), coalesce(round(sum(duration_s) / 60.0), 0)::int,
                      array_remove(array_agg(mood), NULL)
                 FROM entries WHERE user_id = %s AND deleted_at IS NULL AND status = 'indexed'
                  AND recorded_at >= %s AND recorded_at < %s""",
            (USER_ID, a, b)).fetchone()
        return {"scored": r[0], "valence": r[1], "energy": r[2], "entries": r[3], "minutes": r[4],
                "moods": r[5] or []}  # array_agg over no rows is NULL

    this = affect(week_start, week_end)
    if this["entries"] == 0 and not prev:
        return None
    before = affect(week_start - dt.timedelta(days=28), week_start)

    shift = []
    if this["scored"] >= COACH_MIN_N and before["scored"] >= COACH_MIN_N:
        for key, label in (("valence", "positivity"), ("energy", "energy")):
            d = (this[key] or 0) - (before[key] or 0)
            if abs(d) >= COACH_MIN_SHIFT:
                shift.append(f"{label} {'up' if d > 0 else 'down'} {abs(d):.1f} on the previous 4 weeks "
                             f"({this['scored']} vs {before['scored']} entries)")
    low = ((this["scored"] >= 2 and (this["valence"] or 0) <= -1)
           or sum(1 for m in this["moods"] if m in _LOW_MOODS) >= 2)

    loops = _stuck_loops(conn)
    quiet = [{"topic": n, "entries": c, "days_since": d} for n, c, d in conn.execute(
        """SELECT c.name, count(*)::int, (current_date - max(e.recorded_at)::date)::int
             FROM concepts c JOIN entry_concepts ec ON ec.concept_id = c.id
             JOIN entries e ON e.id = ec.entry_id AND e.deleted_at IS NULL
            WHERE c.user_id = %s AND c.kind IN ('project', 'person', 'idea', 'other')
            GROUP BY c.id HAVING count(*) >= 2 AND max(e.recorded_at) < now() - interval '21 days'
            ORDER BY count(*) DESC LIMIT 5""", (USER_ID,)).fetchall()]

    # Quotable moments: what they said this week, plus the latest thing they
    # said about each stuck loop, whenever that was.
    pool = conn.execute(
        """SELECT s.id, s.entry_id, s.t_start, s.text, e.recorded_at::date::text
             FROM segments s JOIN entries e ON e.id = s.entry_id
            WHERE e.user_id = %s AND e.deleted_at IS NULL AND s.speaker = 'user'
              AND e.recorded_at >= %s AND e.recorded_at < %s
              AND length(s.text) > 25
            ORDER BY e.recorded_at, s.idx LIMIT %s""",
        (USER_ID, week_start, week_end, COACH_POOL)).fetchall()
    seen = {r[0] for r in pool}
    for lp in loops:
        # The two longest words of the loop's own short name: "SANS",
        # "training" for "Pick out SANS training". The group's stems mix every
        # rewording, so no single sentence contains a handful of them.
        words = sorted((w for w in _pin_stems(lp["about"]) if len(w) > 3 and w not in _TASK_VERBS),
                       key=lambda w: (-len(w), w))[:2]
        if not words:
            continue
        r = conn.execute(
            """SELECT s.id, s.entry_id, s.t_start, s.text, e.recorded_at::date::text
                 FROM segments s JOIN entries e ON e.id = s.entry_id
                WHERE e.user_id = %s AND e.deleted_at IS NULL AND s.speaker = 'user'
                  AND """ + " AND ".join(["s.text ~* %s"] * len(words)) + """
                ORDER BY e.recorded_at DESC, s.idx DESC LIMIT 1""",
            (USER_ID, *[rf"\m{re.escape(w)}" for w in words])).fetchone()
        if r:
            if r[0] not in seen:
                pool.append(r)
                seen.add(r[0])
            lp["last_said_on"] = r[4]
            lp["_seg"] = r[0]
            st = loop_status(lp["about"], r[3][:400])
            if st and st["already_done"]:
                lp["closed_by_their_words"] = True

    # Each aim: when they last talked about it, and their words then. An aim
    # that has gone unmentioned is often the most useful thing to coach on.
    attention = []
    for aim in aims:
        words = sorted({w for w in _pin_stems(aim) if len(w) > 3 and w not in _TASK_VERBS})
        if not words:
            continue
        need = min(2, len(words))
        hits = " + ".join(["(s.text ~* %s)::int"] * len(words))
        pats = [rf"\m({'|'.join(re.escape(f) for f in _FORMS.get(w, [w]))})" for w in words]
        r = conn.execute(
            f"""SELECT s.id, s.entry_id, s.t_start, s.text, e.recorded_at::date::text
                  FROM segments s JOIN entries e ON e.id = s.entry_id
                 WHERE e.user_id = %s AND e.deleted_at IS NULL AND s.speaker = 'user'
                   AND ({hits}) >= %s
                 ORDER BY e.recorded_at DESC, s.idx DESC LIMIT 1""",
            (USER_ID, *pats, need)).fetchone()
        if r:
            if r[0] not in seen:
                pool.append(r)
                seen.add(r[0])
            attention.append({"aim": aim, "_seg": r[0],
                              "last_talked_about_days_ago": (dt.date.today() - dt.date.fromisoformat(r[4])).days})
        else:
            attention.append({"aim": aim, "last_talked_about_days_ago": None,
                              "note": "never talked about in a way we could find"})

    ids = {r[0]: f"E{i + 1}" for i, r in enumerate(pool)}
    for item in attention:
        if "_seg" in item:
            item["their_latest_words_are"] = ids[item.pop("_seg")]
    stale = []
    for lp in loops:
        if "_seg" in lp:
            lp["their_latest_words_are"] = ids[lp.pop("_seg")]
            lp["last_said_days_ago"] = (dt.date.today() - dt.date.fromisoformat(lp["last_said_on"])).days
    # A loop their own words already closed is not a loop: its open reminders
    # are leftovers to clear. Shown to the model as such, never as a loop, so
    # it cannot prescribe a step they have already taken.
    for lp in [lp for lp in loops if lp.get("closed_by_their_words")]:
        loops.remove(lp)
        stale.append({"reminder": lp["about"], "open_copies": lp["still_open"],
                      "they_said_it_was_done_on": lp["last_said_on"],
                      "their_words": lp.get("their_latest_words_are")})

    return {
        "today": dt.date.today().strftime("%A %Y-%m-%d"),
        "week_start": str(week_start),
        "aims": aims,
        "week": {"entries": this["entries"], "minutes": this["minutes"],
                 "moods": this["moods"], "shift": shift or ["not enough entries to compare mood or energy"]},
        "low_week": low,
        "aims_last_talked_about": attention,
        "stuck_loops": [{k: v for k, v in lp.items() if k not in ("stems", "closed_by_their_words")}
                        for lp in loops],
        "stale_reminders_to_clear": stale,
        "gone_quiet": quiet,
        "previous_experiment": ({"week_of": prev[0], "experiment": prev[1],
                                 "their_own_verdict": prev[2] or None} if prev else None),
        "moments": [{"id": f"E{i + 1}", "segment_id": str(r[0]), "entry_id": str(r[1]),
                     "t": r[2], "day": r[4], "said": r[3][:280]} for i, r in enumerate(pool)],
    }


def _unref(t: str) -> str:
    """Drop moment ids the model wrote into the prose ("(E5)", "[E1, E3]");
    the cited moments are shown as quotes beside the note instead."""
    t = re.sub(r"\s*[\[(]\s*E\d+(?:\s*,\s*E\d+)*\s*[\])]", "", t)
    t = re.sub(r"\s*\b(?:since|in|at|from|see)?\s*E\d+\b", "", t)
    return re.sub(r"\s{2,}", " ", t).strip()


def llm_coach(facts: dict, tone: str) -> dict | None:
    import urllib.request

    gentle = tone == "gentle" or facts["low_week"]
    voice = (
        "TONE: warm and encouraging, still specific. Name the pattern kindly and "
        "invite a first step rather than demanding one."
        if gentle else
        "TONE: direct. Talk like a coach who respects them: name the pattern plainly "
        "with its count, no cushioning, no praise padding, no hedging. The shape (not "
        "the content) to aim for: \"You've said you'd start running four times in three "
        "weeks and haven't once. Run twice before Sunday, or take it off the list.\""
    )
    care = (
        "\nThis looks like a heavy week (low mood in their own words). Do NOT push "
        "productivity. Make the experiment something restorative and small. In the "
        "observation, say plainly that talking to someone they trust can help; if "
        "anything they said suggests they might be in danger, mention 988 (call or "
        "text, US)." if facts["low_week"] else ""
    )
    moments = "\n".join(f"{m['id']} ({m['day']}): {m['said']}" for m in facts["moments"]) or "none"
    body_facts = {k: v for k, v in facts.items() if k != "moments"}
    prompt = (
        "You are a personal coach reading someone's video journal. Write to them as "
        "\"you\". Their AIMS are what they want to get better at; coach only toward "
        "those, never toward goals of your own, and never moralize about their aims.\n"
        f"{voice}{care}\n\n"
        "RULES:\n"
        "- Use ONLY the facts and moments below. Every number you state must appear in "
        "the facts. If something is 'not enough to compare', do not claim a trend.\n"
        "- A reminder 'pinned_again_after_done' was NOT really done.\n"
        "- 'last_pinned_days_ago' is when it was last pinned; 'last_said_days_ago' is when "
        "they last talked about it. Do not mix them up.\n"
        "- 'stale_reminders_to_clear' are things they already said are done; the open "
        "reminders are leftovers. Never tell them to do those again; at most, tell them "
        "to clear the leftovers.\n"
        "- 'aims_last_talked_about': an aim not talked about for weeks is usually the "
        "most useful thing to raise. The experiment should move an aim forward from where "
        "their latest words say they are.\n"
        "- Cite the 'their_latest_words_are' moment for whatever you raise.\n"
        "- Every number must come from the SAME item you are describing; never combine "
        "counts from different loops or aims.\n"
        "- Prefer the loop or gap most tied to one of their AIMS; ignore loops unrelated "
        "to any aim.\n"
        "- Use weekday names for deadlines (\"by Friday\"), never a calendar date. Today is "
        f"{facts['today']}.\n"
        "- Not therapy: no diagnosing, no labels for them.\n"
        "- Never write 'the journaler', 'journey', 'remember to', 'great job'.\n\n"
        "Return JSON with exactly these keys:\n"
        '  "observation": 2-3 sentences: the single most useful pattern for their aims '
        "this week (a stuck loop, an aim that got no attention, a real shift), with its "
        "numbers. No [E1] markers in the text.\n"
        '  "evidence": 1-3 moment ids (e.g. ["E4"]) whose words back the observation.\n'
        '  "experiment": ONE small, concrete thing to try in the next 7 days: a single '
        "sitting or a single step (one lab, one hour, one conversation), never the whole "
        "aim, with a clear finish line and a weekday. One sentence.\n"
        '  "checkin": if there is a previous_experiment, 1-2 sentences on how it went '
        "judging only from what they said this week (say so if they never mentioned "
        "it); else null.\n"
        '  "prev_outcome": one of "done", "partly", "not", "unclear"; null if no '
        "previous_experiment.\n\n"
        f"FACTS:\n{json.dumps(body_facts, indent=1, default=str)}\n\nMOMENTS:\n{moments}"
    )
    ids = {m["id"] for m in facts["moments"]}
    for attempt, temp in enumerate((0.3, 0.5)):
        try:
            req = urllib.request.Request(
                f"{OLLAMA_URL}/api/chat",
                data=json.dumps({
                    "model": DEBRIEF_MODEL,
                    "messages": [{"role": "user", "content": prompt}],
                    # Thinking on: whether their own words already closed a
                    # loop is a reasoning step the model skips without it.
                    # It is one note a week, so the extra minute is fine.
                    "format": "json", "stream": False, "think": True,
                    "options": {"temperature": temp, "num_ctx": 16384},
                }).encode(),
                headers={"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=LLM_META_TIMEOUT * 2) as resp:
                out = json.loads(json.loads(resp.read())["message"]["content"])
        except Exception as e:  # noqa: BLE001
            print(f"[worker] coach attempt {attempt + 1} failed: {e}", flush=True)
            continue
        obs = str(out.get("observation") or "").strip()
        exp = str(out.get("experiment") or "").strip()
        ev = [str(x).strip() for x in (out.get("evidence") or []) if str(x).strip() in ids]
        text = f"{obs} {exp} {out.get('checkin') or ''}"
        refs = attempt == 0 and re.search(r"\bE\d+\b", _unref(text))  # bare ids: retry once, then strip
        if not obs or not exp or (ids and not ev) or _COACH_BANNED.search(text) or refs:
            print(f"[worker] coach attempt {attempt + 1} rejected "
                  f"(evidence={ev}, banned={bool(_COACH_BANNED.search(text))})", flush=True)
            continue
        po = out.get("prev_outcome")
        return {
            "observation": _unref(obs)[:900],
            "experiment": _unref(exp)[:300],
            "checkin": (_unref(str(out.get("checkin")))[:600] or None)
                       if facts["previous_experiment"] and out.get("checkin") else None,
            "model_outcome": po if po in ("done", "partly", "not", "unclear")
                             and facts["previous_experiment"] else None,
            "evidence": [next(m for m in facts["moments"] if m["id"] == i) for i in ev[:3]],
            "tone": "gentle" if gentle else "direct",
        }
    return None


def write_coach_note(conn, week_start) -> bool:
    tone = conn.execute(
        "SELECT coalesce(settings->>'coach_tone', 'direct') FROM users WHERE id = %s",
        (USER_ID,)).fetchone()[0]
    facts = coach_facts(conn, week_start)
    if facts is None:
        conn.execute(
            """UPDATE coach_notes SET status = 'failed', observation = %s, updated_at = now()
                WHERE user_id = %s AND week_start = %s AND status = 'requested'""",
            ("Nothing to coach on yet: add an aim, or log an entry this week.", USER_ID, week_start))
        conn.commit()
        return False
    note = llm_coach(facts, tone)
    if note is None:
        conn.execute(
            """INSERT INTO coach_notes (user_id, week_start, status, facts)
               VALUES (%s, %s, 'failed', %s)
               ON CONFLICT (user_id, week_start) DO UPDATE
                 SET status = 'failed', facts = EXCLUDED.facts, updated_at = now()""",
            (USER_ID, week_start, json.dumps(facts, default=str)))
        conn.commit()
        return False
    evidence = [{"segment_id": m["segment_id"], "entry_id": m["entry_id"], "t": m["t"],
                 "quote": m["said"], "day": m["day"]} for m in note["evidence"]]
    conn.execute(
        """INSERT INTO coach_notes (user_id, week_start, status, tone, observation, evidence,
                                    experiment, checkin, model_outcome, facts)
           VALUES (%s, %s, 'ready', %s, %s, %s, %s, %s, %s, %s)
           ON CONFLICT (user_id, week_start) DO UPDATE SET
             status = 'ready', tone = EXCLUDED.tone, observation = EXCLUDED.observation,
             evidence = EXCLUDED.evidence, experiment = EXCLUDED.experiment,
             checkin = EXCLUDED.checkin, model_outcome = EXCLUDED.model_outcome,
             facts = EXCLUDED.facts, updated_at = now()""",
        (USER_ID, week_start, note["tone"], note["observation"], json.dumps(evidence),
         note["experiment"], note["checkin"], note["model_outcome"],
         json.dumps(facts, default=str)))
    conn.commit()
    print(f"[worker] coach note for week of {week_start}: {note['experiment'][:70]}", flush=True)
    return True


def coach_requested(conn) -> bool:
    """Notes asked for from the Coach page. Cheap to check on every loop."""
    row = conn.execute(
        """SELECT week_start FROM coach_notes WHERE user_id = %s AND status = 'requested'
            ORDER BY updated_at LIMIT 1""", (USER_ID,)).fetchone()
    if not row:
        return False
    try:
        write_coach_note(conn, row[0])
    except Exception as e:  # noqa: BLE001 — never leave it 'requested', or it is retried every loop
        conn.rollback()
        conn.execute(
            """UPDATE coach_notes SET status = 'failed', updated_at = now(),
                      observation = 'The coach hit an error writing this note. Try again shortly.'
                WHERE user_id = %s AND week_start = %s AND status = 'requested'""",
            (USER_ID, row[0]))
        conn.commit()
        print(f"[worker] coach note failed: {e}", flush=True)
    return True


def coach_weekly(conn) -> None:
    """The note for the week just finished, once, when there is one to write."""
    last = conn.execute("SELECT (date_trunc('week', current_date) - interval '7 days')::date").fetchone()[0]
    done = conn.execute(
        "SELECT 1 FROM coach_notes WHERE user_id = %s AND week_start = %s", (USER_ID, last)).fetchone()
    if not done:
        if not write_coach_note(conn, last):
            # Nothing to say or the model failed: record it so it is not retried every pass.
            conn.execute(
                """INSERT INTO coach_notes (user_id, week_start, status) VALUES (%s, %s, 'failed')
                   ON CONFLICT (user_id, week_start) DO NOTHING""", (USER_ID, last))
            conn.commit()


def drain_agent_tasks(conn):
    """One dispatch per pass, so a long agent run never blocks indexing."""
    row = claim_agent_task(conn)
    if row is None:
        return False
    task_id, agent, prompt, parent_id = row
    try:
        run_agent_task(conn, task_id, agent, prompt, parent_id)
    except subprocess.TimeoutExpired:
        conn.rollback()
        conn.execute(
            "UPDATE agent_tasks SET status='error', error=%s, finished_at=now() "
            "WHERE id=%s",
            (f"timed out after {AGENT_TIMEOUT_S}s", task_id))
        conn.commit()
        print(f"[worker] agent {agent} timed out", file=sys.stderr, flush=True)
    except Exception as e:  # noqa: BLE001 — record and move on
        conn.rollback()
        conn.execute(
            "UPDATE agent_tasks SET status='error', error=%s, finished_at=now() "
            "WHERE id=%s",
            (str(e)[:2000], task_id))
        conn.commit()
        print(f"[worker] agent {agent} failed: {e}", file=sys.stderr, flush=True)
    return True


# ── Wake-word ASR listener ────────────────────────────────────────────────
# Always-on listening transcribes a short clip on every burst of speech, so
# this has to be cheap and warm. A separate tiny model stays resident rather
# than sharing the `small` one the indexing pass uses — a wake check must never
# queue behind a ten-minute entry being transcribed.
WAKE_MODEL_NAME = os.environ.get("WAKE_WHISPER_MODEL", "tiny")
WAKE_PORT = int(os.environ.get("WAKE_ASR_PORT", "8746"))
_wake_model = None
_wake_lock = None


def _wake_transcribe(audio: bytes, hotwords: str | None = None) -> str:
    """Transcribe a short clip. Serialized: concurrent GPU decodes on the same
    model are not safe, and the clips are short enough that a queue is fine.

    `hotwords` is the configured wake phrase. It nudges the decoder toward
    spelling the assistant's name the way the matcher expects; a custom name
    the model has no prior for otherwise comes back as the nearest ordinary
    word and never matches."""
    global _wake_model
    from faster_whisper import WhisperModel  # noqa: PLC0415

    with _wake_lock:
        if _wake_model is None:
            # GPU first. Note that the stock aarch64 CTranslate2 wheel is built
            # without CUDA, so on this box the cuda rungs fail and it lands on
            # cpu — measured at ~400ms for a 3s clip with `base`, which is well
            # inside what a wake gate needs. The ladder stays so that installing
            # a CUDA-enabled build is all it takes to move onto the GPU.
            import ctranslate2  # noqa: PLC0415

            ladder = [("cpu", "int8")]
            if ctranslate2.get_cuda_device_count() > 0:
                ladder = [("cuda", "float16"), ("cuda", "int8_float16")] + ladder
            for device, compute in ladder:
                try:
                    _wake_model = WhisperModel(
                        WAKE_MODEL_NAME, device=device, compute_type=compute)
                    print(f"[worker] wake asr model={WAKE_MODEL_NAME} "
                          f"device={device} compute={compute}", flush=True)
                    break
                except Exception:  # noqa: BLE001 — try the next backend
                    continue
            if _wake_model is None:
                raise RuntimeError("no usable wake asr backend")
        with tempfile.NamedTemporaryFile(suffix=".webm", delete=True) as f:
            f.write(audio)
            f.flush()
            segs, _ = _wake_model.transcribe(
                f.name, language="en", beam_size=1, vad_filter=True,
                hotwords=hotwords or None)
            return " ".join(s.text for s in segs).strip()


def serve_wake_asr():
    """Loopback-only ASR for the always-on listener. Bound to 127.0.0.1 and
    unauthenticated by design — the web app proxies to it and owns the session
    check, so this never faces the network."""
    import threading  # noqa: PLC0415
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer  # noqa: PLC0415

    global _wake_lock
    _wake_lock = threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):  # quiet: one line per clip is noise
            pass

        def do_POST(self):  # noqa: N802 — BaseHTTPRequestHandler API
            if self.path != "/asr":
                self.send_response(404)
                self.end_headers()
                return
            n = int(self.headers.get("Content-Length") or 0)
            if n <= 0 or n > 8 * 1024 * 1024:
                self.send_response(400)
                self.end_headers()
                return
            audio = self.rfile.read(n)
            hint = (self.headers.get("X-Hotwords") or "").strip()[:80]
            try:
                text = _wake_transcribe(audio, hint)
                body = json.dumps({"text": text}).encode()
                self.send_response(200)
            except Exception as e:  # noqa: BLE001
                body = json.dumps({"error": str(e)[:200]}).encode()
                self.send_response(500)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    srv = ThreadingHTTPServer(("127.0.0.1", WAKE_PORT), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    print(f"[worker] wake asr listening on 127.0.0.1:{WAKE_PORT}", flush=True)


def main():
    # Not preloaded: process() loads and frees it per entry so the GPU pool is
    # only held while a transcript is actually being produced.
    model = None
    try:
        serve_wake_asr()
    except Exception as e:  # noqa: BLE001 — always-on is optional; indexing is not
        print(f"[worker] wake asr unavailable: {e}", file=sys.stderr, flush=True)
    print("[worker] polling for uploaded entries…", flush=True)
    last_summary_check = 0.0
    while _running:
        try:
            with psycopg.connect(DB_URL) as conn:
                while _running:
                    if time.monotonic() - last_summary_check > SUMMARY_CHECK_S:
                        last_summary_check = time.monotonic()
                        try:
                            unseal_due_capsules(conn)
                            score_affect_pending(conn)
                            compile_daily_summaries(conn)
                            compile_weekly_summaries(conn)
                            coach_weekly(conn)
                        except Exception as e:  # noqa: BLE001
                            conn.rollback()
                            print(f"[worker] summary pass failed: {e}",
                                  file=sys.stderr, flush=True)
                    try:
                        if coach_requested(conn):
                            continue
                    except Exception as e:  # noqa: BLE001
                        conn.rollback()
                        print(f"[worker] coach pass failed: {e}",
                              file=sys.stderr, flush=True)
                    # Agent dispatches are interactive — somebody is waiting on
                    # the answer — so they get looked at before the indexing
                    # queue, which nobody is watching in real time.
                    try:
                        if drain_agent_tasks(conn):
                            continue
                    except Exception as e:  # noqa: BLE001
                        conn.rollback()
                        print(f"[worker] agent pass failed: {e}",
                              file=sys.stderr, flush=True)

                    row = claim_entry(conn)
                    if row is None:
                        time.sleep(POLL_S)
                        continue
                    entry_id, media_uri, kind = row
                    try:
                        process(conn, model, entry_id, media_uri, kind)
                    except Exception as e:  # noqa: BLE001 — record and move on
                        conn.rollback()
                        conn.execute(
                            "UPDATE entries SET status='error', error=%s WHERE id=%s",
                            (str(e)[:2000], entry_id),
                        )
                        conn.commit()
                        print(f"[worker] ERROR {entry_id}: {e}", file=sys.stderr, flush=True)
        except Exception as e:  # noqa: BLE001 — db connection lost; retry
            print(f"[worker] db reconnect after: {e}", file=sys.stderr, flush=True)
            time.sleep(3)


if __name__ == "__main__":
    main()
