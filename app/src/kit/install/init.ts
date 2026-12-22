// Installs agflow in a project (creates .agflow.conf if missing, installs the global kit, and syncs).
// Replaces install.sh's logic (zero python3).

import { BOARD_CONF_KEYS, BOARDS } from "../boards/index.ts";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, openSync, closeSync, readdirSync, readFileSync, readSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { kitRoot } from "../../cli/kit.ts";
import { formatDryRunDiff } from "./files.ts";
import { syncProject } from "./sync.ts";

export interface InitOptions {
  dryRun?: boolean;
  yes?: boolean;
  kitSrc?: string;
  env?: NodeJS.ProcessEnv;
}

const INIT_HELP = `Installs agflow in a project.

  ./install.sh [--dry-run] [--yes] <project-path>

The first time it asks for the repository, the board, the stack adapter and the site name, and
writes .agflow.conf (owned by the project afterwards). Then it writes every managed file,
exactly like update.sh. If the conf already exists, it is reused and nothing is asked.

Answers can come from the environment instead of the prompts: REPO, BOARD, BOARD_PROJECT,
ADAPTER, SITE_NAME, INTEGRATION_BRANCH, RELEASE_BRANCH. With --yes, missing answers take their
default. --dry-run prints what would be written and writes nothing.`;

function gitOutput(cwd: string, args: string[]): string | undefined {
  const res = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  return res.status === 0 ? res.stdout.trim() : undefined;
}

function listScriptNames(dir: string): string[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".sh"))
    .map((f) => f.slice(0, -3))
    .sort();
}

