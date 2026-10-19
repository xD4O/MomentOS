import { VIEW_LIST } from "@/lib/views";
import { createHash } from "node:crypto";
import { db, USER_ID } from "@/lib/db";

/**
 * Server-side ElevenLabs client.
 *
 * The API key never leaves this process: voice lists and previews are proxied
 * through our own routes, and the browser only ever receives the short-lived
 * conversation token minted for a single live session. Same contract the
 * OpenAI key already has in api/agent/session.
 */

export const EL_API = "https://api.elevenlabs.io";

// Two different domains, and they do NOT accept the same ids. The agent
// endpoint rejects the _v2_5 models outright for English agents ("English
// Agents must use turbo or flash v2"), while plain /text-to-speech takes them
// happily. Flash is the low-latency choice for a live conversation;
// multilingual_v2 is the higher-fidelity one worth the latency on a recap.
export const DEFAULT_AGENT_MODEL = "eleven_flash_v2";
export const DEFAULT_TTS_MODEL = "eleven_multilingual_v2";

/**
 * Agent models the API will actually accept, keyed by what might be stored.
 * A _v2_5 id saved before this was understood would otherwise dead-end on a
 * 400 that the Settings dropdown cannot clear, so it is healed on read.
 */
const AGENT_MODEL_ALIASES: Record<string, string> = {
  eleven_flash_v2_5: "eleven_flash_v2",
  eleven_turbo_v2_5: "eleven_turbo_v2",
};

export function normalizeAgentModel(model: string): string {
  return AGENT_MODEL_ALIASES[model] ?? model;
}

export type ElevenConfig = {
  key: string | null;
  voiceId: string | null;
  model: string;
  agentId: string | null;
  stability: number;
  similarity: number;
  speed: number;
};

/** Per-user overrides live in users.settings; .env values are the fallback. */
export async function elevenConfig(): Promise<ElevenConfig> {
  const { rows } = await db.query(
    `SELECT settings->>'eleven_key'        AS key,
            settings->>'eleven_voice'      AS voice,
            settings->>'eleven_model'      AS model,
            settings->>'eleven_agent_id'   AS agent_id,
            settings->>'eleven_stability'  AS stability,
            settings->>'eleven_similarity' AS similarity,
            settings->>'eleven_speed'      AS speed
     FROM users WHERE id = $1`,
    [USER_ID]
  );
  const s = rows[0] ?? {};
  const num = (v: string | null, fallback: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  };
  return {
    key: s.key || process.env.ELEVENLABS_API_KEY || null,
    voiceId: s.voice || process.env.ELEVENLABS_VOICE_ID || null,
    model: normalizeAgentModel(
      s.model || process.env.ELEVENLABS_MODEL || DEFAULT_AGENT_MODEL
    ),
    agentId: s.agent_id || process.env.ELEVENLABS_AGENT_ID || null,
    stability: num(s.stability, 0.5),
    similarity: num(s.similarity, 0.75),
    speed: num(s.speed, 1.0),
  };
}

/** Which realtime provider the live agent should use. */
export async function voiceProvider(): Promise<"openai" | "elevenlabs"> {
  const { rows } = await db.query(
    `SELECT settings->>'voice_provider' AS p FROM users WHERE id = $1`,
    [USER_ID]
  );
  const p = rows[0]?.p || process.env.VOICE_PROVIDER || "openai";
  return p === "elevenlabs" ? "elevenlabs" : "openai";
}

