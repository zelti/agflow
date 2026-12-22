// CLI entry point for `agflow hook guard [agent]`: reads stdin JSON, loads the project's
// protected branches from the project's conf (without executing it), runs decide(), and prints the
// agent-specific JSON reply on stdout (always exit 0, fail-closed on any error).

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { readConfText } from "../daemon/projects.ts";
import { AGENTS } from "../shared/agents.ts";
import { kitConf } from "../shared/kit.ts";
import type { AgentKind } from "../shared/types.ts";
import { decide, type GuardConf } from "./guard.ts";

function resolveAgent(raw: string | undefined): AgentKind {
  if (!raw || raw === "agy" || raw === "antigravity") return "agy";
  if (raw === "claude" || raw === "claude-code") return "claude";
  return "agy";
}

function resolveProjectRoot(event: unknown): string | undefined {
  if (process.env.AF_ROOT) return process.env.AF_ROOT;

  let startDir = process.cwd();
  if (typeof event === "object" && event !== null && "cwd" in event && typeof (event as { cwd?: unknown }).cwd === "string") {
    const cwd = (event as { cwd: string }).cwd.trim();
    if (cwd) startDir = cwd;
  }

  const res = spawnSync("git", ["-C", startDir, "rev-parse", "--path-format=absolute", "--git-common-dir"], {
    encoding: "utf8",
    timeout: 2000,
  });
  const commonDir = res.status === 0 ? res.stdout.trim() : "";
  return commonDir ? dirname(commonDir) : undefined;
}

function loadGuardConf(event: unknown): GuardConf {
  let release = "main";
  let integration = "develop";

  try {
    const root = resolveProjectRoot(event);
    if (root) {
      const confPath = kitConf(root);
      const parsed = readConfText(confPath, readFileSync(confPath, "utf8"));
      if (parsed["RELEASE_BRANCH"]) release = parsed["RELEASE_BRANCH"];
      if (parsed["INTEGRATION_BRANCH"]) integration = parsed["INTEGRATION_BRANCH"];
    }
  } catch {
    // Missing or unreadable conf: fall back to default protected branches.
  }

  return { protectedBranches: [release, integration] };
}

export function runGuardHook(agentArg?: string): number {
  const agent = resolveAgent(agentArg);
  const formatter = AGENTS[agent].formatGuardReply;

  try {
    const input = readFileSync(0, "utf8");
    let event: unknown;
    try {
      event = JSON.parse(input);
    } catch {
      const result = decide(null);
      process.stdout.write(`${formatter(result)}\n`);
      return 0;
    }

    const conf = loadGuardConf(event);
    const result = decide(event, { readOnly: process.env.AGFLOW_READ_ONLY === "1" }, conf);
    process.stdout.write(`${formatter(result)}\n`);
    return 0;
  } catch (error) {
    const name = error instanceof Error ? error.name : "Error";
    process.stdout.write(
      `${formatter({
        decision: "deny",
        reason: `Blocked: the agflow command guard failed (${name}), so it denies the command to be safe. Tell the user.`,
      })}\n`,
    );
    return 0;
  }
}
