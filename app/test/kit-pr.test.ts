// crew pr on a real git repository with a bare remote and a fake gh.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConf } from "../src/kit/conf.ts";
import { runPr, settledState } from "../src/kit/pr.ts";
import type { PrState } from "../src/kit/host.ts";

const URL = "https://github.com/o/r/pull/9";
const PACE = { every: 1, settle: 3, limit: 1000 };
const run = { name: "Tests", status: "COMPLETED", conclusion: "SUCCESS" };
let dir: string;
let wt: string;
let out: string[];
let log: ReturnType<typeof spyOn>;
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.email=t@e.test", "-c", "user.name=T", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agflow-pr-"));
  git(dir, "init", "-q", "--bare", "remote.git");
  git(dir, "init", "-q", "-b", "develop", "main");
  const main = join(dir, "main");
  writeFileSync(join(main, "a"), "1\n");
  git(main, "add", "-A");
  git(main, "commit", "-qm", "one");
  git(main, "remote", "add", "origin", join(dir, "remote.git"));
  git(main, "push", "-q", "origin", "develop");
  wt = join(main, ".worktrees", "t7");
  git(main, "worktree", "add", "-q", "-b", "feat/7-x", wt);
  git(wt, "commit", "-q", "--allow-empty", "-m", "work");
  mkdirSync(join(dir, "bin"));
  // `open` holds the open PR's address; `view.json` its state. Each argument is logged on its own line.
  writeFileSync(
    join(dir, "bin", "gh"),
    `#!/bin/sh\nprintf '%s\\n' "$@" -- >> "${dir}/log"\ncase "$2" in\n  list) cat "${dir}/open" 2>/dev/null || true ;;\n  create) echo ${URL} | tee "${dir}/open" ;;\n  view) cat "${dir}/view.json" ;;\nesac\n`,
  );
  chmodSync(join(dir, "bin", "gh"), 0o755);
  out = [];
  log = spyOn(console, "log").mockImplementation((...a: unknown[]) => void out.push(a.join(" ")));
});
afterEach(() => {
  log.mockRestore();
  rmSync(dir, { recursive: true, force: true });
});