class ElevenError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function el(
  key: string,
  path: string,
  init: RequestInit = {}
): Promise<Response> {
  const res = await fetch(`${EL_API}${path}`, {
    ...init,
    headers: {
      "xi-api-key": key,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    /**
     * Legacy keys stopped working part-way through August 2026 — a key that
     * had been answering 200 for weeks began returning this on every endpoint,
     * with nothing changed at this end. It surfaces as a 400 rather than a
     * 401, so it never hit the plain-English path below and arrived in the UI
     * as raw JSON next to an unexplained mint failure.
     */
    if (detail.includes("invalid_api_key_prefix") || detail.includes("must start with 'sk_'"))
      throw new ElevenError(
        res.status,
        "This ElevenLabs key is in the old format. ElevenLabs now only accepts keys beginning \"sk_\" — create a new one at elevenlabs.io under Profile → API Keys and paste it in above. Nothing else here needs changing."
      );
    // 401 is the next most common failure and deserves a plain-English hint
    throw new ElevenError(
      res.status,
      res.status === 401
        ? "ElevenLabs rejected the API key."
        : `ElevenLabs ${res.status}: ${detail.slice(0, 300)}`
    );
  }
  return res;
}

export type Voice = {
  voice_id: string;
  name: string;
  category: string | null;
  labels: Record<string, string> | null;
  preview_url: string | null;
  description: string | null;
};

/**
 * The account's voices. Paginates to completion — a cloned-voice-heavy account
 * can run past the 100/page cap, and a voice missing from the picker looks
 * exactly like a bug.
 */
export async function listVoices(key: string): Promise<Voice[]> {
  const out: Voice[] = [];
  let token: string | null = null;
  for (let page = 0; page < 20; page++) {
    const qs = new URLSearchParams({ page_size: "100" });
    if (token) qs.set("next_page_token", token);
    const res = await el(key, `/v2/voices?${qs}`);
    const data = await res.json();
    for (const v of data.voices ?? []) {
      out.push({
        voice_id: v.voice_id,
        name: v.name,
        category: v.category ?? null,
        labels: v.labels ?? null,
        preview_url: v.preview_url ?? null,
        description: v.description ?? null,
      });
    }
    if (!data.has_more || !data.next_page_token) break;
    token = data.next_page_token;
  }
  return out;
}

/**
 * Resolve a single voice id to its metadata. Used to put a name against an id
 * pasted straight into Settings, including voices that were never in the
 * account library and so never appear in listVoices().
 *
 * ElevenLabs remaps legacy public ids onto the account's own instance of that
 * voice, so the id it echoes back is often NOT the one asked for — and that
 * echoed id 404s if you look it up again. Both synthesize fine, but only the
 * id the caller supplied round-trips, so that is the one kept as the identity;
 * the remapped one is reported separately.
 */
export async function getVoice(
  key: string,
  voiceId: string
): Promise<Voice & { canonical_id: string | null }> {
  const res = await el(key, `/v1/voices/${encodeURIComponent(voiceId)}`);
  const v = await res.json();
  return {
    voice_id: voiceId,
    canonical_id: v.voice_id && v.voice_id !== voiceId ? v.voice_id : null,
    name: v.name,
    category: v.category ?? null,
    labels: v.labels ?? null,
    preview_url: v.preview_url ?? null,
    description: v.description ?? null,
  };
}

/** Non-streaming TTS. Returns the raw audio bytes. */
export async function speak(
  key: string,
  voiceId: string,
  text: string,
  opts: { model?: string; stability?: number; similarity?: number; speed?: number } = {}
): Promise<ArrayBuffer> {
  const res = await el(key, `/v1/text-to-speech/${encodeURIComponent(voiceId)}`, {
    method: "POST",
    body: JSON.stringify({
      text,
      model_id: opts.model ?? DEFAULT_TTS_MODEL,
      voice_settings: {
        stability: opts.stability ?? 0.5,
        similarity_boost: opts.similarity ?? 0.75,
        speed: opts.speed ?? 1.0,
      },
    }),
  });
  return res.arrayBuffer();
}

/**
 * Mint a WebRTC session token for a live conversation. Short-lived and scoped
 * to one conversation, so it is safe to hand to the browser.
 */
export async function conversationToken(
  key: string,
  agentId: string
): Promise<{ token: string; conversationId: string | null }> {
  const res = await el(
    key,
    `/v1/convai/conversation/token?agent_id=${encodeURIComponent(agentId)}`
  );
  const data = await res.json();
  return { token: data.token, conversationId: data.conversation_id ?? null };
}

/**
 * Client tools the agent may call. Unlike OpenAI's Realtime API, these cannot
 * be supplied per-conversation — they are part of the agent definition, which
 * is why provisioning is a first-class action rather than dashboard homework.
 * The browser executes them and returns the result (see LiveConsole).
 */
// `parameters` is a JSON Schema object here — not the array of parameter
// descriptors the docs show, which the API rejects with a 422.
const CLIENT_TOOLS = [
  {
    type: "client",
    name: "search_journal",
    description:
      "Search the journaler's past entries (semantic + keyword). Returns matching transcript moments with SOL day, entry title, and timestamp. Use before referencing the past.",
    expects_response: true,
    response_timeout_secs: 15,
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "what to look for" },
      },
      required: ["query"],
    },
  },
  {
    type: "client",
    name: "create_pin",
    description:
      "Pin a reminder or note for the journaler. Use whenever they ask to remember, note, or be reminded of something. Confirm aloud after pinning.",
    expects_response: true,
    response_timeout_secs: 15,
    parameters: {
      type: "object",
      properties: {
        text: { type: "string", description: "what to pin, in their words" },
        due: {
          type: "string",
          description:
            "due date YYYY-MM-DD if time-bound, resolved from today; omit for undated notes",
        },
      },
      required: ["text"],
    },
  },
  {
    type: "client",
    name: "open_entry",
    description:
      "Open a specific journal entry on screen. Use the entry_id from a search_journal or read_calendar result \u2014 never invent one. Optionally jump to a moment with atSeconds.",
    expects_response: true,
    response_timeout_secs: 15,
    parameters: {
      type: "object",
      properties: {
        entryId: { type: "string", description: "the entry_id from a previous result" },
        atSeconds: { type: "string", description: "optional: seconds into the recording to jump to" }
      },
      required: ["entryId"],
    },
  },
  {
    type: "client",
    name: "read_calendar",
    description:
      "What the journal holds around a date: entries logged, the day's summary, and reminders due. Pass date=YYYY-MM-DD for one day, which also selects it on the calendar. Pass month=YYYY-MM to turn to a different month without selecting a day. Omit both for today plus the last fortnight and anything due or overdue.",
    expects_response: true,
    response_timeout_secs: 15,
    parameters: {
      type: "object",
      properties: {
        date: { type: "string", description: "YYYY-MM-DD; omit for a near-term overview" }
      },
      required: [],
    },
  },
  {
    type: "client",
    name: "review_understanding",
    description:
      "An honest audit of how well you know this journaler: which parts of their profile are well covered and which are empty, open threads, life-story progress, what they return to often, what they mentioned once and never again, how often they log, and their mood spread. Call this whenever they ask what you know about them, where the gaps are, or how they are doing \u2014 never answer that from impression.",
    expects_response: true,
    response_timeout_secs: 15,
    parameters: { type: "object", properties: {}, required: [] },
  },
  {
    type: "client",
    name: "log_conversation",
    description:
      "Turn on saving this conversation as a journal entry. Off by default \u2014 talking to you is not journaling, and not every exchange belongs in the archive. Call it with keep=true when they say to log, record, save or journal this conversation, and keep=false to stop. Confirm briefly either way.",
    expects_response: true,
    response_timeout_secs: 10,
    parameters: {
      type: "object",
      properties: {
        keep: { type: "boolean", description: "true to save, false to stop" }
      },
      required: ["keep"],
    },
  },
  {
    type: "client",
    name: "list_pins",
    description:
      "The journaler's reminders and notes, with ids. Call this before acting on any of them \u2014 never invent an id. Active only by default; pass includeClosed to see completed and dismissed ones too.",
    expects_response: true,
    response_timeout_secs: 15,
    parameters: {
      type: "object",
      properties: {
        includeClosed: { type: "boolean", description: "true to include done and dismissed" }
      },
      required: [],
    },
  },
  {
    type: "client",
    name: "update_pin",
    description:
      "Resolve, dismiss, reopen, reschedule or delete a reminder. action=done when they say it is finished or handled; dismissed when it no longer matters; active to reopen; delete to remove it entirely. Pass due=YYYY-MM-DD to move it, or an empty string to clear the date. Deleting is not the same as completing \u2014 prefer done unless they clearly want it gone.",
    expects_response: true,
    response_timeout_secs: 15,
    parameters: {
      type: "object",
      properties: {
        pinId: { type: "string", description: "the id from list_pins" },
        action: { type: "string", description: "done, dismissed, active or delete" },
        due: { type: "string", description: "YYYY-MM-DD to reschedule, empty to clear" }
      },
      required: ["pinId"],
    },
  },
  {
    type: "client",
    name: "lock_console",
    description:
      "Lock the console or switch the microphone off. mode=lock requires the unlock phrase to resume and ends the call; mode=disarm releases the microphone entirely. Use when they say to lock the page or screen, or to turn the voice agent off. Confirm in a few words before calling \u2014 it ends the conversation.",
    expects_response: true,
    response_timeout_secs: 15,
    parameters: {
      type: "object",
      properties: {
        mode: { type: "string", description: "lock or disarm" }
      },
      required: ["mode"],
    },
  },
  {
    type: "client",
    name: "ask_agent",
    description:
      "Hand a question to a coding agent running on this machine — for anything outside the journal: the web, the filesystem, code, or what another agent has been doing. Returns immediately with a ticket, NOT an answer; say briefly that you're checking, then keep talking. The answer arrives on its own and you will be told. Never invent the answer while waiting. Use this to ASK an agent a question. It does NOT open anything: \"open a Hermes terminal\", \"start a Claude Code session\" and \"new codex\" are open_terminal, not this. Set follow_up to true when the question continues the last answer (\"and tomorrow?\", \"what about the other one?\"): it goes back to the agent that answered, which still has the earlier exchange. Leave it off for a new topic.",
    expects_response: true,
    response_timeout_secs: 15,
    parameters: {
      type: "object",
      properties: {
        agent: {
          type: "string",
          description: "which agent to ask; use one listed as enabled",
        },
        question: {
          type: "string",
          description:
            "the question, self-contained — the agent has no journal context",
        },
        follow_up: {
          type: "boolean",
          description:
            "true to continue the previous answer's conversation with the same agent",
        },
      },
      required: ["agent", "question"],
    },
  },
  {
    type: "client",
    name: "open_terminal",
    description: "Open the terminal view, start a new session, or attach to one. Use kind to start a session: \"claude\" for Claude Code, \"codex\", \"hermes\", or \"shell\". With no arguments it opens the view and returns the sessions already running, which is how you find a sessionId. This is how a session with an agent is STARTED — \"open a Hermes terminal\", \"start Claude Code\", \"new codex session\" all come here rather than to ask_agent, which only asks a question.",
    expects_response: true,
    response_timeout_secs: 15,
    parameters: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          description: "claude | codex | hermes | shell — start a new session of this type",
        },
        sessionId: { type: "string", description: "attach to an existing session" },
      },
    },
  },
  {
    type: "client",
    name: "terminal_type",
    description: "Type into a terminal session. Targets the session on screen unless sessionId is given. Set submit true to press Enter as well — in a shell that is the difference between showing a command and running it.",
    expects_response: true,
    response_timeout_secs: 10,
    parameters: {
      type: "object",
      properties: {
        text: { type: "string", description: "exactly what to type" },
        submit: { type: "boolean", description: "press Enter after typing" },
        sessionId: { type: "string", description: "which session, if not the one on screen" },
      },
      required: ["text"],
    },
  },
  {
    type: "client",
    name: "terminal_choose",
    description: "Answer a question an agent in the terminal is asking with a list of options \u2014 \"Do you trust this folder?\", \"Do you want to make this edit?\", update prompts. Pass what they said (\"yes\", \"trust it\", \"no\", \"the second one\", or the option's words); the matching option is highlighted and confirmed. Use this, never terminal_type, for those menus: typing \"yes\" and pressing Enter confirms whatever is highlighted, which is often \"No, exit\" and closes the session. If nothing matches clearly it confirms nothing and returns the options \u2014 read them out and ask.",
    expects_response: true,
    response_timeout_secs: 10,
    parameters: {
      type: "object",
      properties: {
        answer: { type: "string", description: "what they said — yes, no, trust it, the second one, or the option's words" },
        sessionId: { type: "string", description: "which session, if not the one on screen" },
      },
      required: ["answer"],
    },
  },
  {
    type: "client",
    name: "read_terminal",
    description: "Read what is on a terminal session's screen right now, and any options it is waiting on. Use it when they ask what it says or what it is asking, or before answering for them when you are unsure what it wants. Targets the session on screen unless sessionId is given.",
    expects_response: true,
    response_timeout_secs: 10,
    parameters: {
      type: "object",
      properties: {
        sessionId: { type: "string", description: "which session, if not the one on screen" },
      },
    },
  },
  {
    type: "client",
    name: "rename_terminal",
    description: "Rename a terminal session so it is easier to identify. Targets the session on screen unless sessionId is given — use open_terminal with no arguments first if you need the id of a different one.",
    expects_response: true,
    response_timeout_secs: 10,
    parameters: {
      type: "object",
      properties: {
        label: { type: "string", description: "the new name" },
        sessionId: { type: "string", description: "which session, if not the one on screen" },
      },
      required: ["label"],
    },
  },
  {
    type: "client",
    name: "show_view",
    description:
      "Open a view in the console for the journaler. Use it whenever they ask to see, open, go to, or pull up part of the journal, and before answering a question the view itself answers better. Views: " + VIEW_LIST,
    expects_response: true,
    response_timeout_secs: 10,
    parameters: {
      type: "object",
      properties: {
        view: { type: "string", description: "which view to open" },
        month: {
          type: "string",
          description:
            "Calendar only. Which month to show: \"YYYY-MM\", a month name, or \"previous\"/\"next\" relative to the month already on screen.",
        },
      },
      required: ["view"],
    },
  },
];

