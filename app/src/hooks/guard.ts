// Pure PreToolUse command & file-edit guard logic (no I/O, no Node/Bun globals).
// Replaces the embedded Python block previously in core/hooks/command-guard.sh.

import type { GuardDecision } from "../shared/agents.ts";

export interface GuardEnv {
  /** True when AGFLOW_READ_ONLY=1 (free chat or planner session). */
  readOnly?: boolean;
}

export interface GuardConf {
  /** Branches that cannot be pushed to directly (default: ["main", "develop"]). */
  protectedBranches: readonly string[];
}

const UNREADABLE =
  "Blocked: the agflow command guard could not read this command, so it denies it to be safe. Tell the user (the hook input format may have changed).";

const READ_ONLY_DENY =
  "Blocked: this is a read-only agflow session (free chat or planning). Do not change files or run commands that change anything; describe the change in your answer instead.";

const WRITE_TOOLS = new Set([
  "write_file",
  "edit_file",
  "write_to_file",
  "replace_file_content",
  "multi_replace_file_content",
]);

const FLOW_FILES = [".agflow.json", ".agflow.conf", ".agents-flow.conf", ".agents/hooks.json", ".claude/settings.json"] as const;

const READ_ONLY_COMMANDS = new Set([
  "ls",
  "cat",
  "head",
  "tail",
  "wc",
  "grep",
  "rg",
  "find",
  "pwd",
  "tree",
  "stat",
  "file",
  "du",
  "echo",
  "sort",
  "uniq",
  "cut",
  "diff",
  "true",
]);

// Commands of the kit itself that only read the board or the worktrees (crew, and flow before 2.0).
const READ_ONLY_CREW: Record<string, ReadonlySet<string>> = {
  ticket: new Set(["board", "available", "mine", "show", "pending", "whoami", "help"]),
  wt: new Set(["list", "url", "help"]),
  pr: new Set(["checks", "help"]),
};

// Redirections that only drop or merge output; anything else (> file, <, here-docs) may write.
const HARMLESS_REDIRECT = /(?:\d?>|&>)\s*(?:&\d|\/dev\/null)(?=\s|;|&|\||$)/g;

const READ_ONLY_GIT = new Set([
  "status",
  "log",
  "diff",
  "show",
  "rev-parse",
  "ls-files",
  "blame",
  "grep",
  "shortlog",
  "describe",
]);

const FIND_WRITES = new Set([
  "-delete",
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-fprint",
  "-fprint0",
  "-fprintf",
  "-fls",
]);

const GIT_OPTS_WITH_VALUE = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
]);

