# Possible features

Candidates, not commitments. Ordered by how much each one depends on something
this system already has that a hosted product could not copy — local hardware
sitting idle, a microphone that is already listening, and a corpus that belongs
to one person.

**Picked for the next round:** [Gap-driven interview](#gap-driven-interview) and
[Overnight reflection](#overnight-reflection). Everything else is parked here.

---

## Capture

The determining factor in whether a journal survives is friction at the moment
of noticing. Everything in this section is about shortening that moment.

### Rolling buffer — "save that"

The always-on controller already captures speech-shaped bursts continuously and
discards them after matching. Retain the last ~90 seconds in memory instead, so
**"Memento, save that"** turns something already said into an entry.

Never written to disk, never sent anywhere, dropped on disarm. The privacy story
changes from *"clips are discarded immediately"* to *"clips live in RAM for 90
seconds"* — small, but it must be stated plainly in Settings rather than buried.

Solves the most common failure in journaling: realising thirty seconds late that
what you just said was worth keeping.

**Cost:** small. The capture loop exists; this is retention plus a claim command.

### The phone as a capture head

A journal usable only at a desk gets used less. The tailnet already serves a real
certificate, so `getUserMedia` may already have the secure context it needs on a
phone — worth testing before designing anything, because if it holds this is a
mobile-shaped record view and nothing more. No sync, no cloud, no second store.

**Cost:** unknown until tested; possibly very small.

### Quick capture

A global hotkey that starts an audio entry with no navigation and no view.
Complements the wake word for when speaking aloud is not an option.

### Time capsule

Record an entry addressed to a future date; it surfaces then. The scheduling
already exists in pins.

---

## Recall

The corpus is worth exactly what can be got back out of it.

### Temporal contrast

"What did I think about this six months ago?" Retrieve both eras and contrast
them. This is the payoff of a longitudinal private corpus and it is unavailable
to anyone who has not been keeping one.

### The supercut

Word-level timestamps are already stored per entry. That is enough to cut every
moment a topic was discussed into a single sequence — a few minutes of one
person's thinking on one subject across a year, assembled by ffmpeg from data
already on disk.

### Transcript scrubbing

Click a word, the media seeks there. The timestamps exist; this is table stakes
and currently missing.

### Prep me for X

Before a meeting or a call, pull everything ever said about a person or project
into a briefing. High practical value, no new infrastructure — retrieval plus a
prompt.

### People

Extract the people who recur, with when they last came up. Enables the quiet and
genuinely useful observation: *you have not mentioned this person in four
months.*

### Saved searches

A query that persists as a view and stays current, rather than being retyped.

---

## The system knowing you better

### Gap-driven interview

**Picked.** The feedback tool can already report where its understanding is thin.
The extension is for the system to *act* on that: notice a gap and ask.

> You mention this person often and I do not know who they are.

It gets better at knowing you by asking, which is what a person would do. The
constraint is rate — this must feel like curiosity, not an intake form. One
question, at a natural moment, easily deflected, never repeated if declined.

### Overnight reflection

**Picked.** The vLLM cluster is idle between midnight and morning. Every hosted
journaling product is limited by per-user inference cost; this hardware is
already paid for.

A nightly pass can do what no realtime agent can afford: read across the whole
corpus rather than the top-k retrieved chunks. Find where a position changed
without being noticed. Notice a thread reopened four times and never closed.
Surface the question being circled and never asked.

Delivery through the existing nudge path, as a morning briefing. The risk is
producing a wall of text nobody reads — it should be short, specific, and
willing to say nothing on a quiet night.

### Correction loop

When the assistant says something wrong about you, saying so should durably fix
the derived fact. Right now facts flow one way, out of the indexer, with no
channel back. Without this the profile can only drift.

### Citations

When the assistant makes a claim about you, it should be able to name the
entries it drew from. Without this there is no way to distinguish recall from
invention — which matters more here than in a general assistant, because the
subject is a person's own history and they will believe it.

Probably the single most important trust feature on this list.

### Confidence in the understanding view

Distinguish a fact stated repeatedly and deliberately from one inferred from a
single offhand remark. Both currently look identical.

---

## Trust and control

A private system's real currency. These are unglamorous and they are what make
"private" a fact rather than a claim.

### Export everything

The whole corpus as markdown plus media, portable and readable without this
software. The feature that makes the privacy claim testable.

### Forget properly

Deleting an entry should delete what was derived from it — embeddings, profile
facts, concepts, pins. As it stands the system would keep *knowing* something
after its source was deleted, which is the opposite of what deleting means. This
is closer to a defect than a feature.

### What left this machine

An honest panel: what was sent to ElevenLabs, what was sent to OpenAI, when, and
how much. The architecture already keeps idle listening local — this makes that
visible instead of merely true.

### Panic

One gesture halts capture, indexing and all outbound calls.

---

## Agents

### Standing orders

*Watch for X and tell me when it changes.* Turns one-shot dispatch into a
persistent capability. The queue exists; this needs recurrence and change
detection so it reports on news rather than on schedule.

### MomentOS as an MCP server

Already noted in the session log's *what's left*. The direction that makes this
the substrate rather than one more client.

### The `act` tier

Agents that may change things, behind spoken confirmation. Deliberately
unimplemented rather than present-and-disabled.

---

## Interaction

### Just listen

Ten minutes uninterrupted, no turn-taking, structure offered only at the end.
Every conversational agent interjects; one that will shut up on request is
genuinely differentiated — and `turn_timeout` was already fought over for
exactly this reason.

### Speaker verification

A small local embedding model so the wake word answers to one voice. Strictly
better than a passphrase, and what makes always-on defensible in a room with
other people in it.

### Command palette

The keyboard equivalent of the wake word, sharing one verb table with the voice
grammar so both stay in step. See the UI draft.

---

## Deliberately not doing

Two obvious ideas that repeat mistakes this project has already made and
corrected.

**Commitment tracking** — detecting *"I should call my mother"* and following up
unprompted — is one degree from the nagging that was already removed. The line
between useful and insufferable is whether the loop was opened at the user's
request.

**Ambient affect analysis** — speech rate, energy and expression over time — is
technically clean and never leaves the machine, and is still the feature most
likely to feel like being watched by one's own house. Only ever opt-in per
entry, never ambient.

The general rule, learned the hard way when every conversation was being
recorded by default: **anything the system does unasked needs a far higher bar
than anything it does on request.**

---

## Operational

- **Backup and restore** for Postgres and MinIO together. Derived data can be
  rebuilt; recordings cannot.
- **Memory ceiling management.** Whisper already has to be freed before Ollama
  is called. Anything new that wants a model at inference time has to be placed
  against that budget deliberately rather than discovered at runtime.
