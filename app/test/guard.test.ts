import { describe, expect, test } from "bun:test";
import { decide, splitSegments } from "../src/hooks/guard.ts";
import { AGENTS } from "../src/shared/agents.ts";

const cmdEvent = (command: string) => ({ toolCall: { name: "run_command", args: { CommandLine: command } } });

const DENY_CASES = [
  "cat .env",
  "cat ./.env",
  "cat .env.production",
  "cat .worktrees/t12/.env",
  "cd app && cat ../.env",
  "git reset --hard",
  "git reset --hard origin/develop",
  "git -C .worktrees/t3 reset --hard HEAD~1",
  "git clean -fd",
  "git clean -n",
  "git -C .worktrees/t5 clean -xfd",
  "git stash drop",
  "git stash clear",
  "git push --force",
  "git push -f origin feat/1-x",
  "git push origin feat/1-x --force-with-lease",
  "git push --force=true origin feat/2-y",
  "git push origin main",
  "git push origin develop",
  "git push origin HEAD:main",
  "git push origin HEAD:refs/heads/develop",
  "git status && git push origin main",
  "FOO=1 git reset --hard",
];

const ALLOW_CASES = [
  "cat .env.example",
  "git status",
  "git push origin feat/12-main-menu",
  "git push -u origin fix/9-develop-docs",
  'git commit -m "docs: never run git reset --hard or git push --force"',
  "git stash list",
  "git reset HEAD file.txt",
  'echo "cat .env" > notes.txt',
  "ls -la .env*",
];

const RO_ALLOW = [
  "ls -la",
  "git status",
  "git -C sub log --oneline -5",
  "grep -rn foo src | head -20",
  "find . -name '*.ts'",
  "cat README.md && git diff --stat",
  ".agflow/crew ticket board",
  ".agflow/crew ticket show 12",
  ".agents-flow/flow ticket available",
  ".agflow/crew wt list",
  ".agflow/crew version",
  "git log --oneline -n 30; echo ---; ls -la .worktrees 2>&1 || true",
  "git status >/dev/null 2>&1",
];

const RO_DENY = [
  "touch b.txt",
  "echo hi > b.txt",
  "git commit -m x",
  "find . -name x -delete",
  "rm -rf build",
  "ls $(rm x)",
  "npm install",
  "sed -i s/a/b/ f",
  ".agflow/crew ticket take 12 s feat/x",
  ".agflow/crew ticket comment 12 hi",
  ".agflow/crew wt create 12 b",
  ".agflow/crew check 12",
  "ls 2>&1 > out.txt",
  "ls >/dev/nullx",
  "cat < /etc/passwd",
];

describe("hooks/guard decide()", () => {
  test("denies all 23 forbidden commands", () => {
    for (const cmd of DENY_CASES) {
      expect(decide(cmdEvent(cmd)).decision, cmd).toBe("deny");
    }
  });

  test("allows all 9 safe commands", () => {
    for (const cmd of ALLOW_CASES) {
      expect(decide(cmdEvent(cmd)).decision, cmd).toBe("allow");
    }
  });

  test("fails closed on unreadable inputs and allows empty/lowercase CommandLine", () => {
    expect(decide(null).decision).toBe("deny");
    expect(decide("not json").decision).toBe("deny");
    expect(decide({}).decision).toBe("deny");
    expect(decide({ toolCall: { args: {} } }).decision).toBe("deny");
    expect(decide({ toolCall: { args: { CommandLine: ["git", "status"] } } }).decision).toBe("deny");
    expect(decide({ toolCall: { args: { CommandLine: "  " } } }).decision).toBe("allow");
    expect(decide({ toolCall: { args: { commandLine: "git status" } } }).decision).toBe("allow");
  });

  test("protects agflow files with force_ask and allows normal app files", () => {
    const cases: ["allow" | "deny" | "force_ask", unknown][] = [
      ["force_ask", { toolCall: { name: "edit_file", args: { Path: "/p/.worktrees/t1/.agents/hooks.json" } } }],
      ["force_ask", { toolCall: { name: "write_file", args: { Path: "/p/.agflow/hooks/on-stop.sh" } } }],
      ["force_ask", { toolCall: { name: "write_file", args: { Path: "/p/.agflow.conf" } } }],
      ["force_ask", { toolCall: { name: "write_file", args: { Path: "/p/.agents-flow/hooks/on-stop.sh" } } }],
      ["force_ask", { toolCall: { name: "write_file", args: { Path: "/p/.agents-flow.conf" } } }],
      ["force_ask", { toolCall: { name: "replace_file_content", args: { TargetFile: "/p/.claude/settings.json" } } }],
      ["allow", { toolCall: { name: "write_file", args: { Path: "/p/.worktrees/t1/src/app.js" } } }],
      ["allow", { toolCall: { name: "edit_file", args: { Path: "/p/docs/agents-flow.md" } } }],
      ["deny", { toolCall: { name: "write_file", args: { Content: "x" } } }],
    ];
    for (const [expected, event] of cases) {
      expect(decide(event).decision).toBe(expected);
    }
  });

  test("enforces AGFLOW_READ_ONLY on commands and file writes", () => {
    for (const cmd of RO_ALLOW) {
      expect(decide(cmdEvent(cmd), { readOnly: true }).decision, cmd).toBe("allow");
    }
    for (const cmd of RO_DENY) {
      expect(decide(cmdEvent(cmd), { readOnly: true }).decision, cmd).toBe("deny");
    }
    expect(
      decide({ toolCall: { name: "write_file", args: { Path: "/p/src/app.js", Content: "x" } } }, { readOnly: true })
        .decision,
    ).toBe("deny");
  });

  test("respects custom protectedBranches from project conf", () => {
    const conf = { protectedBranches: ["production", "staging"] };
    expect(decide(cmdEvent("git push origin production"), {}, conf).decision).toBe("deny");
    expect(decide(cmdEvent("git push origin staging"), {}, conf).decision).toBe("deny");
    expect(decide(cmdEvent("git push origin main"), {}, conf).decision).toBe("allow");
  });

  test("splitSegments handles quotes, escapes and unmatched quotes", () => {
    expect(splitSegments('git commit -m "a && b" && git status')).toEqual([
      ["git", "commit", "-m", "a && b"],
      ["git", "status"],
    ]);
    expect(splitSegments('git push origin "unterminated')).toEqual([["git", "push", "origin", '"unterminated']]);
  });

  test("agent formatGuardReply produces expected JSON per agent", () => {
    expect(JSON.parse(AGENTS.agy.formatGuardReply({ decision: "allow" }))).toEqual({ decision: "allow" });
    expect(JSON.parse(AGENTS.agy.formatGuardReply({ decision: "force_ask", reason: "need ok" }))).toEqual({
      decision: "force_ask",
      reason: "need ok",
    });
    expect(JSON.parse(AGENTS.claude.formatGuardReply({ decision: "force_ask", reason: "need ok" }))).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "ask",
        permissionDecisionReason: "need ok",
      },
    });
  });
});
