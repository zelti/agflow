// How to start each agent over ACP and put it in the right mode and model for a role.

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AgentKind, Role } from "../shared/types.ts";

export interface AgentProfile {
  kind: AgentKind;
  command: string;
  args: string[];
  /** The ACP mode id to set for each role, right after session/new. */
  modeFor(role: Role): string;
  /** How this agent selects a model: session/set_model, or a config option named "model". */
  modelMethod: "set_model" | "config_option";
}

/**
 * Antigravity. ACP sessions start in mode "default" whatever the user's settings say, so the mode is always set.
 * Read-only roles stay in "default", and the daemon sets AGFLOW_READ_ONLY=1: the user's auto settings may let the
 * agent act without asking, so agflow's command guard (1.5.0+) enforces read-only from inside the agent.
 */
function agy(): AgentProfile {
  // AGFLOW_AGY_ACP replaces the whole command (tests use a fake agent).
  const override = process.env.AGFLOW_AGY_ACP;
  return {
    kind: "agy",
    command: override ?? "agy",
    args: override ? [] : ["acp"],
    modeFor: (role) => (role === "chat" || role === "planner" ? "default" : "auto"),
    modelMethod: "set_model",
  };
}

/** Where claude-agent-acp is, or undefined. Order: AGFLOW_CLAUDE_ACP, PATH, the checkout's node_modules. */
export function claudeAcpPath(): string | undefined {
  const override = process.env.AGFLOW_CLAUDE_ACP;
  if (override) return override;
  const onPath = Bun.which("claude-agent-acp");
  if (onPath) return onPath;
  // A checkout: the adapter is a dependency of the app package, next to the sources or to app/dist/agflow.
  const candidates = [
    join(import.meta.dir, "..", "..", "node_modules", ".bin", "claude-agent-acp"),
    join(process.execPath, "..", "..", "node_modules", ".bin", "claude-agent-acp"),
  ];
  return candidates.find((path) => existsSync(path));
}

function claudeCommand(): { command: string; args: string[] } {
  const path = claudeAcpPath();
  if (!path) {
    throw new Error(
      "claude-agent-acp not found: install it (pnpm add -g @agentclientprotocol/claude-agent-acp) or set AGFLOW_CLAUDE_ACP",
    );
  }
  return { command: path, args: [] };
}

function claude(): AgentProfile {
  const { command, args } = claudeCommand();
  return {
    kind: "claude",
    command,
    args,
    modeFor: (role) => (role === "chat" || role === "planner" ? "plan" : "auto"),
    modelMethod: "config_option",
  };
}

export function agentProfile(kind: AgentKind): AgentProfile {
  return kind === "agy" ? agy() : claude();
}