const SEPARATORS = new Set([";", "&&", "||", "|", "&", "(", ")"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isFlowFile(path: string): boolean {
  const norm = "/" + path.replace(/\\/g, "/").replace(/^\/+/, "");
  return (
    norm.includes("/.agflow/") ||
    norm.includes("/.agents-flow/") ||
    FLOW_FILES.some((name) => norm.endsWith("/" + name))
  );
}

/**
 * POSIX-style shell tokenizer matching Python `shlex.shlex(cmd, posix=True, punctuation_chars=";&|()")`
 * with `whitespace_split = True`. Splits into command segments on `;`, `&&`, `||`, `|`, `&`, `(`, `)`, `\n`.
 * Falls back to whitespace splitting on unmatched quotes (same as the original Python guard).
 */
export function splitSegments(cmd: string): string[][] {
  const tokens = tokenizeShell(cmd);
  const segments: string[][] = [];
  let current: string[] = [];

  for (const tok of tokens) {
    if (SEPARATORS.has(tok) || tok.includes("\n")) {
      if (current.length > 0) {
        segments.push(current);
        current = [];
      }
    } else {
      current.push(tok);
    }
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

function tokenizeShell(cmd: string): string[] {
  const tokens: string[] = [];
  let buf = "";
  let hasToken = false;
  let quote: "'" | '"' | null = null;

  const flush = () => {
    if (hasToken) {
      tokens.push(buf);
      buf = "";
      hasToken = false;
    }
  };

  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i]!;

    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        buf += ch;
      }
      continue;
    }

    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === "\\" && i + 1 < cmd.length) {
        const next = cmd[i + 1]!;
        if (next === '"' || next === "\\" || next === "$" || next === "`" || next === "\n") {
          if (next !== "\n") buf += next;
          i++;
        } else {
          buf += ch;
        }
      } else {
        buf += ch;
      }
      continue;
    }

    // Unquoted mode
    if (ch === "\n") {
      flush();
      tokens.push("\n");
      continue;
    }

    if (ch === " " || ch === "\t" || ch === "\r") {
      flush();
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }

    if (ch === "\\" && i + 1 < cmd.length) {
      const next = cmd[i + 1]!;
      if (next !== "\n") {
        buf += next;
        hasToken = true;
      }
      i++;
      continue;
    }

    if (ch === ";" || ch === "(" || ch === ")") {
      flush();
      tokens.push(ch);
      continue;
    }

    if (ch === "&" || ch === "|") {
      flush();
      if (cmd[i + 1] === ch) {
        tokens.push(ch + ch);
        i++;
      } else {
        tokens.push(ch);
      }
      continue;
    }

    buf += ch;
    hasToken = true;
  }

  if (quote !== null) {
    // Unmatched quote: fall back to whitespace split (matches Python shlex ValueError fallback).
    const trimmed = cmd.trim();
    return trimmed ? trimmed.split(/\s+/) : [];
  }

  flush();
  return tokens;
}

function inspectGit(tokens: readonly string[], protectedBranches: ReadonlySet<string>): string | undefined {
  let i = 1;
  while (i < tokens.length) {
    const tok = tokens[i]!;
    if (GIT_OPTS_WITH_VALUE.has(tok)) {
      i += 2;
      continue;
    }
    if (tok.startsWith("-")) {
      i += 1;
      continue;
    }
    break;
  }

  if (i >= tokens.length) return undefined;

  const subcmd = tokens[i]!;
  const rest = tokens.slice(i + 1);

  if (subcmd === "reset" && rest.some((t) => t === "--hard")) {
    return "Blocked: `git reset --hard` is forbidden by the project rules.";
  }

  if (subcmd === "clean") {
    return "Blocked: `git clean` is forbidden by the project rules.";
  }

  if (subcmd === "stash" && rest[0] && (rest[0] === "drop" || rest[0] === "clear")) {
    return `Blocked: \`git stash ${rest[0]}\` is forbidden by the project rules.`;
  }

  if (subcmd === "push") {
    for (const t of rest) {
      if (t === "--force" || t === "-f" || t.startsWith("--force-") || t.startsWith("--force=")) {
        return "Blocked: `git push --force` / `-f` is forbidden by the project rules.";
      }
    }

    const positionals = rest.filter((t) => !t.startsWith("-"));
    for (const refspec of positionals) {
      const colon = refspec.indexOf(":");
      let target = colon === -1 ? refspec : refspec.slice(colon + 1);
      if (target.startsWith("refs/heads/")) {
        target = target.slice("refs/heads/".length);
      }
      if (protectedBranches.has(target)) {
        return `Blocked: pushing straight to \`${target}\` is forbidden; open a pull request.`;
      }
    }
  }

  return undefined;
}

function readOnlySegment(tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true;
  const cmd = tokens[0]!;

  if (cmd === "find") {
    return !tokens.slice(1).some((t) => FIND_WRITES.has(t));
  }
  if (READ_ONLY_COMMANDS.has(cmd)) return true;

  if (cmd.endsWith(".agflow/crew") || cmd.endsWith(".agents-flow/flow")) {
    const sub = tokens[1];
    if (sub === "version" || sub === "help") return true;
    const action = tokens[2];
    const allowed = sub ? READ_ONLY_CREW[sub] : undefined;
    return !!action && !!allowed && allowed.has(action);
  }

  if (cmd === "git") {
    let i = 1;
    while (i < tokens.length && tokens[i]!.startsWith("-")) {
      i += GIT_OPTS_WITH_VALUE.has(tokens[i]!) ? 2 : 1;
    }
    const sub = tokens[i];
    return !!sub && READ_ONLY_GIT.has(sub);
  }

  return false;
}