function extractOptionalKeys(scriptPath: string): string[] {
  const text = readFileSync(scriptPath, "utf8");
  const lines = text.split(/\r?\n/);
  let inSection = false;
  const out: string[] = [];
  for (const line of lines) {
    if (/^# Conf keys/.test(line)) inSection = true;
    if (inSection) {
      const m = /^#   ([A-Z_]+=.*)$/.exec(line);
      if (m?.[1] && !/^(REPO|BOARD_PROJECT)=/.test(m[1])) {
        out.push(`# ${m[1]}`);
      }
    }
    if (inSection && /^# Sourced by/.test(line)) break;
  }
  return out;
}

/** Bash-compatible quoting matching `printf '%q'`. */
function bashQuote(value: string): string {
  if (value === "") return "''";
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function canReadTty(): boolean {
  try {
    const fd = openSync("/dev/tty", "r");
    closeSync(fd);
    return true;
  } catch {
    return false;
  }
}

function promptTty(label: string): string {
  process.stdout.write(label);
  const fd = openSync("/dev/tty", "r");
  try {
    const buf = Buffer.alloc(1);
    const chunks: number[] = [];
    while (true) {
      const n = readSync(fd, buf, 0, 1, null);
      if (n <= 0 || buf[0] === 0x0a) break;
      if (buf[0] !== 0x0d) chunks.push(buf[0]!);
    }
    return Buffer.from(chunks).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

function guessDefaultRepo(projectPath: string): string {
  const url = gitOutput(projectPath, ["remote", "get-url", "origin"]);
  if (!url) return "";
  const m = /^(?:git@github\.com:|https:\/\/github\.com\/|ssh:\/\/git@github\.com\/)([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(url);
  return m?.[1] ?? "";
}

function runInstallKit(kitSrc: string, env: NodeJS.ProcessEnv): void {
  const res = spawnSync("bash", [join(kitSrc, "install-kit.sh")], { encoding: "utf8", env });
  if (res.status !== 0) {
    throw new Error(res.stderr.trim() || res.stdout.trim() || `install-kit.sh exited ${res.status}`);
  }
  const outLines = res.stdout.split(/\r?\n/);
  if (outLines.at(-1) === "") outLines.pop();
  // Drop the last line (installed folder path), matching `install-kit.sh | sed '$d'`.
  outLines.pop();
  if (outLines.length > 0) console.log(outLines.join("\n"));
}

export function initProject(projectInput: string, options: InitOptions = {}): number {
  const env = options.env ?? process.env;
  const dryRun = options.dryRun === true;
  const yes = options.yes === true;
  const kitSrc = resolve(options.kitSrc ?? env.AGFLOW_SRC ?? kitRoot());
  const projectPath = resolve(projectInput);

  const top = gitOutput(projectPath, ["rev-parse", "--show-toplevel"]);
  if (!top) {
    console.error(`${projectPath} is not a git repository.`);
    return 1;
  }
  if (resolve(top) !== projectPath) {
    console.error(`Give the repository's top folder (${top}), not a subfolder.`);
    return 1;
  }

  let mainFolder = projectPath;
  const commonRaw = gitOutput(projectPath, ["rev-parse", "--git-common-dir"]);
  const gitDirRaw = gitOutput(projectPath, ["rev-parse", "--git-dir"]);
  if (commonRaw && gitDirRaw) {
    const common = resolve(projectPath, commonRaw);
    const gitDir = resolve(projectPath, gitDirRaw);
    if (gitDir !== common) {
      mainFolder = dirname(common);
      console.log(`Installing into a worktree of ${mainFolder}: commit the files on its branch and merge them.`);
    }
  }

  if (!dryRun) {
    runInstallKit(kitSrc, env);
  }

  const existingConf = [join(projectPath, ".agflow.conf"), join(projectPath, ".agents-flow.conf")].find((p) => existsSync(p));
  if (existingConf) {
    console.log(`Using the existing ${basename(existingConf)} (edit it by hand to change the answers).`);
    const result = syncProject(projectPath, { kitSrc, confPath: existingConf, dryRun, env });
    if (result.lines.length > 0) console.log(result.lines.join("\n"));
    return result.exitCode;
  }

  const interactive = !yes && canReadTty();
  const ask = (key: string, question: string, defaultVal: string, choices?: string[]): string => {
    const fromEnv = env[key];
    let answer: string;
    if (fromEnv !== undefined && fromEnv !== "") {
      answer = fromEnv;
    } else if (interactive) {
      const hint = choices && choices.length > 0 ? `${defaultVal}; options: ${choices.join(" ")}` : defaultVal;
      const typed = promptTty(`${question} [${hint}]: `);
      answer = typed || defaultVal;
    } else {
      answer = defaultVal;
    }
    if (choices && choices.length > 0 && !choices.includes(answer)) {
      throw new Error(`Invalid ${key} '${answer}'. Options: ${choices.join(" ")}`);
    }
    return answer;
  };

  const defaultRepo = guessDefaultRepo(projectPath);
  const defaultAdapter = existsSync(join(projectPath, "artisan")) ? "laravel-phpdevforge" : "node";
  const defaultBoard = defaultRepo ? "github-projects" : "local";

  const repo = ask("REPO", "GitHub repository (owner/name, empty if none)", defaultRepo);
  const boards = Object.keys(BOARDS);
  const board = ask("BOARD", "Ticket board", defaultBoard, boards);
  let boardProject = "";
  if (board === "github-projects") {
    const owner = repo.split("/")[0] ?? "";
    boardProject = ask("BOARD_PROJECT", `GitHub Project number (gh project list --owner ${owner})`, "");
    if (!/^[0-9]+$/.test(boardProject)) {
      throw new Error("BOARD_PROJECT must be a number.");
    }
  }
  if (board.startsWith("github-") && !repo) {
    throw new Error(`The ${board} board needs REPO.`);
  }
  const adapters = listScriptNames(join(kitSrc, "adapters"));
  const adapter = ask("ADAPTER", "Stack adapter", defaultAdapter, adapters);
  const siteName = ask("SITE_NAME", "Site name (worktree sites are <name>-t<n>)", basename(mainFolder));
  const integrationBranch = ask("INTEGRATION_BRANCH", "Integration branch", "develop");
  const releaseBranch = ask("RELEASE_BRANCH", "Release branch", "main");

  const confLines: string[] = [
    "# agflow configuration. Owned by this project: install.sh and update.sh never rewrite it.",
    '# Keys are documented in agflow\'s README ("Conf keys").',
    `REPO=${bashQuote(repo)}`,
    `BOARD=${bashQuote(board)}`,
    ...(boardProject ? [`BOARD_PROJECT=${bashQuote(boardProject)}`] : []),
    `ADAPTER=${bashQuote(adapter)}`,
    `SITE_NAME=${bashQuote(siteName)}`,
    `INTEGRATION_BRANCH=${bashQuote(integrationBranch)}`,
    `RELEASE_BRANCH=${bashQuote(releaseBranch)}`,
  ];

  const adapterKeys = extractOptionalKeys(join(kitSrc, "adapters", `${adapter}.sh`));
  if (adapterKeys.length > 0) {
    confLines.push("", `# Optional keys of the ${adapter} adapter (defaults shown):`, ...adapterKeys);
  }
  const boardKeys = BOARD_CONF_KEYS[board] ?? [];
  if (boardKeys.length > 0) {
    confLines.push("", `# Optional keys of the ${board} board (defaults shown):`, ...boardKeys);
  }
  confLines.push(
    "",
    "# Labels and session names (defaults shown):",
    '# LABEL_AGENT_PREFIX="agent:"',
    "# LABEL_BLOCKED=blocked",
    "# LABEL_READY=in-develop",
    "# LABEL_IN_PROGRESS=in-progress",
    "# SESSION_REGEX='^[a-z0-9][a-z0-9._-]{0,47}$'",
    "",
    "# Optional overrides of adapter functions, e.g.:",
    '# af_test() { local n="$1" dir="$2"; shift 2; af_run "$n" "$dir" make test "$@"; }',
    "",
  );
  const confContent = confLines.join("\n");

  if (dryRun) {
    const tmpDir = mkdtempSync(join(tmpdir(), "agflow-init-"));
    try {
      const tmpConf = join(tmpDir, "conf");
      writeFileSync(tmpConf, confContent, "utf8");
      console.log("would create  .agflow.conf");
      for (const line of formatDryRunDiff(".agflow.conf", undefined, confContent)) console.log(line);
      const result = syncProject(projectPath, { kitSrc, confPath: tmpConf, dryRun: true, initialChanges: 1, env });
      if (result.lines.length > 0) console.log(result.lines.join("\n"));
      return result.exitCode;
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  const destConf = join(projectPath, ".agflow.conf");
  writeFileSync(destConf, confContent, "utf8");
  console.log("create  .agflow.conf");
  const result = syncProject(projectPath, { kitSrc, confPath: destConf, dryRun: false, initialChanges: 1, env });
  if (result.lines.length > 0) console.log(result.lines.join("\n"));
  return result.exitCode;
}

/** CLI entry point for `agflow kit init [--dry-run] [--yes|-y] <project-path>`. */
export function runInitCli(argv: string[]): number {
  let dryRun = false;
  let yes = false;
  let project = "";
  for (const arg of argv) {
    if (arg === "--dry-run") dryRun = true;
    else if (arg === "--yes" || arg === "-y") yes = true;
    else if (arg === "-h" || arg === "--help") {
      console.log(INIT_HELP);
      return 0;
    } else if (arg.startsWith("-")) {
      console.error(`Unknown option ${arg}`);
      return 1;
    } else {
      project = arg;
    }
  }
  if (!project) {
    console.log(INIT_HELP);
    return 1;
  }
  try {
    return initProject(project, { dryRun, yes });
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}
