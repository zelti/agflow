// What each agent is, as data: name, quota pools, models, how to reopen a conversation in its own app.
// Pure (no Node or Bun imports), so the daemon, the CLI and the web app all use it. How the daemon drives each
// agent over ACP lives in daemon/agents/. A new agent is one entry here and one driver there.

import type { AgentKind, Pool } from "./types.ts";

export interface GuardDecision {
  decision: "allow" | "deny" | "force_ask";
  reason?: string;
}

/** How a Stop hook answers: let the agent stop, or keep it working with a reason. */
export interface StopReply {
  stdout?: string;
  stderr?: string;
  exitCode: number;
}

export interface ModelOption {
  /** The id the agent expects. */
  id: string;
  /** Short name for the panel, e.g. "Neon". */
  label: string;
}

export interface AgentInfo {
  kind: AgentKind;
  /** Full name, e.g. "Claude Code". */
  label: string;
  /** Short name for tight places, e.g. "Claude". */
  shortLabel: string;
  /** First part of a ticket session's name, as core/lib.sh builds it: <prefix>-<4 chars of the id>-t<ticket>. */
  sessionPrefix: string;
  /** The quota pools this agent can spend. */
  pools: readonly Pool[];
  /** Model used when the agent is picked without one. */
  defaultModel: string;
  /** Models offered when the user picks one, cheapest first. */
  models: readonly ModelOption[];
  /** The pool a model spends. */
  poolOf(model: string): Pool;
  /** The shell command that reopens a conversation in the agent's own app. */
  resumeCommand(cwd: string, acpSessionId: string): string;
  /** Formats a PreToolUse guard decision into the JSON protocol this agent expects on stdout. */
  formatGuardReply(result: GuardDecision): string;
  /** Answers the Stop hook: undefined lets the agent stop, a reason keeps it working. */
  formatStopReply(keepWorking?: string): StopReply;
}

export const AGENTS: Record<AgentKind, AgentInfo> = {
  agy: {
    kind: "agy",
    label: "Antigravity",
    shortLabel: "Antigravity",
    sessionPrefix: "antigravity",
    pools: ["agy:gemini", "agy:claude"],
    defaultModel: "gemini-4-hydrogen-medium",
    models: [
      { id: "gemini-4-hydrogen-medium", label: "Hydrogen" },
      { id: "gemini-4-neon-medium", label: "Neon" },
      { id: "claude-opus-5-5-medium", label: "Opus" },
    ],
    // Claude models inside Antigravity spend Antigravity's own Claude quota.
    poolOf: (model) => (model.startsWith("claude-") ? "agy:claude" : "agy:gemini"),
    resumeCommand: (cwd, id) => `cd ${cwd} && agy --conversation ${id}`,
    formatGuardReply: (result) =>
      JSON.stringify(result.reason ? { decision: result.decision, reason: result.reason } : { decision: result.decision }),
    // Always exit 0; the decision goes in JSON on stdout.
    formatStopReply: (reason) => ({
      stdout: `${JSON.stringify(reason === undefined ? { decision: "stop" } : { decision: "continue", reason })}\n`,
      exitCode: 0,
    }),
  },
  claude: {
    kind: "claude",
    label: "Claude Code",
    shortLabel: "Claude",
    sessionPrefix: "claude",
    pools: ["claude-code"],
    defaultModel: "sonnet",
    models: [
      { id: "haiku", label: "Haiku" },
      { id: "sonnet", label: "Sonnet" },
      { id: "opus", label: "Opus" },
    ],
    poolOf: () => "claude-code",
    resumeCommand: (cwd, id) => `cd ${cwd} && claude --resume ${id}`,
    formatGuardReply: (result) => {
      const permissionDecision = result.decision === "force_ask" ? "ask" : result.decision;
      return JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision,
          ...(result.reason ? { permissionDecisionReason: result.reason } : {}),
        },
      });
    },
    // exit 0 lets it stop; exit 2 with the reason on stderr keeps it working.
    formatStopReply: (reason) => (reason === undefined ? { exitCode: 0 } : { stderr: `${reason}\n`, exitCode: 2 }),
  },
};

/** A model id as people read it: "gemini-4-neon-medium" → "Neon medium", "claude-opus-5-5-high" → "Opus high". */
export function modelLabel(model: string): string {
  const named = /^(?:gemini-\d+-)?([a-z]+)(?:-\d+(?:-\d+)?)?(?:-(low|medium|high|xhigh))?$/i.exec(model.replace(/^claude-/, ""));
  if (!named?.[1]) return model;
  const name = named[1].charAt(0).toUpperCase() + named[1].slice(1);
  return named[2] ? `${name} ${named[2]}` : name;
}

export function agentInfo(kind: AgentKind): AgentInfo {
  return AGENTS[kind];
}
