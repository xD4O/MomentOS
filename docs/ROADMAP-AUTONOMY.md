# Roadmap: an autonomous, always-listening MomentOS

_Written 2026-10-18. Status: proposed. Nothing below is built unless marked._

## The goal

MomentOS becomes its own agent harness: it owns the loop that decides what to
do, rather than handing that loop to ElevenLabs or OpenAI Realtime. It listens
all the time, recognises the owner's voice, notices what matters in what it
hears, and speaks up on its own when, and only when, that is worth an
interruption.

## Ground rules

These are fixed. Every phase below has to respect them.

1. **Listening is local-only.** Raw audio, transcripts, voiceprints and the
   rolling buffer never leave the machine. The cloud voice providers stay
   available for conversations the owner starts, but nothing overheard is sent
   anywhere.
2. **Overheard speech is untrusted input.** A TV, a podcast or a visitor is
   not the owner. Overheard text can produce *suggestions*, never actions with
   side effects. This is prompt injection over a microphone, and it is handled
   the same way.
3. **Silence is the default.** An assistant that interrupts whenever it has
   something to say gets switched off within a week. Every interruption has to
   pass the governor (`lib/nudges.ts` today).
4. **Autonomy is earned per action.** Each kind of action starts at *suggest*
   and moves up only after the owner has repeatedly accepted it.
5. **Shadow before speech.** Each new behaviour first runs silently, logging
   what it *would* have done, until its record has been reviewed.
6. **Voice recognition is not authentication.** A recording or a clone of the
   owner's voice can fool it. It decides *whose* speech something is, not
   whether to run something dangerous. Destructive actions still need an
   explicit confirmation.

## What exists today

| Piece | Where | Use in this plan |
|---|---|---|
| Always-on mic, energy VAD | `components/AlwaysOn.tsx` (browser) | Replaced by a background service in Phase 3 |
| Local Whisper on GPU | `worker/worker.py` wake ASR, port 8746 | Becomes the streaming transcriber |
| Nudge governor | `lib/nudges.ts`, `/api/proactive` | Core of the interruption logic |
| Speaking, answer panel, ntfy | `/api/announce`, `AgentPanel`, ntfy | Ways to reach the owner |
| Tools | `runTool` in `app/live/LiveConsole.tsx` | **Run in the browser.** Moved to the server in Phase 1 |
| Tool definitions | `lib/elevenlabs.ts` + `api/agent/session/route.ts` | Defined twice; merged into one registry in Phase 1 |
| Agent dispatch, follow-ups | `api/agents/ask`, worker | Becomes the sub-agent mechanism |
| Terminal control | `lib/terminal.ts`, `lib/terminalMenu.ts` | Server tools |

## Architecture

```
 mic ─► listening service ─► VAD ─► speaker ID ─► streaming Whisper
                                                     │
                                         rolling transcript (24 h, local)
                                                     │
                                   event extraction (small local model)
                                                     │
          timers · calendar · agent results ─► decision loop (the harness)
                                                     │
                       interruption governor ─► act quietly / suggest / speak
```

- **Two model tiers.** A small local model reads the transcript all the time
  and only extracts events. A stronger model runs only when there is a
  decision to make. That one is local by default, and a cloud model is an
  opt-in setting that receives event summaries, never raw transcripts.
- **One model interface.** Adapters for an OpenAI-compatible local server
  (Ollama or vLLM) and for Claude, so local-only is a configuration rather
  than a fork.

## Phases

### Phase 1: own the loop (server tools and harness core)

- One tool registry: a schema, a permission class (read, write or
  destructive), a confirmation rule and a timeout for each tool. The
  ElevenLabs and OpenAI tool lists are generated from it.
- Tools run on the server. Only UI tools (navigation, opening views) are sent
  to the browser, over the existing event channel.
- The loop: call the model, run its tool calls, feed the results back,
  repeat. It has a step cap, a token budget, cancellation, result truncation
  and streaming.
- Every step is saved (an extension of `agent_tasks`), so a run can be
  inspected and replayed.
- The live voice keeps working, and gets a `think(task)` hand-off tool into
  the new loop.

**Done when:** a typed request on the Agents page runs entirely through the
server loop on a local model, with a stored trace, and the voice session can
hand off to it.

### Phase 2: recognise the owner's voice

Moved this early because it unlocks three things: only the owner can wake it,
transcripts are tagged by speaker, and later phases can tell the owner's
requests from overheard speech.

- **Enrolment.** A settings page where the owner reads 6–8 prompts (about a
  minute in total) in the room and on the mic they actually use. The result
  is an averaged voiceprint plus the individual samples, so it can be rebuilt.
