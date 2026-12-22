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

/** Optional conf keys of each board, as comments for a new .agflow.conf (defaults shown). */
export const BOARD_CONF_KEYS: Record<string, string[]> = {
  "github-projects": [
    "# BOARD_OWNER=owner                   # defaults to the owner part of REPO",
    "# BOARD_STATUS_FIELD=Status",
    "# BOARD_STATUS_TODO=Todo",
    '# BOARD_STATUS_IN_PROGRESS="In Progress"',
  ],
};

/** The project's board (BOARD in .agflow.conf). */
export function boardFor(conf: KitConf): Board {
  const name = conf.get("BOARD");
  const make = BOARDS[name];
  if (!make) throw new KitError(`agflow: board '${name}' not found (boards: ${Object.keys(BOARDS).join(", ")}).`);
  const overrides = conf.functions.filter((f) => f.startsWith("bd_"));
  if (overrides.length) {
    throw new KitError(
      `agflow: .agflow.conf redefines board functions (${overrides.join(", ")}). Since kit 2.4 boards are part of the agflow binary (app/src/kit/boards/): remove them from the conf.`,
    );
  }
  return make(conf);
}

/** One line for the project's rules: where the tickets live. */
export function boardDescription(conf: KitConf): string {
  return boardFor(conf).describe();
}
