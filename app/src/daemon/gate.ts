// The read-only gate for free chat and planner sessions.
// Antigravity's "plan" mode does not stop edits, so these sessions run in "default" mode (the agent asks before
// edits and commands) and the daemon answers here: edits are refused, reads pass, other commands go to the user.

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
