// The stack adapter: how to set up, test, build and serve one worktree (adapters/<ADAPTER>.sh).
//
// The adapters are still bash until step 4 of the TypeScript kit; BashStack calls their af_*
// functions through the kit's lib.sh, which also loads the project's overrides from .agflow.conf
// (e.g. af_test() { make test; }). Everything else in worktree.ts and check.ts only sees Stack.

import { spawnSync, type StdioOptions } from "node:child_process";
import { existsSync, openSync, closeSync } from "node:fs";
import { join } from "node:path";
import { kitHome } from "../shared/kit.ts";
import type { KitConf } from "./conf.ts";
import { KitError } from "./session.ts";

/** What a changed file asks for: the worktree's tests, the formatter, the build, bash -n. */
export type CheckKind = "test" | "format" | "build" | "bash";

/** Where a stack call's output goes: to ours, or appended to a log file. */
export type Output = "inherit" | { log: string };

export interface Stack {
  readonly name: string;
  setup(n: string, dir: string): boolean;
  teardown(n: string, dir: string): boolean;
  /** Runs a command in the worktree's environment; returns its exit code. */
  run(n: string, dir: string, command: string[]): number;
  /** The worktree's tests; returns their exit code. */
  test(n: string, dir: string, args: string[], out?: Output): number;
  /** What each changed file triggers, in the order given. */
  checkPlan(files: string[]): Map<string, CheckKind[]>;
  /** The formatter in check mode on those files; undefined when the stack has none. */
  formatCheck?(n: string, dir: string, files: string[], out: Output): boolean;
  build?(n: string, dir: string, out: Output): boolean;
  siteUrl?(n: string): string;
  /** Extra lines about the worktree (ports, database…) printed after it is created. */
  describe?(n: string, dir: string): void;
  /** The command that fixes formatting, for the check's message. */
  readonly formatFix: string;
}

/** The kit's bash files (lib.sh, adapters/): AF_HOME, AGFLOW_KIT, the installed kit, this checkout. */
export function kitDir(env: NodeJS.ProcessEnv = process.env): string {
  const here = join(import.meta.dir, "..", "..", "..", "core");
  const dirs = [env.AF_HOME, env.AGFLOW_KIT, join(kitHome(), "current"), here].filter(Boolean) as string[];
  const found = dirs.find((d) => existsSync(join(d, "lib.sh")));
  if (!found) throw new KitError("agflow: the kit was not found (install it: install-kit.sh).");
  return found;
}

// Calls one af_* function after lib.sh loaded the adapter and the conf. "-e" first: with errexit, as
// worktree.sh ran teardown, test and run (setup and the check's calls ran without it, under an if).
const BRIDGE = `
set -uo pipefail
source "$AF_HOME/lib.sh" || exit 97
errexit=false
[[ "$1" == -e ]] && { errexit=true; shift; }
fn="$1"; shift
$errexit && set -e
case "$fn" in
  --info)
    declare -F | sed -n 's/^declare -f[a-z]* \\(af_[a-z_]*\\)$/\\1/p' | tr '\\n' ' '; echo
    printf '%s\\n' "$AF_FORMAT_FIX" ;;
  --plan)
    for f in "$@"; do printf '%s\\t%s\\n' "$f" "$(af_check_plan "$f" | tr '\\n' ' ')"; done ;;
  *) "$fn" "$@" ;;
esac
`;

export class BashStack implements Stack {
  readonly name: string;
  readonly formatFix: string;
  private readonly home: string;
  private readonly fns: Set<string>;

  constructor(
    private readonly conf: KitConf,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {
    this.name = conf.get("ADAPTER");
    this.home = kitDir(env);
    const info = this.call(["--info"], "pipe");
    if (info.status !== 0) throw new KitError(info.stderr.trim() || `agflow: the ${this.name} adapter failed to load.`);
    const [fns = "", fix = ""] = info.stdout.split("\n");
    this.fns = new Set(fns.split(" ").filter(Boolean));
    this.formatFix = fix;
    if (!this.fns.has("af_format_check")) this.formatCheck = undefined;
    if (!this.fns.has("af_build")) this.build = undefined;
    if (!this.fns.has("af_site_url")) this.siteUrl = undefined;
    if (!this.fns.has("af_describe")) this.describe = undefined;
  }

  private call(args: string[], stdio: "pipe" | "inherit" | Output, cwd = this.conf.root) {
    let fd: number | undefined;
    let io: StdioOptions = "pipe";
    if (stdio === "inherit") io = ["ignore", "inherit", "inherit"];
    else if (typeof stdio === "object") {
      fd = openSync(stdio.log, "a");
      io = ["ignore", fd, fd];
    }
    try {
      const res = spawnSync("bash", ["-c", BRIDGE, "agflow-stack", ...args], {
        cwd,
        stdio: io,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        env: { ...this.env, AF_HOME: this.home, AF_ROOT: this.conf.root, ...(this.conf.path ? { AF_CONF: this.conf.path } : {}) },
      });
      return { status: res.status ?? 1, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }

  setup(n: string, dir: string): boolean {
    return this.call(["af_setup", n, dir], "inherit").status === 0;
  }

  teardown(n: string, dir: string): boolean {
    return this.call(["-e", "af_teardown", n, dir], "inherit").status === 0;
  }

  run(n: string, dir: string, command: string[]): number {
    return this.call(["-e", "af_run", n, dir, ...command], "inherit", process.cwd()).status;
  }

  test(n: string, dir: string, args: string[], out: Output = "inherit"): number {
    return this.call([...(out === "inherit" ? ["-e"] : []), "af_test", n, dir, ...args], out).status;
  }

  checkPlan(files: string[]): Map<string, CheckKind[]> {
    const plan = new Map<string, CheckKind[]>();
    if (!files.length) return plan;
    const res = this.call(["--plan", ...files], "pipe");
    for (const line of res.stdout.split("\n")) {
      const tab = line.indexOf("\t");
      if (tab < 0) continue;
      plan.set(line.slice(0, tab), line.slice(tab + 1).split(/\s+/).filter(Boolean) as CheckKind[]);
    }
    return plan;
  }

  formatCheck?(n: string, dir: string, files: string[], out: Output): boolean {
    return this.call(["af_format_check", n, dir, ...files], out).status === 0;
  }

  build?(n: string, dir: string, out: Output): boolean {
    return this.call(["af_build", n, dir], out).status === 0;
  }

  siteUrl?(n: string): string {
    return this.call(["af_site_url", n], "pipe").stdout.trim();
  }

  describe?(n: string, dir: string): void {
    this.call(["af_describe", n, dir], "inherit");
  }
}

export function stackFor(conf: KitConf, env: NodeJS.ProcessEnv = process.env): Stack {
  return new BashStack(conf, env);
}
