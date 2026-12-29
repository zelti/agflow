import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeKitPr, getKitStatus, installGlobalKit, openKitPrs, updateProjectKit } from "../src/daemon/kit.ts";
import { installedKit, kitHome, projectKit } from "../src/shared/kit.ts";
import type { Project } from "../src/shared/types.ts";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
}

function createTempRepoWithRemote(workDir: string, name: string): Project {
  const remoteDir = join(workDir, `${name}-remote.git`);
  const repoDir = join(workDir, name);
  mkdirSync(repoDir, { recursive: true });

  execFileSync("git", ["init", "-q", "--bare", "-b", "develop", remoteDir], { stdio: "pipe" });
  git(repoDir, "init", "-q", "-b", "develop");
  git(repoDir, "config", "user.email", "test@example.test");
  git(repoDir, "config", "user.name", "Test");
  writeFileSync(
    join(repoDir, ".agflow.conf"),
    'BOARD=github-issues\nADAPTER=node\nREPO=owner/demo\nREMOTE=origin\nINTEGRATION_BRANCH=develop\n',
    "utf8",
  );
  mkdirSync(join(repoDir, ".agflow"), { recursive: true });
  writeFileSync(join(repoDir, ".agflow", "crew"), "#!/usr/bin/env bash\nAGFLOW_KIT_MIN=2.1.0\n", "utf8");
  git(repoDir, "add", "-A");
  git(repoDir, "commit", "-qm", "init");
  git(repoDir, "remote", "add", "origin", remoteDir);
  git(repoDir, "push", "-q", "-u", "origin", "develop");

  return { name, path: repoDir, board: "github-issues", stack: "node" };
}

describe("projectKit and global kit helpers", () => {
  let workDir: string;
  let prevKitHome: string | undefined;

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), "agflow-kit-shared-"));
    prevKitHome = process.env.AGFLOW_KIT_HOME;
    process.env.AGFLOW_KIT_HOME = join(workDir, "kit-home");
  });

  afterEach(() => {
    if (prevKitHome === undefined) delete process.env.AGFLOW_KIT_HOME;
    else process.env.AGFLOW_KIT_HOME = prevKitHome;
    rmSync(workDir, { recursive: true, force: true });
  });

  test("detects 1.x repo, 2.0.x repo, 2.1 global, and unknown layouts", () => {
    const p1 = join(workDir, "proj-1x");
    mkdirSync(join(p1, ".agents-flow"), { recursive: true });
    writeFileSync(join(p1, ".agents-flow", "VERSION"), "1.6.0\n", "utf8");
    expect(projectKit(p1)).toEqual({ layout: "repo", version: "1.6.0" });

    const p2 = join(workDir, "proj-20");
    mkdirSync(join(p2, ".agflow"), { recursive: true });
    writeFileSync(join(p2, ".agflow", "VERSION"), "2.0.4\n", "utf8");
    expect(projectKit(p2)).toEqual({ layout: "repo", version: "2.0.4" });

    const p21 = join(workDir, "proj-21");
    mkdirSync(join(p21, ".agflow"), { recursive: true });
    writeFileSync(
      join(p21, ".agflow", "crew"),
      '#!/usr/bin/env bash\nAGFLOW_KIT_MIN=2.1.0\nexec bash "$HOME/.local/share/agflow/kit/current/crew" "$@"\n',
      "utf8",
    );
    expect(projectKit(p21)).toEqual({ layout: "global", min: "2.1.0" });

    const pNone = join(workDir, "proj-none");
    mkdirSync(pNone, { recursive: true });
    expect(projectKit(pNone)).toEqual({ layout: "repo" });
  });

  test("kitHome and installedKit read AGFLOW_KIT_HOME/current/VERSION", () => {
    expect(kitHome()).toBe(join(workDir, "kit-home"));
    expect(installedKit()).toBeUndefined();

    const verDir = join(workDir, "kit-home", "2.1.0");
    mkdirSync(verDir, { recursive: true });
    writeFileSync(join(verDir, "VERSION"), "2.1.0\n", "utf8");
    symlinkSync(verDir, join(workDir, "kit-home", "current"));

    expect(installedKit()).toBe("2.1.0");
  });
});

