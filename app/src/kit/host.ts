// The code host: GitHub through the gh CLI (a GitLab host would replace this file).

import { spawnSync, type SpawnSyncOptions } from "node:child_process";
import { KitError } from "./session.ts";

/** Runs gh and returns its stdout; throws KitError with gh's message when it fails. */
export function gh(args: string[], options: SpawnSyncOptions = {}): string {
  const res = spawnSync("gh", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, ...options });
  if (res.error) {
    throw new KitError((res.error as NodeJS.ErrnoException).code === "ENOENT" ? "agflow: gh (GitHub CLI) is not installed." : res.error.message);
  }
  if (res.status !== 0) throw new KitError(String(res.stderr ?? "").trim() || `gh ${args.slice(0, 2).join(" ")} failed`);
  return String(res.stdout ?? "");
}

/** gh, ignoring a failure (labels that already exist, a label already removed…). */
export function ghQuiet(args: string[]): void {
  spawnSync("gh", args, { stdio: "ignore" });
}

/** gh with its output going straight to ours (as the bash kit printed it). */
export function ghInherit(args: string[]): void {
  const res = spawnSync("gh", args, { stdio: ["ignore", "inherit", "inherit"] });
  if (res.status !== 0) throw new KitError("");
}

export function prCreate(repo: string, base: string, head: string, title: string, body: string): void {
  ghInherit(["pr", "create", "--repo", repo, "--base", base, "--head", head, "--title", title, "--body", body]);
}

interface PrRow {
  number: number;
  title: string;
  headRefName: string;
  baseRefName: string;
  statusCheckRollup?: { conclusion?: string | null }[];
}

/** "Open PRs:" and one line per open PR with its CI, or nothing without REPO or gh. */
export function prSummary(repo: string): string[] {
  if (!repo) return [];
  let rows: PrRow[];
  try {
    rows = JSON.parse(
      gh(["pr", "list", "--repo", repo, "--state", "open", "--json", "number,title,headRefName,baseRefName,statusCheckRollup"]),
    ) as PrRow[];
  } catch (error) {
    if (error instanceof KitError && error.message.includes("not installed")) return [];
    process.stderr.write("agflow: could not list pull requests\n");
    return ["Open PRs:"];
  }
  return [
    "Open PRs:",
    ...rows.map((pr) => {
      const ci = [...new Set((pr.statusCheckRollup ?? []).map((c) => c.conclusion ?? ""))].sort().join(",");
      return `  #${pr.number}\t${pr.title}\t${pr.headRefName} → ${pr.baseRefName}\tCI: ${ci || "pending"}`;
    }),
  ];
}
