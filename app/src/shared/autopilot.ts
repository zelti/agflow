// The autopilot's run, as the daemon keeps it and the panel shows it (see app/src/daemon/autopilot.ts).

import type { Pool } from "./types.ts";

export type ItemState =
  | "queued" // waiting for its turn (or for its dependencies)
  | "planning"
  | "approve" // sensitive or high risk: planned, waits for the user's go-ahead to build
  | "building" // the worker (and the model review) are on it
  | "your-look" // the PR waits for the user's look at its screens
  | "waiting" // stuck: needs the user (see note)
  | "merged";

export interface AutopilotItem {
  ticket: number;
  /** Its session waits for the user to allow a step (filled when the run is read, not stored). */
  asks?: boolean;
  title: string;
  /** Tickets it depends on, read from its body. */
  deps: number[];
  state: ItemState;
  /** The session working on it now (planner or worker). */
  session?: string;
  /** Why it waits for the user (the panel says it in the user's language); `note` has the details, in English. */
  reason?: WaitReason;
  note?: string;
  /** Retried after a review that gave no result: its PR goes straight to review, with no new worker. */
  reviewAgain?: boolean;
  /** The user gave the OK to build it (a sensitive or high-risk ticket). */
  approved?: boolean;
  /** Its screens are looked at after the run (the user chose "at the end", or "leave it for the end" on its card). */
  lookLater?: boolean;
  /** The user's look after the run: done, or the ticket opened for the changes asked. */
  looked?: "ok" | { fix: number };
  /** When its current step began (the per-ticket time limit counts from here). */
  since?: string;
}

/** Why a ticket waits for the user. */
export type WaitReason =
  | "sensitive" // planned, waits for an OK to build
  | "high-risk"
  | "stuck" // not finished after the escalations
  | "question" // blocked on a question for the user (see the ticket)
  | "review" // the model review did not approve it
  | "no-review" // the model review could not run, or ended without a verdict
  | "quota" // no model could take a step: every pool is in reserve
  | "no-plan" // its planner gave no plan
  | "needs-user" // its planner says only the user can unblock it
  | "timeout" // its worker ran past a time limit (older runs; there is no limit now)
  | "restart" // agflow restarted while it was being worked on
  | "start-failed" // its step could not start (note has the error)
  | "stopped"; // its worker stopped before the merge, for another reason

/** A pool under its stop line, when a run pauses for quota (0–1). */
export interface PoolLow {
  pool: Pool;
  left: number;
  line: number;
}

/** News for the user's phone; the daemon words it in the panel's language. */
export type AutopilotNotice =
  | { kind: "needs-you" | "look" | "approve"; project: string; run: string; ticket: number; title: string }
  | { kind: "paused-quota"; project: string; run: string; pools: PoolLow[] }
  | { kind: "done"; project: string; run: string; merged: number; total: number; toLook: number };

export type ScreensChoice = "each" | "end";

export interface AutopilotOptions {
  /** Look at each ticket's screens before its merge, or at all of them after the run. */
  screens: ScreensChoice;
  /** Stop when a pool's quota left (0–1, the lower of the 5-hour and weekly windows) goes under this. */
  reserve: Partial<Record<Pool, number>>;
}

export interface AutopilotRun {
  id: string;
  project: string;
  state: "running" | "paused" | "done" | "stopped";
  /** Why a paused run is paused. */
  pause?: { reason: "quota" | "restart" | "user"; pools?: PoolLow[] };
  options: AutopilotOptions;
  items: AutopilotItem[];
  createdAt: string;
  updatedAt: string;
}

export interface Preflight {
  /** Picked tickets in the order the run will take them. */
  order: number[];
  /** Open tickets the picked ones depend on that were not picked: ticket → its missing dependencies. */
  missing: Record<number, number[]>;
  /** Picked tickets that depend on each other in a circle. */
  cycle?: number[];
}
