// crew ticket finish on a real git repository with a bare remote: what it deletes and what it refuses to.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConf } from "../src/kit/conf.ts";
import { remove } from "../src/kit/worktree.ts";

let dir: string;
let main: string;
let wt: string;
let log: ReturnType<typeof spyOn>;
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.email=t@e.test", "-c", "user.name=T", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const finish = () => remove(loadConf(main), "7");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agflow-wt-"));
  main = join(dir, "main");
  git(dir, "init", "-q", "--bare", "remote.git");
  git(dir, "init", "-q", "-b", "develop", "main");
  writeFileSync(join(main, ".agflow.json"), JSON.stringify({ board: "local", stackAdapter: "node" }));
  writeFileSync(join(main, ".gitignore"), ".worktrees\n");
  git(main, "add", "-A");
  git(main, "commit", "-qm", "one");
  git(main, "remote", "add", "origin", join(dir, "remote.git"));
  git(main, "push", "-q", "origin", "develop");
  wt = join(main, ".worktrees", "t7");
  git(main, "worktree", "add", "-q", "-b", "feat/7-x", wt);
  writeFileSync(join(wt, "a"), "work\n");
  git(wt, "add", "-A");
  git(wt, "commit", "-qm", "work");
  log = spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  log.mockRestore();
  rmSync(dir, { recursive: true, force: true });
});

test("finish refuses while the commits are only in the worktree", () => {
  expect(finish).toThrow("not on the remote");
  expect(existsSync(wt)).toBe(true);
  expect(git(main, "branch", "--list", "feat/7-x")).not.toBe("");
});

test("finish deletes a worktree whose branch was pushed", () => {
  git(wt, "push", "-q", "origin", "feat/7-x");
  expect(finish()).toBe(0);
  expect(existsSync(wt)).toBe(false);
});

test("finish deletes a worktree squash-merged from another machine, its remote branch already gone", () => {
  git(dir, "clone", "-q", "-b", "develop", "remote.git", "other");
  writeFileSync(join(dir, "other", "a"), "work\n");
  git(join(dir, "other"), "add", "-A");
  git(join(dir, "other"), "commit", "-qm", "work (#7)");
  git(join(dir, "other"), "push", "-q", "origin", "develop");
  expect(finish()).toBe(0);
  expect(existsSync(wt)).toBe(false);
});