/**
 * Create the Memento agent in the user's ElevenLabs account.
 *
 * Everything that makes the agent *Memento* — the prompt built from the
 * journal, the voice — is sent per-conversation as an override, so this
 * provisions a deliberately bare shell plus the tools. Overrides are disabled
 * by default on new agents, hence the explicit client_overrides block: without
 * it ElevenLabs silently ignores the prompt we send and the agent answers as a
 * generic assistant.
 */
export async function provisionAgent(
  key: string,
  voiceId: string | null,
  model: string
): Promise<string> {
  const res = await el(key, "/v1/convai/agents/create", {
    method: "POST",
    body: JSON.stringify({
      name: "Memento",
      conversation_config: {
        agent: {
          prompt: {
            prompt:
              "You are Memento, a voice journaling companion. Your full instructions are supplied per-conversation.",
            tools: CLIENT_TOOLS,
          },
          first_message: "",
          language: "en",
        },
        tts: {
          ...(voiceId ? { voice_id: voiceId } : {}),
          model_id: model,
        },
        // The default 7s turn timeout makes the assistant ask "are you still
        // there?" every few seconds of quiet — unbearable while a dispatched
        // agent is thinking for half a minute, and wrong for a journal, where
        // a long pause is usually someone deciding what to say.
        turn: {
          turn_timeout: 45,
          soft_timeout_config: { timeout_seconds: -1 },
        },
      },
      // NB: the key is `overrides.conversation_config_override`, not
      // `client_overrides`. The wrong key is accepted with a 200 and then
      // silently ignored, leaving every flag false — which shows up much later
      // as the agent answering as a generic assistant instead of as Memento.
      platform_settings: {
        overrides: {
          conversation_config_override: {
            agent: {
              prompt: { prompt: true },
              first_message: true,
              language: true,
            },
            tts: {
              voice_id: true,
              model_id: true,
              stability: true,
              similarity_boost: true,
              speed: true,
            },
          },
        },
      },
    }),
  });
  const data = await res.json();
  const id = data.agent_id ?? data.agentId;
  if (!id) throw new ElevenError(502, "ElevenLabs did not return an agent_id.");
  return id;
}

