import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mainFolderState } from "../src/daemon/server";

let dir: string;
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.email=test@example.test", "-c", "user.name=Test", ...args], { stdio: "pipe" });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agflow-folder-test-"));
  git(dir, "init", "-b", "develop", "github");
  git(join(dir, "github"), "commit", "--allow-empty", "-m", "one");
  git(dir, "clone", "--quiet", join(dir, "github"), "main");
  writeFileSync(join(dir, "main", ".agflow.conf"), "INTEGRATION_BRANCH=develop\n");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("a merge made just after a check shows when the user asks again, not before", async () => {
  const main = join(dir, "main");
  const first = await mainFolderState(main);
  expect(first.behind).toBe(0);
  expect(first.checkedAt).toBeString();

  git(join(dir, "github"), "commit", "--allow-empty", "-m", "merged");
  const again = await mainFolderState(main);
  expect(again).toMatchObject({ behind: 0, checkedAt: first.checkedAt });

  const asked = await mainFolderState(main, true);
  expect(asked.behind).toBe(1);
  expect(asked.checkFailed).toBeUndefined();
  expect(Date.parse(asked.checkedAt!)).toBeGreaterThan(Date.parse(first.checkedAt!));
});

test("when GitHub does not answer it says so and keeps the time of the last answer", async () => {
  const main = join(dir, "main");
  const first = await mainFolderState(main);
  renameSync(join(dir, "github"), join(dir, "gone"));
  expect(await mainFolderState(main, true)).toMatchObject({ checkFailed: true, checkedAt: first.checkedAt });
  // Without asking again it still knows the last try failed.
  expect(await mainFolderState(main)).toMatchObject({ checkFailed: true });
  renameSync(join(dir, "gone"), join(dir, "github"));
  expect((await mainFolderState(main, true)).checkFailed).toBeUndefined();
});
