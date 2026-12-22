// What each role may do, as data. Code asks the policy ("does it write?"), never the role's name.
// Pure (no Node or Bun imports), so the daemon, the CLI and the web app all use it. A new role is one row here
// (plus its translations in the web app).

import type { Role } from "./types.ts";

export interface RolePolicy {
  /**
   * May change files. A writing session holds its folder's lock (one writer per folder) and gets the agent's
   * working mode; a read-only one gets AGFLOW_READ_ONLY=1, the agent's planning mode and agflow's permission gate.
   */
  writes: boolean;
  /** Works on one ticket: the ticket number is required. */
  ticket: boolean;
  /** Claims the ticket and runs in its own worktree (otherwise: the project's main folder). */
  worktree: boolean;
  /** A conversation the user holds from the project page; the page reuses the live one instead of opening another. */
  conversation: boolean;
  /** The role it becomes when the user taps "Allow changes". */
  allowChangesAs?: Role;
  /** Its reply is the ticket's plan: agflow saves it as a comment on the ticket. */
  savesPlan: boolean;
  /** The end of each turn is news: a phone notification, and a message to the session that started it. */
  reportsTurnEnd: boolean;
  /** Starts other sessions (agflow plan / run) without a permission card. */
  launchesSessions: boolean;
}

export const ROLE_POLICIES: Record<Role, RolePolicy> = {
  chat: {
    writes: false, ticket: false, worktree: false, conversation: true, allowChangesAs: "free",
    savesPlan: false, reportsTurnEnd: false, launchesSessions: false,
  },
  free: {
    writes: true, ticket: false, worktree: false, conversation: true,
    savesPlan: false, reportsTurnEnd: false, launchesSessions: false,
  },
  coordinator: {
    writes: true, ticket: false, worktree: false, conversation: true,
    savesPlan: false, reportsTurnEnd: false, launchesSessions: true,
  },
  planner: {
    writes: false, ticket: true, worktree: false, conversation: false,
    savesPlan: true, reportsTurnEnd: true, launchesSessions: false,
  },
  worker: {
    writes: true, ticket: true, worktree: true, conversation: false,
    savesPlan: false, reportsTurnEnd: true, launchesSessions: false,
  },
  // Reads a worker's PR in its worktree; agflow posts its review on the PR and hands the findings to the worker.
  reviewer: {
    writes: false, ticket: true, worktree: false, conversation: false,
    savesPlan: false, reportsTurnEnd: false, launchesSessions: false,
  },
};

export function policy(role: Role): RolePolicy {
  return ROLE_POLICIES[role];
}
