import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileProjectRegistry, parseAgentsFlowConf } from "../src/daemon/projects";

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-C", cwd, ...args], { stdio: "pipe" });
}

function createTempGitRepo(root: string, name: string, conf?: string): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "test@example.test");
  git(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "README.md"), "# demo\n", "utf8");
  if (conf !== undefined) {
    writeFileSync(join(dir, ".agents-flow.conf"), conf, "utf8");
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-m", "init");
  return dir;
}

describe("parseAgentsFlowConf", () => {
  test("parses unquoted, single-quoted, double-quoted, escaped and commented lines without executing", () => {
    const marker = join(tmpdir(), `agflow-no-exec-${process.pid}-${Date.now()}`);
    const conf = `
# Project config
BOARD=github-projects # inline comment
ADAPTER="php-devforge"
export REPO='owner/repo'
SITE_NAME=my\\ site
DANGEROUS="$(touch ${marker})"
`;
    const parsed = parseAgentsFlowConf(conf);
    expect(parsed["BOARD"]).toBe("github-projects");
    expect(parsed["ADAPTER"]).toBe("php-devforge");
    expect(parsed["REPO"]).toBe("owner/repo");
    expect(parsed["SITE_NAME"]).toBe("my site");
    expect(parsed["DANGEROUS"]).toBe(`$(touch ${marker})`);
    expect(existsSync(marker)).toBe(false);
  });
});

describe("FileProjectRegistry", () => {
  let workDir: string;
  let prevAgflowHome: string | undefined;

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), "agflow-projects-test-"));
    prevAgflowHome = process.env.AGFLOW_HOME;
    process.env.AGFLOW_HOME = join(workDir, "agflow-home");
  });

  afterEach(() => {
    if (prevAgflowHome === undefined) {
      delete process.env.AGFLOW_HOME;
    } else {
      process.env.AGFLOW_HOME = prevAgflowHome;
    }
    rmSync(workDir, { recursive: true, force: true });
  });

  test("returns empty list when projects.json does not exist yet", async () => {
    const registry = new FileProjectRegistry();
    expect(await registry.list()).toEqual([]);
    expect(await registry.get("missing")).toBeUndefined();
  });

  test("adds project from main checkout, reads BOARD and ADAPTER, and persists atomically", async () => {
    const repo = createTempGitRepo(workDir, "alpha", "BOARD=local\nADAPTER=node\n");
    const registry = new FileProjectRegistry();

    const added = await registry.add(repo);
    expect(added).toEqual({
      name: "alpha",
      path: repo,
      board: "local",
      stack: "node",
    });

    const registry2 = new FileProjectRegistry();
    expect(await registry2.list()).toEqual([added]);
    expect(await registry2.get("alpha")).toEqual(added);

    const savedPath = join(workDir, "agflow-home", "config", "projects.json");
    expect(existsSync(savedPath)).toBe(true);
    expect(JSON.parse(readFileSync(savedPath, "utf8"))).toEqual([added]);
  });

  test("resolves a worktree or nested subfolder to the main checkout", async () => {
    const repo = createTempGitRepo(workDir, "beta", 'BOARD="github-issues"\nSTACK=laravel\n');
    const wtDir = join(workDir, "beta-wt");
    git(repo, "worktree", "add", "-b", "feat/1-demo", wtDir);
    const nested = join(wtDir, "sub", "dir");
    mkdirSync(nested, { recursive: true });

    const registry = new FileProjectRegistry();
    const added = await registry.add(nested, "beta-custom");
    expect(added).toEqual({
      name: "beta-custom",
      path: repo,
      board: "github-issues",
      stack: "laravel",
    });
  });

  test("rejects folders without .agents-flow.conf or outside git", async () => {
    const noConfRepo = createTempGitRepo(workDir, "no-conf");
    const notGit = join(workDir, "plain-dir");
    mkdirSync(notGit, { recursive: true });
    writeFileSync(join(notGit, ".agents-flow.conf"), "BOARD=local\n", "utf8");

    const registry = new FileProjectRegistry();
    await expect(registry.add(noConfRepo)).rejects.toThrow("Missing .agents-flow.conf");
    await expect(registry.add(notGit)).rejects.toThrow("Not inside a git repository");
  });

  test("rejects duplicate names and duplicate paths, and supports remove", async () => {
    const repo1 = createTempGitRepo(workDir, "one", "BOARD=local\n");
    const repo2 = createTempGitRepo(workDir, "two", "BOARD=local\n");
    const registry = new FileProjectRegistry();

    await registry.add(repo1, "shared");
    await expect(registry.add(repo2, "shared")).rejects.toThrow("Project name already exists");
    await expect(registry.add(repo1, "other")).rejects.toThrow("Project path already registered");

    await registry.remove("shared");
    expect(await registry.list()).toEqual([]);
    await expect(registry.remove("shared")).rejects.toThrow("Project not found");
  });
});
