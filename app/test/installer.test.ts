import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkProjectUpdate } from "../src/daemon/kit.ts";
import {
  deepMergeJson,
  renderTemplateText,
  updateAgentsMdBlock,
  updateGitignore,
  updateHashBlock,
} from "../src/kit/install/files.ts";
import { runGlobalKit } from "../src/kit/install/global.ts";
import { syncProject } from "../src/kit/install/sync.ts";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
}

describe("kit installer file helpers", () => {
  test("renderTemplateText replaces {{KEY}} and throws on missing key", () => {
    expect(renderTemplateText("v={{AF_VERSION}} b={{RELEASE_BRANCH}}", { AF_VERSION: "2.3.0", RELEASE_BRANCH: "main" }, "tpl")).toBe(
      "v=2.3.0 b=main",
    );
    expect(() => renderTemplateText("{{MISSING_KEY}}", {}, "tpl.md")).toThrow("no value for {{MISSING_KEY}} in tpl.md");
  });

  test("deepMergeJson merges objects and deduplicates arrays", () => {
    const base = { a: 1, nested: { x: 1, y: 2 }, list: ["a", { k: 1 }] };
    const extra = { nested: { y: 9, z: 3 }, list: [{ k: 1 }, "b", "a"] };
    expect(deepMergeJson(base, extra)).toEqual({
      a: 1,
      nested: { x: 1, y: 9, z: 3 },
      list: ["a", { k: 1 }, "b"],
    });
  });

  test("updateHashBlock preserves CRLF, replaces 1.x blocks, and rejects unclosed blocks", () => {
    const crlf = updateHashBlock("dist\r\n", ".agflow\n", ".gitattributes");
    expect(crlf.includes("\r\n")).toBe(true);
    expect(crlf.split("\r\n").length).toBeGreaterThan(3);
    expect(crlf.replace(/\r\n/g, "")).not.toContain("\n");

    const migrated = updateHashBlock("vendor\n# agents-flow:start\n.old\n# agents-flow:end   \nmine\n", ".agflow\n", ".dockerignore");
    expect(migrated).toContain("# agflow:start");
    expect(migrated).not.toContain("# agents-flow:start");
    expect(migrated).toContain("vendor\n");
    expect(migrated).toContain("mine\n");

    expect(() => updateHashBlock("vendor\n# agflow:start\n.agflow\n", ".agflow\n", ".dockerignore")).toThrow(
      "without its '# agflow:end'",
    );
  });

  test("updateAgentsMdBlock creates default header, replaces 1.x block, and rejects unclosed marker", () => {
    const created = updateAgentsMdBlock(undefined, "Rule 1\n", "AGENTS.md");
    expect(created).toContain("# AGENTS.md");
    expect(created).toContain("<!-- agflow:start -->\nRule 1\n<!-- agflow:end -->\n");

    const migrated = updateAgentsMdBlock("Intro\n<!-- agents-flow:start -->\nOld\n<!-- agents-flow:end -->\nTail\n", "New", "AGENTS.md");
    expect(migrated).toContain("Intro\n<!-- agflow:start -->\nNew\n<!-- agflow:end -->\nTail\n");

    expect(() => updateAgentsMdBlock("<!-- agflow:start -->\nOops", "New", "AGENTS.md")).toThrow("without its agflow:end");
  });

  test("updateGitignore appends only missing entries and is idempotent", () => {
    const first = updateGitignore("node_modules/\n/.worktrees\n");
    expect(first.changed).toBe(true);
    expect(first.content).toContain("# agflow\n.agflow/cache/\n.agflow/board/\n");
    expect(first.content).not.toContain("# agflow\n.worktrees/");

    const second = updateGitignore(first.content);
    expect(second.changed).toBe(false);
  });
});

