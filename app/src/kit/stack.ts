// The stack adapter: how to set up, test, build and serve one worktree. The adapters are classes
// in stacks/ (kit 2.7; before, adapters/<ADAPTER>.sh); worktree.ts and check.ts only see Stack.

import type { AfterSync, Migrated } from "../shared/sync.ts";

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
  /** The main folder's site (develop), when the stack keeps one: where merged work can be seen. */
  mainSiteUrl?(): string | undefined;
  /**
   * Makes the worktree's site serve its current code (Go: rebuilds and restarts its forge app); returns
   * whether it worked. Undefined when the stack cannot start the app by itself (node: the agent runs the
   * dev server), so the smoke check before a merge is skipped.
   */
  start?(n: string, dir: string): boolean;
  /**
   * After `crew sync` brought new commits into the main folder (changed: the files they touched), or
   * when asked to rebuild: installs what the new code needs, builds it, and restarts the develop site
   * when the stack keeps one. Undefined when the stack has nothing to do after a pull.
   */
  afterSync?(dir: string, changed: string[], rebuild: boolean): AfterSync;
  /**
   * Runs the main folder's pending migrations on its local database; crew sync calls it every time, after
   * afterSync. When one of them deletes data and allowLoss is not set, it runs none and lists them.
   */
  migrate?(dir: string, allowLoss: boolean): Migrated;
  /** The worktree's public address over a tunnel, when the project set one (tunnelHost); undefined otherwise. */
  publicUrl?(n: string): string | undefined;
  /** Whether the worktree's site is published at publicUrl right now. */
  published?(n: string): boolean;
  /** Publishes the worktree's site at publicUrl, behind a password; returns whether it worked. */
  publish?(n: string): boolean;
  /** Takes the worktree's site off the tunnel (and its DNS record); returns whether it worked. */
  unpublish?(n: string): boolean;
  /** Extra lines about the worktree (ports, database…) printed after it is created. */
  describe?(n: string, dir: string): void;
  /** The command that fixes formatting, for the check's message. */
  readonly formatFix: string;
}

export { stackFor } from "./stacks/index.ts";
