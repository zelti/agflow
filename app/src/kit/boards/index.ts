import type { KitConf } from "../conf.ts";
import { KitError } from "../session.ts";
import type { Board } from "./board.ts";
import { GitHubIssuesBoard, GitHubProjectsBoard } from "./github.ts";
import { LocalBoard } from "./local.ts";

export type { Board } from "./board.ts";

export const BOARDS: Record<string, (conf: KitConf) => Board> = {
  local: (conf) => new LocalBoard(conf),
  "github-issues": (conf) => new GitHubIssuesBoard(conf),
  "github-projects": (conf) => new GitHubProjectsBoard(conf),
};

/** The project's board (BOARD in .agflow.conf). */
export function boardFor(conf: KitConf): Board {
  const name = conf.get("BOARD");
  const make = BOARDS[name];
  if (!make) throw new KitError(`agflow: board '${name}' not found (boards: ${Object.keys(BOARDS).join(", ")}).`);
  const overrides = conf.functions.filter((f) => f.startsWith("bd_"));
  if (overrides.length) {
    throw new KitError(
      `agflow: the project's conf redefines board functions (${overrides.join(", ")}). Since kit 2.4 boards are part of the agflow binary (app/src/kit/boards/): remove them from the conf.`,
    );
  }
  return make(conf);
}

/** One line for the project's rules: where the tickets live. */
export function boardDescription(conf: KitConf): string {
  return boardFor(conf).describe();
}