function inspectSegment(rawTokens: readonly string[], protectedBranches: ReadonlySet<string>): string | undefined {
  let idx = 0;
  while (idx < rawTokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(rawTokens[idx]!)) {
    idx++;
  }
  if (idx >= rawTokens.length) return undefined;
  const tokens = rawTokens.slice(idx);

  const cmd = tokens[0]!;
  if (cmd === "git") {
    return inspectGit(tokens, protectedBranches);
  }

  if (cmd === "cat") {
    for (const arg of tokens.slice(1)) {
      if (arg.startsWith("-")) continue;
      const slash = arg.lastIndexOf("/");
      const base = slash === -1 ? arg : arg.slice(slash + 1);
      if (base === ".env.example") continue;
      if (base === ".env" || base.startsWith(".env.")) {
        return "Blocked: reading `.env` is forbidden by the project rules.";
      }
    }
  }

  return undefined;
}

/**
 * Evaluates a PreToolUse hook event and returns `{ decision: "allow" | "deny" | "force_ask", reason? }`.
 * Fails closed: unreadable events or internal errors always return `"deny"`.
 */
export function decide(
  event: unknown,
  env: GuardEnv = {},
  conf: GuardConf = { protectedBranches: ["main", "develop"] },
): GuardDecision {
  try {
    if (!isRecord(event) || !isRecord(event["toolCall"]) || !isRecord(event["toolCall"]["args"])) {
      return { decision: "deny", reason: UNREADABLE };
    }

    const toolCall = event["toolCall"];
    const args = toolCall["args"] as Record<string, unknown>;
    const rawName = toolCall["name"];
    const name = typeof rawName === "string" && rawName ? rawName : "run_command";
    const readOnly = env.readOnly === true;

    if (WRITE_TOOLS.has(name)) {
      if (readOnly) {
        return { decision: "deny", reason: READ_ONLY_DENY };
      }
      const rawPath = args["Path"] ?? args["TargetFile"];
      if (typeof rawPath !== "string" || !rawPath.trim()) {
        return {
          decision: "deny",
          reason:
            "Blocked: the agflow guard could not read which file this edit targets, so it denies it to be safe. Tell the user.",
        };
      }
      if (isFlowFile(rawPath)) {
        return {
          decision: "force_ask",
          reason: `\`${rawPath}\` belongs to agflow (its scripts, settings or hooks). Editing it needs approval from the user.`,
        };
      }
      return { decision: "allow" };
    }

    const command = "CommandLine" in args ? args["CommandLine"] : args["commandLine"];
    if (typeof command !== "string") {
      return { decision: "deny", reason: UNREADABLE };
    }
    if (!command.trim()) {
      return { decision: "allow" };
    }

    const protectedSet = new Set(conf.protectedBranches.filter(Boolean));

    if (readOnly) {
      const plain = command.replace(HARMLESS_REDIRECT, " ");
      if (/[<>`]|[$][(]/.test(plain)) {
        return { decision: "deny", reason: READ_ONLY_DENY };
      }
      if (!splitSegments(plain).every(readOnlySegment)) {
        return { decision: "deny", reason: READ_ONLY_DENY };
      }
    }

    for (const segment of splitSegments(command)) {
      const reason = inspectSegment(segment, protectedSet);
      if (reason) return { decision: "deny", reason };
    }

    return { decision: "allow" };
  } catch (error) {
    const name = error instanceof Error ? error.name : "Error";
    return {
      decision: "deny",
      reason: `Blocked: the agflow command guard failed (${name}), so it denies the command to be safe. Tell the user.`,
    };
  }
}
