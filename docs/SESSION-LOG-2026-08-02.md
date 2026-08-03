# MomentOS — session log, 2 August 2026

Operator notes for one long session. The repo-facing summary lives in
`CHANGELOG.md`; this is the part that doesn't belong there — host tuning, what
broke and why, and what changed on the machine outside the working tree.

Host specifics are generalised here: addresses and journal content are
described rather than quoted, since git history is permanent. The unredacted
copy stays off-repo.

**Repo:** [xD4O/MomentOS](https://github.com/xD4O/MomentOS) — private, `main`,
tag `v0.01`, 22 commits — 9 inherited from the predecessor repo, 13 from this
session. Working tree clean at `de5e165`.
Since the rename commit: **40 files, +5106 / −67, 24 new**.
The tree lives at `~/Desktop/memento` — the directory name is unchanged on
purpose (§13).

---

# Part one — what got built

## 1. ElevenLabs as a live-agent provider

The realtime session can run on ElevenLabs instead of OpenAI, per session. Both
meet at the same seam — the server mints a short-lived token, the browser opens
WebRTC — so this is a provider swap, not a rearchitecture, and the journal-built
prompt (~5.7k chars of SOL/threads/profile) reaches either one unchanged.

Settings gets a provider toggle, key field, live voice picker, in-app preview,
model selection and tuning sliders. The key stays server-side; the browser only
ever sees a single-conversation token.

**Setup order:** key → Save → `↻` load voices → pick → `▶` audition →
**provision agent** → flip Provider.

### Three API bugs worth remembering

The docs are wrong or silent on all three.

1. **Client-tool `parameters` must be a JSON-Schema object**, not the array of
   descriptors the docs show. The array returns `422`.
2. **English agents reject `_v2_5` models.** *"English Agents must use turbo or
   flash v2."* Accepted: `eleven_flash_v2`, `eleven_turbo_v2`,
   `eleven_multilingual_v2`. Agent endpoint only — plain text-to-speech takes
   `_v2_5` fine, so recap narration was never affected.
3. **Overrides go under `platform_settings.overrides.conversation_config_override`.**
   The obvious alternative key returns **200** and is silently ignored, leaving
   every flag false. Provisioning "succeeds" and the agent later answers as a
   generic assistant because its prompt and voice are being dropped. Verify:

       curl -H "xi-api-key: $KEY" \
         https://api.elevenlabs.io/v1/convai/agents/$AGENT_ID \
       | jq '.platform_settings.overrides.conversation_config_override'

**Voice IDs:** paste one directly; the name resolves beside the field. Legacy
public IDs are remapped — pasting Rachel's `21m00Tcm4TlvDq8ikWAM` resolves to
*"Janet"*, and the ID it returns (`eLDc7xhWxG2FElT3kUTj`) **404s** if you look
it up. Both synthesize; only the pasted one round-trips, so that is what is
stored.

**Note:** adding a client tool means **re-provisioning** — ElevenLabs fixes
tools at provision time. This happened twice (`show_view`, then `ask_agent`);
superseded agents were deleted, and your `Test1`, `Nova` and `Agents v3 Demo`
are untouched.

## 2. Written entries

`/compose` → `POST /api/entries/text`. Paragraphs become segments so a typed
entry chunks like a spoken one. Drafts autosave and clear only once stored.

**Needed no worker changes** — `media_uri IS NULL` already routed to the
no-transcribe path, so typed entries inherit embeddings, title, mood, concepts
and reflection. Only the `kind` CHECK constraint needed widening.

## 3. Always-on spine

State machine, local wake gating, command grammar, hashed unlock phrase.
Mounted in the **root layout** so it survives navigation.

```
LOCKED ──"<your three words>"──────────► ARMED
ARMED  ──"hey memento"─────────────────► ENGAGED   (paid session opens)
ENGAGED ──silence─────────────────────► ARMED      (paid session closes)
ARMED  ──idle T──► "locking in 30s"────► LOCKED
*      ──"memento lock"────────────────► LOCKED
```

Idle listening never touches a paid provider: an energy VAD gates audio, and
only speech-shaped bursts go to the worker's local whisper on `127.0.0.1:8745`.
The session opens on wake and closes on silence — otherwise you are billed
per-minute for silence.

Configure at **Settings → Always-On Listening**. Currently **disabled with no
unlock phrase** — set your own three words; a phrase chosen for you isn't a
credential.

### Why the matching is fuzzy

Real synthesized speech caught two failures that would have made this unusable:

- **"Memento, end video entry" → "Memento *and* Video Entry."** The
  safety-critical stop command failed on a homophone. Action words now carry
  their observed confusions.
- **"Hey Memento" → "Hey, Momento."** The wake word failed on the assistant's
  own name. Fixed with edit-distance-1, deliberately **not** 2 — *"moment"* is
  exactly two edits away and every "give me a moment" would open the mic.

Safety commands (begin/end/stop/lock) match **locally**, bypassing the LLM — a
stop command must not depend on a network round trip.

## 4. Voice navigation and recording control

Spoken commands drive capture, not just routing. "begin video entry" opens the
view and starts recording; "stop entry" stops **and commits outright**;
"cancel" discards.

The auto-commit is deliberate: nobody is at the keyboard to approve the review
step, and an entry waiting on a click you don't know to make is a lost entry.
Stopping by hand still goes through review.

A `show_view` tool lets the agent route the console when asked to see or open
something. Unknown view names return the valid list rather than failing
silently, so the model self-corrects.

**Three problems solved, each of which would have bitten:**

1. **A mount race.** The controller navigates to `/record` *before* firing the
   command, so the capture view isn't mounted to hear it. Hence a two-channel
   bus: an event for a mounted view, plus a short-lived parked command claimed
   on mount. Parked commands are single-use and expire in 15s, so a stale
   "begin recording" can't fire on a later navigation.
2. **The agent talking over your entry.** Free — leaving `/live` unmounts the
   console, whose cleanup ends the paid session.
3. **Getting locked out mid-entry.** The idle timer would have locked during a
   quiet stretch of recording, leaving you unable to say "stop" without first
   speaking your unlock phrase into your own journal entry. Recording is now
   exempt from the idle lock.

## 5. Agent bridge

`ask_agent` hands a question to a coding agent on this machine and reads the
answer back. Queued in `agent_tasks`, drained by the worker — never inline,
because a dispatch outlasts what a voice tool call may block for.

The tool returns a **ticket, not an answer**. The assistant acknowledges and
carries on; the answer is injected when it lands, using each provider's own
mechanism for adding context without faking a user turn (`sendContextualUpdate`
on ElevenLabs, a system message plus an explicit `response.create` on Realtime).
Polling runs only while something is in flight.

Verified end to end, each through its own parser:

| agent | invocation | answer at | measured |
|---|---|---|---|
| `claude_code` | `claude -p … --output-format stream-json --verbose` | `result` event | "Paris." 3.7s, **$0.137 captured** |
| `codex` | `codex exec … --json -s read-only --skip-git-repo-check` | last `agent_message` | "Rome." 4.1s |
| `hermes` | `hermes -z …` | stdout | "Tokyo." 4.8s |

**Why CLI and not MCP,** despite MCP being the stated direction: Codex
(`codex mcp-server`) and Hermes (`hermes mcp serve`) do expose task endpoints,
but **Claude Code does not** — `claude mcp serve` exposes 29 raw tools
(Bash/Read/Write), so connecting to it would make MomentOS the agent loop. CLI
needs no new dependency and covers all three. MCP buys warm sessions and Codex
thread continuity — an optimisation, not new capability. The registry carries
`kind`, so adding it is additive.

**A bug worth remembering:** `jsonb_set` **silently no-ops when an intermediate
key is missing**. Writing to `{agent_tiers, hermes}` on a settings row without
that object changed nothing — no error, no row count — and the PATCH still
returned `ok: true`. It surfaced only because the next dispatch was refused.
The update now rebuilds the whole object.

**Console at `/agents`:** every dispatch — agent, question, status, timing,
cost where reported, full answer or error on expand.

### Live output

Output streams as the agent works rather than appearing at the end:

```
$ claude -p …
I'll list the directory contents.
▸ Bash(ls -la /home/cyrax/Desktop/memento)
  ← total 156
    -rw-rw-r--  1 cyrax cyrax  6307 Jul 12 22:57 AGENTS.md
▸ Bash(head -40 README.md)
  ← # MOMENTOS …
```

`subprocess.run` is gone — `capture_output=True` returns at exit and discards
the progression, which is the whole point of a live view. `Popen` with a line
reader keeps it; a watchdog still kills hung runs, since a stalled agent
produces no lines to time out on. Events are batched before hitting the
database: one `UPDATE` per line would rewrite the row hundreds of times per
dispatch, and half a second of latency is invisible in a log you are watching.

Claude Code needed `--output-format stream-json` (which requires `--verbose`);
Codex already emitted JSONL progressively. **Hermes has no streaming mode**, so
it still shows only its final answer — labelled, not faked.

**A bug only testing would find.** The log endpoint returned the literal string
`"1"` instead of the log. `substring(log from $1)` — parameters arrive as
**text**, and `SUBSTRING(x FROM 'text')` is the SQL-standard *regex* form, so
Postgres matched the pattern `1` and returned that. Needed `$1::int`. It would
have presented as "streaming doesn't work" with nothing in the logs to say why.

**All agents are off.** Enable in Settings → Agents. Off by default is the
posture: an always-on mic reaching a coding agent is a privilege jump, since
the voice channel is lower trust than a terminal but would otherwise get equal
power. Agents run read-only, only the question is sent — never journal content
— and concurrent dispatches are capped.

## 6. Proactive nudges

The assistant can raise something unprompted — a slipped reminder, a day with
nothing logged, a thread gone quiet — and open a conversation with it.

The candidates are the easy half; **the governor is the feature**. Silence is
the default at every gate, verified against your real data:

| gate | observed |
|---|---|
| off by default | `"proactive nudges are off"` |
| quiet hours | `"quiet hours (19:00–21:00)"` |
| minimum gap | `"one was raised within 90 min"` |
| daily ceiling | `"daily limit reached (1)"` |
| per-subject de-dup | moved to a *different* overdue pin |

Presence is required, not assumed: the server can't tell an empty room from a
quiet one, so the client only asks when someone has been heard in the last 15
minutes. A nudge delivered to an empty chair is wasted *and* spends its slot
against the daily limit. Never mid-conversation, mid-recording, or while
locked. Delivered as context, not a script, so it is raised in the assistant's
own words.

At the time of writing there were three genuinely overdue reminders in the
journal, so this does something real the moment it is enabled. Off by default,
with a 90 min gap / 4 per day / quiet 22:00–08:00.

## 7. Settings that didn't stick

**Symptom:** set a wake phrase, enable an agent, refresh — gone.

**It was not the server.** Writes persisted and reads returned them on every
endpoint when driven directly. What localised it was the database: `agent_tiers`
held the enabled agents, while `alwayson_wake` was still the untouched default.
One panel was saving and the other was not.

**Cause:** two conventions had diverged without anyone noticing. The panels
built later — agents, nudges — wrote on interaction. The earlier ones —
always-on, ElevenLabs — only wrote when a save button was pressed. So a typed
wake phrase looked applied, and nothing on screen suggested it had not been
stored.

**Fix:** everything commits when you set it. Text fields on blur, selects and
pickers on change, sliders on pointer release — an `onChange` on a range input
fires on every pixel of the drag, which would have meant dozens of requests per
adjustment.

**The two exceptions are deliberate:** the unlock phrase and the ElevenLabs API
key still wait for an explicit button. Both are credentials typed into masked
fields, and committing a half-typed value on blur either locks you out of your
own microphone or quietly breaks the integration. Both buttons were relabelled
to say that is all they now cover.

Worth remembering as a class of bug: it produced no error anywhere. The server
was healthy, the request was never sent, and the UI gave no sign of unsaved
state.

---

# Part two — the machine

## 8. Whisper on the GPU

Both models were silently on **CPU**. PyPI ships only a CPU-only aarch64
`ctranslate2` (16.9 MB, zero CUDA symbols), so faster-whisper had no CUDA to
call. `WHISPER_DEVICE=auto` was already trying `cuda/float16` first — failing
and falling back silently, which is why nothing looked wrong.

Built CTranslate2 4.8.1 from source with CUDA 13 for GB10 (Blackwell, sm_121):

| whisper `small`, 88s clip | time | speed |
|---|---|---|
| CPU int8 (PyPI) | 41.2s | 2.1× realtime |
| **CUDA float16** | **11.4s** | **7.7× realtime** |

The wake model went ~480ms → **~65ms**. Output identical (264 vs 265 words).
**No config change** — `auto` simply succeeds now, keeping the CPU fallback.

Three things the stock build gets wrong here, none documented: it defaults to
Intel's `libiomp5` (absent on aarch64, needs `OPENMP_RUNTIME=COMP`); CMake
3.28's `FindCUDA` arch table predates Blackwell and rejects `12.1` outright, so
there is no supported way to express this GPU; and RUNPATH isn't transitive, so
the first install imported but couldn't find `libcudnn.so.9`.

The wake model also moved `tiny` → `base` (`WAKE_WHISPER_MODEL`), which hears
the name correctly where `tiny` produced "Momento". `base` isn't perfect either
— if wake misses annoy you, `small` is the next step and cheap now.

## 9. Ollama embeddings 500 — a regression introduced here

`/api/embed` returned a bare `500`; the real cause was `CUDA error: out of
memory` in `ggml_cuda_init`. The GB10 shares one 121.7 GiB pool between CPU and
GPU:

| process | GPU memory |
|---|---|
| VLLM::Worker_TP0 | 102.5 GiB |
| ollama | 5.0 GiB |
| MomentOS worker (whisper) | 1.0 GiB |

**Caused by moving whisper to the GPU.** Embeddings worked at 17:37 and 17:51
on CPU; vLLM already left only ~2.6 GiB and that 1 GiB took the rest. Confirmed
by stopping the worker — embeddings recovered instantly.

**Fix:** the worker no longer keeps whisper resident. It loads per entry and
frees it before anything touches Ollama. ~0.7s reload against an 11.4s
transcription. Verified: `device=cuda compute=float16` **and** `emb=yes` in the
same pass. The wake `base` model does stay resident (~184 MiB) — that is what
keeps wake detection at 65ms.

## 10. Vision analysis — off

`qwen2.5vl:7b` needs ~6-8 GiB and cannot load in the available headroom. It had
**never** worked here: 0 of 4 video entries have a Visual Log, 0 successes
against 4 failures.

Turning it off frees no memory (it never held any) but stops real waste —
Ollama logs `evicting a model to make space` on each failed attempt, then
spends ~11.6s reloading `qwen2.5:7b` for the metadata step. One checkbox to
reverse: **Settings → Vision Analysis**.

## 11. vLLM — deliberately left alone

`deepseek-v4-flash` holds ~84% of the box, but it is **not** a standalone
server:

- **Two-node cluster.** This box is `--node-rank 0`/MASTER_ADDR; the worker is
  a second DGX Spark at `WORKER_HOST` (see the compose `.env`). Restarting the
  head kills the cluster until the second node is restarted too.
- **It's live** — 14 completions in 45 minutes when checked.
- `GPU_MEM` is explicitly `${GPU_MEM:-0.83}`, tuned against
  `--max-model-len 1000000` and fp8 KV cache. Lowering it risks vLLM refusing
  to start rather than starting smaller.

Compose: `~/DeepSeek-V4-Flash-Dual-DGX-Spark-1M-Context/docker-compose.dspark.yml`

Your call was to leave it. MomentOS works fully without it; the only gain would
be re-enabling vision.

## 12. Changes outside the repo

`git checkout` will **not** undo these.

| what | where |
|---|---|
| CUDA CTranslate2 build (wheel + patched CMakeLists + rebuild notes) | `~/.local/ct2-cuda/` |
| CUDA CT2 wheel installed over the PyPI one | `memento/worker/.venv` |
| `nvidia-cudnn-cu13` installed | `memento/worker/.venv` |
| `entries_kind_check` widened for `text_log` | Postgres (applied) |
| `agent_tasks`, `nudge_log` tables + `agent_tasks.log` column | Postgres (applied) |
| `vision_enabled = false` | `users.settings` |
| `@elevenlabs/client` added | `web/package.json` |
| ElevenLabs agent re-provisioned twice, superseded agents deleted | your ElevenLabs account |

**Watch out:** any `pip install ctranslate2` — including a requirements
re-install — silently replaces the CUDA build with the CPU wheel and
transcription gets 3.6× slower with **no error**. Check with:

    worker/.venv/bin/python -c "import ctranslate2; print(ctranslate2.get_cuda_device_count())"

`0` means the CPU wheel is back. Restore from `~/.local/ct2-cuda/`.

---

# Part three — reference

## 13. The rename, and why the assistant kept its name

**The product is MomentOS. The assistant is still Memento.** That split is
load-bearing. Normalized, "MomentOS" is `momentos`, which puts two ordinary
words one edit away:

| word | vs `momentos` | vs `memento` |
|---|---|---|
| **moments** | 1 → would false-wake | 2 → ok |
| **momentous** | 1 → would false-wake | 3 → ok |

Renaming the wake word would let everyday conversation open the microphone. If
you ever do want it renamed, **`halcyon`** is the tested answer: zero
dictionary neighbours at one edit, only `falcon`/`halon`/`alcyone` at two, and
it transcribed 4/4 exactly through your local model — where `aurora` degraded
to "arara".

**Changed:** page title, PWA manifest, wordmark (`MOMENT·O·S`, dot still on the
O), About copy, README title/badge/licence line.
**Untouched:** agent prompts, `DEFAULT_WAKE`, the ElevenLabs agent's name, and
all infrastructure — `~/Desktop/memento`, `memento-*.service`, the `memento`
Postgres role and database, `MEMENTO_USER_ID`, `memento_*` localStorage keys.

The folder keeps its old name because both systemd units hardcode the path.
Renaming it is a real task — units, compose project, bucket, user id — and
belongs in its own change.

**Secrets:** audited before staging and again against what reached the remote.
`.env`, `.env.save`, `OPERATOR-PASSPHRASE.txt` and `web/.env.local` are
gitignored and confirmed absent from `origin/main`. One scan hit was a false
positive: `S3_ACCESS_KEY=memento` is the MinIO *identifier*, not a secret.

## 14. What's left

- **MCP transport** for Codex and Hermes — warm sessions, thread continuity via
  `codex-reply`. Optimisation, not capability.
- **MomentOS as an MCP server**, so agents can read and write the journal. This
  is the direction that makes it the substrate rather than one more client.
- **Interactive terminals.** Output now streams, but these are *dispatched*
  runs — you can watch, not type. A real PTY layer (tmux + xterm.js) would add
  interactivity, though there is nothing to type at while agents are
  fire-and-forget.
- **An `act` tier** for agents that may change things, behind a spoken
  confirmation. Deliberately unimplemented rather than present-and-disabled.
- **Directory rename** to match the product.

## 15. Verification status

**Verified server-side:** text entries create → index → search; ElevenLabs
provisioning with tools registered and overrides true; session mint carrying
the journal prompt; voice preview returning real MP3; wake, command and
passphrase matching against real synthesized speech; GPU transcription with
embeddings in the same pass; agent dispatch through the queue for all three
platforms; the console feed and its live streaming (bytes climbing 0 → 113 →
476 mid-run, with incremental reads resuming from an arbitrary offset); every nudge gate refusing correctly; the prompt's
agent list tracking the enabled set both ways.

**Not verified — needs one real spoken session.** Everything in the browser:
the wake→session handoff, the parked-command mount race, auto-commit on "stop
entry", answer injection arriving mid-conversation, and the nudge handoff. The
server halves are confirmed; whether it *feels* right is what a live session
will show.

Settings persistence is verified per control — set, reload, still there —
across both repaired panels.

**Lint/build:** `tsc` clean; eslint at the repo's pre-existing baseline
throughout (LiveConsole 4, RecordConsole 1, settings 1) — no new findings
anywhere; production build compiles.

**Test data:** every test entry, dispatch, nudge and derived record was
removed, and all feature toggles reset to off. One real thread — *"Advanced
Memento Features"* — was auto-resolved by a synthetic test entry's reflection
pass and has been restored to `open`.

## 16. Where things stand right now

| | |
|---|---|
| services | `memento-web`, `memento-worker` active |
| web | `http://localhost:8742` (use localhost — `getUserMedia` needs a secure context) |
| worker | wake ASR on `:8745`, both whisper models on GPU |
| voice provider | ElevenLabs, agent provisioned with 3 tools |
| always-on | **off**, no unlock phrase set |
| agents | **all off** |
| proactive nudges | **off** |
| vision | **off** |

To try it: Settings → Always-On Listening (set three words, enable) → arm the
pill at bottom right → "Hey Memento". Enable agents and nudges in the same page
when you want them.
