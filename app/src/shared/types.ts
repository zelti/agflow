// Types shared by the daemon, the CLI and (later) the web app.
// These are the contract between modules: change them on purpose, never by accident.

/** The agent programs that can run a session. What each one does differently lives in shared/agents.ts (and daemon/agents/). */
export const AGENT_KINDS = ["agy", "claude"] as const;
export type AgentKind = (typeof AGENT_KINDS)[number];

/**
 * A quota pool. Each one is spent independently:
 * - agy:gemini  Gemini models inside Antigravity
 * - agy:claude  Claude models inside Antigravity (Antigravity's own quota)
 * - claude-code The user's Claude Code subscription
 */
export type Pool = "agy:gemini" | "agy:claude" | "claude-code";

export const POOLS: readonly Pool[] = ["agy:gemini", "agy:claude", "claude-code"];

/** What a session is for. What each role may do lives in shared/roles.ts. */
export const ROLES = ["chat", "free", "coordinator", "planner", "worker", "reviewer"] as const;
export type Role = (typeof ROLES)[number];

/** A folder where agflow is installed (it has a .agflow.conf). */
export interface Project {
  /** Short unique name used on the command line, e.g. "drhidraulica". */
  name: string;
  /** Absolute path of the main checkout (not a worktree). */
  path: string;
  /** Board adapter from .agflow.conf: github-projects, github-issues or local. */
  board: string;
  /** Stack adapter from .agflow.conf, if any. */
  stack?: string;
  /** Kit version installed in the project's main folder (.agflow/VERSION), when the service reports it. */
  kitVersion?: string;
}

/** Remaining quota of one pool. Fractions go from 0 (spent) to 1 (untouched). */
export interface QuotaSnapshot {
  pool: Pool;
  fiveHourRemaining: number;
  weeklyRemaining: number;
  /** ISO time when the 5-hour window resets, when the agent reports it. */
  fiveHourResetsAt?: string;
  /** ISO time when the weekly window resets, when the agent reports it. */
  weeklyResetsAt?: string;
  /** ISO time of the reading. */
  readAt: string;
  source: "agy-usage" | "claude-acp" | "claude-usage";
}

/** A model choice: which agent runs it, which pool it spends and the model id the agent expects. */
export interface ModelChoice {
  agent: AgentKind;
  pool: Pool;
  /** For agy: an id from `agy models` (e.g. gemini-4-hydrogen-medium). For claude: opus, sonnet, haiku, fable. */
  model: string;
  /** Claude Code effort (low, medium, high); agy encodes effort in the model id. */
  effort?: string;
}

export type SessionState = "starting" | "idle" | "running" | "waiting-permission" | "closed" | "failed";

export interface SessionInfo {
  /** The daemon's own id. */
  id: string;
  /** The agent's ACP session id. */
  acpSessionId?: string;
  project: string;
  role: Role;
  /** Ticket number, when the session works on a ticket. */
  ticket?: number;
  /** The session that started this one (a coordinator running agflow plan/run); it hears when this one ends a turn. */
  parent?: string;
  /**
   * The name the agflow kit knows this session by, when it is not its own: a session that takes over a ticket from
   * another agent keeps the first one's name, so it still owns the ticket on the board. Passed as AF_AGENT/AF_SESSION_ID.
   */
  kitSession?: { agent: string; id: string };
  /** The autopilot run that started this session; it hears when the session ends a turn. */
  autopilot?: string;
  /** The conversation this session gives a second opinion to: it is not one the user talks to. */
  helps?: string;
  /** Absolute path the agent runs in: the main checkout or a ticket worktree. */
  cwd: string;
  choice: ModelChoice;
  state: SessionState;
  createdAt: string;
  updatedAt: string;
}

export interface PermissionOption {
  optionId: string;
  name: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
}

/** A pending request from an agent for the user to approve or deny. */
export interface PermissionRequest {
  id: string;
  sessionId: string;
  /** What the agent wants to do, as the agent describes it. */
  title: string;
  /** Tool kind from ACP (execute, edit, read, fetch…), when given. */
  kind?: string;
  options: PermissionOption[];
  createdAt: string;
  resolvedAt?: string;
  /** The optionId the user picked, or "cancelled". */
  outcome?: string;
}

/** One normalized event of a session, stored in order and streamed to clients. */
export type SessionEvent =
  /** images: file names, served at /sessions/<id>/images/<name>. */
  | { type: "user"; text: string; images?: string[] }
  /**
   * A question with a second opinion. start: both models are on it (round 1: they answer without seeing each other;
   * later: the second reviews the answer). other: what the second said. final: the first writes the final answer
   * from here on. agreed: the second had nothing to fix. alone: only one of them (who) could answer.
   * A plan goes in turns: the first writes it, the second reviews it. decide: it needs the user's decision before it
   * is saved. saved: the plan is on the ticket.
   */
  | ({ type: "duet" } & (
      | { what: "start"; a: string; b: string; second: ModelChoice; round: number; plan?: true }
      | { what: "other"; text: string }
      | { what: "alone"; who: "a" | "b" }
      | { what: "final" | "agreed" | "stopped" | "decide" | "saved" }
    ))
  | { type: "agent-text"; text: string }
  | { type: "agent-thought"; text: string }
  | { type: "tool"; toolCallId: string; title: string; kind?: string; status?: string }
  | { type: "permission"; requestId: string; title: string }
  | { type: "permission-resolved"; requestId: string; outcome: string }
  | { type: "turn-end"; stopReason: string }
  /** A session this one started ended its turn, saved its plan, or stopped. */
  | { type: "child"; sessionId: string; role: Role; ticket?: number; what: "plan-saved" | "turn-end" | "closed" | "failed" }
  /** The session created a ticket on the board; after: the tickets it depends on. */
  | { type: "ticket-created"; ticket: number; after?: number[] }
  /** The session's role changed, e.g. a read-only chat allowed to make changes. */
  | { type: "role"; role: Role }
  | { type: "state"; state: SessionState }
  | { type: "quota"; snapshot: QuotaSnapshot }
  /**
   * agflow stopped the agent's turn: its pool ran out ("quota"), or the safety brake tripped ("brake": too many
   * tool calls or too much quota in one run). The user decides: wait and send a message, or hand off to another agent.
   */
  | { type: "paused"; reason: "quota" | "brake"; detail: string; pool: Pool; resetsAt?: string }
  /**
   * The ticket's PR waits for the user's own look before the merge (design, behavior on the site): the user approves
   * it (the worker merges) or asks for changes. site: the ticket's local site, when the project has one.
   */
  | { type: "your-review"; pr: string; site?: string; review: "approved" | "changes-left" | "none" }
  | { type: "error"; message: string };

export interface StoredEvent {
  sessionId: string;
  seq: number;
  at: string;
  event: SessionEvent;
}
