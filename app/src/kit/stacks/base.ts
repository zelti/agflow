// Shared machinery of the stack adapters: the commands as data, and how they run.
//
// Every step's command (install, build, test, format check, format fix) is a shell command line with
// a default per stack, and any of them can be replaced from the project's conf:
//   INSTALL_CMD, BUILD_CMD, TEST_CMD, FORMAT_CHECK_CMD, FORMAT_FIX_CMD
// (an empty value means "skip that step"). Arguments (extra test args, changed files) are appended.
// What can't be a command line, such as databases, sites and ports, stays in each stack's code.

import { spawnSync, type StdioOptions } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import type { KitConf } from "../conf.ts";
import type { AfterSync } from "../../shared/sync.ts";
import type { CheckKind, Output, Stack } from "../stack.ts";

export type Step = "install" | "build" | "test" | "formatCheck" | "formatFix";

export const STEP_KEYS: Record<Step, string> = {
  install: "INSTALL_CMD",
  build: "BUILD_CMD",
  test: "TEST_CMD",
  formatCheck: "FORMAT_CHECK_CMD",
  formatFix: "FORMAT_FIX_CMD",
};

/** Where a step's output goes: ours, a log file, or stderr only (stdout dropped). */
export type Io = Output | "quiet";

export function stdio(io: Io): { stdio: StdioOptions; close(): void } {
  if (io === "inherit") return { stdio: ["ignore", "inherit", "inherit"], close() {} };
  if (io === "quiet") return { stdio: ["ignore", "ignore", "inherit"], close() {} };
  const fd = openSync(io.log, "a");
  return { stdio: ["ignore", fd, fd], close: () => closeSync(fd) };
}

/** Runs argv and returns its exit code (127 when it can't start). */
export function exec(argv: string[], opts: { cwd: string; env?: NodeJS.ProcessEnv; io?: Io }): number {
  const io = stdio(opts.io ?? "inherit");
  try {
    const res = spawnSync(argv[0]!, argv.slice(1), { cwd: opts.cwd, env: opts.env ?? process.env, stdio: io.stdio });
    if (res.error) {
      process.stderr.write(`agflow: ${argv[0]}: ${res.error.message}\n`);
      return 127;
    }
    return res.status ?? 1;
  } finally {
    io.close();
  }
}

export abstract class BaseStack implements Stack {
  abstract readonly name: string;

  constructor(
    protected readonly conf: KitConf,
    protected readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  /** The stack's default command for a step in that worktree; undefined skips the step. */
  protected abstract defaultCommand(step: Step, dir: string): string | undefined;

  /** Runs argv in the worktree's environment (a folder and PORT, a container…). */
  protected abstract execIn(n: string, dir: string, argv: string[], io: Io): number;

  abstract setup(n: string, dir: string): boolean;
  abstract teardown(n: string, dir: string): boolean;
  abstract checkPlanOf(file: string): CheckKind[];

  /** The conf's command when it sets the key (even empty), else the stack's default. */
  command(step: Step, dir: string): string | undefined {
    const key = STEP_KEYS[step];
    if (key in this.conf.values) return this.conf.values[key] || undefined;
    return this.defaultCommand(step, dir);
  }

  /** A step's command line with args appended, run in the worktree; 0 when the step is skipped. */
  protected step(step: Step, n: string, dir: string, args: string[], io: Io, env: Record<string, string> = {}): number {
    const command = this.command(step, dir);
    if (!command) return 0;
    const prefix = Object.entries(env).map(([k, v]) => `${k}=${v}`);
    return this.execIn(n, dir, [...(prefix.length ? ["env", ...prefix] : []), "sh", "-c", `${command} "$@"`, "agflow", ...args], io);
  }

  get formatFix(): string {
    return this.command("formatFix", this.conf.root) ?? "";
  }

  run(n: string, dir: string, command: string[]): number {
    return this.execIn(n, dir, command, "inherit");
  }

  test(n: string, dir: string, args: string[], out: Output = "inherit"): number {
    return this.step("test", n, dir, args, out);
  }

  formatCheck(n: string, dir: string, files: string[], out: Output): boolean {
    return this.step("formatCheck", n, dir, files, out) === 0;
  }

  build(n: string, dir: string, out: Output): boolean {
    return this.step("build", n, dir, [], out) === 0;
  }

  /** The files whose change means the dependencies must be installed again (lock files, manifests). */
  protected abstract readonly depFiles: RegExp;

  /** The main folder's "ticket number" for steps run there: ports and names of the develop copy. */
  static readonly MAIN = "0";

  /** Install (when a dependency file changed, or on rebuild) and build, in the main folder. */
  afterSync(dir: string, changed: string[], rebuild: boolean): AfterSync {
    if ((rebuild || changed.some((f) => this.depFiles.test(f))) && this.step("install", BaseStack.MAIN, dir, [], "inherit") !== 0) {
      return { ok: false, stop: "install" };
    }
    if (this.step("build", BaseStack.MAIN, dir, [], "inherit") !== 0) return { ok: false, stop: "build" };
    return { ok: true };
  }

  checkPlan(files: string[]): Map<string, CheckKind[]> {
    return new Map(files.map((f) => [f, this.checkPlanOf(f)]));
  }
}
