import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { FlowBoard, parseShowOutput } from "../src/daemon/board";
import type { Project } from "../src/shared/types";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-C", cwd, ...args], { stdio: "pipe" });
}

function setupLocalBoardProject(workDir: string): Project {
  const remoteDir = join(workDir, "remote.git");
  const demoDir = join(workDir, "demo");
  mkdirSync(demoDir, { recursive: true });

  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remoteDir], { stdio: "pipe" });
  git(demoDir, "init", "-q", "-b", "main");
  git(demoDir, "config", "user.email", "test@example.test");
  git(demoDir, "config", "user.name", "Test");

  writeFileSync(
    join(demoDir, "package.json"),
    JSON.stringify({ name: "demo", private: true, scripts: { test: "echo ok" } }),
    "utf8",
  );
  writeFileSync(join(demoDir, ".gitignore"), "node_modules/\n", "utf8");
  git(demoDir, "add", "-A");
  git(demoDir, "commit", "-qm", "init");
  git(demoDir, "remote", "add", "origin", remoteDir);
  git(demoDir, "push", "-q", "origin", "main");
  git(demoDir, "push", "-q", "origin", "main:develop");

  execFileSync(join(REPO_ROOT, "install.sh"), ["--yes", demoDir], {
    cwd: demoDir,
    env: {
      ...process.env,
      ADAPTER: "node",
      BOARD: "local",
      REPO: "",
      SITE_NAME: "demo",
    },
    stdio: "pipe",
  });

  git(demoDir, "add", "-A");
  git(demoDir, "commit", "-qm", "install agents-flow");
  git(demoDir, "push", "-q", "origin", "main");
  git(demoDir, "push", "-q", "origin", "main:develop");

  return { name: "demo", path: demoDir, board: "local", stack: "node" };
}

describe("parseShowOutput", () => {
  test("parses GitHub issue view output", () => {
    const ghOutput = [
      "title:\tAdd dark mode",
      "state:\tOPEN",
      "labels:\tagent:agy-1a2b-t7, in-progress",
      "--",
      "Implement dark mode toggle.",
    ].join("\n");

    const parsed = parseShowOutput(ghOutput, 7);
    expect(parsed.owner).toBe("agy-1a2b-t7");
    expect(parsed.ticket).toEqual({
      number: 7,
      title: "Add dark mode",
      state: "open",
      body: "Implement dark mode toggle.",
    });
  });
});

describe("FlowBoard (real local board)", () => {
  let workDir: string;
  let project: Project;

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), "agflow-board-test-"));
    project = setupLocalBoardProject(workDir);
  });

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  test("lists available tickets, shows details, takes worktree, comments, and releases", async () => {
    const flowBin = join(project.path, ".agents-flow", "flow");
    execFileSync(flowBin, ["ticket", "new", "First ticket", "Body of first ticket"], {
      cwd: project.path,
      stdio: "pipe",
    });
    execFileSync(flowBin, ["ticket", "new", "Second ticket", ""], {
      cwd: project.path,
      stdio: "pipe",
    });

    const board = new FlowBoard();

    const avail = await board.available(project);
    expect(avail).toEqual([
      { number: 1, title: "First ticket", state: "todo" },
      { number: 2, title: "Second ticket", state: "todo" },
    ]);

    const detail = await board.show(project, 1);
    expect(detail).toEqual({
      number: 1,
      title: "First ticket",
      state: "todo",
      body: "Body of first ticket",
    });

    const wtPath = await board.take(project, 1, "agy-1234-t1", "feat/1-first");
    expect(wtPath).toBe(join(project.path, ".worktrees", "t1"));
    expect(existsSync(wtPath)).toBe(true);

    // Taking an already-taken ticket with another session fails with stderr detail.
    await expect(board.take(project, 1, "claude-5678-t1", "feat/1-other")).rejects.toThrow(
      "already taken by: agy-1234-t1",
    );

    await board.comment(project, 1, "Progress note from test");
    const afterComment = await board.show(project, 1);
    expect(afterComment.state).toBe("in-progress");
    expect(afterComment.body).toContain("Progress note from test");

    await board.release(project, 1);
    const availAfterRelease = await board.available(project);
    expect(availAfterRelease.map((t) => t.number)).toEqual([1, 2]);
  });

  test("serializes concurrent calls for the same project via per-project queue", async () => {
    const order: string[] = [];
    const board = new FlowBoard({
      runner: async (_proj, args) => {
        const label = args.join(" ");
        order.push(`start:${label}`);
        await Bun.sleep(args[0] === "available" ? 40 : 5);
        order.push(`end:${label}`);
        return "";
      },
    });

    await Promise.all([board.available(project), board.comment(project, 1, "hi")]);

    expect(order).toEqual([
      "start:available",
      "end:available",
      "start:comment 1 hi",
      "end:comment 1 hi",
    ]);
  });
});
