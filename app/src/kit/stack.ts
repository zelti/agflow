// The stack adapter: how to set up, test, build and serve one worktree. The adapters are classes
// in stacks/ (kit 2.7; before, adapters/<ADAPTER>.sh); worktree.ts and check.ts only see Stack.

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

export { stackFor } from "./stacks/index.ts";
