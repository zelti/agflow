// crew pr: a ticket's pull request, on whatever host the project uses (kit 2.14). The agent names only its
// ticket: the branch is its worktree's and the PR always goes into the integration branch.

import { existsSync } from "node:fs";
import { boardFor } from "./boards/index.ts";
import type { KitConf } from "./conf.ts";
import { findPr, mergePr, openPr, prState, type At, type PrState } from "./host.ts";
import { checkNumber, KitError } from "./session.ts";
import { git, wtPath } from "./worktree.ts";

export const PR_USAGE = `The pull request of a ticket, always into the integration branch.

  crew pr open <n> --title '<title>' --body '<what changed, why, how it was verified>'
                                push the ticket's branch and open its PR, with the line that ties it to
                                the ticket; if it is already open, only push and print its address
  crew pr checks <n> [--wait]   how its CI is going: pass, fail, pending or none; --wait waits for the end
                                (exits 0 on pass or none, 1 on fail, 8 while pending)
  crew pr merge <n>             merge it, with its CI passed`;

/** How often --wait looks, how long a PR may show no checks before it counts as having none, and when it gives up. */
export const PACE = { every: 15_000, settle: 45_000, limit: 45 * 60_000 };

/** Reads the PR's state until its checks end (wait), or at least until they had time to show up. */
export async function settledState(read: () => Promise<PrState>, wait: boolean, pace = PACE): Promise<PrState> {
  const start = Date.now();
  for (;;) {
    const state = await read();
    const spent = Date.now() - start;
    const more = state.ci === "none" ? spent < pace.settle : wait && state.ci === "pending" && spent < pace.limit;
    if (!more) return state;
    await new Promise((done) => setTimeout(done, pace.every));
  }
}

/** Only --title and --body, each with its text ("--title=x" too). */
function texts(args: string[]): { title?: string; body?: string } {
  const out: { title?: string; body?: string } = {};
  for (let i = 0; i < args.length; i++) {
    const m = /^--(title|body)(?:=([\s\S]*))?$/.exec(args[i]!);
    if (!m) throw new KitError(`agflow: crew pr open does not take '${args[i]}'.\n\n${PR_USAGE}`);
    out[m[1] as "title" | "body"] = m[2] ?? args[++i] ?? "";
  }
  return out;
}

export async function runPr(args: string[], conf: KitConf, env: NodeJS.ProcessEnv = process.env, pace = PACE): Promise<number> {
  const [cmd, number, ...rest] = args;
  if (cmd !== "open" && cmd !== "checks" && cmd !== "merge") {
    console.log(PR_USAGE);
    return ["help", "-h", "--help"].includes(cmd ?? "") ? 0 : 1;
  }
  const n = checkNumber(number);
  const integration = conf.get("INTEGRATION_BRANCH");
  const dir = wtPath(conf, n);
  if (!existsSync(dir)) throw new KitError(`No worktree for ticket #${n} (create it with: .agflow/crew ticket take).`);
  if (!conf.get("REPO")) throw new KitError("No repo in the project's conf, so there is nowhere to open a PR: tell the user.");
  const branch = (git(dir, ["branch", "--show-current"]) ?? "").trim();
  if (!branch || branch === integration || branch === conf.get("RELEASE_BRANCH")) {
    throw new KitError(`The worktree of ticket #${n} is on '${branch || "no branch"}', not on the ticket's own branch.`);
  }
  const at: At = { cwd: dir, repo: conf.get("REPO"), env };

  if (cmd === "open") {
    const { title, body = "" } = texts(rest);
    if (git(dir, ["status", "--porcelain", "--untracked-files=no"])?.trim()) throw new KitError("There are changes without a commit: commit them first.");
    if (git(dir, ["push", "--quiet", "-u", conf.get("REMOTE"), `HEAD:refs/heads/${branch}`]) === undefined) {
      throw new KitError("The branch could not be pushed; see the message above. Nothing was opened.");
    }
    const open = await findPr(at, branch);
    if (open) {
      console.log(`${open}\nIt was already open: your commits are pushed to it.`);
      return 0;
    }
    if (!title?.trim()) throw new KitError("Missing --title '<title>'");
    const ref = boardFor(conf).prRef(n);
    const text = body.includes(ref) ? body : `${ref}\n\n${body}`.trim();
    console.log(await openPr(at, { base: integration, head: branch, title, body: text }));
    return 0;
  }

  const url = await findPr(at, branch);
  if (!url) throw new KitError(`Ticket #${n} has no open PR (branch ${branch}). Open it with: .agflow/crew pr open ${n} --title '…' --body '…'`);
  if (cmd === "checks") {
    const wait = rest.includes("--wait");
    const state = wait ? await settledState(() => prState(at, url), true, pace) : await prState(at, url);
    console.log(`${state.ci}${state.waiting.length ? `: ${state.waiting.join(", ")}` : ""}\n${url}`);
    return state.ci === "fail" ? 1 : state.ci === "pending" ? 8 : 0;
  }

  const state = await settledState(() => prState(at, url), false, pace);
  if (state.base !== integration) throw new KitError(`This PR goes into '${state.base}', not into ${integration}: not merging it.`);
  if (state.ci === "fail") throw new KitError(`Not merged: its CI failed (${state.waiting.join(", ")}). Fix it and push.`);
  if (state.ci === "pending") throw new KitError(`Not merged: its CI has not ended. Wait for it with: .agflow/crew pr checks ${n} --wait`);
  if ((git(dir, ["rev-parse", "HEAD"]) ?? "").trim() !== state.head) {
    throw new KitError(`Not merged: the worktree and the PR are not on the same commit. Push yours with: .agflow/crew pr open ${n}`);
  }
  await mergePr(at, url, state.head);
  console.log(`Merged into ${integration}${state.ci === "none" ? " (the project has no CI)" : ""}: ${url}`);
  return 0;
}
