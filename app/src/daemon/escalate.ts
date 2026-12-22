// Escalation (#31): a worker agflow started that ends its turn without finishing the ticket gets help from a
// stronger planner, preferably from the other company, who revises the plan on the ticket; the worker then goes on
// with it. A ticket that is done, has an open PR, or is blocked on a question for the user is left alone.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { suggest, sameVendorPools, type Estimate, type Suggestion } from "../shared/balancer.ts";
import type { QuotaSnapshot, SessionInfo } from "../shared/types.ts";

const run = promisify(execFile);

/** How a worker's turn left its ticket. */
export type WorkerOutcome = "done" | "pr-open" | "blocked" | "stuck";

export interface OutcomeProbe {
  /** Ticket numbers marked blocked, and those merged into the integration branch (crew ticket board). */
  board(): Promise<{ blocked: number[]; ready: number[] }>;
  /** The URL of an open PR for the worktree's branch, if any. */
  openPr(): Promise<string | undefined>;
}

export async function workerOutcome(ticket: number, probe: OutcomeProbe): Promise<WorkerOutcome> {
  const board = await probe.board();
  if (board.ready.includes(ticket)) return "done";
  if (board.blocked.includes(ticket)) return "blocked";
  return (await probe.openPr()) ? "pr-open" : "stuck";
}

/** Blocked and ready tickets from `crew ticket board`'s sections. */
export function parseBoardSummary(stdout: string): { blocked: number[]; ready: number[] } {
  const out = { blocked: [] as number[], ready: [] as number[] };
  let section: "blocked" | "ready" | undefined;
  for (const line of stdout.split("\n")) {
    if (/^\S/.test(line)) {
      section = line.startsWith("Blocked:") ? "blocked" : /^In \S+, not published:/.test(line) ? "ready" : undefined;
      continue;
    }
    const n = /^\s+#(\d+)\t/.exec(line)?.[1];
    if (section && n) out[section].push(Number(n));
  }
  return out;
}

/** The open PR of the worktree's branch, through gh; undefined without a GitHub repo or gh. */
export async function openPrOf(cwd: string, repo: string): Promise<string | undefined> {
  if (!repo) return undefined;
  try {
    const branch = (await run("git", ["-C", cwd, "branch", "--show-current"])).stdout.trim();
    if (!branch) return undefined;
    const { stdout } = await run("gh", ["pr", "list", "--repo", repo, "--head", branch, "--state", "open", "--json", "url", "--jq", ".[0].url // empty"]);
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

/** The planner to call in: at least "high", and from the other company than the worker when its quota allows. */
export function escalationPlanner(
  worker: SessionInfo,
  estimate: Estimate | undefined,
  quota: QuotaSnapshot[],
  excluded: readonly string[],
): Suggestion | undefined {
  const base = { role: "planner" as const, quota, minLevel: 2 as const, ...(estimate ? { estimate: { ...estimate, plan: undefined } } : {}) };
  return (
    suggest({ ...base, excluded: [...excluded, ...sameVendorPools(worker.choice.pool)] }) ??
    suggest({ ...base, excluded })
  );
}

export function escalationPrompt(worker: SessionInfo, round: number, max: number, context: string): string {
  return [
    `Ticket #${worker.ticket} needs a revised plan. The worker building it (${worker.choice.agent} ${worker.choice.model}) ended its turn without finishing: no PR, not merged, and no question for the user on the ticket. This is escalation ${round} of at most ${max}.`,
    `Its worktree is .worktrees/t${worker.ticket} (read it; this session is read-only: do not edit files or the board).`,
    "Find out where it got stuck (run .agflow/crew check " + worker.ticket + " if the checks may be failing), then reply with the revised plan: what went wrong in one or two lines, then the concrete next steps for the worker.",
    "If no plan can unblock the worker (it needs a decision, an access or a setting only the user can give, or its environment is broken), start your reply with the line `NEEDS USER:` followed by what the user must do, and agflow stops and tells them instead of sending the worker on.",
    "",
    context,
  ].join("\n");
}

/** The planner said only the user can unblock the worker. */
export function needsUser(plan: string): boolean {
  return /^\W*NEEDS USER:/im.test(plan.trimStart().split("\n").slice(0, 3).join("\n"));
}

export function resumePrompt(plan: string): string {
  return [
    "[agflow: you ended your turn without finishing the ticket, so a planner reviewed your work and revised the plan (also saved on the ticket). Go on with it: implement, run the checks and finish the ticket as AGENTS.md says.]",
    "",
    plan,
  ].join("\n");
}
