// The read-only gate for free chat and planner sessions.
// Antigravity's "plan" mode does not stop edits, so these sessions run in "default" mode (the agent asks before
// edits and commands) and the daemon answers here: edits are refused, reads pass, other commands go to the user.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { kitGuard } from "../shared/kit.ts";

export type GateDecision = "allow" | "reject" | "ask-user";

// switch_mode: leaving plan mode (Claude asks "Approve Plan") would end the read-only session.
const EDIT_KINDS = new Set(["edit", "delete", "move", "switch_mode"]);
const READ_KINDS = new Set(["read", "search", "fetch", "think"]);

/** Commands that only read. Checked word by word; anything with redirection, pipes to writers or chaining asks the user. */
const READ_ONLY_COMMANDS = new Set(["ls", "cat", "head", "tail", "wc", "grep", "rg", "find", "pwd", "tree", "stat", "file", "du"]);
const READ_ONLY_GIT = new Set(["status", "log", "diff", "show", "branch", "rev-parse", "ls-files", "blame", "grep"]);
const UNSAFE = /[;&|<>`$()\\]|\bfind\b.*\s-(delete|exec|execdir|ok|fprint)/;

export function readOnlyCommand(command: string): boolean {
  const text = command.trim();
  if (!text || UNSAFE.test(text)) return false;
  const words = text.split(/\s+/);
  const first = words[0] ?? "";
  if (READ_ONLY_COMMANDS.has(first)) return true;
  if (first === "git") {
    // Skip options like -C <dir> or --no-pager before the subcommand.
    let i = 1;
    while (i < words.length && (words[i] ?? "").startsWith("-")) i += words[i] === "-C" ? 2 : 1;
    const sub = words[i] ?? "";
    if (sub === "branch") return words.slice(i + 1).every((w) => w.startsWith("-") && !/^-(d|D|m|M|c|C|f)$|^--(delete|move|copy|force)/.test(w));
    return READ_ONLY_GIT.has(sub);
  }
  return false;
}

export function gate(kind: string | undefined, command: string | undefined): GateDecision {
  if (kind && EDIT_KINDS.has(kind)) return "reject";
  if (kind && READ_KINDS.has(kind)) return "allow";
  if (kind === "execute" && command !== undefined && readOnlyCommand(command)) return "allow";
  return "ask-user";
}

/**
 * The gate, plus the project's own command guard for commands: the guard (kit 2.0.3+) knows the
 * read-only commands in more detail (chained reads, 2>&1, the kit's own read commands). A command
 * the guard allows in read-only mode passes without asking; anything else keeps the plain gate's
 * answer, so the guard can only let more read-only commands through, never refuse on its own here.
 */
export async function gateWithGuard(
  kind: string | undefined,
  command: string | undefined,
  projectPath: string,
  askGuard: (guard: string, command: string) => Promise<string | undefined> = runGuard,
): Promise<GateDecision> {
  const plain = gate(kind, command);
  if (plain !== "ask-user" || kind !== "execute" || command === undefined) return plain;
  const guard = kitGuard(projectPath);
  if (!existsSync(guard)) return plain;
  return (await askGuard(guard, command)) === "allow" ? "allow" : plain;
}

/** Runs the guard in read-only mode on one command and returns its decision (undefined on any failure). */
function runGuard(guard: string, command: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const child = spawn("bash", [guard], {
      env: { ...process.env, AGFLOW_READ_ONLY: "1" },
      stdio: ["pipe", "pipe", "ignore"],
    });
    let out = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.on("error", () => resolve(undefined));
    child.on("close", () => {
      clearTimeout(timer);
      try {
        const decision = (JSON.parse(out) as { decision?: unknown }).decision;
        resolve(typeof decision === "string" ? decision : undefined);
      } catch {
        resolve(undefined);
      }
    });
    child.stdin.end(JSON.stringify({ toolCall: { name: "run_command", args: { CommandLine: command } } }));
  });
}
