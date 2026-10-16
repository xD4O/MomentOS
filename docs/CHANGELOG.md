# Changelog

All notable changes to MomentOS are recorded here. Format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- **A terminal you can talk to.** `/terminal` is a browser terminal whose
  sessions live in tmux, so they outlive the tab, a reload and a restart of the
  web service. Output streams over SSE and keys go back by POST, behind the same
  login cookie. It scrolls back through tmux history without entering copy mode,
  shows each session's id, and reopens the last one attached. The assistant can
  open, type into and rename sessions; in a shell it types without pressing
  Enter unless running was explicitly asked for. Off by default.
- **Focus widget.** Ranks pins and subjects by pressure rather than by calendar
  week, and states on every row why it is there.
- **Arrangeable sidebar.** An ordered list of widgets — focus, orbit, systems,
  threads — set in Settings. An empty list is a real choice and leaves the log
  full width.
- **"Disarm" by voice.** "Disarm", "stand down" and "stop listening" switch the
  microphone off without the assistant's name, including from behind the lock.
  "Disarming" as an adjective is excluded.
- **Pin management by voice.** `list_pins` and `update_pin`: done, dismissed,
  reopened, rescheduled or deleted. "Lock the page" and "turn off the voice
  agent" work both from the local grammar and as a tool call mid-conversation.
- **Agent tools.** `open_entry`, `read_calendar` (days and whole months),
  `review_understanding` (an evidence-based account of what the journal knows
  and doesn't), and `log_conversation`.
- **Talk from anywhere.** Waking opens the call in place on the current page,
  with the page edges as the indicator; `/live` is opened only on request.
  Announcements use the configured ElevenLabs voice.
- Dispatched answers are shown on screen while they are spoken, and output
  across the timeline, entry, pins, search, vault, agents and day-report views
  arrives in reading order.

### Changed

- Conversations held outside `/live` are no longer saved as entries unless
  asked for. `/live` sessions still record by default.
- The voice agent's turn timeout is 45s rather than 7s, so it no longer asks
  whether you are still there while you think or while an agent works.
- The list of tools and the list of views offered to the model are each derived
  from one table, so a tool cannot be declared on one path and missing on the
  other.
- **The wake ASR port moved from 8745 to 8746** — `.env.example` and the code
  defaults in the worker and `/api/wake`. 8745 is also the avatar daemon's port, so
  the two could not both listen. Existing `.env` files
  that pin `WAKE_ASR_PORT=8745` should be updated.

### Fixed

- **ElevenLabs keys in the old format.** ElevenLabs stopped accepting API keys
  that do not begin `sk_` in August 2026. The failure is a `400`, not a `401`, so
  it reached the UI as raw JSON. It is now recognised on every endpoint and
  explained, and Settings refuses an old-format key before saving it.
- Terminal sessions did not survive a restart of the web service: tmux ran in
  the service's cgroup and was killed with it. It now starts in a transient
  systemd scope.
- Every keystroke in the terminal looked like a newline, from a trailing line
  break on the last row and a grid-size mismatch on first attach.
- Waking navigated to `/live` and then did nothing; voice navigation hung up the
  call it was made from; navigation resolved relative to the current URL; the
  agents view could not be opened by voice; dispatched answers waited until you
  spoke; the calendar ignored month changes in the URL; video with a codec list
  in its MIME type would not play.
- Always-on and ElevenLabs settings save when set rather than on a button. The
  unlock phrase and API key still need an explicit action, since committing a
  half-typed credential would break things.
- The focus widget's counts double-counted entries and matched short concept
  names inside longer words.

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
