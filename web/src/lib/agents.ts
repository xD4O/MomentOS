import { db, USER_ID } from "@/lib/db";

/**
 * The agent registry.
 *
 * Every platform is a row here rather than a branch in code, so adding one is
 * configuration. Two transports exist because the platforms genuinely differ:
 * Codex and Hermes expose a task endpoint over MCP, while Claude Code's
 * `mcp serve` exposes its raw tools (Bash, Read, Write) rather than anything
 * that runs a task — connecting to that would make MomentOS the agent loop.
 * Its first-class task path is headless `-p`, so `cli` is not a fallback, it is
 * the correct transport for that platform.
 *
 * This build ships `cli` for all three: it needs no extra dependency and every
 * platform supports it. `mcp` is the later optimisation — it buys warm
 * sessions and thread continuity, not new capability.
 */

export type Tier = "off" | "ask";

export type AgentDef = {
  id: string;
  label: string;
  /** how a dispatch is delivered */
  kind: "cli";
  /** argv template; {prompt} is substituted as a single argv element */
  argv: string[];
  /** where the answer lives in the output */
  parse: "claude_json" | "codex_jsonl" | "text";
  /** run from this directory, so agents that expect a repo have one */
  cwd?: string;
  hint: string;
};

export const AGENTS: AgentDef[] = [
  {
    id: "claude_code",
    label: "Claude Code",
    kind: "cli",
    argv: ["claude", "-p", "{prompt}", "--output-format", "json"],
    parse: "claude_json",
    hint: "Headless print mode. `mcp serve` exposes raw tools, not a task endpoint, so this is the task path.",
  },
  {
    id: "codex",
    label: "Codex",
    kind: "cli",
    // stdin must be closed or exec waits on it; the git check is skipped so a
    // question can be asked from anywhere rather than only inside a repo
    argv: [
      "codex", "exec", "{prompt}", "--json",
      "-s", "read-only", "--skip-git-repo-check",
    ],
    parse: "codex_jsonl",
    hint: "Runs read-only. Returns a thread id, so follow-ups can continue the same thread.",
  },
  {
    id: "hermes",
    label: "Hermes",
    kind: "cli",
    argv: ["hermes", "-z", "{prompt}"],
    parse: "text",
    hint: "One-shot mode: prints the reply and nothing else.",
  },
];

export function agentById(id: string): AgentDef | null {
  return AGENTS.find((a) => a.id === id) ?? null;
}

/**
 * Per-agent tier, off unless explicitly enabled.
 *
 * Off by default is the whole security posture: an always-on microphone that
 * can reach a coding agent is a privilege jump, since the voice channel is
 * lower trust than a terminal but would otherwise get equal power. `ask` runs
 * the agent read-only. A writing tier is deliberately absent rather than
 * present-and-disabled, so nothing can enable it by accident.
 */
export async function tiers(): Promise<Record<string, Tier>> {
  const { rows } = await db.query(
    `SELECT settings->'agent_tiers' AS t FROM users WHERE id = $1`,
    [USER_ID]
  );
  const stored = (rows[0]?.t ?? {}) as Record<string, string>;
  const out: Record<string, Tier> = {};
  for (const a of AGENTS) out[a.id] = stored[a.id] === "ask" ? "ask" : "off";
  return out;
}

/**
 * Note the shape of this update: jsonb_set does not create intermediate
 * containers, so writing straight to {agent_tiers,<id>} silently does nothing
 * on a settings row that has no agent_tiers object yet — no error, no row
 * change. The whole object is rebuilt and merged instead.
 */
export async function setTier(id: string, tier: Tier): Promise<void> {
  const { rowCount } = await db.query(
    `UPDATE users
        SET settings = jsonb_set(
              coalesce(settings, '{}'::jsonb),
              ARRAY['agent_tiers'],
              coalesce(settings->'agent_tiers', '{}'::jsonb)
                || jsonb_build_object($1::text, $2::text),
              true)
      WHERE id = $3`,
    [id, tier, USER_ID]
  );
  if (!rowCount) throw new Error("no such user");
}
