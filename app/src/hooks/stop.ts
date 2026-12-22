// `agflow hook stop <agent>`: the Stop hook of Claude Code and Antigravity (kit 2.4: in TypeScript;
// was core/hooks/on-stop.sh, which now forwards here).
//
// Reads the event JSON on stdin. Works out which ticket the conversation is on (from the cwd or,
// failing that, from the last mention of .worktrees/t<n> in the last 2 MB of the transcript) and
// checks it. If the check fails, asks the agent to keep working; after 3 attempts in a row it tells
// the agent to stop fixing and report on the ticket, and the next stop is let through so the agent
// never loops forever. Any error lets the agent stop: the hook must never trap it.

import { spawnSync } from "node:child_process";
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { check, gitPath } from "../kit/check.ts";
import { loadConf } from "../kit/conf.ts";
import { AGENTS, type StopReply } from "../shared/agents.ts";
import type { AgentKind } from "../shared/types.ts";

const MAX_TRIES = 3;

function field(event: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = event[key];
    if (typeof value === "string" && value) return value;
  }
  return "";
}

/** The last .worktrees/t<n> in the last 2 MB of the transcript. */
function ticketFromTranscript(path: string): string | undefined {
  if (!path || !existsSync(path)) return undefined;
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    const length = Math.min(size, 2_000_000);
    const buf = Buffer.alloc(length);
    readSync(fd, buf, 0, length, size - length);
    const all = [...buf.toString("utf8").matchAll(/\.worktrees\/t(\d+)/g)];
    return all.at(-1)?.[1];
  } finally {
    closeSync(fd);
  }
}

/** Decides the reply: undefined lets the agent stop, a string keeps it working. */
export function stopDecision(event: Record<string, unknown>, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const cwd = field(event, "cwd");
  const n = /\/\.worktrees\/t(\d+)(\/|$)/.exec(cwd)?.[1] ?? ticketFromTranscript(field(event, "transcript_path", "transcriptPath"));
  if (!n) return undefined;

  // The project is the agent's: its folder from the event, or the hook's working folder.
  let from = cwd || env.CLAUDE_PROJECT_DIR || process.cwd();
  if (!existsSync(from)) from = process.cwd();
  let root = env.AF_ROOT;
  if (!root) {
    const res = spawnSync("git", ["-C", from, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" });
    root = res.status === 0 ? dirname(res.stdout.trim()) : "";
  }
  if (!root || root === ".") return undefined;
  const dir = join(root, ".worktrees", `t${n}`);
  if (!existsSync(dir)) return undefined;

  const triesFile = gitPath(dir, "check-tries");
  const result = check(loadConf(root, env), n, false, env);
  if (result.ok) {
    rmSync(triesFile, { force: true });
    return undefined;
  }
  let tries = 1;
  try {
    tries = Number(readFileSync(triesFile, "utf8").trim()) + 1 || 1;
  } catch {}
  writeFileSync(triesFile, `${tries}\n`);
  if (tries > MAX_TRIES + 1) {
    rmSync(triesFile, { force: true });
    return undefined;
  }
  if (tries > MAX_TRIES) {
    return `The check of ticket #${n} still fails after ${MAX_TRIES} attempts. Stop fixing: comment on the ticket what fails (.agflow/crew check ${n} shows the details), tell the user, and finish.`;
  }
  return `${result.report}\n\nAttempt ${tries} of ${MAX_TRIES}: fix the above before finishing. If the failure does not come from your change, explain it on the ticket.`;
}

function resolveAgent(raw: string | undefined): AgentKind | undefined {
  if (raw === "claude" || raw === "claude-code") return "claude";
  if (raw === "agy" || raw === "antigravity") return "agy";
  return undefined;
}

export function runStopHook(agentArg?: string): number {
  const agent = resolveAgent(agentArg ?? "claude");
  if (!agent) return 0;
  let reply: StopReply;
  try {
    const event = JSON.parse(readFileSync(0, "utf8")) as Record<string, unknown>;
    reply = AGENTS[agent].formatStopReply(stopDecision(event && typeof event === "object" ? event : {}));
  } catch (error) {
    process.stderr.write(`agflow: the stop hook failed (${error instanceof Error ? error.message : String(error)}); letting the agent stop.\n`);
    reply = AGENTS[agent].formatStopReply();
  }
  if (reply.stdout) process.stdout.write(reply.stdout);
  if (reply.stderr) process.stderr.write(reply.stderr);
  return reply.exitCode;
}
