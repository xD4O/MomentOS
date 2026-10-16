# MomentOS — session log, 2–3 August 2026

Operator notes across two sessions. The repo-facing summary lives in
`CHANGELOG.md`; this is the part that doesn't belong there — host tuning, what
broke and why, and what changed on the machine outside the working tree.

Host specifics are generalised here: addresses and journal content are
described rather than quoted, since git history is permanent. The unredacted
copy stays off-repo.

**Repo:** [xD4O/MomentOS](https://github.com/xD4O/MomentOS) — private, `main`,
tag `v0.01`, 41 commits — 9 inherited from the predecessor repo, 32 from these
sessions.

**The second day**, in three rounds: 17 files / +654 / −106 with 13 new files
(§19–§25), 7 files / +477 / −165 with 2 new (§26–§28), then 5 files / +235 /
−28 with 2 new (§29–§31).
Since the rename commit: **46 files, +6721 / −71, 27 new**.
The tree lives at `~/Desktop/memento` — the directory name is unchanged on
purpose (§15).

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
*      ──"disarm"──────────────────────► OFF       (microphone released)
```

**"Disarm" is the one command that does not need the assistant's name** —
"stand down" and "stop listening" work too. Every other command *starts*
something, so addressing it by name guards against a stray sentence acting on
your behalf. This one only ever stops the microphone: the worst a false
positive does is switch off something you wanted on. Having to address the
assistant by name to make it stop listening is the wrong way round. It works
from behind the lock as well, where the alternative was speaking the passphrase
to unlock a microphone purely in order to switch it off.

Matched with one edit of slack, for the same reason the name gets it — measured
here, "Disarm" was transcribed **"Dissarm"**. At one edit the only dictionary
neighbour is "disarms"; two would admit "discard" and "diary". The adjectival
forms are excluded, so "a disarming smile" does not switch off the microphone.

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

### The tools the assistant actually has

| tool | what it is for |
|---|---|
| `search_journal` | the past, semantic + keyword; returns entry ids |
| `open_entry` | put a specific entry on screen, optionally at a timestamp |
| `read_calendar` | a date, or the near term; opens that day as well as describing it |
| `review_understanding` | an evidence-backed audit of how well the journal knows you |
| `create_pin` | a reminder or note |
| `show_view` | route the console |
| `log_conversation` | keep this conversation as an entry — off unless asked |
| `list_pins` | reminders and notes, with ids |
| `update_pin` | resolve, dismiss, reopen, reschedule or delete one |
| `lock_console` | lock the console, or release the microphone |
| `ask_agent` | anything outside the journal — the web, files, code, another agent |

`search_journal` had computed `entry_id` internally from the start and thrown
it away on the way out, so the assistant could discuss an entry and never open
one. Returning it is what made `open_entry` possible at all.

`review_understanding` exists because "where are the gaps in what you know
about me" is precisely the question a model answers confidently and generically
if left to impression. Every figure it returns is countable — populated versus
empty profile categories, threads gone quiet and for how long, life-story
progress, what you return to, what you mentioned once and never again, logging
cadence, mood spread. The prompt then leads with what is well established and
cites it, names empty categories as something the *record* lacks rather than
something you neglected, and offers at most one next step sized to a single
conversation. An honest read of a record, not an assessment of a person.

Pins could be created by voice from the start but never resolved, so the list
only ever grew — by the time anyone noticed, three quarters of them were still
open. `update_pin` keeps completing and deleting distinct, and the assistant is
told to prefer *done* unless removal is clearly meant, and to say which it did,
so a wrong call is catchable in the moment rather than discovered later as a
missing reminder.

`lock_console` is the first tool that **ends the conversation as a side
effect**. The prompt says to confirm before calling it — but that is prompt
discipline, not a hard gate, and is the place to look if it ever hangs up too
readily.

Note that adding any client tool means **re-provisioning** the ElevenLabs
agent — they are fixed at provision time. That has now happened nine times;
superseded agents are deleted each time.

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

## 8. Talking from anywhere

Waking used to navigate to the live view. That was wrong: hands-free means not
being moved somewhere to speak. The call now opens in place, from the always-on
controller in the layout — which has no page to render into, so the feedback is
the page itself.

**The halo.** While a call is up the page edges glow: accent while it is your
turn, signal while the assistant speaks, breathing gently, and still under
`prefers-reduced-motion`. Without it a live microphone would be invisible,
which is not a state anything should be in silently.

The live view is now somewhere you go on purpose. Asking for it, or saying you
want to start or record a session, opens it. Nothing else sends you there.

**Announcements use your own voice.** "Listening", "Locked", "Locking in 30
seconds" go through ElevenLabs rather than the browser's robot. The vocabulary
is fixed and tiny, so each phrase is synthesized once and cached server-side
and in the page: 304ms the first time, **5.7ms** thereafter, byte-identical.
Priming happens when the config loads, not when arming — priming on arm raced
its own synthesis and came out robotic anyway.

The browser voice stays as the fallback, deliberately. "Locking in 30 seconds"
is the warning that stops you being shut out of your own microphone, so it has
to survive an expired key or no network — and must never wait on a round trip
to find that out.

**Ending a call does not save anything** unless asked. This went the other way
first — see §9 — on the reasoning that a lost conversation is the failure this
thing exists to prevent. Real use disagreed, and was right: talking is not
journaling.

Two limits: the headless path is audio-only (session video recording stays on
the live view, where a preview shows what is being captured), and it is
ElevenLabs-only — the OpenAI provider still needs that page's data-channel
plumbing, so it says so and sends you there rather than silently failing.

## 9. What real use found

Everything below came from actually speaking to it, and none of it from
testing. Worth recording as a class: **every one produced no error anywhere.**

**Waking did nothing.** The controller navigated to `/live?wake=1` and parked
the utterance — and nothing read either. The producer was written, the consumer
never was. The wake word had worked the whole time.

**Routing hung up on you.** `show_view` calls `router.push`, React unmounts the
page, and the page's cleanup ended the call. Asking to see the timeline worked
and went silent on arrival. The connection now lives outside the component
tree; only an explicit end, locking, or disarming closes it. Remote audio moved
to a detached element for the same reason.

**Every named view was broken.** The headless navigate read
`router.push(raw ? path : path)` — identical branches — so a view name was
pushed as a bare string and resolved *relative* to the current URL. From an
entry page, "timeline" became `/entry/timeline`. It only looked like a timeline
bug; Agents was equally unreachable.

**Dispatched answers arrived with nobody listening.** The page had a loop
watching for them; a headless call did not, and `ask_agent` was wired there
without the callback that registers one. Hermes answered a weather question in
24 seconds, correctly, to no one.

**"Are you still there?" every few seconds.** The agent's turn timeout was
**7s** — wrong for a journal, where a long pause is usually someone deciding
what to say, and unbearable while a dispatched agent thinks for half a minute.
Now 45s, filler off, and the prompt says to acknowledge a dispatch once and
then wait quietly. It is also told its own instructions are not a topic.

**Video would not play.** `media_mime` is stored as MediaRecorder reports it —
`video/mp4;codecs=avc1,opus` — and served verbatim that is a malformed header:
the unquoted comma parses as two media types, so the browser refuses to decode.
Range serving had been correct all along. Only the container is sent now.

### A second round, once the first was fixed

**Answers still needed asking for.** `sendContextualUpdate` only *adds* context
to a conversation — it never requests a reply. So a dispatched answer arrived
on time and then sat there until the next thing said gave the assistant a turn
to use it. `sendUserMessage` is what prompts a response. The injected prompt
carries a `[relay]` marker and is filtered out of the transcript, since it is
ours and not something anyone said.

**"Agents" opened the live view.** Not a routing bug — a naming collision.
Asked for "agents", a model reasonably concludes that agents are the thing you
talk to. Views now resolve through aliases, which also cover the names the rail
uses rather than the route: `analysis` and `console` reach `/agents`,
`telemetry` reaches `/stats`, `reminders` reaches `/pins`.

**Months were unreachable.** The calendar honoured `?day=` only, and "show me
September" names no day. It takes `?month=YYYY-MM` too now; a day selects, a
month turns the page.

**A third round.** The calendar still would not change month: the effect read
`window.location.search` once and depended on `[openDay]`, and routing from
`/calendar` to `/calendar?month=…` changes only the query — Next reuses the
page, nothing remounts, the new month is never read. `useSearchParams` is
reactive. The same staleness had been making day selection unreliable whenever
you were already on the calendar.

And the fix for silent answers had covered only half the paths: the live view
kept its own injection, still using a contextual update. With that page open an
answer *still* waited to be asked for. Every injection now prompts — dispatched
answers, nudges, and the rest of a wake utterance, which has to be answered
rather than merely known or the question is dropped in favour of a greeting.

**It works.** Waking, talking from anywhere, routing by voice, opening entries,
reading the calendar, dispatching to Hermes and Claude Code and hearing the
answer back — all confirmed aloud.

**It was recording every conversation** — and that one was a judgement call of
mine, made wrong. Ending a call saved the transcript, on the reasoning that a
lost conversation is the failure this thing exists to prevent. But talking to
the assistant is not journaling, and transcribing every passing question buries
the entries that were actually meant. Off by default now; `log_conversation`
turns it on when asked, and the prompt says plainly that nothing is kept unless
they say so, and never to imply otherwise.

---

# Part two — the machine

## 10. Whisper on the GPU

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

## 11. Ollama embeddings 500 — a regression introduced here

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

## 12. Vision analysis — off

`qwen2.5vl:7b` needs ~6-8 GiB and cannot load in the available headroom. It had
**never** worked here: 0 of 4 video entries have a Visual Log, 0 successes
against 4 failures.

Turning it off frees no memory (it never held any) but stops real waste —
Ollama logs `evicting a model to make space` on each failed attempt, then
spends ~11.6s reloading `qwen2.5:7b` for the metadata step. One checkbox to
reverse: **Settings → Vision Analysis**.

## 13. vLLM — deliberately left alone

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

## 14. Changes outside the repo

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

# Part two and a half — the second day

## 19. "Agents" still would not open — a drift bug

Three rounds of fixes had gone into this and it still did not work. The router
was never the problem: `viewPath("agents")` resolved to `/agents` correctly the
whole time.

The tool description is what enumerates the valid views to the model, and it
had been **hand-copied from the `VIEWS` table with `agents` dropped**. Exactly
one omission, duplicated across both providers. The model was never told the
name was allowed, so it picked something else — which is why the aliases added
earlier made *"analysis"* and *"agent console"* work while the obvious word
kept failing.

The list now lives in `lib/views.ts` and both declarations say
`"Views: " + VIEW_LIST`, derived from the table. A view added to `VIEWS` is
offered to the model automatically; the two can no longer disagree.

Worth recording as a class of bug rather than an incident: **the failure was a
copy that fell out of step with its source, and nothing anywhere could have
caught it.** Types were satisfied, the router was correct, the string was
well-formed. Only using it found it, three times over.

## 20. Months by voice

Two gaps. Paging the calendar with the arrows changed component state only —
**the URL never moved** — so nothing outside the component could tell which
month was displayed, and "the previous month" had nothing to count from. And
there was no relative navigation at all.

`nav()` now writes the month into the query (`replace`, not `push` — paging is
not history, and the day drops away because a month view has no day selected).
`show_view` takes an optional `month`, resolved **client-side against what is
actually on screen**, because the model cannot see the calendar and would
otherwise count back from today.

Sixteen cases tested against the real module: `previous` from August → July,
from January → the previous December, `next` from December → January, bare
month names picking the nearest instance, and junk returning null. Two of my
own expectations were wrong before the code was — nearest-month genuinely does
prefer 2026-03 over 2027-03 when asked in August.

## 21. Dispatched answers, in writing

The answer was already spoken. Speech is gone the moment it lands, and a
dispatched answer is usually the one thing in a conversation worth reading
twice — a forecast, a version number, a command.

The toast shows **what the agent actually returned**, not the assistant's
paraphrase. It leaves five seconds after the *voice* stops rather than on a
fixed timer, because a two-sentence forecast and a paragraph of build output
take very different amounts of time to say. There is no reliable
"finished speaking" event across both providers, so it watches the agent's
output level — the same signal the console already visualises, so it cannot
disagree with what is audible. A pause under 900ms does not count as stopping;
if it never speaks at all it leaves after twelve seconds.

Three placement bugs, all mine, all found by looking at it:

- **Anchored to the header.** I attached it next to `<AlwaysOn />`, which lives
  inside `.strip` — and `.strip` carries a `backdrop-filter`, which makes it
  the containing block for anything `position: fixed` inside it. It pinned
  itself to the header's corner instead of the viewport. It now sits at body
  level with a comment saying why, because the mistake is an easy one to repeat.
- **It would have covered the ticker**, which is fixed at the bottom with a
  lower `z-index`.
- Then centred on request, which meant folding the centring into the animation
  — a transform cannot be split.

Rounded to 10px and given a fogged-glass ground: against a console where
everything else is `border-radius: 0`, ten pixels reads as clearly soft. The
corner brackets came off — the panel motif is drawn square, and square marks on
a rounded pane read as a mistake. Words fade up out of their own blur, 16ms
apart, capped at 620ms so a long answer does not take three seconds to arrive.

## 22. Output that arrives in reading order

The calendar's day report was the first: each line **uncovered left to right**
rather than faded in, so the wipe passes over the words in reading order. That
is what makes it read as text arriving instead of a box appearing.

Then applied across timeline, entry, pins, search, vault and agents. One
generic rule — a container marked `reveal` deals out its `rl` children — with
the delays in `lib/reveal.ts` so seven files share one step and one cap.

Two decisions worth keeping:

- **Agents is deliberately not keyed.** That list polls every couple of
  seconds; keying the container would remount it and replay the whole cascade
  on every poll. Stable row keys mean existing rows sit still while a newly
  dispatched one animates in on its own.
- **An animation, not a transition.** With `both` fill the delay itself holds
  each line hidden, so there is no frame where everything flashes visible
  first — and remounting via a `key` replays it, which a transition cannot do.

Reduced-motion disables the animation itself rather than only the delay.
Disabling just the delay would leave every line at `opacity: 0` permanently.

## 23. A terminal that survives you closing the tab

`/terminal` — list, create and attach to Shell, Claude Code, Codex or Hermes
sessions, typeable, full view.

**tmux is the session store**, not an implementation detail. It already solves
the hard half: sessions outlive the tab and the reload. Surviving a restart of
the web service took a second fix and did not work as first written — §29 — which is what "saved sessions" has to mean, since a terminal that
dies on navigation is a log viewer. It also means `tmux attach -t mos-…` from a
real shell shows exactly what the browser shows.

**The transport had no good option.** The tailnet proxies only `/` to the app,
the worker's `ThreadingHTTPServer` cannot upgrade, and Next 16 route handlers
cannot either. So SSE out and POST in, both through Next — which is what keeps
it behind the same cookie as everything else. Verified: `/terminal` → 307,
`/api/terminal` → 401.

Keystrokes go as **hex bytes** through `send-keys -H`, which removes the
key-mapping table entirely: arrows, Ctrl-C, Escape, tab completion and
multi-byte characters are all just bytes. Input is coalesced onto a 16ms
boundary, so a burst of typing is one request and a paste is one regardless of
length. No PTY and no native dependency — tmux owns the terminal and is driven
from outside with three verbs.

Sessions run under a login shell so the agent CLIs resolve: they live in
`~/.local/bin`, which a systemd user service does not inherit. When an agent
exits the pane drops to a shell rather than dying, so whatever it printed on
the way out survives.

**It is off by default**, and the flag flipped during testing was put back.
This is the widest capability in the application — the agents are read-only and
answer questions; this runs anything, as you. A stolen session cookie should
not also be a shell. The page carries the switch and the reasoning, so enabling
it is one click.

Two limits: the screen repaints at ~90ms while active and backs off to 500ms
idle, which is fine for agent work and noticeable in `vim`; and it captures the
visible pane, so scrollback is tmux's rather than the browser's.

## 24. A list of what might come next

`docs/ROADMAP.md` — candidates, not commitments, ordered by how much each
depends on something this system has that a hosted product could not copy:
local hardware sitting idle, a microphone already listening, and a corpus
belonging to one person.

Picked for the next round: **overnight reflection** (the cluster is idle
between midnight and morning, and a nightly pass can read the whole corpus
rather than the top matches) and the **gap-driven interview** (the system
noticing what it does not know about you, and asking).

Two entries are recorded as *deliberately not doing* — commitment tracking and
ambient affect analysis — both one degree from the nagging that was already
removed. The rule they encode: **anything the system does unasked needs a far
higher bar than anything it does on request.**

A **pressure-ranked focus widget** is queued but unbuilt. The design came out
of the data rather than from a preference: only a small minority of active pins
carry a due date, so a calendar-bucketed "this week" panel would render almost
nothing and read as broken. Ranking by pressure instead surfaced a fact a date
column hides — the one overdue item was also the most-mentioned subject of the
past week.

## 25. Driving the terminal by voice

The terminal existed; the assistant could not reach it. Two tools rather than
three — `open_terminal` called with no arguments both opens the view and
returns what is running, so finding a session id needs no separate lookup.

| said | done |
|---|---|
| "go to the terminal" | opens the view, attaches to the most recent session |
| "start a Claude Code session" | creates it, routes to `?s=…`, attaches |
| "new shell", "open Hermes", "codex" | the same, per kind |
| "type X in there" | types into whatever session is in front |
| "ask Claude to summarise this" | types **and** sends |

**The safety line is Enter, not typing.** In a Claude Code, Codex or Hermes
session a prompt is meant to be sent, so submitting is normal there. In a
**shell it types without running** unless the words run, execute, send or press
enter were actually said — the command sits at the prompt to be read, and the
assistant says what is sitting there. A misheard command that has already run
cannot be taken back. The prompt also forbids inventing a command that was not
asked for, and requires reading anything destructive back first.

"In there" needed a referent: the terminal page publishes the attached session
as it attaches, and the tool reads that. Off the terminal page it falls back to
the most recently active session, which is what someone asking from another
view almost always means.

The kind normaliser was moved out of the component into `lib/terminalKinds.ts`
specifically so it could be tested against the real function rather than a copy
— hand-copying a matcher into a test produced a false failure earlier in this
log. 21 cases, including the ordering trap worth remembering: **codex has to be
checked before claude**, because "claude code" contains "code" and a bare
"code" should mean Claude Code.

Verified against the real thing rather than a mock: a Claude Code session
started through the tool path, text typed and confirmed sitting unrun at the
prompt, then submitted and answered. That single test also confirms the
login-shell PATH fix and that the CLI detects it is inside tmux.

## 26. The focus widget, and two counts that were wrong

Built as designed in §24 — ranked by pressure, not by calendar — and now the
first panel in the sidebar, because what to do next belongs above the archive.

The data reshaped it during the build. The overdue item and the most-mentioned
subject of the week turned out to be the same thing, so instead of listing it
in both bands the dated row **carries its mention count**: one item under two
pressures rather than two items. The circling band then shows only what is
*not* already tracked, which is what stops the panel repeating itself.

**Both counts were wrong at first, and only checking them against the database
found it.**

The mention count read 4 when the subject appears in 3 entries. First cause: the
subquery summed across every concept whose name matched the pin text, counting
one entry more than once — fixed with `count(DISTINCT e.id)`. Still 4. Second
cause, and the better story: the concept **"AI" matches inside "tr*ai*ning"**.
A two-letter name, plain substring matching, and an unrelated word.

That mattered more than an ordinary off-by-one. The number *is* the panel's
justification — the whole design rule is that every row says why it is there.
A focus panel showing a wrong "why" is worse than no panel.

The fix took two attempts. The first used a Postgres regex with escaped
metacharacters, and the character class contained `${` — which TypeScript read
as interpolation inside a template literal. **That broke the build and took
`.next` with it, so the site was down for about a minute.** The second avoids a
dynamic regex entirely: normalise both sides to space-separated tokens, pad,
and look for the padded name. Whole-word semantics, nothing to escape.

## 27. A sidebar you can arrange

Which panels sit beside the log, and in what order, from Settings.

Stored as an **ordered list of ids** rather than a set of booleans, because
order is half the point of a sidebar — whatever is at the top is what actually
gets read. The timeline renders a lookup over that list instead of a fixed
sequence of panels.

Two distinctions the parser has to keep straight, both tested:

- **Absent means "never chose"** and gets the default arrangement. An
  absent-means-nothing-enabled reading would blank the sidebar on every fresh
  install.
- **An empty list is a real choice** and leaves the log full width.

Unknown ids are dropped and duplicates collapsed, so a widget removed from the
code leaves no hole and a bad write cannot render a panel twice. Switching a
panel back on returns it to its place in the default order rather than to the
bottom. 8 cases, all passing.

## 28. Why the terminal tools did nothing — the third of its kind

Opening a terminal by voice did not work, and the first explanation was wrong.

There *was* a real collision: the prompt introduces `ask_agent` with the list of
reachable agents, twice, and both mentions come before the terminal section — so
"Hermes" pulled hard toward dispatch, and `ask_agent` cannot open anything. That
was worth fixing and was fixed, in the prompt and in both tool descriptions.

But it was not the cause. **The handlers were never registered with the SDK.**
`open_terminal` and `terminal_type` were declared on the agent and implemented
in `runTool`, and the `clientTools` map — hand-maintained in two places — had
neither. The model called them, nothing answered, and it honestly reported that
it could not do the thing it had just been told it could.

This is the **third bug of exactly this shape in this one file**: the wake
producer written without its consumer, `ask_agent` wired without its
`onDispatch`, and now these two. So the instance was not the thing to fix. There
is one `TOOLS` table now and both call sites build their map from it — a tool is
live on both paths or on neither, and cannot be live on one. Parity is checked
in both directions: 13 declared, 13 handled, nothing missing, nothing orphaned.

Also verified for the first time that Hermes and Codex actually launch, not just
the shell and Claude Code. All three come up.

The pattern this log keeps recording holds again, and this is its clearest form
yet: **the code was correct in every place anyone looked.** The tool was
declared correctly. It was implemented correctly. The prompt described it
correctly. Nothing connected the second thing to the first, and no type, lint
rule or build could see the gap.

## 29. Sessions were not persisting, and §23 said they were

The claim in §23 — that sessions survive a restart of the web process — was
**false when written**. What had been verified was that tmux holds sessions
across a page reload. The stronger claim was never tested, and it was wrong.

The tmux server was being started as a child of the web service, so it lived in
`memento-web.service`'s cgroup. That unit is `KillMode=mixed`: on stop, systemd
SIGTERMs the main process and then SIGKILLs the entire group. Every restart
took the tmux server with it. Measured plainly — three sessions before, zero
after.

Sessions are now started through `systemd-run --user --scope`, which puts the
server in its own transient scope where the service cannot reach it. Verified
across two consecutive restarts: two sessions before, two after, two after
again. Lingering is already enabled for this account, so the scopes also
survive logging out. If `systemd-run` is ever unavailable it falls back to
plain tmux rather than refusing to start a session.

Alongside it: each session shows its short id and the attached one shows its
full tmux name, with the `tmux attach -t …` command in the tooltip; the last
session attached is remembered so a reload reopens it rather than an empty
stage; and `rename_terminal` lets the assistant relabel one by voice — the
label is a tmux session option, so it outlives everything the session does.

## 30. Every keystroke looked like a newline

Reported from use, and immediately obvious once looked at: the repaint wrote a
line break after **every** row, including the last. On the bottom row there is
nowhere below to go, so that final break scrolled the viewport — and since a
repaint follows every keypress, the screen crept down one line per key.

Against a real 32-row capture: 32 rows produced 32 breaks where 31 is correct,
one extra scroll per frame.

A second cause with the same symptom: if the emulator's grid did not match
tmux's, writing tmux's rows into a smaller grid scrolled the difference. That
happened on every first attach — xterm at its 80×24 default while tmux was
120×32, eight lines of scroll per frame. Each frame now resizes the emulator to
match what it carries, so the two cannot disagree.

The frame builder moved into `lib/screenFrame.ts` to be testable. That is the
point of the change as much as the fix is: **this is a bug that can only be
seen**, and it had already shipped once inside a round reported as verified.
What had actually been tested was the driver — bytes in, screen out, all true.
Turning those screens into terminal output was never exercised, because it only
exists in a browser. 10 cases now, including the regression itself.

## 31. Scrolling back

The rendered terminal could show only the visible pane; tmux held the history
and the browser could not reach it.

Wheel up now moves the view into that history, three lines a notch, with a chip
in the bar giving the depth and the way back. Typing also returns to live, the
way every terminal behaves — keystrokes disappearing into a session you cannot
see is worse than losing your place.

While scrolled the live stream is closed. That is the detail that decides
whether a web terminal is usable: the session keeps producing output at the
bottom, and a page that yanks you back to it mid-read is not readable.

**It reads a window rather than entering copy mode.** Driving `tmux copy-mode`
and mirroring the result would have been fewer moving parts, but copy mode is
visible state on the session — anyone attached from a real shell would see the
view jump, and it changes how the running program is fed keys. `capture-pane`
with `-S`/`-E` reads a window and leaves the pane exactly as it was;
`pane_in_mode` stays 0 before and after, which was checked rather than assumed.

Tested against a session with 80 lines of output: the live frame carries the
newest rows, a frame 40 back carries none of them, both are the same height,
and an absurd offset clamps to the history depth. 7 cases.

---

# Part three — reference

## 15. The rename, and why the assistant kept its name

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

## 16. What's left

- **MCP transport** for Codex and Hermes — warm sessions, thread continuity via
  `codex-reply`. Optimisation, not capability.
- **MomentOS as an MCP server**, so agents can read and write the journal. This
  is the direction that makes it the substrate rather than one more client.
- ~~**Interactive terminals.**~~ Done — §23. tmux rather than a PTY, and SSE
  rather than a socket, for reasons recorded there.
- ~~**The focus widget**~~ Done — §26.
- **Overnight reflection** and the **gap-driven interview** — picked, see
  `ROADMAP.md`.
- **The OpenAI provider cannot host a headless call.** It still needs the live
  view's data-channel plumbing, so waking on that provider sends you there.
- **Older recordings may still not decode.** The serving fix corrects the
  header; a file written with an unusual codec combination is a separate
  problem.
- **An `act` tier** for agents that may change things, behind a spoken
  confirmation. Deliberately unimplemented rather than present-and-disabled.
- **Nothing stops the assistant hanging up early.** `lock_console` is the
  first tool with an irreversible side effect on the conversation itself. The
  prompt says confirm first; that is prompt discipline, not a gate.
- **Directory rename** to match the product.

## 17. Verification status

**Verified server-side:** text entries create → index → search; ElevenLabs
provisioning with tools registered and overrides true; session mint carrying
the journal prompt; voice preview returning real MP3; wake, command and
passphrase matching against real synthesized speech; GPU transcription with
embeddings in the same pass; agent dispatch through the queue for all three
platforms; the console feed and its live streaming (bytes climbing 0 → 113 →
476 mid-run, with incremental reads resuming from an arbitrary offset); every
nudge gate refusing correctly; the prompt's agent list tracking the enabled
set both ways.

**It works end to end.** Waking, talking from anywhere, routing by voice,
opening a specific entry, reading and showing a day on the calendar,
dispatching to Hermes and Claude Code and hearing the answer come back — all
confirmed aloud, which is where the whole of §9 came from.

**Second day, verified against the real thing.** The month resolver: 16 cases
against the transpiled module, including the reported one — viewing August,
"the previous month" reaches July. The terminal driver: 18 cases against real
tmux, covering path traversal and foreign-session ids refused, a shell running
a command and echoing the result, **Ctrl-C interrupting and the shell
recovering**, resize, list, kill, and capture of a dead session returning null.
Session persistence across a service restart is now verified rather than
asserted — see §29 for the correction, which is the only outright false claim
this log has had to withdraw. Scrollback windowing passes 7 cases against a
real session, and the frame builder 10.

Voice control of the terminal end to end: a session created through the tool
path, typed into without running, then submitted and answered. The kind
normaliser passes 21 cases against the real module. Hermes, Codex and a plain
shell all confirmed to come up. The widget arrangement parser passes 8 cases.
Tool parity is checked in both directions — 13 declared, 13 handled, nothing
missing and nothing orphaned. The focus widget's numbers were checked against
the database rather than trusted, which is the only reason §26's two counting
bugs were found. Auth on the new routes
confirmed by status code rather than by reading the matcher.

The lint baseline is now stated properly: **10 findings across seven files**,
all pre-existing and unchanged by §19–§25. Earlier entries quoted a narrower
figure because it counted only the files then being touched.

**Still unverified.** The toast's timing against real speech. Whether the model
reaches for `show_view`'s `month` argument when spoken to rather than falling
back to `read_calendar`. The reveal cascade and the xterm end of the terminal
in a browser — both verified only as shipped code. Spoken recording control end
to end — the parked-command
mount race and auto-commit on "stop entry". The proactive nudge handoff.
Whether the `[relay]` marker keeps injected prompts out of the visible
transcript on both paths. `lock_console` called mid-conversation — the local
grammar half is tested, but the tool half crosses from the assistant into the
controller and back, and only a live call exercises that. And the agent
console under a live dispatch: its
endpoint is demonstrably correct — a dispatch observed queued, running, then
done with its answer inside twelve seconds — but the page itself has not been
watched while one runs. Every §9 fix is verified as far as types, lint and a
clean build; the ones that only manifest in a browser are waiting on the next
session.

The pattern is worth stating plainly, because it has held for two rounds now:
**nothing found by using this produced an error anywhere.** No exception, no
failed request, no log line. A malformed header the browser silently refused;
an answer delivered to a conversation with no turn to spend it on; a producer
written without its consumer; a view name resolved against the wrong base.
Types, lint and a green build cannot see any of it.

Pin management is verified against the real list: a pin round-tripped
`active → done → active` with the database confirming each transition. Both
stopping phrasings were tested in each direction — "lock the page" and "turn
off the voice agent" fire; "lock the door" and "turn off the lights" do not,
which is the half that matters.

Settings persistence is verified per control — set, reload, still there —
across both repaired panels.

**Lint/build:** `tsc` clean; eslint at the repo's pre-existing baseline
throughout (LiveConsole 4, RecordConsole 1, settings 1) — no new findings
anywhere; production build compiles.

**Test data:** every test entry, dispatch, nudge and derived record was
removed, and all feature toggles reset to off. One real thread — *"Advanced
Memento Features"* — was auto-resolved by a synthetic test entry's reflection
pass and has been restored to `open`.

## 18. Where things stand right now

> **Superseded — status as of 16 October 2026.** The table below is the state at
> the end of 3 August. Since then: both services were stopped on 18 September
> to free the machine for another workload, and have not been restarted. Wake
> ASR is on **`:8746`**, not `:8745` (it collided with the avatar daemon). The
> ElevenLabs key in use was an old-format key and stopped working in August;
> it has since been replaced with an `sk_` key in Settings. See
> `CHANGELOG.md` → Unreleased.

| | |
|---|---|
| services | `memento-web`, `memento-worker` active |
| web | `http://localhost:8742` (use localhost — `getUserMedia` needs a secure context) |
| worker | wake ASR on `:8745` (now `:8746`), both whisper models on GPU |
| voice provider | ElevenLabs; fourteen tools, `turn_timeout` 45s |
| always-on | enabled, phrase set; the readout now sits in the header strip |
| agents | Claude Code and Hermes enabled |
| conversation logging | **off** — ask for it per conversation |
| stopping | say **disarm**, or **"lock the page"** — no name needed either way |
| proactive nudges | **off** |
| vision | **off** |
| terminal | **on** — sessions survive restarts, scroll back, and can be renamed by voice |
| dispatched answers | spoken, and shown centred while the voice runs |

Arm from the readout in the header strip, then "Hey Memento" — the page edges
glow and you can talk from wherever you are. Proactive nudges are the one thing
still switched off; there were overdue reminders in the journal when this was
written, so it will have something to say the moment it is on.

Phrasing worth remembering: **"Memento, <command>"** is matched locally and
works while armed — begin, stop, cancel, lock. Disarming and locking also work
unaddressed, and mid-conversation they arrive as a tool call instead, because a
call suspends local matching. Everything conversational —
"open the timeline", "what did I log Tuesday", "what's the weather" — needs the
call open first.
