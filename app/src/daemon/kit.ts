// Kit lifecycle operations shared by the daemon HTTP API and the CLI:
// checking project kit status, installing the global kit, and opening kit-update PRs.

import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { kitRoot } from "../cli/kit.ts";
import { syncProject } from "../kit/install/sync.ts";
import {
  compareVersions,
  installedKit,
  kitConf,
  projectKit,
  type ProjectKitInfo,
} from "../shared/kit.ts";
import type { Project } from "../shared/types.ts";
import { readConfText } from "./projects.ts";

const execFileAsync = promisify(execFile);

export interface KitProjectStatus extends ProjectKitInfo {
  name: string;
  needsUpdate: boolean;
  /** What an update would do, from update.sh --check: "update AGENTS.md", "remove .agents/hooks.json"… */
  changes?: string[];
}

export interface KitStatusResponse {
  installed?: string;
  latest?: string;
  projects: KitProjectStatus[];
}

export interface KitInstallResult {
  ok: true;
  installed?: string;
  path: string;
  output: string;
}

export interface KitUpdateResult {
  project: string;
  status: "up-to-date" | "pr" | "error";
  url?: string;
  /** The files the PR changes. */
  files?: string[];
  /** "auto": GitHub merges the PR once its checks pass; "manual": the repository has no auto-merge, merge it by hand. */
  merge?: "auto" | "manual";
  message?: string;
}

/** "would update  AGENTS.md" → "update AGENTS.md": the lines of update.sh --check that name a change. */
export function pendingChanges(output: string): string[] {
  const out: string[] = [];
  for (const line of output.split("\n")) {
    const m = /^would (create|update|remove|move|chmod)\s+(.+)$/.exec(line.trim());
    if (m) out.push(`${m[1]} ${m[2]}`);
  }
  return out;
}

export interface KitOpOptions {
  /** Override the agflow checkout directory (also reads AGFLOW_KIT_SRC / AGFLOW_SRC). */
  kitSrc?: string;
  /** Skip `gh pr merge --auto --squash` after opening the PR. */
  noMerge?: boolean;
  /** Override environment variables for child processes (used in tests). */
  env?: NodeJS.ProcessEnv;
}

export function resolveKitSrc(override?: string): string {
  const dir = override ?? process.env.AGFLOW_KIT_SRC;
  if (dir) return dir;
  return kitRoot();
}

/** The kit version of the agflow checkout (`<kitSrc>/VERSION`), if readable. */
export function latestKitVersion(kitSrc?: string): string | undefined {
  try {
    return readFileSync(join(resolveKitSrc(kitSrc), "VERSION"), "utf8").trim() || undefined;
  } catch {
    return undefined;
  }
}

interface CmdResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