const crew = (board: string, ...args: string[]) => {
  writeFileSync(join(dir, "main", ".agflow.json"), JSON.stringify({ repo: "o/r", board }));
  const env = { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}` };
  return runPr(args, loadConf(join(dir, "main"), env), env, PACE);
};
const asked = () => (existsSync(join(dir, "log")) ? readFileSync(join(dir, "log"), "utf8") : "");
const view = (checks: unknown[], extra = {}) =>
  writeFileSync(join(dir, "view.json"), JSON.stringify({ baseRefName: "develop", headRefOid: git(wt, "rev-parse", "HEAD"), statusCheckRollup: checks, ...extra }));

describe("crew pr", () => {
  test("open pushes the branch and opens the PR into develop, tied to the ticket; again, it only pushes", async () => {
    expect(await crew("github-issues", "open", "7", "--title", "Zoom", "--body", "It's `new`")).toBe(0);
    expect(out).toEqual([URL]);
    expect(asked()).toContain("create\n--base\ndevelop\n--head\nfeat/7-x\n--title\nZoom\n--body\nCloses #7\n\nIt's `new`\n--repo\no/r\n");
    expect(git(join(dir, "remote.git"), "rev-parse", "feat/7-x")).toBe(git(wt, "rev-parse", "HEAD"));

    git(wt, "commit", "-q", "--allow-empty", "-m", "more");
    expect(await crew("github-issues", "open", "7")).toBe(0);
    expect(asked().match(/^create$/gm)).toHaveLength(1);
    expect(git(join(dir, "remote.git"), "rev-parse", "feat/7-x")).toBe(git(wt, "rev-parse", "HEAD"));
  });

  test("a local ticket's number never closes an issue of the host", async () => {
    await crew("local", "open", "7", "--title", "Zoom", "--body", "text");
    expect(asked()).toContain("--body\nTicket 7 (local board)\n\ntext\n");
    expect(asked()).not.toContain("Closes");
  });

  test("open refuses other options, uncommitted work, a missing title and the integration branch", async () => {
    await expect(crew("local", "open", "7", "--title", "x", "--base", "main")).rejects.toThrow("does not take '--base'");
    await expect(crew("local", "open", "7")).rejects.toThrow("Missing --title");
    writeFileSync(join(wt, "a"), "2\n");
    await expect(crew("local", "open", "7", "--title", "x")).rejects.toThrow("without a commit");
    git(wt, "checkout", "-q", "--", "a");
    git(wt, "checkout", "-q", "--ignore-other-worktrees", "develop");
    await expect(crew("local", "open", "7", "--title", "x")).rejects.toThrow("not on the ticket's own branch");
    await expect(crew("local", "open", "8", "--title", "x")).rejects.toThrow("No worktree");
    expect(asked()).not.toContain("create");
  });

  test("checks says how the CI goes, with its exit code", async () => {
    await expect(crew("local", "checks", "7")).rejects.toThrow("no open PR");
    writeFileSync(join(dir, "open"), URL);
    const cases: [unknown[], string, number][] = [
      [[], "none", 0],
      [[run, { ...run, conclusion: "SKIPPED" }, { context: "old", state: "SUCCESS" }], "pass", 0],
      [[run, { name: "Slow", status: "IN_PROGRESS", conclusion: "" }], "pending: Slow", 8],
      [[{ context: "old", state: "PENDING" }], "pending: old", 8],
      [[{ name: "Lint", status: "COMPLETED", conclusion: "FAILURE" }, { name: "Slow", status: "QUEUED" }], "fail: Lint", 1],
      [[{ name: "Off", status: "COMPLETED", conclusion: "CANCELLED" }], "fail: Off", 1],
    ];
    for (const [checks, text, code] of cases) {
      view(checks);
      out = [];
      expect([text, await crew("local", "checks", "7")]).toEqual([text, code]);
      expect(out[0]).toBe(`${text}\n${URL}`);
    }
  });

  test("merge only merges what its CI passed, into develop", async () => {
    writeFileSync(join(dir, "open"), URL);
    view([{ name: "Lint", status: "COMPLETED", conclusion: "FAILURE" }]);
    await expect(crew("local", "merge", "7")).rejects.toThrow("CI failed (Lint)");
    view([{ name: "Slow", status: "QUEUED" }]);
    await expect(crew("local", "merge", "7")).rejects.toThrow("has not ended");
    view([run], { baseRefName: "main" });
    await expect(crew("local", "merge", "7")).rejects.toThrow("goes into 'main'");
    view([run], { headRefOid: "0".repeat(40) });
    await expect(crew("local", "merge", "7")).rejects.toThrow("same commit");
    expect(asked()).not.toContain("merge\n");
    view([run]);
    expect(await crew("local", "merge", "7")).toBe(0);
    expect(asked()).toContain(`merge\n${URL}\n--squash\n--delete-branch\n--match-head-commit\n${git(wt, "rev-parse", "HEAD")}\n`);
  });

  test("checks that take a moment to show up are waited for, and --wait waits for the end", async () => {
    const states = (...ci: PrState["ci"][]) => async (): Promise<PrState> => ({ base: "develop", head: "x", ci: ci.length > 1 ? ci.shift()! : ci[0]!, waiting: [] });
    const pace = { every: 1, settle: 200, limit: 1000 };
    expect((await settledState(states("none", "none", "pending", "pass"), true, pace)).ci).toBe("pass");
    expect((await settledState(states("none", "pending", "pass"), false, pace)).ci).toBe("pending");
    expect((await settledState(states("none"), true, { ...pace, settle: 5 })).ci).toBe("none");
    expect((await settledState(states("pending"), true, { ...pace, limit: 5 })).ci).toBe("pending");
  });
});