/**
 * Changes whenever the tool definitions do. Stored after a sync, so the next
 * session knows whether the agent in the account is out of date.
 */
export const TOOLS_FINGERPRINT = createHash("sha256")
  .update(JSON.stringify(CLIENT_TOOLS))
  .digest("hex")
  .slice(0, 16);

/**
 * Bring an existing agent's tools up to date, in place.
 *
 * Tools are registered when the agent is provisioned and never again, so every
 * change since — a new tool, a corrected description — stayed invisible to
 * ElevenLabs unless someone remembered to re-provision. Re-provisioning is
 * worse than it sounds: it creates a brand-new agent and leaves the old one in
 * the account.
 *
 * ElevenLabs stores each tool as its own record and the agent holds their ids,
 * so this updates each record by name, creates any that are missing, and
 * repoints the agent only if the set of ids actually changed.
 */
export async function syncAgentTools(key: string, agentId: string): Promise<void> {
  const agent = await (await el(key, `/v1/convai/agents/${agentId}`)).json();
  const ids: string[] = agent?.conversation_config?.agent?.prompt?.tool_ids ?? [];

  const byName = new Map<string, string>();
  for (const id of ids) {
    const t = await (await el(key, `/v1/convai/tools/${id}`)).json();
    if (t?.tool_config?.name) byName.set(t.tool_config.name, id);
  }

  const next: string[] = [];
  for (const def of CLIENT_TOOLS) {
    const id = byName.get(def.name);
    if (id) {
      await el(key, `/v1/convai/tools/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ tool_config: def }),
      });
      next.push(id);
    } else {
      const made = await (
        await el(key, "/v1/convai/tools", {
          method: "POST",
          body: JSON.stringify({ tool_config: def }),
        })
      ).json();
      if (made?.id) next.push(made.id);
    }
  }

  const unchanged = next.length === ids.length && next.every((i) => ids.includes(i));
  if (!unchanged)
    await el(key, `/v1/convai/agents/${agentId}`, {
      method: "PATCH",
      body: JSON.stringify({
        conversation_config: { agent: { prompt: { tool_ids: next } } },
      }),
    });
}

export { ElevenError };
