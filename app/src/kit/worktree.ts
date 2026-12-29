// crew wt: one disposable worktree per ticket, in .worktrees/ (git-ignored) of the main folder
// (kit 2.4: in TypeScript; was core/worktree.sh). The stack adapter sets each one up.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { KitConf } from "./conf.ts";
import { checkNumber, KitError } from "./session.ts";
import { stackFor, type Stack } from "./stack.ts";

export const WT_USAGE = `crew wt create <n> <branch>   create .worktrees/t<n> from <remote>/<integration branch> and set it
                              up with the stack adapter (deps, build, own databases, own site)
crew wt setup <n>             run the adapter's setup again on an existing worktree, e.g. after
                              create failed half-way (Laravel: recreates its databases from main)
crew wt delete <n>            remove its site, databases, worktree and local branch
crew wt list                  active worktrees
crew wt test <n> [args]       the worktree's tests (against its own test database)
crew wt run <n> <cmd…>        run a command in the worktree's environment
crew wt smoke <n>             before a merge: start the worktree's app with its current code and
                              check that its site answers without a server error
crew wt url <n> [--json]      the worktree's local site, if the stack has one; --json adds its public
                              address and whether it is published
crew wt publish <n>           publish the worktree's site at its public address, behind a password
crew wt unpublish <n>         take it off again (teardown does it too)`;

/** git in a folder: its stdout, or undefined when it fails (its stderr goes to ours). */
export function git(cwd: string, args: string[], quiet = false): string | undefined {
  const res = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", quiet ? "ignore" : "inherit"] });
  return res.status === 0 ? res.stdout : undefined;
}

export function wtPath(conf: KitConf, n: string): string {
  return join(conf.root, ".worktrees", `t${n}`);
}

/** Ref new branches start from and checks diff against: <remote>/<integration> if it exists. */
export function baseRef(conf: KitConf): string {
  const remote = conf.get("REMOTE");
  const integration = conf.get("INTEGRATION_BRANCH");
  const remoteRef = `${remote}/${integration}`;
  return git(conf.root, ["show-ref", "-q", "--verify", `refs/remotes/${remoteRef}`], true) !== undefined ? remoteRef : integration;
}

const mustExist = (conf: KitConf, n: string, how: string): string => {
  const dir = wtPath(conf, n);
  if (!existsSync(dir)) throw new KitError(`No worktree for ticket #${n} (create it with: ${how}).`);
  return dir;
};

/** Runs `crew wt <args…>`; returns the exit code. */
export function runWorktree(args: string[], conf: KitConf, env: NodeJS.ProcessEnv = process.env): number {
  const [cmd, ...rest] = args;
  switch (cmd) {
    case "create":
      return create(conf, checkNumber(rest[0]), rest[1], env);
    case "setup": {
      const n = checkNumber(rest[0]);
      const dir = mustExist(conf, n, ".agflow/crew ticket take");
      const stack = stackFor(conf, env);
      if (!stack.setup(n, dir)) throw new KitError(`The setup of ${dir} failed again; see the output above.`);
      console.log(`Worktree of ticket #${n} set up again.`);
      if (stack.siteUrl) console.log(`Site:    ${stack.siteUrl(n)}`);
      return 0;
    }
    case "delete":
      return remove(conf, checkNumber(rest[0]), env);
    case "list":
      process.stdout.write(git(conf.root, ["worktree", "list"]) ?? "");
      return 0;
    case "test": {
      const n = checkNumber(rest[0]);
      return stackFor(conf, env).test(n, mustExist(conf, n, "crew ticket take"), rest.slice(1));
    }
    case "run": {
      const n = checkNumber(rest[0]);
      const dir = mustExist(conf, n, "crew ticket take");
      if (rest.length < 2) throw new KitError("Missing the command to run.");
      return stackFor(conf, env).run(n, dir, rest.slice(1));
    }
    case "smoke": {
      const n = checkNumber(rest[0]);
      return smoke(stackFor(conf, env), n, mustExist(conf, n, ".agflow/crew ticket take"));
    }
    case "url": {
      if (rest[0] === "main") {
        const stack = stackFor(conf, env);
        const site = stack.mainSiteUrl?.();
        if (!site) throw new KitError(`The '${stack.name}' adapter keeps no site for the main folder.`);
        console.log(site);
        return 0;
      }
      const n = checkNumber(rest[0]);
      const stack = stackFor(conf, env);
      if (!stack.siteUrl) throw new KitError(`The '${stack.name}' adapter has no local site.`);
      if (rest[1] === "--json") {
        const publicUrl = stack.publicUrl?.(n) ?? null;
        console.log(JSON.stringify({ local: stack.siteUrl(n), public: publicUrl, published: publicUrl ? (stack.published?.(n) ?? false) : false }));
      } else console.log(stack.siteUrl(n));
      return 0;
    }
    case "publish":
    case "unpublish": {
      const n = checkNumber(rest[0]);
      const stack = stackFor(conf, env);
      if (!stack.publish || !stack.unpublish || !stack.publicUrl) throw new KitError(`The '${stack.name}' adapter cannot publish a worktree's site.`);
      if (cmd === "publish") {
        mustExist(conf, n, ".agflow/crew ticket take");
        if (!stack.publish(n)) return 1;
        console.log(stack.publicUrl(n));
        return 0;
      }
      return stack.unpublish(n) ? 0 : 1;
    }
    case "help":
    case "-h":
    case "--help":
      console.log(WT_USAGE);
      return 0;
    default:
      console.log(WT_USAGE);
      return 1;
  }
}