describe("kit daemon operations (install, status, update)", () => {
  let workDir: string;
  let kitSrc: string;
  let fakeBin: string;
  let ghLog: string;
  let prevKitHome: string | undefined;

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), "agflow-kit-ops-"));
    kitSrc = join(workDir, "kit-src");
    fakeBin = join(workDir, "bin");
    ghLog = join(workDir, "gh.log");
    mkdirSync(kitSrc, { recursive: true });
    mkdirSync(fakeBin, { recursive: true });

    prevKitHome = process.env.AGFLOW_KIT_HOME;
    process.env.AGFLOW_KIT_HOME = join(workDir, "kit-home");

    writeFileSync(join(kitSrc, "VERSION"), "2.1.0\n", "utf8");

    // Fake install-kit.sh
    const installScript = join(kitSrc, "install-kit.sh");
    writeFileSync(
      installScript,
      `#!/usr/bin/env bash
set -euo pipefail
dest="$AGFLOW_KIT_HOME/2.1.0"
mkdir -p "$dest"
printf '2.1.0\\n' > "$dest/VERSION"
ln -sfn "$dest" "$AGFLOW_KIT_HOME/current"
echo "$dest"
`,
      "utf8",
    );
    chmodSync(installScript, 0o755);

    // Fake gh binary in PATH
    const ghScript = join(fakeBin, "gh");
    writeFileSync(
      ghScript,
      `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "${ghLog}"
if [[ "$1" == "pr" && "$2" == "create" ]]; then
  echo "https://github.com/owner/demo/pull/42"
  exit 0
fi
if [[ "$1" == "pr" && "$2" == "merge" ]]; then
  if [[ "\${FAKE_GH_MERGE_FAIL:-0}" == "1" ]]; then
    echo "Pull request auto merge is not allowed for this repository" >&2
    exit 1
  fi
  exit 0
fi
exit 1
`,
      "utf8",
    );
    chmodSync(ghScript, 0o755);
  });

  afterEach(() => {
    if (prevKitHome === undefined) delete process.env.AGFLOW_KIT_HOME;
    else process.env.AGFLOW_KIT_HOME = prevKitHome;
    rmSync(workDir, { recursive: true, force: true });
  });

  function writeFakeUpdate(mode: "up-to-date" | "change" | "noop-after-check"): void {
    const updateScript = join(kitSrc, "update.sh");
    writeFileSync(
      updateScript,
      `#!/usr/bin/env bash
set -euo pipefail
if [[ "\${1:-}" == "--check" ]]; then
  if [[ "${mode}" == "up-to-date" ]]; then
    exit 0
  fi
  echo "would update  AGENTS.md"
  exit 3
fi
target="$1"
if [[ "${mode}" == "change" ]]; then
  printf 'updated to 2.1.0 (%s)\\n' "$(date +%s%N)" >> "$target/AGENTS.md"
  echo "note: updated AGENTS.md to 2.1.0"
fi
exit 0
`,
      "utf8",
    );
    chmodSync(updateScript, 0o755);
  }

  test("installGlobalKit runs install-kit.sh and updates installedKit()", async () => {
    const res = await installGlobalKit({ kitSrc });
    expect(res.ok).toBe(true);
    expect(res.installed).toBe("2.1.0");
    expect(res.path).toBe(join(workDir, "kit-home", "2.1.0"));
    expect(installedKit()).toBe("2.1.0");
  });

  test("getKitStatus reports installed, latest, layout and needsUpdate", async () => {
    await installGlobalKit({ kitSrc });
    writeFakeUpdate("change");
    const project = createTempRepoWithRemote(workDir, "demo");

    const status = await getKitStatus([project], { kitSrc });
    expect(status).toEqual({
      installed: "2.1.0",
      latest: "2.1.0",
      projects: [{ name: "demo", layout: "global", min: "2.1.0", needsUpdate: true, changes: ["update AGENTS.md"] }],
    });
  });

  test("updateProjectKit returns up-to-date when update.sh --check exits 0", async () => {
    writeFakeUpdate("up-to-date");
    const project = createTempRepoWithRemote(workDir, "clean");
    const res = await updateProjectKit(project, {
      kitSrc,
      env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH ?? ""}` },
    });
    expect(res).toEqual({ project: "clean", status: "up-to-date" });
    expect(existsSync(join(project.path, ".worktrees"))).toBe(false);
  });

  test("updateProjectKit creates worktree, commits, pushes, opens PR, enables auto-merge, and cleans up", async () => {
    writeFakeUpdate("change");
    const project = createTempRepoWithRemote(workDir, "demo");
    const env = { ...process.env, PATH: `${fakeBin}:${process.env.PATH ?? ""}` };

    const res = await updateProjectKit(project, { kitSrc, env });
    expect(res).toEqual({
      project: "demo",
      status: "pr",
      url: "https://github.com/owner/demo/pull/42",
      files: ["AGENTS.md"],
      merge: "auto",
    });

    // Worktree was cleaned up; remote branch exists.
    expect(existsSync(join(project.path, ".worktrees", "kit-2.1.0"))).toBe(false);
    const remoteHeads = git(join(workDir, "demo-remote.git"), "branch", "--list");
    expect(remoteHeads).toContain("chore/agflow-kit-2.1.0");

    // gh received pr create (with notes + --repo) and pr merge --auto --squash.
    const log = readFileSync(ghLog, "utf8");
    expect(log).toContain("pr create --base develop --head chore/agflow-kit-2.1.0 --title agflow kit 2.1.0");
    expect(log).toContain("note: updated AGENTS.md to 2.1.0");
    expect(log).toContain("--repo owner/demo");
    expect(log).toContain("pr merge --auto --squash https://github.com/owner/demo/pull/42 --repo owner/demo");

    // Second run picks suffixed branch `-2` and survives failed auto-merge gracefully.
    const res2 = await updateProjectKit(project, {
      kitSrc,
      env: { ...env, FAKE_GH_MERGE_FAIL: "1" },
    });
    expect(res2).toEqual({
      project: "demo",
      status: "pr",
      url: "https://github.com/owner/demo/pull/42",
      files: ["AGENTS.md"],
      merge: "manual",
    });
    const remoteHeads2 = git(join(workDir, "demo-remote.git"), "branch", "--list");
    expect(remoteHeads2).toContain("chore/agflow-kit-2.1.0-2");
    expect(existsSync(join(project.path, ".worktrees", "kit-2.1.0-2"))).toBe(false);
  });

  test("open kit PRs stay known, old ones are told apart, and only they can be closed", async () => {
    writeFakeUpdate("change");
    const project = createTempRepoWithRemote(workDir, "demo");
    const pull = (n: number, headRefName: string, statusCheckRollup: unknown[] = []) => ({ url: `https://github.com/owner/demo/pull/${n}`, headRefName, statusCheckRollup });
    const rows = [
      pull(1, "chore/agflow-kit-2.0.1"),
      pull(2, "feat/3-chore"),
      pull(3, "chore/agflow-kit-2.1.0-2", [{ status: "COMPLETED", conclusion: "SUCCESS" }, { status: "QUEUED" }]),
      pull(4, "chore/agflow-kit-2.0.9"),
    ];
    writeFileSync(join(workDir, "prs.json"), JSON.stringify(rows));
    writeFileSync(join(fakeBin, "gh"), `#!/bin/sh\necho "$*" >> "${ghLog}"\ncase "$2" in list) cat "${workDir}/prs.json" ;; esac\n`);
    const env = { ...process.env, PATH: `${fakeBin}:${process.env.PATH ?? ""}` };

    expect((await openKitPrs(project, { kitSrc, env })).map((p) => [p.url.at(-1), p.version, p.ci, p.old])).toEqual([
      ["3", "2.1.0", "pending", false],
      ["4", "2.0.9", "none", true],
      ["1", "2.0.1", "none", true],
    ]);
    // Updating again gives the PR that is already open.
    expect(await updateProjectKit(project, { kitSrc, env })).toMatchObject({ status: "pr", url: rows[2]!.url });
    expect(readFileSync(ghLog, "utf8")).not.toContain("pr create");

    await expect(closeKitPr(project, rows[1]!.url, { kitSrc, env })).rejects.toThrow("not an open kit PR");
    await closeKitPr(project, rows[0]!.url, { kitSrc, env });
    expect(readFileSync(ghLog, "utf8").match(/^pr close .*$/gm)).toEqual([`pr close ${rows[0]!.url} --delete-branch --repo owner/demo`]);
  });

  test("updateProjectKit cleans up worktree and branch when update.sh produces no diff", async () => {
    writeFakeUpdate("noop-after-check");
    const project = createTempRepoWithRemote(workDir, "noop");
    const env = { ...process.env, PATH: `${fakeBin}:${process.env.PATH ?? ""}` };

    const res = await updateProjectKit(project, { kitSrc, env });
    expect(res).toEqual({ project: "noop", status: "up-to-date" });
    expect(existsSync(join(project.path, ".worktrees", "kit-2.1.0"))).toBe(false);
    expect(git(project.path, "branch", "--list")).not.toContain("chore/agflow-kit-2.1.0");
  });
});
