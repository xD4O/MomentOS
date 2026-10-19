# Changelog

All notable changes to MomentOS are recorded here. Format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- **Coach.** Set what you want to get better at (Coach page), and once a
  week the coach writes a short note: one observation, backed by the quoted
  moments it relies on; one small experiment for the week ahead; and a
  check-in on the last one, which you can mark did it / partly / didn't.
  Direct by default, gentle on request, and always gentle in a heavy week,
  when it eases off and points to talking to someone (988 in the US).
  Everything countable is counted in code; the model only words it, and
  cites only moments it was offered. It reads your words over the reminder
  list: a loop you said was done is shown as stale reminders to clear, never
  as a step to take again. Runs locally on `DEBRIEF_MODEL`. The voice agent
  knows your aims and the current experiment and may ask about it, once, when
  it fits. Aims and notes are in the export.
- **A topic's history.** A topic's page shows entries per week across the
  whole journal, so when it came up and when it stopped reads at a glance.
- **"A month ago" on the timeline.** A sidebar widget showing the entry
  from about a month back (or a week, if there is none), and which of its
  topics are still coming up and which have not come up since. On by default
  for new installs; switch it on in Settings → timeline widgets otherwise.
- **The voice agent asks about what went quiet.** Its context now lists
  topics that came up repeatedly but not in three weeks, and undated
  reminders over a month old. It may ask about one per session, only when it
  fits the conversation, and closes the reminder if you say it is done.
- **Search links.** `/search?q=…` opens with that search run, and the URL
  follows what you type, so reload and back return to it. The empty search
  offers your most frequent topics to start from, and every topic's page
  links to a search of the transcripts for it.
- **People.** A page listing everyone in the log, most recently mentioned
  first: how many entries they come up in, when you last mentioned them, the
  last thing you said about them (linked to that moment), and open reminders
  that name them. Mentions are found by name in what you said, aliases
  included, not only in entries the model tagged.
- **Correcting topics.** A topic's page can change its kind (a company tagged
  as a person) or remove it as a topic; entries are untouched.
- **Topics coming and going.** The Catalog opens with what is new in the
  last 21 days and what has gone quiet: topics that came up at least twice
  and not in 21 days ("SANS training · 31d ago").
- **Merging topics.** A topic's page shows when it first and last came up,
  the other names it has gone by, and a "same thing as…" control that folds
  it into another topic. Merged names become aliases, and later mentions
  under them land on the kept topic.
- **Follow-through on Telemetry.** How many things you said you'd do became
  reminders, how many are done and how long that usually takes, what you said
  but never pinned (with how often you said it, a link to the moment, and a
  one-click "pin it"), and the reminders open longest. Matching is by shared
  words, abbreviations included; already-done remarks and talk about the
  reminders themselves are left out.
- **Positivity and energy for every entry**, scored by the local model from
  your own words only (`entries.valence` −2…2, `entries.energy` 1…5). Shown
  on Telemetry as a dot per entry with a weekly line, and on each debrief.
- Weekly debriefs have a "Changed" line: what was different from the week
  before.

- **Answer panel with follow-ups.** A dispatched agent's answer now docks on
  the right instead of fading from the middle of the screen. It stays until
  closed, can be minimised to a tab on the edge (marked when a new answer
  arrives), survives navigation and reloads, and takes typed follow-ups that
  continue the same conversation. The voice agent can follow up too:
  `ask_agent` takes `follow_up`. Claude Code and Codex resume their own
  session — Codex still read-only — and Hermes, or a session that has
  expired, is sent the earlier exchange instead.
- **Type a question on the agents page.** `/agents` has a box under the
  dispatch list with a button per agent to choose who answers (agents that
  are switched off are shown but can't be picked, and the last choice is
  remembered). The run streams into the list as before, and the answer also
  opens in the answer panel, ready for a follow-up. On wide screens the page
  makes room for the open panel instead of sitting under it.
- **ElevenLabs tools stay current.** Tool definitions are pushed to the
  existing agent, in place, the first time a session starts after they
  change. Before, they reached ElevenLabs only by re-provisioning, which
  creates a new agent each time.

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

- **Pins asks about old notes.** Undated notes older than 30 days move into
  a collapsed "Still on?" section, oldest first with their age, so the notes
  list holds what is current.
- **Telemetry covers the whole journal**, not the last 30 days: a calendar of
  every day since Sol 001, entries and minutes per week, when you log (day
  against hour, with a one-line summary), and positivity and energy over
  time. The daily streak is replaced everywhere, the top bar included, by
  weeks active out of the last four — a journal kept every few days read
  "0 day streak" most mornings.
- **Mood is read from what you said, not from the whole conversation.** In
  live sessions the assistant's turns were included and pulled three entries
  in four to "focused". Existing entries were re-scored.
- **Debriefs are a list.** One row per week with its first line, entries,
  minutes, reminders and positivity; open a week to read it. Videos load only
  when played.
- **Debriefs are written to you and from the numbers.** The prompt now gets
  the week's counts, mood scores, reminders and subjects against the week
  before, writes in the second person, and is told not to praise or use stock
  phrases. A stronger local model can be set for it (`DEBRIEF_MODEL`,
  qwen3:8b here). Past weeks were rewritten; their recap videos were kept.
- **The timeline is paged.** It shows ten entries at a time with Newer / Older
  controls (`/?page=N`) instead of one list of the newest 200. A page number
  past the end links back to the newest entries.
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

- **Accessibility.** Symbol-only buttons (✓ ✕ ▲ ▼ ‹ › ↻ ▶) and fields
  that had only a placeholder now have accessible names on every page; the
  Starmap canvas describes what it shows and links to the Catalog as a list.
