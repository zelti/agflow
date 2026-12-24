// Cross-vendor review (#32): a worker's PR is read by a model from the other company before merge. agflow posts
// the review on the PR; when it asks for changes the worker gets them, and the PR is reviewed again (a few rounds).

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { suggest, sameVendorPools, type Estimate, type Suggestion } from "../shared/balancer.ts";
import { AGENTS, modelLabel } from "../shared/agents.ts";
import type { AgentKind, ModelChoice, QuotaSnapshot, SessionInfo } from "../shared/types.ts";

const run = promisify(execFile);

export type Verdict = "approve" | "changes";

/** The verdict line the reviewer ends with; the last one wins. */
export function parseVerdict(reply: string): Verdict | undefined {
  const all = [...reply.matchAll(/^\W*VERDICT:\s*(approve|changes)\b/gim)];
  const last = all.at(-1)?.[1]?.toLowerCase();
  return last === "approve" || last === "changes" ? last : undefined;
}

export interface ReviewerPick {
  agent?: AgentKind;
  model?: string;
  effort?: string;
}

/**
 * Who reviews: a pick (the panel's button, or config.json review) wins; else the balancer's planning model, from the
 * other company than the worker when its quota allows, else from any.
 */
export function reviewerFor(
  worker: SessionInfo,
  estimate: Estimate | undefined,
  quota: QuotaSnapshot[],
  excluded: readonly string[],
): Suggestion | undefined {
  const base = { role: "planner" as const, quota, ...(estimate ? { estimate: { ...estimate, plan: undefined } } : {}) };
  return suggest({ ...base, excluded: [...excluded, ...sameVendorPools(worker.choice.pool)] }) ?? suggest({ ...base, excluded });
}

export function describe(choice: Pick<ModelChoice, "agent" | "model" | "effort">): string {
  return `${AGENTS[choice.agent].label} · ${modelLabel(choice.model)}${choice.effort ? ` (${choice.effort})` : ""}`;
}

/** The commit the PR's diff starts from, so the reviewer can run `git diff <base> HEAD` (read-only sessions may). */
export async function prDiffBase(cwd: string, pr: string): Promise<string | undefined> {
  try {
    const baseRef = (await run("gh", ["pr", "view", pr, "--json", "baseRefName", "--jq", ".baseRefName"], { cwd })).stdout.trim();
    if (!baseRef) return undefined;
    await run("git", ["-C", cwd, "fetch", "-q", "origin", baseRef]).catch(() => {});
    return (await run("git", ["-C", cwd, "merge-base", "HEAD", `origin/${baseRef}`])).stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

export async function commentOnPr(cwd: string, pr: string, body: string): Promise<void> {
  await run("gh", ["pr", "comment", pr, "--body", body], { cwd });
}

export function reviewPrompt(worker: SessionInfo, pr: string, base: string | undefined, round: number, max: number): string {
  const diff = base ? `git diff ${base} HEAD` : "git diff origin/HEAD...HEAD (or git log -p for the branch's commits)";
  return [
    `Review the pull request ${pr} for ticket #${worker.ticket}, built by another agent (${worker.choice.agent} ${worker.choice.model}). Review round ${round} of at most ${max}.`,
    "You are in the PR's worktree and this session is read-only: do not edit files, the board or the PR; agflow posts your review on the PR and gives your findings to the builder.",
    `Read the ticket and its plan (.agflow/crew ticket show ${worker.ticket}), the project's rules (AGENTS.md), and the change: ${diff}.`,
    "Look for: what the ticket asks that is missing or wrong, bugs, broken edge cases, missing or weak tests, security problems, and breaks of the project's rules. Ignore style a formatter fixes.",
    "Check the design against the plan too: abstractions, layers, options or dependencies the ticket does not need now; logic that repeats what the project already has; pieces that mix responsibilities (data access, business rules, screens). " +
      "Ask for changes only when it has a concrete cost, and say which simpler code does the same; a matter of taste is a nit. Do not ask for patterns or abstractions for future needs.",
    "Reply with your findings, most severe first, each with file:line and the fix. Be brief when there is nothing to fix.",
    "End your reply with exactly one line: `VERDICT: approve` (good to merge, at most nits) or `VERDICT: changes` (something must be fixed first).",
  ].join("\n");
}

export function fixPrompt(review: string, by: string): string {
  return [
    `[agflow: your PR was reviewed by ${by}, who asks for changes (the review is also on the PR). Fix what is right, push to the same branch, and run the checks again. If you disagree with a point, say why in your reply instead of changing it.]`,
    "",
    review,
  ].join("\n");
}

/** What the worker hears once the review approved its PR: now it merges and finishes, as the kit's rules say. */
export function mergePrompt(pr: string, by: string): string {
  return `${by} reviewed your PR (${pr}) and approved it. Now merge it as AGENTS.md says (green CI, then \`.agflow/crew wt smoke <n>\` must pass: if it fails, fix it, push and run it again), mark the ticket with \`.agflow/crew ticket done\` and finish it with \`.agflow/crew ticket finish\`.`;
}

/** The estimate areas that mean the ticket changes what people see: the user then looks at it before the merge. */
const UI_AREAS = /front|ui\b|ux|design|diseñ|view|vista|css|style|estilo|vue|react|blade|livewire|inertia|page|p[aá]gina|screen|pantalla|form|layout/i;

/** Whether the user reviews this ticket's PR before the merge, by the setting and the ticket's estimate. */
export function userReviewsByDefault(setting: "always" | "ui" | "never" | undefined, areas: string[] | undefined): boolean {
  if (setting === "always") return true;
  if (setting === "never") return false;
  return (areas ?? []).some((area) => UI_AREAS.test(area));
}

/** What the worker hears when the user asks for changes after looking at the PR. */
export function userFixPrompt(text: string): string {
  return `The user looked at your PR and asks for changes:\n\n${text}\n\nMake them on the same branch, run the checks, push and wait for CI. Do not merge: the user looks at it again.`;
}
