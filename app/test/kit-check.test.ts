import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stopDecision } from "../src/hooks/stop.ts";
import { check } from "../src/kit/check.ts";
import { loadConf } from "../src/kit/conf.ts";
import { AGENTS } from "../src/shared/agents.ts";

const git = (cwd: string, ...args: string[]) =>
  spawnSync("git", ["-C", cwd, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { encoding: "utf8" });

/** A project on develop with ticket 4's worktree, without a remote. */
function project(): { root: string; wt: string } {
  const root = mkdtempSync(join(tmpdir(), "agflow-check-"));
  git(root, "init", "-q", "-b", "develop");
  writeFileSync(join(root, ".agflow.conf"), "ADAPTER=node\nBOARD=local\n");
  writeFileSync(join(root, ".gitignore"), ".worktrees/\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "init");
  const wt = join(root, ".worktrees", "t4");
  mkdirSync(join(root, ".worktrees"));
  git(root, "worktree", "add", "-q", "-b", "feat/4", wt);
  return { root, wt };
}

const env = { ...process.env, AF_HOME: join(import.meta.dir, "..", "..", "core") };

describe("crew check", () => {
  test("nothing changed passes; a bash syntax error fails, then passes once fixed", () => {
    const { root, wt } = project();
    const conf = loadConf(root, env);
    expect(check(conf, "4", false, env)).toEqual({ ok: true, report: "Check of ticket #4: nothing changed against develop." });
    writeFileSync(join(wt, "run.sh"), "if then\n");
    const failed = check(conf, "4", false, env);
    expect(failed.ok).toBe(false);
    expect(failed.report).toContain("Check of ticket #4: FAILED\n- Syntax error in run.sh (bash -n)");
    writeFileSync(join(wt, "run.sh"), "echo ok\n");
    expect(check(conf, "4", false, env)).toEqual({ ok: true, report: "Check of ticket #4: OK" });
  });
});

describe("stop hook", () => {
  test("outside a ticket the agent may stop", () => {
    expect(stopDecision({ cwd: tmpdir() }, env)).toBeUndefined();
  });

  test("a failing check keeps the agent working, 3 times, then tells it to report, then lets it stop", () => {
    const { wt } = project();
    writeFileSync(join(wt, "run.sh"), "if then\n");
    const event = { cwd: wt };
    for (const n of [1, 2, 3]) expect(stopDecision(event, env)).toContain(`Attempt ${n} of 3`);
    expect(stopDecision(event, env)).toContain("Stop fixing: comment on the ticket");
    expect(stopDecision(event, env)).toBeUndefined();
  });

  test("each agent's reply format", () => {
    expect(AGENTS.claude.formatStopReply()).toEqual({ exitCode: 0 });
    expect(AGENTS.claude.formatStopReply("fix it")).toEqual({ stderr: "fix it\n", exitCode: 2 });
    expect(AGENTS.agy.formatStopReply()).toEqual({ stdout: '{"decision":"stop"}\n', exitCode: 0 });
    expect(AGENTS.agy.formatStopReply("fix it").stdout).toBe('{"decision":"continue","reason":"fix it"}\n');
  });
});