- **Purging an entry removes what was learned from it**: the profile facts
  and open loops drawn from it, and topics no other entry mentions, so a
  name from a deleted entry no longer lingers in the profile, the catalog or
  the export. Reminders you set are kept. The confirmation says so.
- **The archive export has everything.** It held entries, transcripts and
  media only. It now also has `memento-everything-else.json`: reminders, the
  profile, open loops, day reports, debriefs, life-story progress and topics
  with their aliases. File names and transcript headers use local time.
- **Timeline stamps are no longer clipped** by a long summary.
- **A new entry's mood is read from your words as soon as it is indexed**,
  instead of showing the metadata model's guess until the idle pass.
- **Fewer near-duplicate topics and facts.** A new topic name that starts
  with a known two-word-or-longer name lands on it ("SANS training course"
  on "SANS training"). Profile facts are also compared word for word with
  "the journaler is currently" ignored, since embeddings put even a near
  copy just over the duplicate line.
- **Day moods on the Calendar** come from the day's entries (the most common
  mood other than "even") instead of the day-report model, which had
  inherited the old "focused" for nearly every day. Existing days updated.
- **Agent Console** shows the date on dispatches from before today.
- **The Starmap is a map again.** Its layout pushed stars apart with a
  force that barely weakened with distance, so with a hundred stars nearly
  all of them were pinned along the frame's edges. It is now a
  Fruchterman–Reingold layout scaled to fit the frame: each entry's topics
  cluster, and recurring ones bridge the clusters. Labels stay inside the
  frame, get a dark halo, and move below a star or give way instead of
  overlapping. The ambient drift no longer moves stars off their places
  over time.
- **Entry times are local.** Timeline and entry stamps were UTC
  ("2026-10-09 · 03:56Z" for an entry made at 11:56 pm on the 8th), so an
  evening entry showed under the next day, against its own Sol, the calendar
  and the video's own time overlay. They now read "2026-10-08 · 23:56 EDT".
- **The profile and reminders no longer pick up the assistant's words.**
  Reflection read live sessions without knowing who spoke, so the
  assistant's weather reports became "values" and its own "Reminder set…"
  became a second, reworded reminder. It now gets labelled turns and takes
  facts, loops and reminders only from yours. Reworded duplicates are caught:
  facts by embedding distance (tightened to 0.18, and facts saved without an
  embedding get one), reminders and open loops by word overlap. 9 duplicate
  or assistant-sourced facts and 2 duplicate reminders were cleared (facts
  soft-deleted, reminders dismissed).
- **Phone layout.** Page subtitles wrap instead of pushing Search, Pins and
  Profile sideways, and Profile's panels and inputs fit a phone.
- **Time capsules** can be sealed to tomorrow in the evening; the earliest
  date was computed in UTC.
- **One topic, one name.** Topics were split across spellings and variants
  ("Memento", "Memento app", "Momentos", "video journal app"). New mentions
  are matched against existing names and aliases, ignoring case,
  punctuation, a leading article and a trailing "app"/"project", and the
  metadata model is given the known names to reuse. Eight sets of duplicates
  were merged, and empty or junk topics ("SOL 1", "test") removed. The top
  bar counts only topics in entries you still have.
- **Flagged moments are your own words.** Live sessions had the assistant's
  lines saved as insights ("It sounds like a really exciting project…", the
  weather report), and a Whisper hallucination too. The extraction model now
  sees who said what, a flag is kept only when its quote is found in
  something you said, and insights are capped at one per entry and checked by
  `DEBRIEF_MODEL` ("is this a conclusion about your own life?"). The same
  rules removed 60 of 90 existing flags (soft-deleted).
- **The Visual Log no longer describes your clothes and chair.** It records
  where, the light and how you looked, and the entry shows "looked tired",
  adding the place only when it is not your usual one. Past entries were
  re-analysed.
- **Answering "trust this folder?" by voice no longer quits the session.**
  Claude Code's trust question starts with "No, exit" highlighted and ignores
  typed letters, so "yes" plus Enter confirmed "No, exit" (Escape quits too).
  Menus in terminal sessions are now answered by option: new `terminal_choose`
  tool and `/api/terminal/{id}/choose` move the highlight with the arrow keys,
  check that the intended option is highlighted, and only then press Enter.
  "yes", "trust it", "no", "the second one" and the option's own words all
  work; anything unclear confirms nothing and returns the options to ask
  about. `terminal_type` with a short answer while a menu is up goes the same
  way. New `read_terminal` tool says what a session is showing or asking.
  Tested on Claude Code's and Codex's trust and update prompts.

- **The live transcript box no longer resizes as you talk.** It grew with
  every turn between a minimum and a maximum height, and one long unbroken
  word (a URL in a relayed answer) widened its column and squeezed the session
  panel beside it. Its height now comes from the row, and long words wrap.
- **Voice navigation finds views by the names on screen.** "Go to telemetry
  page" now opens Telemetry: the framing words are ignored, a
  mistranscription one letter off still matches, and the model is told the
  names the rail uses as well as the routes.
- **A custom wake phrase now works everywhere.** It was matched on its last
  word only — "hey there" woke on any sentence with "there", "where" or
  "here" in it — and voice commands answered only to "Memento" whatever the
  phrase was. A phrase whose name is a common short word now has to be said
  in full, other names count without their "hey" only at the start of what
  was said, commands answer to the configured name, the local transcriber
  is primed with the phrase, and the listener picks up changes from Settings
  without a reload. A refused phrase no longer stays in the field looking
  saved.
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
