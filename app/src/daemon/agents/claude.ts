// Claude Code, through the Agent SDK's ACP adapter (claude-agent-acp).

import { existsSync } from "node:fs";
import { join } from "node:path";
import { AGENTS } from "../../shared/agents.ts";
import { ClaudeUsageReader, fromClaudeQuotaUpdate } from "../quota.ts";
import type { AgentDriver } from "./driver.ts";

/** Where claude-agent-acp is, or undefined. Order: AGFLOW_CLAUDE_ACP, PATH, the checkout's node_modules. */
export function claudeAcpPath(): string | undefined {
  const override = process.env.AGFLOW_CLAUDE_ACP;
  if (override) return override;
  const onPath = Bun.which("claude-agent-acp");
  if (onPath) return onPath;
  // A checkout: the adapter is a dependency of the app package, next to the sources or to app/dist/agflow.
  const candidates = [
    join(import.meta.dir, "..", "..", "..", "node_modules", ".bin", "claude-agent-acp"),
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

const usage = new ClaudeUsageReader();

export const claudeDriver: AgentDriver = {
  ...AGENTS.claude,
  command: claudeCommand,
  // "plan" keeps a read-only session from editing; the daemon's permission gate refuses the rest.
  modeFor: (writes) => (writes ? "auto" : "plan"),
  async applyModel(connection, sessionId, _opened, choice) {
    await connection.request("session/set_config_option", { sessionId, configId: "model", value: choice.model });
    if (choice.effort) await connection.request("session/set_config_option", { sessionId, configId: "effort", value: choice.effort });
  },
  closeBeforeReload: false,
  readOnlyNeedsGuard: false,
  // Polled like Antigravity's (claude -p /usage costs no tokens); a session's pushes still update it in between.
  readQuota: () => usage.read(),
  quotaFromNotification: (method, params) => (method === "quota/status_update" ? fromClaudeQuotaUpdate(params) : undefined),
};
