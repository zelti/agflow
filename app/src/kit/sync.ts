// crew sync: brings the main folder up to date with <remote>/<integration branch> after merges, then
// lets the stack adapter install, build and restart the develop site (Stack.afterSync) and run the pending
// migrations on the local database (Stack.migrate).
//
// The git part is the same for every stack and never risks the user's work: it refuses when the folder
// is on another branch, has uncommitted changes or has commits the remote does not, and only ever
// fast-forwards (no merge, rebase or stash).
//
//   crew sync [--rebuild] [--allow-data-loss] [--json]
//
// --rebuild runs the adapter's part even when nothing new came in (e.g. after a failed build).
// --allow-data-loss runs the pending migrations even when one of them deletes data (the user's call).
// --json prints the result (SyncResult) as the last line of stdout, after the commands' own output.

import type { AfterSync, Migrated, SyncResult } from "../shared/sync.ts";
import type { KitConf } from "./conf.ts";
import { stackFor, type Stack } from "./stack.ts";
import { git } from "./worktree.ts";

export const SYNC_USAGE = `crew sync [--rebuild] [--allow-data-loss] [--json]
                                 bring the main folder up to date with <remote>/<integration branch>
                                 (fast-forward only), then install, build, restart the develop site and
                                 run the pending migrations on the local database (none, if one deletes data
                                 and --allow-data-loss is not given)`;

/** What a stopped sync says, in the kit's English. */
function sentence(r: SyncResult): string {
  switch (r.stop) {
    case "branch":
      return `The main folder is on ${r.branch}, not ${r.expected}: switch it back first (git switch ${r.expected}).`;
    case "dirty":
      return `The main folder has uncommitted changes, so nothing was pulled:\n  ${(r.files ?? []).join("\n  ")}`;
    case "diverged":
      return `The main folder's ${r.expected} has commits that are not on the remote: push them or move them to a branch first.`;
    case "fetch":
      return "git fetch failed (see above): nothing was pulled.";
    case "pull":
      return "git could not fast-forward the main folder (see above).";
    case "install":
      return "The code was pulled, but installing its dependencies failed (see above). Fix it and run: crew sync --rebuild";
    case "build":
      return "The code was pulled, but the build failed (see above). Fix it and run: crew sync --rebuild";
    case "site":
      return "The code was pulled and built, but the develop site did not start (see above). Run again: crew sync --rebuild";
    case "migrate":
      return "The code is up to date, but a migration failed (see above). Fix it and run again: crew sync";
    case "data":
      return `The code is up to date, but no migration was run: these delete data (or could not be read).\n  ${(r.files ?? []).join("\n  ")}\nAsk the user. Only if they agree: crew sync --allow-data-loss`;
    default:
      return "";
  }
}

/** The sync itself (the stack can be given, for tests). */
export function sync(conf: KitConf, opts: { rebuild?: boolean; allowLoss?: boolean; stack?: Stack }, env: NodeJS.ProcessEnv = process.env): SyncResult {
  const root = conf.root;
  const expected = conf.get("INTEGRATION_BRANCH") || "develop";
  const remote = conf.get("REMOTE") || "origin";
  const branch = git(root, ["branch", "--show-current"], true)?.trim() ?? "";
  if (branch !== expected) return { ok: false, stop: "branch", pulled: 0, branch: branch || "(detached)", expected };
  // Untracked files do not block a fast-forward (git refuses by itself if one would be overwritten).
  const dirty = (git(root, ["status", "--porcelain", "--untracked-files=no"], true) ?? "").split("\n").filter(Boolean);
  if (dirty.length) return { ok: false, stop: "dirty", pulled: 0, expected, files: dirty.slice(0, 10).map((l) => l.slice(3)) };
  if (git(root, ["fetch", "--quiet", remote, expected]) === undefined) return { ok: false, stop: "fetch", pulled: 0, expected };
  const upstream = `${remote}/${expected}`;
  const ahead = Number(git(root, ["rev-list", "--count", `${upstream}..HEAD`], true)?.trim() ?? "0");
  if (ahead > 0) return { ok: false, stop: "diverged", pulled: 0, expected };
  const before = git(root, ["rev-parse", "HEAD"], true)?.trim() ?? "";
  const pulled = Number(git(root, ["rev-list", "--count", `HEAD..${upstream}`], true)?.trim() ?? "0");
  if (pulled > 0 && git(root, ["merge", "--ff-only", "--quiet", upstream]) === undefined) return { ok: false, stop: "pull", pulled: 0, expected };
  const changed = pulled > 0 ? (git(root, ["diff", "--name-only", before, "HEAD"], true) ?? "").split("\n").filter(Boolean) : [];
  const stack = opts.stack ?? stackFor(conf, env);
  const after: AfterSync = pulled || opts.rebuild ? (stack.afterSync?.(root, changed, !!opts.rebuild) ?? { ok: true }) : { ok: true };
  // Always looked at: a git pull by hand, or a sync that stopped, may have left some pending.
  const db: Migrated = (after.ok && stack.migrate?.(root, !!opts.allowLoss)) || { ok: true };
  return {
    ok: after.ok && db.ok,
    ...(after.stop || db.stop ? { stop: after.stop ?? db.stop } : {}),
    pulled,
    expected,
    ...(db.risky ? { files: db.risky } : {}),
    ...(db.ran ? { migrated: db.ran } : {}),
    ...(db.left ? { migrations: db.left } : {}),
    ...(after.site ? { site: after.site } : {}),
  };
}

/** Runs `crew sync <args…>`; returns the exit code (0 when it ended well). */
export function runSync(args: string[], conf: KitConf, env: NodeJS.ProcessEnv = process.env): number {
  if (args.includes("-h") || args.includes("--help")) {
    console.log(SYNC_USAGE);
    return 0;
  }
  const json = args.includes("--json");
  const result = sync(conf, { rebuild: args.includes("--rebuild"), allowLoss: args.includes("--allow-data-loss") }, env);
  if (json) console.log(JSON.stringify(result));
  else if (result.ok) {
    console.log(result.pulled ? `Main folder up to date: ${result.pulled} new commit(s).` : "Main folder already up to date.");
    if (result.migrated) console.log(`${result.migrated} migration(s) run on the local database.`);
    if (result.migrations) console.log(`${result.migrations} pending migration(s) not run: the database in .env is not a local one.`);
    if (result.site) console.log(`Develop site: ${result.site}`);
  } else process.stderr.write(`${sentence(result)}\n`);
  return result.ok ? 0 : 1;
}
