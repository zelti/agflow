// The daemon's contract, shared with the web app.
export { AGENT_KINDS, POOLS, ROLES } from "../../src/shared/types.ts";
export type {
  AgentKind,
  Pool,
  Role,
  Project,
  QuotaSnapshot,
  SessionState,
  SessionInfo,
  PermissionRequest,
  SessionEvent,
  StoredEvent,
} from "../../src/shared/types.ts";
export { AGENTS, agentInfo, atLevel, modelLabel } from "../../src/shared/agents.ts";
export type { ModelLevel } from "../../src/shared/agents.ts";
export { ROLE_POLICIES, policy } from "../../src/shared/roles.ts";
export type { Estimate, Suggestion } from "../../src/shared/balancer.ts";

import type { TicketDetail as TicketText } from "../../src/shared/ticket-text.ts";
export type TicketDetail = TicketText & { merged: boolean };
import type { SyncResult } from "../../src/shared/sync.ts";
export type { SyncResult, SyncStop } from "../../src/shared/sync.ts";
import type { Project, QuotaSnapshot, SessionInfo, PermissionRequest } from "../../src/shared/types.ts";

export interface Status {
  projects: Project[];
  sessions: SessionInfo[];
  permissions: PermissionRequest[];
  quota: QuotaSnapshot[];
  /** Kit version of the agflow checkout: projects below it can be updated with update.sh. */
  kitLatest?: string;
  /** Version of the installed global kit (<kitHome>/current/VERSION). */
  kitInstalled?: string;
  /** Agents whose login stopped working (e.g. "Antigravity"). */
  signedOut?: string[];
}

export interface KitProjectStatus {
  name: string;
  layout: "repo" | "global";
  version?: string;
  min?: string;
  needsUpdate: boolean;
  /** What an update would do: "update AGENTS.md", "remove .agents/hooks.json"… */
  changes?: string[];
}

export interface KitStatus {
  installed?: string;
  latest?: string;
  projects: KitProjectStatus[];
}

/** The project's kit-update PRs still open. */
export interface KitPrs {
  updating: boolean;
  prs: { url: string; version: string; ci: "none" | "pending" | "pass" | "fail"; old: boolean }[];
}

export interface KitUpdateResult {
  project: string;
  status: "up-to-date" | "pr" | "error";
  url?: string;
  files?: string[];
  /** "auto": GitHub merges it when its checks pass; "manual": merge it by hand. */
  merge?: "auto" | "manual";
  message?: string;
}

/** The main folder of a project: a free session works there, worktrees start from it. */
/** A ticket's local site, and its public address over the tunnel when the project has one. */
export interface SiteInfo {
  url: string | null;
  publicUrl: string | null;
  published: boolean;
}

export interface FolderState {
  branch: string;
  expected: string;
  changed: number;
  behind: number;
  /** When GitHub last answered whether there are new commits. */
  checkedAt?: string;
  /** The last time it was asked it did not answer. */
  checkFailed?: boolean;
  /** The main folder's site, when the project keeps one. */
  site?: string;
  /** crew sync: running now, and how the last one ended. */
  sync?: { running: boolean; last?: SyncResult & { at: string } };
}

export interface Ticket {
  number: number;
  title: string;
  state: string;
  body?: string;
  /** agflow has a plan for it (a planner session saved one); size from its estimate, when it has one. */
  planned?: { size?: string };
}

export interface LiveSession extends SessionInfo {
  permissions: PermissionRequest[];
  lastSeq: number;
}
export type { AutopilotItem, AutopilotRun, ItemState, Preflight, ScreensChoice } from "../../src/shared/autopilot.ts";
