// crew check <n> [--force]: checks a ticket before it is considered finished (kit 2.4: in
// TypeScript; was core/check.sh). Used by the stop hook, and runnable by hand.
//
// Only what the ticket changed against the integration branch is checked (merge-base, untracked
// files included). For each changed file the stack adapter's check plan says what it triggers:
//   test     the worktree's tests            format   the formatter in check mode, changed files only
//   build    the production build            bash     bash -n on the file
// Returns 0 if everything passes (or there is nothing to check) and 1 if something fails; the
// details go to stderr. A fingerprint of the passing state is kept so it is not checked twice.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import type { KitConf } from "./conf.ts";
import { checkNumber } from "./session.ts";
import { stackFor } from "./stack.ts";
import { baseRef, git, wtPath } from "./worktree.ts";

const lines = (s: string | undefined) => (s ?? "").split("\n").filter(Boolean);

/** Where git keeps a per-worktree file (check-ok, check.log, check-tries). */
export function gitPath(dir: string, name: string): string {
  return (git(dir, ["rev-parse", "--path-format=absolute", "--git-path", name]) ?? join(dir, ".git", name)).trim();
}

export interface CheckResult {
  ok: boolean;
  /** What stderr got: "Check of ticket #n: OK", or the failures and the log's last lines. */
  report: string;
}

export function check(conf: KitConf, n: string, force = false, env: NodeJS.ProcessEnv = process.env): CheckResult {
  const pass = { ok: true, report: "" };
  const dir = wtPath(conf, n);
  if (!existsSync(dir)) return pass;
  const stateFile = gitPath(dir, "check-ok");
  const logFile = gitPath(dir, "check.log");

  const head = (git(dir, ["rev-parse", "HEAD"], true) ?? "").trim();
  const base = (git(dir, ["merge-base", "HEAD", baseRef(conf)], true) ?? head).trim();
  const untracked = lines(git(dir, ["ls-files", "--others", "--exclude-standard"]));
  const changed = [...new Set([...lines(git(dir, ["diff", "--name-only", base])), ...untracked])].sort();
  if (!changed.length) return { ok: true, report: `Check of ticket #${n}: nothing changed against ${baseRef(conf)}.` };

  // Fingerprint of the current state: if it passed before, don't check it again.
  const hash = createHash("sha1").update(head).update(git(dir, ["diff", base]) ?? "");
  for (const file of untracked) {
    try {
      hash.update(file).update(readFileSync(join(dir, file)));
    } catch {}
  }
  const fingerprint = hash.digest("hex");
  if (!force && existsSync(stateFile) && readFileSync(stateFile, "utf8").trim() === fingerprint) {
    return { ok: true, report: `Check of ticket #${n}: OK (already checked, nothing changed since; --force checks again).` };
  }

  const stack = stackFor(conf, env);
  const plan = stack.checkPlan(changed.filter((f) => existsSync(join(dir, f))));
  const has = (kind: string) => [...plan.values()].some((k) => k.includes(kind as never));
  const filesFor = (kind: string) => [...plan].filter(([, k]) => k.includes(kind as never)).map(([f]) => f);

  const crew = ".agflow/crew";
  const failures: string[] = [];
  writeFileSync(logFile, "");
  const log = { log: logFile };

  for (const file of filesFor("bash")) {
    const res = spawnSync("bash", ["-n", join(dir, file)], { encoding: "utf8" });
    if (res.status !== 0) {
      appendFileSync(logFile, `${res.stdout ?? ""}${res.stderr ?? ""}`);
      failures.push(`Syntax error in ${file} (bash -n)`);
    }
  }
  const formatFiles = filesFor("format");
  if (formatFiles.length && stack.formatCheck && !stack.formatCheck(n, dir, formatFiles, log)) {
    failures.push(`Formatting is off.${stack.formatFix ? ` Fix it with: ${crew} wt run ${n} ${stack.formatFix}` : ""}`);
  }
  if (has("build") && stack.build && !stack.build(n, dir, log)) failures.push("The build failed");
  if (has("test") && stack.test(n, dir, [], log) !== 0) failures.push(`Tests are failing (${crew} wt test ${n})`);

  if (failures.length) {
    const tail = readFileSync(logFile, "utf8").replace(/\x1b\[[0-9;]*m/g, "").split("\n");
    if (tail.at(-1) === "") tail.pop();
    return {
      ok: false,
      report: [
        `Check of ticket #${n}: FAILED`,
        ...failures.map((f) => `- ${f}`),
        `Last lines of the log (${logFile}):`,
        ...tail.slice(-40),
      ].join("\n"),
    };
  }
  writeFileSync(stateFile, `${fingerprint}\n`);
  return { ok: true, report: `Check of ticket #${n}: OK` };
}

export function runCheck(args: string[], conf: KitConf, env: NodeJS.ProcessEnv = process.env): number {
  const force = args.includes("--force");
  const n = checkNumber(args.filter((a) => a !== "--force")[0]);
  const result = check(conf, n, force, env);
  if (result.report) process.stderr.write(`${result.report}\n`);
  return result.ok ? 0 : 1;
}
