// `agflow init` and `agflow update`: install or update the project kit (install.sh / update.sh of this checkout).

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { kitCrew } from "../shared/kit.ts";

/** The checkout that holds install.sh: AGFLOW_SRC, or found from this program's location. */
export function kitRoot(): string {
  const candidates = [
    process.env.AGFLOW_SRC,
    resolve(import.meta.dir, "..", "..", ".."), // app/src/cli → repository root
    resolve(dirname(process.execPath), "..", ".."), // app/dist/agflow → repository root
  ];
  for (const dir of candidates) if (dir && existsSync(join(dir, "install.sh")) && existsSync(join(dir, "core"))) return dir;
  throw new Error("cannot find the agflow checkout with install.sh; set AGFLOW_SRC to its folder");
}

/** Runs the kit script with the user's arguments and terminal, and returns its exit code. */
export function runKit(script: "install.sh" | "update.sh", args: string[]): number {
  const result = spawnSync("bash", [join(kitRoot(), script), ...args], { stdio: "inherit" });
  return result.status ?? 1;
}

/**
 * `agflow ticket <project> …`: runs the project's own `.agflow/crew ticket …` (the kit version that
 * project has installed), in its main folder, with the user's terminal. Returns the exit code.
 */
export function runCrewTicket(projectPath: string, args: string[]): number {
  const result = spawnSync(kitCrew(projectPath), ["ticket", ...args], { cwd: projectPath, stdio: "inherit" });
  return result.status ?? 1;
}
