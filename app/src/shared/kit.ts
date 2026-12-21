// Where the project kit lives inside a project. agflow 2.0 renamed it (.agents-flow/ → .agflow/,
// flow → crew); during 2.0.x the 1.x names are still accepted for projects not yet updated.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

function first(projectPath: string, current: string, legacy: string): string {
  const path = join(projectPath, current);
  if (existsSync(path)) return path;
  const old = join(projectPath, legacy);
  return existsSync(old) ? old : path;
}

/** The project's conf: .agflow.conf (or the 1.x .agents-flow.conf). */
export function kitConf(projectPath: string): string {
  return first(projectPath, ".agflow.conf", ".agents-flow.conf");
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