describe("runGlobalKit (TS replacement for installer/global.sh)", () => {
  let workDir: string;
  let kitHome: string;
  let kitDir: string;
  let claudeDir: string;
  let geminiDir: string;

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), "agflow-global-ts-"));
    kitHome = join(workDir, "kit");
    kitDir = join(kitHome, "2.3.0");
    claudeDir = join(workDir, "claude");
    geminiDir = join(workDir, "gemini");
    mkdirSync(join(kitDir, "skills", "agflow-plan"), { recursive: true });
    mkdirSync(join(kitDir, "skills", "agflow-verify"), { recursive: true });
    writeFileSync(join(kitDir, "skills", "agflow-plan", "SKILL.md"), "name: agflow-plan\n", "utf8");
    writeFileSync(join(kitDir, "skills", "agflow-verify", "SKILL.md"), "name: agflow-verify\n", "utf8");
    mkdirSync(claudeDir, { recursive: true });
    mkdirSync(geminiDir, { recursive: true });
    writeFileSync(
      join(claudeDir, "settings.json"),
      JSON.stringify({ theme: "dark", hooks: { PostToolUse: [{ matcher: "Edit", hooks: [{ type: "command", command: "mine" }] }] } }),
      "utf8",
    );
    writeFileSync(join(geminiDir, "hooks.json"), JSON.stringify({ mine: { Stop: [{ type: "command", command: "mine" }] } }), "utf8");
  });

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  test("installs skills and hooks idempotently, preserves user entries, and removes cleanly", () => {
    const env = {
      ...process.env,
      AGFLOW_KIT_HOME: kitHome,
      CLAUDE_CONFIG_DIR: claudeDir,
      AGFLOW_GEMINI_CONFIG: geminiDir,
    };
    const fixedNow = () => new Date(2026, 11, 22, 8, 0, 0);

    // User's own non-symlink skill folder is left alone.
    mkdirSync(join(claudeDir, "skills", "agflow-plan"), { recursive: true });

    const first = runGlobalKit("install", kitDir, { kitSrc: REPO_ROOT, env, now: fixedNow });
    expect(first.changed).toBe(true);
    expect(first.lines.join("\n")).toContain("is a folder of your own: left as it is");
    expect(lstatSync(join(claudeDir, "skills", "agflow-plan")).isSymbolicLink()).toBe(false);
    expect(readlinkSync(join(claudeDir, "skills", "agflow-verify"))).toBe(join(kitHome, "current", "skills", "agflow-verify"));
    expect(readlinkSync(join(geminiDir, "skills", "agflow-plan"))).toBe(join(kitHome, "current", "skills", "agflow-plan"));

    const claudeSettings = JSON.parse(readFileSync(join(claudeDir, "settings.json"), "utf8"));
    expect(claudeSettings.theme).toBe("dark");
    expect(claudeSettings.hooks.PostToolUse[0].hooks[0].command).toBe("mine");
    expect(claudeSettings.hooks.Stop.length).toBe(1);

    const geminiHooks = JSON.parse(readFileSync(join(geminiDir, "hooks.json"), "utf8"));
    expect(geminiHooks.mine.Stop[0].command).toBe("mine");
    expect(geminiHooks["agflow-on-stop"]).toBeDefined();
    expect(geminiHooks["agflow-command-guard"]).toBeDefined();

    // Backup created once.
    expect(readdirSync(claudeDir).filter((f) => f.startsWith("settings.json.agflow-backup-")).length).toBe(1);

    // Running again is a no-op (except the existing note about the user's own folder; no new backup).
    runGlobalKit("install", kitDir, { kitSrc: REPO_ROOT, env, now: () => new Date(2026, 11, 22, 8, 1, 0) });
    expect(readdirSync(claudeDir).filter((f) => f.startsWith("settings.json.agflow-backup-")).length).toBe(1);

    // Remove removes only agflow's symlinks and hooks.
    const removed = runGlobalKit("remove", undefined, { kitSrc: REPO_ROOT, env, now: () => new Date(2026, 11, 22, 8, 2, 0) });
    expect(removed.changed).toBe(true);
    expect(existsSync(join(claudeDir, "skills", "agflow-verify"))).toBe(false);
    expect(existsSync(join(claudeDir, "skills", "agflow-plan"))).toBe(true); // user's folder kept
    expect(existsSync(join(geminiDir, "skills", "agflow-plan"))).toBe(false);

    const claudeAfter = JSON.parse(readFileSync(join(claudeDir, "settings.json"), "utf8"));
    expect(claudeAfter.hooks.Stop).toBeUndefined();
    expect(claudeAfter.hooks.PostToolUse[0].hooks[0].command).toBe("mine");

    const geminiAfter = JSON.parse(readFileSync(join(geminiDir, "hooks.json"), "utf8"));
    expect(geminiAfter["agflow-on-stop"]).toBeUndefined();
    expect(geminiAfter.mine.Stop[0].command).toBe("mine");
  });
});

describe("syncProject and in-process checkProjectUpdate", () => {
  let workDir: string;
  let repoDir: string;

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), "agflow-sync-ts-"));
    repoDir = join(workDir, "proj");
    mkdirSync(repoDir, { recursive: true });
    git(repoDir, "init", "-q", "-b", "main");
    git(repoDir, "config", "user.email", "t@e.test");
    git(repoDir, "config", "user.name", "T");
    writeFileSync(join(repoDir, ".agflow.conf"), "ADAPTER=node\nBOARD=local\nREPO=''\nSITE_NAME=proj\n", "utf8");
    git(repoDir, "add", "-A");
    git(repoDir, "commit", "-qm", "init");
  });

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  test("checkProjectUpdate runs in-process and reports needs-update then up-to-date", async () => {
    const before = await checkProjectUpdate(repoDir, { kitSrc: REPO_ROOT });
    expect(before.status).toBe("needs-update");
    expect(before.output).toContain("would create  .agflow/crew");

    const synced = syncProject(repoDir, { kitSrc: REPO_ROOT });
    expect(synced.exitCode).toBe(0);
    expect(synced.changes).toBeGreaterThan(0);

    const after = await checkProjectUpdate(repoDir, { kitSrc: REPO_ROOT });
    expect(after.status).toBe("up-to-date");
    expect(after.output).toBe("Up to date.");
  });

  test("an adapter's former name is refused with the name to use, and the conf is left alone", () => {
    rmSync(join(repoDir, ".agflow.conf"));
    const conf = JSON.stringify({ adapter: "go", board: "local", siteName: "proj" });
    writeFileSync(join(repoDir, ".agflow.json"), conf, "utf8");
    expect(() => syncProject(repoDir, { kitSrc: REPO_ROOT })).toThrow(`the adapter 'go' is now called 'go-phpdevforge': set "adapter": "go-phpdevforge" in .agflow.json`);
    expect(readFileSync(join(repoDir, ".agflow.json"), "utf8")).toBe(conf);
  });

  test("handles boost.json projects and rejects invalid AGENT_SETUP", () => {
    writeFileSync(join(repoDir, "boost.json"), "{}\n", "utf8");
    const res = syncProject(repoDir, { kitSrc: REPO_ROOT });
    expect(existsSync(join(repoDir, ".ai", "guidelines", "agflow.md"))).toBe(true);
    expect(existsSync(join(repoDir, "AGENTS.md"))).toBe(false);
    expect(res.notes.some((n) => n.includes("Laravel Boost"))).toBe(true);

    writeFileSync(join(repoDir, ".agflow.json"), JSON.stringify({ adapter: "node", board: "local", agentSetup: "invalid" }), "utf8");
    expect(() => syncProject(repoDir, { kitSrc: REPO_ROOT })).toThrow("AGENT_SETUP must be global or project");
  });
});
