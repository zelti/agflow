import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AfterSync, Migrated } from "../src/shared/sync.ts";
import type { KitConf } from "../src/kit/conf.ts";
import type { Stack } from "../src/kit/stack.ts";
import { sync } from "../src/kit/sync.ts";

let dir: string;
let main: string;
let other: string;

const git = (cwd: string, ...args: string[]) => {
  const res = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  if (res.status !== 0) throw new Error(`git ${args.join(" ")}: ${res.stderr}`);
  return res.stdout.trim();
};
const commit = (cwd: string, file: string, text = file) => {
  writeFileSync(join(cwd, file), text);
  git(cwd, "add", file);
  git(cwd, "commit", "-qm", `add ${file}`);
};
const conf = (): KitConf => {
  const values = { INTEGRATION_BRANCH: "develop", REMOTE: "origin" } as Record<string, string>;
  return { root: main, values, own: values, functions: [], get: (k) => values[k] ?? "" };
};
/** A stack that records what afterSync got and answers as told. */
const fake = (answer: AfterSync = { ok: true }) => {
  const calls: { changed: string[]; rebuild: boolean }[] = [];
  const stack = { name: "fake", afterSync: (_d: string, changed: string[], rebuild: boolean) => (calls.push({ changed, rebuild }), answer) } as unknown as Stack;
  return { stack, calls };
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agflow-sync-"));
  const remote = join(dir, "remote.git");
  spawnSync("git", ["init", "-q", "--bare", "-b", "develop", remote]);
  main = join(dir, "main");
  other = join(dir, "other");
  for (const clone of [main, other]) spawnSync("git", ["clone", "-q", remote, clone]);
  for (const clone of [main, other]) {
    git(clone, "config", "user.email", "t@t");
    git(clone, "config", "user.name", "t");
  }
  commit(other, "a.txt");
  git(other, "push", "-q", "origin", "HEAD:develop");
  git(main, "pull", "-q", "origin", "develop");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("crew sync", () => {
  test("fast-forwards and hands the adapter the files that changed", () => {
    commit(other, "go.mod");
    commit(other, "b.txt");
    git(other, "push", "-q", "origin", "HEAD:develop");
    const { stack, calls } = fake({ ok: true, site: "https://shop.test" });
    expect(sync(conf(), { stack })).toEqual({ ok: true, pulled: 2, expected: "develop", site: "https://shop.test" });
    expect(calls).toEqual([{ changed: ["b.txt", "go.mod"], rebuild: false }]);
    expect(git(main, "rev-parse", "HEAD")).toBe(git(other, "rev-parse", "HEAD"));
  });

  test("does nothing when up to date, unless asked to rebuild", () => {
    const { stack, calls } = fake();
    expect(sync(conf(), { stack })).toEqual({ ok: true, pulled: 0, expected: "develop" });
    expect(calls).toEqual([]);
    expect(sync(conf(), { stack, rebuild: true }).ok).toBe(true);
    expect(calls).toEqual([{ changed: [], rebuild: true }]);
  });

  test("refuses on another branch, with uncommitted changes or with local commits", () => {
    commit(other, "b.txt");
    git(other, "push", "-q", "origin", "HEAD:develop");
    const { stack, calls } = fake();
    git(main, "switch", "-qc", "feature");
    expect(sync(conf(), { stack })).toMatchObject({ ok: false, stop: "branch", branch: "feature", expected: "develop" });
    git(main, "switch", "-q", "develop");
    writeFileSync(join(main, "a.txt"), "changed");
    expect(sync(conf(), { stack })).toMatchObject({ ok: false, stop: "dirty", files: ["a.txt"] });
    git(main, "checkout", "-q", "a.txt");
    commit(main, "mine.txt");
    expect(sync(conf(), { stack })).toMatchObject({ ok: false, stop: "diverged" });
    expect(calls).toEqual([]);
  });

  test("an untracked file does not stop it", () => {
    commit(other, "b.txt");
    git(other, "push", "-q", "origin", "HEAD:develop");
    writeFileSync(join(main, "notes.txt"), "mine");
    expect(sync(conf(), { stack: fake().stack })).toMatchObject({ ok: true, pulled: 1 });
  });

  test("migrates every time, even with nothing new, and says what it could not run", () => {
    const asked: boolean[] = [];
    const withDb = (answer: Migrated, after: AfterSync = { ok: true }) =>
      ({ name: "fake", afterSync: () => after, migrate: (_d: string, loss: boolean) => (asked.push(loss), answer) }) as unknown as Stack;
    expect(sync(conf(), { stack: withDb({ ok: true, ran: 2 }) })).toEqual({ ok: true, pulled: 0, expected: "develop", migrated: 2 });
    expect(sync(conf(), { stack: withDb({ ok: false, stop: "data", risky: ["x"] }) })).toEqual({ ok: false, stop: "data", pulled: 0, expected: "develop", files: ["x"] });
    sync(conf(), { allowLoss: true, stack: withDb({ ok: true }) });
    expect(asked).toEqual([false, false, true]);
    // Code that does not build is not migrated.
    expect(sync(conf(), { rebuild: true, stack: withDb({ ok: true }, { ok: false, stop: "build" }) }).stop).toBe("build");
    expect(asked).toHaveLength(3);
  });

  test("reports the adapter's failure after pulling", () => {
    commit(other, "b.txt");
    git(other, "push", "-q", "origin", "HEAD:develop");
    expect(sync(conf(), { stack: fake({ ok: false, stop: "build" }).stack })).toEqual({ ok: false, stop: "build", pulled: 1, expected: "develop" });
  });
});
