// The project's conf (.agflow.json since 2.8, or a bash-style .agflow.conf), read for the kit's TypeScript commands (agflow crew …).
//
// The conf is bash: KEY=value lines, sometimes quoted, sometimes with functions that override the
// stack adapter (af_test() { make test; }). To read it exactly as the bash kit does, it is sourced
// by bash in a clean environment and every variable it sets is listed, with the functions it
// defines. That costs one bash start (a few ms) and reads the conf exactly as bash does.

import { CONF_JSON, confValuesFromJson, withCurrentKeys } from "../shared/conf-json.ts";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** The kit's defaults. SITE_NAME defaults to the main folder's name. */
export const CONF_DEFAULTS: Readonly<Record<string, string>> = {
  REPO: "",
  BOARD: "local",
  STACK_ADAPTER: "node",
  AGENTS: "claude antigravity",
  AGENT_SETUP: "global",
  INTEGRATION_BRANCH: "develop",
  RELEASE_BRANCH: "main",
  REMOTE: "origin",
  SESSION_REGEX: "^[a-z0-9][a-z0-9._-]{0,47}$",
  LABEL_AGENT_PREFIX: "agent:",
  LABEL_BLOCKED: "blocked",
  LABEL_READY: "in-develop",
  LABEL_IN_PROGRESS: "in-progress",
  TAKE_RECHECK_SECONDS: "2",
};

export interface KitConf {
  /** The main repository folder (never a worktree): where .agflow.conf and .worktrees/ live. */
  readonly root: string;
  /** The conf file read, or undefined when the project has none. */
  readonly path?: string;
  /** Defaults, then what the conf sets. */
  readonly values: Readonly<Record<string, string>>;
  /** Only what the conf file sets. */
  readonly own: Readonly<Record<string, string>>;
  /** Functions the conf defines (overrides of the stack adapter, e.g. af_test). */
  readonly functions: readonly string[];
  /** A value; "" when unset. */
  get(key: string): string;
}

/** The main folder of the repository holding `from` (AF_ROOT wins). */
export function projectRoot(from: string = process.cwd(), env: NodeJS.ProcessEnv = process.env): string {
  if (env.AF_ROOT) return env.AF_ROOT;
  const res = spawnSync("git", ["-C", from, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" });
  const common = res.status === 0 ? res.stdout.trim() : "";
  if (!common) throw new Error(`agflow: ${from} is not inside a git repository; run .agflow/crew from the project.`);
  return dirname(common);
}

// Sourced in a clean bash: prints NAME=value\0 for each variable the conf set, then \0\0 and the
// functions it defined, one per line.
const READER = String.raw`
before=" $(compgen -v | tr '\n' ' ') "
source "$1" >/dev/null 2>&1 || exit 3
for v in $(compgen -v); do
  [[ "$v" =~ ^[A-Z][A-Z0-9_]*$ && "$before" != *" $v "* ]] || continue
  [[ "$(declare -p "$v" 2>/dev/null)" == "declare -a"* ]] && continue
  eval "val=\"\$$v\""
  printf '%s=%s\0' "$v" "$val"
done
printf '\0'
declare -F | sed 's/^declare -f[a-z]* //'
`;

export function loadConf(root: string = projectRoot(), env: NodeJS.ProcessEnv = process.env): KitConf {
  const path =
    env.AF_CONF ?? [join(root, CONF_JSON), join(root, ".agflow.conf"), join(root, ".agents-flow.conf")].find((p) => existsSync(p));
  const values: Record<string, string> = { ...CONF_DEFAULTS, SITE_NAME: root.split("/").pop() ?? "" };
  let own: Record<string, string> = {};
  let functions: string[] = [];
  if (path?.endsWith(".json") && existsSync(path)) {
    try {
      Object.assign(own, confValuesFromJson(readFileSync(path, "utf8")));
    } catch (error) {
      throw new Error(`agflow: could not read ${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  } else if (path && existsSync(path)) {
    const res = spawnSync("bash", ["--noprofile", "--norc", "-c", READER, "agflow-conf", path], {
      encoding: "utf8",
      env: { PATH: env.PATH ?? "/usr/bin:/bin", HOME: env.HOME ?? "", AF_ROOT: root },
    });
    if (res.status !== 0) throw new Error(`agflow: could not read ${path}: ${res.stderr.trim() || `bash exited ${res.status}`}`);
    const end = res.stdout.indexOf("\0\0");
    const vars = end >= 0 ? res.stdout.slice(0, end + 1) : res.stdout;
    for (const pair of vars.split("\0")) {
      const eq = pair.indexOf("=");
      if (eq > 0) own[pair.slice(0, eq)] = pair.slice(eq + 1);
    }
    if (end >= 0) functions = res.stdout.slice(end + 2).split("\n").map((s) => s.trim()).filter(Boolean);
  }
  own = withCurrentKeys(own);
  Object.assign(values, own);
  return { root, ...(path ? { path } : {}), values, own, functions, get: (key) => values[key] ?? "" };
}
