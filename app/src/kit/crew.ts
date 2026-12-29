// `agflow crew …`: the kit's commands that run in the binary (kit 2.4+). The project's
// .agflow/crew and the kit's bash scripts forward here; what is still bash stays there.

import { loadConf, projectRoot } from "./conf.ts";
import { KitError } from "./session.ts";
import { runCheck } from "./check.ts";
import { runPr } from "./pr.ts";
import { runTicket } from "./ticket.ts";
import { runSync } from "./sync.ts";
import { runWorktree } from "./worktree.ts";
import { boardDescription } from "./boards/index.ts";

export async function runCrew(args: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  try {
    const [what, ...rest] = args;
    const conf = loadConf(projectRoot(process.cwd(), env), env);
    switch (what) {
      case "ticket":
        return runTicket(rest, conf, env);
      case "wt":
      case "worktree":
        return runWorktree(rest, conf, env);
      case "pr":
        return await runPr(rest, conf, env);
      case "check":
        return runCheck(rest, conf, env);
      case "sync":
        return runSync(rest, conf, env);
      case "board-describe":
        console.log(boardDescription(conf));
        return 0;
      default:
        process.stderr.write("usage: agflow crew ticket|wt|pr|check|sync … | agflow crew board-describe\n");
        return 1;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message) process.stderr.write(`${error instanceof KitError || message.startsWith("agflow:") ? message : `agflow: ${message}`}\n`);
    return 1;
  }
}
