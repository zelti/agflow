// Watches every run (from a message to the end of the agent's turn) and pauses it when:
// - its pool runs out (a quota reading under 3%, or the agent fails with a quota error): "quota";
// - the safety brake trips: too many tool calls, or too large a share of its pool spent in this one run: "brake".
// Pausing stops the turn and tells the user (panel and phone). agflow never switches agents on its own: the user
// waits and sends a message to go on, or hands the work to another agent (POST /sessions/:id/handoff).

import { standing } from "../shared/balancer.ts";
import type { Pool, QuotaSnapshot, SessionEvent, SessionInfo } from "../shared/types.ts";
import type { Bus } from "./bus.ts";
import type { SessionManager } from "./manager.ts";

export interface BrakeOptions {
  /** Tool calls in one run before the brake trips. */
  toolCalls: number;
  /** Share of the pool (0..1) one run may spend before the brake trips. */
  quotaShare: number;
}

export const DEFAULT_BRAKE: BrakeOptions = { toolCalls: 300, quotaShare: 0.25 };

/** Under this, a pool counts as spent. */
const EXHAUSTED = 0.03;
const QUOTA_ERROR = /quota|rate.?limit|usage limit|resource.?exhausted|\b429\b|out of credits/i;

interface Run {
  tools: Set<string>;
  /** The pool's availability when the run started; undefined without a reading. */
  start?: number;
  paused: boolean;
}

export function watchRuns(manager: SessionManager, bus: Bus, quota: () => QuotaSnapshot[], brake: BrakeOptions = DEFAULT_BRAKE): void {
  const runs = new Map<string, Run>();
  const fresh = (info: SessionInfo): Run => {
    const start = standing(info.choice.pool, quota()).available;
    return { tools: new Set(), ...(start !== undefined ? { start } : {}), paused: false };
  };
  const runOf = (info: SessionInfo): Run => {
    let run = runs.get(info.id);
    if (!run) runs.set(info.id, (run = fresh(info)));
    return run;
  };

  const pause = (info: SessionInfo, run: Run, reason: "quota" | "brake", detail: string) => {
    const session = manager.get(info.id);
    if (!session || run.paused) return;
    run.paused = true;
    session.cancel();
    const resetsAt = quota().find((q) => q.pool === info.choice.pool)?.fiveHourResetsAt;
    const event: SessionEvent = { type: "paused", reason, detail, pool: info.choice.pool as Pool, ...(resetsAt ? { resetsAt } : {}) };
    session.emit(event);
  };

  bus.on("session.event", ({ sessionId, event }) => {
    const info = manager.get(sessionId)?.info;
    if (!info) return void runs.delete(sessionId);
    switch (event.type) {
      case "user":
      case "child":
        // A new run: the user (or agflow, for a coordinator) sent a message.
        runs.set(sessionId, fresh(info));
        break;
      case "duet":
        // The final answer is a turn of its own.
        if (event.what === "final") runs.set(sessionId, fresh(info));
        break;
      case "tool": {
        const run = runOf(info);
        run.tools.add(event.toolCallId);
        if (run.tools.size > brake.toolCalls) pause(info, run, "brake", `${run.tools.size} tool calls in this run`);
        break;
      }
      case "error":
        if (QUOTA_ERROR.test(event.message)) pause(info, runOf(info), "quota", event.message.split("\n")[0]!.slice(0, 200));
        break;
      case "state":
        if (event.state === "closed" || event.state === "failed") runs.delete(sessionId);
        break;
      default:
        break;
    }
  });

  bus.on("quota.updated", (snapshot) => {
    for (const session of manager.liveSessions()) {
      const info = session.info;
      if (info.choice.pool !== snapshot.pool) continue;
      if (info.state !== "running" && info.state !== "waiting-permission") continue;
      const run = runOf(info);
      const now = standing(snapshot.pool, [snapshot]).available;
      if (now === undefined || run.paused) continue;
      if (now < EXHAUSTED) pause(info, run, "quota", `${snapshot.pool} is spent`);
      else if (run.start !== undefined && run.start - now > brake.quotaShare) {
        pause(info, run, "brake", `this run used ${Math.round((run.start - now) * 100)}% of ${snapshot.pool}`);
      }
    }
  });
}
