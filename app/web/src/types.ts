// The daemon's contract, shared with the web app as types only.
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

import type { Project, QuotaSnapshot, SessionInfo, PermissionRequest } from "../../src/shared/types.ts";

export interface Status {
  projects: Project[];
  sessions: SessionInfo[];
  permissions: PermissionRequest[];
  quota: QuotaSnapshot[];
  /** Kit version of the agflow checkout: projects below it can be updated with update.sh. */
  kitLatest?: string;
}

export interface Ticket {
  number: number;
  title: string;
  state: string;
  body?: string;
}

export interface LiveSession extends SessionInfo {
  permissions: PermissionRequest[];
  lastSeq: number;
}
