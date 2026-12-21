// Interfaces of the daemon modules that are built separately.
// Antigravity builds ProjectRegistry, QuotaReader and Board; Claude builds the rest.

import type { Project, QuotaSnapshot } from "./types.ts";

/**
 * Known projects. The list is explicit: the user registers each folder once.
 * Stored in the agflow config folder (see paths.ts), never inside the projects.
 */
export interface ProjectRegistry {
  list(): Promise<Project[]>;
  get(name: string): Promise<Project | undefined>;
  /**
   * Adds a project. `path` may be any folder inside the main checkout or one of its worktrees;
   * it is resolved to the main checkout. Fails if there is no .agents-flow.conf there.
   * `name` defaults to the folder's base name and must be unique.
   */
  add(path: string, name?: string): Promise<Project>;
  remove(name: string): Promise<void>;
}

/** Reads quota. Claude Code's quota arrives as ACP events instead, see fromClaudeQuotaUpdate. */
export interface QuotaReader {
  /** Runs `agy usage --json` (free, ~4 s) and returns the agy:gemini and agy:claude pools. */
  readAgy(): Promise<QuotaSnapshot[]>;
}

/** A ticket as the board returns it. */
export interface Ticket {
  number: number;
  title: string;
  state: string;
  body?: string;
}

/**
 * Wrapper over the project's `.agents-flow/flow ticket …` commands.
 * Calls for one project run one at a time (a per-project queue), because boards are not safe to edit concurrently.
 */
export interface Board {
  available(project: Project): Promise<Ticket[]>;
  show(project: Project, ticket: number): Promise<Ticket>;
  /**
   * Claims the ticket for `session` (the agent session name, see core/lib.sh session naming) and creates its
   * worktree on `branch` (e.g. feat/12-short-description). Returns the worktree's absolute path.
   */
  take(project: Project, ticket: number, session: string, branch: string): Promise<string>;
  release(project: Project, ticket: number): Promise<void>;
  comment(project: Project, ticket: number, text: string): Promise<void>;
}