async function runCmd(
  file: string,
  args: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number } = {},
): Promise<CmdResult> {
  try {
    const { stdout, stderr } = await execFileAsync(file, [...args], {
      cwd: options.cwd,
      env: options.env ?? process.env,
      encoding: "utf8",
      timeout: options.timeout ?? 60_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return { exitCode: 0, stdout, stderr };
  } catch (err) {
    const e = err as { code?: number | string; stdout?: string; stderr?: string; message?: string };
    const exitCode = typeof e.code === "number" ? e.code : 1;
    return {
      exitCode,
      stdout: typeof e.stdout === "string" ? e.stdout : "",
      stderr: typeof e.stderr === "string" ? e.stderr : (e.message ?? String(err)),
    };
  }
}

/**
 * Checks whether a project has pending kit updates (exit 0 = up to date, exit 3 = needs update).
 * Runs the TypeScript installer in-process when `kitSrc` is a full agflow checkout.
 */
export async function checkProjectUpdate(
  projectPath: string,
  options: Pick<KitOpOptions, "kitSrc" | "env"> = {},
): Promise<{ status: "up-to-date" | "needs-update" | "error"; output: string }> {
  const kitSrc = resolveKitSrc(options.kitSrc);
  if (existsSync(join(kitSrc, "templates")) && existsSync(join(kitSrc, "installer", "KIT_MIN"))) {
    try {
      const res = syncProject(projectPath, { kitSrc, check: true, env: options.env });
      const output = res.lines.join("\n").trim();
      return { status: res.exitCode === 3 ? "needs-update" : "up-to-date", output };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { status: "error", output: message };
    }
  }
  const script = join(kitSrc, "update.sh");
  const res = await runCmd("bash", [script, "--check", projectPath], {
    env: options.env,
    timeout: 30_000,
  });
  const output = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n");
  if (res.exitCode === 0) return { status: "up-to-date", output };
  if (res.exitCode === 3) return { status: "needs-update", output };
  return { status: "error", output: output || `update.sh --check exited with ${res.exitCode}` };
}

/** Builds the `GET /kit` status payload for all registered projects. */
export async function getKitStatus(
  projects: readonly Project[],
  options: Pick<KitOpOptions, "kitSrc" | "env"> = {},
): Promise<KitStatusResponse> {
  const installed = installedKit();
  const latest = latestKitVersion(options.kitSrc);
  const rows: KitProjectStatus[] = [];

  for (const project of projects) {
    const info = projectKit(project.path);
    let needsUpdate = false;
    let changes: string[] = [];
    try {
      const check = await checkProjectUpdate(project.path, options);
      if (check.status === "needs-update") {
        needsUpdate = true;
        changes = pendingChanges(check.output);
      } else if (check.status === "error") {
        // Fallback when update.sh --check is unavailable or fails on an old checkout.
        needsUpdate = info.layout === "repo" && !!info.version && !!latest && compareVersions(info.version, latest) < 0;
      }
    } catch {
      needsUpdate = info.layout === "repo" && !!info.version && !!latest && compareVersions(info.version, latest) < 0;
    }

    rows.push({
      name: project.name,
      layout: info.layout,
      ...(info.version ? { version: info.version } : {}),
      ...(info.min ? { min: info.min } : {}),
      needsUpdate,
      ...(changes.length ? { changes } : {}),
    });
  }

  return {
    ...(installed ? { installed } : {}),
    ...(latest ? { latest } : {}),
    projects: rows,
  };
}

/** Runs `<kitSrc>/install-kit.sh` to install or refresh the machine-wide kit. */
export async function installGlobalKit(
  options: Pick<KitOpOptions, "kitSrc" | "env"> = {},
): Promise<KitInstallResult> {
  const script = join(resolveKitSrc(options.kitSrc), "install-kit.sh");
  const res = await runCmd("bash", [script], { env: options.env, timeout: 60_000 });
  if (res.exitCode !== 0) {
    const detail = res.stderr.trim() || res.stdout.trim() || `install-kit.sh exited with ${res.exitCode}`;
    throw new Error(detail);
  }
  const lines = res.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const installedPath = lines.at(-1) ?? "";
  const installed = installedKit() ?? latestKitVersion(options.kitSrc);
  return {
    ok: true,
    ...(installed ? { installed } : {}),
    path: installedPath,
    output: res.stdout.trim(),
  };
}

async function refExists(repoPath: string, ref: string, env?: NodeJS.ProcessEnv): Promise<boolean> {
  const res = await runCmd("git", ["-C", repoPath, "show-ref", "--quiet", "--verify", ref], { env });
  return res.exitCode === 0;
}

async function pickUniqueBranchAndWorktree(
  projectPath: string,
  remote: string,
  version: string,
  env?: NodeJS.ProcessEnv,
): Promise<{ branch: string; worktreePath: string }> {
  const baseBranch = `chore/agflow-kit-${version}`;
  const baseDir = join(projectPath, ".worktrees", `kit-${version}`);

  for (let suffix = 1; suffix <= 99; suffix++) {
    const tag = suffix === 1 ? "" : `-${suffix}`;
    const branch = `${baseBranch}${tag}`;
    const worktreePath = `${baseDir}${tag}`;
    const localExists = await refExists(projectPath, `refs/heads/${branch}`, env);
    const remoteExists = await refExists(projectPath, `refs/remotes/${remote}/${branch}`, env);
    if (!localExists && !remoteExists && !existsSync(worktreePath)) {
      return { branch, worktreePath };
    }
  }
  throw new Error(`Could not find a free branch/worktree name for ${baseBranch}`);
}

function extractPrUrl(stdout: string): string | undefined {
  const match = /https?:\/\/\S+/.exec(stdout);
  if (match?.[0]) return match[0];
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.at(-1);
}

/**
 * Updates a project's kit via a disposable worktree and opens a PR targeting its integration branch.
 * Leaves the main checkout untouched and always cleans up the worktree before returning.
 */
export async function updateProjectKit(
  project: Project,
  options: KitOpOptions = {},
): Promise<KitUpdateResult> {
  const env = options.env;
  let kitSrc: string;
  try {
    kitSrc = resolveKitSrc(options.kitSrc);
  } catch (err) {
    return {
      project: project.name,
      status: "error",
      message: err instanceof Error ? err.message : String(err),
    };
  }

  // 1. Check whether the project actually has pending kit changes.
  const check = await checkProjectUpdate(project.path, { kitSrc, env });
  if (check.status === "up-to-date") {
    return { project: project.name, status: "up-to-date" };
  }
  if (check.status === "error") {
    return { project: project.name, status: "error", message: check.output };
  }

  // 2. Read REMOTE, INTEGRATION_BRANCH and optional REPO from project conf, then fetch.
  let remote = "origin";
  let integration = "develop";
  let repo = "";
  try {
    const confPath = kitConf(project.path);
    const conf = readConfText(confPath, readFileSync(confPath, "utf8"));
    remote = conf["REMOTE"]?.trim() || "origin";
    integration = conf["INTEGRATION_BRANCH"]?.trim() || "develop";
    repo = conf["REPO"]?.trim() || "";
  } catch {
    // Keep defaults if conf cannot be parsed.
  }

  const fetchRes = await runCmd("git", ["-C", project.path, "fetch", remote, integration], {
    env,
    timeout: 60_000,
  });
  if (fetchRes.exitCode !== 0) {
    return {
      project: project.name,
      status: "error",
      message: `git fetch ${remote} ${integration} failed: ${fetchRes.stderr.trim() || fetchRes.stdout.trim()}`,
    };
  }

  const version = latestKitVersion(kitSrc) ?? "latest";
  let branch: string;
  let worktreePath: string;
  try {
    ({ branch, worktreePath } = await pickUniqueBranchAndWorktree(project.path, remote, version, env));
  } catch (err) {
    return {
      project: project.name,
      status: "error",
      message: err instanceof Error ? err.message : String(err),
    };
  }

  // 3. Create disposable worktree from <remote>/<integration>.
  const wtAdd = await runCmd(
    "git",
    ["-C", project.path, "worktree", "add", "-b", branch, worktreePath, `${remote}/${integration}`],
    { env },
  );
  if (wtAdd.exitCode !== 0) {
    return {
      project: project.name,
      status: "error",
      message: `git worktree add failed: ${wtAdd.stderr.trim() || wtAdd.stdout.trim()}`,
    };
  }

  let deleteLocalBranch = false;
  try {
    // 4. Run update.sh inside the worktree and capture output for the PR body.
    const updateScript = join(kitSrc, "update.sh");
    const upd = await runCmd("bash", [updateScript, worktreePath], { env, timeout: 120_000 });
    if (upd.exitCode !== 0) {
      deleteLocalBranch = true;
      return {
        project: project.name,
        status: "error",
        message: `update.sh failed: ${upd.stderr.trim() || upd.stdout.trim()}`,
      };
    }
    const updateNotes = [upd.stdout.trim(), upd.stderr.trim()].filter(Boolean).join("\n");

    // 5. Check git status --porcelain in the worktree.
    const st = await runCmd("git", ["-C", worktreePath, "status", "--porcelain"], { env });
    if (!st.stdout.trim()) {
      deleteLocalBranch = true;
      return { project: project.name, status: "up-to-date" };
    }
    // "XY path" or "XY old -> new": the path the PR leaves.
    const files = st.stdout
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => l.slice(3).split(" -> ").pop()!.replace(/^"|"$/g, ""));

    const add = await runCmd("git", ["-C", worktreePath, "add", "-A"], { env });
    if (add.exitCode !== 0) {
      deleteLocalBranch = true;
      return { project: project.name, status: "error", message: `git add failed: ${add.stderr.trim()}` };
    }

    const commit = await runCmd("git", ["-C", worktreePath, "commit", "-m", `chore: agflow kit ${version}`], {
      env,
    });
    if (commit.exitCode !== 0) {
      deleteLocalBranch = true;
      return {
        project: project.name,
        status: "error",
        message: `git commit failed: ${commit.stderr.trim() || commit.stdout.trim()}`,
      };
    }

    const push = await runCmd("git", ["-C", worktreePath, "push", "-u", remote, branch], {
      env,
      timeout: 60_000,
    });
    if (push.exitCode !== 0) {
      deleteLocalBranch = true;
      return {
        project: project.name,
        status: "error",
        message: `git push failed: ${push.stderr.trim() || push.stdout.trim()}`,
      };
    }

    const prBody = updateNotes || `Update agflow kit to ${version}.`;
    const prArgs = [
      "pr",
      "create",
      "--base",
      integration,
      "--head",
      branch,
      "--title",
      `agflow kit ${version}`,
      "--body",
      prBody,
      ...(repo ? ["--repo", repo] : []),
    ];
    const pr = await runCmd("gh", prArgs, { cwd: worktreePath, env, timeout: 60_000 });
    if (pr.exitCode !== 0) {
      return {
        project: project.name,
        status: "error",
        message: `gh pr create failed: ${pr.stderr.trim() || pr.stdout.trim()}`,
      };
    }

    const url = extractPrUrl(pr.stdout);
    let merge: "auto" | "manual" = "manual";

    if (!options.noMerge && url) {
      const mergeArgs = ["pr", "merge", "--auto", "--squash", url, ...(repo ? ["--repo", repo] : [])];
      const res = await runCmd("gh", mergeArgs, { cwd: worktreePath, env, timeout: 30_000 });
      if (res.exitCode === 0) merge = "auto";
    }

    return {
      project: project.name,
      status: "pr",
      ...(url ? { url } : {}),
      ...(files.length ? { files } : {}),
      merge,
    };
  } finally {
    // 6. Always remove the disposable worktree; delete the local branch only if nothing was pushed.
    await runCmd("git", ["-C", project.path, "worktree", "remove", "--force", worktreePath], { env });
    await runCmd("git", ["-C", project.path, "worktree", "prune"], { env });
    if (deleteLocalBranch) {
      await runCmd("git", ["-C", project.path, "branch", "-D", branch], { env });
    }
  }
}