export function create(conf: KitConf, n: string, branch: string | undefined, env: NodeJS.ProcessEnv = process.env): number {
  if (!branch) throw new KitError("Missing the branch name");
  const dir = wtPath(conf, n);
  if (existsSync(dir)) {
    console.log(`${dir} already exists (if its setup failed, run: .agflow/crew wt setup ${n}).`);
    return 0;
  }
  const remote = conf.get("REMOTE");
  if (git(conf.root, ["remote", "get-url", remote], true) !== undefined && git(conf.root, ["fetch", "-q", remote]) === undefined) {
    return 1;
  }
  mkdirSync(join(conf.root, ".worktrees"), { recursive: true });
  const exists = git(conf.root, ["show-ref", "-q", "--verify", `refs/heads/${branch}`], true) !== undefined;
  const added = exists
    ? git(conf.root, ["worktree", "add", "-q", dir, branch])
    : git(conf.root, ["worktree", "add", "-q", "--no-track", "-b", branch, dir, baseRef(conf)]);
  if (added === undefined) return 1;
  const stack = stackFor(conf, env);
  if (!stack.setup(n, dir)) {
    process.stderr.write(
      `agflow: the worktree ${dir} was created but its setup failed (dependencies, databases or site may be missing). Fix the cause (e.g. start the services it needs) and run: .agflow/crew wt setup ${n}\n`,
    );
    return 1;
  }
  console.log(`Folder:  ${dir}`);
  console.log(`Branch:  ${branch}`);
  if (stack.siteUrl) console.log(`Site:    ${stack.siteUrl(n)}`);
  stack.describe?.(n, dir);
  return 0;
}

/** Whether a worktree's commits are only here: on no remote branch, and not merged into the integration branch either. */
function onlyHere(conf: KitConf, dir: string): boolean {
  if (git(dir, ["log", "-1", "--format=%h", "HEAD", "--not", "--remotes"], true)?.trim() === "") return false;
  // Its remote branch may be gone after a squash merge: then merging it again would change nothing.
  const remote = conf.get("REMOTE");
  if (git(conf.root, ["remote", "get-url", remote], true) !== undefined) git(conf.root, ["fetch", "-q", remote], true);
  const base = baseRef(conf);
  const merged = git(dir, ["merge-tree", "--write-tree", base, "HEAD"], true)?.trim();
  return !merged || merged !== git(dir, ["rev-parse", `${base}^{tree}`], true)?.trim();
}

export function remove(conf: KitConf, n: string, env: NodeJS.ProcessEnv = process.env): number {
  const dir = wtPath(conf, n);
  let branch = "";
  if (existsSync(dir)) {
    if ((git(dir, ["status", "--porcelain"]) ?? "x").trim()) throw new KitError(`${dir} has uncommitted changes; not deleting it.`);
    if (onlyHere(conf, dir)) {
      throw new KitError(`${dir} has commits that are not on the remote nor in ${conf.get("INTEGRATION_BRANCH")}; not deleting it. Push its branch to keep them. If they are not needed, ask the user.`);
    }
    branch = (git(dir, ["branch", "--show-current"]) ?? "").trim();
  }
  if (!stackFor(conf, env).teardown(n, dir)) return 1;
  if (existsSync(dir)) {
    if (git(conf.root, ["worktree", "remove", dir]) === undefined) return 1;
    if (branch && git(conf.root, ["branch", "-D", branch]) !== undefined) {
      console.log(`Local branch ${branch} deleted (the remote one stays).`);
    }
  }
  git(conf.root, ["worktree", "prune"]);
  console.log(`Worktree of ticket #${n} deleted.`);
  return 0;
}

/** How long the smoke check waits for a site that is still starting. */
const SMOKE_TRIES = 5;

/** The HTTP status of a page (0 when it does not answer), with curl: the kit's commands are synchronous. */
export function httpStatus(url: string): number {
  const res = spawnSync("curl", ["-sk", "-o", "/dev/null", "-w", "%{http_code}", "--max-time", "20", url], { encoding: "utf8" });
  return Number(res.stdout) || 0;
}

/** crew wt smoke: the app starts with the worktree's code and its site answers (below 500). */
export function smoke(stack: Stack, n: string, dir: string, status = httpStatus, wait = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)): number {
  if (!stack.start || !stack.siteUrl) {
    console.log(`The '${stack.name}' adapter cannot start the app by itself: no smoke check. Start it and open its site yourself before the merge.`);
    return 0;
  }
  if (!stack.start(n, dir)) {
    console.error(`Smoke check failed: the app of ticket #${n} did not start (see above). Fix it before the merge.`);
    return 1;
  }
  const url = stack.siteUrl(n);
  let code = 0;
  for (let i = 0; i < SMOKE_TRIES; i++) {
    code = status(url);
    if (code > 0 && code < 500) {
      console.log(`Smoke check passed: ${url} answers (${code}).`);
      return 0;
    }
    if (i < SMOKE_TRIES - 1) wait(2000);
  }
  console.error(`Smoke check failed: ${url} ${code ? `answers ${code}` : "does not answer"}. Read its logs, fix it, and run it again before the merge.`);
  return 1;
}