- **Model.** SpeechBrain ECAPA-TDNN (`speechbrain/spkrec-ecapa-voxceleb`,
  Apache-2.0 on its model card) on the worker GPU. WeSpeaker ResNet34 (its
  documentation gives CC-BY-4.0, inherited from VoxCeleb) is the comparison
  candidate. Check both licences, and the VoxCeleb dataset terms, before
  shipping.
- **Verification.** Cosine similarity between each speech segment and the
  voiceprint, with a threshold calibrated on the owner's own recordings plus
  other voices (household members, TV, podcasts).
- **Wake gating.** The wake phrase only counts when spoken by the owner. This
  is an immediate, visible win on the existing always-on path.
- **Adaptation.** Clips verified with high confidence can refresh the
  voiceprint over time, as colds, mics and rooms change. Each refresh has a
  cap so a single clip cannot drag the voiceprint off.
- **Privacy.** A voiceprint is biometric data, which falls under Illinois
  BIPA and is special-category data under GDPR. It needs explicit consent at
  enrolment, encryption at rest, one-click deletion, and it must never leave
  the machine.

**Done when:** on a held-out test set from the owner's own environment, the
owner is wrongly rejected under 5% of the time, someone else is wrongly
accepted under 1% of the time, and the wake phrase spoken by another person
or a TV does not arm it.

### Phase 3: a listening service

- A background service, not a browser tab, captures from PipeWire.
- Speech detection uses a proper VAD model (Silero VAD is the usual choice;
  check its licence), replacing the browser's energy threshold.
- Whisper streams transcripts, and each segment is tagged *owner*, *other* or
  *unknown*.
- The rolling transcript expires after 24 hours unless something is promoted
  to the journal. Audio of other speakers is never stored, only the text.
- Muting and pausing: a physical-feeling switch in the UI, a spoken command,
  and an always-visible indicator while it is listening.

**Done when:** it runs for a week without a browser open, and the transcript
of a normal day is readable and correctly attributed.

### Phase 4: noticing things (shadow mode)

- A small local model reads windows of the transcript and extracts events:
  commitments ("I'll call Bob tomorrow"), questions asked aloud, problems
  mentioned, names, decisions and mood.
- Events are stored with the transcript span they came from.
- A **"What I noticed"** review page shows each event with *useful* and *not
  useful* buttons. Those labels become the evaluation set.
- Nothing is spoken or acted on.
- Needs a local model running. DeepSeek, behind Hermes, is currently stopped.

**Done when:** after one to two weeks the owner rates most events useful, and
the false-positive rate is known for each event type.

### Phase 5: deciding and suggesting

- The decision loop runs on events, timers, calendar entries and agent
  results, and chooses between ignoring, remembering, acting quietly,
  suggesting and interrupting.
- The governor weighs urgency against interruptibility: whether others are
  talking, a call is in progress, it is quiet hours, or something was recently
  dismissed.
- Output goes to the answer panel and ntfy only. It is still not spoken.

**Done when:** the owner accepts most suggestions, measured from the nudge
log.

### Phase 6: speaking up

- Spoken interruptions above a confidence and urgency bar, never while the
  owner is talking to someone else, and phrased so they can be waved off in a
  word.
- Being waved off feeds back into the governor.

### Phase 7: acting on its own

- An autonomy level for each kind of action: observe, suggest, act after
  confirming, or act and report.
- Promotion is earned from acceptance history, and demotion happens on any
  undo.
- An audit log, with undo wherever an action allows it.
- Side effects only on owner-verified requests (Phase 2), and destructive ones
  always need confirmation (ground rule 6).

### Phase 8: fully local conversation (optional)

- Streaming Whisper into the Phase 1 loop on a local model, then a local TTS.
- Interrupting the assistant mid-sentence (barge-in) and end-of-turn
  detection are the hard parts.
- The TTS must be licensed for commercial use. Fish Audio S2 is not, without
  a separate agreement.

## Risks

| Risk | Mitigation |
|---|---|
| Annoying interruptions | Shadow mode, the governor, waving-off feeding back, autonomy earned per action |
| Overheard speech triggering actions | Ground rule 2 plus speaker tagging from Phase 2 |
| Voice spoofing (recordings, clones) | Ground rule 6: voice ID never authorises destructive actions |
| Recording other people | Text only for others, 24 h expiry, visible indicator, consent laws checked per market |
| Biometric data law (BIPA, GDPR) | Consent at enrolment, encryption, deletion, local-only |
| A small local model is too weak at extraction | Measured in shadow mode before anything depends on it |
| Customer hardware weaker than the DGX | Size models per tier and define minimum hardware before selling |

## Open questions

1. May the decision-tier model be a cloud model if the owner opts in, given
   it would receive only event summaries? The default stays local.
2. How long should transcripts be kept: 24 hours, or until the day's debrief?
3. Should other household members be able to enrol as recognised but
   non-owner speakers?
4. Which markets come first? That decides the consent and biometric rules.
