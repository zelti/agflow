// The repository adapter: where the code and its pull requests live. Today GitHub, through the gh CLI, and
// this file is the only one that calls gh for pull requests; the kit's commands (crew pr) and the daemon ask
// here. Another host (GitLab, Bitbucket, a plain git server) is another file with these same functions.
// The boards (boards/github.ts) use gh() below for the issues.

import { execFile, spawnSync, type SpawnSyncOptions } from "node:child_process";
import { promisify } from "node:util";
import { KitError } from "./session.ts";

const run = promisify(execFile);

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

// ── Pull requests ──────────────────────────────────────────────────────────
// A PR is known by its URL. These do not block (the daemon uses them too).

/** Where to run: the worktree, and the repository ("" lets gh read it from the folder's remote). */
export interface At {
  cwd: string;
  repo: string;
  env?: NodeJS.ProcessEnv;
}

async function pr(at: At, args: string[], timeout = 60_000): Promise<string> {
  try {
    const { stdout } = await run("gh", ["pr", ...args, ...(at.repo ? ["--repo", at.repo] : [])], {
      cwd: at.cwd,
      timeout,
      maxBuffer: 32 * 1024 * 1024,
      ...(at.env ? { env: at.env } : {}),
    });
    return stdout;
  } catch (error) {
    const e = error as NodeJS.ErrnoException & { stderr?: string; stdout?: string };
    if (e.code === "ENOENT") throw new KitError("agflow: gh (GitHub CLI) is not installed.");
    throw new KitError(e.stderr?.trim() || e.stdout?.trim() || e.message);
  }
}

/** Opens a PR and returns its URL. */
export async function openPr(at: At, p: { base: string; head: string; title: string; body: string }): Promise<string> {
  const out = await pr(at, ["create", "--base", p.base, "--head", p.head, "--title", p.title, "--body", p.body]);
  const url = /https?:\/\/\S+/.exec(out)?.[0];
  if (!url) throw new KitError(`agflow: the PR was asked for, but no address came back: ${out.trim() || "(nothing)"}`);
  return url;
}

/** The open PR of a branch, if there is one. */
export async function findPr(at: At, branch: string): Promise<string | undefined> {
  return (await pr(at, ["list", "--head", branch, "--state", "open", "--json", "url", "--jq", ".[0].url // empty"])).trim() || undefined;
}

/** Every open PR: its address, its branch and how its CI goes. */
export async function openPrs(at: At): Promise<{ url: string; branch: string; ci: CiState }[]> {
  const rows = JSON.parse(await pr(at, ["list", "--state", "open", "--limit", "200", "--json", "url,headRefName,statusCheckRollup"])) as {
    url: string;
    headRefName: string;
    statusCheckRollup?: CheckRow[] | null;
  }[];
  return rows.map((r) => ({ url: r.url, branch: r.headRefName, ci: ciOf((r.statusCheckRollup ?? []).map((c) => ({ state: checkState(c) }))) }));
}

/** Closes a PR without merging it and deletes its branch on the host. */
export async function closePr(at: At, url: string): Promise<void> {
  await pr(at, ["close", url, "--delete-branch"]);
}

/** The branch a PR goes into. */
export async function prBase(at: At, url: string): Promise<string> {
  return (await pr(at, ["view", url, "--json", "baseRefName", "--jq", ".baseRefName"])).trim();
}

export async function commentPr(at: At, url: string, body: string): Promise<void> {
  await pr(at, ["comment", url, "--body", body]);
}

export type CiState = "none" | "pending" | "pass" | "fail";

export interface PrState {
  base: string;
  /** The commit the PR's checks ran on. */
  head: string;
  ci: CiState;
  /** The checks that failed, or that have not ended while it is pending. */
  waiting: string[];
}

interface CheckRow {
  name?: string;
  context?: string;
  /** Actions and apps: status + conclusion. Old commit statuses: state. */
  status?: string;
  conclusion?: string | null;
  state?: string;
}

/** The CI of a PR from its checks: one failed is a fail, else one running is pending. */
const ciOf = (checks: { state: CiState }[]): CiState => (["fail", "pending", "pass"] as const).find((s) => checks.some((c) => c.state === s)) ?? "none";

const checkState = (c: CheckRow): Exclude<CiState, "none"> => {
  if (c.state ? ["PENDING", "EXPECTED"].includes(c.state) : c.status !== "COMPLETED") return "pending";
  return ["SUCCESS", "NEUTRAL", "SKIPPED"].includes(c.state ?? c.conclusion ?? "") ? "pass" : "fail";
};

export async function prState(at: At, url: string): Promise<PrState> {
  const row = JSON.parse(await pr(at, ["view", url, "--json", "baseRefName,headRefOid,statusCheckRollup"])) as {
    baseRefName: string;
    headRefOid: string;
    statusCheckRollup?: CheckRow[] | null;
  };
  const checks = (row.statusCheckRollup ?? []).map((c) => ({ name: c.name ?? c.context ?? "check", state: checkState(c) }));
  const ci = ciOf(checks);
  return {
    base: row.baseRefName,
    head: row.headRefOid,
    ci,
    waiting: ci === "fail" || ci === "pending" ? checks.filter((c) => c.state === ci).map((c) => c.name) : [],
  };
}

/** Merges the PR as one commit, only if its last commit is still `head`, and deletes its branch on the host. */
export async function mergePr(at: At, url: string, head: string): Promise<void> {
  await pr(at, ["merge", url, "--squash", "--delete-branch", "--match-head-commit", head]);
}

/** Asks the host to merge the PR by itself once its checks pass; false when the repository does not allow it. */
export async function autoMergePr(at: At, url: string): Promise<boolean> {
  return pr(at, ["merge", "--auto", "--squash", url], 30_000).then(
    () => true,
    () => false,
  );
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

/** Opens the release PR, gh's output going to ours. */
export function prCreate(repo: string, base: string, head: string, title: string, body: string): void {
  ghInherit(["pr", "create", "--repo", repo, "--base", base, "--head", head, "--title", title, "--body", body]);
}
