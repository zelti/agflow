// Antigravity (`agy acp`).

import { execFile } from "node:child_process";
import { isObject, str } from "../acp.ts";
import { AGENTS } from "../../shared/agents.ts";
import { AgyQuotaReader } from "../quota.ts";
import { kitHome } from "../../shared/kit.ts";
import type { AgentDriver } from "./driver.ts";

const reader = new AgyQuotaReader();

/**
 * Folders a session needs besides its own: Antigravity runs the commands of its Claude models in a sandbox that only
 * sees the workspace, so a session in a ticket's worktree also gets the main checkout (where the worktree's git
 * data lives) and the installed kit (.agflow/crew runs from there).
 */
export function workspaceDirs(cwd: string | undefined): string[] {
  if (!cwd) return [];
  const main = cwd.includes("/.worktrees/") ? cwd.slice(0, cwd.indexOf("/.worktrees/")) : undefined;
  return [...(main ? [main] : []), kitHome()];
}

export const agyDriver: AgentDriver = {
  ...AGENTS.agy,
  command(cwd) {
    // AGFLOW_AGY_ACP replaces the whole command (tests use a fake agent).
    const override = process.env.AGFLOW_AGY_ACP;
    if (override) return { command: override, args: [] };
    return { command: "agy", args: ["acp", ...workspaceDirs(cwd).flatMap((dir) => ["--add-dir", dir])] };
  },
  // ACP sessions start in mode "default" whatever the user's settings say, so the mode is always set. Read-only
  // sessions stay in "default": the user's auto settings may let the agent act without asking, so the daemon sets
  // AGFLOW_READ_ONLY=1 and the project's command guard enforces read-only from inside the agent.
  modeFor: (writes) => (writes ? "auto" : "default"),
  async applyModel(connection, sessionId, opened, choice) {
    // Antigravity model ids carry the effort (gemini-4-hydrogen-medium); check it exists before setting it.
    const models = isObject(opened) && isObject(opened.models) ? opened.models.availableModels : undefined;
    const ids = Array.isArray(models) ? models.map((m) => (isObject(m) ? str(m.modelId) : undefined)) : [];
    if (ids.length && !ids.includes(choice.model)) {
      throw new Error(`Antigravity has no model ${choice.model}; available: ${ids.join(", ")}`);
    }
    await connection.request("session/set_model", { sessionId, modelId: choice.model });
  },
  closeBeforeReload: true,
  readOnlyNeedsGuard: true,
  readQuota: () => reader.readAgy(),
  // `agy login --status` exits 0 when signed in, 1 otherwise, and never opens the OAuth flow.
  signedIn: () =>
    process.env.AGFLOW_AGY_ACP
      ? Promise.resolve(true)
      : // A busy PC can make the check time out: that is no sign of a lost login, so it counts as signed in.
        new Promise((done) => execFile("agy", ["login", "--status"], { timeout: 30_000 }, (error) => done(!error || !!error.killed))),
};
