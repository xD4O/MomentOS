# MOMENTOS

**A private journal you talk to.** Record a video or voice log — or hold a
full-duplex conversation with an agent that has read everything you've ever
logged. Every entry is transcribed, embedded, summarized, and cross-linked, so
the archive answers questions instead of just storing them.

Runs entirely on your own hardware. Transcription, embeddings, concept
extraction, reflection, vision, wake-word detection, and day/week reports are
all local models; the only optional cloud call is the realtime voice session
(OpenAI Realtime or ElevenLabs).

![version](https://img.shields.io/badge/version-0.01-e8a33d?style=flat-square)
![stack](https://img.shields.io/badge/Next.js-16-0b7285?style=flat-square)
![db](https://img.shields.io/badge/Postgres_17-pgvector-336791?style=flat-square)
![local](https://img.shields.io/badge/inference-local-3fa46a?style=flat-square)

Vision and rationale live in [PLAN.md](PLAN.md). This file is the operational
reference.

---

## Contents

- [Screenshots](#screenshots)
- [What it does](#what-it-does)
- [Architecture](#architecture)
- [How an entry flows](#how-an-entry-flows)
- [Quickstart](#quickstart)
- [Configuration](#configuration)
- [Operating it](#operating-it)
- [Security](#security)
- [Feature reference](#feature-reference)
- [Known limits](#known-limits)
- [Roadmap](#roadmap)
- [License](#license)

---

## Screenshots

Every shot below comes from a demo instance seeded with **fictional** data
(`memento_demo` — a telescope restoration, a trail-race training block, and a
sourdough starter named Kepler). Nothing here is a real journal.

**Mission timeline** — the home feed. Every log indexed, transcribed, and
summarized, with the archive orbit, system health, and open threads alongside.

![Mission timeline](assets/screenshots/home.png)

**Live console** — full-duplex voice sessions with the agent. Recording mode,
conversation mode, and presence surface are all switchable before you start.

![Live console](assets/screenshots/live.png)

**Memory search** — every moment that actually used the word, ranked, each one
deep-linking to the exact second it was said.

![Memory search](assets/screenshots/search.png)

**Mission calendar** — activity pips, day mood, reminders due, and an
LLM-compiled report behind every day.

![Mission calendar](assets/screenshots/calendar.png)

**Telemetry** — streaks, logged time, session spend, a mood valence strip, and
what the log keeps returning to.

![Telemetry](assets/screenshots/stats.png)

**Memory starmap** — every concept a star, sized by how many entries touch it;
shared entries draw the filaments between them.

![Memory starmap](assets/screenshots/starmap.png)

**Operator profile** — everything the agent believes about you: open threads it
follows up across sessions, and the rapport model. All of it editable, none of
it hidden.

![Operator profile](assets/screenshots/profile.png)

**Life Story** — a long-form autobiography interview conducted a few questions
at a time, over weeks.

![Life Story](assets/screenshots/story.png)

**Vault** — trash and archive. Deleting takes an entry off the timeline without
destroying it; purging is explicit, separate, and irreversible by design.

![Vault](assets/screenshots/vault.png)

---

## What it does

**Capture**
- Video and audio log entries from the browser, or import existing media files.
- Written entries at `/compose` when talking isn't practical.
- Full-duplex voice sessions with an agent briefed on your recent history —
  on `/live`, or from any page once always-on listening is armed.
- Time capsules — seal an entry until a future delivery date.

**Understand**
- Word-level transcription with click-to-seek synced transcripts.
- Concept extraction (people, places, projects, ideas, themes) into a catalog.
- A vision pass that describes what each video actually looked like.
- Reflection after every entry: opens and resolves threads, updates your profile.

**Retrieve**
- Literal keyword search over every transcript, deep-linked to the second.
- **Ask** — semantic retrieval over the whole log, answered in your journal's
  own words, with citations that deep-link to the exact video second.
- Concept catalog, mission calendar with day reports, weekly debriefs.

**Remember for you**
- Pins: reminders and notes captured from natural speech.
- Threads: unresolved loops the agent carries between sessions.
- Rapport profile: goals, values, people, preferences, sensitivities, context.
- Life Story: 24 topics across 9 chapters, checked off as you tell them.
- A focus widget that ranks what needs attention, and says why each row is there.
- Proactive nudges — opt-in, and gated so that silence is the default.

**Act**
- Hand a question to a local coding agent (Claude Code, Codex, Hermes) by voice
  and hear the answer when it lands.
- A browser terminal backed by tmux, which the assistant can open and type into.
- Voice control of the console itself: navigate, record, lock, disarm.

**Report**
- Day reports, weekly debriefs with narrated recap videos, morning briefings,
  and an evening nudge that only fires when you haven't logged.

---

## Architecture

| Component | What it is |
| --- | --- |
| `web/` | Next.js 16 app — Mission Log console UI and all API routes. Port **8742** |
| `worker/worker.py` | Python pipeline polling Postgres: transcription, embeddings, LLM extraction, reflection, vision, day/week reports, capsule delivery, recap videos, agent dispatches. Also serves the always-on wake ASR on `127.0.0.1:` **8746** |
| `db/schema.sql` | Postgres 17 + pgvector schema. Port **5433** |
| MinIO | S3-compatible store for raw media. API **9400**, console **9401** |
| ntfy | Self-hosted push for briefings and nudges. Port **8744** |
| `scripts/` | Backups, migrations, dev bootstrap, briefing, nudge, avatar render |
| tmux | Session store for `/terminal`; runs in its own systemd scope so sessions outlive the web service |
| avatar daemon | Optional warm renderer, `memento-avatar.service`, port **8745** |
| `.env` | Single shared config; the web app reads it via the `web/.env.local` symlink |

The console UI is composed of a few dedicated surfaces: a persistent module
rail (`ModuleRail`), mission-elapsed clock (`MissionClock`), parallax starfield
backdrop (`VoidField`), archive orbit visual (`ArchiveOrbit`), and the live
avatar surface (`AvatarLive`). Version and author metadata come from
`web/src/lib/version.ts`.

Models are pluggable via `.env`: `WHISPER_MODEL` for transcription,
`OLLAMA_MODEL` for text, `VISION_MODEL` for the vision pass.

> **Note on Next.js:** this project tracks a Next.js version with breaking
> changes from earlier releases. See `web/AGENTS.md` before writing app code.

---

## How an entry flows

```
record console (or Import Media File)
  → POST /api/entries
  → PUT  /api/entries/:id/media        (streamed to MinIO)
  → status: uploaded
  → worker claims it (FOR UPDATE SKIP LOCKED)
  → ffmpeg → 16k mono
  → faster-whisper (word timestamps, VAD) → segments rows
  → thumbnail frame → MinIO             (video entries)
  → title / summary / mood via local Ollama
  → status: indexed
```

If Ollama is down the entry still lands, falling back to a first-words title.
The entry page polls until indexed, then renders the synced transcript.

Everything downstream of the media is **derived data**. To regenerate an entry
completely — transcript, metadata, vision, reflection — reset it:

```sql
UPDATE entries SET status='uploaded' WHERE id='…';
```

Deletes are soft (`deleted_at`) and archiving is separate (`archived_at`); raw
media is never touched by either. See [Vault](#vault) for the one destructive
path.

---

## Quickstart

**Development:**

```bash
systemctl --user stop memento-web      # free port 8742 if it's running
bash scripts/dev.sh                    # docker + migrate + worker + next dev
```

Open <http://localhost:8742>. Camera capture requires localhost or HTTPS — over
Tailscale, use `tailscale serve` for HTTPS or browse from the host itself.

The first worker run downloads the whisper model (`WHISPER_MODEL`, default
`small`; `medium` for accuracy, `base` for speed).

**First run** claims the terminal at `/register`. That route closes
permanently once an operator exists.

**Install on your phone (PWA):** open the Tailscale HTTPS URL, then Android
Chrome: ⋮ → *Install app*; iOS Safari: Share → *Add to Home Screen*. Launches
standalone with a notch-safe layout.

---

## Configuration

All configuration is one `.env` at the repo root (`.env.example` is the
template). Highlights:

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Postgres connection string |
| `AUTH_SECRET` | HMAC key for session cookies |
| `WHISPER_MODEL` / `WHISPER_DEVICE` / `WHISPER_COMPUTE` | Transcription model and placement |
| `OLLAMA_URL` / `OLLAMA_MODEL` | Local text model (default `qwen2.5:7b`) |
| `VISION_MODEL` | Local VLM for the visual log (qwen2.5-VL) |
| `EMBED_MODEL` | Embedding model for search (default `nomic-embed-text`) |
| `SEARCH_SEMANTIC_MAX_DIST` | Cosine-distance ceiling on semantic neighbours used by Ask and the agent tool (default `0.33`) |
| `OPENAI_API_KEY` | Optional — enables live voice sessions and TTS narration |
| `OPENAI_REALTIME_MODEL` / `REALTIME_VOICE` | Defaults `gpt-realtime` / `marin` |
| `VOICE_PROVIDER` | `openai` or `elevenlabs`; Settings overrides it |
| `ELEVENLABS_API_KEY` / `ELEVENLABS_VOICE_ID` / `ELEVENLABS_MODEL` / `ELEVENLABS_TTS_MODEL` / `ELEVENLABS_AGENT_ID` / `ELEVENLABS_RATE_PER_MIN` | ElevenLabs provider. Keys must begin `sk_` — see [Live agent](#live-agent) |
| `WAKE_WHISPER_MODEL` / `WAKE_ASR_PORT` | Small warm model for the wake gate (default `base`) and its loopback port (default `8746`) |
| `TTS_VOICE` | Overrides the recap narrator voice |
| `RATE_AUDIO_IN` / `RATE_AUDIO_OUT` / `RATE_TEXT_IN` / `RATE_TEXT_OUT` | Per-token rates for the cost meter |
| `S3_*` | MinIO endpoint, credentials, bucket |
| `NTFY_URL` / `NTFY_TOPIC` / `NTFY_BIND_IP` | Push notifications |
| `AVATARFORCING_DIR` / `NARRATOR_REF` / `AVATAR_MAX_S` | Avatar renderer install, face image, clip cap |
| `BACKUP_KEY` / `OFFSITE_CMD` | Backup encryption key and offsite sync command |

Without an `OPENAI_API_KEY` the live page explains itself and everything else
keeps working.

---

## Operating it

The reference deployment is fully persistent: Docker services restart
themselves, and the web app and worker run as systemd **user** services with
lingering enabled, so they survive reboots and crashes.

```bash
systemctl --user status memento-web memento-worker
journalctl --user -u memento-worker -f                 # follow worker logs

# after changing web code
(cd web && npm run build) && systemctl --user restart memento-web

# after changing worker code
systemctl --user restart memento-worker
```

**Backups** — `scripts/backup.sh` runs nightly at 03:10 via cron: `pg_dump`
with 14-day retention, an additive media mirror to `~/memento-backups/`
(`MEMENTO_BACKUP_DIR` to override), and an AES-256 encrypted copy staged in
`~/memento-backups/offsite/`.

```bash
# decrypt a staged bundle
openssl enc -d -aes-256-cbc -pbkdf2 -pass "pass:$BACKUP_KEY" -in x.enc -out x.dump
```

Keep a copy of `BACKUP_KEY` somewhere that is **not** this machine. Set
`OFFSITE_CMD` to an rclone/rsync line to actually ship the bundles; until then
the nightly log warns.

---

## Security

- **Auth** — passphrase login (scrypt hash in the users row; a legacy `.env`
  `AUTH_HASH` is a fallback that auto-migrates on login) issues an HMAC-signed
  HttpOnly cookie, 30-day TTL. `web/src/proxy.ts` guards every route and API.
  Login is rate-limited to 5/min/IP with constant-time verification.
- **Settings** (⚙ in the rail) — change passphrase, operator name, accent theme
  (Terminal Amber / Cryo Cyan / Botanic / Nebula, applied app-wide from
  `users.settings.theme`), toggle the vision pass, and configure the voice
  agent, always-on listening, agents, the terminal and the sidebar. An OpenAI key set here is stored in the local DB and never reaches the
  browser; blank falls back to `.env`. Lock the terminal with ⎋.
- **High-trust features** — agent dispatch and the terminal are both off until
  enabled: with them on, a stolen session cookie is also a shell and a coding
  agent. Agents run read-only and are sent only the question.
- **Ports** — Postgres, MinIO, the wake ASR and the avatar daemon bind to
  `127.0.0.1` only; ntfy binds to
  localhost plus the Tailscale IP. Only the web app on 8742 is reachable.
- **Passphrase recovery** — from the host shell:

  ```bash
  docker compose exec -T db psql -U memento -d memento \
    -c "UPDATE users SET settings = settings - 'auth_hash';"
  ```

  Then remove `AUTH_HASH` from `.env`, restart `memento-web`, and re-claim the
  terminal at `/register`.

---

## Feature reference

### Search, Ask, and the catalog

- **/search** — literal, and deliberately so. Results are segments that
  actually contain your terms (Postgres FTS, ranked by `ts_rank`), each
  deep-linking to the exact second (`/entry/:id?t=`). If the log never said the
  word, you get nothing rather than a plausible-looking stranger.

  Searching used to fuse semantic guesses into this list by reciprocal rank,
  which let a top-ranked guess outscore a real word match — and because a
  nearest-neighbour query returns its full limit however far away the rows are,
  a word the journal had never heard still produced a screenful of results.
  Meaning-based lookup now lives in **Ask**, where an LLM has to justify each
  citation, rather than in a list that looks authoritative.
- **Ask** — still semantic: the question goes through hybrid retrieval
  (nomic-embed-text via Ollama, pgvector HNSW cosine, bounded by
  `SEARCH_SEMANTIC_MAX_DIST`) plus the literal matches, and the local LLM
  answers in your journal's own words with `[n]` citations that jump to the
  moment they came from.
- **Find ⇄ Ask** — Ask runs the question through the same retrieval plus the
  local LLM and answers in your journal's own words, citing `[n]` sources that
  each jump to the moment they came from. Fully local, no API cost.
- **/catalog** — concepts extracted per entry by the LLM; every concept has a
  page listing the entries that touch it.

### Live agent

`/live` is a full-duplex voice session over WebRTC, run by either **OpenAI
Realtime** or **ElevenLabs Agents** (Settings → voice provider). Either way the
browser connects directly and the server only mints a short-lived token, so API
keys never reach the page. On ElevenLabs, Settings can provision the agent with
its client tools registered; re-provision after a release that adds a tool.

ElevenLabs only accepts API keys beginning `sk_`. Older keys stopped working in
August 2026 with a `400` rather than a `401`; Settings now refuses an
old-format key up front, and the error from any endpoint says what to do.

Each session gets a generated brief: a question ladder (L0 check-in through L3
depth, escalating only on engagement), recent entry summaries, recurring
concepts, a no-fabrication rule — it must call `search_journal` before
referencing your past — and companion-not-therapist guardrails. Ended sessions
are saved as `live_session` entries and indexed like any other.

Sessions are **recorded by default** (`rec: video ⇄` cycles video/audio/off
before starting): your camera and mic mixed with the agent's voice, uploaded on
session end. Recording and transcript share the session clock, so transcript
lines seek the video. (This applies to `/live` only. Conversations held from
other pages through always-on listening are **not** kept unless you ask — see
below.) The worker never re-transcribes session recordings — the
Realtime transcript already has correct you-vs-agent attribution — it only adds
the thumbnail and true duration.

A live **cost meter** shows an `≈$` estimate in the session header while you
talk, saved to the entry's `cost_usd`. It is deliberately absent from entry
pages: spend surfaces only in aggregate, on the Telemetry session-spend tile
and in each weekly debrief header.

### Presence and the avatar

The `presence: ring ⇄ avatar` chip on `/live` switches the presence surface:

- **ring** — audio-reactive: amber when Memento speaks, cyan when you do.
- **avatar** — the AvatarForcing face (`assets/narrator.jpg`, the same face as
  the recap narrator) in **delayed replay**. Each finished reply's audio is
  rendered to a clip and played muted, since the real audio already played
  live. On a GB10 this runs at roughly 5× realtime, so clips trail speech by
  about 15–20s: a taste test, not lip-sync. The panel shows the narrator still
  and a RENDERING chip while clips cook.

Rendering prefers a warm daemon on port **8745** that keeps models loaded
(`memento-avatar.service`). That service is **optional and off by default** —
when it isn't listening, `/api/avatar/render` falls back to a cold subprocess
run of `scripts/render_avatar.py`, which is slower but needs nothing resident.
Set `AVATARFORCING_DIR` to enable either path; without it the route reports
"not configured" and the ring presence still works. An earlier 3D-head surface
remains, unused, in `AvatarHead.tsx`.

### Listen Mode

`mode: converse ⇄ listen` on `/live`. In Listen Mode Memento is a silent
companion: it transcribes everything and the session still becomes an entry,
but it speaks only when addressed by name — "Memento, …". Wake-word detection
is client-side on the live transcript, and VAD runs with auto-response
disabled, so silent listening costs almost nothing in output tokens.

### Always-on listening

An opt-in mode, armed from the readout in the header strip: **locked → armed →
engaged**. While armed, audio is gated locally by an energy detector and only
speech-shaped bursts go to the worker's wake ASR on loopback — nothing reaches a
paid provider until "Hey Memento" matches. A call then opens in place on
whatever page you're on, and the page edges glow while it's up (accent on your
turn, signal while the assistant speaks).

- The wake phrase is set in Settings. If its name is a common short word
  ("hey there"), the whole phrase is needed; otherwise the name alone works at
  the start of what you say.
- **"Memento, begin / stop / cancel / lock"** — or your wake name in place of
  "Memento" — are matched on-device and work without a call. Stopping a recording by voice commits it with no review step.
- **"Disarm"**, "stand down" and "stop listening" switch the microphone off and
  need no name, since they can only ever stop something. "Lock the page" works
  the same way. Mid-call, the same requests arrive as tool calls instead.
- Conversations held this way are not saved as entries unless you ask
  (`log_conversation`).
- An idle timeout warns aloud before locking; a hashed three-word phrase
  unlocks by voice. Announcements use the ElevenLabs voice when configured and
  fall back to the browser's.

### Agent dispatch

The assistant's `ask_agent` tool queues a question for a local coding agent —
Claude Code, Codex or Hermes — for anything outside the journal: the web, files,
code, the weather. The worker drains the queue, and the answer is spoken when
it lands and docked in a panel on the right. The panel stays until closed, can
be minimised to a tab, and takes typed follow-ups that continue the same
conversation; the voice agent can follow up too. Claude Code and Codex resume
their own session for a follow-up; Hermes is sent the earlier exchange.
`/agents` lists every dispatch with its streamed output, timing and cost.

Every agent is **off until enabled** in Settings, runs read-only, receives only
the question (never journal content), and concurrent dispatches are capped.

### Terminal

`/terminal` is a browser terminal whose sessions live in tmux, so they survive
closing the tab, a reload, and a restart of `memento-web`. Output streams over
SSE and keystrokes go back by POST, keeping it behind the same login cookie as
everything else. It scrolls back through tmux history without entering copy
mode, so a shell attached to the same session from elsewhere isn't disturbed.

The assistant can open, type into and rename sessions. It types but does not
press Enter in a shell unless running the command was explicitly asked for.
**Off by default** (`terminal_enabled` in Settings): it is the widest
capability here.

### Focus widget and sidebar

The sidebar is an ordered list of widgets — focus, orbit, systems, threads —
arranged in Settings; an empty list leaves the log full width. The focus
widget ranks pins and subjects by pressure (overdue, then how often they come
up) rather than by calendar week, and every row states why it is there.

### Proactive nudges

Off unless enabled. When on, the assistant may open a conversation about a
slipped reminder, a day with nothing logged, or a thread gone quiet — but only
when someone has been heard recently, never mid-call, mid-recording or while
locked, outside quiet hours, and within a minimum gap and daily cap.

### Pins — reminders and notes

Say "remind me…", "pin that", or "note that down" in any entry or live session
and it lands on **/pins**, split into overdue / upcoming / notes / recently
closed. Dates are resolved **deterministically in code** from your phrase
("Monday", "tomorrow", "this weekend") — not by the LLM. Due reminders appear
on the calendar (◪, red when overdue) and in that day's report. The live agent
is briefed on what's due today and tomorrow, and can create, list, complete,
dismiss, reschedule or delete pins by voice.

### Time capsules

In the recorder's review step, **◍ Seal as Time Capsule** hides an entry until
a delivery date — a message to future you. Sealed entries are invisible
everywhere (timeline, search, calendar, export, media API) and aren't even
transcribed until delivery day, when the worker unseals them into the normal
pipeline and the morning briefing announces "a message from your past."

### Vault

**/vault** is where entries go when they leave the timeline, in two tabs:

- **Trash** — soft-deleted (`deleted_at`). Restoring puts an entry straight
  back on the timeline; the media file was never removed from storage.
- **Archive** — set aside deliberately (`archived_at`). Archived entries stay
  in the log and stay searchable; they just don't crowd the timeline.

Purging is the **only destructive path in the app**, and it is deliberately
narrow: only rows already in the trash can be purged, so nothing on the
timeline or in the archive can be destroyed by a stray request. It is scoped to
the operator, requires explicit multi-select plus confirmation, and removes the
media objects after the row. A storage failure is logged rather than failing
the request — a stray object is recoverable, a half-deleted row is not.

### Flags and export

Hover any transcript line and hit **⚑** to flag a moment, stored as a `user`
annotation. The indexing LLM also proposes `action_item` and `insight` flags
from the transcript, collected in each entry's "Flagged Moments" panel (✕ to
dismiss).

**⬇ Export Archive** on the timeline streams a zip containing
`memento-export.json` with full metadata, plus per-entry transcripts and
original media.

### Threads and the rapport profile

**/profile** is the agent's model of you, fully visible and editable:

- **Open threads** — unresolved loops it follows up across sessions. Resolve ✓,
  drop ✕, or add your own.
- **Rapport profile** — goals, values, people, preferences, sensitivities,
  context. Delete anything, add anything.

After every indexed entry the worker runs a **reflection pass**: it opens new
threads, resolves the ones the entry settles, and adds genuinely new profile
facts. Live sessions read open threads and profile in their instructions and
weave in at most one or two, naturally.

### Life Story program

**/story** — a seeded interview program of 24 topics across 9 chapters. Say
"story time" in a live session and the agent offers the next topic; or just
record an entry telling one of the stories. The reflection pass recognizes
substantial tellings, checks the topic off, and links it to the entry.

### Visual log

The indexing pass shows three frames of each video entry to a local VLM
(`VISION_MODEL`, qwen2.5-VL) and records scene, appearance, and energy. It
appears as the "Visual Log" line on entries and feeds the day reports.
Toggle it in ⚙ Settings; it runs entirely on local hardware.

### Mission calendar and day reports

**/calendar** — a month grid with activity pips per day (▮ video · ◉ audio ·
◈ live session), day mood, and a ▣ marker once the report exists. Clicking a
day opens it: an LLM-compiled narrative, highlights, day mood, and that day's
entries.

Reports compile **after the day ends** (the worker checks every ~5 minutes, so
completed days appear shortly after midnight). If a past day's entries later
change, its report recompiles — or is removed if the day empties. Postgres runs
on `America/New_York` so days group by local time.

### Morning briefing and weekly debriefs

- **Briefing** — cron 08:00 runs `scripts/briefing.py`: SOL, due and overdue
  reminders, open threads, yesterday's report, and the logging streak, pushed
  through the self-hosted ntfy container.
- **Evening nudge** — cron 21:00 runs `scripts/nudge.py`, and fires **only** if
  nothing was logged that day: a streak warning plus one hook (an open thread,
  the next story topic, or tomorrow's reminder). Silent on logged days. No LLM
  anywhere in the wake-up path.
- Subscribe on your phone: ntfy app → add server `http://<tailscale-ip>:8744` →
  topic `NTFY_TOPIC`.
- **/debriefs** — MISSION WEEK reports compiled once a week completes
  (Mon–Sun): the week's story, highlights, a patterns observation, and week
  mood. Recompiles if a past week's entries change.
- Each debrief also gets a **recap video**: an intro title card, then an
  AvatarForcing narrator speaking the week's summary, then the week's flagged
  clips. The narrator speaks with the agent's configured voice (Settings →
  Voice Agent, or `TTS_VOICE`) via OpenAI TTS. Every failure degrades
  gracefully: no face → voiceover only; no key → silent clips only. Plays
  inline on /debriefs.

### Telemetry and starmap

- **/stats** — stat tiles (SOL, streak, entries, minutes, concepts, spend),
  30-day entries and minutes bars with hover tooltips, a mood valence strip
  (positive / neutral / heavy, hover for the word), top concepts, and a plain
  data table. Chart mark colors are CVD-validated against the dark surface
  (`src/lib/mood.ts` `CHART`) and deliberately distinct from the lighter UI
  accent tints.
- **/starmap** — the memory constellation: concepts as glowing stars (size =
  entries touched, color = kind), co-occurrence filaments, hover to light a
  star's connections, click to open its catalog page. The layout settles
  synchronously on a cooling schedule — no live physics, so it cannot explode.

---

## Known limits

- Whisper runs on the GPU only with a locally built CUDA ctranslate2: the
  aarch64 wheel on PyPI is CPU-only, and a `pip install` that touches it
  silently reverts to the CPU build.
- On unified-memory hardware the transcription and vision models share one
  pool with everything else on the machine; vision is off by default because
  it needs several gigabytes.
- The live avatar is delayed replay, not realtime lip-sync — see
  [Presence and the avatar](#presence-and-the-avatar).
- Semantic search and Ask need Ollama reachable for query embedding; both
  degrade to keyword-only when it isn't.

## Roadmap

- Offsite backup destination (`OFFSITE_CMD` — encrypted bundles stage locally
  meanwhile).
- Voice-only quick capture (push-to-talk memo).
- Native mobile app (Expo), when the PWA's limits start to chafe.
- The photoreal face, waiting on Wan-Streamer-class open weights; the renderer
  boundary is already in place.

---

## License

Licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE).

You may use, modify, and share MomentOS for any **noncommercial** purpose —
personal use, hobby projects, study, research, and use by charitable,
educational, public research, public safety, health, environmental, and
government organizations. **Commercial use is not granted.**

This is a source-available license, not an OSI-approved open source one: the
noncommercial restriction is deliberate.

The repository is currently private. Interested in a commercial license?
Reach out to [@xD4O](https://github.com/xD4O) — happy to talk.

The license covers the code in this repository. Dependencies keep their own
licenses (all permissive: MIT, Apache-2.0, BSD-2-Clause), and ffmpeg, Ollama,
and the model weights are separate programs under their own terms.
