// CLI entry points for `agflow kit sync`, `agflow kit init`, and `agflow kit global`.

import { runGlobalKit } from "./global.ts";
import { runInitCli } from "./init.ts";
import { syncProject } from "./sync.ts";

export { runInitCli };

const SYNC_HELP = `Refreshes agflow's managed files in a project that already has it installed.

  agflow kit sync [--dry-run | --check] <project-path>

--dry-run shows what would change, with diffs. --check writes nothing either, and exits 3 when
something would change (0 when the project is up to date).`;

export function runSyncCli(argv: string[]): number {
  let dryRun = false;
  let check = false;
  let project = "";
  for (const arg of argv) {
    if (arg === "--dry-run") dryRun = true;
    else if (arg === "--check") {
      dryRun = true;
      check = true;
    } else if (arg === "-h" || arg === "--help") {
      console.log(SYNC_HELP);
      return 0;
    } else if (arg.startsWith("-")) {
      console.error(`Unknown option ${arg}`);
      return 1;
    } else {
      project = arg;
    }
  }
  if (!project) {
    console.log(SYNC_HELP);
    return 1;
  }
  try {
    const result = syncProject(project, { dryRun, check });
    if (result.lines.length > 0) console.log(result.lines.join("\n"));
    return result.exitCode;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

export function runGlobalCli(argv: string[]): number {
  const [action, kitDir] = argv;
  if (action !== "install" && action !== "remove") {
    console.error("usage: agflow kit global install <kit folder> | remove");
    return 1;
  }
  try {
    const result = runGlobalKit(action, kitDir);
    if (result.lines.length > 0) console.log(result.lines.join("\n"));
    return 0;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}
