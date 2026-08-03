# Changelog

All notable changes to MomentOS are recorded here. Format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [v0.01] — 2026-08-02

First release under the MomentOS name.

### Added

**ElevenLabs Agents as a live-agent provider.** The realtime voice session can
now run on ElevenLabs instead of OpenAI Realtime, selectable per session. Both
providers meet at the same seam — the server mints a short-lived token and the
browser opens WebRTC with it — so the journal-built system prompt reaches either
one unchanged and the agent behaves identically on both.

- Settings gains a provider toggle and an ElevenLabs panel: API key, voice
  picker fetched live from the account, in-app voice preview, model selection,
  and stability / similarity / speed tuning.
- A voice ID can be pasted directly; the name resolves beside the field, and
  the account picker fills the same field.
- One-click agent provisioning creates the agent with client tools registered
  and the required override flags enabled.
- The API key is held server-side only. Voice listings and previews are proxied,
  and the browser receives nothing but a short-lived, single-conversation token.
- Recap narration prefers ElevenLabs when a key and voice are configured,
  falling back to the previous provider rather than shipping a silent recap.

**Written entries.** A `/compose` view for typing an entry when recording isn't
practical. Paragraphs become segments, so a typed entry is chunked the same way
a spoken one is rather than embedding as a single undifferentiated vector.
Drafts autosave locally and clear only once the entry is durably stored.
Written entries flow through the same indexing pass as every other kind —
title, summary, mood, concepts, embeddings, and reflection — and skip only
transcription.

**Always-on listening.** An opt-in listening mode with a state machine spanning
locked → armed → engaged, an idle timeout with a spoken warning before locking,
and a hashed three-word phrase to unlock by voice.

- Idle listening never reaches a paid provider. Audio is gated locally by an
  energy detector, and only speech-shaped bursts are transcribed by a local
  model over loopback. Nothing leaves the machine until the wake phrase matches,
  and the paid session opens on wake and closes on silence.
- The wake phrase is configurable, as are the idle and warning intervals.
- Safety commands — begin, end, stop, lock — are matched on-device and bypass
  the language model entirely, so stopping a recording never depends on a
  network round trip.
- The controller is mounted in the root layout so it survives navigation.

**Proactive nudges.** The assistant can raise something unprompted — a
reminder that has slipped, a day with nothing logged, a thread gone quiet —
and open a conversation with it rather than firing a notification.

- Silence is the default at every gate. Off unless enabled; nothing outside
  your quiet hours; a minimum gap between nudges and a daily ceiling; each
  reminder raised once and threads at most fortnightly.
- Presence is required, not assumed. A nudge is only raised when someone has
  been heard recently — delivering one to an empty room wastes it and still
  spends its place against the daily limit.
- Never mid-conversation, mid-recording, or while locked.
- It is handed over as context rather than a scripted line, so it is raised in
  the assistant's own words and the conversation carries on from there.

**Agent dispatch.** The voice agent can hand a question to a coding agent
running on the same machine — for anything outside the journal: the web, the
filesystem, code, or what another agent has been doing — and read the answer
back when it lands.

- Dispatches are queued and drained by the worker, never run inline: they
  outlast what a voice tool call may block for. The tool returns a ticket, the
  assistant acknowledges and carries on, and the answer is injected into the
  conversation when it arrives, without faking a turn from the journaler.
- Agents are configuration rather than code, so adding a platform is a row.
- Every agent is off until enabled, runs read-only, and receives only the
  question — never journal content. Concurrent dispatches are capped so a stuck
  loop cannot spend without bound.
- An agent console lists every dispatch live: which agent, the question, timing,
  cost where the platform reports it, and the full answer or error.
- Output streams as the agent works rather than appearing at the end — text,
  tool calls and their results, scrolling in a terminal-style pane. Available
  for the platforms that emit progressively; the rest show their final answer,
  labelled as such.

**Voice navigation and recording control.** Spoken commands drive capture, not
just routing: beginning an entry opens the capture view and starts the
recorder, stopping it commits the entry outright, and cancelling discards it.
Leaving the live view to record ends the paid session, so the assistant cannot
talk over an entry, and the idle lock is suspended while recording so a quiet
stretch cannot strand you mid-entry. The agent can also route the console
itself when asked to see or open part of the journal.

### Changed

- Renamed to **MomentOS**: page title, PWA manifest, header wordmark, About
  copy, and documentation.
- The transcription model is now loaded per entry and released as soon as the
  transcript exists, rather than being held resident for the process lifetime.
- Voice-agent tool calls are dispatched through a single shared handler, so
  behaviour cannot drift between providers.
- The ElevenLabs client is loaded on demand, so the default provider does not
  pay its bundle cost.
- Entry kinds accept a text variant (additive, idempotent migration).

### Fixed

- **Embedding failures during indexing.** On unified-memory hardware the GPU
  shares one pool with system RAM, and holding the transcription model resident
  starved the local embedding model of the headroom it needed to load. It
  surfaced as an opaque `500` with no indication of the real cause. Releasing
  the model before any inference call resolves it.
- **Wake and command detection against real speech.** Exact matching failed in
  practice because small local ASR models mishear both the assistant's name and
  short command words — in testing, *"end video entry"* was transcribed as
  *"and video entry"*, which would have left the stop command unusable by voice.
  Action words now carry their observed confusions, and the name is matched
  with a single edit of tolerance. The bound is deliberately one and not two:
  at two, common English words collide with the name and ordinary conversation
  would open the microphone.

### Notes for implementers

Three ElevenLabs API behaviours cost real time and are worth recording, as the
documentation is wrong or silent on each:

1. A client tool's `parameters` must be a JSON Schema object. The array of
   parameter descriptors shown in the docs is rejected with `422`.
2. English agents reject the `_v2_5` TTS models — `eleven_flash_v2`,
   `eleven_turbo_v2` and `eleven_multilingual_v2` are accepted. This applies to
   the agent endpoint only; plain text-to-speech accepts the `_v2_5` ids.
3. Client overrides must be set under
   `platform_settings.overrides.conversation_config_override`. The plausible
   alternative key is accepted with a `200` and then silently ignored, leaving
   every flag false — provisioning appears to succeed and the agent later
   answers as a generic assistant because its prompt and voice are dropped.
   Read the agent back after provisioning and confirm the flags are true.

Legacy public voice IDs are remapped server-side: a lookup can return a
different voice record than the one requested, and that returned id may not
itself resolve. Both synthesize correctly, but only the id supplied by the
caller round-trips, so the requested id is kept as the identity and the remapped
one is reported separately.

### Known limitations

- Browsers require a user gesture per page load before opening a microphone or
  resuming an audio context, so listening cannot be armed fully unattended.
  Installing as a PWA and leaving the window open reduces this to once.
- The unlock phrase is spoken aloud. It guards against ambient audio triggering
  the microphone; it is not a secret from someone within earshot.
- Wake detection accuracy depends on the local model size and is configurable.
- Recording is committed as soon as it is stopped by voice, with no review
  step — there is nobody at the keyboard to approve one. Stopping by hand still
  goes through review as before.
- Frame-level visual analysis requires several gigabytes of accelerator memory
  and is disabled by default.
