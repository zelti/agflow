// Where the project kit lives inside a project. agflow 2.0 renamed it (.agents-flow/ → .agflow/,
// flow → crew); 2.1 moved the scripts to a single machine-wide kit with a thin `.agflow/crew` shim.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** The first of the names that exists in the project, else the first name. */
function first(projectPath: string, current: string, ...older: string[]): string {
  const path = join(projectPath, current);
  if (existsSync(path)) return path;
  const old = older.map((name) => join(projectPath, name)).find((p) => existsSync(p));
  return old ?? path;
}

/** Machine-wide kit root: AGFLOW_KIT_HOME, or ${XDG_DATA_HOME:-~/.local/share}/agflow/kit. */
export function kitHome(): string {
  if (process.env.AGFLOW_KIT_HOME) return process.env.AGFLOW_KIT_HOME;
  const home = process.env.HOME ?? homedir();
  const data = process.env.XDG_DATA_HOME ?? join(home, ".local", "share");
  return join(data, "agflow", "kit");
}

/** Version of the installed global kit (`<kitHome>/current/VERSION`), if present. */
export function installedKit(): string | undefined {
  try {
    return readFileSync(join(kitHome(), "current", "VERSION"), "utf8").trim() || undefined;
  } catch {
    return undefined;
  }
}

export interface ProjectKitInfo {
  /** `repo` = 1.x / 2.0.x (scripts copied into the project); `global` = 2.1+ (thin `.agflow/crew` shim). */
  layout: "repo" | "global";
  /** Version read from `.agflow/VERSION` or `.agents-flow/VERSION` (repo layout). */
  version?: string;
  /** Minimum global kit version read from `AGFLOW_KIT_MIN=` in `.agflow/crew` (global layout). */
  min?: string;
}

/** Detects a project's kit layout and version/minimum from its main folder. */
export function projectKit(projectPath: string): ProjectKitInfo {
  const version = kitVersion(projectPath);
  if (version) return { layout: "repo", version };

  const crewPath = join(projectPath, ".agflow", "crew");
  if (existsSync(crewPath)) {
    try {
      const content = readFileSync(crewPath, "utf8");
      const match = /^AGFLOW_KIT_MIN=["']?([^"'\s#]+)["']?/m.exec(content);
      if (match?.[1]) return { layout: "global", min: match[1] };
    } catch {
      // Unreadable crew shim: fall through to unknown repo layout.
    }
  }

  return { layout: "repo" };
}

/** The project's conf: .agflow.json (2.8), else .agflow.conf (or the 1.x .agents-flow.conf). */
export function kitConf(projectPath: string): string {
  return first(projectPath, ".agflow.json", ".agflow.conf", ".agents-flow.conf");
}

/** The project's kit entry point: .agflow/crew (or the 1.x .agents-flow/flow). */
export function kitCrew(projectPath: string): string {
  return first(projectPath, join(".agflow", "crew"), join(".agents-flow", "flow"));
}

/** The installed kit version file: .agflow/VERSION (or the 1.x .agents-flow/VERSION). */
export function kitVersionFile(projectPath: string): string {
  return first(projectPath, join(".agflow", "VERSION"), join(".agents-flow", "VERSION"));
}

/** The kit version installed in a project's main folder, if it can be read. */
export function kitVersion(projectPath: string): string | undefined {
  try {
    return readFileSync(kitVersionFile(projectPath), "utf8").trim() || undefined;
  } catch {
    return undefined;
  }
}

/** -1, 0 or 1, comparing dotted versions number by number ("2.0.10" > "2.0.9"). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

/** The project's command guard: .agflow/hooks/command-guard.sh (or the 1.x path). */
export function kitGuard(projectPath: string): string {
  return first(
    projectPath,
    join(".agflow", "hooks", "command-guard.sh"),
    join(".agents-flow", "hooks", "command-guard.sh"),
  );
}
